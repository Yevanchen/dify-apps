import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { db, repos, schema, seedOwner, type SeededOwner } from "../jobs/_harness";
import { seedDeployment, seedProject } from "../../helpers/seed";
import { handleApiError } from "../../../src/middleware/error-handler";
import { projectRoutes } from "../../../src/modules/projects/project.routes";

const app = new Hono().onError(handleApiError).route("/api/projects", projectRoutes);

async function addMembership(actor: SeededOwner, orgId: string, role: "member" | "restricted") {
  await db.insert(schema.member).values({
    id: `member_${actor.userId}_${orgId}`, userId: actor.userId, organizationId: orgId, role,
  });
}

describe("project home through the authenticated project routes", () => {
  it("resolves owner from latest human project audit event, falls back to deployment actor, or returns null", async () => {
    const team = await seedOwner();
    const withProjectActor = await seedProject(team.orgId, { name: "Project Actor" });
    const withDeployFallback = await seedProject(team.orgId, { name: "Deploy Actor" });
    const withoutActor = await seedProject(team.orgId, { name: "No Actor" });
    const deploy = await seedDeployment(withDeployFallback);

    const aliceId = `u_alice_${team.orgId}`;
    const bobId = `u_bob_${team.orgId}`;
    await db.insert(schema.user).values([
      {
        id: aliceId,
        name: "Alice Owner",
        email: `${aliceId}@example.test`,
        emailVerified: true,
        image: "https://example.test/alice.png",
      },
      {
        id: bobId,
        name: "Bob Deployer",
        email: `${bobId}@example.test`,
        emailVerified: true,
        image: null,
      },
    ]);

    const now = Date.now();
    await db.insert(schema.auditEvent).values([
      {
        id: `aud_p_alice_${team.orgId}`,
        organizationId: team.orgId,
        actorUserId: aliceId,
        eventType: "project.create",
        resourceType: "project",
        resourceId: withProjectActor.id,
        createdAt: new Date(now - 10_000),
      },
      {
        id: `aud_p_sys_${team.orgId}`,
        organizationId: team.orgId,
        actorUserId: null,
        eventType: "project.updated",
        resourceType: "project",
        resourceId: withProjectActor.id,
        createdAt: new Date(now - 1_000),
      },
      {
        id: `aud_d_bob_${team.orgId}`,
        organizationId: team.orgId,
        actorUserId: bobId,
        eventType: "deployment.created",
        resourceType: "deployment",
        resourceId: deploy.id,
        createdAt: new Date(now - 5_000),
      },
    ]);

    const response = await app.request("/api/projects/home", {
      headers: { ...team.auth, "X-Organization-Id": team.orgId },
    });
    expect(response.status).toBe(200);
    const overview = await response.json();
    const byId = new Map(
      overview.projects.map((p: { id: string; owner?: unknown }) => [p.id, p.owner]),
    );
    expect(byId.get(withProjectActor.id)).toEqual({
      id: aliceId,
      name: "Alice Owner",
      image: "https://example.test/alice.png",
    });
    expect(byId.get(withDeployFallback.id)).toEqual({
      id: bobId,
      name: "Bob Deployer",
      image: null,
    });
    expect(byId.get(withoutActor.id)).toBeNull();
  });
  it("shows only individually granted projects and counts in the selected organization", async () => {
    const actor = await seedOwner({ bound: false });
    const team = await seedOwner();
    await addMembership(actor, team.orgId, "restricted");
    const visible = await seedProject(team.orgId);
    const hidden = await seedProject(team.orgId);
    const headers = { ...actor.auth, "X-Organization-Id": team.orgId };
    const home = () => app.request("/api/projects/home", { headers });

    expect((await home()).status).toBe(404);
    await repos.resourceGrant.upsert({
      organizationId: team.orgId, userId: actor.userId, resourceType: "project",
      resourceId: visible.id, permissions: ["write"], grantedByUserId: team.userId,
    });

    const response = await home();
    expect(response.status).toBe(200);
    const overview = await response.json();
    expect(overview.projects.map((project: { id: string }) => project.id)).toEqual([visible.id]);
    expect(overview.numbers.total_projects).toBe(1);
    expect(overview.otherOrgs).toEqual([]);

    const list = await app.request("/api/projects", { headers });
    expect(list.status).toBe(200);
    const page = await list.json();
    expect(page.data.map((project: { id: string }) => project.id)).toEqual([visible.id]);
    expect(page.total).toBe(1);
    expect((await app.request(`/api/projects/${hidden.id}`, { headers })).status).toBe(404);
  });

  it("keeps accessible workspace hints when another membership cannot list projects", async () => {
    const actor = await seedOwner({ bound: false });
    const allowed = await seedOwner();
    const denied = await seedOwner();
    await addMembership(actor, denied.orgId, "restricted");
    await addMembership(actor, allowed.orgId, "member");
    await seedProject(allowed.orgId);
    await seedProject(denied.orgId);
    const response = await app.request("/api/projects/home", {
      headers: { ...actor.auth, "X-Organization-Id": actor.orgId },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).otherOrgs).toEqual([
      { organizationId: allowed.orgId, name: "Test Org", projectCount: 1 },
    ]);
  });
});
