import { AppError, NotFoundError, deploymentBelongsToProject, hasProjectRepository,
  normalizeProjectRootDirectory, parseOpenshipConfigJson, sortJsonKeys } from "@repo/core";
import { isRecord, type ConfigDiffInput, type ConfigDiffResult } from "@repo/contracts";
import { reportCaughtError } from "@repo/core/diagnostics";
import { repos, type Deployment, type Project } from "@repo/db";
import type { ExecutionContext } from "@repo/platform";
import { findActiveDeployment, findProjectDeployment } from "../../lib/active-deployment";
import { assertResourceInOrg } from "../../lib/resource-access";
import { sanitizeLogText } from "./build-log-sanitize";

// Apply on both write and read, including historical/imported metadata.
export function sanitizedConfig(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  return JSON.parse(JSON.stringify(value, function (key, item) {
    if (item !== undefined && (key === "env" || key === "environment" || key === "buildArgs")) {
      return isRecord(item)
        ? Object.fromEntries(Object.keys(item).map(name => [sanitizeLogText(name), "[redacted]"]))
        : "[redacted]";
    }
    if (key === "value" && typeof this.key === "string") return "[redacted]";
    return typeof item === "string" ? sanitizeLogText(item) : item;
  }));
}

async function localManifest(directory: string, roots: string[]) {
  const { constants, open, readdir, realpath } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { assertSourcePathContained } = await import("../../../source-files");
  const base = await realpath(directory);
  for (const root of roots) {
    const dir = await realpath(join(base, root)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!dir) continue;
    assertSourcePathContained(base, dir);
    const name = (await readdir(dir)).find(name => name.toLowerCase() === "openship.json");
    if (!name) continue;
    const path = await realpath(join(dir, name));
    assertSourcePathContained(base, path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if ((await file.stat()).isFile()) return await file.readFile("utf8");
      return undefined;
    } finally {
      await file.close();
    }
  }
}

// shortcut: re-read the selected manifest, reuse the prepare result when it exposes parsed configuration.
export async function captureOpenshipConfig(
  ctx: ExecutionContext, project: Project, ref: string, localDirectory?: string,
) {
  const root = normalizeProjectRootDirectory(project.rootDirectory ?? "");
  const roots = root ? [root, ""] : [""];
  try {
    let text: string | undefined;
    if (localDirectory) {
      text = await localManifest(localDirectory, roots);
    } else if (hasProjectRepository(project)) {
      const { projectRepository } = await import("../git/provider");
      const { createGitReader } = await import("./project-reader");
      const reader = createGitReader(projectRepository(ctx, project, { serverId: project.serverId ?? undefined }), ref);
      for (const dir of roots) {
        const file = (await reader.listDirectory(dir)).find(
          f => f.type !== "dir" && f.name.toLowerCase() === "openship.json",
        );
        if (!file) continue;
        text = await reader.readText(dir ? `${dir}/${file.name}` : file.name);
        break;
      }
    }
    if (text) return sanitizedConfig(parseOpenshipConfigJson(text).config);
  } catch (error) {
    // Optional history must not turn a successful source scan into a failed deploy.
    reportCaughtError(error, "platform/engine/modules/deployments/config-diff.service");
  }
}

function configOf(deployment?: Deployment) {
  const meta = deployment?.meta;
  return isRecord(meta) ? sanitizedConfig(meta.openshipConfig) ?? null : null;
}

function linesOf(config: ConfigDiffResult["fromConfig"]) {
  return config ? JSON.stringify(sortJsonKeys(config), null, 2).split("\n") : [];
}

export function diffConfigLines(before: string[], after: string[]): ConfigDiffResult["lines"] {
  const m = before.length, n = after.length;
  // shortcut: bound the quadratic LCS table to 8 MB, use a linear-space diff for larger manifests.
  if (m > 2000 || n > 2000) throw new AppError("Configuration diff exceeds 2000 lines per file.", 413);
  const lcs = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j]
        ? 1 + lcs[i + 1][j + 1]
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const lines: ConfigDiffResult["lines"] = [];
  let i = 0, j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && before[i] === after[j]) {
      lines.push({ type: "context", text: before[i++] });
      j++;
    } else if (j === n || (i < m && lcs[i + 1][j] >= lcs[i][j + 1])) {
      lines.push({ type: "remove", text: before[i++] });
    } else {
      lines.push({ type: "add", text: after[j++] });
    }
  }
  return lines;
}

async function previousReady(project: Project, to: Deployment) {
  for (let page = 1; ; page++) {
    const { rows, total, perPage } = await repos.deployment.listByProject(project.id, {
      status: "success", page, perPage: 20,
    });
    const previous = rows.find(d => d.status === "ready" && deploymentBelongsToProject(project, d) &&
      (d.createdAt < to.createdAt || (d.createdAt.getTime() === to.createdAt.getTime() && d.id < to.id)));
    if (previous || !rows.length || page * perPage >= total) return previous;
  }
}

export async function diffDeploymentConfigs(
  ctx: ExecutionContext, projectId: string, input: ConfigDiffInput = {},
): Promise<ConfigDiffResult> {
  const project = await repos.project.findById(projectId);
  assertResourceInOrg(project, "Project", ctx.organizationId, projectId);
  const requested = async (id: string) => {
    const row = await findProjectDeployment(project, id);
    if (!row) throw new NotFoundError("Deployment", id);
    return row;
  };
  const to = input.to ? await requested(input.to)
    : await findActiveDeployment(project) ?? await repos.deployment.findLatestByProject(projectId);
  if (to && !deploymentBelongsToProject(project, to)) throw new NotFoundError("Deployment");
  const from = input.from ? await requested(input.from) : to && await previousReady(project, to);
  const fromConfig = configOf(from), toConfig = configOf(to);
  return {
    fromDeploymentId: from?.id ?? null, toDeploymentId: to?.id ?? null, fromConfig, toConfig,
    lines: diffConfigLines(linesOf(fromConfig), linesOf(toConfig)),
  };
}
