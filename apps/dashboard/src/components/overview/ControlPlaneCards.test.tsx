// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { CliMcpQuickConnect } from "./ControlPlaneCards";

it("labels each CLI command, keeps the commit-and-push reminder and links to MCP setup", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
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
    const cp = baseDictionary.dashboard.controlPlane;
    const steps = [...host.querySelectorAll(`ol[aria-label="${cp.cliLabel}"] li`)];
    expect(steps.map(step => step.querySelector("p")?.textContent)).toEqual([
      "1. Link project", "2. Validate configuration", "3. Deploy project",
    ]);
    for (const step of steps) {
      await act(async () => step.querySelector("button")!.click());
    }
    expect(clipboard.mock.calls).toEqual([
      ["openship init"], ["openship config validate"], ["openship deploy"],
    ]);
    expect(host.textContent).toContain(cp.emptyStepDeploy);
    expect(host.querySelector('a[href="/settings?tab=mcp"]')?.textContent).toBe("Connect agent");
    expect([...host.querySelectorAll("ol:not([aria-label]) li")].map(step => step.textContent)).toEqual([
      "Deploy", "Review diff", "Roll back",
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
