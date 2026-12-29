// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { CreateTokenBody, wildcardProjectGrantRejected } from "@repo/contracts";
import { I18nProvider } from "@/components/i18n-provider";
import { ModalProvider } from "@/context/ModalContext";
import { baseDictionary } from "@/i18n";
import { api, setActiveOrganizationId } from "@/lib/api/client";
import { PersonalAccessTokens } from "./PersonalAccessTokens";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: true }) }));

const copy = baseDictionary.settings.tokens;
const create = vi.fn();
const catalog = [{ id: "p1", label: "Preview" }, { id: "p2", label: "Production" }];
let root: Root;
let host: HTMLDivElement;

function button(text: string) {
  const node = [...host.querySelectorAll("button")].find(item => item.textContent === text);
  expect(node, text).toBeDefined();
  return node!;
}
const click = (text: string) => act(async () => button(text).click());
const select = (index: number) => act(async () => {
  const projects = host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
  expect(projects).toHaveLength(2);
  projects[index].click();
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.spyOn(api, "get").mockImplementation(async (path, options) => {
    if (path === "tokens") return { data: [] };
    if (path === "permissions/resources" && options?.params?.type === "project") return { data: catalog };
    if (path.endsWith("/environments")) return { data: [{ id: "p1", type: "preview" }, { id: "p2", type: "production" }] };
    throw new Error(`Unexpected request ${path}`);
  });
  vi.spyOn(api, "post").mockImplementation(create.mockResolvedValue({ data: { token: "fixture" } }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<I18nProvider><ModalProvider><PersonalAccessTokens /></ModalProvider></I18nProvider>));
  await click(copy.newToken);
  const name = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "release");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setActiveOrganizationId(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["read", ["read"]],
  ["preview", ["read", "deployments:trigger"]],
  ["promote", ["read", "write"]],
  ["destructive", ["read", "write", "admin"]],
] as const)("mints %s with concrete OpenShip project grants and no full-access fallback", async (preset, permissions) => {
  await click(copy.presets[preset].label);
  expect(button(copy.createToken).disabled).toBe(true);
  await select(0);
  if (preset === "promote") await select(1);
  await click(copy.createToken);
  expect(create).toHaveBeenCalledOnce();
  const [path, body] = create.mock.calls[0];
  expect(path).toBe("tokens");
  expect(body).toEqual({
    name: "release",
    readOnly: preset === "read",
    grants: (preset === "promote" ? ["p1", "p2"] : ["p1"]).map(resourceId => ({
      resourceType: "project", resourceId, permissions,
    })),
  });
  expect(Value.Check(CreateTokenBody, body)).toBe(true);
  expect(body.grants.some(wildcardProjectGrantRejected)).toBe(false);
});

it("does not grant deployment triggers on production and removes prior admin rights on a preset change", async () => {
  await click(copy.presets.destructive.label);
  await select(1);
  await click(copy.presets.preview.label);
  await click(copy.createToken);
  expect(create).not.toHaveBeenCalled();
  expect(toast).toHaveBeenCalledWith(copy.presets.previewOnly, "error", expect.any(String));
  await click(copy.presets.read.label);
  await click(copy.createToken);
  expect(create.mock.calls[0][1].grants).toEqual([{ resourceType: "project", resourceId: "p2", permissions: ["read"] }]);
});

it("stops a pending preview grant if the workspace changes during verification", async () => {
  await click(copy.presets.preview.label);
  await select(0);
  const check = Promise.withResolvers<unknown>();
  vi.mocked(api.get).mockReturnValueOnce(check.promise);
  await click(copy.createToken);
  setActiveOrganizationId("other-workspace");
  await act(async () => check.resolve({ data: [{ id: "p1", type: "preview" }] }));
  expect(create).not.toHaveBeenCalled();
});
