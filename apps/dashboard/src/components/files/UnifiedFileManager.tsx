"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { FILE_UPLOAD_BYTES, type FileEntry, type FileListing, type FileRead, type FileTarget } from "@repo/contracts";
import { Icon } from "@repo/ui/icons";
import { useI18n } from "@/components/i18n-provider";
import { ConnectionNotice } from "@/components/shared/ConnectionNotice";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/Skeleton";
import { ApiError, getApiErrorCode } from "@/lib/api/client";
import { filesApi } from "@/lib/api/files";
import { DeleteFileDialog } from "./DeleteFileDialog";
import { FileEditorPane } from "./FileEditorPane";
import { FileTreePane } from "./FileTreePane";
import { PersistenceBar } from "./PersistenceBar";

type Props = FileTarget & { onDirtyChange?: (dirty: boolean) => void };

export function UnifiedFileManager({ onDirtyChange, ...target }: Props) {
  // A target change must discard all previous listings, requests and selections.
  const key = [target.adapter, target.projectId, target.adapter === "bucket" ? target.boundAt : target.serviceId];
  return <FileBrowser key={JSON.stringify(key)} initialTarget={target} onDirtyChange={onDirtyChange} />;
}

function FileBrowser({ initialTarget, onDirtyChange }: { initialTarget: FileTarget; onDirtyChange?: Props["onDirtyChange"] }) {
  const [target] = useState(initialTarget);
  const s = useI18n().t.projects.files;
  const [path, setPath] = useState("/");
  const [revision, setRevision] = useState(0);
  const [listing, setListing] = useState<FileListing>();
  const [file, setFile] = useState<FileRead>();
  const [deleting, setDeleting] = useState<FileEntry>();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const disabled = working || dirty || loading || !!deleting;
  const crumbs = path.split("/").filter(Boolean);
  const refresh = () => setRevision(value => value + 1);

  function describe(failure: unknown) {
    switch (getApiErrorCode(failure)) {
      case "CONTAINER_STOPPED": return s.stopped;
      case "STORAGE_UNREACHABLE": return s.unreachable;
      case "STORAGE_CHANGED": return s.changed;
      case "FILE_CONFLICT": return s.exists;
      case "FILE_TOO_LARGE": return s.limit;
      case "FILE_PROTECTED":
      case "FILE_ACCESS_DENIED": return s.protected;
      default: return failure instanceof ApiError && failure.status === 403 ? s.protected : s.problem;
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setProblem(undefined);
    void filesApi.list(target, path, controller.signal).then(result => {
      if (!controller.signal.aborted) setListing(result);
    }).catch(failure => {
      // diagnostics-ignore: REST reports the error. Never show a stale list as a successful refresh.
      if (controller.signal.aborted) return;
      setProblem(describe(failure));
      setListing(undefined);
      setFile(undefined);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [target, path, revision]);

  function navigate(next: string) {
    setFile(undefined);
    setActionError(undefined);
    if (next === path) refresh();
    else {
      setListing(undefined);
      setPath(next);
    }
  }
  async function operate(work: () => Promise<void>) {
    setActionError(undefined);
    setWorking(true);
    try {
      await work();
    } catch (failure) {
      // diagnostics-ignore: keep the current selection and show a localized recovery message.
      setActionError(describe(failure));
    } finally {
      setWorking(false);
      setProgress(undefined);
    }
  }
  function open(entry: FileEntry) {
    if (entry.kind === "dir") navigate(entry.path);
    else void operate(async () => setFile(await filesApi.read(target, entry.path)));
  }
  const download = (name: string) => void operate(() => filesApi.download(target, name));
  function upload(input: File) {
    if (input.size > FILE_UPLOAD_BYTES) return setActionError(s.limit);
    setProgress(0);
    void operate(async () => {
      const destination = (path === "/" ? "" : path) + "/" + input.name;
      await filesApi.upload(target, destination, input, setProgress);
      refresh();
    });
  }

  return (
    <section aria-label={s.tab} className="@container min-w-0 overflow-hidden rounded-2xl border border-border/50 bg-card text-foreground">
      <header className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2">
        <nav aria-label={s.tab} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm">
          <Button type="button" variant="ghost" size="sm" disabled={disabled} title={s.root} onClick={() => navigate("/")}>
            <Icon name={target.adapter === "bucket" ? "cloud" : "hard-drive"} />{s.root}
          </Button>
          {crumbs.map((name, index) => (
            <Fragment key={index}>
              <Icon name="chevron-right" className="size-3 shrink-0 text-muted-foreground rtl:rotate-180" />
              <Button type="button" variant="ghost" size="sm" disabled={disabled}
                onClick={() => navigate("/" + crumbs.slice(0, index + 1).join("/"))}>
                <bdi>{name}</bdi>
              </Button>
            </Fragment>
          ))}
        </nav>
        <Button type="button" size="icon" variant="ghost" title={s.refresh} aria-label={s.refresh}
          disabled={disabled} onClick={() => navigate(path)}>
          <Icon name="refresh" className={loading ? "motion-safe:animate-spin" : ""} />
        </Button>
        <input hidden type="file" ref={picker} aria-label={s.upload} disabled={disabled || !listing}
          onChange={event => {
            const input = event.target.files?.[0];
            event.target.value = "";
            if (input) upload(input);
          }} />
        <Button type="button" size="sm" disabled={disabled || !listing} onClick={() => picker.current?.click()}>
          <Icon name="upload" />{s.upload}
        </Button>
      </header>
      {progress !== undefined && (
        <div className="flex items-center gap-3 px-4 py-2 text-xs tabular-nums">
          <progress max={100} value={progress} aria-label={s.upload} className="h-1.5 flex-1 accent-primary" />{progress}%
        </div>
      )}
      {actionError && <p role="alert" className="bg-warning-bg px-4 py-3 text-sm text-warning">{actionError}</p>}
      {problem ? (
        <ConnectionNotice role="alert" title={s.tab} message={problem} onRetry={refresh} retryLabel={s.retry} />
      ) : !listing ? <SkeletonList label={s.tab} count={5} className="px-4" /> : (
        <>
          <div className="grid min-w-0 divide-y divide-border/50 @2xl:grid-cols-[minmax(17rem,2fr)_minmax(0,3fr)] @2xl:divide-x @2xl:divide-y-0"
            aria-busy={loading || working}>
            <FileTreePane listing={listing} loading={loading} selected={file?.path} disabled={disabled} onOpen={open}
              onDelete={setDeleting} onDownload={download} />
            {file ? (
              <FileEditorPane key={JSON.stringify([file.path, file.etag, file.mtime])} target={target} file={file} onDownload={download}
                disabled={working || loading || !!deleting} onDirty={value => { setDirty(value); onDirtyChange?.(value); }}
                onChange={updated => {
                  setFile(updated);
                  setListing({ ...listing, entries: listing.entries.map(entry => entry.kind === "file" && entry.path === updated.path
                    ? { ...entry, size: updated.size, mtime: updated.mtime, etag: updated.etag } : entry) });
                }} />
            ) : !listing.entries.length ? null : working ? <SkeletonList label={s.tab} className="px-4" /> : (
              <div className="hidden min-h-72 flex-col items-center justify-center gap-3 px-4 text-center text-sm text-muted-foreground @2xl:flex">
                <Icon name="file-text" className="size-7" />{s.select}
              </div>
            )}
          </div>
          <PersistenceBar persistence={file?.persistence ?? listing.persistence} />
        </>
      )}
      {deleting && (
        <DeleteFileDialog target={target} entry={deleting} onClose={() => setDeleting(undefined)}
          onDeleted={() => {
            if (deleting.kind === "file" && deleting.path === file?.path) setFile(undefined);
            setDeleting(undefined);
            setActionError(undefined);
            refresh();
          }} />
      )}
    </section>
  );
}
