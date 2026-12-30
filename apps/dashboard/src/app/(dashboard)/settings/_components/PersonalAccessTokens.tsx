"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import React, { useCallback, useEffect, useId, useState } from "react";
import { grantableTypesForMode } from "@repo/core";
import { isProjectCreateGrant, LEVEL_PERMISSIONS } from "@/components/permissions/mcp-access-templates";
import { ResourcePicker } from "@/components/permissions/ResourcePicker";
import { CopyRefusedModal } from "@/components/shared/CopyRefusedModal";
import { WarningCallout } from "@/components/shared/WarningCallout";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/Tabs";
import { useCopyWithFallback } from "@/hooks/useCopyWithFallback";
import { SettingsSection } from "./SettingsSection";
import {
  projectsApi,
  tokensApi,
  getApiErrorMessage,
  type AccessToken,
  type PickerGrant,
  type ResourceType,
} from "@/lib/api";
import { getApiRequestScopeVersion } from "@/lib/api/client";
import { getMcpEndpointUrl } from "@/lib/api/urls";
import { cn } from "@/lib/utils";
import { AccessEditorModal } from "./AccessEditorModal";
import { useModal } from "@/context/ModalContext";
import { useToast } from "@/context/ToastContext";
import { usePlatform } from "@/context/PlatformContext";
import { useI18n, interpolate } from "@/components/i18n-provider";

const PROJECT_PRESETS = {
  read: LEVEL_PERMISSIONS.view,
  preview: ["read", "deployments:trigger"],
  promote: LEVEL_PERMISSIONS.manage,
  destructive: LEVEL_PERMISSIONS.full,
} satisfies Record<string, PickerGrant["permissions"]>;
type ProjectPreset = keyof typeof PROJECT_PRESETS;

const EXPIRY_OPTIONS = [
  { days: 0 },
  { days: 30 },
  { days: 90 },
  { days: 365 },
] as const;

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

const FORMATS = ["raw", "mcp", "curl"] as const;
type TokenFormat = (typeof FORMATS)[number];

function tokenSnippet(token: string, format: TokenFormat) {
  if (format === "raw") return token;
  const url = getMcpEndpointUrl();
  if (format === "curl")
    return `curl -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' ${url}`;
  return JSON.stringify({
    mcpServers: {
      "dify-apps": { url, headers: { Authorization: `Bearer ${token}` } },
    },
  }, null, 2);
}

// Each mint mounts a fresh reveal. Dismissing it drops the snippet, the fallback
// and any pending copy feedback together.
function TokenReveal({ token, onDismiss }: { token: string; onDismiss: () => void }) {
  const { t } = useI18n();
  const { tokens, common } = t.settings;
  const { formatSwitcher, copyGuard } = tokens;
  const id = useId();
  const [format, setFormat] = useState<TokenFormat>("raw");
  const [hasCopiedOnce, setHasCopiedOnce] = useState(false);
  const [showGuard, setShowGuard] = useState(false);
  const [copiedFormat, setCopiedFormat] = useState<TokenFormat | null>(null);
  const { copy, copyRefusedProps } = useCopyWithFallback();
  const snippet = tokenSnippet(token, format);
  const copied = copiedFormat === format;

  useEffect(() => {
    if (!copiedFormat) return;
    const timer = setTimeout(() => setCopiedFormat(null), 1500);
    return () => clearTimeout(timer);
  }, [copiedFormat]);

  const copySnippet = async () => {
    setCopiedFormat(null);
    if (await copy(snippet)) {
      setHasCopiedOnce(true);
      setCopiedFormat(format);
      setShowGuard(false);
    }
  };

  return (
    <div className="mb-4 min-w-0 space-y-3 rounded-xl border border-primary/30 bg-primary/[0.04] p-4">
      <div>
        <p className="mb-1 text-sm font-medium text-foreground">{tokens.copyNow}</p>
        <p className="text-xs text-muted-foreground">{tokens.onlyTime}</p>
      </div>
      <Tabs
        idPrefix={id}
        ariaLabel={formatSwitcher.label}
        tabs={FORMATS.map(key => ({ key, label: formatSwitcher[key] }))}
        value={format}
        onChange={setFormat}
        variant="pills"
        size="sm"
      />
      {FORMATS.map(key => (
        <div
          key={key}
          role="tabpanel"
          id={`${id}-panel-${key}`}
          aria-labelledby={`${id}-tab-${key}`}
          hidden={format !== key}
          tabIndex={0}
          className="rounded-lg bg-muted px-3 py-2 focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          {format === key && (
            <pre dir="ltr" className="overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
              <code>{snippet}</code>
            </pre>
          )}
        </div>
      ))}
      {showGuard ? (
        <WarningCallout
          title={<span role="alert">{copyGuard.warning}</span>}
          actions={
            <>
              <Button autoFocus type="button" size="sm" onClick={copySnippet}>
                <UiIcon name="copy" />{copyGuard.copy}
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-auto whitespace-normal" onClick={onDismiss}>
                {copyGuard.dismiss}
              </Button>
            </>
          }
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={copySnippet} aria-live="polite">
            <UiIcon name={copied ? "check" : "copy"} />
            {copied ? common.copied : common.copy}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => hasCopiedOnce ? onDismiss() : setShowGuard(true)}>
            {common.done}
          </Button>
        </div>
      )}
      <CopyRefusedModal {...copyRefusedProps} />
    </div>
  );
}

