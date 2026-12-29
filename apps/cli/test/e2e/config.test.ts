import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { configCommand } from "../../src/commands/config";
import { setJsonMode } from "../../src/lib/output";
import { runCommand } from "../helpers/harness";

let directory: string, file: string;
beforeEach(() => {
  directory = mkdtempSync(join(process.cwd(), ".config-test-"));
  file = join(directory, "openship.json");
  writeFileSync(file, JSON.stringify({
    env: { API_KEY: "private-value" }, domains: [{ domain: "app.example.com" }],
    releaseCommands: ["npm run migrate"],
    services: [{ name: "worker", image: "worker:latest", env: { ORIGIN: "" } }],
  }));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  setJsonMode(false);
});

it.each(["preview", "production"])("checks %s settings without printing environment values", async target => {
  setJsonMode(true);
  const result = await runCommand(configCommand, ["validate", file, "--target", target]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ valid: true, target });
  expect(result.out).toContain(`[${target}] Set env.API_KEY`);
  expect(result.out).toContain("worker.env.ORIGIN");
  expect(result.out).toContain(target === "preview" ? "domains" : "releaseCommands");
  expect(result.out + result.err).not.toContain("private-value");
});

it("refuses an unsupported target", async () => {
  const result = await runCommand(configCommand, ["validate", file, "--target", "staging"]);
  expect(result.code).toBe(1);
  expect(result.err).toContain("--target");
});

it("keeps unscoped JSON validation unchanged", async () => {
  setJsonMode(true);
  const result = await runCommand(configCommand, ["validate", file]);
  expect(JSON.parse(result.out)).toEqual({ valid: true, errors: [], warnings: [] });
});
