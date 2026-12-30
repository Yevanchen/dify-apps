"use client";

import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { Icon } from "@repo/ui/icons";
import ProjectCard from "./projects/components/ProjectCard";
import ProjectGridCard from "./projects/components/ProjectGridCard";
import { ViewToggle, type ProjectView } from "./projects/components/ViewToggle";
import {
  DEFAULT_PROJECT_COLLECTION_FILTERS,
  ProjectFilters,
  projectMatchesCollectionFilters,
  type ProjectCollectionFilters,
} from "./projects/components/ProjectFilters";
import { CliMcpQuickConnect, OnboardingEmptyState } from "@/components/overview/ControlPlaneCards";
import UpdatesBlock from "@/components/overview/UpdatesBlock";
import { useAttentionFeed } from "@/hooks/useAttentionFeed";
import { FeatureIllustration } from "@repo/ui/illustrations";
import { useDashboardHome } from "@/hooks/useDashboardHome";
import { updatesApi } from "@/lib/api/updates";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { PageContainer } from "@/components/ui/PageContainer";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { projectStatusBucket } from "@/utils/project-status";

export default function DashboardHomeClient({ initialData }: { initialData?: unknown }) {
  const { t } = useI18n();
  const { projects, loading, removeProject } = useDashboardHome(initialData);
  const attention = useAttentionFeed();
  const copy = t.dashboard.pages.projects;
  const countCopy = t.projects.list;
  const searchLabel = copy.searchPlaceholder;
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [filtersState, setFiltersState] = useState<ProjectCollectionFilters>(
    DEFAULT_PROJECT_COLLECTION_FILTERS,
  );
  const [view, setView] = useState<ProjectView>("grid");
  const [updatesBehind, setUpdatesBehind] = useState<Set<string>>(new Set());
  const viewKey = "openship-projects-view";

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== "/" || event.defaultPrevented || event.isComposing ||
          event.metaKey || event.ctrlKey || event.altKey || !searchInput.current) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if ((target instanceof HTMLElement && target.isContentEditable) ||
          target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      event.preventDefault();
      searchInput.current.focus();
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  // Read after hydration so the server and initial client render agree.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(viewKey);
      if (saved === "grid" || saved === "list") setView(saved);
    } catch (diagnosticFailure) {
      observeCaughtError(diagnosticFailure, "dashboard/app/(dashboard)/DashboardHomeClient");
    }
  }, [viewKey]);
  const changeView = (next: ProjectView) => {
    setView(next);
    try {
      localStorage.setItem(viewKey, next);
    } catch (diagnosticFailure) {
      observeCaughtError(diagnosticFailure, "dashboard/app/(dashboard)/DashboardHomeClient");
    }
  };

  useEffect(() => {
    let cancelled = false;
    updatesApi.list(true)
      .then(response => {
        if (!cancelled) setUpdatesBehind(new Set(response.data.filter(update => update.behind || update.latestInProgress).map(update => update.projectId)));
      })
      .catch((diagnosticFailure) => {
        observeCaughtError(diagnosticFailure, "dashboard/app/(dashboard)/DashboardHomeClient");
      });
    return () => { cancelled = true; };
  }, []);

  const broken = attention.broken ?? [];
  const priority = new Set<string>();
  const incidents = new Set<string>();
  for (const { target, source } of broken) {
    if (target.scope === "project") priority.add(target.id);
    if (target.scope === "project" && source === "incident") incidents.add(target.id);
    if (target.scope === "domain") {
      const owner = target.href.match(/^\/projects\/([^/]+)\//)?.[1];
      if (owner) priority.add(owner);
    }
  }
  let allRunning = projects.length > 0;
  for (const project of projects) {
    const bucket = projectStatusBucket(project);
    if (bucket !== "live") allRunning = false;
    if (bucket === "failed" || bucket === "attention") priority.add(project.id);
  }
  const status = t.issues.homeStatus;
  const count = interpolate(projects.length === 1 ? countCopy.countOne : countCopy.countOther, { count: projects.length });
  const incomplete = attention.error || attention.counts?.partial;
  const checked = !loading && attention.loaded && !incomplete;
  const needsAttention = broken.length || priority.size;
  const verdict = !attention.loaded ? status.checking
    : incomplete ? status.incomplete
    : needsAttention ? interpolate(needsAttention === 1 ? status.needOne : status.needMany, { count: needsAttention })
    : allRunning ? status.allRunning
    : null;
  const query = search.trim().toLowerCase();
  // A newer incident can arrive after the inventory's deployment status.
  const filtered = projects.map(project =>
    incidents.has(project.id) ? { ...project, runtimeUnhealthy: true } : project,
  ).filter(project =>
    projectMatchesCollectionFilters(project, filtersState) &&
    [project.name, project.slug, project.framework, project.gitRepo, project.owner?.name].some(
      value => value?.toLowerCase().includes(query),
    ),
  ).sort((a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)));

  return (
    <PageContainer outerClassName="pb-20" className="@container/project-collection">
      <header className="mb-6 flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-foreground">{copy.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground" role="status">
            {loading ? status.checking : [count, verdict].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Button asChild className="flex-1 sm:flex-none">
            <Link href="/library"><Icon name="plus" className="size-4" />{copy.createButton}</Link>
          </Button>
        </div>
      </header>

      {attention.showBroken && <div className="mb-6"><UpdatesBlock feed={attention} /></div>}
      {!loading && projects.length === 0 ? (
        <section className="rounded-2xl bg-card">
          <OnboardingEmptyState />
        </section>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 @min-[60rem]/project-collection:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="relative min-w-0 flex-1">
                <Icon name="search" className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input ref={searchInput} variant="filled" type="search" placeholder={searchLabel} aria-label={searchLabel} aria-keyshortcuts="/" value={search} onChange={event => setSearch(event.target.value)} className="h-10 bg-muted/60 ps-10 pe-4" />
              </div>
              <ViewToggle value={view} onChange={changeView} />
            </div>

            <div className="min-w-0">
              {loading ? (
                <ProjectsSkeleton view={view} />
              ) : filtered.length > 0 ? (
                view === "grid" ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
                    {filtered.map(project => <ProjectGridCard key={project.id} project={project} healthKnown={checked && !priority.has(project.id)} updateAvailable={updatesBehind.has(project.id)} />)}
                  </div>
                ) : (
                  <div className="divide-y divide-border/50 rounded-2xl bg-card">
                    {filtered.map(project => <ProjectCard key={project.id} project={project} healthKnown={checked && !priority.has(project.id)} updateAvailable={updatesBehind.has(project.id)} onChanged={() => removeProject(project.id)} />)}
                  </div>
                )
              ) : (
                <div className="flex min-h-80 flex-col items-center justify-center px-6 py-12 text-center">
                  <FeatureIllustration
                    name="app-catalog"
                    className="illustration-color mx-auto mb-6 h-auto w-20"
                  />
                  {query ? (
                    <p className="max-w-sm text-sm text-muted-foreground">{interpolate(copy.noResultsFound, { query: search })}</p>
                  ) : (
                    <>
                      <h2 className="mb-2 text-xl font-medium text-foreground">{t.projects.list.noMatchingProjects}</h2>
                      <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{t.projects.list.noMatchingDesc}</p>
                      <Button
                        variant="secondary"
                        className="mt-4"
                        onClick={() => setFiltersState(DEFAULT_PROJECT_COLLECTION_FILTERS)}
                      >
                        {t.projects.list.clearFilters}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <aside className="min-w-0 space-y-4">
            {loading ? <ProjectSidebarSkeleton /> : projects.length > 0 && (
              <ProjectFilters projects={projects} active={filtersState} onChange={setFiltersState} />
            )}
            <CliMcpQuickConnect />
            {!attention.showBroken && <UpdatesBlock feed={attention} />}
          </aside>
        </div>
      )}
    </PageContainer>
  );
}

/** Keep loading in the same collection shell and selected view as the real cards. */
function ProjectsSkeleton({ view }: { view: ProjectView }) {
  if (view === "list") {
    return (
      <div className="@container/project-row divide-y divide-border/50 rounded-2xl bg-card" aria-busy="true">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3.5 motion-safe:animate-pulse @xl/project-row:flex @xl/project-row:gap-4 @xl/project-row:px-5">
            <div className="size-10 shrink-0 rounded-xl bg-muted" />
            <div className="col-span-2 min-w-0 space-y-2 @xl/project-row:w-44 @3xl/project-row:w-56">
              <div className="h-4 w-32 max-w-full rounded bg-muted" />
              <div className="h-3 w-48 max-w-full rounded bg-muted" />
            </div>
            <div className="col-span-2 flex flex-1 items-center gap-2">
              <div className="size-5 rounded-md bg-muted" />
              <div className="h-3 w-20 rounded bg-muted" />
            </div>
            <div className="h-4 w-12 rounded bg-muted" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3" aria-busy="true">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="@container/tile min-w-0 rounded-2xl bg-card pt-4 motion-safe:animate-pulse" aria-hidden="true">
          <div className="mx-4 flex h-11 items-center gap-2 @min-[22rem]/tile:gap-3">
            <div className="size-8 shrink-0 rounded-xl bg-muted @min-[22rem]/tile:size-10" />
            <div className="min-w-0 flex-1">
              <div className="h-4 w-24 max-w-full rounded bg-muted" />
              <div className="mt-1.5 h-3 w-32 max-w-full rounded bg-muted" />
            </div>
            <div className="h-4 w-12 rounded-lg bg-muted" />
            <div className="h-2 w-5 rounded bg-muted" />
          </div>
          <div className="mx-4 flex h-12 items-center gap-2 @min-[18rem]/tile:gap-5">
            <div className="h-3 w-16 rounded bg-muted" />
            <div className="h-3 w-24 rounded bg-muted" />
            <div className="h-3 w-8 rounded bg-muted" />
          </div>
          <div className="mx-4 flex items-center gap-1.5 border-t border-border/50 py-2.5">
            <div className="size-5 rounded-md bg-muted" />
            <div className="h-3 w-20 rounded bg-muted" />
            <div className="ms-auto h-3 w-12 rounded bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ProjectSidebarSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="rounded-2xl bg-card motion-safe:animate-pulse" aria-hidden="true">
        <div className="space-y-2 border-b border-border/50 px-5 py-4">
          <div className="h-5 w-24 rounded bg-muted" />
          <div className="h-3 w-40 rounded bg-muted" />
        </div>
        <div className="p-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex items-center gap-2.5 px-3 py-2">
              <div className="size-4 rounded bg-muted" />
              <div className="h-5 w-28 rounded bg-muted" />
              <div className="ms-auto h-3 w-5 rounded bg-muted" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
