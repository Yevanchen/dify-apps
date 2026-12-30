import { Hono } from "hono";
import { expect, it } from "vitest";
import { db, schema, repos, seedOwner } from "../../../test/modules/jobs/_harness";
import { handleApiError } from "../../middleware/error-handler";
import { projectRoutes } from "./project.routes";

const app = new Hono().onError(handleApiError).route("/api/projects", projectRoutes);

it("limits receipts to owned deployment and project rows and correlates an active incident without values", async () => {
  const owner = await seedOwner();
  const organizationId = owner.orgId;
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000);
  const [client] = await repos.personalAccessToken.listByUser(owner.userId);
  for (const id of ["app", "other"]) {
    await db.insert(schema.projectGroup).values({ id, organizationId, name: id, slug: id });
    await db.insert(schema.project).values({
      id, organizationId, groupId: id, name: id, slug: id, activeDeploymentId: id + "-live",
    });
    await db.insert(schema.deployment).values({
      id: id + "-live", organizationId, projectId: id, status: "ready", branch: "main",
      containerId: "running", createdAt: ago(10),
    });
  }
  await db.insert(schema.deployment).values({
    id: "previous", organizationId, projectId: "app", status: "ready", branch: "main", createdAt: ago(200),
  });
  await db.insert(schema.envVar).values(["production", "preview"].map(environment => ({
    id: environment, projectId: "app", key: "HIDDEN_NAME", value: "HIDDEN_VALUE", environment, updatedAt: ago(4),
  })));
  await db.insert(schema.serviceIncident).values({
    id: "incident", organizationId, projectId: "app", containerId: "running", serviceKey: "__app__",
    kind: "down", serviceName: "app", openedAt: ago(0), logExcerpt: "HIDDEN_LOG",
  });
  const row = { organizationId, eventType: "deployment:promote", resourceType: "deployment",
    source: "mcp", sourceClientId: "pat:" + client.id };
  await db.insert(schema.auditEvent).values([
    { ...row, id: "promoted", resourceId: "app-live", createdAt: ago(10) },
    { ...row, id: "promoted-done", eventType: "deployment.succeeded", resourceId: "app-live",
      source: "system", sourceClientId: null, createdAt: ago(9) },
    { ...row, id: "merged", resourceId: "app", resourceType: "project", eventType: "project.updated",
      after: { action: "envVars.merge", value: "HIDDEN_AFTER" }, createdAt: ago(4) },
    { ...row, id: "merged-done", eventType: "deployment.failed", resourceId: "app-live",
      source: "system", sourceClientId: null, createdAt: ago(2) },
    { ...row, id: "unrelated", resourceId: "other-live", after: { project_id: "app" }, createdAt: ago(1) },
  ]);

  const path = "/api/projects/app/runtime-insights";
  const response = await app.request(path, { headers: owner.auth });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ data: {
    pendingRestart: true, pendingCount: 1, activeDeploymentId: "app-live",
    recentChanges: [
      { summary: "environment", source: "mcp", sourceClientName: "e2e" },
      { summary: "promote", sourceClientId: row.sourceClientId, deploymentId: "app-live" },
    ],
    recentChangeCorrelation: {
      summary: "environment", minutesBefore: 4, source: "mcp", sourceClientName: "e2e",
      previousDeploymentId: "previous", rollbackEligible: true,
    },
  } });
  expect(JSON.stringify(body)).not.toMatch(/HIDDEN|unrelated|other-live/);
  expect((await app.request(path, { headers: (await seedOwner()).auth })).status).toBe(404);
});
