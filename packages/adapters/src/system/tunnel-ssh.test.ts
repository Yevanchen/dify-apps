import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Server } from "ssh2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRsyncSshCommand } from "./remote-transfer";
import { connectSshClient } from "./ssh-client";
import { buildSshTransportArgs } from "./system-ssh";
import { buildTunnelProxyCommand, openTunnelSshStream } from "./tunnel-ssh";

const variable = "OPENSHIP_TUNNEL_PROXY_COMMAND";
const target = { host: "node.internal.test", port: 2222, sshTransport: "tunnel" as const };
afterEach(() => vi.unstubAllEnvs());

describe("outbound SSH tunnel", () => {
  it.each([
    undefined, "", "   ", "%h %p", "/opt/%h/proxy", "-proxy", "./proxy", "none", "sh -c %h",
    "proxy %h;id", "proxy | id", "proxy & id", "proxy `id`", "proxy $(id)", "proxy >file",
    "proxy %h\n", "proxy\r%p", "proxy %r", "proxy 'unfinished", 'proxy "unfinished', "proxy \\",
  ])("fails closed for template %j", template => {
    vi.stubEnv(variable, template);
    expect(() => openTunnelSshStream(target.host)).toThrow(variable);
    expect(() => buildSshTransportArgs(target)).toThrow(variable);
    expect(() => buildRsyncSshCommand(target)).toThrow(variable);
  });

  it.each(["-V", "h h", "h\x00", "h\r", "h\n", "a;b", "a|b", "a&b", "a$(b)", "a`b`", "%p"])("rejects host %j", host => {
    vi.stubEnv(variable, "tailscale nc %h %p");
    expect(() => openTunnelSshStream(host)).toThrow(/Invalid SSH/);
    expect(() => buildTunnelProxyCommand(host)).toThrow(/Invalid SSH/);
  });

  it.each([-1, 0, 1.5, 65536, NaN, Infinity])("rejects port %j", port => {
    vi.stubEnv(variable, "tailscale nc %h %p");
    expect(() => openTunnelSshStream(target.host, port)).toThrow(/Invalid SSH/);
    expect(() => buildTunnelProxyCommand(target.host, port)).toThrow(/Invalid SSH/);
  });

  it("uses the same literal proxy arguments for OpenSSH and rsync", () => {
    vi.stubEnv(variable, '"/opt/Private Network/proxy" --to=%h:%p --label "team %h"');
    const proxy = "ProxyCommand='/opt/Private Network/proxy' '--to=node.internal.test:2222' '--label' 'team node.internal.test'";
    expect(buildSshTransportArgs(target, "linux")).toEqual(["-o", proxy]);
    if (process.platform !== "win32") expect(buildRsyncSshCommand(target)).toContain(`"${proxy}"`);
    vi.stubEnv(variable, "tailscale nc %h %p");
    expect(buildTunnelProxyCommand("node", undefined, "win32")).toBe('"tailscale" "nc" "node" "22"');
  });

  it("surfaces proxy failure without suggesting an open public SSH port", async () => {
    vi.stubEnv(variable, "openship-missing-proxy-for-test %h %p");
    const attempt = connectSshClient(target);
    await expect(attempt).rejects.toThrow(/SSH tunnel could not start/);
    await expect(attempt).rejects.not.toThrow(/port .* is open|firewall/);
  });

  it.skipIf(process.platform === "win32")("handshakes through a byte proxy with a private host and grouped arguments", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openship tunnel "));
    const hostKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" });
    const server = new Server({ hostKeys: [hostKey] }, peer => {
      peer.on("authentication", ctx => ctx.accept());
      peer.on("ready", () => peer.on("session", accept => {
        accept().on("exec", accept => {
          const channel = accept();
          channel.write("tunneled");
          channel.exit(0);
          channel.end();
        });
      }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const binary = join(dir, "proxy");
      writeFileSync(binary, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== "team one" || args[1] !== "node.internal.test:2222") process.exit(2);
const socket = require("node:net").connect(${(server.address() as { port: number }).port}, "127.0.0.1");
process.stdin.pipe(socket).pipe(process.stdout);
socket.on("close", () => process.exit(0));
`, { mode: 0o700 });
      vi.stubEnv(variable, `"${binary}" 'team one' %h:%p`);
      const hostVerifier = vi.fn(() => true);
      const client = await connectSshClient({ ...target, hostVerifier });
      client.end();
      expect(hostVerifier).toHaveBeenCalledOnce();
      if (existsSync("/usr/bin/ssh")) {
        const { stdout } = await promisify(execFile)("/usr/bin/ssh", [
          "-F", "/dev/null", "-o", "BatchMode=yes", "-o", "IdentityAgent=none", "-o", "IdentityFile=none",
          "-o", `UserKnownHostsFile="${join(dir, "known_hosts")}"`, "-o", "StrictHostKeyChecking=accept-new",
          ...buildSshTransportArgs(target), target.host, "true",
        ], { timeout: 4000 });
        expect(stdout).toBe("tunneled");
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
