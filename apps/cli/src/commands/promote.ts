import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { Command } from "commander";
import { fail, reportResult } from "../lib/cmd-helpers";
import { exitCommand } from "../lib/command-exit";
import { streamDeploymentLogs } from "../lib/deploy-stream";
import { info } from "../lib/output";
import { readProjectLink } from "../lib/project-link";
import { assertLinkedProjectConnection, getRemoteClient } from "../lib/ship-client";

export const promoteCommand = new Command("promote")
  .description("Promote a ready preview deployment to production")
  .argument("[deploymentId]", "Preview deployment ID (defaults to the latest ready preview)")
  .option("--project <id>", "Source project ID (defaults to the linked project)")
  .option("--target-project <id>", "Production project ID (defaults to the production sibling or source)")
  .option("--watch", "Stream production deployment logs until it finishes")
  .action(async (deploymentId: string | undefined, opts) => {
    try {
      const link = opts.project ? null : readProjectLink();
      assertLinkedProjectConnection(link);
      const projectId = opts.project ?? link?.projectId;
      if (!projectId) throw new Error("Pass --project <id> or run `openship init` to link a project.");
      // shortcut: HTTP only, enable native promotion when the worker exposes the same audited operation.
      const result = await getRemoteClient().deployments.promote(projectId, {
        deploymentId, targetProjectId: opts.targetProject,
      });
      const message = `Production deployment ${result.deployment_id} queued for ${result.project_id}.`;
      if (!opts.watch) return reportResult(result, message);
      info(message);
      const outcome = await streamDeploymentLogs(result.deployment_id);
      if (outcome.success === false || outcome.status === "cancelled") exitCommand(1);
    } catch (error) {
      observeCaughtError(error, "cli/commands/promote");
      fail(error);
    }
  });
