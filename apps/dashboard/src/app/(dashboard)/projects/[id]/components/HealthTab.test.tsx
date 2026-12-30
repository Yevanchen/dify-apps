// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectUptimeDay } from "@repo/contracts";
import { baseDictionary } from "@/i18n";
import { HealthTab } from "./HealthTab";

vi.mock("@/context/ProjectSettingsContext", () => ({
  useProjectSettings: () => ({ projectData: { id: "app" } }),
}));
const listIncidents = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/projects", () => ({ projectsApi: { listIncidents } }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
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
