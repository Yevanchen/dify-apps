"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import React, { useState, useRef, useEffect } from "react";
import { useI18n } from "@/components/i18n-provider";
import type { Project } from "../types";

interface ProjectFilterProps {
  projects: Project[];
  selectedProjectId: string | "all";
  onProjectChange: (projectId: string | "all") => void;
}

export const ProjectFilter: React.FC<ProjectFilterProps> = ({
  projects,
  selectedProjectId,
  onProjectChange,
}) => {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const selectedProject = selectedProjectId === "all"
    ? { id: "all", name: t.deployments.projectFilter.allProjects }
    : projects.find(p => p.id === selectedProjectId) || { id: "all", name: t.deployments.projectFilter.allProjects };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex h-9 min-w-[160px] items-center justify-between gap-2 rounded-lg border border-border/80 bg-card px-3 text-[13px] font-medium text-foreground/85 transition-colors hover:bg-muted/35"
      >
        <div className="flex items-center gap-2">
          <UiIcon name="layers" className="size-3.5 text-muted-foreground" />
          <span className="truncate">{selectedProject.name}</span>
        </div>
        <UiIcon name="chevron-down"
          className={`size-3.5 text-muted-foreground transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <div className="absolute top-full start-0 z-50 mt-1.5 max-h-96 w-72 overflow-y-auto overflow-hidden rounded-xl border border-border bg-popover shadow-[var(--shadow-floating)]">
          {/* All Projects Option */}
          <button
            onClick={() => {
              onProjectChange("all");
              setIsOpen(false);
            }}
            className={`flex w-full items-center gap-2.5 px-3 py-2 text-start text-[13px] transition-colors ${
              selectedProjectId === "all"
                ? "bg-muted/60 text-foreground font-medium"
                : "text-foreground/80 hover:bg-muted/40"
            }`}
          >
            <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted">
              <UiIcon name="layers" className="size-3.5 text-foreground" />
            </div>
            <span>{t.deployments.projectFilter.allProjects}</span>
            {selectedProjectId === "all" && (
              <div className="ms-auto">
                <UiIcon name="check" className="size-3.5 text-primary" />
              </div>
            )}
          </button>

          {/* Individual Projects */}
          <div className="border-t border-border/70">
            {projects.map((project) => (
              <button
                key={project.id}
                onClick={() => {
                  onProjectChange(project.id);
                  setIsOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 px-3 py-2 text-start text-[13px] transition-colors ${
                  selectedProjectId === project.id
                    ? "bg-muted/60 text-foreground font-medium"
                    : "text-foreground/80 hover:bg-muted/40"
                }`}
              >
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/40">
                  <UiIcon name="layers" className="size-3.5 text-muted-foreground" />
                </div>
                <span className="truncate flex-1">{project.name}</span>
                {selectedProjectId === project.id && (
                  <div className="flex-shrink-0">
                    <UiIcon name="check" className="size-3.5 text-primary" />
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

