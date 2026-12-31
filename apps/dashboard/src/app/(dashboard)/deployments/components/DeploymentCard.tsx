"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import React, { useState } from "react";
import { reportCaughtError } from "@repo/core/diagnostics";
import { gitRepositoryLink } from "@repo/core";
import Link from "next/link";
import { DeploymentMenu } from "./DeploymentMenu";
import { useRowLink } from "@/components/overview/AlertPanel";
import { ProviderActionDialog } from "@/components/providers/ProviderActionDialog";
import { CopyRefusedModal } from "@/components/shared/CopyRefusedModal";
import { Button } from "@/components/ui/button";
import { useCopyWithFallback } from "@/hooks/useCopyWithFallback";
import { projectsApi } from "@/lib/api";
import { parseDate } from "@/utils/date";
import { CommitDetailsModal } from "./CommitDetailsModal";
import type { Deployment } from "../types";
import { formatDistanceToNow, formatBuildTime, getStatusConfig } from "../utils";
import { ProjectIcon } from "@/components/shared/ProjectIcon";
import { useI18n, interpolate } from "@/components/i18n-provider";

type ServiceStatusLabels = {
  deployed: string;
  failed: string;
  cancelled: string;
  skipped: string;
  building: string;
  deploying: string;
  running: string;
  removedOnHost: string;
  verifying: string;
  pending: string;
};

interface DeploymentCardProps {
  deployment: Deployment & { activeDeploymentId?: string | null };
  onStatusChange?: () => void;
  /** Catalog-app projects render the app's brand logo instead of the
   *  stack/framework glyph (an app deploy is a docker-compose stack, but the
   *  user thinks of it as "Convex", not "Docker Compose"). */
  appTemplateId?: string;
}

/**
 * Pill colors + label for a per-service deploy status. Kept inline here
 * because the only consumer is the deployment card's service-fan-out
 * row; promoting to utils would invite scope creep.
 */
function getServiceStatusChipConfig(
  status: NonNullable<Deployment["serviceDeployments"]>[number]["status"],
  labels: ServiceStatusLabels,
) {
  switch (status) {
    case "success":
      return {
        label: labels.deployed,
        bgClass: "bg-success-bg",
        textClass: "text-success",
        dotClass: "bg-success-solid",
      };
    case "failure":
      return {
        label: labels.failed,
        bgClass: "bg-danger-bg",
        textClass: "text-danger",
        dotClass: "bg-danger-solid",
      };
    case "cancelled":
      return {
        label: labels.cancelled,
        bgClass: "bg-muted/60",
        textClass: "text-muted-foreground",
        dotClass: "bg-muted-foreground",
      };
    case "skipped":
      return {
        label: labels.skipped,
        bgClass: "bg-muted/40",
        textClass: "text-muted-foreground",
        dotClass: "bg-muted-foreground",
      };
    case "building":
    case "deploying":
    case "in_progress":
      return {
        label:
          status === "building"
            ? labels.building
            : status === "deploying"
              ? labels.deploying
              : labels.running,
        bgClass: "bg-info-bg",
        textClass: "text-info",
        dotClass: "bg-info-solid",
      };
    case "missing":
      // Drift: the container was removed on the host out-of-band.
      return {
        label: labels.removedOnHost,
        bgClass: "bg-warning-bg",
        textClass: "text-warning",
        dotClass: "bg-warning-solid",
      };
    case "indeterminate":
      // Started but unverified — connection dropped mid-deploy.
      return {
        label: labels.verifying,
        bgClass: "bg-warning-bg",
        textClass: "text-warning",
        dotClass: "bg-warning-solid",
      };
    case "pending":
    default:
      return {
        label: labels.pending,
        bgClass: "bg-warning-bg",
        textClass: "text-warning",
        dotClass: "bg-warning-solid",
      };
  }
}

