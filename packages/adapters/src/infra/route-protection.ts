import { pbkdf2, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { AppError, normalizeEdgeHtml } from "@repo/core";
import { luaConfigData } from "./lua-data";

const derive = promisify(pbkdf2);

/** Private edge configuration. Never serialize this through a public read API. */
export type RouteProtection = PasswordProtection | ForwardAuthProtection;

interface PasswordProtection {
  mode?: "page" | "basic";
  username?: string;
  loginHtml?: string;
  version: string;
  salt: string;
  verifier: string;
  signingKey: string;
  iterations: 600_000;
  sessionSeconds: number;
}

interface ForwardAuthProtection {
  mode: "forward_auth";
  version: string;
  authUrl: string;
  signInUrl?: string;
  responseHeaders?: string[];
}

// Do not let a response header replace the proxy's routing, framing or client metadata.
const reservedHeaders = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "keep-alive",
  "te",
  "trailer",
  "expect",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "cookie",
  "set-cookie",
  "forwarded",
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-original-uri",
  "x-original-method",
]);

function assertForwardAuthUrl(value: string) {
  // Validate the raw nginx token before the URL parser can discard controls or normalize slashes.
  const authority = typeof value === "string" && /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (
    !authority ||
    /[@%]|:0*$/.test(authority) ||
    /[\s\p{Cc}#;{}\\'"$]/u.test(value) ||
    !URL.canParse(value)
  ) {
    throw new AppError(
      "Use an HTTP(S) URL without credentials or unsafe characters.",
      400,
      "INVALID_FORWARD_AUTH_URL",
    );
  }
}

function assertForwardAuthHeaders(headers: string[]) {
  const invalid = () =>
    new AppError(
      "Choose up to 16 distinct, non-reserved response header names.",
      400,
      "INVALID_FORWARD_AUTH_HEADERS",
    );
  if (!Array.isArray(headers) || headers.length > 16) throw invalid();
  const seen = new Set<string>();
  for (const header of headers) {
    if (typeof header !== "string" || !/^[A-Za-z0-9-]+$/.test(header)) throw invalid();
    const name = header.toLowerCase();
    if (seen.has(name) || reservedHeaders.has(name)) throw invalid();
    seen.add(name);
  }
}

export function createForwardAuthProtection({
  authUrl,
  signInUrl,
  responseHeaders,
}: Omit<ForwardAuthProtection, "mode" | "version">): ForwardAuthProtection {
  const policy: ForwardAuthProtection = {
    mode: "forward_auth",
    version: randomBytes(16).toString("hex"),
    authUrl,
    signInUrl,
    responseHeaders,
  };
  assertRouteProtection(policy);
  return policy;
}

export async function createRouteProtection(
  password: string,
  sessionSeconds = 86_400,
): Promise<PasswordProtection> {
  if (
    typeof password !== "string" ||
    Buffer.byteLength(password) < 12 ||
    Buffer.byteLength(password) > 256
  ) {
    throw new AppError(
      "Use a route password between 12 and 256 UTF-8 bytes.",
      400,
      "INVALID_ROUTE_PASSWORD",
    );
  }
  const salt = randomBytes(32);
  const policy: RouteProtection = {
    version: randomBytes(16).toString("hex"),
    salt: salt.toString("hex"),
    verifier: (await derive(password, salt, 600_000, 32, "sha256")).toString("hex"),
    signingKey: randomBytes(32).toString("hex"),
    iterations: 600_000,
    sessionSeconds,
  };
  assertRouteProtection(policy);
  return policy;
}

export function revokeRouteSessions<T extends RouteProtection>(policy: T): T {
  assertRouteProtection(policy);
  const version = randomBytes(16).toString("hex");
  if (policy.mode === "forward_auth") return { ...policy, version };
  return {
    ...policy,
    version,
    signingKey: randomBytes(32).toString("hex"),
  };
}

export function assertRouteProtection(value: unknown): asserts value is RouteProtection {
  const policy = value as RouteProtection | null;
  if (!policy || typeof policy.version !== "string" || !/^[a-f0-9]{32}$/.test(policy.version))
    throw new Error("Invalid route protection configuration.");
  if (policy.mode === "forward_auth") {
    assertForwardAuthUrl(policy.authUrl);
    if (policy.signInUrl !== undefined) assertForwardAuthUrl(policy.signInUrl);
    if (policy.responseHeaders !== undefined) assertForwardAuthHeaders(policy.responseHeaders);
    return;
  }
  if (
    ![policy.salt, policy.verifier, policy.signingKey].every(
      (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v),
    ) ||
    policy.iterations !== 600_000 ||
    !Number.isInteger(policy.sessionSeconds) ||
    policy.sessionSeconds < 300 ||
    policy.sessionSeconds > 604_800
  )
    throw new Error("Invalid route protection configuration.");
  if (policy.mode !== undefined && policy.mode !== "page" && policy.mode !== "basic")
    throw new AppError(
      "Choose browser authentication or a sign-in page.",
      400,
      "INVALID_ROUTE_PROTECTION_OPTIONS",
    );
  if (policy.username !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(policy.username))
    throw new AppError(
      "Use a username of 1–64 letters, numbers, dots, underscores or hyphens.",
      400,
      "INVALID_ROUTE_PROTECTION_OPTIONS",
    );
  if (policy.loginHtml !== undefined) {
    normalizeEdgeHtml(policy.loginHtml);
    if (policy.loginHtml.split("{{form}}").length !== 2)
      throw new AppError(
        "Include {{form}} exactly once in your sign-in HTML.",
        400,
        "INVALID_ROUTE_LOGIN_HTML",
      );
  }
}

export const ROUTE_AUTH_PATH = "/_openship/access";
export const FORWARD_AUTH_PATH = "/_openship/forward-auth";
export const FORWARD_AUTH_SIGNIN = "error_page 401 = @openship_forward_auth_signin;";
export const ROUTE_AUTH_THREAD_POOL = "thread_pool openship_password threads=2 max_queue=8;";
export const ROUTE_AUTH_VM_POOL = "lua_worker_thread_vm_pool_size 2;";
// Unlike ngx.ctx or `set`, this writable request variable survives internal redirects.
export const ROUTE_AUTH_STATE = 'map "" $openship_route_authorized { default ""; }';

/** Upgrade a legacy bare edge inside the caller's config transaction. */
export function withRouteProtectionRuntime(config: string): string {
  if (!/^\s*http\s*\{/m.test(config))
    throw new Error("Cannot configure route protection: nginx http block is missing.");
  const directives = [
    [/\blua_worker_thread_vm_pool_size\b/, ROUTE_AUTH_VM_POOL],
    [/\$openship_route_authorized\b/, ROUTE_AUTH_STATE],
    [/\blua_shared_dict\s+route_auth_limits\b/, "lua_shared_dict route_auth_limits 1m;"],
  ] as const;
  for (const [pattern, directive] of directives) {
    if (!pattern.test(config)) config = config.replace(/^(\s*http\s*\{)/m, `$1\n    ${directive}`);
  }
  if (!/^\s*thread_pool\s+openship_password\s/m.test(config))
    config = ROUTE_AUTH_THREAD_POOL + "\n" + config;
  return config;
}

function headerVariable(header: string) {
  return header.toLowerCase().replaceAll("-", "_");
}

// A location with its own proxy_set_header directives inherits none of the server's.
export function renderForwardAuthProxyHeaders(
  policy?: RouteProtection | null,
  indent = "        ",
) {
  if (policy?.mode !== "forward_auth") return "";
  return (policy.responseHeaders ?? [])
    .map(
      (header) => `\n${indent}proxy_set_header ${header} $openship_fa_${headerVariable(header)};`,
    )
    .join("");
}

function renderForwardAuth(policy: ForwardAuthProtection) {
  const { authUrl, signInUrl } = policy;
  // A proxy_pass without a URI forwards the internal subrequest path instead of "/".
  const upstream = authUrl.replace(/^(https?:\/\/[^/?]+)(?=\?|$)/i, "$1/");
  const variables = (policy.responseHeaders ?? [])
    .map((header) => {
      const name = headerVariable(header);
      return `\n    auth_request_set $openship_fa_${name} $upstream_http_${name};`;
    })
    .join("");
  // shortcut: HTTPS uses the edge's Linux CA bundle, allow a custom path for other trust stores.
  const tls = /^https:/i.test(authUrl)
    ? `
        proxy_ssl_server_name on;
        proxy_ssl_verify on;
        proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;`
    : "";
  const signIn = signInUrl
    ? `
    ${FORWARD_AUTH_SIGNIN}
    location @openship_forward_auth_signin {
        auth_request off;
        return 302 ${signInUrl}${signInUrl.includes("?") ? "&" : "?"}rd=$scheme://$http_host$request_uri;
    }
`
    : "";
  return `    auth_request ${FORWARD_AUTH_PATH};${variables}${renderForwardAuthProxyHeaders(policy, "    ")}

    location = ${FORWARD_AUTH_PATH} {
        internal;
        auth_request off;
        if ($scheme != https) { return 403; }
        proxy_pass ${upstream};${tls}
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header X-Original-URI $scheme://$http_host$request_uri;
        proxy_set_header X-Original-Method $request_method;
    }
${signIn}`;
}

export function renderRouteProtection(
  policy: RouteProtection,
  maintenance = "",
  filters?: string,
): string {
  assertRouteProtection(policy);
  if (policy.mode === "forward_auth") {
    const guard = maintenance ? `    server_rewrite_by_lua_block {\n${maintenance}    }\n` : "";
    return renderForwardAuth(policy) + guard + (filters ?? "");
  }
  return `    set $openship_route_auth $openship_route_auth;
    # Index the map variable for Lua writes, preserving it on internal redirects.
    set $openship_route_authorized $openship_route_authorized;
    # Server Lua runs before nginx set/return; initialize policy here so redirects
    # and content handlers are both gated.
    server_rewrite_by_lua_block {
        ngx.var.openship_route_auth = ${luaConfigData(policy)}
        require("openship.route_auth").guard()
${maintenance}    }
${filters ?? "    header_filter_by_lua_file /usr/local/openresty/site/lualib/openship/route_auth_headers.lua;"}

    location = ${ROUTE_AUTH_PATH} {
        client_max_body_size 4k;
        client_body_buffer_size 4k;
        content_by_lua_file /usr/local/openresty/site/lualib/openship/route_auth_login.lua;
    }
`;
}
