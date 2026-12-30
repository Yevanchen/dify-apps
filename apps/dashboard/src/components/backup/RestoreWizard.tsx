"use client";

import { supportsRestoreCopy, type RestoreCopyPreview } from "@repo/contracts";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/formatBytes";
import { Icon as UiIcon } from "@repo/ui/icons";

import React, { useEffect, useState } from "react";
import { backupsApi, getApiErrorMessage, type BackupRun, type BackupRestore } from "@/lib/api";
import { useRestoreRunStream } from "@/hooks/useRestoreRunStream";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { BackupStreamNotice } from "./BackupStreamNotice";

interface Props {
  sourceRun: BackupRun;
  serviceName?: string;
  sameHost?: boolean;
  copyEligible?: boolean;
  onClose: () => void;
}

type TargetMode = "copy" | "in_place";
type WizardStep = "review" | "preparing" | "prepared" | "applying" | "done";

export function RestoreWizard({
  sourceRun,
  serviceName,
  sameHost = sourceRun.sameHost,
  copyEligible = true,
  onClose,
}: Props): React.JSX.Element {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  const canCopy = copyEligible && supportsRestoreCopy(sourceRun);
  const [targetMode, setTargetMode] = useState<TargetMode>(canCopy ? "copy" : "in_place");
  const [step, setStep] = useState<WizardStep>("review");
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const [confirmationToken, setConfirmationToken] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [protectSelected, setProtectSelected] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const stream = useRestoreRunStream(restoreId);
  const { restore } = stream;
  const confirmationName =
    serviceName ??
    sourceRun.serviceId ??
    (sourceRun.sourceKind === "project" ? sourceRun.projectId : null) ??
    "";

  // Step transitions follow the restore FSM.
  useEffect(() => {
    if (!restore) return;
    if (restore.status === "preparing" || restore.status === "queued") {
      setStep("preparing");
    } else if (restore.status === "prepared") {
      setStep("prepared");
    } else if (restore.status === "applying") {
      setStep("applying");
    } else if (["succeeded", "failed", "cancelled", "server_error"].includes(restore.status)) {
      setStep("done");
    }
  }, [restore]);

  const startPrepare = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      if (protectSelected) {
        await backupsApi.protectRun(sourceRun.id, { protected: true });
      }
      const res = canCopy
        ? await backupsApi.prepareRestore(sourceRun.id, { targetMode })
        : await backupsApi.prepareRestore(sourceRun.id);
      setRestoreId(res.data.restoreId);
      setConfirmationToken(res.data.confirmationToken);
      setStep("preparing");
    } catch (err) {
      setActionError(getApiErrorMessage(err, m.startFailed));
    } finally {
      setBusy(false);
    }
  };

  const applyRestore = async () => {
    if (busy || !restoreId || !confirmationToken) return;
    if (targetMode === "copy" && restore?.mode !== "copy") {
      setActionError(m.targetMismatch);
      return;
    }
    if (!confirmationName || typed !== confirmationName) {
      setActionError(m.typeToConfirm);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await backupsApi.applyRestore(restoreId, confirmationToken);
      setStep("applying");
    } catch (err) {
      setActionError(getApiErrorMessage(err, m.applyFailed));
    } finally {
      setBusy(false);
    }
  };

  const cancelRestore = async () => {
    if (busy) return;
    if (!restoreId) {
      onClose();
      return;
    }
    setBusy(true);
    setActionError(null);
    // A cancel during apply is a REQUEST the running phase honors at its next
    // checkpoint, so the wizard stays open to report which of the two outcomes
    // landed — clean, or "the target holds partial data". Closing here would
    // hide exactly the fact the operator needs.
    let keepOpen = false;
    try {
      const res = await backupsApi.cancelRestore(restoreId);
      keepOpen = res.data.status === "applying";
      if (keepOpen) setCancelRequested(true);
    } catch (err) {
      setActionError(getApiErrorMessage(err, m.cancelFailed));
      keepOpen = true;
    } finally {
      setBusy(false);
    }
    if (!keepOpen) onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <div className="relative max-h-[90vh] w-[640px] max-w-[95vw] overflow-y-auto rounded-2xl border border-border/50 bg-card p-6 shadow-xl">
        <button
          aria-label={m.close}
          disabled={busy || step === "applying"}
          onClick={() => (step === "done" || !restoreId ? onClose() : void cancelRestore())}
          className="absolute end-4 top-4 rounded-lg p-1 text-muted-foreground hover:bg-muted disabled:opacity-50"
        >
          <UiIcon name="close" className="size-4" />
        </button>

        <h2 className="text-lg font-semibold text-foreground">{m.title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {serviceName ? interpolate(m.serviceLabel, { name: serviceName }) : m.serviceRestore}
        </p>

        <StepIndicator step={step} />
        {actionError && (
          <p role="alert" className="mt-4 rounded-lg bg-danger-bg p-3 text-sm text-danger">
            {actionError}
          </p>
        )}
        <BackupStreamNotice stream={stream} />
        {stream.warnings.map((warning) => (
          <p
            key={warning}
            role="status"
            className="mt-3 rounded-lg bg-warning-bg p-3 text-sm text-warning"
          >
            {warning}
          </p>
        ))}

        {step === "review" && (
          <ReviewStep
            sourceRun={sourceRun}
            serviceName={confirmationName}
            sameHost={sameHost}
            canCopy={canCopy}
            targetMode={targetMode}
            setTargetMode={setTargetMode}
            protectSelected={protectSelected}
            setProtectSelected={setProtectSelected}
            onCancel={onClose}
            onContinue={() => void startPrepare()}
            busy={busy}
          />
        )}

        {step === "preparing" && (
          <PreparingStep restore={restore} busy={busy} onCancel={() => void cancelRestore()} />
        )}

        {step === "prepared" && (
          <ConfirmStep
            restore={restore}
            backupStartedAt={sourceRun.startedAt}
            serviceName={confirmationName}
            mismatch={targetMode === "copy" && restore?.mode !== "copy"}
            typed={typed}
            setTyped={setTyped}
            onCancel={() => void cancelRestore()}
            onApply={() => void applyRestore()}
            busy={busy}
          />
        )}

        {step === "applying" && (
          <ApplyingStep
            restore={restore}
            busy={busy}
            cancelRequested={cancelRequested || restore?.cancelRequested === true}
            onCancel={() => void cancelRestore()}
          />
        )}

        {step === "done" && <DoneStep restore={restore} onClose={onClose} />}
      </div>
    </div>
  );
}

