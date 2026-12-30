import { Readable } from "node:stream";
import { Hono } from "hono";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { repos, seedOwner, type SeededOwner } from "../../../test/modules/jobs/_harness";
import { S3Client } from "@aws-sdk/client-s3";
import { FILE_UPLOAD_BYTES } from "@repo/contracts";
import { audit } from "@repo/platform/engine/lib/audit-emitter";
import { encrypt } from "@repo/platform/engine/lib/encryption";
import { mintPatToken } from "@repo/platform/engine/lib/pat";
import { handleApiError } from "../../middleware/error-handler";
import { filesRoutes } from "./files.routes";

const app = new Hono().onError(handleApiError).route("/api/projects/:id/files", filesRoutes);
let owner: SeededOwner, projectId: string, serviceId: string;
const boundAt = "2026-01-01T00:00:00.000Z";
const bucket = { adapter: "bucket", boundAt };
function request(action: string, path: string, query: Record<string, string> = { adapter: "container", serviceId },
  body?: RequestInit["body"], auth = owner.auth) {
  const method = action === "remove" ? "DELETE" : action === "write" || action === "upload" ? "PUT" : "GET";
  return app.request(`/api/projects/${projectId}/files/${action}?${new URLSearchParams({ ...query, path })}`, {
    method, body, headers: { ...auth, "content-type": action === "upload" ? "application/octet-stream" : "application/json" },
  });
}

beforeAll(async () => {
  owner = await seedOwner();
  const group = await repos.projectGroup.create({ organizationId: owner.orgId, name: "Files", slug: "files" });
  const project = await repos.project.create({ organizationId: owner.orgId, groupId: group.id, name: "Files", slug: "files" });
  projectId = project.id;
  serviceId = (await repos.service.create({ projectId, name: "worker" })).id;
  const envKeys = ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
  await repos.project.update(projectId, { objectStorage: { provider: "aws", bucket: "test-files", boundAt, envKeys } });
  await repos.project.mergeEnvVars(projectId, "production",
    envKeys.map(key => ({ key, value: encrypt("test-fixture"), isSecret: true })), [], null);
}, 60_000);
afterEach(() => { vi.restoreAllMocks(); });

describe("authenticated project file routes", () => {
  it.each(["/../../etc/passwd", "/%2e%2e%2fetc/passwd", "/data\u0000bad", "/data//bad"])("rejects %j before exec", async path => {
    const res = await request("read", path);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "INVALID_FILE_PATH" });
  });
  it.each(["list", "read", "download", "count", "upload", "write", "remove"])("protects secrets on %s", async action => {
    const res = await request(action, "/run/secrets/credential");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FILE_PROTECTED" });
  });
  it("protects the bucket root and guards stale binding identity", async () => {
    expect((await request("remove", "/", { ...bucket, kind: "dir" })).status).toBe(400);
    const res = await request("list", "/", { ...bucket, boundAt: "previous" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "STORAGE_CHANGED" });
  });
  it("rejects oversized bodies before dispatching to storage", async () => {
    const send = vi.spyOn(S3Client.prototype, "send");
    const response = await request("upload", "/file", bucket, new Uint8Array(1), {
      ...owner.auth, "content-length": String(FILE_UPLOAD_BYTES + 1),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "FILE_TOO_LARGE" });
    const text = await request("write", "/file", bucket, JSON.stringify({ content: "中".repeat(700_000) }));
    expect(text.status).toBe(413);
    expect(send).not.toHaveBeenCalled();
  });
  it("never presents a stopped service as an empty directory", async () => {
    const res = await request("list", "/");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "CONTAINER_STOPPED" });
  });
  it("enforces authentication, tenant scope and service ownership", async () => {
    const other = await seedOwner();
    expect((await request("list", "/", bucket, undefined, {})).status).toBe(401);
    expect((await request("list", "/", bucket, undefined, other.auth)).status).toBe(404);
    const group = await repos.projectGroup.create({ organizationId: owner.orgId, name: "Sibling", slug: "sibling" });
    const otherProject = await repos.project.create({ name: "Sibling", slug: "sibling", organizationId: owner.orgId, groupId: group.id });
    const sibling = await repos.service.create({ projectId: otherProject.id, name: "worker" });
    expect((await request("list", "/", { adapter: "container", serviceId: sibling.id })).status).toBe(404);
  });
  it("permits a read-only credential to inspect but never modify files", async () => {
    const pat = mintPatToken();
    await repos.personalAccessToken.create({
      userId: owner.userId, organizationId: owner.orgId, name: "test", tokenPrefix: pat.tokenPrefix,
      tokenHash: pat.tokenHash, readOnly: true, scoped: false, expiresAt: null,
    });
    const auth = { Authorization: `Bearer ${pat.token}` };
    const send = vi.spyOn(S3Client.prototype, "send").mockImplementation(async () => ({ Contents: [] }));
    expect((await request("list", "/", bucket, undefined, auth)).status).toBe(200);
    for (const name of ["write", "remove", "upload"]) {
      expect((await request(name, "/file", { ...bucket, kind: "file" }, undefined, auth)).status).toBe(403);
    }
    expect(send).toHaveBeenCalledOnce();
  });
  it("surfaces stale writes and does not return upstream error data", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockImplementationOnce(async () => ({ ETag: '"old"' }))
      .mockImplementationOnce(async () => {
      throw { $metadata: { httpStatusCode: 412 } };
    }).mockImplementationOnce(async () => { throw new Error("private provider response"); });
    const res = await request("write", "/file", bucket, JSON.stringify({ content: "draft", expectedEtag: '"old"' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "FILE_CONFLICT" });
    expect(send.mock.calls[1][0].input).toMatchObject({ IfMatch: '"old"' });
    const offline = await request("list", "/", bucket);
    expect(offline.status).toBe(503);
    expect(await offline.json()).toEqual({ error: expect.not.stringContaining("private"), code: "STORAGE_UNREACHABLE" });
  });
  it("emits only metadata with the caller source and serves binary bytes as attachments", async () => {
    const bytes = new Uint8Array([0, 255, 10]);
    const record = vi.spyOn(audit, "recordAsync");
    vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
      if (command.constructor.name === "GetObjectCommand") return { Body: Readable.from([bytes]), ContentLength: bytes.length };
      return { ETag: command.constructor.name === "HeadObjectCommand" ? '"v1"' : '"v2"', ContentLength: bytes.length };
    });
    expect((await request("upload", "/a", bucket, bytes)).status).toBe(200);
    expect((await request("write", "/a", bucket, JSON.stringify({ content: "private file text", expectedEtag: '"v1"' }))).status).toBe(200);
    const res = await request("download", "/空 'file'.txt", bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment;");
    expect(res.headers.get("content-disposition")).toContain("%E7%A9%BA%20%27file%27.txt");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    const query = { ...bucket, kind: "file" };
    expect(await (await request("count", "/a", query)).json()).toEqual({ files: 1, dirs: 0, totalBytes: 3 });
    expect((await request("remove", "/a", query)).status).toBe(200);
    const events = record.mock.calls.filter(([, event]) => event.eventType.startsWith("file:"));
    expect(events.map(([, event]) => event.eventType)).toEqual(["file:write", "file:write", "file:delete"]);
    expect(events.every(([ctx, event]) => ctx.source === "api" && event.resourceId === projectId)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("private file text");
  });
});
