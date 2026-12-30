import { beforeEach, expect, it, vi } from "vitest";
import { buildBackgroundContext } from "../../lib/background-context";
import { promoteDeployment } from "./promote.service";

const h = vi.hoisted(() => ({
  project: vi.fn(), group: vi.fn(), deployment: vi.fn(), latest: vi.fn(),
  authorize: vi.fn(), trigger: vi.fn(), audit: vi.fn(),
}));
vi.mock("@repo/db", () => ({ repos: {
  project: { findById: h.project, listByGroup: h.group },
  deployment: { findById: h.deployment, findLatestReady: h.latest },
  auditEvent: { create: h.audit },
} }));
vi.mock("../../lib/authorization", () => ({ authorization: { authorize: h.authorize } }));
vi.mock("./build.service", () => ({ triggerDeployment: h.trigger }));

const ctx = buildBackgroundContext({ userId: "user", organizationId: "org" });
const preview = { id: "test", organizationId: "org", groupId: "app", environmentType: "preview" };
const production = { ...preview, id: "prod", environmentType: "production" };
const source = {
  id: "dep", projectId: "test", organizationId: "org", environment: "preview",
  commitSha: "a".repeat(40), branch: "feature", status: "ready",
};

beforeEach(() => {
  vi.resetAllMocks();
  h.project.mockImplementation(id => [preview, production].find(p => p.id === id));
  h.group.mockResolvedValue([preview, production]);
  h.latest.mockResolvedValue(source);
  h.deployment.mockResolvedValue(source);
  h.authorize.mockResolvedValue(ctx);
  h.trigger.mockResolvedValue({ deployment: { id: "new" } });
});

it("queues the ready preview's revision with production settings and records its provenance", async () => {
  const result = await promoteDeployment(ctx, preview.id);
  expect(h.latest).toHaveBeenCalledWith(preview.id, "preview");
  expect(h.authorize).toHaveBeenCalledWith(expect.objectContaining({ scopeMode: "fixed" }), {
    resourceType: "project", resourceId: "prod", action: "write", capability: "deployments:trigger",
  });
  expect(h.trigger).toHaveBeenCalledWith(ctx, {
    projectId: "prod", trigger: "promote", environment: "production",
    commitSha: source.commitSha, branch: source.branch, promotedFromDeploymentId: "dep",
  });
  expect(result).toEqual({
    deployment_id: "new", project_id: "prod", sourceDeploymentId: "dep", environment: "production",
  });
  expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
    actorUserId: "user", eventType: "deployment:promote", resourceId: "new", after: result,
  }));
});

it("honors the selected preview even if a newer ready preview has been rolled back", async () => {
  h.latest.mockResolvedValue({ ...source, id: "rolled-back", commitSha: "b".repeat(40) });
  const result = await promoteDeployment(ctx, preview.id, { deploymentId: source.id });
  expect(h.deployment).toHaveBeenCalledWith(source.id);
  expect(h.latest).not.toHaveBeenCalled();
  expect(h.trigger).toHaveBeenCalledWith(ctx, expect.objectContaining({
    commitSha: source.commitSha, promotedFromDeploymentId: source.id,
  }));
  expect(result.sourceDeploymentId).toBe(source.id);
});

it("accepts an explicit PR preview on a sibling after checking read access", async () => {
  h.deployment.mockResolvedValue({ ...source, environment: "production" });
  await promoteDeployment(ctx, production.id, { deploymentId: source.id, targetProjectId: production.id });
  expect(h.authorize).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    resourceId: "test", capability: "deployments:read",
  }));
  expect(h.latest).not.toHaveBeenCalled();
  expect(h.group).not.toHaveBeenCalled();
});

it("uses the same project when there is no production sibling", async () => {
  h.group.mockResolvedValue([preview]);
  expect((await promoteDeployment(ctx, preview.id)).project_id).toBe("test");
});

it("can promote the default variable set of a PR preview project, never a production project", async () => {
  h.latest.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ ...source, environment: "production" });
  expect((await promoteDeployment(ctx, preview.id)).sourceDeploymentId).toBe("dep");
  expect(h.latest.mock.calls).toEqual([["test", "preview"], ["test", "production"]]);
  h.latest.mockResolvedValue(undefined);
  await expect(promoteDeployment(ctx, production.id)).rejects.toMatchObject({ statusCode: 404 });
  expect(h.latest).not.toHaveBeenCalledWith("prod", "production");
  expect(h.trigger).toHaveBeenCalledTimes(1);
});

it("honors an explicit target in the caller's organization outside the preview group", async () => {
  h.project.mockImplementation(id => id === "test" ? preview : { ...production, id, groupId: "different" });
  await promoteDeployment(ctx, preview.id, { deploymentId: source.id, targetProjectId: "custom" });
  expect(h.group).not.toHaveBeenCalled();
  expect(h.trigger).toHaveBeenCalledWith(ctx, expect.objectContaining({ projectId: "custom" }));
});

it.each([
  ["missing", undefined, 404],
  ["unrelated", { ...source, projectId: "other" }, 404],
  ["foreign", { ...source, organizationId: "other" }, 404],
  ["building", { ...source, status: "building" }, 409],
  ["unpinned", { ...source, commitSha: null }, 409],
  ["whitespace-only commit", { ...source, commitSha: "   " }, 409],
  ["production", { ...source, projectId: "prod", environment: "production" }, 409],
] as const)("rejects a %s deployment before dispatch", async (_, row, statusCode) => {
  h.deployment.mockResolvedValue(row);
  await expect(promoteDeployment(ctx, "test", { deploymentId: source.id })).rejects.toMatchObject({ statusCode });
  expect(h.trigger).not.toHaveBeenCalled();
  expect(h.audit).not.toHaveBeenCalled();
});

it("rejects both foreign source and target projects", async () => {
  h.project.mockImplementation(id => id === "test" ? preview : { ...production, organizationId: "foreign" });
  await expect(promoteDeployment(ctx, "prod")).rejects.toMatchObject({ statusCode: 404 });
  await expect(promoteDeployment(ctx, "test", { targetProjectId: "prod" })).rejects.toMatchObject({ statusCode: 404 });
  expect(h.trigger).not.toHaveBeenCalled();
});

it("does not let a scoped token write an unauthorized production sibling", async () => {
  h.authorize.mockRejectedValue(new Error("denied"));
  await expect(promoteDeployment(ctx, "test")).rejects.toThrow("denied");
  expect(h.trigger).not.toHaveBeenCalled();
  expect(h.audit).not.toHaveBeenCalled();
});
