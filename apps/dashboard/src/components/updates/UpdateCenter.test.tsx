import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Advisory } from "@repo/core";
import { I18nProvider } from "@/components/i18n-provider";
import CopyCommand, {
  SELF_UPDATE_COMMAND,
  SelfUpdateCommand,
} from "@/components/shared/CopyCommand";
import { UpdateCenter } from "./UpdateCenter";
import { ExternalLinkBtn } from "./AdvisoryBanner";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn() }),
}));

describe("UpdateCenter", () => {
  it.each(["desktop", "selfhosted"] as const)(
    "skips stale upstream prompts and still shows local announcements on %s",
    (mode) => {
      const upgrade: Advisory = {
        id: "release",
        title: "Upgrade OpenShip",
        message: "Run openship update",
        affects: "*",
        severity: "critical",
        announce: true,
        action: { kind: "update", label: "Update now" },
      };
      const advisories: Advisory[] = [
        upgrade,
        {
          ...upgrade,
          id: "release-link",
          action: {
            kind: "open-url",
            label: "Release notes",
            url: "https://github.com/oblien/openship/releases",
          },
        },
        {
          id: "maintenance",
          title: "Scheduled maintenance",
          message: "Review the maintenance window.",
          affects: "*",
          severity: "info",
          announce: true,
        },
      ];
      const updates = {
        mode,
        desktop: mode === "desktop",
        state: {
          currentVersion: "0.6.9",
          latestVersion: "0.7.0",
          updateAvailable: true,
          advisories,
          changelogUrl: "https://openship.io/changelog",
        },
        latest: { version: "0.7.0", tag: "v0.7.0", notes: "Run openship update" },
        whatsNewVersion: "0.7.0",
        updatePhase: "error",
        updateError: "Self-update failed",
        securityOverview: { projects: [], pendingProjects: 0, unknownProjects: 0 },
        securityAvailable: true,
        runtimeAdvisories: [],
        affectedResourceCount: 0,
        exposureAttentionCount: 0,
        dismissAdvisory: vi.fn(),
        reload: vi.fn(),
        refresh: vi.fn(),
      };
      const html = renderToStaticMarkup(
        <I18nProvider>
          <UpdateCenter updates={updates} />
        </I18nProvider>,
      );
      expect(html).toContain("Scheduled maintenance");
      expect(html).not.toMatch(/openship|oblien|Update now|Self-update failed|Retry|0\.7\.0/i);
    },
  );

  it("keeps legacy command imports inert without disabling other CLI commands", () => {
    expect(SelfUpdateCommand()).toBeNull();
    expect(renderToStaticMarkup(<CopyCommand command={SELF_UPDATE_COMMAND} />)).toBe("");
    expect(renderToStaticMarkup(<CopyCommand command="glab auth login" />)).toContain(
      "glab auth login",
    );
  });
});

it.each([
  "https://openship.io/docs",
  "https://app.oblien.com/dashboard",
  "https://github.com/oblien/openship/releases",
  "https://www.github.com/Oblien/OpenShip/releases/latest",
  "https://api.github.com/repos/oblien/openship/releases/latest",
  "https://raw.githubusercontent.com/oblien/openship/main/CHANGELOG.md",
])("does not offer upstream advisory links (%s)", (href) => {
  expect(renderToStaticMarkup(<ExternalLinkBtn href={href}>Notes</ExternalLinkBtn>)).toBe("");
});

it("retains third-party security advisory references", () => {
  const href = "https://example.org/security";
  expect(renderToStaticMarkup(<ExternalLinkBtn href={href}>Advisory</ExternalLinkBtn>)).toContain(
    href,
  );
});
