import { expect, it, vi } from "vitest";
import ProviderPage from "./page";
import ProviderComputePage from "./compute/page";

vi.mock("@/components/providers/ProviderWorkspace", () => ({ ProviderWorkspace: () => null }));
vi.mock("@/components/providers/ComputeDestinations", () => ({ ComputeDestinations: () => null }));

it("returns not found for both retired provider entry points", async () => {
  const params = Promise.resolve({ provider: "oblien" });
  const notFound = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };
  await expect(ProviderPage({ params })).rejects.toMatchObject(notFound);
  await expect(ProviderComputePage({ params, searchParams: Promise.resolve({}) })).rejects.toMatchObject(notFound);
});

it("keeps provider and compute links for enabled accounts", async () => {
  const params = Promise.resolve({ provider: "aws" });
  expect((await ProviderPage({ params })).props).toMatchObject({ provider: "aws" });
  const result = await ProviderComputePage({ params, searchParams: Promise.resolve({ from: "servers" }) });
  expect(result.props).toMatchObject({ initialProvider: "aws", fromServers: true });
});
