/**
 * Product quick-tips shown on the dashboard home card.
 *
 * One is picked at RANDOM per mount (i.e. per visit to Home) whenever there's
 * no more urgent contextual nudge (connect GitHub / create your first project).
 *
 * Copy is TRANSLATION-BASED: each tip's `id` maps to an i18n entry at
 * `overview.homeTip.tips.<id>` → { text, label } (see the locale files). To add
 * a tip, add the `{ id, href }` here AND the matching copy under that key. Set
 * `selfHostedOnly` for guidance specific to self-hosting, such as SSH server
 * connections, so it's never shown on cloud.
 */
export interface ProductTip {
  /** i18n key under `overview.homeTip.tips.<id>` → { text, label }. */
  id: string;
  /** In-app destination the tip links to. */
  href: string;
  /** Hide guidance specific to self-hosting on Cloud installs. */
  selfHostedOnly?: boolean;
}

export const PRODUCT_TIPS: ProductTip[] = [
  { id: "envVars", href: "/apps" },
  { id: "customDomain", href: "/apps" },
  { id: "autoDeploy", href: "/settings" },
  { id: "rollback", href: "/deployments" },
  { id: "apps", href: "/library" },
  { id: "servers", href: "/servers", selfHostedOnly: true },
  { id: "backups", href: "/backups" },
  { id: "team", href: "/settings?tab=team" },
];
