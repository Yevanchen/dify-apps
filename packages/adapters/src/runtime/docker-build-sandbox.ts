import { AppError, shellQuote as sq } from "@repo/core";
import type { CommandExecutor, ExecOnly } from "../types";
import { projectBuildCacheVolume } from "./docker-build-cache";
import {
  PROTECTED_BUILDKIT_DRIVER_OPTIONS,
  requireProtectedBuildHost,
} from "./docker-buildkit-image";
import { dockerBuildResourceLimits, type DockerBuildResourceLimits } from "./resource-limits";

function validDockerHost(host: string): boolean {
  if (/^unix:\/\/\/[\w.-]+(?:\/[\w.-]+)*$/.test(host)) return true;
  if (/^npipe:\/\/(?:\/\/)?\.\/pipe\/[\w.-]+$/.test(host)) return true;
  const match =
    /^(tcp|ssh):\/\/(?:([\w][\w.-]*)@)?([\w][\w.-]*|\[[a-f0-9:]+\])(?::(\d+))?(\/[\w./-]*)?$/i.exec(
      host,
    );
  if (!match || !URL.canParse(host)) return false;
  const [, scheme, user, name, port, path] = match;
  if (name.includes("..") || (port && Number(port) === 0)) return false;
  return scheme === "ssh" || (scheme === "tcp" && !user && !path);
}

/** Operator configuration only. Never accept repository environment variables here. */
export function resolveBuildSandboxConfig(env: NodeJS.ProcessEnv = process.env) {
  const memory = env.OPENSHIP_BUILD_MEMORY_LIMIT?.toLowerCase();
  const cpu = env.OPENSHIP_BUILD_CPU_LIMIT;
  const pids = env.OPENSHIP_BUILD_PIDS_LIMIT;
  const rootless = env.OPENSHIP_BUILD_ROOTLESS ?? "false";
  const dockerHost = env.OPENSHIP_BUILD_DOCKER_HOST;
  let memoryBytes: number | undefined;
  if (memory !== undefined) {
    const match = /^(\d+(?:\.\d+)?)([kmg])b?$/.exec(memory);
    const bytes = match && Math.floor(Number(match[1]) * 1024 ** ("kmg".indexOf(match[2]) + 1));
    if (!bytes || !Number.isSafeInteger(bytes))
      throw new Error(
        "OPENSHIP_BUILD_MEMORY_LIMIT must be a positive Docker size such as 512m or 2g",
      );
    memoryBytes = bytes;
  }
  if (
    cpu !== undefined &&
    (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(cpu) ||
      !(Number(cpu) > 0) ||
      !Number.isSafeInteger(Math.round(Number(cpu) * 100_000)))
  )
    throw new Error("OPENSHIP_BUILD_CPU_LIMIT must be a positive finite decimal number");
  if (
    pids !== undefined &&
    (!/^\d+$/.test(pids) || !Number.isSafeInteger(Number(pids)) || Number(pids) < 1)
  )
    throw new Error("OPENSHIP_BUILD_PIDS_LIMIT must be a positive integer");
  if (!["true", "false", "1", "0"].includes(rootless))
    throw new Error("OPENSHIP_BUILD_ROOTLESS must be true, false, 1 or 0");
  if (dockerHost !== undefined && !validDockerHost(dockerHost))
    throw new Error(
      "OPENSHIP_BUILD_DOCKER_HOST must be a valid tcp://, ssh://, unix:// or npipe:// Docker endpoint",
    );
  return {
    memory,
    memoryBytes,
    cpu: cpu === undefined ? undefined : Number(cpu),
    pids: pids === undefined ? undefined : Number(pids),
    rootless: rootless === "true" || rootless === "1",
    dockerHost,
  };
}

type Sandbox = ReturnType<typeof resolveBuildSandboxConfig>;

// A fleet-wide build cap must never raise a project's smaller allocation.
export function buildSandboxLimits(base: DockerBuildResourceLimits, config: Sandbox) {
  const limits = { ...base };
  if (config.memoryBytes && (!base.memory || config.memoryBytes < base.memory))
    limits.memory = config.memoryBytes;
  const cpu = dockerBuildResourceLimits({ cpuCores: config.cpu });
  if (cpu.cpuquota && (!base.cpuquota || cpu.cpuquota < base.cpuquota)) Object.assign(limits, cpu);
  return limits;
}

