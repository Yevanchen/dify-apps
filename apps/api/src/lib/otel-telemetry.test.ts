import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  diagnosticTraceparent,
  emitDiagnosticEvent,
  errorReporter,
  startDiagnosticSpan,
} from "@repo/core/diagnostics";
import { enrichErrorContext, withDiagnosticSpan } from "@repo/core/diagnostics/node";
import { createOtelTelemetry } from "./otel-telemetry";

let server: Server;
let endpoint: string;
let otel: ReturnType<typeof createOtelTelemetry>;
const requests: { path: string; headers: IncomingHttpHeaders; body: any }[] = [];

beforeEach(async () => {
  requests.length = 0;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      path: req.url!,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res.writeHead(200).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  errorReporter.setEnabled(true);
  errorReporter.setSink(() => {});
});

afterEach(async () => {
  await errorReporter.flush();
  errorReporter.setEnabled(false);
  await otel?.close();
  vi.unstubAllGlobals();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it("exports correlated OTLP JSON over HTTP without raw errors or identity", async () => {
  otel = createOtelTelemetry({
    OTEL_EXPORTER_OTLP_ENDPOINT: endpoint + "/prefix//",
    OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer%20sensitive%3D, x%2Dtest=a%2Cb=c",
    OTEL_SERVICE_NAME: "custom-api",
  });
  otel!.install();
  const traceId = "a".repeat(32);
  const parent = "b".repeat(16);
  await withDiagnosticSpan(
    { kind: "http", method: "GET", route: "/projects/:id" },
    async () => {
      expect(diagnosticTraceparent()).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
      await withDiagnosticSpan(
        { operation: "projects.get" },
        async () => {
          enrichErrorContext({
            component: "lookup",
            userId: "private-user",
            organizationId: "private-org",
          });
          emitDiagnosticEvent("projects.read", {});
          errorReporter.capture(new Error("secret-error-details"), {
            source: "api",
            severity: "error",
          });
          errorReporter.capture(new Error("untrusted"), { untrusted: true });
        },
        { kind: "client" },
      );
    },
    { kind: "server", parent: `00-${traceId}-${parent}-01`, root: true },
  );
  expect(diagnosticTraceparent()).toBeUndefined();
  await otel!.close();
  expect(requests).toHaveLength(2);
  for (const { headers, body } of requests) {
    expect(headers).toMatchObject({
      "content-type": "application/json",
      authorization: "Bearer sensitive=",
      "x-test": "a,b=c",
    });
    expect(JSON.stringify(body)).not.toMatch(/private-|secret-error|sensitive|untrusted/);
  }
  const traces = requests.find((r) => r.path === "/prefix/v1/traces")!.body.resourceSpans[0];
  const logs = requests.find((r) => r.path === "/prefix/v1/logs")!.body.resourceLogs[0];
  expect(logs.resource).toEqual(traces.resource);
  expect(logs.resource.attributes).toContainEqual({
    key: "service.name",
    value: { stringValue: "custom-api" },
  });
  const [child, root] = traces.scopeSpans[0].spans;
  expect(root).toMatchObject({ name: "GET /projects/:id", kind: 2, traceId, parentSpanId: parent });
  expect(child).toMatchObject({
    name: "projects.get",
    kind: 3,
    traceId,
    parentSpanId: root.spanId,
    status: { code: 2 },
  });
  expect(child.attributes).toContainEqual({ key: "component", value: { stringValue: "lookup" } });
  expect(child.startTimeUnixNano).toMatch(/^\d{19}$/);
  expect(BigInt(child.endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(child.startTimeUnixNano));
  const records = logs.scopeLogs[0].logRecords;
  expect(records).toHaveLength(2);
  expect(records[0]).toMatchObject({
    traceId,
    spanId: child.spanId,
    body: { stringValue: "projects.read" },
  });
  expect(records[1]).toMatchObject({ traceId, spanId: child.spanId, severityNumber: 17 });
  expect(startDiagnosticSpan({})).toBeUndefined();
});

it("disables missing or invalid destinations and malformed headers without exposing values", () => {
  for (const url of [undefined, "", "https://", "ftp://host", "http://secret@host"])
    expect(createOtelTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: url })).toBeUndefined();
  for (const headers of ["malformed", "x=%ZZ", "x=value%0D%0Abad"])
    expect(
      createOtelTelemetry({
        OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
        OTEL_EXPORTER_OTLP_HEADERS: headers,
      }),
    ).toBeUndefined();
});

it("batches bursts, drops oldest first and drains concurrent flushes once", async () => {
  otel = createOtelTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint });
  otel!.install();
  for (let i = 0; i < 515; i++) emitDiagnosticEvent(`event.${i}`, {});
  await Promise.all([otel!.flush(), otel!.flush(), otel!.close()]);
  const batches = requests.map((r) => r.body.resourceLogs[0].scopeLogs[0].logRecords);
  expect(batches.map((batch) => batch.length)).toEqual(Array(8).fill(64));
  expect(batches[0][0].body.stringValue).toBe("event.3");
  expect(JSON.stringify(requests[0]!.body)).toContain("dify-apps-api");
});

