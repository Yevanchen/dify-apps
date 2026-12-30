import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createEncryption } from "@repo/db/encryption";
import {
  createDatabase,
  createRepositories,
  schema,
  type DatabaseConnection,
  type Repositories,
} from "@repo/db/factory";
import { buildBackgroundContext } from "../../lib/background-context";
import { securityOverview } from "./security-overview";
import { serverSecurityOverview } from "./host-security";

let connection: DatabaseConnection;
let repositories: Repositories;
vi.mock("@repo/db", () => ({
  get repos() {
    return repositories;
  },
}));
vi.mock("../../config/env", () => ({ env: { DEPLOY_MODE: "docker" } }));
vi.mock("../../lib/authorization", () => ({
  authorization: {
    checkPermissionOnResource: (_ctx: unknown, { resourceId }: { resourceId: string }) =>
      resourceId !== "hidden",
  },
}));
vi.mock("./host-security", () => ({ serverSecurityOverview: vi.fn(async () => []) }));
vi.mock("./security-inventory", () => ({ securityProbeKey: () => "" }));
vi.mock("./security-refresh-availability", () => ({
  annotateSecurityRefreshAvailability: vi.fn(),
}));
vi.mock("./advisory-feed", () => ({ getAdvisoryFeed: vi.fn() }));

const ctx = buildBackgroundContext({ organizationId: "org", userId: "reader", role: "restricted" });
const feed = {
  release: { latest: null, manifest: null },
  security: null,
  stale: false,
  checkedAt: null,
  nextCheckAt: null,
  error: null,
};
const encryption = createEncryption(crypto.randomUUID());
const now = Date.parse("2026-12-01T12:00:00.000Z");
const day = 86_400_000;

function domain(id: string, changes: Partial<typeof schema.domain.$inferInsert> = {}) {
  return {
    id,
    hostname: `${id}.test`,
    projectId: "prod",
    verified: true,
    status: "active",
    sslStatus: "active",
    verificationToken: "private-verification-token",
    ...changes,
  };
}

function policy(
  id: string,
  mode: string,
  changes: Partial<typeof schema.routeProtection.$inferInsert> = {},
) {
  const secret = encryption.encrypt(
    JSON.stringify({
      mode,
      authUrl: "https://private-auth.test",
      signingKey: "private-key",
      verifier: "private-hash",
    }),
  );
  return {
    id,
    projectId: "prod",
    hostname: `${id}.test`,
    revision: "r2",
    appliedRevision: "r2",
    secret,
    ...changes,
  };
}

beforeAll(async () => {
  connection = await createDatabase({ driver: "pglite", dataDir: "memory://" });
  repositories = createRepositories(connection.db, encryption);
  await connection.db.insert(schema.organization).values({ id: "org", name: "Workspace" });
  await connection.db.insert(schema.projectGroup).values({
    id: "group",
    organizationId: "org",
    name: "Shop",
    slug: "shop",
  });
  await connection.db.insert(schema.project).values(
    ["prod", "preview", "hidden", "control", "deleting", "deleted"].map((id) => ({
      id,
      name: `Shop ${id}`,
      groupId: "group",
      organizationId: "org",
      slug: id,
      environmentSlug: id,
      environmentType: id === "preview" ? "preview" : "production",
      appTemplateId: id === "control" ? "openship" : null,
      deletionInProgress: id === "deleting",
      deletedAt: id === "deleted" ? new Date() : null,
    })),
  );
}, 30_000);

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await connection.db.delete(schema.domain);
  await connection.db.delete(schema.routeProtection);
  await repositories.securityAdvisory.setChecksEnabled("org", true);
});
afterAll(async () => {
  await connection?.close();
});

