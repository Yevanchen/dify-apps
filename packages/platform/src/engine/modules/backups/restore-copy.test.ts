import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DockerRuntime, type ServiceHandle } from "@repo/adapters";
import { isSameHostDestination, supportsRestoreCopy } from "@repo/contracts";
import { db, repos, schema } from "@repo/db";
import { buildBackgroundContext } from "../../lib/background-context";
import { drainBackgroundWork } from "../../lib/background-work";
import { decrypt, encrypt } from "../../lib/encryption";
import { planCopyVolumes, restoredServiceName } from "./restore-copy";
import { replaceServiceHost, switchRestoreCopy } from "./restore-switch";
import { RestoreOrchestrator } from "./restore.orchestrator";

const fake = vi.hoisted(() => {
  vi.stubEnv("INTERNAL_TOKEN", crypto.randomUUID());
  return { resolve: vi.fn(), get: vi.fn(), head: vi.fn(), redeploy: vi.fn(), live: vi.fn() };
});
vi.mock("@repo/adapters", async (original) => ({
  ...(await original<typeof import("@repo/adapters")>()),
  resolveDestination: () => ({ head: fake.head, get: fake.get }),
}));
vi.mock("./source-platform", () => ({ resolveSourceExecutor: fake.resolve }));
vi.mock("../services/service-container", () => ({ liveContainerForService: fake.live }));
vi.mock("../services/service-environment", () => ({ applyServiceEnvironment: fake.redeploy }));
vi.mock("../services/service-environment-state", () => ({
  assertSyncedServiceEnvironment: vi.fn(),
}));
vi.mock("../../lib/notification-dispatcher", () => ({ notification: { emit: vi.fn() } }));

describe("same host warning", () => {
  it("recognizes local paths, loopback, an exact managed server, IP or normalized hostname", () => {
    expect(isSameHostDestination({ kind: "local" })).toBe(true);
    expect(
      isSameHostDestination(
        { kind: "sftp", sshHost: "2001:db8:0:0:0:0:0:1" },
        { sshHost: "[2001:db8::1]" },
      ),
    ).toBe(true);
    for (const sshHost of ["localhost", "127.0.0.3", "::1", "[::1]:22"])
      expect(isSameHostDestination({ kind: "sftp", sshHost })).toBe(true);
    expect(
      isSameHostDestination({ kind: "openship_server", serverId: "server" }, { id: "server" }),
    ).toBe(true);
    expect(
      isSameHostDestination({ kind: "sftp", sshHost: "10.1.2.3" }, { sshHost: "10.1.2.3:22" }),
    ).toBe(true);
    expect(
      isSameHostDestination(
        { kind: "s3_compatible", endpoint: "https://DB.Example.test.:8443/store" },
        { sshHost: "db.example.test" },
      ),
    ).toBe(true);
  });

  it("does not infer co-location from missing, unrelated, malformed or known remote hosts", () => {
    expect(isSameHostDestination({ kind: "openship_server" })).toBe(false);
    expect(
      isSameHostDestination({ kind: "sftp", sshHost: "127.0.0.1" }, { id: "unknown-host" }),
    ).toBe(false);
    expect(isSameHostDestination({ kind: "s3_compatible", endpoint: "not a url" })).toBe(false);
    expect(isSameHostDestination({ kind: "other", endpoint: "localhost" })).toBe(false);
    expect(isSameHostDestination({ kind: "sftp", sshHost: "db.example.test" })).toBe(false);
    const server = { sshHost: "db.example.test" };
    expect(
      isSameHostDestination(
        { kind: "http_upload", endpoint: "https://db.example.test.remote" },
        server,
      ),
    ).toBe(false);
    expect(isSameHostDestination({ kind: "sftp", sshHost: "localhost" }, server)).toBe(false);
    expect(isSameHostDestination({ kind: "local" }, server)).toBe(false);
  });
});

