import { describe, expect, it } from "vitest";
import {
  blockingComposeFields,
  describeBlockingComposeFields,
  parseComposeFile,
} from "./compose-parser";

const scan = (options: Record<string, unknown>, env?: Record<string, string>) =>
  parseComposeFile(JSON.stringify({ services: { api: { image: "app", ...options } } }), { env });
const blocked = (options: Record<string, unknown>, env?: Record<string, string>) =>
  blockingComposeFields(scan(options, env).unsupported);

describe("Compose host access", () => {
  it.each([
    "SYS_ADMIN",
    "NET_ADMIN",
    "ALL",
    "SYS_PTRACE",
    "DAC_OVERRIDE",
    "SYS_MODULE",
    "SYS_RAWIO",
    "NET_RAW",
    "cap_net_admin",
  ])("blocks %s in a capability list", (capability) => {
    expect(blocked({ cap_add: ["CHOWN", capability] })).toEqual([
      { service: "api", field: "cap_add", blocking: true, reason: expect.any(String) },
    ]);
  });

  it.each(["pid", "ipc", "userns_mode", "network_mode"])(
    "blocks host %s after interpolation",
    (key) => {
      expect(blocked({ [key]: "${MODE}" }, { MODE: "host" })).toMatchObject([
        { field: key, blocking: true },
      ]);
    },
  );

  it("blocks interpolated privileges and capabilities without exposing other entries", () => {
    const issues = blocked(
      { privileged: "${FLAG}", cap_add: ["${POWER}", "${PRIVATE}"] },
      { FLAG: "true", POWER: "sys_admin", PRIVATE: "not-a-public-value" },
    );
    expect(issues.map((issue) => issue.field)).toEqual(["privileged", "cap_add"]);
    expect(describeBlockingComposeFields(issues)).not.toContain("not-a-public-value");
  });

  it("keeps harmless omissions advisory and explicit defaults quiet", () => {
    const result = scan({
      privileged: "false",
      cap_add: ["CHOWN"],
      ipc: "private",
      userns_mode: "private",
    });
    expect(result.unsupported.map((issue) => issue.field)).toEqual([
      "cap_add",
      "ipc",
      "userns_mode",
    ]);
    expect(blockingComposeFields(result.unsupported)).toEqual([]);
  });

  it("never includes invalid interpolated namespace values in a refusal", () => {
    const issues = blocked(
      { pid: "${UNKNOWN}", network_mode: "${UNKNOWN}" },
      { UNKNOWN: "private-value" },
    );
    expect(issues).toHaveLength(2);
    expect(describeBlockingComposeFields(issues)).not.toContain("private-value");
  });

  it.each([
    "/var/run/docker.sock",
    "/run/docker.sock",
    "/var/run/containerd/containerd.sock",
    "/var/run/crio/crio.sock",
    "/",
    "/etc",
    "/root",
    "/proc",
    "/sys",
    "/dev",
    "/var/lib/docker",
    "/var/run",
    "/var/lib/docker/volumes",
    "/etc/credentials",
    "/other/../run//docker.sock",
  ])("checks short and long bind sources, including read-only %s", (source) => {
    const issues = blocked(
      {
        volumes: [
          "${SOURCE}:/unrelated:ro",
          { type: "bind", source: "${SOURCE}", target: "/other", read_only: true },
        ],
      },
      { SOURCE: source },
    );
    expect(issues).toHaveLength(2);
    expect(issues.every((issue) => issue.field === "volumes")).toBe(true);
    expect(JSON.stringify(issues)).not.toContain("credentials");
  });

  it("allows ordinary data paths, similarly named directories and container-only paths", () => {
    expect(
      blocked({
        volumes: [
          "data:/var/lib/docker",
          "./config:/etc/app:ro",
          "/etc2:/data",
          "/var/lib/docker-other:/db",
          "/var/run/docker.sock",
          "/run/docker.sock.lock:/file",
          { type: "bind", source: "/srv/db", target: "/root" },
        ],
      }),
    ).toEqual([]);
  });

  it("also checks named volumes backed by local host binds", () => {
    const result = parseComposeFile(
      JSON.stringify({
        services: { api: { volumes: ["config:/app"] }, other: { image: "app" } },
        volumes: {
          config: { driver: "local", driver_opts: { o: "bind,ro", device: "${SOURCE}" } },
        },
      }),
      { env: { SOURCE: "/etc/private-file" } },
    );
    expect(result.unsupported).toMatchObject([
      { service: "api", field: "volumes", blocking: true },
    ]);
    expect(JSON.stringify(result.unsupported)).not.toContain("private-file");
  });
});

