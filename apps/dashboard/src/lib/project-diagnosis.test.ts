import { describe, expect, it } from "vitest";
import { buildDiagnosisMarkdown, incidentDiagnosis } from "./project-diagnosis";
import type { ServiceIncidentRow } from "./api/projects";
import { ISSUE_FIXTURES } from "@/components/issues/issue-fixtures";
import { loadDictionary } from "@/i18n";

const app = { name: "Checkout", projectId: "shop", route: "/projects/shop/health" };
const issue = ISSUE_FIXTURES.mixed.find((item) => item.kind === "workload_crash_loop")!;

describe("buildDiagnosisMarkdown", () => {
  it("copies only known facts, the responsible party and the next check", () => {
    const markdown = buildDiagnosisMarkdown({
      ...app,
      issue: {
        ...issue,
        since: "2026-01-01T01:00:00Z",
        details: {
          serviceKey: "svc_web",
          exitCode: 1,
          oomKilled: false,
          restartCount: 0,
          confirmations: 3,
          registryPassword: "not-allowed",
          logExcerpt: "Connection refused",
        },
      },
    });
    for (const expected of [
      "Checkout",
      app.route,
      "App exited (exit 1)",
      "You can fix this",
      "exitCode=1",
      "oomKilled=false",
      "restartCount=0",
      "since=2026-01-01T01:00:00Z",
      "confirmations=3",
      "Connection refused",
      "View logs",
      "/projects/p2/logs?previous=1&service=svc_web",
    ]) {
      expect(markdown).toContain(expected);
    }
    expect(markdown).not.toContain("not-allowed");
    expect(markdown).not.toContain(issue.message);
  });

  it("hides every variable and scrubs credentials and known env literals from log excerpts", () => {
    const result = buildDiagnosisMarkdown({
      ...app,
      env: [
        { key: "FEATURE", value: "internal-only" },
        { key: "API_KEY", value: "do-not-print" },
        { key: "INVALID=assignment" },
      ],
      logExcerpt: [
        "Startup failed",
        "FEATURE=internal-only secret=do-not-print",
        "Bearer example-secret sk-proj-apikey opsh_pat_mytoken",
        "https://username:pw@example.org/path",
        "-----BEGIN PRIVATE KEY-----\nprivate material\n-----END PRIVATE KEY-----",
      ].join("\n"),
    });
    expect(result).toContain("FEATURE=(hidden)");
    expect(result).toContain("API_KEY=(hidden)");
    expect(result).toContain("Startup failed");
    expect(result).toContain("https://***@example.org/path");
    expect(result).not.toMatch(
      /internal-only|do-not-print|assignment|example-secret|sk-proj|opsh_pat|username|private material|PRIVATE KEY/,
    );
  });

  it("redacts complete multiline credentials before limiting the excerpt", () => {
    const result = buildDiagnosisMarkdown({
      ...app,
      logs: [
        "-----BEGIN PRIVATE KEY-----",
        "sensitive".repeat(800),
        "-----END PRIVATE KEY-----",
        "error",
      ],
    });
    expect(result).not.toContain("sensitive");
    expect(result).toContain("error");
    expect(buildDiagnosisMarkdown({ ...app, logExcerpt: "x".repeat(8000) }).length).toBeLessThan(
      4400,
    );
  });

  it("scrubs named secrets in logs even when the environment listing is masked or inaccessible", () => {
    const result = buildDiagnosisMarkdown({
      ...app,
      logExcerpt:
        'API_KEY=private-key\n{"password": "secret words"}\nGET https://example.org/api?token=unlisted&status=fail',
    });
    expect(result).not.toMatch(/private-key|secret words|unlisted/);
    expect(result).toContain("status=fail");
  });

  it("keeps unavailable data out of the diagnosis", () => {
    const result = buildDiagnosisMarkdown({
      ...app,
      issue: { ...issue, details: { exitCode: null, restartCount: undefined } },
    });
    expect(result).not.toMatch(/exitCode=|restartCount=|oomKilled=|undefined|null|0 restarts/);
  });

  it("localizes the same memory diagnosis for a saved project incident", async () => {
    const row: ServiceIncidentRow = {
      id: "incident",
      projectId: "shop",
      serviceId: null,
      serviceKey: "__app__",
      serviceName: "shop",
      serverId: null,
      containerId: null,
      kind: "down",
      status: "resolved",
      reason: null,
      exitCode: 137,
      restartCount: 1,
      oomKilled: true,
      logExcerpt: "Memory pressure",
      openedAt: "2026-09-01",
      lastSeenAt: "2026-09-01",
      resolvedAt: "2026-09-02",
    };
    const zh = await loadDictionary("zh");
    const input = incidentDiagnosis({ id: "shop", name: "店铺" }, row);
    const result = buildDiagnosisMarkdown(input, zh.issues);
    expect(result).toContain("内存不足");
    expect(result).toContain("调整资源");
    expect(result).toContain("/projects/shop/advanced");
    expect(result).toContain("resolvedAt=2026-09-02");
    expect(result).toContain("oomKilled=true");
  });
});
