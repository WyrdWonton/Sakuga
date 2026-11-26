/**
 * Shared source display-name lookup (phase 6).
 *
 * The renderer re-creates views on every route change, so a module-level
 * map survives view swaps. Populated at startup; falls back to the raw
 * id when a source is unknown.
 */
import type { ExtensionInfo } from '../shared/ipc';

let names: Map<string, string> = new Map();
let namesLoaded = false;

export async function refreshSourceNames(): Promise<void> {
  try {
    const exts: ExtensionInfo[] = await window.sakuga.listExtensions();
    const next = new Map(exts.map((e) => [e.id, e.name]));
    // manga sources' names too (the title page and Browse show them).
    const manga = await window.sakuga.mangaSources().catch(() => []);
    for (const m of manga) next.set(m.id, m.name);
    names = next;
    namesLoaded = true;
  } catch {
    /* keep old names */
  }
}

export function sourceName(id: string): string {
  if (id === 'local') return 'Downloads'; // the app's own downloads
  return names.get(id) || id;
}

/** 'ok', 'off' (installed, turned off) or 'missing' (not installed). */
export async function sourceState(id: string): Promise<'ok' | 'off' | 'missing'> {
  if (id === 'local') return 'ok';
  try {
    const [anime, manga] = await Promise.all([window.sakuga.listExtensions(), window.sakuga.mangaSources()]);
    const x = anime.find((e) => e.id === id) ?? manga.find((e) => e.id === id);
    if (!x) return 'missing';
    return x.enabled && !x.loadError ? 'ok' : 'off';
  } catch {
    return 'ok';
  }
}

/** A page whose source is not installed (or is off): say so, and how to fix it. */
export function missingSourceBox(id: string, state: 'off' | 'missing'): HTMLElement {
  const box = document.createElement('div');
  box.className = 'no-sources';
  const remote = (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;
  const t = document.createElement('p');
  t.className = 'no-sources-title';
  t.textContent = state === 'off' ? `${sourceName(id)} is turned off` : `The source "${sourceName(id)}" is not installed`;
  if (state === 'missing' && !remote) {
    // its name, from the repository that offers it
    void window.sakuga
      .reposState()
      .then((st) => {
        const r = st.rows.find((x) => x.ext.id === id);
        if (r) t.textContent = `The source "${r.ext.name}" is not installed`;
      })
      .catch(() => {});
  }
  const p = document.createElement('p');
  p.className = 'xp-hint';
  p.textContent =
    state === 'off'
      ? `Turn it on under Sources${remote ? ' on the computer' : ''}.`
      : remote
        ? 'Install it on the computer, on the Sources page.'
        : 'Sources are installed separately. Install it to continue; your progress is kept.';
  box.append(t, p);
  if (!remote) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-primary';
    b.textContent = state === 'off' ? 'Open Sources' : 'Get sources';
    b.addEventListener('click', () => {
      if (state === 'off') location.hash = '#/extensions';
      else void import('./get-sources-dialog').then((m) => m.openGetSources());
    });
    box.appendChild(b);
  }
  return box;
}

/** False only for a source known not to be installed (unknown until the list loads). */
export function sourceInstalled(id: string): boolean {
  return id === 'local' || id === 'anilist' || !namesLoaded || names.has(id);
}

const ANILIST_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M7 9h10M7 13h6"></path></svg>';

/**
 * "AniList page" on a source page: opens the in-app AniList title (every
 * source, the downloads, the library entry). The row's AniList title comes
 * from the library, else from matching; without one, AniList is searched for
 * the row's name.
 */
export function titlePageButton(o: { media: 'anime' | 'manga'; sourceId: string; animeId: string; title: () => string; anilistId?: number | null }): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn-ghost dl-src-btn title-page-link';
  const label = (t: string): void => {
    b.innerHTML = `${ANILIST_ICON}<span></span>`;
    (b.lastElementChild as HTMLElement).textContent = t;
  };
  label('AniList page');
  b.title = o.media === 'manga' ? 'Open the AniList page in Sakuga: every source for this title, and its chapters' : 'Open the AniList page in Sakuga: every source for this title, its episodes and downloads';
  b.addEventListener('click', () => {
    const go = (id: number): void => {
      location.hash = `#/title/${id}`;
    };
    if (o.anilistId) return go(o.anilistId);
    b.disabled = true;
    label('Finding the title…');
    void window.sakuga
      .titleForRow(o.media, o.sourceId, o.animeId, o.title())
      .then((r) => {
        if (r.anilistId) go(r.anilistId);
        else {
          // no confident match: AniList's search for the row's name
          void import('./pending-search').then((m) => m.requestSearch(o.title()));
        }
      })
      .catch(() => void import('./pending-search').then((m) => m.requestSearch(o.title())))
      .finally(() => {
        b.disabled = false;
        label('AniList page');
      });
  });
  return b;
}
