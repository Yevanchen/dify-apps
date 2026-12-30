// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { tokensApi, type McpClient } from "@/lib/api";
import * as urls from "@/lib/api/urls";
import { McpConnection } from "./McpConnection";

vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: true }) }));

const endpoint = "https://apps.example.test/api/mcp";
const copy = baseDictionary.settings.mcp;
const client: McpClient = {
  clientId: "local", name: "Local agent", auditClientId: "audit-local",
  organizationId: null, organizationName: null, readOnly: true, scoped: false,
  grantCount: 0, useCount: 0, authorizedAt: "2026-12-01T00:00:00Z", lastUsedAt: null,
};
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(tokensApi, "listMcpClients").mockResolvedValue({ data: [] });
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(url = endpoint) {
  vi.spyOn(urls, "getMcpEndpointUrl").mockReturnValue(url);
  await act(async () =>
    root.render(
      <I18nProvider>
        <McpConnection />
      </I18nProvider>,
    ),
  );
}

async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((node) => node.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

async function choose(label: string) {
  await click(label);
  return host.querySelector("pre")!.textContent;
}

it("shows two steps only for Codex and copies both commands together without captions", async () => {
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await render();
  expect(host.textContent).not.toContain(copy.codex.signIn);
  await act(async () => host.querySelector<HTMLButtonElement>("pre + button")!.click());
  expect(clipboard).toHaveBeenCalledWith(`claude mcp add --transport http dify-apps ${endpoint}`);
  const commands = `codex mcp add dify-apps --url ${endpoint}\ncodex mcp login dify-apps`;
  expect(await choose("Codex")).toBe(commands);
  expect([...host.querySelectorAll("ol li")].map(step => step.textContent)).toEqual([
    "1. Register server", "2. Sign in via browser",
  ]);
  expect(host.textContent).not.toMatch(/openship/i);
  const copyBoth = host.querySelector<HTMLButtonElement>("pre + button")!;
  expect(copyBoth.textContent).toBe(baseDictionary.settings.common.copy);
  await act(async () => copyBoth.click());
  expect(clipboard).toHaveBeenCalledTimes(2);
  expect(clipboard).toHaveBeenLastCalledWith(commands);
  expect(await choose("VS Code")).toBe(
    `code --add-mcp '{"name":"dify-apps","type":"http","url":"${endpoint}"}'`,
  );
  expect(host.textContent).not.toContain(copy.codex.signIn);
});

it("keeps the empty guide hidden through a failed read and retry until the list is known", async () => {
  const pending = Promise.withResolvers<{ data: McpClient[] }>();
  vi.mocked(tokensApi.listMcpClients)
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(pending.promise);
  await render();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(copy.loadClientsFailed);
  expect(host.textContent).not.toContain(copy.bannerStrong);
  expect(host.querySelector("pre")).toBeNull();
  await click(baseDictionary.onboarding.loading.retry);
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(host.textContent).not.toContain(copy.bannerStrong);
  await act(async () => pending.resolve({ data: [client] }));
  expect(tokensApi.listMcpClients).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain(client.name);
  expect(host.textContent).toContain(copy.connectAnother);
  expect(host.querySelector("pre")).toBeNull();
});

it("keeps known clients visible when the refresh after saving fails and retries only the read", async () => {
  vi.mocked(tokensApi.listMcpClients)
    .mockResolvedValueOnce({ data: [client] })
    .mockRejectedValueOnce(new Error("offline"));
  vi.spyOn(tokensApi, "getMcpClient").mockResolvedValue({ data: { ...client, grants: [] } });
  vi.spyOn(tokensApi, "mcpAuthorize").mockResolvedValue({ data: { ok: true, scoped: false, readOnly: true } });
  await render();
  await click(copy.editAccess);
  await click(copy.saveScope);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(copy.loadClientsFailed);
  expect(host.textContent).toContain(client.name);
  expect(host.textContent).not.toContain(copy.bannerStrong);
  await click(baseDictionary.onboarding.loading.retry);
  expect(tokensApi.mcpAuthorize).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain(copy.bannerStrong);
});

it("keeps the Cursor install link and JSON configuration in sync", async () => {
  await render();
  const config = JSON.parse(await choose("Cursor"));
  expect(config).toEqual({ mcpServers: { "dify-apps": { url: endpoint } } });
  const link = new URL(host.querySelector<HTMLAnchorElement>('a[href^="cursor:"]')!.href);
  expect(link.searchParams.get("name")).toBe("dify-apps");
  expect(JSON.parse(atob(link.searchParams.get("config")!))).toEqual(
    config.mcpServers["dify-apps"],
  );
});

it("preserves each client's config shape under dify-apps", async () => {
  await render();
  expect(JSON.parse(await choose("Windsurf"))).toEqual({
    mcpServers: { "dify-apps": { serverUrl: endpoint } },
  });
  expect(JSON.parse(await choose("Zed"))).toEqual({
    context_servers: {
      "dify-apps": {
        source: "custom",
        command: { path: "npx", args: ["-y", "mcp-remote", endpoint] },
      },
    },
  });
  expect(JSON.parse(await choose("Other"))).toEqual({
    mcpServers: { "dify-apps": { url: endpoint } },
  });
});

it.each([endpoint, ""])("uses the same URL in OAuth and static token setup for %j", async (url) => {
  await render(url);
  const expected = url || "https://<your-dify-apps>/api/mcp";
  expect(host.querySelector("pre")!.textContent).toBe(
    `claude mcp add --transport http dify-apps ${expected}`,
  );
  expect(JSON.parse(await choose(baseDictionary.settings.mcp.staticToken))).toEqual({
    mcpServers: { "dify-apps": { url: expected, headers: { Authorization: "Bearer opsh_pat_…" } } },
  });
});
