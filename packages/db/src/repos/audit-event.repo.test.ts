import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../schema";
import { auditEvent, organization, user } from "../schema";
import { createAuditEventRepo } from "./audit-event.repo";

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

async function freshRepo() {
  const client = new PGlite("memory://");
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { client, db, repo: createAuditEventRepo(db) };
}

describe("audit-event.repo findLatestActorsByResources (PGlite)", () => {
  let ctx: Awaited<ReturnType<typeof freshRepo>>;

  beforeEach(async () => {
    ctx = await freshRepo();
    const now = Date.now();
    await ctx.db.insert(organization).values([
      { id: "org_1", name: "Org One", slug: "org-one" },
      { id: "org_2", name: "Org Two", slug: "org-two" },
    ]);
    await ctx.db.insert(user).values([
      {
        id: "u_alice",
        name: "Alice",
        email: "alice@example.com",
        emailVerified: true,
        image: "https://example.com/alice.png",
      },
      {
        id: "u_bob",
        name: "Bob",
        email: "bob@example.com",
        emailVerified: true,
        image: null,
      },
      {
        id: "u_blank",
        name: "   ",
        email: "blank@example.com",
        emailVerified: true,
        image: null,
      },
    ]);
    await ctx.db.insert(auditEvent).values([
      // Older event for p1 by Alice
      {
        id: "aud_1",
        organizationId: "org_1",
        actorUserId: "u_alice",
        eventType: "project.create",
        resourceType: "project",
        resourceId: "p1",
        createdAt: new Date(now - 60_000),
      },
      // Newer event for p1 by Bob
      {
        id: "aud_2",
        organizationId: "org_1",
        actorUserId: "u_bob",
        eventType: "project.updated",
        resourceType: "project",
        resourceId: "p1",
        createdAt: new Date(now - 30_000),
      },
      // Tie-break on same timestamp for p2: aud_4 > aud_3
      {
        id: "aud_3",
        organizationId: "org_1",
        actorUserId: "u_bob",
        eventType: "project.create",
        resourceType: "project",
        resourceId: "p2",
        createdAt: new Date(now - 20_000),
      },
      {
        id: "aud_4",
        organizationId: "org_1",
        actorUserId: "u_alice",
        eventType: "project.updated",
        resourceType: "project",
        resourceId: "p2",
        createdAt: new Date(now - 20_000),
      },
      // Newest event for p2 is system/webhook (actorUserId: null) — must be ignored
      {
        id: "aud_5",
        organizationId: "org_1",
        actorUserId: null,
        eventType: "project.updated",
        resourceType: "project",
        resourceId: "p2",
        createdAt: new Date(now - 5_000),
      },
      // Blank name falls back to email for p3
      {
        id: "aud_6",
        organizationId: "org_1",
        actorUserId: "u_blank",
        eventType: "project.create",
        resourceType: "project",
        resourceId: "p3",
        createdAt: new Date(now - 10_000),
      },
      // Different org — must not leak into org_1
      {
        id: "aud_7",
        organizationId: "org_2",
        actorUserId: "u_alice",
        eventType: "project.updated",
        resourceType: "project",
        resourceId: "p1",
        createdAt: new Date(now - 1_000),
      },
      // Different resourceType — must not match "project"
      {
        id: "aud_8",
        organizationId: "org_1",
        actorUserId: "u_alice",
        eventType: "deployment.created",
        resourceType: "deployment",
        resourceId: "p3",
        createdAt: new Date(now - 1_000),
      },
      // Only system event for p4 — omitted from result map
      {
        id: "aud_9",
        organizationId: "org_1",
        actorUserId: null,
        eventType: "project.updated",
        resourceType: "project",
        resourceId: "p4",
        createdAt: new Date(now - 1_000),
      },
    ]);
  }, 30_000);

  afterEach(async () => {
    await ctx?.client.close();
  });

  it("returns an empty map for empty resourceIds", async () => {
    const out = await ctx.repo.findLatestActorsByResources("org_1", "project", []);
    expect(out.size).toBe(0);
  });

  it("picks newest human actor per resource, ignoring null actors, other orgs, and other types", async () => {
    const out = await ctx.repo.findLatestActorsByResources("org_1", "project", [
      "p1",
      "p2",
      "p3",
      "p4",
    ]);

    expect(out.get("p1")).toEqual({ id: "u_bob", name: "Bob", image: null });
    expect(out.get("p2")).toEqual({
      id: "u_alice",
      name: "Alice",
      image: "https://example.com/alice.png",
    });
    expect(out.get("p3")).toEqual({
      id: "u_blank",
      name: "blank@example.com",
      image: null,
    });
    expect(out.has("p4")).toBe(false);
  });

  it("isolates lookups by resourceType", async () => {
    const out = await ctx.repo.findLatestActorsByResources("org_1", "deployment", ["p3"]);
    expect(out.get("p3")).toEqual({
      id: "u_alice",
      name: "Alice",
      image: "https://example.com/alice.png",
    });
  });
});
