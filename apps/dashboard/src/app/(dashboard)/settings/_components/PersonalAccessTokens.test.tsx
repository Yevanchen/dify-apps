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
import * as urls from "@/lib/api/urls";
import { PersonalAccessTokens } from "./PersonalAccessTokens";

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: true }) }));

const copy = baseDictionary.settings.tokens;
const common = baseDictionary.settings.common;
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

async function openForm() {
  await click(copy.newToken);
  const name = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "release");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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
  await openForm();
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

const endpoint = "https://api.example.test:42002/api/mcp";
const mcpJson = JSON.stringify({
  mcpServers: {
    "dify-apps": { url: endpoint, headers: { Authorization: "Bearer fixture" } },
  },
}, null, 2);
const curl = `curl -X POST -H "Authorization: Bearer fixture" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' ${endpoint}`;

it("copies exactly the selected snippet and keeps keyboard navigation separate from copying", async () => {
  vi.spyOn(urls, "getMcpEndpointUrl").mockReturnValue(endpoint);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await click(copy.createToken);
  const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]');
  expect([...tabs].map(tab => tab.textContent)).toEqual([
    copy.formatSwitcher.raw, copy.formatSwitcher.mcp, copy.formatSwitcher.curl,
  ]);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector("pre")?.textContent).toBe("fixture");
  await click(common.copy);
  expect(write).toHaveBeenCalledExactlyOnceWith("fixture");
  await act(async () => {
    tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe(tabs[1].getAttribute("aria-controls"));
  expect(host.querySelector("pre")?.textContent).toBe(mcpJson);
  expect(write).toHaveBeenCalledTimes(1);
  await click(common.copy);
  expect(write).toHaveBeenLastCalledWith(mcpJson);
  await click(copy.formatSwitcher.curl);
  expect(host.querySelector("pre")?.textContent).toBe(curl);
  await click(common.copy);
  expect(write).toHaveBeenLastCalledWith(curl);
  expect(write).toHaveBeenCalledTimes(3);
  await click(copy.formatSwitcher.raw);
  await click(common.done);
  expect(host.querySelector("pre")).toBeNull();
  expect(host.textContent).not.toContain("fixture");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("keeps the one-time reveal until explicit dismissal and starts the next mint on raw", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await click(copy.createToken);
  await click(copy.formatSwitcher.mcp);
  await click(common.done);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(copy.copyGuard.warning);
  expect(host.querySelector("pre")?.textContent).toContain("Bearer fixture");
  expect(host.textContent).not.toContain(copy.newToken);
  await click(copy.copyGuard.dismiss);
  expect(write).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("fixture");
  await openForm();
  create.mockResolvedValueOnce({ data: { token: "next-token" } });
  await click(copy.createToken);
  expect(host.querySelector("pre")?.textContent).toBe("next-token");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await click(common.done);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(copy.copyGuard.warning);
});

it("keeps the guard after clipboard refusal, retries the active format and resets success at the next mint", async () => {
  vi.spyOn(urls, "getMcpEndpointUrl").mockReturnValue(endpoint);
  const write = vi.spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("Denied"))
    .mockRejectedValueOnce(new Error("Denied"))
    .mockResolvedValueOnce(undefined);
  await click(copy.createToken);
  await click(copy.formatSwitcher.mcp);
  await click(common.copy);
  expect(document.querySelector("textarea")?.value).toBe(mcpJson);
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
  await click(common.done);
  expect(host.textContent).toContain(copy.copyGuard.warning);
  await click(copy.formatSwitcher.curl);
  await click(copy.copyGuard.copy);
  expect(document.querySelector("textarea")?.value).toBe(curl);
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
  expect(host.textContent).toContain(copy.copyGuard.warning);
  await click(copy.copyGuard.copy);
  expect(write).toHaveBeenLastCalledWith(curl);
  expect(host.textContent).not.toContain(copy.copyGuard.warning);
  expect(host.textContent).toContain(common.copied);
  await click(common.done);
  expect(host.querySelector("pre")).toBeNull();
  await openForm();
  await click(copy.createToken);
  expect(host.querySelector("pre")?.textContent).toBe("fixture");
  await click(common.done);
  expect(host.textContent).toContain(copy.copyGuard.warning);
});

it("does not let a late permission result bypass a subsequent token's guard", async () => {
  const pending = Promise.withResolvers<void>();
  vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise);
  await click(copy.createToken);
  await click(common.copy);
  await click(common.done);
  await click(copy.copyGuard.dismiss);
  await openForm();
  await click(copy.createToken);
  await act(async () => pending.resolve());
  await click(common.done);
  expect(host.textContent).toContain(copy.copyGuard.warning);
});

it("orders unrevoked tokens by expiry, marks the 14-day window and revokes the selected row", async () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  vi.spyOn(Date, "now").mockReturnValue(now);
  const day = 86_400_000;
  const token = (id: string, offset: number | null) => ({
    id, name: id, tokenPrefix: "prefix", readOnly: false, scoped: false, lastUsedAt: null, useCount: 0,
    expiresAt: offset === null ? null : new Date(now + offset).toISOString(), revokedAt: null,
  });
  vi.mocked(api.get).mockResolvedValueOnce({ data: [
    token("permanent", null),
    token("later", 30 * day),
    token("boundary", 14 * day),
    token("today", 1),
    token("past", -day),
    token("just outside", 14 * day + 1),
    token("exactly now", 0),
    { ...token("revoked", -2 * day), revokedAt: new Date(now).toISOString() },
  ] });
  const revoke = vi.spyOn(api, "delete").mockResolvedValue({ data: { revoked: true } });
  await click(copy.createToken);
  const buttons = [...host.querySelectorAll("button")].filter(el => el.textContent === copy.revoke);
  const rows = buttons.map(el => el.parentElement!);
  expect(rows.map(row => row.querySelector("p")?.textContent)).toEqual([
    "past", "exactly now", "today", "boundary", "just outside", "later", "permanent",
  ]);
  expect(rows.map(row => row.querySelector("span")?.textContent)).toEqual([
    "Expired", "Expired", "Expires in 1d", "Expires in 14d", "Expires in 15d", "Expires in 30d", "Never expires",
  ]);
  expect(rows.filter(row => row.querySelector(".bg-warning"))).toEqual([rows[2], rows[3]]);
  expect(rows[6].textContent).not.toContain("expires —");
  await act(async () => buttons[3].click());
  expect(revoke).toHaveBeenCalledWith("tokens/boundary");
  expect(host.textContent).toContain(copy.noActive);
});
