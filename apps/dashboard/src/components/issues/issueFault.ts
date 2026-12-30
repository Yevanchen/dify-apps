import { projectEnvironmentHref } from "@/context/project-environments";
import type { Dictionary } from "@/i18n";
import type { SystemIssue } from "@/lib/api/issues";

type FaultCopy = Dictionary["issues"]["fault"];
type Fault = {
  layer: keyof FaultCopy["layers"];
  fixer: keyof FaultCopy["fixers"];
  causeKey: keyof FaultCopy["causes"] | null;
  causeParams: Record<string, string | number>;
  action: { labelKey: keyof FaultCopy["actions"]; href: string } | null;
};

/** The watcher uses a service ID, __app__, or a role and replica as its stable key. */
export function previousLogsHref(projectId: string, serviceKey: unknown, incidentId?: string) {
  const query = new URLSearchParams({ previous: "1" });
  if (incidentId) query.set("incident", incidentId);
  if (typeof serviceKey === "string") {
    const role = /^__role__:([^:]+):(\d+)$/.exec(serviceKey);
    if (role) {
      query.set("role", role[1]);
      query.set("replica", role[2]);
    } else if (serviceKey.startsWith("svc_")) {
      query.set("service", serviceKey);
    }
  }
  return `${projectEnvironmentHref(projectId, "logs")}?${query}`;
}

/** Only attribute a specific failure when the incident supplied evidence for it. */
export function issueFault({
  id,
  kind,
  target,
  details,
}: Pick<SystemIssue, "id" | "kind" | "target" | "details">): Fault {
  const { incidentKind, exitCode, restartCount, oomKilled, serviceKey, confirmations } =
    details ?? {};
  const project = target.scope === "project" ? projectEnvironmentHref(target.id) : null;
  function fault(
    layer: Fault["layer"],
    action: Fault["action"],
    causeKey: Fault["causeKey"] = null,
    causeParams: Fault["causeParams"] = {},
  ): Fault {
    return { layer, fixer: layer === "infra" ? "admin" : "you", causeKey, causeParams, action };
  }

  if (kind === "monitoring_offline") {
    return fault("infra", { labelKey: "monitoring", href: "/monitoring?tab=health" });
  }
  if (kind === "server_unreachable" || incidentKind === "server_unreachable") {
    return fault("infra", {
      labelKey: "server",
      href: target.href.startsWith("/servers") ? target.href : "/servers",
    });
  }
  if (kind.startsWith("edge_") || kind === "component_behind") {
    return fault("infra", {
      labelKey: "components",
      href: `/servers/${encodeURIComponent(target.id)}?tab=components`,
    });
  }
  if (target.scope === "server" || target.scope === "platform") return fault("infra", null);

  if (project && oomKilled === true) {
    // ResourceSettings lives in BuildSettings on the Advanced tab.
    return fault("code", { labelKey: "resources", href: `${project}/advanced` }, "memory");
  }
  const exited = typeof exitCode === "number" && Number.isInteger(exitCode) && exitCode !== 0;
  if (project && (exited || kind === "workload_crash_loop" || incidentKind === "crash_loop")) {
    // Two services can crash at the same time, and an incident can recover before the click.
    const incident = id.startsWith("incident:") ? id.slice("incident:".length) : undefined;
    const action = {
      labelKey: "logs",
      href: previousLogsHref(target.id, serviceKey, incident),
    } as const;
    if (!exited) return fault("code", action, "crash");
    if (typeof restartCount !== "number" || !Number.isInteger(restartCount) || restartCount < 0) {
      return fault("code", action, "exited", { exitCode });
    }
    return fault("code", action, restartCount === 1 ? "restart" : "restarts", {
      exitCode,
      restarts: restartCount,
    });
  }
  if (
    target.scope === "domain" ||
    kind.startsWith("routing_") ||
    kind === "domain_unverified" ||
    kind === "ssl_error"
  ) {
    return fault("config", {
      labelKey: "domains",
      href: project ? `${project}/domains` : target.href,
    });
  }
  if (
    project &&
    (details?.envKey ||
      details?.envKeys ||
      (typeof details?.errorCode === "string" && details.errorCode.startsWith("ENV_")))
  ) {
    const owner =
      typeof serviceKey === "string" && serviceKey.startsWith("svc_") ? serviceKey : "application";
    return fault("config", {
      labelKey: "environment",
      href: projectEnvironmentHref(target.id, "services", owner, "env"),
    });
  }
  if (
    project &&
    (kind === "port_advisory" ||
      kind === "deploy_blocked" ||
      kind === "prompt" ||
      kind === "partial_decision")
  ) {
    return fault("config", { labelKey: "deployments", href: `${project}/deployments` });
  }
  if (project && (kind.startsWith("workload_") || kind === "runtime_health")) {
    const action = { labelKey: "health", href: `${project}/health` } as const;
    return typeof confirmations === "number" && confirmations > 1
      ? fault("unknown", action, "confirmed", { count: confirmations })
      : fault("unknown", action);
  }
  return fault("unknown", null);
}
