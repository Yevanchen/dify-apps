import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import SettingsPage from "./page";

let query: string;
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/context/PlatformContext", () => ({
  usePlatform: () => ({ selfHosted: true, deployMode: "docker", authMode: "local", productView: "platform" }),
}));
vi.mock("./_components/InstanceInfo", () => ({ InstanceInfo: () => "InstanceInfo" }));
vi.mock("./_components/UpdatesTab", () => ({ UpdatesTab: () => "UpdatesTab" }));
vi.mock("./_components/DataTransferTab", () => ({ DataTransferTab: () => "DataTransferTab" }));
vi.mock("@/components/instance/InstanceLocation", () => ({ InstanceLocation: () => "InstanceLocation" }));

it.each(["tab=instance", "tab=instance&move=1"])(
  "shows self-hosted instance settings without desktop pairing or relocation at /settings?%s",
  (params) => {
    query = params;
    const html = renderToStaticMarkup(<SettingsPage />);

    expect(html).toContain("InstanceInfo");
    expect(html).toContain("UpdatesTab");
    expect(html).toContain("DataTransferTab");
    expect(html).not.toContain("InstanceLocation");
  },
);
