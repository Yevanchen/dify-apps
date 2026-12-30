// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DomainExposureItem,
  SecurityExposureOverview,
  SecurityOverview,
} from "@repo/contracts";
import { baseDictionary } from "@/i18n";
import { SecurityOverviewPanel } from "./SecurityOverviewPanel";
import { useUpdates } from "./useUpdates";

const advisories = vi.hoisted(() => vi.fn());
const workspace = vi.hoisted(() => vi.fn(() => "workspace"));
vi.mock("@/context/CloudResourceContext", () => ({ useCloudResourceKey: workspace }));
vi.mock("@/lib/api/client", () => ({ getApiRequestScopeVersion: () => 1 }));
vi.mock("@/lib/api/updates", () => ({ updatesApi: { advisories } }));
vi.mock("@/hooks/useDeploymentInfo", () => ({
  useDeploymentInfo: () => ({ version: "1.0.0", selfHosted: false }),
}));
vi.mock("./SecurityProjectReview", () => ({ SecurityProjectReview: vi.fn() }));

const now = Date.parse("2026-12-01T12:00:00Z");
const copy = baseDictionary.projectSettings.domainExposure;
const checks = baseDictionary.projectSettings.securityAdvisories;
function domain(id: string, changes: Partial<DomainExposureItem> = {}): DomainExposureItem {
  return {
    domainId: id,
    hostname: `${id}.test`,
    projectId: "shop",
    projectName: "Shop",
    environmentType: "production",
    isPrimary: false,
    verified: true,
    status: "active",
    protection: "public",
    protectionStatus: "none",
    sslStatus: "active",
    sslIssuer: null,
    sslExpiresAt: null,
    externalIngress: false,
    manualSsl: false,
    redirectTo: null,
    ...changes,
  };
}
const expired = {
  ...domain("expired", { sslStatus: "expired", sslExpiresAt: "2026-11-30T00:00:00Z" }),
  secret: "private-secret",
  signingKey: "private-key",
  verifier: "private-hash",
  authUrl: "https://private-auth.test",
};
const exposure: SecurityExposureOverview = {
  domains: [
    expired,
    domain("error", { projectId: "preview", environmentType: "preview", sslStatus: "error" }),
    domain("sso", {
      projectId: "portal",
      projectName: "Portal",
      protection: "forward_auth",
      protectionStatus: "applied",
      sslExpiresAt: "2026-12-31T12:00:00Z",
    }),
    domain("public"),
    domain("alias", { redirectTo: "public.test", sslStatus: "none", externalIngress: true }),
    domain("password", { protection: "password", protectionStatus: "pending" }),
  ],
  publicProductionCount: 2,
  protectedCount: 2,
  invalidTlsCount: 2,
  expiringSoonCount: 2,
};
const overview: SecurityOverview = {
  projects: [],
  pendingProjects: 0,
  unknownProjects: 0,
  exposure,
};

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(Date, "now").mockReturnValue(now);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(changes: Partial<SecurityOverview> = {}) {
  await act(async () =>
    root.render(
      <SecurityOverviewPanel overview={{ ...overview, ...changes }} onChecked={vi.fn()} />,
    ),
  );
}
const links = () => [...container.querySelectorAll<HTMLAnchorElement>('[role="tabpanel"] a')];
async function select(label: string) {
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (button) => button.textContent === label,
  )!;
  await act(async () => tab.click());
  expect(tab.getAttribute("aria-selected")).toBe("true");
  return links().map((link) => link.querySelector("bdi")!.textContent);
}

describe("security overview domain exposure", () => {
  it.each([true, false])(
    "shows exposure before advisories with checksEnabled=%s",
    async (checksEnabled) => {
      await render({ checksEnabled });
      const text = container.textContent!;
      expect(text).toContain(copy.title);
      expect(text).toContain(checksEnabled ? checks.noMatches : checks.checksDisabled);
      expect(container.querySelector('a[href="/settings?tab=notifications"]')).not.toBeNull();
      expect(container.querySelector('a:not([href^="/"])')).toBeNull();
      expect(text.indexOf(copy.title)).toBeLessThan(
        text.indexOf(baseDictionary.projectSettings.hostSecurity.scanTask),
      );
      expect(
        [...container.querySelectorAll("dt")].map((dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      ).toEqual([
        [copy.total, "6"],
        [copy.publicProduction, "2"],
        [copy.tlsAttention, "3"],
        [copy.protected, "2"],
      ]);
      const rows = links();
      expect(rows.map((row) => row.getAttribute("href"))).toEqual(
        exposure.domains.map((item) => `/projects/${item.projectId}/domains`),
      );
      expect(rows[0].textContent).toContain("Expired");
      expect(rows[1].textContent).toContain(copy.environment.preview);
      expect(rows[2].textContent).toContain("sso.test");
      expect(rows[2].textContent).toContain("Portal");
      expect(rows[2].textContent).toContain(copy.forwardAuth);
      expect(rows[2].querySelector("time")?.getAttribute("datetime")).toBe("2026-12-31T12:00:00Z");
      expect(rows[3].textContent).toContain("Public");
      expect(rows[4].textContent).toContain("External TLS");
      expect(rows[5].textContent).toContain("Password · Pending");
      expect(container.innerHTML).not.toMatch(/private-|authUrl|verifier|signingKey|secret/i);
    },
  );

  it("filters the same rows without double counting, including with checks paused", async () => {
    await render({ checksEnabled: false });
    expect(await select(copy.publicProd)).toEqual(["expired.test", "public.test"]);
    expect(await select(copy.tls)).toEqual(["expired.test", "error.test", "sso.test"]);
    expect(await select(copy.protected)).toEqual(["sso.test", "password.test"]);
    expect(await select(copy.all)).toEqual(exposure.domains.map((item) => item.hostname));
  });

  it("distinguishes an empty filter, an empty workspace and an older API", async () => {
    const empty = {
      domains: [],
      protectedCount: 0,
      publicProductionCount: 0,
      expiringSoonCount: 0,
      invalidTlsCount: 0,
    };
    await render({ exposure: { ...empty, domains: [domain("public")], publicProductionCount: 1 } });
    expect(await select(copy.protected)).toEqual([]);
    expect(container.textContent).toContain(copy.noMatches);
    await render({ exposure: empty });
    expect(container.textContent).toContain(copy.empty);
    await render({ exposure: undefined });
    expect(container.textContent).not.toContain(copy.title);
    expect(container.textContent).toContain(checks.noMatches);
  });

  it.each([true, false])(
    "counts each domain once without triggering the runtime banner with checksEnabled=%s",
    async (checksEnabled) => {
      workspace.mockReturnValue(`workspace-${checksEnabled}`);
      advisories.mockResolvedValue({ data: { overview: { ...overview, checksEnabled } } });
      function Counts() {
        const { exposureAttentionCount, affectedResourceCount, runtimeAdvisories } = useUpdates();
        return (
          <output>
            {[exposureAttentionCount, affectedResourceCount, runtimeAdvisories.length].join(",")}
          </output>
        );
      }
      await act(async () => root.render(<Counts />));
      expect(container.textContent).toBe("4,0,0");
    },
  );
});
