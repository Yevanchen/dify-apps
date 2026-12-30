"use client";

/** Workspace security findings and local operator announcements for Dify Apps. */

import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  parseManifest,
  matchAdvisories,
  type AdvisoryMode,
  type AdvisoryManifest,
  type LatestRelease,
  type Advisory,
  type UpdateState,
} from "@repo/core";
import { useDeploymentInfo } from "@/hooks/useDeploymentInfo";
import { domainExposureRisk, type AdvisoryFeedResult, type SecurityOverview } from "@repo/contracts";
import { useCloudResourceKey } from "@/context/CloudResourceContext";
import { getApiRequestScopeVersion } from "@/lib/api/client";
import { updatesApi } from "@/lib/api/updates";
import { getRestApiBaseUrl } from "@/lib/api/urls";

const LS_DISMISSED = "openship_dismissed_advisories";

// The header and Settings can both consume this hook. A dismissal belongs to
// the app session, so a remount or an in-flight refresh must not undo it.
const EMPTY_DISMISSALS: ReadonlySet<string> = new Set();
let sessionDismissals = EMPTY_DISMISSALS;
const dismissalListeners = new Set<() => void>();
const getSessionDismissals = () => sessionDismissals;
const getServerDismissals = () => EMPTY_DISMISSALS;
function subscribeDismissals(listener: () => void) {
  dismissalListeners.add(listener);
  return () => {
    dismissalListeners.delete(listener);
  };
}

function isDesktop(): boolean {
  return typeof window !== "undefined" && !!window.desktop?.isDesktop;
}

async function readDismissed(): Promise<string[]> {
  const cfg = isDesktop() ? window.desktop?.config : undefined;
  try {
    const ids = cfg
      ? await cfg.get<string[] | undefined>("dismissedAdvisoryIds")
      : JSON.parse(localStorage.getItem(LS_DISMISSED) ?? "[]");
    return Array.isArray(ids) ? ids : [];
  } catch (error) {
    observeCaughtError(error, "dashboard/components/updates/useUpdates");
    return [];
  }
}

async function persistDismissed(id: string): Promise<void> {
  const ids = await readDismissed();
  if (ids.includes(id)) return;
  const cfg = isDesktop() ? window.desktop?.config : undefined;
  if (cfg) await cfg.set("dismissedAdvisoryIds", [...ids, id]);
  else localStorage.setItem(LS_DISMISSED, JSON.stringify([...ids, id]));
}

// Public feed polling is shared on the backend. This response also contains
// private workload matches: coalesce ONLY within the current account/workspace.
let remoteCache: {
  scope: string;
  promise: Promise<AdvisoryFeedResult | null>;
  checkedAt: number;
  pending: boolean;
} | null = null;
function fetchRemote(scope: string): Promise<AdvisoryFeedResult | null> {
  if (
    remoteCache?.scope === scope &&
    (remoteCache.pending || Date.now() - remoteCache.checkedAt < 5 * 60_000)
  )
    return remoteCache.promise;
  const previous = remoteCache?.scope === scope ? remoteCache.promise : null;
  const promise = updatesApi
    .advisories()
    .then(({ data }) => data)
    .catch(async (error) => {
      observeCaughtError(error, "dashboard/components/updates/useUpdates");
      const cached = await previous;
      if (!cached) return null;
      // Keep a known warning visible offline, with refresh actions disabled.
      return {
        ...cached,
        stale: true,
        overview: cached.overview && {
          ...cached.overview,
          servers: cached.overview.servers?.map((server) => ({
            ...server,
            feedStale: true,
            findings: server.findings.map((f) => ({ ...f, canPatch: false, canReboot: false })),
          })),
          projects: cached.overview.projects.map((project) => ({
            ...project,
            feedStale: true,
            findings: project.findings.map((finding) => ({ ...finding, canRefresh: false })),
          })),
        },
      };
    })
    .finally(() => {
      entry.pending = false;
      entry.checkedAt = Date.now();
    });
  const entry = { scope, checkedAt: 0, pending: true, promise };
  remoteCache = entry;
  return promise;
}

