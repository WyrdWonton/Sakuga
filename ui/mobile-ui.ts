/**
 * Phone layout system: bottom tab bar, compact header
 * additions (brand mark + search icon), and the reusable bottom sheet,
 * action sheet, segmented control and long-press helpers.
 *
 * The desktop layout is untouched: every element added here is
 * display:none unless body.is-phone is set (see mobile.css). No new IPC
 * channels are involved.
 */
import { placePlayhead, trackPlayhead } from './playhead';
import { isPhone } from './mobile';

export { isPhone } from './mobile';

// ---------- Bottom sheet ----------

export interface SheetAction {
  label: string;
  primary?: boolean;
  onClick: () => void;
}

export interface SheetOptions {
  title?: string;
  content?: string | HTMLElement;
  actions?: SheetAction[];
  onClose?: () => void;
}

export interface Sheet {
  root: HTMLElement;
  close: () => void;
}

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea')].filter(
    (el) => !el.hasAttribute('disabled')
  );
}

/**
 * Opens a bottom sheet: drag handle, backdrop tap to close, swipe down to
 * close, Esc to close, focus trapped inside while open.
 */
export function openSheet(opts: SheetOptions): Sheet {
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';

  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('tabindex', '-1');

  const handle = document.createElement('div');
  handle.className = 'sheet-handle';
  handle.setAttribute('aria-hidden', 'true');
  sheet.appendChild(handle);

  if (opts.title) {
    const h = document.createElement('div');
    h.className = 'sheet-title';
    h.textContent = opts.title;
    sheet.appendChild(h);
  }
  if (opts.content != null) {
    const c = document.createElement('div');
    c.className = 'sheet-content';
    if (typeof opts.content === 'string') c.innerHTML = opts.content;
    else c.appendChild(opts.content);
    sheet.appendChild(c);
  }
  if (opts.actions && opts.actions.length > 0) {
    const row = document.createElement('div');
    row.className = 'sheet-actions';
    for (const a of opts.actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = a.primary ? 'btn-primary' : 'btn-ghost';
      b.textContent = a.label;
      b.addEventListener('click', () => {
        close();
        a.onClick();
      });
      row.appendChild(b);
    }
    sheet.appendChild(row);
  }
  backdrop.appendChild(sheet);
  document.body.appendChild(backdrop);

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    backdrop.remove();
    window.removeEventListener('keydown', onKey, true);
    opts.onClose?.();
  }

  // Backdrop tap closes (only when the press started on the backdrop).
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) close();
  });

  // Esc closes; Tab is trapped inside the sheet.
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      const items = focusables(sheet);
      if (items.length === 0) {
        e.preventDefault();
        sheet.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !sheet.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !sheet.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
  }
  window.addEventListener('keydown', onKey, true);

  // Swipe down to close: track the touch, translate live, release past the
  // threshold (or on flick) closes with a short animation.
  let startY: number | null = null;
  let dy = 0;
  sheet.style.transition = 'none';
  sheet.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startY = e.touches[0].clientY;
    dy = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (startY == null) return;
    dy = e.touches[0].clientY - startY;
    if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  const release = (): void => {
    if (startY == null) return;
    const shouldClose = dy > 80;
    sheet.style.transition = 'transform 150ms ease';
    sheet.style.transform = shouldClose ? 'translateY(100%)' : 'translateY(0)';
    if (shouldClose) window.setTimeout(() => close(), 160);
    startY = null;
    dy = 0;
  };
  sheet.addEventListener('touchend', release);
  sheet.addEventListener('touchcancel', release);

  const first = focusables(sheet)[0];
  (first ?? sheet).focus();

  return { root: backdrop, close };
}

// ---------- Action sheet ----------

export interface ActionItem {
  label: string;
  icon?: string;
  danger?: boolean;
  onClick: () => void;
}

/** Full-width option list inside a bottom sheet (long-press menus). */
export function showActionSheet(title: string | undefined, items: ActionItem[]): Sheet {
  const list = document.createElement('div');
  list.className = 'sheet-action-list';
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sheet-action' + (it.danger ? ' danger' : '');
    if (it.icon) {
      const ic = document.createElement('span');
      ic.className = 'sheet-action-icon';
      ic.innerHTML = it.icon;
      b.appendChild(ic);
    }
    const sp = document.createElement('span');
    sp.textContent = it.label;
    b.appendChild(sp);
    b.addEventListener('click', () => {
      s.close();
      it.onClick();
    });
    list.appendChild(b);
  }
  const s = openSheet({ title, content: list });
  return s;
}

