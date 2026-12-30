import { describe, expect, it } from "vitest";
import type { LogEntry } from "../types";
import { BuildLogger } from "./build-pipeline";
import { buildSecretValues } from "./build-log-redactor";
import { DockerRuntime } from "./docker";
import { BuildKitTraceDecoder } from "./docker-buildkit-trace";
import { statusResponse } from "../../test/fixtures/docker-buildkit";

function fixture(secret: string) {
  const entries: LogEntry[] = [];
  const logger = new BuildLogger((entry) => entries.push(entry));
  logger.protectSecrets([secret]);
  return { entries, logger };
}

describe("build log confidentiality", () => {
  it("keeps build settings readable and masks env, build-arg and Git secrets", () => {
    const { logger, entries } = fixture("explicit");
    logger.protectSecrets(buildSecretValues({
      envVars: {
        PORT: "1933", NODE_ENV: "production", LOG_LEVEL: "info", INDEX: "0", WORKERS: "1",
        API_KEY: "ov-secret-value-123456", AUTH_MODE: "api_key", DEBUG: "false",
      },
      buildArgs: { TRACE: "true", SMOKE_SECRET: "smoke-fixture", PASSWORD: "!" },
      gitToken: "git-fixture",
    }));
    const safe = "info production :1933 api_key 0 1 true false";
    logger.log(safe + " ov-secret-value-123456 smoke-fixture ! git-fixture explicit");
    expect(entries[0]?.message).toBe(safe + " *** *** *** *** ***");
    expect(logger.observeBuildOutput(safe + " ov-secret-") + logger.observeBuildOutput("value-123456\n"))
      .toBe(safe + " ***\n");
  });

  it("masks credential syntax even with no registered environment values", () => {
    const logger = new BuildLogger();
    expect(logger.redact("1933 ghp_example enc1:opaque Bearer xyz")).toBe("1933 *** *** Bearer ***");
    expect(logger.observeBuildOutput("info opsh_") + logger.observeBuildOutput("pat_example\n"))
      .toBe("info ***\n");
  });

  it("filters all log methods while retaining step, service and resource metadata", () => {
    const { logger, entries } = fixture("example-private-value");
    logger.log("printed example-private-value", "warn", { serviceId: "api", serviceName: "api" });
    logger.step("build", "failed", "failed example-private-value");
    logger.callback({ timestamp: "now", message: "callback example-private-value", level: "info" });
    expect(entries.map((entry) => entry.message)).toEqual([
      "printed ***",
      "failed ***",
      "callback ***",
    ]);
    expect(entries[0]).toMatchObject({ level: "warn", serviceId: "api" });
    expect(entries[1]).toMatchObject({ step: "build", stepStatus: "failed" });
    expect(logger.redact("failure example-private-value")).toBe("failure ***");
  });

  it("filters base64 bytes before live consumers receive them, including split UTF-8", () => {
    const secret = "🔐-example-private-value";
    const bytes = Buffer.from(`ok ${secret}\n`);
    for (let split = 1; split < bytes.length; split++) {
      const { logger, entries } = fixture(secret);
      for (const part of [bytes.subarray(0, split), bytes.subarray(split)]) {
        logger.callback({
          timestamp: "now",
          message: part.toString(),
          rawData: part.toString("base64"),
          level: "info",
          serviceId: "api",
        });
      }
      logger.flush();
      expect(entries.map((entry) => entry.message).join("")).toBe("ok ***\n");
      expect(
        entries.map((entry) => Buffer.from(entry.rawData!, "base64").toString()).join(""),
      ).toBe("ok ***\n");
    }
  });

  it("filters observer callbacks as well as visible output", () => {
    const observed: string[] = [];
    const entries: LogEntry[] = [];
    const logger = new BuildLogger(
      (entry) => entries.push(entry),
      (data) => observed.push(data),
    );
    logger.protectSecrets(["example-private-value"]);
    logger.observeBuildOutput("start example-pri", "stdout");
    logger.observeBuildOutput("vate-value end\n", "stdout");
    logger.flush();
    expect(observed.join("")).toBe("start *** end\n");
    expect(entries).toEqual([]);
  });

  it("masks before shortening errors and step failures", async () => {
    const secret = "private-value-".repeat(200);
    const { logger, entries } = fixture(secret);
    const error = new Error(`command failed: ${secret}`);
    expect(logger.errorMessage(error)).toBe("command failed: ***");
    await expect(logger.runStep("build", "Build", async () => { throw error; })).rejects.toBe(error);
    expect(entries.at(-1)?.message).toBe("Build - command failed: ***");
  });

  it.each(["error", "vertex"])("masks long secrets before clipping a Docker %s summary", (kind) => {
    const secret = "private-value-".repeat(200);
    const { logger, entries } = fixture(secret);
    const runtime = Object.create(DockerRuntime.prototype);
    const error = `process \"/bin/sh -c echo ${secret}\" did not complete successfully: exit code: 23`;
    const event = kind === "error" ? { error } : {
      id: "moby.buildkit.trace",
      aux: statusResponse({ vertexes: [{ digest: "sha256:build", error, completed: true }] }),
    };
    const result = runtime.handleBuildEvent(event, logger, new BuildKitTraceDecoder());
    expect(result.failureHint).toContain("23");
    expect(JSON.stringify([result, entries])).not.toContain("private-value-");
  });

  it("conceals split credential bytes in diagnostic output as well as terminal output", () => {
    const secret = "🔐-private-value";
    const { logger } = fixture(secret);
    const bytes = Buffer.from(`failed to solve: ${secret}\n`);
    const safe: string[] = [];
    for (const byte of bytes) safe.push(logger.observeBuildOutput(Uint8Array.of(byte), "stderr"));
    logger.flush();
    expect(safe.join("")).toBe("failed to solve: ***\n");
  });

  it("does not leak an unfinished secret into a classic builder failure hint", () => {
    const secret = "example-private-value";
    const { logger } = fixture(secret);
    const runtime = Object.create(DockerRuntime.prototype);
    const results = ["error: build failed example-pri", "vate-value\n"].map(stream =>
      runtime.handleBuildEvent({ stream }, logger),
    );
    logger.flush();
    expect(JSON.stringify(results)).not.toContain("example-pri");
  });

  it("filters BuildKit output before prefixes split a value into rendered lines", () => {
    const { logger, entries } = fixture("example-private-value");
    const runtime = Object.create(DockerRuntime.prototype);
    const trace = new BuildKitTraceDecoder();
    for (const msg of ["before example-pri", "vate-value after\n"]) {
      runtime.handleBuildEvent(
        {
          id: "moby.buildkit.trace",
          aux: statusResponse({ logs: [{ vertex: "sha256:build", msg }] }),
        },
        logger,
        trace,
      );
    }
    logger.flush();
    expect(entries.map((entry) => entry.message).join("\n")).toBe("#1 before \n#1 *** after");
  });

  it("keeps simultaneous service streams isolated and conceals abandoned prefixes", () => {
    const { logger, entries } = fixture("example-private-value");
    for (const [serviceId, value] of [
      ["a", "example-pri"],
      ["b", "output b\n"],
      ["a", "vate-value\n"],
    ])
      logger.callback({
        timestamp: "now",
        message: value!,
        rawData: Buffer.from(value!).toString("base64"),
        level: "info",
        serviceId,
      });
    logger.flush();
    expect(
      entries
        .filter((entry) => entry.serviceId === "a")
        .map((entry) => entry.message)
        .join(""),
    ).toBe("***\n");
    expect(
      entries
        .filter((entry) => entry.serviceId === "b")
        .map((entry) => entry.message)
        .join(""),
    ).toBe("output b\n");
  });
});
