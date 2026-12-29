import { describe, expect, it } from "vitest";
import { createSecretStreamRedactor, ENV_MASK, redactSecrets, redactSecretsDeep } from "../src";

const patterns = [
  ...["ghp", "gho", "ghu", "ghs", "ghr", "github_pat", "opsh_pat", "dsa_live"].map(
    (prefix) => prefix + "_abc_12-def",
  ),
  "sk-proj-test_01",
  "eyJabcd.eyJdef.Abc-1_",
  "AKIA012345678901234A",
  "enc1:/+Aa_Z-==",
  "-----BEGIN RSA PRIVATE KEY-----\nfirst\nsecond\n-----END RSA PRIVATE KEY-----",
  "-----BEGIN PRIVATE KEY-----body-----END PRIVATE KEY-----",
  "-----BEGIN OPENSSH PRIVATE KEY-----\r\nbody\r\n-----END OPENSSH PRIVATE KEY-----",
];

describe("hard secret redaction", () => {
  it.each(patterns)("redacts %s without clipping neighboring text", (secret) => {
    expect(redactSecrets("left " + secret + " right")).toBe("left *** right");
  });

  it("retains URL hosts, paths, and non-credential text", () => {
    expect(redactSecrets("git+ssh://user:p%40ss@host/team/@name Bearer a.b_c~+=/d")).toBe(
      "git+ssh://***@host/team/@name Bearer ***",
    );
    const safe = "task-worker https://example.test/a@b ssh git@example.test ordinary-token";
    expect(redactSecrets(safe)).toBe(safe);
  });

  it("masks complete overlapping credential formats", () => {
    expect(redactSecrets("Bearer enc1:abc== https://user:p'ass@example.test")).toBe(
      "Bearer *** https://***@example.test",
    );
  });

  it("uses literal, shell and JSON forms alongside patterns", () => {
    expect(redactSecrets("a'b a'\\''b x\\ny gho_abcdef", ["a'b", "x\ny"])).toBe("*** *** *** ***");
    expect(redactSecrets("marker -----BEGIN EC PRIVATE KEY-----\npartial")).toBe("marker ***");
  });

  it.each([
    ...patterns,
    "https://user:pass@host/x",
    "bEaReR a.b_c~+=/d",
    "Bearer enc1:abc==",
    "https://user:p'ass@example.test",
    "opaque passphrase",
  ])("protects every split of %s and byte-at-a-time writes", (secret) => {
    const text = "before " + secret + " after\n";
    const known = ["opaque passphrase"];
    const expected = redactSecrets(text, known);
    for (let i = 0; i <= text.length; i++) {
      const stream = createSecretStreamRedactor(known);
      expect(
        stream.write(text.slice(0, i)) + stream.write(text.slice(i)) + stream.end(),
        `split ${i}`,
      ).toBe(expected);
    }
    const stream = createSecretStreamRedactor(known);
    expect([...text].map((c) => stream.write(c)).join("") + stream.end()).toBe(expected);
    expect(stream.end()).toBe("");
  });

  it("does not let short known values break patterns or expose part of a compound secret", () => {
    const known = ["1", "a", "https://user:pwd@db.test"];
    const text = "enc1:opaque Bearer opaque https://user:pwd@db.test";
    expect(redactSecrets(text, known)).toBe("*** Be***rer *** ***");
    const stream = createSecretStreamRedactor(known);
    expect([...text].map((c) => stream.write(c)).join("") + stream.end()).toBe(
      "*** Be***rer *** ***",
    );
  });

  it("streams ordinary output immediately and masks oversized and truncated secrets", () => {
    const stream = createSecretStreamRedactor(["unknown-literal"]);
    expect(stream.write("server ready")).toBe("server ready");
    expect(stream.write(" sk-" + "x".repeat(20_000)) + stream.write("suffix ready ")).toBe(
      " *** ready ",
    );
    expect(stream.write("unknown-") + stream.end()).toBe("***");
    const pem = createSecretStreamRedactor();
    expect(
      pem.write("-----BEGIN PRIVATE KEY-----\n") + pem.write("x".repeat(100_000)) + pem.end(),
    ).toBe("***");
  });

  it("does bounded work on marker-heavy non-matches", () => {
    const value = "eyJ-".repeat(100_000) + "eyJ*".repeat(100_000) + "://" + "a".repeat(100_000);
    expect(redactSecrets(value)).toBe(value);
  });
});

describe("structured output", () => {
  it("masks credential fields without breaking MCP metadata or existing sentinels", () => {
    const keys = [
      "password",
      "secret",
      "token",
      "apiKey",
      "api_key",
      "privateKey",
      "private_key",
      "clientSecret",
      "client_secret",
      "authorization",
      "accessToken",
      "DB_PASSWORD",
    ];
    const credentials = Object.fromEntries(keys.map((key) => [key, "plaintext"]));
    const safe = {
      tokenCount: 2,
      confirmationToken: "confirm",
      tokenType: "access",
      total: 3,
      isSecret: true,
      password: "",
      token: "***",
      apiKey: ENV_MASK,
    };
    const original = { items: [credentials, safe, "Bearer private", "known"] };
    expect(redactSecretsDeep(original, ["known"], { maskSecretKeys: true })).toEqual({
      items: [Object.fromEntries(keys.map((key) => [key, ENV_MASK])), safe, "Bearer ***", "***"],
    });
    expect(credentials.password).toBe("plaintext");
    expect(redactSecretsDeep(safe, [], { maskValue: "hidden" })).toEqual(safe);
    expect(redactSecretsDeep({ token: "value" }, [], { maskValue: "hidden" })).toEqual({
      token: "hidden",
    });
    expect(
      redactSecretsDeep({ token: "value", note: "ghp_123" }, [], { maskSecretKeys: false }),
    ).toEqual({ token: "value", note: "***" });
  });

  it("terminates on cycles and truncates deep objects without returning raw subtrees", () => {
    const cycle: Record<string, unknown> = { secret: "plain" };
    cycle.self = cycle;
    expect(JSON.stringify(redactSecretsDeep(cycle))).not.toContain("plain");
    let nested: unknown = { note: "unvisited raw subtree" };
    for (let i = 0; i < 1000; i++) nested = [nested];
    expect(JSON.stringify(redactSecretsDeep(nested))).not.toContain("unvisited");
  });
});
