// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { issuesApi, type IssueCounts } from "@/lib/api/issues";
import { getActiveOrganizationId, setActiveOrganizationId } from "@/lib/api/client";
import { useIssueCounts } from "@/hooks/useIssueCounts";
import { Sidebar } from "./sidebar";
import { DashboardShell } from "./dashboard-shell";
import { SidebarLayoutProvider, useSidebarCollapseRequest } from "@/context/SidebarLayoutContext";
import { DashboardPaymentsProvider, PendingCheckoutsProvider } from "./billing/PendingCheckoutsContext";
import { WORKSPACE_NAME_CHANGED } from "@/lib/workspace-name";

const mocks = vi.hoisted(() => ({
  pathname: "/monitoring",
  productView: "platform" as "platform" | "mail",
  widePlans: false,
  cloudConnected: false,
  summary: vi.fn(),
  feed: vi.fn(),
  organization: vi.fn(),
  organizations: vi.fn(),
  projects: vi.fn(),
  payments: vi.fn(),
  management: vi.fn(),
  updates: vi.fn(),
}));
vi.mock("./updates/useUpdates", () => ({ useUpdates: mocks.updates }));
vi.mock("./updates/UpdateCenter", () => ({ UpdateCenter: () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "user-a" }, session: { activeOrganizationId: "org-a" } } }),
  authClient: {
    organization: {
      list: mocks.organizations,
      getFullOrganization: mocks.organization,
    },
  },
  signOut: vi.fn(),
}));
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-a", name: "Operator" } }),
}));
vi.mock("@/context/CloudContext", () => ({ useCloud: () => ({ connected: mocks.cloudConnected }) }));
vi.mock("@/context/PlatformContext", () => ({
  usePlatform: () => ({ selfHosted: true, deployMode: "docker", productView: mocks.productView }),
}));
vi.mock("@/components/theme-provider", () => ({
  useTheme: () => ({ resolvedTheme: "light", toggle: vi.fn() }),
}));
vi.mock("@/lib/api/client", async (original) => {
  const actual = await original<typeof import("@/lib/api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: (path: string) => {
        if (path === "issues/summary") return mocks.summary();
        if (path === "issues" || path === "issues?status=resolved") return mocks.feed(path);
        if (path === "projects/home") return mocks.projects();
        if (path === "billing/checkouts") return mocks.payments();
        if (path === "/billing/manage") return mocks.management();
        throw new Error(`Unexpected GET ${path}`);
      },
    },
  };
});

const counts: IssueCounts = { outage: 1, actionRequired: 2, advisory: 5, total: 8 };
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = "/monitoring";
  mocks.productView = "platform";
  mocks.widePlans = false;
  mocks.cloudConnected = false;
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.organization.mockResolvedValue({ data: { id: "org-a" } });
  mocks.organizations.mockResolvedValue({ data: [] });
  mocks.summary.mockResolvedValue({ data: counts });
  mocks.projects.mockResolvedValue({ success: true, projects: [] });
  mocks.payments.mockResolvedValue({ data: { items: [] } });
  mocks.management.mockResolvedValue({ data: { pendingCheckout: false, subscription: null, change: null } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setActiveOrganizationId(null);
});
function PlanLayoutRequest() {
  useSidebarCollapseRequest(mocks.pathname === "/billing/plans" && mocks.widePlans);
  return null;
}

it("keeps Support and Billing off the enterprise rail whether or not the account connects to Cloud", async () => {
  for (const connected of [false, true]) {
    mocks.cloudConnected = connected;
    await render();
    expect(host.querySelector('nav a[href="/support"]')).toBeNull();
    expect(host.querySelector('nav a[href^="/billing"]')).toBeNull();
    expect(host.querySelector('nav a[href="/referrals"]')).toBeNull();
  }
});

