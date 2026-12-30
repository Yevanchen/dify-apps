import { Hono, type Context, type Next } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, repos, schema } from "@repo/db";
import type { RestoreCopyPreview } from "@repo/contracts";
import { decrypt, encrypt } from "@repo/platform/engine/lib/encryption";
import { audit, flushAudit } from "@repo/platform/engine/lib/audit-emitter";
import { restoreOrchestrator } from "@repo/platform/engine/modules/backups/restore.orchestrator";
import {
  seedOrg,
  seedProject,
  seedDeployment,
  seedService,
  seedBackupDestination,
  seedBackupRun,
  setActive,
} from "../../../test/helpers/seed";
import { internalSourceHeader } from "../../lib/call-source";
import { buildRequestContext } from "../../lib/request-context";
import { handleApiError } from "../../middleware/error-handler";
import { backupRoutes } from "./backup.routes";

// Real route authorization, project lock, migrated DB, encryption and journal.
// Only the signed-in identity and runtime probes/replacements are supplied here.
const runtime = vi.hoisted(() => ({ apply: vi.fn(), synced: vi.fn(), live: vi.fn() }));
vi.mock("@repo/platform/engine/modules/services/service-container", async (original) => ({
  ...(await original<typeof import("@repo/platform/engine/modules/services/service-container")>()),
  liveContainerForService: runtime.live,
}));
vi.mock("@repo/platform/engine/modules/services/service-environment", () => ({
  applyServiceEnvironment: runtime.apply,
}));
vi.mock("@repo/platform/engine/modules/services/service-environment-state", () => ({
  assertSyncedServiceEnvironment: runtime.synced,
}));
let owner: Awaited<ReturnType<typeof seedOrg>>;
vi.mock("../../middleware/auth", () => ({
  authMiddleware: async (c: Context, next: Next) => {
    const { userId, organizationId } = owner;
    c.set("activeOrganizationId", organizationId);
    c.set(
      "ctx",
      buildRequestContext({
        user: { id: userId, name: "Owner", email: "owner@example.test", emailVerified: true },
        organizationId,
        role: "owner",
        membershipId: "member",
        sessionId: "session",
        sessionKind: "bearer",
        scopeMode: "fixed",
        traceId: "restore-test",
        hono: c,
        clientIp: "127.0.0.1",
        userAgent: null,
      }),
    );
    await next();
  },
}));
const app = new Hono().onError(handleApiError).route("/api", backupRoutes);
const secretUrl = "postgres://user:private-test-value@db:5432/app?name=db";
async function fixture() {
  const { organizationId } = owner;
  const project = await seedProject(organizationId);
  const dep = await seedDeployment(project);
  await setActive(project.id, dep.id);
  const source = await seedService(project.id, { name: "db", image: "postgres:17" });
  const copy = await seedService(project.id, {
    name: "db-restored-12345678",
    image: "postgres:17",
  });
  const web = await seedService(project.id, { name: "web", dependsOn: ["db", "cache"] });
  const worker = await seedService(project.id, {
    name: "worker",
    environment: { DB_HOST: "db", DB_NAME: "db" },
  });
  await seedService(project.id, { name: "cache", environment: { PASSWORD: "db" } });
  const original = encrypt(secretUrl);
  await repos.project.mergeEnvVars(
    project.id,
    dep.environment,
    [{ key: "DATABASE_URL", value: original, isSecret: true }],
    [],
    web.id,
  );
  const dest = await seedBackupDestination(organizationId, { kind: "local" });
  const run = await seedBackupRun(organizationId, {
    destinationId: dest.id,
    projectId: project.id,
    serviceId: source.id,
    artifacts: [
      {
        name: "data",
        key: "archive",
        payloadKind: "volume",
        sizeBytes: 1,
        metadata: { volumeId: "data" },
      },
    ],
  });
  const id = "bks_" + crypto.randomUUID();
  await db.insert(schema.backupRestore).values({
    id,
    organizationId,
    runId: run.id,
    destinationId: dest.id,
    status: "succeeded",
    mode: "copy",
    projectId: project.id,
    serviceId: source.id,
    forkServiceId: copy.id,
    meta: {
      sourceServiceId: source.id,
      sourceName: source.name,
      copyServiceId: copy.id,
      copyName: copy.name,
      copyEnvironment: dep.environment,
      cutoverState: "ready",
      sourceContainerId: "private-id",
    },
  });
  const path = "/api/backup-restores/" + id;
  const preview = async () => {
    const res = await app.request(path + "/copy");
    const raw = await res.text();
    expect(res.status, raw).toBe(200);
    expect(raw).not.toMatch(/private-test-value|private-id|_restoreSwitch|postgres:\/\//);
    return JSON.parse(raw).data as RestoreCopyPreview;
  };
  const vars = () => repos.project.listEnvVars(project.id, dep.environment);
  return { project, source, copy, web, worker, id, run, path, original, preview, vars };
}
function post(path: string, input: object) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...internalSourceHeader("mcp") },
    body: JSON.stringify(input),
  });
}
beforeEach(async () => {
  owner = await seedOrg({ ownsHost: true });
  runtime.apply.mockReset().mockResolvedValue({});
  runtime.synced.mockReset().mockResolvedValue({});
  runtime.live.mockReset().mockResolvedValue({ running: true, containerId: "running" });
});
afterEach(async () => {
  await flushAudit();
  vi.restoreAllMocks();
});

