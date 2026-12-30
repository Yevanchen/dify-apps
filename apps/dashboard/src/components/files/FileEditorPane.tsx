import { useEffect, useMemo, useState } from "react";
import { FILE_EDITOR_BYTES, type FileRead, type FileTarget } from "@repo/contracts";
import { Icon } from "@repo/ui/icons";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { getApiErrorCode } from "@/lib/api/client";
import { filesApi } from "@/lib/api/files";

export function FileEditorPane({ target, file, onChange, onDirty, onDownload, disabled }: {
  target: FileTarget;
  file: FileRead;
  onChange: (file: FileRead) => void;
  onDirty: (dirty: boolean) => void;
  onDownload: (path: string) => void;
  disabled: boolean;
}) {
  const s = useI18n().t.projects.files;
  const original = useMemo(() => file.content.replace(/\r\n?/g, "\n"), [file.content]);
  const [draft, setDraft] = useState(original);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const dirty = draft !== original;
  const downloadable = file.tooLarge || file.truncated || file.binary;
  const lineCount = useMemo(() => {
    let count = 1;
    for (let at = draft.indexOf("\n"); at !== -1; at = draft.indexOf("\n", at + 1)) count++;
    return count;
  }, [draft]);
  const first = Math.floor(scrollTop / 20);

  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty]);

  function replace(next: FileRead) {
    onChange(next);
    setDraft(next.content.replace(/\r\n?/g, "\n"));
    setConflict(false);
    onDirty(false);
  }

  async function save(reload = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (reload) {
        replace(await filesApi.read(target, file.path));
        return;
      }
      const content = file.content.includes("\r\n") ? draft.replace(/\n/g, "\r\n") : draft;
      if (new Blob([content]).size > FILE_EDITOR_BYTES) {
        setError(s.editLimit);
        return;
      }
      const saved = await filesApi.write(target, file.path, {
        content, expectedEtag: file.etag, expectedMtime: file.mtime ?? undefined,
      });
      replace({ ...file, ...saved, content, mtime: null, etag: saved.etag });
    } catch (failure) {
      // diagnostics-ignore: REST reports the error. Preserve the draft until a successful save or explicit reload.
      const code = getApiErrorCode(failure);
      if (code === "FILE_CONFLICT") setConflict(true);
      else setError(code === "CONTAINER_STOPPED" ? s.stopped : code === "STORAGE_CHANGED" ? s.changed
        : code === "STORAGE_UNREACHABLE" ? s.unreachable : s.problem);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2">
        <bdi className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>{file.path.split("/").pop()}</bdi>
        {dirty && <span className="text-xs font-medium text-warning">{s.dirty}</span>}
        {dirty && <Button type="button" variant="ghost" size="sm" disabled={busy}
          onClick={() => { setDraft(original); setError(""); onDirty(false); }}>{s.discard}</Button>}
        {!downloadable && (
          <Button type="button" size="sm" disabled={!dirty || busy || conflict || disabled} aria-busy={busy}
            onClick={() => void save()}><Icon name="save" />{s.save}</Button>
        )}
      </div>
      {conflict && (
        <div role="alert" className="flex flex-wrap items-center gap-2 bg-warning-bg px-3 py-2 text-xs text-warning">
          <span className="flex-1">{s.conflict}</span>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void save(true)}>{s.reload}</Button>
        </div>
      )}
      {error && <p role="alert" className="px-3 py-2 text-sm text-danger">{error}</p>}
      {downloadable ? (
        <div className="flex min-h-52 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
          <Icon name="file" className="size-7" />
          <p>{file.binary ? s.binary : s.large}</p>
          <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={() => onDownload(file.path)}>
            <Icon name="download" />{s.download}
          </Button>
        </div>
      ) : (
        <div dir="ltr" className="flex h-80 min-w-0 font-mono text-[13px] leading-5">
          {/* Only paint visible numbers. A 2 MiB text file can contain millions of short lines. */}
          <div aria-hidden="true" className="shrink-0 select-none overflow-hidden border-e border-border/40 bg-muted/25 px-2 pt-3 text-end tabular-nums text-muted-foreground"
            style={{ width: `${Math.max(5, String(lineCount).length + 3)}ch` }}>
            <div className="whitespace-pre" style={{ transform: `translateY(-${scrollTop % 20}px)` }}>
              {Array.from({ length: Math.min(20, Math.max(0, lineCount - first)) }, (_, i) => i + first + 1).join("\n")}
            </div>
          </div>
          <textarea spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" aria-label={file.path}
            className="min-w-0 flex-1 resize-none bg-transparent p-3 font-mono leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
            readOnly={busy || disabled} value={draft} onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
            onChange={event => { setDraft(event.target.value); onDirty(event.target.value !== original); }} />
        </div>
      )}
    </div>
  );
}
