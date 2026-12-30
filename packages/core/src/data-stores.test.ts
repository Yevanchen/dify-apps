import { describe, expect, it } from "vitest";
import { classifyDataStoreImage, DATA_STORE_CATALOG, hasPersistentDataVolume } from "./data-stores";

describe("data store image hints", () => {
  it("recognizes every repository on a mirrored registry with a port, tag and digest", () => {
    const aliases = new Set<string>();
    expect(DATA_STORE_CATALOG.length).toBeGreaterThanOrEqual(60);
    for (const entry of DATA_STORE_CATALOG) {
      for (const repo of entry.repositories) {
        expect(aliases.has(repo)).toBe(false);
        aliases.add(repo);
        expect(
          classifyDataStoreImage(`registry.example:5000/team/${repo}:stable@sha256:abc`),
        ).toEqual({
          isDataStore: true,
          displayName: entry.displayName,
          category: entry.category,
          defaultPort: entry.defaultPort,
          defaultDataPath: entry.defaultDataPath,
        });
      }
    }
  });

  it.each([
    ["docker.io/library/postgres:16-alpine", "PostgreSQL", "/var/lib/postgresql/data"],
    ["postgres:18.1", "PostgreSQL", "/var/lib/postgresql"],
    [" bitnami/postgresql:16 ", "PostgreSQL", "/bitnami/postgresql"],
    ["pgvector/pgvector:pg16", "pgvector", "/var/lib/postgresql/data"],
    ["supabase/postgres:15", "Supabase Postgres", "/var/lib/postgresql/data"],
    ["REDIS@sha256:abcd", "Redis", "/data"],
    ["quay.io/minio/minio", "MinIO", "/data"],
    ["jaegertracing/all-in-one", "Jaeger", null],
  ])("classifies %s", (image, displayName, defaultDataPath) => {
    expect(classifyDataStoreImage(image)).toMatchObject({
      isDataStore: true,
      displayName,
      defaultDataPath,
    });
  });

  it.each([
    null,
    undefined,
    "",
    "mysql-proxy",
    "acme/postgres-exporter:2",
    "redis/redisinsight",
    "web:postgres",
    "other/server",
    "other/all-in-one",
  ])("does not match %s", (image) => {
    expect(classifyDataStoreImage(image)).toEqual({
      isDataStore: false,
      category: null,
      displayName: null,
      defaultPort: null,
      defaultDataPath: null,
    });
  });

  it("requires a writable, reusable volume or bind", () => {
    expect(hasPersistentDataVolume(["/data", "x:", ":/data", "config:/etc/app:ro,z"])).toBe(false);
    expect(hasPersistentDataVolume(["pg_data:/data"])).toBe(true);
    expect(hasPersistentDataVolume(["./data:/data:rw"])).toBe(true);
  });
});
