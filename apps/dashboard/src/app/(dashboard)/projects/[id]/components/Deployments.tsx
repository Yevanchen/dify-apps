"use client";

import { projectEnvironmentHref } from "@/context/project-environments";
import { useComposeReview } from "@/hooks/useComposeReview";
import { invalidateProjectCaches } from "@/hooks/useProjectEndpoints";
import { reportCaughtError as observeCaughtError, diagnostics as errorDiagnostics } from "@repo/core/diagnostics";
import { Icon as UiIcon } from "@repo/ui/icons";

import React from "react";
import Link from "next/link";
import type { ProjectChangeReceipt, ProjectRuntimeInsights } from "@repo/contracts";
import { useProjectSettings } from "@/context/ProjectSettingsContext";
import { DeploymentsContent } from "@/app/(dashboard)/deployments/components";
import { configDiffHref, RollbackConfirmDialog } from "@/app/(dashboard)/deployments/components/RollbackConfirmDialog";
import { formatDistanceToNow } from "@/app/(dashboard)/deployments/utils";
import { Button } from "@/components/ui/button";
import { SkeletonBlock, SkeletonRegion } from "@/components/ui/Skeleton";
import { useScopedMutation, useScopedResource } from "@/hooks/use-scoped-resource";
import { deployApi, projectsApi, isAbortError, getApiErrorCode, getApiErrorMessage } from "@/lib/api";
import type { RestorePlanUI } from "@/lib/api";
import type { PendingAction } from "@/lib/api/projects";
import { updatesApi } from "@/lib/api/updates";
import { openTriggeredBuild } from "@/lib/deploy-nav";
import { canRefreshProjectEnvironment } from "@/lib/project-application";
import { useModal } from "@/context/ModalContext";
import { useCloudDeployPricing } from "@/hooks/useCloudDeployPricing";
import { useToast } from "@/context/ToastContext";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { useRouter } from "next/navigation";
import WarningCallout from "@/components/shared/WarningCallout";
import { useRuntimeUpdate } from "@/hooks/useRuntimeUpdate";
import { RuntimeRedeployMenu } from "@/components/project-settings/RuntimeRedeployMenu";
import { RuntimeImageUpdateNotice } from "@/components/project-settings/RuntimeImageUpdateNotice";
import {
  hasConnectedDomain,
  isPotentiallyPublicService,
  shouldWarnAboutUnreachableServices,
} from "./redeploy-unreachable-warning";
import { DeploymentDetails } from "@/components/migration/ProviderDeployment";
import { CommitUpdateNotice, type CommitTarget } from "./CommitUpdateNotice";
import { ProviderDeploymentActions } from "./ProviderProject";

export const Deployments = () => {
  const { projectData } = useProjectSettings();
  const link = projectData.providerImport;
  if (link) return (
    <DeploymentDetails deployment={link} historyOnly actions={<ProviderDeploymentActions link={link} />} />
  );
  return <ProjectDeployments />;
};

type SourceDeploy = "smart" | "all" | CommitTarget;
type DeployMode = SourceDeploy | "refresh" | "images";

