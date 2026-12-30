import { afterEach, expect, it, vi } from "vitest";
import { POST } from "./route";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([undefined, "https://marketing.example.test/waitlist"])(
  "returns Gone without collecting or forwarding addresses when the marketing URL is %s", async (url) => {
    vi.stubEnv("MARKETING_API_URL", url);
    const forward = vi.fn();
    vi.stubGlobal("fetch", forward);
    const req = new Request("https://example.test/api/cloud-waitlist", {
      method: "POST", body: JSON.stringify({ email: "test@example.test" }),
    });
    const response = await POST(req);
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: "Cloud waitlist is disabled." });
    expect(req.bodyUsed).toBe(false);
    expect(forward).not.toHaveBeenCalled();
  },
);
