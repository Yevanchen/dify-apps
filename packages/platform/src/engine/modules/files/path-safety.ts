import { posix } from "node:path";
import { AppError } from "@repo/core";
import { FILE_EDITOR_BYTES, FILE_UPLOAD_BYTES, type FileRead, type FileTarget } from "@repo/contracts";

const invalid = () => new AppError("Choose a valid absolute file path.", 400, "INVALID_FILE_PATH");
export const protectedPath = () => new AppError("This path is protected.", 403, "FILE_PROTECTED");
export const conflict = () => new AppError("The file changed. Reload before saving.", 409, "FILE_CONFLICT");
export const unreachable = () => new AppError("Storage is unreachable. Check the connection and retry.", 503, "STORAGE_UNREACHABLE");

// The HTTP layer already decodes the query. Inspect nested escapes for
// traversal without ever rewriting a literal S3 key to a different key.
export function filePath(raw: string, adapter: FileTarget["adapter"], kind: "file" | "dir" | "list" = "file"): string {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.includes("//") ||
      Buffer.byteLength(raw) > (adapter === "bucket" ? 1025 : 4096) || raw.includes("\uFFFD")) throw invalid();
  let check = raw;
  for (let pass = 0; ; pass++) {
    if (/[\x00-\x1f\x7f-\x9f\\]/.test(check) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(check) || /%2f/i.test(check))
      throw invalid();
    if (adapter === "container" && isProtected(check)) throw protectedPath();
    if (!/%[\da-f]{2}/i.test(check)) break;
    if (pass === 4) throw invalid();
    try {
      check = decodeURIComponent(check.replace(/%(?![\da-f]{2})/gi, "%25"));
    } catch {
      throw invalid();
    }
  }
  const path = posix.normalize(raw).replace(/\/$/, "") || "/";
  // Never turn a folder marker into a same-named object on a file operation.
  if ((kind !== "list" && path === "/") || (kind === "file" && raw.endsWith("/"))) throw invalid();
  return path;
}

export function isProtected(path: string): boolean {
  return /^\/(?:proc|sys|dev|run\/secrets|var\/run\/secrets|etc\/(?:shadow|gshadow)-?)(?:\/|$)/.test(path)
    || /\/(?:\.env(?:\.[^/]*)?|\.ssh|\.aws|\.docker|\.kube|\.openship-files-[^/]*)(?:\/|$)/i.test(path);
}

export function checkSize(bytes: number, inline = false) {
  if (bytes > (inline ? FILE_EDITOR_BYTES : FILE_UPLOAD_BYTES))
    throw new AppError("This file exceeds the size limit.", 413, "FILE_TOO_LARGE");
}

export function editorFile(
  meta: Pick<FileRead, "path" | "size" | "mtime" | "etag" | "persistence">,
  bytes?: Buffer,
): FileRead {
  const tooLarge = meta.size > FILE_EDITOR_BYTES;
  if (!tooLarge && bytes?.length !== meta.size) throw conflict();
  const text = tooLarge ? "" : bytes!.toString("utf8");
  const binary = !tooLarge && (/[\x00-\x08\x0b\x0e-\x1f]/.test(text) || !Buffer.from(text).equals(bytes!));
  return { ...meta, encoding: "utf8", binary, tooLarge, truncated: tooLarge, content: binary ? "" : text };
}
