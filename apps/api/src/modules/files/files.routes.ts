import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { FILE_EDITOR_BYTES, FILE_UPLOAD_BYTES } from "@repo/contracts";
import { secureRouter } from "../../lib/secure-router";
import { filesAction } from "./files.controller";

const r = secureRouter(new Hono(), {
  module: "files", basePath: "/api/projects/:id/files",
  mcpExcluded: "Interactive file browser with binary transfers and confirmation before recursive deletion.",
});
const read = { tag: "project:read" } as const;
const write = { tag: "project:write", auditHandledByOperation: true } as const;

// Apply limits and response headers on both sides of the Cloud gateway. Its
// streaming proxy deliberately forwards only the response content type.
r.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "private, no-store");
  c.header("X-Content-Type-Options", "nosniff");
  if (c.res.ok && c.req.path.endsWith("/download")) {
    const name = c.req.query("path")?.split("/").pop() || "download";
    const encoded = encodeURIComponent(name).replace(/['()*]/g, ch => "%" + ch.charCodeAt(0).toString(16));
    c.header("Content-Disposition", `attachment; filename="download"; filename*=UTF-8''${encoded}`);
  }
});
const limit = (maxSize: number) => bodyLimit({
  maxSize, onError: c => c.json({ error: "This file exceeds the size limit.", code: "FILE_TOO_LARGE" }, 413),
});
r.use("/upload", limit(FILE_UPLOAD_BYTES));
r.use("/write", limit(FILE_EDITOR_BYTES * 6 + 1024)); // JSON escaping, followed by a UTF-8 byte check
r.get("/list", read, filesAction("list"));
r.get("/read", read, filesAction("read"));
r.get("/download", read, filesAction("download"));
r.get("/count", read, filesAction("count"));
r.put("/write", write, filesAction("write"));
r.put("/upload", write, filesAction("upload"));
r.delete("/remove", write, filesAction("remove"));

export const filesRoutes = r.hono;
