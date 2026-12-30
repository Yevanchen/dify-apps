import { spawn } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupExecutor, ServiceHandle } from "@repo/adapters";
import { FILE_EDITOR_BYTES } from "@repo/contracts";
import { serviceFiles } from "./service-files.service";

vi.mock("../../lib/deployment-runtime", () => ({}));
vi.mock("../services/service-container", () => ({}));
vi.mock("@repo/db", () => ({ repos: {} }));

// Exercise the actual argv + script against a disposable filesystem. The
// dashboard host may be macOS, where GNU stat is installed as gstat.
function run([binary, ...args]: string[]) {
  const PATH = process.platform === "darwin"
    ? "/opt/homebrew/opt/coreutils/libexec/gnubin:/usr/local/opt/coreutils/libexec/gnubin:" + process.env.PATH
    : process.env.PATH;
  const child = spawn(binary, args, { env: { PATH } });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const awaitExit = new Promise<{ code: number; stderr: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? -1, stderr }));
  });
  return { stdin: child.stdin, stdout: child.stdout, awaitExit };
}
const transport: Pick<BackupExecutor, "execStream" | "pipeIntoCommand"> = {
  async execStream(_, args) {
    const child = run(args);
    child.stdin.end();
    return child;
  },
  async pipeIntoCommand(_, args, input) {
    const child = run(args);
    input.pipe(child.stdin);
    return child.awaitExit;
  },
};
let dir: string;
const store = (volumes: string[] = [], namespaceVolumes = true) => serviceFiles({
  projectSlug: "demo", volumes, namespaceVolumes,
} as ServiceHandle, transport, vi.fn());

beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "openship-files-"))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("service files over isolated exec", () => {
  it("matches the deepest mount, respecting old, scoped and bind names", async () => {
    const nested = join(dir, "data");
    mkdirSync(nested);
    const mounts = [`old:${dir}`, `photos:${nested}:ro`];
    expect((await store(mounts).list(nested)).persistence).toEqual({
      persistent: true, kind: "volume", label: "openship-demo-photos", mountPath: nested,
    });
    expect((await store(mounts, false).list(dir)).persistence).toMatchObject({ label: "old" });
    expect((await store([`openship-demo-old:${dir}`]).list(dir)).persistence).toMatchObject({ label: "openship-demo-old" });
    expect((await store([`/private/host:${dir}`]).list(dir)).persistence).toMatchObject({ label: dir });
    expect((await store([`data:${dir}/dat`]).list(nested)).persistence).toEqual({ persistent: false, kind: "ephemeral" });
  });
  it("round-trips quoted names, versioned edits and raw downloads", async () => {
    const path = join(dir, "hello ' $HOME; $(false).txt");
    const files = store();
    await files.upload(path, Buffer.from("初稿\n"));
    const read = await files.read(path);
    expect(read).toMatchObject({ content: "初稿\n", size: 7, binary: false });
    expect((await files.list(dir)).entries).toMatchObject([{ path, kind: "file", size: 7 }]);
    await files.write(path, "new", { expectedEtag: read.etag, expectedMtime: read.mtime! });
    expect(await buffer((await files.download(path)).body)).toEqual(Buffer.from("new"));
    await expect(files.write(path, "stale", { expectedEtag: read.etag })).rejects.toMatchObject({ statusCode: 409 });
    await expect(files.upload(path, Buffer.from("overwrite"))).rejects.toMatchObject({ statusCode: 409 });
    expect(readFileSync(path, "utf8")).toBe("new");
  });
  it("delivers binary bytes only via download and skips oversized reads", async () => {
    const files = store();
    const path = join(dir, "data.bin");
    const bytes = Buffer.from([0, 255, 10, 5]);
    await files.upload(path, bytes);
    expect(await files.read(path)).toMatchObject({ binary: true, content: "" });
    expect(await buffer((await files.download(path)).body)).toEqual(bytes);
    writeFileSync(path, Buffer.alloc(FILE_EDITOR_BYTES + 1));
    expect(await files.read(path)).toMatchObject({ tooLarge: true, content: "" });
  });
  it("rejects symlink leaves and parents in the executing filesystem", async () => {
    const secret = join(dir, ".env");
    const link = join(dir, "link");
    const parent = join(dir, "alias");
    writeFileSync(secret, "protected");
    symlinkSync(secret, link);
    symlinkSync(dir, parent);
    const files = store();
    expect((await files.list(dir)).entries.map(entry => entry.kind)).toEqual(["symlink", "symlink"]);
    await Promise.all([files.read(link), files.download(link), files.remove(link, "file"),
      files.list(parent), files.upload(join(parent, "new"), Buffer.alloc(0))]
      .map(op => expect(op).rejects.toMatchObject({ code: "FILE_PROTECTED" })));
    expect(readFileSync(secret, "utf8")).toBe("protected");
  });
  it("rejects a renamed secret mount and a hard link to a secret", async () => {
    const alias = join(dir, "config");
    const secret = join(dir, ".env");
    writeFileSync(alias, "mounted");
    writeFileSync(secret, "hidden");
    const files = store(["./.env.production:" + alias + ":ro"]);
    expect((await files.list(dir)).entries).toEqual([]);
    await expect(files.read(alias)).rejects.toMatchObject({ code: "FILE_PROTECTED" });
    await expect(files.remove(alias, "file")).rejects.toMatchObject({ code: "FILE_PROTECTED" });
    const hard = join(dir, "other");
    linkSync(secret, hard);
    await expect(files.download(hard)).rejects.toMatchObject({ code: "FILE_PROTECTED" });
  });
  it("rejects stale mtimes even when the original text matches", async () => {
    const files = store();
    const path = join(dir, "notes");
    writeFileSync(path, "before");
    const { etag } = await files.read(path);
    await expect(files.write(path, "after", { expectedEtag: etag, expectedMtime: "stale" }))
      .rejects.toMatchObject({ code: "FILE_CONFLICT" });
    expect(readFileSync(path, "utf8")).toBe("before");
  });
  it("counts descendants, guards nested credentials and refuses a mount or root deletion", async () => {
    const sub = join(dir, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, "a"), "abc");
    const files = store();
    expect(await files.statCount(dir, "dir")).toEqual({ files: 1, dirs: 1, totalBytes: 3 });
    await expect(files.remove("/", "dir")).rejects.toMatchObject({ statusCode: 400 });
    await expect(store(["data:" + sub]).remove(dir, "dir")).rejects.toMatchObject({ statusCode: 403 });
    await expect(files.remove(sub, "file")).rejects.toMatchObject({ statusCode: 409 });
    await files.remove(sub, "dir");
    expect((await files.list(dir)).entries).toEqual([]);
    writeFileSync(join(dir, ".env.local"), "abc");
    await expect(files.remove(dir, "dir")).rejects.toMatchObject({ statusCode: 403 });
  });
});
