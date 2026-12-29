import { reportCaughtError as observeCaughtError } from "@repo/core/diagnostics";
import type { Context } from "hono";
import { getRequestContext } from "../../lib/request-context";
import * as imagesService from "./images.service";

export async function list(c: Context) {
  const organizationId = getRequestContext(c).organizationId;
  const search = c.req.query("search")?.trim() || undefined;
  const category = c.req.query("category")?.trim() || undefined;

  try {
    const result = await imagesService.listImagesWithSource(organizationId, { search, category });
    return c.json({ success: true, ...result });
  } catch (err) {
    observeCaughtError(err, "api/modules/images/images.controller");
    return c.json({ success: false, error: "Failed to list images" }, 500);
  }
}
