import { deploymentBelongsToProject } from "@repo/core";
import { reportCaughtError } from "@repo/core/diagnostics";
import { isRecord, type ProjectChangeReceipt, type ProjectRuntimeInsights } from "@repo/contracts";
import { repos, type Deployment, type Project } from "@repo/db";
import type { ExecutionContext } from "@repo/platform";
import { findActiveDeployment } from "../../lib/active-deployment";
import { checkPermissionOnResource } from "../../lib/authorization";
import { isAuditClientId, isAuditSource } from "../../lib/operation-source";
import { assertResourceInOrg, isControlPlaneProject } from "../../lib/resource-access";

const HOUR = 60 * 60_000;
const TERMINAL_DEPLOYMENT_EVENTS = [
  "deployment.succeeded",
  "deployment.failed",
  "deployment.cancelled",
  "deployment.no_changes",
] as const;
const TERMINAL_DEPLOYMENT_EVENT_SET = new Set<string>(TERMINAL_DEPLOYMENT_EVENTS);
type EnvChange = { serviceId: string | null; updatedAt: Date };
type Service = { id: string; name: string; enabled: boolean };
type Release = Pick<Deployment, "id" | "createdAt" | "status">;
type AuditRow = Pick<Awaited<ReturnType<typeof repos.auditEvent.listByOrganization>>["rows"][number],
  "id" | "eventType" | "resourceId" | "resourceType" | "source" | "sourceClientId" | "createdAt" | "after">;

export function pendingRestartState(
  active: { createdAt: Date; deployedAt?: Date; meta?: unknown } | undefined,
  changes: EnvChange[],
  services: Service[],
) {
  // Same snapshot clock as env-drift. Pinning and applying one service also
  // write deployment.updatedAt, but don't refresh the other containers.
  const anchor = active?.deployedAt ?? active?.createdAt;
  const applied = isRecord(active?.meta) ? active.meta.serviceEnvironmentApplied : null;
  const pending = new Set<EnvChange>();
  const enabled = services.filter(service => service.enabled);
  const rows = enabled.map(service => {
    const entry = isRecord(applied) ? applied[service.id] : null;
    const time = isRecord(entry) && typeof entry.appliedAt === "string" ? Date.parse(entry.appliedAt) : NaN;
    const cutoff = anchor && Number.isFinite(time) && time > anchor.getTime() ? new Date(time) : anchor;
    let pendingCount = 0;
    for (const change of changes) {
      if (cutoff && change.updatedAt > cutoff && (change.serviceId === null || change.serviceId === service.id)) {
        pendingCount++;
        pending.add(change);
      }
    }
    return { serviceId: service.id, serviceName: service.name, pendingRestart: pendingCount > 0, pendingCount };
  });
  if (anchor && !services.length) {
    for (const change of changes) {
      if (change.serviceId === null && change.updatedAt > anchor) pending.add(change);
    }
  }
  const latest = changes.reduce<Date | null>((max, row) => !max || row.updatedAt > max ? row.updatedAt : max, null);
  return {
    pendingRestart: pending.size > 0, pendingCount: pending.size, services: rows,
    activeDeployedAt: anchor?.toISOString() ?? null, latestEnvUpdatedAt: latest?.toISOString() ?? null,
  };
}

/** Legacy writes use project.updated + action or project:service:write + operation. */
export function changeReceipt(row: AuditRow): ProjectChangeReceipt | null {
  const { eventType, resourceId, resourceType } = row;
  if (!resourceId) return null;
  const after = isRecord(row.after) ? row.after : {};
  const action = after.action ?? after.operation;
  if (
    after.revealedEnvKeys ||
    action === "envVars.reveal" ||
    TERMINAL_DEPLOYMENT_EVENT_SET.has(eventType) ||
    /[.:](read|list|reveal)$/.test(eventType)
  ) return null;
  let summary: ProjectChangeReceipt["summary"];
  if (/^env[.:]/.test(eventType) || (typeof action === "string" && /^(envVars|env)\./.test(action))) {
    summary = "environment";
  } else if (/^deployment[.:]/.test(eventType)) {
    summary = /[.:]promote$/.test(eventType) ? "promote"
      : /[.:](rollback|rolled-back)$/.test(eventType) ? "rollback" : "deployment";
  } else if (/^(project:)?service[.:]/.test(eventType)) {
    summary = "service";
  } else if (/^project[.:]/.test(eventType)) {
    summary = "project";
  } else return null;
  return {
    id: row.id, summary, resourceId, createdAt: row.createdAt.toISOString(),
    ...(resourceType === "deployment" && { deploymentId: resourceId }),
    source: isAuditSource(row.source) ? row.source : null,
    sourceClientId: isAuditClientId(row.sourceClientId) ? row.sourceClientId : null,
    sourceClientName: null,
  };
}

export function correlateChanges(
  openedAt: Date | undefined, activeId: string | null, deployments: Release[], receipts: ProjectChangeReceipt[],
): ProjectRuntimeInsights["recentChangeCorrelation"] {
  if (!openedAt) return null;
  const end = openedAt.getTime();
  const releases = deployments
    .filter(d => (d.status === "ready" || d.status === "partial_failure") && d.createdAt <= openedAt)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  const latest = releases[0];
  const audit = receipts
    .filter(row => row.summary !== "project" && Date.parse(row.createdAt) <= end)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  // Prefer signed attribution on a tie. A deployment on its own has no known caller.
  const change: ProjectChangeReceipt | undefined = latest && (!audit || latest.createdAt.getTime() > Date.parse(audit.createdAt))
    ? { id: latest.id, resourceId: latest.id, summary: "deployment", deploymentId: latest.id,
        createdAt: latest.createdAt.toISOString(), source: null, sourceClientId: null, sourceClientName: null }
    : audit;
  if (!change) return null;
  const delta = end - Date.parse(change.createdAt);
  if (delta > HOUR) return null;
  const deploymentId = change.deploymentId ?? latest?.id;
  const previous = releases.find(d => d.id !== deploymentId && d.status === "ready" &&
    (!change.deploymentId || latest?.id === deploymentId));
  return {
    ...change, deploymentId, previousDeploymentId: previous?.id,
    minutesBefore: Math.floor(delta / 60_000),
    rollbackEligible: !!previous && deploymentId === activeId,
  };
}

