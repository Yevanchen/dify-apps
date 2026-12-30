import { normalizeImageRef } from "./backup-image-detect";
import { parseVolumeMount } from "./volume-spec";

type Category =
  | "relational"
  | "cache"
  | "document"
  | "search"
  | "vector"
  | "object_storage"
  | "queue"
  | "timeseries"
  | "graph"
  | "kv";

function store(
  repositories: string[],
  displayName: string,
  category: Category,
  defaultPort: number | null,
  defaultDataPath: string | null,
) {
  return { repositories, displayName, category, defaultPort, defaultDataPath };
}

/** Hints for storage review only. This does not select a backup method or write a mount. */
export const DATA_STORE_CATALOG = [
  store(["postgres", "postgresql"], "PostgreSQL", "relational", 5432, "/var/lib/postgresql/data"),
  store(["postgis"], "PostGIS", "relational", 5432, "/var/lib/postgresql/data"),
  store(
    ["timescaledb", "timescaledb-ha"],
    "TimescaleDB",
    "timeseries",
    5432,
    "/var/lib/postgresql/data",
  ),
  store(
    ["pgvector", "pgvector-rs", "pgvecto-rs"],
    "pgvector",
    "vector",
    5432,
    "/var/lib/postgresql/data",
  ),
  store(["supabase/postgres"], "Supabase Postgres", "relational", 5432, "/var/lib/postgresql/data"),
  store(["mysql", "mysql-server"], "MySQL", "relational", 3306, "/var/lib/mysql"),
  store(["mariadb", "mariadb-server"], "MariaDB", "relational", 3306, "/var/lib/mysql"),
  store(
    ["percona", "percona-server", "percona-server-mysql"],
    "Percona Server",
    "relational",
    3306,
    "/var/lib/mysql",
  ),
  store(
    ["cockroach", "cockroachdb"],
    "CockroachDB",
    "relational",
    26257,
    "/cockroach/cockroach-data",
  ),
  store(["tidb", "tidb-server"], "TiDB", "relational", 4000, "/data"),
  store(
    ["clickhouse", "clickhouse-server"],
    "ClickHouse",
    "relational",
    8123,
    "/var/lib/clickhouse",
  ),
  store(["sqlite", "sqlite3"], "SQLite", "relational", null, null),
  store(["pocketbase"], "PocketBase", "relational", 8090, "/pb/pb_data"),
  store(["directus"], "Directus", "relational", 8055, "/directus/database"),
  store(["nocodb"], "NocoDB", "relational", 8080, "/usr/app/data"),
  store(["mssql/server", "mssql-server-linux"], "SQL Server", "relational", 1433, "/var/opt/mssql"),
  store(["oracle-xe", "oracle-free"], "Oracle Database", "relational", 1521, "/opt/oracle/oradata"),
  store(["redis", "redis-stack", "redis-stack-server"], "Redis", "cache", 6379, "/data"),
  store(["valkey"], "Valkey", "cache", 6379, "/data"),
  store(["keydb"], "KeyDB", "cache", 6379, "/data"),
  store(["dragonfly", "dragonflydb"], "Dragonfly", "cache", 6379, "/data"),
  store(["memcached"], "Memcached", "cache", 11211, null),
  store(["mongo", "mongodb", "mongodb-community-server"], "MongoDB", "document", 27017, "/data/db"),
  store(["couchdb"], "CouchDB", "document", 5984, "/opt/couchdb/data"),
  store(["couchbase", "couchbase-server"], "Couchbase", "document", 8091, "/opt/couchbase/var"),
  store(["arangodb"], "ArangoDB", "document", 8529, "/var/lib/arangodb3"),
  store(["rethinkdb"], "RethinkDB", "document", 28015, "/data"),
  store(["surrealdb"], "SurrealDB", "document", 8000, "/data"),
  store(
    ["elasticsearch", "elasticsearch-oss"],
    "Elasticsearch",
    "search",
    9200,
    "/usr/share/elasticsearch/data",
  ),
  store(["opensearch"], "OpenSearch", "search", 9200, "/usr/share/opensearch/data"),
  store(["meilisearch"], "Meilisearch", "search", 7700, "/meili_data"),
  store(["typesense"], "Typesense", "search", 8108, "/data"),
  store(["solr"], "Solr", "search", 8983, "/var/solr"),
  store(["qdrant"], "Qdrant", "vector", 6333, "/qdrant/storage"),
  store(["milvus"], "Milvus", "vector", 19530, "/var/lib/milvus"),
  store(["weaviate"], "Weaviate", "vector", 8080, "/var/lib/weaviate"),
  store(["chroma", "chromadb"], "Chroma", "vector", 8000, "/chroma/chroma"),
  store(["minio"], "MinIO", "object_storage", 9000, "/data"),
  store(["garage"], "Garage", "object_storage", 3900, "/var/lib/garage"),
  store(["rustfs"], "RustFS", "object_storage", 9000, "/data"),
  store(["seaweedfs"], "SeaweedFS", "object_storage", 9333, "/data"),
  store(["rabbitmq"], "RabbitMQ", "queue", 5672, "/var/lib/rabbitmq"),
  store(["nats", "nats-server"], "NATS", "queue", 4222, null),
  store(["kafka", "cp-kafka", "kafka-native"], "Kafka", "queue", 9092, "/var/lib/kafka/data"),
  store(["redpanda"], "Redpanda", "queue", 9092, "/var/lib/redpanda/data"),
  store(["pulsar", "pulsar-all"], "Pulsar", "queue", 6650, "/pulsar/data"),
  store(["emqx", "emqx-enterprise"], "EMQX", "queue", 1883, "/opt/emqx/data"),
  store(["mosquitto", "eclipse-mosquitto"], "Mosquitto", "queue", 1883, "/mosquitto/data"),
  store(["influxdb"], "InfluxDB", "timeseries", 8086, "/var/lib/influxdb2"),
  store(["prometheus"], "Prometheus", "timeseries", 9090, "/prometheus"),
  store(
    ["victoria-metrics", "victoriametrics"],
    "VictoriaMetrics",
    "timeseries",
    8428,
    "/victoria-metrics-data",
  ),
  store(["loki"], "Loki", "timeseries", 3100, "/loki"),
  store(["tempo"], "Tempo", "timeseries", 3200, "/var/tempo"),
  store(["jaeger", "jaegertracing/all-in-one"], "Jaeger", "timeseries", 16686, null),
  store(["cassandra"], "Cassandra", "kv", 9042, "/var/lib/cassandra"),
  store(["scylla", "scylladb"], "ScyllaDB", "kv", 9042, "/var/lib/scylla"),
  store(["etcd"], "etcd", "kv", 2379, "/etcd-data"),
  store(["consul"], "Consul", "kv", 8500, "/consul/data"),
  store(["vault"], "Vault", "kv", 8200, "/vault/file"),
  store(["neo4j"], "Neo4j", "graph", 7687, "/data"),
] as const;

