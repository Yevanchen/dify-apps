import type { ComposeGpu } from "@repo/core";
import { api } from "./client";
import { endpoints } from "./endpoints";

/**
 * Cloud, built-in or operator-supplied catalog entry. A custom catalog
 * may supply just an image reference without a name, id or logo.
 */
export interface ImageCatalogEntry {
  id?: string;
  name?: string;
  /** Docker image string, e.g. "postgres:16-alpine" */
  image?: string;
  /** Exact container argv required by this image's entrypoint. */
  commandArgv?: string[];
  supportsCloud?: boolean;
  /** Optional NVIDIA device request(s) for this exact catalog image. */
  gpus?: ComposeGpu | ComposeGpu[];
  /** URL to logo / icon */
  logo?: string;
  description?: string;
  category?: string;
  tags?: string[];
  ports?: number[];
  defaultEnv?: Array<{ key: string; value?: string; description?: string; generate?: "secret" }>;
  /** Default named-volume mounts in `volume:container/path` form. Pre-seeded
   *  into the configure step so stateful services don't lose data on restart. */
  defaultVolumes?: string[];
  [key: string]: unknown;
}

export interface ListImagesResponse {
  success: boolean;
  images: ImageCatalogEntry[];
  source?: "local" | "cloud";
  /** Local catalogs are usable even when this is false. */
  cloudConnected?: boolean;
}

export const imagesApi = {
  /** The server resolves the configured catalog and registry mirror. */
  list: (params?: { search?: string; category?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.category) qs.set("category", params.category);
    const tail = qs.toString();
    const url = tail ? `${endpoints.images.list}?${tail}` : endpoints.images.list;
    return api.get<ListImagesResponse>(url);
  },
};