async function projectReceipts(organizationId: string, projectId: string, openedAt?: Date) {
  const receipts: ProjectChangeReceipt[] = [];
  let cursor: string | undefined = "";
  do {
    const page = await repos.auditEvent.listByOrganization(organizationId, {
      projectId, cursor, limit: 20,
      excludeEventTypes: [
        "project:read", "project:service:read", "service:read", "deployment:read", "env:read",
        ...TERMINAL_DEPLOYMENT_EVENTS,
      ],
      ...(openedAt && { from: new Date(openedAt.getTime() - HOUR), to: openedAt }),
    });
    for (const row of page.rows) {
      const receipt = changeReceipt(row);
      if (!receipt || (openedAt && receipt.summary === "project")) continue;
      receipts.push(receipt);
      if (receipts.length >= (openedAt ? 1 : 3)) return receipts;
    }
    cursor = page.pageInfo?.hasNextPage ? page.pageInfo.endCursor : undefined;
  } while (cursor);
  return receipts;
}

async function incidentReleases(project: Project, active: Deployment, openedAt: Date) {
  const releases: Release[] = [];
  // An incident can predate the newest history page. Stop at the first ready
  // predecessor rather than treating a newer, rolled-back release as the target.
  for (let page = 1; ; page++) {
    const { rows, total, perPage } = await repos.deployment.listByProject(project.id, { page, perPage: 20, status: "success" });
    for (const row of rows) {
      if (row.status !== "ready" || row.createdAt > openedAt || !deploymentBelongsToProject(project, row)) continue;
      releases.push({ id: row.id, status: row.status, createdAt: row.createdAt });
      if (releases.length === 2) break;
    }
    if (releases.length === 2 || !rows.length || page * perPage >= total) break;
  }
  if (!releases.some(row => row.id === active.id)) releases.push(active);
  return releases;
}

async function attachClientNames(changes: ProjectChangeReceipt[]) {
  const ids = new Set(changes.map(row => row.sourceClientId));
  const oauth = [...ids].flatMap(id => id?.startsWith("oauth:") ? [id.slice(6)] : []);
  const pat = [...ids].flatMap(id => id?.startsWith("pat:") ? [id.slice(4)] : []);
  const withoutNames = (error: unknown) => {
    reportCaughtError(error, "platform/engine/modules/deployments/change-correlation");
    return [];
  };
  const [apps, tokens] = await Promise.all([
    oauth.length ? repos.oauth.listApplicationsByClientIds(oauth).catch(withoutNames) : [],
    pat.length ? repos.personalAccessToken.listNamesByIds(pat).catch(withoutNames) : [],
  ]);
  const names = new Map<string, string>();
  for (const app of apps) names.set(`oauth:${app.clientId}`, app.name);
  for (const token of tokens) names.set(`pat:${token.id}`, token.name);
  for (const row of changes) row.sourceClientName = names.get(row.sourceClientId ?? "") ?? null;
}

export async function projectRuntimeInsights(ctx: ExecutionContext, projectId: string): Promise<ProjectRuntimeInsights> {
  const project = await repos.project.findById(projectId);
  assertResourceInOrg(project, "Project", ctx.organizationId, projectId);
  const [active, canAudit, services] = await Promise.all([
    findActiveDeployment(project),
    checkPermissionOnResource(ctx, { resourceType: "audit", resourceId: "*", action: "read" }),
    repos.service.listByProject(projectId),
  ]);
  const environment = active?.environment ?? "production";
  const [changes, incidents, recentChanges] = await Promise.all([
    repos.project.listEnvVarChangeMeta(projectId, environment),
    active ? repos.serviceIncident.listOpenForActiveProjects([{
      id: projectId, organizationId: ctx.organizationId, activeDeploymentId: active.id,
    }]) : [],
    canAudit ? projectReceipts(ctx.organizationId, projectId) : [],
  ]);
  const openedAt = incidents.sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime())[0]?.openedAt;
  const [releases, suspects] = await Promise.all([
    openedAt && active ? incidentReleases(project, active, openedAt) : [],
    openedAt && canAudit ? projectReceipts(ctx.organizationId, projectId, openedAt) : [],
  ]);
  const activeDeploymentId = active?.id ?? null;
  const recentChangeCorrelation = correlateChanges(openedAt, activeDeploymentId, releases, suspects);
  if (recentChangeCorrelation?.rollbackEligible) {
    recentChangeCorrelation.rollbackEligible = !isControlPlaneProject(project) &&
      await checkPermissionOnResource(ctx, {
        resourceType: "deployment", resourceId: recentChangeCorrelation.previousDeploymentId!, action: "admin",
      });
  }
  await attachClientNames(recentChangeCorrelation ? [...recentChanges, recentChangeCorrelation] : recentChanges);
  return {
    activeDeploymentId, environment, ...pendingRestartState(active, changes, services),
    recentChanges, recentChangeCorrelation,
  };
}
