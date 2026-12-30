// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { ModalProvider } from "@/context/ModalContext";
import ProjectsPage from "./page";
import AppsPage from "../apps/page";
import DashboardHomeClient from "../DashboardHomeClient";
import { baseDictionary } from "@/i18n";

const h = vi.hoisted(() => ({ home: vi.fn(), updates: vi.fn() }));
vi.mock("@/lib/api", () => ({ projectsApi: { getHome: h.home }, getApiErrorMessage: (error: Error) => error.message }));
vi.mock("@/lib/api/updates", () => ({ updatesApi: { list: h.updates } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: true }) }));
vi.mock("@/hooks/useAttentionFeed", () => ({ useAttentionFeed: () => ({ cards: 1 }) }));
vi.mock("@/components/overview/UpdatesBlock", () => ({ default: () => <section>Updates</section> }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  localStorage.clear();
  const common = { framework: "docker", createdAt: "2026-09-01T00:00:00Z", deployTarget: "server", serverId: "server1", serverName: "Server" };
  h.home.mockResolvedValue({ success: true, projects: [
    { ...common, id: "custom", name: "Custom website", slug: "custom", activeDeploymentId: "deploy1", isApp: false },
    { ...common, id: "catalog", name: "Catalog automation", slug: "catalog", activeDeploymentId: "deploy2", isApp: true, appTemplateId: "n8n" },
    { ...common, id: "draft", name: "Draft catalog app", slug: "draft", isApp: true, appTemplateId: "convex" },
  ] });
  h.updates.mockResolvedValue({ data: [{ projectId: "catalog" }] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  ["grid", AppsPage], ["list", AppsPage],
  ["grid", ProjectsPage], ["list", ProjectsPage],
  ["grid", DashboardHomeClient], ["list", DashboardHomeClient],
] as const)("shows every app and its config in the shared %s collection (%s)", async (view, Page) => {
  localStorage.setItem("openship-projects-view", view);
  await act(async () => root.render(<I18nProvider><ModalProvider><Page /></ModalProvider></I18nProvider>));
  expect(container.querySelector("h1")?.textContent).toBe("Apps");
  expect(container.textContent).toContain("3 apps");
  expect(container.querySelector('a[href="/library"]')?.textContent).toBe("New App");
  expect(container.querySelector("aside")?.textContent).toContain("All apps");
  expect(container.querySelector("aside")?.textContent).toContain("Updates");
  expect(container.querySelector('aside a[href="/settings?tab=mcp"]')).toBeTruthy();
  expect(container.querySelector('a[href="/apps/new"]')).toBeNull();
  for (const id of ["custom", "catalog", "draft"]) {
    expect(container.querySelector(`a[href="/projects/${id}/deployments?tab=config"]`)?.textContent).toBe("openship.json");
  }
  expect(container.textContent).toContain("Custom website");
  expect(container.textContent).toContain("Catalog automation");
  expect(container.textContent).toContain("Draft catalog app");
  expect(container.querySelector('a[href="/projects/custom"]')).not.toBeNull();
  expect(container.querySelector('a[href="/projects/catalog"]')).not.toBeNull();
});

it("filters managed destinations independently of named servers with the same provider", async () => {
  const common = { framework: "docker", activeDeploymentId: "d1", createdAt: "2026-09-01T00:00:00Z" };
  h.home.mockResolvedValue({ success: true, projects: [
    { ...common, id: "ecs", name: "Containers", slug: "ecs", deployTarget: "aws" },
    { ...common, id: "edge", name: "Edge app", slug: "edge", deployTarget: "cloudflare" },
    { ...common, id: "vm", name: "Blog", slug: "vm", deployTarget: "server", serverProvider: "aws", serverName: "EC2 host" },
  ] });
  await act(async () => root.render(<I18nProvider><ModalProvider><ProjectsPage /></ModalProvider></I18nProvider>));
  for (const [label, logo, id] of [
    [baseDictionary.projects.hosting.aws, "aws", "ecs"],
    ["Cloudflare Workers", "cloudflare", "edge"],
    ["EC2 host", "aws", "vm"],
  ]) {
    const filter = [...container.querySelectorAll("aside button")].find(el => el.textContent?.includes(label));
    expect(filter?.querySelector("img")?.getAttribute("src")).toBe(`/provider-logos/${logo}.svg`);
    await act(async () => (filter as HTMLButtonElement).click());
    expect(filter?.getAttribute("aria-pressed")).toBe("true");
    expect([...container.querySelectorAll("a")].map(el => el.getAttribute("href")).filter(value => /^\/projects\/[^/]+$/.test(value ?? "")))
      .toEqual([`/projects/${id}`]);
  }
});

it("keeps the complete server-rendered inventory and filters it without a duplicate home read", async () => {
  const projects = Array.from({ length: 8 }, (_, i) => ({
    id: String(i), slug: `app-${i}`, name: `App ${i}`, framework: "docker", createdAt: "2026-09-01T00:00:00Z",
  }));
  await act(async () => root.render(<I18nProvider><ModalProvider>
    <DashboardHomeClient initialData={{ projects }} />
  </ModalProvider></I18nProvider>));
  expect(h.home).not.toHaveBeenCalled();
  expect(container.querySelectorAll('a[href$="?tab=config"]')).toHaveLength(8);
  const search = container.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "app 7");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.textContent).toContain("App 7");
  expect(container.textContent).not.toContain("App 0");
});

it("shows one onboarding state instead of a second catalog when empty", async () => {
  h.home.mockResolvedValue({ success: true, projects: [] });
  await act(async () => root.render(<I18nProvider><ModalProvider><AppsPage /></ModalProvider></I18nProvider>));
  expect(container.textContent).toContain(baseDictionary.dashboard.controlPlane.emptyTitle);
  expect(container.querySelector('input[type="search"], a[href="/apps/new"]')).toBeNull();
});