it.each(["platform", "mail"] as const)("keeps Dify Apps navigation and the account menu for a %s preference", async (view) => {
  mocks.productView = view;
  await render();
  expect(host.textContent).toContain("Dify Apps");
  expect(host.querySelector('a[href="/library"]')?.textContent).toBe("New App");
  const navHrefs = [...host.querySelectorAll("nav a")].map((el) => el.getAttribute("href"));
  expect(navHrefs).toEqual(["/apps", "/monitoring", "/providers", "/servers", "/backups"]);
  for (const gone of ["/projects", "/resources", "/domains", "/jobs", "/actions", "/assistant", "/settings", "/audit", "/settings?tab=mcp"]) {
    expect(host.querySelector(`nav a[href="${gone}"]`)).toBeNull();
  }
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  await act(async () => trigger.click());
  const portal = [...host.querySelectorAll("button")].find((button) => button.textContent.includes("Dify Portal"));
  expect(host.textContent).toContain(baseDictionary.dashboard.user.logout);
  expect(portal?.disabled).toBe(true);
  expect(portal?.textContent).toContain("Coming soon");
  expect(host.querySelector('a[href="/settings?tab=mcp"]')?.textContent).toContain(baseDictionary.dashboard.nav.cliMcp);
  expect(host.querySelector('a[href="/settings"]')?.textContent).toContain(baseDictionary.dashboard.nav.settings);
  expect(host.querySelector('a[href="/audit"]')?.textContent).toContain(baseDictionary.dashboard.nav.audit);
});

it.each(["/", "/projects", "/projects/project-a", "/apps", "/apps/new"])("highlights Apps at %s and keeps /apps canonical", async (path) => {
  mocks.pathname = path;
  await render();
  const apps = host.querySelector('nav a[href="/apps"]');
  expect(apps?.textContent).toBe(baseDictionary.dashboard.nav.apps);
  expect(apps?.getAttribute("aria-current")).toBe("page");
});

it("renders Cloud providers, Servers, and Backups in Infrastructure with active state and no count badges", async () => {
  mocks.pathname = "/providers/hetzner";
  await render();
  const providers = host.querySelector<HTMLAnchorElement>('nav a[href="/providers"]');
  const servers = host.querySelector<HTMLAnchorElement>('nav a[href="/servers"]');
  const backups = host.querySelector<HTMLAnchorElement>('nav a[href="/backups"]');
  expect(providers?.textContent).toContain(baseDictionary.dashboard.nav.providers);
  expect(providers?.getAttribute("aria-current")).toBe("page");
  expect(providers?.querySelector(".tabular-nums")).toBeNull();
  expect(servers?.textContent).toContain(baseDictionary.dashboard.nav.servers);
  expect(servers?.getAttribute("aria-current")).toBeNull();
  expect(backups?.textContent).toContain(baseDictionary.dashboard.nav.backups);
  expect(backups?.querySelector(".tabular-nums")).toBeNull();

  await navigate("/backups/dest-1");
  expect(host.querySelector('nav a[href="/providers"]')?.getAttribute("aria-current")).toBeNull();
  expect(host.querySelector('nav a[href="/backups"]')?.getAttribute("aria-current")).toBe("page");
});

it("exposes CLI & MCP, Settings, and Audit log from the org switcher popover when orgs are loaded", async () => {
  mocks.organizations.mockResolvedValue({ data: [{ id: "org-a", name: "SpaceX" }] });
  await render();
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  await act(async () => trigger.click());
  expect(host.querySelector('a[href="/settings?tab=mcp"]')).not.toBeNull();
  expect(host.querySelector('a[href="/settings"]')).not.toBeNull();
  expect(host.querySelector('a[href="/audit"]')).not.toBeNull();
});

it.each([
  { workspaceId: "managed-workspace" },
  { deployTarget: "cloud" },
  { source: "cloud" },
])("keeps the enterprise rail unchanged for an existing Cloud project when disconnected: %o", async (cloudProject) => {
  mocks.projects.mockResolvedValue({ success: true, projects: [{ id: "cloud-project", ...cloudProject }] });
  await render();
  expect(host.querySelector('nav a[href="/support"]')).toBeNull();
  expect(host.querySelector('nav a[href="/billing"]')).toBeNull();
  expect(host.querySelector('nav a[href="/apps"]')).not.toBeNull();
  expect(mocks.projects).toHaveBeenCalledOnce();
});

async function render(props: ComponentProps<typeof Sidebar> = {}, payments = false) {
  const content = <SidebarLayoutProvider><Sidebar {...props} /><PlanLayoutRequest /></SidebarLayoutProvider>;
  await act(async () =>
    root.render(
      <I18nProvider productView={mocks.productView}>
        {payments ? <DashboardPaymentsProvider><PendingCheckoutsProvider>{content}</PendingCheckoutsProvider></DashboardPaymentsProvider> : content}
      </I18nProvider>,
    ),
  );
}

