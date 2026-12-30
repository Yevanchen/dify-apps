"use client";

import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import type { CloudCapability } from "@repo/core";
import { useSession } from "@/lib/auth-client";
import { defaultDomainType } from "@/lib/default-domain-type";
import { setApiResourceScope } from "@/lib/api/client";
import { clearProjectEndpointCaches } from "@/hooks/useProjectEndpoints";
import { useHostedServices } from "@/hooks/useHostedServices";
import { useI18n } from "@/components/i18n-provider";
import { useToast } from "@/context/ToastContext";
import type { CloudRequirementPrompt } from "./cloud/capability-copy";
import { CloudResourceContext } from "./CloudResourceContext";

interface CloudUser {
  id?: string;
  organizationId?: string;
  name: string;
  email: string;
  image?: string | null;
}

interface CloudState {
  connected: boolean;
  /** Cloud user info (available when connected) */
  cloudUser: CloudUser | null;
  /** Whether the initial status check is in flight */
  loading: boolean;
  /** Whether a connect flow is in progress */
  connecting: boolean;
  /** Legacy callers still guard managed destinations with this check. */
  requireCloud: (
    capability: CloudCapability | CloudRequirementPrompt,
    vars?: { domain?: string },
  ) => Promise<boolean>;
  startConnect: () => void;
  refresh: () => Promise<void>;
  setConnected: (v: boolean) => void;
}

/* ------------------------------------------------------------------ */
/*  Context                                                           */
/* ------------------------------------------------------------------ */

const CloudContext = createContext<CloudState | undefined>(undefined);

export function useCloud() {
  const ctx = useContext(CloudContext);
  if (!ctx) throw new Error("useCloud must be used within CloudProvider");
  return ctx;
}

/** {@link defaultDomainType} for components — reads the live Cloud connection. */
export function useDefaultDomainType(): "free" | "custom" {
  return defaultDomainType(useCloud().connected);
}

/* ------------------------------------------------------------------ */
/*  Provider                                                          */
/* ------------------------------------------------------------------ */

/** Self-hosted installations use their own credentials and servers. Preserve
 * resource isolation across account changes without probing a SaaS account. */
export function CloudProvider({ children }: { children: ReactNode }) {
  const hosted = useHostedServices();
  const { data: session } = useSession();
  const { t } = useI18n();
  const { showToast } = useToast();
  const resourceKey = `${session?.user.id ?? "local"}:${session?.session.activeOrganizationId ?? ""}:${hosted ? "native" : "disconnected"}`;

  useLayoutEffect(() => {
    setApiResourceScope(resourceKey);
    clearProjectEndpointCaches();
  }, [resourceKey]);

  const value = useMemo<CloudState>(() => ({
    connected: hosted,
    cloudUser: null,
    loading: false,
    connecting: false,
    requireCloud: async () => {
      if (!hosted) showToast(t.dashboard.controlPlane.selfHostedDeployment, "info");
      return hosted;
    },
    // Compatibility with separate hosted and mail screens. No account handoff here.
    startConnect: () => {},
    refresh: async () => {},
    setConnected: () => {},
  }), [hosted, showToast, t]);

  return (
    <CloudContext.Provider value={value}>
      <CloudResourceContext.Provider value={resourceKey}>
        {children}
      </CloudResourceContext.Provider>
    </CloudContext.Provider>
  );
}
