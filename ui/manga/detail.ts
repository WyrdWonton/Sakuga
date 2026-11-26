/**
 * A manga source's page (`#/manga/<src>/<id>`), the twin of the anime
 * source page (`#/detail/<src>/<id>`). the same layout and classes as
 * the anime Details page — back arrow, cover beside the facts, the library
 * button with its status menu, "Continue chapter N", and the chapter list
 * drawn as the episode list (number, title, page progress, read mark).
 */
import { openDownloadMenu } from '../download-menu';
import { episodesOfSource } from '../download-sources';
import { titlePageButton } from '../sources';
import { attachCover, keepAsPlaceholder } from '../cover';
import { readerHashOf } from '../views/browse';
import { chapterLabel, chapterRows, formatNumber, resumeTarget } from '../../shared/manga-chapters';
import type { MangaChapterInfo, MangaChapterProgressInfo, MangaDetailsInfo } from '../../shared/manga-api';
import type { LibraryStatus } from '../../shared/ipc';
import { flashMessage } from '../toast';
import { STATUS_LABELS, STATUS_ORDER, toggleFixedMenu } from '../status';
import { isPhone, showActionSheet } from '../mobile-ui';
import { sourceName } from '../sources';

const BACK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"></path></svg>';
const CARET_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function dateWords(iso: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** MangaDex descriptions are Markdown: keep the words, drop the marks. */
function plainText(md: string): string {
  return md.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_]{1,2}/g, '').replace(/^#+\s*/gm, '').trim();
}

const DOWNLOAD_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 10.4 12 14l3.8-3.6"></path></svg>';