const mount = { id: "live-data", source: "live-data", target: "/data", type: "volume" as const };
const artifact = {
  payloadKind: "volume" as const,
  metadata: {
    volumeId: mount.id,
    volumeSource: mount.source,
    volumeTarget: mount.target,
    volumeType: mount.type,
    compression: "none",
  },
};
describe("copy planning", () => {
  it("makes a stable DNS-safe service name and bounds the suffix with a long or non-ASCII input", () => {
    expect(restoredServiceName("Sales DB", "bks_13572468-aaaa")).toBe("sales-db-restored-13572468");
    expect(restoredServiceName("中文", "bks_13572468")).toBe("service-restored-13572468");
    expect(restoredServiceName("a".repeat(128), "bks_13572468")).toHaveLength(63);
  });

  it("maps repeated mounts to one new store, converts binds, and never edits the recorded backup", () => {
    const plan = planCopyVolumes(
      "app",
      "bks_123",
      [
        mount,
        { ...mount, target: "/other" },
        { id: "files", source: "/host/files", type: "bind", target: "/files" },
      ],
      [artifact],
    );
    const [first, second, third] = plan.mounts;
    expect(first!.name).toBe(second!.name);
    expect(third!.name).not.toBe(first!.name);
    expect(third!.name).not.toContain("/host");
    expect(plan.remapped[0]).toMatchObject({
      volumeId: first!.name,
      volumeSource: first!.name,
      volumeTarget: "/data",
    });
    expect(first!.name).not.toBe(mount.source);
    expect(artifact.metadata.volumeSource).toBe(mount.source);
    expect(() => planCopyVolumes("app", "id", [], [artifact])).toThrow(/missing or ambiguous/);
    expect(() => planCopyVolumes("app", "id", [mount], [artifact, artifact])).toThrow(
      /missing or ambiguous/,
    );
    expect(() =>
      planCopyVolumes("app", "id", [{ ...mount, isDirectory: false }], [artifact]),
    ).toThrow(/mount/);
  });

  it("excludes mixed, custom, empty, project or mail backups from this path", () => {
    const run = { sourceKind: "service", serviceId: "db", artifacts: [artifact] };
    expect(supportsRestoreCopy(run)).toBe(true);
    for (const artifacts of [
      [],
      [{ payloadKind: "custom_command" }],
      [artifact, { payloadKind: "pg_dump" }],
    ])
      expect(supportsRestoreCopy({ ...run, artifacts })).toBe(false);
    for (const sourceKind of ["project", "mail_server"])
      expect(supportsRestoreCopy({ ...run, sourceKind })).toBe(false);
  });

  it("substitutes only the connection host, preserving credentials, query, port, path and unrelated keys", () => {
    const replace = (key: string, value: string) =>
      replaceServiceHost(key, value, new Set(["db", "storage"]), "copy");
    expect(replace("DATABASE_URL", "postgres://db:p%40ss@DB:5432/db?next=db")).toBe(
      "postgres://db:p%40ss@copy:5432/db?next=db",
    );
    expect(replace("REDIS_HOST", "storage:6379")).toBe("copy:6379");
    expect(replace("DB_HOST", "db")).toBe("copy");
    for (const key of ["DB_NAME", "USER", "PASSWORD", "API_KEY"])
      expect(replace(key, "db")).toBe("db");
    for (const value of ["postgres://db.test", "http://web/db", "db-other", "my-db"])
      expect(replace("DB_HOST", value)).toBe(value);
  });
});

