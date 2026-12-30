// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import { tokensApi } from "@/lib/api";
import * as urls from "@/lib/api/urls";
import { McpConnection } from "./McpConnection";

vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const endpoint = "https://apps.example.test/api/mcp";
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

async function choose(label: string) {
  const button = [...host.querySelectorAll("button")].find((node) => node.textContent === label);
  await act(async () => button!.click());
  return host.querySelector("pre")!.textContent;
}

it("copies the Claude command and uses the same server name for Codex login and VS Code", async () => {
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>("pre + button")!.click());
  expect(clipboard).toHaveBeenCalledWith(`claude mcp add --transport http dify-apps ${endpoint}`);
  expect(await choose("Codex")).toBe(
    `codex mcp add dify-apps --url ${endpoint}\ncodex mcp login dify-apps`,
  );
  expect(await choose("VS Code")).toBe(
    `code --add-mcp '{"name":"dify-apps","type":"http","url":"${endpoint}"}'`,
  );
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
