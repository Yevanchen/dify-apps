import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionDependencies } from "../../../actions";
import type { ExecutionContext } from "../../../context";

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  warn: vi.fn(),
  authority: "local" as "local" | "cloud",
}));
vi.mock("@repo/core/diagnostics", () => ({ diagnostics: { warn: h.warn } }));
vi.mock("../../config/index", () => ({ env: { CLOUD_MODE: false } }));
vi.mock("../../lib/cloud/resource-authority", () => ({
  canDiscoverCloudResources: () => true,
  resolveResourceAuthority: async () => h.authority,
}));
vi.mock("../../lib/cloud/scope", () => ({ assertCloudProxyScope: () => {} }));
vi.mock("../../lib/cloud/server-reference", () => ({
  cloudRequestReferences: async (_: string, input: unknown) => input,
}));
vi.mock("../../lib/cloud/transport", () => ({
  cloudFetchAsOrgOwner: h.fetch,
  resolveOrgCloudUserId: async () => "cloud-user",
  readCloudJson: async (res: { json?: () => Promise<unknown> } | null) =>
    res && typeof res.json === "function" ? res.json() : null,
}));
import {
  assertCloudProjectAllowsWebhookDeployment,
  withCloudActions,
} from "./cloud-operations";

const ctx = { organizationId: "local-org" } as ExecutionContext;
const rows = [{ id: "local-row" }];

beforeEach(() => {
  h.fetch.mockReset();
  h.warn.mockReset();
  h.authority = "local";
});

// A Cloud response that readCloudJson accepts: application/json with the given body.
const cloudJson = (body: unknown) => ({
  ok: true,
  headers: { get: (key: string) => (key.toLowerCase() === "content-type" ? "application/json" : null) },
  json: async () => body,
});

describe("Cloud Actions discovery", () => {
  it.each(["list", "listRuns", "runners", "projects"] as const)(
    "keeps local %s when Cloud is unreachable",
    async (name) => {
      h.fetch.mockResolvedValue(null);
      const local = {
        collection: { [name]: async () => rows },
        resources: {},
      } as unknown as ActionDependencies;
      expect(await withCloudActions(local).collection[name](ctx, {} as never)).toEqual(rows);
      expect(h.fetch).toHaveBeenCalledOnce();
    },
  );
});