// Exercise prepare, confirmation, apply, cancellation, retry and switching
// against the migrated DB. Only Docker and object storage are simulated.
const archive = Buffer.from("test-volume-contents");
beforeEach(() => {
  fake.get.mockReset().mockImplementation(async () => Readable.from([archive]));
  fake.head.mockReset().mockResolvedValue({ sizeBytes: archive.length });
  fake.redeploy.mockReset().mockResolvedValue({});
  fake.live.mockReset().mockImplementation(async (_project, _dep, service) => ({
    containerId: service.name === "db" ? "live-id" : "new-id",
    running: true,
  }));
});
async function fixture(kind: "volume" | "pg_dump" = "volume") {
  const organizationId = randomUUID(),
    projectId = randomUUID(),
    groupId = randomUUID();
  const deploymentId = randomUUID(),
    destinationId = randomUUID(),
    runId = randomUUID();
  const ctx = buildBackgroundContext({ userId: "tester", organizationId });
  const slug = "service-" + projectId.slice(0, 8);
  await db.insert(schema.organization).values({ id: organizationId, name: slug, slug });
  await db.insert(schema.projectGroup).values({ id: groupId, organizationId, name: slug, slug });
  await db
    .insert(schema.project)
    .values({ id: projectId, organizationId, groupId, name: slug, slug });
  await db
    .insert(schema.deployment)
    .values({
      id: deploymentId,
      projectId,
      organizationId,
      branch: "main",
      environment: "production",
      status: "ready",
    });
  await repos.project.setActiveDeployment(projectId, deploymentId);
  const source = await repos.service.create({
    projectId,
    name: "db",
    image: "database:1",
    kind: "compose",
    volumes: ["live-data:/data"],
  });
  await db
    .insert(schema.backupDestination)
    .values({ id: destinationId, name: "test", kind: "s3_compatible", organizationId });
  await db.insert(schema.backupRun).values({
    id: runId,
    organizationId,
    projectId,
    serviceId: source.id,
    triggeredBy: "manual",
    destinationId,
    status: "succeeded",
    artifacts: [
      {
        ...artifact,
        payloadKind: kind,
        metadata: kind === "volume" ? artifact.metadata : { compression: "none" },
        key: "archive",
        name: "archive",
        sizeBytes: archive.length,
        sha256: createHash("sha256").update(archive).digest("hex"),
      },
    ],
  });
  let name = "";
  let running = false;
  const network = "openship-" + slug;
  const container = {
    id: "new-id",
    inspect: vi.fn(async () => ({
      Mounts: [{ Type: "volume", Name: name, Destination: "/data" }],
      State: { Running: running },
      NetworkSettings: { Networks: { [network]: { IPAddress: "10.0.0.42" } } },
    })),
    start: vi.fn(async () => {
      running = true;
    }),
    remove: vi.fn(),
    update: vi.fn(),
  };
  const isolated = { id: "temporary", disconnect: vi.fn(), remove: vi.fn() };
  const connect = vi.fn();
  const docker = {
    getContainer: vi.fn((id: string) => {
      expect(id).toBe("live-id");
      return {
        inspect: async () => ({
          Image: "image-id",
          Config: {},
          HostConfig: {},
          State: { Running: true },
          NetworkSettings: { Networks: { [network]: { NetworkID: "project-network" } } },
        }),
      };
    }),
    createNetwork: vi.fn(async () => isolated),
    getNetwork: vi.fn(() => ({ connect })),
    createContainer: vi.fn(async (_config: object) => container),
    createVolume: vi.fn(async (spec: { Name: string; Labels: Record<string, string> }) => {
      name = spec.Name;
      return { inspect: async () => spec };
    }),
  };
  const runtime = Object.create(DockerRuntime.prototype, {
    docker: { value: docker },
    transport: { value: { kind: "local" } },
    dispose: { value: vi.fn() },
    inspectContainer: {
      value: vi.fn(async () => ({
        id: "live-id",
        imageId: "image-id",
        state: "running",
        networks: [network],
        mounts: [{ destination: mount.target, rw: true }],
      })),
    },
  });
  const executor = {
    runtimeName: "docker",
    stopService: vi.fn(),
    startService: vi.fn(),
    defersDestinationWrite: true,
    listSources: vi.fn(async (service: ServiceHandle) =>
      service.id === source.id ? [mount] : [{ ...mount, id: name, source: name }],
    ),
    isRunning: vi.fn(async (service: ServiceHandle) => service.id === source.id || running),
    execStream: vi.fn(async () => ({
      stdout: Readable.from([]),
      awaitExit: Promise.resolve({ code: 0 }),
    })),
    pipeIntoCommand: vi.fn(async (service: ServiceHandle, _command: string[], data: Readable) => {
      expect(service.containerId).toBe("new-id");
      expect(running).toBe(true);
      expect(connect).not.toHaveBeenCalled();
      const chunks: Buffer[] = [];
      for await (const part of data) chunks.push(part);
      expect(Buffer.concat(chunks)).toEqual(archive);
      return { code: 0 };
    }),
    receiveStream: vi.fn(
      async (
        service: ServiceHandle,
        volumeId: string,
        stream: Readable,
        options: { beforeReplace: () => Promise<void> },
      ) => {
        expect(service.id).not.toBe(source.id);
        expect(service.containerId).toBe("new-id");
        expect(volumeId).toBe(name);
        expect(volumeId).not.toBe("live-data");
        expect(running).toBe(false);
        const bytes: Buffer[] = [];
        for await (const part of stream) bytes.push(part);
        await options.beforeReplace();
        expect(Buffer.concat(bytes)).toEqual(archive);
      },
    ),
  };
  fake.resolve.mockResolvedValue({ executor, runtime });
  const orchestrator = new RestoreOrchestrator();
  const prepare = (targetMode?: "copy" | "in_place") =>
    orchestrator.beginPrepare({
      runId,
      targetMode,
      trigger: { source: "manual", userId: ctx.userId },
      confirmationToken: "test-confirm",
    });
  const { restoreId } = await prepare("copy");
  const current = async () => (await repos.backupRestore.findById(restoreId))!;
  await drainBackgroundWork();
  const prepared = await current();
  expect(prepared.status, prepared.errorMessage ?? "").toBe("prepared");
  const apply = async () => {
    await orchestrator.apply(ctx, restoreId, "test-confirm");
    await drainBackgroundWork();
    return current();
  };
  return {
    ctx,
    orchestrator,
    current,
    apply,
    prepare,
    prepared,
    docker,
    container,
    isolated,
    executor,
    source,
    projectId,
    connect,
  };
}

