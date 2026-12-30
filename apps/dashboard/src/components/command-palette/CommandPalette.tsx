"use client";

import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import { Icon } from "@repo/ui/icons";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "@/components/i18n-provider";
import { useTheme } from "@/components/theme-provider";
import { Modal } from "@/components/ui/Modal";
import { SkeletonList } from "@/components/ui/Skeleton";
import { usePlatform } from "@/context/PlatformContext";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useScopedResource } from "@/hooks/use-scoped-resource";
import { projectsApi } from "@/lib/api";
import { getNavSections } from "@/lib/sidebar-nav";
import { PROJECT_STATUS_META, projectStatusLabel } from "@/utils/project-status";
import {
  commandId,
  commandPaletteItems,
  searchCommands,
  type CommandItem,
} from "./command-palette-items";

const RECENTS_KEY = "dify-apps.command-palette.recents";
const RECENTS_LIMIT = 5;

function readRecents(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "[]");
    return Array.isArray(ids)
      ? ids.filter((id) => typeof id === "string").slice(0, RECENTS_LIMIT)
      : [];
  } catch (error) {
    observeCaughtError(error, "dashboard/components/command-palette/read-recents");
    return [];
  }
}

function remember(id: string, recents: string[]) {
  try {
    const next = [id, ...recents.filter((previous) => previous !== id)].slice(0, RECENTS_LIMIT);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch (error) {
    observeCaughtError(error, "dashboard/components/command-palette/write-recents");
  }
}

type PaletteProps = { onClose: () => void; onNavigate?: () => void };

export function CommandPalette(props: PaletteProps) {
  return (
    <Modal
      isOpen
      onClose={props.onClose}
      showCloseButton={false}
      width="36rem"
      maxWidth="calc(100vw - 2rem)"
      height="32rem"
      maxHeight="78dvh"
      overflow="hidden"
    >
      <PaletteBody {...props} />
    </Modal>
  );
}

function PaletteBody({ onClose, onNavigate }: PaletteProps) {
  const router = useRouter();
  const { t, setLocale } = useI18n();
  const copy = t.chrome.commandPalette;
  const { setTheme } = useTheme();
  const { selfHosted, deployMode } = usePlatform();
  const { dialog, onKeyDown } = useDialogFocus(onClose);
  const input = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [recents] = useState(readRecents);
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const { data, loading } = useScopedResource(projectsApi.getHome);
  const projects = data?.success && Array.isArray(data.projects) ? data.projects : null;
  // The home response can be capped or omit an unavailable cloud inventory.
  const partial =
    data &&
    projects &&
    (data.numbers?.total_projects > projects.length ||
      ("cloudPartial" in data && data.cloudPartial === true));
  const items = useMemo(() => {
    const sections = getNavSections(!selfHosted && deployMode !== "desktop", selfHosted);
    return commandPaletteItems(t, sections, projects ?? []);
  }, [t, selfHosted, deployMode, projects]);
  const groups = useMemo(() => {
    const filtered = searchCommands(items, query, recents);
    return [
      { key: "recent", label: copy.recent, items: filtered.recent },
      { key: "navigation", label: t.chrome.window.navigation, items: filtered.navigation },
      { key: "apps", label: t.dashboard.nav.apps, items: filtered.apps },
      { key: "quickActions", label: copy.quickActions, items: filtered.quickActions },
    ].filter((group) => group.items.length);
  }, [items, query, recents, t, copy]);
  const results = groups.flatMap((group) => group.items);
  // Keep a keyboard selection stable if a project arrives above it.
  const active = results.find((item) => commandId(item) === activeId) ?? results[0];

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active, groups]);

  function execute(item: CommandItem) {
    remember(commandId(item), recents);
    if (item.kind === "theme") setTheme(item.value);
    else if (item.kind === "language") setLocale(item.value);
    else {
      onNavigate?.();
      router.push(item.href);
    }
    onClose();
  }

  function handleInputKey(event: KeyboardEvent<HTMLInputElement>) {
    if (!active || event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      execute(active);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (results.indexOf(active) + step + results.length) % results.length;
      setActiveId(commandId(results[next]));
    }
  }

  function renderOption(item: CommandItem) {
    const id = commandId(item);
    return (
      <div
        key={id}
        id={`${listId}-${id}`}
        role="option"
        aria-selected={item === active}
        ref={item === active ? selected : null}
        onMouseMove={() => setActiveId(id)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => execute(item)}
        className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm aria-selected:bg-foreground/[0.08]"
      >
        {item.kind === "app" ? (
          <AppRow item={item} />
        ) : (
          <>
            <Icon
              name={item.icon}
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span
              className="truncate font-medium"
              lang={item.kind === "language" ? item.value : undefined}
            >
              {item.title}
            </span>
            <span className="ms-auto max-w-[45%] truncate text-xs text-muted-foreground">
              {item.subtitle}
            </span>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={copy.search}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing) onKeyDown(event);
      }}
      className="flex min-h-0 flex-1 flex-col text-foreground outline-none"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-border/60 px-4">
        <Icon name="search" className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={input}
          role="combobox"
          aria-label={copy.search}
          aria-controls={listId}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active ? `${listId}-${commandId(active)}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={copy.placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveId(null);
          }}
          onKeyDown={handleInputKey}
          className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
        <button
          type="button"
          aria-label={t.settings.common.close}
          onClick={onClose}
          className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
        >
          <Icon name="close" className="size-4 sm:hidden" aria-hidden="true" />
          <kbd className="hidden rounded-md border border-border/60 px-1.5 py-0.5 text-xs sm:block">
            Esc
          </kbd>
        </button>
      </div>

      {!loading && (!projects || partial) && (
        <p
          role="status"
          className="mx-3 mt-2 flex items-center gap-2 rounded-xl bg-warning-bg px-3 py-2 text-sm text-warning"
        >
          <Icon name="info" className="size-4 shrink-0" aria-hidden="true" />
          {partial ? copy.appsPartial : copy.appsUnavailable}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        <div id={listId} role="listbox" aria-label={copy.search}>
          {groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.label}>
              <p
                aria-hidden="true"
                className="px-3 pb-1 pt-3 text-xs font-medium text-muted-foreground"
              >
                {group.label}
              </p>
              {group.items.map(renderOption)}
            </div>
          ))}
        </div>
        {loading && <SkeletonList label={t.projects.list.loading} count={1} className="px-3" />}
        {!loading && !results.length && (
          <p role="status" className="px-4 py-8 text-center text-sm text-muted-foreground">
            {copy.noMatches}
          </p>
        )}
      </div>

      <div
        aria-hidden="true"
        className="hidden shrink-0 items-center gap-4 border-t border-border/60 px-5 py-3 text-xs text-muted-foreground sm:flex"
      >
        <span>
          <kbd>↑ ↓</kbd> {copy.move}
        </span>
        <span>
          <kbd>↵</kbd> {copy.select}
        </span>
      </div>
    </div>
  );
}

function AppRow({ item }: { item: Extract<CommandItem, { kind: "app" }> }) {
  const { t } = useI18n();
  const label = projectStatusLabel(item.status, t);
  return (
    <>
      <span
        title={label}
        className={`flex size-4 shrink-0 items-center justify-center rounded-full ${PROJECT_STATUS_META[item.status].badge}`}
      >
        <span className="size-2 rounded-full bg-current" />
        {label !== item.subtitle && <span className="sr-only">{label}</span>}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium" title={item.title}>
          <bdi>{item.title}</bdi>
        </p>
        <p className="truncate text-xs text-muted-foreground" title={item.subtitle}>
          <bdi>{item.subtitle}</bdi>
        </p>
      </div>
      <span
        title={item.environment}
        className="max-w-[38%] truncate rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground"
      >
        <bdi>{item.environment}</bdi>
      </span>
    </>
  );
}
