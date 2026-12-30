import { serverSecurityOverview } from "./host-security";
import { env } from "../../config/env";
import {
  domainExposureRisk,
  type AdvisoryFeedResult,
  type DomainExposureItem,
  type SecurityExposureOverview,
  type SecurityOverview,
} from "@repo/contracts";
import { repos, type Project } from "@repo/db";
import type { ExecutionContext } from "../../../context";
import { listAuthorizedProjects } from "../../lib/authorized-projects";
import { isControlPlaneProject } from "../../lib/resource-access";
import { getAdvisoryFeed, type AdvisoryFeedState } from "./advisory-feed";
import { securityProbeKey, type SecurityInventory } from "./security-inventory";
import { securityObservationDue } from "./security-freshness";
import { buildProjectSecurityResult } from "./security-status";
import { annotateSecurityRefreshState } from "./security-refresh-state";
import { annotateSecurityRefreshAvailability } from "./security-refresh-availability";

async function domainExposureOverview(projects: Project[]): Promise<SecurityExposureOverview> {
  const projectIds = projects.map((project) => project.id);
  const [domains, protections] = await Promise.all([
    repos.domain.listByProjects(projectIds),
    repos.routeProtection.listByProjects(projectIds),
  ]);
  const now = Date.now();
  const ranked: { item: DomainExposureItem; rank: number }[] = [];
  let publicProductionCount = 0;
  let expiringSoonCount = 0;
  let invalidTlsCount = 0;
  let protectedCount = 0;
  for (const project of projects) {
    const byHost = new Map((protections.get(project.id) ?? []).map((row) => [row.hostname, row]));
    for (const domain of domains.get(project.id) ?? []) {
      if (domain.status === "removing") continue;
      const rp = byHost.get(domain.hostname);
      let protection: DomainExposureItem["protection"] = "public";
      let protectionStatus: DomainExposureItem["protectionStatus"] = "none";
      if (rp?.enabled) {
        if (rp.mode === "forward_auth") protection = "forward_auth";
        else if (rp.hasSecret) protection = "password";
        protectionStatus =
          rp.hasSecret && rp.revision === rp.appliedRevision && rp.mode !== null
            ? "applied"
            : "pending";
      }
      const item: DomainExposureItem = {
        domainId: domain.id,
        hostname: domain.hostname,
        projectId: project.id,
        projectName: project.name,
        environmentType: project.environmentType,
        isPrimary: domain.isPrimary,
        verified: domain.verified,
        status: domain.status,
        protection,
        protectionStatus,
        sslStatus: domain.sslStatus,
        sslIssuer: domain.sslIssuer,
        sslExpiresAt: domain.sslExpiresAt?.toISOString() ?? null,
        externalIngress: domain.externalIngress,
        manualSsl: domain.manualSsl,
        redirectTo: domain.redirectTo,
      };
      const { publicProduction, invalidTls, expiringSoon } = domainExposureRisk(item, now);
      if (publicProduction) publicProductionCount++;
      if (invalidTls) invalidTlsCount++;
      if (expiringSoon) expiringSoonCount++;
      if (protection !== "public") protectedCount++;
      let rank = protection === "public" ? 3 : 4;
      if (invalidTls) rank = 0;
      else if (expiringSoon) rank = 1;
      else if (publicProduction) rank = 2;
      ranked.push({ item, rank });
    }
  }
  ranked.sort((a, b) => a.rank - b.rank || a.item.hostname.localeCompare(b.item.hostname));
  return {
    domains: ranked.map(({ item }) => item),
    publicProductionCount,
    expiringSoonCount,
    invalidTlsCount,
    protectedCount,
  };
}

