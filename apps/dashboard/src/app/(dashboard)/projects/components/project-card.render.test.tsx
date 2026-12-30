// No DOM needed: renderToStaticMarkup runs no effects, and the row is pure.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "@/components/i18n-provider";
import { ModalProvider } from "@/context/ModalContext";
import type { Locale } from "@/i18n";
import type { Project } from "@/constants/mock";
import { encodeProjectSlug } from "@/utils/repoSlug";
import ProjectCard from "./ProjectCard";
import ProjectGridCard from "./ProjectGridCard";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

/**
 * Two lies this row used to tell, both seen in the field on one Convex app:
 *
 *   1. With no route at all it printed `<slug>.<baseDomain>` — "convex.opsh.io"
 *      in the Apps list, while that project's own Domains page said "No domain".
 *   2. With a failed latest deploy it printed the green "Live" pill, because the
 *      status derivation returned live on `activeDeploymentId` before it ever
 *      looked at the failure.
 */

const project = (over: Partial<Project> & { primaryDomain?: string | null }) =>
  ({
    id: "p1",
    name: "Convex",
    slug: "convex",
    framework: "docker",
    createdAt: "2026-07-31T00:00:00Z",
    updatedAt: "2026-07-31T00:00:00Z",
    ...over,
  }) as Project & { primaryDomain?: string | null };

function render(p: Project & { primaryDomain?: string | null }) {
  return renderToStaticMarkup(
    <I18nProvider>
      <ModalProvider>
        <ProjectCard project={p} />
      </ModalProvider>
    </I18nProvider>,
  );
}

function renderGrid(p: Project, locale: Locale = "en") {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <ProjectGridCard project={p} />
    </I18nProvider>,
  );
}

/** Strip tags so assertions read against what the user actually sees. */
function text(html: string) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

it.each([
  ["docker-compose", "services"],
  ["unknown", "app"],
])("uses the same neutral %s artwork in grid and list", (framework, kind) => {
  const row = project({ framework });
  for (const html of [render(row), renderGrid(row)]) {
    expect(html).toContain(`data-illustration="project-${kind}"`);
    expect(html).not.toContain("--project-hue");
    expect(html).not.toContain("project-icon-tile");
  }
});

describe("ProjectCard — hostname", () => {
  it.each([["list", render], ["grid", renderGrid]] as const)("falls back to the real repository branch in %s", (_, card) => {
    const source = { gitOwner: "team", gitRepo: "api", gitBranch: "release/v2" };
    const html = card(project(source));
    expect(text(html)).toContain(source.gitBranch);
    expect(html).toContain('data-icon="git-branch"');
    expect(text(card(project({ ...source, gitProvider: "upload" })))).not.toContain(source.gitBranch);
    expect(text(card(project({ ...source, gitBranch: null })))).not.toContain("main");

    const live = card(project({ ...source, primaryDomain: "api.example.com", activeDeploymentId: "d1" }));
    expect(live).toContain('href="https://api.example.com"');
    expect(text(live)).not.toContain(source.gitBranch);
  });

  it("prints no hostname for a project with no persisted route", () => {
    const out = text(render(project({ activeDeploymentId: "d1" })));
    expect(out).toContain("Convex");
    expect(out).not.toContain("convex.");
    expect(out).not.toContain("opsh.io");
  });

  it("prints the persisted primary route when there is one", () => {
    const out = text(render(project({ primaryDomain: "convex.example.com" })));
    expect(out).toContain("convex.example.com");
  });
});

