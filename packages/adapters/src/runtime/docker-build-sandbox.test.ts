import { afterEach, describe, expect, it, vi } from "vitest";
import type { BuildConfig } from "../types";
import { BuildLogger } from "./build-pipeline";
import { DockerRuntime } from "./docker";
import {
  buildSandboxDockerPrefix,
  buildSandboxDriverOptions,
  buildSandboxFlags,
  resolveBuildSandboxConfig,
} from "./docker-build-sandbox";
import { projectBuildCacheVolume } from "./docker-build-cache";
import { projectBuildKitWorker } from "./docker-buildkit-worker";

afterEach(() => vi.unstubAllEnvs());

describe("protected build configuration", () => {
  it("keeps the guarded defaults and project limits without overrides", () => {
    const config = resolveBuildSandboxConfig({});
    expect(buildSandboxDockerPrefix(config)).toBe("");
    expect(buildSandboxFlags(config)).toBe("--oci-worker-net=bridge");
    expect(buildSandboxDriverOptions({}, config)).toEqual(["network=bridge", "restart-policy=no"]);
    expect(
      buildSandboxDriverOptions({ memory: 512, cpuperiod: 100000, cpuquota: 25000 }, config),
    ).toEqual([
      "network=bridge",
      "restart-policy=no",
      "memory=512",
      "memory-swap=512",
      "cpu-quota=25000",
      "cpu-period=100000",
    ]);
  });

  it.each(["2g", "4096m", "512MB", "1024k", "1.5Gb"])("applies %s with swap disabled", (memory) => {
    const config = resolveBuildSandboxConfig({ OPENSHIP_BUILD_MEMORY_LIMIT: memory });
    expect(buildSandboxDriverOptions({}, config)).toContain(`memory=${memory.toLowerCase()}`);
    expect(buildSandboxDriverOptions({}, config)).toContain(`memory-swap=${memory.toLowerCase()}`);
  });

  it.each([
    ["2", 200000],
    ["0.5", 50000],
    ["1.500006", 150001],
    ["0.0001", 1000],
  ] as const)("converts %s cores into a bounded CFS quota", (cpu, quota) => {
    const options = buildSandboxDriverOptions(
      {},
      resolveBuildSandboxConfig({ OPENSHIP_BUILD_CPU_LIMIT: cpu }),
    );
    expect(options).toContain(`cpu-quota=${quota}`);
    expect(options).toContain("cpu-period=100000");
  });

  it("cannot loosen project limits and keeps PID isolation in rootless mode", () => {
    const config = resolveBuildSandboxConfig({
      OPENSHIP_BUILD_MEMORY_LIMIT: "2g",
      OPENSHIP_BUILD_CPU_LIMIT: "2",
      OPENSHIP_BUILD_PIDS_LIMIT: "256",
      OPENSHIP_BUILD_ROOTLESS: "1",
    });
    const options = buildSandboxDriverOptions(
      { memory: 536870912, cpuperiod: 100000, cpuquota: 25000 },
      config,
    );
    expect(options).toContain("memory=536870912");
    expect(options).toContain("cpu-quota=25000");
    expect(options.join(" ")).not.toContain("pids-limit");
    expect(config.pids).toBe(256);
    expect(buildSandboxFlags(config)).toContain("--oci-worker-rootless");
    expect(buildSandboxFlags(config)).not.toContain("--oci-worker-no-process-sandbox");
  });

  it.each([
    "tcp://builder.test:2376",
    "tcp://[::1]:2375",
    "ssh://user@server:2222",
    "unix:///var/run/docker.sock",
    "npipe:////./pipe/docker_engine",
  ])("quotes a validated %s endpoint", (host) => {
    const config = resolveBuildSandboxConfig({ OPENSHIP_BUILD_DOCKER_HOST: host });
    expect(buildSandboxDockerPrefix(config)).toContain(`DOCKER_HOST='${host}'`);
  });

  it.each([
    ["MEMORY_LIMIT", ["", "0m", "2", "3t", "-1g", "2gb;id", "2G\n", "1e10m"]],
    [
      "CPU_LIMIT",
      ["", "0", "-1", "NaN", "Infinity", " 0.5", "1e7", "0xff", "0.5 && id", "9".repeat(400)],
    ],
    ["PIDS_LIMIT", ["0", "-1", "1.5", "1e3", "512\n", "256;id", "9007199254740992"]],
    ["ROOTLESS", ["", "yes", "TRUE", "2", "true;id"]],
    [
      "DOCKER_HOST",
      [
        "",
        "http://host",
        "ssh://",
        "ssh://-option",
        "ssh://user:pass@host",
        "tcp://:1234",
        "tcp://host:65536",
        "tcp://host:0",
        "tcp://host:1/other",
        "unix://relative",
        "unix:///a b",
        "npipe://",
        "ssh://foo\nbar",
        "ssh://foo\u0000",
        "ssh://host;id",
        "ssh://host$(id)",
        "ssh://host'bad",
        "ssh://host|cat",
        "ssh://host%0d",
        "ssh://host`id`",
      ],
    ],
  ] as const)("rejects invalid %s without echoing its value", (key, values) => {
    const variable = `OPENSHIP_BUILD_${key}`;
    for (const value of values) {
      expect(() => resolveBuildSandboxConfig({ [variable]: value })).toThrow(variable);
    }
  });
});

