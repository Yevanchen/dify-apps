import { describe, expect, it } from "vitest";
import { pbkdf2Sync } from "node:crypto";
import {
  assertRouteProtection,
  createForwardAuthProtection,
  createRouteProtection,
  renderRouteProtection,
  revokeRouteSessions,
  withRouteProtectionRuntime,
} from "./route-protection";

describe("route protection policy", () => {
  it("uses independent salted verifiers and rotates sessions without changing the password", async () => {
    const password = "a private site password";
    const a = await createRouteProtection(password);
    const b = await createRouteProtection(password);
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.signingKey).not.toBe(b.signingKey);
    expect(
      pbkdf2Sync(password, Buffer.from(a.salt, "hex"), a.iterations, 32, "sha256").toString("hex"),
    ).toBe(a.verifier);
    const next = revokeRouteSessions(a);
    expect(next.verifier).toBe(a.verifier);
    expect(next.salt).toBe(a.salt);
    expect(next.version).not.toBe(a.version);
    expect(next.signingKey).not.toBe(a.signingKey);
    expect(() => assertRouteProtection({ ...a, sessionSeconds: Number.MAX_VALUE })).toThrow();
    expect(() => assertRouteProtection({ ...a, signingKey: "bad" })).toThrow();
    await expect(createRouteProtection("short")).rejects.toThrow();
    await expect(createRouteProtection("🙂".repeat(100))).rejects.toThrow();
  });

  it("upgrades a legacy bare config idempotently without replacing operator settings", () => {
    const old =
      "worker_processes 3;\nevents { worker_connections 800; }\nhttp {\n  keepalive_timeout 40;\n}\n";
    const next = withRouteProtectionRuntime(old);
    expect(next).toContain("keepalive_timeout 40;");
    expect(next).toContain("worker_processes 3;");
    expect(withRouteProtectionRuntime(next)).toBe(next);
    expect(() => withRouteProtectionRuntime("events {}")).toThrow(/http block/);
  });
});

describe("ForwardAuth", () => {
  const authUrl = "http://auth:4180/oauth2/auth";
  const responseHeaders = ["X-Auth-Request-User", "X-Email"];

  it.each(["", "?check=yes"])("uses the root of a bare auth origin with suffix %s", (suffix) => {
    const policy = createForwardAuthProtection({ authUrl: "http://auth:4180" + suffix });
    expect(renderRouteProtection(policy)).toContain("proxy_pass http://auth:4180/" + suffix + ";");
  });

  it("rotates only the policy version and renders an internal, bodyless auth subrequest", () => {
    const policy = createForwardAuthProtection({ authUrl, responseHeaders });
    const next = revokeRouteSessions(policy);
    expect(next.version).not.toBe(policy.version);
    expect(next).toEqual({ ...policy, version: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(next).not.toHaveProperty("signingKey");
    const config = renderRouteProtection(next);
    expect(config).toContain("auth_request /_openship/forward-auth;");
    expect(config).toMatch(
      /location = \/_openship\/forward-auth \{\s+internal;\s+auth_request off;/,
    );
    expect(config).toContain(`proxy_pass ${authUrl};`);
    expect(config).toContain("proxy_pass_request_body off;");
    expect(config).toContain('proxy_set_header Content-Length "";');
    expect(config).toContain("proxy_set_header X-Original-URI $scheme://$http_host$request_uri;");
    expect(config).toContain("proxy_set_header X-Original-Method $request_method;");
    expect(config).toContain(
      "auth_request_set $openship_fa_x_auth_request_user $upstream_http_x_auth_request_user;",
    );
    expect(config).toContain(
      "proxy_set_header X-Auth-Request-User $openship_fa_x_auth_request_user;",
    );
    expect(config).toContain("proxy_set_header X-Email $openship_fa_x_email;");
    expect(config).not.toMatch(/error_page 401|route_auth_login|openship\.route_auth/);
    expect(() => assertRouteProtection({ ...policy, version: "bad" })).toThrow();
    expect(() => renderRouteProtection({ ...policy, authUrl: "http://x;$host" })).toThrow();
    expect(() => renderRouteProtection({ ...policy, responseHeaders: ["HOST"] })).toThrow();
  });

  it.each([
    ["https://login.test/start", "?"],
    ["https://login.test/start?org=1", "&"],
  ])("redirects a 401 to %s and preserves maintenance and filters", (signInUrl, sep) => {
    const policy = createForwardAuthProtection({ authUrl: "https://auth.test/check", signInUrl });
    const config = renderRouteProtection(
      policy,
      "        maintenance()\n",
      "    header_filter_by_lua_block { filter() }\n",
    );
    expect(config).toContain("proxy_ssl_verify on;");
    expect(config).toContain("error_page 401 = @openship_forward_auth_signin;");
    expect(config).toContain("location @openship_forward_auth_signin {");
    expect(config).toContain(`return 302 ${signInUrl}${sep}rd=$scheme://$http_host$request_uri;`);
    expect(config).toContain("server_rewrite_by_lua_block {\n        maintenance()");
    expect(config).toContain("header_filter_by_lua_block { filter() }");
  });

  it("rejects unsafe raw URLs in either endpoint, including values the parser normalizes", () => {
    for (const url of [
      "",
      "not-a-url",
      "http://",
      "http:///host",
      "https:host",
      "https://host:99999",
      "http://auth:0",
      "http://unix:/tmp/auth.sock:/check",
      "https://%24host/",
      "ftp://host",
      "https://user:pass@host/path",
      "https://user@host",
      "http://@host",
      ...[" ", "\n", "\r", "\t", "\0", "\x7f", "\x85", "'", '"', ";", "{", "}", "\\", "$", "#"].map(
        (char) => `https://auth.test/check${char}x`,
      ),
    ]) {
      expect(() => createForwardAuthProtection({ authUrl: url })).toThrow(/URL/);
      expect(() => createForwardAuthProtection({ authUrl, signInUrl: url })).toThrow(/URL/);
    }
  });

  it("accepts 16 distinct headers and rejects collisions, reserved names and invalid types", () => {
    const limit = Array.from({ length: 16 }, (_, i) => `X-Identity-${i}`);
    expect(
      createForwardAuthProtection({ authUrl, responseHeaders: limit }).responseHeaders,
    ).toEqual(limit);
    for (const invalid of [
      [...limit, "X-Extra"],
      ["X-User", "x-user"],
      [""],
      ["X_Auth"],
      ["X\nUser"],
      ["User;"],
      ["HoSt"],
      ["CONTENT-Length"],
      ["Transfer-Encoding"],
      ["X-Forwarded-For"],
      ["Connection"],
      [123],
      null,
      "X-User",
    ]) {
      expect(() =>
        assertRouteProtection({
          mode: "forward_auth",
          version: "a".repeat(32),
          authUrl,
          responseHeaders: invalid,
        }),
      ).toThrow(/header/);
    }
  });
});
