// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectUptimeDay } from "@repo/contracts";
import { baseDictionary } from "@/i18n";
import { HealthTab } from "./HealthTab";
import { LogsSettings } from "./LogsSettings";

const state = vi.hoisted(() => ({ id: "app", query: new URLSearchParams(), copy: vi.fn() }));
vi.mock("@/context/ProjectSettingsContext", () => ({
  useProjectSettings: () => ({ id: state.id, projectData: { id: state.id, name: "Checkout" } }),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => state.query }));
vi.mock("./logs/TerminalLogs", () => ({ TerminalLogs: () => <output>Following live logs</output> }));
vi.mock("./logs/ServerLogs", () => ({ ServerLogs: () => <output>Following requests</output> }));
vi.mock("@/lib/clipboard", () => ({ copyText: state.copy }));
vi.mock("@/lib/api/services", () => ({
  servicesApi: { getEnv: async () => ({ vars: [{ key: "WORKER_KEY", value: "private-worker" }] }) },
}));
const listIncidents = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/projects", () => ({
  projectsApi: { listIncidents, getEnv: async () => ({ data: [{ key: "KEY", value: "hidden-value" }] }) },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.id = "app";
  state.query = new URLSearchParams();
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps navigation and the watch warning with legacy responses that lack uptime", async () => {
  listIncidents.mockResolvedValueOnce({ watching: false });
  await act(async () => root.render(<HealthTab />));
  expect(host.textContent).toContain(baseDictionary.projects.health.watchOffBody);
  expect(host.textContent).not.toContain(baseDictionary.projects.health.uptime.title);
  expect(host.querySelector('a[href="/jobs"]')).toBeNull();
  expect(host.querySelector('a[href="/projects/app/monitoring"]')?.textContent).toBe("Monitoring");
  expect(host.querySelector('a[href="/projects/app/logs"]')?.textContent).toBe("Logs");
});

const days = Array.from({ length: 30 }, (_, i): ProjectUptimeDay => ({
  date: new Date(Date.UTC(2026, 8, i + 1)).toISOString().slice(0, 10),
  status: "operational", incidentCount: 0, downtimeMs: 0,
}));

it("shows all UTC days, the server percentage and the selected day's incident details", async () => {
  const history = [...days];
  history[0] = { ...days[0], status: "unmonitored" };
  history[1] = { ...days[1], status: "degraded", downtimeMs: 60_000, incidentCount: 1 };
  history[2] = { ...days[2], status: "outage", downtimeMs: 960_000, incidentCount: 2 };
  listIncidents.mockResolvedValueOnce({
    watching: true,
    uptime: { days: history, uptimePct: 99.958, totalDowntimeMs: 1_020_000, monitoredMs: 2_448_000_000 },
  });
  await act(async () => root.render(<HealthTab />));
  const strip = host.querySelector('section[aria-label="Uptime (SLA)"]')!;
  expect(strip.textContent).toContain("99.958%");
  expect(strip.textContent).toContain("17m 0s of downtime");
  expect(strip.textContent).toContain("30 days ago");
  expect(strip.textContent).toContain("Today");
  const bars = strip.querySelectorAll<HTMLButtonElement>("button");
  expect(bars).toHaveLength(30);
  expect(bars[0].classList.contains("bg-muted")).toBe(true);
  expect(bars[1].classList.contains("bg-warning-solid")).toBe(true);
  expect(bars[2].classList.contains("bg-danger-solid")).toBe(true);
  expect(bars[29].classList.contains("bg-success-solid")).toBe(true);
  expect(bars[29].getAttribute("aria-pressed")).toBe("true");
  expect(bars[2].getAttribute("aria-label")).toContain("2026-09-03 UTC · Outage");
  const detail = strip.querySelector('[aria-live="polite"]')!;
  await act(async () => bars[2].click());
  expect(detail.textContent).toContain("Outage · 16m 0s of downtime · Incidents (2)");
  await act(async () => bars[1].focus());
  expect(detail.textContent).toContain("2026-09-02 UTC · Degraded");
  await act(async () => { bars[0].dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  expect(detail.textContent).toContain("2026-09-01 UTC · Unmonitored");
});

it("shows a dash when no uptime was measured", async () => {
  listIncidents.mockResolvedValueOnce({
    watching: false,
    uptime: { days: days.map(day => ({ ...day, status: "unmonitored" })), uptimePct: null, totalDowntimeMs: 0, monitoredMs: 0 },
  });
  await act(async () => root.render(<HealthTab />));
  const strip = host.querySelector("section")!;
  expect(strip.textContent).toContain("—");
  expect(strip.textContent).not.toContain("%");
  expect(strip.textContent).not.toContain("of downtime");
});

const crash = {
  id: "inc1", projectId: "app", kind: "crash_loop", status: "open",
  serviceKey: "svc_worker", serviceId: "svc_worker", serviceName: "Worker",
  exitCode: 1, restartCount: 4, oomKilled: false, openedAt: "2026-10-01T05:10:00Z",
  logExcerpt: "Stack trace\nBearer secret-value",
};
const refresh = () => act(async () => {
  [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === baseDictionary.projects.health.refresh)!.click();
});

it("keeps the incident and timestamps the last successful read until the next successful refresh", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 1, 10, 23));
  listIncidents.mockResolvedValueOnce({ open: [crash], uptime: null });
  await act(async () => root.render(<HealthTab />));
  expect(host.textContent).toContain("Uptime unavailable");
  expect(host.textContent).not.toContain("100%");
  vi.setSystemTime(new Date(2026, 10, 1, 10, 28));
  listIncidents.mockRejectedValueOnce(new Error("offline"));
  await refresh();
  expect(host.textContent).toContain("Couldn't refresh · As of 10:23");
  expect(host.textContent).toContain("Worker");
  listIncidents.mockResolvedValueOnce({ open: [] });
  await refresh();
  expect(host.textContent).not.toContain("Couldn't refresh");
  expect(host.textContent).not.toContain("Worker");
});