function remoteFixture(applied: string, owner = "project") {
  const host = "unix:///run/user/1000/docker.sock";
  vi.stubEnv("OPENSHIP_BUILD_DOCKER_HOST", host);
  vi.stubEnv("OPENSHIP_BUILD_MEMORY_LIMIT", "512m");
  vi.stubEnv("OPENSHIP_BUILD_CPU_LIMIT", "0.5");
  vi.stubEnv("OPENSHIP_BUILD_PIDS_LIMIT", "256");
  vi.stubEnv("OPENSHIP_BUILD_ROOTLESS", "true");
  const commands: string[] = [];
  const executor = {
    exec: vi.fn(async (command: string) => {
      commands.push(command);
      if (command.includes("buildx version")) return "OPENSHIP_BUILDKIT_OK";
      if (command.includes("OPENSHIP_BUILD_WORKERS_STOPPED"))
        return "OPENSHIP_BUILD_WORKERS_STOPPED";
      if (command.includes("df -Pk")) return "104857600 52428800\n200000 100000\n";
      if (command.includes("docker info --format"))
        return JSON.stringify({ OSType: "linux", SecurityOptions: ["name=rootless"] });
      if (command.includes("docker volume inspect"))
        return JSON.stringify({
          Name: projectBuildCacheVolume("project"),
          Driver: "local",
          Labels: { "openship.build-cache": "1", "openship.build-cache.project": owner },
        });
      if (command.includes("docker image inspect"))
        return JSON.stringify([
          {
            Config: {
              Labels: { "org.openship.build-metadata-policy": "1" },
              Entrypoint: ["/usr/local/bin/openship-buildkitd"],
            },
          },
        ]);
      if (command.includes("docker update --pids-limit")) return applied;
      return "";
    }),
    writeFile: vi.fn(),
    streamExec: vi.fn(async (command: string) => {
      commands.push(command);
      return { code: 0, output: "" };
    }),
  };
  const runtime = Object.assign(Object.create(DockerRuntime.prototype), {
    transport: { kind: "cloud" },
    connectionOptions: { executor, transport: "cloud" },
  });
  const build = () =>
    runtime.buildImageOnRemote(
      { projectId: "project", sessionId: "build", resources: {}, envVars: {} } as BuildConfig,
      "/tmp/build",
      "Dockerfile",
      "app:build",
      new BuildLogger(() => {}),
    );
  return { commands, executor, build, host };
}

it("targets only the worker daemon, applies limits before the build and loads into deployment", async () => {
  const { commands, build, host } = remoteFixture("256\n");
  await build();
  const create = commands.find((command) => command.includes("docker buildx create"))!;
  const update = commands.find((command) => command.includes("docker update"))!;
  const run = commands.find((command) => command.includes("docker buildx build"))!;
  const cleanup = commands.filter((command) => command.includes("OPENSHIP_BUILD_WORKERS_STOPPED"));
  expect(cleanup).toHaveLength(2);
  for (const command of [create, update, ...cleanup])
    expect(command).toContain(`DOCKER_HOST='${host}'`);
  expect(create).toContain("--driver-opt 'memory=512m'");
  expect(create).toContain("--driver-opt 'cpu-quota=50000'");
  expect(create).toContain("--buildkitd-flags '--oci-worker-rootless");
  expect(update).toContain(`--pids-limit 256 '${projectBuildKitWorker("project").containerName}'`);
  expect(commands.indexOf(create)).toBeLessThan(commands.indexOf(update));
  expect(commands.indexOf(update)).toBeLessThan(commands.indexOf(run));
  expect(run).toContain("--output type=docker");
  expect(run).not.toContain(host);
});

it("stops before repository execution if the daemon ignores its PID limit", async () => {
  const { executor, build } = remoteFixture("0");
  await expect(build()).rejects.toThrow("OPENSHIP_BUILD_PIDS_LIMIT");
  expect(executor.streamExec).not.toHaveBeenCalled();
});

it("refuses a dedicated cache with mismatched ownership before bootstrapping", async () => {
  const { executor, build, commands } = remoteFixture("256", "foreign");
  await expect(build()).rejects.toMatchObject({ code: "BUILD_CACHE_OWNER_MISMATCH" });
  expect(executor.streamExec).not.toHaveBeenCalled();
  expect(commands.some((command) => command.includes("buildx create"))).toBe(false);
});
