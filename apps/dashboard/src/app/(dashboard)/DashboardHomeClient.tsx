"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import Link from "next/link";
import UpdatesBlock from "@/components/overview/UpdatesBlock";
import HomeAppsCard from "@/components/overview/HomeAppsCard";
import HomeSidebar from "@/components/overview/HomeSidebar";
import ManagedAppRow from "@/components/overview/ManagedAppRow";
import {
  CliMcpQuickConnect,
  OnboardingEmptyState,
} from "@/components/overview/ControlPlaneCards";
import { useI18n, interpolate } from "@/components/i18n-provider";
import { DIFY_APPS_BRAND } from "@/lib/product-view";
import { PageContainer } from "@/components/ui/PageContainer";
import { useDashboardHome } from "@/hooks/useDashboardHome";
import { useAttentionFeed } from "@/hooks/useAttentionFeed";

/** Rows shown before "View all" hands off to /projects. */
const HOME_APP_LIMIT = 6;

interface DashboardHomeClientProps {
  initialData?: any;
}

/**
 * The Dify Apps control-plane home (Shape Up MVP): governed application list
 * alongside real OpenShip-backed updates, catalog apps, and CLI/MCP connect.
 * Fabricated governance KPI strips and guardrail cards were removed.
 */
export default function DashboardHomeClient({ initialData }: DashboardHomeClientProps) {
  const { t } = useI18n();
  const cp = t.dashboard.controlPlane;
  const { projects, loading } = useDashboardHome(initialData);
  const sourceProjects = projects.filter((project) => !project.isApp);
  const attention = useAttentionFeed();

  return (
    <PageContainer>
      {/* ── Header ─────────────────────────────────────────────── */}
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{DIFY_APPS_BRAND}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">{cp.title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{cp.subtitle}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/settings?tab=mcp"
            className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
          >
            <UiIcon name="mcp" className="size-4 text-muted-foreground" />
            {cp.connectAgent}
          </Link>
          <Link
            href="/library"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            <UiIcon name="plus" className="size-4" />
            {cp.onboardApp}
          </Link>
        </div>
      </header>

      {/* ── Main grid ──────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px]">
        <section className="min-w-0 self-start rounded-2xl border border-border/50 bg-card">
          <div className="flex items-center justify-between border-b border-border/50 px-5 py-4">
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-foreground">{cp.appsTitle}</h2>
              <p className="text-xs text-muted-foreground">
                {loading
                  ? t.dashboard.home.loading
                  : interpolate(sourceProjects.length === 1 ? cp.appsCountOne : cp.appsCountOther, {
                      count: String(sourceProjects.length),
                    })}
              </p>
            </div>
            <Link
              href="/projects"
              className="flex items-center gap-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {t.dashboard.home.viewAll}
              <UiIcon name="arrow-right" className="size-3.5 rtl:rotate-180" />
            </Link>
          </div>

          {loading ? (
            <div className="divide-y divide-border/50">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="flex animate-pulse items-center gap-4 px-5 py-4">
                  <div className="size-9 rounded-lg bg-muted" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-32 rounded bg-muted" />
                    <div className="h-3 w-48 rounded bg-muted" />
                  </div>
                </div>
              ))}
            </div>
          ) : sourceProjects.length === 0 ? (
            <OnboardingEmptyState />
          ) : (
            <div className="divide-y divide-border/50">
              {sourceProjects.slice(0, HOME_APP_LIMIT).map((project) => (
                <ManagedAppRow key={project.id} project={project} />
              ))}
            </div>
          )}
        </section>

        {/* ── Rail ───────────────────────────────────────────────── */}
        <HomeSidebar tip={null}>
          <CliMcpQuickConnect />
          <UpdatesBlock feed={attention} />
          <HomeAppsCard projects={projects} loading={loading} />
        </HomeSidebar>
      </div>
    </PageContainer>
  );
}
