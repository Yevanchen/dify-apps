import { ENV_MASK } from "@repo/core";
import { Type } from "@sinclair/typebox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inProcessRequest } from "../../lib/in-process-request";
import type { McpToolDef } from "./mcp-tools";
import { dispatchTool } from "./mcp-dispatch";

vi.mock("../../lib/in-process-request", () => ({ inProcessRequest: vi.fn() }));
const request = vi.mocked(inProcessRequest);
const origin = { principalId: "pat:dispatch-test", clientIp: null, userAgent: null };
const tool: McpToolDef = {
  name: "test",
  description: "test",
  method: "POST",
  path: "/api/projects/:id/env",
  pathParams: ["id"],
  hasBody: true,
  inputSchema: Type.Object({ id: Type.String() }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  perm: {
    root: "project",
    leaf: "env",
    action: "write",
    wildcard: false,
    grantRoot: "project",
    projectCreate: false,
  },
};
const forbidden = {
  status: 403,
  ok: false,
  data: {
    error: "Plaintext secret reveal is forbidden over MCP.",
    code: "MCP_SECRET_REVEAL_FORBIDDEN",
  },
};

beforeEach(() => request.mockReset());

describe("MCP plaintext boundary", () => {
  it.each(["/api/projects/:id/env-reveal", "reveal-env", "/a/ReVeAl-EnV/b"])(
    "forbids %s before validation or forwarding",
    async (path) => {
      expect(await dispatchTool({ ...tool, path }, {}, "test", origin)).toEqual(forbidden);
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    { query: { reveal: "true" } },
    { query: { reveal: "1" } },
    { query: { flags: { includeSecrets: " TRUE " } } },
    { body: [{ settings: [{ unmasked: true }] }] },
    { body: { list: [{ reveal: 1 }] } },
    { body: { includeSecrets: "yes" } },
  ])("blocks nested reveal flags %j", async (args) => {
    expect(await dispatchTool(tool, args, "test", origin)).toEqual(forbidden);
    expect(request).not.toHaveBeenCalled();
  });

  it("allows false flags and redacts successful JSON without changing metadata", async () => {
    request.mockResolvedValueOnce(
      Response.json({
        tokenCount: 7,
        total: 2,
        log: "locked ghp_fakevalue",
        env: [
          { apiKey: "opaque", secret: ENV_MASK },
          { password: "plain", token: "***" },
        ],
      }),
    );
    const args = {
      id: "test",
      organizationId: "org",
      query: { reveal: "false", unmasked: "0" },
      body: { includeSecrets: false },
    };
    const result = await dispatchTool(tool, args, "test", origin);
    expect(result).toEqual({
      status: 200,
      ok: true,
      organizationId: "org",
      data: {
        tokenCount: 7,
        total: 2,
        log: "locked ***",
        env: [
          { apiKey: ENV_MASK, secret: ENV_MASK },
          { password: ENV_MASK, token: "***" },
        ],
      },
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it("redacts raw text and JSON on failed calls", async () => {
    request
      .mockResolvedValueOnce(new Response("failed: Bearer token-value", { status: 500 }))
      .mockResolvedValueOnce(
        Response.json({ clientSecret: "opaque", message: "enc1:abc+=" }, { status: 400 }),
      );
    expect(await dispatchTool(tool, { id: "p" }, "test", origin)).toEqual({
      ok: false,
      status: 500,
      data: "failed: Bearer ***",
    });
    expect(await dispatchTool(tool, { id: "p" }, "test", origin)).toEqual({
      ok: false,
      status: 400,
      data: { clientSecret: ENV_MASK, message: "***" },
    });
  });

  it("preserves readable deployment logs and protects mixed environment metadata", async () => {
    const message = "info production :1933 api_key 0 1 true false";
    request.mockResolvedValueOnce(Response.json({
      logs: [{ message: message + " *** ghp_example Bearer abc" }],
      env: {
        PORT: "1933", LOG_LEVEL: "info", AUTH_MODE: "api_key",
        API_KEY: "ov-secret-value-123456", SMOKE_SECRET: "smoke-fixture",
        CUSTOM: { value: "!", secret: true }, POOL: "vault://app/db#field",
      },
      environment: [{ key: "PORT", value: "1933" }, { key: "DATABASE_URL", value: "db" }],
    }));
    const logsTool = { ...tool, method: "GET", path: "/api/deployments/:id/logs", hasBody: false };
    const result = await dispatchTool(logsTool, { id: "d" }, "test", origin);
    expect(result.data).toEqual({
      logs: [{ message: message + " *** *** Bearer ***" }],
      env: {
        PORT: "1933", LOG_LEVEL: "info", AUTH_MODE: "api_key",
        API_KEY: ENV_MASK, SMOKE_SECRET: ENV_MASK, CUSTOM: ENV_MASK, POOL: ENV_MASK,
      },
      environment: [{ key: "PORT", value: "1933" }, { key: "DATABASE_URL", value: ENV_MASK }],
    });
  });
});
