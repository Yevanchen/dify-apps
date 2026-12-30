import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { baseDictionary } from "@/i18n";
import { ServerConnectionCard } from "./connection-card";

const copy = baseDictionary.servers.sshTransport;

it.each(["direct", "tunnel", "cloudflare"] as const)("shows connection details for %s SSH", (sshTransport) => {
  const html = renderToStaticMarkup(
    <ServerConnectionCard server={{ sshHost: "ssh.example.com", sshPort: 2202, sshTransport }} />,
  );
  expect(html.includes("2202")).toBe(sshTransport !== "cloudflare");
  expect(html.includes(copy.tunnel)).toBe(sshTransport === "tunnel");
  expect(html.includes("Cloudflare Access")).toBe(sshTransport === "cloudflare");
  expect(html.includes('href="https://ssh.example.com/"')).toBe(sshTransport === "cloudflare");
});