const ProjectDeployments = () => {
  const {
    id,
    projectData,
    setActiveTab,
    servicesData,
    refreshServices,
    hasMultipleServices,
    domainsData,
    availableUpdate,
    refreshUpdateStatus,
  } = useProjectSettings();
  const { t } = useI18n();
  const { showToast } = useToast();
  const showCloudPricing = useCloudDeployPricing(projectData.workspaceId);
  const showComposeReview = useComposeReview(projectData?.id);
  const { showModal, hideModal } = useModal();
  const router = useRouter();

  const [pending, setPending] = React.useState<DeployMode | null>(null);
  const [historyRevision, setHistoryRevision] = React.useState(0);
  const isRedeploying = pending !== null;
  const runtimeUpdate = useRuntimeUpdate(id, undefined, projectData?.workspaceId,
    JSON.stringify([projectData?.activeDeploymentId, projectData?.buildImage, projectData?.runtimeImage, projectData?.releaseSource?.imageTemplate]));
  const hasServiceRuntime = servicesData.services.some((service) => service.enabled);
  const canUpdateRuntime = projectData?.activeDeploymentId && (hasServiceRuntime ||
    projectData?.runtimeMode !== "bare");
  // The Openship control-plane self-app has no deployable source and updates
  // itself via the CLI — redeploy/self-update controls would only 403, so hide them.
  const isSelfApp = projectData?.appTemplateId === "openship";

  React.useEffect(() => { void refreshUpdateStatus(); }, [refreshUpdateStatus]);

  /**
   * A deploy blocked on something the operator can clear — today a port already
   * in use. Fetched only when the project payload says there IS one
   * (`latestDeploymentBlocked`), so the common case costs no request.
   *
   * This is the gap this banner fills: a blocked deploy fails, and a failed
   * deploy never becomes the active one, so every other flag on this page (all
   * derived from the ACTIVE deployment) is structurally unable to mention it.
   */
  const [blockedAction, setBlockedAction] = React.useState<PendingAction | null>(null);
  const isBlocked = !!projectData?.latestDeploymentBlocked;

  React.useEffect(() => {
    if (!projectData?.id || !isBlocked) {
      setBlockedAction(null);
      return;
    }
    let cancelled = false;
    projectsApi
      .getPendingActions(projectData.id)
      .then((res) => {
        if (cancelled) return;
        setBlockedAction(res?.data?.actions?.find((a) => a.kind === "deploy_blocked") ?? null);
      })
      .catch((diagnosticFailure) => {
        observeCaughtError(diagnosticFailure, "dashboard/app/(dashboard)/projects/[id]/components/Deployments");
        /* best-effort — the status badge already says Action Required */
      });
    return () => {
      cancelled = true;
    };
  }, [projectData?.id, isBlocked, projectData?.latestDeploymentId]);

  // Redeploy saved settings against the latest source. Source changes stop at
  // the shared review gate, then retry this same operation after explicit review.
  const runRedeploy = React.useCallback(
    async function runRedeploy(mode: DeployMode, composeRevision?: string): Promise<void> {
      if (!projectData?.id) return;
      setPending(mode); // drive the loading state for menu paths too
      try {
        if (mode === "images") {
          // Image updates must force-pull the tag through the existing update
          // operation; a normal rebuild can reuse the currently running image.
          const res = await updatesApi.apply(projectData.id, composeRevision ? { composeRevision } : undefined);
          openTriggeredBuild(
            router,
            { data: { deployment: { id: res.data?.deployment_id } } },
            projectData.id,
          );
          return;
        }
        const target = typeof mode === "object" ? mode : undefined;
        const res = await deployApi.trigger({
          projectId: projectData.id,
          ...target,
          ...(mode === "refresh"
            ? { refresh: true }
            : mode === "smart" || target?.updateRevision
              ? { smartRoute: true }
              : { forceAll: true }),
          ...(composeRevision && { composeRevision }),
        });
        openTriggeredBuild(router, res, projectData.id);
      } catch (error) {
        if (getApiErrorCode(error) === "UPDATE_SCOPE_CHANGED") void refreshUpdateStatus();
        if (composeRevision && !isAbortError(error)) { setPending(null); throw error; }
        if (showComposeReview(error, (revision) => runRedeploy(mode, revision))) {
          setPending(null);
          return;
        }
        if (showCloudPricing(error, () => runRedeploy(mode))) {
          setPending(null);
          return;
        }
        // A timeout almost certainly means the server started the deploy but was
        // slow to return the id — show the deployments list so it's visible rather
        // than stranding the user on an error.
        if (isAbortError(error)) {
          showToast(
            t.projects.redeploy.deployStartedLong,
            "success",
            t.projects.redeploy.deployingTitle,
          );
          router.push(projectEnvironmentHref(projectData.id, "deployments"));
          return;
        }
        errorDiagnostics.error("dashboard/app/(dashboard)/projects/[id]/components/Deployments", "Redeploy failed:", error);
        showToast(
          getApiErrorMessage(
            error,
            mode === "refresh"
              ? t.projects.redeploy.couldNotRefresh
              : t.projects.redeploy.couldNotRedeploy,
          ),
          "error",
          t.projects.redeploy.errorTitle,
        );
        setPending(null); // success navigates away; only clear on failure
      }
    },
    [projectData?.id, router, showToast, showCloudPricing, showComposeReview, refreshUpdateStatus, t],
  );

  const handleRedeploy = async (mode: SourceDeploy = "smart") => {
    if (!projectData?.id || isRedeploying || runtimeUpdate.updating) return;

    setPending(mode);
    try {
      if (hasMultipleServices) {
        const services =
          servicesData.services.length > 0 ? servicesData.services : await refreshServices();
        if (shouldWarnAboutUnreachableServices(services, domainsData.domains, projectData.port)) {
          const candidateServices = services.filter(
            (s) =>
              isPotentiallyPublicService(s) &&
              !hasConnectedDomain(s, domainsData.domains, projectData.port),
          );
          let modalId = "";
          modalId = showModal({
            customContent: (
              <div className="p-6">
                <WarningCallout
                  title={t.projects.redeploy.noPublicDomainTitle}
                  description={interpolate(
                    candidateServices.length === 1
                      ? t.projects.redeploy.noPublicDomainDescOne
                      : t.projects.redeploy.noPublicDomainDescOther,
                    { count: String(candidateServices.length) },
                  )}
                  actions={
                    <>
                      <button
                        type="button"
                        className="rounded-lg bg-foreground/[0.06] px-3 py-1.5 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1]"
                        onClick={() => {
                          hideModal(modalId);
                          setActiveTab("domains");
                        }}
                      >
                        {t.projects.redeploy.openDomains}
                      </button>
                      <button
                        type="button"
                        className="rounded-lg bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                        onClick={async () => {
                          hideModal(modalId);
                          await runRedeploy(mode);
                        }}
                      >
                        {t.projects.redeploy.deployAnyway}
                      </button>
                    </>
                  }
                >
                  <div className="mt-3 rounded-xl border border-border/50 bg-background/40 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/70">
                      {t.projects.redeploy.suggestedFix}
                    </p>
                    <ul className="mt-1.5 list-disc space-y-1 ps-5 text-[12px] text-muted-foreground">
                      <li>{t.projects.redeploy.fixStep1}</li>
                      <li>{t.projects.redeploy.fixStep2}</li>
                      <li>{t.projects.redeploy.fixStep3}</li>
                    </ul>
                  </div>
                </WarningCallout>
              </div>
            ),
            width: "560px",
            maxWidth: "92vw",
            showCloseButton: true,
          });
          return;
        }
      }

      await runRedeploy(mode);
    } catch (error) {
      errorDiagnostics.error("dashboard/app/(dashboard)/projects/[id]/components/Deployments", "Error redeploying project:", error);
      showToast(t.projects.redeploy.failedRedeploy, "error", t.projects.redeploy.errorTitle);
    } finally {
      setPending(null);
    }
  };

  const commitUpdate = availableUpdate?.mode === "commit" && availableUpdate.latestSha ? availableUpdate : null;
  const redeployMenu = (
    <RuntimeRedeployMenu
      size={commitUpdate ? "sm" : "default"}
      runtime={runtimeUpdate}
      supported={!!canUpdateRuntime}
      disabled={isRedeploying || runtimeUpdate.updating}
      actions={[
        ...(canRefreshProjectEnvironment(projectData, servicesData.services)
          ? [
              {
                id: "refresh",
                label: t.projects.redeploy.refreshEnv,
                icon: <UiIcon name="refresh" className="size-4" />,
                onClick: () => runRedeploy("refresh"),
              },
            ]
          : []),
        ...(hasMultipleServices && !commitUpdate
          ? [
              {
                id: "rebuild",
                label: t.projects.redeploy.rebuildAll,
                icon: <UiIcon name="layers" className="size-4" />,
                onClick: () => handleRedeploy("all"),
              },
            ]
          : []),
      ]}
    />
  );

  return (
    <div className="space-y-6">
      {/* Blocked deploy — FIRST, because nothing shipped: the newest release
          didn't go out, whereas every other callout below is about a release that
          did. The copy and the button both come from the API item, so the reason
          (which process, which pid, whether it's a stale Openship deployment we
          can safely stop) is the server's answer rather than a guess here. */}
      {blockedAction && (
        <WarningCallout
          tone="danger"
          title={blockedAction.title}
          description={blockedAction.message}
          actions={
            <button
              type="button"
              onClick={() => void handleRedeploy()}
              disabled={isRedeploying || runtimeUpdate.updating}
              className="rounded-lg bg-danger-solid px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-danger-solid/90 disabled:opacity-60"
            >
              {isRedeploying ? t.projects.redeploy.deploying : t.projects.deployBlocked.redeploy}
            </button>
          }
        />
      )}

      {/* Routing-not-synced lives on Domains & Routes (RoutingUnsyncedCallout):
          the release itself shipped fine, so the fix belongs beside the routes. */}

      {/* Action-required nudge — the live release is a partial-failure deploy
          still awaiting a keep/reject decision. Links to the build screen where
          the decision (Keep / Retry / Reject) lives, so it stays reachable after
          navigating away. */}
      {projectData.awaitingDecision && projectData.activeDeploymentId && (
        <WarningCallout
          title={t.projects.redeploy.actionRequiredTitle}
          description={t.projects.redeploy.actionRequiredDescription}
          actions={
            <button
              type="button"
              onClick={() => router.push(`/build/${projectData.activeDeploymentId}`)}
              className="rounded-lg bg-warning-solid px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-warning-solid/90"
            >
              {t.projects.redeploy.reviewDeployment}
            </button>
          }
        />
      )}

      {!isSelfApp && commitUpdate && (
        <CommitUpdateNotice
          update={commitUpdate}
          multi={hasMultipleServices}
          pending={pending && typeof pending === "object" ? pending : undefined}
          busy={isRedeploying || runtimeUpdate.updating}
          onDeploy={handleRedeploy}
          menu={redeployMenu}
        />
      )}

      {/* Release/dist source: a newer version is available. Same direct deploy
          path — triggerDeployment re-resolves the newest version server-side. */}
      {!isSelfApp && availableUpdate?.mode === "release" && (
        <WarningCallout
          title={t.projects.redeploy.newVersionTitle}
          description={
            <>
              {t.projects.redeploy.newVersionAvailable}{" "}
              <span className="font-mono text-foreground/80">v{availableUpdate.latestVersion}</span>
              {availableUpdate.currentVersion ? (
                <>
                  {" "}
                  {t.projects.redeploy.newVersionDeployed}{" "}
                  <span className="font-mono text-foreground/80">
                    v{availableUpdate.currentVersion}
                  </span>
                  .
                </>
              ) : (
                "."
              )}
            </>
          }
          actions={
            <button
              type="button"
              onClick={() => void handleRedeploy()}
              disabled={isRedeploying || runtimeUpdate.updating}
              className="rounded-lg bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
            >
              {isRedeploying ? t.projects.redeploy.deploying : t.projects.redeploy.deployVersion}
            </button>
          }
        />
      )}


      {!isSelfApp && <RuntimeImageUpdateNotice result={runtimeUpdate.checkResult}
        busy={isRedeploying || runtimeUpdate.updating} onRefresh={runtimeUpdate.update} />}

      {!isSelfApp && availableUpdate?.mode === "image" && !runtimeUpdate.checkResult?.images.some((image) => image.status === "update_available") && (
        <WarningCallout
          title={t.projectSettings.appSource.updateAvailable}
          description={availableUpdate.services?.filter((service) => service.behind)
            .map((service) => `${service.name} (${service.ref})`).join(", ")}
          actions={
            <button
              type="button"
              onClick={() => runRedeploy("images")}
              disabled={isRedeploying || runtimeUpdate.updating}
              className="rounded-lg bg-primary px-3 py-1.5 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
            >
              {isRedeploying ? t.projects.redeploy.deploying : t.projectSettings.appSource.update}
            </button>
          }
        />
      )}

      {!isSelfApp && !commitUpdate && (
        <div className="bg-card rounded-2xl border border-border/50 p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <UiIcon name="rocket" className="size-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {t.projects.redeploy.deployLatestTitle}
                </h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {hasMultipleServices
                    ? t.projects.redeploy.deployLatestMulti
                    : t.projects.redeploy.deployLatestSingle}
                </p>
              </div>
            </div>

            {/* Primary action + a caret menu for the variants — one clean
              control instead of three competing buttons. */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => void handleRedeploy()}
                disabled={isRedeploying || runtimeUpdate.updating}
                className="inline-flex items-center justify-center rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-primary/50"
              >
                {isRedeploying
                  ? t.projects.redeploy.deployingButton
                  : t.projects.redeploy.redeployProject}
              </button>
              {redeployMenu}
            </div>
          </div>
        </div>
      )}

      <ProjectActivity projectId={id} onRollback={() => setHistoryRevision(value => value + 1)} />
      <DeploymentsContent
        key={historyRevision}
        projectId={id}
        projectName={projectData.name}
        projectEnvironmentType={projectData.environmentType}
        activeDeploymentId={projectData.activeDeploymentId}
        appTemplateId={projectData.isApp ? (projectData.appTemplateId ?? undefined) : undefined}
        hideHeader
        hideSidebar
      />
    </div>
  );
};