it("shows the saved workspace name even when the initial list is still loading", async () => {
  let resolveList!: (result: { data: { id: string; name: string }[] }) => void;
  mocks.organizations.mockReturnValue(
    new Promise((resolve) => {
      resolveList = resolve;
    }),
  );
  await render();
  const renamed = (organizationId: string, name: string) =>
    window.dispatchEvent(new CustomEvent(WORKSPACE_NAME_CHANGED, { detail: { organizationId, name } }));
  await act(async () => {
    renamed("org-a", "Design team");
    resolveList({ data: [{ id: "org-a", name: "Previous name" }] });
  });
  expect(host.textContent).toContain("Design team");
  await act(async () => renamed("org-b", "Other workspace"));
  expect(host.textContent).toContain("Design team");
  expect(host.textContent).not.toContain("Other workspace");
  await act(async () => renamed("org-a", "New name"));
  expect(host.textContent).toContain("New name");
  expect(mocks.organizations).toHaveBeenCalledOnce();
});

it("renders no billing link or pending-payment badge even when Cloud has pending checkouts", async () => {
  mocks.cloudConnected = true;
  mocks.payments.mockResolvedValue({ data: { items: [{ id: "one", server: { id: "space-a" } }] } });
  mocks.management.mockResolvedValue({ data: { pendingCheckout: true, subscription: null, change: null } });
  await render({}, true);
  expect(host.querySelector('a[href^="/billing"]')).toBeNull();
  expect(host.querySelector('a[aria-label*="Pending"]')).toBeNull();
});

it("does not request payment data on an installation disconnected from Cloud", async () => {
  await render({}, true);
  expect(mocks.payments).not.toHaveBeenCalled();
  expect(mocks.management).not.toHaveBeenCalled();
});
const monitoring = () => host.querySelector<HTMLAnchorElement>('a[href="/monitoring"]')!;
const badge = () => monitoring().querySelector(".tabular-nums");
const sidebarToggle = () => host.querySelector<HTMLButtonElement>(
  'button[aria-controls="dashboard-sidebar"]',
)!;

async function navigate(pathname: string) {
  mocks.pathname = pathname;
  await render();
}

