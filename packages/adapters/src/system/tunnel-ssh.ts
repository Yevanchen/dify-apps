import { assertSshDestination, shellQuote, shellSplitWords } from "@repo/core";
import { openSshProxyStream } from "./ssh-support";

const INVALID_COMMAND = "Invalid OPENSHIP_TUNNEL_PROXY_COMMAND. Use an executable name or absolute path and literal arguments with %h and %p.";

/** Only the operator chooses the executable. Substitute destinations after splitting. */
function tunnelCommand(host: string, port: number) {
  assertSshDestination({ host, port, sshTransport: "tunnel" });
  const template = process.env.OPENSHIP_TUNNEL_PROXY_COMMAND;
  if (!template?.trim()) throw new Error("SSH tunnel requires OPENSHIP_TUNNEL_PROXY_COMMAND on the control plane.");

  // shellSplitWords accepts unfinished quotes and escapes. Reject both here.
  if (template.length > 4096 || /[^\x20-\x7e]|\\/.test(template) || !/^(?:[^"']|"[^"]*"|'[^']*')+$/.test(template)) {
    throw new Error(INVALID_COMMAND);
  }
  const [executable, ...words] = shellSplitWords(template);
  if (!executable || !/^(?:[\w][\w.+-]*|(?:[a-z]:)?\/[\w./+ -]*[\w+-])$/i.test(executable) ||
      /(?:^|\/)(?:none|sh|bash|dash|zsh|ksh|cmd|powershell|pwsh)(?:\.exe)?$/i.test(executable)) {
    throw new Error(INVALID_COMMAND);
  }
  const args = words.map(word => word.replaceAll("%h", host).replaceAll("%p", String(port)));
  // No shell operators or unexpanded OpenSSH tokens, even inside quoted words.
  if (args.some(arg => !/^[\w.\/:,@+=?\[\] -]*$/.test(arg))) throw new Error(INVALID_COMMAND);
  return { executable, args };
}

export function openTunnelSshStream(host: string, port = 22) {
  const { executable, args } = tunnelCommand(host, port);
  return openSshProxyStream(executable, args, "SSH tunnel");
}

/** OpenSSH parses ProxyCommand itself, so quote each validated word separately. */
export function buildTunnelProxyCommand(host: string, port = 22, platform: NodeJS.Platform = process.platform): string {
  const { executable, args } = tunnelCommand(host, port);
  return [executable, ...args].map(word => platform === "win32" ? `"${word}"` : shellQuote(word)).join(" ");
}
