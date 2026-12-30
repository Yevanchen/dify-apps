// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SystemIssue } from "@/lib/api/issues";
import { baseDictionary } from "@/i18n";
import { CopyDiagnosisButton, IssueRow } from "./IssueRow";
import { ISSUE_FIXTURES } from "./issue-fixtures";

const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  toast: vi.fn(),
  getEnv: vi.fn(),
  listIncidents: vi.fn(),
  serviceEnv: vi.fn(),
}));
vi.mock("@/lib/clipboard", () => ({ copyText: mocks.copy }));
vi.mock("@/components/toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/api/projects", () => ({
  projectsApi: { getEnv: mocks.getEnv, listIncidents: mocks.listIncidents },
}));
vi.mock("@/lib/api/services", () => ({ servicesApi: { getEnv: mocks.serviceEnv } }));

const crash = ISSUE_FIXTURES.mixed.find((issue) => issue.kind === "workload_crash_loop")!;
const copy = baseDictionary.issues.diagnosis;
let host: HTMLDivElement;
let root: Root;
const resolve = vi.fn();
const fix = vi.fn();
const render = (issue: SystemIssue) =>
  act(async () => {
    root.render(
      <IssueRow
        issue={issue}
        busy={false}
        onResolve={resolve}
        onInfraFix={fix}
        density="comfortable"
      />,
    );
  });
const copyButton = () =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${copy.copy}"]`)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.getEnv.mockResolvedValue({ data: [{ key: "DB_URL", value: "private-db" }] });
  mocks.copy.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("attributes a crash and offers paused logs without a mutation", async () => {
  await render({ ...crash, details: { exitCode: 1, restartCount: 7 } });
  expect(host.textContent).toContain("App exited (exit 1) · 7 restarts");
  expect(host.textContent).toContain("App code · You can fix this");
  expect(host.querySelector('a[href="/projects/p2/logs?previous=1"]')?.textContent).toBe(
    "View logs",
  );
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(host.querySelector("button")).toBe(copyButton());
  expect(mocks.getEnv).not.toHaveBeenCalled();
});

it("shows the resource settings for a memory kill, retaining the health link on the title", async () => {
  await render({ ...crash, details: { oomKilled: true, exitCode: 137 } });
  expect(host.textContent).toContain("Ran out of memory");
  expect(host.querySelector('a[href="/projects/p2/advanced"]')?.textContent).toBe(
    "Adjust resources",
  );
  expect(host.querySelector('a[href="/projects/p2/health"]')?.textContent).toBe(crash.title);
});

it("leaves a server check to an admin and keeps the existing repair and resolution controls", async () => {
  await render(ISSUE_FIXTURES.mixed.find((item) => item.kind === "server_unreachable")!);
  expect(host.textContent).toContain("Infrastructure · Admin needed");
  expect(host.querySelector('a[title="View server"]')?.getAttribute("href")).toBe("/servers/s2");
  await render(ISSUE_FIXTURES.mixed.find((item) => item.kind === "edge_down")!);
  host.querySelector("button")!.click();
  expect(fix).toHaveBeenCalledOnce();
  expect(host.querySelector('a[title="Check components"]')).toBeNull();
  await render(ISSUE_FIXTURES.mixed.find((item) => item.kind === "domain_unverified")!);
  expect(host.textContent).toContain("Configuration · You can fix this");
  host.querySelector("button")!.click();
  expect(resolve).toHaveBeenCalledOnce();
  expect(host.querySelector('a[title="Check domains"]')).toBeNull();
});

it("copies a scrubbed diagnosis and displays the review note only after success", async () => {
  await render({
    ...crash,
    details: { logExcerpt: "panic! private-db Bearer secret opsh_pat_token" },
  });
  await act(async () => copyButton().click());
  expect(mocks.getEnv).toHaveBeenCalledWith("p2");
  expect(mocks.copy).toHaveBeenCalledOnce();
  const markdown = mocks.copy.mock.calls[0][0];
  expect(markdown).toContain("DB_URL=(hidden)");
  expect(markdown).toContain("panic!");
  expect(markdown).not.toMatch(/private-db|secret|opsh_pat/);
  expect(mocks.toast).toHaveBeenCalledWith("success", copy.note, copy.copied);
  expect(fix).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
});

it("keeps the evidence copyable without env access and opens CopyRefusedModal on clipboard denial", async () => {
  mocks.getEnv.mockRejectedValueOnce(new Error("forbidden"));
  mocks.copy.mockRejectedValueOnce(new Error("clipboard disabled"));
  await render(crash);
  await act(async () => copyButton().click());
  expect(mocks.copy).toHaveBeenCalledWith(expect.stringContaining(crash.target.name));
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  const textarea = dialog?.querySelector("textarea");
  expect(textarea?.value).toContain(crash.target.name);
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(copyButton().disabled).toBe(false);
});

it("pairs live logs with the selected service only and hides both shared and local values", async () => {
  mocks.listIncidents.mockResolvedValueOnce({
    open: [
      { id: "web", projectId: "p2", serviceKey: "svc_web", kind: "down", oomKilled: true },
      { id: "job", projectId: "p2", serviceKey: "svc_job", kind: "crash_loop", exitCode: 3 },
    ],
  });
  mocks.serviceEnv.mockResolvedValueOnce({ vars: [{ key: "WORKER", value: "private-user" }] });
  await act(async () =>
    root.render(
      <CopyDiagnosisButton
        lookupIncident
        serviceKey="svc_job"
        input={{
          projectId: "p2",
          name: "Store",
          route: "/projects/p2/logs",
          logs: ["Trace: private-user at private-db"],
        }}
      />,
    ),
  );
  await act(async () => copyButton().click());
  expect(mocks.serviceEnv).toHaveBeenCalledWith("p2", "svc_job");
  const text = mocks.copy.mock.calls[0][0];
  expect(text).toContain("exitCode=3");
  expect(text).toContain("WORKER=(hidden)");
  expect(text).toContain("DB_URL=(hidden)");
  expect(text).not.toMatch(/private-user|private-db|svc_web|Ran out of memory/);
});

it("does not overwrite the clipboard if the user leaves before the masked listing returns", async () => {
  let finish!: (result: { data: [] }) => void;
  mocks.getEnv.mockReturnValueOnce(
    new Promise((done) => {
      finish = done;
    }),
  );
  await render(crash);
  await act(async () => copyButton().click());
  await act(async () => root.render(null));
  await act(async () => finish({ data: [] }));
  expect(mocks.copy).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
});