const byRepository = new Map(
  DATA_STORE_CATALOG.flatMap((entry) => entry.repositories.map((repo) => [repo, entry] as const)),
);

export function classifyDataStoreImage(image: string | null | undefined) {
  const ref = normalizeImageRef(image?.toLowerCase() ?? "");
  const parts = ref.split(":")[0]!.split("/");
  // Specific publisher variants win over the last path segment on mirrors.
  const repo = parts.slice(-2).join("/");
  const entry = byRepository.get(repo) ?? byRepository.get(parts.at(-1)!);
  if (!entry) {
    return {
      isDataStore: false,
      category: null,
      displayName: null,
      defaultDataPath: null,
      defaultPort: null,
    } as const;
  }
  const { displayName, category, defaultPort } = entry;
  let defaultDataPath = entry.defaultDataPath;
  if (repo === "bitnami/postgresql") defaultDataPath = "/bitnami/postgresql";
  else if (
    parts.at(-1) === "postgres" &&
    repo !== "supabase/postgres" &&
    Number(ref.match(/:(\d+)/)?.[1]) >= 18
  ) {
    defaultDataPath = "/var/lib/postgresql";
  }
  return { isDataStore: true, category, displayName, defaultDataPath, defaultPort } as const;
}

/** Anonymous, incomplete and read-only mounts cannot retain writes across replacements. */
export function hasPersistentDataVolume(volumes?: readonly string[] | null): boolean {
  return !!volumes?.some((raw) => {
    const { source, target, options } = parseVolumeMount(raw);
    return source.trim() !== "" && target.startsWith("/") && !options.includes("ro");
  });
}
