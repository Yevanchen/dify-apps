import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { ambientCallSource, resolveCallSource, type AuditSource } from "./call-source";

const mutations = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const resourceRoot =
  /^\/api\/(?:projects|deployments|services|backups|tokens|files|domains|servers)(?=\/|$)/;

export function changeResult(status: number) {
  if (status >= 200 && status < 300) return "accepted";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 409) return "conflict";
  if (status === 400 || status === 422) return "validation_error";
  if (status === 404) return "not_found";
  if (status >= 500) return "server_error";
  return "other";
}

export interface ChangeSubmittedEvent {
  event: "app_change_submitted";
  method: string;
  routePattern: string;
  result: ReturnType<typeof changeResult>;
  source: AuditSource;
  durationMs: number;
}

type Observer = (event: ChangeSubmittedEvent) => void | Promise<void>;

export function changeTelemetry(
  observe: Observer = (event) => console.info(JSON.stringify(event)),
): MiddlewareHandler {
  async function emit(event: ChangeSubmittedEvent) {
    try {
      await observe(event);
    } catch {
      // diagnostics-ignore: an observer failure must not change the response or expose exporter secrets.
    }
  }

  return async (c, next) => {
    const method = c.req.method;
    if (!mutations.has(method)) return next();
    const root = resourceRoot.exec(c.req.path)?.[0];
    if (!root) return next();

    const start = performance.now();
    await next();

    // The last registered template is available even when a guard stops dispatch.
    // For unmatched paths retain only the allowlisted root, never the requested suffix.
    const template = routePath(c, -1);
    const routePattern =
      template === root || template.startsWith(`${root}/`)
        ? template.replace(/\/(?::[^/]+|\*)/g, "/:id")
        : `${root}/*`;
    void emit({
      event: "app_change_submitted",
      method,
      routePattern,
      result: changeResult(c.res.status),
      source: c.get("ctx") ? resolveCallSource(c) : (ambientCallSource() ?? "system"),
      durationMs: Math.round(performance.now() - start),
    });
  };
}
