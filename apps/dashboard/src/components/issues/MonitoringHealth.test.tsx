// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { loadDictionary } from "@/i18n";
import type { MonitoringHealthSnapshot, WorkloadHealthRow } from "@/lib/api/issues";
import { MonitoringHealth } from "./MonitoringHealth";

const mocks = vi.hoisted(() => ({
  health: vi.fn(),
  update: vi.fn(),
  scan: vi.fn(),
  toast: vi.fn(),
  org: "org-one",
}));
vi.mock("@/lib/api", () => ({
  issuesApi: { health: mocks.health, scanHealth: mocks.scan },
  jobsApi: { update: mocks.update },
  getApiErrorMessage: (error: Error, fallback: string) => error.message || fallback,
}));
vi.mock("@/lib/api/client", () => ({ getActiveOrganizationId: () => mocks.org }));
vi.mock("@/components/toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("recharts", () => {
  const Empty = () => null;
  return {
    Bar: Empty,
    BarChart: Empty,
    Cell: Empty,
    Pie: Empty,
    PieChart: Empty,
    ResponsiveContainer: Empty,
    Tooltip: Empty,
    XAxis: Empty,
    YAxis: Empty,
  };
});

let snapshot: MonitoringHealthSnapshot;
let root: Root;
let container: HTMLDivElement;
const base = (): MonitoringHealthSnapshot => ({
  data: [],
  watching: false,
  capabilities: { current: true, continuous: true },
  currentScan: null,
  watcher: {
    key: "services:health-watch",
    schedule: "* * * * *",
    available: true,
    eventsEnabled: false,
    canManage: true,
    runsWhileAppOpen: true,
  },
});
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const render = () =>
  act(async () => {
    root.render(
      <I18nProvider>
        <MonitoringHealth />
      </I18nProvider>,
    );
  });
