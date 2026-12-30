"use client";

import { useCallback, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";

/** Only a confirmed write counts as a copy. Manual selection can't confirm it. */
export function useCopyWithFallback() {
  const [refusedValue, setRefusedValue] = useState<string | null>(null);
  const latest = useRef(0);

  const clearRefused = useCallback(() => {
    latest.current++;
    setRefusedValue(null);
  }, []);

  const copy = useCallback(async (value: string) => {
    const attempt = ++latest.current;
    try {
      await copyText(value);
      if (attempt === latest.current) setRefusedValue(null);
      return true;
    } catch {
      // diagnostics-ignore: Offer manual copy in the dialog. Clipboard contents may be secrets.
      if (attempt === latest.current) setRefusedValue(value);
      return false;
    }
  }, []);

  return {
    copy,
    refusedValue,
    clearRefused,
    copyRefusedProps: { value: refusedValue, onClose: clearRefused },
  };
}
