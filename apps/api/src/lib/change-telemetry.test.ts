import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internalClientHeader, internalSourceHeader, runWithCallSource } from "./call-source";
import { changeResult, changeTelemetry, type ChangeSubmittedEvent } from "./change-telemetry";
import type { RequestContext } from "./request-context";

afterEach(() => vi.restoreAllMocks());

describe("change outcomes", () => {
  it.each([
    [200, "accepted"],
    [201, "accepted"],
    [202, "accepted"],
    [204, "accepted"],
    [299, "accepted"],
    [401, "forbidden"],
    [403, "forbidden"],
    [409, "conflict"],
    [400, "validation_error"],
    [422, "validation_error"],
    [404, "not_found"],
    [500, "server_error"],
    [503, "server_error"],
    [599, "server_error"],
    [302, "other"],
    [429, "other"],
  ] as const)("classifies %i as %s", (status, result) => {
    expect(changeResult(status)).toBe(result);
  });
});

function fixture() {
  const events: ChangeSubmittedEvent[] = [];
  const app = new Hono();
  app.use("*", (c, next) => runWithCallSource(c, next));
  app.use(
    "/api/*",
    changeTelemetry((event) => {
      events.push(event);
    }),
  );
  return { app, events };
}

describe("app_change_submitted", () => {
  it.each([
    ["POST", "projects"],
    ["PUT", "deployments"],
    ["PATCH", "services"],
    ["DELETE", "backups"],
    ["POST", "tokens"],
    ["PUT", "files"],
    ["PATCH", "domains"],
    ["DELETE", "servers"],
  ])("emits once for %s /api/%s", async (method, resource) => {
    const { app, events } = fixture();
    const path = `/api/${resource}`;
    app.all(path, (c) => c.body(null, 204));
    const res = await app.request(path, { method });
    expect(res.status).toBe(204);
    expect(events).toEqual([
      {
        event: "app_change_submitted",
        method,
        routePattern: path,
        result: "accepted",
        source: "dashboard",
        durationMs: expect.any(Number),
      },
    ]);
    expect(events[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it.each([
    ["GET", "/api/projects"],
    ["HEAD", "/api/files"],
    ["OPTIONS", "/api/tokens"],
    ["POST", "/api/auth/login"],
    ["POST", "/api/mcp"],
    ["PATCH", "/api/projects-preview"],
    ["DELETE", "/api/tokensExtra/secret"],
    ["PUT", "/other/api/files"],
  ])("passes through %s %s without an event", async (method, path) => {
    const { app, events } = fixture();
    app.all("*", (c) => c.body(null, 204));
    expect((await app.request(path, { method })).status).toBe(204);
    expect(events).toEqual([]);
  });

  it("logs only the six safe fields for a nested write, without reading either body", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const app = new Hono();
    app.use("*", (c, next) => runWithCallSource(c, next));
    app.use("/api/*", changeTelemetry());
    const services = new Hono();
    services.put("/:serviceId/env", async (c) => {
      expect(c.req.raw.bodyUsed).toBe(false);
      expect(await c.req.json()).toEqual({ password: "private-body" });
      return c.json({ token: "opsh_pat_private_response" }, 422, { "X-Private": "private-header" });
    });
    app.route("/api/projects/:projectId/services", services);
    const res = await app.request(
      "/api/projects/private-project/services/private-service/env?token=private-query",
      {
        method: "PUT",
        headers: {
          authorization: "Bearer opsh_pat_private_auth",
          cookie: "session=private-cookie",
          "content-type": "application/json",
          "user-agent": "private-agent",
          "x-openship-call-source": "mcp.private-forgery",
          "x-api-key": "private-key",
        },
        body: JSON.stringify({ password: "private-body" }),
      },
    );
    expect(res.status).toBe(422);
    expect(res.bodyUsed).toBe(false);
    expect(res.headers.get("X-Private")).toBe("private-header");
    expect(await res.json()).toEqual({ token: "opsh_pat_private_response" });
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(String));
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({
      event: "app_change_submitted",
      method: "PUT",
      routePattern: "/api/projects/:id/services/:id/env",
      result: "validation_error",
      source: "api",
      durationMs: expect.any(Number),
    });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|opsh_pat_|Bearer|cookie|password/i);
  });

  it("attributes a blocked MCP request without exposing signed headers, the client or token ID", async () => {
    const { app, events } = fixture();
    app.use("/api/*", async (c) => c.json({ error: "private-reason" }, 403));
    app.delete("/api/tokens/mcp-clients/:clientId", (c) => c.body(null, 204));
    const res = await app.request("/api/tokens/mcp-clients/opsh_pat_private", {
      method: "DELETE",
      headers: { ...internalSourceHeader("mcp"), ...internalClientHeader("pat:private-id") },
    });
    expect(res.status).toBe(403);
    expect(events).toEqual([
      {
        event: "app_change_submitted",
        method: "DELETE",
        routePattern: "/api/tokens/mcp-clients/:id",
        result: "forbidden",
        source: "mcp",
        durationMs: expect.any(Number),
      },
    ]);
  });

  it("uses the authenticated OAuth source even when the initial bearer looked like a CLI call", async () => {
    const { app, events } = fixture();
    app.patch("/api/domains/:id", (c) => {
      c.set("ctx", { principalKind: "oauth", sessionKind: "bearer" } as RequestContext);
      return c.body(null, 409);
    });
    await app.request("/api/domains/private-domain", {
      method: "PATCH",
      headers: { authorization: "Bearer private-token", "user-agent": "openship-cli/test" },
    });
    expect(events).toMatchObject([
      { result: "conflict", source: "mcp", routePattern: "/api/domains/:id" },
    ]);
  });

  it("buckets unmatched paths without echoing paths, filenames or credentials", async () => {
    const { app, events } = fixture();
    const res = await app.request(
      "/api/files/private-bucket/private%2Fpath/opsh_pat_secret?signature=private",
      {
        method: "DELETE",
        headers: { "user-agent": "openship-cli/private" },
      },
    );
    expect(res.status).toBe(404);
    expect(events).toMatchObject([
      { result: "not_found", routePattern: "/api/files/*", source: "cli" },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/private|opsh_pat_|signature/);
  });

  it("records the final Hono error status once without echoing a thrown error", async () => {
    const { app, events } = fixture();
    app.onError((_err, c) => c.text("Unavailable", 503));
    app.post("/api/deployments/:deploymentId/retry", () => {
      throw new Error("private-provider-key");
    });
    const res = await app.request("/api/deployments/private-id/retry", { method: "POST" });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Unavailable");
    expect(events).toMatchObject([
      { result: "server_error", routePattern: "/api/deployments/:id/retry" },
    ]);
    expect(JSON.stringify(events)).not.toContain("private");
  });

  it("does not let a throwing or rejecting observer change the result or leak its error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const observe = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("private-sink-key");
      })
      .mockRejectedValueOnce(new Error("private-sink-key"));
    const app = new Hono().use("*", changeTelemetry(observe));
    app.post("/api/tokens", (c) => c.text("Created", 201));
    for (let i = 0; i < 2; i++) {
      const res = await app.request("/api/tokens", { method: "POST" });
      expect(res.status).toBe(201);
      expect(await res.text()).toBe("Created");
    }
    expect(observe).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalled();
  });
});
