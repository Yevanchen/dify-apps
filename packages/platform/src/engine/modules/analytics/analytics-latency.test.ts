import { describe, expect, it, vi } from "vitest";
import { buildHourlyPeriods, summariseBuckets } from "./analytics.service";

// The service loads the API configuration at import time.
vi.hoisted(() => { vi.stubEnv("INTERNAL_TOKEN", crypto.randomUUID()); });

const bucket = (minute: number, requests: number, seconds: number) => ({
  minute, requests, response_time: seconds, unique_requests: 0, bandwidth_in: 0, bandwidth_out: 0,
});

describe("request-weighted P95 of minute response times", () => {
  it("weights minutes by request count and uses the nearest rank at the 95% boundary", () => {
    const samples = [bucket(0, 5, 5), bucket(1, 95, 9.5)];
    expect(summariseBuckets(samples, "now")).toMatchObject({
      avgResponseTimeMs: 145, p95ResponseTimeMs: 100,
    });
    expect(summariseBuckets([bucket(0, 6, 6), bucket(1, 94, 9.4)], "now").p95ResponseTimeMs).toBe(1000);
    expect(samples.map(b => b.minute)).toEqual([0, 1]);
  });

  it("ignores empty minutes and distinguishes no requests from a measured zero", () => {
    const empty = [bucket(0, 0, 0), bucket(1, 0, 0)];
    expect(summariseBuckets([], "now").p95ResponseTimeMs).toBeNull();
    expect(summariseBuckets(empty, "now").p95ResponseTimeMs).toBeNull();
    expect(summariseBuckets([...empty, bucket(2, 1, 0)], "now").p95ResponseTimeMs).toBe(0);
    expect(summariseBuckets([...empty, bucket(2, 100, 0.025)], "now").p95ResponseTimeMs).toBeCloseTo(0.25);
  });

  it("aligns samples with partial hours and keeps both missing and idle hours empty", () => {
    const samples = [
      bucket(180, 1, 0.3), bucket(59, 99, 9.9), bucket(58, 1, 1), bucket(60, 0, 0),
    ];
    const periods = buildHourlyPeriods(samples, 58, 180);
    expect(periods.map(p => p.p95ResponseTimeMs)).toEqual([100, null, null, 300]);
    expect(periods[0].from).toBe("1970-01-01T00:58:00.000Z");
    expect(periods.at(-1)?.to).toBe("1970-01-01T03:01:00.000Z");
    expect(summariseBuckets(samples, "now").p95ResponseTimeMs).toBe(100);
  });
});
