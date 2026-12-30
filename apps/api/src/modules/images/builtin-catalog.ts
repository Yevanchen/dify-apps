import { readFile } from "node:fs/promises";
import {
  isHostMountSource,
  normalizeComposeGpuRequests,
  parseVolumeMount,
  validateImageReference,
} from "@repo/core";
import { diagnostics } from "@repo/core/diagnostics";
import { z } from "zod";
import type { CatalogParams, ImageCatalogEntry } from "./images.service";

// The picker generates each required credential when a service is selected.
const secret = (key: string) => ({ key, generate: "secret" as const });

const builtins: ImageCatalogEntry[] = [
  {
    id: "postgres",
    name: "PostgreSQL 16",
    image: "postgres:16-alpine",
    description: "Relational SQL database with JSON and full-text search.",
    category: "database",
    tags: ["postgresql", "sql", "relational"],
    ports: [5432],
    defaultVolumes: ["pgdata:/var/lib/postgresql/data"],
    defaultEnv: [
      { key: "POSTGRES_USER", value: "postgres" },
      { key: "POSTGRES_DB", value: "app" },
      secret("POSTGRES_PASSWORD"),
    ],
  },
  {
    id: "redis",
    name: "Redis 7",
    image: "redis:7-alpine",
    description: "In-memory key-value store for caching, sessions and queues.",
    category: "cache",
    tags: ["key-value", "in-memory"],
    ports: [6379],
    defaultVolumes: ["redis_data:/data"],
    defaultEnv: [],
  },
  {
    id: "mysql",
    name: "MySQL 8",
    image: "mysql:8",
    description: "Relational database for transactional applications.",
    category: "database",
    tags: ["sql", "relational"],
    ports: [3306],
    defaultVolumes: ["mysql_data:/var/lib/mysql"],
    defaultEnv: [{ key: "MYSQL_DATABASE", value: "app" }, secret("MYSQL_ROOT_PASSWORD")],
  },
  {
    id: "mongodb",
    name: "MongoDB 7",
    image: "mongo:7",
    description: "Document database for flexible JSON-like records.",
    category: "database",
    tags: ["nosql", "document"],
    ports: [27017],
    defaultVolumes: ["mongo_data:/data/db"],
    defaultEnv: [
      { key: "MONGO_INITDB_ROOT_USERNAME", value: "root" },
      secret("MONGO_INITDB_ROOT_PASSWORD"),
    ],
  },
  {
    id: "minio",
    name: "MinIO",
    image: "minio/minio:latest",
    description: "S3-compatible object storage for files and backups.",
    category: "storage",
    tags: ["s3", "objects"],
    ports: [9000, 9001],
    commandArgv: ["server", "/data", "--console-address", ":9001"],
    defaultVolumes: ["minio_data:/data"],
    defaultEnv: [{ key: "MINIO_ROOT_USER", value: "admin" }, secret("MINIO_ROOT_PASSWORD")],
  },
  {
    id: "rabbitmq",
    name: "RabbitMQ",
    image: "rabbitmq:4-management-alpine",
    description: "AMQP message broker with a management console.",
    category: "messaging",
    tags: ["queue", "amqp"],
    ports: [5672, 15672],
    defaultVolumes: ["rabbitmq_data:/var/lib/rabbitmq"],
    defaultEnv: [{ key: "RABBITMQ_DEFAULT_USER", value: "app" }, secret("RABBITMQ_DEFAULT_PASS")],
  },
  {
    id: "nginx",
    name: "Nginx",
    image: "nginx:stable-alpine",
    description: "HTTP server and reverse proxy for web applications.",
    category: "web",
    tags: ["proxy", "http"],
    ports: [80],
    defaultEnv: [],
  },
  {
    id: "qdrant",
    name: "Qdrant",
    image: "qdrant/qdrant:latest",
    description: "Vector database for similarity search over embeddings.",
    category: "database",
    tags: ["vector", "ai", "search"],
    ports: [6333, 6334],
    defaultVolumes: ["qdrant_storage:/qdrant/storage"],
    defaultEnv: [{ key: "QDRANT__SERVICE__API_KEY" }],
  },
  {
    id: "grafana",
    name: "Grafana",
    image: "grafana/grafana:latest",
    description: "Dashboards for visualizing metrics, logs and traces.",
    category: "monitoring",
    tags: ["observability", "dashboards"],
    ports: [3000],
    defaultEnv: [{ key: "GF_SECURITY_ADMIN_PASSWORD" }],
  },
  {
    id: "prometheus",
    name: "Prometheus",
    image: "prom/prometheus:latest",
    description: "Time-series metrics collection and alerting.",
    category: "monitoring",
    tags: ["metrics", "observability"],
    ports: [9090],
    defaultEnv: [],
  },
  {
    id: "clickhouse",
    name: "ClickHouse",
    image: "clickhouse/clickhouse-server:lts",
    description: "Column-oriented SQL database for real-time analytics.",
    category: "database",
    tags: ["olap", "analytics"],
    ports: [8123, 9000],
    defaultVolumes: ["clickhouse_data:/var/lib/clickhouse"],
    defaultEnv: [{ key: "CLICKHOUSE_DB", value: "app" }, { key: "CLICKHOUSE_PASSWORD" }],
  },
  {
    id: "meilisearch",
    name: "Meilisearch",
    image: "getmeili/meilisearch:latest",
    description: "Full-text search engine with typo tolerance.",
    category: "search",
    tags: ["indexing", "full-text"],
    ports: [7700],
    defaultVolumes: ["meili_data:/meili_data"],
    defaultEnv: [{ key: "MEILI_ENV", value: "production" }, secret("MEILI_MASTER_KEY")],
  },
];

