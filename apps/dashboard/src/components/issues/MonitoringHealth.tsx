"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import {
  getApiErrorMessage,
  issuesApi,
  jobsApi,
  type CurrentHealthScanResult,
  type WorkloadHealthRow,
} from "@/lib/api";
import { timeAgo } from "@/lib/time";
import { useI18n, interpolate } from "@/components/i18n-provider";
import type { Dictionary } from "@/i18n";
import { CHART_TOOLTIP_STYLE } from "@/lib/chart-theme";
import { useRowLink } from "@/components/overview/AlertPanel";
import { Button } from "@/components/ui/button";
import { SkeletonRow } from "@/components/ui/Skeleton";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/toast";
import { getActiveOrganizationId } from "@/lib/api/client";
import type { MonitoringHealthSnapshot } from "@/lib/api/issues";
import { AutomaticMonitoringCard } from "./AutomaticMonitoringCard";

type HealthCopy = Dictionary["issues"]["monitoring"]["health"];
type HealthFilter = "all" | "problems" | WorkloadHealthRow["state"];
type HealthView = "tree" | "flat";

const tone = {
  healthy: { rank: 0, icon: "check-circle", text: "text-success", bg: "bg-success-bg", label: "statusHealthy" },
  unknown: { rank: 1, icon: "help-circle", text: "text-muted-foreground", bg: "bg-muted", label: "statusUnknown" },
  unhealthy: { rank: 2, icon: "warning", text: "text-warning", bg: "bg-warning-bg", label: "statusUnhealthy" },
  crash_loop: { rank: 3, icon: "warning", text: "text-danger", bg: "bg-danger-bg", label: "statusCrashLoop" },
  down: { rank: 3, icon: "server-off", text: "text-danger", bg: "bg-danger-bg", label: "statusDown" },
} as const;

const hasProblem = (row: WorkloadHealthRow) => row.state !== "healthy" && row.state !== "unknown";
const serverKey = (row: WorkloadHealthRow) => `server:${row.serverId ?? row.serverName}`;
const problemLabel = (n: number, copy: HealthCopy) =>
  interpolate(n === 1 ? copy.badgeProblemOne : copy.badgeProblems, { n });

function groupRows(rows: WorkloadHealthRow[], keyOf: (row: WorkloadHealthRow) => string) {
  const groups = new Map<string, WorkloadHealthRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups].map(([key, rows]) => ({ key, rows }));
}

