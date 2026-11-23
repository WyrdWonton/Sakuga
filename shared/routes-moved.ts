/**
 * Pages whose address moved because the page moved.
 *
 * An address is a contract with what the user typed, so it stays valid while
 * the page that owns it changes. The name in the address may be stale —
 * `#/mal` was named for a site that is only one of two destinations now —
 * and the alias resolves to the page that shows the thing.
 *
 * Settings *sections* that moved are a separate table (`MOVED_SETTINGS_IDS`,
 * a section is inside a page); this one is for whole pages.
 */
export const MOVED_PAGE_IDS: Readonly<Record<string, string>> = {
  mal: 'export'
};
