import type { ProjectUptimeDay, ProjectUptimeSummary } from "@repo/contracts";
import type { ServiceIncident } from "@repo/db";

const DAY_MS = 86_400_000;
type Incident = Pick<ServiceIncident, "kind" | "openedAt" | "resolvedAt">;

interface UptimeInput {
  open: readonly Incident[];
  resolved: readonly Incident[];
  serverUnreachable: Incident | null;
  historyDays?: number;
  watching: boolean;
  projectCreatedAt: Date;
  hasActiveDeployment: boolean;
  now: number | Date;
}

/** Include today up to now. All buckets are half-open UTC calendar days. */
export function computeProjectUptime({
  open, resolved, serverUnreachable, historyDays = 30, watching,
  projectCreatedAt, hasActiveDeployment, now,
}: UptimeInput): ProjectUptimeSummary {
  const end = Number(now);
  const windowStart = (Math.floor(end / DAY_MS) - historyDays + 1) * DAY_MS;
  const start = Math.max(windowStart, projectCreatedAt.getTime());
  const incidents = [...open, ...resolved];
  if (serverUnreachable) incidents.push(serverUnreachable);
  const intervals = incidents.map((row) => ({
    start: Math.max(start, row.openedAt.getTime()),
    end: Math.min(end, row.resolvedAt?.getTime() ?? end),
    outage: row.kind !== "unhealthy",
  })).filter((row) => row.start < row.end).sort((a, b) => a.start - b.start);

  const monitored = watching || hasActiveDeployment;
  const days = Array.from({ length: historyDays }, (_, i): ProjectUptimeDay => {
    const dayStart = windowStart + i * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    let coveredUntil = dayStart;
    let downtimeMs = 0;
    let incidentCount = 0;
    let outage = false;
    for (const interval of intervals) {
      if (interval.start >= dayEnd) break;
      if (interval.end <= dayStart) continue;
      incidentCount++;
      outage ||= interval.outage;
      // Count each affected service, but charge only the still-uncovered time.
      const until = Math.min(dayEnd, interval.end);
      downtimeMs += Math.max(0, until - Math.max(coveredUntil, interval.start));
      coveredUntil = Math.max(coveredUntil, until);
    }
    const status = outage ? "outage" : incidentCount ? "degraded"
      : !monitored || dayEnd <= start ? "unmonitored" : "operational";
    return { date: new Date(dayStart).toISOString().slice(0, 10), status, downtimeMs, incidentCount };
  });

  const monitoredMs = monitored || intervals.length ? Math.max(0, end - start) : 0;
  const totalDowntimeMs = days.reduce((sum, day) => sum + day.downtimeMs, 0);
  const uptimePct = monitoredMs > 0
    ? Number(((1 - totalDowntimeMs / monitoredMs) * 100).toFixed(3))
    : null;
  return { days, uptimePct, totalDowntimeMs, monitoredMs };
}
