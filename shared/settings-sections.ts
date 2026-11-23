/**
 * Settings section identity.
 *
 * The section titles live in ui/views/settings.ts, but the palette, the
 * desktop section list and `#/settings/<id>` deep links all need to agree on
 * the ids, and the renderer modules touch the DOM at import time — so the
 * list lives here, pure.
 */
export const SETTINGS_SECTIONS: readonly string[] = [
  'General',
  'Playback',
  'Appearance',
  'Library',
  'Notifications',
  // no 'Sources' and no 'Extensions' here. Source management
  // belongs to the Extensions page, whose heading becomes "Sources &
  // Extensions" — one place per control, not a Settings copy of it. The old
  // section ids still resolve; see MOVED_SETTINGS_IDS below.
  // this block used to be MyAnimeList only. AniList is now the
  // provider that answers most of Discover/Details, so the block covers both.
  'Anime data',
  // languages, adult titles, the reader and the manga image cache.
  'Manga',
  'Data',
  'Privacy and Ads',
  'Ad-free playback (experimental)',
  'Diagnostics',
  'Help',
  'Remote access'
];

/**
 * Settings sections that moved off Settings in an earlier version, and the page they live
 * on now. A `#/settings/sources` bookmark must not land at Settings' top and
 * show a sentence saying this setting is elsewhere: no Settings section tells
 * the user to look on another page, so the old address resolves to the page that owns the
 * control.
 */
export const MOVED_SETTINGS_IDS: Readonly<Record<string, string>> = {
  sources: 'extensions',
  extensions: 'extensions'
};

/** `Privacy and Ads` -> `privacy-and-ads` (used in `#/settings/<id>`). */
export function sectionIdOf(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function sectionTitleOf(id: string): string | undefined {
  return SETTINGS_SECTIONS.find((t) => sectionIdOf(t) === id);
}
