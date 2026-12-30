import { Type, type Static } from "@sinclair/typebox";
import type { DeploymentEvent } from "./deployment-resources";
import type { ResourceOperationSchema, ResourceOperations } from "./resource-operations";

const nullableString = Type.Union([Type.String(), Type.Null()]);
const nullableNumber = Type.Union([Type.Number(), Type.Null()]);
const object = Type.Record(Type.String(), Type.Unknown());
const nullableObject = Type.Union([object, Type.Null()]);
const optionalRetention = Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]));
const policyFields = {
  cronExpression: Type.Optional(nullableString), triggerOnPreDeploy: Type.Optional(Type.Boolean()),
  enableWebhook: Type.Optional(Type.Boolean()), retainCount: optionalRetention, retainDays: optionalRetention,
  payloadKind: Type.Optional(Type.String({ minLength: 1 })), payloadConfig: Type.Optional(object),
  preHook: Type.Optional(nullableString), postHook: Type.Optional(nullableString), enabled: Type.Optional(Type.Boolean()),
  encryptionAtRest: Type.Optional(Type.Boolean()),
};
export const CreateBackupPolicySchema = Type.Object({
  ...policyFields, serviceId: Type.Optional(nullableString), destinationId: Type.String({ minLength: 1 }),
});
// Unknown fields cannot reach the retained service's explicit write allowlist.
export const UpdateBackupPolicySchema = Type.Object({
  ...policyFields, destinationId: Type.Optional(Type.String({ minLength: 1 })),
  rotateWebhookToken: Type.Optional(Type.Boolean()), hookTimeoutSeconds: Type.Optional(Type.Integer({ minimum: 1 })),
});
export const ListBackupRunsSchema = Type.Object({
  serviceId: Type.Optional(Type.String({ minLength: 1 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
  /** Continue before the last run in the previous page (newest first). */
  before: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
  /** Active runs are listed separately from paginated history. */
  active: Type.Optional(Type.Boolean()),
});
export type ListBackupRunsInput = Static<typeof ListBackupRunsSchema>;
export const RunBackupPolicySchema = Type.Object({ serviceId: Type.Optional(Type.String({ minLength: 1 })) });
export const ProtectBackupRunSchema = Type.Object({ until: Type.Optional(Type.String()), protected: Type.Optional(Type.Boolean()) });
export const PrepareBackupRestoreSchema = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal("in_place"), Type.Literal("to_fork")])),
  targetMode: Type.Optional(Type.Union([Type.Literal("copy"), Type.Literal("in_place")])),
  forkMailServerId: Type.Optional(nullableString),
});
export const ApplyBackupRestoreSchema = Type.Object({ confirmationToken: Type.String({ minLength: 1, maxLength: 256 }) });

