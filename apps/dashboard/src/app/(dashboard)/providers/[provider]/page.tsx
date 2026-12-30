import { notFound } from "next/navigation";
import { isDifyCloudProviderEnabled } from "@repo/core";
import { ProviderWorkspace } from "@/components/providers/ProviderWorkspace";

export default async function ProviderPage({ params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!isDifyCloudProviderEnabled(provider)) notFound();
  return <ProviderWorkspace provider={provider} />;
}
