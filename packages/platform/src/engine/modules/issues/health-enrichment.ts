import { ENV_MASK, envSecretValues, mapConcurrent, normalizeTrackedDomain } from "@repo/core";
import { diagnosticPath, redactDiagnosticText, reportCaughtError } from "@repo/core/diagnostics";
import { repos, type Deployment, type Project, type Service } from "@repo/db";
import type { WorkloadHealthSnapshot } from "../monitoring/health-watch";

type VisibleRow = WorkloadHealthSnapshot & {
  serverName: string;
  /** The org's local server has a DB id even though its watcher uses null. */
  analyticsServerId?: string | null;
};

function probeLabel(service?: Service) {
  if (!service?.advanced) return null;
  const check = service.advanced.healthcheck;
  if (!check?.test || check.disable) return null;
  // Compose may already have substituted secrets anywhere in the command, even in the URL path.
  if (service.advanced.interpolatedTaskFields?.includes("healthcheck")) return ENV_MASK;
  const command = (Array.isArray(check.test) ? check.test.join(" ") : check.test)
    .trim().replace(/^CMD(?:-SHELL)?(?:\s+|$)/i, "").replace(/\s+/g, " ");
  if (!command || command === "NONE") return null;

  // Keep only the path, never the authority, query parameters or fragment.
  const path = command.match(/\bhttps?:\/\/[^\s"'/?#]+(\/[^\s"'?#|;&)]*)/i)?.[1]
    ?? command.match(/\b(?:curl|wget)\b.*?\s["']?[\w.-]+(?::\d+)?(\/[^\s"'?#|;&)]*)/i)?.[1];
  const secrets = [...envSecretValues(service.environment), ...envSecretValues(service.buildArgs)];
  if (path) return redactDiagnosticText(diagnosticPath(path), 2048, secrets);
  const label = command.replace(/(\bredis-cli\b.*?\s(?:-a\s*|--pass[= ])|\bmysql(?:admin)?\b.*?\s-p\s*).*/, "$1***");
  return redactDiagnosticText(label, 39, secrets);
}

const serviceKey = (row: VisibleRow) => `${row.projectId}:${row.serviceKey}`;
const projectKey = (row: VisibleRow) => `${row.projectId}:${row.serverId ?? ""}`;

function replicaCount(row: VisibleRow, count: number) {
  if (count > 1) return count;
  if (row.containerId && row.state !== "down") return 1;
  if (!row.containerId && row.state === "down") return 0;
  return null;
}

type MinuteSample = { requests: number; ms: number };

/** Only per-minute totals exist. Estimate P95 by weighting each minute's
 * per-request mean by its traffic, without expanding individual requests. */
function latency(samples: MinuteSample[] | null) {
  if (!samples?.length) return { avgResponseTimeMs: null, p95ResponseTimeMs: null };
  let requests = 0;
  let totalMs = 0;
  for (const sample of samples) {
    requests += sample.requests;
    totalMs += sample.ms * sample.requests;
  }
  samples.sort((a, b) => a.ms - b.ms);
  const rank = Math.ceil(requests * 0.95);
  let seen = 0;
  for (const sample of samples) {
    seen += sample.requests;
    if (seen >= rank) return { avgResponseTimeMs: Math.round(totalMs / requests), p95ResponseTimeMs: Math.round(sample.ms) };
  }
  return { avgResponseTimeMs: null, p95ResponseTimeMs: null };
}

async function readLatencies(rows: VisibleRow[], projectIds: string[]) {
  const domains = await repos.domain.listByProjects(projectIds).catch(error => {
    reportCaughtError(error, "platform/engine/modules/issues/health-enrichment");
    return null;
  });
  const groups = new Map<string, MinuteSample[] | null>();
  const sources = new Map<string, { serverId: string; domain: string; groups: Set<string> }>();
  for (const row of rows) {
    const group = projectKey(row);
    if (groups.has(group)) continue;
    groups.set(group, []);
    const { analyticsServerId: serverId = row.serverId } = row;
    if (!serverId) continue;
    for (const { hostname } of domains?.get(row.projectId) ?? []) {
      const domain = normalizeTrackedDomain(hostname);
      if (!domain) continue;
      const key = `${serverId}:${domain}`;
      const source = sources.get(key) ?? { serverId, domain, groups: new Set<string>() };
      source.groups.add(group);
      sources.set(key, source);
    }
  }

  // queryBuckets includes both endpoints. Read the last 1,440 complete minutes.
  const now = Math.floor(Date.now() / 60_000);
  await mapConcurrent([...sources.values()], 4, async ({ serverId, domain, groups: targets }) => {
    try {
      const buckets = await repos.analytics.queryBuckets({ serverId, domain, fromMinute: now - 1440, toMinute: now - 1 });
      const samples = buckets.filter(bucket => bucket.requests > 0).map(({ requests, responseTime }) => ({
        requests, ms: responseTime * 1000 / requests,
      }));
      for (const target of targets) groups.get(target)?.push(...samples);
    } catch (error) {
      reportCaughtError(error, "platform/engine/modules/issues/health-enrichment");
      // Do not present a partial subset of a project's domains as its full latency.
      for (const target of targets) groups.set(target, null);
    }
  });
  return new Map([...groups].map(([key, samples]) => [key, latency(samples)]));
}

export async function enrichWorkloadHealthRows(organizationId: string, visible: VisibleRow[]) {
  const scoped = visible.filter(row => row.organizationId === organizationId);
  if (!scoped.length) return [];

  const wanted = new Set(scoped.map(row => row.projectId));
  const projects = new Map<string, Project>();
  const perPage = 1000;
  for (let page = 1; projects.size < wanted.size; page++) {
    const { rows, total } = await repos.project.listByOrganization(organizationId, { page, perPage });
    for (const project of rows) {
      if (wanted.has(project.id) && project.organizationId === organizationId) projects.set(project.id, project);
    }
    if (rows.length < perPage || page * perPage >= total) break;
  }
  if (!projects.size) return [];

  const rows = scoped.filter(row => projects.has(row.projectId));
  const counts = new Map<string, number>();
  const deploymentIds = new Set<string>();
  for (const row of rows) {
    const key = serviceKey(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (row.deploymentId) deploymentIds.add(row.deploymentId);
  }
  for (const project of projects.values()) {
    if (project.activeDeploymentId) deploymentIds.add(project.activeDeploymentId);
  }

  const projectIds = [...projects.keys()];
  const [services, latencies, deployments] = await Promise.all([
    repos.service.listByProjects(projectIds),
    readLatencies(rows, projectIds),
    Promise.all([...deploymentIds].map(id => repos.deployment.findById(id))),
  ]);
  const byId = new Map<string, Deployment>();
  for (const dep of deployments) {
    if (dep?.organizationId === organizationId) byId.set(dep.id, dep);
  }
  return rows.map(({ analyticsServerId, ...row }) => {
    const project = projects.get(row.projectId)!;
    const service = services.get(row.projectId)?.find(service => service.id === (row.serviceId ?? row.serviceKey));
    const deployment = byId.get(row.deploymentId) ?? byId.get(project.activeDeploymentId ?? "");
    const version = deployment?.projectId === row.projectId ? deployment : null;
    return {
      ...row,
      environmentType: project.environmentType,
      deploymentVersion: version?.version ?? null,
      releaseVersion: version?.releaseVersion ?? null,
      healthCheckPath: probeLabel(service),
      replicaCount: replicaCount(row, counts.get(serviceKey(row))!),
      ...latencies.get(projectKey(row)),
    };
  });
}
