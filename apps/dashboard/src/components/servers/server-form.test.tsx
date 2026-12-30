// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PlatformProvider } from "@/context/PlatformContext";
import { baseDictionary } from "@/i18n";
import type { ServerInfo } from "@/lib/api/system";
import { ServerForm } from "./server-form";

const toast = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  hasNativeFilePicker: () => false,
  testConnection: vi.fn(),
  updateServerEntry: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  systemApi: api,
  getApiErrorMessage: (_: unknown, fallback: string) => fallback,
}));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: toast }) }));

it("preserves a custom port and clears the jump host when editing a direct server to use a tunnel", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const { form, sshTransport } = baseDictionary.servers;
  const server: ServerInfo = {
    id: "s1", name: "Server", connection: "ssh", managed: null, createdAt: "2026-12-01T00:00:00Z",
    sshHost: "server.internal", sshUser: "deploy", sshPort: 2202, sshAuthMethod: "agent",
    sshTransport: "direct", sshJumpHost: "bastion", sshKeyPath: null, sshArgs: null,
    capabilities: { monitor: true, terminal: true, exec: true, hostConfiguration: true, ssh: true },
  };
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  api.testConnection.mockResolvedValue({ ok: true });
  api.updateServerEntry.mockResolvedValue(server);
  try {
    await act(async () => root.render(
      <PlatformProvider><ServerForm server={server} onSaved={vi.fn()} /></PlatformProvider>,
    ));
    const port = () => host.querySelector<HTMLInputElement>(`input[placeholder="${form.portPlaceholder}"]`);
    expect(host.querySelector<HTMLInputElement>('input[placeholder="user@bastion.example.com"]')?.value).toBe("bastion");
    await click(sshTransport.direct);
    await click(sshTransport.tunnel);
    const addressLabel = [...host.querySelectorAll("label")].find(label => label.textContent === sshTransport.tunnelHost);
    expect(document.getElementById(addressLabel!.htmlFor)?.getAttribute("placeholder")).toBe("server.internal");
    expect(host.querySelector('input[placeholder="user@bastion.example.com"]')).toBeNull();
    expect(port()?.value).toBe("2202");
    await click(form.testConnection);
    expect(api.testConnection).toHaveBeenCalledExactlyOnceWith({
      sshHost: "server.internal", sshUser: "deploy", sshPort: 2202, sshTransport: "tunnel", sshAuthMethod: "agent",
    });
    await click(form.saveChanges);
    expect(api.updateServerEntry).toHaveBeenCalledExactlyOnceWith("s1", expect.objectContaining({
      sshTransport: "tunnel", sshPort: 2202, sshJumpHost: null,
    }));
    await click(sshTransport.tunnel);
    await click("Cloudflare Access");
    expect(port()).toBeNull();
    expect(host.querySelector('input[placeholder="ssh.example.com"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("rejects invalid SSH ports and ignores stale connection test responses", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toast.mockClear();
  api.testConnection.mockReset();
  api.updateServerEntry.mockReset();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const { form } = baseDictionary.servers;
  const server: ServerInfo = {
    id: "s1", name: "Server", connection: "ssh", managed: null, createdAt: "2026-12-01T00:00:00Z",
    sshHost: "server.internal", sshUser: "deploy", sshPort: 22, sshAuthMethod: "agent",
    sshTransport: "direct", sshJumpHost: null, sshKeyPath: null, sshArgs: null,
    capabilities: { monitor: true, terminal: true, exec: true, hostConfiguration: true, ssh: true },
  };
  const setPort = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[placeholder="${form.portPlaceholder}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === label);
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(
      <PlatformProvider><ServerForm server={server} onSaved={vi.fn()} /></PlatformProvider>,
    ));
    for (const invalid of ["abc", "0", "2222x", "70000"]) {
      toast.mockClear();
      await setPort(invalid);
      await click(form.testConnection);
      await click(form.saveChanges);
      expect(toast).toHaveBeenCalledWith(form.toastInvalidPort, "error", baseDictionary.servers.toastTitles.server);
    }
    expect(api.testConnection).not.toHaveBeenCalled();
    expect(api.updateServerEntry).not.toHaveBeenCalled();

    const pending = Promise.withResolvers<{ ok: boolean; message: string }>();
    api.testConnection.mockReturnValueOnce(pending.promise);
    toast.mockClear();
    await setPort("2201");
    await click(form.testConnection);
    await setPort("2202");
    await act(async () => pending.resolve({ ok: true, message: "ok" }));
    expect(host.textContent).not.toContain(form.connected);
    expect(toast).not.toHaveBeenCalledWith(form.toastConnectionSuccess, "success", baseDictionary.servers.toastTitles.server);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
