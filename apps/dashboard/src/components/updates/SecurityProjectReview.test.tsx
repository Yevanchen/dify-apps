// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSecurityResult } from "@repo/contracts";
import { IssuesView } from "@/app/(dashboard)/issues/IssuesView";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { SecurityProjectReview } from "./SecurityProjectReview";

const mocks = vi.hoisted(() => ({
  updates: vi.fn(),
  checkSecurity: vi.fn(),
  securityPolicy: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/context/ModalContext", () => ({ useModal: () => ({}) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: false }) }));
vi.mock("@/hooks/useRuntimeUpdate", () => ({ useRuntimeUpdate: () => ({ updating: false }) }));
vi.mock("@/lib/api/updates", () => ({ updatesApi: mocks }));
vi.mock("./useUpdates", () => ({ useUpdates: mocks.updates }));

const result: ProjectSecurityResult = {
  projectId: "apps/api",
  deploymentId: "dep-1",
  autoRefresh: false,
  checkedAt: "2026-01-01T00:00:00Z",
  feedError: null,
  feedStale: false,
  unknownServices: [],
  findings: [{
    id: "runtime", revision: 1, severity: "high", title: "Runtime update",
    message: "Update the base image", url: "https://example.com/advisory",
    confidence: "confirmed", serviceId: null, serviceName: null, evidence: [], canRefresh: true,
  }],
};

describe("security project review", () => {
  let root: Root;
  let host: HTMLDivElement;
  const navigate = vi.fn();
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.checkSecurity.mockResolvedValue({ data: result });
    mocks.securityPolicy.mockResolvedValue({ data: { autoRefresh: true } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    host.addEventListener("click", (event) => {
      const link = event.target instanceof Element && event.target.closest("a");
      if (!link) return;
      event.preventDefault();
      navigate(link.getAttribute("href"));
    });
    await act(async () => root.render(
      <I18nProvider>
        <SecurityProjectReview projectId={result.projectId} name="API" initialResult={result} />
      </I18nProvider>,
    ));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens project deployments from the header or chevron and keeps shortcuts independent", () => {
    const header = host.querySelector("header")!;
    const arrow = header.querySelector('[data-icon="chevron-right"]')!;
    expect(arrow.classList.contains("rtl:rotate-180")).toBe(true);
    expect(header.querySelector("a")!.textContent).toBe("API");
    header.click();
    arrow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(navigate.mock.calls).toEqual([["/projects/apps%2Fapi/deployments"], ["/projects/apps%2Fapi/deployments"]]);
    navigate.mockClear();
    header.querySelectorAll("a").forEach((link) => link.click());
    expect(navigate.mock.calls).toEqual([
      ["/projects/apps%2Fapi/deployments"], ["/projects/apps%2Fapi/health"],
      ["/projects/apps%2Fapi/monitoring"], ["/projects/apps%2Fapi/domains"],
    ]);
  });

  it("leaves disclosures, check again and the policy switch in the review", async () => {
    const review = host.querySelector("details")!;
    expect(review.open).toBe(true);
    review.querySelectorAll("details").forEach((details) => details.querySelector("summary")!.click());
    const check = [...review.querySelectorAll("button")].find(
      (button) => button.textContent === baseDictionary.projectSettings.securityAdvisories.checkAgain,
    )!;
    await act(async () => check.click());
    await act(async () => review.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    review.querySelector("summary")!.click();
    expect(mocks.checkSecurity).toHaveBeenCalledWith(result.projectId);
    expect(mocks.securityPolicy).toHaveBeenCalledWith(result.projectId, true);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does not hijack modified clicks or selection in a project header", () => {
    const header = host.querySelector("header")!;
    header.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    header.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    vi.spyOn(window.getSelection()!, "toString").mockReturnValue("API");
    header.click();
    expect(navigate).not.toHaveBeenCalled();
  });
});

it.each([
  { affectedResourceCount: 0, exposureAttentionCount: 0, badge: undefined },
  { affectedResourceCount: 0, exposureAttentionCount: 3, badge: "3" },
  { affectedResourceCount: 2, exposureAttentionCount: 3, badge: "5" },
  { affectedResourceCount: 2, exposureAttentionCount: 0, badge: "2" },
])("includes exposures only in the Security badge ($badge)", ({ affectedResourceCount, exposureAttentionCount, badge }) => {
  mocks.updates.mockReturnValue({ affectedResourceCount, exposureAttentionCount, runtimeAdvisories: [] });
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<I18nProvider><IssuesView /></I18nProvider>);
  expect(host.querySelector("#monitoring-tab-security span")?.textContent).toBe(badge);
  const open = host.querySelector("#monitoring-panel-open")!;
  if (affectedResourceCount) expect(open.textContent).toContain("Review affected resources (2)");
  else expect(open.textContent).not.toContain("Review affected resources");
});
