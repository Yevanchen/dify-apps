"use client";

import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { Icon as UiIcon } from "@repo/ui/icons";

import { useState } from "react";

import { useI18n } from "@/components/i18n-provider";

/** Compatibility exports for legacy callers. Enterprise images have no CLI upgrade. */
export const SELF_UPDATE_COMMAND = "";

export function SelfUpdateCommand() {
  return null;
}

/** A command the operator can copy to their terminal. */
export default function CopyCommand({
  command,
  className = "",
}: {
  command: string;
  className?: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  if (!command) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch (diagnosticFailure) {
      observeCaughtError(diagnosticFailure, "dashboard/components/shared/CopyCommand");
      // Non-HTTPS origin (a plain-IP self-hosted box) has no clipboard API —
      // the command is still there to read and type, so fail silently.
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? t.settings.common.copied : t.settings.common.copy}
      aria-label={`${t.settings.common.copy}: ${command}`}
      className={`group inline-flex items-center gap-2 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1 font-mono text-[12.5px] text-foreground transition-colors hover:bg-muted/70 ${className}`}
    >
      <UiIcon name="terminal" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{command}</span>
      {copied ? (
        <UiIcon name="check" className="size-3.5 shrink-0 text-success" />
      ) : (
        <span className="text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
          {t.settings.common.copy}
        </span>
      )}
    </button>
  );
}