export const BackupPolicySchema = Type.Object({
  id: Type.String(), sourceKind: Type.String(), projectId: nullableString, serviceId: nullableString, mailServerId: nullableString,
  destinationId: Type.String(), enabled: Type.Boolean(), cronExpression: nullableString, triggerOnPreDeploy: Type.Boolean(),
  webhookToken: nullableString, webhookLastFiredAt: nullableString, retainCount: nullableNumber, retainDays: nullableNumber,
  payloadKind: Type.String(), payloadConfig: nullableObject, preHook: nullableString, postHook: nullableString,
  hookTimeoutSeconds: Type.Number(), compressionAlgo: Type.String(), encryptionAtRest: Type.Boolean(),
  createdBy: nullableString, deletedAt: nullableString, createdAt: Type.String(), updatedAt: Type.String(),
}, { additionalProperties: false });
export const BackupRunStatusSchema = Type.Union([
  Type.Literal("queued"), Type.Literal("preparing"), Type.Literal("snapshotting"), Type.Literal("uploading"), Type.Literal("verifying"),
  Type.Literal("succeeded"), Type.Literal("failed"), Type.Literal("cancelled"), Type.Literal("server_error"),
]);
export const BackupRestoreStatusSchema = Type.Union([
  Type.Literal("queued"), Type.Literal("preparing"), Type.Literal("prepared"), Type.Literal("applying"),
  Type.Literal("succeeded"), Type.Literal("failed"), Type.Literal("cancelled"), Type.Literal("server_error"),
]);
export const BackupRunSchema = Type.Object({
  sameHost: Type.Optional(Type.Boolean()),
  id: Type.String(), batchId: nullableString, policyId: nullableString, destinationId: nullableString, sourceKind: Type.String(),
  projectId: nullableString, serviceId: nullableString, mailServerId: nullableString, organizationId: Type.String(), status: BackupRunStatusSchema,
  triggeredBy: Type.String(), triggeredByUserId: nullableString, clientIp: nullableString, startedAt: Type.String(), finishedAt: nullableString,
  executionStartedAt: nullableString, executionFinishedAt: nullableString, lastEventAt: Type.String(),
  objectKeyPrefix: nullableString, manifestKey: nullableString, bytesTransferred: nullableNumber,
  artifacts: Type.Union([Type.Array(Type.Unknown()), Type.Null()]), errorMessage: nullableString, hookLog: nullableString,
  retentionLockedUntil: nullableString, deletedAt: nullableString,
}, { additionalProperties: false });
export const BackupRestoreSchema = Type.Object({
  id: Type.String(), runId: Type.String(), destinationId: Type.String(), projectId: nullableString, serviceId: nullableString,
  organizationId: Type.String(), status: BackupRestoreStatusSchema, mode: Type.String(), forkServiceId: nullableString, forkMailServerId: nullableString,
  startedAt: Type.String(), finishedAt: nullableString, lastEventAt: Type.String(), bytesRestored: nullableNumber, errorMessage: nullableString,
  clientIp: nullableString, meta: nullableObject, cancelRequested: Type.Boolean(), cancelRequestedAt: nullableString, cancelledAt: nullableString,
  confirmationToken: nullableString,
  /** Per-phase input bytes. Only the terminal status confirms a successful restore. */
  progress: Type.Optional(Type.Object({
    phase: Type.Union([Type.Literal("preparing"), Type.Literal("applying")]),
    bytesProcessed: Type.Number(), totalBytes: Type.Number(), percent: Type.Number(),
    etaSeconds: Type.Optional(Type.Number()),
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type BackupPolicy = Static<typeof BackupPolicySchema>;
export type BackupRun = Static<typeof BackupRunSchema>;
export type BackupRestore = Static<typeof BackupRestoreSchema>;
export type CreateBackupPolicyInput = Static<typeof CreateBackupPolicySchema>;
export type UpdateBackupPolicyInput = Static<typeof UpdateBackupPolicySchema>;
export type PrepareBackupRestoreInput = Static<typeof PrepareBackupRestoreSchema>;

/** A custom restore command can address an arbitrary host, outside the copy. */
export function supportsRestoreCopy(run: Pick<BackupRun, "sourceKind" | "serviceId" | "artifacts">) {
  const kind = (run.artifacts?.[0] as { payloadKind?: string } | undefined)?.payloadKind;
  return run.sourceKind === "service" && !!run.serviceId && !!kind &&
    ["volume", "pg_dump", "mysql_dump", "mongo_dump", "redis_rdb", "path"].includes(kind) &&
    !!run.artifacts?.every(item => (item as { payloadKind?: string } | null)?.payloadKind === kind);
}

const RestoreCopyPreviewSchema = Type.Object({
  restoreId: Type.String(), sourceName: Type.String(), copyName: Type.String(),
  state: Type.Union([
    Type.Literal("ready"), Type.Literal("cutting_over"), Type.Literal("cut_over"),
    Type.Literal("switching_back"), Type.Literal("switched_back"),
  ]),
  affected: Type.Array(Type.Object({
    name: Type.String(), envKeys: Type.Array(Type.String()), dependency: Type.Boolean(),
  }, { additionalProperties: false })),
  revision: Type.String(),
}, { additionalProperties: false });
export type RestoreCopyPreview = Static<typeof RestoreCopyPreviewSchema>;
export const SwitchRestoreCopySchema = Type.Object({
  revision: Type.String({ minLength: 1, maxLength: 128 }),
}, { additionalProperties: false });
export const RestoreCopyProjectSchemas = {
  listRestoredCopies: { action: "write", output: Type.Object({
    restoreIds: Type.Array(Type.String()), eligibleServiceIds: Type.Array(Type.String()),
  }) },
} as const satisfies Record<string, ResourceOperationSchema>;
export const RestoreCopySchemas = {
  previewRestoredCopy: { action: "admin", output: RestoreCopyPreviewSchema },
  cutoverRestoredCopy: { action: "admin", input: SwitchRestoreCopySchema, output: RestoreCopyPreviewSchema },
  switchBackRestore: { action: "admin", input: SwitchRestoreCopySchema, output: RestoreCopyPreviewSchema },
} as const satisfies Record<string, ResourceOperationSchema>;

const ok = Type.Object({ ok: Type.Literal(true) });
export const BackupProjectSchemas = {
  listPolicies: { action: "write", output: Type.Array(BackupPolicySchema) },
  createPolicy: { action: "write", input: CreateBackupPolicySchema, output: BackupPolicySchema },
  listRuns: { action: "write", input: ListBackupRunsSchema, optionalInput: true, output: Type.Array(BackupRunSchema) },
} as const satisfies Record<string, ResourceOperationSchema>;
export const BackupPolicySchemas = {
  updatePolicy: { action: "write", input: UpdateBackupPolicySchema, output: BackupPolicySchema },
  removePolicy: { action: "write", output: ok },
  run: { action: "write", input: RunBackupPolicySchema, optionalInput: true, output: Type.Object({ runId: Type.String(), runIds: Type.Optional(Type.Array(Type.String())) }) },
} as const satisfies Record<string, ResourceOperationSchema>;
export const BackupRunSchemas = {
  getRun: { action: "read", output: BackupRunSchema },
  protectRun: { action: "write", input: ProtectBackupRunSchema, optionalInput: true, output: Type.Object({ ok: Type.Literal(true), retentionLockedUntil: nullableString }) },
  prepareRestore: { action: "admin", input: PrepareBackupRestoreSchema, optionalInput: true, output: Type.Object({ restoreId: Type.String(), confirmationToken: Type.String() }) },
} as const satisfies Record<string, ResourceOperationSchema>;
export const BackupRestoreSchemas = {
  getRestore: { action: "read", output: BackupRestoreSchema },
  applyRestore: { action: "admin", input: ApplyBackupRestoreSchema, output: ok },
  cancelRestore: { action: "admin", output: Type.Object({ ok: Type.Literal(true), accepted: Type.Boolean(), status: BackupRestoreStatusSchema, destructive: Type.Boolean(), forced: Type.Boolean() }) },
} as const satisfies Record<string, ResourceOperationSchema>;
export interface BackupOperations extends ResourceOperations<typeof BackupProjectSchemas>, ResourceOperations<typeof BackupPolicySchemas>, ResourceOperations<typeof BackupRunSchemas>, ResourceOperations<typeof BackupRestoreSchemas> {
  /** Existing snapshot/transition/progress/complete event envelopes. Reconnect reads durable state. */
  streamRun(id: string, options?: { signal?: AbortSignal }): AsyncIterable<DeploymentEvent>;
  streamRestore(id: string, options?: { signal?: AbortSignal }): AsyncIterable<DeploymentEvent>;
}

function backupHost(value?: string | null) {
  if (!value?.trim()) return null;
  const host = value.trim();
  const ipv6 = /^[a-f\d:]+$/i.test(host) && host.split(":").length > 2;
  const url = host.includes("://") ? host : `https://${ipv6 ? `[${host}]` : host}`;
  if (!URL.canParse(url)) return null;
  return new URL(url).hostname.toLowerCase().replace(/\.$/, "") || null;
}

/** Local paths and loopback resolve on the backup worker. A known remote
 * deployment can be a different host. Don't infer identity from display names,
 * a shared DNS suffix, or two absent server IDs. */
export function isSameHostDestination(
  destination: { kind: string; serverId?: string | null; sshHost?: string | null; endpoint?: string | null },
  server?: { id?: string | null; sshHost?: string | null; isLocal?: boolean },
) {
  if (destination.kind === "openship_server" && destination.serverId && destination.serverId === server?.id) return true;
  const source = backupHost(server?.sshHost);
  const loopback = (host: string) => host === "localhost" || host === "[::1]" || /^127(?:\.\d+){3}$/.test(host);
  const local = server?.isLocal === true ||
    (source ? loopback(source) : !server?.id && server?.isLocal !== false);
  if (destination.kind === "local") return local;
  const target = backupHost(
    destination.kind === "sftp" || destination.kind === "openship_server" ? destination.sshHost :
    destination.kind === "s3_compatible" || destination.kind === "http_upload" ? destination.endpoint : null,
  );
  return !!target && (target === source || (local && loopback(target)));
}