const refreshListeners = new Set<(resourceKey: string) => void>();
const queuedRefreshes = new Set<string>();
export function refreshConsumers(resourceKey: string) {
  if (queuedRefreshes.has(resourceKey)) return;
  queuedRefreshes.add(resourceKey);
  queueMicrotask(() => {
    queuedRefreshes.delete(resourceKey);
    const scope = `${resourceKey}:${getApiRequestScopeVersion()}`;
    // Consent/check mutations must supersede reads started before the mutation.
    // Keep the old snapshot only as an offline warning fallback.
    if (remoteCache?.scope === scope)
      remoteCache = { ...remoteCache, pending: false, checkedAt: 0 };
    for (const listener of refreshListeners) listener(resourceKey);
  });
}

const deploymentChecks = new Map<string, Promise<void>>();
/** A successful deploy is a reason to recheck, never proof that an advisory is fixed. */
export function refreshSecurityAfterDeployment(
  resourceKey: string,
  projectId: string,
  deploymentId: string,
): Promise<void> {
  const version = getApiRequestScopeVersion();
  const scope = `${resourceKey}:${version}`;
  if (remoteCache?.scope !== scope) return Promise.resolve();
  const key = `${scope}:${projectId}:${deploymentId}`;
  const pending = deploymentChecks.get(key);
  if (pending) return pending;
  const snapshot = remoteCache.promise;
  const current = () => version === getApiRequestScopeVersion() && remoteCache?.scope === scope;
  const task = (async () => {
    const feed = await snapshot;
    if (!current()) return;
    const project = feed?.overview.projects.find((item) => item.projectId === projectId);
    if (!project || (!project.findings.length && project.checkedAt && !project.autoRefresh)) return;
    if (project.deploymentId === deploymentId && project.checkedAt) return;
    // This read reuses the backend's deployment-keyed inventory. Replays of a
    // completed build do not rerun version commands on the same container.
    const { data } = await updatesApi.security(projectId);
    if (current() && data.projectId === projectId && data.deploymentId === deploymentId)
      refreshConsumers(resourceKey);
  })()
    .catch((error) => {
      observeCaughtError(error, "dashboard/components/updates/deployment-security-check");
    })
    .finally(() => {
      deploymentChecks.delete(key);
    });
  deploymentChecks.set(key, task);
  return task;
}

const EMPTY_OVERVIEW: SecurityOverview = { projects: [], pendingProjects: 0, unknownProjects: 0 };
interface RuntimeAdvisory extends Advisory {
  projects: SecurityOverview["projects"];
  servers?: SecurityOverview["servers"];
  manualReview?: boolean;
}
function runtimeNotices(overview: SecurityOverview, scope: string): RuntimeAdvisory[] {
  const notices = new Map<string, RuntimeAdvisory>();
  for (const project of overview.projects)
    for (const finding of project.findings) {
      if (!project.feedStale && finding.refresh && finding.refresh.status !== "failed") continue;
      const id = `runtime:${scope}:${finding.id}:${finding.revision}`;
      const existing = notices.get(id);
      if (existing) {
        const affected = existing.projects.find((item) => item.projectId === project.projectId);
        if (affected) affected.findings.push(finding);
        else existing.projects.push({ ...project, findings: [finding] });
        continue;
      }
      notices.set(id, {
        id,
        projects: [{ ...project, findings: [finding] }],
        title: finding.title,
        message: finding.message,
        severity:
          finding.severity === "critical" || finding.severity === "high"
            ? "critical"
            : "recommended",
        announce: true,
        affects: "*",
        action: { kind: "open-url", label: "Read advisory", url: finding.url },
      });
    }
  for (const server of overview.servers ?? [])
    for (const finding of server.findings) {
      const id = `runtime:${scope}:host:${finding.id}:${finding.revision}`;
      const existing = notices.get(id);
      if (existing) {
        existing.servers?.push({ ...server, findings: [finding] });
        continue;
      }
      notices.set(id, {
        id,
        projects: [],
        servers: [{ ...server, findings: [finding] }],
        title: finding.title,
        message: finding.message,
        severity:
          finding.severity === "critical" || finding.severity === "high"
            ? "critical"
            : "recommended",
        announce: true,
        affects: "*",
        action: { kind: "open-url", label: "Read advisory", url: finding.url },
      });
    }
  for (const notice of notices.values()) {
    if (
      !notice.servers?.length &&
      notice.projects.length &&
      notice.projects.every((project) =>
        project.findings.every(
          (finding) =>
            finding.manualReviewRequired &&
            finding.confidence === "possible" &&
            finding.severity === "low",
        ),
      )
    ) {
      // Preserve the upstream risk severity in evidence, but do not rank an
      // unverified configuration review above an observed vulnerable runtime.
      notice.severity = "info";
      notice.manualReview = true;
    }
  }
  return [...notices.values()];
}

