// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ModalProvider } from "@/context/ModalContext";
import { baseDictionary as t } from "@/i18n";
import { DomainSettings } from "./DomainSettings";

const verify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/context/ProjectSettingsContext", () => {
  const context = {
    id: "project",
    projectData: { id: "project", name: "demo", deployTarget: "cloud", publicEndpoints: [], port: 3000 },
    domainsData: { domains: [], isLoading: false },
    servicesData: { services: [], isLoading: false },
    buildData: { hasServer: true },
    access: { kind: "none" },
    pendingDomainAction: "add",
    setPendingDomainAction: vi.fn(), setProjectData: vi.fn(), updateDomains: vi.fn(),
  };
  return { useProjectSettings: () => context };
});
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ baseDomain: "opsh.test", selfHosted: false }) }));
vi.mock("@/context/CloudContext", () => ({ useCloud: () => ({ connected: true }) }));
vi.mock("@/hooks/useProjectEndpoints", () => ({ invalidateProjectCaches: vi.fn() }));
vi.mock("@/hooks/useLocalhostForward", () => ({ useLocalhostForward: () => ({ canForward: false }) }));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  projectsApi: {
    connectDomain: async () => ({
      success: true,
      domain: { id: "apex" },
      www: { id: "alias", hostname: "www.example.com" },
      records: { records: [{ type: "CNAME", host: "www", value: "example.com" }] },
    }),
    update: vi.fn(),
    listRouteProtection: async () => ({ data: [] }),
    listRouteRules: async () => ({ rules: [] }),
  },
  domainsApi: { verify },
  deployApi: { checkPorts: async () => ({ data: [] }) },
}));

afterEach(() => vi.unstubAllGlobals());

it("shows the failure under the right pending hostname and clears it on successful retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find(
    node => node.textContent?.trim() === label || node.getAttribute("aria-label") === label,
  )!;
  const domains = t.projectSettings.domains;
  try {
    await act(async () => root.render(<ModalProvider><DomainSettings /></ModalProvider>));
    const input = host.querySelector<HTMLInputElement>(`input[placeholder="${domains.add.customPlaceholder}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "example.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button(domains.add.includeWww).click());
    await act(async () => button(domains.add.submit).click());
    const alias = button("Verify www.example.com");
    const apex = button("Verify example.com");
    verify.mockResolvedValueOnce({ verified: false, txtVerified: true, cnameVerified: false })
      .mockResolvedValueOnce({ verified: false, message: "Wrong DNS target" })
      .mockResolvedValueOnce({ verified: true });
    await act(async () => alias.click());
    expect(verify).toHaveBeenCalledExactlyOnceWith("alias");
    expect(alias.nextElementSibling?.textContent).toBe(domains.verifyMissing.cname);
    expect(apex.parentElement?.textContent).not.toContain(domains.verifyMissing.cname);
    await act(async () => alias.click());
    expect(alias.nextElementSibling?.textContent).toBe("Wrong DNS target");
    await act(async () => alias.click());
    expect(alias.nextElementSibling).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
