"use client";

import { UserAvatar } from "@/components/ui/UserAvatar";

import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { Icon as UiIcon } from "@repo/ui/icons";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { authClient, signOut } from "@/lib/auth-client";
import { useTheme } from "@/components/theme-provider";
import { ThemeIcon } from "@/components/theme-icon";
import { useBrandName, useI18n, interpolate } from "@/components/i18n-provider";
import { BrandLockup, Logo } from "@/components/logo";
import { useAuth } from "@/context/AuthContext";
import { usePlatform } from "@/context/PlatformContext";
import { DismissiblePopover } from "@/components/ui/Popover";
import { setActiveOrganizationId } from "@/lib/api/client";
import { WORKSPACE_NAME_CHANGED, type WorkspaceNameChange } from "@/lib/workspace-name";
import { projectsApi } from "@/lib/api";
import { useSidebarCollapse } from "@/hooks/useSidebarCollapse";
import { useIssueCounts } from "@/hooks/useIssueCounts";
import { countProjectCollections, getSidebarNavCountsRevision, subscribeSidebarNavCounts } from "@/lib/sidebar-nav-counts";
import { getNavSections, isNavItemActive } from "@/lib/sidebar-nav";

/**
 * Org list / member shapes from Better Auth's organization plugin.
 * Mirrors the inline types used in account-switcher.tsx and TeamTab.tsx.
 */
interface SidebarOrg {
  id: string;
  name: string;
  slug?: string | null;
  logo?: string | null;
}

interface SidebarMember {
  id: string;
  userId: string;
  role: string;
}

/**
 * Module-level singleton — Better Auth's React client wraps the
 * organization plugin in a Proxy whose property accesses return a fresh
 * reference, so capturing it inside the component body and using it as a
 * useEffect dep creates an infinite render loop. See TeamTab for the
 * full explanation.
 */
const sidebarOrgClient = (
  authClient as unknown as {
    organization: {
      list: () => Promise<{ data?: SidebarOrg[] }>;
      setActive: (opts: { organizationId: string }) => Promise<{ error?: { message?: string } }>;
      getFullOrganization: (opts?: {
        organizationId: string;
      }) => Promise<{ data?: { id: string; members?: SidebarMember[] } | null }>;
    };
  }
).organization;

function SearchRow({ collapsed, onOpen }: { collapsed: boolean; onOpen: () => void }) {
  const { t } = useI18n();
  const [shortcut, setShortcut] = useState("Ctrl K");
  useEffect(() => {
    if (/Mac|iPhone|iPad|iPod/.test(navigator.platform)) setShortcut("⌘K");
  }, []);
  const label = t.chrome.commandPalette.search;
  return (
    <button
      type="button"
      aria-label={label}
      title={`${label} (${shortcut})`}
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
      onClick={onOpen}
      className={`mb-3 flex h-8 w-full items-center rounded-md text-[13px] text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
        collapsed ? "justify-center hover:bg-muted/60 hover:text-foreground" : "gap-2 border border-border/80 bg-background/60 px-2.5 hover:bg-muted/60 hover:text-foreground"
      }`}
    >
      <UiIcon name="search" className="size-3.5 shrink-0" aria-hidden="true" />
      {!collapsed && (
        <>
          <span className="me-auto truncate">{label}</span>
          <kbd dir="ltr" className="shrink-0 rounded-sm border border-border/80 bg-card px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground">
            {shortcut}
          </kbd>
        </>
      )}
    </button>
  );
}