export function mangaDetailView(root: HTMLElement, params: string[]): HTMLElement {
  const [sourceId, mangaId] = params;
  const wrap = el('div', 'detail manga-detail');
  const top = el('div', 'detail-top');
  const back = el('button', 'icon-btn');
  back.type = 'button';
  back.title = 'Back to browse';
  back.setAttribute('aria-label', 'Back to browse');
  back.innerHTML = BACK_ICON;
  back.addEventListener('click', () => {
    location.hash = '#/browse';
  });
  top.appendChild(back);
  wrap.appendChild(top);
  const body = el('div', 'detail-body');
  wrap.appendChild(body);
  root.appendChild(wrap);
  const loading = el('p', 'empty-text', 'Loading…');
  body.appendChild(loading);

  let details: MangaDetailsInfo | null = null;
  let chapters: MangaChapterInfo[] = [];
  let progress: Record<string, MangaChapterProgressInfo> = {};
  let newestFirst = true;
  let libRow: HTMLElement | null = null;
  let continueBtn: HTMLButtonElement | null = null;
  const sec = el('div', 'detail-episodes');
  const list = el('div', 'episode-list');

  async function refreshEntry(): Promise<void> {
    if (!details) return;
    details = { ...details, library: await window.sakuga.mangaLibraryGet(sourceId, mangaId) };
    renderLibButton();
    renderContinue();
  }

  async function addLib(status: LibraryStatus): Promise<void> {
    if (!details) return;
    try {
      const r = await window.sakuga.mangaLibraryAdd({
        sourceId,
        mangaId,
        title: details.title,
        cover: details.coverRaw,
        status,
        anilistId: details.anilistId ?? null,
        malId: details.malId ?? null
      });
      if (r.alreadyInLibrary) {
        flashMessage(r.joinedExisting ? 'Already in your library (from another source) — this source joins that entry.' : 'Already in your library.');
      } else {
        flashMessage(`Added to your library as ${STATUS_LABELS[status]}`);
      }
      if (r.alreadyInLibrary && details.library === null) {
        await window.sakuga.setLibraryStatus(sourceId, mangaId, status).catch(() => {});
      }
      await refreshEntry();
    } catch (e) {
      flashMessage(e instanceof Error ? e.message : String(e), true);
    }
  }

  async function changeStatus(s: LibraryStatus): Promise<void> {
    try {
      await window.sakuga.setLibraryStatus(sourceId, mangaId, s);
      await refreshEntry();
    } catch (e) {
      flashMessage(e instanceof Error ? e.message : String(e), true);
    }
  }

  async function removeLib(): Promise<void> {
    try {
      await window.sakuga.removeLibrary(sourceId, mangaId);
      flashMessage('Removed from your library');
      progress = {};
      await refreshEntry();
      renderChapters();
    } catch (e) {
      flashMessage(e instanceof Error ? e.message : String(e), true);
    }
  }

  // The anime Details page's library button: "Add to library", or the
  // status with a caret that opens the status menu.
  function renderLibButton(): void {
    if (!libRow) return;
    libRow.replaceChildren();
    const entry = details?.library ?? null;
    const btn = el('button', 'detail-lib-btn' + (entry === null ? ' btn-primary' : ''));
    btn.type = 'button';
    btn.appendChild(el('span', '', entry === null ? 'Add to library' : STATUS_LABELS[entry.status]));
    const caret = el('span', 'detail-lib-caret');
    caret.innerHTML = CARET_SVG;
    btn.appendChild(caret);
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const inLib = details?.library != null;
      if (isPhone()) {
        if (inLib) {
          showActionSheet('Library status', [
            ...STATUS_ORDER.map((s) => ({
              label: STATUS_LABELS[s] + (s === details!.library!.status ? ' (current)' : ''),
              onClick: () => void changeStatus(s)
            })),
            { label: 'Remove from library', danger: true, onClick: () => void removeLib() }
          ]);
        } else {
          showActionSheet('Add to library', [
            { label: STATUS_LABELS.plan_to_watch, onClick: () => void addLib('plan_to_watch') },
            { label: STATUS_LABELS.watching, onClick: () => void addLib('watching') }
          ]);
        }
        return;
      }
      toggleFixedMenu(btn, () =>
        inLib
          ? [
              ...STATUS_ORDER.map((s) => ({
                label: STATUS_LABELS[s],
                current: s === details!.library!.status,
                onPick: () => void changeStatus(s)
              })),
              { separator: true },
              { label: 'Remove from library', danger: true, onPick: () => void removeLib() }
            ]
          : [
              { label: STATUS_LABELS.plan_to_watch, current: true, onPick: () => void addLib('plan_to_watch') },
              { label: STATUS_LABELS.watching, onPick: () => void addLib('watching') }
            ]
      );
    });
    libRow.appendChild(btn);
  }

  function renderHeader(d: MangaDetailsInfo): void {
    const header = el('div', 'detail-header');
    const cover = el('img', 'detail-cover');
    cover.alt = '';
    cover.loading = 'lazy';
    attachCover(cover, d.coverRaw);
    cover.onerror = () => keepAsPlaceholder(cover);
    header.appendChild(cover);
    const main = el('div', 'detail-main');
    main.appendChild(el('h2', 'detail-title', d.title));
    libRow = el('div', 'detail-lib-row');
    main.appendChild(libRow);
    renderLibButton();
    const meta = el('div', 'detail-meta');
    if (d.status) meta.appendChild(el('span', 'detail-status', d.status[0].toUpperCase() + d.status.slice(1)));
    for (const g of d.genres.slice(0, 12)) meta.appendChild(el('span', 'chip', g));
    if (meta.childElementCount > 0) main.appendChild(meta);
    const bits: string[] = [sourceName(sourceId)];
    if (d.authors && d.authors.length > 0) bits.push(d.authors.join(', '));
    main.appendChild(el('div', 'detail-extra', bits.join(' · ')));
    if (d.description) {
      const p = el('p', 'detail-desc', plainText(d.description));
      main.appendChild(p);
      if (isPhone()) {
        void p.offsetWidth;
        if (p.scrollHeight > p.clientHeight + 1) {
          const more = el('button', 'detail-more', 'More');
          more.type = 'button';
          more.addEventListener('click', () => {
            const open = p.classList.toggle('desc-open');
            more.textContent = open ? 'Less' : 'More';
          });
          main.appendChild(more);
        }
      }
    }
    const actions = el('div', 'detail-actions');
    // download chapters from this source (ui/download-menu.ts), as the anime
    // source page does
    {
      const dl = el('button', 'btn-ghost dl-src-btn detail-download');
      dl.type = 'button';
      dl.innerHTML = `${DOWNLOAD_ICON}<span>Download</span>`;
      dl.addEventListener('click', () => {
        const read = chapters.filter((c) => progress[c.id]?.completed && c.number !== null).map((c) => Number(c.number));
        const known = d.anilistId || details?.library?.anilistId || null;
        void openDownloadMenu({
          media: 'manga',
          sources: [{ sourceId, sourceName: sourceName(sourceId), animeId: mangaId }],
          title: d.title,
          anilistId: known ? Number(known) : null,
          cover: /^https?:/.test(d.cover ?? '') ? String(d.cover) : '',
          picked: null,
          lastWatched: Math.max(0, ...read),
          episodesOf: () => episodesOfSource('manga', { sourceId, animeId: mangaId })
        });
      });
      actions.appendChild(dl);
      const known = d.anilistId || details?.library?.anilistId || null;
      actions.appendChild(titlePageButton({ media: 'manga', sourceId, animeId: mangaId, title: () => d.title, anilistId: known ? Number(known) : null }));
      if (known) {
        const w = el('button', 'mal-link', 'AniList website');
        w.type = 'button';
        w.addEventListener('click', () => void window.sakuga.openExternal(`https://anilist.co/manga/${known}`));
        actions.appendChild(w);
      }
      main.appendChild(actions);
    }
    header.appendChild(main);
    body.appendChild(header);
  }

  function renderContinue(): void {
    continueBtn?.remove();
    continueBtn = null;
    const target = resumeTarget(chapters, progress, details?.library?.lastEpisodeId ?? null);
    if (!target) return;
    const go = el('button', 'btn-primary continue-btn');
    go.type = 'button';
    const label = chapterLabel(target.chapter).replace(/:.*/, '');
    go.textContent =
      target.kind === 'start'
        ? 'Start reading'
        : target.kind === 'next'
          ? `Read ${label}`
          : `Continue ${label}${target.page > 0 ? ` · page ${target.page + 1}` : ''}`;
    go.addEventListener('click', () => {
      location.hash = readerHashOf(sourceId, mangaId, target.chapter.id, target.page);
    });
    body.insertBefore(go, sec);
    continueBtn = go;
  }

  function renderChapters(): void {
    sec.replaceChildren();
    const rowsAll = chapterRows(chapters, null);
    const st = el('div', 'section-title');
    st.appendChild(el('span', '', `Chapters (${rowsAll.length})`));
    const sortBtn = el('button', 'ep-unall', newestFirst ? 'Newest first' : 'Oldest first');
    sortBtn.type = 'button';
    sortBtn.title = 'Change the order';
    sortBtn.addEventListener('click', () => {
      newestFirst = !newestFirst;
      renderChapters();
    });
    st.appendChild(sortBtn);
    sec.append(st, list);
    list.replaceChildren();
    if (chapters.length === 0) {
      list.appendChild(el('p', 'empty-text', 'This source has no chapters in your languages for this title.'));
      return;
    }
    const lastGroup = details?.library?.lastEpisodeId
      ? chapters.find((c) => c.id === details!.library!.lastEpisodeId)?.group ?? null
      : null;
    let rows = chapterRows(chapters, lastGroup);
    if (newestFirst) rows = rows.slice().reverse();
    for (const r of rows) {
      const c = r.primary;
      const p = progress[c.id];
      const done = Boolean(p && p.completed);
      const b = el('button', 'episode-btn');
      b.type = 'button';
      b.appendChild(el('span', 'ep-num', c.number !== null ? formatNumber(c.number) : '—'));
      const words = [c.title || (c.number === null ? chapterLabel(c) : ''), c.group, dateWords(c.publishedAt)]
        .filter(Boolean)
        .join(' · ');
      const extra = r.others.length ? ` · +${r.others.length} other ${r.others.length === 1 ? 'group' : 'groups'}` : '';
      b.appendChild(el('span', 'ep-title', words + extra));
      if (p && !done && p.pageCount > 0 && p.page > 0) {
        const pb = el('span', 'ep-progress');
        const fill = el('span', 'ep-progress-fill');
        fill.style.width = `${Math.min(100, ((p.page + 1) / p.pageCount) * 100).toFixed(1)}%`;
        pb.appendChild(fill);
        b.appendChild(pb);
      }
      const tog = el('span', 'ep-toggle' + (done ? ' done' : ''), done ? '✓' : '○');
      tog.title = done ? 'Mark as unread' : 'Mark as read';
      tog.setAttribute('role', 'button');
      tog.setAttribute('aria-label', `${tog.title}: ${chapterLabel(c)}`);
      tog.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const read = !done;
        if (!details?.library) await addLib('watching');
        await window.sakuga.mangaChapterRead(sourceId, mangaId, c.id, c.number, read);
        progress[c.id] = { page: p?.page ?? 0, pageCount: p?.pageCount ?? 0, completed: read };
        renderChapters();
        renderContinue();
      });
      b.appendChild(tog);
      b.addEventListener('click', () => {
        location.hash = readerHashOf(sourceId, mangaId, c.id, p && !done ? p.page : 0);
      });
      list.appendChild(b);
    }
  }

  void (async () => {
    try {
      const [d, ch] = await Promise.all([
        window.sakuga.mangaDetails(sourceId, mangaId),
        window.sakuga.mangaChapters(sourceId, mangaId)
      ]);
      details = d;
      chapters = ch.chapters;
      progress = ch.progress;
      const pt = document.getElementById('page-title');
      if (pt) pt.textContent = d.title;
      loading.remove();
      renderHeader(d);
      body.appendChild(sec);
      renderChapters();
      renderContinue();
    } catch (e) {
      loading.className = 'error-text';
      loading.textContent = e instanceof Error ? e.message : String(e);
    }
  })();
  return wrap;
}
