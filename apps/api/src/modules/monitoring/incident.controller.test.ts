import { Hono } from "hono";
import { expect, it } from "vitest";
import { db, schema, seedOwner } from "../../../test/modules/jobs/_harness";
import { handleApiError } from "../../middleware/error-handler";
import { projectRoutes } from "../projects/project.routes";

const app = new Hono().onError(handleApiError).route("/api/projects", projectRoutes);

it("redacts secrets in open and resolved incident log excerpts without hiding ordinary diagnostics", async () => {
  const owner = await seedOwner();
  const organizationId = owner.orgId;
  const now = Date.now();
  const raw = [
    "PORT=3000 AUTH_MODE=api_key DISCOUNT_APPROVAL_LIMIT=10",
    "Authorization: Bearer live-bearer-secret",
    "token=opsh_pat_leakvalue",
    "POSTGRES_PASSWORD=plaintext",
    'FINANCE_API_TOKEN="secret123 value"',
    "postgres://admin:dbpass@db.internal/app",
    "-----BEGIN PRIVATE KEY-----",
    "sensitive-pem-body",
    "-----END PRIVATE KEY-----",
  ].join("\n");
  const expected = [
    "PORT=3000 AUTH_MODE=api_key DISCOUNT_APPROVAL_LIMIT=10",
    "Authorization: *** ***",
    "token=***",
    "POSTGRES_PASSWORD=***",
    "FINANCE_API_TOKEN=***",
    "postgres://***@db.internal/app",
    "***",
  ].join("\n");

  await db.insert(schema.projectGroup).values({ id: "app", organizationId, name: "app", slug: "app" });
  await db.insert(schema.project).values({ id: "app", organizationId, groupId: "app", name: "app", slug: "app" });
  await db.insert(schema.serviceIncident).values([
    {
      id: "inc-open",
      organizationId,
      projectId: "app",
      containerId: "c1",
      serviceKey: "__app__",
      kind: "crash_loop",
      status: "open",
      serviceName: "web",
      openedAt: new Date(now - 60_000),
      logExcerpt: raw,
    },
    {
      id: "inc-resolved",
      organizationId,
      projectId: "app",
      containerId: "c2",
      serviceKey: "__app__",
      kind: "down",
      status: "resolved",
      serviceName: "web",
      openedAt: new Date(now - 120_000),
      resolvedAt: new Date(now - 30_000),
      logExcerpt: raw,
    },
  ]);

  const res = await app.request("/api/projects/app/incidents", { headers: owner.auth });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    open: Array<{ logExcerpt: string | null }>;
    resolved: Array<{ logExcerpt: string | null }>;
  };
  expect(body.open[0].logExcerpt).toBe(expected);
  expect(body.resolved[0].logExcerpt).toBe(expected);
  expect(JSON.stringify(body)).not.toMatch(/live-bearer-secret|opsh_pat_leakvalue|plaintext|secret123|dbpass|sensitive-pem-body/);
});
