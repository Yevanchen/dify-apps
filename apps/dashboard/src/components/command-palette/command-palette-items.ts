import { DIFY_RETIRED_DASHBOARD_ROUTES, isDifyModuleEnabled } from "@repo/core";
import type { IconName } from "@repo/ui/icons";
import type { Project } from "@/constants/mock";
import type { Dictionary } from "@/i18n";
import type { NavSection } from "@/lib/sidebar-nav";
import {
  getProjectStatus,
  projectDisplayDomain,
  projectLifecycleStage,
  projectStatusLabel,
  type ProjectStatus,
} from "@/utils/project-status";

export type CommandItem = {
  title: string;
  subtitle: string;
  keywords: string;
} & (
  | { kind: "navigation"; href: string; icon: IconName }
  | { kind: "app"; href: string; status: ProjectStatus; environment: string }
  | { kind: "theme"; value: "light" | "dark" | "system"; icon: IconName }
  | { kind: "language"; value: "en" | "zh"; icon: IconName }
);

export function commandId(item: CommandItem): string {
  return "href" in item ? item.href : `${item.kind}:${item.value}`;
}

export function isCommandRouteEnabled(href: string, ...modules: string[]): boolean {
  const [path] = href.split(/[?#]/);
  return (
    isDifyModuleEnabled(path.split("/")[1]) &&
    modules.every(isDifyModuleEnabled) &&
    !DIFY_RETIRED_DASHBOARD_ROUTES.some(
      ([prefix]) => path === prefix || path.startsWith(`${prefix}/`),
    )
  );
}

// Use the rail's URLs and icons. A new rail entry needs explicit search aliases
// and a module check before it can appear here.
const railCommands = {
  apps: { module: "projects", keywords: "apps applications projects" },
  monitoring: { module: "issues", keywords: "monitoring health issues" },
  servers: { module: "system", keywords: "servers hosts" },
  providers: { module: "credentials", keywords: "cloud providers" },
  backups: { module: "backups", keywords: "backups restore" },
};

function navigationItems(t: Dictionary, sections: NavSection[]): CommandItem[] {
  const nav = t.dashboard.nav;
  const copy = t.chrome.commandPalette;
  const main: CommandItem[] = [];
  const infrastructure: CommandItem[] = [];
  for (const { section, items } of sections) {
    for (const { key, href, icon } of items) {
      if (!Object.hasOwn(railCommands, key)) continue;
      const name = key as keyof typeof railCommands;
      const { module, keywords } = railCommands[name];
      if (!isCommandRouteEnabled(href, module)) continue;
      const infra = section === "infrastructure";
      (infra ? infrastructure : main).push({
        kind: "navigation",
        href,
        icon,
        title: nav[name],
        keywords,
        subtitle: infra ? nav.sections.infrastructure : nav.sections.main,
      });
    }
  }
  const account = [
    {
      href: "/audit",
      module: "audit",
      icon: "clipboard-list",
      title: nav.audit,
      subtitle: nav.sections.account,
      keywords: "audit log activity",
    },
    {
      href: "/audit?source=mcp",
      module: "mcp",
      icon: "bot",
      title: copy.mcpAudit,
      subtitle: nav.audit,
      keywords: "audit log mcp agent",
    },
    {
      href: "/settings?tab=mcp",
      module: "mcp",
      icon: "mcp",
      title: copy.mcpConnection,
      subtitle: nav.settings,
      keywords: "settings mcp connection agent cli",
    },
    {
      href: "/settings?tab=tokens",
      module: "tokens",
      icon: "key",
      title: t.settings.common.toast.accessTokens,
      subtitle: nav.settings,
      keywords: "settings personal access tokens pat api",
    },
  ] as const;
  for (const { module, ...entry } of account) {
    if (isCommandRouteEnabled(entry.href, module)) main.push({ kind: "navigation", ...entry });
  }
  return [...main, ...infrastructure];
}

function appItems(t: Dictionary, projects: Project[]): CommandItem[] {
  const apps: CommandItem[] = [];
  const seen = new Set<string>();
  for (const project of projects) {
    if (!project?.id || !project.name || project.deletedAt || seen.has(project.id)) continue;
    const href = `/projects/${encodeURIComponent(project.id)}`;
    if (!isCommandRouteEnabled(href)) continue;
    seen.add(project.id);
    const status = getProjectStatus(project);
    const label = projectStatusLabel(status, t);
    const stage = projectLifecycleStage(project);
    const name = project.environmentName?.trim();
    const environment =
      name && name.toLowerCase() !== (project.environmentType || "production")
        ? name
        : t.projects.filters.stages[stage];
    apps.push({
      kind: "app",
      href,
      status,
      environment,
      title: project.name,
      subtitle: projectDisplayDomain(project) || label,
      keywords: ["apps projects", project.slug, environment, stage, status, label].join(" "),
    });
  }
  return apps;
}

export function commandPaletteItems(t: Dictionary, sections: NavSection[], projects: Project[]) {
  const copy = t.chrome.commandPalette;
  const themes = t.settings.appearance.themes;
  const quickActions: CommandItem[] = [
    {
      kind: "theme",
      value: "light",
      icon: "sun",
      title: themes.light,
      subtitle: copy.switchTheme,
      keywords: "settings theme light",
    },
    {
      kind: "theme",
      value: "dark",
      icon: "moon",
      title: themes.dark,
      subtitle: copy.switchTheme,
      keywords: "settings theme dark",
    },
    {
      kind: "theme",
      value: "system",
      icon: "monitor",
      title: themes.system,
      subtitle: copy.switchTheme,
      keywords: "settings theme system",
    },
    {
      kind: "language",
      value: "en",
      icon: "languages",
      title: "English",
      subtitle: copy.switchLanguage,
      keywords: "settings language english en",
    },
    {
      kind: "language",
      value: "zh",
      icon: "languages",
      title: "简体中文",
      subtitle: copy.switchLanguage,
      keywords: "settings language simplified chinese zh",
    },
  ];
  return {
    navigation: navigationItems(t, sections),
    apps: appItems(t, projects),
    quickActions,
  };
}

export function searchCommands(
  items: ReturnType<typeof commandPaletteItems>,
  query: string,
  recentIds: string[],
) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const recent: CommandItem[] = [];
  if (!terms.length && recentIds.length) {
    // Storage supplies ordering only. Resolve IDs against this workspace's
    // current, permitted commands, never as arbitrary navigation targets.
    const byId = new Map(
      Object.values(items)
        .flat()
        .map((item) => [commandId(item), item]),
    );
    for (const id of new Set(recentIds)) {
      const item = byId.get(id);
      if (item) recent.push(item);
    }
  }
  function matches(item: CommandItem) {
    if (!terms.length) return !recent.includes(item);
    const text = [item.title, item.subtitle, item.keywords].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  }
  return {
    recent,
    navigation: items.navigation.filter(matches),
    apps: items.apps.filter(matches),
    quickActions: items.quickActions.filter(matches),
  };
}