describe("Compose unresolved variables", () => {
  it("returns names per service across fields, deduplicated with the strongest requirement", () => {
    const result = parseComposeFile(
      JSON.stringify({
        services: {
          web: {
            image: "app:${TAG}",
            environment: { URL: "postgres://${USER}:${PASSWORD:-}@db", DUP: "${USER}" },
            command: ["${USER:?set account}", "${USER:?second}", "${FLAG-}"],
            ports: ["${PORT}:80"],
            build: { args: { KEY: "${KEY}" } },
          },
          worker: { image: "job:${TAG}", volumes: ["${STORE}:/db"] },
        },
      }),
    );
    expect(result.unresolvedVars).toEqual([
      { service: "web", name: "TAG", required: false, hasDefault: false },
      { service: "web", name: "USER", required: true, hasDefault: false },
      { service: "web", name: "PASSWORD", required: false, hasDefault: true },
      { service: "web", name: "FLAG", required: false, hasDefault: true },
      { service: "web", name: "PORT", required: false, hasDefault: false },
      { service: "web", name: "KEY", required: false, hasDefault: false },
      { service: "worker", name: "TAG", required: false, hasDefault: false },
      { service: "worker", name: "STORE", required: false, hasDefault: false },
    ]);
    expect(result.services.flatMap((service) => service.unresolvedVars)).toEqual(
      result.unresolvedVars,
    );
    expect(result.missingRequired).toEqual([{ variable: "USER", message: "set account" }]);
  });

  it("follows the selected branch, ignores keys, escapes and literal error messages", () => {
    const result = parseComposeFile(
      JSON.stringify({
        services: {
          db: {
            labels: { "${IGNORED}": "${SET:-${INACTIVE-}}" },
            environment: {
              SET: "${SET}",
              EMPTY: "${EMPTY?ok}",
              OPTIONAL: "${DEFAULT:-usable}",
              NESTED: "${OUTER:-${INNER:-}}",
              ESCAPED: "$${LITERAL} $${ESCAPED:-}",
              PASSWORD: "${SECRET:?do not expand ${HIDDEN}}",
              CHECK: "${EMPTY:?provide it}",
            },
          },
        },
      }),
      { envFileContent: "SET=file\nEMPTY=", env: { SET: "private-value" } },
    );
    expect(result.unresolvedVars.map((v) => v.name)).toEqual(["INNER", "SECRET", "EMPTY"]);
    expect(JSON.stringify(result.unresolvedVars)).not.toContain("private-value");
    expect(result.missingRequired).toEqual([
      { variable: "SECRET", message: "do not expand ${HIDDEN}" },
      { variable: "EMPTY", message: "provide it" },
    ]);
    expect(parseComposeFile("").unresolvedVars).toEqual([]);
  });

  it("preserves existing required diagnostics and treats a bare use as stronger than an empty default", () => {
    const result = scan({
      runtime: "${RUNTIME:?existing}",
      cap_add: ["${CAP:?additional}"],
      command: "start ${VALUE-} ${VALUE}",
    });
    expect(result.missingRequired).toEqual([{ variable: "RUNTIME", message: "existing" }]);
    expect(result.unresolvedVars).toContainEqual({
      service: "api",
      name: "VALUE",
      required: false,
      hasDefault: false,
    });
  });
});
