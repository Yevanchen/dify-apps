import { expect, it, vi } from "vitest";
import { changeReceipt, correlateChanges, pendingRestartState } from "./change-correlation";

vi.mock("../../lib/authorization", () => ({ checkPermissionOnResource: vi.fn() }));
vi.mock("@repo/db", () => ({ repos: {} }));

const ago = (minutes: number) => new Date(Date.UTC(2026, 10, 1, 12) - minutes * 60_000);
const service = (id: string) => ({ id, name: id, enabled: true });
const active = { id: "live", status: "ready", createdAt: ago(10) };
const old = { ...active, id: "old", createdAt: ago(100) };
const event = {
  id: "audit", eventType: "project.updated", resourceType: "project", resourceId: "app",
  source: "mcp", sourceClientId: "oauth:client", createdAt: ago(4),
  after: { action: "envVars.merge", value: "never-echo", source: "cli" },
};

it("counts a shared change once project-wide and only on services that still need it", () => {
  const result = pendingRestartState({
    ...active, meta: { serviceEnvironmentApplied: { api: { appliedAt: ago(3).toISOString() } } },
  }, [
    { serviceId: null, updatedAt: ago(6) }, { serviceId: "worker", updatedAt: ago(4) },
    { serviceId: "api", updatedAt: ago(5) }, { serviceId: "worker", updatedAt: ago(10) },
  ], [service("api"), service("worker")]);
  expect(result).toMatchObject({
    pendingCount: 2, pendingRestart: true, latestEnvUpdatedAt: ago(4).toISOString(),
    activeDeployedAt: ago(10).toISOString(), services: [
      { serviceId: "api", pendingCount: 0, pendingRestart: false },
      { serviceId: "worker", pendingCount: 2, pendingRestart: true },
    ],
  });
});

it("never marks a first deploy, inactive service or equal timestamp as stale", () => {
  const rows = [{ serviceId: null, updatedAt: ago(5) }];
  expect(pendingRestartState(undefined, rows, [])).toMatchObject({ pendingCount: 0, activeDeployedAt: null });
  expect(pendingRestartState(active, rows, [])).toMatchObject({ pendingCount: 1, pendingRestart: true });
  expect(pendingRestartState({ ...active, deployedAt: ago(5) }, rows, []).pendingRestart).toBe(false);
  expect(pendingRestartState(active, rows, [{ ...service("off"), enabled: false }]).pendingCount).toBe(0);
});

it("recognizes actual project and service writes and excludes reveal operations", () => {
  const change = changeReceipt(event);
  expect(change).toMatchObject({ summary: "environment", source: "mcp", sourceClientId: "oauth:client" });
  expect(JSON.stringify(change)).not.toContain("never-echo");
  expect(changeReceipt({ ...event, eventType: "project:service:write", after: { operation: "env.apply" } })?.summary)
    .toBe("environment");
  expect(changeReceipt({ ...event, after: { revealedEnvKeys: ["SECRET"] } })).toBeNull();
  expect(changeReceipt({ ...event, after: { action: "envVars.reveal" } })).toBeNull();
  for (const eventType of ["deployment.succeeded", "deployment.failed", "deployment.cancelled", "deployment.no_changes"]) {
    expect(changeReceipt({ ...event, eventType, source: "system", sourceClientId: null })).toBeNull();
  }
});

it("selects the nearest prior change and an older ready restore target, ignoring future changes", () => {
  const change = correlateChanges(ago(0), active.id, [old, active, { ...active, id: "later", createdAt: ago(-1) }],
    [changeReceipt(event)!, changeReceipt({ ...event, createdAt: ago(-2) })!]);
  expect(change).toMatchObject({
    minutesBefore: 4, source: "mcp", sourceClientId: "oauth:client", summary: "environment",
    deploymentId: "live", previousDeploymentId: "old", rollbackEligible: true,
  });
});

it("includes exactly 60 minutes but excludes older changes, unrelated updates and absent incidents", () => {
  expect(correlateChanges(ago(0), "live", [{ ...active, createdAt: ago(60) }], []))
    .toMatchObject({ minutesBefore: 60, rollbackEligible: false, source: null });
  expect(correlateChanges(ago(0), "live", [old], [
    changeReceipt({ ...event, createdAt: ago(61) })!, changeReceipt({ ...event, after: {} })!,
  ])).toBeNull();
  expect(correlateChanges(undefined, "live", [active], [changeReceipt(event)!])).toBeNull();
});

it("does not suggest rollback for a different running deployment or a failed release", () => {
  expect(correlateChanges(ago(0), "old", [old, active], [])?.rollbackEligible).toBe(false);
  expect(correlateChanges(ago(0), "old", [old, { ...active, status: "failed" }], [])).toBeNull();
});
