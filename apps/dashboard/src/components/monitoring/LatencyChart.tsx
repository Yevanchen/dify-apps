"use client";

import {
  Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { useI18n } from "@/components/i18n-provider";
import type { AnalyticsData } from "@/hooks/useProjectEndpoints";
import { CHART_CURSOR, CHART_TOOLTIP_LABEL_STYLE, CHART_TOOLTIP_STYLE } from "@/lib/chart-theme";
import { usageTimeFormat } from "./format";

type Periods = AnalyticsData["trafficByHour"];
interface LatencyPoint {
  from: number;
  to: number;
  timestamp: number;
  avg: number | null;
  p95: number | null;
}

/** Keep partial hours to scale and break both lines across omitted intervals. */
export function buildLatencySeries(periods: Periods): LatencyPoint[] {
  const points: LatencyPoint[] = [];
  for (const period of periods) {
    const from = Date.parse(period.from);
    const to = Date.parse(period.to);
    if (!(to > from)) continue;
    const previous = points.at(-1);
    if (previous && previous.to < from) {
      points.push({ from: previous.to, to: from, timestamp: (previous.to + from) / 2, avg: null, p95: null });
    }
    points.push({
      from, to, timestamp: (from + to) / 2,
      avg: period.avgResponseTimeMs ?? null,
      p95: period.p95ResponseTimeMs ?? null,
    });
  }
  return points;
}

const tick = { fontSize: 11, fill: "var(--color-muted-foreground)" };

export function LatencyChart({ periods, isLoading }: { periods: Periods; isLoading: boolean }) {
  const { t, locale } = useI18n();
  const copy = t.projects.monitoring;
  const average = t.projects.stats.avgResponse;
  const data = buildLatencySeries(periods);
  const hasP95 = data.some(point => point.p95 != null);
  const hasAvg = data.some(point => point.avg != null);
  const time = usageTimeFormat(locale, 1);
  const dateTime = usageTimeFormat(locale, 60);

  return (
    <section className="min-w-0 rounded-2xl bg-card p-4 sm:p-5" aria-label={copy.latencyTitle}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="text-sm font-medium text-foreground">{copy.latencyTitle}</h3>
          <span className="text-xs text-muted-foreground">{t.projectDetail.general.traffic.last24Hours}</span>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {hasP95 && <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-primary" />P95
          </span>}
          {hasAvg && <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-dashed border-muted-foreground" />{average}
          </span>}
        </div>
      </div>
      {hasP95 && <p className="mt-1 text-xs text-muted-foreground">{copy.latencyP95Hint}</p>}
      {isLoading ? (
        <div className="mt-4 h-52 rounded-xl bg-muted motion-safe:animate-pulse" />
      ) : !hasP95 && !hasAvg ? (
        <p className="mt-3 text-sm text-muted-foreground">{copy.latencyEmpty}</p>
      ) : (
        <div className="mt-4 min-w-0" dir="ltr">
          <ResponsiveContainer width="100%" height={208}>
            <ComposedChart data={data} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
              <XAxis
                dataKey="timestamp" type="number" scale="time" domain={[data[0].from, data[data.length - 1].to]}
                tick={tick} tickLine={false} axisLine={false} minTickGap={32}
                tickFormatter={value => time.format(value)}
              />
              <YAxis tick={tick} tickLine={false} axisLine={false} width={60} unit="ms" />
              <Tooltip
                contentStyle={CHART_TOOLTIP_STYLE}
                labelStyle={CHART_TOOLTIP_LABEL_STYLE}
                cursor={CHART_CURSOR}
                labelFormatter={(_, payload) => {
                  const point = payload[0]?.payload;
                  return point ? `${dateTime.format(point.from)} – ${time.format(point.to)}` : "";
                }}
                formatter={value => `${Number(value).toLocaleString(locale, { maximumFractionDigits: 2 })}ms`}
              />
              {hasP95 && <Area
                dataKey="p95" name="P95" type="linear" stroke="var(--color-primary)"
                strokeWidth={2} fill="var(--color-primary)" fillOpacity={0.08}
                dot={{ r: 2, fill: "var(--color-primary)" }} connectNulls={false} isAnimationActive={false}
              />}
              {hasAvg && <Line
                dataKey="avg" name={average} type="linear" stroke="var(--color-muted-foreground)"
                strokeWidth={2} strokeDasharray="4 4" dot={{ r: 2, fill: "var(--color-muted-foreground)" }}
                connectNulls={false} isAnimationActive={false}
              />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
