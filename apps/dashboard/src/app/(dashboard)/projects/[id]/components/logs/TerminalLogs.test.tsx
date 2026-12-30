// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { baseDictionary } from "@/i18n";
import { TerminalLogs } from "./TerminalLogs";

// Exercise the real useLogStream and SSE reader, controlling only history and HTTP responses.
const mocks = vi.hoisted(() => ({
  history: vi.fn(), fetch: vi.fn(), add: vi.fn(), clear: vi.fn(), toast: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: { get: mocks.history }, getApiBaseUrl: () => "https://api.test/" }));
vi.mock("@/context/ProjectSettingsContext", () => ({
  useProjectSettings() {
    const [isStreaming, setTerminalStreaming] = useState(false);
    return {
      terminalLogsData: { isStreaming, logs: [] },
      setTerminalStreaming, addTerminalLog: mocks.add, clearTerminalLogs: mocks.clear,
      setTerminalXtermInstance: vi.fn(),
    };
  },
}));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock("@/components/theme-provider", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("@/lib/terminal-appearance", () => ({ readTerminalTheme: vi.fn(), observeTerminalAppearance: vi.fn() }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    loadAddon() {}
    open() {}
    reset() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class {} }));

const copy = baseDictionary.projectDetail.logs.terminal;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.history.mockResolvedValue({ data: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render(target = "web", ready = true) {
  await act(async () => root.render(
    <TerminalLogs projectId="p" projectName={target} streamTarget={`logs/${target}/stream`}
      historyTarget={`logs/${target}`} onLogsChange={vi.fn()} />,
  ));
  await act(async () => vi.dynamicImportSettled());
  if (ready) await act(async () => { await vi.advanceTimersByTimeAsync(150); });
}
function response() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return { response: new Response(stream), controller };
}
function expectStatus(label: string) {
  const status = host.querySelector('[role="status"]')!;
  expect(status.textContent).toBe(label);
  expect(!!status.querySelector(".bg-success-solid")).toBe(label === copy.live);
}
async function click(label: string) {
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
}

it("waits for an open SSE response before lighting up and distinguishes EOF from Stop", async () => {
  const pending = Promise.withResolvers<Response>();
  const first = response();
  const retry = response();
  mocks.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(retry.response);
  await render();
  expect(mocks.fetch).toHaveBeenCalledOnce();
  expectStatus(copy.connecting);
  expect(host.querySelector<HTMLInputElement>(`input[aria-label="${copy.searchPlaceholder}"]`)?.disabled).toBe(false);
  await act(async () => pending.resolve(first.response));
  expectStatus(copy.live);
  await act(async () => first.controller.close());
  expectStatus(copy.disconnected);
  await click(copy.start);
  expectStatus(copy.live);
  await click(copy.stop);
  expectStatus(copy.stopped);
  expect(mocks.fetch.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => retry.controller.close());
  expectStatus(copy.stopped);
});

it("leaves failed connections disconnected and allows retry", async () => {
  const pending = Promise.withResolvers<Response>();
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: "offline" }, { status: 503 }))
    .mockReturnValueOnce(pending.promise);
  await render();
  expectStatus(copy.disconnected);
  expect(mocks.toast).toHaveBeenCalledWith(copy.connectFailed, "error", copy.connectFailedTitle);
  await click(copy.start);
  expectStatus(copy.connecting);
  await click(copy.stop);
  await act(async () => pending.resolve(new Response()));
  expectStatus(copy.stopped);
});

it.each([true, false])("cannot open a stream or append history after Stop during the initial load (ready=%s)", async (ready) => {
  const pending = Promise.withResolvers<unknown>();
  mocks.history.mockReturnValueOnce(pending.promise);
  await render("web", ready);
  if (!ready) await click(copy.start);
  expectStatus(copy.connecting);
  await click(copy.stop);
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  await act(async () => pending.resolve({ data: [{ message: "late history" }] }));
  expectStatus(copy.stopped);
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.add).not.toHaveBeenCalled();
});

it("waits for the new target and treats a container exit as stopped", async () => {
  const first = response();
  const second = response();
  const pending = Promise.withResolvers<Response>();
  mocks.fetch.mockResolvedValueOnce(first.response).mockReturnValueOnce(pending.promise);
  await render();
  expectStatus(copy.live);
  await render("worker");
  await act(async () => first.controller.close());
  expectStatus(copy.connecting);
  await act(async () => pending.resolve(second.response));
  expectStatus(copy.live);
  await act(async () => {
    second.controller.enqueue(new TextEncoder().encode('data: {"type":"end","exitCode":0}\n\n'));
    second.controller.close();
  });
  expectStatus(copy.stopped);
});
