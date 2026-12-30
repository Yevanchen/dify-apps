"use client";

import { usePlatform } from "@/context/PlatformContext";

/** A desktop dashboard can report selfHosted=false while still running locally. */
export function useHostedServices() {
  const { selfHosted, deployMode } = usePlatform();
  return !selfHosted && deployMode !== "desktop";
}
