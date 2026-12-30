import { useEffect, useId, useState } from "react";
import type { FileCount, FileEntry, FileTarget } from "@repo/contracts";
import { interpolate, useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { SkeletonBlock } from "@/components/ui/Skeleton";
import { filesApi } from "@/lib/api/files";
import { getApiErrorCode } from "@/lib/api/client";
import { formatBytes } from "@/lib/formatBytes";

export function DeleteFileDialog({ target, entry, onClose, onDeleted }: {
  target: FileTarget;
  entry: FileEntry;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t, locale } = useI18n();
  const s = t.projects.files;
  const titleId = useId();
  const folder = entry.kind === "dir";
  const [count, setCount] = useState<FileCount | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const counting = folder && count === undefined;

  useEffect(() => {
    if (!folder) return;
    let current = true;
    void filesApi.statCount(target, entry).then(value => {
      if (current) setCount(value.truncated ? null : value);
    }).catch(() => {
      // diagnostics-ignore: REST reports the error. Confirmation explicitly states that totals are unknown.
      if (current) setCount(null);
    });
    return () => { current = false; };
  }, [target, entry, folder]);

  async function remove() {
    if (pending || counting) return;
    setPending(true);
    try {
      await filesApi.remove(target, entry);
      onDeleted();
    } catch (failure) {
      // diagnostics-ignore: REST reports the error. Keep the dialog open for recovery.
      setError(getApiErrorCode(failure) === "STORAGE_CHANGED" ? s.changed : s.deleteError);
      setPending(false);
    }
  }

  const title = folder && count
    ? interpolate(count.files === 1 ? s.folderOne : s.folderQuestion, { name: entry.name, count: count.files.toLocaleString(locale), size: formatBytes(count.totalBytes) })
    : interpolate(folder ? s.folderUnknown : s.fileQuestion, { name: entry.name });

  return (
    <Modal isOpen width="28rem" maxWidth="100%" showCloseButton={false} closable={!pending} onClose={onClose}>
      <div role="alertdialog" aria-modal="true" aria-labelledby={titleId} className="space-y-4 p-5"
        onKeyDown={event => { if (event.key === "Escape" && !pending) onClose(); }}>
        <h3 id={titleId} className="break-words text-base font-semibold text-foreground">
          {counting ? <><span className="sr-only">{s.counting}</span><SkeletonBlock className="h-5 w-3/4" /></> : title}
        </h3>
        {count === null && <p role="alert" className="text-sm text-warning">{s.countUnknown}</p>}
        <p className="text-sm text-muted-foreground">{s.irreversible}</p>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button autoFocus type="button" size="sm" variant="secondary" disabled={pending} onClick={onClose}>{s.cancel}</Button>
          <Button type="button" size="sm" variant="destructive" disabled={pending || counting || !!error}
            aria-busy={pending} onClick={() => void remove()}>{folder ? s.deleteFolder : s.deleteFile}</Button>
        </div>
      </div>
    </Modal>
  );
}
