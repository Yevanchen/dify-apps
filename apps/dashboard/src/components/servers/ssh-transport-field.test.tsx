// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SshTransportField } from "./ssh-transport-field";
import { baseDictionary } from "@/i18n";

it("offers outbound tunnel alongside direct SSH and Cloudflare Access", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onChange = vi.fn();
  try {
    await act(async () => root.render(<SshTransportField value="direct" onChange={onChange} />));
    expect(host.textContent).not.toContain("OPENSHIP_TUNNEL_PROXY_COMMAND");
    await act(async () => host.querySelector("button")!.click());
    expect(document.body.textContent).toContain("Cloudflare Access");
    expect(document.body.textContent).toContain(baseDictionary.servers.sshTransport.direct);
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent.includes("Outbound tunnel"));
    await act(async () => option!.click());
    expect(onChange).toHaveBeenCalledWith("tunnel");
    await act(async () => root.render(<SshTransportField value="tunnel" disabled onChange={onChange} />));
    expect(host.textContent).toContain("Outbound tunnel");
    expect(host.querySelector("button")?.disabled).toBe(true);
    expect(host.textContent).not.toContain(baseDictionary.servers.sshTransport.help);
    expect(host.textContent).toContain(baseDictionary.servers.sshTransport.tunnelHint);
    expect(host.textContent).toContain("OPENSHIP_TUNNEL_PROXY_COMMAND");
    await act(async () => root.render(<SshTransportField value="cloudflare" onChange={onChange} />));
    expect(host.textContent).toContain(baseDictionary.servers.sshTransport.help);
    expect(host.textContent).not.toContain("OPENSHIP_TUNNEL_PROXY_COMMAND");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
