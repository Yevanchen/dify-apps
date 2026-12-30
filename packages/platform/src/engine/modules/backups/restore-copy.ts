import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  DockerRuntime,
  OPENSHIP_LABEL,
  ensureScopedVolumeName,
  matchBackupSource,
  resolveProducer,
  type BackupExecutor,
  type PayloadKind,
  type RuntimeAdapter,
  type ServiceHandle,
} from "@repo/adapters";
import { supportsRestoreCopy, ValidationError } from "@repo/contracts";
import { reportCaughtError } from "@repo/core/diagnostics";
import { aliasConflictsWithSiblings, normalizeServiceLabel } from "@repo/core";
import {
  db,
  repos,
  schema,
  type BackupRestore,
  type BackupRun,
  type Project,
  type Service,
} from "@repo/db";
import { and, eq, isNull } from "drizzle-orm";
import { findActiveDeployment } from "../../lib/active-deployment";
import {
  assertNotControlPlane,
  assertResourceInOrg,
  isControlPlaneProject,
} from "../../lib/resource-access";
import { assertPlanAllowsServices, assertServiceDefinitionQuota } from "../../lib/plan-guard";
import { env } from "../../config/env";

export function restoredServiceName(name: string, restoreId: string) {
  const suffix =
    "-restored-" +
    restoreId
      .replace(/^bks_/, "")
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8)
      .toLowerCase();
  return (
    normalizeServiceLabel(name)
      .slice(0, 63 - suffix.length)
      .replace(/-+$/, "") + suffix
  );
}

// Only the Docker service runtime has a create-only, private-network path.
// Never fall back to a host executor or a deployment of the original stack.
export function eligibleCopySource(project: Project, service: Service) {
  return (
    !env.CLOUD_MODE &&
    !project.workspaceId &&
    !project.clusterId &&
    !project.awsRelease &&
    !project.providerImport &&
    !isControlPlaneProject(project) &&
    !!project.activeDeploymentId &&
    service.projectId === project.id &&
    service.kind === "compose" &&
    service.enabled &&
    !service.archivedAt &&
    !!service.image &&
    !service.advanced?.networkMode &&
    !service.advanced?.pidMode
  );
}

export async function checkCopySource(restore: BackupRestore, run: BackupRun) {
  if (
    !supportsRestoreCopy(run) ||
    !run.projectId ||
    !run.serviceId ||
    run.serviceId !== restore.serviceId ||
    run.projectId !== restore.projectId ||
    run.organizationId !== restore.organizationId
  )
    throw new ValidationError("This backup cannot be restored to a separate service.");
  const project = await repos.project.findById(run.projectId);
  assertResourceInOrg(project, "Project", restore.organizationId, run.projectId);
  assertNotControlPlane(project);
  const source = await repos.service.findById(run.serviceId);
  if (
    !source ||
    !eligibleCopySource(project, source) ||
    project.deletionInProgress ||
    project.deletedAt
  )
    throw new ValidationError(
      "Restore to a copy requires an active, image-based service on a Docker server.",
    );
  return { project, source };
}

type Artifact = { payloadKind: PayloadKind; metadata: Record<string, unknown> };
type Mount = { name: string; target: string; readOnly: boolean };

/** Map physical stores, not mount indexes. Two mount points can share one store.
 * Even a host bind on the original becomes a fresh named volume on the copy. */
export function planCopyVolumes(
  slug: string,
  restoreId: string,
  sources: Awaited<ReturnType<BackupExecutor["listSources"]>>,
  artifacts: Artifact[],
) {
  const stores = new Map<string, string>();
  const mounts: Mount[] = [];
  const targets = new Set<string>();
  for (const item of sources) {
    if (item.type === "tmpfs") continue;
    if (
      !item.source ||
      !item.target.startsWith("/") ||
      item.target === "/" ||
      /[:\0\r\n]/.test(item.target) ||
      targets.has(item.target) ||
      item.isDirectory === false
    )
      throw new ValidationError("The service has an unsupported or ambiguous mount.");
    targets.add(item.target);
    const key = JSON.stringify([item.type, item.source]);
    const name =
      stores.get(key) ?? ensureScopedVolumeName(slug, `restore-${restoreId}-${stores.size}`);
    stores.set(key, name);
    mounts.push({ name, target: item.target, readOnly: false });
  }
  const selected = new Set<string>();
  const remapped = artifacts.map(({ payloadKind, metadata }) => {
    if (payloadKind !== "volume") return metadata;
    const original =
      typeof metadata.volumeId === "string" &&
      matchBackupSource(sources, metadata.volumeId, metadata);
    const mount = original && mounts.find((m) => m.target === original.target);
    if (!mount || selected.has(mount.name))
      throw new ValidationError(
        "A backed-up volume is missing or ambiguous. Check the service mounts.",
      );
    selected.add(mount.name);
    return {
      ...metadata,
      volumeType: "volume",
      volumeTarget: mount.target,
      volumeId: mount.name,
      volumeSource: mount.name,
    };
  });
  if (mounts.some((m) => sources.some((s) => s.source === m.name)))
    throw new ValidationError("The copy would reuse existing storage.");
  return { mounts, remapped };
}

