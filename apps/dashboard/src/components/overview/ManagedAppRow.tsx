"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import Link from "next/link";
import { type Project } from "@/constants/mock";
import { ProjectIcon } from "@/components/shared/ProjectIcon";
import { ProjectStatusBadge } from "@/components/shared/ProjectStatusBadge";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { projectCardHref, projectDisplayDomain } from "@/utils/project-status";

/**
 * One governed app on the control-plane home: identity, live route, topology
 * size and status, with deep links to its release config diff and its
 * deployment history. The row itself is a stretched link to the project.
 */
export default function ManagedAppRow({ project }: { project: Project }) {
  const { t } = useI18n();
  const cp = t.dashboard.controlPlane;
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const domain = projectDisplayDomain(project)?.replace(/^https?:\/\//, "") ?? null;
  const services = Number(project.serviceCount ?? 0);
  const source = project.gitOwner && project.gitRepo ? `${project.gitOwner}/${project.gitRepo}` : null;

  return (
    <div className="group relative flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-muted/40">
      <Link href={projectCardHref(project)} aria-label={project.name} className="absolute inset-0 z-0" />

      <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
        <ProjectIcon project={project} appTemplateId={project.appTemplateId} className="size-5" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate text-sm font-medium text-foreground" title={project.name}>
            {project.name}
          </p>
          {project.activeVersion != null && (
            <span
              className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              title={interpolate(t.projects.card.liveVersion, { version: String(project.activeVersion) })}
            >
              v{project.activeVersion}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
          {domain ? (
            <a
              href={`https://${domain}`}
              target="_blank"
              rel="noopener noreferrer"
              className="relative z-10 inline-flex min-w-0 items-center gap-1 font-mono transition-colors hover:text-foreground"
            >
              <UiIcon name="globe" className="size-3.5 shrink-0" />
              <span className="truncate">{domain}</span>
            </a>
          ) : (
            <span className="inline-flex min-w-0 items-center gap-1">
              <UiIcon name="globe" className="size-3.5 shrink-0" />
              <span className="truncate">{cp.noDomain}</span>
            </span>
          )}
          {services > 1 && (
            <span className="hidden shrink-0 items-center gap-1 sm:inline-flex">
              <UiIcon name="topology" className="size-3.5" />
              {interpolate(cp.servicesCount, { count: String(services) })}
            </span>
          )}
          {source && (
            <span className="hidden min-w-0 items-center gap-1 md:inline-flex" title={source}>
              <UiIcon name="git-branch" className="size-3.5 shrink-0" />
              <span className="truncate">{source}</span>
            </span>
          )}
        </div>
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-1.5">
        <Link
          href={`${base}/deployments?tab=config`}
          title={cp.configLink}
          aria-label={cp.configLink}
          className="hidden items-center gap-1 rounded-md border border-border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:inline-flex"
        >
          <UiIcon name="file-code" className="size-3.5" />
          openship.json
        </Link>
        <Link
          href={`${base}/deployments`}
          title={cp.deploymentsLink}
          aria-label={cp.deploymentsLink}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <UiIcon name="rocket" className="size-4" />
        </Link>
        <ProjectStatusBadge project={project} className="rounded-full px-2 py-0.5 text-[10px] font-medium" />
      </div>
    </div>
  );
}
