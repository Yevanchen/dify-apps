import { isSecretEnvEntry, isValidEnvKey, redactSecrets } from "@repo/core";
import { interpolate } from "@/components/i18n-provider";
import { issueFault } from "@/components/issues/issueFault";
import { projectEnvironmentHref } from "@/context/project-environments";
import { baseDictionary } from "@/i18n";
import type { SystemIssue } from "@/lib/api/issues";
import type { ServiceIncidentRow } from "@/lib/api/projects";

export interface DiagnosisInput {
  name: string;
  route: string;
  projectId?: string;
  status?: string;
  issue?: Pick<SystemIssue, "id" | "target" | "kind" | "details" | "since" | "resolvedAt">;
  env?: readonly { key: string; value?: string }[];
  logExcerpt?: string;
  logs?: readonly string[];
}

const incidentKinds = {
  crash_loop: "workload_crash_loop",
  down: "workload_down",
  unhealthy: "workload_unhealthy",
  server_unreachable: "server_unreachable",
} as const;

/** Project incidents and the org feed expose the same facts under different names. */
export function incidentDiagnosis(
  project: { id: string; name: string },
  row: ServiceIncidentRow,
): DiagnosisInput {
  const route = projectEnvironmentHref(project.id, "health");
  return {
    projectId: project.id,
    name: project.name,
    route,
    issue: {
      id: `incident:${row.id}`,
      kind: incidentKinds[row.kind],
      target: { scope: "project", id: project.id, name: project.name, href: route },
      since: row.openedAt,
      resolvedAt: row.resolvedAt ?? undefined,
      details: {
        incidentKind: row.kind,
        serviceKey: row.serviceKey,
        exitCode: row.exitCode,
        restartCount: row.restartCount,
        oomKilled: row.oomKilled,
        logExcerpt: row.logExcerpt,
      },
    },
  };
}

/** A masked variable list doesn't supply literal secrets. Also catch logged assignments,
 * including when this operator can't read the variable list at all. */
export function redactDiagnosisLogs(text: string, env: DiagnosisInput["env"] = []): string {
  const keys = new Set(env.map((entry) => entry.key));
  const values = env.flatMap(({ value }) => (value ? [value] : []));
  return redactSecrets(text, values).replace(
    /\b([\w-]{1,128})(["']?[ \t]*[=:][ \t]*)(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^\s?&,;]+)/g,
    (match, key: string, separator: string) =>
      keys.has(key) || isSecretEnvEntry(key, "") ? `${key}${separator}***` : match,
  );
}

/** Format only selected facts, never the raw project, issue details or environment. */
export function buildDiagnosisMarkdown(
  input: DiagnosisInput,
  copy = baseDictionary.issues,
): string {
  const { name, route, issue, env = [], status } = input;
  const labels = copy.diagnosis;
  const fault = issue && issueFault(issue);
  const details = issue?.details;
  const summary = fault?.causeKey
    ? interpolate(copy.fault.causes[fault.causeKey], fault.causeParams)
    : issue
      ? copy.kinds[issue.kind]
      : status;
  const lines = [`## ${labels.title} · ${name}`, `- ${labels.route} · ${route}`];
  if (summary) lines.push(`- ${labels.summary} · ${summary}`);
  if (fault) lines.push(`- ${copy.fault.layers[fault.layer]} · ${copy.fault.fixers[fault.fixer]}`);

  const facts = [];
  if (typeof details?.serviceKey === "string" && details.serviceKey !== "__app__") {
    facts.push(`serviceKey=${details.serviceKey}`);
  }
  for (const key of ["exitCode", "restartCount", "confirmations"] as const) {
    if (Number.isInteger(details?.[key])) facts.push(`${key}=${details?.[key]}`);
  }
  if (typeof details?.oomKilled === "boolean") facts.push(`oomKilled=${details.oomKilled}`);
  if (issue?.since) facts.push(`since=${issue.since}`);
  if (issue?.resolvedAt) facts.push(`resolvedAt=${issue.resolvedAt}`);
  if (facts.length) lines.push(`- ${facts.join(" · ")}`);

  const keys = new Set(env.map(({ key }) => key).filter(isValidEnvKey));
  const hidden = [...keys].map((key) => `${key}=${labels.hidden}`).join(", ");
  lines.push(`- ${labels.environment} · ${hidden || "—"}`);

  const excerpt =
    input.logExcerpt ?? (input.logs?.length ? input.logs.join("\n") : details?.logExcerpt);
  if (typeof excerpt === "string" && excerpt.trim()) {
    // Scrub the whole excerpt before taking the tail, so a cut can't remove a credential prefix.
    const log = redactDiagnosisLogs(excerpt, env).slice(-4000);
    lines.push("", `### ${labels.logs}`, "", log.replace(/^/gm, "    "), "");
  }
  const next = fault?.action;
  const check = next ? copy.fault.actions[next.labelKey] : copy.fault.actions.health;
  const href =
    next?.href ?? (input.projectId ? projectEnvironmentHref(input.projectId, "health") : route);
  lines.push(`- ${labels.next} · ${check} · ${href}`);
  return redactSecrets(lines.join("\n"));
}