export function buildSandboxDriverOptions(base: DockerBuildResourceLimits, config: Sandbox) {
  const limits = buildSandboxLimits(base, config);
  const memory = limits.memory === config.memoryBytes ? config.memory : limits.memory;
  return [
    ...PROTECTED_BUILDKIT_DRIVER_OPTIONS,
    ...(memory ? [`memory=${memory}`, `memory-swap=${memory}`] : []),
    ...(limits.cpuquota ? [`cpu-quota=${limits.cpuquota}`, `cpu-period=${limits.cpuperiod}`] : []),
  ];
}

// BuildKit v0.34.1 checks for mapped root in a user namespace when --oci-worker-rootless
// is explicit. Use rootless Docker or a guarded OPENSHIP_BUILDKIT_IMAGE launching RootlessKit.
// Omit --oci-worker-no-process-sandbox to retain PID isolation. Auto selects networking
// inside the bridged worker, never the Docker host network.
export function buildSandboxFlags(config: Sandbox) {
  return config.rootless
    ? "--oci-worker-rootless --oci-worker-net=auto"
    : "--oci-worker-net=bridge";
}

export async function requireSandboxHost(executor: CommandExecutor, config: Sandbox) {
  if (!config.rootless) return requireProtectedBuildHost(executor);
  const info = JSON.parse(await executor.exec("docker info --format '{{json .}}'"));
  if (
    info?.OSType !== "linux" ||
    !Array.isArray(info.SecurityOptions) ||
    info.SecurityOptions.some((option: unknown) => typeof option !== "string")
  )
    throw new AppError(
      "Rootless builds require Linux Docker and a guarded BuildKit worker in a user namespace.",
      503,
      "BUILD_METADATA_PROTECTION_UNAVAILABLE",
    );
}

export function buildSandboxDockerPrefix(config: Sandbox) {
  return config.dockerHost
    ? `unset DOCKER_CONTEXT; export DOCKER_HOST=${sq(config.dockerHost)}; `
    : "";
}

// Buildx records the endpoint when creating the named builder. Leave the build
// client's default daemon alone so type=docker loads the result into deployment.
export function buildSandboxExecutor(inner: CommandExecutor, config: Sandbox): CommandExecutor {
  const prefix = buildSandboxDockerPrefix(config);
  if (!prefix) return inner;
  const commands: Pick<CommandExecutor, "exec" | "streamExec"> = {
    exec: (command, opts) => inner.exec(prefix + command, opts),
    streamExec: (command, onLog, opts) => inner.streamExec(prefix + command, onLog, opts),
  };
  return new Proxy(inner, {
    get(target, key) {
      if (key === "exec" || key === "streamExec") return commands[key];
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// The deployment Dockerode client cannot verify volumes on a different daemon.
// shortcut: dedicated daemon owns its cache GC, extend managed sweeps when remote disk accounting is available
export async function ensureDedicatedBuildCache(executor: ExecOnly, projectId: string) {
  const volume = sq(projectBuildCacheVolume(projectId));
  const owner = "openship.build-cache.project";
  const raw = await executor.exec(
    `docker volume create --label openship.build-cache=1 --label ${sq(`${owner}=${projectId}`)} ${volume} >/dev/null && docker volume inspect --format '{{json .}}' ${volume}`,
  );
  const { Name, Driver, Labels } = JSON.parse(raw);
  if (
    Name !== projectBuildCacheVolume(projectId) ||
    Driver !== "local" ||
    Labels?.["openship.build-cache"] !== "1" ||
    Labels[owner] !== projectId ||
    Labels["openship.project"] !== undefined
  )
    throw new AppError(
      "The dedicated build cache volume belongs to another owner",
      409,
      "BUILD_CACHE_OWNER_MISMATCH",
    );
}

// Buildx's docker-container driver rejects pids-limit. Apply and verify it on
// the bootstrapped container before any repository build is admitted.
export async function applyBuildPidsLimit(executor: ExecOnly, container: string, pids: number) {
  const name = sq(container);
  const applied = await executor.exec(
    `docker update --pids-limit ${pids} ${name} >/dev/null && docker inspect --format '{{.HostConfig.PidsLimit}}' ${name}`,
  );
  if (applied.trim() !== String(pids))
    throw new Error("Docker did not apply OPENSHIP_BUILD_PIDS_LIMIT to the protected worker");
}