// Operator announcements for Desktop and self-hosted instances. Managed Cloud's
// Monitoring page uses verified workload-security notices, so it skips this feed.
async function fetchNotices(): Promise<AdvisoryManifest> {
  try {
    const res = await fetch(`${getRestApiBaseUrl()}/notices`, {
      headers: { Accept: "application/json" },
      credentials: "include",
    });
    if (!res.ok) return { advisories: [] };
    return parseManifest(await res.json());
  } catch (diagnosticFailure) {
    observeCaughtError(diagnosticFailure, "dashboard/components/updates/useUpdates");
    return { advisories: [] };
  }
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, recommended: 1, info: 2 };

export interface UseUpdates {
  state: Omit<UpdateState, "changelogUrl" | "latestChangelogUrl"> | null;
  latest: LatestRelease | null;
  securityOverview: SecurityOverview;
  runtimeAdvisories: RuntimeAdvisory[];
  affectedResourceCount: number;
  exposureAttentionCount: number;
  /** null while loading; false when no trustworthy snapshot is available. */
  securityAvailable: boolean | null;
  desktop: boolean;
  mode: AdvisoryMode;
  dismissAdvisory: (id: string) => void;
  reload: () => void;
  /** Refresh from the backend, preserving its GitHub cadence and backoff. */
  refresh: () => void;
}

