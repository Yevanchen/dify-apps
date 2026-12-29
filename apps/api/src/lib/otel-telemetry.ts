import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { parseTraceparent, traceparent, type TraceContext } from "bytesmap/events/server";
import {
  diagnosticContext,
  diagnosticProperty,
  errorReporter,
  setDiagnosticTelemetry,
  type DiagnosticTelemetry,
  type ErrorContext,
  type ErrorEvent,
} from "@repo/core/diagnostics";
import type { BytesMapTelemetry } from "./bytesmap-telemetry";

const kinds = { internal: 1, server: 2, client: 3, consumer: 5 };
const severities = { debug: 5, info: 9, warn: 13, error: 17, fatal: 21 };
const nanos = (millis = Date.now()) => `${millis}000000`;

// Keep the same export boundary as BytesMap. No identity, raw errors, summaries or audit diffs.
function attributes(context: ErrorContext) {
  const safe = diagnosticContext(context);
  const keys = [
    "source",
    "kind",
    "component",
    "operation",
    "requestId",
    "errorId",
    "resourceType",
    "method",
    "route",
    "statusCode",
    "attempt",
    "providerStatus",
    "category",
    "handled",
    "retryable",
  ] as const;
  return keys
    .filter((key) => safe[key] !== undefined)
    .map((key) => {
      const value = safe[key]!;
      return {
        key,
        value:
          typeof value === "boolean"
            ? { boolValue: value }
            : typeof value === "number"
              ? { doubleValue: value }
              : { stringValue: value },
      };
    });
}

function configuration(env: NodeJS.ProcessEnv) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!endpoint || !/^https?:\/\//i.test(endpoint)) return;
  try {
    const url = new URL(endpoint);
    if (url.username || url.password || url.hash) return;
    const headers = new Headers();
    for (const pair of env.OTEL_EXPORTER_OTLP_HEADERS?.split(",") ?? []) {
      if (!pair.trim()) continue;
      const separator = pair.indexOf("=");
      if (separator < 1) return;
      headers.set(
        decodeURIComponent(pair.slice(0, separator).trim()),
        decodeURIComponent(pair.slice(separator + 1).trim()),
      );
    }
    headers.set("Content-Type", "application/json");
    const path = url.pathname.replace(/\/+$/, "");
    const target = (signal: string) => {
      url.pathname = `${path}/v1/${signal}`;
      return url.href;
    };
    return { headers, traces: target("traces"), logs: target("logs") };
  } catch {
    // diagnostics-ignore: invalid URLs and encoded headers can contain credentials.
  }
}

