import { describe, expect, it } from "vitest";
import { findServiceReferences } from "./service-references";

const target = { id: "1", name: "db", advanced: { alias: "store" } };
const web = { id: "2", name: "web" };

describe("findServiceReferences", () => {
  it.each([
    "postgres://user:p%40ss@db:5432/app",
    "redis://db",
    "http://db:8080/a",
    " db ",
    "DB:5432",
    "postgresql://user@STORE:5432/database",
  ])("recognizes the host in %s", (value) => {
    expect(
      findServiceReferences(target, [web], [{ serviceId: web.id, key: "URL", value }]),
    ).toEqual([
      {
        referencingServiceId: web.id,
        referencingServiceName: "web",
        via: ["env_key"],
        envKeys: ["URL"],
      },
    ]);
  });

  it.each([
    "db-replica",
    "db.example:5432",
    "redis://mydb",
    "https://db:secret@other/db?host=db",
    "not a url",
    "db:password",
    "https://other.example/db",
    "http://[",
    "",
  ])("ignores %s", (value) => {
    expect(findServiceReferences(target, [{ ...web, environment: { OTHER: value } }], [])).toEqual(
      [],
    );
  });

  it("unifies both paths, excludes self and returns names only", () => {
    const result = findServiceReferences(
      target,
      [
        { ...target, dependsOn: ["db"] },
        { ...web, dependsOn: ["db"], environment: { DB_HOST: "db", SERVICE_URL: "http://db" } },
        { id: "3", name: "worker", dependsOn: ["db"] },
      ],
      [
        { serviceId: "1", key: "SELF", value: "db" },
        { serviceId: "2", key: "DB_HOST", value: "db" },
        { serviceId: "2", key: "DATABASE_URL", value: "postgres://user:topsecret@db:5432" },
        { serviceId: "foreign", key: "OTHER", value: "db" },
      ],
    );
    expect(result).toEqual([
      {
        referencingServiceId: "2",
        referencingServiceName: "web",
        via: ["depends_on", "env_key"],
        envKeys: ["DATABASE_URL", "DB_HOST", "SERVICE_URL"],
      },
      {
        referencingServiceId: "3",
        referencingServiceName: "worker",
        via: ["depends_on"],
        envKeys: [],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("topsecret");
  });

  it("resolves explicit Compose templates, respects overrides and never mixes scopes", () => {
    const service = {
      ...web,
      environment: { URL: "redis://${HOST}", SHADOWED: "db" },
      advanced: { environmentTemplateKeys: ["URL"] },
    };
    const vars = [
      { serviceId: null, key: "HOST", value: "db" },
      { serviceId: "2", key: "SHADOWED", value: "other" },
      { serviceId: "2", key: "HOST", value: "other", environment: "preview" },
      { serviceId: "2", key: "SHADOWED", value: "other", environment: "preview" },
    ];
    expect(findServiceReferences(target, [service], vars)).toMatchObject([{ envKeys: ["URL"] }]);
  });

  it("keeps production readers when a hostname is overridden only in preview", () => {
    const service = { ...web, environment: { HOST: "db" } };
    const vars = [{ serviceId: web.id, key: "HOST", value: "other", environment: "preview" }];
    expect(findServiceReferences(target, [service], vars)).toMatchObject([{ envKeys: ["HOST"] }]);
  });
});