describe("ProjectCard — status pill", () => {
  it("labels an ordinary failed attempt without inventing an action", () => {
    const html = render(
      project({
        activeDeploymentId: "d1",
        latestDeploymentId: "d2",
        latestDeploymentStatus: "failed",
      }),
    );
    const out = text(html);
    expect(out).toContain("Deploy failed");
    expect(out).not.toContain("Action Required");
    expect(out).not.toContain("Live");
    expect(html).toContain('href="/build/d2"');
    expect(html).not.toContain('data-project-action-required="true"');
  });

  it("reads Failed when the failed deploy is all the project has", () => {
    const out = text(
      render(project({ latestDeploymentId: "d1", latestDeploymentStatus: "failed" })),
    );
    expect(out).toContain("Failed");
    expect(out).not.toContain("Live");
  });

  it("still reads Live for a healthy release", () => {
    const out = text(render(project({ activeDeploymentId: "d1" })));
    expect(out).toContain("Live");
  });

  it("links a genuine action-required badge to the owning deployment screen", () => {
    const out = render(
      project({
        activeDeploymentId: "d1",
        latestDeploymentId: "d2",
        latestDeploymentStatus: "action_required",
        latestDeploymentBlocked: true,
      }),
    );
    expect(out).toContain("Action Required");
    expect(out).toContain('data-project-action-required="true"');
    expect(out).toContain('href="/projects/p1/deployments"');
  });

  it("links a routing action directly to Domains", () => {
    const out = render(
      project({
        activeDeploymentId: "d1",
        latestDeploymentId: "d1",
        latestDeploymentStatus: "ready",
        routingUnsynced: true,
      }),
    );
    expect(out).toContain('href="/projects/p1/domains"');
  });
});


describe("Project destination branding", () => {
  it.each([
    ["aws", undefined, "AWS managed", "aws"],
    ["cloudflare", undefined, "Cloudflare Workers", "cloudflare"],
    ["server", "azure", "Production", "azure"],
    ["server", "oblien", "Production", "oblien"],
    ["server", "aws", "Production", "aws"],
  ] as const)("shows the %s destination with the matching logo (%s) in both views", (deployTarget, serverProvider, label, logo) => {
    const p = project({ deployTarget, serverProvider, serverName: "Production", iconUrl: "/custom.svg" });
    for (const html of [render(p), renderGrid(p)]) {
      expect(html).toContain('src="/custom.svg"');
      expect(html).toContain(`src="/provider-logos/${logo}.svg"`);
      expect(text(html)).toContain(label);
      if (deployTarget === "server") expect(text(html)).not.toContain("AWS managed");
    }
  });

  it("keeps an ordinary server's name without guessing a provider", () => {
    const html = render(project({ deployTarget: "server", serverName: "AWS staging" }));
    expect(text(html)).toContain("AWS staging");
    expect(html).not.toContain("/provider-logos/aws.svg");
  });
});

