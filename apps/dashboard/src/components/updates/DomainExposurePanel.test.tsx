// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { DomainExposureItem } from "@repo/contracts";
import { baseDictionary } from "@/i18n";
import { DomainExposurePanel } from "./DomainExposurePanel";

const now = Date.parse("2026-12-01T12:00:00Z");
const cutoff = now + 30 * 86_400_000;
const { domainExposure: copy, domains } = baseDictionary.projectSettings;

function render(changes: Partial<DomainExposureItem>) {
  vi.spyOn(Date, "now").mockReturnValue(now);
  const domain: DomainExposureItem = {
    domainId: "shop",
    hostname: "shop.test",
    projectId: "p1",
    projectName: "Shop",
    environmentType: "production",
    isPrimary: true,
    verified: true,
    status: "active",
    protection: "password",
    protectionStatus: "pending",
    sslStatus: "active",
    sslIssuer: null,
    sslExpiresAt: null,
    externalIngress: false,
    manualSsl: false,
    redirectTo: null,
    ...changes,
  };
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <DomainExposurePanel
      exposure={{
        domains: [domain],
        publicProductionCount: 0,
        protectedCount: 1,
        expiringSoonCount: 0,
        invalidTlsCount: 0,
      }}
    />,
  );
  return host.querySelector('[role="tabpanel"] a')!;
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("labels the 30-day boundary beside the exact expiry date without obscuring pending protection", () => {
  const sslExpiresAt = new Date(cutoff).toISOString();
  const row = render({ sslExpiresAt });
  const time = row.querySelector("time")!;
  expect(time.dateTime).toBe(sslExpiresAt);
  expect(time.textContent).toContain(
    new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(cutoff),
  );
  expect(time.parentElement?.textContent).toContain("Expiring soon");
  expect(row.textContent).toContain(domains.status.pending);
});

it("keeps the external management label when a dated certificate is expiring", () => {
  const row = render({
    externalIngress: true,
    sslExpiresAt: new Date(now + 86_400_000).toISOString(),
  });
  expect(row.textContent).toContain(domains.ssl.external);
  expect(row.textContent).toContain(copy.expiringSoon);
});

it.each([
  { sslExpiresAt: new Date(now).toISOString(), expected: domains.ssl.expired },
  {
    sslExpiresAt: new Date(cutoff).toISOString(),
    sslStatus: "expired",
    expected: domains.ssl.expired,
  },
  { sslExpiresAt: new Date(cutoff + 1).toISOString(), expected: domains.ssl.active },
  { sslExpiresAt: null, sslStatus: "provisioning", expected: domains.ssl.provisioning },
  { sslExpiresAt: "invalid", sslStatus: "external", expected: domains.ssl.external },
])(
  "does not flag a certificate expiring at $sslExpiresAt as expiring soon",
  ({ expected, ...changes }) => {
    const row = render(changes);
    expect(row.textContent).toContain(expected);
    expect(row.textContent).not.toContain(copy.expiringSoon);
  },
);