const click = (text: string) =>
  act(async () => {
    expect(button(text)).toBeDefined();
    button(text)!.click();
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  mocks.org = "org-one";
  snapshot = base();
  mocks.health.mockReset().mockImplementation(async () => structuredClone(snapshot));
  mocks.update.mockReset().mockImplementation(async (_key, patch) => {
    snapshot.watching = patch.enabled;
    return {};
  });
  mocks.scan.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("automatic monitoring controls", () => {
  it("only reads the snapshot on entry and enables/disables the existing job on request", async () => {
    await render();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.scan).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Keep Dify Apps running");
    expect(container.textContent).toContain("Cloud workloads are excluded");
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    await act(async () => details.querySelector("summary")!.click());
    expect(details.open).toBe(true);
    await click("Enable monitoring");
    expect(mocks.update).toHaveBeenLastCalledWith("services:health-watch", { enabled: true });
    expect(button("Disable monitoring")).toBeDefined();
    expect(container.textContent).toContain("Failures and recovery are tracked in Issues");
    expect(mocks.scan).not.toHaveBeenCalled();
    await click("Disable monitoring");
    expect(mocks.update).toHaveBeenLastCalledWith("services:health-watch", { enabled: false });
    expect(button("Enable monitoring")).toBeDefined();
  });

  it("shows a failed enable without pretending monitoring is active", async () => {
    mocks.update.mockRejectedValue(new Error("Could not save the schedule"));
    await render();
    await click("Enable monitoring");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save the schedule",
    );
    expect(button("Disable monitoring")).toBeUndefined();
    expect(button("Enable monitoring")).toBeDefined();
  });

  it("does not offer instance-wide mutations to a reader", async () => {
    snapshot.watcher.canManage = false;
    await render();
    expect(button("Enable monitoring")).toBeUndefined();
    expect(container.textContent).toContain("An instance administrator");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("explains an unavailable worker instead of hiding the monitoring option", async () => {
    snapshot.capabilities.continuous = false;
    snapshot.watcher.available = false;
    snapshot.watcher.canManage = false;
    await render();
    expect(container.textContent).toContain("Background jobs are disabled");
    expect(button("Enable monitoring")).toBeUndefined();
  });

  it("refreshes a manual snapshot without enabling automatic monitoring", async () => {
    const completedAt = new Date().toISOString();
    const result = {
      completedAt,
      summary: {
        servers: 1,
        projects: 1,
        workloads: 1,
        opened: 0,
        escalated: 0,
        resolved: 0,
        stale: 0,
        unreachable: 0,
        unresolved: 0,
        skipped: 0,
        indeterminate: 0,
        pending: 0,
        recovering: 0,
        errors: 0,
      },
    };
    mocks.scan.mockImplementation(async () => {
      snapshot.currentScan = result;
      snapshot.data = [
        {
          projectId: "p1",
          projectName: "Project",
          projectSlug: "project",
          serviceId: "s1",
          serviceKey: "s1",
          serviceName: "Worker",
          serverId: "host",
          serverName: "Host",
          containerId: "c1",
          state: "healthy",
          observedAt: completedAt,
        },
      ];
      return { data: result };
    });
    await render();
    await click("Check now");
    expect(mocks.scan).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Healthy at last check");
    expect(container.textContent).toContain("On demand");
    expect(button("Enable monitoring")).toBeDefined();
    expect(button("Disable monitoring")).toBeUndefined();
  });
});

describe("cached monitoring reads", () => {
  it("skips hidden tabs and overlapping reads, and refreshes on return", async () => {
    let resolve!: (value: MonitoringHealthSnapshot) => void;
    mocks.health.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(mocks.health).toHaveBeenCalledTimes(1);
    await act(async () => resolve(snapshot));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.health).toHaveBeenCalledTimes(1);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mocks.health).toHaveBeenCalledTimes(2);
  });

  it("discards responses from the previous workspace", async () => {
    let resolve!: (value: MonitoringHealthSnapshot) => void;
    mocks.health.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await render();
    mocks.org = "org-two";
    snapshot.watching = true;
    await act(async () => resolve(snapshot));
    expect(button("Disable monitoring")).toBeUndefined();
    expect(container.textContent).toContain("Loading health snapshot");
  });

  it("shows unknown coverage without reporting it as a confirmed issue", async () => {
    snapshot.watching = true;
    snapshot.data = [
      {
        projectId: "p1",
        projectName: "Project",
        projectSlug: "project",
        serviceId: "s1",
        serviceKey: "s1",
        serviceName: "Worker",
        serverId: "host",
        serverName: "Host",
        containerId: "c1",
        state: "unknown",
        observedAt: new Date().toISOString(),
      },
    ];
    await render();
    expect(container.textContent).toContain("Partial");
    expect(container.textContent).not.toContain("Healthy at last check");
    expect(container.textContent).not.toContain("1 problems");
    expect(container.textContent).not.toContain("0%");
    expect(container.textContent).toContain("—");
  });

  it("uses newer automatic observations instead of stale manual-scan warnings", async () => {
    snapshot.watching = true;
    snapshot.data = [
      {
        projectId: "p1",
        projectName: "Project",
        projectSlug: "project",
        serviceId: "s1",
        serviceKey: "s1",
        serviceName: "Worker",
        serverId: "host",
        serverName: "Host",
        containerId: "c1",
        state: "healthy",
        observedAt: "2026-09-24T12:01:00.000Z",
      },
    ];
    snapshot.currentScan = {
      completedAt: "2026-09-24T12:00:00.000Z",
      summary: {
        servers: 1,
        projects: 1,
        workloads: 1,
        opened: 0,
        escalated: 0,
        resolved: 0,
        stale: 0,
        unreachable: 1,
        unresolved: 0,
        skipped: 0,
        indeterminate: 1,
        pending: 0,
        recovering: 0,
        errors: 0,
      },
    };
    await render();
    expect(container.textContent).toContain("Healthy at last check");
    expect(container.textContent).not.toContain("Current check completed with partial coverage");
  });
});