/** Poll the watcher snapshot and stored metadata without probing the containers. */
export function MonitoringHealth() {
  const { t, locale } = useI18n();
  const copy = t.issues.monitoring.health;
  const { toast } = useToast();
  const [rows, setRows] = useState<WorkloadHealthRow[]>([]);
  const [watching, setWatching] = useState<boolean | null>(null);
  const [watcher, setWatcher] = useState<MonitoringHealthSnapshot["watcher"] | null>(null);
  const [capabilities, setCapabilities] = useState<MonitoringHealthSnapshot["capabilities"] | null>(null);
  const [currentScan, setCurrentScan] = useState<CurrentHealthScanResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastRead, setLastRead] = useState<Date>();
  const [enableError, setEnableError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [filter, setFilter] = useState<HealthFilter>("all");
  const [view, setView] = useState<HealthView>("tree");
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  const mounted = useRef(false);
  const pendingRead = useRef<Promise<void> | null>(null);

  const load = useCallback((afterChange = false): Promise<void> => {
    // A mutation needs a read started AFTER it completed; ordinary polls share
    // an in-flight request instead of adding overlapping snapshot requests.
    if (pendingRead.current) {
      return afterChange ? pendingRead.current.then(() => load(true)) : pendingRead.current;
    }
    const organizationId = getActiveOrganizationId();
    const current = () => mounted.current && organizationId === getActiveOrganizationId();
    const request = (async () => {
      try {
        const result = await issuesApi.health();
        if (!current()) return;
        if (!Array.isArray(result.data)) {
          setLoadError(copy.toastLoadFailed);
          return;
        }
        setRows(result.data);
        setLastRead(new Date());
        setWatching(result.watching);
        setWatcher(result.watcher);
        setCapabilities(result.capabilities);
        setCurrentScan(result.currentScan);
        setLoadError(null);
      } catch (err) {
        if (current()) setLoadError(getApiErrorMessage(err, copy.toastLoadFailed));
      } finally {
        if (current()) setLoading(false);
      }
    })();
    pendingRead.current = request;
    void request.finally(() => { if (pendingRead.current === request) pendingRead.current = null; });
    return request;
  }, []);

  useEffect(() => {
    mounted.current = true;
    const refresh = () => { if (document.visibilityState !== "hidden") void load(); };
    refresh();
    const timer = setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const toggleWatching = async () => {
    if (enabling || !watcher?.canManage) return;
    const enabled = !watching;
    setEnabling(true);
    setEnableError(null);
    try {
      await jobsApi.update(watcher.key, { enabled });
      await load(true);
      if (!mounted.current) return;
      toast(
        "success",
        enabled
          ? copy.toastEnabled
          : copy.toastDisabled,
        copy.title,
      );
    } catch (err) {
      if (!mounted.current) return;
      const message = getApiErrorMessage(err, copy.toastChangeFailed);
      setEnableError(message);
      toast("error", message, copy.title);
    } finally {
      if (mounted.current) setEnabling(false);
    }
  };

  const checkHealthNow = async () => {
    if (scanning) return;
    setScanning(true);
    setScanError(null);
    const organizationId = getActiveOrganizationId();
    const current = () => mounted.current && organizationId === getActiveOrganizationId();
    try {
      const result = await issuesApi.scanHealth();
      if (!current()) return;
      setCurrentScan(result.data);
      await load(true);
      if (!current()) return;
      const partial = hasPartialCoverage(result.data);
      toast(
        partial ? "info" : "success",
        partial
          ? copy.toastPartial
          : copy.toastFull,
        copy.title,
      );
    } catch (err) {
      if (!current()) return;
      const message = getApiErrorMessage(err, copy.toastCheckFailed);
      setScanError(message);
      toast("error", message, copy.title);
    } finally {
      if (current()) setScanning(false);
    }
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter === "problems" && row.state === "healthy") return false;
      if (filter !== "all" && filter !== "problems" && row.state !== filter) return false;
      return !q || `${row.projectName} ${row.serviceName} ${row.serverName}`.toLowerCase().includes(q);
    });
  }, [rows, filter, query]);
  const servers = useMemo(() => groupRows(visible, serverKey).map(server => ({
    ...server,
    projects: groupRows(server.rows, row => `${server.key}:project:${row.projectId}`),
  })), [visible]);
  const groupKeys = servers.flatMap(server => [server.key, ...server.projects.map(project => project.key)]);
  const anyCollapsed = groupKeys.some(key => collapsed.has(key));
  const toggleGroup = (key: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const problems = rows.filter(hasProblem).length;
  const metrics = useMemo(() => {
    const counts = { healthy: 0, unhealthy: 0, crash_loop: 0, down: 0, unknown: 0 };
    for (const row of rows) counts[row.state]++;
    const score = rows.length ? Math.round((counts.healthy / rows.length) * 100) : 0;
    const byServer = new Map<string, typeof counts & { name: string }>();
    for (const row of rows) {
      const key = serverKey(row);
      const current = byServer.get(key) ?? { name: row.serverName, healthy: 0, unhealthy: 0, crash_loop: 0, down: 0, unknown: 0 };
      current[row.state]++;
      byServer.set(key, current);
    }
    return {
      counts,
      score,
      serverRows: [...byServer.values()],
    };
  }, [rows]);

  const currentAvailable = capabilities?.current ?? false;
  const newestObservation = rows.reduce<string | null>((latest, row) => {
    if (!latest || new Date(row.observedAt).getTime() > new Date(latest).getTime()) {
      return row.observedAt;
    }
    return latest;
  }, null);
  // A newer automatic observation supersedes coverage from an old manual check.
  const latestManualScan = currentScan && (!newestObservation || currentScan.completedAt >= newestObservation)
    ? currentScan : null;
  const lastCheckedAt = latestManualScan?.completedAt ?? newestObservation;
  const partialCoverage = metrics.counts.unknown > 0 || (latestManualScan ? hasPartialCoverage(latestManualScan) : false);
  const showScore = !partialCoverage && !!lastCheckedAt;
  let summary = interpolate(copy.summaryWatched, { total: rows.length, problems });
  if (loading) summary = copy.summaryLoading;
  else if (scanning) summary = copy.summaryScanning;
  else if (loadError && lastRead) summary = interpolate(t.issues.honesty.stale, {
    time: lastRead.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  });
  else if (loadError || watching === null) summary = copy.summaryError;
  else if (rows.length === 0 && currentScan && partialCoverage) summary = copy.summaryCheckPartial;
  else if (rows.length === 0 && currentScan) summary = copy.summaryCheckEmpty;
  else if (rows.length === 0) summary = copy.summaryRunCheck;
  else if (lastCheckedAt) {
    const statusText = partialCoverage
      ? copy.summaryPartial
      : problems === 0
        ? copy.summaryAllClear
        : interpolate(copy.summaryNeedAttention, { n: problems });
    summary = interpolate(copy.summaryWorkloads, {
      total: rows.length,
      status: statusText,
      when: timeAgo(lastCheckedAt, t),
    });
  }

  return (
    <div className="space-y-4">
      {!loading && watcher && watching !== null && (
        <AutomaticMonitoringCard
          watcher={watcher}
          watching={watching}
          busy={enabling}
          disabled={scanning}
          error={enableError}
          onToggle={() => void toggleWatching()}
        />
      )}

      <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card p-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className={`flex size-9 items-center justify-center rounded-lg ${partialCoverage ? "bg-warning-bg text-warning" : problems > 0 ? "bg-danger-bg text-danger" : rows.length > 0 ? "bg-success-bg text-success" : "bg-primary/10 text-primary"}`}>
            <UiIcon name="activity" className="size-[19px]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold">{copy.title}</h2>
              {!loading && (
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${scanning ? "bg-primary/10 text-primary" : partialCoverage ? "bg-warning-bg text-warning" : problems > 0 ? "bg-danger-bg text-danger" : rows.length > 0 ? "bg-success-bg text-success" : "bg-muted text-muted-foreground"}`}>
                  {loadError ? copy.badgeUnavailable : scanning ? copy.badgeChecking : partialCoverage ? copy.badgePartial : problems > 0 ? problemLabel(problems, copy) : rows.length > 0 ? copy.badgeHealthy : copy.badgeNotChecked}
                </span>
              )}
              {!loading && currentAvailable && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {watching ? copy.badgeAutomatic : copy.badgeOnDemand}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground" aria-live="polite">{summary}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {loadError && lastRead && (
            <Button variant="ghost" size="sm" onClick={() => void load(true)}>{copy.retry}</Button>
          )}
          {!loading && currentAvailable && (
            <Button variant="outline" onClick={() => void checkHealthNow()} disabled={scanning || enabling}>
              <UiIcon name="refresh" className={scanning ? "animate-spin" : ""} />
              {scanning ? copy.checking : copy.checkNow}
            </Button>
          )}
        </div>
      </div>

      {scanError && (
        <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-danger-border bg-danger-bg px-4 py-3 text-sm text-danger">
          <UiIcon name="warning" className="mt-0.5 size-4 shrink-0" />
          <div><p className="font-medium">{copy.scanErrorTitle}</p><p className="mt-0.5 text-xs text-danger/80">{scanError}</p></div>
        </div>
      )}

      {latestManualScan && hasPartialCoverage(latestManualScan) && (
        <div className="flex items-start gap-2.5 rounded-xl border border-warning-border bg-warning-bg px-4 py-3 text-warning">
          <UiIcon name="help-circle" className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="text-sm font-medium">{copy.partialCoverageTitle}</p>
            <p className="mt-0.5 text-xs leading-relaxed">
              {interpolate(copy.partialCoverageDesc, { coverage: coverageText(latestManualScan, copy) })}
            </p>
          </div>
        </div>
      )}

      {loadError && !lastRead && (
        <div role="alert" className="flex flex-col gap-3 rounded-xl border border-danger-border bg-danger-bg px-4 py-3 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <UiIcon name="warning" className="mt-0.5 size-4 shrink-0 text-danger" />
            <div>
              <p className="text-sm font-medium text-danger">{copy.unavailableTitle}</p>
              <p className="mt-0.5 text-xs text-danger/80">{loadError}</p>
            </div>
          </div>
          <button type="button" onClick={() => void load(true)} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-danger-border px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger/10">
            <UiIcon name="refresh" className="size-3.5" /> {copy.retry}
          </button>
        </div>
      )}

      {!loading && rows.length > 0 && (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.35fr)]">
            <div className="rounded-xl border border-border/80 bg-card p-4">
              <div className="mb-2">
                <h3 className="text-[13px] font-semibold text-foreground">{copy.fleetTitle}</h3>
                <p className="text-xs text-muted-foreground">
                  {latestManualScan
                    ? interpolate(copy.currentChecked, { when: timeAgo(latestManualScan.completedAt, t) })
                    : watching === false
                      ? copy.paused
                      : copy.continuous}
                </p>
              </div>
              <div className="grid items-center gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
                <div className="relative h-[180px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={statusSlices(metrics.counts, copy)} dataKey="value" nameKey="label" innerRadius="67%" outerRadius="88%" paddingAngle={2} stroke="var(--color-card)" strokeWidth={3} isAnimationActive={false}>
                        {statusSlices(metrics.counts, copy).map((slice) => <Cell key={slice.key} fill={slice.color} />)}
                      </Pie>
                      <Tooltip contentStyle={CHART_TOOLTIP_STYLE} formatter={(value: unknown, name: unknown) => [Number(value), String(name)]} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className={`text-3xl font-semibold tabular-nums ${!showScore || loadError ? "text-muted-foreground" : metrics.score === 100 ? "text-success" : metrics.score >= 90 ? "text-warning" : "text-danger"}`}>
                      {showScore ? `${metrics.score}%` : "—"}
                    </span>
                    <span className="text-[11px] text-muted-foreground">{copy.scoreHealthy}</span>
                  </div>
                </div>
                <div className="space-y-2.5">{statusSlices(metrics.counts, copy).map((slice) => <div key={slice.key} className="flex items-center gap-2 text-xs"><span className="size-2 rounded-full" style={{ backgroundColor: slice.color }} /><span className="flex-1 text-muted-foreground">{slice.label}</span><span className="font-medium tabular-nums text-foreground">{slice.value}</span></div>)}</div>
              </div>
            </div>

            <div className="rounded-xl border border-border/80 bg-card p-4">
              <div className="mb-3 flex items-end justify-between gap-3"><div><h3 className="text-[13px] font-semibold text-foreground">{copy.byServerTitle}</h3><p className="text-xs text-muted-foreground">{copy.byServerSubtitle}</p></div><span className="text-xs tabular-nums text-muted-foreground">{interpolate(copy.serversCount, { n: metrics.serverRows.length })}</span></div>
              <div style={{ height: Math.max(190, metrics.serverRows.length * 42) }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={metrics.serverRows} layout="vertical" margin={{ top: 4, right: 8, bottom: 4, left: 8 }} barCategoryGap="28%">
                    <XAxis type="number" hide allowDecimals={false} />
                    <YAxis type="category" dataKey="name" width={105} tick={{ fill: "var(--color-muted-foreground)", fontSize: 11 }} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} cursor={{ fill: "var(--color-muted)" }} />
                    <Bar dataKey="healthy" name={copy.statusHealthy} stackId="health" fill="var(--color-success-solid)" radius={[4, 0, 0, 4]} isAnimationActive={false} />
                    <Bar dataKey="unhealthy" name={copy.statusUnhealthy} stackId="health" fill="var(--color-warning-solid)" isAnimationActive={false} />
                    <Bar dataKey="crash_loop" name={copy.statusCrashLoop} stackId="health" fill="var(--color-danger-solid)" isAnimationActive={false} />
                    <Bar dataKey="down" name={copy.statusDown} stackId="health" fill="var(--color-danger)" isAnimationActive={false} />
                    <Bar dataKey="unknown" name={copy.statusUnknown} stackId="health" fill="var(--color-muted-foreground)" radius={[0, 4, 4, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border/80 bg-border/70 sm:grid-cols-5">
            {statusSlices(metrics.counts, copy).map((slice) => (
              <button
                key={slice.key}
                type="button"
                aria-pressed={filter === slice.key}
                onClick={() => setFilter(filter === slice.key ? "all" : slice.key)}
                className={`relative min-w-0 px-3.5 py-3 text-start transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                  filter === slice.key
                    ? "bg-info-bg/50"
                    : "bg-card hover:bg-muted/35"
                }`}
              >
                <span className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: slice.color }} />
                  <span className="truncate">{slice.label}</span>
                </span>
                <span className="block text-2xl font-semibold tabular-nums text-foreground">{slice.value}</span>
                {filter === slice.key && (
                  <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />
                )}
              </button>
            ))}
          </div>
        </>
      )}

      {!loading && rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={copy.searchPlaceholder}
            placeholder={copy.searchPlaceholder}
            className="h-9 min-w-0 grow basis-full rounded-lg border border-border/80 bg-card px-3 text-[13px] outline-none focus:ring-2 focus:ring-primary/20 md:basis-56"
          />
          <Tabs<HealthFilter>
            ariaLabel={copy.filterLabel}
            tabs={[{ key: "all", label: copy.filterAll }, { key: "problems", label: copy.filterProblems }]}
            value={filter}
            onChange={setFilter}
            variant="pills"
            size="sm"
            className="rounded-lg border border-border/80 bg-muted/40 p-0.5"
          />
          <Tabs<HealthView>
            ariaLabel={copy.viewLabel}
            tabs={[{ key: "tree", label: copy.viewTree }, { key: "flat", label: copy.viewFlat }]}
            value={view}
            onChange={setView}
            variant="pills"
            size="sm"
            className="rounded-lg border border-border/80 bg-muted/40 p-0.5"
          />
          {view === "tree" && (servers.length > 1 || servers[0]?.projects.length > 1) && (
            <Button variant="ghost" size="sm" onClick={() => setCollapsed(new Set(anyCollapsed ? [] : groupKeys))}>
              {anyCollapsed ? copy.expandAll : copy.collapseAll}
            </Button>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-border/80 bg-card">
        {loading ? (
          <div role="status" className="space-y-4 p-4">
            <span className="sr-only">{copy.loadingSnapshot}</span>
            <SkeletonRow /><SkeletonRow /><SkeletonRow />
          </div>
        ) : loadError && !lastRead ? null : rows.length === 0 ? (
          <HealthEmptyState watching={watching} currentScan={currentScan} copy={copy} />
        ) : visible.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{copy.emptyFiltered}</p>
        ) : view === "flat" ? (
          <ServiceList rows={visible} flat />
        ) : servers.map(server => (
          <HealthGroup
            key={server.key}
            rows={server.rows}
            expanded={!collapsed.has(server.key)}
            onToggle={() => toggleGroup(server.key)}
          >
            {server.projects.map(project => (
              <HealthGroup
                key={project.key}
                project
                rows={project.rows}
                expanded={!collapsed.has(project.key)}
                onToggle={() => toggleGroup(project.key)}
              >
                <ServiceList rows={project.rows} />
              </HealthGroup>
            ))}
          </HealthGroup>
        ))}
      </div>
    </div>
  );
}

const chipBase = "max-w-full rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground";
const chip = `${chipBase} truncate`;

function ProjectChips({ row }: { row: WorkloadHealthRow }) {
  const { t } = useI18n();
  const copy = t.issues.monitoring.health;
  const environments: Record<string, string> = t.projectSettings.domainExposure.environment;
  const environment = row.environmentType;
  const version = [row.deploymentVersion != null && `v${row.deploymentVersion}`, row.releaseVersion]
    .filter(Boolean).join(" · ");
  const hasP95 = Number.isFinite(row.p95ResponseTimeMs);
  const latency = hasP95 ? row.p95ResponseTimeMs : row.avgResponseTimeMs;
  return (
    <>
      {environment && (
        <span className={chip} dir="auto">
          {Object.hasOwn(environments, environment) ? environments[environment] : environment}
        </span>
      )}
      {version && <span className={chip} dir="ltr" title={version}>{version}</span>}
      <span className={`${chipBase} tabular-nums`} title={copy.latencyHint}>
        {copy.latencyWindow} ·{" "}
        {latency != null && Number.isFinite(latency)
          ? interpolate(hasP95 ? copy.latencyP95 : copy.latencyAvg, { ms: latency })
          : "—"}
      </span>
    </>
  );
}

function ProjectLinks({ row, copy }: { row: WorkloadHealthRow; copy: HealthCopy }) {
  return (
    <div className="flex shrink-0 items-center text-muted-foreground">
      {([
        ["monitoring", "activity", copy.monitoringLink],
        ["logs", "terminal", copy.logsLink],
      ] as const).map(([path, icon, label]) => (
        <Link
          key={path}
          href={`/projects/${row.projectId}/${path}`}
          prefetch={false}
          title={label}
          aria-label={`${label} · ${row.projectName}`}
          className="inline-flex size-8 items-center justify-center rounded-lg hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <UiIcon name={icon} className="size-4" aria-hidden="true" />
        </Link>
      ))}
    </div>
  );
}

function HealthGroup({ rows, project = false, expanded, onToggle, children }: {
  rows: WorkloadHealthRow[];
  project?: boolean;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const copy = useI18n().t.issues.monitoring.health;
  const first = rows[0];
  const worst = rows.reduce((a, b) => tone[b.state].rank > tone[a.state].rank ? b : a);
  const status = tone[worst.state];
  const problems = rows.filter(hasProblem).length;
  const Heading = project ? "h4" : "h3";
  return (
    <section className="border-t border-border/50 first:border-t-0">
      <div className={`flex items-center gap-1 pe-2 ${project ? "bg-muted/15 ps-4 sm:ps-8" : "bg-muted/40 ps-3"}`}>
        <Heading className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="flex w-full items-center gap-2 rounded-lg py-2.5 text-start hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
          >
            <UiIcon name={expanded ? "chevron-down" : "chevron-right"} aria-hidden="true"
              className={`size-3.5 shrink-0 text-muted-foreground ${expanded ? "" : "rtl:rotate-180"}`} />
            <UiIcon name={project ? "folder" : "server"} className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-semibold">{project ? first.projectName : first.serverName}</span>
              {project && <ProjectChips row={first} />}
              <span className={`ms-auto flex items-center gap-1 text-xs font-medium ${status.text}`}>
                <span className="size-1.5 shrink-0 rounded-full bg-current" />
                {copy[status.label]}
              </span>
              {problems > 0 && (
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${status.text} ${status.bg}`}>
                  {problemLabel(problems, copy)}
                </span>
              )}
            </span>
          </button>
        </Heading>
        {project && <ProjectLinks row={first} copy={copy} />}
      </div>
      {expanded && children}
    </section>
  );
}

