import { repos, seedOwner } from "../../../test/modules/jobs/_harness";
import { Hono } from "hono";
import { expect, it } from "vitest";
import { encrypt } from "@repo/platform/engine/lib/encryption";
import { mintPatToken } from "@repo/platform/engine/lib/pat";
import { seedProject, seedService } from "../../../test/helpers/seed";
import { handleApiError } from "../../middleware/error-handler";
import { serviceRoutes } from "./service.routes";

const app = new Hono().onError(handleApiError).route("/api/projects/:id/services", serviceRoutes);
const read = (projectId: string, serviceId: string, headers: Record<string, string>) =>
  app.request(`/api/projects/${projectId}/services/${serviceId}/references`, { headers });

it("checks encrypted overrides and Compose values, returning only sibling names, IDs and key names", async () => {
  const owner = await seedOwner();
  const project = await seedProject(owner.orgId);
  const db = await seedService(project.id, { name: "db" });
  const web = await seedService(project.id, {
    name: "web",
    environment: { CACHE: "redis://user:inline-secret@db", OTHER: "secret" },
  });
  const worker = await seedService(project.id, { name: "worker", dependsOn: ["db"] });
  await repos.project.bulkSetEnvVars(
    project.id,
    "production",
    [
      {
        key: "DATABASE_URL",
        value: encrypt("postgres://user:saved-secret@db:5432/app"),
        isSecret: true,
      },
      { key: "BUILD_HOST", value: encrypt("db"), phase: "build" },
      {
        key: "EXTERNAL",
        value: encrypt("db"),
        isSecret: true,
        externalSecret: { connectionId: "unavailable", path: "vault", field: "address" },
      },
    ],
    web.id,
  );
  const response = await read(project.id, db.id, owner.auth);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({
    success: true,
    references: [
      {
        referencingServiceId: web.id,
        referencingServiceName: "web",
        via: ["env_key"],
        envKeys: ["CACHE", "DATABASE_URL"],
      },
      {
        referencingServiceId: worker.id,
        referencingServiceName: "worker",
        via: ["depends_on"],
        envKeys: [],
      },
    ],
  });
  expect(await (await read(project.id, worker.id, owner.auth)).json()).toEqual({
    success: true,
    references: [],
  });
});

it("requires a grant on the exact project and refuses target IDs from other projects", async () => {
  const owner = await seedOwner();
  const project = await seedProject(owner.orgId);
  const other = await seedProject(owner.orgId);
  const db = await seedService(project.id, { name: "db" });
  const elsewhere = await seedService(other.id, { name: "db" });
  const token = mintPatToken();
  const pat = await repos.personalAccessToken.create({
    userId: owner.userId,
    organizationId: owner.orgId,
    name: "Project reader",
    tokenPrefix: token.tokenPrefix,
    tokenHash: token.tokenHash,
    scoped: true,
    readOnly: true,
    expiresAt: null,
  });
  await repos.patGrant.createMany(pat.id, [
    { resourceType: "project", resourceId: project.id, permissions: ["read"] },
  ]);
  const headers = { Authorization: `Bearer ${token.token}` };
  expect((await read(project.id, db.id, headers)).status).toBe(200);
  expect((await read(other.id, elsewhere.id, headers)).status).toBe(404);
  expect((await read(project.id, elsewhere.id, owner.auth)).status).toBe(404);
  expect((await read(project.id, db.id, (await seedOwner()).auth)).status).toBe(404);
});
