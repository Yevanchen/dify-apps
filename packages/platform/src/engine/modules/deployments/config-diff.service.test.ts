import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import type { Project } from "@repo/db";
import { buildBackgroundContext } from "../../lib/background-context";
import { captureOpenshipConfig, diffConfigLines, diffDeploymentConfigs } from "./config-diff.service";

const h = vi.hoisted(() => ({
  project: vi.fn(), deployment: vi.fn(), latest: vi.fn(), list: vi.fn(),
  files: vi.fn(), file: vi.fn(),
}));
vi.mock("@repo/db", () => ({ repos: {
  project: { findById: h.project },
  deployment: { findById: h.deployment, findLatestByProject: h.latest, listByProject: h.list },
} }));
vi.mock("../git/provider", () => ({ projectRepository: () => h }));

const ctx = buildBackgroundContext({ userId: "user", organizationId: "org" });
const project = {
  id: "app", organizationId: "org", activeDeploymentId: "live", rootDirectory: "web",
  gitOwner: "acme", gitRepo: "app", gitProvider: "github",
} as Project;
function deployment(id: string, time: number, openshipConfig?: unknown) {
  return {
    id, projectId: "app", organizationId: "org", status: "ready",
    createdAt: new Date(time), meta: { openshipConfig },
  };
}
const previous = deployment("old", 1, { port: 3000, env: { KEY: "old-secret" } });
const live = deployment("live", 2, { env: { KEY: { value: "new-secret" } }, port: 4000 });

beforeEach(() => {
  vi.resetAllMocks();
  h.project.mockResolvedValue(project);
  h.deployment.mockImplementation(id => [previous, live].find(d => d.id === id));
  h.list.mockResolvedValue({ rows: [live, previous], total: 2, perPage: 20 });
});

it("captures only parsed Git configuration at the requested ref and redacts secret-bearing maps", async () => {
  h.files.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: "OpenShip.json", type: "file" }]);
  h.file.mockResolvedValue({ content: JSON.stringify({
    env: { KEY: { value: "secret-1", secret: true }, PUBLIC: "secret-2", env: "secret-6" },
    services: [{ name: "web", build: ".", env: { DB: "secret-3" }, buildArgs: { TOKEN: "secret-4" } }],
    ignored: "secret-5",
  }) });
  const config = await captureOpenshipConfig(ctx, project, "revision");
  expect(h.files.mock.calls).toEqual([["web", "revision"], ["", "revision"]]);
  expect(h.file).toHaveBeenCalledWith("OpenShip.json", "revision");
  expect(config).toMatchObject({
    env: { KEY: "[redacted]", PUBLIC: "[redacted]", env: "[redacted]" },
    services: [{ env: { DB: "[redacted]" }, buildArgs: { TOKEN: "[redacted]" } }],
  });
  expect(JSON.stringify(config)).not.toContain("secret-");
});

it("uses the selected local or uploaded app and never substitutes the root for a malformed manifest", async () => {
  const dir = await mkdtemp(join(process.cwd(), ".config-diff-test-"));
  try {
    await mkdir(join(dir, "web"));
    await writeFile(join(dir, "openship.json"), '{"port":3000}');
    const file = join(dir, "web/openship.json");
    await writeFile(file, '{"port":4000,"env":{"KEY":"secret"}}');
    expect(await captureOpenshipConfig(ctx, project, "main", dir))
      .toEqual({ port: 4000, env: { KEY: "[redacted]" } });
    await writeFile(file, "{");
    expect(await captureOpenshipConfig(ctx, project, "main", dir)).toBeUndefined();
    expect(h.files).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("defaults to active and the preceding ready release, with stable keys and no secret changes", async () => {
  h.list.mockResolvedValueOnce({
    rows: [deployment("later", 3), live, { ...previous, status: "no_changes" }], total: 4, perPage: 3,
  });
  const diff = await diffDeploymentConfigs(ctx, "app");
  expect(h.list).toHaveBeenCalledTimes(2);
  expect(h.latest).not.toHaveBeenCalled();
  expect(diff).toMatchObject({ fromDeploymentId: "old", toDeploymentId: "live" });
  expect(JSON.stringify(diff)).not.toContain("secret");
  expect(diff.lines.filter(line => line.type !== "context")).toEqual([
    { type: "remove", text: '  "port": 3000' }, { type: "add", text: '  "port": 4000' },
  ]);
  expect(diff.lines[1]).toEqual({ type: "context", text: '  "env": {' });
});

it("honors explicit comparisons including a missing snapshot", async () => {
  h.deployment.mockResolvedValueOnce(live).mockResolvedValueOnce(deployment("legacy", 0));
  const diff = await diffDeploymentConfigs(ctx, "app", { from: "legacy", to: "live" });
  expect(diff.fromConfig).toBeNull();
  expect(diff.lines.length).toBeGreaterThan(0);
  expect(diff.lines.every(line => line.type === "add")).toBe(true);
  expect(h.list).not.toHaveBeenCalled();
});

it("falls back to the latest release or an empty diff without a valid active pointer", async () => {
  h.deployment.mockResolvedValue({ ...live, projectId: "other" });
  h.latest.mockResolvedValueOnce(previous);
  const first = await diffDeploymentConfigs(ctx, "app");
  expect(first).toMatchObject({ fromDeploymentId: null, toDeploymentId: "old" });
  expect(await diffDeploymentConfigs(ctx, "app")).toEqual({
    fromDeploymentId: null, toDeploymentId: null, fromConfig: null, toConfig: null, lines: [],
  });
});

it.each(["from", "to"])("rejects a foreign %s deployment", async key => {
  h.deployment.mockResolvedValue({ ...live, projectId: "other" });
  await expect(diffDeploymentConfigs(ctx, "app", { [key]: "live" })).rejects.toMatchObject({ statusCode: 404 });
});

it("rejects a project in another organization before reading its deployments", async () => {
  h.project.mockResolvedValue({ ...project, organizationId: "foreign" });
  await expect(diffDeploymentConfigs(ctx, "app")).rejects.toMatchObject({ statusCode: 404 });
  expect(h.deployment).not.toHaveBeenCalled();
});

it("aligns repeated lines and bounds memory before allocating the LCS table", () => {
  expect(diffConfigLines(["a", "b", "a"], ["a", "a", "c"])).toEqual([
    { type: "context", text: "a" }, { type: "remove", text: "b" },
    { type: "context", text: "a" }, { type: "add", text: "c" },
  ]);
  expect(() => diffConfigLines([], Array(2001).fill("x"))).toThrow(/2000/);
});
