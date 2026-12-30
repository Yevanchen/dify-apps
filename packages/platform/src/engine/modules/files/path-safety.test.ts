import { describe, expect, it } from "vitest";
import { FILE_EDITOR_BYTES, FILE_UPLOAD_BYTES } from "@repo/contracts";
import { checkSize, editorFile, filePath } from "./path-safety";

describe("file paths", () => {
  it.each(["", ".", "a", "../../etc/passwd", "/a/../b", "/%2e%2e%2fetc/passwd",
    "/a/%2E./file", "/%252e%252e%252fsecret", "/a/%5c..", "/a//b", "//", "/a/./b",
    "/a\0b", "/%00", "/a\nb", "/a%0db", "/a\u007f", "/a\\b", "/%ff"])("rejects %j", path => {
    for (const adapter of ["container", "bucket"] as const) expect(() => filePath(path, adapter)).toThrow();
  });
  it.each(["/proc/1/environ", "/proc/self/environ", "/run/secrets/key", "/var/run/secrets/key",
    "/etc/shadow", "/etc/gshadow", "/etc/shadow-", "/mnt/.env", "/.env.prod", "/%2eenv",
    "/app/.ENV.local", "/root/.aws/credentials", "/data/.ssh/id_rsa", "/dev/fd/5"])("blocks %s", path => {
    expect(() => filePath(path, "container")).toThrow(expect.objectContaining({ code: "FILE_PROTECTED" }));
  });
  it("keeps literal keys and canonicalizes one folder suffix without aliasing root", () => {
    expect(filePath("/foo/你好 $a; '50%'/", "bucket", "dir")).toBe("/foo/你好 $a; '50%'");
    expect(filePath("/.env", "bucket")).toBe("/.env");
    expect(filePath("/.environment", "container")).toBe("/.environment");
    for (const adapter of ["container", "bucket"] as const) {
      expect(filePath("/", adapter, "list")).toBe("/");
      expect(() => filePath("/object/", adapter, "file")).toThrow();
      expect(() => filePath("/", adapter, "dir")).toThrow();
      expect(() => filePath("/", adapter)).toThrow();
    }
    expect(() => filePath("/" + "é".repeat(513), "bucket")).toThrow();
  });
});

describe("editor boundary", () => {
  const meta = { path: "/test", mtime: null, persistence: { persistent: false, kind: "ephemeral" } } as const;
  it("accepts exactly 2 MiB, keeps UTF-8 byte size, and omits oversized content", () => {
    const bytes = Buffer.from("é".repeat(FILE_EDITOR_BYTES / 2));
    expect(editorFile({ ...meta, size: bytes.length }, bytes).content).toBe(bytes.toString());
    expect(editorFile({ ...meta, size: bytes.length + 1 })).toMatchObject({ tooLarge: true, truncated: true, content: "" });
    expect(() => checkSize(FILE_EDITOR_BYTES + 1, true)).toThrow();
    expect(() => checkSize(FILE_UPLOAD_BYTES + 1)).toThrow();
  });
  it.each([0, 1, 255])("never replaces binary byte %s with editable text", byte => {
    expect(editorFile({ ...meta, size: 1 }, Buffer.from([byte]))).toMatchObject({ binary: true, content: "" });
  });
  it("rejects short reads", () => {
    expect(() => editorFile({ ...meta, size: 2 }, Buffer.from("a"))).toThrow();
  });
});
