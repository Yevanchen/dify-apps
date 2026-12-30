"use client";

import { interpolate, useI18n } from "@/components/i18n-provider";
import { SkeletonBlock } from "@/components/ui/Skeleton";
import { useSecurityBannerPreference } from "@/components/updates/useSecurityBannerPreference";
import { useUpdates } from "@/components/updates/useUpdates";
import type { Locale } from "@/i18n";
import { DIFY_APPS_BRAND } from "@/lib/product-view";
import { SettingsSection } from "./SettingsSection";
import { SettingsToggleRow } from "./SettingsToggleRow";

const releaseNote: Record<Locale, string> = {
  en: "Your administrator manages updates through enterprise image releases.",
  ar: "يدير المسؤول التحديثات عبر إصدارات صور الحاويات الخاصة بالمؤسسة.",
  es: "El administrador gestiona las actualizaciones mediante versiones de imágenes empresariales.",
  fr: "Votre administrateur gère les mises à jour via les versions des images d’entreprise.",
  de: "Ihr Administrator verwaltet Updates über neue Versionen der Unternehmensimages.",
  pt: "O administrador gerencia as atualizações por meio de versões de imagens corporativas.",
  ja: "管理者が企業向けコンテナイメージのリリースを通じて更新を管理します。",
  zh: "管理员通过发布企业版镜像统一更新。",
  tr: "Yöneticiniz güncellemeleri kurumsal imaj sürümleriyle yönetir.",
  ru: "Администратор управляет обновлениями через выпуски корпоративных образов.",
};

export function UpdatesTab() {
  const { locale, t } = useI18n();
  const { state } = useUpdates();
  const banners = useSecurityBannerPreference();
  const security = t.projectSettings.securityAdvisories;
  return (
    <SettingsSection
      icon="refresh"
      iconBg="bg-muted"
      iconColor="text-muted-foreground"
      title={t.settings.updates.title}
      description={releaseNote[locale]}
      action={
        !state ? (
          <SkeletonBlock className="h-4 w-36" />
        ) : (
          <span className="break-all text-sm font-medium text-foreground">
            {interpolate(t.settings.updates.current, {
              version: `${DIFY_APPS_BRAND} ${state.currentVersion || "—"}`,
            })}
          </span>
        )
      }
    >
      <SettingsToggleRow
        checked={banners.enabled}
        onChange={banners.setEnabled}
        label={security.showBanners}
        description={security.bannerDescription}
      />
    </SettingsSection>
  );
}
