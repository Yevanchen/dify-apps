"use client";

import type { DeployTarget } from "@repo/core";
import { Icon as UiIcon } from "@repo/ui/icons";

import { type ReactNode } from "react";
import type { Project } from "@/constants/mock";
import { useI18n } from "@/components/i18n-provider";
import type { Dictionary } from "@/i18n";
import {
  PROJECT_ENVIRONMENT_KINDS,
  PROJECT_STATUS_BUCKETS,
  projectEnvironmentType,
  projectStatusBucket,
  type ProjectEnvironmentKind,
  type ProjectStatusBucket,
} from "@/utils/project-status";
import { getHostingLabel } from "./project-hosting";

export type ProjectFilter =
  | { kind: "all" }
  | { kind: Exclude<DeployTarget, "server"> }
  | { kind: "server"; name: string };

export type ProjectStatusFilter = "all" | ProjectStatusBucket;
export type ProjectEnvironmentFilter = "all" | ProjectEnvironmentKind;

export interface ProjectCollectionFilters {
  status: ProjectStatusFilter;
  environment: ProjectEnvironmentFilter;
  target: ProjectFilter;
}

export const DEFAULT_PROJECT_COLLECTION_FILTERS: ProjectCollectionFilters = {
  status: "all",
  environment: "all",
  target: { kind: "all" },
};

/** Stable string key for a target filter (used for active-state comparison + React keys). */
export function projectFilterKey(filter: ProjectFilter): string {
  return filter.kind === "server" ? `server:${filter.name}` : filter.kind;
}

export function projectMatchesFilter(project: Project, filter: ProjectFilter): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "server") return project.deployTarget === "server" && (project.serverName || "") === filter.name;
  return project.deployTarget === filter.kind;
}

export function projectMatchesStatus(project: Project, status: ProjectStatusFilter): boolean {
  return status === "all" || projectStatusBucket(project) === status;
}

export function projectMatchesEnvironment(project: Project, environment: ProjectEnvironmentFilter): boolean {
  return environment === "all" || projectEnvironmentType(project) === environment;
}

export function hasActiveCollectionFilters(filters: ProjectCollectionFilters): boolean {
  return filters.status !== "all" || filters.environment !== "all" || filters.target.kind !== "all";
}

export function projectMatchesCollectionFilters(
  project: Project,
  filters: ProjectCollectionFilters,
): boolean {
  return (
    projectMatchesStatus(project, filters.status) &&
    projectMatchesEnvironment(project, filters.environment) &&
    projectMatchesFilter(project, filters.target)
  );
}

export interface ProjectFilterOption {
  key: string;
  filter: ProjectFilter;
  label: string;
  icon: ReactNode;
  count: number;
}

export interface ProjectStatusOption {
  value: ProjectStatusFilter;
  label: string;
  count: number;
}

export interface ProjectEnvironmentOption {
  value: ProjectEnvironmentFilter;
  label: string;
  count: number;
}

const TARGET_ORDER: ProjectFilter["kind"][] = [
  "all",
  "cloud",
  "aws",
  "cloudflare",
  "cluster",
  "server",
  "local",
];

const STATUS_DOT_CLASS: Record<ProjectStatusBucket, string> = {
  live: "size-2 shrink-0 rounded-full bg-success-solid",
  attention: "size-2 shrink-0 rounded-full bg-warning-solid",
  in_progress: "size-2 shrink-0 rounded-full bg-info-solid",
  failed: "size-2 shrink-0 rounded-full bg-danger-solid",
  inactive: "size-2 shrink-0 rounded-full bg-muted-foreground/50",
  draft: "size-2 shrink-0 rounded-full border-2 border-muted-foreground/60",
};

/** Group the loaded projects by destination, keeping individual server names. */
export function buildProjectFilterOptions(projects: Project[], t: Dictionary): ProjectFilterOption[] {
  const targetOptions = buildProjectTargetFilterOptions(projects, projects, t);
  return [
    {
      key: "all",
      filter: { kind: "all" },
      label: t.projects.filters.allProjects,
      icon: <UiIcon name="grid" className="size-4" />,
      count: projects.length,
    },
    ...targetOptions,
  ];
}

