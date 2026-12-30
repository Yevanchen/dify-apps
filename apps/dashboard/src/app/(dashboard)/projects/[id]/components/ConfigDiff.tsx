"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { redactSecrets } from "@repo/core";
import { useI18n, interpolate } from "@/components/i18n-provider";
import type { Dictionary } from "@/i18n";
import type { ReleaseConfigDiff } from "@/lib/api/projects";
import { Button } from "@/components/ui/button";
import { CustomSelect } from "@/components/ui/CustomSelect";
import { SkeletonBlock, SkeletonRegion } from "@/components/ui/Skeleton";
import { useScopedMutation, useScopedResource } from "@/hooks/use-scoped-resource";
import { projectsApi } from "@/lib/api";

export function summarizeConfigDiff(
  lines: ReleaseConfigDiff["lines"],
  copy: Dictionary["deployments"]["configDiffSummary"],
) {
  let added = 0, removed = 0;
  const keys = new Map<string, boolean>();
  for (const { type, text } of lines) {
    if (type === "context") continue;
    if (type === "add") added++;
    else removed++;
    // Only accept a plain JSON property name at the start of a line. Never
    // interpolate the right-hand side, even for ostensibly public settings.
    const key = /^\s*"([a-zA-Z_][\w.-]{0,95})"\s*:/.exec(text)?.[1];
    if (!key || redactSecrets(key) !== key || /:\s*(?:\{|\[)\s*$/.test(text)) continue;
    keys.set(key, !!keys.get(key) || /:\s*"\[redacted\]"\s*,?\s*$/.test(text));
  }
  const counts = interpolate(copy.lines, { added: String(added), removed: String(removed) });
  const names = [...keys].slice(0, 4).map(([key, redacted]) => redacted ? `${key} (${copy.redacted})` : key);
  if (keys.size > names.length) names.push(`+${keys.size - names.length}`);
  return { counts, names };
}

function ConfigDiffSummary({ lines }: { lines: ReleaseConfigDiff["lines"] }) {
  const { t } = useI18n();
  const copy = t.deployments.configDiffSummary;
  const { counts, names } = summarizeConfigDiff(lines, copy);
  const [prefix, suffix] = copy.changedKeys.split("{keys}");

  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
      <span className="tabular-nums">{counts}</span>
      {names.length > 0 && (
        <>
          <span> · {prefix}</span>
          {names.map((name, index) => (
            <code key={name} dir="auto" className="min-w-0 max-w-full break-all rounded-md bg-muted/60 px-1.5 py-0.5">
              {name}
              {index < names.length - 1 && <span className="sr-only">, </span>}
            </code>
          ))}
          {suffix}
        </>
      )}
    </p>
  );
}

async function releases(projectId: string, page: number) {
  const result = await projectsApi.getDeployments(projectId, { page, perPage: 20 });
  return {
    options: result.data.map(({ id, version, commitSha }) => ({
      value: id,
      label: version == null ? id : `v${version} · ${commitSha?.slice(0, 7) || id}`,
    })),
    next: page * result.perPage < result.total ? page + 1 : null,
  };
}

function DiffLoading() {
  const { t } = useI18n();
  return (
    <SkeletonRegion label={t.deployments.header.loading} className="space-y-3">
      <SkeletonBlock className="h-4 w-1/2" />
      <SkeletonBlock className="h-4 w-3/4" />
      <SkeletonBlock className="h-4 w-2/3" />
    </SkeletonRegion>
  );
}

function DiffError({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
      {message}
      <Button type="button" size="sm" variant="secondary" onClick={retry}>{t.deployments.retry}</Button>
    </div>
  );
}

export function ConfigDiff({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const history = useScopedResource(useCallback(() => releases(projectId, 1), [projectId]));
  return (
    <section className="space-y-4 rounded-2xl bg-card p-5">
      <h2 className="font-mono text-sm font-medium">openship.json</h2>
      {history.loading ? <DiffLoading /> : history.error ? (
        <DiffError message={history.error} retry={history.refresh} />
      ) : history.data && history.data.options.length >= 2 ? (
        <Comparison projectId={projectId} first={history.data} />
      ) : (
        <p className="text-sm text-muted-foreground">{t.dashboard.controlPlane.configDiff.needReleases}</p>
      )}
    </section>
  );
}

function Comparison({ projectId, first }: { projectId: string; first: Awaited<ReturnType<typeof releases>> }) {
  const { t } = useI18n();
  const copy = t.dashboard.controlPlane.configDiff;
  const [history, setHistory] = useState(first);
  const params = useSearchParams();
  const requested = (key: string) => {
    const value = params.get(key);
    return value && value.length <= 512 && !/[\u0000-\u001f]/.test(value) ? value : undefined;
  };
  const requestedFrom = requested("from");
  const requestedTo = requested("to");
  const initialTo = requestedTo ?? first.options.find(row => row.value !== requestedFrom)!.value;
  // A receipt may only know the target. Let the server find its previous
  // ready release, including a predecessor outside the first history page.
  const initialFrom = requestedFrom && requestedFrom !== initialTo ? requestedFrom
    : requestedTo ? undefined : first.options[1].value;
  const [pair, setPair] = useState({ from: initialFrom, to: initialTo });
  useEffect(() => setPair({ from: initialFrom, to: initialTo }), [initialFrom, initialTo]);
  const { from, to } = pair;
  const more = useScopedMutation();
  const loadMore = async () => {
    const page = history.next;
    if (!page) return;
    const result = await more.execute(() => releases(projectId, page));
    if (result) {
      const options = new Map([...history.options, ...result.options].map(option => [option.value, option]));
      setHistory({ options: [...options.values()], next: result.next });
    }
  };
  const diff = useScopedResource(useCallback(async () => {
    const { data } = await projectsApi.getConfigDiff(projectId, from, to);
    if (!Array.isArray(data?.lines) ||
      data.lines.some(line => typeof line?.text !== "string" || !["add", "remove", "context"].includes(line.type)) ||
      (from && data.fromDeploymentId !== from) || data.toDeploymentId !== to) {
      throw new Error(copy.failed);
    }
    return data;
  }, [projectId, from, to, copy.failed]));
  const selectedFrom = from ?? diff.data?.fromDeploymentId ?? "";
  const options = [...history.options];
  for (const value of [selectedFrom, to]) {
    if (value && !options.some(option => option.value === value)) options.push({ value, label: value });
  }
  const select = (side: "from" | "to", next: string) => {
    const opposite = side === "from" ? to : selectedFrom;
    const swap = next === opposite;
    const selection = {
      from: swap ? to : side === "from" ? next : selectedFrom || undefined,
      to: swap ? selectedFrom : side === "to" ? next : to,
    };
    if (!selection.to) return;
    setPair(selection);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "config");
    if (selection.from) url.searchParams.set("from", selection.from);
    else url.searchParams.delete("from");
    url.searchParams.set("to", selection.to);
    // Next synchronizes native history updates without changing the scroll position.
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  };

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {([
          [copy.from, selectedFrom, "from"],
          [copy.to, to, "to"],
        ] as const).map(([label, value, side]) => (
          <div key={label} className="min-w-0 space-y-1.5">
            <p className="text-xs text-muted-foreground">{label}</p>
            <CustomSelect
              aria-label={label}
              variant="filled"
              triggerClassName="bg-muted/60 hover:bg-muted"
              value={value}
              options={options}
              onChange={(next) => select(side, next)}
              searchPlaceholder={t.deployments.filters.searchPlaceholder}
              emptyMessage={t.deployments.empty.filtered.title}
              hasMore={!!history.next && !more.error}
              isLoadingMore={more.busy}
              onLoadMore={loadMore}
              loadMoreMessage={t.support.loadMore}
              loadingMessage={t.deployments.header.loading}
            />
          </div>
        ))}
      </div>
      {more.error && <DiffError message={more.error} retry={loadMore} />}
      {diff.loading ? <DiffLoading /> : diff.error ? (
        <DiffError message={diff.error} retry={diff.refresh} />
      ) : diff.data?.lines.length && selectedFrom ? (
        <div className="min-w-0 space-y-2">
          <ConfigDiffSummary lines={diff.data.lines} />
          <pre dir="ltr" className="max-h-[60vh] overflow-auto rounded-xl bg-background py-2 text-xs leading-6 text-foreground">
            {diff.data.lines.map(({ type, text }, index) => (
              <span key={index} className={`block w-max min-w-full px-3 ${
                type === "add" ? "bg-success/10 text-success" : type === "remove" ? "bg-danger/10 text-danger" : ""
              }`}>
                {type === "add" ? "+ " : type === "remove" ? "- " : "  "}{text}
              </span>
            ))}
          </pre>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {diff.data?.fromConfig && diff.data.toConfig ? copy.unchanged : copy.unavailable}
        </p>
      )}
    </>
  );
}