it("previews keys only, switches just dependent siblings, and restores exact overrides and dependencies once", async () => {
  const record = vi.spyOn(audit, "recordAsync");
  const f = await fixture();
  const list = await app.request("/api/projects/" + f.project.id + "/backup-copies");
  expect(await list.json()).toMatchObject({
    data: { restoreIds: [f.id], eligibleServiceIds: expect.arrayContaining([f.source.id]) },
  });
  const before = await f.preview();
  expect(before.affected).toEqual(
    expect.arrayContaining([
      { name: "web", dependency: true, envKeys: ["DATABASE_URL"] },
      { name: "worker", dependency: false, envKeys: ["DB_HOST"] },
    ]),
  );
  expect(before.affected).toHaveLength(2);
  const cut = () => post(f.path + "/cutover", { revision: before.revision });
  const response = await cut();
  const body = await response.text();
  expect(response.status, body).toBe(200);
  expect(body).not.toContain("private-test-value");
  expect(JSON.parse(body).data.state).toBe("cut_over");
  expect((await cut()).status).toBe(200);
  expect(runtime.apply.mock.calls.map((c) => c[2]).sort()).toEqual([f.web.id, f.worker.id].sort());
  expect((await repos.service.findById(f.web.id))?.dependsOn).toEqual([f.copy.name, "cache"]);
  const active = await f.vars();
  expect(decrypt(active.find((v) => v.serviceId === f.web.id)!.value)).toBe(
    secretUrl.replace("@db:", "@" + f.copy.name + ":"),
  );
  expect(decrypt(active.find((v) => v.serviceId === f.worker.id)!.value)).toBe(f.copy.name);
  const row = await repos.backupRestore.findById(f.id);
  expect(row?.meta?._restoreSwitch).toBeTypeOf("string");
  expect(JSON.stringify(row?.meta)).not.toContain("private-test-value");
  const visible = await app.request(f.path);
  expect(visible.status).toBe(200);
  expect(await visible.text()).not.toMatch(/_restoreSwitch|private-id|private-test-value/);
  const after = await f.preview();
  expect(after.state).toBe("cut_over");
  const back = () => post(f.path + "/switch-back", { revision: after.revision });
  expect((await back()).status).toBe(200);
  expect((await back()).status).toBe(200);
  expect(runtime.apply).toHaveBeenCalledTimes(4);
  expect((await f.preview()).state).toBe("switched_back");
  expect((await repos.service.findById(f.web.id))?.dependsOn).toEqual(["db", "cache"]);
  expect(await f.vars()).toMatchObject([
    { key: "DATABASE_URL", serviceId: f.web.id, value: f.original },
  ]);
  expect((await repos.backupRestore.findById(f.id))?.meta?._restoreSwitch).toBeUndefined();
  for (const operation of ["cutoverRestoredCopy", "switchBackRestore"]) {
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ source: "mcp" }),
      expect.objectContaining({ resourceId: f.id, after: expect.objectContaining({ operation }) }),
    );
  }
  expect(JSON.stringify(record.mock.calls)).not.toContain("private-test-value");
});

it("persists an incomplete switch and retries only the unfinished service", async () => {
  const f = await fixture();
  const before = await f.preview();
  runtime.apply.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("unconfirmed restart"));
  expect((await post(f.path + "/cutover", { revision: before.revision })).status).toBe(409);
  const pending = await f.preview();
  expect(pending.state).toBe("cutting_over");
  expect((await post(f.path + "/cutover", { revision: pending.revision })).status).toBe(200);
  expect(runtime.apply.mock.calls[2]![2]).toBe(runtime.apply.mock.calls[1]![2]);
  expect(runtime.apply).toHaveBeenCalledTimes(3);
  expect((await f.preview()).state).toBe("cut_over");
});

