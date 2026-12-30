import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { PRODUCT_VIEW_COOKIE, PRODUCT_VIEW_HEADER } from "@/lib/product-view";
import { config, proxy } from "./proxy";

const origin = "https://app.openship.io";
const session = { headers: { cookie: "better-auth.session_token=test" } };

describe("dashboard proxy middleware", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["/login", 200],
    ["/resources", 307],
    ["/api/billing", 200],
  ])("checks Desktop hosts before handling %s", (path, status) => {
    vi.stubEnv("DEPLOY_MODE", "desktop");
    const page = (host: string) => proxy(new NextRequest(`http://localhost${path}`, { headers: { host } }));
    expect(page("app.example.org").status).toBe(403);
    expect(page("127.0.0.1:33001").status).toBe(status);
  });

  it("leaves API requests to the API process without a login redirect", () => {
    const response = proxy(new NextRequest(`${origin}/api/actions/runtime/run`));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it.each(["/api", "/api/proxy/api/projects/folder/upload/session", "/api/auth/sign-in/email", "/api/mcp"])(
    "does not buffer API request bodies through middleware: %s", (url) => {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(false);
    },
  );
  it.each(["/projects", "/login", "/api-docs"])("still matches page requests: %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(true);
  });
  it.each(["/_next/static/chunk.js", "/logo.svg", "/resources-extra/icon.png", "/apps/new/mailpit/icon.png"])(
    "still skips static assets outside retired routes: %s", (url) => {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(false);
    },
  );
  it("mirrors a valid theme cookie for the initial server render", () => {
    const response = proxy(new NextRequest("https://app.openship.io/login", {
      headers: { cookie: "openship-theme=system:dim", "x-openship-theme": "light:light" },
    }));
    expect(response.headers.get("x-middleware-request-x-openship-theme")).toBe("system:dim");
  });

  it.each([undefined, "dim:dark", "custom:dim", "dim:dim:extra"])(
    "rejects an invalid or absent theme cookie (%s) and a spoofed header", (cookie) => {
      const headers = new Headers({ "x-openship-theme": "dark:dark" });
      if (cookie) headers.set("cookie", `openship-theme=${cookie}`);
      const response = proxy(new NextRequest("https://app.openship.io/login", { headers }));
      expect(response.headers.get("x-middleware-request-x-openship-theme")).toBeNull();
    },
  );

  it.each(["mail", "platform"])("uses the platform header for the %s product cookie", (view) => {
    const response = proxy(new NextRequest(`${origin}/apps`, {
      headers: {
        cookie: `better-auth.session_token=test; ${PRODUCT_VIEW_COOKIE}=${view}`,
        [PRODUCT_VIEW_HEADER]: "mail",
      },
    }));
    expect(response.headers.get(`x-middleware-request-${PRODUCT_VIEW_HEADER}`)).toBe("platform");
  });

  it.each([undefined, "invalid"])(
    "drops a spoofed mail header without a valid product cookie (%s)", (view) => {
      const headers = new Headers({ [PRODUCT_VIEW_HEADER]: "mail" });
      if (view) headers.set("cookie", `${PRODUCT_VIEW_COOKIE}=${view}`);
      const response = proxy(new NextRequest(`${origin}/login`, { headers }));
      expect(response.headers.get(`x-middleware-request-${PRODUCT_VIEW_HEADER}`)).toBeNull();
    },
  );

  it("allows unauthenticated access to /accept-invite without redirecting to /login", () => {
    const req = new NextRequest("http://localhost:3001/accept-invite/inv_12345");
    const res = proxy(req);
    expect(res.headers.get("location")).toBeNull();
  });

  it("allows Better Auth's error page without a session", () => {
    const req = new NextRequest(
      "http://localhost:3001/auth/error?error=invalid_client&error_description=Unknown+client",
    );
    const res = proxy(req);

    expect(res.headers.get("location")).toBeNull();
  });

  it("redirects unauthenticated access to private dashboard route to /login", () => {
    const req = new NextRequest("http://localhost:3001/projects");
    const res = proxy(req);
    expect(res.headers.get("location")).toBe("http://localhost:3001/login");
  });

  it("retains the selected app and draft query through login", () => {
    const destination = "/apps/new/open-webui?projectId=proj_draft&deployment=dep_failed";
    const response = proxy(new NextRequest(`https://app.openship.io${destination}`));
    const login = new URL(response.headers.get("location")!);
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("returnTo")).toBe(destination);
  });

  it("overwrites a spoofed request path before the session layout reads it", () => {
    const response = proxy(new NextRequest("https://app.openship.io/apps/new/minio", {
      headers: { cookie: "better-auth.session_token=test", "x-pathname-with-search": "//evil.test" },
    }));
    expect(response.headers.get("x-middleware-request-x-pathname-with-search")).toBe("/apps/new/minio");
  });

  it("retains the selected app if the cookie disappears at organization selection", () => {
    const destination = "/apps/new/convex";
    const response = proxy(new NextRequest(`https://app.openship.io/select-organization?${new URLSearchParams({ returnTo: destination })}`));
    expect(new URL(response.headers.get("location")!).searchParams.get("returnTo")).toBe(destination);
  });

  describe.each([
    ["/resources", "/backups"],
    ["/emails", "/apps"],
    ["/assistant", "/apps"],
    ["/billing", "/apps"],
    ["/referrals", "/apps"],
    ["/support", "/apps"],
    ["/actions", "/apps"],
    ["/jobs", "/apps"],
    ["/domains", "/apps"],
    ["/scale", "/apps"],
    ["/apps/new/mail", "/apps"],
    ["/deploy/mail", "/apps"],
    ["/cloud-billing", "/apps"],
    ["/r", "/apps"],
  ])("retired route %s", (prefix, target) => {
    const paths = [prefix, `${prefix}/nested?from=link`, `${prefix}/example.com`];

    it.each(paths)("redirects %s directly to the replacement with a session", (path) => {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
      const response = proxy(new NextRequest(`${origin}${path}`, session));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(`${origin}${target}`);
    });

    it.each(paths)("redirects %s to login without returnTo when signed out", (path) => {
      const response = proxy(new NextRequest(`${origin}${path}`));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(`${origin}/login`);
    });

    it("does not match a longer path segment", () => {
      const response = proxy(new NextRequest(`${origin}${prefix}-extra`, session));
      expect(response.headers.get("location")).toBeNull();
    });
  });

  it.each([
    "/billing/plans?newServer=1&plan=starter",
    "/support?new=1",
    "/billing/payment?organizationId=org_one&workspaceId=ws_one",
    "/billing/overview?organizationId=org_one&workspaceId=ws_one",
    "/billing/manage?organizationId=org_one",
    "/resources?product=email&organizationId=org_one&tab=payment",
    "/resources?product=email&serviceId=managed-mail-one&organizationId=org_one",
    "/cloud-billing/return?desktop=1",
  ])("drops the retired destination and query from %s through login", (path) => {
    const response = proxy(new NextRequest(`${origin}${path}`));
    expect(response.headers.get("location")).toBe(`${origin}/login`);
  });

  it.each([
    "/projects/p1/domains",
    "/projects/p1/deployments",
    "/apps/new/open-webui",
    "/apps/new/mailpit",
    "/library",
    "/library/migrate",
    "/backups",
    "/apps",
    "/monitoring",
    "/providers",
    "/servers",
    "/settings",
    "/audit",
  ])("keeps %s intact with a session", (path) => {
    const response = proxy(new NextRequest(`${origin}${path}`, session));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-request-x-pathname-with-search")).toBe(path);
  });

  it.each(["/library", "/library/migrate", "/library/migrate?from=railway", "/library/migrate?from=vercel", "/library/migrate?from=server"])(
    "retains the library entry %s through login", (destination) => {
      const response = proxy(new NextRequest(`https://app.openship.io${destination}`));
      const login = new URL(response.headers.get("location")!);
      expect(login.pathname).toBe("/login");
      expect(login.searchParams.get("returnTo")).toBe(destination);
    },
  );

  it.each([
    "/login",
    "/register",
    "/reset-password",
    "/authorize",
    "/mcp/authorize",
    "/connections/callback",
    "/onboarding",
    "/auth/callback/install?state=install-nonce",
    "/auth/callback/close?error=unable_to_link_account",
    "/auth/callback/github-app?installation_id=42&state=install-nonce",
  ])("lets the public page %s render without a dashboard cookie", (path) => {
    const response = proxy(new NextRequest(`https://app.openship.io${path}`));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-request-x-pathname-with-search")).toBe(path);
  });
});
