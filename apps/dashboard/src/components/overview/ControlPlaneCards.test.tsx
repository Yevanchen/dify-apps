// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { CliMcpQuickConnect } from "./ControlPlaneCards";

it("shows the commit-and-push deploy reminder visibly in the quick connect card", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <CliMcpQuickConnect />
        </I18nProvider>,
      );
    });
    expect(host.textContent).toContain(baseDictionary.dashboard.controlPlane.emptyStepDeploy);
    expect([...host.querySelectorAll("ol li")].map(step => step.textContent)).toEqual([
      "Deploy", "Review diff", "Roll back",
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