it("does no allocation before confirmation and restores only to a fresh private sibling, exactly once", async () => {
  const f = await fixture();
  expect(f.docker.createVolume).not.toHaveBeenCalled();
  expect(await repos.service.listByProject(f.projectId)).toHaveLength(1);
  expect((await f.prepare("copy")).restoreId).toBe(f.prepared.id);
  await expect(f.prepare()).rejects.toThrow(/different target/);
  await expect(f.orchestrator.apply(f.ctx, f.prepared.id, "wrong")).rejects.toThrow(
    /token mismatch/,
  );
  const done = await f.apply();
  expect(done.status, done.errorMessage ?? "").toBe("succeeded");
  expect(done.forkServiceId).not.toBe(f.source.id);
  expect(done.meta).toMatchObject({
    sourceServiceId: f.source.id,
    copyServiceId: done.forkServiceId,
    cutoverState: "ready",
  });
  expect(await repos.service.findById(f.source.id)).toEqual(f.source);
  expect(await repos.service.findById(done.forkServiceId!)).toMatchObject({
    enabled: true,
    exposed: false,
    name: done.meta!.copyName,
  });
  expect(f.docker.createNetwork).toHaveBeenCalledWith(expect.objectContaining({ Internal: true }));
  expect(f.docker.createContainer.mock.calls[0]![0]).toMatchObject({
    Image: "image-id",
    HostConfig: { NetworkMode: "temporary", Binds: [expect.stringMatching(/restore-.*:\/data$/)] },
  });
  expect(f.connect).toHaveBeenCalledWith({
    Container: "new-id",
    EndpointConfig: { Aliases: [done.meta!.copyName] },
  });
  expect(f.executor.stopService).not.toHaveBeenCalled();
  expect(f.executor.startService).not.toHaveBeenCalled();
  await f.apply();
  expect(f.docker.createVolume).toHaveBeenCalledTimes(1);
  expect(f.executor.receiveStream).toHaveBeenCalledTimes(1);
});

it("refuses an existing volume before creating a container or writing its contents", async () => {
  const f = await fixture();
  f.docker.createVolume.mockImplementationOnce(async ({ Name }) => ({
    inspect: async () => ({ Name, Labels: {} }),
  }));
  const row = await f.apply();
  expect(row.status).toBe("failed");
  expect(row.errorMessage).toContain("already in use");
  expect(f.docker.createContainer).not.toHaveBeenCalled();
  expect(f.executor.receiveStream).not.toHaveBeenCalled();
  expect(f.executor.stopService).not.toHaveBeenCalled();
});

