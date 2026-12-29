/** API process composition over the shared encryption implementation. */
import { createEncryption, type Encryption } from "@repo/platform";
import { env } from "../config/env";
import { isVaultRef, repos, resolveVaultRef, resolveVaultEnvMap as readVaultEnv, type Deployment } from "@repo/db";
import type { BuildLogger } from "@repo/adapters";
import type { DeploymentConfigSnapshot } from "../modules/deployments/build.service";
export { encryptWithKey, decryptWithKey, encryptBytesWithKey, decryptBytesWithKey } from "@repo/platform";
let secrets: Encryption | undefined;
function instanceSecrets(): Encryption { return secrets ??= createEncryption(env.BETTER_AUTH_SECRET); }
export const encrypt = (plaintext: string) => instanceSecrets().encrypt(plaintext);
export const decrypt = (sealed: string) => instanceSecrets().decrypt(sealed);
export const decryptEnvMap: Encryption["decryptEnvMap"] = (...args) => instanceSecrets().decryptEnvMap(...args);
export function closeEncryption(): void { secrets?.close(); secrets = undefined; }

// Each execution owns a logger. Preflight, builds and cutover must agree even
// if a secret rotates mid-deploy. Never reuse a read across executions.
const vaultReads = new WeakMap<BuildLogger, Map<string, Promise<string>>>();

export async function resolveVaultEnvMap(values: Record<string, string>, logger?: BuildLogger) {
  if (!Object.values(values).some(value => isVaultRef(value))) return values;
  let reads = logger && vaultReads.get(logger);
  if (logger && !reads) {
    reads = new Map();
    vaultReads.set(logger, reads);
  }
  const resolved = await readVaultEnv(values, { reads });
  logger?.protectSecrets(Object.keys(values).filter(key => isVaultRef(values[key])).map(key => resolved[key]));
  return resolved;
}

/** Read every scope in one query. A service and its project can use the same
 * variable name with different values, so never merge their maps by key. */
export async function deploymentLogSecrets(dep: Deployment): Promise<string[]> {
  const values = new Set<string>();
  function collect(encrypted: Record<string, string>) {
    for (const value of Object.values(decryptEnvMap(encrypted))) values.add(value);
  }
  try {
    if (dep.envVars) collect(dep.envVars as Record<string, string>);
  } catch {
    // diagnostics-ignore: a retired encryption key must not disable pattern redaction.
  }
  try {
    const rows = await repos.project.listEnvVars(dep.projectId, dep.environment);
    collect(Object.fromEntries(rows.filter(row => !row.externalSecret).map((row, i) => [i, row.value])));
  } catch {
    // diagnostics-ignore: retain snapshot and pattern protection if live values are unavailable.
  }
  const services = (dep.meta as DeploymentConfigSnapshot | null)?.composeServices ?? [];
  for (const service of services) {
    for (const value of [...Object.values(service.environment ?? {}), ...Object.values(service.buildArgs ?? {})])
      if (typeof value === "string") values.add(value);
  }
  // shortcut: only current Vault values are available, pin KV versions if historic logs must survive rotation.
  await Promise.all([...values].filter(isVaultRef).map(async ref => {
    try {
      values.add(await resolveVaultRef(ref));
    } catch {
      // diagnostics-ignore: preserve protection for all other keys if one store read fails.
    }
  }));
  return [...values];
}
