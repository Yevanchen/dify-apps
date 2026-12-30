"use client";

import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { Icon as UiIcon, type IconName } from "@repo/ui/icons";

/**
 * Health tab — the incidents the container health watch recorded for this project.
 *
 * An empty list here is ambiguous on its own ("nothing broke" vs "nobody was
 * looking"), so the endpoint also reports whether the watch job is enabled and
 * whether the box this project runs on is currently unreachable. Both get their
 * own banner, because a silent empty state is the failure mode that makes an
 * operator trust a monitor that isn't running.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { projectsApi, type ServiceIncidentRow } from "@/lib/api/projects";
import { useProjectSettings } from "@/context/ProjectSettingsContext";
import { projectEnvironmentHref } from "@/context/project-environments";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { timeAgo } from "@/lib/time";
import type { Dictionary } from "@/i18n";
import { InvestigationLink } from "@/components/assistant/InvestigationLink";
import { CopyDiagnosisButton } from "@/components/issues/IssueRow";
import { previousLogsHref } from "@/components/issues/issueFault";
import { incidentDiagnosis, redactDiagnosisLogs } from "@/lib/project-diagnosis";
import { formatDowntime, UptimeStrip } from "./UptimeStrip";

type IncidentKind = ServiceIncidentRow["kind"];
type Incidents = Awaited<ReturnType<typeof projectsApi.listIncidents>>;

/* `down` is the loudest thing a container can do; `unhealthy` is still serving
   (or at least still up), so it reads as a warning rather than an outage. */
const KIND_TONE: Record<IncidentKind, string> = {
  down: "bg-danger-bg text-danger",
  crash_loop: "bg-danger-bg text-danger",
  unhealthy: "bg-warning-bg text-warning",
  server_unreachable: "bg-danger-bg text-danger",
};

const KIND_ICON: Record<IncidentKind, IconName> = {
  down: "shield-alert",
  crash_loop: "refresh",
  unhealthy: "warning",
  server_unreachable: "server-off",
};

function kindLabel(kind: IncidentKind, c: Dictionary["projects"]["health"]): string {
  return c.kinds[kind] ?? kind;
}

export function HealthTab() {
  const { projectData } = useProjectSettings();
  // A retained snapshot belongs to just one environment.
  return <ProjectHealth key={projectData.id} projectData={projectData} />;
}

function ProjectHealth({ projectData }: { projectData: { id: string; name: string } }) {
  const { t, locale } = useI18n();
  const c = t.projects.health;
  const projectId = projectData.id;

  const [incidents, setIncidents] = useState<Incidents>();
  const [lastRead, setLastRead] = useState<Date>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    try {
      setIncidents(await projectsApi.listIncidents(projectId));
      setLastRead(new Date());
      setFailed(false);
    } catch (diagnosticFailure) {
      observeCaughtError(diagnosticFailure, "dashboard/app/(dashboard)/projects/[id]/components/HealthTab");
      setFailed(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (loading) return <HealthSkeleton />;
  const { open = [], resolved = [], historyDays = 30, serverUnreachable, watching = true, uptime } = incidents ?? {};

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-border/50 bg-card p-5">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <UiIcon name="activity" className="size-[18px]" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-foreground">{c.title}</h2>
              <p className="text-xs text-muted-foreground">{c.subtitle}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {incidents && open.length === 0 && (
              <CopyDiagnosisButton input={{
                projectId,
                name: projectData.name,
                route: projectEnvironmentHref(projectId, "health"),
                status: serverUnreachable ? c.serverDownTitle : watching ? c.emptyOpen : c.watchOffTitle,
              }} />
            )}
            {(["monitoring", "logs"] as const).map(tab => (
              <Link key={tab} href={projectEnvironmentHref(projectId, tab)}
                className="rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
                {t.projects.sidebar.tabs[tab]}
              </Link>
            ))}
            <button
              type="button"
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true);
                void refresh();
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border/60 px-3 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/50"
            >
              <UiIcon name="refresh" className={`size-4 ${refreshing ? "motion-safe:animate-spin" : ""}`} /> {c.refresh}
            </button>
          </div>
        </div>

        {/* Both banners answer "is this list even trustworthy right now?" — the
            watch being off means nothing can ever appear, and an unreachable box
            means the watcher froze every row it has for this project. */}
        {!watching && (
          <Banner tone="warning" icon="warning" title={c.watchOffTitle} body={c.watchOffBody} />
        )}
        {serverUnreachable && (
          <Banner
            tone="danger"
            icon={"server-off"}
            title={c.serverDownTitle}
            body={interpolate(c.serverDownBody, {
              duration: formatDowntime(Date.now() - new Date(serverUnreachable.openedAt).getTime()),
            })}
          />
        )}
        {failed && (lastRead ? (
          <p role="status" className="mt-4 text-xs text-muted-foreground">
            {interpolate(t.issues.honesty.stale, {
              time: lastRead.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
            })}
          </p>
        ) : <Banner tone="warning" icon="warning" title={c.loadFailed} body="" />)}
        {incidents && (uptime && Array.isArray(uptime.days) ? <UptimeStrip uptime={uptime} /> : (
          <p className="mt-4 text-sm text-muted-foreground">{t.issues.honesty.uptimeUnavailable}</p>
        ))}

        {incidents && <div className="mt-4">
          <SectionLabel>{c.openTitle}</SectionLabel>
          {open.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/50 px-4 py-6 text-center text-sm text-muted-foreground">
              {watching ? c.emptyOpen : c.emptyUnwatched}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {open.map((row) => (
                <IncidentRow key={row.id} row={row} project={projectData} />
              ))}
            </ul>
          )}
        </div>}
      </div>

      {incidents && <div className="rounded-2xl border border-border/50 bg-card p-5">
        <SectionLabel>{interpolate(c.recentTitle, { days: String(historyDays) })}</SectionLabel>
        {resolved.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/50 px-4 py-6 text-center text-sm text-muted-foreground">
            {c.emptyRecent}
          </p>
        ) : (
          <ul className="space-y-2.5">
            {resolved.map((row) => (
              <IncidentRow key={row.id} row={row} project={projectData} />
            ))}
          </ul>
        )}
      </div>}
    </div>
  );
}

