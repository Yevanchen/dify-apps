// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HomeTipCard from "./HomeTipCard";
import { PRODUCT_TIPS } from "./home-tips";

vi.mock("@repo/ui/icons", () => ({ Icon: () => null }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/context/GitContext", () => ({
  useGit: () => ({ connections: [{ connected: true, loading: false }] }),
}));
vi.mock("@/context/PlatformContext", () => ({
  usePlatform: () => ({ selfHosted: true }),
}));
vi.mock("@/components/i18n-provider", () => ({
  useI18n: () => ({
    t: {
      overview: {
        homeTip: {
          quickTip: "Quick Tip",
          connectText: "Connect GitHub",
          connectLabel: "Connect",
          createText: "Create your first project",
          createLabel: "New Project",
          tips: {},
        },
      },
    },
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("HomeTipCard (#947)", () => {
  it("links an empty connected workspace to the project library", async () => {
    await act(async () => root.render(<HomeTipCard projectCount={0} loading={false} />));

    expect(container.querySelector("a")?.getAttribute("href")).toBe("/library");
  });
});

it("keeps quick tips on the unified app and import routes", () => {
  expect(PRODUCT_TIPS.find(tip => tip.id === "apps")?.href).toBe("/library");
  expect(PRODUCT_TIPS.find(tip => tip.id === "envVars")?.href).toBe("/apps");
  expect(PRODUCT_TIPS.some(tip => ["/jobs", "/emails", "/apps/new"].includes(tip.href))).toBe(false);
});
