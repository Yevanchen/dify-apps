import { getCredentialProvider } from "@repo/core";
import { expect, it } from "vitest";
import { baseDictionary } from "@/i18n";
import { integrationCatalog } from "./IntegrationCatalog";

it("checks the credential and integration IDs before grouping providers", () => {
  const aws = getCredentialProvider("aws-compute")!;
  const oblien = getCredentialProvider("oblien")!;
  const catalog = integrationCatalog([
    aws,
    { ...oblien, integration: aws.integration },
    { ...aws, id: "legacy", integration: { id: "oblien", section: "cloud" } },
    { ...oblien, integration: undefined },
  ], baseDictionary.settings.credentials);
  expect(catalog.find(({ id }) => id === "aws")?.providers).toEqual([aws]);
  expect(catalog.map(({ id }) => id)).not.toContain("oblien");
});