it("does not show empty success or carry stale incidents into another project's failed first read", async () => {
  listIncidents.mockResolvedValueOnce({ open: [crash] });
  await act(async () => root.render(<HealthTab />));
  state.id = "other";
  listIncidents.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<HealthTab />));
  expect(host.textContent).toContain(baseDictionary.projects.health.loadFailed);
  expect(host.textContent).not.toContain(baseDictionary.projects.health.emptyOpen);
  expect(host.textContent).not.toContain("Worker");
  expect(host.textContent).not.toContain("As of");
});

it("opens the exact saved trace from Health with live scrolling paused and the service retained", async () => {
  listIncidents.mockResolvedValueOnce({ open: [crash] });
  await act(async () => root.render(<HealthTab />));
  const href = host.querySelector<HTMLAnchorElement>('a[href*="previous=1"]')!.href;
  state.query = new URL(href).searchParams;
  expect(state.query.get("incident")).toBe("inc1");
  expect(state.query.get("service")).toBe("svc_worker");
  listIncidents.mockResolvedValueOnce({
    open: [{ ...crash, id: "inc2", logExcerpt: "different trace" }],
    resolved: [{ ...crash, status: "resolved" }],
  });
  await act(async () => root.render(<LogsSettings />));
  expect(host.textContent).toContain("Auto-scroll paused");
  expect(host.textContent).not.toContain("Following");
  expect(host.querySelector("pre")?.textContent).toBe("Stack trace\nBearer ***");
  expect(host.querySelector('a[href="/projects/app/logs?service=svc_worker"]')?.textContent).toContain("View live logs");
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Copy diagnosis for AI"]')!.click());
  const markdown = state.copy.mock.calls[0][0];
  expect(markdown).toContain("restartCount=4");
  expect(markdown).toContain("KEY=(hidden)");
  expect(markdown).toContain("WORKER_KEY=(hidden)");
  expect(markdown).toContain("/projects/app/logs?previous=1&incident=inc1&service=svc_worker");
  expect(markdown).not.toMatch(/different trace|secret-value|hidden-value|private-worker/);
});

it("opens an exited workload from the generic previous link and handles missing excerpts honestly", async () => {
  state.query = new URLSearchParams("previous=1");
  listIncidents.mockResolvedValueOnce({
    open: [{ ...crash, kind: "unhealthy", exitCode: null, logExcerpt: "unrelated" }, { ...crash, kind: "down" }],
    resolved: [],
  });
  await act(async () => root.render(<LogsSettings />));
  expect(host.textContent).toContain("Stack trace");
  expect(host.textContent).not.toContain("unrelated");
  state.query = new URLSearchParams("previous=1&incident=missing");
  listIncidents.mockResolvedValueOnce({ open: [crash], resolved: [] });
  await act(async () => root.render(<LogsSettings />));
  expect(host.textContent).toContain(baseDictionary.issues.honesty.noExcerpt);
  expect(host.textContent).not.toContain("Stack trace");
  expect(host.textContent).not.toContain("Following");
});