export async function planRestoreCopy(
  restore: BackupRestore,
  run: BackupRun,
  runtime: RuntimeAdapter | null,
  executor: BackupExecutor,
  handle: ServiceHandle,
  artifacts: Artifact[],
) {
  if (
    !(runtime instanceof DockerRuntime) ||
    runtime.transport.kind === "cloud" ||
    executor.runtimeName !== "docker" ||
    !handle.containerId
  )
    throw new ValidationError("A deployed Docker service is required to restore a copy.");
  const { project, source } = await checkCopySource(restore, run);
  const deployment = await findActiveDeployment(project);
  if (
    !deployment ||
    handle.id !== source.id ||
    handle.projectId !== project.id ||
    (await repos.deployment.listInFlightByProject(project.id)).length
  )
    throw new ValidationError("Wait for an active deployment before restoring a copy.");
  const name = restoredServiceName(source.name, restore.id);
  if (
    aliasConflictsWithSiblings(
      name,
      await repos.service.listByProject(project.id),
      project.internalAlias,
    )
  )
    throw new ValidationError("The restored service name is already in use.");
  const live = await runtime.inspectContainer(handle.containerId);
  if (
    live?.state !== "running" ||
    !live.imageId ||
    !live.networks.includes(`openship-${project.slug}`)
  )
    throw new ValidationError("The source service must be on the project network.");
  const sources = await executor.listSources(handle);
  const { mounts, remapped } = planCopyVolumes(project.slug, restore.id, sources, artifacts);
  // A missing file bind, anonymous mount or stale DB fallback must never be
  // silently replaced by an unrelated directory in the new container.
  if (live.mounts.filter((m) => m.type !== "tmpfs").length !== mounts.length)
    throw new ValidationError("The copy cannot reproduce all service mounts.");
  for (const mount of mounts) {
    const item = live.mounts.find((m) => m.destination === mount.target);
    if (!item) throw new ValidationError("Service mounts changed. Prepare the restore again.");
    mount.readOnly = !item.rw;
  }
  const variables = await repos.project.listEnvVars(project.id, deployment.environment);
  if (
    deployment.externalSecretPins?.some((pin) => !pin.consumerId || pin.consumerId === source.id) ||
    variables.some((v) => (!v.serviceId || v.serviceId === source.id) && v.externalSecret)
  )
    throw new ValidationError(
      "A service with external secret bindings needs a separate deployment.",
    );
  const meta = {
    sourceServiceId: source.id,
    sourceName: source.name,
    copyName: name,
    copyDeploymentId: deployment.id,
    copyEnvironment: deployment.environment,
    sourceContainerId: live.id,
  };
  return {
    runtime,
    project,
    source,
    deployment,
    live,
    meta,
    mounts,
    remapped,
    overrides: variables.filter((v) => v.serviceId === source.id),
  };
}

type CopyPlan = Awaited<ReturnType<typeof planRestoreCopy>>;

/** Create only after confirmation. Never call the normal replace-by-name deploy
 * path. The copy has no published ports, inherited aliases or host binds. */
