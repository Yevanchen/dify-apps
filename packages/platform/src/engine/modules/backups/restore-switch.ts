import { createHash, randomUUID } from "node:crypto";
import { AppError, ValidationError, type RestoreCopyPreview } from "@repo/contracts";
import { effectiveServiceAlias, mergeServiceDeployEnv, normalizeServiceLabel } from "@repo/core";
import { reportCaughtError } from "@repo/core/diagnostics";
import { db, repos, schema, type BackupRestore, type Service } from "@repo/db";
import { and, eq, isNotNull } from "drizzle-orm";
import type { ExecutionContext } from "../../../context";
import { findActiveDeployment } from "../../lib/active-deployment";
import { decrypt, decryptEnvMap, encrypt } from "../../lib/encryption";
import { withLiveProjectRuntimeMutation } from "../../lib/project-runtime-lock";
import { assertNotControlPlane, assertResourceInOrg } from "../../lib/resource-access";
import { assertExactServiceTargets } from "../deployments/exact-service-targets";
import { liveContainerForService } from "../services/service-container";
import { eligibleCopySource } from "./restore-copy";

type State = RestoreCopyPreview["state"];
type Configuration = Awaited<ReturnType<typeof repos.project.environmentSnapshot>>;
type Change = {
  key: string;
  before: string;
  after: string;
  override?: { value: string; isSecret: boolean };
};
type Dependent = {
  id: string;
  name: string;
  changes: Change[];
  uncertain?: boolean;
  dependency?: { before: string[]; after: string[] };
};
type Journal = { restoreId: string; environment: string; items: Dependent[]; applied: string[] };

const conflict = () =>
  new AppError(
    "The affected services changed. Refresh the preview and check their connections before retrying.",
    409,
    "RESTORE_COPY_CHANGED",
  );

export async function listRestoredCopies(ctx: ExecutionContext, projectId: string) {
  const project = await repos.project.findById(projectId);
  assertResourceInOrg(project, "Project", ctx.organizationId, projectId);
  const table = schema.backupRestore;
  const [services, rows] = await Promise.all([
    repos.service.listByProject(projectId),
    db.query.backupRestore.findMany({
      columns: { id: true, serviceId: true, forkServiceId: true },
      where: and(
        eq(table.organizationId, ctx.organizationId),
        eq(table.projectId, projectId),
        eq(table.mode, "copy"),
        eq(table.status, "succeeded"),
        isNotNull(table.forkServiceId),
      ),
      orderBy: (t, { desc }) => [desc(t.startedAt)],
    }),
  ]);
  const ids = new Set(services.map((s) => s.id));
  return {
    restoreIds: rows
      .filter(
        (r) => r.serviceId && ids.has(r.serviceId) && r.forkServiceId && ids.has(r.forkServiceId),
      )
      .map((r) => r.id),
    eligibleServiceIds: services.filter((s) => eligibleCopySource(project, s)).map((s) => s.id),
  };
}

/** Replace only the host component. Re-serializing a URL could change escaped
 * credentials, a database path, or the casing of query parameters. */
