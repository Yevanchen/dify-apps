// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { baseDictionary } from "@/i18n";
import { SshStep } from "./ssh-step";

const probe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ systemApi: { onboardingTestConnection: probe } }));

it("tests and submits a custom tunnel port without carrying over the direct jump host", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onUpdate = vi.fn();
  const onNext = vi.fn();
  const copy = baseDictionary.servers.sshTransport;
  const select = async (label: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!.click());
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    await act(async () => options.find(option => option.textContent === label)!.click());
  };
  probe.mockResolvedValue({ ok: true });
  try {
    await act(async () => root.render(
      <SshStep
        state={{
          buildMode: "auto", apiUrl: "", dashboardUrl: "",
          ssh: { host: "server.internal", user: "deploy", method: "agent", jumpHost: "bastion" },
        }}
        onUpdate={onUpdate}
        onNext={onNext}
      />,
    ));
    await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-advanced")!.click());
    expect(host.querySelector<HTMLInputElement>("#ob-jump-host")?.value).toBe("bastion");
    await select(copy.tunnel);
    expect(host.querySelector('label[for="ob-server-ip"]')?.textContent).toBe(copy.tunnelHost);
    expect(host.querySelector<HTMLInputElement>("#ob-server-ip")?.placeholder).toBe("server.internal");
    expect(host.querySelector("#ob-jump-host")).toBeNull();
    const port = host.querySelector<HTMLInputElement>("#ob-ssh-port")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(port, "2222");
      port.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-secondary")!.click());
    expect(probe).toHaveBeenCalledExactlyOnceWith({
      sshHost: "server.internal", sshUser: "deploy", sshAuthMethod: "agent", sshTransport: "tunnel", sshPort: 2222,
    });
    await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-primary")!.click());
    expect(onUpdate.mock.calls[0][0].ssh).toEqual({
      host: "server.internal", user: "deploy", method: "agent", sshTransport: "tunnel", port: 2222,
    });
    expect(onNext).toHaveBeenCalledOnce();
    await select("Cloudflare Access");
    expect(host.querySelector("#ob-ssh-port, #ob-jump-host")).toBeNull();
    await select(copy.direct);
    expect(host.querySelector<HTMLInputElement>("#ob-jump-host")?.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("rejects invalid SSH ports and ignores stale onboarding probe responses", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  probe.mockReset();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onUpdate = vi.fn();
  const onNext = vi.fn();
  const setPort = async (value: string) => {
    const input = host.querySelector<HTMLInputElement>("#ob-ssh-port")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(
      <SshStep
        state={{
          buildMode: "auto", apiUrl: "", dashboardUrl: "",
          ssh: { host: "server.internal", user: "deploy", method: "agent", sshTransport: "tunnel" },
        }}
        onUpdate={onUpdate}
        onNext={onNext}
      />,
    ));
    await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-advanced")!.click());
    for (const invalid of ["abc", "0", "2222x", "70000"]) {
      await setPort(invalid);
      await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-secondary")!.click());
      expect(host.querySelector(".ob-status-message.error")?.textContent).toBe(baseDictionary.servers.form.toastInvalidPort);
      await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-primary")!.click());
      expect(host.querySelector(".ob-status-message.error")?.textContent).toBe(baseDictionary.servers.form.toastInvalidPort);
    }
    expect(probe).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();

    const pending = Promise.withResolvers<{ ok: boolean; message: string }>();
    probe.mockReturnValueOnce(pending.promise);
    await setPort("2201");
    await act(async () => host.querySelector<HTMLButtonElement>(".ob-btn-secondary")!.click());
    await setPort("2202");
    await act(async () => pending.resolve({ ok: true, message: "ok" }));
    expect(host.querySelector(".ob-status-message.success")).toBeNull();
    expect(host.querySelector(".ob-btn-secondary")?.textContent).toBe(baseDictionary.onboarding.ssh.testConnection);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
