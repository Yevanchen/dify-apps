/** Check the resolved driver before opening an embedded data directory. */
export function assertDatabaseDriverPolicy(env: NodeJS.ProcessEnv, resolvedUrl: string): void {
  if (env.NODE_ENV !== "production" || env.DEPLOY_MODE === "desktop" || env.VITEST ||
      resolvedUrl.startsWith("postgres")) return;

  if (env.OPENSHIP_HA_MODE === "true" || env.OPENSHIP_HA_MODE === "1") {
    throw new Error("OPENSHIP_HA_MODE requires shared PostgreSQL. Set DATABASE_URL or POSTGRES_HOST. PGlite cannot be shared across replicas.");
  }
  if (env.OPENSHIP_NATIVE === "true") return;
  if (env.OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION !== "true") {
    throw new Error(
      "Refusing to fall back to PGlite in production. Set DATABASE_URL or POSTGRES_HOST for PostgreSQL, " +
      "or explicitly set OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION=true for a single instance.",
    );
  }
}
