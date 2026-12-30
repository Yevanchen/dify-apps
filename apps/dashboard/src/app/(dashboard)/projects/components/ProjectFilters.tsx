"use client";

import type { DeployTarget } from "@repo/core";
import { Icon as UiIcon } from "@repo/ui/icons";

import { type ReactNode } from "react";
import type { Project } from "@/constants/mock";
import { useI18n } from "@/components/i18n-provider";
import type { Dictionary } from "@/i18n";
import {
  PROJECT_ENVIRONMENT_KINDS,
  projectLifecycleStage,
  type ProjectEnvironmentKind,
} from "@/utils/project-status";
import { getHostingLabel } from "./project-hosting";

export type ProjectFilter =
  | { kind: "all" }
  | { kind: Exclude<DeployTarget, "server"> }
  | { kind: "server"; name: string };

export type ProjectStageFilter = "all" | ProjectEnvironmentKind;

export interface ProjectCollectionFilters {
  stage: ProjectStageFilter;
  target: ProjectFilter;
}

export const DEFAULT_PROJECT_COLLECTION_FILTERS: ProjectCollectionFilters = {
  stage: "all",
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

export function projectMatchesStage(project: Project, stage: ProjectStageFilter): boolean {
  return stage === "all" || projectLifecycleStage(project) === stage;
}

export function hasActiveCollectionFilters(filters: ProjectCollectionFilters): boolean {
  return filters.stage !== "all" || filters.target.kind !== "all";
}

export function projectMatchesCollectionFilters(
  project: Project,
  filters: ProjectCollectionFilters,
): boolean {
  return (
    projectMatchesStage(project, filters.stage) &&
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

export interface ProjectStageOption {
  value: ProjectStageFilter;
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

const STAGE_DOT_CLASS: Record<ProjectEnvironmentKind, string> = {
  development: "size-2 shrink-0 rounded-full bg-muted-foreground/60",
  preview: "size-2 shrink-0 rounded-full bg-info-solid",
  production: "size-2 shrink-0 rounded-full bg-success-solid",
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

/** Build the 3 company-perspective lifecycle stage options (dev / test / prod) with faceted counts. */
export function buildProjectStageOptions(
  scopedProjects: Project[],
  t: Dictionary,
): ProjectStageOption[] {
  const counts = new Map<ProjectEnvironmentKind, number>();
  for (const project of scopedProjects) {
    const stage = projectLifecycleStage(project);
    counts.set(stage, (counts.get(stage) ?? 0) + 1);
  }
  return [
    {
      value: "all",
      label: t.projects.filters.allProjects,
      count: scopedProjects.length,
    },
    ...PROJECT_ENVIRONMENT_KINDS.map(stage => ({
      value: stage,
      label: t.projects.filters.stages[stage],
      count: counts.get(stage) ?? 0,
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

  const stageScoped = projects.filter(project => projectMatchesFilter(project, active.target));
  const targetScoped = projects.filter(project => projectMatchesStage(project, active.stage));

  const stageOptions = buildProjectStageOptions(stageScoped, t);
  const targetOptions = buildProjectTargetFilterOptions(projects, targetScoped, t);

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
        <div className="space-y-0.5">
          {stageOptions.map((opt) => {
            const isActive = opt.value === active.stage;
            const isEmpty = opt.count === 0 && !isActive && opt.value !== "all";
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChange({ ...active, stage: opt.value })}
                aria-pressed={isActive}
                className={
                  "w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors " +
                  (isActive
                    ? "bg-primary/10 text-foreground font-medium"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground") +
                  (isEmpty ? " opacity-55 hover:opacity-100" : "")
                }
              >
                <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                  {opt.value === "all" ? (
                    <UiIcon name="grid" className={"size-4 " + (isActive ? "text-primary" : "text-muted-foreground")} />
                  ) : (
                    <span className={STAGE_DOT_CLASS[opt.value]} />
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
