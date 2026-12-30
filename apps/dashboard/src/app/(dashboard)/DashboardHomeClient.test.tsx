// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModalProvider } from "@/context/ModalContext";
import { ISSUE_FIXTURES, countFixtures } from "@/components/issues/issue-fixtures";
import type { SystemIssue } from "@/lib/api/issues";
import type { Project } from "@/constants/mock";
import DashboardHomeClient from "./DashboardHomeClient";

const mocks = vi.hoisted(() => ({ home: vi.fn(), issues: vi.fn(), updates: vi.fn() }));
vi.mock("@/hooks/useDashboardHome", () => ({ useDashboardHome: mocks.home }));
vi.mock("@/lib/api", () => ({ systemApi: {}, projectsApi: {} }));
vi.mock("@/lib/api/issues", () => ({ issuesApi: { list: mocks.issues } }));
vi.mock("@/lib/api/updates", () => ({ updatesApi: { list: mocks.updates } }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/issues/useIssueActions", () => {
  const empty: SystemIssue[] = [];
  return { useIssueActions: (_reload: unknown, _present: unknown, issues = empty) => ({ issues }) };
});
vi.mock("@/components/overview/UpdatesBlock", () => ({
  default: () => <section data-updates="true">Updates</section>,
}));

const crash = ISSUE_FIXTURES.mixed.find((issue) => issue.kind === "workload_crash_loop")!;
const projects: Project[] = ["p1", "p2", "p3", "p4"].map((id) => ({
  id,
  name: `App ${id}`,
  slug: id,
  framework: "docker",
  activeDeploymentId: "live",
  createdAt: "2026-10-01",
  updatedAt: "2026-10-01",
  primaryDomain: `${id}.example.org`,
}));
const feed = (data: SystemIssue[] = [], partial = false) => ({
  data,
  counts: { ...countFixtures(data), partial },
});
let host: HTMLDivElement;
let root: Root;
const render = () =>
  act(async () =>
    root.render(
      <ModalProvider>
        <DashboardHomeClient />
      </ModalProvider>,
    ),
  );
const summary = () => host.querySelector("h1 + p")?.textContent;
const search = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
const cards = () =>
  [...host.querySelectorAll('a[aria-label^="App p"]')]
    .map((a) => a.getAttribute("href"))
    .filter((href) => /^\/projects\/p\d$/.test(href ?? ""));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.clearAllMocks();
  mocks.home.mockReturnValue({ projects, loading: false });
  mocks.issues.mockResolvedValue(feed());
  mocks.updates.mockResolvedValue({ data: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("app health and problem priority", () => {
  it("waits for both real reads before saying all running and keeps updates in the aside", async () => {
    let finish!: (value: ReturnType<typeof feed>) => void;
    mocks.issues.mockReturnValueOnce(
      new Promise((done) => {
        finish = done;
      }),
    );
    await render();
    expect(summary()).toBe("4 apps · Checking app health...");
    expect(host.querySelector('[class*="@container/tile"] .text-success')).toBeNull();
    expect(host.querySelector("aside [data-updates]")).not.toBeNull();
    await act(async () => finish(feed()));
    expect(summary()).toBe("4 apps · All running");
    expect(mocks.issues).toHaveBeenCalledOnce();
    mocks.home.mockReturnValue({ projects: [], loading: true });
    await render();
    expect(summary()).toBe("Checking app health...");
  });

  it("distinguishes a rejected first read from an empty complete feed", async () => {
    mocks.issues.mockRejectedValueOnce(new Error("unavailable"));
    await render();
    expect(summary()).toBe("4 apps · Couldn't check everything");
  });

  it.each([true, false])(
    "prioritizes incomplete coverage even with known problems (%s)",
    async (hasProblem) => {
      mocks.issues.mockResolvedValueOnce(feed(hasProblem ? [crash] : [], true));
      await render();
      expect(summary()).toBe("4 apps · Couldn't check everything");
      expect(host.querySelector("aside [data-updates]") === null).toBe(hasProblem);
    },
  );

  it("promotes a single feed above search and stably groups incidents and failed deployments first", async () => {
    const rows = projects.map((p) =>
      p.id === "p4" ? { ...p, latestDeploymentStatus: "failed" } : p,
    );
    mocks.home.mockReturnValue({ projects: rows, loading: false });
    mocks.issues.mockResolvedValueOnce(feed([crash]));
    await render();
    expect(summary()).toBe("4 apps · 1 needs attention");
    expect(host.querySelectorAll("[data-updates]")).toHaveLength(1);
    const updates = host.querySelector("[data-updates]")!;
    expect(updates.closest("aside")).toBeNull();
    expect(
      updates.compareDocumentPosition(search()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(cards()).toEqual(["/projects/p2", "/projects/p4", "/projects/p1", "/projects/p3"]);
    expect(
      host.querySelector('a[data-project-action-required][href="/projects/p2/health"]'),
    ).not.toBeNull();
    expect(host.querySelector('a[href="https://p2.example.org"]')).not.toBeNull();
    expect(rows.map((p) => p.id)).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("does not call paused apps or failed deploys running", async () => {
    mocks.home.mockReturnValue({ projects: [{ ...projects[0], enabled: false }], loading: false });
    await render();
    expect(summary()).not.toContain("All running");
    mocks.home.mockReturnValue({
      projects: [{ ...projects[0], latestDeploymentStatus: "error" }],
      loading: false,
    });
    await render();
    expect(summary()).toContain("needs attention");
  });
});

it.each(["grid", "list"])(
  "opens a live hostname separately from the %s card and ignores invalid or draft routes",
  async (view) => {
    localStorage.setItem("openship-projects-view", view);
    mocks.home.mockReturnValue({
      loading: false,
      projects: [
        projects[0],
        { ...projects[1], primaryDomain: "*.example.org" },
        { ...projects[2], primaryDomain: "user@wrong.example.org" },
        { ...projects[3], activeDeploymentId: null },
      ],
    });
    await render();
    const domain = host.querySelector<HTMLAnchorElement>('a[href="https://p1.example.org"]')!;
    expect(domain.target).toBe("_blank");
    expect(domain.rel).toBe("noopener noreferrer");
    expect(domain.closest('a[href="/projects/p1"]')).toBeNull();
    expect(host.querySelectorAll('a[href*="example.org"]')).toHaveLength(1);
    const bubble = vi.fn();
    document.body.addEventListener("click", bubble, { once: true });
    domain.addEventListener("click", (event) => event.preventDefault());
    domain.click();
    document.body.removeEventListener("click", bubble);
    expect(bubble).not.toHaveBeenCalled();
  },
);

it("focuses search with slash while leaving edits, selections and modifier shortcuts alone", async () => {
  await render();
  const slash = (target: EventTarget, init?: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(slash(window, { ctrlKey: true })).toBe(false);
  for (const tag of ["input", "textarea", "select", "div"]) {
    const editor = document.createElement(tag);
    if (tag === "div") editor.setAttribute("contenteditable", "true");
    host.append(editor);
    expect(slash(editor)).toBe(false);
  }
  expect(slash(document.body)).toBe(true);
  expect(document.activeElement).toBe(search());
  expect(slash(search())).toBe(false);
});
