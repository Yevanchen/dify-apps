import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAuditWormSink } from "./audit-worm-sink";

const { create, send, client, warn } = vi.hoisted(() => ({
  create: vi.fn(),
  send: vi.fn(),
  client: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("@repo/db", () => ({ repos: { auditEvent: { create } } }));
vi.mock("@repo/core/diagnostics", () => ({
  diagnostics: { warn, error: vi.fn() },
  emitDiagnosticEvent: vi.fn(),
}));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-s3")>()),
  S3Client: class {
    constructor(config: object) {
      client(config);
    }
    send = send;
  },
}));

const row = {
  id: "event-1",
  organizationId: "org",
  eventType: "project.created",
  createdAt: "2026-12-20T00:00:00.000Z",
  after: { name: "你好\nworld" },
};
const secret = "webhook-signing-secret";
let server: Server;
let endpoint: string;
const received: { headers: IncomingHttpHeaders; body: string }[] = [];

beforeEach(async () => {
  vi.resetAllMocks();
  received.length = 0;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/audit`;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

it("archives only stored rows, flushes async writes, and signs exactly the JSON sent to the webhook", async () => {
  vi.stubEnv("OPENSHIP_AUDIT_WORM_S3_BUCKET", "locked");
  vi.stubEnv("OPENSHIP_AUDIT_WORM_S3_PREFIX", "/company/logs/");
  vi.stubEnv("OPENSHIP_AUDIT_WORM_S3_REGION", "us-east-2");
  vi.stubEnv("OPENSHIP_AUDIT_WORM_S3_ENDPOINT", "https://s3.example.test");
  vi.stubEnv("OPENSHIP_AUDIT_WORM_S3_FORCE_PATH_STYLE", "true");
  vi.stubEnv("OPENSHIP_AUDIT_WORM_LOCK_MODE", "COMPLIANCE");
  vi.stubEnv("OPENSHIP_AUDIT_WORM_RETENTION_DAYS", "30");
  vi.stubEnv("OPENSHIP_AUDIT_WEBHOOK_URL", endpoint);
  vi.stubEnv("OPENSHIP_AUDIT_WEBHOOK_SECRET", secret);
  const { audit, flushAudit } = await import("./audit-emitter");
  const next = { ...row, id: "event-2" };
  create.mockResolvedValueOnce(row).mockResolvedValueOnce(null).mockResolvedValueOnce(next);
  await audit.record(row, row);
  await audit.record(row, row);
  audit.recordAsync(row, row);
  expect(send).not.toHaveBeenCalled();
  const started = Date.now();
  await Promise.all([flushAudit(), flushAudit()]);
  expect(send).toHaveBeenCalledOnce();
  expect(client).toHaveBeenCalledWith({
    region: "us-east-2",
    endpoint: "https://s3.example.test",
    forcePathStyle: true,
  });
  const command = send.mock.calls[0]![0];
  expect(command.constructor.name).toBe("PutObjectCommand");
  const body = `${JSON.stringify(row)}\n${JSON.stringify(next)}\n`;
  expect(command.input).toMatchObject({
    Bucket: "locked",
    Key: expect.stringMatching(/^company\/logs\/\d{4}\/\d{2}\/\d{2}\/\d+-[0-9a-f-]{36}\.jsonl$/),
    Body: body,
    ContentType: "application/x-ndjson",
    ObjectLockMode: "COMPLIANCE",
    ChecksumSHA256: createHash("sha256").update(body).digest("base64"),
  });
  const until = command.input.ObjectLockRetainUntilDate;
  expect(until).toBeInstanceOf(Date);
  expect(until.getTime()).toBeGreaterThanOrEqual(started + 30 * 86_400_000);
  expect(until.getTime()).toBeLessThanOrEqual(Date.now() + 30 * 86_400_000);
  expect(received).toHaveLength(1);
  const request = received[0]!;
  expect(JSON.parse(request.body)).toEqual({ events: [row, next] });
  expect(request.headers["content-type"]).toBe("application/json");
  expect(request.headers["x-dify-audit-signature"]).toBe(
    "sha256=" + createHmac("sha256", secret).update(request.body).digest("hex"),
  );
  expect(JSON.stringify(request)).not.toContain(secret);
});

it("defaults to 365 days of GOVERNANCE and isolates transport failures without exposing secrets", async () => {
  const sink = createAuditWormSink({
    OPENSHIP_AUDIT_WORM_S3_BUCKET: "locked",
    OPENSHIP_AUDIT_WEBHOOK_URL: endpoint,
    OPENSHIP_AUDIT_WEBHOOK_SECRET: secret,
  })!;
  send.mockRejectedValue(new Error(secret));
  const before = Date.now();
  sink.enqueue(row);
  await sink.flush();
  const { ObjectLockMode, ObjectLockRetainUntilDate } = send.mock.calls[0]![0].input;
  expect(ObjectLockMode).toBe("GOVERNANCE");
  expect(ObjectLockRetainUntilDate.getTime() - before).toBeGreaterThanOrEqual(365 * 86_400_000);
  expect(received).toHaveLength(1);
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
});

it("will not send unsigned webhooks or fall back to weaker retention on invalid configuration", async () => {
  expect(createAuditWormSink({})).toBeUndefined();
  for (const invalid of [
    { OPENSHIP_AUDIT_WORM_LOCK_MODE: "other" },
    { OPENSHIP_AUDIT_WORM_RETENTION_DAYS: "0" },
  ]) {
    const sink = createAuditWormSink({
      OPENSHIP_AUDIT_WORM_S3_BUCKET: "locked",
      OPENSHIP_AUDIT_WEBHOOK_URL: endpoint,
      ...invalid,
    })!;
    sink.enqueue(row);
    await sink.flush();
  }
  expect(send).not.toHaveBeenCalled();
  expect(received).toEqual([]);
});

it("keeps batches bounded and drains events enqueued during delivery", async () => {
  const sink = createAuditWormSink({ OPENSHIP_AUDIT_WORM_S3_BUCKET: "locked" })!;
  let finish!: () => void;
  send.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  for (let i = 0; i < 64; i++) sink.enqueue(row);
  const flushing = sink.flush();
  sink.enqueue({ ...row, id: "last" });
  finish();
  await flushing;
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]![0].input.Body.trim().split("\n")).toHaveLength(64);
  expect(JSON.parse(send.mock.calls[1]![0].input.Body).id).toBe("last");
});

it("never forwards signed audit data across a redirect or exposes a failed webhook URL", async () => {
  const paths: string[] = [];
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    paths.push(req.url!);
    if (req.url === "/other") res.writeHead(200).end();
    else res.writeHead(307, { location: "/other" }).end();
  });
  const sink = createAuditWormSink({
    OPENSHIP_AUDIT_WORM_S3_BUCKET: "locked",
    OPENSHIP_AUDIT_WEBHOOK_URL: endpoint + "?private-query",
    OPENSHIP_AUDIT_WEBHOOK_SECRET: secret,
  })!;
  sink.enqueue(row);
  await sink.flush();
  expect(paths).toEqual(["/audit?private-query"]);
  expect(send).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private-query|webhook-signing-secret/);
});
