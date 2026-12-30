import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { generateId } from "@repo/core";
import type { Database } from "../client";
import type { ConfigurationEncryption } from "../configuration-secrets";
import { project, routeProtection } from "../schema";
import { withProjectConfigurationWrite } from "./project-work-admission";

export type RouteProtectionSummary = {
  projectId: string;
  hostname: string;
  enabled: boolean;
  revision: string;
  appliedRevision: string | null;
  hasSecret: boolean;
  mode: "forward_auth" | "page" | "basic" | null;
};

/** Decryption is an explicit private read; public status cannot contain key material. */
export function createRouteProtectionRepo(db: Database, encryption: ConfigurationEncryption) {
  const owned = (projectId: string, hostname: string) =>
    and(eq(routeProtection.projectId, projectId), eq(routeProtection.hostname, hostname));
  function readMode(secret: string | null): RouteProtectionSummary["mode"] {
    if (secret === null) return null;
    try {
      const mode: unknown = JSON.parse(encryption.decrypt(secret))?.mode;
      return mode === "forward_auth" || mode === "page" || mode === "basic" ? mode : null;
    } catch {
      // Parsing errors can contain credential fragments. Treat unreadable policies as pending.
      return null;
    }
  }
  return {
    async listByProjects(projectIds: string[]) {
      const out = new Map<string, RouteProtectionSummary[]>();
      if (!projectIds.length) return out;
      const rows = await db.query.routeProtection.findMany({
        where: inArray(routeProtection.projectId, projectIds),
        columns: {
          projectId: true,
          hostname: true,
          enabled: true,
          revision: true,
          appliedRevision: true,
          secret: true,
        },
      });
      for (const { secret, ...row } of rows) {
        const summary = { ...row, hasSecret: secret !== null, mode: readMode(secret) };
        const list = out.get(row.projectId);
        if (list) list.push(summary);
        else out.set(row.projectId, [summary]);
      }
      return out;
    },
    async list(projectId: string) {
      return db
        .select({
          hostname: routeProtection.hostname,
          revision: routeProtection.revision,
          appliedRevision: routeProtection.appliedRevision,
          updatedAt: routeProtection.updatedAt,
          // Return no encrypted secret through this status-only interface either.
          enabled: routeProtection.enabled,
          hasSecret: isNotNull(routeProtection.secret),
        })
        .from(routeProtection)
        .where(eq(routeProtection.projectId, projectId));
    },
    async readPrivate(projectId: string, hostname: string) {
      const [row] = await db.select().from(routeProtection).where(owned(projectId, hostname));
      if (!row) return null;
      if (row.secret === null) return { ...row, secret: null, secretCorrupt: false as const };
      try {
        return { ...row, secret: encryption.decrypt(row.secret), secretCorrupt: false as const };
      } catch {
        // diagnostics-ignore: decryption errors can reveal key/ciphertext details; callers treat unreadable rows as invalid and recoverable.
        return { ...row, secret: null, secretCorrupt: true as const };
      }
    },
    async save(projectId: string, hostname: string, revision: string, secret: string | null) {
      const values = {
        projectId,
        hostname,
        revision,
        enabled: secret !== null,
        secret: secret === null ? null : encryption.encrypt(secret),
        appliedRevision: null,
        updatedAt: new Date(),
      };
      await withProjectConfigurationWrite(db, eq(project.id, projectId), async (tx) => {
        await tx
          .insert(routeProtection)
          .values({ id: generateId("rp"), ...values })
          .onConflictDoUpdate({
            target: [routeProtection.projectId, routeProtection.hostname],
            set: values,
          });
      });
    },
    async markApplied(projectId: string, hostname: string, revision: string) {
      await db
        .update(routeProtection)
        .set({ appliedRevision: revision })
        .where(and(owned(projectId, hostname), eq(routeProtection.revision, revision)));
    },
  };
}
