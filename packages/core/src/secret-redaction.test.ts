import { describe, expect, it } from "vitest";
import { createSecretStreamRedactor, envSecretValues, redactLogExcerpt, redactSecrets } from "./secret-redaction";

describe("environment secrets in log output", () => {
  it("keeps ordinary OpenViking output intact across arbitrary chunk boundaries", () => {
    const publicEnv = {
      PORT: "1933", NODE_ENV: "production", LOG_LEVEL: "info", AUTH_MODE: "api_key",
      ENABLED: "true", DEBUG: "false", INDEX: "0", WORKERS: "1", HOST: "localhost",
      NAME: { value: "web", secret: false }, REGION: "us-east-1",
    };
    const known = envSecretValues({
      ...publicEnv, API_KEY: "ov-secret-value-123456", SMOKE_SECRET: "smoke-fixture",
    });
    const log = "info web production localhost:1933 api_key true false 0 1 us-east-1";
    const input = log + " ov-secret-value-123456 smoke-fixture\n";
    expect(redactSecrets(input, known)).toBe(log + " *** ***\n");
    const stream = createSecretStreamRedactor(known);
    expect([...input].map(c => stream.write(c)).join("") + stream.end()).toBe(log + " *** ***\n");
  });

  it.each([
    "SMOKE_SECRET", "TOKEN", "MYTOKENVALUE", "PASSWORD", "DB_PASSWD", "API_KEY",
    "privateKey", "ACCESS", "AWS_ACCESS_KEY_ID", "SERVICE_AUTH", "AUTHORIZATION", "CREDENTIALS",
    "DATABASE_URL", "REDIS_URL",
  ])("protects even a single character under %s", key => {
    expect(envSecretValues({ [key]: "1" })).toEqual(["1"]);
  });

  it("keeps explicit secrets, references and credentials under ordinary names", () => {
    expect(envSecretValues({
      A: { value: "0", secret: true }, B: { value: "info", isSecret: true },
      C: "vault://app/db#field", D: "prefix Bearer example", E: "sk-x",
      F: "https://user:pass@host", G: null, H: "", I: undefined,
    })).toEqual(["0", "info", "vault://app/db#field", "prefix Bearer example", "sk-x", "https://user:pass@host"]);
  });

  it("redacts secret KEY=value assignments in log excerpts while keeping non-secret diagnostics", () => {
    const input = [
      "PORT=3000 AUTH_MODE=api_key DISCOUNT_APPROVAL_LIMIT=10",
      "POSTGRES_PASSWORD=plaintext",
      'FINANCE_API_TOKEN="secret value"',
      "DATABASE_URL=postgres://alice:pw@db.internal/app",
      "Authorization: Bearer abc.def",
      "opsh_pat_secret",
    ].join("\n");
    expect(redactLogExcerpt(input)).toBe([
      "PORT=3000 AUTH_MODE=api_key DISCOUNT_APPROVAL_LIMIT=10",
      "POSTGRES_PASSWORD=***",
      "FINANCE_API_TOKEN=***",
      "DATABASE_URL=***",
      "Authorization: *** ***",
      "***",
    ].join("\n"));
  });
});
