import { Readable } from "node:stream";
import {
  DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { FILE_EDITOR_BYTES, type FileEntry, type FileVersion } from "@repo/contracts";
import { AppError, buildObjectStorageEnv, isAwsS3Endpoint, NotFoundError } from "@repo/core";
import { repos, type Project } from "@repo/db";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { env } from "../../config";
import { decrypt } from "../../lib/encryption";
import { assertPublicUrl, resolvePinnedHost } from "../../lib/ssrf-guard";
import type { FileStore } from "./index";
import { checkSize, conflict, editorFile, filePath, unreachable } from "./path-safety";

// Resolve the SDK's final destination on each connection. Keep its signed
// Host header and TLS identity, but do not let a second DNS lookup redirect it.
class PublicBucketHandler extends NodeHttpHandler {
  override async handle(...[request, options]: Parameters<NodeHttpHandler["handle"]>) {
    const pinned = request.clone();
    pinned.hostname = (await resolvePinnedHost(request.hostname)).ip;
    return super.handle(pinned, options);
  }
}

export async function openBucketFiles(project: Project, boundAt: string): Promise<FileStore> {
  const binding = project.objectStorage;
  if (!binding) throw new NotFoundError("Storage binding");
  if (binding.boundAt !== boundAt) throw new AppError("Storage binding changed.", 409, "STORAGE_CHANGED");
  if (env.CLOUD_MODE && binding.endpoint) await assertPublicUrl(binding.endpoint, { allowHttp: true });

  // Project storage writes both external and linked MinIO credentials to the
  // encrypted, shared production env. Only read the two roles this binding owns.
  const keys = buildObjectStorageEnv(binding, { accessKeyId: "id", secretAccessKey: "secret" }, project.framework);
  const rows = await repos.project.listEnvVars(project.id, "production", null);
  function credential(role: "accessKeyId" | "secretAccessKey") {
    const key = keys.find(item => item.role === role)?.key;
    const row = rows.find(item => item.key === key && !item.serviceId && !item.externalSecret);
    if (!key || !binding?.envKeys.includes(key) || !row?.value) throw unreachable();
    return decrypt(row.value);
  }
  const client = new S3Client({
    credentials: { accessKeyId: credential("accessKeyId"), secretAccessKey: credential("secretAccessKey") },
    endpoint: binding.endpoint || undefined, region: binding.region || "us-east-1",
    forcePathStyle: binding.forcePathStyle ?? !isAwsS3Endpoint(binding.endpoint),
    ignoreConfiguredEndpointUrls: true,
    ...(env.CLOUD_MODE ? { requestHandler: new PublicBucketHandler() } : {}),
  });
  return bucketFiles(client, binding.bucket);
}

// An S3 folder is a delimited prefix, not an object with the same basename.
// Keep this distinction even if the bucket contains both "a" and "a/".
export function bucketFiles(client: S3Client, Bucket: string): FileStore {
  const persistence = { persistent: true, kind: "s3", label: Bucket } as const;
  const options = () => ({ abortSignal: AbortSignal.timeout(30_000) });
  const object = (path: string) => ({ Bucket, Key: filePath(path, "bucket").slice(1) });
  const head = (path: string) => client.send(new HeadObjectCommand(object(path)), options());

  async function* pages(prefix: string, delimiter?: string) {
    let token: string | undefined;
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket, Prefix: prefix, Delimiter: delimiter, ContinuationToken: token, MaxKeys: 1000,
      }), options());
      if (!page.Contents && !page.CommonPrefixes && page.KeyCount !== 0 && page.IsTruncated !== false) throw unreachable();
      if (page.IsTruncated && (!page.NextContinuationToken || page.NextContinuationToken === token)) throw unreachable();
      yield page;
      token = page.NextContinuationToken;
    } while (token);
  }

  async function save(raw: string, bytes: Uint8Array, version: FileVersion = {}) {
    const path = filePath(raw, "bucket");
    checkSize(bytes.length);
    const current = version.expectedEtag || version.expectedMtime ? await head(path) : undefined;
    if (current && (!current.ETag ||
        (version.expectedMtime && current.LastModified?.toISOString() !== version.expectedMtime) ||
        (version.expectedEtag && current.ETag !== version.expectedEtag))) throw conflict();
    // The condition belongs on PUT itself. A HEAD compare alone races another writer.
    const result = await client.send(new PutObjectCommand({
      ...object(path), Body: bytes,
      ...(current ? {
        IfMatch: current.ETag, ContentType: current.ContentType, ContentLanguage: current.ContentLanguage,
        ContentDisposition: current.ContentDisposition, CacheControl: current.CacheControl, Metadata: current.Metadata,
      } : { IfNoneMatch: "*" }),
    }), options()).catch(error => {
      if ([409, 412].includes(error?.$metadata?.httpStatusCode) || error?.name === "PreconditionFailed") throw conflict();
      throw error;
    });
    return { path, size: bytes.length, etag: result.ETag };
  }

  return {
    dispose: () => client.destroy(),
    async list(raw) {
      const path = filePath(raw, "bucket", "list");
      const prefix = path === "/" ? "" : path.slice(1) + "/";
      const entries: FileEntry[] = [];
      let truncated = false;
      for await (const page of pages(prefix, "/")) {
        for (const item of page.CommonPrefixes ?? []) {
          if (!item.Prefix?.startsWith(prefix) || !item.Prefix.endsWith("/")) throw unreachable();
          const name = item.Prefix.slice(prefix.length, -1);
          if (!name || name.includes("/")) throw unreachable();
          entries.push({ name, path: filePath("/" + item.Prefix, "bucket", "dir"), kind: "dir", size: 0, mtime: null });
        }
        for (const item of page.Contents ?? []) {
          if (item.Key === prefix) continue;
          if (!item.Key?.startsWith(prefix) || item.Key.slice(prefix.length).includes("/")) throw unreachable();
          entries.push({
            name: item.Key.slice(prefix.length), path: filePath("/" + item.Key, "bucket"), kind: "file",
            size: item.Size ?? 0, mtime: item.LastModified?.toISOString() ?? null, etag: item.ETag,
          });
        }
        if (entries.length >= 10_000 && page.IsTruncated) {
          truncated = true;
          break;
        }
      }
      return { path, entries, persistence, truncated };
    },
    async read(raw) {
      const path = filePath(raw, "bucket");
      const info = await head(path);
      if (info.ContentLength === undefined) throw unreachable();
      const meta = { path, size: info.ContentLength, etag: info.ETag,
        mtime: info.LastModified?.toISOString() ?? null, persistence };
      if (meta.size > FILE_EDITOR_BYTES) return editorFile(meta);
      if (!info.ETag) throw unreachable();
      const { Body } = await client.send(new GetObjectCommand({ ...object(path), IfMatch: info.ETag }), options());
      if (!Body) throw unreachable();
      const parts: Buffer[] = [];
      let length = 0;
      for await (const part of Body as Readable) {
        length += part.length;
        checkSize(length, true);
        parts.push(part);
      }
      return editorFile(meta, Buffer.concat(parts));
    },
    async write(path, content, version) {
      checkSize(Buffer.byteLength(content), true);
      return save(path, Buffer.from(content), version);
    },
    upload: save,
    async download(path) {
      const response = await client.send(new GetObjectCommand(object(path)), { abortSignal: AbortSignal.timeout(300_000) });
      if (!response.Body || response.ContentLength === undefined) {
        (response.Body as Readable | undefined)?.destroy();
        throw unreachable();
      }
      return { body: response.Body as Readable, size: response.ContentLength };
    },
    async statCount(path, kind) {
      if (kind === "file") {
        const { ContentLength } = await head(path);
        if (ContentLength === undefined) throw unreachable();
        return { files: 1, dirs: 0, totalBytes: ContentLength };
      }
      const prefix = filePath(path, "bucket", "dir").slice(1) + "/";
      const dirs = new Set<string>();
      let files = 0, totalBytes = 0;
      for await (const page of pages(prefix)) {
        for (const item of page.Contents ?? []) {
          if (!item.Key?.startsWith(prefix) || item.Size === undefined) throw unreachable();
          const relative = item.Key.slice(prefix.length);
          for (let i = relative.indexOf("/"); i !== -1; i = relative.indexOf("/", i + 1)) {
            dirs.add(relative.slice(0, i));
          }
          if (!item.Key.endsWith("/") || item.Size > 0) {
            files++;
            totalBytes += item.Size;
          }
          if (files + dirs.size > 100_000) return { files, dirs: dirs.size, totalBytes, truncated: true };
        }
      }
      return { files, dirs: dirs.size, totalBytes };
    },
    async remove(path, kind) {
      if (kind === "file") {
        await client.send(new DeleteObjectCommand(object(path)), options());
        return;
      }
      const prefix = filePath(path, "bucket", "dir").slice(1) + "/";
      for await (const page of pages(prefix)) {
        const Objects = (page.Contents ?? []).map(({ Key }) => {
          if (!Key?.startsWith(prefix)) throw unreachable();
          filePath("/" + Key, "bucket", Key.endsWith("/") ? "dir" : "file");
          return { Key };
        });
        if (!Objects.length) continue;
        const result = await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects, Quiet: true } }), options());
        if (result.Errors?.length) throw new AppError("Some files remain. Refresh and review this folder.", 409, "FILE_DELETE_PARTIAL");
      }
    },
  };
}
