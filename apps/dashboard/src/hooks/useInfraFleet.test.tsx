// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useInfraFleet } from "./useInfraFleet";

const api = vi.hoisted(() => ({
  listAllContainers: vi.fn(),
  scanAllContainers: vi.fn(),
  applyingContainers: vi.fn(),
  applyAllContainers: vi.fn(),
  getInfraAutoScan: vi.fn(),
}));
vi.mock("@/lib/api/system", () => ({ systemApi: api }));
vi.mock("@/lib/infra-autoscan", () => ({ infraScanStale: () => true, markInfraScanned: vi.fn() }));

const server = { id: "one", projectCount: 1 };
const edge = { component: "edge", behind: true };
const mail = { component: "mail", detail: { down: true } };
let root: Root;
let fleet: ReturnType<typeof useInfraFleet>;

function Harness() {
  fleet = useInfraFleet(true);
  return null;
}
async function render() {
  await act(async () => root.render(<Harness />));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.getInfraAutoScan.mockResolvedValue(false);
  api.listAllContainers.mockResolvedValue([{ server, components: [edge, mail] }]);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("derives groups, chips and counts from edge rows on load and hides a mail-only scan", async () => {
  await render();
  expect(fleet.groups).toEqual([{ server, components: [edge] }]);
  expect(fleet.summaries.get(server.id)).toMatchObject({ bucket: "updates", down: [] });
  expect(fleet.counts).toMatchObject({ attention: 0, updates: 1, behind: 1, stopped: 0 });

  api.scanAllContainers.mockResolvedValue([{ server, components: [{ ...mail, latestInProgress: true }] }]);
  await act(async () => fleet.scan());
  expect(fleet.empty).toBe(true);
  expect(fleet.summaries.size).toBe(0);
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.applyingContainers).not.toHaveBeenCalled();
});

it("blocks bulk actions when an older inventory still contains disabled targets", async () => {
  api.getInfraAutoScan.mockResolvedValue(true);
  const inventory = [
    { server, components: [edge, { ...mail, behind: true }] },
    { server: { id: "two" }, components: [mail] },
    { server: { id: "three" }, components: [{ component: "edge", detail: { down: true } }] },
  ];
  api.scanAllContainers.mockResolvedValue(inventory);
  api.listAllContainers.mockResolvedValue(inventory);
  await render();
  expect(fleet.groups).toHaveLength(2);
  expect(fleet.counts).toMatchObject({ attention: 1, updates: 1, stopped: 1, behind: 1 });
  expect(fleet.blocked).toEqual({ update: true, repair: true });
  await act(async () => { await fleet.applyAll("repair"); });
  await act(async () => { await fleet.applyAll("update"); });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
});

it("allows bulk actions when the inventory contains only enabled components or healthy disabled rows", async () => {
  const edgeOnly = [
    { server, components: [edge] },
    { server: { id: "three" }, components: [{ component: "edge", detail: { down: true } }] },
  ];
  api.listAllContainers.mockResolvedValue(edgeOnly);
  api.applyAllContainers.mockResolvedValue({ started: [edge], skipped: [] });
  await render();
  expect(fleet.blocked).toEqual({ update: false, repair: false });
  await act(async () => {
    expect(await fleet.applyAll("repair")).toEqual({ started: [edge], skipped: [] });
  });
  await act(async () => {
    expect(await fleet.applyAll("update")).toEqual({ started: [edge], skipped: [] });
  });
  expect(api.applyAllContainers.mock.calls).toEqual([[["repair"], ["edge"]], [["update"], ["edge"]]]);

  api.listAllContainers.mockResolvedValue([
    { server, components: [edge, { component: "mail", behind: false }] },
  ]);
  await act(async () => { await fleet.reload(); });
  expect(fleet.blocked).toEqual({ update: false, repair: false });
});

it("aborts bulk apply if a fresh raw read finds a newly behind disabled component", async () => {
  api.listAllContainers.mockResolvedValueOnce([{ server, components: [edge] }]);
  await render();
  expect(fleet.blocked).toEqual({ update: false, repair: false });
  api.listAllContainers.mockResolvedValue([
    { server, components: [edge, { component: "mail", behind: true }] },
  ]);
  await act(async () => {
    expect(await fleet.applyAll("update")).toEqual({ started: [], skipped: [] });
  });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
  expect(fleet.blocked).toEqual({ update: true, repair: false });
});

