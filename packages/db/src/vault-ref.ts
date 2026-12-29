const PREFIX = "vault://";

export function isVaultRef(value: string): boolean {
  // Malformed references must fail resolution, never become literal env values.
  return value.startsWith(PREFIX);
}

/** One segment uses VAULT_KV_MOUNT (default "secret"). With any slash the
 * first segment is always the mount: app/prod/db means mount app, path prod/db. */
function parseVaultRef(ref: string) {
  const [locator, field, extra] = ref.slice(PREFIX.length).split("#");
  const path = locator.split("/");
  const mount = path.length === 1 ? process.env.VAULT_KV_MOUNT || "secret" : path.shift()!;
  if (
    !isVaultRef(ref) ||
    extra !== undefined ||
    [mount, ...path, field].some(
      (part) => !part || part === "." || part === ".." || /[\s\\/%?#\p{Cc}\p{Cs}]/u.test(part),
    )
  )
    throw new Error("Invalid Vault reference.");
  return {
    path: `/v1/${encodeURIComponent(mount)}/data/${path.map(encodeURIComponent).join("/")}`,
    field,
  };
}

type VaultOptions = { timeoutMs?: number };

export async function resolveVaultRef(ref: string, options?: VaultOptions): Promise<string> {
  const { path, field } = parseVaultRef(ref);
  const { VAULT_ADDR, VAULT_TOKEN, VAULT_NAMESPACE } = process.env;
  if (!VAULT_ADDR?.trim() || !VAULT_TOKEN?.trim()) throw new Error("Vault is not configured.");

  try {
    const base = new URL(VAULT_ADDR);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.href.includes("?") ||
      base.href.includes("#")
    )
      throw new Error();
    const response = await fetch(base.href.replace(/\/+$/, "") + path, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(options?.timeoutMs ?? 5000),
      headers: {
        "X-Vault-Token": VAULT_TOKEN,
        ...(VAULT_NAMESPACE && { "X-Vault-Namespace": VAULT_NAMESPACE }),
      },
    });
    if (!response.ok) throw new Error();
    const json = (await response.json()) as { data?: { data?: Record<string, unknown> } };
    const data = json?.data?.data;
    if (!data || typeof data !== "object" || Array.isArray(data) || !Object.hasOwn(data, field))
      throw new Error();
    const value = data[field];
    if (typeof value !== "string" || value.includes("\0")) throw new Error();
    return value;
  } catch {
    // diagnostics-ignore: transport and parser errors can contain credentials or response data.
    throw new Error("Vault secret unavailable.");
  }
}

export async function resolveVaultEnvMap(
  envMap: Record<string, string>,
  options?: VaultOptions & { reads?: Map<string, Promise<string>> },
): Promise<Record<string, string>> {
  if (!Object.values(envMap).some(isVaultRef)) return envMap;
  const reads = options?.reads ?? new Map<string, Promise<string>>();
  const result = { ...envMap };
  await Promise.all(
    Object.entries(envMap).map(async ([key, value]) => {
      if (!isVaultRef(value)) return;
      const read = reads.get(value) ?? resolveVaultRef(value, options);
      reads.set(value, read);
      result[key] = await read;
    }),
  );
  return result;
}
