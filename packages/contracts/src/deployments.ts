import { ComposeRevisionSchema } from "./compose-review";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { ValidationError } from "@repo/core";
import type { DeploymentResourceOperations } from "./deployment-resources";
import type { ResourceOperations } from "./resource-operations";

export const UpdateRevisionSchema = Type.String({
  pattern: "^[a-f0-9]{64}$",
  description: "Reject a smart update if the previewed service selection has changed.",
});

/** Public command shared by HTTP, native callers, and the remote client. */
export const CreateDeploymentSchema = Type.Object({
  projectId: Type.String({ minLength: 1 }),
  serverId: Type.Optional(
    Type.String({ minLength: 1, description: "Registered server to target." }),
  ),
  branch: Type.Optional(Type.String()),
  commitSha: Type.Optional(Type.String()),
  environment: Type.Optional(
    Type.Union([Type.Literal("production"), Type.Literal("preview")], {
      description:
        "Variable set within the target project (default production). Preview values require a non-production project; projectId selects the runtime.",
    }),
  ),
  forceAll: Type.Optional(Type.Boolean({ description: "Rebuild every enabled service." })),
  serviceIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  smartRoute: Type.Optional(
    Type.Boolean({ description: "Rebuild services changed since the active deployment." }),
  ),
  updateRevision: Type.Optional(UpdateRevisionSchema),
  refresh: Type.Optional(
    Type.Boolean({ description: "Re-apply environment without pulling source or rebuilding." }),
  ),
  composeRevision: Type.Optional(ComposeRevisionSchema),
  acceptComposeChanges: Type.Optional(
    Type.Boolean({
      description: "Accept the current Compose source as reviewed for this deploy.",
    }),
  ),
});

export type CreateDeploymentInput = Static<typeof CreateDeploymentSchema>;

const releaseId = Type.String({ minLength: 1, maxLength: 512 });
const configSnapshot = Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]);
export const DeploymentReleaseSchemas = {
  promote: {
    action: "write", capability: "deployments:trigger", optionalInput: true,
    input: Type.Object({
      deploymentId: Type.Optional(releaseId),
      targetProjectId: Type.Optional(releaseId),
    }, { additionalProperties: false }),
    output: Type.Object({
      deployment_id: releaseId, project_id: releaseId,
      sourceDeploymentId: releaseId, environment: Type.Literal("production"),
    }),
  },
  configDiff: {
    action: "read", capability: "deployments:read", optionalInput: true,
    input: Type.Object({
      from: Type.Optional(releaseId), to: Type.Optional(releaseId),
    }, { additionalProperties: false }),
    output: Type.Object({
      fromDeploymentId: Type.Union([releaseId, Type.Null()]),
      toDeploymentId: Type.Union([releaseId, Type.Null()]),
      fromConfig: configSnapshot, toConfig: configSnapshot,
      lines: Type.Array(Type.Object({
        type: Type.Union([Type.Literal("context"), Type.Literal("add"), Type.Literal("remove")]),
        text: Type.String(),
      })),
    }),
  },
} as const;

export type DeploymentReleaseOperations = ResourceOperations<typeof DeploymentReleaseSchemas>;
export type PromoteDeploymentInput = Static<typeof DeploymentReleaseSchemas.promote.input>;
export type PromoteDeploymentResult = Static<typeof DeploymentReleaseSchemas.promote.output>;
export type ConfigDiffInput = Static<typeof DeploymentReleaseSchemas.configDiff.input>;
export type ConfigDiffResult = Static<typeof DeploymentReleaseSchemas.configDiff.output>;

/** Dashboard projection only. Never include audit payloads, log excerpts or variable values. */
export interface ProjectChangeReceipt {
  id: string;
  summary: "project" | "service" | "environment" | "deployment" | "promote" | "rollback";
  resourceId: string;
  deploymentId?: string;
  source: "dashboard" | "mcp" | "cli" | "api" | "webhook" | "system" | null;
  sourceClientId: string | null;
  sourceClientName: string | null;
  createdAt: string;
}

export interface ProjectRuntimeInsights {
  activeDeploymentId: string | null;
  environment: string;
  pendingRestart: boolean;
  pendingCount: number;
  latestEnvUpdatedAt: string | null;
  activeDeployedAt: string | null;
  services: {
    serviceId: string;
    serviceName: string;
    pendingRestart: boolean;
    pendingCount: number;
  }[];
  recentChanges: ProjectChangeReceipt[];
  recentChangeCorrelation: (ProjectChangeReceipt & {
    minutesBefore: number;
    previousDeploymentId?: string;
    /** A candidate for restore review. The restore plan decides actual availability. */
    rollbackEligible: boolean;
  }) | null;
}

/**
 * Keep the HTTP compatibility behavior of ignoring unknown fields. Construct a
 * fresh allowlist BEFORE any await: private pipeline flags and later mutations
 * of a native caller's object must never change the authorized command.
 */
