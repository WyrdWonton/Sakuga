/**
 * Hash routing.
 *
 * The renderer owns the `VIEWS` map, so the known page ids are passed in;
 * everything else is pure string work, which keeps the deep-link forms
 * (`#/settings/<sectionId>`, `#/settings?q=<query>`, `#/detail/<src>/<id>`,
 * `#/play/<src>/<id>/<server>/<ep>`) testable without a DOM.
 */

import { MOVED_SETTINGS_IDS } from './settings-sections';
import { MOVED_PAGE_IDS } from './routes-moved';

export interface AppRoute {
  id: string;
  params: string[];
}

/** Strip the `#/` and split path from `?query`. */
function splitHash(hash: string): { segs: string[]; query: URLSearchParams } {
  const raw = (hash ?? '').replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  return {
    segs: path.split('/').filter((s) => s.length > 0),
    query: new URLSearchParams(query)
  };
}

export function parseHashRoute(
  hash: string,
  knownIds: Iterable<string>,
  fallback = 'browse'
): AppRoute {
  const { segs, query } = splitHash(hash);
  const head = segs[0] || '';
  // a title page is addressed by its AniList id — one param,
  // because the title IS the subject. `#/detail/<src>/<id>` stays as the
  // source-level page (the picker's last step and the fallbacks use it).
  if (head === 'title' && segs.length >= 2) {
    return { id: 'title', params: [segs[1]].map(decodeURIComponent) };
  }
  if (head === 'detail' && segs.length >= 3) {
    return { id: 'detail', params: segs.slice(1, 3).map(decodeURIComponent) };
  }
  // a manga page `#/manga/<src>/<id>` and the reader
  // `#/read/<src>/<mangaId>/<chapterId>?page=<n>` (page is 0-based).
  if (head === 'manga' && segs.length >= 3) {
    return { id: 'manga', params: segs.slice(1, 3).map(decodeURIComponent) };
  }
  if (head === 'read' && segs.length >= 4) {
    const page = query.get('page') ?? '';
    return { id: 'read', params: [...segs.slice(1, 4).map(decodeURIComponent), /^\d+$/.test(page) ? page : '0'] };
  }
  if (head === 'play' && segs.length >= 3) {
    return { id: 'play', params: segs.slice(1, 5).map(decodeURIComponent) };
  }
  if (head === 'settings') {
    // a section that moved off Settings resolves to the page
    // that owns it now (see MOVED_SETTINGS_IDS), so an old bookmark shows the
    // control instead of landing at Settings' top.
    const moved =
      segs[1] ? MOVED_SETTINGS_IDS[segs[1].toLowerCase()] : undefined;
    if (moved) return { id: moved, params: [] };
    const q = query.get('q') ?? '';
    const params: string[] = [];
    if (segs[1] || q) {
      params.push(decodeURIComponent(segs[1] ?? ''));
      if (q) params.push(q);
    }
    return { id: 'settings', params };
  }
  // the MyAnimeList page became the Export page (it is a data
  // path now, not a site). `#/mal` is an old address for the same page, so an
  // old bookmark shows the export instead of landing at Browse.
  const movedPage = head ? MOVED_PAGE_IDS[head.toLowerCase()] : undefined;
  if (movedPage) {
    return { id: movedPage, params: [] };
  }
  for (const id of knownIds) {
    if (id === head) return { id, params: [] };
  }
  return { id: fallback, params: [] };
}

/** Canonical hash for a settings section (+ optional in-page search). */
export function settingsHash(sectionId: string, query?: string): string {
  const q = query ? `?q=${encodeURIComponent(query)}` : '';
  return sectionId ? `#/settings/${sectionId}${q}` : `#/settings${q}`;
}
