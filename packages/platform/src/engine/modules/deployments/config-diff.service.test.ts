import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import type { Project } from "@repo/db";
import { buildBackgroundContext } from "../../lib/background-context";
import { captureOpenshipConfig, diffConfigLines, diffDeploymentConfigs, sanitizedConfig } from "./config-diff.service";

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

it("captures parsed Git configuration and only hides sensitive settings", async () => {
  h.files.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: "OpenShip.json", type: "file" }]);
  h.file.mockResolvedValue({ content: JSON.stringify({
    env: {
      CUSTOM: { value: "secret-1", secret: true }, PORT: "1933", LOG_LEVEL: "info",
      AUTH_MODE: "api_key", API_KEY: "ov-secret-value-123456", SMOKE_SECRET: "secret-2",
    },
    services: [{ name: "web", build: ".", env: {
      DB: "vault://app/db#field", NODE_ENV: "production", PIN: { value: "!", secret: true },
    },
      buildArgs: { TOKEN: "secret-4", APPROVAL_LIMIT_CNY: "8000", INHERIT: null } }],
    ignored: "secret-5",
  }) });
  const snapshot = {};
  const config = await captureOpenshipConfig(ctx, project, "revision", undefined, snapshot);
  expect(snapshot).toEqual({ logSecretKeys: { project: ["CUSTOM"], services: { web: ["PIN"] } } });
  expect(h.files.mock.calls).toEqual([["web", "revision"], ["", "revision"]]);
  expect(h.file).toHaveBeenCalledWith("OpenShip.json", "revision");
  expect(config).toMatchObject({
    env: {
      CUSTOM: "[redacted]", PORT: "1933", LOG_LEVEL: "info",
      AUTH_MODE: "api_key", API_KEY: "[redacted]", SMOKE_SECRET: "[redacted]",
    },
    services: [{ env: { DB: "[redacted]", NODE_ENV: "production", PIN: "[redacted]" },
      buildArgs: { TOKEN: "[redacted]", APPROVAL_LIMIT_CNY: "8000", INHERIT: null } }],
  });
  expect(JSON.stringify(config)).not.toContain("secret-");
});

it("sanitizes historical maps, structured values and key/value entries consistently on re-read", () => {
  const raw = {
    environment: {
      PORT: { value: "1933", secret: false }, OTHER: { value: "1", secret: true },
      DATABASE_URL: "db", REDIS_URL: "redis", ACCESS_KEY: "x", CREDENTIAL: "y",
      SOURCE: { value: "vault://a/b#c" }, LOG_LEVEL: "in\u0000fo",
    },
    env: [
      { key: "LOG_LEVEL", value: "info" },
      { key: "PASSWORD", value: "a", secret: false },
      { key: "PLAIN", value: "b", secret: true },
      { key: "ENDPOINT", value: "https://user:pass@host" },
    ],
    entries: [{ key: "PORT", value: "1933" }, { key: "AUTH", value: "!" }],
  };
  const result = sanitizedConfig(raw);
  expect(result).toEqual({
    environment: {
      PORT: { value: "1933", secret: false }, OTHER: "[redacted]", DATABASE_URL: "[redacted]",
      REDIS_URL: "[redacted]", ACCESS_KEY: "[redacted]", CREDENTIAL: "[redacted]",
      SOURCE: "[redacted]", LOG_LEVEL: "info",
    },
    env: [
      { key: "LOG_LEVEL", value: "info" },
      { key: "PASSWORD", value: "[redacted]", secret: false },
      { key: "PLAIN", value: "[redacted]", secret: true },
      { key: "ENDPOINT", value: "[redacted]" },
    ],
    entries: [{ key: "PORT", value: "1933" }, { key: "AUTH", value: "[redacted]" }],
  });
  expect(sanitizedConfig(result)).toEqual(result);
  expect(raw.env[1].value).toBe("a");
});

it.each([
  "ghp_example", "github_pat_example", "opsh_pat_example", "dsa_live_example", "sk-proj-example",
  "Bearer example", "https://user:pass@host", "enc1:abc==", "AKIA012345678901234A",
  "eyJabc.eyJdef.signature", "-----BEGIN PRIVATE KEY-----\nbytes\n-----END PRIVATE KEY-----",
  "vault://app/db#key",
])("hides the entire value containing %s even under an ordinary name", value => {
  const wrapped = "prefix " + value + " suffix";
  expect(sanitizedConfig({ env: { NOTE: wrapped }, buildArgs: { LABEL: { value: wrapped } } }))
    .toEqual({ env: { NOTE: "[redacted]" }, buildArgs: { LABEL: "[redacted]" } });
});

it("shows actual config changes without disclosing secret rotations in the diff", async () => {
  const config = (limit: string, token: string) => ({ env: { APPROVAL_LIMIT_CNY: limit, API_KEY: token } });
  h.deployment.mockResolvedValueOnce(deployment("new", 2, config("8000", "ov-secret-value-123456")))
    .mockResolvedValueOnce(deployment("old", 1, config("5000", "old-secret")));
  const diff = await diffDeploymentConfigs(ctx, "app", { from: "old", to: "new" });
  expect(diff.lines.filter(line => line.type !== "context")).toEqual([
    { type: "remove", text: '    "APPROVAL_LIMIT_CNY": "5000"' },
    { type: "add", text: '    "APPROVAL_LIMIT_CNY": "8000"' },
  ]);
  expect(JSON.stringify(diff)).not.toContain("secret");
});

it("shows DISCOUNT_APPROVAL_LIMIT verbatim and redacts finance credentials on both sides", async () => {
  const config = (limit: string, value: string) => ({ env: {
    DISCOUNT_APPROVAL_LIMIT: limit, FINANCE_API_TOKEN: value, ENDPOINT: `vault://${value}/db`,
    FINANCE_SECRET: value, FINANCE_PASSWORD: value, FINANCE_AUTH: value, FINANCE_AUTH_HEADER: value,
  } });
  h.deployment.mockResolvedValueOnce(deployment("new", 2, config("0.15", "private-after")))
    .mockResolvedValueOnce(deployment("old", 1, config("0.10", "private-before")));
  const diff = await diffDeploymentConfigs(ctx, "app", { from: "old", to: "new" });
  expect(diff.lines.filter(line => line.type !== "context")).toEqual([
    { type: "remove", text: '    "DISCOUNT_APPROVAL_LIMIT": "0.10",' },
    { type: "add", text: '    "DISCOUNT_APPROVAL_LIMIT": "0.15",' },
  ]);
  for (const key of ["FINANCE_API_TOKEN", "ENDPOINT", "FINANCE_SECRET", "FINANCE_PASSWORD", "FINANCE_AUTH", "FINANCE_AUTH_HEADER"]) {
    expect(diff.lines.some(line => line.type === "context" && line.text.includes(`"${key}": "[redacted]"`))).toBe(true);
  }
  expect(JSON.stringify(diff)).not.toMatch(/private-|vault:\/\//);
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
