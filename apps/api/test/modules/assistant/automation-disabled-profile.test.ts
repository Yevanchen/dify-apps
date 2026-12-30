import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const fixture = vi.hoisted(() => {
  process.env.DEPLOY_MODE = "desktop";
  process.env.OPENSHIP_AUTH_MODE = "local";
  process.env.OPENSHIP_LOCAL_DASHBOARD_URL = "http://localhost:3001";
  process.env.OPENSHIP_RATE_LIMIT_STORE = "memory";
  process.env.BETTER_AUTH_SECRET = "automation-disabled-profile-secret-0123456789";
  return { forward: vi.fn() };
});
vi.mock("../../../src/app", () => ({ app: { fetch: fixture.forward } }));

import { db, eq, repos, schema } from "@repo/db";
import { seedDeployment, seedOrg, seedProject } from "../../helpers/seed";
import { env } from "@repo/platform/engine/config/env";
import { auth } from "@repo/platform/engine/lib/auth";
import { systemJobAvailability } from "@repo/platform/engine/modules/jobs/job.service";
import { captureAssistantAutomationEvent } from "@repo/platform/engine/modules/assistant/automation-events";
import type { AssistantAutomationConfig } from "@repo/contracts";
import { assistantRoutes } from "../../../src/modules/assistant/assistant.routes";
import { authRoutes } from "../../../src/modules/auth/auth.routes";
import { tokenRoutes } from "../../../src/modules/tokens/token.routes";
import { bootstrapMcpSession } from "../../../src/middleware/mcp-session";
import { clientIpMiddleware } from "../../../src/middleware/client-ip";
import { handleApiError } from "../../../src/middleware/error-handler";
import { shutdownRateLimit } from "../../../src/lib/rate-limit";

const origin = "http://localhost:4000";
const app = new Hono()
  .onError(handleApiError)
  .use("*", clientIpMiddleware)
  .use("/api/auth/mcp/authorize", bootstrapMcpSession)
  .use("/api/auth/oauth2/authorize", bootstrapMcpSession)
  .route("/api/auth", authRoutes)
  .route("/api/tokens", tokenRoutes)
  .route("/api/assistant", assistantRoutes);

beforeAll(() => {
  fixture.forward.mockImplementation((request) => app.fetch(request));
});
afterAll(async () => {
  await shutdownRateLimit();
});

async function actor() {
  const owner = await seedOrg();
  const token = randomUUID();
  await db.insert(schema.session).values({
    id: randomUUID(),
    token,
    userId: owner.userId,
    activeOrganizationId: owner.organizationId,
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const signature = createHmac("sha256", env.BETTER_AUTH_SECRET).update(token).digest("base64");
  const cookie = `${(await auth.$context).authCookies.sessionToken.name}=${encodeURIComponent(`${token}.${signature}`)}`;
  return { ...owner, cookie };
}
type Actor = Awaited<ReturnType<typeof actor>>;

async function request(owner: Actor, method: string, path: string, body?: unknown) {
  const url = path.startsWith("http") ? path : `${origin}/api/assistant${path}`;
  return app.request(url, {
    method,
    headers: {
      cookie: owner.cookie,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function connect(owner: Actor) {
  const startRes = await request(owner, "POST", "/enable", {});
  expect(startRes.status, await startRes.clone().text()).toBe(200);
  const { clientId, consentCode } = (await startRes.json()).data;
  const authRes = await request(owner, "POST", `${origin}/api/tokens/mcp-authorize`, {
    clientId,
    organizationId: owner.organizationId,
    fullAccess: true,
    readOnly: false,
    grants: [],
  });
  expect(authRes.status, await authRes.clone().text()).toBe(200);
  const grantRes = await request(owner, "POST", `${origin}/api/auth/oauth2/consent`, {
    accept: true,
    oauth_query: consentCode,
  });
  expect(grantRes.status, await grantRes.clone().text()).toBe(200);
  const callback = (await grantRes.json()).url;
  const doneRes = await app.request(callback, {
    method: "GET",
    headers: { cookie: owner.cookie, accept: "application/json" },
  });
  expect(doneRes.status, await doneRes.clone().text()).toBe(200);
}

describe("assistant automations under disabled Dify profile", () => {
  it("marks the scheduler job unavailable and rejects enabling, activating, resuming, and event capture", async () => {
    expect(systemJobAvailability("assistant:automations")).toBe("unavailable");

    const owner = await actor();
    await connect(owner);
    const project = await seedProject(owner.organizationId, { name: "Disabled automation app" });
    const baseConfig: AssistantAutomationConfig = {
      name: "Investigate failed deploy",
      projectId: project.id,
      trigger: "deployment.failed",
      provider: "codex",
      model: "",
      mode: "report",
      action: "none",
      instructions: "",
      channelIds: [],
      cooldownMinutes: 30,
      dailyLimit: 5,
      enabled: false,
      automaticConsent: false,
    };

    const enabledCreate = await request(owner, "POST", "/automations", {
      ...baseConfig,
      enabled: true,
    });
    expect(enabledCreate.status).toBe(409);

    const savedRes = await request(owner, "POST", "/automations", baseConfig);
    expect(savedRes.status, await savedRes.clone().text()).toBe(200);
    const saved = (await savedRes.json()).data;

    const enabledUpdate = await request(owner, "PUT", `/automations/${saved.id}`, {
      ...baseConfig,
      enabled: true,
    });
    expect(enabledUpdate.status).toBe(409);

    const activateRes = await request(owner, "POST", "/automation-activation", {
      automations: [{ id: saved.id, revision: saved.revision }],
      automaticConsent: false,
    });
    expect(activateRes.status).toBe(409);

    const resumeRes = await request(owner, "PATCH", "/automation-settings", { paused: false });
    expect(resumeRes.status).toBe(409);

    const deployment = await seedDeployment(project, {
      status: "failed",
      createdAt: new Date(Date.now() + 10),
    });
    const pendingRun = (await repos.assistantAutomations.enqueue({
      id: randomUUID(),
      automationId: saved.id,
      userId: owner.userId,
      organizationId: owner.organizationId,
      projectId: project.id,
      revision: saved.revision,
      eventKey: `deployment:${deployment.id}`,
      definition: { name: saved.name, mode: "approve", action: "redeploy" },
      deploymentId: deployment.id,
      state: "approval",
      message: "Waiting for approval",
    }))!;
    const approveRes = await request(owner, "POST", `/automation-runs/${pendingRun.id}/decision`, {
      decision: "approve",
    });
    expect(approveRes.status).toBe(409);
    expect((await repos.assistantAutomations.run(owner, pendingRun.id))?.state).toBe("approval");

    const cancelRes = await request(owner, "POST", `/automation-runs/${pendingRun.id}/decision`, {
      decision: "cancel",
    });
    expect(cancelRes.status, await cancelRes.clone().text()).toBe(200);
    expect((await repos.assistantAutomations.run(owner, pendingRun.id))?.state).toBe("cancelled");

    await db
      .update(schema.assistantAutomation)
      .set({ enabled: true })
      .where(eq(schema.assistantAutomation.id, saved.id));
    const deployment2 = await seedDeployment(project, {
      status: "failed",
      createdAt: new Date(Date.now() + 20),
    });
    await captureAssistantAutomationEvent({
      organizationId: owner.organizationId,
      eventType: "deployment.failed",
      resourceType: "deployment",
      resourceId: deployment2.id,
    });
    expect(await repos.assistantAutomations.runs(owner)).toHaveLength(1);
  });
});
