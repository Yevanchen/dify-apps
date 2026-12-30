import { describe, expect, it, vi } from "vitest";
import { OpenshipClient } from "../src/client";

describe("container bulk apply HTTP facade", () => {
  it("defaults components to enabled components when omitted and preserves explicit scope", async () => {
    const bodies: unknown[] = [];
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined);
      return Response.json({ started: [], skipped: [] });
    });
    const client = new OpenshipClient({ baseUrl: "https://ship.test", fetch: fetcher });
    await client.servers.applyAllContainers();
    await client.servers.applyAllContainers({ intents: ["update"] });
    await client.servers.applyAllContainers({ intents: ["repair"], components: ["edge"] });
    expect(bodies).toEqual([
      { components: ["edge"] },
      { intents: ["update"], components: ["edge"] },
      { intents: ["repair"], components: ["edge"] },
    ]);
  });
});