const DAY_MS = 86_400_000;
const badgeClass = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium";

function ExpiryBadge({ expiresAt, now }: { expiresAt: number | null; now: number }) {
  const { t } = useI18n();
  const labels = t.settings.tokens.expiryStatus;
  const days = expiresAt === null ? null : Math.ceil((expiresAt - now) / DAY_MS);
  const expired = days !== null && days <= 0;
  const soon = days !== null && days > 0 && days <= 14;
  return (
    <span className={cn(
      badgeClass,
      expired ? "bg-danger-bg text-danger" : soon ? "bg-warning-bg text-warning" : "bg-muted text-muted-foreground",
    )}>
      {soon && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />}
      {days === null ? labels.never : expired ? labels.expired : interpolate(labels.expiresIn, { days })}
    </span>
  );
}

export function PersonalAccessTokens() {
  const { showToast } = useToast();
  const { showModal, hideModal } = useModal();
  const { t, locale } = useI18n();
  const expiryOptionLabel = (days: number) =>
    days === 30
      ? t.settings.tokens.expiry.days30
      : days === 90
        ? t.settings.tokens.expiry.days90
        : days === 365
          ? t.settings.tokens.expiry.year1
          : t.settings.tokens.expiry.none;
  const [tokens, setTokens] = useState<AccessToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [expiryDays, setExpiryDays] = useState(0);
  // Resource scope: when enabled the token is limited to `scopeGrants`.
  const [scopeEnabled, setScopeEnabled] = useState(false);
  const [scopeGrants, setScopeGrants] = useState<PickerGrant[]>([]);
  const [preset, setPreset] = useState<ProjectPreset | null>(null);
  const presets = t.settings.tokens.presets;

  const accessLabel = () => {
    if (readOnly) return t.settings.tokens.readOnly;
    if (preset) return presets[preset].label;
    return scopeEnabled ? t.misc.mcpAuthorize.tplCustomTitle : t.settings.tokens.summary.inheritsRole;
  };

  const scopeLabel = () => {
    const copy = t.settings.tokens;
    // The picker retains selections while scoping is off.
    if (!scopeEnabled) return copy.summary.unrestrictedResources;
    const count = scopeGrants.length;
    if (!count) return copy.noResourcesSelected;
    // A wildcard may cover a whole type or grant project creation.
    if (count === 1 && !readOnly && isProjectCreateGrant(scopeGrants[0])) {
      return t.misc.mcpAuthorize.createProjectsTitle;
    }
    if (scopeGrants.some(grant => grant.resourceId === "*")) return copy.badgeScoped;
    const values = { count: count.toLocaleString(locale) };
    if (scopeGrants.every(grant => grant.resourceType === "project")) {
      const { projectCountOne, projectCountOther } = t.dashboard.home;
      return interpolate(count === 1 ? projectCountOne : projectCountOther, values);
    }
    return interpolate(count === 1 ? copy.resourcesSelectedOne : copy.resourcesSelectedMany, values);
  };

  const applyPreset = (key: ProjectPreset) => {
    setPreset(key);
    setReadOnly(key === "read");
    setScopeEnabled(true);
    setScopeGrants(grants => (scopeEnabled ? grants : [])
      .filter(grant => grant.resourceType === "project" && grant.resourceId !== "*")
      .map(grant => ({ ...grant, permissions: PROJECT_PRESETS[key] })));
  };

  // The one-time plaintext token, shown until dismissed.
  const [newToken, setNewToken] = useState<string | null>(null);

  const { selfHosted } = usePlatform();
  const availableTypes: ResourceType[] = grantableTypesForMode(selfHosted);

  // Open the shared grant picker (blurred, centered) to set the token's scope.
  const openScopePicker = () => {
    let id = "";
    id = showModal({
      // Same wide shell as the member-grants editor — one row per resource with
      // its permission chips inline (see ResourcePicker).
      maxWidth: "min(94vw, 900px)",
      showCloseButton: false,
      customContent: (
        <AccessEditorModal
          title={t.settings.tokens.scopePicker.title}
          subtitle={t.settings.tokens.scopePicker.subtitle}
          initial={scopeGrants}
          availableTypes={availableTypes}
          saveLabel={t.settings.tokens.scopePicker.saveLabel}
          // A token: read-only and the create capability both apply, and the project
          // wildcard must be suppressed — the mint refuses any non-create
          // {project,"*"} grant, so offering it was a guaranteed 400.
          show={{ templates: false, readOnlySwitch: false, createCapability: true }}
          onSave={(grants) => {
            setPreset(null);
            setScopeGrants(grants);
          }}
          onClose={() => hideModal(id)}
        />
      ),
    });
  };

  const refresh = useCallback(async () => {
    try {
      const res = await tokensApi.list();
      setTokens(res?.data ?? []);
    } catch (err) {
      showToast(getApiErrorMessage(err, t.settings.tokens.toast.loadFailed), "error", t.settings.common.toast.accessTokens);
    } finally {
      setLoading(false);
    }
  }, [showToast, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreate = async () => {
    if (!name.trim()) {
      showToast(t.settings.tokens.toast.giveName, "error", t.settings.common.toast.accessTokens);
      return;
    }
    if (scopeEnabled && scopeGrants.length === 0) {
      showToast(t.settings.tokens.toast.pickResource, "error", t.settings.common.toast.accessTokens);
      return;
    }
    const scope = getApiRequestScopeVersion();
    setCreating(true);
    try {
      // Deployment triggers are project-wide. Check the actual runtime before granting preview access.
      if (preset === "preview") {
        for (const grant of scopeGrants) {
          const { data } = await projectsApi.getEnvironments(grant.resourceId);
          if (scope !== getApiRequestScopeVersion()) return;
          if (!data?.some(env => env.id === grant.resourceId && env.type === "preview")) {
            throw new Error(presets.previewOnly);
          }
        }
      }
      // Scope intent is stated, not inferred: the guard above already rejects
      // "scoped but nothing picked", so reaching here with no grants means the
      // user left scoping off and really does want a full-access token.
      const wantScoped = scopeEnabled && scopeGrants.length > 0;
      const res = await tokensApi.create({
        name: name.trim(),
        readOnly,
        ...(expiryDays > 0 ? { expiresInDays: expiryDays } : {}),
        ...(wantScoped ? { grants: scopeGrants } : { fullAccess: true }),
      });
      if (scope !== getApiRequestScopeVersion()) return;
      setNewToken(res.data.token);
      setShowForm(false);
      setName("");
      setReadOnly(false);
      setExpiryDays(0);
      setScopeEnabled(false);
      setPreset(null);
      setScopeGrants([]);
      await refresh();
    } catch (err) {
      showToast(getApiErrorMessage(err, t.settings.tokens.toast.createFailed), "error", t.settings.common.toast.accessTokens);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string, tokenName: string) => {
    try {
      await tokensApi.revoke(id);
      showToast(interpolate(t.settings.tokens.toast.revoked, { name: tokenName }), "success", t.settings.common.toast.accessTokens);
      await refresh();
    } catch (err) {
      showToast(getApiErrorMessage(err, t.settings.tokens.toast.revokeFailed), "error", t.settings.common.toast.accessTokens);
    }
  };

  const now = Date.now();
  const active = tokens
    .filter(tok => !tok.revokedAt)
    .map(tok => ({ tok, expiresAt: tok.expiresAt ? Date.parse(tok.expiresAt) : null }))
    .sort((a, b) => (a.expiresAt ?? Number.MAX_SAFE_INTEGER) - (b.expiresAt ?? Number.MAX_SAFE_INTEGER));

  return (
    <SettingsSection
      icon={"key"}
      title={t.settings.tokens.title}
      description={t.settings.tokens.description}
    >
      {/* What a token can actually do — set expectations honestly */}
      <div className="mb-4 flex gap-2.5 rounded-xl border border-border/50 bg-muted/30 p-3">
        <UiIcon name="shield-check" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="text-xs leading-relaxed text-muted-foreground">
          {t.settings.tokens.explainer1} <span className="font-medium text-foreground">{t.settings.tokens.explainerActsAsYou}</span> {t.settings.tokens.explainer2}{" "}
          <span className="font-medium text-foreground">{t.settings.tokens.explainerReadOnly}</span> {t.settings.tokens.explainer3}{" "}
          <span className="font-medium text-foreground">{t.settings.tokens.explainerLimit}</span> {t.settings.tokens.explainer4}
        </div>
      </div>

      {/* Finish this reveal before another mint can replace the one-time secret. */}
      {newToken ? (
        <TokenReveal token={newToken} onDismiss={() => setNewToken(null)} />
      ) : showForm ? (
        <fieldset disabled={creating} className="mb-4 min-w-0 rounded-xl border border-border/50 p-4 space-y-3">
          <input
            type="text"
            aria-label={t.settings.tokens.namePlaceholder}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t.settings.tokens.namePlaceholder}
            className="w-full px-3 py-2 bg-muted/30 border border-border/50 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          <fieldset className="min-w-0 space-y-2">
            <legend className="text-sm font-medium">{presets.title}</legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(PROJECT_PRESETS) as ProjectPreset[]).map(key => (
                <Button key={key} type="button" size="sm" variant={preset === key ? "default" : "secondary"}
                  aria-pressed={preset === key} onClick={() => applyPreset(key)}>
                  {presets[key].label}
                </Button>
              ))}
            </div>
            {preset && (
              <>
                <p className="text-xs text-muted-foreground">{presets[preset].description}</p>
                <ResourcePicker
                  fixedType="project"
                  fixedPermissions
                  defaultPermissions={PROJECT_PRESETS[preset]}
                  suppressWildcardTypes={["project"]}
                  value={scopeGrants}
                  onChange={setScopeGrants}
                />
              </>
            )}
          </fieldset>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={!!preset}
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                className="size-4 rounded border-border/60"
              />
              {t.settings.tokens.readOnly}
            </label>
            <select
              aria-label={t.settings.tokens.expiry.label}
              value={expiryDays}
              onChange={(e) => setExpiryDays(Number(e.target.value))}
              className="px-3 py-1.5 bg-muted/30 border border-border/50 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.days} value={o.days}>{expiryOptionLabel(o.days)}</option>
              ))}
            </select>
          </div>

          {/* Resource scope */}
          <div className="rounded-lg border border-border/50 bg-muted/[0.04] p-3">
            <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={!!preset}
                checked={scopeEnabled}
                onChange={(e) => setScopeEnabled(e.target.checked)}
                className="size-4 rounded border-border/60"
              />
              <UiIcon name="lock" className="size-3.5 text-muted-foreground" />
              {t.settings.tokens.limitToResources}
            </label>
            {scopeEnabled && (
              <button
                type="button"
                onClick={openScopePicker}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-transparent px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted/40 transition-colors"
              >
                <UiIcon aria-hidden name="sliders" className="size-3.5" />
                {preset ? t.settings.appearance.customize : t.settings.tokens.chooseResources}
              </button>
            )}
          </div>

          <p role="status" aria-atomic="true" className="text-xs font-medium tabular-nums text-foreground">
            {accessLabel()} · {scopeLabel()} · {expiryDays ? expiryOptionLabel(expiryDays) : t.settings.tokens.expiryStatus.never}
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCreate}
              disabled={!!preset && !scopeGrants.length}
              className="inline-flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground text-sm font-medium rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50"
            >
              {creating ? <UiIcon name="spinner" className="size-4 animate-spin" /> : <UiIcon name="plus" className="size-4" />}
              {t.settings.tokens.createToken}
            </button>
            <button
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              {t.settings.common.cancel}
            </button>
          </div>
        </fieldset>
      ) : (
        <button
          onClick={() => setShowForm(true)}
          className="mb-4 inline-flex items-center gap-2 px-4 py-2 bg-muted/50 text-foreground text-sm font-medium rounded-lg hover:bg-muted transition-colors"
        >
          <UiIcon name="plus" className="size-4" />
          {t.settings.tokens.newToken}
        </button>
      )}

      {/* Token list */}
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-3">
          <UiIcon name="spinner" className="size-4 animate-spin" /> {t.settings.tokens.loading}
        </div>
      ) : active.length === 0 ? (
        <p className="text-sm text-muted-foreground py-2">{t.settings.tokens.noActive}</p>
      ) : (
        <div className="divide-y divide-border/50">
          {active.map(({ tok, expiresAt }) => (
            <div key={tok.id} className="flex items-center gap-3 py-3">
              <UiIcon name="key" className="size-4 text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-foreground truncate">{tok.name}</p>
                  <span className={cn(badgeClass, tok.scoped ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>
                    {tok.scoped && <UiIcon aria-hidden name="lock" className="size-3" />}
                    {tok.scoped ? t.settings.tokens.badgeScoped : t.settings.tokens.badgeUnrestricted}
                  </span>
                  {tok.readOnly && (
                    <span className={cn(badgeClass, "bg-muted text-muted-foreground")}>
                      <UiIcon aria-hidden name="shield-check" className="size-3" />
                      {t.settings.tokens.badgeReadOnly}
                    </span>
                  )}
                  <ExpiryBadge expiresAt={expiresAt} now={now} />
                </div>
                <p className="text-xs text-muted-foreground font-mono">
                  {tok.tokenPrefix}…
                  <span className="font-sans">{interpolate(
                    tok.expiresAt ? t.settings.tokens.metaLine : t.settings.tokens.expiryStatus.lastUsedOnly,
                    { lastUsed: fmtDate(tok.lastUsedAt), expires: fmtDate(tok.expiresAt) },
                  )}</span>
                  {tok.useCount > 0 && (
                    <span className="font-sans">
                      {interpolate(
                        tok.useCount === 1 ? t.settings.tokens.callsOne : t.settings.tokens.callsMany,
                        { count: tok.useCount.toLocaleString() },
                      )}
                    </span>
                  )}
                </p>
              </div>
              <button
                onClick={() => void handleRevoke(tok.id, tok.name)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border/50 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-danger hover:border-danger-border transition-colors"
              >
                <UiIcon name="trash" className="size-3.5" />
                {t.settings.tokens.revoke}
              </button>
            </div>
          ))}
        </div>
      )}
    </SettingsSection>
  );
}