export function DeploymentTime({ iso }: { iso: string }) {
  const { t, locale } = useI18n();
  const date = parseDate(iso);
  if (!date) return null;

  return (
    <time
      dateTime={iso}
      title={date.toLocaleString(locale, { dateStyle: "full", timeStyle: "long" })}
      className="shrink-0 text-xs tabular-nums text-muted-foreground"
    >
      {formatDistanceToNow(date, t.deployments.time)}
    </time>
  );
}

function CopyCommitSha({ fullHash }: { fullHash: string }) {
  const { t } = useI18n();
  const { copy, copyRefusedProps } = useCopyWithFallback();
  const [state, setState] = useState<"idle" | "copying" | "copied">("idle");
  const copied = state === "copied";
  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 shrink-0 rounded-lg transition-colors active:bg-muted motion-reduce:transition-none [&_svg]:size-3.5"
        aria-label={t.deployments.card.copyCommitSha}
        title={copied ? t.settings.common.copied : t.deployments.card.copyCommitSha}
        aria-disabled={state === "copying" || undefined}
        onClick={async (event) => {
          event.stopPropagation();
          if (state === "copying") return;
          setState("copying");
          setState(await copy(fullHash) ? "copied" : "idle");
        }}
      >
        <UiIcon name={copied ? "check" : "copy"} className={copied ? "text-success" : undefined} aria-hidden />
      </Button>
      <span role="status" className="sr-only">{copied && t.settings.common.copied}</span>
      {copyRefusedProps.value !== null && <CopyRefusedModal {...copyRefusedProps} />}
    </>
  );
}

