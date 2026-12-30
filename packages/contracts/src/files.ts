/** Paths use a leading slash for both adapters. Only the server resolves a
 * service to a live container, or a binding to a bucket and credentials. */
export type FileTarget =
  | { adapter: "container"; projectId: string; serviceId: string }
  | { adapter: "bucket"; projectId: string; boundAt: string };

export const FILE_EDITOR_BYTES = 2 * 1024 * 1024;
export const FILE_UPLOAD_BYTES = 32 * 1024 * 1024;

export type FilePersistence =
  | { persistent: true; kind: "volume"; label: string; mountPath: string }
  | { persistent: true; kind: "s3"; label: string }
  | { persistent: false; kind: "ephemeral" };

export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "dir" | "symlink";
  size: number;
  mtime: string | null;
  etag?: string;
}

export interface FileListing {
  path: string;
  entries: FileEntry[];
  persistence: FilePersistence;
  truncated?: boolean;
}

export interface FileRead extends Pick<FileEntry, "path" | "size" | "mtime" | "etag"> {
  content: string;
  encoding: "utf8";
  binary: boolean;
  truncated: boolean;
  tooLarge: boolean;
  persistence: FilePersistence;
}

export interface FileVersion {
  expectedMtime?: string;
  expectedEtag?: string;
}

export interface FileWrite extends FileVersion {
  content: string;
}

export interface FileSaved {
  path: string;
  size: number;
  etag?: string;
}

export interface FileCount {
  files: number;
  dirs: number;
  totalBytes: number;
  truncated?: boolean;
}
