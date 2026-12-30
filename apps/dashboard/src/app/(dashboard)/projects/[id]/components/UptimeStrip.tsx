"use client";

import { useState } from "react";
import type { ProjectUptimeDay, ProjectUptimeSummary } from "@repo/contracts";
import { interpolate, useI18n } from "@/components/i18n-provider";

const statusColor: Record<ProjectUptimeDay["status"], string> = {
  operational: "bg-success-solid",
  degraded: "bg-warning-solid",
  outage: "bg-danger-solid",
  unmonitored: "bg-muted",
};

/** Keep the strip, incident rows and alert messages on the same duration scale. */
export function formatDowntime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function UptimeStrip({ uptime }: { uptime: ProjectUptimeSummary }) {
  const { t, locale } = useI18n();
  const copy = t.projects.health.uptime;
  const { days, uptimePct, totalDowntimeMs } = uptime;
  const [selectedDate, setSelectedDate] = useState<string>();
  const selected = days.find(day => day.date === selectedDate) ?? days.at(-1);
  const downtime = (ms: number) => interpolate(copy.downtime, { duration: formatDowntime(ms) });
  const describe = (day: ProjectUptimeDay) => [
    `${day.date} UTC`, copy[day.status],
    day.status === "unmonitored" ? null : downtime(day.downtimeMs),
    interpolate(copy.incidents, { count: day.incidentCount }),
  ].filter(Boolean).join(" · ");

  return (
    <section className="mt-5 border-y border-border/50 py-4" aria-label={copy.title}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-medium text-foreground">{copy.title}</h3>
        <span className="text-lg font-semibold tabular-nums text-foreground">
          {uptimePct == null ? "—" : (uptimePct / 100).toLocaleString(locale, {
            style: "percent", minimumFractionDigits: 3, maximumFractionDigits: 3,
          })}
        </span>
        {totalDowntimeMs > 0 && (
          <span className="rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">
            {downtime(totalDowntimeMs)}
          </span>
        )}
      </div>
      <div className="mt-3 flex gap-0.5 sm:gap-1">
        {days.map(day => (
          <button
            key={day.date}
            type="button"
            aria-label={describe(day)}
            aria-pressed={day === selected}
            onClick={() => setSelectedDate(day.date)}
            onMouseEnter={() => setSelectedDate(day.date)}
            onFocus={() => setSelectedDate(day.date)}
            className={`h-10 min-w-0 flex-1 rounded-sm ${statusColor[day.status]} aria-pressed:ring-1 aria-pressed:ring-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground`}
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-muted-foreground">
        <span>{interpolate(copy.daysAgo, { days: days.length })}</span>
        <span>{copy.today}</span>
      </div>
      <p className="mt-2 text-xs tabular-nums text-foreground" aria-live="polite">
        {selected && describe(selected)}
      </p>
    </section>
  );
}
