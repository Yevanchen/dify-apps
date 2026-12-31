"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import type { DeploymentHistoryFilter } from "@repo/core";
import React, { useState, useEffect, useRef } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Input } from "@/components/ui/input";
import { ProjectFilter } from "./ProjectFilter";
import type { Project } from "../types";

interface DeploymentsFiltersProps {
  filter: "all" | DeploymentHistoryFilter;
  searchQuery: string;
  selectedProjectId: string | "all";
  projects: Project[];
  onFilterChange: (filter: "all" | DeploymentHistoryFilter) => void;
  onSearchChange: (query: string) => void;
  onProjectChange: (projectId: string | "all") => void;
  isProject: boolean;
}

const FILTERS = [
  { value: "all" },
  { value: "success" },
  { value: "failed" },
  { value: "building" },
  { value: "active" },
  { value: "canceled" },
] as const;

export const DeploymentsFilters: React.FC<DeploymentsFiltersProps> = React.memo(({
  filter,
  searchQuery,
  selectedProjectId,
  projects,
  onFilterChange,
  onSearchChange,
  onProjectChange,
  isProject,
}) => {
  const { t } = useI18n();
  const [localSearchQuery, setLocalSearchQuery] = useState(searchQuery);
  const debounceTimeout = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (debounceTimeout.current) clearTimeout(debounceTimeout.current);
    setLocalSearchQuery(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    const cancelSearch = () => {
      if (debounceTimeout.current) clearTimeout(debounceTimeout.current);
      setLocalSearchQuery(searchQuery);
    };
    window.addEventListener("popstate", cancelSearch);
    return () => window.removeEventListener("popstate", cancelSearch);
  }, [searchQuery]);

  const handleSearchChange = (value: string) => {
    setLocalSearchQuery(value);
    if (debounceTimeout.current) clearTimeout(debounceTimeout.current);
    debounceTimeout.current = setTimeout(() => onSearchChange(value), 300);
  };

  useEffect(() => {
    return () => {
      if (debounceTimeout.current) clearTimeout(debounceTimeout.current);
    };
  }, []);

  return (
    // ONE row from `sm` up: search grows, the status switch sits beside it instead
    // of below. Wraps (rather than squashing) when a project filter is also present
    // and the viewport is tight; stacks on mobile.
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <div className="relative w-full sm:flex-1 sm:min-w-[220px]">
        <UiIcon name="search" className="absolute start-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
        <Input
          variant="default"
          type="text"
          placeholder={t.deployments.filters.searchPlaceholder}
          aria-label={t.deployments.filters.searchPlaceholder}
          value={localSearchQuery}
          maxLength={200}
          onChange={(e) => handleSearchChange(e.target.value)}
          className="h-9 rounded-lg border-border/80 bg-card ps-9 pe-3 text-[13px]"
        />
      </div>
      {!isProject && (
        <ProjectFilter
          projects={projects}
          selectedProjectId={selectedProjectId}
          onProjectChange={onProjectChange}
        />
      )}

      {/* Status segmented control — aligned with search and project selector.
          Scrolls horizontally on narrow screens so height stays constant. */}
      <div className="max-w-full shrink-0 overflow-x-auto scrollbar-hide">
        <div className="inline-flex h-9 items-center gap-0.5 rounded-lg border border-border/80 bg-muted/40 p-0.5">
          {FILTERS.filter(f => !isProject || f.value !== "active").map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => onFilterChange(f.value)}
              className={`inline-flex h-full shrink-0 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                filter === f.value
                  ? "bg-card text-foreground shadow-[0_1px_2px_var(--color-shadow-shadow-3)]"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.value === "active" ? t.deployments.stats.inProgress : t.deployments.filters[f.value]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
});

DeploymentsFilters.displayName = "DeploymentsFilters";
