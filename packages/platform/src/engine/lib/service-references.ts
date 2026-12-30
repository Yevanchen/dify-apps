import { effectiveServiceAlias, mergeServiceDeployEnv, normalizeServiceLabel } from "@repo/core";

type ReferenceService = {
  id: string;
  name: string;
  hostname?: string | null;
  dependsOn?: readonly string[] | null;
  environment?: Record<string, string> | null;
  advanced?: { alias?: string | null; environmentTemplateKeys?: readonly string[] } | null;
};

type Variable = {
  serviceId: string | null;
  environment?: string;
  key: string;
  value: string;
};

export interface ServiceReference {
  referencingServiceId: string;
  referencingServiceName: string;
  via: ("depends_on" | "env_key")[];
  envKeys: string[];
}

/** Compare complete hostnames only. Credentials, paths and query strings may
 * contain names too, but they don't establish which service receives traffic. */
function parseHostname(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    // diagnostics-ignore: malformed URL strings in env vars simply do not match a service hostname
    return undefined;
  }
}

function referencesHost(input: string, names: Set<string>): boolean {
  const value = input.trim();
  const bare = /^([\w.-]+)(?::\d+)?$/.exec(value);
  const host = bare?.[1] ?? (value.includes("://") ? parseHostname(value) : undefined);
  return !!host && names.has(host.toLowerCase().replace(/\.$/, ""));
}

/** Server-only. Inspect saved configuration across environments without mixing
 * their overrides. A shared key alone doesn't establish that every sibling uses
 * it, but a sibling's Compose template may explicitly consume it. */
export function findServiceReferences(
  targetService: ReferenceService,
  siblingServices: readonly ReferenceService[],
  siblingEnvVars: readonly Variable[],
): ServiceReference[] {
  const { id, name, advanced, hostname } = targetService;
  const hosts = new Set([
    name.toLowerCase(),
    normalizeServiceLabel(name),
    effectiveServiceAlias(name, advanced?.alias).toLowerCase(),
  ]);
  if (hostname) hosts.add(hostname.toLowerCase());

  const scopes = new Map<string, Map<string | null, Record<string, string>>>();
  // Even when only preview has saved overrides, production uses the inline values.
  scopes.set("production", new Map());
  for (const row of siblingEnvVars) {
    if (row.serviceId === id) continue;
    const scope = row.environment ?? "production";
    const byService = scopes.get(scope) ?? new Map<string | null, Record<string, string>>();
    const values = byService.get(row.serviceId) ?? Object.create(null);
    values[row.key] = row.value;
    byService.set(row.serviceId, values);
    scopes.set(scope, byService);
  }

  const result: ServiceReference[] = [];
  for (const sibling of siblingServices) {
    if (sibling.id === id) continue;
    const via: ServiceReference["via"] = [];
    if (sibling.dependsOn?.includes(name)) via.push("depends_on");
    const keys = new Set<string>();
    const inline = sibling.environment ?? {};
    for (const rows of scopes.values()) {
      const service = rows.get(sibling.id) ?? {};
      const { env } = mergeServiceDeployEnv(
        {
          project: rows.get(null) ?? {},
          frozen: {},
          inline,
          templateKeys: sibling.advanced?.environmentTemplateKeys,
          service,
        },
        false,
      );
      for (const key of [...Object.keys(inline), ...Object.keys(service)]) {
        if (env[key] && referencesHost(env[key], hosts)) keys.add(key);
      }
    }
    if (keys.size) via.push("env_key");
    if (via.length)
      result.push({
        referencingServiceId: sibling.id,
        referencingServiceName: sibling.name,
        via,
        envKeys: [...keys].sort(),
      });
  }
  return result;
}
