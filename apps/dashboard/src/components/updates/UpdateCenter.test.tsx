import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/components/i18n-provider";
import { useUpdates } from "./useUpdates";
import { UpdateCenter } from "./UpdateCenter";
import { ExternalLinkBtn } from "./AdvisoryBanner";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("./useUpdates", () => ({
  useUpdates: () => ({
    state: {
      currentVersion: "0.6.9",
      latestVersion: "0.7.0",
      updateAvailable: true,
      advisories: [],
      changelogUrl: "https://openship.io/changelog",
      latestChangelogUrl: "https://openship.io/changelog/v0-6-10",
    },
    runtimeAdvisories: [],
    latest: { version: "0.7.0", tag: "v0.7.0", notes: "newer notes" },
    muted: false,
    desktop: false,
    mode: "selfhosted",
    whatsNewVersion: "0.6.9",
    dismissAdvisory: () => {},
    dismissWhatsNew: () => {},
    beginUpdate: () => {},
    updatePhase: "idle",
    updateProgress: 0,
    updateError: null,
  }),
}));

function UpdateHarness() {
  return <UpdateCenter updates={useUpdates()} />;
}

describe("UpdateCenter changelog links", () => {
  it("keeps the version toast local without an upstream changelog", () => {
    const html = renderToStaticMarkup(
      <I18nProvider>
        <UpdateHarness />
      </I18nProvider>,
    );

    expect(html).toContain("Updated to Dify Apps 0.6.9");
    expect(html).not.toContain("openship.io");
    expect(html).not.toContain("github.com/oblien/openship");
  });
});

it.each(["https://openship.io/docs", "https://app.oblien.com/dashboard", "https://github.com/oblien/openship/releases"])(
  "does not offer upstream advisory links (%s)", href => {
    expect(renderToStaticMarkup(<ExternalLinkBtn href={href}>Notes</ExternalLinkBtn>)).toBe("");
  },
);

it("retains third-party security advisory references", () => {
  const href = "https://example.org/security";
  expect(renderToStaticMarkup(<ExternalLinkBtn href={href}>Advisory</ExternalLinkBtn>)).toContain(href);
});
