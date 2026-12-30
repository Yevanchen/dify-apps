import {
  ENV_MASK,
  classifyDataStoreImage,
  hasPersistentDataVolume,
  isMaskedValue,
  mergeServiceDeployEnv,
  resolveComposeInterpolation,
  resolveComposeValue,
  type ComposeEnvironmentMeta,
} from "@repo/core";
import type { ComposeServiceInfo } from "@/context/deployment/types";
import type { EnvironmentVariable } from "./types";
import { draftServiceOverrides } from "@/lib/service-environment-editor";
import { isEnvironmentValueMissing } from "./environment-resolution";

type UnresolvedVariable = { service: string; name: string; required: boolean; hasDefault: boolean };
export type ScannedService = ComposeServiceInfo & { unresolvedVars?: UnresolvedVariable[] };

export function dataStorePreview(image: string | undefined, volumes: readonly string[]) {
  const store = classifyDataStoreImage(image);
  return store.isDataStore ? { ...store, missingVolume: !hasPersistentDataVolume(volumes) } : null;
}

/** Keep the editor's effective values separate from the source recipe it saves. */
export function composeEnvironmentPreview(
  service: ScannedService,
  projectRows: readonly EnvironmentVariable[],
  sourceRows: readonly EnvironmentVariable[] = [],
) {
  const project = Object.fromEntries(
    [...sourceRows, ...projectRows]
      .filter((row) => row.key.trim())
      .map((row) => [row.key, row.preserveValue ? ENV_MASK : row.value]),
  );
  const templateKeys =
    service.advanced?.environmentTemplateKeys ??
    (service.environmentTemplates ? Object.keys(service.environmentTemplates) : undefined);
  const inline = { ...service.environment };
  for (const key of templateKeys ?? []) {
    if (Object.hasOwn(service.environmentTemplates ?? {}, key)) {
      inline[key] = service.environmentTemplates![key]!;
    }
  }
  const overrides = service.environmentDraft ? draftServiceOverrides(service.environmentDraft) : {};
  const merged = mergeServiceDeployEnv(
    { project, frozen: {}, inline, templateKeys, service: overrides },
    false,
  );
  for (const [key, value] of Object.entries(service.environmentDraft?.generated ?? {})) {
    if (!Object.hasOwn(merged.env, key)) merged.env[key] = value;
  }
  const environment = Object.fromEntries(
    Object.keys(service.environmentDraft ? merged.env : service.environment).map((key) => {
      const value = merged.env[key] ?? "";
      // A derived URL containing a saved secret is still secret, not a partial preview.
      return [key, value.includes(ENV_MASK) ? ENV_MASK : value];
    }),
  );
  const environmentMeta: Record<string, ComposeEnvironmentMeta> = { ...service.environmentMeta };
  // A masked scan retains names, including variables used outside environment
  // (image, command, ports, etc.). Saved templates can also be evaluated locally.
  const missing = new Map((service.unresolvedVars ?? []).map((row) => [row.name, row]));
  const evaluated = new Set<string>();
  const addMissing = (name: string, required: boolean, hasDefault = false) => {
    if (!name || missing.get(name)?.required || (!required && missing.has(name))) return;
    missing.set(name, { service: service.name, name, required, hasDefault });
  };
  for (const key of templateKeys ?? []) {
    if (!Object.hasOwn(inline, key) || isMaskedValue(inline[key]) || Object.hasOwn(overrides, key))
      continue;
    evaluated.add(key);
    const scope = { ...merged.env };
    if (Object.hasOwn(project, key)) scope[key] = project[key]!;
    else delete scope[key];
    const { meta } = resolveComposeValue(inline[key]!, scope);
    if (meta) environmentMeta[key] = { ...meta, resolvedValue: environment[key] ?? "" };
    const result = resolveComposeInterpolation(inline[key]!, scope);
    for (const name of result.unresolvedVariables) {
      addMissing(
        name,
        result.missingRequired.some((item) => item.variable === name),
      );
    }
    if (
      meta?.variable &&
      meta.source === "default" &&
      meta.defaultValue === "" &&
      !Object.hasOwn(scope, meta.variable) &&
      /^\$\{\w+:?-\}$/.test(inline[key]!.trim())
    ) {
      addMissing(meta.variable, false, true);
    }
  }
  for (const [key, meta] of Object.entries(environmentMeta)) {
    if (evaluated.has(key)) continue;
    if (isEnvironmentValueMissing(meta, environment[key])) {
      if (meta.variable) addMissing(meta.variable, !!meta.required);
      for (const name of meta.unresolvedVariables ?? []) addMissing(name, !!meta.required);
    } else if (
      meta.source === "default" &&
      meta.defaultValue === "" &&
      meta.variable &&
      !environment[key]
    ) {
      addMissing(meta.variable, false, true);
    } else if (environment[key] && environment[key] !== meta.resolvedValue) {
      if (meta.variable) missing.delete(meta.variable);
      for (const name of meta.unresolvedVariables ?? []) missing.delete(name);
    }
  }
  const unresolvedVars = [...missing.values()].filter(
    ({ name }) =>
      !(Object.hasOwn(project, name) && project[name]) &&
      !(Object.hasOwn(overrides, name) && overrides[name]) &&
      !(
        Object.hasOwn(environment, name) &&
        environment[name] &&
        environment[name] !== environmentMeta[name]?.resolvedValue
      ),
  );
  return {
    environment,
    environmentMeta,
    unresolvedVars,
    dataStore: dataStorePreview(service.image, service.volumes),
  };
}

/** Viewing or hiding a default must not turn it into a permanent literal. */
export function editComposeEnvironment(
  service: ComposeServiceInfo,
  displayed: Record<string, string>,
  edited: Record<string, string>,
): Partial<ComposeServiceInfo> {
  const unchanged = new Set(
    Object.keys(edited).filter(
      (key) => Object.hasOwn(displayed, key) && edited[key] === displayed[key],
    ),
  );
  const environment = Object.fromEntries(
    Object.entries(edited).map(([key, value]) => [
      key,
      unchanged.has(key) ? service.environment[key]! : value,
    ]),
  );
  const templateKeys = (
    service.advanced?.environmentTemplateKeys ?? Object.keys(service.environmentTemplates ?? {})
  ).filter((key) => unchanged.has(key));
  return {
    environment,
    advanced: { ...service.advanced, environmentTemplateKeys: templateKeys },
    ...(service.environmentTemplates && {
      environmentTemplates: Object.fromEntries(
        Object.entries(service.environmentTemplates).filter(([key]) => unchanged.has(key)),
      ),
    }),
    ...(service.environmentMeta && {
      environmentMeta: Object.fromEntries(
        Object.entries(service.environmentMeta).filter(([key]) => Object.hasOwn(edited, key)),
      ),
    }),
  };
}
