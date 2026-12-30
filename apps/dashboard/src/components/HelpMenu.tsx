"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import DropdownMenu, { type MenuAction } from "@/components/ui/DropdownMenu";

export function useHelpMenuActions(): MenuAction[] {
  return [];
}

export function HelpMenu({
  extraActions,
  className,
}: {
  extraActions?: MenuAction[];
  className?: string;
}) {
  const help = useHelpMenuActions();
  const actions = [...(extraActions ?? []), ...help];
  if (!actions.some((action) => !action.divider)) return null;

  return (
    <DropdownMenu
      actions={actions}
      align="right"
      className={className}
      trigger={<UiIcon name="more-vertical" className="size-5 text-muted-foreground" />}
    />
  );
}
