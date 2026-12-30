// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CopyRefusedModal } from "@/components/shared/CopyRefusedModal";
import common from "@/i18n/locales/en/common.json";
import { useCopyWithFallback } from "./useCopyWithFallback";

let root: Root;
let host: HTMLDivElement;
let result: ReturnType<typeof useCopyWithFallback>;
const text = "First line\n  indented second line\n第三行";

function Harness() {
  result = useCopyWithFallback();
  return (
    <>
      <button type="button" onClick={() => void result.copy(text)}>Copy</button>
      <CopyRefusedModal {...result.copyRefusedProps} />
    </>
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("preselects all refused text on open and refocus, then clears it and returns focus on Escape", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
  const opener = host.querySelector("button")!;
  opener.focus();
  await act(async () => opener.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(common.copyRefused.title);
  expect(result.refusedValue).toBe(text);
  const field = dialog.querySelector("textarea")!;
  expect(field.readOnly).toBe(true);
  expect(field.value).toBe(text);
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, text.length]);
  field.setSelectionRange(1, 2);
  dialog.querySelector("button")!.focus();
  field.focus();
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, text.length]);
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(opener);
  expect(document.querySelector("textarea")).toBeNull();
  expect(result.refusedValue).toBeNull();
});

it("reports only a confirmed clipboard write as success and clears the previous refusal", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new Error("Denied"))
    .mockResolvedValueOnce(undefined);
  await act(async () => { expect(await result.copy(text)).toBe(false); });
  expect(result.refusedValue).toBe(text);
  await act(async () => { expect(await result.copy("retry")).toBe(true); });
  expect(write).toHaveBeenLastCalledWith("retry");
  expect(result.refusedValue).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("does not expose a stale value when an earlier permission prompt rejects late", async () => {
  const pending = Promise.withResolvers<void>();
  vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
  const first = result.copy("old");
  await act(async () => { expect(await result.copy("new")).toBe(true); });
  await act(async () => {
    pending.reject(new Error("Denied"));
    expect(await first).toBe(false);
  });
  expect(result.refusedValue).toBeNull();
});

it.each([true, false])("preserves the HTTP copy path and removes its temporary field (copied: %s)", async copied => {
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined as never);
  const exec = vi.fn(() => {
    expect(document.querySelector("textarea")?.value).toBe(text);
    return copied;
  });
  const previous = Object.getOwnPropertyDescriptor(document, "execCommand");
  Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
  try {
    await act(async () => { expect(await result.copy(text)).toBe(copied); });
    expect(exec).toHaveBeenCalledExactlyOnceWith("copy");
    expect(document.querySelectorAll("textarea")).toHaveLength(copied ? 0 : 1);
    expect(result.refusedValue).toBe(copied ? null : text);
    if (!copied) {
      await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
      expect(document.querySelector("textarea")).toBeNull();
    }
  } finally {
    if (previous) Object.defineProperty(document, "execCommand", previous);
    else Reflect.deleteProperty(document, "execCommand");
  }
});
