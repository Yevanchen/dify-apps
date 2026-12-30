// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { UpdatesTab } from "./UpdatesTab";

const updates = vi.hoisted(() => vi.fn());
vi.mock("@/components/updates/useUpdates", () => ({ useUpdates: updates }));
vi.mock("@/context/CloudResourceContext", () => ({ useCloudResourceKey: () => "workspace" }));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Dify Apps instance updates", () => {
  it.each(["desktop", "selfhosted"])("only shows the installed version on %s", (mode) => {
    updates.mockReturnValue({
      mode,
      desktop: mode === "desktop",
      state: { currentVersion: "1.2.3", updateAvailable: true, latestVersion: "99.0.0" },
      latest: { notes: "Run openship update", url: "https://github.com/oblien/openship/releases" },
    });
    const html = renderToStaticMarkup(<UpdatesTab />);
    expect(html).toContain("Dify Apps 1.2.3");
    expect(html).toContain("enterprise image releases");
    expect(html).toContain(baseDictionary.projectSettings.securityAdvisories.showBanners);
    expect(html).not.toMatch(
      /openship|oblien|GitHub|99\.0\.0|Update now|Check now|Automatic updates/i,
    );
    expect(html).not.toContain(baseDictionary.settings.updates.upToDate);
    expect(html).not.toMatch(/<a\b/i);
  });

  it.each([
    ["zh", "企业版镜像"],
    ["ja", "企業向けコンテナイメージ"],
  ] as const)("explains image management in %s while loading", (locale, note) => {
    updates.mockReturnValue({ state: null });
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale={locale}>
        <UpdatesTab />
      </I18nProvider>,
    );
    expect(html).toContain(note);
    expect(html).not.toContain(baseDictionary.settings.updates.checking);
  });

  it("shares the workspace banner preference with Monitoring", async () => {
    updates.mockReturnValue({ state: { currentVersion: "1.2.3" } });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => root.render(<UpdatesTab />));
      const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"]')!;
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      await act(async () => toggle.click());
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(localStorage.getItem("openship_security_banners:workspace")).toBe("0");
      expect(localStorage.length).toBe(1);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
