import Link from "next/link";
import { isProviderProjectKind } from "@repo/core";
import { useI18n } from "@/components/i18n-provider";
import type { Project } from "@/constants/mock";

export function ConfigDiffLink({ project }: { project: Project }) {
  const { t } = useI18n();
  // Imported infrastructure without deployments has no release tab.
  if (project.providerImport && !isProviderProjectKind(project.providerImport.kind)) return null;
  return (
    <Link
      href={`/projects/${encodeURIComponent(project.id)}/deployments?tab=config`}
      aria-label={`${project.name} · ${t.dashboard.controlPlane.configLink}`}
      title={t.dashboard.controlPlane.configLink}
      className="relative z-10 inline-flex min-h-7 shrink-0 items-center rounded-md px-1 font-mono text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      openship.json
    </Link>
  );
}
