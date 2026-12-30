"use client";

import { AdvisoryBanner } from "./AdvisoryBanner";
import type { UseUpdates } from "./useUpdates";

/** Show local operator announcements. Workload findings stay in Monitoring. */
export function UpdateCenter({ updates }: { updates: UseUpdates }) {
  return <AdvisoryBanner updates={updates} />;
}