describe("listRuns Cloud augmentation", () => {
  // Regression for the merge sort calling .localeCompare() on a Date createdAt.
  // Cloud discovery is enabled (mocks above), workflowId omitted, Cloud returns [],
  // and the two local runs carry Date createdAt (as Drizzle timestamp columns do).
  it("sorts merged runs newest-first when createdAt is a Date", async () => {
    h.fetch.mockResolvedValue(cloudJson({ data: [] }));
    const older = { id: "older", createdAt: new Date("2026-10-22T07:00:00.000Z") };
    const newer = { id: "newer", createdAt: new Date("2026-10-22T18:00:00.000Z") };
    const local = {
      // Returned oldest-first on purpose: the sort must reorder them.
      collection: { listRuns: async () => [older, newer] },
      resources: {},
    } as unknown as ActionDependencies;

    const result = (await withCloudActions(local).collection.listRuns(
      ctx,
      {} as never,
    )) as Array<{ id: string }>;

    expect(result.map((run) => run.id)).toEqual(["newer", "older"]);
    expect(h.warn).not.toHaveBeenCalled();
  });

  // Merging/sorting the Cloud result must never hide local Actions: a throw inside
  // the augmentation falls back to the unchanged local list and logs a warning.
  it("falls back to local runs and warns when the merge throws", async () => {
    h.fetch.mockResolvedValue(cloudJson({ data: [] }));
    // A null row makes the merge's `.map(row => [row.id, row])` throw.
    const localRuns = [{ id: "a", createdAt: new Date("2026-10-22T10:00:00.000Z") }, null];
    const local = {
      collection: { listRuns: async () => localRuns },
      resources: {},
    } as unknown as ActionDependencies;

    const result = await withCloudActions(local).collection.listRuns(ctx, {} as never);

    expect(result).toBe(localRuns); // unchanged local list returned on fallback
    expect(h.warn).toHaveBeenCalledOnce();
    // Distinguish the merge catch from the Cloud-fetch catch (both warn once):
    // assert the merge-specific message so a fetch/parse failure can't pass this test.
    expect(h.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("Could not merge Cloud listRuns"),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("disabled Dify profile with Cloud Actions authority", () => {
  it.each([
    ["dispatch", { idempotencyKey: "k-dispatch" }],
    ["rerun", { idempotencyKey: "k-rerun" }],
    ["approve", {}],
    ["update", { name: "Scheduled" }],
    ["updateRunner", { name: "Runner" }],
    ["probeRunner", undefined],
  ] as const)("rejects Cloud resource %s without forwarding when Actions is disabled", async (name, input) => {
    h.authority = "cloud";
    const local = { collection: {}, resources: {} } as unknown as ActionDependencies;
    await expect(
      withCloudActions(local).resources[name](ctx, "cloud-id", input as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["create", { name: "CI", source: "on: schedule", projectIds: ["cloud-project"] }],
    ["importWorkflows", { workflows: [{ name: "CI", projectIds: ["cloud-project"] }] }],
    ["addRunner", { serverId: "srv-1", name: "Runner" }],
    ["inspectDestination", { serverId: "srv-1" }],
    ["enableEmulation", { serverId: "srv-1" }],
    [
      "updateProjectPolicy",
      {
        projectId: "cloud-project",
        mode: "automatic",
        workflowIds: [],
        requiredWorkflowIds: [],
      },
    ],
    [
      "updateProjectPolicy",
      {
        projectId: "cloud-project",
        mode: "manual",
        workflowIds: ["wf-1"],
        requiredWorkflowIds: [],
      },
    ],
    [
      "updateProjectPolicy",
      {
        projectId: "cloud-project",
        mode: "manual",
        workflowIds: [],
        requiredWorkflowIds: ["wf-1"],
      },
    ],
  ] as const)("rejects Cloud collection %s without forwarding when Actions is disabled", async (name, input) => {
    h.authority = "cloud";
    const local = { collection: {}, resources: {} } as unknown as ActionDependencies;
    await expect(
      withCloudActions(local).collection[name](ctx, input as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("rejects Cloud deployment request retry while still forwarding cancel and clearing policy", async () => {
    h.authority = "cloud";
    const local = { collection: {}, resources: {} } as unknown as ActionDependencies;
    await expect(
      withCloudActions(local).collection.updateDeploymentRequest(ctx, {
        projectId: "cloud-project",
        requestId: "cloud-request",
        action: "retry",
        idempotencyKey: "k-retry",
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    expect(h.fetch).not.toHaveBeenCalled();

    const policy = {
      project: { id: "cloud-project", name: "Cloud", owner: null, repo: null, branch: null },
      mode: "manual",
      workflowIds: [],
      requiredWorkflowIds: [],
      requests: [],
    };
    h.fetch.mockResolvedValueOnce(cloudJson({ data: policy }));
    await expect(
      withCloudActions(local).collection.updateDeploymentRequest(ctx, {
        projectId: "cloud-project",
        requestId: "cloud-request",
        action: "cancel",
        idempotencyKey: "k-cancel",
      }),
    ).resolves.toEqual(policy);
    h.fetch.mockResolvedValueOnce(cloudJson({ data: policy }));
    await expect(
      withCloudActions(local).collection.updateProjectPolicy(ctx, {
        projectId: "cloud-project",
        mode: "manual",
        workflowIds: [],
        requiredWorkflowIds: [],
      }),
    ).resolves.toEqual(policy);
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("still forwards Cloud teardown and sanitizes canApprove to false", async () => {
    h.authority = "cloud";
    const run = {
      id: "cloud-run",
      controller: "openship",
      workflowId: "cloud-workflow",
      name: "Check",
      number: 1,
      attempt: 1,
      status: "waiting",
      owner: null,
      repo: null,
      revision: "a".repeat(40),
      ref: "main",
      eventName: "workflow_dispatch",
      actor: "owner",
      untrusted: true,
      approvedAt: null,
      cancelRequestedAt: null,
      canApprove: true,
      error: null,
      startedAt: null,
      finishedAt: null,
      createdAt: "2026-10-13T00:00:00Z",
      settledAt: null,
      plan: { name: "Check", triggers: ["workflow_dispatch"], jobs: [], inputs: [] },
      jobs: [],
    };
    const local = {
      collection: { listRuns: async () => [] },
      resources: {},
    } as unknown as ActionDependencies;

    h.fetch.mockResolvedValueOnce(cloudJson({ data: run }));
    await expect(withCloudActions(local).resources.getRun(ctx, "cloud-run")).resolves.toMatchObject({
      id: "cloud-run",
      canApprove: false,
    });

    h.fetch.mockResolvedValueOnce(cloudJson({ data: run }));
    await expect(withCloudActions(local).resources.cancel(ctx, "cloud-run")).resolves.toMatchObject({
      id: "cloud-run",
      canApprove: false,
    });

    h.fetch.mockResolvedValueOnce(cloudJson({ success: true }));
    await expect(withCloudActions(local).resources.remove(ctx, "cloud-workflow")).resolves.toEqual({
      success: true,
    });

    h.fetch.mockResolvedValueOnce(cloudJson({ success: true }));
    await expect(
      withCloudActions(local).resources.removeRunner(ctx, "cloud-runner"),
    ).resolves.toEqual({ success: true });

    h.authority = "local";
    h.fetch.mockResolvedValueOnce(cloudJson({ data: [run] }));
    await expect(withCloudActions(local).collection.listRuns(ctx, {} as never)).resolves.toEqual([
      expect.objectContaining({ id: "cloud-run", canApprove: false }),
    ]);
  });

  it("checks required Actions workflows before forwarding Cloud webhook deployments", async () => {
    h.fetch.mockResolvedValueOnce(
      cloudJson({ data: { project: { id: "cloud-project" }, mode: "push", requiredWorkflowIds: [] } }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).resolves.toBeUndefined();

    h.fetch.mockResolvedValueOnce(
      cloudJson({
        data: { project: { id: "cloud-project" }, mode: "push", requiredWorkflowIds: ["wf-1"] },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });

    // Permission-filtered empty requiredWorkflowIds with mode "actions" must still block.
    h.fetch.mockResolvedValueOnce(
      cloudJson({
        data: { project: { id: "cloud-project" }, mode: "actions", requiredWorkflowIds: [] },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });

    // Mismatched project ID must fail closed.
    h.fetch.mockResolvedValueOnce(
      cloudJson({
        data: { project: { id: "other-project" }, mode: "push", requiredWorkflowIds: [] },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 502, code: "INVALID_OPERATION_RESPONSE" });

    // Unsupported mode must fail closed even when requiredWorkflowIds is non-empty.
    h.fetch.mockResolvedValueOnce(
      cloudJson({
        data: { project: { id: "cloud-project" }, mode: "unknown", requiredWorkflowIds: [] },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 502, code: "INVALID_OPERATION_RESPONSE" });

    h.fetch.mockResolvedValueOnce(
      cloudJson({
        data: { project: { id: "cloud-project" }, mode: "unknown", requiredWorkflowIds: ["wf-1"] },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 502, code: "INVALID_OPERATION_RESPONSE" });

    // Upstream non-2xx errors must preserve their real status and code (never rewritten to ACTIONS_DISABLED).
    h.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Project busy", code: "PROJECT_BUSY" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 409, code: "PROJECT_BUSY" });

    h.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Not found", code: "NOT_FOUND" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });

    // Empty upstream error message must still throw a non-empty message with original status/code.
    h.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "", code: "PROJECT_BUSY" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "PROJECT_BUSY",
      message: expect.stringMatching(/\S/),
    });

    // Malformed elements in requiredWorkflowIds must fail closed with 502.
    for (const payload of [
      { project: { id: "cloud-project" }, mode: "push", requiredWorkflowIds: [null] },
      { project: { id: "cloud-project" }, mode: "actions", requiredWorkflowIds: [""] },
      { project: { id: "cloud-project" }, mode: "push", requiredWorkflowIds: ["bad id"] },
      { project: { id: "cloud-project" }, mode: "push", requiredWorkflowIds: [" wf-01 "] },
      { project: { id: "cloud-project" }, mode: "push", requiredWorkflowIds: ["a".repeat(129)] },
    ]) {
      h.fetch.mockResolvedValueOnce(cloudJson({ data: payload }));
      await expect(
        assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
      ).rejects.toMatchObject({ statusCode: 502, code: "INVALID_OPERATION_RESPONSE" });
    }

    h.fetch.mockResolvedValueOnce(null);
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 503 });

    h.fetch.mockResolvedValueOnce(cloudJson({ data: { wrong: true } }));
    await expect(
      assertCloudProjectAllowsWebhookDeployment("local-org", "cloud-project"),
    ).rejects.toMatchObject({ statusCode: 502, code: "INVALID_OPERATION_RESPONSE" });
  });
});
