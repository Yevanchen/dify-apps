function haEnabled(): boolean {
  return process.env.OPENSHIP_HA_MODE === "true" || process.env.OPENSHIP_HA_MODE === "1";
}

export function assertHaConfiguration(env: { BACKUP_ALLOW_LOCAL_DESTINATION: boolean }, hasDatabaseUrl: boolean): void {
  if (!haEnabled()) return;
  if (process.env.OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION === "true") {
    throw new Error("OPENSHIP_HA_MODE is incompatible with OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION=true.");
  }
  // As in @repo/db, explicit URLs take precedence over the discrete settings.
  const discrete = !process.env.DATABASE_URL?.trim() && (process.env.POSTGRES_HOST?.trim() || process.env.POSTGRES_PASSWORD?.trim());
  if (!hasDatabaseUrl && !discrete) {
    throw new Error("OPENSHIP_HA_MODE requires PostgreSQL. Set a PostgreSQL DATABASE_URL or configure POSTGRES_HOST / POSTGRES_PASSWORD.");
  }
  if (env.BACKUP_ALLOW_LOCAL_DESTINATION) {
    throw new Error("OPENSHIP_HA_MODE forbids BACKUP_ALLOW_LOCAL_DESTINATION=true. Use remote S3, R2 or SFTP backups.");
  }
}

export function isRedisRequired(env: { CLOUD_MODE: boolean }, rawRequireRedis?: string): boolean {
  const raw = rawRequireRedis?.trim().toLowerCase();
  if (raw === "false" || raw === "0") {
    if (haEnabled()) throw new Error("OPENSHIP_HA_MODE requires Redis. Remove OPENSHIP_REQUIRE_REDIS=false.");
    return false;
  }
  return haEnabled() || raw === "true" || raw === "1" || env.CLOUD_MODE;
}
