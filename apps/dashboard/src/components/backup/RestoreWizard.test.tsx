// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/components/i18n-provider";
import { baseDictionary } from "@/i18n";
import type { BackupRun, BackupRestore } from "@/lib/api";
import type { UseRestoreRunStreamResult } from "@/hooks/useRestoreRunStream";
import { RestoreWizard } from "./RestoreWizard";

const api = vi.hoisted(() => ({
  protect: vi.fn(),
  preview: vi.fn(),
  cutover: vi.fn(),
  back: vi.fn(),
  prepare: vi.fn(),
  apply: vi.fn(),
  cancel: vi.fn(),
  stream: vi.fn(),
  close: vi.fn(),
  reconnect: vi.fn(),
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    backupsApi: {
      ...actual.backupsApi,
      protectRun: api.protect,
      prepareRestore: api.prepare,
      previewRestoredCopy: api.preview,
      cutoverRestoredCopy: api.cutover,
      switchBackRestore: api.back,
      applyRestore: api.apply,
      cancelRestore: api.cancel,
    },
  };
});
vi.mock("@/hooks/useRestoreRunStream", () => ({ useRestoreRunStream: api.stream }));

const m = baseDictionary.misc.restoreWizard;
const w = baseDictionary.widgets.backup.runCard;
const source = {
  id: "saved-run",
  serviceId: "service-data",
  startedAt: "2026-09-24T00:00:00Z",
  bytesTransferred: 512,
  artifacts: [{ sizeBytes: 100 * 1024 * 1024 }],
} as BackupRun;
let stream: UseRestoreRunStreamResult;
let root: Root;
let host: HTMLDivElement;
const render = (run = source, name: string | null = "Database") =>
  act(async () =>
    root.render(
      <I18nProvider>
        <RestoreWizard sourceRun={run} serviceName={name ?? undefined} onClose={api.close} />
      </I18nProvider>,
    ),
  );
function button(text: string) {
  const found = [...host.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === text,
  );
  expect(found, text).toBeDefined();
  return found!;
}
const click = (text: string) => act(async () => button(text).click());
const closeButton = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${m.close}"]`)!;
function expectSummary(target: string, name = "Database") {
  const input = host.querySelector("#confirm-restore-service")!;
  const summary = document.getElementById(input.getAttribute("aria-describedby")!)!;
  const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" });
  expect(summary.querySelector("time")?.dateTime).toBe(source.startedAt);
  expect(summary.textContent).toBe(`${date.format(Date.parse(source.startedAt))} · ${name} → ${target}`);
}

