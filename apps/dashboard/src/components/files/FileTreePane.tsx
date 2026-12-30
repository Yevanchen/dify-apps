import { useMemo } from "react";
import type { FileEntry, FileListing } from "@repo/contracts";
import { Icon } from "@repo/ui/icons";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/formatBytes";

export function FileTreePane({ listing, selected, disabled, onOpen, onDelete, onDownload }: {
  listing: FileListing;
  selected?: string;
  disabled: boolean;
  onOpen: (entry: FileEntry) => void;
  onDelete: (entry: FileEntry) => void;
  onDownload: (path: string) => void;
}) {
  const { t, locale } = useI18n();
  const s = t.projects.files;
  const entries = useMemo(() => {
    const byName = new Intl.Collator(locale, { numeric: true });
    return [...listing.entries].sort((a, b) =>
      Number(b.kind === "dir") - Number(a.kind === "dir") || byName.compare(a.name, b.name));
  }, [listing.entries, locale]);
  return (
    <div className="max-h-64 min-w-0 overflow-y-auto @2xl:max-h-[28rem]">
      {entries.length === 0 && (
        <div className="flex min-h-44 flex-col items-center justify-center gap-3 p-4 text-sm text-muted-foreground">
          <Icon name="folder-open" className="size-7" />
          {s.empty}
        </div>
      )}
      <ul className="divide-y divide-border/40">
        {entries.map(entry => {
          const folder = entry.kind === "dir";
          const link = entry.kind === "symlink";
          const active = entry.kind === "file" && entry.path === selected;
          const remove = folder ? s.deleteFolder : s.deleteFile;
          return (
            <li key={entry.kind + entry.path} className={`flex items-center gap-1 px-2 py-1 ${
              active ? "bg-primary/10" : "hover:bg-muted/40"
            }`}>
              <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-start text-[13px] disabled:opacity-60"
                disabled={disabled || link} onClick={() => onOpen(entry)} aria-current={active || undefined}
                title={link ? s.link : entry.name}>
                <Icon name={folder ? "folder" : link ? "link" : "file-text"} className={`size-4 shrink-0 ${
                  folder ? "text-primary" : "text-muted-foreground"
                }`} />
                <bdi className="truncate">{entry.name}</bdi>
                {entry.kind === "file" && <span className="ms-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">{formatBytes(entry.size)}</span>}
                {link && <span className="sr-only">{s.link}</span>}
              </button>
              {entry.kind === "file" && (
                <Button type="button" size="icon" variant="ghost" className="size-8" disabled={disabled}
                  title={s.download} aria-label={`${s.download} ${entry.name}`} onClick={() => onDownload(entry.path)}>
                  <Icon name="download" />
                </Button>
              )}
              {!link && (
                <Button type="button" size="icon" variant="ghost" className="size-8 hover:bg-danger-bg hover:text-danger"
                  disabled={disabled} title={remove} aria-label={`${remove} ${entry.name}`} onClick={() => onDelete(entry)}>
                  <Icon name="trash" />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {listing.truncated && <p role="status" className="p-3 text-xs text-warning">{s.partial}</p>}
    </div>
  );
}
