import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import type { ChatAppsStatus, ChatAppSetup } from "@repo/contracts";
const forwarding = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../../src/app", () => ({ app: forwarding }));
import { seedOwner, repos, type SeededOwner } from "../jobs/_harness";
import { mintPatToken } from "@repo/platform/engine/lib/pat";
import { chatAppRoutes } from "../../../src/modules/chat-apps/chat-apps.routes";
import { mcpRoutes } from "../../../src/modules/mcp/mcp.routes";
import { handleApiError } from "../../../src/middleware/error-handler";
import { clientIpMiddleware } from "../../../src/middleware/client-ip";
import { shutdownRateLimit } from "../../../src/lib/rate-limit";
import { mcpTestClient } from "../../helpers/mcp-client";
import { resetMcpToolCache } from "../../../src/modules/mcp/mcp-tools";
const app = new Hono()
  .onError(handleApiError)
  .use("*", clientIpMiddleware)
  .route("/api/chat-apps", chatAppRoutes)
  .route("/api/mcp", mcpRoutes);
beforeAll(() => {
  vi.stubEnv("OPENSHIP_RATE_LIMIT_STORE", "memory");
  forwarding.fetch.mockImplementation((request: Request) => app.fetch(request));
  resetMcpToolCache();
});
afterAll(async () => {
  await shutdownRateLimit();
  vi.unstubAllEnvs();
});
async function scoped(owner: SeededOwner, settings: boolean) {
  const token = mintPatToken();
  const row = await repos.personalAccessToken.create({
    userId: owner.userId,
    organizationId: owner.orgId,
    name: "Chat app discovery",
    tokenPrefix: token.tokenPrefix,
    tokenHash: token.tokenHash,
    readOnly: true,
    scoped: true,
    expiresAt: null,
  });
  if (settings)
    await repos.patGrant.createMany(row.id, [
      { resourceType: "settings", resourceId: "*", permissions: ["read"] },
    ]);
  return {
    token: token.token,
    agent: mcpTestClient({
      request: (path, init) => app.request(path, init),
      token: token.token,
      organizationId: owner.orgId,
    }),
  };
}
async function connection(owner: SeededOwner, name: string) {
  return repos.chatApps.create({
    id: randomUUID(),
    userId: owner.userId,
    organizationId: owner.orgId,
    name,
    provider: "slack",
    purpose: "commands",
    transport: "outbound",
    origin: "http://localhost:4000",
    enabled: false,
    nativeId: "fixture",
  });
}
it.each([true, false])(
  "never lists or dispatches chat apps with settings access=%s",
  async (settings) => {
    const owner = await seedOwner();
    const { agent, token } = await scoped(owner, settings);
    const list = await agent.rpc<{ tools: { name: string }[] }>("tools/list");
    const names = list.tools.map((t) => t.name);
    expect(names).toContain("get_mcp_guide");
    forwarding.fetch.mockClear();
    for (const name of ["get_chat_apps", "get_chat_apps_setup"]) {
      expect(names).not.toContain(name);
      const args =
        name === "get_chat_apps" ? {} : { query: { provider: "slack", purpose: "commands" } };
      // The test client's result helper expects success at the JSON-RPC layer.
      // Check the raw envelope for the unknown-tool error before dispatch.
      const response = await app.request("/api/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: { organizationId: owner.orgId, ...args } },
        }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        error: { code: -32602, message: `Unknown tool: ${name}` },
      });
    }
    expect(forwarding.fetch).not.toHaveBeenCalled();
  },
);
it("retains tenant-scoped HTTP discovery without exposing credentials", async () => {
  const owner = await seedOwner(),
    stranger = await seedOwner();
  const ours = await connection(owner, "Own Slack"),
    theirs = await connection(stranger, "Other private Slack");
  const { token } = await scoped(owner, true);
  const headers = { authorization: `Bearer ${token}` };
  const response = await app.request("/api/chat-apps", { headers });
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as { data: ChatAppsStatus };
  expect(data.organizationId).toBe(owner.orgId);
  expect(data.connections.map((c) => c.id)).toEqual([ours.id]);
  expect(JSON.stringify(data)).not.toContain(theirs.name);
  expect(data.connections[0]).not.toHaveProperty("credentials");
  const crossOrg = await app.request("/api/chat-apps", {
    headers: { ...headers, "x-organization-id": stranger.orgId, "x-openship-scope": "fixed" },
  });
  expect(crossOrg.status).toBe(403);
  expect(await crossOrg.json()).toMatchObject({ code: "TOKEN_ORG_SCOPE" });
  for (const [method, path, body] of [
    ["GET", `${ours.id}/configuration`, undefined],
    ["PATCH", ours.id, { enabled: true, revision: ours.revision }],
    ["POST", "pairing", { challenge: "a".repeat(32) }],
  ] as const) {
    const result = await app.request(`/api/chat-apps/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(result.status).toBe(403);
  }
  expect((await repos.chatApps.get(ours.id))?.enabled).toBe(false);
});
it("retains the HTTP setup form without creating a bot and rejects invalid setup modes", async () => {
  const owner = await seedOwner(),
    { token } = await scoped(owner, true);
  const response = await app.request("/api/chat-apps/setup?provider=slack&purpose=commands", {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as { data: ChatAppSetup };
  expect(data).toMatchObject({
    kind: "chat-app-setup",
    organizationId: owner.orgId,
    provider: "slack",
    purpose: "commands",
    transport: "outbound",
    created: false,
  });
  expect(data.fields.map((f) => f.key)).toEqual(["workspaceId", "botToken", "appToken"]);
  expect(data.setupPath).toBe(
    `/settings?tab=chat-apps&connect=slack&purpose=commands&transport=outbound&organizationId=${owner.orgId}`,
  );
  expect(await repos.chatApps.list(owner.orgId)).toEqual([]);
  for (const query of [
    "",
    "provider=unknown",
    "provider=slack&botToken=must-not-be-accepted",
    "provider=teams&transport=outbound",
  ])
    expect(
      (
        await app.request(`/api/chat-apps/setup?${query}`, {
          headers: { authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(400);
});
it("keeps deployment guides discoverable with zero grants", async () => {
  const owner = await seedOwner(),
    { agent } = await scoped(owner, false);
  const guide = await agent.call("get_mcp_guide", { query: { name: "deploy-from-git" } });
  expect(guide).toMatchObject({ data: { name: "deploy-from-git" } });
  expect((await agent.result("get_mcp_guide", { query: { name: "not-a-guide" } })).isError).toBe(
    true,
  );
});
