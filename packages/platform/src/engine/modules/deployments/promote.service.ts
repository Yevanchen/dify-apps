import { AppError, NotFoundError } from "@repo/core";
import type { PromoteDeploymentInput, PromoteDeploymentResult } from "@repo/contracts";
import { repos } from "@repo/db";
import { deploymentPermission, type ExecutionContext } from "@repo/platform";
import { audit, operationAuditContext } from "../../lib/audit-emitter";
import { authorization } from "../../lib/authorization";
import { assertResourceInOrg } from "../../lib/resource-access";
import { triggerDeployment } from "./build.service";

export async function promoteDeployment(
  ctx: ExecutionContext,
  projectId: string,
  { deploymentId, targetProjectId }: PromoteDeploymentInput = {},
): Promise<PromoteDeploymentResult> {
  const project = await repos.project.findById(projectId);
  assertResourceInOrg(project, "Project", ctx.organizationId, projectId);
  let source = deploymentId
    ? await repos.deployment.findById(deploymentId)
    : await repos.deployment.findLatestReady(projectId, "preview");
  // PR previews use a separate project but its default "production" variable set.
  if (!source && !deploymentId && project.environmentType === "preview") {
    source = await repos.deployment.findLatestReady(projectId, "production");
  }
  assertResourceInOrg(source, "Deployment", ctx.organizationId, deploymentId);

  let sourceProject = project;
  if (source.projectId !== projectId) {
    const sibling = await repos.project.findById(source.projectId);
    if (!deploymentId || !project.groupId || sibling?.groupId !== project.groupId ||
        sibling.organizationId !== ctx.organizationId) throw new NotFoundError("Deployment", source.id);
    await authorization.authorize({ ...ctx, scopeMode: "fixed" }, {
      resourceType: "project", resourceId: sibling.id, action: "read", capability: "deployments:read",
    });
    sourceProject = sibling;
  }
  if (source.status !== "ready" ||
      (source.environment !== "preview" && sourceProject.environmentType !== "preview")) {
    throw new AppError("Only a ready preview deployment can be promoted.", 409);
  }
  if (!source.commitSha?.trim()) {
    throw new AppError("The preview has no Git commit to promote. Deploy a pinned revision first.", 409);
  }

  if (!targetProjectId && project.groupId && project.environmentType !== "production") {
    const siblings = await repos.project.listByGroup(project.groupId);
    targetProjectId = siblings.find(p =>
      p.organizationId === ctx.organizationId && p.environmentType === "production",
    )?.id;
  }
  const targetId = targetProjectId ?? projectId;
  if (targetId !== projectId) {
    const target = await repos.project.findById(targetId);
    assertResourceInOrg(target, "Project", ctx.organizationId, targetId);
    ctx = await authorization.authorize({ ...ctx, scopeMode: "fixed" }, deploymentPermission(targetId));
  }

  const { deployment } = await triggerDeployment(ctx, {
    projectId: targetId, environment: "production", trigger: "promote",
    commitSha: source.commitSha, branch: source.branch, promotedFromDeploymentId: source.id,
  });
  if (!deployment) throw new AppError("Production deployment was not admitted.", 409);
  const result: PromoteDeploymentResult = {
    deployment_id: deployment.id, project_id: targetId,
    sourceDeploymentId: source.id, environment: "production",
  };
  audit.recordAsync(operationAuditContext(ctx), {
    eventType: "deployment:promote", resourceType: "deployment", resourceId: deployment.id, after: result,
  });
  return result;
}