const localEntry = z.object({
  image: z.string().max(500).refine((ref) => !validateImageReference(ref)),
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  logo: z.string().optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  ports: z.array(z.number().int().min(1).max(65535)).max(50).optional(),
  commandArgv: z.array(z.string().min(1).max(2000)).max(100).optional(),
  defaultVolumes: z
    .array(
      z
        .string()
        .max(500)
        .refine((value) => {
          const trimmed = value.trim();
          if (trimmed.indexOf(":") <= 0) return false;
          const { source, target } = parseVolumeMount(trimmed);
          return (
            source.length > 0 &&
            !isHostMountSource(source) &&
            target.startsWith("/") &&
            !/\s/.test(target)
          );
        }, "Volume must use named_volume:/container/path format"),
    )
    .max(50)
    .optional(),
  supportsCloud: z.boolean().optional(),
  gpus: z
    .unknown()
    .transform((value, ctx) => {
      try {
        if (value == null) throw new Error("GPU request cannot be null");
        const normalized = normalizeComposeGpuRequests(value);
        if (!normalized.length) throw new Error("GPU request cannot be empty");
        return Array.isArray(value) ? normalized : normalized[0];
      } catch (error) {
        // diagnostics-ignore: expected catalog validation errors fall back to built-in images.
        ctx.addIssue({
          code: "custom",
          message: error instanceof Error ? error.message : "Invalid GPU request",
        });
        return z.NEVER;
      }
    })
    .optional(),
  defaultEnv: z
    .array(
      z.object({
        key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        value: z.string().optional(),
        description: z.string().optional(),
        generate: z.literal("secret").optional(),
      }),
    )
    .optional(),
});

