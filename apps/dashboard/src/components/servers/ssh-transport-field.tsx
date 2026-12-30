"use client";

import { useId } from "react";
import { Icon } from "@repo/ui/icons";
import type { SshTransport } from "@repo/core";
import { useI18n } from "@/components/i18n-provider";
import { CustomSelect } from "@/components/ui/CustomSelect";
import type { Dictionary } from "@/i18n";

export function parseSshPort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 22;
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

export function sshHostField(
  transport: SshTransport,
  copy: Dictionary["servers"]["sshTransport"],
  directLabel: string,
) {
  if (transport === "cloudflare") return { label: copy.hostname, placeholder: "ssh.example.com" };
  if (transport === "tunnel") return { label: copy.tunnelHost, placeholder: "server.internal" };
  return { label: directLabel, placeholder: "123.45.67.89" };
}

export function SshTransportField({ value, onChange, disabled }: {
  value: SshTransport;
  onChange: (value: SshTransport) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const copy = t.servers.sshTransport;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-muted-foreground mb-1.5">{copy.label}</label>
      <CustomSelect
        id={id}
        aria-label={copy.label}
        variant="input"
        value={value}
        disabled={disabled}
        onChange={onChange}
        options={[
          { value: "direct", label: copy.direct, icon: <Icon name="server" className="size-4 text-muted-foreground" /> },
          { value: "cloudflare", label: "Cloudflare Access", icon: <Icon name="cloud" className="size-4 text-muted-foreground" /> },
          { value: "tunnel", label: copy.tunnel, icon: <Icon name="network" className="size-4 text-muted-foreground" /> },
        ]}
      />
      {value === "cloudflare" && (
        <p className="mt-2 text-xs text-muted-foreground">{copy.help}</p>
      )}
      {value === "tunnel" && (
        <p className="mt-2 break-words text-xs text-muted-foreground">{copy.tunnelHint}</p>
      )}
    </div>
  );
}
