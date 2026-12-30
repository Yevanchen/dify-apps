import { diagnostics as errorDiagnostics } from "@repo/core/diagnostics";
import { serverApi } from "@/lib/server/api";
import DashboardHomeClient from "./DashboardHomeClient";

export default async function DashboardHome() {
  let initialData = null;
  try {
    initialData = await serverApi.get("projects/home", {
      cache: "no-store",
    });
  } catch (error) {
    errorDiagnostics.error("dashboard/app/(dashboard)/page", "Failed to fetch initial dashboard data", error);
  }

  return <DashboardHomeClient initialData={initialData} />;
}