export function useUpdates(): UseUpdates {
  const deployInfo = useDeploymentInfo();
  const dismissed = useSyncExternalStore(
    subscribeDismissals,
    getSessionDismissals,
    getServerDismissals,
  );
  const resourceKey = useCloudResourceKey();
  const scope = `${resourceKey}:${getApiRequestScopeVersion()}`;
  const identity = useRef(resourceKey);
  identity.current = resourceKey;
  const generation = useRef(0);
  const [result, setResult] = useState<{
    scope: string;
    currentVersion: string;
    advisories: Advisory[];
    overview: SecurityOverview;
    securityAvailable: boolean;
  } | null>(null);
  const currentResult = result?.scope === scope ? result : null;
  const securityOverview = currentResult?.overview ?? EMPTY_OVERVIEW;
  const runtimeAdvisories = runtimeNotices(securityOverview, resourceKey);
  const attention = new Set<string>();
  const now = Date.now();
  for (const item of securityOverview.exposure?.domains ?? []) {
    const { publicProduction, tlsAttention } = domainExposureRisk(item, now);
    if (publicProduction || tlsAttention) attention.add(item.domainId);
  }

  const mode: AdvisoryMode = isDesktop()
    ? "desktop"
    : deployInfo?.selfHosted
      ? "selfhosted"
      : "cloud";

  const load = useCallback(async () => {
    if (!deployInfo && !isDesktop()) return;
    const request = ++generation.current;
    const requestScope = getApiRequestScopeVersion();
    const requestKey = `${resourceKey}:${requestScope}`;
    const isCurrent = () =>
      request === generation.current &&
      identity.current === resourceKey &&
      requestScope === getApiRequestScopeVersion();
    const current =
      isDesktop() && window.desktop?.app
        ? await window.desktop.app.version().catch((error) => {
            observeCaughtError(error, "dashboard/components/updates/useUpdates");
            return null;
          })
        : (deployInfo?.version ?? null);
    if (!isCurrent()) return;
    const [savedDismissals, remote, notices] = await Promise.all([
      readDismissed(),
      fetchRemote(requestKey),
      mode === "cloud" ? Promise.resolve({ advisories: [] }) : fetchNotices(),
    ]);
    if (!isCurrent()) return;
    // Enterprise images have their own release lifecycle. Never compare the
    // installed version with upstream releases, even from a cached or older API.
    const overview = remote?.overview ?? EMPTY_OVERVIEW;
    const advisories = [
      ...(current ? matchAdvisories(current, notices, mode) : []),
      ...runtimeNotices(overview, resourceKey),
    ]
      .filter((a) => a.action?.kind !== "update")
      .filter((a) => a.severity === "critical" || !savedDismissals.includes(a.id))
      .filter((a, i, all) => all.findIndex((b) => b.id === a.id) === i)
      .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));
    setResult({
      scope: requestKey,
      currentVersion: current ?? "",
      advisories,
      overview,
      securityAvailable: remote !== null,
    });
  }, [deployInfo?.version, deployInfo?.selfHosted, mode, resourceKey]);

  useEffect(() => {
    const onRefresh = (key: string) => {
      if (key === resourceKey) void load();
    };
    refreshListeners.add(onRefresh);
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, 5 * 60_000);
    return () => {
      refreshListeners.delete(onRefresh);
      generation.current++;
      clearInterval(timer);
    };
  }, [load, resourceKey]);

  const securityUpdateRunning = securityOverview.projects.some((project) =>
    project.findings.some((finding) => finding.refresh && finding.refresh.status !== "failed"),
  );
  useEffect(() => {
    if (!securityUpdateRunning) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") refreshConsumers(resourceKey);
    }, 15_000);
    return () => clearInterval(timer);
  }, [securityUpdateRunning, resourceKey]);

  const dismissAdvisory = useCallback(
    (id: string) => {
      const adv = currentResult?.advisories.find((a) => a.id === id);
      if (!adv || sessionDismissals.has(id)) return;
      sessionDismissals = new Set([...sessionDismissals, id]);
      for (const listener of dismissalListeners) listener();
      // Critical advisories are session-dismiss only (they resurface next launch
      // by design); everything else is remembered so it never nags again.
      // Keep the session choice even if the persistent store is unavailable.
      if (adv.severity !== "critical")
        void persistDismissed(id).catch((diagnosticFailure) => {
          observeCaughtError(diagnosticFailure, "dashboard/components/updates/useUpdates");
        });
    },
    [currentResult],
  );

  const refresh = useCallback(() => {
    refreshConsumers(resourceKey);
  }, [resourceKey]);

  return {
    state: currentResult
      ? {
          currentVersion: currentResult.currentVersion,
          latestVersion: null,
          updateAvailable: false,
          advisories: currentResult.advisories.filter((a) => !dismissed.has(a.id)),
        }
      : null,
    latest: null,
    securityOverview,
    securityAvailable: currentResult?.securityAvailable ?? null,
    runtimeAdvisories,
    exposureAttentionCount: attention.size,
    affectedResourceCount:
      securityOverview.checksEnabled === false
        ? 0
        : securityOverview.projects.filter((project) => project.findings.length > 0).length +
          (securityOverview.servers ?? []).filter((server) => server.findings.length > 0).length,
    desktop: isDesktop(),
    mode,
    dismissAdvisory,
    reload: load,
    refresh,
  };
}
