import { ENV_MASK } from "@repo/core";
import { beforeEach, expect, it, vi } from "vitest";
import { enrichWorkloadHealthRows } from "./health-enrichment";

const db = vi.hoisted(() => ({
  projects: vi.fn(),
  services: vi.fn(),
  domains: vi.fn(),
  deployment: vi.fn(),
  buckets: vi.fn(),
  report: vi.fn(),
}));
vi.mock("@repo/db", () => ({
  repos: {
    project: { listByOrganization: db.projects },
    service: { listByProjects: db.services },
    domain: { listByProjects: db.domains },
    deployment: { findById: db.deployment },
    analytics: { queryBuckets: db.buckets },
  },
}));
vi.mock(import("@repo/core/diagnostics"), async original => ({ ...await original(), reportCaughtError: db.report }));

const project = { id: "p1", organizationId: "org", environmentType: "staging", activeDeploymentId: "d1" };
const deployment = { id: "d1", organizationId: "org", projectId: "p1", version: 7, releaseVersion: "2.1.0" };
const row = {
  organizationId: "org", projectId: "p1", projectName: "One", projectSlug: "one", deploymentId: "d1",
  serviceId: "s1", serviceKey: "s1", serviceName: "Web", serverId: "host", serverName: "Host",
  containerId: "c1", state: "healthy", observedAt: "2026-12-01T00:00:00Z",
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  db.projects.mockResolvedValue({ rows: [project], total: 1 });
  db.services.mockResolvedValue(new Map());
  db.deployment.mockResolvedValue(deployment);
  db.domains.mockResolvedValue(new Map([["p1", [{ hostname: "example.com" }]]]));
  db.buckets.mockResolvedValue([]);
});

it("skips all lookups for an empty visible snapshot", async () => {
  expect(await enrichWorkloadHealthRows("org", [])).toEqual([]);
  for (const lookup of Object.values(db)) expect(lookup).not.toHaveBeenCalled();
});

it.each([
  { test: ["CMD", "curl", "-fsS", "http://localhost:3000/api/health?key=private"], path: "/api/health" },
  { test: 'wget -q "https://example.com/ready#details" || exit 1', path: "/ready" },
  { test: ["CMD-SHELL", "curl -f localhost:8080/ping"], path: "/ping" },
  { test: "wget -qO- 127.0.0.1/status", path: "/status" },
  { test: ["CMD", "pg_isready", "-U", "postgres"], path: "pg_isready -U postgres" },
  { test: "pg_isready -p 5432", path: "pg_isready -p 5432" },
  { test: "  redis-cli   ping   ", path: "redis-cli ping" },
  { test: "redis-cli -a private ping", path: "redis-cli -a ***" },
  { test: ["NONE"], path: null },
  { test: undefined, path: null },
])("extracts a path or compact label from $test", async ({ test, path }) => {
  db.services.mockResolvedValue(new Map([["p1", [{ id: "s1", advanced: { healthcheck: { test } } }]]]));
  const [result] = await enrichWorkloadHealthRows("org", [row]);
  expect(result.healthCheckPath).toBe(path);
});

it("masks interpolated probes, literal credentials and known secrets before returning labels", async () => {
  db.services.mockResolvedValue(new Map([["p1", [
    { id: "s1", advanced: { interpolatedTaskFields: ["healthcheck"], healthcheck: { test: "curl http://host/private" } } },
    { id: "s2", advanced: { healthcheck: { test: "mysqladmin ping --password=private" } } },
    { id: "s3", environment: { API_TOKEN: "private" }, advanced: { healthcheck: { test: "probe private" } } },
  ]]]));
  const results = await enrichWorkloadHealthRows("org", [
    row, { ...row, serviceId: "s2", serviceKey: "s2" }, { ...row, serviceId: "s3", serviceKey: "s3" },
  ]);
  expect(results[0].healthCheckPath).toBe(ENV_MASK);
  expect(results[1].healthCheckPath).toContain("mysqladmin ping");
  expect(results[2].healthCheckPath).toContain("probe");
  for (const result of results) expect(result.healthCheckPath).not.toContain("private");
});

it("trims long non-URL commands and omits disabled and missing probes", async () => {
  const test = "  python  -m   project.check --dependencies database cache storage  ";
  db.services.mockResolvedValue(new Map([["p1", [
    { id: "s1", advanced: { healthcheck: { test } } },
    { id: "s2", advanced: { healthcheck: { test, disable: true } } },
  ]]]));
  const [long, disabled, absent] = await enrichWorkloadHealthRows("org", [
    row, { ...row, serviceId: "s2", serviceKey: "s2" }, { ...row, serviceId: null, serviceKey: "__app__" },
  ]);
  expect(long.healthCheckPath).toMatch(/^python -m project\.check.*…$/);
  expect(long.healthCheckPath!.length).toBeLessThanOrEqual(40);
  expect(disabled.healthCheckPath).toBeNull();
  expect(absent.healthCheckPath).toBeNull();
});

