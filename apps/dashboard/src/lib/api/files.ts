import type { FileCount, FileEntry, FileListing, FileRead, FileSaved, FileTarget, FileWrite } from "@repo/contracts";
import { api, ApiError, getActiveOrganizationId, getApiBaseUrl } from "./client";
import { endpoints } from "./endpoints";

function route(target: FileTarget, action: string, path: string, kind?: FileEntry["kind"]) {
  const { projectId, ...identity } = target;
  const query = new URLSearchParams({ ...identity, path });
  if (kind) query.set("kind", kind);
  return `${endpoints.projects.item(encodeURIComponent(projectId))}/files/${action}?${query}`;
}

const readOptions = { timeout: 45_000, dedupe: false };

export const filesApi = {
  list: (target: FileTarget, path: string, signal?: AbortSignal) =>
    api.get<FileListing>(route(target, "list", path), { ...readOptions, signal }),
  read: (target: FileTarget, path: string) =>
    api.get<FileRead>(route(target, "read", path), readOptions),
  write: (target: FileTarget, path: string, input: FileWrite) =>
    api.put<FileSaved>(route(target, "write", path), input, { timeout: 60_000 }),
  statCount: (target: FileTarget, entry: FileEntry) =>
    api.get<FileCount>(route(target, "count", entry.path, entry.kind), readOptions),
  remove: (target: FileTarget, entry: FileEntry) =>
    api.delete(route(target, "remove", entry.path, entry.kind), { timeout: 120_000 }),
  upload(target: FileTarget, path: string, file: File, progress: (percent: number) => void) {
    // Fetch has no upload progress events. Preserve the REST client's explicit
    // workspace scope and session credentials on both binary transports.
    return new Promise<FileSaved>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", new URL(route(target, "upload", path), getApiBaseUrl()));
      xhr.withCredentials = true;
      xhr.timeout = 120_000;
      xhr.responseType = "json";
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      const org = getActiveOrganizationId();
      if (org) xhr.setRequestHeader("X-Organization-Id", org);
      xhr.upload.onprogress = e => {
        if (e.lengthComputable && e.total) progress(Math.round(100 * e.loaded / e.total));
      };
      const fail = () => reject(new ApiError(xhr.status, xhr.statusText, xhr.response));
      xhr.onerror = xhr.ontimeout = xhr.onabort = fail;
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve(xhr.response) : fail();
      xhr.send(file);
    });
  },
  async download(target: FileTarget, path: string) {
    const org = getActiveOrganizationId();
    const response = await fetch(new URL(route(target, "download", path), getApiBaseUrl()), {
      credentials: "include", headers: org ? { "X-Organization-Id": org } : {},
    });
    if (!response.ok) {
      const body = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
      throw new ApiError(response.status, response.statusText, body);
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = path.split("/").pop()!;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  },
};
