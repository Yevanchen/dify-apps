import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDatabase,
  createRepositories,
  eq,
  schema,
  type DatabaseConnection,
} from "@repo/db/factory";
import { generateId } from "@repo/core";
import type { ExecutionContext } from "../../../context";
import type { GitHubActionsApi, GitHubWorkflowRun } from "./github-api";
const h = vi.hoisted(() => ({
  repo: null as any,
  source: vi.fn(),
  completed: vi.fn(),
  api: null as any,
}));
vi.mock("@repo/db", async () => ({
  ...(await vi.importActual("@repo/db/factory")),
  githubActionRunId: (org: string, id: string, attempt: number) => `${org}-${id}-${attempt}`,
  githubActionJobId: (org: string, id: string) => `${org}-job-${id}`,
  repos: {
    get actions() {
      return h.repo;
    },
  },
}));
vi.mock("../github/github.service", () => ({ getFileContent: h.source }));
vi.mock("../github/github.auth", () => ({ getUserStatus: vi.fn() }));
vi.mock("./github-api", () => ({
  GitHubActionsApi: class {
    constructor() {
      return h.api;
    }
  },
}));
vi.mock("./access", () => ({ authorizeActionWorkflow: async () => {} }));
vi.mock("../../lib/execution-authority", () => ({ resolveExecutionAuthority: vi.fn() }));
vi.mock("./notifications", () => ({
  completeActionRun: h.completed,
  prepareActionRunCompletion: async (run: any, notify: boolean) => ({
    hasDeliveries: true,
    enqueue: async () => {
      await h.completed(run, notify);
    },
    afterCommit: async () => {},
  }),
}));
import { resolveExecutionAuthority } from "../../lib/execution-authority";
import {
  reconcileUnsettledGitHubRuns,
  synchronizeGitHubRun,
  synchronizeGitHubWorkflow,
  resolveGitHubRunRef,
} from "./github-sync";
let connection: DatabaseConnection;
beforeAll(async () => {
  connection = await createDatabase({ driver: "pglite", dataDir: "memory://" });
  h.repo = createRepositories(connection.db, { encrypt: (v) => v, decrypt: (v) => v }).actions;
}, 60000);
afterAll(async () => {
  await connection?.close();
});
beforeEach(() => {
  vi.clearAllMocks();
  h.completed.mockResolvedValue(undefined);
});
async function fixture() {
  const org = generateId("org");
  await connection.db.insert(schema.organization).values({ id: org, name: org });
  const source =
    "name: CI\non: workflow_dispatch\njobs:\n  build:\n    runs-on: [self-hosted, openship, macos]\n    steps:\n      - if: runner.os == 'Linux'\n        uses: docker://alpine:3.22\n      - run: echo test\n";
  h.source.mockResolvedValue({ content: source });
  const workflow = await h.repo.saveWorkflow({
    id: generateId("wf"),
    organizationId: org,
    controller: "github",
    githubWorkflowId: "1",
    owner: "owner",
    repo: "test",
    name: "CI",
    path: ".github/workflows/ci.yml",
    ref: "main",
    source: null,
    definition: { name: "CI", triggers: { workflow_dispatch: {} }, jobs: [] },
    runnerIds: [],
    authority: {
      version: 1,
      userId: "owner",
      organizationId: org,
      token: null,
      restrictions: null,
    },
  });
  const now = new Date().toISOString();
  const remote: GitHubWorkflowRun = {
    id: 10,
    workflow_id: 1,
    run_number: 1,
    run_attempt: 1,
    head_sha: "a".repeat(40),
    head_branch: "main",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    path: workflow.path,
    html_url: "https://github.com/owner/test/actions/runs/10",
    created_at: now,
    updated_at: now,
    run_started_at: now,
    actor: { login: "owner" },
    repository: { id: 1, full_name: "owner/test", default_branch: "main" },
    head_repository: { id: 1, full_name: "owner/test" },
  };
  const jobs = vi.fn().mockResolvedValue([
    {
      id: 20,
      run_id: 10,
      run_attempt: 1,
      name: "build",
      status: "completed",
      conclusion: "success",
      head_sha: remote.head_sha,
      html_url: "https://github.com/owner/test/actions/runs/10/job/20",
      check_run_url: "https://api.github.com/repos/owner/test/check-runs/30",
      started_at: now,
      completed_at: now,
      runner_id: 40,
      runner_name: "openship-worker",
      labels: ["self-hosted", "openship", "macos"],
      steps: [
        {
          number: 1,
          name: "Conditional Docker action",
          status: "completed",
          conclusion: "skipped",
        },
      ],
    },
  ]);
  const api = {
    jobs,
    matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
  } as unknown as GitHubActionsApi;
  return { org, workflow, remote, api, jobs, ctx: { organizationId: org } as ExecutionContext };
}
describe("authoritative GitHub results", () => {
  it("mirrors the real Check ID and leaves conditional execution to GitHub", async () => {
    const f = await fixture();
    const run = await synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api);
    const [job] = await h.repo.jobs(f.org, run.id);
    expect(run.status).toBe("success");
    expect(run.settledAt).toBeTruthy();
    expect(job.checkRunId).toBe("30");
    expect(job.spec.requiresDocker).toBe(false);
    expect(job.github.steps[0].conclusion).toBe("skipped");
    expect(h.completed).toHaveBeenCalledWith(expect.objectContaining({ id: run.id }), true);
  });
  it("rejects another repository, attempt or commit before storing success", async () => {
    const f = await fixture();
    await expect(
      synchronizeGitHubRun(
        f.ctx,
        f.workflow,
        { ...f.remote, repository: { id: 2, full_name: "other/repo" } },
        f.api,
      ),
    ).rejects.toMatchObject({ code: "ACTIONS_GITHUB_IDENTITY_MISMATCH" });
    const job = (await f.jobs())[0];
    f.jobs.mockResolvedValue([{ ...job, run_attempt: 2 }]);
    await expect(synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api)).rejects.toMatchObject({
      code: "ACTIONS_GITHUB_IDENTITY_MISMATCH",
    });
    expect(await h.repo.runs(f.org)).toHaveLength(0);
  });
  it("retries completion after an outbox failure and does not notify imported history", async () => {
    const f = await fixture();
    h.completed.mockRejectedValueOnce(new Error("notification queue unavailable"));
    await expect(synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api)).rejects.toThrow(
      "notification queue unavailable",
    );
    const [pending] = await h.repo.runs(f.org);
    expect(pending.settledAt).toBeNull();
    const saved = await synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api);
    expect(saved.settledAt).toBeTruthy();
    await synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api);
    expect(h.completed).toHaveBeenCalledTimes(2);
    const history = await fixture();
    await synchronizeGitHubRun(
      history.ctx,
      history.workflow,
      { ...history.remote, created_at: new Date(0).toISOString() },
      history.api,
    );
    expect(h.completed).toHaveBeenLastCalledWith(expect.anything(), false);
  });
  it("does not treat ambiguous branch/tag names or pull requests as branch approvals", async () => {
    const f = await fixture();
    vi.mocked(f.api.matchingRefs).mockResolvedValue(["refs/heads/main", "refs/tags/main"]);
    expect(await resolveGitHubRunRef(f.remote, f.api)).toBe("refs/unknown/main");
    expect(
      await resolveGitHubRunRef(
        { ...f.remote, event: "pull_request", pull_requests: [{ number: 3 }] },
        f.api,
      ),
    ).toBe("refs/pull/3/merge");
  });
  it("links scheduled Jobs and retries their completion without dispatching another workflow", async () => {
    const f = await fixture();
    const sourceJob = { key: "nightly", label: "Nightly", trigger: "schedule" };
    const receipt = await h.repo.beginGitHubCommand({
      id: generateId("cmd"),
      organizationId: f.org,
      workflowId: f.workflow.id,
      idempotencyKey: "timer",
      requestHash: "request",
      sourceJob,
    });
    await h.repo.finishGitHubCommand(f.org, receipt.command.id, {
      state: "accepted",
      remoteRunId: "10",
      remoteAttempt: 1,
      error: null,
    });
    h.completed.mockRejectedValueOnce(new Error("dependent temporarily unavailable"));
    await expect(synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api)).rejects.toThrow(
      "dependent temporarily unavailable",
    );
    const [pending] = await h.repo.runs(f.org);
    expect(pending.settledAt).toBeNull();
    expect(pending.configuration.sourceJob).toEqual(sourceJob);
    const complete = await synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api);
    expect(complete.settledAt).toBeTruthy();
    expect(h.completed).toHaveBeenCalledTimes(2);
    expect(await h.repo.runs(f.org)).toHaveLength(1);
  });

  it.each(["pull_request", "pull_request_target"])(
    "uses the recorded base revision for %s without following moving refs",
    async (event) => {
      const f = await fixture();
      const sha = "b".repeat(40);
      if (event === "pull_request") h.source.mockRejectedValueOnce({ status: 404 });
      const run = await synchronizeGitHubRun(
        f.ctx,
        f.workflow,
        { ...f.remote, event, pull_requests: [{ number: 3, base: { sha } }] },
        f.api,
      );
      expect(run.status).toBe("success");
      expect(h.source.mock.calls.map((call) => call[4].branch)).toEqual(
        event === "pull_request" ? [f.remote.head_sha, sha] : [sha],
      );
    },
  );
  it("mirrors jobs without attributing the current YAML to a closed PR", async () => {
    const f = await fixture();
    h.source.mockRejectedValueOnce({ statusCode: 404 });
    const run = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, event: "pull_request", pull_requests: [] },
      f.api,
    );
    expect(h.source).toHaveBeenCalledTimes(1);
    expect(run.source).toBe("");
    expect(run.plan.jobs).toMatchObject([{ name: "build", needs: [] }]);
    expect(run.status).toBe("success");
  });
  it("propagates a jobs API 404 even when the source exists", async () => {
    const f = await fixture();
    const failure = Object.assign(new Error("Jobs unavailable"), { status: 404 });
    f.jobs.mockRejectedValueOnce(failure);
    h.api = { runs: vi.fn().mockResolvedValue([f.remote]), jobs: f.jobs };
    await expect(synchronizeGitHubWorkflow(f.ctx, f.workflow)).rejects.toBe(failure);
  });
  it("propagates permission errors without trying another revision", async () => {
    const f = await fixture();
    const failure = Object.assign(new Error("Forbidden"), { status: 403 });
    h.source.mockRejectedValueOnce(failure);
    await expect(
      synchronizeGitHubRun(
        f.ctx,
        f.workflow,
        { ...f.remote, event: "pull_request", pull_requests: [{ number: 3, base: { sha: "b".repeat(40) } }] },
        f.api,
      ),
    ).rejects.toBe(failure);
    expect(h.source).toHaveBeenCalledTimes(1);
  });
  it("does not let one unfetchable run abort syncing the remaining runs", async () => {
    const f = await fixture();
    const source = (await h.source()).content;
    const notFound = Object.assign(new Error("GitHub API error (404): Not Found"), {
      status: 404,
    });
    h.source.mockRejectedValueOnce(notFound).mockResolvedValueOnce({ content: source });
    const good = {
      ...f.remote,
      id: 11,
      html_url: "https://github.com/owner/test/actions/runs/11",
    };
    const job = (await f.jobs())[0];
    f.jobs.mockImplementation(async (id: string) => [
      {
        ...job,
        id: 20 + Number(id),
        run_id: Number(id),
        html_url: `https://github.com/owner/test/actions/runs/${id}/job/${20 + Number(id)}`,
        check_run_url: `https://api.github.com/repos/owner/test/check-runs/${30 + Number(id)}`,
      },
    ]);
    h.api = {
      runs: vi.fn().mockResolvedValue([f.remote, good]),
      jobs: f.jobs,
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    await synchronizeGitHubWorkflow(f.ctx, f.workflow);
    const runs = await h.repo.runs(f.org);
    expect(runs).toHaveLength(1);
    expect(runs[0].github.id).toBe("11");
  });
  it("drains only existing unsettled GitHub runs without listing repository runs", async () => {
    const f = await fixture();
    const settledBefore = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    expect(settledBefore.settledAt).toBeNull();
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    const listRuns = vi.fn();
    const later = new Date(Date.now() + 60_000).toISOString();
    const completed = { ...f.remote, status: "completed", conclusion: "success", updated_at: later };
    const job = (await f.jobs())[0];
    const completedJob = { ...job, status: "completed", conclusion: "success", completed_at: later };
    const attempt = vi.fn().mockResolvedValue(completed);
    h.api = {
      runs: listRuns,
      attempt,
      jobs: vi.fn().mockResolvedValue([completedJob]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    await reconcileUnsettledGitHubRuns();
    expect(listRuns).not.toHaveBeenCalled();
    expect(attempt).toHaveBeenCalledWith(String(f.remote.id), f.remote.run_attempt);
    const after = await h.repo.run(f.org, settledBefore.id);
    expect(after?.status).toBe("success");
    expect(after?.settledAt).not.toBeNull();
  });

  it("settles permanent 404 runs, drains past 50 missing runs, and backs off failing workflows", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const validSource = (await h.source()).content;
    const seededIds: string[] = [];
    for (let i = 1; i <= 51; i++) {
      const id = String(1000 + i);
      const runId = `${f.org}-${id}-1`;
      seededIds.push(runId);
      await h.repo.upsertGitHubRun(
        f.workflow,
        {
          id: runId,
          organizationId: f.org,
          workflowId: f.workflow.id,
          controller: "github",
          number: i,
          attempt: 1,
          idempotencyKey: `gh:${id}:1`,
          source: validSource,
          plan: f.workflow.definition,
          authority: f.workflow.authority,
          configuration: {
            owner: "owner",
            repo: "test",
            path: f.workflow.path,
            defaultBranch: "main",
            runnerIds: [],
            variables: {},
            secrets: {},
          },
          revision: "a".repeat(40),
          ref: "refs/heads/main",
          eventName: "workflow_dispatch",
          event: {},
          actor: "owner",
          status: "running",
          github: {
            id,
            workflowId: "1",
            url: `https://github.com/owner/test/actions/runs/${id}`,
            status: "in_progress",
            conclusion: null,
            updatedAt: new Date(1000 * i).toISOString(),
          },
        },
        [],
      );
    }

    // Second workflow whose auth fails must back off without starving the healthy workflow.
    const badOrg = generateId("org");
    await connection.db.insert(schema.organization).values({ id: badOrg, name: badOrg });
    const badWf = await h.repo.saveWorkflow({
      id: generateId("wf"),
      organizationId: badOrg,
      controller: "github",
      githubWorkflowId: "2",
      owner: "bad",
      repo: "repo",
      name: "Bad",
      path: ".github/workflows/bad.yml",
      ref: "main",
      source: null,
      definition: f.workflow.definition,
      runnerIds: [],
      authority: { version: 1, userId: "owner", organizationId: badOrg, token: null, restrictions: null },
    });
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(-5000) })
      .where(eq(schema.actionWorkflow.id, badWf.id));
    await h.repo.upsertGitHubRun(
      badWf,
      {
        id: `${badOrg}-9999-1`,
        organizationId: badOrg,
        workflowId: badWf.id,
        controller: "github",
        number: 1,
        attempt: 1,
        idempotencyKey: "gh:9999:1",
        source: "on: workflow_dispatch",
        plan: badWf.definition,
        authority: badWf.authority,
        configuration: {
          owner: "bad",
          repo: "repo",
          path: badWf.path,
          defaultBranch: "main",
          runnerIds: [],
          variables: {},
          secrets: {},
        },
        revision: "a".repeat(40),
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        event: {},
        actor: "owner",
        status: "running",
        github: {
          id: "9999",
          workflowId: "2",
          url: "https://github.com/bad/repo/actions/runs/9999",
          status: "in_progress",
          conclusion: null,
          updatedAt: new Date().toISOString(),
        },
      },
      [],
    );

    vi.mocked(resolveExecutionAuthority)
      .mockRejectedValueOnce(Object.assign(new Error("Forbidden"), { status: 403 }))
      .mockResolvedValue(f.ctx);
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    const attempt = vi.fn(async (id: string) => {
      if (id === "1051") {
        return {
          ...f.remote,
          id: 1051,
          run_number: 51,
          run_attempt: 1,
          status: "completed",
          conclusion: "success",
          updated_at: later,
          html_url: "https://github.com/owner/test/actions/runs/1051",
        };
      }
      throw Object.assign(new Error("Not Found"), { status: 404 });
    });
    h.api = {
      runs: vi.fn(),
      attempt,
      jobs: vi.fn().mockImplementation(async (id: string) => [
        {
          ...job,
          id: 5000 + Number(id),
          run_id: Number(id),
          status: "completed",
          conclusion: "success",
          completed_at: later,
          html_url: `https://github.com/owner/test/actions/runs/${id}/job/${5000 + Number(id)}`,
          check_run_url: `https://api.github.com/repos/owner/test/check-runs/${6000 + Number(id)}`,
        },
      ]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };

    const before = Date.now();
    await reconcileUnsettledGitHubRuns();
    const badAfter = await h.repo.workflow(badOrg, badWf.id);
    expect(badAfter!.syncAfter.getTime()).toBeGreaterThan(before + 30_000);
    const firstCalls = attempt.mock.calls.length;
    expect(firstCalls).toBe(50);

    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    await reconcileUnsettledGitHubRuns();
    expect(attempt.mock.calls.length).toBe(51);
    expect(attempt.mock.calls[50]).toEqual(["1051", 1]);
    const lastRun = await h.repo.run(f.org, seededIds[50]!);
    expect(lastRun?.status).toBe("success");
    expect(lastRun?.settledAt).not.toBeNull();
  });

  it("rejects mismatched GitHub attempt responses without importing a new run", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const initial = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn().mockResolvedValue({
        ...f.remote,
        run_attempt: 2,
        status: "completed",
        conclusion: "success",
        updated_at: new Date(Date.now() + 60_000).toISOString(),
      }),
      jobs: f.jobs,
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    await reconcileUnsettledGitHubRuns();
    const runs = await h.repo.runs(f.org);
    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(initial.id);
    expect(runs[0].settledAt).toBeNull();
  });

  it("uses the workflow sync lease so concurrent drain sweeps do not double-poll", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const initial = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    const attempt = vi.fn(async () => {
      await gate;
      return { ...f.remote, status: "completed", conclusion: "success", updated_at: later };
    });
    h.api = {
      runs: vi.fn(),
      attempt,
      jobs: vi.fn().mockResolvedValue([{ ...job, status: "completed", conclusion: "success", completed_at: later }]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const both = Promise.all([reconcileUnsettledGitHubRuns(), reconcileUnsettledGitHubRuns()]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    release();
    await both;
    expect(attempt).toHaveBeenCalledOnce();
    expect((await h.repo.run(f.org, initial.id))?.settledAt).not.toBeNull();
  });

  it("does not settle an in-progress run when only the jobs endpoint returns 404", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const initial = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn().mockResolvedValue({
        ...f.remote,
        status: "in_progress",
        conclusion: null,
        updated_at: new Date(Date.now() + 60_000).toISOString(),
      }),
      jobs: vi.fn().mockRejectedValue(Object.assign(new Error("Jobs 404"), { status: 404 })),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    await reconcileUnsettledGitHubRuns();
    const after = await h.repo.run(f.org, initial.id);
    expect(after?.status).toBe("running");
    expect(after?.settledAt).toBeNull();
  });

  it("fences late 404 writes after a workflow sync lease is lost to another replica", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const initial = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    let rejectAttempt!: (err: unknown) => void;
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn(
        () =>
          new Promise((_resolve, reject) => {
            rejectAttempt = reject;
          }),
      ),
      jobs: f.jobs,
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const sweepA = reconcileUnsettledGitHubRuns();
    await new Promise((resolve) => setTimeout(resolve, 25));
    // Simulate lease expiry and Replica B claiming the workflow.
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0), syncLeaseUntil: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const claimedB = await h.repo.claimGitHubSync(f.org, f.workflow.id, "replica-b", false);
    expect(claimedB).toBeTruthy();
    rejectAttempt(Object.assign(new Error("Not Found"), { status: 404 }));
    await sweepA;
    const after = await h.repo.run(f.org, initial.id);
    expect(after?.status).toBe("running");
    expect(after?.settledAt).toBeNull();
  });

  it("rotates failing runs so healthy runs in the same workflow still drain", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const validSource = (await h.source()).content;
    const badRunId = `${f.org}-10-1`;
    const goodRunId = `${f.org}-11-1`;
    for (const [num, id] of [
      [1, "10"],
      [2, "11"],
    ] as const) {
      await h.repo.upsertGitHubRun(
        f.workflow,
        {
          id: `${f.org}-${id}-1`,
          organizationId: f.org,
          workflowId: f.workflow.id,
          controller: "github",
          number: num,
          attempt: 1,
          idempotencyKey: `gh:${id}:1`,
          source: validSource,
          plan: f.workflow.definition,
          authority: f.workflow.authority,
          configuration: {
            owner: "owner",
            repo: "test",
            path: f.workflow.path,
            defaultBranch: "main",
            runnerIds: [],
            variables: {},
            secrets: {},
          },
          revision: "a".repeat(40),
          ref: "refs/heads/main",
          eventName: "workflow_dispatch",
          event: {},
          actor: "owner",
          status: "running",
          github: {
            id,
            workflowId: "1",
            url: `https://github.com/owner/test/actions/runs/${id}`,
            status: "in_progress",
            conclusion: null,
            updatedAt: new Date(1000 * num).toISOString(),
          },
        },
        [],
      );
    }
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn(async (id: string) => {
        if (id === "10") throw Object.assign(new Error("Bad upstream payload"), { status: 422 });
        return {
          ...f.remote,
          id: 11,
          run_number: 2,
          run_attempt: 1,
          status: "completed",
          conclusion: "success",
          updated_at: later,
          html_url: "https://github.com/owner/test/actions/runs/11",
        };
      }),
      jobs: vi.fn().mockResolvedValue([
        {
          ...job,
          id: 211,
          run_id: 11,
          status: "completed",
          conclusion: "success",
          completed_at: later,
          html_url: "https://github.com/owner/test/actions/runs/11/job/211",
          check_run_url: "https://api.github.com/repos/owner/test/check-runs/311",
        },
      ]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    await reconcileUnsettledGitHubRuns();
    expect((await h.repo.run(f.org, badRunId))?.settledAt).toBeNull();
    const good = await h.repo.run(f.org, goodRunId);
    expect(good?.status).toBe("success");
    expect(good?.settledAt).not.toBeNull();
  });

  it("preserves finished status and retries completeActionRun before settling a 404 run", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    h.completed.mockRejectedValueOnce(new Error("outbox temporarily unavailable"));
    await expect(synchronizeGitHubRun(f.ctx, f.workflow, f.remote, f.api)).rejects.toThrow(
      "outbox temporarily unavailable",
    );
    const [finished] = await h.repo.runs(f.org);
    expect(finished).toBeTruthy();
    expect(finished!.status).toBe("success");
    expect(finished!.finishedAt).not.toBeNull();
    expect(finished!.settledAt).toBeNull();

    vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 })),
      jobs: f.jobs,
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    // First 404 sweep: completeActionRun fails again -> must remain unsettled with status "success".
    h.completed.mockRejectedValueOnce(new Error("still unavailable"));
    await reconcileUnsettledGitHubRuns();
    const afterFail = await h.repo.run(f.org, finished.id);
    expect(afterFail?.status).toBe("success");
    expect(afterFail?.settledAt).toBeNull();

    // Second 404 sweep: completeActionRun succeeds -> settles while preserving "success".
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    h.completed.mockResolvedValueOnce(undefined);
    await reconcileUnsettledGitHubRuns();
    const afterOk = await h.repo.run(f.org, finished.id);
    expect(afterOk?.status).toBe("success");
    expect(afterOk?.settledAt).not.toBeNull();
    expect(h.completed).toHaveBeenCalledTimes(3);
  });

  it("fences synchronizeGitHubRun writes and completion when workflow sync lease is lost waiting for jobs", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const initial = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    let resolveJobs!: (value: unknown) => void;
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn().mockResolvedValue({
        ...f.remote,
        status: "completed",
        conclusion: "success",
        updated_at: later,
      }),
      jobs: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveJobs = resolve;
          }),
      ),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const sweepA = reconcileUnsettledGitHubRuns();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0), syncLeaseUntil: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    expect(await h.repo.claimGitHubSync(f.org, f.workflow.id, "replica-b", false)).toBeTruthy();
    resolveJobs([
      {
        ...job,
        status: "completed",
        conclusion: "success",
        completed_at: later,
      },
    ]);
    await sweepA;
    const after = await h.repo.run(f.org, initial.id);
    expect(after?.status).toBe("running");
    expect(after?.settledAt).toBeNull();
    expect(h.completed).not.toHaveBeenCalled();
  });

  it("releases the run lease when a 404 arrives after a concurrent update", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const initial = await synchronizeGitHubRun(
      f.ctx,
      f.workflow,
      { ...f.remote, status: "in_progress", conclusion: null },
      f.api,
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValueOnce(f.ctx);
    let rejectAttempt!: (err: unknown) => void;
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn(
        () =>
          new Promise((_resolve, reject) => {
            rejectAttempt = reject;
          }),
      ),
      jobs: f.jobs,
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const sweep = reconcileUnsettledGitHubRuns();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await h.repo.requestGitHubCancel(f.org, initial.id);
    rejectAttempt(Object.assign(new Error("Not Found"), { status: 404 }));
    await sweep;
    const after = await h.repo.run(f.org, initial.id);
    expect(after?.leaseOwner).toBeNull();
    expect(after?.leaseUntil).toBeNull();
  });

  it("rotates a 503 run so the next sweep starts with the healthy run", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const validSource = (await h.source()).content;
    for (const [num, id] of [
      [1, "10"],
      [2, "11"],
    ] as const) {
      await h.repo.upsertGitHubRun(
        f.workflow,
        {
          id: `${f.org}-${id}-1`,
          organizationId: f.org,
          workflowId: f.workflow.id,
          controller: "github",
          number: num,
          attempt: 1,
          idempotencyKey: `gh:${id}:1`,
          source: validSource,
          plan: f.workflow.definition,
          authority: f.workflow.authority,
          configuration: {
            owner: "owner",
            repo: "test",
            path: f.workflow.path,
            defaultBranch: "main",
            runnerIds: [],
            variables: {},
            secrets: {},
          },
          revision: "a".repeat(40),
          ref: "refs/heads/main",
          eventName: "workflow_dispatch",
          event: {},
          actor: "owner",
          status: "running",
          github: {
            id,
            workflowId: "1",
            url: `https://github.com/owner/test/actions/runs/${id}`,
            status: "in_progress",
            conclusion: null,
            updatedAt: new Date(1000 * num).toISOString(),
          },
        },
        [],
      );
    }
    vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    const seen: string[] = [];
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn(async (id: string) => {
        seen.push(id);
        if (id === "10") throw Object.assign(new Error("Service Unavailable"), { status: 503 });
        return {
          ...f.remote,
          id: 11,
          run_number: 2,
          run_attempt: 1,
          status: "completed",
          conclusion: "success",
          updated_at: later,
          html_url: "https://github.com/owner/test/actions/runs/11",
        };
      }),
      jobs: vi.fn().mockResolvedValue([
        {
          ...job,
          id: 211,
          run_id: 11,
          status: "completed",
          conclusion: "success",
          completed_at: later,
          html_url: "https://github.com/owner/test/actions/runs/11/job/211",
          check_run_url: "https://api.github.com/repos/owner/test/check-runs/311",
        },
      ]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    await reconcileUnsettledGitHubRuns();
    expect(seen).toEqual(["10"]);
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    await reconcileUnsettledGitHubRuns();
    expect(seen).toEqual(["10", "11", "10"]);
    expect((await h.repo.run(f.org, `${f.org}-11-1`))?.settledAt).not.toBeNull();
  });

  it("skips completeActionRun in the 404 branch after another replica steals the workflow sync lease", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const finishedAt = new Date();
    const runId = `${f.org}-10-1`;
    await h.repo.upsertGitHubRun(
      f.workflow,
      {
        id: runId,
        organizationId: f.org,
        workflowId: f.workflow.id,
        controller: "github",
        number: 1,
        attempt: 1,
        idempotencyKey: "gh:10:1",
        source: (await h.source()).content,
        plan: f.workflow.definition,
        authority: f.workflow.authority,
        configuration: {
          owner: "owner",
          repo: "test",
          path: f.workflow.path,
          defaultBranch: "main",
          runnerIds: [],
          variables: {},
          secrets: {},
        },
        revision: "a".repeat(40),
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        event: {},
        actor: "owner",
        status: "failure",
        finishedAt,
        settledAt: null,
        github: {
          id: "10",
          workflowId: "1",
          url: "https://github.com/owner/test/actions/runs/10",
          status: "completed",
          conclusion: "failure",
          updatedAt: finishedAt.toISOString(),
        },
      },
      [],
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 })),
      jobs: vi.fn(),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const spy = vi.spyOn(h.repo, "gitHubRunHasAllocations").mockImplementationOnce(async () => {
      await connection.db
        .update(schema.actionWorkflow)
        .set({
          syncLeaseOwner: "replica-b",
          syncLeaseUntil: new Date(Date.now() + 60_000),
        })
        .where(eq(schema.actionWorkflow.id, f.workflow.id));
      return false;
    });
    try {
      await reconcileUnsettledGitHubRuns();
      expect(spy).toHaveBeenCalledOnce();
      expect(h.completed).toHaveBeenCalledTimes(0);
      const saved = await h.repo.run(f.org, runId);
      expect(saved?.settledAt).toBeNull();
      expect(saved?.leaseOwner).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("skips completeActionRun on 404 when another replica steals the run lease (finished and unfinished)", async () => {
    for (const finished of [false, true]) {
      const f = await fixture();
      await connection.db
        .update(schema.actionWorkflow)
        .set({ syncAfter: new Date(0) })
        .where(eq(schema.actionWorkflow.id, f.workflow.id));
      const now = new Date();
      const runId = `${f.org}-10-1`;
      await h.repo.upsertGitHubRun(
        f.workflow,
        {
          id: runId,
          organizationId: f.org,
          workflowId: f.workflow.id,
          controller: "github",
          number: 1,
          attempt: 1,
          idempotencyKey: `gh:10:${finished ? "fin" : "unfin"}`,
          source: (await h.source()).content,
          plan: f.workflow.definition,
          authority: f.workflow.authority,
          configuration: {
            owner: "owner",
            repo: "test",
            path: f.workflow.path,
            defaultBranch: "main",
            runnerIds: [],
            variables: {},
            secrets: {},
          },
          revision: "a".repeat(40),
          ref: "refs/heads/main",
          eventName: "workflow_dispatch",
          event: {},
          actor: "owner",
          status: finished ? "failure" : "running",
          finishedAt: finished ? now : null,
          settledAt: null,
          github: {
            id: "10",
            workflowId: "1",
            url: "https://github.com/owner/test/actions/runs/10",
            status: finished ? "completed" : "in_progress",
            conclusion: finished ? "failure" : null,
            updatedAt: now.toISOString(),
          },
        },
        [],
      );
      vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
      h.api = {
        runs: vi.fn(),
        attempt: vi.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 })),
        jobs: vi.fn(),
        matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
      };
      h.completed.mockClear();
      const origUpdate = h.repo.updateGitHubRunWithSyncLease.bind(h.repo);
      const origClaim = h.repo.claimRun.bind(h.repo);
      const spy = finished
        ? vi.spyOn(h.repo, "claimRun").mockImplementationOnce(async (...args: any[]) => {
            const claimed = await origClaim(...(args as [string, string, string]));
            await connection.db
              .update(schema.actionRun)
              .set({ leaseOwner: "replica-b", leaseUntil: new Date(Date.now() + 60_000) })
              .where(eq(schema.actionRun.id, runId));
            return claimed;
          })
        : vi.spyOn(h.repo, "updateGitHubRunWithSyncLease").mockImplementationOnce(async (...args: any[]) => {
            const updated = await origUpdate(...(args as Parameters<typeof origUpdate>));
            await connection.db
              .update(schema.actionRun)
              .set({ leaseOwner: "replica-b", leaseUntil: new Date(Date.now() + 60_000) })
              .where(eq(schema.actionRun.id, runId));
            return updated;
          });
      try {
        await reconcileUnsettledGitHubRuns();
        expect(h.completed).toHaveBeenCalledTimes(0);
        const saved = await h.repo.run(f.org, runId);
        expect(saved?.settledAt).toBeNull();
        expect(saved?.leaseOwner).toBe("replica-b");
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("blocks upsertGitHubRun during active run lease and skips stale cancelled completion after expiry", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const runId = `${f.org}-10-1`;
    const now = new Date();
    const validSource = (await h.source()).content;
    const baseRun = {
      id: runId,
      organizationId: f.org,
      workflowId: f.workflow.id,
      controller: "github" as const,
      number: 1,
      attempt: 1,
      idempotencyKey: "gh:10:concurrent",
      source: validSource,
      plan: f.workflow.definition,
      authority: f.workflow.authority,
      configuration: {
        owner: "owner",
        repo: "test",
        path: f.workflow.path,
        defaultBranch: "main",
        runnerIds: [],
        variables: {},
        secrets: {},
      },
      revision: "a".repeat(40),
      ref: "refs/heads/main",
      eventName: "workflow_dispatch",
      event: {},
      actor: "owner",
    };
    await h.repo.upsertGitHubRun(
      f.workflow,
      {
        ...baseRun,
        status: "running",
        finishedAt: null,
        settledAt: null,
        github: {
          id: "10",
          workflowId: "1",
          url: "https://github.com/owner/test/actions/runs/10",
          status: "in_progress",
          conclusion: null,
          updatedAt: now.toISOString(),
        },
      },
      [],
    );
    vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 })),
      jobs: vi.fn(),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const origUpdate = h.repo.updateGitHubRunWithSyncLease.bind(h.repo);
    const laterIso = new Date(Date.now() + 60_000).toISOString();
    const successPayload = {
      ...baseRun,
      status: "success" as const,
      finishedAt: new Date(laterIso),
      settledAt: null,
      github: {
        id: "10",
        workflowId: "1",
        url: "https://github.com/owner/test/actions/runs/10",
        status: "completed",
        conclusion: "success",
        updatedAt: laterIso,
      },
    };
    const spy = vi.spyOn(h.repo, "updateGitHubRunWithSyncLease").mockImplementationOnce(async (...args: any[]) => {
      const cancelled = await origUpdate(...(args as Parameters<typeof origUpdate>));
      // Part A: while run lease is active, concurrent upsert must not overwrite cancelled -> success.
      const duringLease = await h.repo.upsertGitHubRun(f.workflow, successPayload, []);
      expect(duringLease.status).toBe("cancelled");
      // Part B: once run lease expires and concurrent upsert commits success, A must skip completeActionRun.
      await connection.db
        .update(schema.actionRun)
        .set({ leaseUntil: new Date(0) })
        .where(eq(schema.actionRun.id, runId));
      const afterExpiry = await h.repo.upsertGitHubRun(f.workflow, successPayload, []);
      expect(afterExpiry.status).toBe("success");
      return cancelled;
    });
    try {
      await reconcileUnsettledGitHubRuns();
      expect(h.completed).toHaveBeenCalledTimes(0);
      const saved = await h.repo.run(f.org, runId);
      expect(saved?.status).toBe("success");
      expect(saved?.settledAt).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("does not settle stale cancelled run when concurrent synchronizeGitHubRun sees an active lease, and clears 404 error on recovery", async () => {
    const f = await fixture();
    const runId = `${f.org}-10-1`;
    const now = new Date();
    const validSource = (await h.source()).content;
    await h.repo.upsertGitHubRun(
      f.workflow,
      {
        id: runId,
        organizationId: f.org,
        workflowId: f.workflow.id,
        controller: "github",
        number: 1,
        attempt: 1,
        idempotencyKey: "gh:10:h10-1",
        source: validSource,
        plan: f.workflow.definition,
        authority: f.workflow.authority,
        configuration: {
          owner: "owner",
          repo: "test",
          path: f.workflow.path,
          defaultBranch: "main",
          runnerIds: [],
          variables: {},
          secrets: {},
        },
        revision: "a".repeat(40),
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        event: {},
        actor: "owner",
        status: "cancelled",
        error: "GitHub workflow run is no longer available on GitHub (404).",
        finishedAt: now,
        settledAt: null,
        github: {
          id: "10",
          workflowId: "1",
          url: "https://github.com/owner/test/actions/runs/10",
          status: "in_progress",
          conclusion: null,
          updatedAt: now.toISOString(),
        },
      },
      [],
    );
    // Simulate Replica A holding an active run lease on the cancelled 404 run.
    expect(await h.repo.claimRun(f.org, runId, "replica-a")).toBeTruthy();

    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    const successApi = {
      runs: vi.fn(),
      attempt: vi.fn(),
      jobs: vi.fn().mockResolvedValue([
        {
          ...job,
          id: 210,
          run_id: 10,
          status: "completed",
          conclusion: "success",
          completed_at: later,
        },
      ]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    } as unknown as GitHubActionsApi;
    const successRemote = {
      ...f.remote,
      id: 10,
      status: "completed",
      conclusion: "success",
      updated_at: later,
    };

    // Replica B runs synchronizeGitHubRun while A holds the lease -> must NOT apply or settle cancelled.
    const duringLease = await synchronizeGitHubRun(f.ctx, f.workflow, successRemote, successApi);
    expect(duringLease.status).toBe("cancelled");
    expect(duringLease.settledAt).toBeNull();
    expect(h.completed).not.toHaveBeenCalled();

    // A fails completion and releases its lease; DB must still be unsettled cancelled.
    await h.repo.releaseRun(f.org, runId, "replica-a");
    expect((await h.repo.run(f.org, runId))?.settledAt).toBeNull();

    // Subsequent sync applies success, clears stale 404 error (L10-1), and settles success.
    const recovered = await synchronizeGitHubRun(f.ctx, f.workflow, successRemote, successApi);
    expect(recovered.status).toBe("success");
    expect(recovered.error).toBeNull();
    expect(recovered.settledAt).not.toBeNull();
    expect(h.completed).toHaveBeenCalledOnce();
    expect(h.completed.mock.calls[0]![0].status).toBe("success");
  });

  it("rolls back settledAt atomically and skips completion when run lease expires before settleGitHubRun", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    const successApi = {
      runs: vi.fn(),
      attempt: vi.fn(),
      jobs: vi.fn().mockResolvedValue([
        { ...job, id: 210, run_id: 10, status: "completed", conclusion: "success", completed_at: later },
      ]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    } as unknown as GitHubActionsApi;
    const successRemote = { ...f.remote, id: 10, status: "completed", conclusion: "success", updated_at: later };
    const origSettle = h.repo.settleGitHubRun.bind(h.repo);
    // Simulate run lease expiring immediately before settleGitHubRun runs (H10-2).
    const expireSpy = vi.spyOn(h.repo, "settleGitHubRun").mockImplementationOnce(async (...args: any[]) => {
      await connection.db
        .update(schema.actionRun)
        .set({ leaseUntil: new Date(0) })
        .where(eq(schema.actionRun.id, args[2]));
      return origSettle(...(args as Parameters<typeof origSettle>));
    });
    try {
      const saved = await synchronizeGitHubRun(f.ctx, f.workflow, successRemote, successApi);
      expect(saved.settledAt).toBeNull();
      expect(h.completed).not.toHaveBeenCalled();
    } finally {
      expireSpy.mockRestore();
    }

    // When transactional outbox enqueue throws, settledAt rolls back to null.
    h.completed.mockRejectedValueOnce(new Error("outbox write failed"));
    await expect(
      synchronizeGitHubRun(f.ctx, f.workflow, successRemote, successApi),
    ).rejects.toThrow("outbox write failed");
    expect((await h.repo.run(f.org, `${f.org}-10-1`))?.settledAt).toBeNull();
  });

  it("continues draining healthy sibling runs after a single-run conflict without locking the workflow lease", async () => {
    const f = await fixture();
    await connection.db
      .update(schema.actionWorkflow)
      .set({ syncAfter: new Date(0) })
      .where(eq(schema.actionWorkflow.id, f.workflow.id));
    const validSource = (await h.source()).content;
    for (const [num, id] of [
      [1, "10"],
      [2, "11"],
    ] as const) {
      await h.repo.upsertGitHubRun(
        f.workflow,
        {
          id: `${f.org}-${id}-1`,
          organizationId: f.org,
          workflowId: f.workflow.id,
          controller: "github",
          number: num,
          attempt: 1,
          idempotencyKey: `gh:${id}:m10-2`,
          source: validSource,
          plan: f.workflow.definition,
          authority: f.workflow.authority,
          configuration: {
            owner: "owner",
            repo: "test",
            path: f.workflow.path,
            defaultBranch: "main",
            runnerIds: [],
            variables: {},
            secrets: {},
          },
          revision: "a".repeat(40),
          ref: "refs/heads/main",
          eventName: "workflow_dispatch",
          event: {},
          actor: "owner",
          status: "running",
          github: {
            id,
            workflowId: "1",
            url: `https://github.com/owner/test/actions/runs/${id}`,
            status: "in_progress",
            conclusion: null,
            updatedAt: new Date(1000 * num).toISOString(),
          },
        },
        [],
      );
    }
    vi.mocked(resolveExecutionAuthority).mockResolvedValue(f.ctx);
    const later = new Date(Date.now() + 60_000).toISOString();
    const job = (await f.jobs())[0];
    h.api = {
      runs: vi.fn(),
      attempt: vi.fn(async (id: string) => ({
        ...f.remote,
        id: Number(id),
        run_number: id === "10" ? 1 : 2,
        run_attempt: 1,
        status: "completed",
        conclusion: "success",
        updated_at: later,
        html_url: `https://github.com/owner/test/actions/runs/${id}`,
      })),
      jobs: vi.fn(async (id: string) => [
        {
          ...job,
          id: id === "10" ? 210 : 211,
          run_id: Number(id),
          status: "completed",
          conclusion: "success",
          completed_at: later,
          html_url: `https://github.com/owner/test/actions/runs/${id}/job/${id === "10" ? 210 : 211}`,
          check_run_url: `https://api.github.com/repos/owner/test/check-runs/${id === "10" ? 310 : 311}`,
        },
      ]),
      matchingRefs: vi.fn().mockResolvedValue(["refs/heads/main"]),
    };
    const origSettle = h.repo.settleGitHubRun.bind(h.repo);
    const conflictSpy = vi.spyOn(h.repo, "settleGitHubRun").mockImplementationOnce(async (...args: any[]) => {
      // Steal run 10's run lease only; workflow sync lease stays valid.
      await connection.db
        .update(schema.actionRun)
        .set({ leaseOwner: "replica-b", leaseUntil: new Date(Date.now() + 60_000) })
        .where(eq(schema.actionRun.id, `${f.org}-10-1`));
      return origSettle(...(args as Parameters<typeof origSettle>));
    });
    try {
      await reconcileUnsettledGitHubRuns();
      expect((await h.repo.run(f.org, `${f.org}-10-1`))?.settledAt).toBeNull();
      expect((await h.repo.run(f.org, `${f.org}-11-1`))?.settledAt).not.toBeNull();
      const [wf] = await connection.db
        .select()
        .from(schema.actionWorkflow)
        .where(eq(schema.actionWorkflow.id, f.workflow.id));
      expect(wf?.syncLeaseOwner).toBeNull();
    } finally {
      conflictSpy.mockRestore();
    }
  });
});
