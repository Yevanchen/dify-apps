/** Keep accepting the upstream wire format. Dify Apps only renders the platform shell. */
export const PRODUCT_VIEWS = ["platform", "mail"] as const;
export type ProductView = (typeof PRODUCT_VIEWS)[number];

/** Legacy names retained for existing proxy and settings callers. */
export const PRODUCT_VIEW_COOKIE = "openship-product-view";

export const PRODUCT_VIEW_HEADER = "x-openship-product-view";

export function isProductView(value: unknown): value is ProductView {
  return PRODUCT_VIEWS.includes(value as ProductView);
}

/** The platform shell's product name. A brand, so it is not translated. */
export const DIFY_APPS_BRAND = "Dify Apps";

/** Shared by server metadata and the client sidebar, including on upgraded instances. */
export function brandNameFor(_brand: string, _view: ProductView): string {
  return DIFY_APPS_BRAND;
}

export type ResolveProductViewInput = {
  /** Raw cookie/header value — anything, including undefined or junk. */
  cookie?: string | null;
  /** `productMode` from /health/env. */
  instanceMode?: string | null;
  /** False on the multi-tenant SaaS. */
  selfHosted: boolean;
};

export function resolveProductView(_input: ResolveProductViewInput): ProductView {
  return "platform";
}

/** Legacy settings callers can only persist the platform view. */
export function writeProductViewCookie(view: ProductView) {
  if (view !== "platform") return clearProductViewCookie();
  document.cookie = `${PRODUCT_VIEW_COOKIE}=${view};path=/;max-age=31536000;samesite=lax`;
}

export function clearProductViewCookie() {
  document.cookie = `${PRODUCT_VIEW_COOKIE}=;path=/;max-age=0;samesite=lax`;
}

/** Ignore stale preferences without trying to decode arbitrary cookie values. */
export function readProductViewCookie(): ProductView | null {
  if (typeof document === "undefined") return null;
  return document.cookie.split(";").some((entry) => entry.trim() === `${PRODUCT_VIEW_COOKIE}=platform`)
    ? "platform"
    : null;
}
