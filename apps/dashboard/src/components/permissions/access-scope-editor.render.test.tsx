// No DOM needed: renderToStaticMarkup runs no effects, so ResourcePicker's catalog
// fetch never fires and what renders is the tab strip — which is what's asserted.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RESOURCE_GRANT_TYPES } from "@repo/core";
import { I18nProvider } from "@/components/i18n-provider";
import { AccessScopeEditor } from "./AccessScopeEditor";
import type { PickerGrant } from "@/lib/api";

function render(grants: PickerGrant[] = []) {
  return renderToStaticMarkup(
    <I18nProvider>
      <AccessScopeEditor
        selection={{ template: "custom", grants, readOnly: false }}
        availableTypes={[...RESOURCE_GRANT_TYPES]}
        orgKey="Local User's workspace"
        onPickerChange={() => {}}
        onCreateChange={() => {}}
      />
    </I18nProvider>,
  );
}

function text(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("AccessScopeEditor resource tabs", () => {
  it("offers every grantable type as a tab, with nothing behind a disclosure", () => {
    const out = text(render());
    // Labels from RESOURCE_TYPE_LABELS; the two github types collapse to one tab.
    for (const label of ["Projects", "GitHub", "Servers", "Backup destinations"]) {
      expect(out, `${label} should be a tab`).toContain(label);
    }
    expect(out).not.toContain("Mail servers");
  });

  it("no longer renders a show/hide toggle", () => {
    const out = text(render());
    expect(out).not.toContain("Show servers");
    expect(out).not.toContain("Hide servers");
  });

  it("hides the REST caveat until an advanced type is actually granted", () => {
    // Shown while merely browsing tabs, "These unlock no MCP tools" has no referent.
    expect(text(render())).not.toContain("unlock no MCP tools");
  });

  it("shows the REST caveat once a server grant exists", () => {
    // This is the part worth keeping: granting one unlocks no MCP tool, but the same
    // bearer still reaches it over REST.
    const out = text(
      render([{ resourceType: "server", resourceId: "srv_1", permissions: ["read"] }]),
    );
    expect(out).toContain("unlock no MCP tools");
  });
});
