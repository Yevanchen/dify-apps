import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { HelpMenu, useHelpMenuActions } from "./HelpMenu";
import { InvestigationLink } from "./assistant/InvestigationLink";
import { ErrorView } from "./error-view";

it("hides empty help menus, keeping only real page actions", () => {
  expect(useHelpMenuActions()).toEqual([]);
  expect(renderToStaticMarkup(<HelpMenu />)).toBe("");
  expect(renderToStaticMarkup(<HelpMenu extraActions={[{ id: "separator", divider: true }]} />)).toBe("");
  expect(renderToStaticMarkup(<HelpMenu extraActions={[{ id: "local", label: "Local", onClick: vi.fn() }]} />)).toContain("<button");
});

it("does not advertise the assistant or upstream help from error screens", () => {
  expect(renderToStaticMarkup(<InvestigationLink target={{ kind: "monitoring" }} />)).toBe("");
  const html = renderToStaticMarkup(<ErrorView variant="offline" title="Offline" description="Retry" brand="Dify Apps" actions={[]} />);
  expect(html).not.toMatch(/openship|oblien|https?:\/\/github/i);
});