it("refuses an obsolete preview, stopped target or invalid body before changing anything", async () => {
  const f = await fixture();
  const before = await f.preview();
  expect((await post(f.path + "/cutover", {})).status).toBe(400);
  runtime.live.mockResolvedValueOnce({ running: false });
  expect((await post(f.path + "/cutover", { revision: before.revision })).status).toBe(400);
  await seedService(f.project.id, { name: "newcomer", dependsOn: ["db"] });
  expect((await post(f.path + "/cutover", { revision: before.revision })).status).toBe(409);
  expect(runtime.apply).not.toHaveBeenCalled();
  expect((await f.preview()).state).toBe("ready");
});

it("keeps the same project and organization boundary on both directions and preview", async () => {
  const f = await fixture();
  const { revision } = await f.preview();
  owner = await seedOrg();
  for (const response of [
    await app.request(f.path + "/copy"),
    await post(f.path + "/cutover", { revision }),
    await post(f.path + "/switch-back", { revision }),
    await app.request("/api/projects/" + f.project.id + "/backup-copies"),
  ]) {
    expect([403, 404]).toContain(response.status);
    expect(await response.text()).not.toContain(f.copy.name);
  }
  expect(runtime.apply).not.toHaveBeenCalled();
});

it("forwards the explicit restore mode and preserves the legacy in-place default", async () => {
  const f = await fixture();
  const start = vi
    .spyOn(restoreOrchestrator, "beginPrepare")
    .mockResolvedValue({ restoreId: "new", confirmationToken: "confirmation" });
  const path = "/api/backup-runs/" + f.run.id + "/restore/prepare";
  expect((await post(path, { targetMode: "copy" })).status).toBe(200);
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({ targetMode: "copy", runId: f.run.id }),
  );
  expect((await post(path, {})).status).toBe(200);
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "in_place" }));
  expect((await post(path, { targetMode: "copy", mode: "to_fork" })).status).toBe(400);
  expect(start).toHaveBeenCalledTimes(2);
});

it("reverses an interrupted cutover without restarting services that were never touched", async () => {
  const f = await fixture();
  const before = await f.preview();
  runtime.apply.mockRejectedValueOnce(new Error("interrupted"));
  expect((await post(f.path + "/cutover", { revision: before.revision })).status).toBe(409);
  const pending = await f.preview();
  expect((await post(f.path + "/switch-back", { revision: pending.revision })).status).toBe(200);
  expect(runtime.apply).toHaveBeenCalledTimes(2);
  expect(runtime.apply.mock.calls[0]![2]).toBe(runtime.apply.mock.calls[1]![2]);
  expect((await f.preview()).state).toBe("switched_back");
  expect(await f.vars()).toMatchObject([
    { key: "DATABASE_URL", serviceId: f.web.id, value: f.original },
  ]);
});

it("keeps a copy override when its underlying inherited host changed after cutover", async () => {
  const f = await fixture();
  const { revision } = await f.preview();
  expect((await post(f.path + "/cutover", { revision })).status).toBe(200);
  await repos.service.update(f.worker.id, {
    environment: { DB_HOST: "new-target", DB_NAME: "db" },
  });
  const active = await f.preview();
  expect((await post(f.path + "/switch-back", { revision: active.revision })).status).toBe(409);
  expect(decrypt((await f.vars()).find((v) => v.serviceId === f.worker.id)!.value)).toBe(
    f.copy.name,
  );
  expect(runtime.apply).toHaveBeenCalledTimes(2);
});

it("keeps switch-back retryable and declines a stale request from an earlier cycle", async () => {
  const f = await fixture();
  const start = await f.preview();
  expect((await post(f.path + "/cutover", { revision: start.revision })).status).toBe(200);
  const active = await f.preview();
  runtime.apply.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("restart not confirmed"));
  expect((await post(f.path + "/switch-back", { revision: active.revision })).status).toBe(409);
  const pending = await f.preview();
  expect(pending.state).toBe("switching_back");
  expect((await post(f.path + "/cutover", { revision: pending.revision })).status).toBe(409);
  expect((await post(f.path + "/switch-back", { revision: pending.revision })).status).toBe(200);
  expect(runtime.apply).toHaveBeenCalledTimes(5);
  expect((await f.preview()).state).toBe("switched_back");
  expect((await post(f.path + "/cutover", { revision: start.revision })).status).toBe(409);
});

it("includes the destination warning when the wizard starts from backup history", async () => {
  const f = await fixture();
  const res = await app.request("/api/backup-runs/" + f.run.id);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ data: { sameHost: true } });
});
