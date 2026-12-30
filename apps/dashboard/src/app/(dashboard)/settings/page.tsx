"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

/**
 * Settings — tabbed layout with left sidebar (desktop) + horizontal
 * scroll tabs (mobile). Mirrors the project-detail page pattern.
 *
 * Tabs:
 *   - general        → appearance, build preferences, language, interface, preferences
 *   - security       → authenticator 2FA, recovery codes and passkeys
 *   - git            → repository provider connections and clone credentials
 *   - tokens         → API access tokens
 *   - mcp             → MCP connection (endpoint + client config)
 *   - team           → organization members + invitations (moved from /members)
 *   - connections    → registry, DNS and migration connections
 *   - infrastructure → edge/mail container versions + scan, untracked edge
 *                      routes (self-hosted/desktop)
 *   - instance       → instance info, updates, data export/import
 */

import { Suspense, useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { gitProviderDefinition, gitProviderSettingsHref } from "@repo/core";
import { usePlatform } from "@/context/PlatformContext";
import { useI18n } from "@/components/i18n-provider";

import { BuildPreferences } from "./_components/BuildPreferences";
import { AppearanceSetting } from "./_components/AppearanceSetting";
import { ProfileSetting } from "./_components/ProfileSetting";
import { AppearanceEditor } from "@/components/appearance/AppearanceEditor";
import { GitProviderSettings } from "./_components/GitProviderSettings";
import { PersonalAccessTokens } from "./_components/PersonalAccessTokens";
import { McpConnection } from "./_components/McpConnection";
import { InstanceInfo } from "./_components/InstanceInfo";
import { UntrackedEdgeRoutes } from "./_components/UntrackedEdgeRoutes";
import { LanguageSetting } from "./_components/LanguageSetting";
import { PreferencesSetting } from "./_components/PreferencesSetting";
import { PasskeysSetting } from "./_components/PasskeysSetting";
import { TwoFactorSetting } from "./_components/TwoFactorSetting";
import { UpdatesTab } from "./_components/UpdatesTab";
import { SecurityAdvisorySettings } from "./_components/SecurityAdvisorySettings";
import { InfrastructureTab } from "./_components/InfrastructureTab";
import { TeamTab } from "./_components/TeamTab";
import { NotificationsTab } from "./_components/NotificationsTab";
import { Connections } from "./_components/Connections";
import { DataTransferTab } from "./_components/DataTransferTab";
import { InstanceLocation } from "@/components/instance/InstanceLocation";
import {
  SettingsSidebar,
  SettingsMobileTabs,
  useSettingsTabs,
} from "./_components/SettingsSidebar";
import { PageContainer } from "@/components/ui/PageContainer";
import SettingsSkeleton from "./loading";

export default function SettingsPage() {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <SettingsPageInner />
    </Suspense>
  );
}

function SettingsPageInner() {
  const { selfHosted, deployMode, productView, authMode } = usePlatform();
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { activeTab } = useSettingsTabs();
  // Customization is a nested General view; retain the original preview URL too.
  const customizeAppearance = activeTab === "general" &&
    (searchParams.get("view") === "appearance" || searchParams.get("tab") === "appearance");

  const mailOnly = productView === "mail";

  useEffect(() => {
    if (activeTab !== "connections" || mailOnly) return;
    const forwardGitBookmark = () => {
      const provider = gitProviderDefinition(window.location.hash.slice(1));
      if (provider) router.replace(gitProviderSettingsHref(provider.id), { scroll: false });
    };
    forwardGitBookmark();
    window.addEventListener("hashchange", forwardGitBookmark);
    return () => window.removeEventListener("hashchange", forwardGitBookmark);
  }, [activeTab, mailOnly, router]);

  // Build preferences: only self-hosted — SaaS manages builds.
  const showBuildPreferences = selfHosted && !mailOnly;

  return (
    <PageContainer>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1
            className="text-2xl font-medium text-foreground/80"
            style={{ letterSpacing: "-0.2px" }}
          >
            {t.settings.page.title}
          </h1>
          <p className="text-sm text-muted-foreground/70 mt-1">{t.settings.page.subtitle}</p>
        </div>
      </div>

      <SettingsMobileTabs />

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-6 mt-4 lg:mt-0">
        {/* ── ACTIVE TAB CONTENT (left, primary) ── */}
        <div className="space-y-6 min-w-0">
          {activeTab === "general" && !customizeAppearance && (
            <>
              <ProfileSetting />
              <AppearanceSetting />
              {showBuildPreferences && <BuildPreferences />}
              <LanguageSetting />
              <PreferencesSetting />
            </>
          )}

          {customizeAppearance && (
            <>
              <Link href="/settings" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
                <UiIcon name="arrow-left" className="size-4 rtl:rotate-180" />
                {t.settings.appearance.backToGeneral}
              </Link>
              <AppearanceEditor />
            </>
          )}

          {activeTab === "security" && authMode === "local" && (
            <>
              <TwoFactorSetting />
              <PasskeysSetting />
            </>
          )}

          {/* API tokens authenticate callers to Openship. */}
          {activeTab === "tokens" && <PersonalAccessTokens />}

          {activeTab === "mcp" && <McpConnection />}

          {activeTab === "team" && <TeamTab />}

          {activeTab === "notifications" && (
            <>
              <SecurityAdvisorySettings />
              <NotificationsTab />
            </>
          )}

          {activeTab === "git" && !mailOnly && <GitProviderSettings />}

          {activeTab === "connections" && <Connections />}

          {/* Infrastructure — the servers this install runs: edge/mail container
              versions across the fleet + scan + auto-update toggle, and the
              leftover edge routes. Self-hosted/desktop only. */}
          {activeTab === "infrastructure" && (selfHosted || deployMode === "desktop") && (
            <>
              <InfrastructureTab />
              {/* Hostnames the local edge still serves with no Openship record —
                  the leftovers a record-only delete deliberately keeps running.
                  Owner-gated inside the component, renders nothing when clean.
                  Self-hosted only: on the SaaS the edge isn't the operator's. */}
              {selfHosted && <UntrackedEdgeRoutes />}
            </>
          )}

          {activeTab === "instance" && (
            <>
              {selfHosted && (
                <InstanceLocation
                  moveRequested={searchParams.get("move") === "1"}
                  onMoveOpened={() => {
                    const url = new URL(window.location.href);
                    url.searchParams.delete("move");
                    window.history.replaceState(
                      window.history.state,
                      "",
                      `${url.pathname}${url.search}${url.hash}`,
                    );
                  }}
                />
              )}
              <InstanceInfo />
              {/* Updates to this install — not on the SaaS, where the managed
                  cloud has nothing for the user to update. */}
              {(selfHosted || deployMode === "desktop") && <UpdatesTab />}
              {/* Full-DB export/import (owner-gated inside the component);
                  self-hosted only — SaaS has no portable DB. */}
              {selfHosted && <DataTransferTab />}
            </>
          )}
        </div>

        {/* ── NAV (right, sticky on desktop) ── */}
        <aside className="hidden lg:block lg:sticky lg:top-6 lg:self-start">
          <SettingsSidebar />
        </aside>
      </div>
    </PageContainer>
  );
}