function useRuntimeInsights(projectId: string) {
  return useScopedResource(React.useCallback(async () => {
    const result = await projectsApi.getRuntimeInsights(projectId);
    return result.data;
  }, [projectId]), 60_000);
}

export function PendingRestartBadge({ count }: { count: number }) {
  const { t } = useI18n();
  if (count <= 0) return null;
  const copy = t.deployments.pendingRestart;
  return (
    <span role="status" className="inline-flex items-center gap-1.5 rounded-full bg-warning-bg px-2.5 py-1 text-xs font-medium text-warning">
      <UiIcon name="refresh" className="size-3 shrink-0" />
      {count === 1 ? copy.one : interpolate(copy.badge, { count: String(count) })}
    </span>
  );
}

function ProjectRestart({ insights }: { insights: ProjectRuntimeInsights }) {
  const { projectData, servicesData } = useProjectSettings();
  const { t } = useI18n();
  const router = useRouter();
  const projectId = projectData.id;
  const showComposeReview = useComposeReview(projectId);
  const showCloudPricing = useCloudDeployPricing(projectData.workspaceId);
  const mutation = useScopedMutation();
  const refresh = !projectData.awsRelease && !projectData.cloudflareRelease &&
    canRefreshProjectEnvironment(projectData, servicesData.services);

  async function apply(composeRevision?: string): Promise<void> {
    try {
      const result = await deployApi.trigger({
        projectId, environment: insights.environment,
        ...(refresh ? { refresh: true } : { smartRoute: true }),
        ...(composeRevision && { composeRevision }),
      });
      openTriggeredBuild(router, result, projectId);
    } catch (error) {
      if (isAbortError(error)) return router.push(projectEnvironmentHref(projectId, "deployments"));
      if (composeRevision || (!showComposeReview(error, apply) && !showCloudPricing(error, apply))) throw error;
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <PendingRestartBadge count={insights.pendingCount} />
      <Button type="button" size="sm" variant="secondary"
        disabled={mutation.busy || servicesData.isLoading || !!servicesData.error || projectData.awaitingDecision}
        onClick={() => void mutation.execute(() => apply())}>
        {refresh ? t.projectDetail.services.detail.environmentApply.title : t.projectSettings.envVars.rebuildTitle}
      </Button>
      {mutation.error && <span role="alert" className="text-xs text-danger">{mutation.error}</span>}
    </div>
  );
}

function ChangeSource({ change }: { change: ProjectChangeReceipt }) {
  const { t } = useI18n();
  if (!change.source) return null;
  const source = change.source === "mcp" ? t.settings.mcp.title : t.settings.audit.sources[change.source];
  return (
    <span className="break-words text-muted-foreground">
      {interpolate(t.deployments.agentReceipt.via, { source })}
      {change.sourceClientName && <> · <bdi>{change.sourceClientName}</bdi></>}
    </span>
  );
}

function ReviewRollback({ projectId, target, active, onRollback }: {
  projectId: string; target: string; active: string; onRollback?: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [plan, setPlan] = React.useState<RestorePlanUI | null>(null);
  const mutation = useScopedMutation();
  const review = async () => {
    const result = await mutation.execute(() => deployApi.restorePlan(target));
    if (result?.data) setPlan(result.data);
  };
  const confirm = async () => {
    if (!plan || plan.mode === "ineligible") return;
    const result = await mutation.execute(() => deployApi.rollback(target));
    setPlan(null);
    if (!result) return;
    // Rollback returns the original target, even when a new build has started.
    invalidateProjectCaches(projectId);
    if (onRollback) onRollback();
    else router.push(projectEnvironmentHref(projectId, "deployments"));
  };
  return (
    <>
      <button type="button" className="font-medium text-primary hover:underline disabled:opacity-50"
        disabled={mutation.busy} onClick={review}>{t.deployments.trustStrip.rollback}</button>
      {mutation.error && <span role="alert" className="text-danger">{mutation.error}</span>}
      {plan && <RollbackConfirmDialog isOpen plan={plan} busy={mutation.busy}
        projectId={projectId} targetDeploymentId={target} activeDeploymentId={active}
        onConfirm={confirm} onClose={() => setPlan(null)} />}
    </>
  );
}

export function ProjectActivity({ projectId, showRestart, onRollback }: {
  projectId: string; showRestart?: boolean; onRollback?: () => void;
}) {
  const { t } = useI18n();
  const { projectData } = useProjectSettings();
  const copy = t.deployments.agentReceipt;
  const correlation = t.deployments.changeCorrelation;
  const { data, loading, error, refresh } = useRuntimeInsights(projectId);
  if (loading) return (
    <SkeletonRegion label={copy.title} className="space-y-3 rounded-2xl bg-card p-5">
      <SkeletonBlock className="h-4 w-32" />
      <SkeletonBlock className="h-3 w-2/3" />
    </SkeletonRegion>
  );
  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {copy.unavailable}
      <Button type="button" variant="ghost" size="sm" onClick={refresh}>{t.deployments.retry}</Button>
    </div>
  );
  if (!data) return null;
  const active = data.activeDeploymentId;
  const suspect = data.recentChangeCorrelation;
  return (
    <>
      {showRestart && data.pendingRestart && projectData.appTemplateId !== "openship" &&
        <ProjectRestart insights={data} />}
      {suspect && (
        <aside className="space-y-2 rounded-2xl bg-card p-5">
          <h3 className="text-sm font-medium">{correlation.title}</h3>
          <p className="text-sm">
            {interpolate(correlation.before, { change: copy[suspect.summary], minutes: String(suspect.minutesBefore) })}
            {suspect.source && <> (<ChangeSource change={suspect} />)</>}
          </p>
          <div className="flex flex-wrap gap-3 text-xs">
            <Link className="font-medium text-primary hover:underline"
              href={configDiffHref(projectId, suspect.previousDeploymentId, suspect.deploymentId)}>
              {correlation.compare}
            </Link>
            {suspect.rollbackEligible && suspect.previousDeploymentId && active && (
              <ReviewRollback key={suspect.id + active + suspect.previousDeploymentId} projectId={projectId}
                target={suspect.previousDeploymentId} active={active}
                onRollback={onRollback && (() => { refresh(); onRollback(); })} />
            )}
          </div>
        </aside>
      )}
      {data.recentChanges.length > 0 && (
        <section className="rounded-2xl bg-card px-5 py-4">
          <h3 className="mb-1 text-sm font-medium">{copy.title}</h3>
          <ol className="divide-y divide-border/50">
            {data.recentChanges.map(change => (
              <li key={change.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-xs">
                <span className="font-medium">{copy[change.summary]}</span>
                <ChangeSource change={change} />
                <time dateTime={change.createdAt} className="text-muted-foreground">
                  {formatDistanceToNow(new Date(change.createdAt), t.deployments.time)}
                </time>
                <span className="ms-auto flex gap-3 font-medium">
                  <Link className="text-primary hover:underline"
                    href={configDiffHref(projectId, undefined, change.deploymentId ?? active ?? undefined)}>
                    {copy.viewDiff}
                  </Link>
                  <Link className="text-muted-foreground hover:underline"
                    href={`/audit?q=${encodeURIComponent(change.resourceId)}`}>{copy.auditLog}</Link>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
