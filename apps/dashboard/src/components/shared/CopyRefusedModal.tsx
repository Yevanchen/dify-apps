"use client";

import { useEffect, useId, useRef } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import type { Locale } from "@/i18n";
import ar from "@/i18n/locales/ar/common.json";
import de from "@/i18n/locales/de/common.json";
import en from "@/i18n/locales/en/common.json";
import es from "@/i18n/locales/es/common.json";
import fr from "@/i18n/locales/fr/common.json";
import ja from "@/i18n/locales/ja/common.json";
import pt from "@/i18n/locales/pt/common.json";
import ru from "@/i18n/locales/ru/common.json";
import tr from "@/i18n/locales/tr/common.json";
import zh from "@/i18n/locales/zh/common.json";

// The dashboard registry has no shared "common" namespace yet.
const common = { ar, de, en, es, fr, ja, pt, ru, tr, zh } satisfies Record<Locale, typeof en>;

interface CopyRefusedProps {
  value: string | null;
  onClose: () => void;
}

export function CopyRefusedModal({ value, onClose }: CopyRefusedProps) {
  return (
    <Modal isOpen={value !== null} onClose={onClose} showCloseButton={false} width="100%" maxWidth="32rem">
      {value !== null && <ManualCopy value={value} onClose={onClose} />}
    </Modal>
  );
}

// Mount inside the portal so initial focus and selection run after the field exists.
function ManualCopy({ value, onClose }: { value: string; onClose: () => void }) {
  const { locale } = useI18n();
  const labels = common[locale].copyRefused;
  const { dialog, onKeyDown } = useDialogFocus(onClose);
  const field = useRef<HTMLTextAreaElement>(null);
  const title = useId();
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [value]);

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title}
      aria-describedby={title + "-instructions"}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="space-y-3 rounded-2xl bg-card p-5 outline-none"
    >
      <h2 id={title} className="text-base font-semibold text-foreground">{labels.title}</h2>
      <p id={title + "-instructions"} className="text-sm text-muted-foreground">{labels.instructions}</p>
      <textarea
        ref={field}
        aria-label={labels.text}
        dir="ltr"
        readOnly
        spellCheck={false}
        autoComplete="off"
        value={value}
        rows={Math.min(10, Math.max(3, value.split("\n").length))}
        onFocus={(event) => event.currentTarget.select()}
        className="block w-full rounded-xl bg-muted p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      />
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={onClose}>{labels.close}</Button>
      </div>
    </div>
  );
}
