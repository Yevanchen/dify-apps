// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { PlatformProvider } from "./PlatformContext";
import { CloudProvider, useCloud, useDefaultDomainType } from "./CloudContext";
import { useCloudResourceKey } from "./CloudResourceContext";

const h = vi.hoisted(() => ({
  org: "one", toast: vi.fn(), scope: vi.fn(), clear: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "operator" }, session: { activeOrganizationId: h.org } } }),
}));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: h.toast }) }));
vi.mock("@/lib/api/client", () => ({ setApiResourceScope: h.scope }));
vi.mock("@/hooks/useProjectEndpoints", () => ({ clearProjectEndpointCaches: h.clear }));

let root: ReturnType<typeof createRoot>;
let cloud: ReturnType<typeof useCloud>;
let domain: string;
let resourceKey: string;
function Probe() {
  cloud = useCloud();
  domain = useDefaultDomainType();
  resourceKey = useCloudResourceKey();
  return null;
}
async function render(selfHosted: boolean, deployMode: string) {
  await act(async () => root.render(
    <I18nProvider>
      <PlatformProvider selfHosted={selfHosted} deployMode={deployMode}>
        <CloudProvider><Probe /></CloudProvider>
      </PlatformProvider>
    </I18nProvider>,
  ));
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("open", vi.fn());
  h.org = "one";
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([[true, "docker"], [false, "desktop"]] as const)(
  "uses local deployment targets and preserves workspace isolation (%s, %s)",
  async (selfHosted, mode) => {
    await render(selfHosted, mode);
    expect(cloud.connected).toBe(false);
    expect(domain).toBe("custom");
    expect(await cloud.requireCloud("cloud-deploy-target")).toBe(false);
    expect(h.toast).toHaveBeenCalledWith(baseDictionary.dashboard.controlPlane.selfHostedDeployment, "info");
    cloud.startConnect();
    await cloud.refresh();
    expect(window.open).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const previous = resourceKey;
    h.org = "two";
    await render(selfHosted, mode);
    expect(resourceKey).not.toBe(previous);
    expect(h.scope).toHaveBeenLastCalledWith(resourceKey);
    expect(h.clear).toHaveBeenCalledTimes(2);
  },
);

it("retains native destination support on a hosted controller", async () => {
  await render(false, "cloud");
  expect(cloud.connected).toBe(true);
  expect(domain).toBe("free");
  expect(await cloud.requireCloud("cloud-deploy-target")).toBe(true);
  expect(h.toast).not.toHaveBeenCalled();
});
