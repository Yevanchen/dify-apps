// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AddServiceModal } from "@/app/(dashboard)/projects/[id]/components/services/AddServiceModal";
import { CONNECTIONS_CHANGED } from "@/lib/api/connections";
import ProjectTopology from "./ProjectTopology";

const modal = vi.hoisted(() => vi.fn((_props: ComponentProps<typeof AddServiceModal>) => null));
vi.mock("@/app/(dashboard)/projects/[id]/components/services/AddServiceModal", () => ({ AddServiceModal: modal }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/context/PlatformContext", () => ({ usePlatform: () => ({ selfHosted: false }) }));
vi.mock("@/context/ModalContext", () => ({ useModal: () => ({}) }));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({}) }));
vi.mock("@/context/ProjectSettingsContext", () => ({
  useProjectSettings: () => ({
    id: "project", projectData: { id: "project", name: "Store", framework: "docker-compose" },
    servicesData: { services: [] }, refreshServices: vi.fn(),
  }),
}));
vi.mock("@/hooks/useCloudDeployPricing", () => ({ useCloudDeployPricing: () => vi.fn() }));
vi.mock("@/hooks/useComposeReview", () => ({ useComposeReview: () => vi.fn() }));
vi.mock("./useTopologyData", () => ({
  useTopologyData: () => ({ containers: [], connections: [], errors: [], ready: true }),
}));
vi.mock("./TopologyCanvas", () => ({ TopologyCanvas: () => null }));
vi.mock("./TopologyInspector", () => ({ TopologyInspector: () => null }));
vi.mock("@/components/scale/ScaleDetailsPanel", () => ({ ScaleDetailsPanel: () => null }));

let root: Root;
let host: HTMLDivElement;
const onPendingChange = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ProjectTopology environmentControl={null} onPendingChange={onPendingChange} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function stage(name: string) {
  await act(async () => host.querySelector<HTMLButtonElement>(".topology-add-service")!.click());
  const props = modal.mock.calls.at(-1)![0];
  expect(props.open).toBe(true);
  expect(props.staging).toBe(true);
  await act(async () => props.onSubmit({ name, image: "example/image" }));
  await act(async () => host.querySelector<HTMLButtonElement>(".scale-inspector-backdrop")!.click());
}

const summary = () => host.querySelector('.topology-pending [role="status"]')?.textContent;

it("names one staged service and returns to a count for multiple additions", async () => {
  expect(summary()).toBeUndefined();
  await stage("store-api");
  expect(onPendingChange).toHaveBeenLastCalledWith(true);
  expect(summary()).toContain("1 pending change");
  expect(summary()).toContain("store-api");
  await stage("worker");
  expect(summary()).toBe("2 pending changes");
  await act(async () => host.querySelector<HTMLButtonElement>(".topology-pending button")!.click());
  expect(summary()).toBeUndefined();
  expect(onPendingChange).toHaveBeenLastCalledWith(false);
});

it("keeps the sole staged name when another kind of change is pending", async () => {
  await stage("cache");
  await act(async () => { window.dispatchEvent(new Event(CONNECTIONS_CHANGED)); });
  expect(summary()).toContain("2 pending changes");
  expect(summary()).toContain("cache");
});