export function createOtelTelemetry(
  env: NodeJS.ProcessEnv = process.env,
  cloud?: Pick<BytesMapTelemetry, "observer" | "observeError">,
) {
  const config = configuration(env);
  if (!config) return;
  const { headers, traces, logs } = config;
  const service = env.OTEL_SERVICE_NAME?.trim() || "dify-apps-api";
  const resource = { attributes: [{ key: "service.name", value: { stringValue: service } }] };
  const scope = { name: "openship.diagnostics" };
  const active = new AsyncLocalStorage<{
    ids: TraceContext;
    context: ErrorContext;
    failed: boolean;
  }>();
  const queue: { signal: "logs" | "traces"; record: object }[] = [];
  const shutdown = new AbortController();
  let closed = false;
  let draining: Promise<void> | undefined;
  let disconnect: (() => void) | undefined;

  function enqueue(signal: "logs" | "traces", record: object) {
    if (closed) return;
    if (queue.length >= 512) queue.shift();
    queue.push({ signal, record });
  }

  async function send(url: string, payload: object) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "error",
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(2000)]),
      });
      await response.body?.cancel();
    } catch {
      // diagnostics-ignore: best effort only. Never report transport errors or recurse into this observer.
    }
  }

  async function sendBatch() {
    const batch = queue.splice(0, 64);
    const spans = batch.filter((item) => item.signal === "traces").map((item) => item.record);
    const logRecords = batch.filter((item) => item.signal === "logs").map((item) => item.record);
    await Promise.all([
      spans.length &&
        send(traces, { resourceSpans: [{ resource, scopeSpans: [{ scope, spans }] }] }),
      logRecords.length &&
        send(logs, { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords }] }] }),
    ]);
  }

  async function flush() {
    while (!shutdown.signal.aborted && (queue.length || draining)) {
      draining ??= sendBatch().finally(() => {
        draining = undefined;
      });
      await draining;
    }
  }

  const timer = setInterval(() => {
    if (!draining) void flush();
  }, 1000);
  timer.unref();

  function log(
    name: string,
    severity: ErrorEvent["severity"],
    context: ErrorContext,
    time = Date.now(),
  ) {
    const span = active.getStore();
    const ids =
      context.traceId && context.spanId
        ? parseTraceparent(`00-${context.traceId}-${context.spanId}-01`)
        : span?.ids;
    if (span && ids?.spanId === span.ids.spanId && severities[severity] >= 17) span.failed = true;
    enqueue("logs", {
      timeUnixNano: nanos(time),
      severityNumber: severities[severity],
      severityText: severity.toUpperCase(),
      body: { stringValue: name },
      attributes: attributes(context),
      traceId: ids?.traceId,
      spanId: ids?.spanId,
    });
  }

  // Core has one observer slot. When Cloud telemetry is active it owns propagation and sampling.
  const observer: DiagnosticTelemetry = {
    start(context, options) {
      const existing = cloud?.observer.start(context, options);
      const parent = options.parent
        ? parseTraceparent(options.parent)
        : options.root
          ? undefined
          : active.getStore()?.ids;
      const ids = {
        traceId:
          existing?.correlation.traceId ?? parent?.traceId ?? randomBytes(16).toString("hex"),
        spanId: existing?.correlation.spanId ?? randomBytes(8).toString("hex"),
        traceFlags: existing?.correlation.traceFlags ?? parent?.traceFlags ?? 1,
      };
      const span = { ids, context: { ...context, ...ids }, failed: false };
      const startTimeUnixNano = nanos();
      const name =
        context.operation ??
        (context.kind === "http"
          ? `${context.method ?? "HTTP"} ${context.route ?? "[unmatched]"}`
          : (context.component ?? context.kind ?? "operation"));
      let ended = false;
      return {
        correlation: ids,
        run: (work) => active.run(span, () => (existing ? existing.run(work) : work())),
        end(extra = {}, error) {
          if (ended) return;
          ended = true;
          existing?.end(extra, error);
          if (!(ids.traceFlags & 1)) return;
          const result = { ...span.context, ...extra };
          const status = result.statusCode ?? 0;
          const failed =
            status >= 500 ||
            ((options.kind !== "server" || !status) &&
              (span.failed ||
                (error !== undefined && diagnosticProperty(error, "name") !== "AbortError")));
          enqueue("traces", {
            traceId: ids.traceId,
            spanId: ids.spanId,
            parentSpanId: parent?.spanId,
            flags: ids.traceFlags,
            name,
            kind: kinds[options.kind ?? "internal"],
            startTimeUnixNano,
            endTimeUnixNano: nanos(),
            attributes: attributes(result),
            status: { code: failed ? 2 : 0 },
          });
        },
      };
    },
    enrich(context) {
      cloud?.observer.enrich(context);
      const span = active.getStore();
      if (span) Object.assign(span.context, context);
    },
    event(name, context) {
      cloud?.observer.event(name, context);
      log(name, /\.(failed|unhealthy|unavailable|lost)$/.test(name) ? "error" : "info", {
        ...active.getStore()?.context,
        ...context,
      });
    },
    traceparent() {
      const ids = active.getStore()?.ids;
      return ids && traceparent(ids);
    },
  };

  function observeError(event: Readonly<ErrorEvent>) {
    cloud?.observeError(event);
    const { source, kind, untrusted } = event.context;
    if (untrusted || kind === "client" || (source && source !== "api" && source !== "worker"))
      return;
    log(
      `OpenShip ${event.category} error`,
      event.severity,
      { ...event.context, category: event.category, errorId: event.errorId },
      Date.parse(event.timestamp),
    );
  }

  return {
    observer,
    observeError,
    flush,
    install() {
      if (closed || disconnect) return;
      const stopTracing = setDiagnosticTelemetry(observer);
      const stopErrors = errorReporter.setObserver(observeError);
      disconnect = () => {
        stopTracing();
        stopErrors();
      };
    },
    async close(deadlineMs = 2000) {
      if (closed) return draining;
      closed = true;
      disconnect?.();
      clearInterval(timer);
      const deadline = setTimeout(() => shutdown.abort(), deadlineMs);
      try {
        await flush();
      } finally {
        clearTimeout(deadline);
        active.disable();
        queue.length = 0;
      }
    },
  };
}
