// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileCount, FileTarget } from "@repo/contracts";
import { ApiError } from "@/lib/api/client";
import { baseDictionary } from "@/i18n";
import { UnifiedFileManager } from "./UnifiedFileManager";

const api = vi.hoisted(() => ({
  list: vi.fn(), read: vi.fn(), write: vi.fn(), upload: vi.fn(), download: vi.fn(),
  statCount: vi.fn(), remove: vi.fn(),
}));
vi.mock("@/lib/api/files", () => ({ filesApi: api }));

const container = { projectId: "p", adapter: "container", serviceId: "s" } as const;
const bucket = { projectId: "p", adapter: "bucket", boundAt: "binding" } as const;
const directory = { kind: "dir", path: "/photos", name: "photos", size: 0, mtime: null };
const entry = { kind: "file", path: "/notes", name: "notes", size: 5, mtime: "before" };
const ephemeral = { kind: "ephemeral", persistent: false };
const listing = { path: "/", entries: [directory, entry], persistence: ephemeral };
const file = { ...entry, content: "a\nb\nc", etag: "v1", persistence: ephemeral };
const copy = baseDictionary.projects.files;
const uploadHint = "Use Upload above to add files (up to 32 MiB)";
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  api.list.mockResolvedValue(listing);
  api.read.mockResolvedValue(file);
  api.write.mockResolvedValue({ path: entry.path, size: 4, etag: "v2" });
  api.remove.mockResolvedValue({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(target: FileTarget = container) {
  await act(async () => root.render(<UnifiedFileManager {...target} />));
}
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(item =>
    (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label);
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function selectFile() {
  const button = host.querySelector("li button[title=notes]") as HTMLButtonElement;
  await act(async () => button.click());
}
async function edit(text: string) {
  const textarea = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const failure = (code: string) => new ApiError(409, "Conflict", { code });

describe("unified file manager", () => {
  it("navigates with breadcrumbs, switching persistence with the current location", async () => {
    api.list.mockResolvedValueOnce(listing).mockResolvedValueOnce({
      path: "/photos", entries: [], persistence: { persistent: true, kind: "volume", label: "images", mountPath: "/photos" },
    });
    await render();
    expect(host.textContent).toContain(copy.ephemeral);
    await click("photos");
    expect(api.list).toHaveBeenLastCalledWith(container, "/photos", expect.anything());
    expect(host.textContent).toContain("Stored on persistent volume images (kept across restarts)");
    expect(host.textContent).toContain(copy.empty);
    expect(host.textContent).toContain(uploadHint);
    expect(host.textContent).not.toContain(copy.select);
    expect(button(copy.upload).disabled).toBe(false);
    await click(copy.root);
    expect(host.textContent).toContain(copy.ephemeral);
    expect(host.textContent).toContain(copy.select);
    expect(host.textContent).not.toContain(uploadHint);
  });
  it("does not claim an empty directory while refreshing or after a truncated read", async () => {
    const next = Promise.withResolvers<unknown>();
    api.list.mockResolvedValueOnce({ ...listing, entries: [] }).mockReturnValueOnce(next.promise);
    await render(bucket);
    expect(host.textContent).toContain(uploadHint);
    await click(copy.refresh);
    expect(host.textContent).not.toContain(copy.empty);
    expect(host.textContent).not.toContain(uploadHint);
    await act(async () => next.resolve({ ...listing, entries: [], truncated: true }));
    expect(host.textContent).toContain(copy.partial);
    expect(host.textContent).not.toContain(copy.empty);
    expect(host.textContent).not.toContain(uploadHint);
    expect(host.textContent).not.toContain(copy.select);
  });
  it("shows the actual bucket and clears the previous target's editor", async () => {
    await render();
    await selectFile();
    api.list.mockResolvedValueOnce({ ...listing, persistence: { persistent: true, kind: "s3", label: "gallery" } });
    await render(bucket);
    expect(host.textContent).toContain("Stored in S3 bucket gallery");
    expect(host.querySelector("textarea")).toBeNull();
    expect(api.list).toHaveBeenLastCalledWith(bucket, "/", expect.anything());
  });
  it("shows line numbers, guards dirty navigation and saves the observed version", async () => {
    await render();
    await selectFile();
    expect(host.textContent).toContain("1\n2\n3");
    await edit("edit");
    expect(host.textContent).toContain(copy.dirty);
    expect(button("photos").disabled).toBe(true);
    await click(copy.save);
    expect(api.write).toHaveBeenCalledWith(container, entry.path, {
      content: "edit", expectedMtime: "before", expectedEtag: "v1",
    });
    expect(host.textContent).not.toContain(copy.dirty);
    await edit("again");
    await click(copy.save);
    expect(api.write).toHaveBeenLastCalledWith(container, entry.path, expect.objectContaining({ expectedEtag: "v2" }));
  });
  it("keeps the content and version together when reopening the same path", async () => {
    await render();
    await selectFile();
    api.read.mockResolvedValueOnce({ ...file, content: "new version", etag: "new" });
    await selectFile();
    expect(host.querySelector("textarea")?.value).toBe("new version");
    await edit("updated");
    await click(copy.save);
    expect(api.write).toHaveBeenCalledWith(container, entry.path, expect.objectContaining({ expectedEtag: "new" }));
  });
  it("preserves a conflicted draft through a broken reload and replaces it only after a good one", async () => {
    api.write.mockRejectedValueOnce(failure("FILE_CONFLICT"));
    await render();
    await selectFile();
    await edit("mine");
    await click(copy.save);
    expect(host.textContent).toContain(copy.conflict);
    expect(button(copy.save).disabled).toBe(true);
    api.read.mockRejectedValueOnce(failure("STORAGE_UNREACHABLE"));
    await click(copy.reload);
    expect(host.querySelector("textarea")?.value).toBe("mine");
    api.read.mockResolvedValueOnce({ ...file, etag: "v2", content: "theirs" });
    await click(copy.reload);
    expect(host.querySelector("textarea")?.value).toBe("theirs");
    expect(host.textContent).not.toContain(copy.dirty);
  });
  it.each(["binary", "tooLarge"] as const)("offers download only for %s files", async flag => {
    api.read.mockResolvedValueOnce({ ...file, content: "", [flag]: true });
    await render();
    await selectFile();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toContain(flag === "binary" ? copy.binary : copy.large);
    await click(copy.download);
    expect(api.download).toHaveBeenCalledWith(container, "/notes");
  });
  it("requires a settled pre-count and a second, explicit folder action", async () => {
    let complete!: (count: FileCount) => void;
    api.statCount.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await render(bucket);
    await click("Delete folder photos");
    expect(api.statCount).toHaveBeenCalledWith(bucket, directory);
    expect(button(copy.deleteFolder).disabled).toBe(true);
    expect(api.remove).not.toHaveBeenCalled();
    await act(async () => complete({ files: 27, dirs: 3, totalBytes: 5 * 1024 * 1024 }));
    expect(document.body.textContent).toContain("Delete folder photos (27 files, 5.0 MB)?");
    await click(copy.deleteFolder);
    expect(api.remove).toHaveBeenCalledWith(bucket, directory);
    expect(api.list).toHaveBeenCalledTimes(2);
  });
  it.each(["error", "truncated"])("makes an unavailable total explicit (%s), with cancel as the safe choice", async condition => {
    if (condition === "error") api.statCount.mockRejectedValueOnce(new Error("offline"));
    else api.statCount.mockResolvedValueOnce({ files: 8, truncated: true });
    await render();
    await click("Delete folder photos");
    expect(document.body.textContent).toContain(copy.countUnknown);
    expect(document.body.textContent).not.toContain("0 files");
    expect(button(copy.deleteFolder).disabled).toBe(false);
    await click(copy.cancel);
    expect(api.remove).not.toHaveBeenCalled();
  });
  it("confirms a single file without a recursive count", async () => {
    await render();
    await click("Delete file notes");
    expect(api.statCount).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Delete file notes?");
    await click(copy.deleteFile);
    expect(api.remove).toHaveBeenCalledWith(container, entry);
  });
  it.each(["CONTAINER_STOPPED", "STORAGE_UNREACHABLE"])("distinguishes %s from an empty directory and supports retry", async code => {
    api.list.mockRejectedValueOnce(failure(code));
    await render(code === "CONTAINER_STOPPED" ? container : bucket);
    expect(host.textContent).toContain(code === "CONTAINER_STOPPED" ? copy.stopped : copy.unreachable);
    expect(host.textContent).not.toContain(copy.empty);
    expect(host.textContent).not.toContain(uploadHint);
    await click(copy.retry);
    expect(host.textContent).toContain("notes");
  });
  it("reports real upload progress and refreshes the destination only after completion", async () => {
    let finish!: () => void;
    api.upload.mockImplementationOnce((_target, _path, _bytes, progress) => {
      progress(46);
      return new Promise<void>(resolve => { finish = resolve; });
    });
    await render();
    const input = host.querySelector("input")!;
    const upload = new File(["bytes"], "raw.bin");
    Object.defineProperty(input, "files", { value: [upload] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(api.upload).toHaveBeenCalledWith(container, "/raw.bin", upload, expect.any(Function));
    expect(host.querySelector("progress")?.value).toBe(46);
    expect(api.list).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(host.querySelector("progress")).toBeNull();
    expect(api.list).toHaveBeenCalledTimes(2);
  });
});
