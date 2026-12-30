// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { baseDictionary } from "@/i18n";
import type { AdvertisedAuthProvider } from "@/lib/auth-providers";
import { AuthProviders } from "../providers";
import LoginPage from "./page";

const h = vi.hoisted(() => ({ query: "", social: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.query),
}));
vi.mock("@/lib/auth-client", () => ({ signIn: { social: h.social } }));

const cliQuery = "provider=oidc&returnTo=%2Fsettings";
const providers: AdvertisedAuthProvider[] = [
  { id: "github", kind: "social" },
  { id: "oidc", kind: "oidc", name: "Dify Portal" },
];
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.social.mockReset().mockResolvedValue({ error: null });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(query: string, authProviders = providers, remoteInstance?: string) {
  h.query = query;
  await act(async () => root.render(
    <AuthProviders selfHosted authMode="local" cloudAuthUrl="" authProviders={authProviders} remoteInstance={remoteInstance}>
      <LoginPage />
    </AuthProviders>,
  ));
}

it("focuses the advertised OIDC provider for openship login --sso and waits for a click", async () => {
  await render(cliQuery);
  const button = [...host.querySelectorAll("button")].find(node => node.textContent?.includes("Dify Portal"));
  expect(document.activeElement).toBe(button);
  expect(h.social).not.toHaveBeenCalled();

  await act(async () => button!.click());
  expect(h.social).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    provider: "oidc",
    errorCallbackURL: new URL("/login", window.location.origin).href,
  }));
});

it.each(["", "provider=github", "provider=oidc&error=cancelled", "provider=oidc&error="])(
  "leaves provider choice to the user for /login?%s",
  async query => {
    await render(query);
    expect(host.textContent).toContain("Dify Portal");
    expect(document.activeElement).toBe(document.body);
    expect(h.social).not.toHaveBeenCalled();
  },
);

it("does not fall back to another provider when OIDC is unavailable", async () => {
  await render(cliQuery, [{ id: "github", kind: "social" }]);
  expect(host.textContent).toContain("GitHub");
  expect(host.textContent).not.toContain("Dify Portal");
  expect(document.activeElement).toBe(document.body);
  expect(h.social).not.toHaveBeenCalled();
});

it("identifies the remote instance without directing users to desktop pairing", async () => {
  await render("", [], "https://team.example.test");
  expect(host.textContent).toContain("team.example.test");
  expect(host.textContent).not.toContain(baseDictionary.settings.instance.location.pairDesktop);
});
