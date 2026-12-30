import { describe, expect, it } from "vitest";
import type { SystemIssue } from "@/lib/api/issues";
import { issueFault, previousLogsHref } from "./issueFault";
import { ISSUE_FIXTURES } from "./issue-fixtures";

const app = ISSUE_FIXTURES.mixed.find((issue) => issue.kind === "workload_crash_loop")!;
const fault = (kind: SystemIssue["kind"], details?: Record<string, unknown>) =>
  issueFault({ ...app, kind, details });

describe("issueFault", () => {
  it("prioritizes an explicit memory kill over exit and restart evidence", () => {
    expect(fault("workload_down", { oomKilled: true, exitCode: 137, restartCount: 2 })).toEqual({
      layer: "code",
      fixer: "you",
      causeKey: "memory",
      causeParams: {},
      action: { labelKey: "resources", href: "/projects/p2/advanced" },
    });
  });

  it("routes an application exit to the paused logs without inferring memory pressure", () => {
    expect(fault("workload_down", { exitCode: 137, restartCount: 0 })).toMatchObject({
      layer: "code",
      fixer: "you",
      causeKey: "restarts",
      causeParams: { exitCode: 137, restarts: 0 },
      action: { labelKey: "logs", href: "/projects/p2/logs?previous=1" },
    });
  });

  it("respects crash observations even before counts are available", () => {
    expect(fault("workload_crash_loop")).toMatchObject({ causeKey: "crash", causeParams: {} });
    expect(
      fault("runtime_health", { incidentKind: "crash_loop", serviceKey: "svc_worker" }).action
        ?.href,
    ).toBe("/projects/p2/logs?previous=1&service=svc_worker");
    expect(fault("workload_down", { exitCode: 1, restartCount: null }).causeParams).toEqual({
      exitCode: 1,
    });
  });

  it("keeps a role replica and exact incident scoped to the correct project", () => {
    expect(previousLogsHref("a/b", "__role__:queue:3", "id&2")).toBe(
      "/projects/a%2Fb/logs?previous=1&incident=id%262&role=queue&replica=3",
    );
    expect(
      issueFault({ ...app, id: "incident:inc42", details: { serviceKey: "__app__" } }).action?.href,
    ).toBe("/projects/p2/logs?previous=1&incident=inc42");
  });

  it("does not turn zero, null or malformed evidence into a crash", () => {
    for (const exitCode of [0, null, "1", undefined, NaN]) {
      expect(
        fault("workload_unhealthy", { exitCode, oomKilled: "true", confirmations: 2 }),
      ).toMatchObject({
        layer: "unknown",
        causeKey: "confirmed",
        causeParams: { count: 2 },
        action: { labelKey: "health", href: "/projects/p2/health" },
      });
    }
  });

  it.each([
    ["server_unreachable", "/servers/s2"],
    ["edge_down", "/servers/s1?tab=components"],
    ["edge_absent", "/servers/s4?tab=components"],
  ])("assigns %s to an admin and preserves server identity", (kind, href) => {
    const issue = [...ISSUE_FIXTURES.mixed, ...ISSUE_FIXTURES.action].find(
      (item) => item.kind === kind,
    )!;
    expect(issueFault({ ...issue, details: { exitCode: 1 } })).toMatchObject({
      layer: "infra",
      fixer: "admin",
      action: { href },
    });
  });

  it("links the disconnected observer to monitoring", () => {
    expect(fault("monitoring_offline")).toMatchObject({
      layer: "infra",
      fixer: "admin",
      action: { href: "/monitoring?tab=health" },
    });
  });

  it("uses the owning project for hostname, environment and deployment checks", () => {
    const domain = ISSUE_FIXTURES.mixed.find((issue) => issue.kind === "domain_unverified")!;
    expect(issueFault(domain)).toMatchObject({
      layer: "config",
      fixer: "you",
      action: { labelKey: "domains", href: "/projects/p5/domains" },
    });
    expect(fault("deploy_blocked", { envKey: "DB_URL" }).action?.href).toBe(
      "/projects/p2/services/application/env",
    );
    expect(fault("port_advisory").action?.href).toBe("/projects/p2/deployments");
  });
});
