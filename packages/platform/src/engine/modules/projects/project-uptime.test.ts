import { describe, expect, it } from "vitest";
import type { IncidentKind } from "@repo/db";
import { computeProjectUptime } from "./project-uptime";

const hour = 3_600_000;
const today = Date.parse("2026-03-01T00:00:00Z");
const at = (hours: number) => new Date(today + hours * hour);
const incident = (kind: IncidentKind, from: number, to?: number) => ({
  kind, openedAt: at(from), resolvedAt: to === undefined ? null : at(to),
});
const input = {
  open: [], resolved: [], serverUnreachable: null, watching: true,
  projectCreatedAt: at(-40 * 24), hasActiveDeployment: false, now: at(12),
};

describe("project uptime", () => {
  it("covers 30 UTC dates through the current partial day", () => {
    const result = computeProjectUptime(input);
    expect(result.days).toHaveLength(30);
    expect(result.days[0].date).toBe("2026-01-31");
    expect(result.days.at(-1)?.date).toBe("2026-03-01");
    expect(result.days.every(day => day.status === "operational")).toBe(true);
    expect(result.monitoredMs).toBe((29 * 24 + 12) * hour);
    expect(result.uptimePct).toBe(100);
  });

  it("merges overlapping and nested intervals, counts incidents and prioritizes outages", () => {
    const result = computeProjectUptime({
      ...input, historyDays: 3,
      resolved: [
        incident("unhealthy", -12, 0), incident("crash_loop", -20, -16),
        incident("down", -24, -8), incident("unhealthy", -30, -24),
      ],
    });
    expect(result.days).toEqual([
      { date: "2026-02-27", status: "degraded", downtimeMs: 6 * hour, incidentCount: 1 },
      { date: "2026-02-28", status: "outage", downtimeMs: 24 * hour, incidentCount: 3 },
      { date: "2026-03-01", status: "operational", downtimeMs: 0, incidentCount: 0 },
    ]);
    expect(result.totalDowntimeMs).toBe(30 * hour);
    expect(result.uptimePct).toBe(50);
  });

  it("clips at creation and now, even when a fault spans both boundaries", () => {
    const result = computeProjectUptime({
      ...input, historyDays: 3, projectCreatedAt: at(-6),
      open: [incident("down", -100)], resolved: [incident("unhealthy", 1, 28)],
    });
    expect(result.days.map(day => day.status)).toEqual(["unmonitored", "outage", "outage"]);
    expect(result.days.map(day => day.downtimeMs)).toEqual([0, 6 * hour, 12 * hour]);
    expect(result.monitoredMs).toBe(18 * hour);
    expect(result.totalDowntimeMs).toBe(result.monitoredMs);
    expect(result.uptimePct).toBe(0);
    expect(computeProjectUptime({ ...input, projectCreatedAt: input.now }).uptimePct).toBeNull();
  });

  it("does not claim uptime when the watcher is off without deployment or incident evidence", () => {
    const result = computeProjectUptime({
      ...input, watching: false, historyDays: 2,
      resolved: [incident("down", -30, -24), incident("unhealthy", 13, 14)],
    });
    expect(result.days.every(day => day.status === "unmonitored")).toBe(true);
    expect(result.uptimePct).toBeNull();
    expect(result.monitoredMs).toBe(0);
    const active = computeProjectUptime({ ...input, watching: false, hasActiveDeployment: true });
    expect(active.uptimePct).toBe(100);
    expect(active.days.at(-1)?.status).toBe("operational");
  });

  it("retains recorded incidents when watching stops and rounds over the observed span", () => {
    const result = computeProjectUptime({
      ...input, watching: false, historyDays: 2, resolved: [incident("unhealthy", 1, 2)],
    });
    expect(result.days.map(day => day.status)).toEqual(["unmonitored", "degraded"]);
    expect(result.uptimePct).toBe(97.222);
  });

  it("includes an unreachable server across midnight without charging concurrent downtime twice", () => {
    const result = computeProjectUptime({
      ...input, historyDays: 2, serverUnreachable: incident("server_unreachable", -1),
      open: [incident("unhealthy", 3)],
    });
    expect(result.days.map(day => day.status)).toEqual(["outage", "outage"]);
    expect(result.days.map(day => day.incidentCount)).toEqual([1, 2]);
    expect(result.totalDowntimeMs).toBe(13 * hour);
  });
});
