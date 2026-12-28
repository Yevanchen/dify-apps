"use client";

import { Icon as UiIcon, type IconName } from "@repo/ui/icons";
import { reportCaughtError } from "@repo/core/diagnostics";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useI18n } from "@/components/i18n-provider";
import { getMcpEndpointUrl } from "@/lib/api/urls";

/**
 * Building blocks of the Dify Apps control-plane home. Neutral surfaces from the
 * Dify token bridge; color appears only where it carries status.
 */

const CLI_VALIDATE = "openship config validate";
const CLI_DEPLOY_PREVIEW = "openship deploy --env preview";
const CLI_INIT = "openship config init";

/** Guardrails the platform applies by default, in the order the home lists them. */
export const GUARDRAILS = ["Schema", "Redaction", "HealthGate", "Audit"] as const;

/* ------------------------------------------------------------------ */
/*  Governance summary strip                                          */
/* ------------------------------------------------------------------ */

export interface SummaryMetric {
  label: string;
  value: string;
  hint: string;
  icon: IconName;
  /** Tints the hint when the metric needs an operator. */
  tone?: "warning";
}

export function GovernanceSummary({ metrics, label }: { metrics: SummaryMetric[]; label: string }) {
  return (
    <section
      aria-label={label}
      className="mb-6 grid grid-cols-2 overflow-hidden rounded-2xl border border-border/50 bg-card lg:grid-cols-4"
    >
      {metrics.map((metric, index) => (
        <div
          key={metric.label}
          className={[
            "min-w-0 px-5 py-4",
            index % 2 === 1 ? "border-s border-border/60" : "",
            index >= 2 ? "border-t border-border/60 lg:border-t-0" : "",
            index === 2 ? "lg:border-s" : "",
          ].join(" ")}
        >
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <UiIcon name={metric.icon} className="size-3.5 shrink-0" />
            <span className="truncate">{metric.label}</span>
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-foreground">
            {metric.value}
          </p>
          <p
            className={`mt-0.5 truncate text-xs ${metric.tone === "warning" ? "text-warning" : "text-muted-foreground"}`}
          >
            {metric.hint}
          </p>
        </div>
      ))}
    </section>
  );
}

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
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={value}>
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
      <div className="space-y-1.5">
        <CopyLine value={CLI_VALIDATE} label={cp.cliLabel} />
        <CopyLine value={CLI_DEPLOY_PREVIEW} label={cp.cliLabel} />
      </div>

      <p className="mb-1.5 mt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {cp.mcpLabel}
      </p>
      {endpoint ? (
        <CopyLine value={endpoint} label={cp.mcpLabel} />
      ) : (
        <div className="h-9 animate-pulse rounded-lg bg-muted" />
      )}
      <p className="mt-1.5 text-xs text-muted-foreground">{cp.mcpHint}</p>

      <Link
        href="/settings?tab=mcp"
        className="mt-4 flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
      >
        <span className="flex items-center gap-2">
          <UiIcon name="key" className="size-4 text-muted-foreground" />
          {cp.manageTokens}
        </span>
        <UiIcon name="arrow-right" className="size-3.5 text-muted-foreground rtl:rotate-180" />
      </Link>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Enterprise guardrails                                             */
/* ------------------------------------------------------------------ */

export function GuardrailsCard() {
  const { t } = useI18n();
  const cp = t.dashboard.controlPlane;
  const rows: { key: (typeof GUARDRAILS)[number]; icon: IconName; title: string; desc: string }[] = [
    { key: "Schema", icon: "file-code", title: cp.guardrailSchema, desc: cp.guardrailSchemaDesc },
    { key: "Redaction", icon: "eye-off", title: cp.guardrailRedaction, desc: cp.guardrailRedactionDesc },
    { key: "HealthGate", icon: "shield-check", title: cp.guardrailHealthGate, desc: cp.guardrailHealthGateDesc },
    { key: "Audit", icon: "clipboard-list", title: cp.guardrailAudit, desc: cp.guardrailAuditDesc },
  ];

  return (
    <section className="rounded-2xl border border-border/50 bg-card p-5">
      <div className="flex items-center gap-2">
        <UiIcon name="shield" className="size-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold text-foreground">{cp.guardrailsTitle}</h3>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{cp.guardrailsDesc}</p>

      <ul className="mt-4 space-y-3">
        {rows.map((row) => (
          <li key={row.key} className="flex items-start gap-3">
            <UiIcon name={row.icon} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{row.title}</p>
              <p className="text-xs text-muted-foreground">{row.desc}</p>
            </div>
            <span className="shrink-0 rounded-full bg-success-bg px-2 py-0.5 text-[10px] font-medium text-success">
              {cp.guardrailOn}
            </span>
          </li>
        ))}
      </ul>

      <Link
        href="/audit"
        className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        {cp.viewAudit}
        <UiIcon name="arrow-right" className="size-3.5 rtl:rotate-180" />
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
  const steps = [
    { command: CLI_INIT, label: cp.emptyStepInit },
    { command: CLI_VALIDATE, label: cp.emptyStepValidate },
    { command: CLI_DEPLOY_PREVIEW, label: cp.emptyStepDeploy },
  ];

  return (
    <div className="px-5 py-8">
      <div className="mx-auto max-w-xl">
        <div className="flex size-10 items-center justify-center rounded-xl bg-muted">
          <UiIcon name="file-code" className="size-5 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-base font-semibold text-foreground">{cp.emptyTitle}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{cp.emptyDesc}</p>

        <ol className="mt-5 space-y-2">
          {steps.map((step, index) => (
            <li key={step.command} className="flex items-center gap-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-xs font-medium tabular-nums text-muted-foreground">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="mb-1 text-xs text-muted-foreground">{step.label}</p>
                <CopyLine value={step.command} label={step.label} />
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