describe("Sidebar collapse", () => {
  it("keeps the normal preference on legacy billing routes even when a plan requests collapse", async () => {
    mocks.widePlans = true;
    await navigate("/");
    await navigate("/billing/plans");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
    await act(async () => sidebarToggle().click());
    await navigate("/apps");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("temporarily collapses on Scale and restores the desktop preference on exit", async () => {
    await navigate("/");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
    await navigate("/scale");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
    await act(async () => sidebarToggle().click());
    await navigate("/scale/details");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
    await navigate("/apps");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
    await navigate("/scale");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("restores a collapsed preference after manually expanding Scale", async () => {
    await navigate("/");
    await act(async () => sidebarToggle().click());
    await navigate("/scale");
    await act(async () => sidebarToggle().click());
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
    await navigate("/projects");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the mobile drawer fully without changing the desktop preference", async () => {
    await navigate("/scale");
    const onCloseMobile = vi.fn();
    await render({ mobileOpen: true, onCloseMobile });
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
    await act(async () => sidebarToggle().click());
    expect(onCloseMobile).toHaveBeenCalledOnce();
    await render();
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
    await navigate("/");
    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("true");
  });
});

describe("Monitoring sidebar count", () => {
  it("adds affected resources and domain exposure to actionable issues in DashboardShell", async () => {
    mocks.updates.mockReturnValue({ affectedResourceCount: 2, exposureAttentionCount: 4 });
    await act(async () => root.render(<DashboardShell>Overview</DashboardShell>));
    expect(badge()?.textContent).toBe("9");
    await act(async () => sidebarToggle().click());
    expect(monitoring().getAttribute("aria-label")).toBe("Monitoring: 9 issues");
  });

  it("keeps the unified distinct Apps count alongside actionable issues, excluding updates", async () => {
    mocks.projects.mockResolvedValue({
      success: true,
      projects: [{ id: "project-a" }, { id: "project-b", isApp: true }, { id: "project-a" }],
    });
    await render();
    expect(host.querySelector('a[href="/apps"] .tabular-nums')?.textContent).toBe("2");
    expect(badge()?.textContent).toBe("3");
    expect(monitoring().textContent).toContain(baseDictionary.dashboard.nav.monitoring);
    await act(async () => sidebarToggle().click());
    expect(monitoring().getAttribute("aria-label")).toBe("Monitoring: 3 issues");
    expect(badge()?.textContent).toBe("3");
  });

  it("adds affected resources to the red Monitoring count and clears it after resolution", async () => {
    await render({ securityCount: 2 });
    expect(badge()?.textContent).toBe("5");
    mocks.summary.mockResolvedValue({ data: { outage: 0, actionRequired: 0, advisory: 4, total: 4 } });
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => sidebarToggle().click());
    expect(badge()?.classList.contains("text-danger")).toBe(true);
    expect(monitoring().getAttribute("aria-label")).toBe("Monitoring: 2 issues");
    await render({ securityCount: 0 });
    expect(badge()).toBeNull();
  });

  it("shows no count until the workspace and summary have loaded", async () => {
    let ready!: (result: { data: { id: string } }) => void;
    mocks.organization.mockReturnValue(
      new Promise((resolve) => {
        ready = resolve;
      }),
    );
    await render();
    expect(badge()).toBeNull();
    expect(mocks.summary).not.toHaveBeenCalled();
    await act(async () => ready({ data: { id: "org-a" } }));
    expect(badge()?.textContent).toBe("3");
  });

  it("hides the count when only updates remain and refreshes it as issues change", async () => {
    await render();
    mocks.summary.mockResolvedValueOnce({
      data: { outage: 0, actionRequired: 0, advisory: 5, total: 5 },
    });
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(badge()).toBeNull();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(badge()?.textContent).toBe("3");
  });

  it("uses refreshed open-feed counts immediately and ignores resolved history", async () => {
    await render();
    mocks.feed.mockResolvedValueOnce({
      data: [],
      counts: { outage: 0, actionRequired: 1, advisory: 5, total: 6 },
      status: "open",
    });
    await act(async () => {
      await issuesApi.list();
    });
    expect(badge()?.textContent).toBe("1");
    mocks.feed.mockResolvedValueOnce({ data: [], counts, status: "resolved" });
    await act(async () => {
      await issuesApi.list("resolved");
    });
    expect(badge()?.textContent).toBe("1");
  });

  it("does not let an older summary replace the result of a completed repair", async () => {
    let finish!: (result: { data: IssueCounts }) => void;
    mocks.summary.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await render();
    mocks.feed.mockResolvedValueOnce({
      data: [],
      counts: { outage: 0, actionRequired: 0, advisory: 5, total: 5 },
      status: "open",
    });
    await act(async () => {
      await issuesApi.list();
    });
    await act(async () => finish({ data: counts }));
    expect(badge()).toBeNull();
  });

  it("retains known issues during a failed read and skips polling in a hidden tab", async () => {
    await render();
    mocks.summary.mockRejectedValueOnce(new Error("Offline"));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(badge()?.textContent).toBe("3");
    const requests = mocks.summary.mock.calls.length;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(mocks.summary).toHaveBeenCalledTimes(requests);
    visibility.mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(mocks.summary).toHaveBeenCalledTimes(requests + 1);
  });
});

function Count({ organizationId }: { organizationId: string | null | undefined }) {
  const result = useIssueCounts(organizationId);
  return <output>{result ? result.outage + result.actionRequired : "unknown"}</output>;
}
async function renderCount(organizationId: string | null | undefined) {
  setActiveOrganizationId(organizationId ?? null);
  await act(async () => root.render(<Count organizationId={organizationId} />));
}

describe("issue count lifecycle", () => {
  it("waits for workspace selection and rejects responses from the previous workspace", async () => {
    await renderCount(undefined);
    expect(host.textContent).toBe("unknown");
    expect(mocks.summary).not.toHaveBeenCalled();
    let finish!: (result: { data: IssueCounts }) => void;
    mocks.summary.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await renderCount("org-a");
    let finishFeed!: (result: object) => void;
    mocks.feed.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFeed = resolve;
      }),
    );
    const oldFeed = issuesApi.list();
    mocks.summary.mockResolvedValueOnce({
      data: { outage: 0, actionRequired: 1, advisory: 0, total: 1 },
    });
    await renderCount("org-b");
    expect(getActiveOrganizationId()).toBe("org-b");
    expect(host.textContent).toBe("1");
    await act(async () => {
      finish({ data: counts });
      finishFeed({ data: [], counts, status: "open" });
      await oldFeed;
    });
    expect(host.textContent).toBe("1");
  });

  it("recovers from an initial failure, avoids overlapping reads, and stops when disabled", async () => {
    mocks.summary.mockRejectedValueOnce(new Error("Offline"));
    await renderCount(null);
    expect(host.textContent).toBe("unknown");
    let finish!: (result: { data: IssueCounts }) => void;
    mocks.summary.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.summary).toHaveBeenCalledTimes(2);
    await act(async () => finish({ data: counts }));
    expect(host.textContent).toBe("3");
    await renderCount(undefined);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(mocks.summary).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe("unknown");
  });
});

