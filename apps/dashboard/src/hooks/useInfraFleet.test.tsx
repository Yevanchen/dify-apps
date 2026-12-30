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

it("blocks only intents that would also target hidden components across the fleet", async () => {
  api.getInfraAutoScan.mockResolvedValue(true);
  api.scanAllContainers.mockResolvedValue([
    { server, components: [edge] },
    { server: { id: "two" }, components: [mail] },
    { server: { id: "three" }, components: [{ component: "edge", detail: { down: true } }] },
  ]);
  api.applyAllContainers.mockResolvedValue({ started: [edge], skipped: [] });
  await render();
  expect(fleet.groups).toHaveLength(2);
  expect(fleet.counts).toMatchObject({ attention: 1, updates: 1, stopped: 1, behind: 1 });
  expect(fleet.counts.blocked).toEqual(new Set(["repair"]));
  await act(async () => { await fleet.applyAll("repair"); });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
  await act(async () => { await fleet.applyAll("update"); });
  expect(api.applyAllContainers).toHaveBeenCalledExactlyOnceWith(["update"]);
});

it("rechecks the inventory before applying when another scan adds a hidden target", async () => {
  await render();
  api.listAllContainers.mockResolvedValue([{ server, components: [edge, { ...mail, behind: true }] }]);
  await act(async () => { await fleet.applyAll("update"); });
  expect(api.applyAllContainers).not.toHaveBeenCalled();
  expect(fleet.counts.blocked?.has("update")).toBe(true);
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