describe("ProjectGridCard — management shortcuts", () => {
  it("keeps relative time and exposes the instant in ISO and the selected locale with its time zone", () => {
    const updatedAt = "2026-07-31T08:15:30+08:00";
    const title = new Date(updatedAt).toLocaleString("zh", { dateStyle: "full", timeStyle: "long", timeZone: "UTC" });
    const html = renderGrid(project({ updatedAt }), "zh");
    expect(html).toMatch(/<time [^>]*dateTime="2026-07-31T00:15:30.000Z"[^>]*>[^<]+<\/time>/i);
    expect(html).toContain(`title="${title}"`);
    expect(renderGrid(project({ updatedAt: "invalid" }))).not.toContain("<time ");
  });

  function grid(over: Partial<Project>) {
    return renderGrid(project(over));
  }

  it("links to project services, deployments and logs with persisted counts", () => {
    const html = grid({ activeDeploymentId: "d1", serviceCount: 3, activeVersion: 17 });
    expect(html).toContain('href="/projects/p1/services"');
    expect(html).toContain('href="/projects/p1/deployments"');
    expect(html).toContain('href="/projects/p1/logs"');
    expect(html).toContain('aria-label="Convex: Services"');
    expect(text(html)).toContain("Services 3 Deployments v17 Logs");
    // The whole-card link must not wrap the independently clickable shortcuts.
    for (const anchor of html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)) {
      expect(anchor[1]).not.toMatch(/<a\b/);
    }
  });

  it.each([undefined, 0, -1, NaN])("hides the services shortcut when count is %s", (serviceCount) => {
    const html = grid({ activeDeploymentId: "d1", serviceCount });
    expect(html).not.toContain('aria-label="Convex: Services"');
    expect(text(html)).toContain("Deployments Logs");
  });

  it("opens topology and the saved wizard for a draft with known services", () => {
    const html = grid({ serviceCount: 2, deployTarget: "aws", gitOwner: "dev", gitRepo: "app", gitBranch: "feature" });
    expect(html).toContain('href="/projects/p1/topology"');
    expect(text(html)).toContain("Services 2");
    expect(text(html)).toContain("feature");
    expect(text(html)).toContain("Review & deploy");
    expect(html).toContain(`href="/deploy/${encodeProjectSlug("p1")}"`);
    expect(html).not.toContain('href="/projects/p1/logs"');
    expect(html).not.toContain('href="/projects/p1/deployments"');
  });

  it("opens configuration if the draft has no source", () => {
    const html = grid({});
    expect(text(html)).toContain("Connect a source");
    expect(html).toContain(`href="/deploy/${encodeProjectSlug("p1")}?projectId=p1&amp;mode=config"`);
  });

  it("keeps attention actionable, including when the project has an active version", () => {
    const html = grid({ activeDeploymentId: "d1", activeVersion: 11, routingUnsynced: true });
    expect(text(html)).toContain("Action Required");
    expect(html).toContain('href="/projects/p1/domains"');
    expect(text(html)).toContain("Deployments v11");
    expect(text(html)).not.toContain("Live");
  });
});

describe("Project cards — owner avatar & environment badge", () => {
  it("renders avatar image when owner has an image in both views", () => {
    const row = project({
      activeDeploymentId: "d1",
      owner: { id: "u1", name: "Alice Chen", image: "https://example.test/alice.png" },
    });
    for (const html of [render(row), renderGrid(row)]) {
      expect(html).toContain('src="https://example.test/alice.png"');
      expect(text(html)).toContain("Alice Chen");
    }
  });

  it("renders initial fallback when owner has no image in both views", () => {
    const row = project({
      activeDeploymentId: "d1",
      owner: { id: "u2", name: "Bob Li", image: null },
    });
    for (const html of [render(row), renderGrid(row)]) {
      expect(html).not.toContain('src="https://example.test/');
      expect(text(html)).toContain("B");
      expect(text(html)).toContain("Bob Li");
    }
  });

  it("omits avatar cleanly when owner is null or absent", () => {
    const row = project({ activeDeploymentId: "d1", owner: null });
    for (const html of [render(row), renderGrid(row)]) {
      expect(html).not.toContain('referrerPolicy="no-referrer"');
      expect(html).not.toContain("rounded-full bg-foreground/[0.08]");
    }
  });

  it("shows Development, Testing, and Production stage tags alongside service status", () => {
    const preview = project({ activeDeploymentId: "d1", environmentType: "preview" });
    const dev = project({ activeDeploymentId: "d1", environmentType: "development" });
    const prod = project({ activeDeploymentId: "d1", environmentType: "production" });
    const draft = project({ environmentType: "production" });
    for (const html of [render(preview), renderGrid(preview)]) {
      expect(text(html)).toContain("Testing");
      expect(text(html)).toContain("Live");
    }
    for (const html of [render(dev), renderGrid(dev)]) {
      expect(text(html)).toContain("Development");
      expect(text(html)).toContain("Live");
    }
    for (const html of [render(prod), renderGrid(prod)]) {
      expect(text(html)).toContain("Production");
      expect(text(html)).toContain("Live");
    }
    for (const html of [render(draft), renderGrid(draft)]) {
      expect(text(html)).toContain("Development");
      expect(text(html)).toContain("Draft");
      expect(text(html)).not.toContain("Production");
    }
  });
});
