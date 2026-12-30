// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { baseDictionary } from "@/i18n";
import { HealthTab } from "./HealthTab";

vi.mock("@/context/ProjectSettingsContext", () => ({
  useProjectSettings: () => ({ projectData: { id: "app" } }),
}));
vi.mock("@/lib/api/projects", () => ({
  projectsApi: { listIncidents: async () => ({ watching: false }) },
}));

it("warns about disabled health monitoring without linking to Jobs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<HealthTab />));
    expect(host.textContent).toContain(baseDictionary.projects.health.watchOffBody);
    expect(host.querySelector('a[href="/jobs"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