export function sanitizeCloudCatalogEntry(raw: unknown): ImageCatalogEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.image !== "string" ||
    !record.image.trim() ||
    record.image.trim().length > 500 ||
    validateImageReference(record.image.trim())
  )
    return null;
  const entry: ImageCatalogEntry = { ...record, image: record.image.trim() };
  for (const key of ["id", "name", "logo", "description", "category"] as const) {
    if (key in entry && typeof entry[key] !== "string") delete entry[key];
  }
  if ("tags" in entry) {
    if (Array.isArray(entry.tags)) entry.tags = entry.tags.filter((v): v is string => typeof v === "string");
    else delete entry.tags;
  }
  if ("ports" in entry) {
    if (Array.isArray(entry.ports))
      entry.ports = entry.ports
        .filter((v): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535)
        .slice(0, 50);
    else delete entry.ports;
  }
  if ("commandArgv" in entry) {
    if (Array.isArray(entry.commandArgv))
      entry.commandArgv = entry.commandArgv
        .filter((v): v is string => typeof v === "string" && v.length >= 1 && v.length <= 2000)
        .slice(0, 100);
    else delete entry.commandArgv;
  }
  if ("defaultVolumes" in entry) {
    if (Array.isArray(entry.defaultVolumes))
      entry.defaultVolumes = entry.defaultVolumes
        .filter((v): v is string => {
          if (typeof v !== "string" || v.length > 500) return false;
          const trimmed = v.trim();
          if (trimmed.indexOf(":") <= 0) return false;
          const { source, target } = parseVolumeMount(trimmed);
          return source.length > 0 && !isHostMountSource(source) && target.startsWith("/") && !/\s/.test(target);
        })
        .slice(0, 50);
    else delete entry.defaultVolumes;
  }
  if ("defaultEnv" in entry) {
    if (Array.isArray(entry.defaultEnv))
      entry.defaultEnv = entry.defaultEnv.flatMap((v) => {
        if (!v || typeof v !== "object" || Array.isArray(v)) return [];
        const env = v as Record<string, unknown>;
        if (typeof env.key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(env.key)) return [];
        return [
          {
            key: env.key,
            ...(typeof env.value === "string" ? { value: env.value } : {}),
            ...(typeof env.description === "string" ? { description: env.description } : {}),
            ...(env.generate === "secret" ? { generate: "secret" as const } : {}),
          },
        ];
      });
    else delete entry.defaultEnv;
  }
  if ("supportsCloud" in entry && typeof entry.supportsCloud !== "boolean") delete entry.supportsCloud;
  if ("gpus" in entry) {
    try {
      if (entry.gpus == null) throw new Error("GPU request cannot be null");
      const normalized = normalizeComposeGpuRequests(entry.gpus);
      if (!normalized.length) throw new Error("GPU request cannot be empty");
      entry.gpus = Array.isArray(entry.gpus) ? normalized : normalized[0];
    } catch {
      // diagnostics-ignore: drop invalid optional Cloud GPU metadata without rejecting the catalog entry.
      delete entry.gpus;
    }
  }
  return entry;
}

export function catalogRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    if ("data" in raw && Array.isArray(raw.data)) return raw.data;
    if ("images" in raw && Array.isArray(raw.images)) return raw.images;
  }
  throw new Error("Invalid image catalog format.");
}

async function localEntries(): Promise<ImageCatalogEntry[]> {
  const path = process.env.OPENSHIP_IMAGE_CATALOG_PATH;
  if (!path) return builtins;
  try {
    const rows = catalogRows(JSON.parse(await readFile(path, "utf8")));
    return z.array(localEntry).parse(rows);
  } catch {
    // JSON and validation errors can quote file contents, including defaultEnv values.
    diagnostics.warn(
      "api/modules/images/builtin-catalog",
      "Cannot load OPENSHIP_IMAGE_CATALOG_PATH. Using built-in images.",
    );
    return builtins;
  }
}

export function withRegistryMirror(entries: ImageCatalogEntry[]): ImageCatalogEntry[] {
  const configured = process.env.OPENSHIP_IMAGE_REGISTRY_MIRROR?.trim();
  if (!configured) return entries;
  const mirror = configured.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (validateImageReference(`${mirror}/probe`))
    throw new Error("Invalid OPENSHIP_IMAGE_REGISTRY_MIRROR.");
  return entries.map((entry) => {
    const ref = entry.image;
    if (!ref || ref.startsWith(`${mirror}/`)) return entry;
    // Strip only an explicit Docker registry, keeping namespaces, tags and digests intact.
    const slash = ref.indexOf("/");
    const host = ref.slice(0, slash);
    const repository =
      slash > 0 && (host.includes(".") || host.includes(":") || host === "localhost")
        ? ref.slice(slash + 1)
        : ref;
    const image = `${mirror}/${repository}`;
    if (validateImageReference(image)) throw new Error("Invalid mirrored image reference.");
    return { ...entry, image };
  });
}

export async function localCatalog(params: CatalogParams): Promise<ImageCatalogEntry[]> {
  const search = params.search?.trim().toLowerCase();
  const category = params.category?.trim().toLowerCase();
  return withRegistryMirror(await localEntries()).filter((entry) => {
    if (category && entry.category?.toLowerCase() !== category) return false;
    return (
      !search ||
      [entry.id, entry.name, entry.description, entry.image, ...(entry.tags ?? [])].some((field) =>
        field?.toLowerCase().includes(search),
      )
    );
  });
}