export function replaceServiceHost(key: string, value: string, hosts: Set<string>, copy: string) {
  if (!value || /(?:PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|API_KEY)$/i.test(key)) return value;
  const url = /^([a-z][a-z0-9+.\-]*:\/\/(?:[^/?#\s]*@)?)([a-z\d._-]+)(?=(:\d+)?(?:[/?#]|$))/i.exec(
    value,
  );
  if (url) {
    if (!hosts.has(url[2]!.toLowerCase())) return value;
    return url[1] + copy + value.slice(url[0].length);
  }
  const address = /^([a-z\d._-]+)(:\d+)?$/i.exec(value);
  if (!address || !hosts.has(address[1]!.toLowerCase())) return value;
  // A database, username or password can have the same spelling as the
  // hostname. Require a connection key for unqualified bare names.
  if (
    !address[2] &&
    !/(?:HOST(?:NAME)?|ADDR(?:ESS)?|ENDPOINT|SERVER|URL|URI|BROKER|DSN)$/i.test(key)
  )
    return value;
  return copy + (address[2] ?? "");
}

function layers(snapshot: Configuration, service: Service, previous?: Dependent) {
  const rows = snapshot.vars.filter((row) => row.serviceId === service.id);
  const project = snapshot.vars.filter((row) => !row.serviceId && row.phase !== "build");
  const values = (vars: typeof rows) =>
    decryptEnvMap(
      Object.fromEntries(vars.filter((v) => !v.externalSecret).map((v) => [v.key, v.value])),
      () => {
        throw conflict();
      },
    );
  const overrides = values(rows);
  // Simulate removing our overrides before switching back. A project or
  // template value hidden underneath them might have changed in the meantime.
  for (const change of previous?.changes ?? []) {
    if (change.override) overrides[change.key] = change.before;
    else delete overrides[change.key];
  }
  const merged = mergeServiceDeployEnv(
    {
      project: values(project),
      service: overrides,
      frozen: {},
      inline: service.environment ?? {},
      templateKeys: service.advanced?.environmentTemplateKeys,
    },
    false,
  );
  return { env: merged.env, rows, external: [...project, ...rows].some((v) => v.externalSecret) };
}

export function dependentServices(
  snapshot: Configuration,
  source: Service,
  copy: Service,
  slug: string,
) {
  const hosts = new Set(
    [
      source.name,
      normalizeServiceLabel(source.name),
      effectiveServiceAlias(source.name, source.advanced?.alias),
      `openship-${slug}-${source.name}`,
    ].map((name) => name.toLowerCase()),
  );
  const result: Dependent[] = [];
  for (const service of snapshot.services) {
    if (
      !service.enabled ||
      service.archivedAt ||
      service.id === source.id ||
      service.id === copy.id
    )
      continue;
    const before = service.dependsOn ?? [];
    const after = before.map((name) =>
      name === source.id ? copy.id : name === source.name ? copy.name : name,
    );
    const dependency = before.some((name, i) => name !== after[i]) ? { before, after } : undefined;
    const { env, rows, external } = layers(snapshot, service);
    const changes: Change[] = [];
    for (const key of Object.keys(env).sort()) {
      const old = env[key]!;
      const next = replaceServiceHost(key, old, hosts, copy.name);
      if (old === next) continue;
      const row = rows.find((v) => v.key === key);
      changes.push({
        key,
        before: old,
        after: next,
        ...(row && { override: { value: row.value, isSecret: row.isSecret } }),
      });
    }
    if (!dependency && !changes.length) continue;
    if (external)
      throw new ValidationError(
        "A dependent service uses external secrets. Redeploy it separately.",
      );
    result.push({ id: service.id, name: service.name, changes, dependency });
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

function preview(
  row: BackupRestore,
  deploymentId: string,
  source: Service,
  copy: Service,
  state: State,
  items: Dependent[],
): RestoreCopyPreview {
  const affected = items.map((item) => ({
    name: item.name,
    dependency: !!item.dependency,
    envKeys: item.changes.map((c) => c.key),
  }));
  const result = {
    restoreId: row.id,
    sourceName: source.name,
    copyName: copy.name,
    state,
    affected,
  };
  const revision = createHash("sha256")
    .update(
      JSON.stringify([result, deploymentId, row.meta?._switchVersion, items.map((i) => i.id)]),
    )
    .digest("hex");
  return { ...result, revision };
}

// Never write the journal in plaintext, even for values inherited from a
// non-secret Compose field. No values or encrypted snapshots leave the server.
async function save(row: BackupRestore, state: State, journal?: Journal) {
  const table = schema.backupRestore;
  const meta = {
    ...row.meta,
    cutoverState: state,
    _switchVersion: randomUUID(),
    _restoreSwitch: journal ? encrypt(JSON.stringify(journal)) : undefined,
  };
  const [saved] = await db
    .update(table)
    .set({ meta })
    .where(
      and(
        eq(table.id, row.id),
        eq(table.organizationId, row.organizationId),
        eq(table.status, "succeeded"),
        eq(table.forkServiceId, row.forkServiceId!),
      ),
    )
    .returning();
  if (!saved) throw conflict();
  row.meta = saved.meta;
}

function checkItem(snapshot: Configuration, item: Dependent, expected?: "before" | "after") {
  const service = snapshot.services.find(
    (s) => s.id === item.id && s.name === item.name && s.enabled && !s.archivedAt,
  );
  if (!service) throw conflict();
  const { env, rows, external } = layers(snapshot, service);
  if (external) throw conflict();
  const original = layers(snapshot, service, item).env;
  for (const change of item.changes) {
    const current = env[change.key];
    const override = rows.find((row) => row.key === change.key);
    if (original[change.key] !== change.before || (expected && current !== change[expected]))
      throw conflict();
    if (current !== change.before && current !== change.after) throw conflict();
    if (current === change.before && !!override !== !!change.override) throw conflict();
    if (current === change.after && !override) throw conflict();
  }
  if (item.dependency) {
    const allowed = expected
      ? [item.dependency[expected]]
      : [item.dependency.before, item.dependency.after];
    if (!allowed.some((names) => JSON.stringify(names) === JSON.stringify(service.dependsOn)))
      throw conflict();
  }
}

async function applyItem(
  ctx: ExecutionContext,
  projectId: string,
  scope: string,
  item: Dependent,
  back: boolean,
) {
  const { applyServiceEnvironment } = await import("../services/service-environment");
  const upserts = item.changes.flatMap((change) => {
    if (!back) return [{ key: change.key, value: encrypt(change.after), isSecret: true }];
    return change.override ? [{ key: change.key, ...change.override }] : [];
  });
  const deletes = back ? item.changes.filter((c) => !c.override).map((c) => c.key) : [];
  // Use service-scoped overrides so shared project values and authored
  // templates don't move with one customer of a database.
  if (item.changes.length)
    await repos.project.mergeEnvVarScopes(
      projectId,
      scope,
      [{ serviceId: item.id, upserts, deletes }],
      (current) => checkItem(current, item),
    );
  if (item.dependency)
    await repos.service.update(item.id, {
      dependsOn: back ? item.dependency.before : item.dependency.after,
    });
  const current = await repos.project.environmentSnapshot(projectId, scope);
  checkItem(current, item, back ? "before" : "after");
  // A plain restart would keep the old environment. This replaces just this
  // container, waits for startup, and refreshes its routes and recorded ID.
  await applyServiceEnvironment(ctx, projectId, item.id);
}

export async function switchRestoreCopy(
  ctx: ExecutionContext,
  restore: BackupRestore,
  action?: { back: boolean; revision: string },
): Promise<RestoreCopyPreview> {
  if (
    !restore.projectId ||
    !restore.serviceId ||
    restore.mode !== "copy" ||
    restore.status !== "succeeded" ||
    !restore.forkServiceId ||
    restore.serviceId === restore.forkServiceId
  )
    throw new ValidationError("Choose a completed restore to a copy.");
  const projectId = restore.projectId;
  const result = await withLiveProjectRuntimeMutation(projectId, async (project) => {
    assertResourceInOrg(project, "Project", ctx.organizationId, projectId);
    assertNotControlPlane(project);
    const row = await repos.backupRestore.findById(restore.id);
    assertResourceInOrg(row, "Restore", ctx.organizationId, restore.id);
    if (
      row.status !== "succeeded" ||
      row.projectId !== projectId ||
      row.serviceId !== restore.serviceId ||
      row.forkServiceId !== restore.forkServiceId ||
      row.meta?.copyServiceId !== row.forkServiceId ||
      row.meta?.sourceServiceId !== row.serviceId
    )
      throw conflict();
    const deployment = await findActiveDeployment(project);
    if (!deployment || deployment.environment !== row.meta.copyEnvironment) throw conflict();
    const scope = deployment.environment;
    const snapshot = await repos.project.environmentSnapshot(projectId, scope);
    const source = snapshot.services.find((s) => s.id === row.serviceId && !s.archivedAt);
    const copy = snapshot.services.find((s) => s.id === row.forkServiceId && !s.archivedAt);
    if (!source || !copy || copy.name !== row.meta.copyName || source.name !== row.meta.sourceName)
      throw conflict();
    const state = row.meta.cutoverState as State;
    const active = state === "cutting_over" || state === "cut_over" || state === "switching_back";
    if (!active && state !== "ready" && state !== "switched_back") throw conflict();
    const journal: Journal = active
      ? JSON.parse(decrypt(String(row.meta._restoreSwitch)))
      : {
          restoreId: row.id,
          environment: scope,
          items: dependentServices(snapshot, source, copy, project.slug),
          applied: [],
        };
    if (
      journal.restoreId !== row.id ||
      journal.environment !== scope ||
      journal.items.some((i) => i.id === source.id || i.id === copy.id)
    )
      throw conflict();
    const current = preview(row, deployment.id, source, copy, state, journal.items);
    if (
      !action ||
      (action.back ? state === "switched_back" || state === "ready" : state === "cut_over")
    )
      return current;
    if (action.revision !== current.revision || (!action.back && state === "switching_back"))
      throw conflict();
    if (!journal.items.length) throw new ValidationError("No dependent services to switch.");
    if ((await repos.deployment.listInFlightByProject(projectId)).length) throw conflict();
    const target = action.back ? source : copy;
    const live = await liveContainerForService(project, deployment, target, { projectId });
    if (!target.enabled || !live.containerId || live.running !== true)
      throw new ValidationError("Start the target service and verify it before switching.");
    // Abandoning a partial cutover must not restart an untouched sibling.
    if (action.back && state === "cutting_over")
      journal.items = journal.items.filter(
        (item) => item.uncertain || journal.applied.includes(item.id),
      );
    const { assertSyncedServiceEnvironment } =
      await import("../services/service-environment-state");
    for (const item of journal.items) {
      const done = journal.applied.includes(item.id);
      const onCopy =
        state === "cut_over" ||
        (state === "cutting_over" && done) ||
        (state === "switching_back" && !done);
      checkItem(snapshot, item, item.uncertain ? undefined : onCopy ? "after" : "before");
      assertExactServiceTargets(snapshot.services, [item.id], "Switch service");
      if (
        deployment.externalSecretPins?.some((pin) => !pin.consumerId || pin.consumerId === item.id)
      )
        throw conflict();
      if (!item.uncertain) await assertSyncedServiceEnvironment(ctx, projectId, item.id);
    }
    const pending = action.back ? "switching_back" : "cutting_over";
    if (state !== pending) journal.applied = [];
    // Persist intent BEFORE mutating anything. A crash leaves a retryable,
    // explicitly incomplete operation even if the last restart was successful.
    await save(row, pending, journal);
    try {
      for (const item of journal.items) {
        if (journal.applied.includes(item.id)) continue;
        // A process loss between changing configuration and recording a
        // successful restart leaves this one service in an uncertain state.
        item.uncertain = true;
        await save(row, pending, journal);
        await applyItem(ctx, projectId, scope, item, action.back);
        delete item.uncertain;
        journal.applied.push(item.id);
        await save(row, pending, journal);
      }
      const confirmed = await repos.project.environmentSnapshot(projectId, scope);
      for (const item of journal.items)
        checkItem(confirmed, item, action.back ? "before" : "after");
      const final = action.back ? "switched_back" : "cut_over";
      await save(row, final, action.back ? undefined : journal);
      return preview(row, deployment.id, source, copy, final, journal.items);
    } catch (error) {
      reportCaughtError(error, "platform/engine/modules/backups/restore-switch");
      throw new AppError(
        "The switch is incomplete. Refresh and check the affected services before retrying.",
        409,
        "RESTORE_SWITCH_INCOMPLETE",
      );
    }
  });
  if (!result) throw conflict();
  return result;
}
