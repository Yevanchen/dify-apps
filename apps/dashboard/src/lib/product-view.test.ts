import { describe, expect, it, vi } from "vitest";

import {
  brandNameFor,
  isProductView,
  PRODUCT_VIEW_COOKIE,
  readProductViewCookie,
  resolveProductView,
  writeProductViewCookie,
} from "./product-view";
import { resolveRequestProductView } from "./server/product-view";

describe("Dify Apps product view", () => {
  it.each([
    {},
    { instanceMode: "mail" },
    { cookie: "mail" },
    { cookie: "mail", instanceMode: "mail" },
    { cookie: "platform", instanceMode: "mail" },
    { cookie: "mail", instanceMode: "platform" },
    { cookie: "webmail", instanceMode: "mail" },
    { cookie: "", instanceMode: null },
    { cookie: "Mail", instanceMode: "emails" },
  ])("uses the platform shell for every deployment with %j", (input) => {
    for (const selfHosted of [true, false]) {
      expect(resolveProductView({ selfHosted, ...input })).toBe("platform");
    }
  });

  it("resolves server rendering without request data or a deployment lookup", async () => {
    expect(await resolveRequestProductView()).toBe("platform");
    expect(await resolveRequestProductView(null)).toBe("platform");
    expect(await resolveRequestProductView({
      selfHosted: true,
      deployMode: "docker",
      authMode: "local",
      productMode: "mail",
      cloudAuthUrl: "",
      cloudApiUrl: "",
    })).toBe("platform");
  });

  it("keeps the same brand in metadata and the sidebar even for legacy views", () => {
    expect(brandNameFor("OpenShip", "platform")).toBe("Dify Apps");
    expect(brandNameFor("OpenShip", "mail")).toBe("Dify Apps");
  });

  it("ignores legacy overrides and prevents old settings callers from restoring them", () => {
    vi.stubGlobal("document", { cookie: `${PRODUCT_VIEW_COOKIE}=mail` });
    try {
      expect(readProductViewCookie()).toBeNull();
      writeProductViewCookie("platform");
      expect(readProductViewCookie()).toBe("platform");
      writeProductViewCookie("mail");
      expect(readProductViewCookie()).toBeNull();
      expect(document.cookie).toContain("max-age=0");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("isProductView", () => {
  it("accepts the two views and nothing else", () => {
    expect(isProductView("platform")).toBe(true);
    expect(isProductView("mail")).toBe(true);
    for (const bad of ["Mail", "mail ", "", null, undefined, 0, {}]) {
      expect(isProductView(bad)).toBe(false);
    }
  });
});