export function parseCreateDeploymentInput(value: unknown): CreateDeploymentInput {
  let snapshot: unknown = value;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const fields: Record<string, unknown> = {};
    for (const key of Object.keys(CreateDeploymentSchema.properties)) {
      const field = (value as Record<string, unknown>)[key];
      if (field !== undefined)
        fields[key] = key === "serviceIds" && Array.isArray(field) ? [...field] : field;
    }
    snapshot = fields;
  }
  if (!Value.Check(CreateDeploymentSchema, snapshot)) {
    const details: Record<string, string[]> = {};
    for (const error of Value.Errors(CreateDeploymentSchema, snapshot)) {
      (details[error.path || "/"] ??= []).push(error.message);
    }
    throw new ValidationError("Invalid deployment input", details);
  }
  return snapshot;
}

/** JSON representation returned by the existing deployment API. Dates are ISO strings in both transports. */
export const DeploymentSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  projectId: Type.String({ minLength: 1 }),
  organizationId: Type.String({ minLength: 1 }),
  branch: Type.String(),
  commitSha: Type.Union([Type.String(), Type.Null()]),
  commitMessage: Type.Union([Type.String(), Type.Null()]),
  commitShaBefore: Type.Union([Type.String(), Type.Null()]),
  trigger: Type.String(),
  environment: Type.String(),
  framework: Type.Union([Type.String(), Type.Null()]),
  /** Persisted status, including partial_failure, action_required, no_changes and reconciling. */
  status: Type.String(),
  imageRef: Type.Union([Type.String(), Type.Null()]),
  buildDurationMs: Type.Union([Type.Number(), Type.Null()]),
  version: Type.Union([Type.Number(), Type.Null()]),
  releaseVersion: Type.Union([Type.String(), Type.Null()]),
  containerId: Type.Union([Type.String(), Type.Null()]),
  url: Type.Union([Type.String(), Type.Null()]),
  /** Public, masked configuration snapshot. */
  meta: Type.Unknown(),
  /** Existing API field: encrypted environment snapshot, never decrypted here. */
  envVars: Type.Unknown(),
  errorMessage: Type.Union([Type.String(), Type.Null()]),
  errorCode: Type.Union([Type.String(), Type.Null()]),
  errorDetails: Type.Unknown(),
  changedPaths: Type.Union([Type.Array(Type.String()), Type.Null()]),
  changedPathsTruncated: Type.Boolean(),
  forceAll: Type.Boolean(),
  rollbackStrategy: Type.String(),
  artifactRetainedAt: Type.Union([Type.String(), Type.Null()]),
  pinned: Type.Boolean(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
  isActive: Type.Optional(Type.Boolean()),
  projectName: Type.Optional(Type.String()),
  projectEnvironmentType: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  iconUrl: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});

export type Deployment = Static<typeof DeploymentSchema>;

export const CreateDeploymentResultSchema = Type.Union([
  Type.Object({
    deployment_id: Type.String({ minLength: 1 }),
    project_id: Type.String({ minLength: 1 }),
    /** Compatibility with ID-only responses; when supplied, the complete record is required. */
    deployment: Type.Optional(DeploymentSchema),
    skipped: Type.Optional(Type.Boolean()),
    awaiting_actions: Type.Optional(Type.Literal(false)),
    action_request_id: Type.Optional(Type.Never()),
  }),
  Type.Object({
    awaiting_actions: Type.Literal(true),
    action_request_id: Type.String({ minLength: 1 }),
    project_id: Type.String({ minLength: 1 }),
    deployment_id: Type.Optional(Type.Never()),
    deployment: Type.Optional(Type.Never()),
    skipped: Type.Optional(Type.Boolean()),
  }),
]);

export type CreateDeploymentResult = Static<typeof CreateDeploymentResultSchema>;
export type AcceptedDeploymentResult = Extract<CreateDeploymentResult, { deployment_id: string }>;

export function isDeployment(value: unknown): value is Deployment {
  return Value.Check(DeploymentSchema, value);
}

/** One response contract for native presentation, remote clients, and cloud forwarding. */
export function isCreateDeploymentResult(value: unknown): value is CreateDeploymentResult {
  if (!Value.Check(CreateDeploymentResultSchema, value)) return false;
  return (
    !value.deployment ||
    (value.deployment.id === value.deployment_id && value.deployment.projectId === value.project_id)
  );
}

/** Manual build admission/start always returns a deployment, never a pending push policy. */
export function isAcceptedDeploymentResult(value: unknown): value is AcceptedDeploymentResult {
  return isCreateDeploymentResult(value) && !value.awaiting_actions;
}

export interface DeploymentOperations extends DeploymentResourceOperations, BuildOperations {
  create(input: CreateDeploymentInput): Promise<CreateDeploymentResult>;
}
import type { BuildOperations } from "./builds";