/** Read current observations only. The existing scheduler owns bounded runtime inspection. */
export async function securityOverview(
  ctx: ExecutionContext,
  feed: AdvisoryFeedState,
): Promise<SecurityOverview> {
  const [checksEnabled, authorized] = await Promise.all([
    repos.securityAdvisory.checksEnabled(ctx.organizationId),
    listAuthorizedProjects(ctx, ctx.organizationId),
  ]);
  const projects = authorized.filter((p) => !p.deletionInProgress && !isControlPlaneProject(p));
  const [exposure, observations] = await Promise.all([
    domainExposureOverview(projects),
    checksEnabled ? repos.securityAdvisory.listByOrganization(ctx.organizationId) : [],
  ]);
  const overview: SecurityOverview = {
    checksEnabled,
    exposure,
    projects: [],
    pendingProjects: 0,
    unknownProjects: 0,
  };
  if (!checksEnabled) return overview;
  const [scan, job, servers] = await Promise.all([
    repos.securityAdvisory.scanState(ctx.organizationId),
    repos.job.findByKey("security:advisories"),
    serverSecurityOverview(ctx, feed),
  ]);
  overview.scan = {
    status:
      scan?.status === "running" && Date.now() - scan.startedAt.getTime() > 5 * 60_000
        ? "interrupted"
        : (scan?.status ?? "pending"),
    startedAt: scan?.startedAt.toISOString() ?? null,
    finishedAt: scan?.finishedAt?.toISOString() ?? null,
    schedule: job?.cronExpression ?? "*/5 * * * *",
    schedulerEnabled: job?.enabled ?? true,
    runsWhileAppOpen: env.DEPLOY_MODE === "desktop",
  };
  overview.servers = servers;
  const stored = new Map(observations.map((row) => [row.projectId, row]));
  const probeKey = securityProbeKey(feed.security?.advisories ?? []);
  // Filter permissions before reading service names or returning any findings/counts.
  for (const project of projects) {
    const row = stored.get(project.id);
    if (!project.activeDeploymentId && !row?.autoRefresh) continue;
    let inventory = row?.inventory as SecurityInventory | null | undefined;
    if (
      !inventory ||
      row?.deploymentId !== project.activeDeploymentId ||
      inventory.deploymentId !== project.activeDeploymentId ||
      inventory.probeKey !== probeKey
    ) {
      overview.pendingProjects++;
      inventory = {
        deploymentId: project.activeDeploymentId,
        images: [],
        runtimes: [],
        unknownServices: [null],
        checkedAt: null,
      };
    } else if (securityObservationDue(row)) {
      overview.pendingProjects++;
    } else if (inventory.unknownServices.length) {
      overview.unknownProjects++;
    }
    const result = buildProjectSecurityResult(
      project.id,
      inventory,
      feed,
      row?.autoRefresh ?? false,
      new Map(),
    );
    if (securityObservationDue(row))
      result.findings.forEach((f) => {
        f.canRefresh = false;
      });
    overview.projects.push({ ...result, name: project.name, workspaceId: project.workspaceId });
  }
  const services = await repos.service.listByProjects(
    overview.projects.filter((p) => p.findings.length).map((p) => p.projectId),
  );
  for (const project of overview.projects) {
    const names = new Map((services.get(project.projectId) ?? []).map((s) => [s.id, s.name]));
    for (const finding of project.findings)
      finding.serviceName = finding.serviceId ? (names.get(finding.serviceId) ?? null) : null;
    if (project.findings.some((finding) => finding.canRefresh))
      await annotateSecurityRefreshAvailability(
        ctx,
        project,
        stored.get(project.projectId)?.inventory as SecurityInventory | undefined,
        feed.security?.advisories ?? [],
      );
    await annotateSecurityRefreshState(project);
  }
  return overview;
}

/** Public feed stays shared; inventory is assembled separately for the caller's workspace. */
export async function organizationAdvisories(ctx: ExecutionContext): Promise<AdvisoryFeedResult> {
  const feed = await getAdvisoryFeed(ctx);
  return { ...feed, overview: await securityOverview(ctx, feed) };
}