it("filters by all 6 status buckets, composes environment and target filters, resets, and searches by owner", async () => {
  const createdAt = "2026-09-01T00:00:00Z";
  h.home.mockResolvedValue({
    success: true,
    projects: [
      {
        id: "live-prod",
        name: "Live Prod",
        slug: "live-prod",
        framework: "nextjs",
        environmentType: "production",
        deployTarget: "aws",
        activeDeploymentId: "d1",
        owner: { id: "u1", name: "Alice Zhou", image: null },
        createdAt,
      },
      {
        id: "attn-prev",
        name: "Attn Preview",
        slug: "attn-prev",
        framework: "docker",
        environmentType: "preview",
        deployTarget: "cloudflare",
        activeDeploymentId: "d2",
        runtimeUnhealthy: true,
        owner: { id: "u2", name: "Bob Chen", image: null },
        createdAt,
      },
      {
        id: "prog-prev",
        name: "Building Preview",
        slug: "prog-prev",
        framework: "docker",
        environmentType: "preview",
        deployTarget: "aws",
        latestDeploymentStatus: "building",
        createdAt,
      },
      {
        id: "fail-dev",
        name: "Failed Dev",
        slug: "fail-dev",
        framework: "docker",
        environmentType: "development",
        deployTarget: "cloudflare",
        latestDeploymentId: "d3",
        latestDeploymentStatus: "failed",
        createdAt,
      },
      {
        id: "paused-prod",
        name: "Paused Prod",
        slug: "paused-prod",
        framework: "docker",
        environmentType: "production",
        deployTarget: "aws",
        activeDeploymentId: "d4",
        enabled: false,
        createdAt,
      },
      {
        id: "draft-dev",
        name: "Draft Dev",
        slug: "draft-dev",
        framework: "docker",
        environmentType: "development",
        deployTarget: "aws",
        createdAt,
      },
    ],
  });

  const visibleProjectIds = () =>
    [...container.querySelectorAll("a")]
      .map(el => el.getAttribute("href"))
      .filter((value): value is string => /^\/projects\/[^/]+$/.test(value ?? ""))
      .map(href => href.slice("/projects/".length));

  const clickAsideButton = async (label: string) => {
    const button = [...container.querySelectorAll("aside button")].find(el =>
      el.textContent?.includes(label),
    ) as HTMLButtonElement | undefined;
    expect(button, `expected sidebar button containing "${label}"`).toBeTruthy();
    await act(async () => button!.click());
  };

  await act(async () => root.render(<I18nProvider><ModalProvider><AppsPage /></ModalProvider></I18nProvider>));

  const buckets = baseDictionary.projects.filters.statusBuckets;
  for (const [label, expectedId] of [
    [buckets.live, "live-prod"],
    [buckets.attention, "attn-prev"],
    [buckets.in_progress, "prog-prev"],
    [buckets.failed, "fail-dev"],
    [buckets.inactive, "paused-prod"],
    [buckets.draft, "draft-dev"],
  ] as const) {
    await clickAsideButton(label);
    expect(visibleProjectIds()).toEqual([expectedId]);
  }

  // Reset via header Reset button
  await clickAsideButton(baseDictionary.projects.filters.reset);
  expect(visibleProjectIds()).toHaveLength(6);

  // Compose Environment = Preview + Target = AWS -> only prog-prev
  await clickAsideButton(baseDictionary.projectSettings.domainExposure.environment.preview);
  expect(visibleProjectIds()).toEqual(["attn-prev", "prog-prev"]);
  await clickAsideButton(baseDictionary.projects.hosting.aws);
  expect(visibleProjectIds()).toEqual(["prog-prev"]);

  // Add incompatible Status = Live -> empty state with Clear filters button
  await clickAsideButton(buckets.live);
  expect(visibleProjectIds()).toEqual([]);
  expect(container.textContent).toContain(baseDictionary.projects.list.noMatchingProjects);
  const clearBtn = [...container.querySelectorAll("button")].find(el =>
    el.textContent?.includes(baseDictionary.projects.list.clearFilters),
  ) as HTMLButtonElement | undefined;
  expect(clearBtn).toBeTruthy();
  await act(async () => clearBtn!.click());
  expect(visibleProjectIds()).toHaveLength(6);

  // Search by owner name
  const search = container.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "alice zhou");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(visibleProjectIds()).toEqual(["live-prod"]);
});

it("keeps top-aligned two-column layout and always renders all environments and 6 runtime statuses", async () => {
  const createdAt = "2026-09-01T00:00:00Z";
  h.home.mockResolvedValue({
    success: true,
    projects: [
      {
        id: "only-prod",
        name: "Only Prod",
        slug: "only-prod",
        framework: "docker",
        environmentType: "production",
        deployTarget: "local",
        activeDeploymentId: "d1",
        createdAt,
      },
    ],
  });

  await act(async () => root.render(<I18nProvider><ModalProvider><AppsPage /></ModalProvider></I18nProvider>));

  const aside = container.querySelector("aside")!;
  expect(aside.className).not.toContain("row-span-2");
  expect(aside.parentElement?.className).toContain("items-start");

  const asideText = aside.textContent ?? "";
  for (const envLabel of Object.values(baseDictionary.projectSettings.domainExposure.environment)) {
    expect(asideText).toContain(envLabel);
  }
  for (const bucketLabel of Object.values(baseDictionary.projects.filters.statusBuckets)) {
    expect(asideText).toContain(bucketLabel);
  }
});
