import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const namespaces = ["dashboard", "chrome", "issues", "deployments", "settings"];
const jargon = /kubeconfig|ResourceQuota|PodSecurity|kubectl|helm[\s-]+chart/i;
const cliReferences = /\bopenship(?:\.json|\s+(?:login|init|config|deploy|promote|status|up))\b/g;

function hasOldBrand(text: string) {
  return /openship/i.test(text.replace(cliReferences, ""));
}

// Check displayed values, never internal translation keys. Report the exact leaf to fix.
function violations(value: unknown, path: string, fails: (text: string) => boolean): string[] {
  if (value === undefined) throw new Error(`Missing copy namespace ${path}`);
  if (typeof value === "string") return fails(value) ? [path] : [];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) =>
    violations(child, `${path}.${key}`, fails),
  );
}

describe.each(["en", "zh"])("%s demo copy", (locale) => {
  const load = (namespace: string) =>
    JSON.parse(
      readFileSync(new URL(`./locales/${locale}/${namespace}.json`, import.meta.url), "utf8"),
    );

  it.each(namespaces)("keeps Kubernetes jargon out of %s", (namespace) => {
    expect(violations(load(namespace), namespace, (text) => jargon.test(text))).toEqual([]);
  });

  it("uses the current product name in navigation, app setup and access settings", () => {
    const { pages, controlPlane } = load("dashboard");
    const { mcp, tokens } = load("settings");
    const active = {
      chrome: load("chrome"),
      dashboard: { pages, controlPlane },
      settings: { mcp, tokens },
    };
    expect(violations(active, locale, hasOldBrand)).toEqual([]);
  });
});

it("exempts only the literal CLI and config references within a sentence", () => {
  expect(
    hasOldBrand("Run openship login, openship up and openship deploy with openship.json"),
  ).toBe(false);
  expect(hasOldBrand("OpenShip uses openship.json")).toBe(true);
  expect(hasOldBrand("登录 Openship 后运行 openship login")).toBe(true);
  expect(hasOldBrand("your openship instance")).toBe(true);
});

it("names both the installed app and its shortcut Dify Apps", () => {
  const manifest = new URL("../../public/site.webmanifest", import.meta.url);
  expect(JSON.parse(readFileSync(manifest, "utf8"))).toMatchObject({
    name: "Dify Apps",
    short_name: "Dify Apps",
  });
});
