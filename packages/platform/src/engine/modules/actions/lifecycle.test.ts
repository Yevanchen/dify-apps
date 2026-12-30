import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  actionsEnabled: true,
  deploymentGateTick: vi.fn(),
  pools: vi.fn(),
  schedules: vi.fn(),
  webhookTick: vi.fn(),
  tick: vi.fn(),
  sync: vi.fn(),
  drainGitHub: vi.fn(),
  runners: vi.fn(),
  unsettled: vi.fn(),
  pending: vi.fn(),
  pendingRuns: vi.fn(),
  unsettledGitHubWorkflows: vi.fn(),
  sessions: vi.fn(),
}));
vi.mock("@repo/core", async (original) => {
  const actual = await original<typeof import("@repo/core")>();
  return {
    ...actual,
    isDifyModuleEnabled: (id: string) => (id === "actions" ? state.actionsEnabled : actual.isDifyModuleEnabled(id)),
  };
});
vi.mock("@repo/db", () => ({
  repos: {
    actions: {
      unsettledRunCount: state.unsettled,
      pendingRuns: state.pendingRuns,
      unsettledGitHubWorkflows: state.unsettledGitHubWorkflows,
      runnerSessions: state.sessions,
      pendingActionDeploymentCount: state.pending,
      pruneDeliveries: async () => {},
      pruneRuns: async () => {},
      settleGitHubObserverDeliveries: async () => 0,
    },
  },
}));
vi.mock("../../native/execution-policy", () => ({ nativeJobsEnabled: () => true }));
vi.mock("../../lib/background-work", () => ({
  trackBackgroundWork: (work: Promise<void>) => work,
}));
vi.mock("./deployment-gate", () => ({ actionDeploymentController: { tick: state.deploymentGateTick } }));
vi.mock("./execution", () => ({ actionController: { tick: state.tick } }));
vi.mock("./github-sync", () => ({
  reconcileGitHubWorkflows: state.sync,
  reconcileUnsettledGitHubRuns: state.drainGitHub,
}));
vi.mock("./github-runners", () => ({ reconcileGitHubRunners: state.runners }));
vi.mock("./cloud-runner", () => ({ ensureConfiguredActionPools: state.pools }));
vi.mock("./triggers", () => ({
  dispatchActionSchedules: state.schedules,
  actionWebhookInbox: { tick: state.webhookTick },
}));
vi.mock("./storage", () => ({ actionStorageProtocol: () => ({ sweep: async () => {} }) }));

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  state.actionsEnabled = true;
  state.deploymentGateTick.mockResolvedValue(undefined);
  state.pools.mockResolvedValue(undefined);
  state.schedules.mockResolvedValue(undefined);
  state.webhookTick.mockResolvedValue(undefined);
  state.unsettled.mockResolvedValue(0);
  state.pendingRuns.mockResolvedValue([]);
  state.unsettledGitHubWorkflows.mockResolvedValue([]);
  state.sessions.mockResolvedValue([]);
  // Keep the cold module transform outside the fake-clock shutdown assertion.
  await import("./lifecycle");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Actions controller shutdown", () => {
  async function running() {
    let finish!: () => void;
    state.tick.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const lifecycle = await import("./lifecycle");
    lifecycle.startActionController();
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    expect(state.tick).toHaveBeenCalledOnce();
    return { lifecycle, finish };
  }

  it("keeps admission and requested refreshes running during backfill and drains all loops", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    state.sync.mockImplementation((_signal, requested) => requested ? undefined : blocked);
    const lifecycle = await import("./lifecycle");
    lifecycle.startActionController();
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(6000);
    await vi.dynamicImportSettled();
    const stopping = lifecycle.stopActionController();
    release();
    await stopping;
    expect(state.runners.mock.calls.length).toBeGreaterThan(1);
    expect(state.sync.mock.calls.filter(([, requested]) => !requested)).toHaveLength(1);
    expect(state.sync.mock.calls.filter(([, requested]) => requested).length).toBeGreaterThan(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for runner inspection without starting overlapping sweeps", async () => {
    let finish!: () => void;
    state.runners.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const lifecycle = await import("./lifecycle");
    lifecycle.startActionController();
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(9000);
    await vi.dynamicImportSettled();
    expect(state.runners).toHaveBeenCalledOnce();
    let stopped = false;
    const stopping = lifecycle.stopActionController().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds process shutdown, stops admission, and leaves the remote execution for recovery", async () => {
    const { lifecycle, finish } = await running();
    let stopped = false;
    const stopping = lifecycle.stopActionController(500).then(() => {
      stopped = true;
    });
    expect(state.tick.mock.calls[0]![0].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(499);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    finish();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.tick).toHaveBeenCalledOnce();
  });

  it("waits for full quiescence during an instance move", async () => {
    const { lifecycle, finish } = await running();
    let stopped = false;
    const stopping = lifecycle.stopActionController().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps draining the deployment queue when the actions module is disabled", async () => {
    state.actionsEnabled = false;
    const lifecycle = await import("./lifecycle");
    lifecycle.startActionController();
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    expect(state.deploymentGateTick).toHaveBeenCalledOnce();
    expect(state.tick).not.toHaveBeenCalled();
    expect(state.runners).not.toHaveBeenCalled();
    expect(state.sync).not.toHaveBeenCalled();
    expect(state.drainGitHub).not.toHaveBeenCalled();
    expect(state.pools).not.toHaveBeenCalled();
    expect(state.schedules).not.toHaveBeenCalled();
    expect(state.webhookTick).not.toHaveBeenCalled();
    await lifecycle.stopActionController();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drains pre-upgrade runs and runner sessions when actions are disabled without starting polls or webhooks", async () => {
    state.actionsEnabled = false;
    state.pendingRuns.mockResolvedValue([{ id: "r1", organizationId: "org1" }]);
    state.unsettledGitHubWorkflows.mockResolvedValue([{ id: "wf1", organizationId: "org1" }]);
    state.sessions.mockResolvedValue([{ id: "s1", state: "running" }]);
    const lifecycle = await import("./lifecycle");
    lifecycle.startActionController();
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    expect(state.deploymentGateTick).toHaveBeenCalledOnce();
    expect(state.runners).toHaveBeenCalledOnce();
    expect(state.tick).toHaveBeenCalledOnce();
    expect(state.drainGitHub).toHaveBeenCalledOnce();
    expect(state.sync).not.toHaveBeenCalled();
    expect(state.pools).not.toHaveBeenCalled();
    expect(state.schedules).not.toHaveBeenCalled();
    expect(state.webhookTick).not.toHaveBeenCalled();
    await lifecycle.stopActionController();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps draining local runs even when GitHub runner drain stalls", async () => {
    let release!: () => void;
    state.actionsEnabled = false;
    state.sessions.mockResolvedValue([{ id: "s1", state: "running" }]);
    state.pendingRuns.mockResolvedValue([{ id: "r1", organizationId: "org1" }]);
    state.runners.mockImplementation(
      () => new Promise<void>((resolve) => { release = resolve; }),
    );
    const lifecycle = await import("./lifecycle");
    lifecycle.startActionController();
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(6000);
    await vi.dynamicImportSettled();
    expect(state.runners).toHaveBeenCalledOnce();
    expect(state.tick.mock.calls.length).toBeGreaterThan(1);
    const stopping = lifecycle.stopActionController();
    release();
    await stopping;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses to move active executions or pending cleanup", async () => {
    const { assertActionsTransferReady } = await import("./lifecycle");
    state.unsettled.mockResolvedValue(1);
    await expect(assertActionsTransferReady()).rejects.toMatchObject({
      code: "ACTIONS_INSTANCE_MOVE_BUSY",
    });
    state.unsettled.mockResolvedValue(0);
    state.pending.mockResolvedValue(1);
    await expect(assertActionsTransferReady()).rejects.toMatchObject({
      code: "ACTIONS_INSTANCE_MOVE_BUSY",
    });
    state.pending.mockResolvedValue(0);
    state.sessions.mockResolvedValue([{ id: "github-session", state: "stopping" }]);
    await expect(assertActionsTransferReady()).rejects.toMatchObject({
      code: "ACTIONS_INSTANCE_MOVE_BUSY",
    });
    state.sessions.mockResolvedValue([]);
    await expect(assertActionsTransferReady()).resolves.toBeUndefined();
  });
});
