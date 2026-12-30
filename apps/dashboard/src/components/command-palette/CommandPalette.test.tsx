// @vitest-environment happy-dom
import { DIFY_DISABLED_MODULES, DIFY_RETIRED_DASHBOARD_ROUTES } from "@repo/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseDictionary, loadDictionary } from "@/i18n";
import { setActiveOrganizationId } from "@/lib/api/client";
import { getNavSections } from "@/lib/sidebar-nav";
import { CommandPalette } from "./CommandPalette";
import {
  commandId,
  commandPaletteItems,
  isCommandRouteEnabled,
  searchCommands,
} from "./command-palette-items";

const mocks = vi.hoisted(() => ({
  home: vi.fn(),
  push: vi.fn(),
  setTheme: vi.fn(),
  setLocale: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/api", () => ({ projectsApi: { getHome: mocks.home } }));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({
    data: { user: { id: "operator" }, session: { activeOrganizationId: "one" } },
  }),
}));
vi.mock("@/context/PlatformContext", () => ({
  usePlatform: () => ({ selfHosted: true, deployMode: "docker" }),
}));
vi.mock("@/components/theme-provider", () => ({ useTheme: () => ({ setTheme: mocks.setTheme }) }));
vi.mock("@/components/i18n-provider", () => ({
  useI18n: () => ({ t, setLocale: mocks.setLocale }),
}));

const recentsKey = "dify-apps.command-palette.recents";
const sections = getNavSections(false, true);
const routes = [
  "/apps",
  "/monitoring",
  "/audit",
  "/audit?source=mcp",
  "/settings?tab=mcp",
  "/settings?tab=tokens",
  "/servers",
  "/providers",
  "/backups",
];
const app = {
  id: "app/1",
  name: "Orders",
  slug: "orders-api",
  isApp: true,
  activeDeploymentId: "d1",
  environmentName: "Staging",
  environmentType: "preview",
  primaryDomain: "orders.example.test",
};
let t = baseDictionary;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  t = baseDictionary;
  mocks.home.mockResolvedValue({ success: true, projects: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(recentsKey);
  setActiveOrganizationId(null);
});

async function open() {
  await act(async () => root.render(<CommandPalette onClose={() => root.render(null)} />));
}
const input = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const selected = () => document.getElementById(input().getAttribute("aria-activedescendant")!);
const recent = () => document.querySelector('[role="group"][aria-label="Recent"]');

