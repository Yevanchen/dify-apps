// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/components/i18n-provider";
import { EDGE_ERROR, ISSUE_FIXTURES } from "./issue-fixtures";
import { IssueList } from "./IssueList";
vi.mock("@/hooks/use-scoped-resource", () => ({ useResourceScope: () => "user:org:cloud", useResourceScopeReady: () => true }));

/**
 * Does the feed's body group and render every row an operator can be handed?
 *
 * The grouping is the page's whole claim: one level, four scopes, worst first, each
 * panel toned by the WORST thing inside it. The failure modes are all silent —
 * a panel bordered "advisory" that contains an outage, a scope that renders nothing
 * because its bucket key drifted, a row whose fix disappeared because the server
 * sent `infraFix` instead of `resolveWith`. Markup assertions catch each of those;
 * none of them would throw.
 *
 * Use static markup for grouping and mount the rows for pointer interactions.
 */

const render = (issues = ISSUE_FIXTURES.mixed!) =>
  renderToStaticMarkup(
    <I18nProvider>
      <IssueList issues={issues} busyIds={new Set()} onResolve={() => {}} onInfraFix={() => {}} />
    </I18nProvider>,
  );

describe("issue row navigation", () => {
  let root: Root;
  let host: HTMLDivElement;
  const navigate = vi.fn();
  const onResolve = vi.fn();
  const onInfraFix = vi.fn();
  const onRecheck = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    host.addEventListener("click", (event) => {
      const link = event.target instanceof Element && event.target.closest("a");
      if (!link) return;
      event.preventDefault();
      navigate(link.getAttribute("href"));
    });
    await act(async () =>
      root.render(
        <I18nProvider>
          <IssueList
            issues={ISSUE_FIXTURES.mixed!}
            busyIds={new Set()}
            onResolve={onResolve}
            onInfraFix={onInfraFix}
            onRecheck={onRecheck}
          />
        </I18nProvider>,
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const row = (href: string) => host.querySelector(`a[href="${href}"]`)!.closest("li")!;

  it("follows the title from the diagnosis or trailing arrow without doubling the View link", () => {
    const href = "/servers/s1?tab=components";
    const server = row(href);
    const arrow = server.querySelector('[data-icon="chevron-right"]')!;
    expect(arrow.classList.contains("rtl:rotate-180")).toBe(true);
    server.querySelector<HTMLParagraphElement>("p[title]")!.click();
    arrow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(navigate.mock.calls).toEqual([[href], [href]]);

    const app = row("/projects/p1/health");
    expect(app.querySelector('[data-icon="chevron-right"]')).toBeNull();
    app.querySelectorAll("a").forEach((link) => link.click());
    expect(navigate.mock.calls.slice(2)).toEqual([["/projects/p1/health"], ["/projects/p1/health"]]);
  });

  it("leaves fixes, rechecks and the entire technical disclosure to their own controls", () => {
    row("/servers/s1?tab=components").querySelector("button")!.click();
    row("/projects/p1/domains").querySelector("button")!.click();
    const server = row("/servers/s2");
    server.querySelector("button")!.click();
    server.querySelector("summary")!.click();
    server.querySelector<HTMLParagraphElement>("details p")!.click();
    expect(onInfraFix).toHaveBeenCalledOnce();
    expect(onResolve).toHaveBeenCalledOnce();
    expect(onRecheck).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("ignores modified clicks, other mouse buttons and selected text", () => {
    const app = row("/projects/p1/health");
    for (const init of [
      { metaKey: true }, { ctrlKey: true }, { altKey: true },
      { shiftKey: true }, { button: 1 }, { button: 2 },
    ]) {
      app.dispatchEvent(new MouseEvent("click", { ...init, bubbles: true }));
    }
    vi.spyOn(window.getSelection()!, "toString").mockReturnValue("HTTP 502");
    app.click();
    expect(navigate).not.toHaveBeenCalled();
  });
});

/** Panel headers in document order — the grouping, independent of row content. */
const groupOrder = (html: string) =>
  [...html.matchAll(/<h3\b[^>]*>([^<]+)<\/h3>/g)].map((m) => m[1]);

/**
 * Each panel header's title → its tone class (`text-danger` / `text-warning` /
 * `text-foreground`), so one panel's tint is assertable without matching over the
 * whole page — the "muted beneath something louder" rule is per-panel, not global.
 */
const panelTones = (html: string) =>
  Object.fromEntries(
    [
      ...html.matchAll(
        /<h3 class="[^"]*\b(text-danger|text-warning|text-foreground)\b[^"]*">([^<]+)<\/h3>/g,
      ),
    ].map((m) => [m[2], m[1]]),
  );

describe("grouping", () => {
  it("puts scopes needing attention before scopes with only advisories", () => {
    expect(groupOrder(render())).toEqual(["Servers", "Projects", "Domains", "Dify Apps"]);
  });

  it("puts a project problem before platform and server updates", () => {
    const updates = ISSUE_FIXTURES.advisory!.filter((issue) => issue.scope !== "project");
    const project = ISSUE_FIXTURES.action!.find((issue) => issue.kind === "workload_unhealthy")!;
    expect(groupOrder(render([...updates, project]))).toEqual(["Projects", "Dify Apps", "Servers"]);
  });

  it("omits a scope with nothing in it rather than showing an empty panel", () => {
    // The advisory bucket has no domain rows, so there must be no Domains panel —
    // an empty group reads as "checked and fine", which this surface never claims.
    const html = render(ISSUE_FIXTURES.advisory!);
    expect(groupOrder(html)).toEqual(["Dify Apps", "Servers", "Projects"]);
    expect(html).not.toContain("Custom hostnames and certificates");
  });

  it("renders nothing at all for an empty feed", () => {
    expect(groupOrder(render(ISSUE_FIXTURES.empty!))).toEqual([]);
  });

  it("counts the rows in each panel", () => {
    // mixed: 1 platform, 2 server, 4 project, 2 domain.
    const html = render();
    const counts = [...html.matchAll(/tabular-nums text-muted-foreground">(\d+)</g)].map(
      (m) => m[1],
    );
    expect(counts).toEqual(["2", "4", "2", "1"]);
  });

  it("keeps the server's ordering inside a panel — the worst row leads", () => {
    const html = render();
    // Both server rows are outages here; the feed sent edge-down first.
    expect(html.indexOf("web-01")).toBeLessThan(html.indexOf("eu-west-2"));
  });
});

describe("tone comes from the worst row in the panel", () => {
  it("heads a panel danger when it holds an outage, even beside milder rows", () => {
    const html = render(ISSUE_FIXTURES.outage!);
    expect(html).toContain("bg-danger-bg");
    expect(html).toContain("text-danger");
  });

  it("never renders danger for a page of setup gaps and held decisions", () => {
    // An edge that was never installed and a cert waiting on DNS are things to do,
    // not things that are down. If either escalates, every panel looks like an
    // outage and the distinction stops being readable.
    const html = render(ISSUE_FIXTURES.action!);
    expect(html).toContain("bg-warning-bg");
    expect(html).not.toContain("bg-danger-bg");
    expect(html).not.toContain("text-danger");
    expect(html).not.toContain("bg-danger-solid");
  });

  it("wears amber on a page of pure advisories — the home Updates identity", () => {
    // Nothing here outranks an advisory, so there's no louder tier to blur into: the
    // panels carry the same amber the standalone Updates card does, never danger.
    const html = render(ISSUE_FIXTURES.advisory!);
    expect(html).toContain("bg-warning-bg");
    expect(html).toContain("text-warning");
    expect(html).not.toContain("bg-danger-bg");
    expect(html).not.toContain("text-danger");
  });

  it("drops advisories back to the muted surface the moment something louder shares the page", () => {
    // In the mixed feed an outage is present, so the advisory-only Dify Apps panel must
    // NOT read amber — "a new version exists" can't look like "down" when both show at
    // once. The louder panels keep their own tone.
    const tones = panelTones(render(ISSUE_FIXTURES.mixed!));
    expect(tones["Dify Apps"]).toBe("text-foreground"); // advisory, muted beneath louder
    expect(tones.Servers).toBe("text-danger"); // outage
    expect(tones.Domains).toBe("text-warning"); // action_required
  });

  it("draws the same neutral edge whatever the tone", () => {
    // Severity belongs to the header tile and title. Tinting the border makes the
    // card itself the status object, so a page of panels reads as colored boxes.
    for (const fixture of [
      ISSUE_FIXTURES.outage!,
      ISSUE_FIXTURES.action!,
      ISSUE_FIXTURES.advisory!,
    ]) {
      const html = render(fixture);
      expect(html).toContain("border-border/50");
      expect(html).not.toContain("border-danger-border");
      expect(html).not.toContain("border-warning-border");
    }
  });
});

describe("each row offers the fix the server attached, and only that", () => {
  it("retains the app health action without a link to the removed assistant", () => {
    const issue = ISSUE_FIXTURES.mixed!.find(row => row.kind === "workload_unhealthy")!;
    const html = render([issue]);
    expect(html).not.toContain('aria-label="Fix with AI"');
    expect(html).not.toContain('href="/assistant');
    expect(html).toContain('href="/projects/p1/health"');
    expect(render([{ ...issue, resolvedAt: new Date().toISOString() }])).not.toContain("investigate=issue");
  });

  it("gives a stopped component the infra Fix button", () => {
    const html = render(ISSUE_FIXTURES.outage!);
    expect(html).toContain("Edge down");
    expect(html).toContain(">Fix<");
    expect(html).toContain("bg-danger-solid");
  });

  it("labels a never-installed edge Install, not Fix", () => {
    const html = render(ISSUE_FIXTURES.action!);
    expect(html).toContain("Edge not installed");
    expect(html).toContain(">Install<");
    expect(html).not.toContain(">Fix<");
  });

  it("labels drift Update and keeps it a ghost control", () => {
    const html = render(ISSUE_FIXTURES.advisory!);
    expect(html).toContain("Component update available");
    expect(html).toContain(">Update<");
    expect(html).not.toContain("bg-danger-solid");
    expect(html).not.toContain("bg-warning-solid");
  });

  it("renders a resolution's own label as the button", () => {
    const html = render(ISSUE_FIXTURES.mixed!);
    // From `resolveWith[0]`, not a generic "Fix" — the server named the action.
    expect(html).toContain(">Retry<");
    expect(html).toContain(">Check DNS<");
  });

  it.each([
    ["mail_down", "/emails"],
    ["mail_certificate", "/emails?serverId=s3&tab=advanced"],
  ] as const)("links the %s title and View action to server components", (kind, href) => {
    const mail = ISSUE_FIXTURES.outage!.find((issue) => issue.kind === "mail_down")!;
    const html = render([{ ...mail, kind, target: { ...mail.target, href } }]);
    expect(html).not.toContain('href="/emails');
    expect(html).not.toContain("Mail setup");
    expect(html).not.toContain(">Fix<");
    expect(html).toContain(">View<");
    expect(html.match(/href="\/servers\/s3\?tab=components"/g)).toHaveLength(2);
  });

  it.each(["/jobs/run", "/actions", "/billing#plan", "/assistant?chat=1", "/support", "/referrals"])(
    "keeps the diagnosis without linking to a removed feed target %s",
    (href) => {
      const issue = ISSUE_FIXTURES.mixed!.find((row) => row.kind === "workload_unhealthy")!;
      const html = render([{ ...issue, target: { ...issue.target, href } }]);
      expect(html).toContain(issue.title);
      expect(html).toContain(issue.message);
      expect(html).not.toMatch(/<a\b/);
      expect(html).not.toContain(">View<");
      expect(html).not.toContain("hover:bg-muted/35");
      expect(html).not.toContain('data-icon="chevron-right"');
    },
  );

  it("does not offer the upstream CLI command for control-plane updates", () => {
    const html = render(ISSUE_FIXTURES.advisory!);
    expect(html).not.toContain("openship update");
    expect(html).not.toContain("updates itself from the command line");
  });

  it("falls back to a View link when a row carries no fix at all", () => {
    const html = render([ISSUE_FIXTURES.mixed!.find((i) => i.kind === "server_unreachable")!]);
    expect(html).toContain(">View<");
    expect(html).toContain('href="/servers/s2"');
  });

  it("disables only the row whose fix is running", () => {
    const busy = ISSUE_FIXTURES.mixed!.find((i) => i.resolveWith.length > 0)!;
    const html = renderToStaticMarkup(
      <I18nProvider>
        <IssueList
          issues={ISSUE_FIXTURES.mixed!}
          busyIds={new Set([busy.id])}
          onResolve={() => {}}
          onInfraFix={() => {}}
        />
      </I18nProvider>,
    );
    expect(html.match(/disabled=""/g)).toHaveLength(1);
    expect(html).toContain("animate-spin");
  });
});

describe("what a row says about itself", () => {
  it("links the title to the surface that owns the fix", () => {
    const html = render(ISSUE_FIXTURES.mixed!);
    expect(html).toContain('href="/projects/p1/health"');
    expect(html).toContain('href="/projects/p3/deployments"');
    expect(html).toContain('href="/settings?tab=instance"');
  });

  it("names the project a container incident belongs to", () => {
    // The title is the CONTAINER (snapshotted at incident time); the meta line is
    // what tells you which project to go look at.
    const html = render(ISSUE_FIXTURES.mixed!);
    expect(html).toContain("billing-api-worker");
    expect(html).toContain("billing-api ·");
  });

  it("does not repeat a server name that is already the title", () => {
    const html = render(ISSUE_FIXTURES.outage!);
    expect(html).not.toContain("web-01 · web-01");
  });

  it("shows a downtime clock only where an incident recorded one", () => {
    const html = render(ISSUE_FIXTURES.mixed!);
    expect(html).toMatch(/Started \d/);
    // The port advisory has no `since`, so its row shows the project and nothing else.
    expect(html).toContain("storefront</p>");
  });

  it("counts a held deploy's deadline down, never up", () => {
    const html = render(ISSUE_FIXTURES.action!);
    expect(html).toMatch(/Aborts in 1[0-9] min/);
    expect(html).not.toContain("Aborts in 0 min");
  });

  it("reports a resolved incident with the end of its clock and no action", () => {
    const html = render(ISSUE_FIXTURES.resolved!);
    expect(html).toMatch(/Resolved \d/);
    expect(html).not.toContain("bg-danger-solid");
    expect(html).toContain(">View<");
  });

  it("clamps a long diagnosis to two lines and keeps the full text on hover", () => {
    const html = render(ISSUE_FIXTURES.outage!);
    expect(html).toContain("line-clamp-2");
    expect(html).toContain(`title="${EDGE_ERROR}"`);
  });
});

describe("a fleet-sized feed", () => {
  it("renders every row it is given, grouped, with no cap", () => {
    const html = render(ISSUE_FIXTURES.fleet!);
    const rows = html.match(/<li\b/g) ?? [];
    expect(rows).toHaveLength(ISSUE_FIXTURES.fleet!.length);
    expect(groupOrder(html)).toEqual(["Servers", "Projects", "Domains"]);
  });
});
