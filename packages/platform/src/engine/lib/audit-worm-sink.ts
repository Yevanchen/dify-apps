import { createHash, createHmac, randomUUID } from "node:crypto";
import type { S3Client } from "@aws-sdk/client-s3";
import { diagnostics } from "@repo/core/diagnostics";

export function createAuditWormSink(env: NodeJS.ProcessEnv = process.env) {
  const bucket = env.OPENSHIP_AUDIT_WORM_S3_BUCKET?.trim();
  const webhook = env.OPENSHIP_AUDIT_WEBHOOK_URL?.trim();
  if (!bucket && !webhook) return;

  const prefix = (env.OPENSHIP_AUDIT_WORM_S3_PREFIX ?? "audit").replace(/^\/+|\/+$/g, "");
  const mode = env.OPENSHIP_AUDIT_WORM_LOCK_MODE ?? "GOVERNANCE";
  const days = env.OPENSHIP_AUDIT_WORM_RETENTION_DAYS ?? "365";
  const secret = env.OPENSHIP_AUDIT_WEBHOOK_SECRET;
  let client: S3Client | undefined;

  // Never log the error, signed request, destination URL or event itself.
  function failed(destination: string) {
    diagnostics.warn(
      "platform/audit-worm",
      `Audit export failed (${destination}). Local audit records remain available.`,
    );
  }

  async function archive(lines: string[]) {
    if (!bucket) return;
    const now = new Date();
    const until = new Date(now.getTime() + Number(days) * 86_400_000);
    if (
      (mode !== "COMPLIANCE" && mode !== "GOVERNANCE") ||
      !/^[1-9]\d*$/.test(days) ||
      !Number.isFinite(until.getTime())
    )
      return failed("S3 configuration");

    // The workspace hoists the adapters' SDK. Keep it off the disabled and webhook-only paths.
    const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
    client ??= new S3Client({
      region: env.OPENSHIP_AUDIT_WORM_S3_REGION || undefined,
      endpoint: env.OPENSHIP_AUDIT_WORM_S3_ENDPOINT || undefined,
      forcePathStyle: ["true", "1"].includes(env.OPENSHIP_AUDIT_WORM_S3_FORCE_PATH_STYLE ?? ""),
    });
    const partition = now.toISOString().slice(0, 10).replaceAll("-", "/");
    const key = [prefix, partition, `${now.getTime()}-${randomUUID()}.jsonl`]
      .filter(Boolean)
      .join("/");
    const body = lines.join("\n") + "\n";
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: "application/x-ndjson",
        ObjectLockMode: mode,
        ObjectLockRetainUntilDate: until,
        ChecksumSHA256: createHash("sha256").update(body).digest("base64"),
      }),
      { abortSignal: AbortSignal.timeout(2000) },
    );
  }

  async function post(lines: string[]) {
    if (!webhook) return;
    const url = new URL(webhook);
    if (
      !secret?.trim() ||
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return failed("webhook configuration");
    const body = `{"events":[${lines.join(",")}]}`;
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    const response = await fetch(url, {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(2000),
      headers: {
        "Content-Type": "application/json",
        "X-Dify-Audit-Signature": `sha256=${signature}`,
      },
    });
    await response.body?.cancel();
    if (!response.ok) failed("webhook");
  }

  // shortcut: single-process in-memory batch queue, upgrade to BullMQ durable queue for multi-replica guaranteed delivery
  const queue: string[] = [];
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  async function sendBatch() {
    const batch = queue.splice(0, 64);
    for (const line of batch) bytes -= Buffer.byteLength(line);
    const [s3, http] = await Promise.allSettled([archive(batch), post(batch)]);
    if (s3.status === "rejected") failed("S3");
    if (http.status === "rejected") failed("webhook");
  }

  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    while (queue.length || running) {
      running ??= sendBatch().finally(() => {
        running = undefined;
      });
      await running;
    }
  }

  function enqueue(record: object) {
    try {
      const line = JSON.stringify(record);
      const size = Buffer.byteLength(line);
      if (queue.length >= 512 || bytes + size > 4 * 1024 * 1024) return failed("queue full");
      queue.push(line);
      bytes += size;
      if (running) return;
      if (queue.length >= 64) void flush();
      else timer ??= setTimeout(flush, 1000).unref();
    } catch {
      // diagnostics-ignore: serialization failure must not change the committed audit write.
      failed("serialization");
    }
  }

  return { enqueue, flush };
}
