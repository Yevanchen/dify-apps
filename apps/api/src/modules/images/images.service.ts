import { Oblien } from "@repo/adapters";
import { reportCaughtError } from "@repo/core/diagnostics";
import { env } from "@repo/platform/engine/config/env";
import { getOblienClient } from "@repo/platform/engine/lib/openship-cloud";
import { getOrgCloudToken } from "@repo/platform/engine/lib/cloud/client";
import { cacheStore } from "@repo/platform/engine/lib/cache-store/index";
import { catalogRows, localCatalog, sanitizeCloudCatalogEntry, withRegistryMirror } from "./builtin-catalog";

export interface ImageCatalogEntry {
  /** Unique slug, e.g. "postgres" - what the user picks in the catalog */
  id?: string;
  /** Display name, e.g. "PostgreSQL" */
  name?: string;
  /** Docker image string the service will run with, e.g. "postgres:16-alpine" */
  image?: string;
  /** URL to logo / icon (rendered in the catalog grid). May be relative. */
  logo?: string;
  /** Short description shown on the card */
  description?: string;
  /** Free-form category - "database", "cache", "messaging", etc. */
  category?: string;
  /** Tag chips */
  tags?: string[];
  /** Default exposed ports (e.g. [5432]) */
  ports?: number[];
  commandArgv?: string[];
  defaultVolumes?: string[];
  /** Generate secrets when configuring a service, never in a shared catalog response. */
  defaultEnv?: Array<{ key: string; value?: string; description?: string; generate?: "secret" }>;
  /** Anything else the Oblien catalog returns - passed through for forward compat. */
  [key: string]: unknown;
}

export interface CatalogParams {
  search?: string;
  category?: string;
}

const CACHE_TTL_S = 5 * 60;

function cacheKey(userId: string | "saas", params: CatalogParams): string {
  return `${userId}::${params.search ?? ""}::${params.category ?? ""}`;
}

async function getClientForOrg(organizationId: string): Promise<Oblien | null> {
  if (env.CLOUD_MODE) {
    return getOblienClient();
  }
  const tok = await getOrgCloudToken(organizationId);
  return tok?.token ? new Oblien({ token: tok.token }) : null;
}

async function cloudCatalog(organizationId: string, params: CatalogParams) {
  // Check the link before reading cached cloud results after a disconnect.
  const client = await getClientForOrg(organizationId);
  if (!client) return null;
  const store = await cacheStore<ImageCatalogEntry[]>("oblien-image-catalog");
  const key = cacheKey(env.CLOUD_MODE ? "saas" : organizationId, params);
  const hit = await store.get(key);
  if (hit)
    return hit.flatMap((entry) => {
      const sanitized = sanitizeCloudCatalogEntry(entry);
      return sanitized ? [sanitized] : [];
    });

  const images = catalogRows(await client.vms.images.list(params)).flatMap((entry) => {
    const sanitized = sanitizeCloudCatalogEntry(entry);
    return sanitized ? [sanitized] : [];
  });
  await store.set(key, images, CACHE_TTL_S);
  return images;
}

export async function listImagesWithSource(organizationId: string, params: CatalogParams = {}) {
  if (process.env.OPENSHIP_OFFLINE_CATALOG !== "true") {
    const images = await cloudCatalog(organizationId, params).catch((error) => {
      reportCaughtError(error, "api/modules/images/images.service");
      return null;
    });
    if (images)
      return { images: withRegistryMirror(images), source: "cloud" as const, cloudConnected: true };
  }
  return { images: await localCatalog(params), source: "local" as const, cloudConnected: false };
}

export async function listImages(
  organizationId: string,
  params: CatalogParams = {},
): Promise<ImageCatalogEntry[]> {
  return (await listImagesWithSource(organizationId, params)).images;
}
