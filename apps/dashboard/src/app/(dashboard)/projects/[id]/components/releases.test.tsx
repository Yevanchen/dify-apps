// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeploymentsContent } from "@/app/(dashboard)/deployments/components/DeploymentsContent";
import { I18nProvider } from "@/components/i18n-provider";
import ManagedAppRow from "@/components/overview/ManagedAppRow";
import { baseDictionary as t } from "@/i18n";
import { ConfigDiff } from "./ConfigDiff";

vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/app/deployments",
  useSearchParams: () => new URLSearchParams(),
}));

const request = vi.fn();
const { configDiff, promote } = t.dashboard.controlPlane;
const release = {
  id: "new", projectId: "app", status: "ready", environment: "preview",
  version: 2, createdAt: "2026-12-01T00:00:00Z",
};
const previous = { ...release, version: 1, id: "old" };
const page = (data = [release, previous]) => ({ data, page: 1, perPage: 20, total: data.length });
const diff = {
  fromDeploymentId: "old", toDeploymentId: "new", fromConfig: { port: 80 }, toConfig: { port: 81 },
  lines: [{ type: "context", text: "{" }, { type: "remove", text: "  port: 80" }, { type: "add", text: "  port: 81" }],
};
const promoted = { deployment_id: "build-prod", project_id: "prod", environment: "production", sourceDeploymentId: "new" };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", request.mockReset());
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (content: ReactNode) => act(async () => root.render(<I18nProvider>{content}</I18nProvider>));
const respond = (body: unknown, status = 200) => request.mockResolvedValueOnce(Response.json(body, { status }));
const modal = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const click = (text: string, scope: HTMLElement = host) => act(async () => {
  const button = [...scope.querySelectorAll("button")].find(node => node.textContent === text);
  expect(button, text).toBeDefined();
  button!.click();
});

it("links the config chip to the project diff without changing the history link", async () => {
  await render(<ManagedAppRow project={{ ...release, id: "a b", name: "App", slug: "app", framework: "docker", updatedAt: release.createdAt }} />);
  expect(host.querySelector(`[aria-label="${t.dashboard.controlPlane.configLink}"]`)?.getAttribute("href"))
    .toBe("/projects/a%20b/deployments?tab=config");
  expect(host.querySelector(`[aria-label="${t.dashboard.controlPlane.deploymentsLink}"]`)?.getAttribute("href"))
    .toBe("/projects/a%20b/deployments");
});

it("compares releases from oldest to newest, renders the server's lines and can reverse them", async () => {
  respond(page());
  respond({ data: diff });
  await render(<ConfigDiff projectId="app" />);
  expect(request.mock.calls[1][0].href).toMatch(/\/api\/projects\/app\/deployments\/config-diff\?from=old&to=new$/);
  expect(request.mock.calls[1][1].method).toBe("GET");
  const lines = host.querySelectorAll("pre > span");
  expect([...lines].map(line => line.textContent)).toEqual(["  {", "-   port: 80", "+   port: 81"]);
  expect(lines[1].className).toContain("bg-danger/10");
  expect(lines[2].className).toContain("bg-success/10");

  respond({ data: { ...diff, fromDeploymentId: "new", toDeploymentId: "old", lines: [] } });
  await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${configDiff.from}"]`)!.click());
  const newer = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes("v2"));
  await act(async () => newer!.click());
  expect(request.mock.calls[2][0].search).toBe("?from=new&to=old");
  expect(host.textContent).toContain(configDiff.unchanged);
});

it("waits for deployment history, then explains why a single release cannot be compared", async () => {
  const pending = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(pending.promise);
  await render(<ConfigDiff projectId="app" />);
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  await act(async () => pending.resolve(Response.json(page([release]))));
  expect(host.textContent).toContain(configDiff.needReleases);
  expect(request).toHaveBeenCalledOnce();
});

it("keeps errors retryable and distinguishes unavailable snapshots from an unchanged config", async () => {
  respond(page());
  respond({ error: "Snapshots denied" }, 403);
  await render(<ConfigDiff projectId="app" />);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Snapshots denied");
  respond({ data: { ...diff, fromConfig: null, toConfig: null, lines: [] } });
  await click(t.deployments.retry);
  expect(host.textContent).toContain(configDiff.unavailable);
});

it("rejects a diff for another deployment instead of displaying it under the selected versions", async () => {
  respond(page());
  respond({ data: { ...diff, toDeploymentId: "other" } });
  await render(<ConfigDiff projectId="app" />);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(configDiff.failed);
  expect(host.querySelector("pre")).toBeNull();
});

it("only offers promotion for ready previews and requires confirmation before posting", async () => {
  respond(page([release, { ...previous, status: "failed" }, { ...previous, id: "live", environment: "production" }]));
  await render(<DeploymentsContent projectId="app" projectName="App" hideHeader hideSidebar />);
  expect([...host.querySelectorAll("button")].filter(b => b.textContent === promote.action)).toHaveLength(1);
  await click(promote.action);
  expect(modal()?.textContent).toContain(release.id);
  await click(t.settings.common.cancel, modal()!);
  expect(request).toHaveBeenCalledOnce();
  await click(promote.action);
  const pending = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(pending.promise);
  await click(promote.action, modal()!);
  expect(request.mock.calls[1][0].pathname).toMatch(/\/api\/projects\/app\/promote$/);
  expect(request.mock.calls[1][1]).toMatchObject({ method: "POST", body: JSON.stringify({ deploymentId: "new" }) });
  expect(modal()?.querySelectorAll("button:disabled")).toHaveLength(2);
  await act(async () => pending.resolve(Response.json({ data: promoted })));
  expect(modal()).toBeNull();
  expect(host.querySelector('a[href="/build/build-prod"]')?.textContent).toBe(promote.started);
});

it("uses the preview project's runtime even with production variables and keeps a failed promotion in the dialog", async () => {
  respond(page([{ ...release, environment: "production" }]));
  await render(<DeploymentsContent projectId="app" projectEnvironmentType="preview" hideHeader hideSidebar />);
  await click(promote.action);
  respond({ error: "Production access denied" }, 403);
  await click(promote.action, modal()!);
  expect(modal()?.querySelector('[role="alert"]')?.textContent).toBe("Production access denied");
  respond({ data: { ...promoted, sourceDeploymentId: "wrong" } });
  await click(promote.action, modal()!);
  expect(modal()?.querySelector('[role="alert"]')?.textContent).toBe(promote.unconfirmed);
  expect(host.textContent).not.toContain(promote.started);
});