describe("Dashboard search", () => {
  afterEach(() => localStorage.removeItem("dify-apps.command-palette.recents"));
  const search = (selector: string) =>
    host.querySelector<HTMLButtonElement>(`${selector} button[aria-keyshortcuts]`)!;
  const input = () => document.querySelector<HTMLInputElement>('input[role="combobox"]');
  const shortcut = async (target: EventTarget, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      key: "k",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      target.dispatchEvent(event);
    });
    await act(async () => vi.dynamicImportSettled());
    return event;
  };

  async function renderShell() {
    mocks.updates.mockReturnValue({ affectedResourceCount: 0, exposureAttentionCount: 0 });
    await act(async () =>
      root.render(
        <DashboardShell>
          <input onKeyDown={(event) => event.stopPropagation()} />
          <div className="xterm">
            <textarea />
          </div>
          <textarea className="xterm-helper-textarea" />
          <div data-terminal>
            <input />
          </div>
        </DashboardShell>,
      ),
    );
  }

  it.each([
    ["MacIntel", "⌘K"],
    ["Win32", "Ctrl K"],
  ] as const)("keeps an accessible search button on %s when the rail collapses", async (platform, hint) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const onOpenSearch = vi.fn();
    await render({ onOpenSearch });
    const button = search("nav");
    expect(button.textContent).toContain(baseDictionary.chrome.commandPalette.search);
    expect(button.querySelector("kbd")?.textContent).toBe(hint);
    await act(async () => button.click());
    await act(async () => sidebarToggle().click());
    expect(button.textContent).toBe("");
    expect(button.getAttribute("aria-label")).toBe(baseDictionary.chrome.commandPalette.search);
    expect(button.title).toContain(baseDictionary.chrome.commandPalette.search);
    expect(button.title).toContain(hint);
    await act(async () => button.click());
    expect(onOpenSearch).toHaveBeenCalledTimes(2);
  });

  it("captures Cmd/Ctrl+K and only fetches additional app data on opening", async () => {
    await renderShell();
    expect(input()).toBeNull();
    expect(mocks.projects).toHaveBeenCalledOnce(); // Existing sidebar counts.
    const field = host.querySelector<HTMLInputElement>("main input")!;
    field.focus();
    expect((await shortcut(field, { key: "K", metaKey: true })).defaultPrevented).toBe(true);
    expect(input()).not.toBeNull();
    expect(document.activeElement).toBe(input());
    expect(mocks.projects).toHaveBeenCalledTimes(2);
    await shortcut(input()!, { ctrlKey: true, repeat: true });
    expect(input()).not.toBeNull();
    expect((await shortcut(input()!, { ctrlKey: true })).defaultPrevented).toBe(true);
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(field);
    await act(async () => search("nav").click());
    expect(input()).not.toBeNull();
    expect(mocks.projects).toHaveBeenCalledTimes(3);
  });

  it("leaves terminal shortcuts and unmodified typing alone", async () => {
    await renderShell();
    expect((await shortcut(window, {})).defaultPrevented).toBe(false);
    for (const terminal of host.querySelectorAll<HTMLElement>("textarea, [data-terminal] input")) {
      terminal.focus();
      expect((await shortcut(terminal, { ctrlKey: true })).defaultPrevented).toBe(false);
      expect((await shortcut(window, { metaKey: true })).defaultPrevented).toBe(false);
    }
    expect(input()).toBeNull();
    expect(mocks.projects).toHaveBeenCalledOnce();
  });

  it("opens from the header and lets Escape dismiss only the palette above the drawer", async () => {
    await renderShell();
    const menu = host.querySelector<HTMLButtonElement>(
      'button[aria-controls="dashboard-navigation"]',
    )!;
    await act(async () => search("header").click());
    await act(async () => vi.dynamicImportSettled());
    expect(input()).not.toBeNull();
    await shortcut(input()!, { key: "Escape" });
    expect(input()).toBeNull();
    await act(async () => menu.click());
    const trigger = search("nav");
    trigger.focus();
    await act(async () => trigger.click());
    await shortcut(input()!, { key: "Escape", isComposing: true });
    expect(input()).not.toBeNull();
    await shortcut(input()!, { key: "Escape" });
    expect(input()).toBeNull();
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger.click());
    await shortcut(input()!, { key: "Enter" });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(input()).toBeNull();
  });
});