it("counts replicas by project and service, preserving uncertain single-container states", async () => {
  db.projects.mockResolvedValue({ rows: [project, { ...project, id: "p2" }], total: 2 });
  const results = await enrichWorkloadHealthRows("org", [
    row, { ...row, containerId: "c2", state: "down" },
    { ...row, projectId: "p2" },
    { ...row, serviceKey: "stopped", state: "down", containerId: "" },
    { ...row, serviceKey: "stale", state: "down" },
    { ...row, serviceKey: "unknown", state: "unknown", containerId: "" },
  ]);
  expect(results.map(result => result.replicaCount)).toEqual([2, 2, 1, 0, null, null]);
});

it("reads each deployment once, preferring the observed version with the active deployment as fallback", async () => {
  db.projects.mockResolvedValue({ rows: [{ ...project, activeDeploymentId: "d2" }], total: 1 });
  db.deployment.mockImplementation(async id => {
    if (id === "d1") return deployment;
    if (id === "d2") return { ...deployment, id, version: 8 };
  });
  const [observed, active] = await enrichWorkloadHealthRows("org", [row, { ...row, deploymentId: "gone" }, row]);
  expect(observed).toMatchObject({ environmentType: "staging", deploymentVersion: 7, releaseVersion: "2.1.0" });
  expect(active.deploymentVersion).toBe(8);
  expect(db.deployment.mock.calls).toEqual([["d1"], ["gone"], ["d2"]]);
});

it("weights minute means by requests across 24 hours of distinct server/domain buckets", async () => {
  db.domains.mockResolvedValue(new Map([["p1", [
    { hostname: "www.Example.com" }, { hostname: "example.com" }, { hostname: "api.example.com" },
  ]]]));
  db.buckets.mockImplementation(async ({ domain }) => domain === "example.com" ? [
    { requests: 5, responseTime: 5 }, { requests: 0, responseTime: 999 },
  ] : [{ requests: 95, responseTime: 9.5 }]);
  const [first, second] = await enrichWorkloadHealthRows("org", [row, { ...row, serviceKey: "worker" }]);
  // 95 requests at 100ms, 5 at 1s. The nearest rank at 95% is still 100ms.
  for (const result of [first, second]) {
    expect(result).toMatchObject({ avgResponseTimeMs: 145, p95ResponseTimeMs: 100 });
  }
  expect(db.buckets).toHaveBeenCalledTimes(2);
  const { fromMinute, toMinute, serverId } = db.buckets.mock.calls[0][0];
  expect(toMinute - fromMinute + 1).toBe(1440);
  expect(serverId).toBe("host");
});

it("keeps missing traffic null and uses only the scoped local analytics id for local observations", async () => {
  db.buckets.mockResolvedValue([{ requests: 0, responseTime: 0 }]);
  const [result] = await enrichWorkloadHealthRows("org", [{ ...row, serverId: null, analyticsServerId: "local" }]);
  expect(db.buckets).toHaveBeenCalledWith(expect.objectContaining({ serverId: "local" }));
  expect(result).toMatchObject({ serverId: null, avgResponseTimeMs: null, p95ResponseTimeMs: null });
  expect(result).not.toHaveProperty("analyticsServerId");
});

it("isolates failed analytics from the health snapshot and from other hosts", async () => {
  const error = new Error("No analytics");
  db.buckets.mockRejectedValueOnce(error).mockResolvedValue([{ requests: 3, responseTime: 0.14 }]);
  const [failed, other] = await enrichWorkloadHealthRows("org", [row, { ...row, serverId: "other" }]);
  expect(db.report).toHaveBeenCalledWith(error, expect.any(String));
  expect(failed).toMatchObject({ state: "healthy", deploymentVersion: 7, avgResponseTimeMs: null, p95ResponseTimeMs: null });
  expect(other).toMatchObject({ avgResponseTimeMs: 47, p95ResponseTimeMs: 47 });
});

it("limits all lookups to visible projects in the organization and rejects foreign deployments", async () => {
  db.projects.mockResolvedValue({ rows: [
    project, { ...project, id: "hidden", activeDeploymentId: "hidden-dep" },
    { ...project, id: "foreign", organizationId: "other" },
  ], total: 3 });
  db.deployment.mockResolvedValue({ ...deployment, organizationId: "other" });
  const results = await enrichWorkloadHealthRows("org", [
    row, { ...row, organizationId: "other" }, { ...row, projectId: "foreign", deploymentId: "foreign-dep" },
  ]);
  expect(db.projects).toHaveBeenCalledWith("org", expect.any(Object));
  expect(db.services).toHaveBeenCalledWith(["p1"]);
  expect(db.domains).toHaveBeenCalledWith(["p1"]);
  expect(db.deployment.mock.calls).toEqual([["d1"]]);
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ projectId: "p1", deploymentVersion: null, releaseVersion: null, replicaCount: 1 });
});
