import type { Readable } from "node:stream";
import type { FileCount, FileEntry, FileListing, FileRead, FileSaved, FileVersion } from "@repo/contracts";

export { openServiceFiles } from "./service-files.service";
export { openBucketFiles } from "./bucket-files.service";
export { filePath, unreachable } from "./path-safety";

export type FileKind = Exclude<FileEntry["kind"], "symlink">;

/** One request owns one transport. A download retains it until the body closes. */
export interface FileStore {
  list(path: string): Promise<FileListing>;
  read(path: string): Promise<FileRead>;
  write(path: string, content: string, expected?: FileVersion): Promise<FileSaved>;
  upload(path: string, bytes: Uint8Array): Promise<FileSaved>;
  download(path: string): Promise<{ body: Readable; size: number }>;
  statCount(path: string, kind: FileKind): Promise<FileCount>;
  remove(path: string, kind: FileKind): Promise<void>;
  dispose(): void;
}
