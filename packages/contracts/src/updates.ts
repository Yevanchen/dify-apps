import { ComposeRevisionSchema } from "./compose-review";
import { ServerSecurityResultSchema } from "./server-security";
import {
  RuntimeSourceInputSchema,
  RuntimeSourceEditSchema,
  RuntimeSourceSchema,
  RuntimeSourcePreviewSchema,
  PublishRuntimeSourceSchema,
} from "./runtime-source";
import { PublishedRepositoryChange } from "./repository-changes";
export * from "./runtime-source";
import { Type, type Static } from "@sinclair/typebox";
import type { ReleaseFeedSnapshot, SecurityManifest } from "@repo/core";
import { CreateDeploymentResultSchema, isCreateDeploymentResult } from "./deployments";
import type {
  ResourceOperationSchema,
  ResourceOperations,
  ScopedOperations,
} from "./resource-operations";
const nullableString = Type.Union([Type.String(), Type.Null()]);
const SecurityCheckPolicySchema = Type.Object({
  checksEnabled: Type.Boolean(),
  canManage: Type.Boolean(),
});
export const ProjectSecurityResultSchema = Type.Object({
  projectId: Type.String(),
  deploymentId: nullableString,
  checkedAt: nullableString,
  autoRefresh: Type.Boolean(),
  feedStale: Type.Boolean(),
  feedError: nullableString,
  unknownServices: Type.Array(nullableString),
  findings: Type.Array(
    Type.Object({
      id: Type.String(),
      revision: Type.Integer(),
      title: Type.String(),
      message: Type.String(),
      severity: Type.String(),
      url: Type.String(),
      serviceId: nullableString,
      serviceName: nullableString,
      evidence: Type.Array(Type.String()),
      confidence: Type.Union([Type.Literal("confirmed"), Type.Literal("possible")]),
      canRefresh: Type.Boolean(),
      runtimePatch: Type.Optional(
        Type.Object({
          reviewId: Type.String(),
          runtime: Type.Union([Type.Literal("node"), Type.Literal("bun")]),
          currentVersion: Type.String(),
          targetVersion: Type.String(),
          buildImage: Type.String(),
          runtimeImage: Type.String(),
        }),
      ),
      manualReviewRequired: Type.Optional(Type.Boolean()),
      refresh: Type.Optional(
        Type.Object({
          status: Type.Union([
            Type.Literal("running"),
            Type.Literal("awaiting_actions"),
            Type.Literal("failed"),
          ]),
          deploymentId: nullableString,
          error: nullableString,
        }),
      ),
      imageChangeRequired: Type.Optional(Type.Boolean()),
      refreshBlockedReason: Type.Optional(Type.String()),
      sourceRedeployRequired: Type.Optional(Type.Boolean()),
      runtimeUpgradeRequired: Type.Optional(Type.Boolean()),
    }),
  ),
});
export const DomainExposureItemSchema = Type.Object(
  {
    domainId: Type.String(),
    hostname: Type.String(),
    projectId: Type.String(),
    projectName: Type.String(),
    environmentType: Type.String(),
    isPrimary: Type.Boolean(),
    verified: Type.Boolean(),
    status: Type.String(),
    protection: Type.Union([
      Type.Literal("forward_auth"),
      Type.Literal("password"),
      Type.Literal("public"),
    ]),
    protectionStatus: Type.Union([
      Type.Literal("applied"),
      Type.Literal("pending"),
      Type.Literal("none"),
    ]),
    sslStatus: Type.String(),
    sslIssuer: nullableString,
    sslExpiresAt: nullableString,
    externalIngress: Type.Boolean(),
    manualSsl: Type.Boolean(),
    redirectTo: nullableString,
  },
  { additionalProperties: false },
);
export const SecurityExposureOverviewSchema = Type.Object({
  domains: Type.Array(DomainExposureItemSchema),
  publicProductionCount: Type.Integer(),
  expiringSoonCount: Type.Integer(),
  invalidTlsCount: Type.Integer(),
  protectedCount: Type.Integer(),
});
export type DomainExposureItem = Static<typeof DomainExposureItemSchema>;
export type SecurityExposureOverview = Static<typeof SecurityExposureOverviewSchema>;