function StepIndicator({ step }: { step: WizardStep }): React.JSX.Element {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  const order: WizardStep[] = ["review", "preparing", "prepared", "applying", "done"];
  const labels: Record<WizardStep, string> = {
    review: m.stepReview,
    preparing: m.stepPrepare,
    prepared: m.stepConfirm,
    applying: m.stepApply,
    done: m.stepDone,
  };
  const currentIdx = order.indexOf(step);
  return (
    <div className="mt-5 flex items-center gap-2">
      {order.map((s, idx) => (
        <React.Fragment key={s}>
          <div
            className={`flex items-center gap-1.5 text-[11px] ${
              idx <= currentIdx ? "text-foreground" : "text-muted-foreground/60"
            }`}
          >
            <span
              className={`flex size-5 items-center justify-center rounded-full text-[10px] ${
                idx < currentIdx
                  ? "bg-success-bg text-success"
                  : idx === currentIdx
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground"
              }`}
            >
              {idx + 1}
            </span>
            {labels[s]}
          </div>
          {idx < order.length - 1 && <div className="h-px flex-1 bg-border/50" />}
        </React.Fragment>
      ))}
    </div>
  );
}

function BackupTime({ startedAt }: { startedAt: string }) {
  const { locale } = useI18n();
  const time = Date.parse(startedAt);
  if (!Number.isFinite(time)) return <>—</>;
  return (
    <time dateTime={startedAt}>
      {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(time)}
    </time>
  );
}

