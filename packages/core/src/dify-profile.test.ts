import { describe, expect, it } from "vitest";
import {
  DIFY_DISABLED_MODULES,
  DIFY_RETIRED_DASHBOARD_ROUTES,
  isDifyAuditCategoryEnabled,
  isDifyCloudProviderEnabled,
  isDifyContainerComponentEnabled,
  isDifyModuleEnabled,
} from "./index";

describe("Dify Apps product profile", () => {
  it("disables the retired modules, including their separate route registrations", () => {
    const retired = [
      "actions", "actions-oidc", "actions-runtime", "assistant", "assistant-agents",
      "assistant-automations", "billing", "billing-local", "billing-plans", "chat-apps",
      "cloud", "cloud-local", "cloud-saas", "cloud-support", "cloud-support-local",
      "jobs", "mail", "mail-server", "referrals",
    ];
    expect(DIFY_DISABLED_MODULES).toEqual(retired);
    expect(retired.filter(isDifyModuleEnabled)).toEqual([]);
    expect(["projects", "audit", "system", "updates", "cloudflare"].every(isDifyModuleEnabled)).toBe(true);
  });

  it("filters only the disabled identifiers in each capability", () => {
    expect(["edge", "mail"].filter(isDifyContainerComponentEnabled)).toEqual(["edge"]);
    expect(["billing", "deployments", "system"].filter(isDifyAuditCategoryEnabled)).toEqual(["deployments", "system"]);
    expect(["aws", "oblien", "gcp", "azure"].filter(isDifyCloudProviderEnabled)).toEqual(["aws", "gcp", "azure"]);
  });

  it("keeps the backup redirect distinct from the other retired pages", () => {
    const redirects = new Map<string, string>(DIFY_RETIRED_DASHBOARD_ROUTES);
    expect(redirects.size).toBe(16);
    expect(redirects.get("/resources")).toBe("/backups");
    for (const path of [
      "/emails", "/assistant", "/billing", "/referrals", "/support", "/actions", "/jobs",
      "/domains", "/scale", "/apps/new/mail", "/deploy/mail", "/cloud-billing",
      "/cloud-authorize", "/cloud-connect-callback", "/r",
    ]) {
      expect(redirects.get(path), path).toBe("/apps");
    }
  });
});