export async function provisionRestoreCopy(
  restore: BackupRestore,
  plan: CopyPlan,
  executor: BackupExecutor,
  artifacts: Artifact[],
  onAbandon: (dispose: () => Promise<void>) => void,
  signal?: AbortSignal,
) {
  const { runtime, project, source, deployment, meta, mounts, live, overrides } = plan;
  if (
    restore.forkServiceId ||
    Object.entries(meta).some(([key, value]) => restore.meta?.[key] !== value)
  )
    throw new ValidationError("The restore target changed. Prepare the restore again.");
  await assertPlanAllowsServices(project.organizationId, null, project.serverId);
  await assertServiceDefinitionQuota(project.organizationId, project.id);
  signal?.throwIfAborted();
  const name = meta.copyName;
  const volumes = mounts.map((m) => `${m.name}:${m.target}${m.readOnly ? ":ro" : ""}`);
  const advanced = source.advanced ?? {};
  const copy = await repos.service.create({
    projectId: project.id,
    kind: "compose",
    name,
    image: source.image,
    volumes: [],
    namespaceVolumes: true,
    enabled: false,
    exposed: false,
    ports: [],
    environment: source.environment,
    restart: source.restart,
    command: source.command,
    commandArgv: source.commandArgv,
    startCommand: source.startCommand,
    advanced: {
      entrypoint: advanced.entrypoint,
      healthcheck: advanced.healthcheck,
      resources: live.resources,
      environmentTemplateKeys: advanced.environmentTemplateKeys,
      commandTemplate: advanced.commandTemplate,
    },
  });
  // Unlike progress telemetry this write is mandatory. Persist before allocating
  // anything on the host so a failed or interrupted copy can be identified.
  const table = schema.backupRestore;
  const [linked] = await db
    .update(table)
    .set({
      forkServiceId: copy.id,
      meta: { ...restore.meta, copyServiceId: copy.id },
    })
    .where(
      and(
        eq(table.id, restore.id),
        eq(table.organizationId, project.organizationId),
        eq(table.status, "applying"),
        isNull(table.forkServiceId),
      ),
    )
    .returning();
  if (!linked || copy.id === source.id)
    throw new ValidationError("Could not reserve the restored service.");
  let removeContainer: (() => Promise<unknown>) | undefined;
  let removeNetwork: (() => Promise<unknown>) | undefined;
  onAbandon(async () => {
    // Only handles returned by our create calls are eligible for cleanup.
    // Keep the disabled service and its named volumes for inspection.
    const steps = [
      () => repos.service.update(copy.id, { enabled: false }),
      removeContainer,
      removeNetwork,
      () =>
        repos.service.markServiceDeploymentFailed({
          deploymentId: deployment.id,
          serviceId: copy.id,
          serviceName: name,
          imageRef: copy.image,
          errorMessage: "The restore did not complete. Check the copy before starting it.",
        }),
    ];
    let incomplete = false;
    for (const step of steps) {
      try {
        await step?.();
      } catch (error) {
        incomplete = true;
        reportCaughtError(error, "platform/engine/modules/backups/restore-copy");
      }
    }
    if (incomplete) throw new Error("Copy cleanup could not be confirmed.");
  });
  if (overrides.length)
    await repos.project.mergeEnvVars(
      project.id,
      deployment.environment,
      overrides.map(({ key, value, isSecret }) => ({ key, value, isSecret })),
      [],
      copy.id,
      Object.fromEntries(overrides.map((v) => [v.key, v.phase])),
    );
  const owner = randomUUID();
  const labels = {
    [OPENSHIP_LABEL.project]: project.id,
    [OPENSHIP_LABEL.service]: name,
    [OPENSHIP_LABEL.deployment]: deployment.id,
    "openship.restore": restore.id,
    "openship.restore.owner": owner,
  };
  // Docker's createVolume returns an existing volume on a name collision.
  // Require a fresh ownership stamp as well as the exact requested name.
  for (const volumeName of new Set(mounts.map((m) => m.name))) {
    signal?.throwIfAborted();
    const volume = await (
      await runtime.docker.createVolume({ Name: volumeName, Labels: labels })
    ).inspect();
    if (volume.Name !== volumeName || volume.Labels?.["openship.restore.owner"] !== owner)
      throw new ValidationError("The restored volume is already in use.");
  }
  await repos.service.update(copy.id, { volumes });
  const original = await runtime.docker.getContainer(live.id).inspect();
  const projectNetwork = original.NetworkSettings.Networks[`openship-${project.slug}`]?.NetworkID;
  if (original.Image !== live.imageId || !projectNetwork || !original.State.Running)
    throw new ValidationError("The source service changed. Prepare the restore again.");
  signal?.throwIfAborted();
  const isolated = await runtime.docker.createNetwork({
    Name: `openship-restore-${restore.id}`,
    Driver: "bridge",
    Internal: true,
    Labels: labels,
  });
  removeNetwork = () => isolated.remove();
  const { Cmd, Entrypoint, Env, User, WorkingDir, Healthcheck } = original.Config;
  const { Memory, MemorySwap, NanoCpus, CpuPeriod, CpuQuota, ShmSize } = original.HostConfig;
  const container = await runtime.docker.createContainer({
    name: `openship-${project.slug}-${name}`,
    Image: live.imageId,
    Hostname: name,
    Labels: labels,
    Cmd,
    Entrypoint,
    Env,
    User,
    WorkingDir,
    Healthcheck,
    HostConfig: {
      Binds: volumes,
      NetworkMode: isolated.id,
      Memory,
      MemorySwap,
      NanoCpus,
      CpuPeriod,
      CpuQuota,
      ShmSize,
    },
  });
  if (!container.id || container.id === live.id)
    throw new ValidationError("The copy could not be isolated.");
  removeContainer = () => container.remove({ force: true, v: false });
  const handle: ServiceHandle = {
    id: copy.id,
    name,
    projectId: project.id,
    projectSlug: project.slug,
    image: copy.image,
    containerId: container.id,
    containerRunning: false,
    volumes,
    namespaceVolumes: true,
    env: {},
  };
  const inspected = await container.inspect();
  if (
    inspected.Mounts.length !== mounts.length ||
    mounts.some(
      (m) =>
        !inspected.Mounts.some(
          (v) => v.Type === "volume" && v.Name === m.name && v.Destination === m.target,
        ),
    )
  )
    throw new ValidationError("The copy's storage could not be verified.");
  const record = (status: "pending" | "success", ip?: string) =>
    repos.service.upsertServiceDeployment({
      deploymentId: deployment.id,
      serviceId: copy.id,
      serviceName: name,
      containerId: container.id,
      imageRef: source.image,
      status,
      ip,
    });
  await record("pending");
  const kind = artifacts[0]!.payloadKind;
  if (kind !== "volume") {
    signal?.throwIfAborted();
    await container.start();
    handle.containerRunning = true;
    handle.env = Object.fromEntries(
      (Env ?? [])
        .filter((s) => s.includes("="))
        .map((s) => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)]),
    );
    await waitForCopy(handle, executor, kind, signal);
  }
  return {
    handle,
    async finish() {
      if (kind === "volume") await container.start();
      await waitForCopy(handle, executor, kind);
      const deadline = Date.now() + 120_000;
      for (;;) {
        const { State } = await container.inspect();
        if (
          !State.Running ||
          State.Restarting ||
          State.Health?.Status === "unhealthy" ||
          Date.now() >= deadline
        )
          throw new ValidationError("The restored service did not become ready.");
        if (!State.Health || State.Health.Status === "healthy") break;
        await delay(1000);
      }
      await runtime.docker
        .getNetwork(projectNetwork)
        .connect({ Container: container.id, EndpointConfig: { Aliases: [name] } });
      await isolated.disconnect({ Container: container.id });
      await isolated.remove();
      removeNetwork = undefined;
      await container.update({ RestartPolicy: original.HostConfig.RestartPolicy });
      const actual = await container.inspect();
      const ip = actual.NetworkSettings.Networks[`openship-${project.slug}`]?.IPAddress;
      if (!ip || !actual.State.Running || actual.State.Restarting)
        throw new ValidationError("Check the restored service before routing connections to it.");
      await record("success", ip);
      await repos.service.update(copy.id, { enabled: true });
      // The FSM stores progress details best-effort. Make the copy's identity
      // and ready state durable before allowing a terminal success.
      const current = await repos.backupRestore.findById(restore.id);
      if (!current || current.meta?.copyServiceId !== copy.id)
        throw new ValidationError("The copy record changed.");
      const ready = { ...current.meta, ...meta, copyServiceId: copy.id, cutoverState: "ready" };
      const [saved] = await db
        .update(table)
        .set({ meta: ready })
        .where(
          and(
            eq(table.id, restore.id),
            eq(table.status, "applying"),
            eq(table.forkServiceId, copy.id),
          ),
        )
        .returning();
      if (!saved) throw new ValidationError("The restored copy could not be confirmed.");
      return ready;
    },
  };
}

