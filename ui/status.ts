/**
 * Shared library-status helpers and a small fixed-position
 * dropdown menu used by the detail page library button.
 */
import type { LibraryStatus } from '../shared/ipc';
import { getMode } from './media-mode';

export const STATUS_ORDER: LibraryStatus[] = [
  'watching',
  'plan_to_watch',
  'completed',
  'on_hold',
  'dropped',
];

const ANIME_STATUS_LABELS: Record<LibraryStatus, string> = {
  watching: 'Watching',
  plan_to_watch: 'Plan to Watch',
  completed: 'Completed',
  on_hold: 'On Hold',
  dropped: 'Dropped',
};

const MANGA_LABELS: Record<LibraryStatus, string> = {
  watching: 'Reading',
  plan_to_watch: 'Plan to Read',
  completed: 'Completed',
  on_hold: 'On Hold',
  dropped: 'Dropped',
};

/**
 * the status words follow the Anime / Manga switch ("Reading",
 * "Plan to Read" in manga mode). The stored values are the same five.
 */
export const STATUS_LABELS: Record<LibraryStatus, string> = new Proxy(ANIME_STATUS_LABELS, {
  get: (target, key: string) => (getMode() === 'manga' ? MANGA_LABELS : target)[key as LibraryStatus]
});

export interface MenuEntry {
  label?: string;
  current?: boolean;
  danger?: boolean;
  /** Renders a separator line instead of a button. */
  separator?: boolean;
  onPick?: () => void;
}

interface OpenMenu {
  trigger: HTMLElement;
  close: () => void;
}

let openMenu: OpenMenu | null = null;

function closeOpenMenu(): void {
  if (openMenu) {
    const m = openMenu;
    openMenu = null;
    m.close();
  }
}

/**
 * Toggles a fixed-position dropdown menu anchored below `anchor`.
 * The menu is appended to document.body so card `overflow:hidden`
 * cannot clip it. Only one menu is open at a time; it closes on
 * outside click or Escape.
 */
export function toggleFixedMenu(
  anchor: HTMLElement,
  build: (close: () => void) => MenuEntry[]
): void {
  if (openMenu && openMenu.trigger === anchor) {
    closeOpenMenu();
    return;
  }
  closeOpenMenu();

  const menu = document.createElement('div');
  menu.className = 'status-menu';
  let close: () => void = () => {};
  for (const e of build(close)) {
    if (e.separator) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      menu.appendChild(sep);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className =
      'status-item' +
      (e.current ? ' current' : '') +
      (e.danger ? ' danger' : '');
    b.textContent = e.label ?? '';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      close();
      if (e.onPick) e.onPick();
    });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);

  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  let left = r.right - menu.offsetWidth; // right-aligned by default
  if (left < 8) left = r.left;
  if (left + menu.offsetWidth > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - 8 - menu.offsetWidth);
  }
  menu.style.left = `${left}px`;

  const onDoc = (e: Event) => {
    const t = e.target as Node;
    if (!menu.contains(t) && !anchor.contains(t)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);

  close = () => {
    document.removeEventListener('click', onDoc);
    document.removeEventListener('keydown', onKey);
    menu.remove();
    if (openMenu && openMenu.trigger === anchor) openMenu = null;
  };
  openMenu = { trigger: anchor, close };
}

/**
 * A pill button showing the current status that toggles a menu with all
 * five statuses. Used on library cards.
 */
export function createStatusMenu(
  current: LibraryStatus,
  onPick: (status: LibraryStatus) => void
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'status-btn';
  btn.title = 'Status';
  btn.textContent = STATUS_LABELS[current];

  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleFixedMenu(btn, () =>
      STATUS_ORDER.map((s) => ({
        label: STATUS_LABELS[s],
        current: s === current,
        onPick: () => {
          if (s !== current) onPick(s);
        }
      }))
    );
  });

  return btn;
}
