import { Readable } from "node:stream";
import type { Context } from "hono";
import { AppError, NotFoundError, ValidationError, cloudProjectActivityScope } from "@repo/core";
import type { FileTarget, FileWrite } from "@repo/contracts";
import { repos } from "@repo/db";
import { authorization } from "@repo/platform/engine/lib/authorization";
import { audit, operationAuditContext } from "@repo/platform/engine/lib/audit-emitter";
import { withCloudWorkspaceActivity } from "@repo/platform/engine/lib/cloud-workspace-lock";
import { assertResourceInOrg } from "@repo/platform/engine/lib/resource-access";
import {
  filePath, openBucketFiles, openServiceFiles, unreachable, type FileStore,
} from "@repo/platform/engine/modules/files/index";
import { param } from "../../lib/controller-helpers";
import { applyOperationContext, operationContext } from "../../lib/operation-context";

type Action = "list" | "read" | "download" | "count" | "write" | "upload" | "remove";

function requestTarget(c: Context, projectId: string): FileTarget {
  const { adapter, serviceId, boundAt } = c.req.query();
  if (adapter === "container" && serviceId && !boundAt) return { adapter, projectId, serviceId };
  if (adapter === "bucket" && boundAt && !serviceId) return { adapter, projectId, boundAt };
  throw new ValidationError("Choose a service or connected bucket.");
}

async function readWrite(c: Context): Promise<FileWrite> {
  let input: FileWrite;
  try {
    input = await c.req.json<FileWrite>();
  } catch {
    // Never propagate a parser error containing a fragment of the document.
    throw new ValidationError("Invalid file update.");
  }
  const valid = (value: unknown) => value === undefined ||
    (typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value) && value !== "*");
  if (typeof input?.content !== "string" || !valid(input.expectedMtime) || !valid(input.expectedEtag))
    throw new ValidationError("Check the file content and version.");
  return input;
}

function storageError(error: unknown, target: FileTarget, action: Action) {
  if (error instanceof AppError) return error.statusCode >= 500 ? unreachable() : error;
  // Provider errors may include signed headers or request bytes. Only return
  // stable status codes and our own copy, even to diagnostics.
  const provider = error as { $metadata?: { httpStatusCode?: number }; statusCode?: number; name?: string };
  const status = provider?.$metadata?.httpStatusCode ?? provider?.statusCode;
  if (target.adapter === "bucket") {
    if (provider?.name === "NoSuchBucket") return unreachable();
    if (status === 412 || status === 409 || provider?.name === "PreconditionFailed" ||
        (status === 404 && action === "write"))
      return new AppError("The file changed. Reload before saving.", 409, "FILE_CONFLICT");
    if (status === 404 && action !== "list") return new NotFoundError("File");
  } else if (status === 404 || (error instanceof Error && /container .*not running|no such container/i.test(error.message))) {
    return new AppError("Start the container to browse its files.", 409, "CONTAINER_STOPPED");
  }
  return unreachable();
}

export function filesAction(action: Action) {
  return async (c: Context) => {
    const projectId = param(c, "id");
    const mutate = action === "write" || action === "upload" || action === "remove";
    const ctx = await authorization.authorize(operationContext(c), {
      resourceType: "project", resourceId: projectId, action: mutate ? "write" : "read",
    });
    applyOperationContext(c, ctx);
    const target = requestTarget(c, projectId);
    const kind = c.req.query("kind");
    const folder = (action === "count" || action === "remove") && kind === "dir";
    const path = filePath(c.req.query("path") ?? "", target.adapter, action === "list" ? "list" : folder ? "dir" : "file");
    const update = action === "write" ? await readWrite(c) : undefined;
    const bytes = action === "upload" ? new Uint8Array(await c.req.arrayBuffer()) : undefined;
    const project = await repos.project.findById(projectId);
    assertResourceInOrg(project, "Project", ctx.organizationId, projectId);

    const run = async () => {
      let store: FileStore | undefined;
      let streaming = false;
      try {
        store = target.adapter === "container"
          ? await openServiceFiles(project, target.serviceId)
          : await openBucketFiles(project, target.boundAt);
        let result;
        switch (action) {
          case "list": return c.json(await store.list(path));
          case "read": return c.json(await store.read(path));
          case "download": {
            const { body, size } = await store.download(path);
            body.once("close", store.dispose);
            const response = c.body(Readable.toWeb(body) as ReadableStream, 200, {
              "Content-Type": "application/octet-stream", "Content-Length": String(size),
            });
            streaming = true;
            return response;
          }
          case "count":
          case "remove":
            if (kind !== "dir" && kind !== "file") throw new ValidationError("Choose a file or folder.");
            if (action === "count") return c.json(await store.statCount(path, kind));
            await store.remove(path, kind);
            result = { path };
            break;
          case "write":
            result = await store.write(path, update!.content, {
              expectedEtag: update!.expectedEtag, expectedMtime: update!.expectedMtime,
            });
            break;
          case "upload":
            result = await store.upload(path, bytes!);
            break;
        }
        audit.recordAsync(operationAuditContext(ctx), {
          eventType: action === "remove" ? "file:delete" : "file:write",
          source: ctx.source ?? "api", resourceType: "project", resourceId: projectId,
          after: { ...target, path, operation: action, kind: action === "remove" ? kind : "file" },
        });
        return c.json(result);
      } catch (error) {
        throw storageError(error, target, action);
      } finally {
        if (!streaming) store?.dispose();
      }
    };
    return target.adapter === "container"
      ? withCloudWorkspaceActivity(project.workspaceId, run, c.req.raw.signal, { scope: cloudProjectActivityScope(projectId) })
      : run();
  };
}
