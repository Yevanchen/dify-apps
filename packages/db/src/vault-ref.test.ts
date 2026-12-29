import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isVaultRef, resolveVaultEnvMap, resolveVaultRef } from "./vault-ref";

const request = vi.fn<typeof fetch>();
const value = "resolved-test-value";

beforeEach(() => {
  vi.stubGlobal("fetch", request.mockReset());
  vi.stubEnv("VAULT_ADDR", "https://vault.example.test/");
  vi.stubEnv("VAULT_TOKEN", "test-vault-token");
  vi.stubEnv("VAULT_NAMESPACE", undefined);
  vi.stubEnv("VAULT_KV_MOUNT", undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("KV v2 vault references", () => {
  it.each([
    ["db", undefined, "secret/data/db"],
    ["db", "team", "team/data/db"],
    ["secret/db", "team", "secret/data/db"],
    ["app/prod/db", "team", "app/data/prod/db"],
    ["app/db+1", undefined, "app/data/db%2B1"],
  ])("uses a default mount only for single-segment %s (mount %s)", async (locator, mount, path) => {
    vi.stubEnv("VAULT_KV_MOUNT", mount);
    request.mockResolvedValueOnce(Response.json({ data: { data: { password: value } } }));
    await expect(resolveVaultRef(`vault://${locator}#password`)).resolves.toBe(value);
    expect(request).toHaveBeenCalledWith(`https://vault.example.test/v1/${path}`, {
      method: "GET",
      redirect: "error",
      headers: { "X-Vault-Token": "test-vault-token" },
      signal: expect.any(AbortSignal),
    });
  });

  it("resolves a copy, sharing reads within this operation only", async () => {
    vi.stubEnv("VAULT_NAMESPACE", "scope");
    const ref = "vault://db#key";
    const stored = Object.freeze({ A: ref, B: ref, C: "keep", D: "prefix " + ref });
    request.mockResolvedValueOnce(Response.json({ data: { data: { key: value } } }));
    await expect(resolveVaultEnvMap(stored)).resolves.toEqual({ ...stored, A: value, B: value });
    expect(stored.A).toBe(ref);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![1]!.headers).toHaveProperty("X-Vault-Namespace", "scope");
    request.mockResolvedValueOnce(Response.json({ data: { data: { key: "" } } }));
    expect((await resolveVaultEnvMap(stored)).A).toBe("");
  });

  it("does not touch ordinary values or require any configuration", async () => {
    vi.stubEnv("VAULT_ADDR", undefined);
    const map = { A: "https://db#password", B: "", C: " vault://db#key" };
    expect(Object.values(map).some(isVaultRef)).toBe(false);
    expect(isVaultRef("vault://")).toBe(true);
    expect(await resolveVaultEnvMap(map)).toBe(map);
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["", ".", "..", "a\\b", "a?b", "a%2fb", "a#b", "a\0b", "a\u007fb", "a b", "a\nb"])(
    "rejects invalid mount, path and field components %j before HTTP",
    async (part) => {
      for (const locator of [`${part}/db#key`, `app/${part}#key`, `app/db#${part}`])
        await expect(resolveVaultEnvMap({ KEY: "vault://" + locator })).rejects.toThrow(
          "Invalid Vault",
        );
      if (part.includes("\0")) return; // OS environment values cannot contain NUL.
      vi.stubEnv("VAULT_KV_MOUNT", part || "/invalid");
      await expect(resolveVaultRef("vault://db#key")).rejects.toThrow("Invalid Vault");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each(["db#key", "vault://db", "vault://a//b#c", "vault://db#field/name"])(
    "rejects incomplete or ambiguous %s",
    async (ref) => {
      await expect(resolveVaultRef(ref)).rejects.toThrow("Invalid Vault");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each(["VAULT_ADDR", "VAULT_TOKEN"])("fails closed without %s", async (key) => {
    vi.stubEnv(key, undefined);
    await expect(resolveVaultRef("vault://db#p")).rejects.toThrow("not configured");
    expect(request).not.toHaveBeenCalled();
  });

  it.each([null, {}, [value], { p: null }, { p: 5 }, { p: value + "\0" }, { other: value }])(
    "rejects malformed data or unavailable fields %j",
    async (data) => {
      request.mockResolvedValueOnce(Response.json({ data: { data } }));
      await expect(resolveVaultRef("vault://db#p")).rejects.toThrow(/^Vault secret unavailable\.$/);
    },
  );

  it("never propagates transport or parser diagnostics, redirects or non-success bodies", async () => {
    const diagnostic = "test-vault-token " + value;
    request
      .mockRejectedValueOnce(new Error(diagnostic))
      .mockResolvedValueOnce(new Response(diagnostic, { status: 403 }))
      .mockResolvedValueOnce(new Response(diagnostic, { status: 302 }))
      .mockResolvedValueOnce(new Response(diagnostic));
    for (let i = 0; i < 4; i++)
      await expect(resolveVaultRef("vault://db#key")).rejects.toThrow(
        /^Vault secret unavailable\.$/,
      );
  });

  it("aborts a stalled request without revealing the response", async () => {
    request.mockImplementationOnce(
      (_, init) =>
        new Promise((_, reject) => {
          init!.signal!.addEventListener("abort", () => reject(new Error(value)));
        }),
    );
    await expect(resolveVaultRef("vault://db#key", { timeoutMs: 5 })).rejects.toThrow(
      /^Vault secret unavailable\.$/,
    );
  });
});