describe("workload health views", () => {
  const group = (name: string) => [...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")]
    .find(element => element.textContent?.includes(name))!;
  const service = (name: string) => [...container.querySelectorAll<HTMLAnchorElement>('a[href$="/health"]')]
    .find(element => element.textContent === name)?.closest("li");

  beforeEach(() => {
    const web: WorkloadHealthRow = {
      projectId: "p1", projectName: "Store", projectSlug: "store",
      serviceId: "web", serviceKey: "web", serviceName: "Web",
      serverId: "host1", serverName: "East", containerId: "c1",
      state: "healthy", observedAt: new Date().toISOString(),
      environmentType: "staging", deploymentVersion: 7, releaseVersion: "2.1.0",
      healthCheckPath: "/ready", replicaCount: 3, avgResponseTimeMs: 42, p95ResponseTimeMs: 120,
    };
    snapshot.data = [
      web,
      { ...web, serviceId: "jobs", serviceKey: "jobs", serviceName: "Jobs", containerId: "c2",
        state: "unhealthy", healthCheckPath: "redis-cli ping", replicaCount: 1 },
      { ...web, projectId: "p2", projectName: "Search", serviceName: "Index", state: "down",
        containerId: "", replicaCount: 0, healthCheckPath: null, p95ResponseTimeMs: null, avgResponseTimeMs: 0 },
      { ...web, projectId: "p3", projectName: "Reports", serviceName: "Charts", state: "unknown",
        serverId: "host2", serverName: "West", replicaCount: null, avgResponseTimeMs: null, p95ResponseTimeMs: null },
    ];
  });

  it("filters every status independently and clears the active card back to all services", async () => {
    snapshot.data.push({
      ...snapshot.data[0], serviceId: "api", serviceKey: "api", serviceName: "API",
      containerId: "c5", state: "crash_loop",
    });
    await render();
    const statuses = [
      ["Healthy", "Web"], ["Unhealthy", "Jobs"], ["Crash loop", "API"],
      ["Down", "Index"], ["Unknown", "Charts"],
    ];
    for (const [label, name] of statuses) {
      await click(`${label}1`);
      expect(button(`${label}1`)?.getAttribute("aria-pressed")).toBe("true");
      expect(button(`${label}1`)?.classList.contains("bg-info-bg/50")).toBe(true);
      expect(button(`${label}1`)?.querySelector(".bg-primary")).toBeTruthy();
      expect(button("All services")?.getAttribute("aria-pressed")).toBe("false");
      expect(button("Needs attention")?.getAttribute("aria-pressed")).toBe("false");
      expect(container.querySelectorAll('a[href$="/health"]')).toHaveLength(1);
      expect(service(name)).toBeTruthy();
    }
    expect(group("West").textContent).not.toContain("problem");
    expect(button("Down1")?.getAttribute("aria-pressed")).toBe("false");
    await click("Unknown1");
    expect(button("Unknown1")?.getAttribute("aria-pressed")).toBe("false");
    expect(button("All services")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll('a[href$="/health"]')).toHaveLength(5);
  });

  it("combines status cards with search and preserves the query when changing views or clearing", async () => {
    await render();
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "store");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Down1");
    expect(container.textContent).toContain("No services match this filter.");
    await click("Healthy1");
    expect(group("Store")).toBeTruthy();
    expect(service("Jobs")).toBeUndefined();
    await click("Flat");
    expect(service("Web")).toBeTruthy();
    expect(service("Jobs")).toBeUndefined();
    await click("Healthy1");
    expect(service("Jobs")).toBeTruthy();
    expect(service("Index")).toBeUndefined();
    expect(search.value).toBe("store");
  });

  it("labels the latency window and estimate in both views, distinguishing zero from missing data", async () => {
    await render();
    expect(group("Store").textContent).toContain("Last 24h · Est. P95 120ms");
    expect(group("Search").textContent).toContain("Last 24h · Avg 0ms");
    expect(group("Reports").textContent).toContain("Last 24h · —");
    expect(group("Reports").textContent).not.toContain("0ms");
    await click("Flat");
    expect(service("Web")?.textContent).toContain("Last 24h · Est. P95 120ms");
    expect(service("Index")?.textContent).toContain("Last 24h · Avg 0ms");
    expect(service("Charts")?.textContent).toContain("Last 24h · —");
    expect(service("Charts")?.textContent).not.toContain("0ms");
  });

  it("keeps the snapshot and last successful read time on a failed poll until recovery", async () => {
    vi.setSystemTime(new Date(2026, 9, 12, 9, 31, 54));
    await render();
    mocks.health.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(container.textContent).toContain("Couldn't refresh · As of 09:31");
    expect(container.textContent).toContain("P95 120ms");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await click("Retry");
    expect(container.textContent).not.toContain("Couldn't refresh");
    expect(service("Web")).toBeTruthy();
  });

  it("does not mark a failed initial read stale or show a success score for partial coverage", async () => {
    mocks.health.mockRejectedValueOnce(new Error("not available"));
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("not available");
    expect(container.textContent).not.toContain("As of");
    snapshot.data = [snapshot.data[0]];
    snapshot.currentScan = {
      completedAt: new Date().toISOString(),
      summary: {
        servers: 2, projects: 1, workloads: 1, opened: 0, escalated: 0, resolved: 0, stale: 0,
        unreachable: 1, unresolved: 0, skipped: 0, indeterminate: 0, pending: 0, recovering: 0, errors: 0,
      },
    };
    await click("Retry");
    expect(container.textContent).toContain("Partial");
    expect(container.textContent).not.toContain("100%");
  });

  it("localizes known environments in both views and preserves unknown environment names", async () => {
    snapshot.data[0].environmentType = "production";
    snapshot.data[2].environmentType = "preview";
    snapshot.data[3].environmentType = "development";
    const zh = await loadDictionary("zh");
    const names = zh.projectSettings.domainExposure.environment;
    await act(async () => root.render(
      <I18nProvider initialLocale="zh" initialDictionary={zh}>
        <MonitoringHealth />
      </I18nProvider>,
    ));
    expect(group("Store").textContent).toContain(names.production);
    expect(group("Search").textContent).toContain(names.preview);
    expect(group("Reports").textContent).toContain(names.development);
    await click(zh.issues.monitoring.health.viewFlat);
    expect(service("Web")?.textContent).toContain(names.production);
    expect(service("Jobs")?.textContent).toContain("staging");
  });

  it("opens the server → project → service hierarchy with the worst state and confirmed problem counts", async () => {
    await render();
    expect(button("Tree")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll("h3 button[aria-expanded=true]")).toHaveLength(2);
    expect(container.querySelectorAll("h4 button[aria-expanded=true]")).toHaveLength(3);
    const east = group("East");
    const store = group("Store");
    expect(east.closest("section")!.contains(store)).toBe(true);
    expect(east.textContent).toContain("Down");
    expect(east.textContent).toContain("2 problems");
    expect(store.textContent).toContain("Unhealthy");
    expect(store.textContent).toContain("1 problem");
    expect(group("West").textContent).toContain("Unknown");
    expect(group("West").textContent).not.toContain("problem");
    expect(store.closest("section")!.querySelectorAll("li")).toHaveLength(2);
    expect(service("Web")?.closest("section")).toBe(store.closest("section"));
    for (const label of ["staging", "v7", "2.1.0", "P95 120ms"]) expect(store.textContent).toContain(label);
    expect(group("Search").textContent).toContain("Avg 0ms");
    expect(group("Reports").textContent).not.toContain("ms");
    expect(service("Web")?.querySelector("code")?.textContent).toBe("/ready");
    expect(service("Web")?.textContent).toContain("×3");
    expect(service("Web")?.querySelector("time")?.dateTime).toBe(snapshot.data[0].observedAt);
    expect(service("Index")?.textContent).toContain("×0");
    expect(service("Charts")?.textContent).not.toContain("×");
    const header = store.closest("h4")!.parentElement!;
    expect(header.querySelector('a[title="Monitoring"]')?.getAttribute("href")).toBe("/projects/p1/monitoring");
    expect(header.querySelector('a[title="Logs"]')?.getAttribute("href")).toBe("/projects/p1/logs");
    expect(store.querySelector("a")).toBeNull();
  });

  it("toggles each level independently and preserves collapsed groups on refresh", async () => {
    await render();
    await act(async () => group("Store").click());
    expect(group("Store").getAttribute("aria-expanded")).toBe("false");
    expect(service("Web")).toBeUndefined();
    expect(service("Index")).toBeTruthy();
    await act(async () => group("East").click());
    expect(group("Store")).toBeUndefined();
    expect(service("Charts")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(group("East").getAttribute("aria-expanded")).toBe("false");
    await act(async () => group("East").click());
    expect(group("Store").getAttribute("aria-expanded")).toBe("false");
    await act(async () => group("Store").click());
    expect(service("Web")).toBeTruthy();
    await click("Collapse all");
    expect(container.querySelectorAll('a[href$="/health"]')).toHaveLength(0);
    expect(group("West").getAttribute("aria-expanded")).toBe("false");
    await click("Expand all");
    expect(container.querySelectorAll('a[href$="/health"]')).toHaveLength(4);
  });

  it("groups the filtered rows and shows bulk controls only for multiple groups", async () => {
    snapshot.data = snapshot.data.slice(0, 3);
    await render();
    expect(button("Collapse all")).toBeDefined();
    await click("Needs attention");
    expect(service("Web")).toBeUndefined();
    expect(service("Jobs")).toBeTruthy();
    await click("Flat");
    expect(button("Flat")?.getAttribute("aria-pressed")).toBe("true");
    expect(group("East")).toBeUndefined();
    expect(button("Collapse all")).toBeUndefined();
    expect(service("Web")).toBeUndefined();
    await click("All services");
    for (const label of ["Store · East", "v7", "2.1.0", "/ready", "×3", "P95 120ms"]) {
      expect(service("Web")?.textContent).toContain(label);
    }
    await click("Tree");
    snapshot.data = snapshot.data.slice(0, 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(group("Store")).toBeDefined();
    expect(button("Collapse all")).toBeUndefined();
  });

  it.each(["Tree", "Flat"])("follows the service link from the %s row while leaving other links and selections alone", async view => {
    await render();
    await click(view);
    const row = service("Web")!;
    const links = [...row.querySelectorAll("a")];
    const hrefs = ["/projects/p1/health", "/projects/p1/monitoring", "/projects/p1/logs"];
    expect(links.map(a => a.getAttribute("href"))).toEqual(hrefs);
    expect(container.querySelector("a a")).toBeNull();
    const navigations: string[] = [];
    container.addEventListener("click", event => {
      const link = event.target instanceof Element && event.target.closest("a");
      if (!link) return;
      event.preventDefault();
      navigations.push(link.getAttribute("href")!);
    });
    row.click();
    row.querySelector("code")!.click();
    const arrow = row.querySelector('[data-icon="chevron-right"]')!;
    expect(arrow.classList.contains("rtl:rotate-180")).toBe(true);
    arrow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    for (const link of links) link.click();
    expect(navigations).toEqual([hrefs[0], hrefs[0], hrefs[0], ...hrefs]);

    for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { button: 1 }, { button: 2 }]) {
      row.dispatchEvent(new MouseEvent("click", { ...init, bubbles: true }));
    }
    vi.spyOn(window.getSelection()!, "toString").mockReturnValue("/ready");
    row.click();
    expect(navigations).toHaveLength(6);
  });
});
