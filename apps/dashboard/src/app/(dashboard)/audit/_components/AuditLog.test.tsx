// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AUDIT_CATEGORIES } from "@repo/core";
import { auditApi } from "@/lib/api";
import { AuditLog } from "./AuditLog";

let searchParams: URLSearchParams;
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => searchParams,
}));
vi.mock("@/context/ModalContext", () => ({ useModal: () => ({}) }));
vi.mock("@/context/ToastContext", () => ({ useToast: () => ({}) }));
vi.mock("@/lib/api", () => ({ auditApi: { list: vi.fn(), facets: vi.fn() } }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  vi.mocked(auditApi.list).mockResolvedValue({ data: [], total: 0, page: 1, perPage: 50 });
  vi.mocked(auditApi.facets).mockResolvedValue({
    total: 0,
    categories: AUDIT_CATEGORIES.map((category) => ({ ...category, count: 0 })),
    sources: [],
    clients: [],
    actors: [],
    settings: { enabled: true, retentionDays: 90 },
    canManage: false,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function renderAudit(query = "") {
  searchParams = new URLSearchParams(query);
  await act(async () => root.render(<AuditLog />));
}

it("hides Billing and keeps the eight remaining audit category tabs", async () => {
  await renderAudit();
  expect(container.textContent).not.toContain("Billing");
  expect(container.querySelector('a[href="/audit?category=billing"]')).toBeNull();
  for (const id of ["deployments", "apps", "domains", "servers", "members", "agent", "security", "system"]) {
    expect(container.querySelector(`a[href="/audit?category=${id}"]`)).not.toBeNull();
  }
});

it("falls back to All for a billing link in both the feed and the facets", async () => {
  await renderAudit("?category=billing");
  expect(container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe("/audit");
  expect(auditApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: undefined }));
  expect(auditApi.facets).toHaveBeenCalledWith(expect.objectContaining({ category: undefined }));
});

it("keeps a visible category filter from the URL", async () => {
  await renderAudit("?category=security");
  expect(auditApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "security" }));
  expect(auditApi.facets).toHaveBeenCalledWith(expect.objectContaining({ category: "security" }));
});