// ---------- Segmented control ----------

export interface Segmented<T extends string> extends HTMLElement {
  set: (v: T) => void;
  get: () => T;
}

export function segmented<T extends string>(opts: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel?: string;
}): Segmented<T> {
  const wrap = document.createElement('div');
  wrap.className = 'seg';
  wrap.setAttribute('role', 'tablist');
  if (opts.ariaLabel) wrap.setAttribute('aria-label', opts.ariaLabel);
  let current = opts.value;
  const sync = (): void => {
    for (const b of wrap.querySelectorAll<HTMLButtonElement>('.seg-opt')) {
      const on = b.dataset.value === current;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
  };
  for (const o of opts.options) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'seg-opt';
    b.dataset.value = o.id;
    b.textContent = o.label;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => {
      if (current === o.id) return;
      current = o.id;
      sync();
      opts.onChange(o.id);
    });
    wrap.appendChild(b);
  }
  sync();
  return Object.assign(wrap, {
    set: (v: T) => {
      current = v;
      sync();
    },
    get: () => current
  }) as Segmented<T>;
}

// ---------- Long press ----------

/**
 * Fires onLongPress after holding still for `ms`. Canceled by movement or
 * release; the click event that follows a long press is swallowed.
 */
export function attachLongPress(el: HTMLElement, onLongPress: () => void, ms = 480): void {
  let timer: number | null = null;
  let fired = false;
  let start: { x: number; y: number } | null = null;
  const clear = (): void => {
    if (timer != null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
  el.addEventListener('touchstart', (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    fired = false;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    timer = window.setTimeout(() => {
      fired = true;
      onLongPress();
    }, ms);
  }, { passive: true });
  el.addEventListener('touchmove', (e: TouchEvent) => {
    if (!start || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (Math.hypot(dx, dy) > 12) {
      clear();
      start = null;
    }
  }, { passive: true });
  const cancel = (): void => {
    clear();
    start = null;
  };
  el.addEventListener('touchend', cancel);
  el.addEventListener('touchcancel', cancel);
  el.addEventListener(
    'click',
    (e: MouseEvent) => {
      if (fired) {
        e.preventDefault();
        e.stopPropagation();
        fired = false;
      }
    },
    true
  );
  el.addEventListener('contextmenu', (e: MouseEvent) => {
    if (fired) e.preventDefault();
  });
}

// ---------- Header + bottom tab bar ----------

function svg(inner: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}

const ICON_SEARCH = svg('<circle cx="11" cy="11" r="7"></circle><path d="m21 21-4.35-4.35"></path>');
const ICON_LIBRARY = svg(
  '<rect x="3" y="3" width="7" height="18" rx="1"></rect><rect x="14" y="3" width="7" height="18" rx="1"></rect>'
);
const ICON_DISCOVER = svg(
  '<circle cx="12" cy="12" r="9"></circle><path d="m15.8 8.2-2.1 5.5-5.5 2.1 2.1-5.5z"></path>'
);
const ICON_MORE = svg(
  '<circle cx="5" cy="12" r="1.6"></circle><circle cx="12" cy="12" r="1.6"></circle><circle cx="19" cy="12" r="1.6"></circle>'
);
const ICON_EXPORT = svg(
  '<path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 6.6 12 3 15.8 6.6"></path>'
);
const ICON_EXTENSIONS = svg(
  '<rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect>'
);
const ICON_SETTINGS = svg(
  '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l.06.06a1.65 1.65 0 0 0 .33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'
);
const ICON_DOWNLOADS = svg('<path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 10.4 12 14l3.8-3.6"></path>');
const ICON_DIAGNOSTICS = svg('<path d="M3 12h4l3-8 4 16 3-8h4"></path>');
const ICON_HELP = svg(
  '<circle cx="12" cy="12" r="9"></circle><path d="M9.5 9a2.5 2.5 0 1 1 3.4 2.34c-.67.23-.9.57-.9 1.16v.5"></path><path d="M12 17h.01"></path>'
);

const TABS: { id: string; label: string; icon: string }[] = [
  { id: 'browse', label: 'Browse', icon: ICON_SEARCH },
  { id: 'library', label: 'Library', icon: ICON_LIBRARY },
  { id: 'discover', label: 'Discover', icon: ICON_DISCOVER },
  { id: 'more', label: 'More', icon: ICON_MORE }
];

function go(id: string): void {
  const hash = `#/${id}`;
  if (location.hash !== hash) location.hash = hash;
}

/*
 * an earlier version's phone "jump to a settings group" helper was removed in
 * a `#/settings/<sectionId>` hash does the same job and ALSO opens the right
 * group (this one only scrolled to a collapsed header). main.ts's
 * goSettingsSection() is the single mechanism now.
 */

const MORE: { label: string; icon: string; run: () => void }[] = [
  { label: 'Downloads', icon: ICON_DOWNLOADS, run: () => go('downloads') },
  { label: 'Export', icon: ICON_EXPORT, run: () => go('export') },
  { label: 'Extensions', icon: ICON_EXTENSIONS, run: () => { location.hash = '#/extensions'; } },
  { label: 'Settings', icon: ICON_SETTINGS, run: () => go('settings') },
  { label: 'Diagnostics', icon: ICON_DIAGNOSTICS, run: () => go('diagnostics') },
  { label: 'Help', icon: ICON_HELP, run: () => go('help') }
];

/** Opens Browse and focuses the search input (phone replacement for Ctrl+K). */
export function focusBrowseSearch(): void {
  if ((location.hash || '#/browse') !== '#/browse') location.hash = '#/browse';
  window.setTimeout(() => {
    const input = document.getElementById('browse-input') as HTMLInputElement | null;
    if (input) {
      input.focus();
      input.select();
    }
  }, 80);
}

function activeTabFor(hash: string): string {
  const head = hash.replace(/^#\/?/, '').split('/').filter((s) => s.length > 0)[0] || 'browse';
  if (head === 'detail' || head === 'play' || head === 'title' || head === 'manga' || head === 'read') return 'browse';
  if (head === 'help' || head === 'diagnostics' || head === 'mal' || head === 'settings' || head === 'export' || head === 'extensions' || head === 'downloads') return 'more';
  if (head === 'library' || head === 'discover' || head === 'browse') return head;
  return 'browse';
}

function init(): void {
  const topbar = document.querySelector('.topbar');

  // Compact header: brand mark before the title, search icon at the end.
  const brand = document.createElement('span');
  brand.className = 'phone-brand-mark';
  brand.setAttribute('aria-hidden', 'true');
  // the bouncing-ball cel (same drawing as the desktop brand mark).
  // the play-triangle mark (same drawing as the top bar and the icons)
  brand.innerHTML =
    '<svg viewBox="0 0 256 256"><g class="bm" fill="none" stroke-linejoin="round" stroke-linecap="round">' +
    '<path d="M62 70 L62 186 L156 128 Z" stroke-width="18" opacity="0.5"></path>' +
    '<path class="bm-key" d="M112 62 L112 194 L214 128 Z" stroke-width="20"></path></g></svg>';
  const title = topbar?.querySelector<HTMLHeadingElement>('#page-title');
  topbar?.insertBefore(brand, title ?? null);

  const search = document.createElement('button');
  search.type = 'button';
  search.id = 'phone-search';
  search.title = 'Search';
  search.setAttribute('aria-label', 'Search');
  search.innerHTML = ICON_SEARCH;
  search.addEventListener('click', () => focusBrowseSearch());
  topbar?.appendChild(search);
  // the Anime / Manga switch sits before the search button.
  const sw = topbar?.querySelector('.mode-switch');
  if (sw) topbar?.insertBefore(sw, search);

  // Bottom tab bar.
  const bar = document.createElement('nav');
  bar.className = 'tabbar';
  bar.setAttribute('aria-label', 'Primary');
  const btns = new Map<string, HTMLButtonElement>();
  for (const t of TABS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab-item';
    b.dataset.view = t.id;
    b.innerHTML = t.icon + `<span>${t.label}</span>`;
    b.addEventListener('click', () => {
      if (t.id === 'more') {
        showActionSheet('More', MORE.map((m) => ({ label: m.label, icon: m.icon, onClick: m.run })));
      } else {
        go(t.id);
      }
    });
    bar.appendChild(b);
    btns.set(t.id, b);
  }
  // the same sliding playhead as the desktop timeline nav, riding
  // the tab bar's top edge.
  const marker = document.createElement('span');
  marker.className = 'tl-playhead';
  marker.setAttribute('aria-hidden', 'true');
  bar.appendChild(marker);
  document.body.appendChild(bar);
  trackPlayhead(bar);

  const sync = (): void => {
    const active = activeTabFor(location.hash || '#/browse');
    for (const [id, b] of btns) {
      b.classList.toggle('active', id === active);
      if (id === active) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    placePlayhead(bar);
  };
  window.addEventListener('hashchange', sync);
  sync();
}

init();