export const DeploymentCard: React.FC<DeploymentCardProps> = ({
  deployment,
  onStatusChange,
  appTemplateId,
}) => {
  const { t } = useI18n();
  const { linkRef, onRowClick } = useRowLink();
  const [isCommitModalOpen, setIsCommitModalOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [menuRevision, setMenuRevision] = useState(0);
  const [running, setRunning] = useState<string | null>(null);
  const { activeDeploymentId, projectId, isActive } = deployment;
  const handleMenuChange = React.useCallback((open: boolean) => {
    setIsMenuOpen(open);
    if (open) {
      setRunning(null);
      setMenuRevision(revision => revision + 1);
    }
  }, []);
  React.useEffect(() => {
    // A filtered or paged global history may not contain the running row.
    // Let a lookup started on open finish after the menu yields to the dialog.
    if (!menuRevision || !projectId || isActive || activeDeploymentId) return;
    let current = true;
    void projectsApi.getInfo(projectId).then(({ data }) => {
      if (current && data?.project?.id === projectId) setRunning(data.project.activeDeploymentId ?? null);
    }).catch(error => reportCaughtError(error, "dashboard/deployments/running-release"));
    return () => { current = false; };
  }, [menuRevision, projectId, isActive, activeDeploymentId]);
  const statusConfig = getStatusConfig(deployment.status);

  const statusLabelMap: Record<string, string> = {
    success: t.deployments.status.deployed,
    failed: t.deployments.status.failed,
    canceled: t.deployments.status.canceled,
    cancelled: t.deployments.status.canceled,
    building: t.deployments.status.building,
    deploying: t.deployments.status.deploying,
    partial_failure: t.deployments.status.partial,
    action_required: t.deployments.status.actionRequired,
    rejected: t.deployments.status.rejected,
    reconciling: t.deployments.status.verifying,
    no_changes: t.deployments.status.noChanges,
  };
  const statusLabel = statusLabelMap[deployment.status] ?? t.deployments.status.pending;

  const hasCommitData = deployment.commit?.hash?.trim() && deployment.commit.hash !== "N/A";
  const fullHash = deployment.commit?.fullHash;
  const canPromoteFromEnvironment =
    deployment.environment === "preview" || deployment.projectEnvironmentType === "preview";
  const hasCommitMessage =
    deployment.commit?.message && deployment.commit.message !== "Manual deployment";

  return (
    <div
      onClick={isMenuOpen || isCommitModalOpen ? undefined : onRowClick}
      className="group relative grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 px-4 py-3 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/35 sm:flex sm:items-center sm:gap-4"
    >
      {/* Project icon → catalog logo → framework or service icon */}
      <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted/45 transition-colors group-hover:bg-muted/65">
        <ProjectIcon project={deployment} appTemplateId={appTemplateId} className="size-4.5" />
      </div>

      {/* Main info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5 flex-wrap">
          <Link
            ref={linkRef}
            href={`/build/${encodeURIComponent(deployment.id)}`}
            className="min-w-0 truncate text-sm font-medium text-foreground hover:text-primary"
          >
            {deployment.projectName || t.deployments.card.unknownProject}
          </Link>
          {(deployment.version != null || isActive) && (
            <div className="inline-flex shrink-0 items-center gap-1.5">
              {deployment.version != null && (
                <span
                  className="rounded-sm bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground"
                  title={interpolate(t.deployments.card.versionTitle, { version: String(deployment.version) })}
                >
                  v{deployment.version}
                </span>
              )}
              {isActive && (
                <span
                  className="inline-flex items-center gap-1 text-xs font-medium text-success"
                  title={t.deployments.card.activeTitle}
                >
                  <UiIcon name="activity" className="size-2.5" aria-hidden />
                  {t.deployments.card.active}
                </span>
              )}
            </div>
          )}
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${statusConfig.bgColor}`}
            style={{ color: statusConfig.color }}
          >
            <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
            {statusLabel}
          </span>
          {deployment.pinned && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-warning-bg px-1.5 py-0.5 text-[11px] font-medium text-warning"
              title={t.deployments.card.pinnedTitle}
            >
              <UiIcon name="pin" className="size-2.5" />
              {t.deployments.card.pinned}
            </span>
          )}
          {!deployment.pinned && deployment.artifactRetainedAt && !deployment.isActive &&
            (deployment.status === "success" || deployment.status === "partial_failure") && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
              title={t.deployments.card.snapshottedTitle}
            >
              <UiIcon name="archive" className="size-2.5" />
              {t.deployments.card.snapshotted}
            </span>
          )}
        </div>

        {/* Per-service status badges. Surfaced from the
            service_deployment fan-out when the orchestrator-aware
            listing endpoint returns rows for this deployment. */}
        {deployment.serviceDeployments && deployment.serviceDeployments.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {deployment.serviceDeployments.map((sd) => {
              const cfg = getServiceStatusChipConfig(sd.status, t.deployments.serviceStatus);
              return (
                <span
                  key={sd.id}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${cfg.bgClass} ${cfg.textClass}`}
                  title={
                    sd.reason
                      ? interpolate(t.deployments.card.serviceTitleReason, {
                          name: sd.serviceName,
                          label: cfg.label,
                          reason: sd.reason,
                        })
                      : interpolate(t.deployments.card.serviceTitle, {
                          name: sd.serviceName,
                          label: cfg.label,
                        })
                  }
                >
                  <span className={`size-1.5 rounded-full ${cfg.dotClass}`} />
                  {sd.serviceName}
                  <span className="opacity-60">·</span>
                  {cfg.label}
                </span>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
          <p className="min-w-0 max-w-full sm:max-w-[320px] truncate text-xs text-muted-foreground">
            {hasCommitMessage ? deployment.commit.message : t.deployments.card.manualDeploy}
          </p>
          <span className="text-muted-foreground/40">·</span>
          <DeploymentTime iso={deployment.createdAt} />
          {deployment.buildTime !== null ? (
            <>
              <span className="text-muted-foreground/40">·</span>
              <span className="text-xs tabular-nums text-muted-foreground shrink-0 flex items-center gap-1">
                <UiIcon name="clock" className="size-3" />
                {formatBuildTime(deployment.buildTime)}
              </span>
            </>
          ) : null}
          {deployment.branch && (
            <>
              <span className="text-muted-foreground/40 hidden sm:inline">·</span>
              <span className="min-w-0 max-w-full text-xs text-muted-foreground items-center gap-1 hidden sm:flex">
                <UiIcon name="git-branch" className="size-3 shrink-0" />
                <span className="truncate">{deployment.branch}</span>
              </span>
            </>
          )}
        </div>
        {deployment.status === "success" &&
          canPromoteFromEnvironment &&
          deployment.projectId && (
            <PromoteDeployment projectId={deployment.projectId} deployment={deployment} />
          )}
      </div>

      {/* Right side - commit hash + actions.
          `z-10` makes this a stacking context, which caps the dropdown inside
          it — every row's actions block sat at the same z-10, so later rows
          painted their commit hash and trigger over an open menu. Lifting the
          whole block while the menu is open is what puts it above the siblings;
          the dropdown's own z-50 only orders it within this block. */}
      <div
        className={`relative col-start-2 flex items-center gap-2 shrink-0 ${isMenuOpen ? "z-30" : "z-10"}`}
      >
        {hasCommitData && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const url = gitRepositoryLink(deployment.gitProvider, deployment.owner, deployment.repo, fullHash || deployment.commit.hash);
              if (url) {
                window.open(url, "_blank", "noopener,noreferrer");
              } else {
                setIsCommitModalOpen(true);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-mono text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <bdi translate="no">{deployment.commit.hash.slice(0, 7)}</bdi>
            {deployment.owner && deployment.repo && <UiIcon name="arrow-up-right" className="size-3.5" aria-hidden />}
          </button>
        )}
        {hasCommitData && fullHash?.trim() && <CopyCommitSha key={fullHash} fullHash={fullHash} />}

        <DeploymentMenu
          deployment={deployment}
          projectId={projectId}
          activeDeploymentId={isActive ? deployment.id : activeDeploymentId ?? running}
          triggerClassName="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground/50 transition-colors hover:bg-muted/50 hover:text-foreground"
          onStatusChange={onStatusChange}
          onOpenChange={handleMenuChange}
        />
      </div>
      <UiIcon
        name="chevron-right"
        aria-hidden
        className="col-start-3 row-span-2 row-start-1 size-4 shrink-0 self-center text-muted-foreground/60 rtl:rotate-180"
      />

      <CommitDetailsModal
        deployment={deployment}
        isOpen={isCommitModalOpen}
        onClose={() => setIsCommitModalOpen(false)}
      />
    </div>
  );
};

function PromoteDeployment({ projectId, deployment }: { projectId: string; deployment: Deployment }) {
  const { t } = useI18n();
  const copy = t.dashboard.controlPlane.promote;
  const [confirming, setConfirming] = useState(false);
  const [buildId, setBuildId] = useState<string | null>(null);
  if (!deployment.commit.fullHash?.trim()) {
    return (
      <div className="mt-2 w-fit max-w-full cursor-default" onClick={event => event.stopPropagation()}>
        <Button type="button" variant="secondary" size="sm" disabled
          aria-describedby={`promote-blocked-${deployment.id}`}>{copy.action}</Button>
        <p id={`promote-blocked-${deployment.id}`} className="mt-1 text-xs text-muted-foreground">
          {t.deployments.promoteGuard.requiresCommit}
        </p>
      </div>
    );
  }

  return (
    <div className="relative z-10 mt-2 w-fit max-w-full" aria-live="polite">
      {buildId ? (
        <Link href={`/build/${encodeURIComponent(buildId)}`} className="text-xs font-medium text-success underline">
          {copy.started}
        </Link>
      ) : (
        <Button type="button" variant="secondary" size="sm" className="h-auto whitespace-normal"
          onClick={() => setConfirming(true)}>
          {copy.action}
        </Button>
      )}
      {confirming && (
        <ProviderActionDialog
          name={deployment.projectName || projectId}
          label={copy.action}
          description={interpolate(copy.confirm, { id: deployment.id })}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            const { data } = await projectsApi.promote(projectId, { deploymentId: deployment.id });
            if (typeof data?.deployment_id !== "string" || !data.deployment_id || !data.project_id ||
              data.environment !== "production" || data.sourceDeploymentId !== deployment.id) {
              throw new Error(copy.unconfirmed);
            }
            setBuildId(data.deployment_id);
          }}
        />
      )}
    </div>
  );
}