/** Build deploy target options present in `allProjects` with counts from `scopedProjects`. */
export function buildProjectTargetFilterOptions(
  allProjects: Project[],
  scopedProjects: Project[],
  t: Dictionary,
): ProjectFilterOption[] {
  const groups = new Map<string, ProjectFilterOption>();
  for (const project of allProjects) {
    const kind = TARGET_ORDER.find(target => target === project.deployTarget);
    if (!kind || kind === "all") continue;
    const filter: ProjectFilter = kind === "server" ? { kind, name: project.serverName || "" } : { kind };
    const key = projectFilterKey(filter);
    if (groups.has(key)) continue;
    const hosting = getHostingLabel(project, t);
    if (hosting) groups.set(key, { key, filter, ...hosting, count: 0 });
  }
  for (const project of scopedProjects) {
    const kind = TARGET_ORDER.find(target => target === project.deployTarget);
    if (!kind || kind === "all") continue;
    const filter: ProjectFilter = kind === "server" ? { kind, name: project.serverName || "" } : { kind };
    const group = groups.get(projectFilterKey(filter));
    if (group) group.count++;
  }
  return Array.from(groups.values()).sort(
    (a, b) => TARGET_ORDER.indexOf(a.filter.kind) - TARGET_ORDER.indexOf(b.filter.kind),
  );
}

/** Build status bucket options visible for `allProjects` with faceted counts from `scopedProjects`. */
export function buildProjectStatusOptions(
  allProjects: Project[],
  scopedProjects: Project[],
  activeStatus: ProjectStatusFilter,
  t: Dictionary,
): ProjectStatusOption[] {
  const allCounts = new Map<ProjectStatusBucket, number>();
  const scopedCounts = new Map<ProjectStatusBucket, number>();
  for (const project of allProjects) {
    const bucket = projectStatusBucket(project);
    allCounts.set(bucket, (allCounts.get(bucket) ?? 0) + 1);
  }
  for (const project of scopedProjects) {
    const bucket = projectStatusBucket(project);
    scopedCounts.set(bucket, (scopedCounts.get(bucket) ?? 0) + 1);
  }
  const buckets = PROJECT_STATUS_BUCKETS.filter(
    bucket =>
      (allCounts.get(bucket) ?? 0) > 0 ||
      (scopedCounts.get(bucket) ?? 0) > 0 ||
      bucket === activeStatus,
  );
  return [
    {
      value: "all",
      label: t.projects.filters.allProjects,
      count: scopedProjects.length,
    },
    ...buckets.map(bucket => ({
      value: bucket,
      label: t.projects.filters.statusBuckets[bucket],
      count: scopedCounts.get(bucket) ?? 0,
    })),
  ];
}

/** Build environment options present in `allProjects` with faceted counts from `scopedProjects`. */
export function buildProjectEnvironmentOptions(
  allProjects: Project[],
  scopedProjects: Project[],
  activeEnvironment: ProjectEnvironmentFilter,
  t: Dictionary,
): ProjectEnvironmentOption[] {
  const allCounts = new Map<ProjectEnvironmentKind, number>();
  const scopedCounts = new Map<ProjectEnvironmentKind, number>();
  for (const project of allProjects) {
    const env = projectEnvironmentType(project);
    allCounts.set(env, (allCounts.get(env) ?? 0) + 1);
  }
  for (const project of scopedProjects) {
    const env = projectEnvironmentType(project);
    scopedCounts.set(env, (scopedCounts.get(env) ?? 0) + 1);
  }
  const kinds = PROJECT_ENVIRONMENT_KINDS.filter(
    kind =>
      (allCounts.get(kind) ?? 0) > 0 ||
      (scopedCounts.get(kind) ?? 0) > 0 ||
      kind === activeEnvironment,
  );
  return [
    {
      value: "all",
      label: t.projects.filters.allEnvironments,
      count: scopedProjects.length,
    },
    ...kinds.map(kind => ({
      value: kind,
      label: t.projectSettings.domainExposure.environment[kind],
      count: scopedCounts.get(kind) ?? 0,
    })),
  ];
}

interface ProjectFiltersProps {
  projects: Project[];
  active: ProjectCollectionFilters;
  onChange: (next: ProjectCollectionFilters) => void;
}

