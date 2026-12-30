"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

/**
 * Inline team-invite guidance for a self-hosted instance with no public URL yet.
 *
 * Link to domain setup when the API identifies an installed app that needs it.
 * Once the instance is reachable, invitations are enabled and this card disappears.
 */

import Link from "next/link";
import { SettingsSection } from "./SettingsSection";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";

export interface TeamReachability {
  configured: boolean;
  url: string | null;
  source: "env" | "self-app" | null;
  selfAppInstalled: boolean;
  selfAppProjectId: string | null;
  selfAppHasDomain: boolean;
  selfAppHasVerifiedDomain: boolean;
}

export function TeamReachabilityCard({
  reachability,
  canMigrate,
}: {
  reachability: TeamReachability | null;
  canMigrate: boolean;
}) {
  const { t } = useI18n();
  const w = t.settings.team.reachability;
  const copy = t.settings.instance.location;
  const r = reachability;

  // Reachable → nothing to guide; the invite UI is enabled.
  if (r?.configured) return null;

  let title = copy.teamAccessTitle;
  let body = w.description;
  let href: string | null = null;
  let action = "";

  if (r?.selfAppInstalled && r.selfAppProjectId) {
    const domains = `/projects/${r.selfAppProjectId}/domains`;
    if (!r.selfAppHasDomain) {
      title = w.noDomainTitle;
      body = w.noDomainBody;
      href = domains;
      action = w.addDomain;
    } else if (!r.selfAppHasVerifiedDomain) {
      title = w.pendingTitle;
      body = w.pendingBody;
      href = domains;
      action = w.viewDomain;
    }
  }

  return (
    <SettingsSection
      icon={"globe"}
      title={title}
      iconBg="bg-primary/10"
      iconColor="text-primary"
    >
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>{body}</p>
        {href && (
          <Button asChild size="sm">
            <Link href={href}>
              {action}
              <UiIcon name="arrow-right" className="rtl:rotate-180" />
            </Link>
          </Button>
        )}
        {!canMigrate && <p>{copy.adminRequired}</p>}
      </div>
    </SettingsSection>
  );
}
