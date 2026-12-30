import type { ProductView } from "@/lib/product-view";
import type { DeploymentInfo } from "@/lib/server/session";

/** The shell is fixed, so metadata and layouts need no request or deployment reads. */
export async function resolveRequestProductView(
  _info?: DeploymentInfo | null,
): Promise<ProductView> {
  return "platform";
}
