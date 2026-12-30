"use client";

import { Icon as UiIcon } from "@repo/ui/icons";
import { reportCaughtError } from "@repo/core/diagnostics";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useI18n } from "@/components/i18n-provider";
import { getMcpEndpointUrl } from "@/lib/api/urls";

/**
 * Building blocks of the Dify Apps control-plane home. Neutral surfaces from the
 * Dify token bridge; color appears only where it carries status.
 */

const CLI_STEPS = [
  { command: "openship init", label: "emptyStepInit", caption: "cliStepInit" },
  { command: "openship config validate", label: "emptyStepValidate", caption: "cliStepValidate" },
  { command: "openship deploy", label: "emptyStepDeploy", caption: "cliStepDeploy" },
] as const;

/* ------------------------------------------------------------------ */
/*  Copyable command line                                             */
/* ------------------------------------------------------------------ */

function CopyLine({ value, label }: { value: string; label: string }) {
  const { t } = useI18n();
  const cp = t.dashboard.controlPlane;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    navigator.clipboard
      ?.writeText(value)
      .then(() => setCopied(true))
      .catch((error) => reportCaughtError(error, "dashboard/home/copy-command"));
  };

  const action = copied ? cp.copied : cp.copy;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-3 py-2">
      <code dir="ltr" translate="no" className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={value}>
        {value}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={`${action}: ${label}`}
        title={action}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
      >
        <UiIcon name={copied ? "check" : "copy"} className="size-3.5" />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  CLI & MCP quick connect                                           */
/* ------------------------------------------------------------------ */

export function CliMcpQuickConnect() {
  const { t } = useI18n();
  const cp = t.dashboard.controlPlane;
  // getMcpEndpointUrl reads window.location, so resolve after mount (no SSR mismatch).
  const [endpoint, setEndpoint] = useState("");
  useEffect(() => setEndpoint(getMcpEndpointUrl()), []);

  return (
    <section className="rounded-2xl border border-border/50 bg-card p-5">
      <div className="flex items-center gap-2">
        <UiIcon name="terminal" className="size-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold text-foreground">{cp.quickConnectTitle}</h3>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{cp.quickConnectDesc}</p>

      <p className="mb-1.5 mt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {cp.cliLabel}
      </p>
      <ol aria-label={cp.cliLabel} className="space-y-2.5">
        {CLI_STEPS.map(({ command, caption }, index) => (
          <li key={command}>
            <p className="mb-1 text-xs font-medium text-foreground">{index + 1}. {cp[caption]}</p>
            <CopyLine value={command} label={cp[caption]} />
          </li>
        ))}
      </ol>
      <p className="mt-1.5 text-xs text-muted-foreground">{cp.emptyStepDeploy}</p>

      <p className="mb-1.5 mt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {cp.mcpLabel}
      </p>
      {endpoint ? (
        <CopyLine value={endpoint} label={cp.mcpLabel} />
      ) : (
        <div className="h-9 animate-pulse rounded-lg bg-muted" />
      )}
      <p className="mt-1.5 text-xs text-muted-foreground">{cp.mcpHint}</p>
      <ol className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {[t.deployments.trustStrip.deploy, t.deployments.trustStrip.review, t.deployments.trustStrip.rollback]
          .map((step, index) => (
            <li key={step} className="inline-flex items-center gap-2">
              {index > 0 && <UiIcon aria-hidden name="arrow-right" className="size-3 rtl:rotate-180" />}
              {step}
            </li>
          ))}
      </ol>

      <Link
        href="/settings?tab=mcp"
        className="mt-4 flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
      >
        <span className="flex items-center gap-2">
          <UiIcon aria-hidden name="mcp" className="size-4 text-muted-foreground" />
          {cp.connectAgent}
        </span>
        <UiIcon aria-hidden name="arrow-right" className="size-3.5 text-muted-foreground rtl:rotate-180" />
      </Link>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Onboarding empty state                                            */
/* ------------------------------------------------------------------ */

export function OnboardingEmptyState() {
  const { t } = useI18n();
  const cp = t.dashboard.controlPlane;

  return (
    <div className="px-5 py-8">
      <div className="mx-auto max-w-xl">
        <div className="flex size-10 items-center justify-center rounded-xl bg-muted">
          <UiIcon name="file-code" className="size-5 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-base font-semibold text-foreground">{cp.emptyTitle}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{cp.emptyDesc}</p>

        <ol className="mt-5 space-y-2">
          {CLI_STEPS.map(({ command, label }, index) => (
            <li key={command} className="flex items-center gap-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-xs font-medium tabular-nums text-muted-foreground">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="mb-1 text-xs text-muted-foreground">{cp[label]}</p>
                <CopyLine value={command} label={cp[label]} />
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-6 flex flex-wrap gap-2">
          <Link
            href="/library"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            <UiIcon name="git-branch" className="size-4" />
            {cp.importGit}
          </Link>
          <Link
            href="/settings?tab=mcp"
            className="inline-flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
          >
            <UiIcon name="mcp" className="size-4 text-muted-foreground" />
            {cp.connectAgent}
          </Link>
        </div>
      </div>
    </div>
  );
}
