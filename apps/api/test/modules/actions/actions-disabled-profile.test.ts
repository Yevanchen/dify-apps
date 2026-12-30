import "../jobs/_env";
import { describe, expect, it, vi } from "vitest";
import { generateId, type ExecutionAuthority } from "@repo/core";
import { eq } from "@repo/db";
import { db, schema, repos, seedOwner, seedServer } from "../jobs/_harness";
import { resolveExecutionAuthority } from "@repo/platform/engine/lib/execution-authority";
import {
  triggerActionWorkflow,
  rerunActionWorkflow,
} from "@repo/platform/engine/modules/actions/action.service";
import { actionDependencies } from "@repo/platform/engine/modules/actions/action.operations";
import { ActionController } from "@repo/platform/engine/modules/actions/controller";
import { actionControllerPorts } from "@repo/platform/engine/modules/actions/execution";
import { assertActionsTransferReady } from "@repo/platform/engine/modules/actions/lifecycle";
import { enqueueActionWebhook } from "@repo/platform/engine/modules/actions/triggers";
import { startWorkflowJob } from "@repo/platform/engine/modules/jobs/job-workflow";
import { fireDependents, runDueOnceJobs } from "@repo/platform/engine/modules/jobs/job-command";
import { runScheduledJob } from "@repo/platform/engine/modules/jobs/job.service";
import { parseActionWorkflow } from "@repo/platform/engine/modules/actions/workflow";

const source =
  "name: CI\non:\n  push:\n  workflow_dispatch:\njobs:\n  check:\n    runs-on: [self-hosted, linux]\n    steps:\n      - run: echo ok\n";

