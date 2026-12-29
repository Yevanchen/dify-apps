import { afterEach, expect, it, vi } from "vitest";
import { promoteCommand } from "../../src/commands/promote";
import { setJsonMode } from "../../src/lib/output";
import { getRemoteClient } from "../../src/lib/ship-client";
import { runCommand, stubFetch } from "../helpers/harness";

const watch = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/config", () => ({
  getApiUrl: () => "https://ship.test", getToken: () => "fixture",
}));
vi.mock("../../src/lib/project-link", () => ({ readProjectLink: () => ({ projectId: "linked" }) }));
vi.mock("../../src/lib/deploy-stream", () => ({ streamDeploymentLogs: watch }));

const result = {
  deployment_id: "new", project_id: "prod", sourceDeploymentId: "preview", environment: "production",
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setJsonMode(false);
});

it("posts only the requested selectors and returns the production receipt", async () => {
  setJsonMode(true);
  const http = stubFetch(() => ({ status: 202, json: { data: result } }));
  const run = await runCommand(promoteCommand, ["preview", "--project", "app", "--target-project", "prod"]);
  expect(run.code).toBe(0);
  expect(JSON.parse(run.out)).toEqual(result);
  expect(http.calls).toMatchObject([{
    url: "https://ship.test/api/projects/app/promote", method: "POST",
    body: { deploymentId: "preview", targetProjectId: "prod" },
  }]);
  expect(watch).not.toHaveBeenCalled();
});

it("uses the link and server defaults and watches the new deployment through failure", async () => {
  const http = stubFetch(() => ({ json: { data: result } }));
  watch.mockResolvedValue({ success: false });
  const run = await runCommand(promoteCommand, ["--watch"]);
  expect(http.calls[0]).toMatchObject({ url: "https://ship.test/api/projects/linked/promote", body: {} });
  expect(watch).toHaveBeenCalledWith("new");
  expect(run.code).toBe(1);
});

it("validates the SDK input and the config diff envelope and encodes query selectors", async () => {
  const data = {
    fromDeploymentId: "a+b", toDeploymentId: "z", fromConfig: null, toConfig: { port: 80 },
    lines: [{ type: "add", text: "  \"port\": 80" }],
  };
  const http = stubFetch(() => ({ json: { data } }));
  const { deployments } = getRemoteClient();
  await expect(deployments.promote("p", { ...{ trigger: "manual" }, deploymentId: "z" })).rejects.toThrow();
  await expect(deployments.configDiff("p", { from: "a+b", to: "z" })).resolves.toEqual(data);
  expect(http.calls).toMatchObject([{
    method: "GET", url: "https://ship.test/api/projects/p/deployments/config-diff?from=a%2Bb&to=z",
  }]);
  await expect(deployments.promote("p")).rejects.toThrow("Invalid promote response");
});
