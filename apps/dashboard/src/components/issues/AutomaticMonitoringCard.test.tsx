import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { I18nProvider } from "@/components/i18n-provider";
import { AutomaticMonitoringCard } from "./AutomaticMonitoringCard";

it("keeps the notifications link without exposing Jobs to a scheduled watcher's manager", () => {
  const html = renderToStaticMarkup(
    <I18nProvider>
      <AutomaticMonitoringCard
        watcher={{
          key: "services:health-watch",
          schedule: "* * * * *",
          available: true,
          eventsEnabled: false,
          canManage: true,
          runsWhileAppOpen: true,
        }}
        watching
        busy={false}
        disabled={false}
        error={null}
        onToggle={() => {}}
      />
    </I18nProvider>,
  );

  expect(html).not.toContain('href="/jobs/');
  expect(html).toContain('href="/monitoring?tab=notifications"');
});