export function Sidebar({
  mobileOpen = false,
  onCloseMobile,
  onOpenSearch,
  securityCount = 0,
}: {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onOpenSearch?: () => void;
  securityCount?: number;
} = {}) {
  const { user } = useAuth();
  const { selfHosted, deployMode, machineName } = usePlatform();
  const isDesktop = deployMode === "desktop";

  const displayName =
    user?.name || user?.email?.split("@")[0] || (isDesktop ? machineName || "Local User" : "");
  const displayEmail = user?.email || (isDesktop ? "Desktop" : "");
  const displayInitial = displayName?.[0] ?? displayEmail?.[0] ?? "?";
  const isSaaS = !selfHosted && !isDesktop;
  const [navCounts, setNavCounts] = useState<ReturnType<typeof countProjectCollections> | null>(
    null,
  );
  const supportAvailable = isSaaS || !!navCounts?.hasCloudProjects;
  const navSections = getNavSections(isSaaS, selfHosted, supportAvailable);
  const pathname = usePathname();
  const router = useRouter();
  const { toggle } = useTheme();
  const { t } = useI18n();
  const brand = useBrandName();
  const collapseScope = pathname === "/scale" || pathname.startsWith("/scale/") ? "scale" : null;
  const { collapsed: desktopCollapsed, toggleCollapsed } = useSidebarCollapse(collapseScope);
  const collapsed = !mobileOpen && desktopCollapsed;
  const [loggingOut, setLoggingOut] = useState(false);
  const [navCountsRevision, setNavCountsRevision] = useState(getSidebarNavCountsRevision);

  useEffect(
    () =>
      subscribeSidebarNavCounts(() => {
        setNavCountsRevision(getSidebarNavCountsRevision());
      }),
    [],
  );

  // Workspace switcher state, hydrated on mount.
  const [orgsOpen, setOrgsOpen] = useState(false);
  const [orgs, setOrgs] = useState<SidebarOrg[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null);
  const [activeOrgRole, setActiveOrgRole] = useState<string | null>(null);
  const [orgRoles, setOrgRoles] = useState<Record<string, string>>({});
  const [orgsLoaded, setOrgsLoaded] = useState(false);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const issueCounts = useIssueCounts(orgsLoaded ? activeOrgId : undefined);
  const countFor = (key: string): number | null => {
    // Monitoring shows actionable issues and resources with security findings.
    if (key === "monitoring")
      return (issueCounts?.outage ?? 0) + (issueCounts?.actionRequired ?? 0) + securityCount;
    if (key === "apps") return navCounts ? navCounts.projects + navCounts.apps : null;
    return null;
  };

  // Fetch on mount so the trigger shows the current org name without
  // waiting for the user to click. Cheap (one /list call) and mirrors
  // the AccountSwitcher pattern.
  useEffect(() => {
    let cancelled = false;
    // A rename may finish while the initial workspace list is in flight.
    let namesDuringLoad: Map<string, string> | null = new Map();
    function updateWorkspaceName(event: Event) {
      const { organizationId, name } = (event as CustomEvent<WorkspaceNameChange>).detail;
      namesDuringLoad?.set(organizationId, name);
      setOrgs((current) =>
        current.map((org) => (org.id === organizationId ? { ...org, name } : org)),
      );
    }
    window.addEventListener(WORKSPACE_NAME_CHANGED, updateWorkspaceName);
    (async () => {
      try {
        const [listRes, activeRes] = await Promise.all([
          sidebarOrgClient.list(),
          sidebarOrgClient.getFullOrganization().catch((diagnosticFailure) => { observeCaughtError(diagnosticFailure, "dashboard/components/sidebar"); return ({ data: null }); }),
        ]);
        if (cancelled) return;
        const list = listRes.data ?? [];
        setOrgs(list.map((org) => ({ ...org, name: namesDuringLoad?.get(org.id) ?? org.name })));
        namesDuringLoad = null;
        const aid = (activeRes.data as { id: string } | null)?.id ?? null;
        setActiveOrgId(aid);
        setActiveOrganizationId(aid);
        setOrgsLoaded(true);
        // Per-workspace role for EVERY row (not just the active one) so you can
        // tell which workspaces you own. One getFullOrganization per org;
        // failures just leave that row's chip off.
        try {
          const entries = await Promise.all(
            list.map(async (o) => {
              try {
                const full = await sidebarOrgClient.getFullOrganization({ organizationId: o.id });
                const me = full.data?.members?.find((m) => m.userId === user?.id);
                return [o.id, me?.role ?? null] as const;
              } catch (diagnosticFailure) {
                observeCaughtError(diagnosticFailure, "dashboard/components/sidebar");
                return [o.id, null] as const;
              }
            }),
          );
          if (cancelled) return;
          const map = Object.fromEntries(entries.filter(([, r]) => r)) as Record<string, string>;
          setOrgRoles(map);
          if (aid) setActiveOrgRole(map[aid] ?? null);
        } catch (diagnosticFailure) {
          observeCaughtError(diagnosticFailure, "dashboard/components/sidebar");
          /* role chips optional */
        }
      } catch (diagnosticFailure) {
        observeCaughtError(diagnosticFailure, "dashboard/components/sidebar");
        /* org switcher hidden when fetch fails */
      }
    })();
    return () => {
      cancelled = true;
      window.removeEventListener(WORKSPACE_NAME_CHANGED, updateWorkspaceName);
    };
  }, [user?.id]);

  // Both collections come from the same home payload. Keep their counts separate
  // and retain app ids so their shared project detail route highlights Apps.
  //
  // Gated on `orgsLoaded`: the count fetch must run under the resolved active
  // org (the org effect above sets `setActiveOrganizationId` a round-trip
  // later). Firing on mount races that and can pull an extra project from the
  // wrong scope — the "2 real projects showed 3" bug. Re-runs on org switch.
  useEffect(() => {
    if (!orgsLoaded) return;
    let cancelled = false;
    setNavCounts(null);
    projectsApi
      .getHome()
      .then((res) => {
        if (cancelled || !res?.success || !Array.isArray(res.projects)) return;
        setNavCounts(countProjectCollections(res.projects));
      })
      .catch((diagnosticFailure) => {
        observeCaughtError(diagnosticFailure, "dashboard/components/sidebar");
        /* counts are optional chrome — silent on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [orgsLoaded, activeOrgId, navCountsRevision]);

  async function handleOrgSwitch(orgId: string) {
    if (orgId === activeOrgId) {
      setOrgsOpen(false);
      return;
    }
    setSwitchingOrgId(orgId);
    try {
      const res = await sidebarOrgClient.setActive({ organizationId: orgId });
      if (res.error) {
        setSwitchingOrgId(null);
        return;
      }
      setActiveOrganizationId(orgId);
      // Reload so every list endpoint re-fetches under the new scope.
      window.location.reload();
    } catch (diagnosticFailure) {
      observeCaughtError(diagnosticFailure, "dashboard/components/sidebar");
      setSwitchingOrgId(null);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      if (isDesktop && (window as any).desktop?.reset) {
        // Desktop: reset config and return to Electron onboarding
        await (window as any).desktop.reset();
        return;
      }
      await signOut();
      router.push("/login");
    } catch (diagnosticFailure) {
      observeCaughtError(diagnosticFailure, "dashboard/components/sidebar");
      setLoggingOut(false);
    }
  }

  const activeOrg = orgs.find((o) => o.id === activeOrgId) ?? orgs[0] ?? null;
  const showOrgSwitcher = orgsLoaded && !!activeOrg;

  const label = (key: string) =>
    (t.dashboard.nav as unknown as Record<string, string>)[key] ?? key;

  const sectionLabel = (key: string) =>
    (t.dashboard.nav.sections as unknown as Record<string, string>)[key] ?? key;

  const accountMenuLinks = [
    { key: "cliMcp", href: "/settings?tab=mcp", icon: "mcp" as const },
    { key: "settings", href: "/settings", icon: "settings" as const },
    { key: "audit", href: "/audit", icon: "clipboard-list" as const },
  ];

  const accountShortcuts = (
    <>
      {accountMenuLinks.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          onClick={() => setOrgsOpen(false)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <UiIcon name={item.icon} className="size-4 shrink-0" />
          <span className="truncate">{label(item.key)}</span>
        </Link>
      ))}
      <button
        type="button"
        disabled
        className="flex w-full cursor-not-allowed flex-wrap items-center gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium text-muted-foreground"
      >
        <UiIcon name="grid" className="size-4 shrink-0" />
        Dify Portal
        <span className="ms-auto rounded-sm bg-muted px-1.5 py-0.5 text-[11px]">
          {t.dashboard.pages.apps.comingSoon}
        </span>
      </button>
    </>
  );

  return (
    <aside
      id="dashboard-sidebar"
      className={`flex h-full shrink-0 flex-col border-e border-border bg-card transition-[width] duration-200 overflow-hidden ${
        collapsed ? "w-[60px]" : "w-[240px]"
      }`}
    >
      {/* ── Header ───────────────────────────────────────────── */}
      <div
        className={`app-sidebar-header flex shrink-0 items-center border-b border-border/80 ${
          collapsed ? "flex-col gap-2 px-2 py-3" : "h-13 justify-between px-3.5"
        }`}
      >
        <div className="flex min-w-0 items-center">
          {collapsed ? <Logo size={26} /> : <BrandLockup brand={brand} />}
        </div>

        {/* Controls */}
        <div className={`flex items-center gap-0.5 ${collapsed ? "flex-col" : ""}`}>
          <button
            onClick={toggle}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
            aria-label={t.auth.toggleTheme}
            title={t.auth.toggleTheme}
          >
            {/* Icon shows the CURRENT theme; clicking cycles light → dim → dark. */}
            <ThemeIcon className="size-4" />
          </button>
          <button
            type="button"
            onClick={mobileOpen ? onCloseMobile : toggleCollapsed}
            aria-label={collapsed ? t.dashboard.sidebar.expand : t.dashboard.sidebar.collapse}
            aria-expanded={!collapsed}
            aria-controls="dashboard-sidebar"
            title={collapsed ? t.dashboard.sidebar.expand : t.dashboard.sidebar.collapse}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            {mobileOpen ? <UiIcon name="close" className="size-4" /> : collapsed ? (
              <UiIcon name="sidebar-open" className="size-4 rtl:rotate-180" />
            ) : (
              <UiIcon name="sidebar-close" className="size-4 rtl:rotate-180" />
            )}
          </button>
        </div>
      </div>

      {/* ── Nav sections ────────────────────────────────────────── */}
      <div className="relative flex-1 min-h-0">
        <nav className="h-full overflow-y-auto px-2.5 pt-2.5 pb-10">
          {onOpenSearch && <SearchRow collapsed={collapsed} onOpen={onOpenSearch} />}
          {navSections.map(({ section, items }, si) => (
            <div
              key={section ?? si}
              className={
                si > 0
                  ? collapsed
                    ? "mt-3 border-t border-border/60 pt-3"
                    : "mt-4"
                  : undefined
              }
            >
              {!collapsed && section && (
                <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">
                  {sectionLabel(section)}
                </p>
              )}
              <div className="space-y-0.5">
                {items.map((item) => {
                  const { key, href, icon: Icon } = item;
                  const active = isNavItemActive(item, pathname, null);
                  const count = countFor(key);
                  const attentionBadge = key === "monitoring";
                  const attentionLabel =
                    attentionBadge && count != null && count > 0
                      ? `${label(key)}: ${count === 1 ? t.dashboard.home.oneIssue : interpolate(t.dashboard.home.manyIssues, { n: String(count) })}`
                      : undefined;
                  return (
                    <Link
                      key={key}
                      href={href}
                      title={collapsed ? (attentionLabel ?? label(key)) : undefined}
                      aria-label={attentionLabel}
                      aria-current={active ? "page" : undefined}
                      className={`th-nav-item relative flex h-8 items-center rounded-md px-2.5 text-[13.5px] font-medium transition-colors ${
                        collapsed ? "justify-center px-0" : "gap-2.5"
                      }`}
                    >
                      <UiIcon name={Icon} className="size-4 shrink-0" />
                      {!collapsed && (
                        <span className="flex-1 truncate">{label(key)}</span>
                      )}
                      {/* Keep attention counts accessible when the rail is collapsed. */}
                      {(!collapsed || attentionBadge) && count != null && count > 0 && (
                        <span
                          className={[
                            "shrink-0 tabular-nums",
                            attentionBadge
                              ? collapsed
                                ? "absolute -end-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger-bg px-1 text-[10px] font-medium text-danger"
                                : "inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-danger-bg px-1.5 text-[11px] font-medium text-danger"
                              : "text-xs text-muted-foreground/70",
                          ].join(" ")}
                        >
                          {count}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
        {/* Scroll fade composites cleanly over the solid sidebar surface. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--th-card-on-page)] to-transparent" />
      </div>

      {/* ── Primary action ──────────────────────────────────── */}
      <div className="px-2.5 pb-2.5">
        <Link
          href="/library"
          title={collapsed ? t.dashboard.nav["new-project"] : undefined}
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-[var(--th-btn-bg-hover)] overflow-hidden"
        >
          <UiIcon name="plus" className="size-4 shrink-0" />
          {!collapsed && <span className="truncate">{t.dashboard.nav["new-project"]}</span>}
        </Link>
      </div>

      {/* ── Account / Org switcher ──────────────────────────── */}
      <div className="border-t border-border/80 p-2">
        {showOrgSwitcher ? (
          <DismissiblePopover open={orgsOpen} onOpenChange={setOrgsOpen} className="relative">
            {/* Trigger — current org + chevron */}
            <button
              type="button"
              onClick={() => setOrgsOpen((v) => !v)}
              className={`group flex w-full items-center rounded-md px-2 py-1.5 text-start transition-colors hover:bg-foreground/[0.06] ${
                collapsed ? "justify-center" : "gap-2.5"
              }`}
              aria-haspopup="dialog"
              aria-expanded={orgsOpen}
              title={collapsed ? activeOrg?.name : undefined}
            >
              {/* Org avatar / initial */}
              {activeOrg?.id === `org_${user?.id}` ? <UserAvatar image={user?.image} name={displayName} className="size-7 text-xs" /> : (
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/[0.08] text-xs font-semibold uppercase text-foreground">
                  {activeOrg?.name?.[0] ?? <UiIcon name="building" className="size-3.5" />}
                </div>
              )}

              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium leading-tight text-foreground">
                      {activeOrg?.name ?? t.chrome.sidebar.workspaceFallback}
                    </p>
                    <p className="truncate text-[11px] leading-tight text-muted-foreground">
                      {orgs.length > 1
                        ? interpolate(t.chrome.sidebar.workspacesCount, {
                            count: String(orgs.length),
                          })
                        : displayEmail}
                    </p>
                  </div>
                  <UiIcon name="chevrons-up-down" className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </>
              )}
            </button>

            {/* Popover — shown to the side when collapsed, above when expanded */}
            {orgsOpen && (
              <div
                className={`absolute z-50 overflow-hidden rounded-xl border border-border bg-popover shadow-[var(--th-dropdown-shadow)] ${
                  collapsed ? "start-full bottom-0 ms-2 w-72" : "start-0 end-0 bottom-full mb-2"
                }`}
              >
                {/* Heading */}
                <div className="px-3 pt-2.5 pb-1.5">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">
                    {t.chrome.sidebar.switchOrganization}
                  </p>
                </div>

                {/* Org list */}
                <div className="max-h-64 overflow-y-auto pb-1">
                  {orgs.map((o) => {
                    const isCurrent = o.id === activeOrgId;
                    const isSwitching = switchingOrgId === o.id;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => handleOrgSwitch(o.id)}
                        disabled={!!switchingOrgId}
                        className={`flex w-full items-center gap-2.5 px-3 py-2 text-start transition-colors hover:bg-foreground/[0.05] disabled:opacity-60 ${
                          isCurrent ? "bg-foreground/[0.03]" : ""
                        }`}
                      >
                        <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/[0.08] text-[12px] font-semibold uppercase text-foreground">
                          {o.name?.[0] ?? <UiIcon name="building" className="size-3.5" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium leading-tight text-foreground">
                            {o.name}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] leading-tight text-muted-foreground">
                            {isCurrent && (
                              <span className="rounded-sm bg-foreground/[0.06] px-1.5 py-0.5 font-medium uppercase tracking-wide text-[10px] text-muted-foreground">
                                {t.chrome.sidebar.current}
                              </span>
                            )}
                            {user?.id && o.id === `org_${user.id}` && (
                              <span className="text-muted-foreground/80">
                                {t.chrome.sidebar.personal}
                              </span>
                            )}
                            {orgRoles[o.id] && (
                              <span className="capitalize text-muted-foreground/80">
                                {orgRoles[o.id]}
                              </span>
                            )}
                          </p>
                        </div>
                        {isCurrent && !isSwitching && (
                          <UiIcon name="check" className="size-4 shrink-0 text-primary" />
                        )}
                        {isSwitching && (
                          <UiIcon name="spinner" className="size-4 shrink-0 animate-spin text-muted-foreground" />
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Account shortcuts (CLI & MCP, Settings, Audit log) + sign out */}
                <div className="border-t border-border/70 px-1.5 py-1.5">
                  <div className="space-y-0.5">
                    {accountShortcuts}
                  </div>
                </div>
                <div className="border-t border-border/70 px-1.5 py-1.5">
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <UserAvatar image={user?.image} name={displayInitial} className="size-7 text-[11px]" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-medium leading-tight text-foreground">
                        {displayName}
                      </p>
                      <p className="truncate text-[11px] leading-tight text-muted-foreground">
                        {displayEmail}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    className="mt-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                  >
                    {loggingOut ? (
                      <UiIcon name="spinner" className="size-4 animate-spin" />
                    ) : (
                      <UiIcon name="logout" className="size-4" />
                    )}
                    {isDesktop ? t.chrome.sidebar.backToSetup : t.dashboard.user.logout}
                  </button>
                </div>
              </div>
            )}
          </DismissiblePopover>
        ) : (
          /* Fallback: no org context (desktop / pre-org-bootstrap / fetch
             failure). Keep the avatar row clickable so CLI & MCP, Settings,
             Audit log, and Log out remain reachable from the account menu. */
          <DismissiblePopover open={orgsOpen} onOpenChange={setOrgsOpen} className="relative">
            <button
              type="button"
              onClick={() => setOrgsOpen((v) => !v)}
              className={`group flex w-full items-center rounded-md px-2 py-1.5 text-start transition-colors hover:bg-foreground/[0.06] ${
                collapsed ? "justify-center" : "gap-2.5"
              }`}
              aria-haspopup="dialog"
              aria-expanded={orgsOpen}
              title={collapsed ? displayName : undefined}
            >
              <UserAvatar image={user?.image} name={displayInitial} className="size-7 text-xs" />

              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium leading-tight text-foreground">
                      {displayName}
                    </p>
                    <p className="truncate text-[11px] leading-tight text-muted-foreground">
                      {displayEmail}
                    </p>
                  </div>
                  <UiIcon name="chevrons-up-down" className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </>
              )}
            </button>

            {orgsOpen && (
              <div
                className={`absolute z-50 overflow-hidden rounded-xl border border-border bg-popover shadow-[var(--th-dropdown-shadow)] ${
                  collapsed ? "start-full bottom-0 ms-2 w-64" : "start-0 end-0 bottom-full mb-2"
                }`}
              >
                <div className="px-1.5 py-1.5">
                  <div className="space-y-0.5">
                    {accountShortcuts}
                  </div>
                </div>
                <div className="border-t border-border/70 px-1.5 py-1.5">
                  <button
                    type="button"
                    onClick={handleLogout}
                    disabled={loggingOut}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                  >
                    {loggingOut ? (
                      <UiIcon name="spinner" className="size-4 animate-spin" />
                    ) : (
                      <UiIcon name="logout" className="size-4" />
                    )}
                    {isDesktop ? t.chrome.sidebar.backToSetup : t.dashboard.user.logout}
                  </button>
                </div>
              </div>
            )}
          </DismissiblePopover>
        )}

        {/* Collapsed: surface logout when switcher is shown but popover
            closed, so users without a pointer-friendly path still have a
            shortcut. The switcher itself handles the trigger spot. */}
        {collapsed && !orgsOpen && (
          <button
            onClick={handleLogout}
            disabled={loggingOut}
            className="mt-1.5 flex h-8 w-full items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
            title={isDesktop ? t.chrome.sidebar.backToSetup : t.dashboard.user.logout}
          >
            {loggingOut ? (
              <UiIcon name="spinner" className="size-4 animate-spin" />
            ) : (
              <UiIcon name="logout" className="size-4" />
            )}
          </button>
        )}
      </div>
    </aside>
  );
}
