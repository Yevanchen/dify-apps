import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SettingsMobileTabs, SettingsSidebar, useSettingsTabs } from "./SettingsSidebar";

let tab = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams({ tab }),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/context/PlatformContext", () => ({
  usePlatform: () => ({ selfHosted: true, deployMode: "docker", authMode: "local", productView: "platform" }),
}));
function ActiveTab() {
  return <output>{useSettingsTabs().activeTab}</output>;
}

it.each(["assistant", "chat-apps", "email", "cloud", "unknown"])("falls back to General for %s on both layouts", (requested) => {
  tab = requested;
  const html = renderToStaticMarkup(<><ActiveTab /><SettingsSidebar /><SettingsMobileTabs /></>);
  expect(html).toContain("<output>general</output>");
  expect(html).not.toMatch(/>Assistant<|>Chat apps<|>Email<|OpenShip Cloud|System sender/);
});
it.each([["mcp", "mcp"], ["git", "git"], ["instance", "instance"], ["dns", "connections"], ["credentials", "connections"]])("keeps the %s deep link", (requested, active) => {
  tab = requested;
  expect(renderToStaticMarkup(<ActiveTab />)).toBe(`<output>${active}</output>`);
});
