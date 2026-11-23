/**
 * The manga reader: `#/read/<src>/<mangaId>/<chapterId>?page=<n>`.
 *
 * - Vertical scroll on desktop and phone: pages stacked in a reading column.
 * - Infinite chapters: a few pages before a chapter's end the next chapter
 *   (next number, same group when it has it) is fetched and appended under a
 *   divider. Chapters far above are trimmed (the page in view keeps its place)
 *   so a long session stays light.
 * - Progress by page: the page in view is saved per chapter (debounced, and
 *   on leaving); reaching the last page marks the chapter read. The URL
 *   follows the chapter and page (replaceState, no re-render), so reload and
 *   Back return to the same spot. Reading adds the title to the manga library.
 */
import { mangaSrc } from './img';
import { readerHashOf as readerHash } from '../views/browse';
import { chapterLabel, chapterRows, nextChapter, previousChapter, readingOrder } from '../../shared/manga-chapters';
import type { MangaChapterInfo, MangaChapterProgressInfo, MangaDetailsInfo } from '../../shared/manga-api';
import { viewScope } from '../lifecycle';

const LOOKAHEAD_PAGES = 3;

/** how a title is read. Remembered per title on this device. */
type ReadMode = 'vertical' | 'ltr' | 'rtl';
interface ReadPrefs {
  mode: ReadMode;
  /** two pages side by side on a wide window (paged modes, desktop) */
  spread: boolean;
}
const PREFS_LAST = 'sakuga.reader.last';
const prefsKey = (src: string, id: string): string => `sakuga.reader.${src}/${id}`;

function readPrefs(src: string, id: string): ReadPrefs {
  const parse = (raw: string | null): ReadPrefs | null => {
    try {
      const o = raw ? (JSON.parse(raw) as Partial<ReadPrefs>) : null;
      if (!o || (o.mode !== 'vertical' && o.mode !== 'ltr' && o.mode !== 'rtl')) return null;
      return { mode: o.mode, spread: o.spread === true };
    } catch {
      return null;
    }
  };
  try {
    return parse(localStorage.getItem(prefsKey(src, id))) ?? parse(localStorage.getItem(PREFS_LAST)) ?? { mode: 'vertical', spread: false };
  } catch {
    return { mode: 'vertical', spread: false };
  }
}