async function waitForCopy(
  handle: ServiceHandle,
  executor: BackupExecutor,
  kind: PayloadKind,
  signal?: AbortSignal,
) {
  const producer = resolveProducer(kind);
  if (producer.waitUntilReady) await producer.waitUntilReady(handle, executor, signal);
  else {
    const probe =
      kind === "mysql_dump"
        ? 'exec "$(command -v mariadb-admin || command -v mysqladmin)" ping -h 127.0.0.1 --silent'
        : kind === "mongo_dump"
          ? 'exec "$(command -v mongosh || command -v mongo)" --quiet --eval "db.runCommand({ping:1})"'
          : kind === "redis_rdb"
            ? 'exec "$(command -v redis-cli || command -v valkey-cli)" ping'
            : null;
    if (probe) {
      const deadline = Date.now() + 120_000;
      for (;;) {
        signal?.throwIfAborted();
        const result = await executor.execStream(handle, ["sh", "-c", probe], {
          timeoutMs: 10_000,
        });
        result.stdout.resume();
        const exit = await result.awaitExit;
        result.stdout.destroy();
        if (exit.code === 0) break;
        if (Date.now() >= deadline)
          throw new ValidationError("The restored database did not become ready.");
        await delay(1000, undefined, { signal });
      }
    }
  }
  if (!(await executor.isRunning(handle)))
    throw new ValidationError("The restored service is not running.");
}
