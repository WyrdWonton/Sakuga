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
