import type { FilePersistence } from "@repo/contracts";
import { Icon } from "@repo/ui/icons";
import { interpolate, useI18n } from "@/components/i18n-provider";

export function PersistenceBar({ persistence }: { persistence: FilePersistence }) {
  const s = useI18n().t.projects.files;
  return (
    <footer role="status" className={`flex items-center gap-2 border-t border-border/50 px-4 py-3 text-xs ${
      persistence.persistent ? "bg-muted/30 text-muted-foreground" : "bg-warning-bg text-warning"
    }`}>
      <Icon name={persistence.kind === "volume" ? "hard-drive" : persistence.kind === "s3" ? "cloud" : "warning"}
        className="size-4 shrink-0" />
      <span className="break-all" title={persistence.kind === "volume" ? persistence.mountPath : undefined}>
        {persistence.persistent
          ? interpolate(persistence.kind === "volume" ? s.volume : s.bucket, { name: persistence.label })
          : s.ephemeral}
      </span>
    </footer>
  );
}