function savePrefs(src: string, id: string, p: ReadPrefs): void {
  try {
    localStorage.setItem(prefsKey(src, id), JSON.stringify(p));
    localStorage.setItem(PREFS_LAST, JSON.stringify(p));
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
}

const MODE_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="16" rx="1"/><rect x="13" y="4" width="8" height="16" rx="1"/></svg>';
const KEEP_CHAPTERS = 3;
const SAVE_DELAY_MS = 1200;

interface Block {
  chapter: MangaChapterInfo;
  el: HTMLElement;
  pages: HTMLImageElement[];
  appendedNext: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** The element that scrolls this page (the content pane on desktop, the document on a phone). */
function scrollerOf(node: HTMLElement): HTMLElement {
  let p: HTMLElement | null = node.parentElement;
  while (p) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === 'auto' || oy === 'scroll') return p;
    p = p.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/**
 * rotation lock (phone). Kept while the app is open: the angle the
 * screen had when the lock was set, and whether the browser locked it itself.
 */
let rotationLock: { angle: number; native: boolean } | null = null;

const LOCK_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M3 9a9 9 0 0 1 2.5-5M21 15a9 9 0 0 1-2.5 5"/><rect x="10" y="10" width="4" height="4" rx="1"/></svg>';

/** The screen's rotation from its natural orientation, 0 / 90 / 180 / 270. */
function screenAngle(): number {
  const so = (screen as Screen & { orientation?: { angle?: number } }).orientation;
  const raw = so && typeof so.angle === 'number' ? so.angle : Number((window as unknown as { orientation?: number }).orientation ?? 0);
  return (((Math.round(raw / 90) * 90) % 360) + 360) % 360;
}

export function readerView(root: HTMLElement, params: string[]): HTMLElement & { destroy?: () => void } {
  const [sourceId, mangaId, startChapterId, startPageRaw] = params;
  const startPage = Math.max(0, Number(startPageRaw) || 0);
  const wrap = el('div', 'reader') as HTMLElement & { destroy?: () => void };
  root.appendChild(wrap);
  const scope = viewScope();

  // ---- bar ----
  const bar = el('header', 'rd-bar');
  const back = el('button', 'icon-btn rd-back');
  back.type = 'button';
  back.title = 'Back to the manga';
  back.setAttribute('aria-label', 'Back to the manga');
  back.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
  const words = el('div', 'rd-words');
  const titleEl = el('span', 'rd-title', 'Loading…');
  const chapterEl = el('span', 'rd-chapter', '');
  words.append(titleEl, chapterEl);
  const pageEl = el('span', 'rd-count', '');
  const listBtn = el('button', 'btn rd-list-btn', 'Chapters');
  listBtn.type = 'button';
  // rotation lock, on the phone (it shows and hides with the bar).
  const lockBtn = el('button', 'icon-btn rd-lock');
  lockBtn.type = 'button';
  lockBtn.innerHTML = LOCK_ICON;
  const phone = document.body.classList.contains('is-phone');
  lockBtn.hidden = !phone;
  // reading mode (vertical / pages LTR / pages RTL / two pages)
  const modeBtn = el('button', 'icon-btn rd-mode');
  modeBtn.type = 'button';
  modeBtn.title = 'Reading mode';
  modeBtn.setAttribute('aria-label', 'Reading mode');
  modeBtn.innerHTML = MODE_ICON;
  bar.append(back, words, pageEl, modeBtn, lockBtn, listBtn);

  const column = el('div', 'rd-column');
  const endEl = el('div', 'rd-end');
  endEl.hidden = true;
  const status = el('p', 'empty-text rd-status', 'Loading…');
  wrap.append(bar, status, column, endEl);

  let details: MangaDetailsInfo | null = null;
  let chapters: MangaChapterInfo[] = [];
  let progress: Record<string, MangaChapterProgressInfo> = {};
  const blocks: Block[] = [];
  let destroyed = false;
  let current: { block: Block; index: number } | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let addedToLibrary = false;

  back.addEventListener('click', () => {
    location.hash = `#/manga/${encodeURIComponent(sourceId)}/${encodeURIComponent(mangaId)}`;
  });

  // ---- reader settings (column width, page gap) ----
  void window.sakuga.getSettings().then((s) => {
    const w = Number((s as { readerWidth?: number }).readerWidth ?? 900);
    wrap.style.setProperty('--reader-width', `${Math.min(1600, Math.max(480, w))}px`);
    wrap.classList.toggle('rd-gap', (s as { readerGap?: boolean }).readerGap === true);
  });

  // ---- progress ----
  function saveNow(): void {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!current) return;
    const { block, index } = current;
    const count = block.pages.length;
    const completed = count > 0 && index >= count - 1;
    const prev = progress[block.chapter.id];
    progress[block.chapter.id] = { page: index, pageCount: count, completed: completed || !!prev?.completed };
    void window.sakuga
      .mangaProgressSave({
        sourceId,
        mangaId,
        chapterId: block.chapter.id,
        chapterNumber: block.chapter.number,
        chapterLabel: chapterLabel(block.chapter),
        page: index,
        pageCount: count,
        completed
      })
      .catch(() => {});
  }

  async function ensureInLibrary(): Promise<void> {
    if (addedToLibrary || !details) return;
    addedToLibrary = true;
    if (details.library) return;
    try {
      await window.sakuga.mangaLibraryAdd({
        sourceId,
        mangaId,
        title: details.title,
        cover: details.coverRaw,
        status: 'watching',
        anilistId: details.anilistId ?? null,
        malId: details.malId ?? null
      });
    } catch {
      /* reading still works; the next save retries nothing */
    }
  }

  function setCurrent(block: Block, index: number): void {
    if (current && current.block === block && current.index === index) return;
    current = { block, index };
    chapterEl.textContent = chapterLabel(block.chapter);
    pageEl.textContent = `${index + 1} / ${block.pages.length}`;
    history.replaceState(null, '', readerHash(sourceId, mangaId, block.chapter.id, index));
    void ensureInLibrary();
    if (index >= block.pages.length - 1) saveNow();
    else {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
    }
  }

  // The page "in view" is the one crossing a line 40 % down the viewport.
  const pageObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        if (prefs.mode !== 'vertical') continue; // paged mode sets the page itself
        const img = en.target as HTMLImageElement;
        const block = blocks.find((b) => b.el.contains(img));
        if (block) setCurrent(block, Number(img.dataset.index));
      }
    },
    { rootMargin: '-40% 0px -59% 0px' }
  );

  // A sentinel a few pages before the end of the LAST chapter asks for the next.
  const nextObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting || prefs.mode !== 'vertical') continue;
        const block = blocks.find((b) => b.el.contains(en.target));
        if (block && block === blocks[blocks.length - 1]) void appendNext(block);
      }
    },
    { rootMargin: '0px 0px 1600px 0px' }
  );

  // ---- pages ----
  async function loadPages(chapter: MangaChapterInfo): Promise<string[]> {
    const pages = await window.sakuga.mangaPages(sourceId, chapter.id);
    return pages.map((p) => mangaSrc(p.src));
  }

  function pageImg(src: string, index: number, chapter: MangaChapterInfo, eager: boolean): HTMLImageElement {
    const img = el('img', 'rd-page');
    img.alt = `Page ${index + 1}`;
    img.dataset.index = String(index);
    img.decoding = 'async';
    img.loading = eager ? 'eager' : 'lazy';
    let tries = 0;
    img.addEventListener('load', () => img.classList.add('loaded'));
    img.addEventListener('error', () => {
      tries += 1;
      if (tries === 1) {
        // the cache answers 503 while the image is still downloading
        setTimeout(() => {
          img.src = src + (src.includes('?') ? '&' : '?') + 'r=' + tries;
        }, 1500);
        return;
      }
      img.classList.add('failed');
      const retry = el('button', 'btn rd-retry', `Page ${index + 1} did not load. Retry`);
      retry.type = 'button';
      retry.addEventListener('click', async () => {
        retry.remove();
        img.classList.remove('failed');
        try {
          // page links expire: ask the source again (same cache keys)
          const fresh = await loadPages(chapter);
          img.src = (fresh[index] ?? src) + '?r=' + Date.now();
        } catch {
          img.src = src + '?r=' + Date.now();
        }
      });
      img.insertAdjacentElement('afterend', retry);
    });
    img.src = src;
    return img;
  }

  async function buildBlock(chapter: MangaChapterInfo, opts: { divider: boolean; focusPage?: number }): Promise<Block | null> {
    let srcs: string[];
    try {
      srcs = await loadPages(chapter);
    } catch (e) {
      const err = el('div', 'rd-error');
      err.textContent = `${chapterLabel(chapter)} could not be loaded: ${e instanceof Error ? e.message : String(e)}`;
      const retry = el('button', 'btn', 'Retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        err.remove();
        void buildBlock(chapter, opts).then((b) => b && column.appendChild(b.el));
      });
      err.appendChild(retry);
      column.appendChild(err);
      return null;
    }
    if (destroyed) return null;
    const sec = el('section', 'rd-chapter');
    sec.dataset.chapterId = chapter.id;
    if (opts.divider) {
      const d = el('div', 'rd-divider');
      d.append(el('span', 'rd-divider-label', chapterLabel(chapter)), el('span', 'rd-divider-meta', chapter.group));
      sec.appendChild(d);
    }
    const focus = opts.focusPage ?? 0;
    const pages = srcs.map((s, i) => pageImg(s, i, chapter, Math.abs(i - focus) <= 2));
    const block: Block = { chapter, el: sec, pages, appendedNext: false };
    for (const p of pages) {
      sec.appendChild(p);
      pageObserver.observe(p);
    }
    const sentinelAt = Math.max(0, pages.length - LOOKAHEAD_PAGES);
    if (pages[sentinelAt]) nextObserver.observe(pages[sentinelAt]);
    return block;
  }

  function trimAbove(): void {
    while (blocks.length > KEEP_CHAPTERS && current && blocks.indexOf(current.block) > 1) {
      const victim = blocks.shift()!;
      const anchor = current.block.pages[current.index] ?? current.block.el;
      const before = anchor.getBoundingClientRect().top;
      for (const p of victim.pages) {
        pageObserver.unobserve(p);
        nextObserver.unobserve(p);
      }
      victim.el.remove();
      const after = anchor.getBoundingClientRect().top;
      const delta = after - before;
      if (Math.abs(delta) > 1) scrollerOf(column).scrollTop += delta;
    }
  }

  let appending = false;
  async function appendNext(block: Block): Promise<void> {
    if (block.appendedNext || appending) return;
    const nx = nextChapter(chapters, block.chapter);
    block.appendedNext = true;
    if (!nx) {
      endEl.hidden = false;
      endEl.replaceChildren(
        el('p', 'rd-end-title', 'You are caught up.'),
        el('p', 'empty-text', `That was the last chapter in your languages on this source.`)
      );
      const backBtn = el('button', 'btn', 'Back to the manga');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => back.click());
      endEl.appendChild(backBtn);
      return;
    }
    appending = true;
    try {
      const b = await buildBlock(nx, { divider: true });
      if (b && !destroyed) {
        blocks.push(b);
        column.appendChild(b.el);
        trimAbove();
      }
    } finally {
      appending = false;
    }
  }

  // ---- chapter list sheet ----
  listBtn.addEventListener('click', () => {
    const existing = wrap.querySelector('.rd-sheet');
    if (existing) {
      existing.remove();
      return;
    }
    const sheet = el('div', 'rd-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Chapters');
    const head = el('div', 'rd-sheet-head');
    head.appendChild(el('h3', '', 'Chapters'));
    const close = el('button', 'btn-ghost', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => sheet.remove());
    head.appendChild(close);
    const list = el('ol', 'rd-sheet-list');
    const rows = chapterRows(chapters, current?.block.chapter.group ?? null).reverse();
    for (const r of rows) {
      const c = r.primary;
      const li = el('li');
      const b = el('button', 'rd-sheet-item' + (current?.block.chapter.id === c.id ? ' on' : '') + (progress[c.id]?.completed ? ' read' : ''));
      b.type = 'button';
      b.textContent = chapterLabel(c);
      b.addEventListener('click', () => {
        saveNow();
        location.hash = readerHash(sourceId, mangaId, c.id, 0);
      });
      li.appendChild(b);
      list.appendChild(li);
    }
    sheet.append(head, list);
    wrap.appendChild(sheet);
    (list.querySelector('.on') as HTMLElement | null)?.scrollIntoView({ block: 'center' });
  });

  // ---- reading modes ----
  let prefs: ReadPrefs = readPrefs(sourceId, mangaId);
  const isWide = (): boolean => !phone && window.innerWidth > window.innerHeight * 1.15 && window.innerWidth >= 900;
  const spreadOn = (): boolean => prefs.spread && isWide();

  /** The pages shown together for page i: a spread is 1 alone, then 2-3, 4-5... */
  function spreadOf(block: Block, i: number): number[] {
    const n = block.pages.length;
    const k = Math.max(0, Math.min(n - 1, i));
    if (!spreadOn() || k === 0) return [k];
    const start = k % 2 === 1 ? k : k - 1;
    return start + 1 < n ? [start, start + 1] : [start];
  }

  function showPaged(block: Block, i: number): void {
    const shown = spreadOf(block, i);
    for (const b of blocks) {
      for (const p of b.pages) p.classList.remove('rd-shown');
    }
    for (const j of shown) {
      const img = block.pages[j];
      img.classList.add('rd-shown');
      img.loading = 'eager';
    }
    // the next pages are fetched ahead of the turn
    for (let j = shown[shown.length - 1] + 1; j <= shown[shown.length - 1] + 3 && j < block.pages.length; j++) {
      block.pages[j].loading = 'eager';
    }
    endEl.hidden = true;
    scrollerOf(column).scrollTop = 0;
    if (wrap.classList.contains('rd-rotated')) wrap.scrollTop = 0;
    setCurrent(block, shown[shown.length - 1]);
    // pageEl says the spread
    if (shown.length === 2) pageEl.textContent = `${shown[0] + 1}-${shown[1] + 1} / ${block.pages.length}`;
  }

  let turning = false;
  async function turn(dir: 1 | -1): Promise<void> {
    if (!current || turning) return;
    turning = true;
    try {
      const { block } = current;
      const shown = spreadOf(block, current.index);
      if (dir === 1) {
        const nextI = shown[shown.length - 1] + 1;
        if (nextI < block.pages.length) {
          showPaged(block, nextI);
          return;
        }
        // past the last page: the next chapter (fetched now if not yet)
        let idx = blocks.indexOf(block);
        if (idx === blocks.length - 1) {
          await appendNext(block);
          idx = blocks.indexOf(block);
        }
        const nb = blocks[idx + 1];
        if (nb) showPaged(nb, 0);
        else {
          endEl.hidden = false;
          for (const p of block.pages) p.classList.remove('rd-shown');
        }
        return;
      }
      if (!endEl.hidden) {
        showPaged(block, block.pages.length - 1);
        return;
      }
      const prevI = shown[0] - 1;
      if (prevI >= 0) {
        showPaged(block, prevI);
        return;
      }
      const idx = blocks.indexOf(block);
      if (idx > 0) {
        const pb = blocks[idx - 1];
        showPaged(pb, pb.pages.length - 1);
        return;
      }
      const pv = previousChapter(chapters, block.chapter);
      if (pv) {
        saveNow();
        location.hash = readerHash(sourceId, mangaId, pv.id, 9999);
      }
    } finally {
      turning = false;
    }
  }

  function applyMode(): void {
    const keep = current;
    wrap.classList.toggle('rd-paged', prefs.mode !== 'vertical');
    wrap.classList.toggle('rd-rtl', prefs.mode === 'rtl');
    wrap.classList.toggle('rd-spread', spreadOn());
    if (!keep) return;
    if (prefs.mode === 'vertical') {
      for (const b of blocks) for (const p of b.pages) p.classList.remove('rd-shown');
      endEl.hidden = true;
      keep.block.pages[keep.index]?.scrollIntoView({ block: 'start' });
    } else {
      showPaged(keep.block, keep.index);
    }
  }

  modeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = wrap.querySelector('.rd-mode-menu');
    if (open) {
      open.remove();
      return;
    }
    const menu = el('div', 'rd-mode-menu');
    menu.setAttribute('role', 'menu');
    const opt = (label: string, mode: ReadMode): void => {
      const b = el('button', 'rd-mode-opt' + (prefs.mode === mode ? ' on' : ''), label);
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(prefs.mode === mode));
      b.addEventListener('click', () => {
        prefs = { ...prefs, mode };
        savePrefs(sourceId, mangaId, prefs);
        menu.remove();
        applyMode();
      });
      menu.appendChild(b);
    };
    opt('Vertical scroll', 'vertical');
    opt('Pages, left to right', 'ltr');
    opt('Pages, right to left', 'rtl');
    if (!phone) {
      const lab = el('label', 'rd-mode-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = prefs.spread;
      cb.addEventListener('change', () => {
        prefs = { ...prefs, spread: cb.checked };
        savePrefs(sourceId, mangaId, prefs);
        applyMode();
      });
      lab.append(cb, document.createTextNode(' Two pages side by side (wide windows)'));
      menu.appendChild(lab);
    }
    const hint = el('p', 'rd-mode-hint', 'Pages: tap or click the sides, or use the arrow keys, to turn.');
    menu.appendChild(hint);
    wrap.appendChild(menu);
    const away = (ev: MouseEvent): void => {
      if (menu.contains(ev.target as Node) || ev.target === modeBtn) return;
      menu.remove();
      document.removeEventListener('click', away);
    };
    setTimeout(() => document.addEventListener('click', away), 0);
  });
  scope.on(window, 'resize', () => {
    if (prefs.mode !== 'vertical') applyMode();
  });
  applyMode(); // the saved mode from the first paint (no vertical flash)

  // ---- chrome hides while reading down, returns on scroll up or a tap ----
  let lastY = 0;
  const onScroll = (): void => {
    const y = scrollerOf(column).scrollTop;
    if (Math.abs(y - lastY) < 12) return;
    wrap.classList.toggle('rd-chrome-hidden', y > lastY && y > 120);
    lastY = y;
  };
  column.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (prefs.mode !== 'vertical') {
      // the outer thirds turn the page, the middle shows the bar
      const r = column.getBoundingClientRect();
      const x = (e as MouseEvent).clientX - r.left;
      if (x < r.width / 3) {
        void (prefs.mode === 'rtl' ? turn(1) : turn(-1));
        return;
      }
      if (x > (r.width * 2) / 3) {
        void (prefs.mode === 'rtl' ? turn(-1) : turn(1));
        return;
      }
    }
    wrap.classList.toggle('rd-chrome-hidden');
  });
  scope.on(window, 'keydown', (e: Event) => {
    const k = e as KeyboardEvent;
    const t = k.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (prefs.mode !== 'vertical' && !k.ctrlKey && !k.metaKey && !k.altKey) {
      const fwd = prefs.mode === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      const bwd = prefs.mode === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
      if (k.key === fwd || k.key === ' ' || k.key === 'PageDown') {
        k.preventDefault();
        void turn(1);
        return;
      }
      if (k.key === bwd || k.key === 'PageUp') {
        k.preventDefault();
        void turn(-1);
        return;
      }
      if ((k.key === 'Home' || k.key === 'End') && current) {
        k.preventDefault();
        showPaged(current.block, k.key === 'Home' ? 0 : current.block.pages.length - 1);
        return;
      }
    }
    if (k.key === 'Escape') back.click();
    else if (k.key === 'n' && current) {
      const nx = nextChapter(chapters, current.block.chapter);
      if (nx) location.hash = readerHash(sourceId, mangaId, nx.id, 0);
    } else if (k.key === 'p' && current) {
      const pv = previousChapter(chapters, current.block.chapter);
      if (pv) location.hash = readerHash(sourceId, mangaId, pv.id, 0);
    }
  });
  scope.on(window, 'beforeunload', () => saveNow());

  // ---- rotation lock ----
  // The browser's own lock where it allows one (Android in fullscreen or as
  // an installed app); everywhere else (iOS has no lock, a normal Android tab
  // refuses it) the reader is counter-rotated when the phone turns, so it
  // stays upright relative to the phone. The page being read is kept.
  function paintLock(): void {
    const on = rotationLock !== null;
    lockBtn.classList.toggle('on', on);
    lockBtn.setAttribute('aria-pressed', String(on));
    lockBtn.title = on ? 'Rotation locked (tap to unlock)' : 'Lock rotation';
    lockBtn.setAttribute('aria-label', lockBtn.title);
  }
  function applyRotation(): void {
    const keep = current ? current.block.pages[current.index] : null;
    wrap.classList.remove('rd-rot-90', 'rd-rot-180', 'rd-rot-270');
    let delta = 0;
    if (rotationLock && !rotationLock.native) delta = (screenAngle() - rotationLock.angle + 360) % 360;
    if (delta !== 0) wrap.classList.add(`rd-rot-${delta}`);
    wrap.classList.toggle('rd-rotated', delta !== 0);
    document.body.classList.toggle('rd-rotation-active', delta !== 0);
    if (keep) keep.scrollIntoView({ block: 'start' });
  }
  lockBtn.addEventListener('click', async () => {
    const so = (screen as Screen & { orientation?: { type?: string; lock?: (o: string) => Promise<void>; unlock?: () => void } }).orientation;
    if (rotationLock) {
      if (rotationLock.native) {
        try {
          so?.unlock?.();
        } catch {
          /* already free */
        }
      }
      rotationLock = null;
    } else {
      let native = false;
      try {
        if (so?.lock) {
          await so.lock(String(so.type ?? '').startsWith('landscape') ? 'landscape' : 'portrait');
          native = true;
        }
      } catch {
        native = false; // refused here: the reader turns itself instead
      }
      rotationLock = { angle: screenAngle(), native };
    }
    paintLock();
    applyRotation();
  });
  if (phone) {
    paintLock();
    const turned = (): void => {
      // the new size settles a moment after the event on some phones
      setTimeout(applyRotation, 120);
    };
    scope.on(window, 'orientationchange', turned);
    scope.on(window, 'resize', turned);
    const so = (screen as Screen & { orientation?: EventTarget }).orientation;
    if (so && typeof so.addEventListener === 'function') scope.on(so, 'change', turned);
    // the turned reader scrolls by itself, so the bar listens there too
    scope.on(wrap, 'scroll', (() => {
      const y = wrap.scrollTop;
      if (Math.abs(y - lastY) < 12) return;
      wrap.classList.toggle('rd-chrome-hidden', y > lastY && y > 120);
      lastY = y;
    }) as EventListener, { passive: true });
  }

  // ---- start ----
  void (async () => {
    try {
      const [d, ch] = await Promise.all([
        window.sakuga.mangaDetails(sourceId, mangaId),
        window.sakuga.mangaChapters(sourceId, mangaId)
      ]);
      if (destroyed) return;
      details = d;
      chapters = readingOrder(ch.chapters);
      progress = ch.progress;
      titleEl.textContent = d.title;
      document.title = `${d.title} · Sakuga`;
      const start = chapters.find((c) => c.id === startChapterId);
      if (!start) {
        status.className = 'error-text rd-status';
        status.textContent = 'This chapter is not on the source any more. Pick another from Chapters.';
        return;
      }
      const block = await buildBlock(start, { divider: false, focusPage: startPage });
      if (!block || destroyed) return;
      status.remove();
      blocks.push(block);
      column.appendChild(block.el);
      const scroller = scrollerOf(column);
      scope.on(scroller, 'scroll', onScroll as EventListener, { passive: true });
      const target = block.pages[Math.min(startPage, block.pages.length - 1)];
      if (startPage > 0 && target) {
        // Pages above may still grow as they load; the browser keeps the
        // target in place (scroll anchoring), so one jump is enough.
        target.scrollIntoView({ block: 'start' });
      }
      setCurrent(block, Math.min(startPage, block.pages.length - 1));
      if (prefs.mode !== 'vertical') applyMode();
      if (phone && rotationLock) applyRotation();
    } catch (e) {
      status.className = 'error-text rd-status';
      status.textContent = e instanceof Error ? e.message : String(e);
    }
  })();

  wrap.destroy = () => {
    destroyed = true;
    document.body.classList.remove('rd-rotation-active');
    saveNow();
    pageObserver.disconnect();
    nextObserver.disconnect();
  };
  return wrap;
}
