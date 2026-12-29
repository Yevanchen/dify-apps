import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertHaConfiguration, isRedisRequired } from "./ha-guard";

const env = { CLOUD_MODE: false, BACKUP_ALLOW_LOCAL_DESTINATION: false };

beforeEach(() => {
  for (const key of ["OPENSHIP_HA_MODE", "OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION", "DATABASE_URL", "POSTGRES_HOST", "POSTGRES_PASSWORD"])
    vi.stubEnv(key, undefined);
});
afterEach(() => vi.unstubAllEnvs());

it("preserves non-HA defaults and explicit Redis overrides", () => {
  vi.stubEnv("OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION", "true");
  expect(() => assertHaConfiguration({ BACKUP_ALLOW_LOCAL_DESTINATION: true }, false)).not.toThrow();
  expect(isRedisRequired(env)).toBe(false);
  expect(isRedisRequired({ CLOUD_MODE: true }, "")).toBe(true);
  expect(isRedisRequired({ CLOUD_MODE: true }, " FALSE ")).toBe(false);
  expect(isRedisRequired(env, "1")).toBe(true);
});

describe.each(["true", "1"])("OPENSHIP_HA_MODE=%s", mode => {
  beforeEach(() => vi.stubEnv("OPENSHIP_HA_MODE", mode));

  it("forces Redis even outside Cloud and rejects opt-outs", () => {
    expect(isRedisRequired(env)).toBe(true);
    for (const raw of ["false", " 0 "])
      expect(() => isRedisRequired(env, raw)).toThrow(/OPENSHIP_HA_MODE.*OPENSHIP_REQUIRE_REDIS/);
  });

  it("requires PostgreSQL and rejects the production PGlite override", () => {
    expect(() => assertHaConfiguration(env, false)).toThrow(/DATABASE_URL.*POSTGRES_HOST.*POSTGRES_PASSWORD/);
    expect(() => assertHaConfiguration(env, true)).not.toThrow();
    vi.stubEnv("OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION", "true");
    expect(() => assertHaConfiguration(env, true)).toThrow(/OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION/);
  });

  it.each(["POSTGRES_HOST", "POSTGRES_PASSWORD"])("accepts %s unless an explicit non-Postgres URL wins", key => {
    vi.stubEnv(key, "db");
    expect(() => assertHaConfiguration(env, false)).not.toThrow();
    vi.stubEnv("DATABASE_URL", "memory://");
    expect(() => assertHaConfiguration(env, false)).toThrow(/DATABASE_URL/);
  });

  it("requires remote backups", () => {
    expect(() => assertHaConfiguration({ BACKUP_ALLOW_LOCAL_DESTINATION: true }, true))
      .toThrow(/BACKUP_ALLOW_LOCAL_DESTINATION.*S3.*R2.*SFTP/);
  });
});