function ReviewStep({
  sourceRun,
  serviceName,
  sameHost,
  canCopy,
  targetMode,
  setTargetMode,
  protectSelected,
  setProtectSelected,
  onCancel,
  onContinue,
  busy,
}: {
  sourceRun: BackupRun;
  serviceName: string;
  sameHost?: boolean;
  canCopy: boolean;
  targetMode: TargetMode;
  setTargetMode: (mode: TargetMode) => void;
  protectSelected: boolean;
  setProtectSelected: (v: boolean) => void;
  onCancel: () => void;
  onContinue: () => void;
  busy: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  const copy = targetMode === "copy";
  const name = serviceName || m.serviceRestore;
  const steps = copy
    ? [
        interpolate(m.keepRunning, { name }),
        m.restoreInto,
        m.verifyCopy,
        m.switchWhenReady,
      ]
    : [m.verifyBackup, interpolate(m.replaceData, { name }), m.verifyOriginal];
  const sizeBytes =
    (sourceRun.artifacts ?? []).reduce<number>((sum, value) => {
      const bytes = (value as { sizeBytes?: unknown } | null)?.sizeBytes;
      return sum + (typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0);
    }, 0) || sourceRun.bytesTransferred;
  return (
    <div className="mt-6 space-y-4">
      <div className="rounded-xl bg-muted/40 p-4 text-sm">
        <p className="text-foreground/80">
          {m.reviewPre}
          <strong><BackupTime startedAt={sourceRun.startedAt} /></strong>
          {m.reviewPost}
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          {interpolate(m.sizeArtifacts, {
            size: sizeBytes ? formatBytes(sizeBytes) : "—",
            count: String(Array.isArray(sourceRun.artifacts) ? sourceRun.artifacts.length : 0),
          })}
        </p>
      </div>

      {sameHost && <SameHostWarning />}
      {canCopy && (
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="mb-2 text-sm font-medium">{m.target}</legend>
          {(["copy", "in_place"] as const).map((mode) => (
            <label
              key={mode}
              className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm ${
                targetMode === mode ? "border-primary bg-primary/5" : "border-border/60"
              }`}
            >
              <input
                type="radio"
                name="restore-target"
                value={mode}
                checked={mode === targetMode}
                onChange={() => setTargetMode(mode)}
                className="accent-primary"
              />
              <span>{mode === "copy" ? m.copyTarget : m.inPlaceTarget}</span>
            </label>
          ))}
        </fieldset>
      )}
      {!copy && (
        <div
          role="alert"
          className="rounded-xl border border-danger-border bg-danger-bg p-3 text-sm"
        >
          <p className="flex items-center gap-2 font-medium text-danger">
            <UiIcon name="warning" className="size-4 shrink-0" />
            {m.overwriteWarning}
          </p>
          <p className="mt-1 text-xs text-foreground/80">{m.overwriteHint}</p>
        </div>
      )}
      <div className="text-sm">
        <h3 className="font-medium">{m.whatHappens}</h3>
        <ol className="mt-2 list-decimal space-y-1.5 break-words ps-5 text-foreground/80 marker:font-medium">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>

      <label className="flex items-start gap-2 text-sm cursor-pointer">
        <input
          type="checkbox"
          checked={protectSelected}
          disabled={busy}
          onChange={(e) => setProtectSelected(e.target.checked)}
          className="mt-0.5"
        />
        <span className="flex-1 text-foreground/80">
          <span className="flex items-center gap-1.5">
            <UiIcon name="shield" className="size-3.5 text-muted-foreground" />
            <strong className="font-medium">{m.protectLabel}</strong>
          </span>
          <span className="block text-xs text-muted-foreground">{m.protectHint}</span>
        </span>
      </label>

      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
        >
          {m.cancel}
        </button>
        <button
          onClick={onContinue}
          disabled={busy}
          className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {m.continuePrepare}
        </button>
      </div>
    </div>
  );
}

function PreparingStep({
  restore,
  busy,
  onCancel,
}: {
  restore: BackupRestore | null;
  busy: boolean;
  onCancel: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  return (
    <div className="mt-6 space-y-3">
      <div className="rounded-xl bg-muted/40 p-4 text-sm flex items-center gap-3">
        <UiIcon name="spinner" className="size-4 animate-spin text-primary" />
        <div className="flex-1">
          <p className="font-medium text-foreground">{m.verifying}</p>
          <p className="text-xs text-muted-foreground">{m.verifyingHint}</p>
        </div>
        {restore && (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <UiIcon name="activity" className="size-3 animate-pulse" />
            {restore.status}
          </span>
        )}
      </div>
      <div className="flex items-center justify-end">
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
        >
          {m.cancelRestore}
        </button>
      </div>
    </div>
  );
}

function ConfirmStep({
  restore,
  backupStartedAt,
  serviceName,
  mismatch,
  typed,
  setTyped,
  onCancel,
  onApply,
  busy,
}: {
  restore: BackupRestore | null;
  backupStartedAt: string;
  serviceName: string;
  mismatch: boolean;
  typed: string;
  setTyped: (v: string) => void;
  onCancel: () => void;
  onApply: () => void;
  busy: boolean;
}): React.JSX.Element {
  const { t, dir } = useI18n();
  const m = t.misc.restoreWizard;
  const copy = restore?.mode === "copy";
  const copyName = copy && restore.meta?.copyName;
  const ok = !mismatch && serviceName.length > 0 && typed === serviceName;
  if (mismatch)
    return (
      <div className="mt-5 space-y-3">
        <p role="alert" className="text-sm text-danger">
          {m.targetMismatch}
        </p>
        <Button disabled={busy} onClick={onCancel}>
          {m.cancelRestore}
        </Button>
      </div>
    );
  return (
    <div className="mt-6 space-y-4">
      <div className="rounded-xl border border-success-border bg-success-bg p-4">
        <div className="flex items-start gap-2">
          <UiIcon name="check-circle" className="mt-0.5 size-4 text-success shrink-0" />
          <div className="min-w-0 text-sm text-foreground/80">
            <p className="font-medium">{m.verified}</p>
            <p id="restore-summary" className="mt-1 break-words text-foreground">
              <BackupTime startedAt={backupStartedAt} /> · <bdi>{serviceName || "—"}</bdi>{" "}
              {dir === "rtl" ? "←" : "→"}{" "}
              <strong className="font-medium">
                {copy ? m.newCopy : m.inPlaceTarget}
                {copyName && <> (<bdi>{copyName}</bdi>)</>}
              </strong>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {copy
                ? m.restoreInto
                : interpolate(m.preparedInfo, {
                    size: restore?.bytesRestored ? formatBytes(restore.bytesRestored) : "—",
                  })}
            </p>
          </div>
        </div>
      </div>

      {copy ? (
        <label className="block text-sm" htmlFor="confirm-restore-service">
          {interpolate(m.confirmCopy, { name: serviceName })}
        </label>
      ) : (
        <div className="rounded-xl border border-danger-border bg-danger-bg p-4">
          <div className="flex items-start gap-2">
            <UiIcon name="warning" className="mt-0.5 size-4 text-danger shrink-0" />
            <label className="text-sm text-foreground/80" htmlFor="confirm-restore-service">
              {m.confirmPre}
              <strong>{m.confirmStrong}</strong>
              {m.confirmMid}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono">
                {serviceName}
              </code>
              {m.confirmPost}
            </label>
          </div>
        </div>
      )}

      <input
        id="confirm-restore-service"
        aria-describedby="restore-summary"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder={serviceName}
        className="w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm font-mono"
        autoFocus
      />

      <div className="flex items-center justify-end gap-2">
        <button
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
        >
          {m.cancel}
        </button>
        <Button
          onClick={onApply}
          disabled={busy || !ok}
          variant={copy ? "default" : "destructive"}
          className="h-auto whitespace-normal py-2"
        >
          {copy ? m.applyCopy : m.applyRestore}
        </Button>
      </div>
    </div>
  );
}

/**
 * Apply used to render with no cancel affordance at all — the phase that can run
 * for hours was the one phase the operator could not interrupt (#434). The
 * button has two states because the promise changes mid-phase: before the first
 * write a cancel costs nothing, after it the target is left holding partial data
 * and the service stays stopped. `destructive` arrives on the SSE channel the
 * instant that crossing happens, and the abort path confirms in place rather
 * than through window.confirm so the consequence can actually be spelled out.
 */
function ApplyingStep({
  restore,
  busy,
  cancelRequested,
  onCancel,
}: {
  restore: BackupRestore | null;
  busy: boolean;
  cancelRequested: boolean;
  onCancel: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  const [confirming, setConfirming] = useState(false);
  const destructive = restore?.meta?.destructive === true;
  const copy = restore?.mode === "copy";

  return (
    <div className="mt-6 space-y-3">
      <div className="rounded-xl bg-muted/40 p-4 text-sm flex items-center gap-3">
        <UiIcon name="spinner" className="size-4 animate-spin text-danger" />
        <div className="flex-1">
          <p className="font-medium text-foreground">{m.restoringData}</p>
          <p className="text-xs text-muted-foreground">{copy ? m.copyProgress : m.restoringHint}</p>
        </div>
        {restore && (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <UiIcon name="activity" className="size-3 animate-pulse" />
            {restore.status}
          </span>
        )}
      </div>

      {cancelRequested ? (
        <div className="rounded-xl border border-warning-border bg-warning-bg p-3 text-xs text-warning">
          {m.cancelPending}
        </div>
      ) : confirming ? (
        <div className="rounded-xl border border-danger-border bg-danger-bg p-3 space-y-3">
          <div className="flex items-start gap-2 text-sm">
            <UiIcon name="warning" className="mt-0.5 size-4 shrink-0 text-danger" />
            <div>
              <p className="font-medium text-foreground">{m.abortTitle}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {copy ? m.cancelCopy : destructive ? m.abortBodyDestructive : m.abortBodyClean}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              {m.abortKeepGoing}
            </button>
            <button
              onClick={onCancel}
              disabled={busy}
              className="rounded-lg bg-danger-solid px-3 py-1.5 text-xs font-medium text-white hover:bg-danger-solid/90 disabled:opacity-50"
            >
              {m.abortConfirm}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {copy ? m.cancelCopy : destructive ? m.destructiveNow : m.destructiveNotYet}
          </p>
          <button
            onClick={() => setConfirming(true)}
            disabled={busy}
            className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {destructive ? m.abortRestore : m.cancelRestore}
          </button>
        </div>
      )}
    </div>
  );
}

function DoneStep({
  restore,
  onClose,
}: {
  restore: BackupRestore | null;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  const success = restore?.status === "succeeded";
  return (
    <div className="mt-6 space-y-3">
      <div
        className={`rounded-xl border p-4 ${
          success ? "border-success-border bg-success-bg" : "border-danger-border bg-danger-bg"
        }`}
      >
        <div className="flex items-start gap-2">
          {success ? (
            <UiIcon name="check-circle" className="mt-0.5 size-4 text-success shrink-0" />
          ) : (
            <UiIcon name="x-circle" className="mt-0.5 size-4 text-danger shrink-0" />
          )}
          <div className="text-sm">
            <p className="font-medium">
              {success
                ? m.restoreComplete
                : interpolate(m.restoreStatus, { status: restore?.status ?? m.failed })}
            </p>
            {restore?.errorMessage && (
              <p className="mt-1 text-xs text-muted-foreground font-mono">{restore.errorMessage}</p>
            )}
          </div>
        </div>
      </div>

      {/* The row already carries the sentence in errorMessage; this repeats the
          consequence as a standing banner because what the operator must DO next is the
          part they otherwise misread as a second failure.

          Two independent flags, so three distinct outcomes — the server stamps them
          separately (see restore.orchestrator's runApply) and collapsing them here would
          undo that. The dangerous one is partial data on a service still RUNNING: that
          only happens for kinds restored through their own container, so nothing was
          stopped and an app is serving half-written data right now. It gets the danger
          styling; the other two are warnings about a service that is merely down. */}
      {restore?.mode === "copy" ? (
        success ? (
          <RestoreCopyActions restoreId={restore.id} />
        ) : (
          <p role="status" className="rounded-xl bg-warning-bg p-3 text-xs text-warning">
            {m.copyIncomplete}
          </p>
        )
      ) : restore?.meta?.partialWrite ? (
        <div
          className={`rounded-xl border p-3 text-xs ${
            restore.meta.serviceLeftStopped
              ? "border-warning-border bg-warning-bg text-warning"
              : "border-danger-border bg-danger-bg text-danger"
          }`}
        >
          {restore.meta.serviceLeftStopped ? m.partialDataNotice : m.partialDataRunningNotice}
        </div>
      ) : restore?.meta?.serviceLeftStopped ? (
        <div className="rounded-xl border border-warning-border bg-warning-bg p-3 text-xs text-warning">
          {m.serviceDownNotice}
        </div>
      ) : null}

      <div className="flex items-center justify-end">
        <button
          onClick={onClose}
          className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          {m.close}
        </button>
      </div>
    </div>
  );
}

export function SameHostWarning() {
  const { t } = useI18n();
  return (
    <p
      role="status"
      className="mt-2 flex items-start gap-2 rounded-lg border border-warning-border bg-warning-bg p-3 text-xs leading-relaxed text-warning"
    >
      <UiIcon name="warning" className="mt-0.5 size-3.5 shrink-0" />
      {t.misc.backups.sameHostWarning}
    </p>
  );
}

export function RestoreCopyActions({ restoreId }: { restoreId: string }) {
  const { t } = useI18n();
  const m = t.misc.restoreWizard;
  const [preview, setPreview] = useState<RestoreCopyPreview | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError(null);
    setPreview(null);
    void backupsApi
      .previewRestoredCopy(restoreId)
      .then(({ data }) => {
        if (current) setPreview(data);
      })
      .catch((err) => {
        if (current) setError(getApiErrorMessage(err, m.previewError));
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [restoreId, refresh, m.previewError]);
  const change = async (back: boolean) => {
    if (!preview || busy || preview.restoreId !== restoreId) return;
    setBusy(true);
    setError(null);
    try {
      const switchTarget = back ? backupsApi.switchBackRestore : backupsApi.cutoverRestoredCopy;
      const { data } = await switchTarget(restoreId, preview.revision);
      setPreview(data);
    } catch (err) {
      setError(getApiErrorMessage(err, m.switchUnconfirmed));
    } finally {
      setBusy(false);
    }
  };
  const state = preview?.state;
  const partial = state === "cutting_over" || state === "switching_back";
  const back = state === "cut_over" || state === "switching_back";
  return (
    <section
      aria-busy={busy}
      className="space-y-3 rounded-xl border border-border/60 bg-card p-4 text-sm"
    >
      {error ? (
        <div role="alert" className="space-y-2">
          <p className="text-warning">{preview ? m.switchUnconfirmed : m.previewError}</p>
          {error !== m.previewError && error !== m.switchUnconfirmed && (
            <p className="break-words text-xs text-muted-foreground">{error}</p>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setRefresh((n) => n + 1)}
          >
            {t.projectSettings.backup.services.refresh}
          </Button>
        </div>
      ) : !preview || preview.restoreId !== restoreId ? (
        <div className="h-20 rounded-lg bg-muted/50 motion-safe:animate-pulse" />
      ) : (
        <>
          <h3 className="break-words font-medium" dir="auto">
            {interpolate(m.copyLabel, { copy: preview.copyName })}
          </h3>
          <p role="status" className={partial ? "text-warning" : "text-muted-foreground"}>
            {partial
              ? m.switchUnconfirmed
              : state === "cut_over"
                ? m.onCopy
                : state === "switched_back"
                  ? interpolate(m.onOriginal, { name: preview.sourceName })
                  : m.verifyCopy}
          </p>
          {!preview.affected.length ? (
            <p className="text-xs text-muted-foreground">{m.noDependents}</p>
          ) : (
            <>
              <h4 className="text-xs font-medium">{m.affected}</h4>
              <ul className="space-y-1.5 text-xs">
                {preview.affected.map((service) => (
                  <li key={service.name} className="flex flex-wrap items-center gap-1.5">
                    <bdi className="break-all font-medium">{service.name}</bdi>
                    {service.dependency && (
                      <span className="text-muted-foreground">{m.dependency}</span>
                    )}
                    {service.envKeys.map((key) => (
                      <code
                        key={key}
                        dir="ltr"
                        className="break-all rounded bg-muted px-1.5 py-0.5"
                      >
                        {key}
                      </code>
                    ))}
                  </li>
                ))}
              </ul>
              <p className="text-xs leading-relaxed text-muted-foreground">{m.switchHint}</p>
              <div className="flex flex-wrap gap-2">
                {!back && (
                  <Button
                    size="sm"
                    className="h-auto whitespace-normal py-2"
                    disabled={busy}
                    onClick={() => void change(false)}
                  >
                    {m.cutover}
                  </Button>
                )}
                {(back || partial) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-auto whitespace-normal py-2"
                    disabled={busy}
                    onClick={() => void change(true)}
                  >
                    {m.switchBack}
                  </Button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
