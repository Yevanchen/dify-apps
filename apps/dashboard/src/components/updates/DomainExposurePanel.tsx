"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { domainExposureRisk, type SecurityExposureOverview } from "@repo/contracts";
import { Icon } from "@repo/ui/icons";
import { interpolate, useI18n } from "@/components/i18n-provider";
import { Tabs } from "@/components/ui/Tabs";
import { cn } from "@/lib/utils";

type Filter = "all" | "public" | "tls" | "protected";

export function DomainExposurePanel({ exposure }: { exposure: SecurityExposureOverview }) {
  const { t, locale } = useI18n();
  const copy = t.projectSettings.domainExposure;
  const { ssl, route, status, overview } = t.projectSettings.domains;
  const id = useId();
  const [filter, setFilter] = useState<Filter>("all");
  const now = Date.now();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const environments: Record<string, string> = copy.environment;
  const tlsStatuses: Record<string, string> = { ...ssl, none: ssl.inactive };
  const rows = exposure.domains.map((item) => ({ item, ...domainExposureRisk(item, now) }));
  const tlsCount = rows.filter((row) => row.tlsAttention).length;
  const visible = rows.filter(({ item, publicProduction, tlsAttention }) => {
    switch (filter) {
      case "public":
        return publicProduction;
      case "tls":
        return tlsAttention;
      case "protected":
        return item.protection !== "public";
      case "all":
        return true;
    }
  });
  const metrics = [
    { label: copy.total, count: rows.length },
    {
      label: copy.publicProduction,
      count: exposure.publicProductionCount,
      tone: "bg-warning-bg text-warning",
    },
    {
      label: copy.tlsAttention,
      count: tlsCount,
      tone: exposure.invalidTlsCount ? "bg-danger-bg text-danger" : "bg-warning-bg text-warning",
    },
    { label: copy.protected, count: exposure.protectedCount },
  ];
  const protection = {
    forward_auth: copy.forwardAuth,
    password: copy.password,
    public: route.public,
  };

  return (
    <section
      aria-labelledby={id}
      className="min-w-0 overflow-hidden rounded-2xl bg-card text-foreground"
    >
      <div className="space-y-3 px-4 pt-4">
        <div className="space-y-1">
          <h3 id={id} className="text-sm font-medium">
            {copy.title}
          </h3>
          <p className="text-xs text-muted-foreground">{copy.hint}</p>
        </div>
        <dl className="flex flex-wrap gap-2 text-xs">
          {metrics.map(({ label, count, tone }) => (
            <div
              key={label}
              className={cn(
                "inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1.5",
                count > 0 && tone,
              )}
            >
              <dt>{label}</dt>
              <dd className="font-semibold tabular-nums">{count}</dd>
            </div>
          ))}
        </dl>
        <Tabs<Filter>
          size="sm"
          idPrefix={id}
          ariaLabel={copy.title}
          tabs={[
            { key: "all", label: copy.all },
            { key: "public", label: copy.publicProd },
            { key: "tls", label: copy.tls },
            { key: "protected", label: copy.protected },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>
      <div
        id={`${id}-panel-${filter}`}
        aria-labelledby={`${id}-tab-${filter}`}
        role="tabpanel"
        className="max-h-96 divide-y divide-border/50 overflow-y-auto"
      >
        {!visible.length && (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            {rows.length ? copy.noMatches : copy.empty}
          </p>
        )}
        {visible.map(({ item, publicProduction, invalidTls, expiringSoon }) => {
          const pending = item.protectionStatus === "pending";
          const expires = item.sslExpiresAt ? Date.parse(item.sslExpiresAt) : NaN;
          const expired = expires <= now;
          const external = item.externalIngress || item.sslStatus === "external";
          const tlsStatus = expired ? ssl.expired : (tlsStatuses[item.sslStatus] ?? ssl.unknown);
          return (
            <Link
              key={item.domainId}
              href={`/projects/${item.projectId}/domains`}
              prefetch={false}
              className="flex items-center gap-3 px-4 py-3 text-xs hover:bg-muted/60 focus-visible:bg-muted focus-visible:outline-none"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 space-y-1">
                  <bdi dir="ltr" className="block break-all text-sm font-medium">
                    {item.hostname}
                  </bdi>
                  <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                    <bdi className="break-all">{item.projectName}</bdi>
                    <span className="rounded-md bg-muted px-1.5 py-0.5">
                      {environments[item.environmentType] ?? item.environmentType}
                    </span>
                    {item.redirectTo && <span>{overview.redirect}</span>}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:justify-end">
                  <span
                    className={cn(
                      "rounded-full px-2 py-1 font-medium",
                      pending || publicProduction
                        ? "bg-warning-bg text-warning"
                        : item.protectionStatus === "applied"
                          ? "bg-success-bg text-success"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {protection[item.protection]}
                    {pending && ` · ${status.pending}`}
                  </span>
                  <span
                    className={cn(
                      "sm:text-end",
                      invalidTls || expired
                        ? "text-danger"
                        : expiringSoon
                          ? "text-warning"
                          : "text-muted-foreground",
                    )}
                  >
                    {external && !expired ? ssl.external : `${copy.tls} · ${tlsStatus}`}
                    {item.sslExpiresAt && Number.isFinite(expires) && (
                      <span className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                        <time dateTime={item.sslExpiresAt}>
                          {interpolate(copy.expiry, { date: date.format(expires) })}
                        </time>
                        {expiringSoon && !expired && item.sslStatus !== "expired" && (
                          <span className="rounded-full bg-warning-bg px-2 py-0.5 font-medium text-warning">
                            {copy.expiringSoon}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </span>
              </span>
              <Icon
                name="chevron-right"
                className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                aria-hidden
              />
            </Link>
          );
        })}
      </div>
    </section>
  );
}