it("preserves the Cloud observer and its span IDs, even on OTLP transport failure", async () => {
  const ids = { traceId: "a".repeat(32), spanId: "c".repeat(16), traceFlags: 1 };
  const end = vi.fn();
  const cloud = {
    observer: {
      start: () => ({ correlation: ids, run: <T>(work: () => T) => work(), end }),
      event: vi.fn(),
      enrich: vi.fn(),
      traceparent: vi.fn(),
    },
    observeError: vi.fn(),
  };
  const send = vi.fn().mockRejectedValue(new Error("sensitive transport failure"));
  vi.stubGlobal("fetch", send);
  otel = createOtelTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint }, cloud);
  otel!.install();
  await withDiagnosticSpan({}, async () => {
    emitDiagnosticEvent("projects.created", {});
    errorReporter.capture(new Error("test"));
  });
  await expect(otel!.close()).resolves.toBeUndefined();
  expect(cloud.observer.event).toHaveBeenCalledOnce();
  expect(cloud.observeError).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(2);
  for (const [, init] of send.mock.calls) {
    expect(init.body).toContain(ids.spanId);
    expect(init.redirect).toBe("error");
  }
});

it("exports on the timer without awaiting network I/O and aborts a stalled collector on close", async () => {
  const started = new Promise<void>((resolve) => {
    server.removeAllListeners("request");
    server.on("request", () => resolve());
  });
  otel = createOtelTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint });
  otel!.install();
  await expect(withDiagnosticSpan({}, async () => "ok")).resolves.toBe("ok");
  await started;
  const before = Date.now();
  await otel!.close(50);
  expect(Date.now() - before).toBeLessThan(1500);
});

it("delivers the same trace and error correlation to both configured exporters", async () => {
  const { createBytesMapTelemetry } = await import("./bytesmap-telemetry");
  const cloud = createBytesMapTelemetry(
    {
      endpoint,
      dataset: "3df4c77e-d825-427d-9b23-f281d65a4d03",
      token: "bmap_event_" + "t".repeat(43),
      environment: "test",
      sampleRate: 1,
    },
    "test",
    { allowPlaintextLoopback: true },
  );
  cloud.install();
  try {
    otel = createOtelTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint + "/otel" }, cloud);
    otel!.install();
    await withDiagnosticSpan({ operation: "projects.get" }, async () => {
      errorReporter.capture(new Error("private"), { source: "api", severity: "error" });
    });
    await Promise.all([otel!.flush(), cloud.flush()]);
    const trace = (prefix: string) =>
      requests.find((r) => r.path.startsWith(prefix + "/v1/traces"))!.body.resourceSpans[0]
        .scopeSpans[0].spans[0];
    const log = (prefix: string) =>
      requests.find((r) => r.path.startsWith(prefix + "/v1/logs"))!.body.resourceLogs[0]
        .scopeLogs[0].logRecords[0];
    const { traceId, spanId } = trace("");
    expect(trace("/otel")).toMatchObject({ traceId, spanId });
    expect(log("")).toMatchObject({ traceId, spanId });
    expect(log("/otel")).toMatchObject({ traceId, spanId });
  } finally {
    await otel?.close();
    await cloud.close();
  }
});