describe("domain exposure", () => {
  it("reads only the protection mode and distinguishes intent from applied revisions", async () => {
    const policies = [
      policy("sso", "forward_auth"),
      policy("page", "page", { appliedRevision: "r1" }),
      policy("basic", "basic"),
      policy("disabled", "basic", { enabled: false }),
      policy("missing", "page", { secret: null }),
      policy("invalid", "page", { secret: encryption.encrypt("private-invalid-json") }),
      policy("unreadable", "page", { secret: "not-ciphertext" }),
      policy("unknown", "unsupported"),
    ];
    await connection.db.insert(schema.routeProtection).values(policies);
    await connection.db.insert(schema.domain).values(policies.map(({ id }) => domain(id)));
    const grouped = await repositories.routeProtection.listByProjects(["prod"]);
    expect(await repositories.routeProtection.listByProjects([])).toEqual(new Map());
    expect(grouped.get("prod")).toContainEqual({
      projectId: "prod",
      hostname: "sso.test",
      enabled: true,
      revision: "r2",
      appliedRevision: "r2",
      hasSecret: true,
      mode: "forward_auth",
    });
    const { exposure } = await securityOverview(ctx, feed);
    expect(exposure).toMatchObject({ protectedCount: 6, publicProductionCount: 2 });
    expect(exposure!.domains.map((d) => [d.domainId, d.protection, d.protectionStatus])).toEqual([
      ["disabled", "public", "none"],
      ["missing", "public", "pending"],
      ["basic", "password", "applied"],
      ["invalid", "password", "pending"],
      ["page", "password", "pending"],
      ["sso", "forward_auth", "applied"],
      ["unknown", "password", "pending"],
      ["unreadable", "password", "pending"],
    ]);
    expect(JSON.stringify([grouped.get("prod"), exposure])).not.toMatch(
      /"secret"|authUrl|verifier|signingKey|private-|not-ciphertext|verificationToken/,
    );
    expect(JSON.stringify(exposure)).not.toMatch(/revision|hasSecret/i);
  });

  it("orders by risk then hostname, counting expired dates and the inclusive 30-day boundary", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    await connection.db
      .insert(schema.domain)
      .values([
        domain("a-protected"),
        domain("b-redirect", { redirectTo: "a-protected.test" }),
        domain("c-public"),
        domain("d-soon", { sslExpiresAt: new Date(now + 30 * day), manualSsl: true }),
        domain("z-expired", { sslStatus: "expired", sslExpiresAt: new Date(now - day) }),
        domain("y-error", { sslStatus: "error", projectId: "preview" }),
        domain("x-none", { sslStatus: "none", projectId: "preview" }),
        domain("external", { externalIngress: true, sslStatus: "error", projectId: "preview" }),
        domain("later", { sslExpiresAt: new Date(now + 30 * day + 1), projectId: "preview" }),
        domain("unverified", { verified: false, sslStatus: "none", projectId: "preview" }),
        domain("removing", { status: "removing", sslStatus: "expired" }),
      ]);
    await connection.db
      .insert(schema.routeProtection)
      .values([policy("a-protected", "page"), policy("d-soon", "forward_auth")]);
    const { exposure } = await securityOverview(ctx, feed);
    expect(exposure).toMatchObject({
      invalidTlsCount: 3,
      expiringSoonCount: 2,
      publicProductionCount: 2,
      protectedCount: 2,
    });
    expect(exposure!.domains.map((d) => d.domainId)).toEqual([
      "x-none",
      "y-error",
      "z-expired",
      "d-soon",
      "c-public",
      "b-redirect",
      "external",
      "later",
      "unverified",
      "a-protected",
    ]);
    expect(exposure!.domains[3]).toMatchObject({
      sslExpiresAt: new Date(now + 30 * day).toISOString(),
      manualSsl: true,
    });
  });

  it("batches only authorized app projects without deployments even when CVE checks are paused", async () => {
    await repositories.securityAdvisory.setChecksEnabled("org", false);
    await connection.db
      .insert(schema.domain)
      .values(
        ["prod", "preview", "hidden", "control", "deleted", "deleting"].map((projectId) =>
          domain(projectId, { projectId }),
        ),
      );
    const domains = vi.spyOn(repositories.domain, "listByProjects");
    const policies = vi.spyOn(repositories.routeProtection, "listByProjects");
    const observations = vi.spyOn(repositories.securityAdvisory, "listByOrganization");
    const overview = await securityOverview(ctx, feed);
    for (const query of [domains, policies]) {
      expect(query).toHaveBeenCalledOnce();
      expect(query.mock.calls[0][0].slice().sort()).toEqual(["preview", "prod"]);
    }
    expect(observations).not.toHaveBeenCalled();
    expect(serverSecurityOverview).not.toHaveBeenCalled();
    expect(overview).toMatchObject({
      checksEnabled: false,
      projects: [],
      pendingProjects: 0,
      unknownProjects: 0,
      exposure: {
        publicProductionCount: 1,
        domains: [
          { projectId: "prod", projectName: "Shop prod", environmentType: "production" },
          { projectId: "preview", projectName: "Shop preview", environmentType: "preview" },
        ],
      },
    });
  });
});