/* ── Row ─────────────────────────────────────────────────────────────────── */

function IncidentRow({ row, project }: { row: ServiceIncidentRow; project: { id: string; name: string } }) {
  const projectId = project.id;
  const { t } = useI18n();
  const c = t.projects.health;
  const [showLog, setShowLog] = useState(false);

  const Icon = KIND_ICON[row.kind] ?? "activity";
  const isOpen = row.status === "open";
  const duration = row.resolvedAt
    ? formatDowntime(new Date(row.resolvedAt).getTime() - new Date(row.openedAt).getTime())
    : formatDowntime(Date.now() - new Date(row.openedAt).getTime());

  // Only the facts Docker actually gave us — an absent exit code is a container
  // that never exited, not a zero.
  const facts: string[] = [];
  if (row.exitCode != null) facts.push(interpolate(c.exitCode, { code: String(row.exitCode) }));
  if (row.restartCount > 0)
    facts.push(interpolate(c.restarts, { count: String(row.restartCount) }));
  if (row.oomKilled) facts.push(c.oomKilled);

  return (
    <li className={`rounded-xl border border-border/50 p-3 ${isOpen ? "" : "opacity-75"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] ${KIND_TONE[row.kind] ?? "bg-neutral-bg text-neutral"}`}
            >
              <UiIcon name={Icon} className="size-3" />
              {kindLabel(row.kind, c)}
            </span>
            <span className="truncate text-sm font-medium text-foreground">{row.serviceName}</span>
            {!isOpen && (
              <span className="inline-flex items-center gap-1 rounded-full bg-success-bg px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-success">
                {c.recovered}
              </span>
            )}
          </div>
          {row.reason && <p className="mt-1 text-xs text-muted-foreground">{row.reason}</p>}
          {facts.length > 0 && (
            <p className="mt-1 font-mono text-[11px] text-muted-foreground/80">
              {facts.join(" · ")}
            </p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className={`text-xs font-medium ${isOpen ? "text-danger" : "text-muted-foreground"}`}>
            {interpolate(isOpen ? c.ongoing : c.lasted, { duration })}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground/70">
            {interpolate(c.started, { when: timeAgo(row.openedAt, t) })}
          </p>
        </div>
      </div>

      {row.projectId === projectId && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {isOpen && <InvestigationLink target={{ kind: "issue", projectId, issueId: `incident:${row.id}` }} size="sm" />}
          <Link
            href={previousLogsHref(projectId, row.serviceKey, row.id)}
            className="rounded-lg px-2 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            {t.issues.fault.actions.logs}
          </Link>
          <CopyDiagnosisButton input={incidentDiagnosis(project, row)} />
        </div>
      )}
      {row.logExcerpt && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowLog((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <UiIcon name="chevron-down" className={`size-3.5 transition-transform ${showLog ? "rotate-180" : ""}`} />
            {showLog ? c.hideLog : c.showLog}
          </button>
          {showLog && (
            <pre className="mt-1.5 max-h-56 overflow-auto rounded-lg bg-muted/50 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
              {redactDiagnosisLogs(row.logExcerpt)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

/* ── Bits ────────────────────────────────────────────────────────────────── */

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
      {children}
    </h3>
  );
}

function Banner({
  tone,
  icon: Icon,
  title,
  body,
}: {
  tone: "warning" | "danger";
  icon: IconName;
  title: string;
  body: string;
}) {
  const cls =
    tone === "danger"
      ? "border-danger-border bg-danger-bg text-danger"
      : "border-warning-border bg-warning-bg text-warning";
  return (
    <div className={`mt-4 flex items-start gap-2.5 rounded-xl border px-3 py-2.5 ${cls}`}>
      <UiIcon name={Icon} className="mt-px size-4 shrink-0" />
      <div className="min-w-0 text-xs">
        <p className="font-semibold">{title}</p>
        {body && <p className="mt-0.5 opacity-90">{body}</p>}
      </div>
    </div>
  );
}

function HealthSkeleton() {
  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-border/50 bg-card p-5">
        <div className="flex items-start gap-3">
          <div className="size-9 shrink-0 animate-pulse rounded-xl bg-muted" />
          <div className="flex-1 space-y-2">
            <div className="h-[15px] w-32 animate-pulse rounded bg-muted" />
            <div className="h-3 w-64 animate-pulse rounded bg-muted" />
          </div>
        </div>
        <div className="mt-5 space-y-2.5">
          <div className="h-16 animate-pulse rounded-xl bg-muted" />
          <div className="h-16 animate-pulse rounded-xl bg-muted" />
        </div>
      </div>
      <div className="rounded-2xl border border-border/50 bg-card p-5">
        <div className="h-3 w-40 animate-pulse rounded bg-muted" />
        <div className="mt-3 h-16 animate-pulse rounded-xl bg-muted" />
      </div>
    </div>
  );
}