async function status(status: BackupRestore["status"], extra: Partial<BackupRestore> = {}) {
  stream.restore = {
    id: "restore-one",
    status,
    bytesRestored: 100 * 1024 * 1024,
    ...extra,
  } as BackupRestore;
  await render();
}
async function typeName(value: string) {
  const input = host.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.protect.mockResolvedValue({ data: { ok: true } });
  api.prepare.mockResolvedValue({
    data: { restoreId: "restore-one", confirmationToken: "one-time-confirmation" },
  });
  api.apply.mockResolvedValue({ data: { ok: true } });
  api.cancel.mockResolvedValue({ data: { status: "cancelled" } });
  stream = {
    restore: null,
    warnings: [],
    connected: false,
    reconnecting: false,
    error: null,
    reconnect: api.reconnect,
  };
  api.stream.mockImplementation(() => stream);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("restore workflow", () => {
  it("requires the project identity to confirm a standalone-app restore without a service row", async () => {
    const appRun = { ...source, sourceKind: "project", projectId: "project-app", serviceId: null };
    await render(appRun, null);
    await click(m.continuePrepare);
    stream.restore = { id: "restore-one", status: "prepared" } as BackupRestore;
    await render(appRun, null);
    expectSummary(m.inPlaceTarget, "project-app");
    expect(button(m.applyRestore).disabled).toBe(true);
    await typeName("project-app");
    await click(m.applyRestore);
    expect(api.apply).toHaveBeenCalledWith("restore-one", "one-time-confirmation");
  });

  it("shows the reconstructed backup size and describes protection of the selected restore point", async () => {
    await render();
    expect(host.textContent).toContain("100.0 MB");
    expect(host.textContent).toContain(m.protectHint);
    expect(host.textContent).not.toContain("right before this restore");
  });

  it("surfaces protection failure and does not silently continue", async () => {
    api.protect.mockRejectedValueOnce(new Error("This backup was already purged"));
    await render();
    await click(m.continuePrepare);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "This backup was already purged",
    );
    expect(api.prepare).not.toHaveBeenCalled();
    expect(api.apply).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click(m.continuePrepare);
    expect(api.protect).toHaveBeenCalledTimes(1);
    expect(api.prepare).toHaveBeenCalledWith(source.id);
  });

  it("requires successful preparation and exact name confirmation before applying with its token", async () => {
    await render();
    await click(m.continuePrepare);
    expect(api.protect).toHaveBeenCalledWith(source.id, { protected: true });
    expect(api.apply).not.toHaveBeenCalled();
    await status("prepared", { mode: "in_place", startedAt: "2026-10-01T09:00:00Z" });
    expectSummary("Overwrite in place");
    expect(button(m.applyRestore).disabled).toBe(true);
    await typeName("database");
    expect(button(m.applyRestore).disabled).toBe(true);
    await typeName("Database");
    await click(m.applyRestore);
    expect(api.apply).toHaveBeenCalledWith("restore-one", "one-time-confirmation");
    expect(closeButton().disabled).toBe(true);
  });

  it("cancels a prepared restore when closed and keeps cancellation failures visible", async () => {
    await render();
    await click(m.continuePrepare);
    await status("prepared");
    api.cancel.mockRejectedValueOnce(new Error("Server unavailable"));
    await act(async () => closeButton().click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Server unavailable");
    expect(api.close).not.toHaveBeenCalled();
    await act(async () => closeButton().click());
    expect(api.cancel).toHaveBeenCalledWith("restore-one");
    expect(api.close).toHaveBeenCalledOnce();
  });

  it("keeps destructive cancellation visible until the server reports the final data state", async () => {
    await render();
    await click(m.continuePrepare);
    await status("applying", { meta: { destructive: true } });
    await click(m.abortRestore);
    expect(host.textContent).toContain(m.abortBodyDestructive);
    expect(api.cancel).not.toHaveBeenCalled();
    api.cancel.mockResolvedValueOnce({ data: { status: "applying" } });
    await click(m.abortConfirm);
    expect(host.textContent).toContain(m.cancelPending);
    expect(api.close).not.toHaveBeenCalled();
    await status("cancelled", {
      errorMessage: "Cancelled after writing began",
      meta: { partialWrite: true, serviceLeftStopped: true },
    });
    expect(host.textContent).toContain(m.partialDataNotice);
    expect(closeButton().disabled).toBe(false);
  });

  it("shows verification advisories and reconnects progress without replaying restore actions", async () => {
    await render();
    await click(m.continuePrepare);
    stream.warnings = ["This legacy artifact has no stored checksum"];
    stream.reconnecting = true;
    await render();
    expect(host.textContent).toContain(stream.warnings[0]);
    expect(host.textContent).toContain(w.reconnecting);
    await click(w.reconnect);
    expect(api.reconnect).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledOnce();
    expect(api.apply).not.toHaveBeenCalled();
  });
});

describe("restore to a separate service", () => {
  const run = {
    ...source,
    sourceKind: "service",
    projectId: "project",
    sameHost: true,
    artifacts: [{ sizeBytes: 4096, payloadKind: "volume" }],
  };
  const preview = {
    restoreId: "restore-one",
    sourceName: "Database",
    copyName: "database-restored-12341234",
    state: "ready",
    affected: [{ name: "web", envKeys: ["DATABASE_URL"], dependency: true }],
    revision: "v1",
  };

  it("defaults to copy, confirms the actual target, previews keys and uses each returned revision", async () => {
    api.preview.mockResolvedValue({ data: preview });
    api.cutover.mockResolvedValue({ data: { ...preview, state: "cut_over", revision: "v2" } });
    api.back.mockResolvedValue({ data: { ...preview, state: "switched_back", revision: "v3" } });
    await render(run);
    expect(host.querySelector<HTMLInputElement>('input[value="copy"]')?.checked).toBe(true);
    expect(host.querySelectorAll("ol.list-decimal li")).toHaveLength(4);
    expect(host.textContent).toContain(baseDictionary.misc.backups.sameHostWarning);
    expect(host.textContent).not.toContain(m.overwriteWarning);
    expect(host.textContent).not.toContain("-restored-");
    await click(m.continuePrepare);
    expect(api.prepare).toHaveBeenCalledWith(run.id, { targetMode: "copy" });
    await status("prepared", { mode: "copy", meta: { copyName: preview.copyName } });
    expectSummary(`New copy (${preview.copyName})`);
    expect(button(m.applyCopy).disabled).toBe(true);
    await typeName("Database");
    await click(m.applyCopy);
    expect(api.apply).toHaveBeenCalledWith(preview.restoreId, "one-time-confirmation");
    await status("succeeded", { mode: "copy" });
    expect(api.preview).toHaveBeenCalledWith(preview.restoreId);
    expect(host.querySelector("code")?.textContent).toBe("DATABASE_URL");
    expect(host.textContent).toContain("web");
    await click(m.cutover);
    expect(api.cutover).toHaveBeenCalledWith(preview.restoreId, "v1");
    expect(host.textContent).toContain(m.onCopy);
    await click(m.switchBack);
    expect(api.back).toHaveBeenCalledWith(preview.restoreId, "v2");
    expect(button(m.cutover).disabled).toBe(false);
  });

  it("shows only the copy mode when the server has not supplied a name", async () => {
    await render(run);
    await click(m.continuePrepare);
    await status("prepared", { mode: "copy", meta: { copyServiceId: "internal-id" } });
    expectSummary(m.newCopy);
    expect(host.textContent).not.toContain("internal-id");
    expect(host.textContent).not.toContain("-restored-");
    expect(button(m.applyCopy).disabled).toBe(true);
  });

  it("requires explicit overwrite with a destructive review", async () => {
    await render({ ...run, sameHost: false });
    expect(host.textContent).not.toContain(baseDictionary.misc.backups.sameHostWarning);
    await act(async () => host.querySelector<HTMLInputElement>('input[value="in_place"]')!.click());
    expect(host.querySelectorAll("ol.list-decimal li")).toHaveLength(3);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(m.overwriteWarning);
    await click(m.continuePrepare);
    expect(api.prepare).toHaveBeenCalledWith(run.id, { targetMode: "in_place" });
  });

  it("never confirms an in-place response to a copy request", async () => {
    await render(run);
    await click(m.continuePrepare);
    await status("prepared", { mode: "in_place" });
    expect(host.textContent).toContain(m.targetMismatch);
    expect(host.textContent).not.toContain(m.applyRestore);
    expect(api.apply).not.toHaveBeenCalled();
  });

  it("reports an incomplete cutover and reloads its state before offering either recovery", async () => {
    api.preview
      .mockResolvedValueOnce({ data: preview })
      .mockResolvedValueOnce({ data: { ...preview, state: "cutting_over", revision: "pending" } });
    api.cutover.mockRejectedValueOnce(new Error("Check the connection"));
    await render(run);
    await click(m.continuePrepare);
    await status("succeeded", { mode: "copy" });
    await click(m.cutover);
    expect(host.textContent).toContain(m.switchUnconfirmed);
    expect(host.textContent).not.toContain(m.onCopy);
    await click(baseDictionary.projectSettings.backup.services.refresh);
    expect(button(m.switchBack).disabled).toBe(false);
    expect(button(m.cutover).disabled).toBe(false);
  });

  it("does not offer cutover or claim a live-service outage after an incomplete copy", async () => {
    await render(run);
    await click(m.continuePrepare);
    await status("failed", {
      mode: "copy",
      meta: { partialWrite: true, serviceLeftStopped: true },
    });
    expect(host.textContent).toContain(m.copyIncomplete);
    expect(host.textContent).not.toContain(m.serviceDownNotice);
    expect(api.preview).not.toHaveBeenCalled();
  });
});
