// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InfrastructureTab } from "./InfrastructureTab";
import { SettingsMobileTabs, SettingsSidebar } from "./SettingsSidebar";

const api = vi.hoisted(() => ({
  containerIssues: vi.fn(),
  containersBehind: vi.fn(),
  getInfraAutoScan: vi.fn(async () => true),
  getInfraAutoUpdate: vi.fn(async () => false),
}));
vi.mock("@/lib/api/system", () => ({ systemApi: api }));
vi.mock("@/context/AuthContext", () => ({ useInstanceAdmin: () => true }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: true }) }));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("tab=infrastructure"),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([false, true])("counts visible issues in both menus and the summary (edge down=%s)", async (edgeDown) => {
  const servers = edgeDown ? [{ component: "mail" }, { component: "edge" }] : [{ component: "mail" }];
  api.containerIssues.mockResolvedValue({ servers, total: servers.length });
  api.containersBehind.mockResolvedValue({ servers: 1, components: 1 });
  await act(async () => root.render(<><SettingsSidebar /><SettingsMobileTabs /><InfrastructureTab /></>));
  expect(host.querySelectorAll('[aria-label="Infrastructure needs attention"]')).toHaveLength(edgeDown ? 2 : 0);
  expect(host.textContent).toContain("1 update available");
  expect(host.textContent?.includes("1 component needs attention")).toBe(edgeDown);
  expect(host.textContent).not.toContain("2 components need attention");
});
