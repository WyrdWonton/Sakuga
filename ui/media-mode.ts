/**
 * the Anime / Manga switch. Kept per device (a phone can read manga
 * while the computer shows anime). Browse, the title page, Library,
 * Discover and Export are ONE set of views that read this mode (only the
 * sources, some filters and the words differ).
 */
export type MediaMode = 'anime' | 'manga';

const KEY = 'sakuga.media-mode';
const listeners = new Set<(m: MediaMode) => void>();

export function getMode(): MediaMode {
  try {
    return localStorage.getItem(KEY) === 'manga' ? 'manga' : 'anime';
  } catch {
    return 'anime';
  }
}

export function setMode(m: MediaMode): void {
  if (m === getMode()) return;
  try {
    localStorage.setItem(KEY, m);
  } catch {
    /* storage unavailable: the switch still works for this session below */
  }
  document.body.dataset.mode = m;
  for (const fn of listeners) fn(m);
}

export function onModeChange(fn: (m: MediaMode) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The segmented control used in the desktop top bar and the phone app bar. */
export function modeSwitch(): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'mode-switch';
  wrap.setAttribute('role', 'radiogroup');
  wrap.setAttribute('aria-label', 'Show anime or manga');
  const make = (m: MediaMode, label: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mode-opt';
    b.dataset.mode = m;
    b.textContent = label;
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => setMode(m));
    return b;
  };
  const a = make('anime', 'Anime');
  const g = make('manga', 'Manga');
  wrap.append(a, g);
  const paint = (m: MediaMode): void => {
    for (const b of [a, g]) {
      const on = b.dataset.mode === m;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  };
  paint(getMode());
  onModeChange(paint);
  return wrap;
}
