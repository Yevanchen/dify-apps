/**
 * Inline page background for <html>, painted before hydration and after every
 * appearance change. A var() reference rather than a resolved color: it follows
 * the Dify token for whichever data-theme is active (dify-tokens/tokens.css), so
 * no theme flashes the legacy palette over Dify's body background.
 */
export const DIFY_PAGE_BACKGROUND = "var(--color-background-body)";
