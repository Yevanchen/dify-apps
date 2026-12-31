"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { DeploymentHistoryFilter, DeploymentHistorySummary } from "@repo/core";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { CHART_TOOLTIP_STYLE, CHART_TOOLTIP_LABEL_STYLE } from "@/lib/chart-theme";

interface Props {
  summary: DeploymentHistorySummary | null;
  loading: boolean;
  days: number;
  activeFilter?: DeploymentHistoryFilter | "all";
  onDaysChange: (days: number) => void;
  onFilterChange: (filter: DeploymentHistoryFilter | "all") => void;
  onProjectChange: (id: string) => void;
  projects: Array<{ id: string; name: string }>;
  onRefresh: () => void;
}

export function DeploymentOverview({
  summary,
  loading,
  days,
  activeFilter,
  onDaysChange,
  onFilterChange,
  onProjectChange,
  projects,
  onRefresh,
}: Props) {
  const { t, locale } = useI18n();
  const c = t.deployments.monitoring;
  const data = loading ? null : summary;
  const completed = data ? data.success + data.failed : 0;
  const number = (value: number | undefined) =>
    value === undefined ? "—" : value.toLocaleString(locale);
  const series = [
    { key: "success", label: t.deployments.stats.success, color: "var(--color-success-solid)" },
    { key: "failed", label: t.deployments.stats.failed, color: "var(--color-danger-solid)" },
    { key: "active", label: t.deployments.stats.inProgress, color: "var(--color-warning-solid)" },
    {
      key: "canceled",
      label: t.deployments.filters.canceled,
      color: "var(--color-muted-foreground)",
    },
  ];
  const metrics = [
    { label: c.attempts, value: number(data?.total), filter: "all", detail: c.window, dot: null },
    {
      label: c.successRate,
      value: completed ? `${Math.round((data!.success / completed) * 100)}%` : "—",
      filter: "success",
      detail: c.rateHint,
      dot: completed ? "bg-success-solid" : null,
    },
    {
      label: t.deployments.stats.failed,
      value: number(data?.failed),
      filter: "failed",
      detail: c.failedHint,
      dot: data && data.failed > 0 ? "bg-danger-solid" : null,
    },
    {
      label: t.deployments.stats.inProgress,
      value: number(data?.active),
      filter: "active",
      detail: c.activeHint,
      dot: data && data.active > 0 ? "bg-warning-solid" : null,
    },
  ] as const;

  return (
    <section
      aria-label={c.title}
      aria-busy={loading}
      className="mb-5 overflow-hidden rounded-xl border border-border/80 bg-card"
    >
      {/* Band 1: Toolbar header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{c.title}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{c.scope}</p>
        </div>
        <div className="flex items-center gap-2">
          <div
            className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-border/80 bg-muted/40 p-0.5"
            role="group"
            aria-label={c.period}
          >
            {[7, 30, 90].map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={days === value}
                onClick={() => onDaysChange(value)}
                className={`inline-flex h-full items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  days === value
                    ? "bg-card text-foreground shadow-[0_1px_2px_var(--color-shadow-shadow-3)]"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {interpolate(c.days, { count: String(value) })}
              </button>
            ))}
          </div>
          <Button variant="secondary" size="sm" disabled={loading} onClick={onRefresh}>
            {c.refresh}
          </Button>
        </div>
      </div>

      {/* Band 2: Unified 4-column hairline KPI strip */}
      <div className="grid grid-cols-2 gap-px border-b border-border/70 bg-border/70 xl:grid-cols-4">
        {metrics.map((metric) => {
          const isActive = activeFilter === metric.filter;
          return (
            <button
              key={metric.filter}
              type="button"
              disabled={!data}
              aria-pressed={activeFilter !== undefined ? isActive : undefined}
              onClick={() => onFilterChange(metric.filter)}
              className="relative flex flex-col items-start bg-card px-4 py-3.5 text-start transition-colors hover:bg-muted/35 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                {metric.dot && <span className={`size-1.5 shrink-0 rounded-full ${metric.dot}`} aria-hidden="true" />}
                {metric.label}
              </span>
              <span className="mt-1.5 block text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                {metric.value}
              </span>
              <span className="mt-1 block text-[11px] text-muted-foreground/80">
                {metric.detail}
              </span>
              {isActive && (
                <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />
              )}
            </button>
          );
        })}
      </div>

      {/* Band 3: Trend chart & flush project breakdown split by 1px hairline */}
      {!loading && !summary ? (
        <p role="status" className="px-4 py-4 text-sm text-muted-foreground">
          {c.unavailable}
        </p>
      ) : (
        <div className="grid divide-y divide-border/70 xl:grid-cols-[minmax(0,1fr)_320px] xl:divide-x xl:divide-y-0">
          <div className="min-w-0 p-4">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <h3 className="text-[13px] font-semibold text-foreground">{c.trend}</h3>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  {series.map((item) => (
                    <span key={item.key} className="inline-flex items-center gap-1.5">
                      <span className="size-1.5 rounded-full" style={{ background: item.color }} aria-hidden="true" />
                      {item.label}
                    </span>
                  ))}
                </div>
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">
                {c.avgBuild}:{" "}
                {data?.avgBuildDurationMs == null
                  ? "—"
                  : `${Math.round(data.avgBuildDurationMs / 1000).toLocaleString(locale)}s`}
              </span>
            </div>
            <div className="mt-3 h-44" aria-label={c.trend}>
              {data && data.total > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.daily} accessibilityLayer>
                    <CartesianGrid
                      vertical={false}
                      stroke="var(--color-border)"
                      strokeOpacity={0.5}
                    />
                    <XAxis
                      dataKey="date"
                      tickLine={false}
                      axisLine={false}
                      minTickGap={28}
                      tick={{ fontSize: 11, fill: "var(--color-muted-foreground)" }}
                      tickFormatter={(date) =>
                        new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, {
                          month: "short",
                          day: "numeric",
                          timeZone: "UTC",
                        })
                      }
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                      width={28}
                      tick={{ fontSize: 11, fill: "var(--color-muted-foreground)" }}
                    />
                    <Tooltip
                      contentStyle={CHART_TOOLTIP_STYLE}
                      labelStyle={CHART_TOOLTIP_LABEL_STYLE}
                      cursor={{ fill: "var(--color-muted)", opacity: 0.3 }}
                    />
                    {series.map((item) => (
                      <Bar
                        key={item.key}
                        dataKey={item.key}
                        name={item.label}
                        stackId="outcomes"
                        fill={item.color}
                        maxBarSize={20}
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                  {loading ? t.deployments.header.loading : c.empty}
                </div>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col">
            <div className="border-b border-border/60 px-4 py-3">
              <h3 className="text-[13px] font-semibold text-foreground">{c.projects}</h3>
              <p className="mt-0.5 text-[11px] text-muted-foreground">{c.projectHint}</p>
            </div>
            <div className="divide-y divide-border/60">
              {data?.projects.slice(0, 6).map((project) => (
                <button
                  key={project.projectId}
                  type="button"
                  onClick={() => onProjectChange(project.projectId)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-start transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="truncate text-[13px] font-medium text-foreground">
                    {projects.find((p) => p.id === project.projectId)?.name ??
                      t.deployments.card.unknownProject}
                  </span>
                  <span
                    className={`shrink-0 text-xs tabular-nums ${project.failed ? "text-danger" : "text-muted-foreground"}`}
                  >
                    {project.failed}/{project.total} {c.failedShort}
                  </span>
                </button>
              ))}
              {data?.projects.length === 0 && (
                <p className="px-4 py-5 text-[13px] text-muted-foreground">{c.empty}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
