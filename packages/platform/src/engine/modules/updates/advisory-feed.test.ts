import { afterEach, describe, expect, it, vi } from "vitest";
import { getAdvisoryFeed } from "./advisory-feed";

const cache = vi.hoisted(() => ({ claimFeed: vi.fn(), feed: vi.fn(), verify: vi.fn() }));
vi.mock("@repo/db", () => ({ repos: { securityAdvisory: cache } }));
vi.mock("../../config/env", () => ({ env: { CLOUD_MODE: false, DEPLOY_MODE: "docker" } }));
vi.mock("../github/github.token", () => ({ tokenFor: vi.fn() }));
vi.mock("./security-signature", () => ({ verifySecurityManifest: cache.verify }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("Dify Apps release opt-in", () => {
  it.each([undefined, "false", "TRUE", "1", "true"])(
    "gates cached releases and legacy platform targets with OPENSHIP_UPSTREAM_RELEASE_CHECK=%s",
    async (value) => {
      vi.stubEnv("OPENSHIP_UPSTREAM_RELEASE_CHECK", value);
      const enabled = value === "true";
      const release = { latest: { version: "99.0.0" }, manifest: { advisories: [] } };
      const legacy = { payload: "signed legacy notices" };
      cache.feed.mockImplementation((id: string) => {
        if (id === "release") return { body: release };
        if (id === "security") return { body: legacy, revision: 5 };
        return undefined;
      });
      const platform = { kind: "platform", affected: "*" };
      const host = { kind: "host-package", package: "openssl" };
      const runtime = { kind: "runtime", runtime: "node" };
      const notices = [
        { id: "upgrade", targets: [platform] },
        { id: "server", targets: [host] },
        { id: "mixed", targets: [runtime, platform] },
      ];
      cache.verify.mockReturnValue({ advisories: notices });

      const result = await getAdvisoryFeed();
      expect(cache.claimFeed.mock.calls.map(([id]) => id)).toEqual(
        enabled ? ["release", "security:v2"] : ["security:v2"],
      );
      if (!enabled) expect(cache.feed).not.toHaveBeenCalledWith("release");
      expect(result.release).toEqual(enabled ? release : { latest: null, manifest: null });
      expect(cache.verify).toHaveBeenCalledExactlyOnceWith(legacy, {
        minimumRevision: 5,
        allowExpired: true,
      });
      expect(result.stale).toBe(true);
      expect(result.security?.advisories).toEqual(
        enabled ? notices : [notices[1], { id: "mixed", targets: [runtime] }],
      );
    },
  );
});
