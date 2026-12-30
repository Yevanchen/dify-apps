/** Product exclusions shared by the control plane, CLI and dashboard. */
export const DIFY_DISABLED_MODULES: readonly string[] = [
  "actions",
  "actions-oidc",
  "actions-runtime",
  "assistant",
  "assistant-agents",
  "assistant-automations",
  "billing",
  "billing-local",
  "billing-plans",
  "chat-apps",
  "cloud",
  "cloud-local",
  "cloud-saas",
  "cloud-support",
  "cloud-support-local",
  "jobs",
  "mail",
  "mail-server",
  "referrals",
];

export function isDifyModuleEnabled(id: string): boolean {
  return !DIFY_DISABLED_MODULES.includes(id);
}

export const DIFY_DISABLED_CONTAINER_COMPONENTS: readonly string[] = ["mail"];

export function isDifyContainerComponentEnabled(component: string): boolean {
  return !DIFY_DISABLED_CONTAINER_COMPONENTS.includes(component);
}

export const DIFY_DISABLED_AUDIT_CATEGORIES: readonly string[] = ["billing"];

export function isDifyAuditCategoryEnabled(category: string): boolean {
  return !DIFY_DISABLED_AUDIT_CATEGORIES.includes(category);
}

export const DIFY_DISABLED_CLOUD_PROVIDERS: readonly string[] = ["oblien"];

export function isDifyCloudProviderEnabled(provider: string): boolean {
  return !DIFY_DISABLED_CLOUD_PROVIDERS.includes(provider);
}

/** Dashboard path prefixes and their signed-in replacements. */
export const DIFY_RETIRED_DASHBOARD_ROUTES = [
  ["/resources", "/backups"],
  ["/emails", "/apps"],
  ["/assistant", "/apps"],
  ["/billing", "/apps"],
  ["/referrals", "/apps"],
  ["/support", "/apps"],
  ["/actions", "/apps"],
  ["/jobs", "/apps"],
  ["/domains", "/apps"],
  ["/scale", "/apps"],
  ["/apps/new/mail", "/apps"],
  ["/deploy/mail", "/apps"],
  ["/cloud-billing", "/apps"],
  ["/cloud-authorize", "/apps"],
  ["/cloud-connect-callback", "/apps"],
  ["/r", "/apps"],
] as const;
