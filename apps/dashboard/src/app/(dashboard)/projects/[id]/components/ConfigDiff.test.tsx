// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary as t } from "@/i18n";
import { ConfigDiff, summarizeConfigDiff } from "./ConfigDiff";
import { ProjectActivity } from "./Deployments";

const h = vi.hoisted(() => ({
  history: vi.fn(), diff: vi.fn(), insights: vi.fn(), restorePlan: vi.fn(), rollback: vi.fn(),
  trigger: vi.fn(), push: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: h.push }),
}));
vi.mock("@/hooks/useCloudDeployPricing", () => ({ useCloudDeployPricing: () => () => false }));
vi.mock("@/hooks/useComposeReview", () => ({ useComposeReview: () => () => false }));
vi.mock("@/context/ProjectSettingsContext", () => ({
  useProjectSettings: () => ({
    projectData: { id: "app", activeDeploymentId: "running", framework: "node", options: { hasServer: true } },
    servicesData: { services: [] },
  }),
}));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  projectsApi: { getDeployments: h.history, getConfigDiff: h.diff, getRuntimeInsights: h.insights },
  deployApi: { restorePlan: h.restorePlan, rollback: h.rollback, trigger: h.trigger },
}));

let root: Root;
let host: HTMLDivElement;
const copy = t.deployments.configDiffSummary;
const lines = [
  { type: "context", text: '  "env": {' },
  { type: "remove", text: '    "DISCOUNT_APPROVAL_LIMIT": "0.10"' },
  { type: "add", text: '    "DISCOUNT_APPROVAL_LIMIT": "0.15",' },
  { type: "add", text: '    "FINANCE_API_TOKEN": "[redacted]"' },
] as const;
const summary = "+2 / -1 lines · changed keys: DISCOUNT_APPROVAL_LIMIT, FINANCE_API_TOKEN (redacted)";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/projects/app/deployments?tab=config&from=old&to=running&keep=yes");
  h.history.mockResolvedValue({
    data: [{ id: "newest", version: 3 }, { id: "running", version: 2 }], total: 3, perPage: 2,
  });
  h.diff.mockImplementation(async (_id, from, to) => ({
    data: { fromDeploymentId: from ?? "old", toDeploymentId: to, lines },
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = () => act(async () => root.render(<I18nProvider><ConfigDiff projectId="app" /></I18nProvider>));
const click = (label: string) => act(async () => {
  const button = [...document.querySelectorAll("button")].find(node => node.textContent === label);
  expect(button, label).toBeDefined();
  button!.click();
});

it("summarizes changed properties once without interpolating any JSON values or malformed keys", () => {
  expect(summarizeConfigDiff([...lines], copy)).toEqual({
    counts: "+2 / -1 lines",
    names: ["DISCOUNT_APPROVAL_LIMIT", "FINANCE_API_TOKEN (redacted)"],
  });
  const safe = summarizeConfigDiff([
    { type: "add", text: '  "API_TOKEN": "do-not-display"' },
    { type: "add", text: '  "vault://private/path": "secret"' },
    { type: "remove", text: '  "ghp_private": "arbitrary"' },
    { type: "remove", text: '  "plain": "\\"fakeKey\\": 123"' },
    { type: "context", text: '  "UNCHANGED": "[redacted]"' },
  ], copy);
  expect(safe).toEqual({ counts: "+2 / -2 lines", names: ["API_TOKEN", "plain"] });
});

it("wraps long keys, preserves redaction and caps the visible list at four distinct names", async () => {
  const longKey = "A".repeat(96);
  h.diff.mockResolvedValueOnce({ data: {
    fromDeploymentId: "old", toDeploymentId: "running",
    lines: [
      ...lines,
      ...[longKey, "FOURTH", "FIFTH", "SIXTH"].map(key => ({ type: "add", text: `"${key}": "value"` })),
    ],
  } });
  await render();
  const summary = host.querySelector("pre")!.previousElementSibling!;
  expect(summary.classList.contains("flex-wrap")).toBe(true);
  expect(summary.querySelector(".tabular-nums")?.textContent).toBe("+6 / -1 lines");
  expect(summary.textContent).toBe(
    `+6 / -1 lines · changed keys: DISCOUNT_APPROVAL_LIMIT, FINANCE_API_TOKEN (redacted), ${longKey}, FOURTH, +2`,
  );
  expect(summary.querySelectorAll("code.break-all")).toHaveLength(5);
  expect(host.querySelector("pre")?.textContent).toContain('"FINANCE_API_TOKEN": "[redacted]"');
});

it("preserves a confirmed off-page selection and updates the URL on a swap without dropping other params", async () => {
  await render();
  expect(h.diff).toHaveBeenCalledExactlyOnceWith("app", "old", "running");
  expect(host.querySelector("pre")?.previousElementSibling?.textContent).toBe(summary);
  const from = host.querySelector<HTMLButtonElement>(`[aria-label="${t.dashboard.controlPlane.configDiff.from}"]`)!;
  expect(from.textContent).toContain("old");
  await act(async () => from.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes("v2"));
  await act(async () => option!.click());
  expect(h.diff).toHaveBeenLastCalledWith("app", "running", "old");
  expect(window.location.search).toBe("?tab=config&from=running&to=old&keep=yes");
});

it("lets a deployment receipt resolve its own predecessor and rejects a mismatched response", async () => {
  window.history.replaceState(null, "", "?tab=config&to=running");
  await render();
  expect(h.diff).toHaveBeenCalledWith("app", undefined, "running");
  expect(host.textContent).toContain("old");
  window.history.replaceState(null, "", "?tab=config&from=foreign&to=running");
  h.diff.mockResolvedValueOnce({ data: { fromDeploymentId: "old", toDeploymentId: "running", lines } });
  await render();
  expect(host.querySelector("pre")).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(t.dashboard.controlPlane.configDiff.failed);
});

it("links signed receipts and an incident to the right releases, and only mutates on explicit action", async () => {
  const receipt = {
    id: "audit", resourceId: "running", deploymentId: "running", summary: "environment",
    source: "mcp", sourceClientName: "Claude Code", createdAt: new Date().toISOString(),
  };
  h.insights.mockResolvedValue({ data: {
    environment: "preview", activeDeploymentId: "running", pendingRestart: true, pendingCount: 2,
    recentChanges: [receipt, { ...receipt, id: "cli", source: "cli", sourceClientName: null }],
    recentChangeCorrelation: { ...receipt, minutesBefore: 4, previousDeploymentId: "old", rollbackEligible: true },
  } });
  h.restorePlan.mockResolvedValue({ data: { mode: "rebuild", rebuildServices: [] } });
  h.rollback.mockResolvedValue({ data: { id: "old" } });
  h.trigger.mockResolvedValue({ data: { deployment: { id: "refresh" } } });
  await act(async () => root.render(<I18nProvider><ProjectActivity projectId="app" showRestart /></I18nProvider>));
  expect(host.textContent).toContain("Env var changed 4m before errors started (via MCP · Claude Code)");
  expect(host.textContent).toContain("via CLI");
  expect(host.textContent).toContain("Restart needed · 2 env changes pending");
  expect(host.querySelector('a[href="/audit?q=running"]')?.textContent).toBe("Audit log");
  expect(host.querySelector('a[href$="tab=config&to=running"]')?.textContent).toBe("View diff");
  expect(host.querySelector('a[href$="tab=config&from=old&to=running"]')?.textContent).toBe("Compare diff");
  expect(h.trigger).not.toHaveBeenCalled();
  await click("Roll back");
  expect(h.restorePlan).toHaveBeenCalledWith("old");
  expect(document.querySelector('[data-modal-surface] a')?.getAttribute("href"))
    .toBe("/projects/app/deployments?tab=config&from=old&to=running");
  expect(h.rollback).not.toHaveBeenCalled();
  await click(t.deployments.rollbackConfirm.cancel);
  expect(h.rollback).not.toHaveBeenCalled();
  await click("Roll back");
  const confirm = [...document.querySelectorAll<HTMLButtonElement>("[data-modal-surface] button")]
    .find(node => node.textContent === t.deployments.rollbackConfirm.confirm);
  await act(async () => confirm!.click());
  expect(h.rollback).toHaveBeenCalledExactlyOnceWith("old");
  expect(h.push).toHaveBeenCalledWith("/projects/app/deployments");
  await click("Apply & restart");
  expect(h.trigger).toHaveBeenCalledExactlyOnceWith({ projectId: "app", environment: "preview", refresh: true });
  expect(h.push).toHaveBeenCalledWith("/build/refresh");
});