function ServiceList({ rows, flat = false }: { rows: WorkloadHealthRow[]; flat?: boolean }) {
  return (
    <ul className="divide-y divide-border/50">
      {rows.map(row => (
        <ServiceRow key={`${row.serverId}:${row.projectId}:${row.serviceKey}:${row.containerId}`} row={row} flat={flat} />
      ))}
    </ul>
  );
}

function ServiceRow({ row, flat }: { row: WorkloadHealthRow; flat: boolean }) {
  const { t } = useI18n();
  const copy = t.issues.monitoring.health;
  const { linkRef, onRowClick } = useRowLink();
  const status = tone[row.state];
  return (
    <li
      onClick={onRowClick}
      className={`flex cursor-pointer items-center gap-2 py-2 pe-2 transition-colors hover:bg-muted/35 focus-within:bg-muted/35 sm:gap-3 ${flat ? "ps-3" : "ps-5 sm:ps-14"}`}
    >
      <span className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${status.text} ${status.bg}`}>
        <UiIcon name={status.icon} className="size-4" aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Link ref={linkRef} href={`/projects/${row.projectId}/health`} className="truncate text-sm font-medium hover:underline">
              {row.serviceName}
            </Link>
            {flat && <ProjectChips row={row} />}
            {row.healthCheckPath && (
              <code dir="ltr" title={`${copy.probe} · ${row.healthCheckPath}`} className={chip}>{row.healthCheckPath}</code>
            )}
            {row.replicaCount != null && <span dir="ltr" className={chip} title={copy.replicas}>×{row.replicaCount}</span>}
          </div>
          {flat && <p className="truncate text-xs text-muted-foreground">{row.projectName} · {row.serverName}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 sm:block sm:text-end">
          <p className={`text-xs font-medium ${status.text}`}>{copy[status.label]}</p>
          <time dateTime={row.observedAt} className="block text-[11px] text-muted-foreground">{timeAgo(row.observedAt, t)}</time>
        </div>
      </div>
      <ProjectLinks row={row} copy={copy} />
      <UiIcon name="chevron-right" className="size-3.5 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
    </li>
  );
}

function HealthEmptyState({
  watching,
  currentScan,
  copy,
}: {
  watching: boolean | null;
  currentScan: CurrentHealthScanResult | null;
  copy: HealthCopy;
}) {
  const incomplete = currentScan ? hasPartialCoverage(currentScan) : false;
  const title = incomplete
    ? copy.emptyPartialTitle
    : currentScan
      ? copy.emptyNoWorkloadsTitle
      : watching
        ? copy.emptyWaitingTitle
        : copy.emptyNoCheckTitle;
  const description = incomplete
    ? copy.emptyPartialDesc
    : currentScan
      ? copy.emptyNoWorkloadsDesc
      : watching
        ? copy.emptyWaitingDesc
        : copy.emptyNoCheckDesc;

  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <div className={`flex size-11 items-center justify-center rounded-2xl ${watching ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
        <UiIcon name="activity" className="size-5" />
      </div>
      <p className="mt-3 text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

function hasPartialCoverage(scan: CurrentHealthScanResult): boolean {
  const { unreachable, unresolved, skipped, errors, indeterminate, offline = 0 } = scan.summary;
  return unreachable + unresolved + skipped + errors + indeterminate + offline > 0;
}

function coverageText(scan: CurrentHealthScanResult, copy: HealthCopy): string {
  const parts: string[] = [];
  const { unreachable, unresolved, skipped, errors, indeterminate, offline = 0 } = scan.summary;
  if (offline) parts.push(copy.coverageOffline);
  if (unreachable) parts.push(interpolate(unreachable === 1 ? copy.coverageUnreachableOne : copy.coverageUnreachableOther, { n: unreachable }));
  if (unresolved) parts.push(interpolate(unresolved === 1 ? copy.coverageUnresolvedOne : copy.coverageUnresolvedOther, { n: unresolved }));
  if (indeterminate) parts.push(interpolate(indeterminate === 1 ? copy.coverageIndeterminateOne : copy.coverageIndeterminateOther, { n: indeterminate }));
  if (skipped) parts.push(interpolate(skipped === 1 ? copy.coverageSkippedOne : copy.coverageSkippedOther, { n: skipped }));
  if (errors) parts.push(interpolate(errors === 1 ? copy.coverageErrorsOne : copy.coverageErrorsOther, { n: errors }));
  return parts.join(" · ");
}

function statusSlices(counts: Record<WorkloadHealthRow["state"], number>, copy: HealthCopy) {
  return [
    { key: "healthy" as const, label: copy.statusHealthy, value: counts.healthy, color: "var(--color-success-solid)" },
    { key: "unhealthy" as const, label: copy.statusUnhealthy, value: counts.unhealthy, color: "var(--color-warning-solid)" },
    { key: "crash_loop" as const, label: copy.statusCrashLoop, value: counts.crash_loop, color: "var(--color-danger-solid)" },
    { key: "down" as const, label: copy.statusDown, value: counts.down, color: "var(--color-danger)" },
    { key: "unknown" as const, label: copy.statusUnknown, value: counts.unknown, color: "var(--color-muted-foreground)" },
  ];
}