/** Keep server ordering, dashboard filters and attention counts on the same rules. */
export function domainExposureRisk(item: DomainExposureItem, now: number) {
  const publicProduction =
    !item.redirectTo && item.environmentType === "production" && item.protection === "public";
  const invalidTls =
    !item.externalIngress &&
    (item.sslStatus === "expired" ||
      item.sslStatus === "error" ||
      (item.sslStatus === "none" && item.verified));
  // Already expired certificates also fall within the renewal window.
  const expiringSoon =
    item.sslExpiresAt != null && Date.parse(item.sslExpiresAt) - now <= 30 * 86_400_000;
  return { publicProduction, invalidTls, expiringSoon, tlsAttention: invalidTls || expiringSoon };
}

export const SecurityOverviewSchema = Type.Object({
  exposure: Type.Optional(SecurityExposureOverviewSchema),
  servers: Type.Optional(Type.Array(ServerSecurityResultSchema)),
  scan: Type.Optional(Type.Object({
    status: Type.String(), startedAt: nullableString, finishedAt: nullableString,
    schedule: nullableString, schedulerEnabled: Type.Boolean(), runsWhileAppOpen: Type.Boolean(),
  })),
  checksEnabled: Type.Optional(Type.Boolean()),
  /** Authorized active apps and opted-in policies, including unknown/pending observations. */
  projects: Type.Array(
    Type.Object({
      ...ProjectSecurityResultSchema.properties,
      name: Type.String(),
      workspaceId: nullableString,
    }),
  ),
  pendingProjects: Type.Integer(),
  unknownProjects: Type.Integer(),
});
export const AdvisoryFeedResultSchema = Type.Object({
  // Feed parsers validate their content; these must still be executable TypeBox schemas.
  release: Type.Unsafe<ReleaseFeedSnapshot>(Type.Object({})),
  security: Type.Unsafe<SecurityManifest | null>(Type.Union([Type.Object({}), Type.Null()])),
  stale: Type.Boolean(),
  checkedAt: nullableString,
  nextCheckAt: nullableString,
  error: nullableString,
  overview: SecurityOverviewSchema,
});
const RuntimeScopeSchema = Type.Object(
  {
    serviceIds: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), { minItems: 1, uniqueItems: true }),
    ),
  },
  { additionalProperties: false },
);
export const RuntimeImageCheckResultSchema = Type.Object({
  checkedAt: Type.String(),
  images: Type.Array(
    Type.Object({
      serviceId: nullableString,
      serviceName: nullableString,
      role: Type.Union([Type.Literal("image"), Type.Literal("base")]),
      ref: Type.String(),
      currentDigest: nullableString,
      latestDigest: nullableString,
      status: Type.Union([
        Type.Literal("update_available"),
        Type.Literal("current"),
        Type.Literal("pinned"),
        Type.Literal("unknown"),
      ]),
    }),
  ),
});
export const ProjectUpdateSchema = Type.Object({
  projectId: Type.String(),
  name: Type.String(),
  slug: nullableString,
  isApp: Type.Boolean(),
  appTemplateId: nullableString,
  kind: Type.Union([Type.Literal("commit"), Type.Literal("release"), Type.Literal("image")]),
  behind: Type.Boolean(),
  unverified: Type.Optional(Type.Boolean()),
  latestInProgress: Type.Boolean(),
  inProgressDeploymentId: Type.Optional(nullableString),
  currentLabel: nullableString,
  latestLabel: nullableString,
  detail: Type.Record(Type.String(), Type.Unknown()),
  checkedAt: Type.String(),
});
export const UpdateCollectionSchemas = {
  advisories: { action: "read", output: AdvisoryFeedResultSchema },
  securityCheckPolicy: {
    action: "read",
    output: SecurityCheckPolicySchema,
  },
  setSecurityCheckPolicy: {
    action: "write",
    input: Type.Object({ checksEnabled: Type.Boolean() }, { additionalProperties: false }),
    output: SecurityCheckPolicySchema,
  },
  list: {
    action: "read",
    input: Type.Object({ behindOnly: Type.Optional(Type.Boolean()) }),
    optionalInput: true,
    output: Type.Array(ProjectUpdateSchema),
  },
  scan: {
    action: "write",
    output: Type.Object({ scanned: Type.Integer(), supported: Type.Integer() }),
  },
} as const satisfies Record<string, ResourceOperationSchema>;
export const UpdateProjectSchemas = {
  runtimeSource: { action: "read", input: RuntimeSourceInputSchema, output: RuntimeSourceSchema },
  previewRuntimeSource: {
    action: "read",
    input: RuntimeSourceEditSchema,
    output: RuntimeSourcePreviewSchema,
  },
  publishRuntimeSource: {
    action: "write",
    input: PublishRuntimeSourceSchema,
    output: PublishedRepositoryChange,
  },
  security: { action: "read", output: ProjectSecurityResultSchema },
  checkSecurity: { action: "read", output: ProjectSecurityResultSchema },
  securityPolicy: {
    action: "write",
    input: Type.Object({ autoRefresh: Type.Boolean() }, { additionalProperties: false }),
    output: Type.Object({ autoRefresh: Type.Boolean() }),
  },
  applySecurity: {
    action: "write",
    input: Type.Object(
      {
        composeRevision: Type.Optional(ComposeRevisionSchema),
        advisoryId: Type.String({ minLength: 1, maxLength: 100 }),
        deploymentId: Type.String({ minLength: 1 }),
        serviceId: Type.Optional(nullableString),
        runtimePatchId: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
      },
      { additionalProperties: false },
    ),
    output: CreateDeploymentResultSchema,
    outputCheck: isCreateDeploymentResult,
  },
  apply: {
    action: "write",
    input: Type.Object({ composeRevision: Type.Optional(ComposeRevisionSchema) }, { additionalProperties: false }),
    optionalInput: true,
    output: CreateDeploymentResultSchema,
    outputCheck: isCreateDeploymentResult,
  },
  updateRuntime: {
    action: "write",
    input: Type.Object({ ...RuntimeScopeSchema.properties, composeRevision: Type.Optional(ComposeRevisionSchema) }, { additionalProperties: false }),
    optionalInput: true,
    output: CreateDeploymentResultSchema,
    outputCheck: isCreateDeploymentResult,
  },
  checkRuntime: {
    action: "read",
    input: RuntimeScopeSchema,
    optionalInput: true,
    output: RuntimeImageCheckResultSchema,
  },
} as const satisfies Record<string, ResourceOperationSchema>;
export type ProjectUpdate = Static<typeof ProjectUpdateSchema>;
export type ProjectSecurityResult = Static<typeof ProjectSecurityResultSchema>;
export type AdvisoryFeedResult = Static<typeof AdvisoryFeedResultSchema>;
export type SecurityOverview = Static<typeof SecurityOverviewSchema>;
export type SecurityCheckPolicy = Static<typeof SecurityCheckPolicySchema>;
export type ApplySecurityInput = Static<typeof UpdateProjectSchemas.applySecurity.input>;
export type ApplyProjectUpdateInput = Static<typeof UpdateProjectSchemas.apply.input>;
export type UpdateRuntimeInput = Static<typeof UpdateProjectSchemas.updateRuntime.input>;
export type RuntimeImageCheckResult = Static<typeof RuntimeImageCheckResultSchema>;
export interface UpdateOperations
  extends
    ScopedOperations<typeof UpdateCollectionSchemas>,
    ResourceOperations<typeof UpdateProjectSchemas> {}