it("aborts bulk apply when unmounted or when fresh inventory has no remaining visible targets", async () => {
  api.listAllContainers.mockResolvedValueOnce([{ server, components: [edge] }]);
  await render();
  api.listAllContainers.mockResolvedValueOnce([{ server, components: [{ ...edge, behind: false }] }]);
  await act(async () => {
    expect(await fleet.applyAll("update")).toEqual({ started: [], skipped: [] });
  });
  expect(api.applyAllContainers).not.toHaveBeenCalled();

  api.listAllContainers.mockResolvedValueOnce([{ server, components: [edge] }]);
  await act(async () => { await fleet.reload(); });
  const pending = Promise.withResolvers<typeof edge[]>();
  api.listAllContainers.mockImplementationOnce(() => pending.promise.then((components) => [{ server, components }]));
  let callPromise!: Promise<unknown>;
  await act(async () => { callPromise = fleet.applyAll("update"); });
  await act(async () => root.unmount());
  await act(async () => {
    pending.resolve([edge]);
    await callPromise;
  });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
  root = createRoot(document.createElement("div"));
});

it("aborts bulk apply when pre-submit refresh shows another edge swap is already in flight", async () => {
  api.listAllContainers.mockResolvedValueOnce([
    { server, components: [edge] },
    { server: { id: "two" }, components: [edge] },
  ]);
  await render();
  api.listAllContainers.mockResolvedValue([
    { server, components: [{ ...edge, behind: true, latestInProgress: true }] },
    { server: { id: "two" }, components: [edge] },
  ]);
  await act(async () => {
    expect(await fleet.applyAll("update")).toEqual({ started: [], skipped: [] });
  });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
  expect(fleet.counts).toMatchObject({ applying: 1, behind: 1 });
});

it("aborts bulk apply when pre-submit refresh shows an up-to-date edge is applying", async () => {
  api.listAllContainers.mockResolvedValueOnce([
    { server, components: [{ ...edge, behind: false, detail: { down: false } }] },
    { server: { id: "two" }, components: [edge] },
  ]);
  await render();
  api.listAllContainers.mockResolvedValue([
    { server, components: [{ ...edge, behind: false, detail: { down: false }, latestInProgress: true }] },
    { server: { id: "two" }, components: [edge] },
  ]);
  await act(async () => {
    expect(await fleet.applyAll("update")).toEqual({ started: [], skipped: [] });
  });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
});

it("does not submit intents with no visible targets or while a swap is underway", async () => {
  await render();
  await act(async () => { await fleet.applyAll("repair"); });
  api.listAllContainers.mockResolvedValue([
    { server, components: [{ ...edge, latestInProgress: true }] },
    { server: { id: "two" }, components: [edge] },
  ]);
  await act(async () => { await fleet.reload(); });
  await act(async () => { await fleet.applyAll("update"); });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
  expect(fleet.applying).toBeNull();
});

it("settles edge progress independently of other running and failed components", async () => {
  const running = { serverId: server.id, state: "running", component: "edge" };
  const hidden = { ...running, component: "mail" };
  api.listAllContainers.mockResolvedValue([{ server, components: [{ ...edge, latestInProgress: true }] }]);
  api.applyingContainers.mockResolvedValueOnce({ active: [hidden, running], recent: [] });
  await render();
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(fleet.active).toEqual([running]);
  expect(fleet.counts.applying).toBe(1);
  api.listAllContainers.mockResolvedValue([{ server, components: [{ ...edge, behind: false }] }]);
  api.applyingContainers.mockResolvedValue({
    active: [hidden],
    recent: [{ ...running, ok: true }, { ...hidden, ok: false, error: "hidden failure" }],
  });
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(fleet.active).toEqual([]);
  expect(fleet.outcome).toEqual({ done: 1, failed: 0 });
  expect(fleet.counts.healthy).toBe(1);
});
