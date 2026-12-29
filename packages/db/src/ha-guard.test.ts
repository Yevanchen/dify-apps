import { describe, expect, it } from "vitest";
import { assertDatabaseDriverPolicy } from "./ha-guard";

describe("production database driver policy", () => {
  const production = { NODE_ENV: "production" };
  it.each(["", "memory://", "sqlite://local"])("refuses implicit PGlite for %j", url => {
    expect(() => assertDatabaseDriverPolicy(production, url))
      .toThrow(/PGlite.*DATABASE_URL.*POSTGRES_HOST.*OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION=true/);
  });

  it("requires an explicit single-instance opt-in", () => {
    const check = (value: string) => assertDatabaseDriverPolicy({ ...production, OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION: value }, "");
    expect(() => check("1")).toThrow(/PGlite/);
    expect(() => check("true")).not.toThrow();
  });

  it.each(["true", "1"])("gives HA=%s precedence over the override", mode => {
    const env = { ...production, OPENSHIP_HA_MODE: mode, OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION: "true" };
    expect(() => assertDatabaseDriverPolicy(env, "")).toThrow(/OPENSHIP_HA_MODE.*DATABASE_URL.*POSTGRES_HOST/);
    for (const url of ["postgres://db", "postgresql://db"])
      expect(() => assertDatabaseDriverPolicy(env, url)).not.toThrow();
  });

  it.each([{ NODE_ENV: "development" }, { NODE_ENV: "test" }, { DEPLOY_MODE: "desktop" }, { VITEST: "true" }])(
    "keeps embedded databases available for %j", overrides => {
      expect(() => assertDatabaseDriverPolicy({ ...production, ...overrides }, "")).not.toThrow();
    },
  );

  it("allows embedded PGlite in native mode unless HA mode is enabled", () => {
    expect(() => assertDatabaseDriverPolicy({ ...production, OPENSHIP_NATIVE: "true" }, "")).not.toThrow();
    expect(() => assertDatabaseDriverPolicy({ ...production, OPENSHIP_NATIVE: "true", OPENSHIP_HA_MODE: "true" }, ""))
      .toThrow(/OPENSHIP_HA_MODE/);
  });
});
