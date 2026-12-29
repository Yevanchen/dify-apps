import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { validateImageReference } from "@repo/core";
import { listImages, listImagesWithSource } from "./images.service";
import { list } from "./images.controller";

const cloud = vi.hoisted(() => ({
  env: { CLOUD_MODE: false },
  token: vi.fn(),
  master: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
}));

vi.mock("@repo/platform/engine/config/env", () => ({ env: cloud.env }));
vi.mock("@repo/platform/engine/lib/cloud/client", () => ({ getOrgCloudToken: cloud.token }));
vi.mock("@repo/platform/engine/lib/openship-cloud", () => ({ getOblienClient: cloud.master }));
vi.mock("@repo/platform/engine/lib/cache-store/index", () => ({ cacheStore: () => cloud }));
vi.mock("@repo/adapters", () => ({
  Oblien: class {
    vms = { images: { list: cloud.list } };
  },
}));
vi.mock("../../lib/request-context", () => ({
  getRequestContext: () => ({ organizationId: "org" }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  cloud.env.CLOUD_MODE = false;
  cloud.token.mockResolvedValue(null);
  cloud.master.mockReturnValue({ vms: { images: { list: cloud.list } } });
  vi.stubEnv("OPENSHIP_OFFLINE_CATALOG", undefined);
  vi.stubEnv("OPENSHIP_IMAGE_CATALOG_PATH", undefined);
  vi.stubEnv("OPENSHIP_IMAGE_REGISTRY_MIRROR", undefined);
});
afterEach(() => vi.unstubAllEnvs());

async function customCatalog(contents: string) {
  const directory = await mkdtemp(join(tmpdir(), "openship-catalog-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "catalog.json");
  await writeFile(path, contents);
  vi.stubEnv("OPENSHIP_IMAGE_CATALOG_PATH", path);
}

describe("local image catalog", () => {
  it("provides the complete built-in catalog without cloud or cache access in offline mode", async () => {
    cloud.env.CLOUD_MODE = true;
    vi.stubEnv("OPENSHIP_OFFLINE_CATALOG", "true");
    const result = await listImagesWithSource("org");
    expect(result).toMatchObject({ source: "local", cloudConnected: false });
    expect(result.images.map((image) => image.id)).toEqual([
      "postgres",
      "redis",
      "mysql",
      "mongodb",
      "minio",
      "rabbitmq",
      "nginx",
      "qdrant",
      "grafana",
      "prometheus",
      "clickhouse",
      "meilisearch",
    ]);
    for (const entry of result.images) {
      expect(validateImageReference(entry.image!)).toBeNull();
      expect(entry.ports?.length).toBeGreaterThan(0);
      expect(entry.defaultEnv).toBeInstanceOf(Array);
    }
    expect(cloud.master).not.toHaveBeenCalled();
    expect(cloud.token).not.toHaveBeenCalled();
    expect(cloud.get).not.toHaveBeenCalled();
  });

  it("uses the local catalog after unlinking, even with stale cached cloud results", async () => {
    cloud.get.mockResolvedValue([{ image: "cloud-only" }]);
    const result = await listImagesWithSource("org", { search: " ReDis ", category: "CACHE" });
    expect(result).toEqual({
      source: "local",
      cloudConnected: false,
      images: [expect.objectContaining({ id: "redis", image: "redis:7-alpine", ports: [6379] })],
    });
    expect(cloud.token).toHaveBeenCalledWith("org");
    expect(cloud.get).not.toHaveBeenCalled();
    expect(await listImages("org", { search: "Redis", category: "database" })).toEqual([]);
  });

  it.each(["array", "images", "data"])(
    "validates and filters a custom %s catalog",
    async (shape) => {
      const entry = {
        id: "my-id",
        name: "My Name",
        category: "Office",
        description: "Collaborative editing",
        image: "registry.test/tools/docs:v3",
        tags: ["Private"],
        ports: [3000],
        defaultEnv: [{ key: "LANG", value: "en" }],
      };
      const rows = [{ ...entry, privateMetadata: "not for display" }];
      await customCatalog(JSON.stringify(shape === "array" ? rows : { [shape]: rows }));
      for (const search of ["MY-ID", "name", "EDITING", "private", "DOCS:V3"]) {
        expect(await listImages("org", { search, category: "office" })).toEqual([entry]);
      }
      expect(await listImages("org", { category: "database" })).toEqual([]);
    },
  );

  it("preserves tags, digests and namespaces without repeating the mirror", async () => {
    const digest = "sha256:" + "a".repeat(64);
    const mirror = "mirror.test:5000/private";
    const refs = [
      `registry.test:9000/tools/api:v3@${digest}`,
      "team/tool:1",
      "redis:7",
      `${mirror}/foo:v2`,
    ];
    await customCatalog(JSON.stringify(refs.map((image) => ({ image }))));
    vi.stubEnv("OPENSHIP_IMAGE_REGISTRY_MIRROR", `https://${mirror}//`);
    expect((await listImages("org")).map((entry) => entry.image)).toEqual([
      `${mirror}/tools/api:v3@${digest}`,
      `${mirror}/team/tool:1`,
      `${mirror}/redis:7`,
      `${mirror}/foo:v2`,
    ]);
    vi.stubEnv("OPENSHIP_IMAGE_REGISTRY_MIRROR", "https://user:pass@mirror.test");
    await expect(listImages("org")).rejects.toThrow("Invalid OPENSHIP_IMAGE_REGISTRY_MIRROR");
  });

  it.each([
    "{",
    '{"data":{}}',
    "[null]",
    '[{"image":"../escape"}]',
    '[{"image":"repo","ports":[65536]}]',
    '[{"image":"repo","tags":"bad"}]',
    '[{"image":"repo","defaultEnv":[{"key":"BAD=KEY"}]}]',
  ])("uses safe defaults for invalid custom JSON or metadata %s", async (contents) => {
    await customCatalog(contents);
    const images = await listImages("org", { search: "postgres:16" });
    expect(images).toEqual([expect.objectContaining({ id: "postgres" })]);
  });
});

describe("cloud catalog and controller", () => {
  const app = new Hono().get("/", list);

  it("serves local results through the controller on a cloud outage without caching them", async () => {
    cloud.token.mockResolvedValue({ token: "fake" });
    cloud.list.mockRejectedValueOnce(new Error("network unavailable"));
    const response = await app.request("/?search=%20nginx%20&category=WEB");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      source: "local",
      cloudConnected: false,
      images: [expect.objectContaining({ id: "nginx" })],
    });
    expect(cloud.list).toHaveBeenCalledWith({ search: "nginx", category: "WEB" });
    expect(cloud.set).not.toHaveBeenCalled();
  });

  it("preserves cloud entries, caching and the old listImages array result", async () => {
    cloud.env.CLOUD_MODE = true;
    const images = [{ id: "custom", image: "tools/custom:v1", extra: true }];
    cloud.list.mockResolvedValue({ data: images });
    const response = await app.request("/?search=custom");
    expect(await response.json()).toEqual({
      success: true,
      images,
      source: "cloud",
      cloudConnected: true,
    });
    expect(cloud.token).not.toHaveBeenCalled();
    expect(cloud.set).toHaveBeenCalledWith("saas::custom::", images, 300);
    cloud.get.mockResolvedValue(images);
    expect(await listImages("org", { search: "custom" })).toEqual(images);
    expect(cloud.list).toHaveBeenCalledTimes(1);
  });

  it("keeps a valid empty cloud search distinct from a failed cloud response", async () => {
    cloud.token.mockResolvedValue({ token: "fake" });
    cloud.list
      .mockResolvedValueOnce({ images: [] })
      .mockResolvedValueOnce({ error: "unavailable" });
    expect(await listImagesWithSource("org")).toEqual({
      images: [],
      source: "cloud",
      cloudConnected: true,
    });
    expect((await listImagesWithSource("org")).source).toBe("local");
  });
});
