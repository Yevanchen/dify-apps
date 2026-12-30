import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { describe, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import type { Project } from "@repo/db";
import { FILE_EDITOR_BYTES } from "@repo/contracts";
import { bucketFiles, openBucketFiles } from "./bucket-files.service";

const envRows = vi.hoisted(() => vi.fn());
vi.mock("@repo/db", () => ({ repos: { project: { listEnvVars: envRows } } }));
vi.mock("../../config", () => ({ env: { CLOUD_MODE: false } }));
vi.mock("../../lib/encryption", () => ({ decrypt: (value: string) => value }));

function fixture() {
  const send = vi.fn();
  const files = bucketFiles({ send, destroy: vi.fn() } as unknown as S3Client, "photos");
  return { send, files };
}

describe("project bucket files", () => {
  it("pins the binding and uses only the shared production env keys for the framework", async () => {
    const project = { id: "p", framework: "django", objectStorage: {
      provider: "minio", bucket: "images", endpoint: "https://objects.example.org", boundAt: "today",
      envKeys: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
    } } as Project;
    await expect(openBucketFiles(project, "yesterday")).rejects.toMatchObject({ code: "STORAGE_CHANGED" });
    envRows.mockResolvedValue(project.objectStorage!.envKeys.map(key => ({ key, value: key })));
    const files = await openBucketFiles(project, "today");
    expect(envRows).toHaveBeenCalledWith("p", "production", null);
    files.dispose();
    envRows.mockResolvedValue([]);
    await expect(openBucketFiles(project, "today")).rejects.toMatchObject({ code: "STORAGE_UNREACHABLE" });
  });
  it("lists delimited pages, preserving a same-named folder and object", async () => {
    const { send, files } = fixture();
    send.mockResolvedValueOnce({ CommonPrefixes: [{ Prefix: "a/" }], IsTruncated: true, NextContinuationToken: "more" })
      .mockResolvedValueOnce({ Contents: [{ Key: "a", Size: 2, ETag: '"abc"' }] });
    expect(await files.list("/")).toMatchObject({ persistence: { persistent: true, kind: "s3", label: "photos" },
      entries: [{ path: "/a", kind: "dir" }, { path: "/a", kind: "file", size: 2, etag: '"abc"' }] });
    expect(send.mock.calls[1][0].input).toMatchObject({ Bucket: "photos", Delimiter: "/", Prefix: "", ContinuationToken: "more" });
  });
  it("counts nested prefixes and skips folder markers, then deletes only the exact prefix", async () => {
    const { send, files } = fixture();
    const first = { Contents: [{ Key: "a/", Size: 0 }, { Key: "a/b/c", Size: 4 }],
      IsTruncated: true, NextContinuationToken: "next" };
    const next = { Contents: [{ Key: "a/b/d", Size: 11 }] };
    send.mockResolvedValueOnce(first).mockResolvedValueOnce(next)
      .mockResolvedValueOnce(first).mockResolvedValueOnce({}).mockResolvedValueOnce(next).mockResolvedValueOnce({});
    expect(await files.statCount("/a", "dir")).toEqual({ files: 2, dirs: 1, totalBytes: 15 });
    await files.remove("/a", "dir");
    expect(send.mock.calls[2][0].input.Prefix).toBe("a/");
    expect(send.mock.calls[3][0].input.Delete.Objects).toEqual([{ Key: "a/" }, { Key: "a/b/c" }]);
    expect(send.mock.calls[5][0].input.Delete.Objects).toEqual([{ Key: "a/b/d" }]);
  });
  it("rejects root, unexpected keys and partial deletes", async () => {
    const { send, files } = fixture();
    await expect(files.remove("/", "dir")).rejects.toMatchObject({ statusCode: 400 });
    await expect(files.remove("/a/", "file")).rejects.toMatchObject({ statusCode: 400 });
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce({ Contents: [{ Key: "ab/file" }] });
    await expect(files.remove("/a", "dir")).rejects.toMatchObject({ statusCode: 503 });
    expect(send).toHaveBeenCalledOnce();
    send.mockResolvedValueOnce({ Contents: [{ Key: "a/data" }] }).mockResolvedValueOnce({ Errors: [{ Key: "a/data" }] });
    await expect(files.remove("/a", "dir")).rejects.toMatchObject({ code: "FILE_DELETE_PARTIAL" });
  });
  it("never GETs oversized editor objects and pins small reads to the observed version", async () => {
    const { send, files } = fixture();
    send.mockResolvedValueOnce({ ContentLength: FILE_EDITOR_BYTES + 1 });
    expect(await files.read("/large")).toMatchObject({ content: "", tooLarge: true });
    expect(send).toHaveBeenCalledOnce();
    send.mockResolvedValueOnce({ ContentLength: 2, ETag: '"v1"' }).mockResolvedValueOnce({ Body: Readable.from([Buffer.from("ok")]) });
    expect(await files.read("/data")).toMatchObject({ content: "ok", etag: '"v1"' });
    expect(send.mock.calls[2][0].input.IfMatch).toBe('"v1"');
  });
  it("handles stale writes atomically and never overwrites via binary upload", async () => {
    const { send, files } = fixture();
    send.mockResolvedValueOnce({ ETag: '"v1"', ContentType: "text/plain" })
      .mockRejectedValueOnce({ $metadata: { httpStatusCode: 412 } }).mockResolvedValueOnce({ ETag: '"new"' });
    await expect(files.write("/file", "new", { expectedEtag: '"v1"' })).rejects.toMatchObject({ statusCode: 409 });
    expect(send.mock.calls[1][0].input).toMatchObject({ IfMatch: '"v1"', Key: "file", ContentType: "text/plain" });
    const bytes = Buffer.from([0, 255, 1]);
    await files.upload("/new", bytes);
    expect(send.mock.calls[2][0].input).toMatchObject({ Body: bytes, IfNoneMatch: "*" });
    send.mockResolvedValueOnce({ Body: Readable.from([bytes]), ContentLength: bytes.length });
    expect(await buffer((await files.download("/new")).body)).toEqual(bytes);
  });
  it("stops on an unreachable or incomplete listing", async () => {
    const { send, files } = fixture();
    send.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ IsTruncated: true }).mockResolvedValueOnce({});
    await expect(files.list("/")).rejects.toThrow();
    await expect(files.list("/")).rejects.toThrow();
    await expect(files.list("/")).rejects.toMatchObject({ code: "STORAGE_UNREACHABLE" });
  });
});
