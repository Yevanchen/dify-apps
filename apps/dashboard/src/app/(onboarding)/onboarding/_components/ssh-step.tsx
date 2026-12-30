"use client";

import { Icon as UiIcon } from "@repo/ui/icons";

import { useEffect, useRef, useState } from "react";
import { getApiOrigin } from "@/lib/api/urls";
import { useI18n } from "@/components/i18n-provider";
import { getApiErrorMessage, systemApi, type SshProbeInput } from "@/lib/api";
import { validateSshPayload } from "@repo/onboarding";
import type { SshPayload } from "@repo/onboarding";
import type { StepProps } from "./step-props";
import { parseSshPort, sshHostField, SshTransportField } from "@/components/servers/ssh-transport-field";

/* ── Inline SVGs matching old design ── */

export function SshStep({ state, onUpdate, onNext, onBack }: StepProps) {
  const { t } = useI18n();
  const [serverName, setServerName] = useState(state.ssh?.serverName ?? "");
  const [host, setHost] = useState(state.ssh?.host ?? "");
  const [sshTransport, setSshTransport] = useState<"direct" | "cloudflare" | "tunnel">(state.ssh?.sshTransport ?? "direct");
  const [user, setUser] = useState(state.ssh?.user ?? "root");
  const [method, setMethod] = useState<"password" | "key" | "agent">(
    (state.ssh?.method as "password" | "key" | "agent") ?? "password",
  );
  const [password, setPassword] = useState(state.ssh?.password ?? "");
  const [keyPath, setKeyPath] = useState(state.ssh?.keyPath ?? "");
  const [passphrase, setPassphrase] = useState(state.ssh?.passphrase ?? "");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [port, setPort] = useState(String(state.ssh?.port ?? ""));
  const [jumpHost, setJumpHost] = useState(sshTransport === "direct" ? state.ssh?.jumpHost ?? "" : "");
  const [sshArgs, setSshArgs] = useState(state.ssh?.sshArgs ?? "");
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testOk, setTestOk] = useState(false);
  const mounted = useRef(true);
  const testSeq = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const invalidateTest = () => {
    testSeq.current += 1;
    setTestOk(false);
    setTesting(false);
    setError(null);
  };
  const hostField = sshHostField(sshTransport, t.servers.sshTransport, t.onboarding.ssh.serverIpLabel);
  // Native SSH-key file picker is Electron-only (no filesystem access on web).
  // Detect the bridge after mount to avoid an SSR/hydration mismatch.
  const [canBrowseKey, setCanBrowseKey] = useState(false);
  useEffect(() => {
    setCanBrowseKey(
      !!(window as { desktop?: { onboarding?: { browseFile?: () => Promise<string | null> } } })
        .desktop?.onboarding?.browseFile,
    );
  }, []);

  async function handleBrowseKey() {
    const bridge = (window as { desktop?: { onboarding?: { browseFile?: () => Promise<string | null> } } })
      .desktop?.onboarding?.browseFile;
    const picked = await bridge?.();
    if (picked) {
      setKeyPath(picked);
      invalidateTest();
    }
  }

  async function handleTest() {
    const trimmedHost = host.trim();
    if (!trimmedHost) {
      setError(t.onboarding.ssh.testFailed);
      return;
    }
    const parsedPort = sshTransport === "cloudflare" ? 22 : parseSshPort(port);
    if (parsedPort === null) {
      setError(t.servers.form.toastInvalidPort);
      return;
    }
    const reqSeq = ++testSeq.current;
    setTesting(true);
    setTestOk(false);
    setError(null);
    try {
      const payload: SshProbeInput = {
        sshHost: trimmedHost,
        sshPort: parsedPort,
        sshUser: user.trim() || "root",
        sshAuthMethod: method,
        sshTransport,
      };
      if (method === "password") payload.sshPassword = password;
      if (method === "key") {
        if (keyPath.trim()) payload.sshKeyPath = keyPath.trim();
        if (passphrase) payload.sshKeyPassphrase = passphrase;
      }
      if (jumpHost.trim()) payload.sshJumpHost = jumpHost.trim();
      if (sshArgs.trim()) payload.sshArgs = sshArgs.trim();

      const res = await systemApi.onboardingTestConnection(payload);
      if (!mounted.current || testSeq.current !== reqSeq) return;
      if (res.ok) setTestOk(true);
      else setError(res.message || t.onboarding.ssh.testFailed);
    } catch (err) {
      if (!mounted.current || testSeq.current !== reqSeq) return;
      // Non-2xx (auth failure 400 / unreachable 502) surface as thrown ApiErrors.
      setError(getApiErrorMessage(err, t.onboarding.ssh.testFailed));
    } finally {
      if (mounted.current && testSeq.current === reqSeq) setTesting(false);
    }
  }

  function handleSubmit() {
    const trimmedHost = host.trim();
    const parsedPort = sshTransport === "cloudflare" ? 22 : parseSshPort(port);
    if (parsedPort === null) {
      setError(t.servers.form.toastInvalidPort);
      return;
    }

    const payload: SshPayload = {
      host: trimmedHost,
      user: user.trim() || "root",
      method,
      sshTransport,
    };
    if (serverName.trim()) payload.serverName = serverName.trim();
    if (method === "password") payload.password = password;
    if (method === "key") {
      payload.keyPath = keyPath.trim();
      if (passphrase) payload.passphrase = passphrase;
    }
    if (sshTransport !== "cloudflare" && parsedPort !== 22) payload.port = parsedPort;
    if (jumpHost.trim()) payload.jumpHost = jumpHost.trim();
    if (sshArgs.trim()) payload.sshArgs = sshArgs.trim();

    const validationErr = validateSshPayload(payload);
    if (validationErr) {
      setError(validationErr);
      return;
    }

    onUpdate({
      ssh: payload,
      apiUrl: getApiOrigin(),
      dashboardUrl: window.location.origin,
    });
    setError(null);
    onNext();
  }

  return (
    <div className="ob-screen">
      <div className="ob-screen-inner">
        {onBack && (
          <button className="ob-btn-back" aria-label={t.onboarding.common.goBack} onClick={onBack}>
            <UiIcon name="arrow-left" size={18} className="rtl:rotate-180" />
          </button>
        )}

        <div className="ob-card-icon ob-card-icon--center">
          <UiIcon name="server" size={24} />
        </div>

        <h2>{t.onboarding.ssh.title}</h2>
        <p className="ob-subtitle">
          {t.onboarding.ssh.subtitleLine1}<br/>
          {t.onboarding.ssh.subtitleLine2}
        </p>

        <div className="ob-form-group">
          <label htmlFor="ob-server-name">{t.onboarding.ssh.serverNameLabel}</label>
          <input
            id="ob-server-name"
            type="text"
            value={serverName}
            onChange={(e) => setServerName(e.target.value)}
            placeholder={t.onboarding.ssh.serverNamePlaceholder}
            spellCheck={false}
            autoComplete="off"
          />
        </div>

        <div className="ob-form-group">
          <SshTransportField value={sshTransport} disabled={testing} onChange={(value) => {
            setSshTransport(value);
            if (value !== "direct") setJumpHost("");
            invalidateTest();
          }} />
        </div>

        <div className="ob-form-group">
          <label htmlFor="ob-server-ip">{hostField.label}</label>
          <input
            id="ob-server-ip"
            type="text"
            value={host}
            onChange={(e) => { setHost(e.target.value); invalidateTest(); }}
            onKeyDown={(e) => e.key === "Enter" && handleSubmit()}
            placeholder={hostField.placeholder}
            spellCheck={false}
            autoComplete="off"
          />
        </div>

        <div className="ob-form-group">
          <label htmlFor="ob-server-user">{t.onboarding.ssh.usernameLabel}</label>
          <input
            id="ob-server-user"
            type="text"
            value={user}
            onChange={(e) => { setUser(e.target.value); invalidateTest(); }}
            placeholder="root"
            spellCheck={false}
            autoComplete="off"
          />
        </div>

        {/* Auth method toggle */}
        <div className="ob-auth-toggle">
          <button
            type="button"
            className={`ob-auth-tab${method === "password" ? " active" : ""}`}
            onClick={() => { setMethod("password"); invalidateTest(); }}
          >
            {t.onboarding.ssh.methodPassword}
          </button>
          <button
            type="button"
            className={`ob-auth-tab${method === "key" ? " active" : ""}`}
            onClick={() => { setMethod("key"); invalidateTest(); }}
          >
            {t.onboarding.ssh.methodKey}
          </button>
          <button
            type="button"
            className={`ob-auth-tab${method === "agent" ? " active" : ""}`}
            onClick={() => { setMethod("agent"); invalidateTest(); }}
          >
            {t.onboarding.ssh.methodAgent}
          </button>
        </div>

        {/* Agent panel */}
        {method === "agent" && (
          <p className="ob-auth-hint">
            {t.onboarding.ssh.agentHint}
          </p>
        )}

        {/* Password panel */}
        {method === "password" && (
          <div className="ob-form-group">
            <label htmlFor="ob-server-password">{t.onboarding.ssh.passwordLabel}</label>
            <input
              id="ob-server-password"
              type="password"
              value={password}
              onChange={(e) => { setPassword(e.target.value); invalidateTest(); }}
              onKeyDown={(e) => e.key === "Enter" && handleSubmit()}
              placeholder={t.onboarding.ssh.passwordPlaceholder}
              autoComplete="off"
            />
          </div>
        )}

        {/* Key panel */}
        {method === "key" && (
          <>
            <div className="ob-form-group">
              <label htmlFor="ob-key-path">{t.onboarding.ssh.keyPathLabel}</label>
              <div className="ob-input-with-btn">
                <input
                  id="ob-key-path"
                  type="text"
                  value={keyPath}
                  onChange={(e) => { setKeyPath(e.target.value); invalidateTest(); }}
                  placeholder="~/.ssh/id_rsa"
                  spellCheck={false}
                  autoComplete="off"
                />
                {canBrowseKey && (
                  <button type="button" className="ob-btn-browse" onClick={handleBrowseKey}>
                    {t.onboarding.ssh.browse}
                  </button>
                )}
              </div>
            </div>
            <div className="ob-form-group">
              <label htmlFor="ob-key-passphrase">
                {t.onboarding.ssh.passphraseLabel} <span className="ob-label-hint">{t.onboarding.common.optional}</span>
              </label>
              <input
                id="ob-key-passphrase"
                type="password"
                value={passphrase}
                onChange={(e) => { setPassphrase(e.target.value); invalidateTest(); }}
                placeholder={t.onboarding.ssh.passphrasePlaceholder}
                autoComplete="off"
              />
            </div>
          </>
        )}

        {/* Advanced toggle */}
        <button
          type="button"
          className={`ob-btn-advanced${showAdvanced ? " open" : ""}`}
          onClick={() => setShowAdvanced(!showAdvanced)}
        >
          <UiIcon name="chevron-down" size={14} className="ob-chevron" />
          {t.onboarding.ssh.advanced}
        </button>

        <div className={`ob-advanced-panel${showAdvanced ? " open" : ""}`}>
          {sshTransport !== "cloudflare" && <div className={sshTransport === "direct" ? "ob-advanced-grid" : undefined}>
            <div className="ob-form-group">
              <label htmlFor="ob-ssh-port">{t.onboarding.ssh.sshPortLabel}</label>
              <input
                id="ob-ssh-port"
                type="text"
                value={port}
                onChange={(e) => { setPort(e.target.value); invalidateTest(); }}
                placeholder="22"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            {sshTransport === "direct" && <div className="ob-form-group">
              <label htmlFor="ob-jump-host">
                {t.onboarding.ssh.jumpHostLabel} <span className="ob-label-hint">{t.onboarding.common.optional}</span>
              </label>
              <input
                id="ob-jump-host"
                type="text"
                value={jumpHost}
                onChange={(e) => { setJumpHost(e.target.value); invalidateTest(); }}
                placeholder="user@bastion.example.com"
                spellCheck={false}
                autoComplete="off"
              />
            </div>}
          </div>}
          <div className="ob-form-group">
            <label htmlFor="ob-ssh-args">
              {t.onboarding.ssh.extraArgsLabel} <span className="ob-label-hint">{t.onboarding.common.optional}</span>
            </label>
            <input
              id="ob-ssh-args"
              type="text"
              value={sshArgs}
              onChange={(e) => { setSshArgs(e.target.value); invalidateTest(); }}
              placeholder="-o ConnectTimeout=30"
              spellCheck={false}
              autoComplete="off"
            />
          </div>
        </div>

        {error && (
          <div className="ob-status-message error">{error}</div>
        )}
        {testOk && !error && (
          <div className="ob-status-message success">{t.onboarding.ssh.connected}</div>
        )}

        <button
          type="button"
          className={`ob-btn-secondary${testOk ? " is-ok" : ""}`}
          onClick={handleTest}
          disabled={testing || !host.trim()}
        >
          {testing ? t.onboarding.ssh.testing : testOk ? t.onboarding.ssh.connected : t.onboarding.ssh.testConnection}
        </button>

        <button className="ob-btn-primary" onClick={handleSubmit}>
          {t.onboarding.ssh.submit}
        </button>
      </div>
    </div>
  );
}