export function ProjectFilters({ projects, active, onChange }: ProjectFiltersProps) {
  const { t } = useI18n();
  const copy = t.projects.filters;
  const activeTargetKey = projectFilterKey(active.target);

  const statusScoped = projects.filter(
    project =>
      projectMatchesEnvironment(project, active.environment) &&
      projectMatchesFilter(project, active.target),
  );
  const environmentScoped = projects.filter(
    project =>
      projectMatchesStatus(project, active.status) &&
      projectMatchesFilter(project, active.target),
  );
  const targetScoped = projects.filter(
    project =>
      projectMatchesStatus(project, active.status) &&
      projectMatchesEnvironment(project, active.environment),
  );

  const statusOptions = buildProjectStatusOptions(projects, statusScoped, active.status, t);
  const environmentOptions = buildProjectEnvironmentOptions(
    projects,
    environmentScoped,
    active.environment,
    t,
  );
  const targetOptions = buildProjectTargetFilterOptions(projects, targetScoped, t);

  const showEnvironments = environmentOptions.length > 2 || active.environment !== "all";
  const showTargets = targetOptions.length > 1 || active.target.kind !== "all";
  const isDirty = hasActiveCollectionFilters(active);

  return (
    <div className="bg-card rounded-2xl">
      <div className="flex items-start justify-between gap-2 px-5 py-4 border-b border-border/50">
        <div className="min-w-0">
          <h2 className="font-semibold text-foreground text-[15px]">{copy.title}</h2>
          <p className="text-xs text-muted-foreground">{copy.subtitle}</p>
        </div>
        {isDirty && (
          <button
            type="button"
            onClick={() => onChange(DEFAULT_PROJECT_COLLECTION_FILTERS)}
            className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {copy.reset}
          </button>
        )}
      </div>

      <div className="p-2 space-y-3">
        <div>
          <p className="px-3 pt-1 pb-1.5 text-[11px] font-medium text-muted-foreground">
            {copy.statusSection}
          </p>
          <div className="space-y-0.5">
            {statusOptions.map((opt) => {
              const isActive = opt.value === active.status;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange({ ...active, status: opt.value })}
                  aria-pressed={isActive}
                  className={
                    "w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors " +
                    (isActive
                      ? "bg-primary/10 text-foreground font-medium"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")
                  }
                >
                  <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                    {opt.value === "all" ? (
                      <UiIcon name="grid" className={"size-4 " + (isActive ? "text-primary" : "text-muted-foreground")} />
                    ) : (
                      <span className={STATUS_DOT_CLASS[opt.value]} />
                    )}
                  </span>
                  <span className="flex-1 text-start truncate">{opt.label}</span>
                  <span className={"text-xs tabular-nums " + (isActive ? "text-foreground" : "text-muted-foreground/60")}>
                    {opt.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {showEnvironments && (
          <div className="border-t border-border/50 pt-3">
            <p className="px-3 pb-2 text-[11px] font-medium text-muted-foreground">
              {copy.environmentSection}
            </p>
            <div className="flex flex-wrap gap-1.5 px-2 pb-1">
              {environmentOptions.map((opt) => {
                const isActive = opt.value === active.environment;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ ...active, environment: opt.value })}
                    aria-pressed={isActive}
                    className={
                      "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors " +
                      (isActive
                        ? "bg-primary/10 text-foreground font-medium"
                        : "bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground")
                    }
                  >
                    <span>{opt.label}</span>
                    <span className={"tabular-nums " + (isActive ? "text-foreground" : "text-muted-foreground/70")}>
                      {opt.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {showTargets && (
          <div className="border-t border-border/50 pt-3">
            <p className="px-3 pb-1.5 text-[11px] font-medium text-muted-foreground">
              {copy.targetSection}
            </p>
            <div className="space-y-0.5">
              {targetOptions.map((opt) => {
                const isActive = opt.key === activeTargetKey;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() =>
                      onChange({
                        ...active,
                        target: isActive ? { kind: "all" } : opt.filter,
                      })
                    }
                    aria-pressed={isActive}
                    className={
                      "w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors " +
                      (isActive
                        ? "bg-primary/10 text-foreground font-medium"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")
                    }
                  >
                    <div className={`flex size-5 items-center justify-center ${isActive ? "text-primary" : "text-muted-foreground"}`}>
                      {opt.icon}
                    </div>
                    <span className="flex-1 text-start truncate">{opt.label}</span>
                    <span className={"text-xs tabular-nums " + (isActive ? "text-foreground" : "text-muted-foreground/60")}>
                      {opt.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
