/** API process composition over the shared encryption implementation. */
import { createEncryption, type Encryption } from "@repo/platform";
import { envSecretValues, isSecretEnvEntry } from "@repo/core";
import { env } from "../config/env";
import { isVaultRef, repos, resolveVaultRef, resolveVaultEnvMap as readVaultEnv, type Deployment, type Service } from "@repo/db";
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

export type LogService = Pick<Service, "name"> & Partial<Pick<Service, "environment" | "buildArgs">>;

/** A build already owns a decrypted snapshot and resolves Vault once per logger.
 * Historical log reads recover these values from the deployment instead. */
export async function deploymentLogSecrets(
  dep: Deployment,
  { buildEnv, services = [] }: { buildEnv?: Record<string, string>; services?: LogService[] } = {},
): Promise<string[]> {
  const values = new Set<string>();
  const snapshot = dep.meta as DeploymentConfigSnapshot | null;
  const declared = snapshot?.logSecretKeys;
  const projectSecrets = new Set(Array.isArray(declared?.project) ? declared.project : []);
  try {
    // A service override can share a project key but have a different flag or
    // value. Keep the row index through decryption, including skipped errors.
    const rows = (await repos.project.listEnvVars(dep.projectId, dep.environment))
      .filter(row => !row.externalSecret);
    const decrypted = decryptEnvMap(Object.fromEntries(rows.map((row, i) => [i, row.value])));
    rows.forEach((row, i) => {
      if (row.isSecret && !row.serviceId) projectSecrets.add(row.key);
      const value = decrypted[i];
      if (value && (row.isSecret || (!row.serviceId && projectSecrets.has(row.key)) || isSecretEnvEntry(row.key, value)))
        values.add(value);
    });
  } catch {
    // diagnostics-ignore: retain snapshot and pattern protection if live values are unavailable.
  }
  try {
    const env = buildEnv ?? decryptEnvMap((dep.envVars ?? {}) as Record<string, string>);
    for (const value of envSecretValues(env, projectSecrets)) values.add(value);
  } catch {
    // diagnostics-ignore: a retired encryption key must not disable pattern redaction.
  }
  for (const service of [...(snapshot?.composeServices ?? []), ...services]) {
    const names = declared?.services?.[service.name];
    const secretKeys = Array.isArray(names) ? new Set(names) : undefined;
    for (const value of envSecretValues(service.environment, secretKeys)) values.add(value);
    for (const value of envSecretValues(service.buildArgs)) values.add(value);
  }
  if (buildEnv) return [...values];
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