async function search(query: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), query);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(key: string, init?: KeyboardEventInit) {
  await act(async () => {
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

describe("palette destinations", () => {
  it("only offers the nine live destinations and rejects disabled modules and retired subpaths", () => {
    const commands = commandPaletteItems(t, sections, []);
    expect(commands.navigation.map(commandId).sort()).toEqual([...routes].sort());
    for (const [prefix] of DIFY_RETIRED_DASHBOARD_ROUTES) {
      expect(isCommandRouteEnabled(prefix + "?source=mcp")).toBe(false);
      expect(isCommandRouteEnabled(prefix + "/nested")).toBe(false);
    }
    for (const module of DIFY_DISABLED_MODULES) {
      expect(isCommandRouteEnabled("/apps", module)).toBe(false);
    }
    const stale = ["/projects/unavailable", ...DIFY_RETIRED_DASHBOARD_ROUTES.map(([path]) => path)];
    expect(searchCommands(commands, "", stale).recent).toEqual([]);
  });

  it("finds localized labels and English keywords in the Chinese interface", async () => {
    t = await loadDictionary("zh");
    const items = commandPaletteItems(t, sections, []);
    const ids = (term: string) =>
      Object.values(searchCommands(items, term, []))
        .flat()
        .map(commandId);
    const aliases = {
      apps: "/apps",
      projects: "/apps",
      monitoring: "/monitoring",
      health: "/monitoring",
      audit: "/audit",
      agent: "/audit?source=mcp",
      mcp: "/settings?tab=mcp",
      token: "/settings?tab=tokens",
      pat: "/settings?tab=tokens",
      server: "/servers",
      backup: "/backups",
      provider: "/providers",
      theme: "theme:system",
      dark: "theme:dark",
      light: "theme:light",
      language: "language:zh",
      settings: "/settings?tab=tokens",
    };
    for (const [term, id] of Object.entries(aliases)) expect(ids(term), term).toContain(id);

    await open();
    await search("  AUDIT  ");
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("审计日志"),
      expect.stringContaining("MCP 智能体审计"),
    ]);
    await search("MCP");
    expect(options()).toHaveLength(2);
    await search("设置 mCp");
    expect(selected()?.textContent).toContain("MCP 连接");
    await press("Enter");
    expect(mocks.push).toHaveBeenCalledWith("/settings?tab=mcp");
  });

  it("wraps in both directions, respects composition, and runs the active command", async () => {
    await open();
    expect(document.activeElement).toBe(input());
    expect(selected()).toBe(options()[0]);
    await press("ArrowUp");
    expect(selected()).toBe(options().at(-1));
    await press("ArrowDown");
    expect(selected()).toBe(options()[0]);
    await search("missing-app");
    expect(document.body.textContent).toContain(t.chrome.commandPalette.noMatches);
    await press("ArrowUp");
    await press("Enter");
    expect(input()).not.toBeNull();
    await search("audit");
    await press("ArrowDown");
    expect(selected()?.getAttribute("aria-selected")).toBe("true");
    await press("Enter", { isComposing: true });
    expect(mocks.push).not.toHaveBeenCalled();
    await press("Enter");
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/audit?source=mcp");
    expect(input()).toBeNull();
  });

  it.each(["light", "dark", "system"])(
    "selects the %s theme through the provider",
    async (value) => {
      await open();
      await search("theme " + value);
      await press("Enter");
      expect(mocks.setTheme).toHaveBeenCalledExactlyOnceWith(value);
      expect(mocks.push).not.toHaveBeenCalled();
      expect(input()).toBeNull();
    },
  );

  it.each([
    ["English", "en"],
    ["简体中文", "zh"],
  ])("switches to %s from a click", async (label, locale) => {
    await open();
    await search(label);
    await act(async () => options()[0].click());
    expect(mocks.setLocale).toHaveBeenCalledExactlyOnceWith(locale);
    expect(input()).toBeNull();
  });
});

describe("workspace apps", () => {
  it("shows distinct apps with their status, actual domain and environment, and opens the project", async () => {
    mocks.home.mockResolvedValue({
      success: true,
      projects: [
        app,
        app,
        { id: "draft", name: "Reports", slug: "reports", environmentType: "production" },
      ],
    });
    await open();
    await search("reports");
    expect(selected()?.textContent).toContain(t.projects.status.draft);
    expect(selected()?.textContent).toContain(t.projects.filters.stages.development);
    await search("staging orders.example.test");
    expect(options()).toHaveLength(1);
    expect(selected()?.textContent).toContain("Orders");
    expect(selected()?.textContent).toContain("Staging");
    expect(selected()?.querySelector("[title]")?.getAttribute("title")).toBe(
      t.projects.status.live,
    );
    expect(mocks.home).toHaveBeenCalledOnce();
    await press("Enter");
    expect(mocks.push).toHaveBeenCalledWith("/projects/app%2F1");
    expect(JSON.parse(localStorage.getItem(recentsKey)!)).toEqual(["/projects/app%2F1"]);
  });

  it("keeps a keyboard selection when a delayed recent app arrives and drops it on workspace change", async () => {
    localStorage.setItem(recentsKey, JSON.stringify(["/projects/app%2F1"]));
    let finish!: (result: object) => void;
    mocks.home.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await open();
    expect(recent()).toBeNull();
    await press("ArrowDown");
    await act(async () => finish({ success: true, projects: [app] }));
    expect(recent()?.textContent).toContain("Orders");
    expect(selected()?.textContent).toContain(t.dashboard.nav.monitoring);
    await act(async () => setActiveOrganizationId("two"));
    expect(document.body.textContent).not.toContain("Orders");
    expect(recent()).toBeNull();
  });

  it.each([{ cloudPartial: true }, { numbers: { total_projects: 101 } }])(
    "discloses incomplete results and keeps the loaded apps searchable for %o",
    async (partial) => {
      mocks.home.mockResolvedValueOnce({ success: true, projects: [app], ...partial });
      await open();
      await search("orders");
      expect(document.querySelector('[role="status"]')?.textContent).toBe(
        t.chrome.commandPalette.appsPartial,
      );
      expect(selected()?.textContent).toContain(app.primaryDomain);
    },
  );

  it.each(["offline", "unsuccessful"])(
    "keeps all static commands available when the app list is %s",
    async (mode) => {
      if (mode === "offline") mocks.home.mockRejectedValueOnce(new Error("offline"));
      else mocks.home.mockResolvedValueOnce({ success: false, projects: [app] });
      await open();
      expect(document.querySelector('[role="status"]')?.textContent).toBe(
        t.chrome.commandPalette.appsUnavailable,
      );
      expect(options()).toHaveLength(routes.length + 5);
      await search("dark");
      await press("Enter");
      expect(mocks.setTheme).toHaveBeenCalledWith("dark");
      await open();
      expect(document.body.textContent).not.toContain(t.chrome.commandPalette.appsUnavailable);
      await search("pat");
      await press("Enter");
      expect(mocks.push).toHaveBeenCalledWith("/settings?tab=tokens");
    },
  );
});

describe("recents", () => {
  it("keeps five unique IDs, shows each once and hides Recent during search", async () => {
    for (const term of ["apps", "health", "audit", "server", "provider", "backup", "audit"]) {
      await open();
      await search(term);
      expect(recent()).toBeNull();
      await press("Enter");
    }
    expect(JSON.parse(localStorage.getItem(recentsKey)!)).toEqual([
      "/audit",
      "/backups",
      "/providers",
      "/servers",
      "/monitoring",
    ]);
    await open();
    expect(recent()?.querySelectorAll('[role="option"]')).toHaveLength(5);
    expect(options()).toHaveLength(routes.length + 5);
    expect(selected()?.textContent).toContain(t.dashboard.nav.audit);
    await press("Escape");
    expect(input()).toBeNull();
    expect(mocks.push).toHaveBeenCalledTimes(7);
  });

  it("still opens and navigates when storage is malformed or blocked", async () => {
    localStorage.setItem(recentsKey, "{");
    await open();
    expect(recent()).toBeNull();
    await press("Escape");
    const blocked = () => {
      throw new Error("Storage blocked");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    await open();
    await press("Enter");
    expect(mocks.push).toHaveBeenCalledWith("/apps");
  });
});