describe("actions under disabled Dify profile", () => {
  it("blocks new runs, hides approval hint, drains live and finished runs cleanly, and skips disabled workflow jobs", async () => {
    const owner = await seedOwner();
    const authority: ExecutionAuthority = {
      version: 1,
      userId: owner.userId,
      organizationId: owner.orgId,
      token: null,
      restrictions: null,
    };
    const ctx = await resolveExecutionAuthority(authority, "actions-disabled-test");
    const plan = await parseActionWorkflow(source);
    const serverId = await seedServer(owner.orgId);
    const runner = await repos.actions.saveRunner({
      id: generateId("arunner"),
      organizationId: owner.orgId,
      serverId,
      cloudPoolId: null,
      name: "Test runner",
      config: { mode: "native", labels: ["self-hosted", "linux"] } as never,
      capabilities: { docker: true, git: true, node: true } as never,
      enabled: true,
      checkedAt: new Date(),
      error: null,
    });
    const localWorkflow = await repos.actions.saveWorkflow({
      id: generateId("awf"),
      organizationId: owner.orgId,
      name: "Local CI",
      owner: "acme",
      repo: "app",
      path: ".github/workflows/ci.yml",
      ref: "main",
      source,
      definition: plan,
      runnerIds: [runner.id],
      authority,
    });
    const githubWorkflow = await repos.actions.saveWorkflow({
      id: generateId("awf"),
      organizationId: owner.orgId,
      controller: "github",
      githubWorkflowId: "999",
      name: "GitHub CI",
      owner: "acme",
      repo: "app",
      path: ".github/workflows/gh.yml",
      ref: "main",
      source: null,
      definition: plan,
      runnerIds: [runner.id],
      authority,
    });

    await expect(
      triggerActionWorkflow(ctx, localWorkflow, {
        eventName: "workflow_dispatch",
        key: generateId("key"),
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      triggerActionWorkflow(ctx, githubWorkflow, {
        eventName: "workflow_dispatch",
        key: generateId("key"),
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });

    await db.insert(schema.gitInstallation).values({
      id: generateId("inst"),
      userId: owner.userId,
      organizationId: owner.orgId,
      installationId: 4242,
      owner: "acme",
      ownerType: "Organization",
    });
    await enqueueActionWebhook(
      "push",
      {
        installation: { id: 4242 },
        repository: { id: 1, full_name: "acme/app", default_branch: "main" },
        ref: "refs/heads/main",
        after: "a".repeat(40),
      },
      "delivery-disabled-1",
      [owner.orgId],
    );
    expect(await repos.actions.pendingDeliveries(new Date())).toEqual([]);

    const baseRun = {
      organizationId: owner.orgId,
      workflowId: localWorkflow.id,
      source,
      plan,
      configuration: {
        owner: "acme",
        repo: "app",
        path: localWorkflow.path,
        defaultBranch: "main",
        runnerIds: [runner.id],
        variables: {},
        secrets: {},
        workflowVersion: localWorkflow.updatedAt.toISOString(),
      },
      authority,
      revision: "a".repeat(40),
      ref: "refs/heads/main",
      eventName: "push",
      event: {},
      actor: "Owner",
    };

    const approvalRun = await repos.actions.createRun({
      ...baseRun,
      id: generateId("arun"),
      idempotencyKey: generateId("key"),
      status: "waiting",
      untrusted: true,
      expandedJobs: ["check"],
    });
    await db.insert(schema.actionJob).values({
      id: generateId("ajob"),
      organizationId: owner.orgId,
      runId: approvalRun.id,
      jobKey: "check",
      matrixIndex: 0,
      spec: {
        jobId: "check",
        name: "check",
        labels: ["self-hosted", "linux"],
        matrix: {},
        strategy: {},
        needs: {},
        timeoutSeconds: 3600,
        maxParallel: 1,
        failFast: false,
        continueOnError: false,
        concurrency: null,
        permissions: {},
        requiresDocker: false,
      },
      status: "queued",
    });

    await expect(
      rerunActionWorkflow(ctx, approvalRun.id, generateId("key")),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    expect((await actionDependencies.resources.getRun(ctx, approvalRun.id)).canApprove).toBe(false);
    await expect(
      actionDependencies.resources.approve(ctx, approvalRun.id, {}),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.updateRepositorySource(ctx, {
        owner: "acme",
        repo: "app",
        path: ".github/workflows/ci.yml",
        ref: "main",
        sha: "a".repeat(40),
        source,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });

    const group = await repos.projectGroup.create({
      organizationId: owner.orgId,
      name: "Policy group",
      slug: `policy-${generateId("g")}`,
    });
    const project = await repos.project.create({
      organizationId: owner.orgId,
      groupId: group.id,
      name: "Policy project",
      slug: `policy-${generateId("p")}`,
    });
    await expect(
      actionDependencies.collection.updateProjectPolicy(ctx, {
        projectId: project.id,
        mode: "actions",
        workflowIds: [localWorkflow.id],
        requiredWorkflowIds: [localWorkflow.id],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.updateProjectPolicy(ctx, {
        projectId: project.id,
        mode: "actions",
        workflowIds: [],
        requiredWorkflowIds: [],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.updateProjectPolicy(ctx, {
        projectId: project.id,
        mode: "manual",
        workflowIds: [localWorkflow.id],
        requiredWorkflowIds: [localWorkflow.id],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.updateProjectPolicy(ctx, {
        projectId: project.id,
        mode: "manual",
        workflowIds: [localWorkflow.id],
        requiredWorkflowIds: [],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.updateProjectPolicy(ctx, {
        projectId: project.id,
        mode: "push",
        workflowIds: [],
        requiredWorkflowIds: [],
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    expect(await repos.actions.projectWorkflows(owner.orgId, project.id)).toHaveLength(0);
    await expect(
      actionDependencies.collection.updateProjectPolicy(ctx, {
        projectId: project.id,
        mode: "manual",
        workflowIds: [],
        requiredWorkflowIds: [],
      }),
    ).resolves.toMatchObject({ mode: "manual", requiredWorkflowIds: [] });

    await expect(
      actionDependencies.collection.create(ctx, {
        name: "Blocked CI",
        owner: "acme",
        repo: "app",
        path: ".github/workflows/blocked.yml",
        ref: "main",
        source,
        runnerIds: [runner.id],
      } as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.importWorkflows(ctx, { workflows: [] } as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.addRunner(ctx, {
        name: "Blocked runner",
        serverId,
        config: { mode: "native", labels: ["self-hosted", "linux"] },
      } as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.inspectDestination(ctx, { serverId }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.collection.enableEmulation(ctx, { serverId }),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.resources.update(ctx, localWorkflow.id, { name: "Renamed" } as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    await expect(
      actionDependencies.resources.updateRunner(ctx, runner.id, { name: "Renamed" } as never),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    const runnerBeforeProbe = await repos.actions.runner(owner.orgId, runner.id);
    await expect(
      actionDependencies.resources.probeRunner(ctx, runner.id),
    ).rejects.toMatchObject({ statusCode: 409, code: "ACTIONS_DISABLED" });
    expect((await repos.actions.runner(owner.orgId, runner.id))?.checkedAt?.getTime()).toBe(
      runnerBeforeProbe?.checkedAt?.getTime(),
    );

    const jobKey = `workflow:${generateId("job")}`;
    const [jobRow] = await db
      .insert(schema.job)
      .values({
        id: generateId("job"),
        key: jobKey,
        label: "Disabled workflow job",
        actionType: "workflow",
        actionConfig: { workflowId: localWorkflow.id, inputs: {}, authority },
        scheduleType: "recurring",
        cronExpression: "*/5 * * * *",
        enabled: true,
      })
      .returning();
    await expect(startWorkflowJob(jobRow!, "manual")).rejects.toMatchObject({
      statusCode: 409,
      code: "ACTIONS_DISABLED",
    });
    await expect(runScheduledJob(jobKey)).resolves.toBeUndefined();
    expect(await repos.actions.runs(owner.orgId, localWorkflow.id)).toHaveLength(1);

    // One-shot and dependent workflow jobs must not block subsequent command jobs.
    const dueAt = new Date(Date.now() - 60_000);
    await db.insert(schema.job).values([
      {
        id: generateId("job"),
        key: `a-workflow-once-${generateId("j")}`,
        label: "A workflow once",
        actionType: "workflow",
        actionConfig: { workflowId: localWorkflow.id, inputs: {}, authority },
        scheduleType: "once",
        runAt: dueAt,
        enabled: true,
      },
      {
        id: generateId("job"),
        key: `z-command-once-${generateId("j")}`,
        label: "Z command once",
        actionType: "command",
        actionConfig: { command: "echo ok", serverIds: [serverId] },
        scheduleType: "once",
        runAt: dueAt,
        enabled: true,
      },
    ]);
    await expect(runDueOnceJobs()).resolves.toEqual({ fired: 1 });
    expect(await repos.actions.runs(owner.orgId, localWorkflow.id)).toHaveLength(1);

    const parentKey = `parent-cmd-${generateId("j")}`;
    const cmdDepKey = `z-command-dep-${generateId("j")}`;
    await db.insert(schema.job).values([
      {
        id: generateId("job"),
        key: parentKey,
        label: "Parent command",
        actionType: "command",
        actionConfig: { command: "echo parent", serverIds: [serverId] },
        scheduleType: "recurring",
        cronExpression: "0 * * * *",
        enabled: true,
      },
      {
        id: generateId("job"),
        key: `a-workflow-dep-${generateId("j")}`,
        label: "A workflow dep",
        actionType: "workflow",
        actionConfig: { workflowId: localWorkflow.id, inputs: {}, authority },
        scheduleType: "dependency",
        dependsOn: [parentKey],
        enabled: true,
      },
      {
        id: generateId("job"),
        key: cmdDepKey,
        label: "Z command dep",
        actionType: "command",
        actionConfig: { command: "echo child", serverIds: [serverId] },
        scheduleType: "dependency",
        dependsOn: [parentKey],
        enabled: true,
      },
    ]);
    const parentRun = await repos.jobRun.start({
      jobId: parentKey,
      kind: "custom",
      trigger: "manual",
      serverId,
      serverIds: [serverId],
    });
    await repos.jobRun.finish(parentRun.id, { status: "success", summary: { exitCode: 0 } });
    await expect(fireDependents(parentKey, owner.orgId, parentRun.id)).resolves.toBeUndefined();
    expect(await repos.jobRun.listRecent({ jobId: cmdDepKey, limit: 5 })).toHaveLength(1);
    expect(await repos.actions.runs(owner.orgId, localWorkflow.id)).toHaveLength(1);

    // Pre-upgrade running local run must cancel and clean up the live worker before settling.
    const runningRun = await repos.actions.createRun({
      ...baseRun,
      id: generateId("arun"),
      idempotencyKey: generateId("key"),
      status: "running",
      startedAt: new Date(),
      expandedJobs: ["check"],
    });
    const runningJobId = generateId("ajob");
    await db.insert(schema.actionJob).values({
      id: runningJobId,
      organizationId: owner.orgId,
      runId: runningRun.id,
      jobKey: "check",
      matrixIndex: 0,
      runnerId: runner.id,
      workerStartedAt: new Date(),
      startedAt: new Date(),
      spec: {
        jobId: "check",
        name: "check",
        labels: ["self-hosted", "linux"],
        matrix: {},
        strategy: {},
        needs: {},
        timeoutSeconds: 3600,
        maxParallel: 1,
        failFast: false,
        continueOnError: false,
        concurrency: null,
        permissions: {},
        requiresDocker: false,
      },
      status: "running",
    });

    // Pre-upgrade already-finished run must preserve its real status even after cancel is called.
    const finishedAt = new Date();
    const finishedRun = await repos.actions.createRun({
      ...baseRun,
      id: generateId("arun"),
      idempotencyKey: generateId("key"),
      status: "success",
      startedAt: finishedAt,
      finishedAt,
      expandedJobs: ["check"],
    });
    await db.insert(schema.actionJob).values({
      id: generateId("ajob"),
      organizationId: owner.orgId,
      runId: finishedRun.id,
      jobKey: "check",
      matrixIndex: 0,
      runnerId: runner.id,
      workerStartedAt: null,
      startedAt: finishedAt,
      finishedAt,
      spec: {
        jobId: "check",
        name: "check",
        labels: ["self-hosted", "linux"],
        matrix: {},
        strategy: {},
        needs: {},
        timeoutSeconds: 3600,
        maxParallel: 1,
        failFast: false,
        continueOnError: false,
        concurrency: null,
        permissions: {},
        requiresDocker: false,
      },
      status: "success",
    });

    expect(await repos.actions.unsettledRunCount()).toBe(3);
    await actionDependencies.resources.cancel(ctx, runningRun.id);
    const afterCancelRunning = await repos.actions.run(owner.orgId, runningRun.id);
    expect(afterCancelRunning?.cancelRequestedAt).not.toBeNull();
    expect(afterCancelRunning?.settledAt).toBeNull();

    await actionDependencies.resources.cancel(ctx, finishedRun.id);
    expect((await repos.actions.run(owner.orgId, finishedRun.id))?.status).toBe("success");

    const workerCancel = vi.fn().mockResolvedValue(undefined);
    const workerClean = vi.fn().mockResolvedValue(undefined);
    const workerInspect = vi
      .fn()
      .mockResolvedValueOnce({ state: "running", events: [], hasMore: false })
      .mockResolvedValue({
        state: "finished",
        events: [],
        hasMore: false,
        result: { conclusion: "cancelled", outputs: {}, steps: {} },
      });
    const cleanup = vi.fn().mockResolvedValue(true);
    const controller = new ActionController({
      ...actionControllerPorts,
      open: async () => ({
        worker: { inspect: workerInspect, start: vi.fn(), cancel: workerCancel, clean: workerClean },
        binary: "/bin/worker",
        directory: "/tmp/worker",
        release: async () => {},
      }),
      cleanup,
      check: async () => ({ id: null, error: null, unavailable: true }),
    });

    await controller.tick();
    expect(workerCancel).toHaveBeenCalledOnce();
    expect((await repos.actions.run(owner.orgId, runningRun.id))?.settledAt).toBeNull();
    expect((await repos.actions.run(owner.orgId, finishedRun.id))?.status).toBe("success");
    expect((await repos.actions.run(owner.orgId, finishedRun.id))?.settledAt).not.toBeNull();

    // Wait briefly so updated rows are eligible in subsequent ticks if needed, then finish draining.
    await db
      .update(schema.actionRun)
      .set({ updatedAt: new Date(Date.now() - 10_000) })
      .where(eq(schema.actionRun.organizationId, owner.orgId));
    await controller.tick();
    await controller.tick();

    expect(workerClean).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledTimes(2);

    const drainedApproval = await repos.actions.run(owner.orgId, approvalRun.id);
    expect(drainedApproval?.status).toBe("cancelled");
    expect(drainedApproval?.settledAt).not.toBeNull();

    const drainedRunning = await repos.actions.run(owner.orgId, runningRun.id);
    expect(drainedRunning?.status).toBe("cancelled");
    expect(drainedRunning?.settledAt).not.toBeNull();

    const drainedFinished = await repos.actions.run(owner.orgId, finishedRun.id);
    expect(drainedFinished?.status).toBe("success");
    expect(drainedFinished?.settledAt).not.toBeNull();

    expect(await repos.actions.unsettledRunCount()).toBe(0);
    await expect(assertActionsTransferReady()).resolves.toBeUndefined();
    await expect(actionDependencies.resources.remove(ctx, localWorkflow.id)).resolves.toEqual({
      success: true,
    });
    await expect(actionDependencies.resources.removeRunner(ctx, runner.id)).resolves.toEqual({
      success: true,
    });
  });
});
