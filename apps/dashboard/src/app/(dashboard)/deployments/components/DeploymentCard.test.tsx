// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { baseDictionary as t } from "@/i18n";
import { mapRowToDeployment } from "../utils";
import { DeploymentCard } from "./DeploymentCard";

vi.mock("@/lib/api", () => ({ projectsApi: {}, deployApi: {} }));

const fullHash = "0123456789abcdef0123456789abcdef01234567";
const createdAt = "2026-01-15T18:34:20.000Z";
const deployment = mapRowToDeployment({
  id: "release", version: 8, status: "ready", isActive: true, projectName: "Demo",
  commitSha: fullHash, createdAt, buildDurationMs: 65000,
  meta: { gitProvider: "github", gitOwner: "owner", gitRepo: "repo" },
});
const copySelector = `button[aria-label="${t.deployments.card.copyCommitSha}"]`;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(createdAt).getTime() + 120_000);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps Active with its version and shows the exact local time behind the relative age", async () => {
  await act(async () => root.render(<DeploymentCard deployment={deployment} />));
  const version = host.querySelector('[title="Version 8"]')!;
  expect(version.nextElementSibling?.textContent).toBe(t.deployments.card.active);
  expect(version.parentElement?.classList.contains("inline-flex")).toBe(true);
  const time = host.querySelector("time")!;
  expect(time.dateTime).toBe(createdAt);
  expect(time.textContent).toBe("2m ago");
  expect(time.title).toBe(new Date(createdAt).toLocaleString("en", { dateStyle: "full", timeStyle: "long" }));
  expect(host.querySelector('[data-icon="clock"]')?.parentElement?.classList.contains("tabular-nums")).toBe(true);
  expect(host.textContent).toContain("1m 5s");
});

it("copies only the full SHA without navigating, then clears feedback and keeps the short SHA link", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const bubble = vi.fn();
  await act(async () => root.render(<div onClick={bubble}><DeploymentCard deployment={deployment} /></div>));
  const copy = host.querySelector<HTMLButtonElement>(copySelector)!;
  const commit = copy.previousElementSibling as HTMLButtonElement;
  expect(commit.textContent).toBe(fullHash.slice(0, 7));
  await act(async () => copy.click());
  expect(write).toHaveBeenCalledExactlyOnceWith(fullHash);
  expect(open).not.toHaveBeenCalled();
  expect(bubble).not.toHaveBeenCalled();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(t.settings.common.copied);
  expect(copy.querySelector('[data-icon="check"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1600));
  expect(copy.querySelector('[data-icon="copy"]')).not.toBeNull();
  await act(async () => commit.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(`https://github.com/owner/repo/commit/${fullHash}`, "_blank", "noopener,noreferrer");
  expect(write).toHaveBeenCalledTimes(1);
});

it("offers manual copy of just the SHA when the clipboard is denied, without claiming success", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Denied"));
  await act(async () => root.render(<DeploymentCard deployment={deployment} />));
  await act(async () => host.querySelector<HTMLButtonElement>(copySelector)!.click());
  expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe(fullHash);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("");
});

it.each([null, "  "])("never falls back to copying a short SHA when fullHash is %j", async (missing) => {
  const legacy = { ...deployment, version: null, commit: { ...deployment.commit, fullHash: missing } };
  await act(async () => root.render(<DeploymentCard deployment={legacy} />));
  expect(host.textContent).toContain(t.deployments.card.active);
  expect(host.textContent).toContain(deployment.commit.hash);
  expect(host.querySelector(copySelector)).toBeNull();
});