it("keeps the original running if copy startup fails after extraction", async () => {
  const f = await fixture();
  f.container.start.mockRejectedValueOnce(new Error("new container did not start"));
  const row = await f.apply();
  expect(row.status).toBe("failed");
  expect(row.meta?.cutoverState).toBeUndefined();
  expect((await repos.service.findById(row.forkServiceId!))?.enabled).toBe(false);
  expect(f.executor.stopService).not.toHaveBeenCalled();
  expect(f.connect).not.toHaveBeenCalled();
  expect(f.container.remove).toHaveBeenCalledWith({ force: true, v: false });
  expect(f.isolated.remove).toHaveBeenCalledTimes(1);
});

it("cancels during transfer without starting, routing, or modifying the original", async () => {
  const f = await fixture();
  f.executor.receiveStream.mockImplementationOnce(async (_service, _volume, stream) => {
    stream.resume();
    await f.orchestrator.cancel(f.ctx, f.prepared.id);
    throw new Error("transfer cancelled");
  });
  expect((await f.apply()).status).toBe("cancelled");
  expect(f.container.start).not.toHaveBeenCalled();
  expect(f.executor.stopService).not.toHaveBeenCalled();
  expect(f.connect).not.toHaveBeenCalled();
  expect(f.container.remove).toHaveBeenCalledOnce();
});

it("switches a recorded service once, rejects concurrent edits and switches back from the encrypted snapshot", async () => {
  const f = await fixture();
  const web = await repos.service.create({
    projectId: f.projectId,
    name: "web",
    kind: "compose",
    dependsOn: ["db"],
  });
  const saveHost = (host: string) =>
    repos.project.mergeEnvVars(
      f.projectId,
      "production",
      [{ key: "DB_HOST", value: encrypt(host), isSecret: false }],
      [],
      web.id,
    );
  await saveHost("db");
  const row = await f.apply();
  const initial = await switchRestoreCopy(f.ctx, row);
  expect(initial.affected).toEqual([{ name: "web", dependency: true, envKeys: ["DB_HOST"] }]);
  const change = (back: boolean, revision: string) =>
    switchRestoreCopy(f.ctx, row, { back, revision });
  const active = await change(false, initial.revision);
  expect((await change(false, initial.revision)).state).toBe("cut_over");
  expect(fake.redeploy).toHaveBeenCalledExactlyOnceWith(f.ctx, f.projectId, web.id);
  await saveHost("third-party");
  await expect(change(true, active.revision)).rejects.toThrow(/changed/);
  await saveHost(active.copyName);
  expect((await change(true, active.revision)).state).toBe("switched_back");
  expect((await change(true, active.revision)).state).toBe("switched_back");
  expect(fake.redeploy).toHaveBeenCalledTimes(2);
  const vars = await repos.project.listEnvVars(f.projectId, "production");
  expect(decrypt(vars.find((v) => v.serviceId === web.id)!.value)).toBe("db");
  expect((await repos.service.findById(web.id))?.dependsOn).toEqual(["db"]);
});

it("loads a logical dump through the isolated live copy before connecting it to siblings", async () => {
  const f = await fixture("pg_dump");
  const row = await f.apply();
  expect(row.status, row.errorMessage ?? "").toBe("succeeded");
  expect(f.executor.pipeIntoCommand).toHaveBeenCalledOnce();
  expect(f.executor.stopService).not.toHaveBeenCalled();
  expect(f.executor.receiveStream).not.toHaveBeenCalled();
  expect(f.connect).toHaveBeenCalledOnce();
});

it("rejects a consumer that returns before reading the entire archive", async () => {
  const f = await fixture("pg_dump");
  f.executor.pipeIntoCommand.mockResolvedValueOnce({ code: 0 });
  const row = await f.apply();
  expect(row.status).toBe("failed");
  expect(f.connect).not.toHaveBeenCalled();
  expect(f.container.remove).toHaveBeenCalledOnce();
});
