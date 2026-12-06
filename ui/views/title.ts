/**
 * The title page (`#/title/<anilistId>`) —.
 *
 * One page per AniList title, and the AniList id IS its subject: the page
 * is about a title, not about where that title happens to be. Everything else is
 * asked for — the metadata comes from AniList (the same provider-neutral meta the
 * Details page enrichment gets), and "where you can watch it" is a list of
 * source rows that were *verified* to carry that title (title similarity
 * alone never matches, so this list only ever holds rows the rules accepted).
 *
 * All three states are named, because each is a different thing to say:
 *   skeleton — "Finding where you can watch this…" while the sources answer;
 *   empty    — "No source has this title", plus a manual search of every source,
 * labelled as a search and never as a match (the cross-source
 *              search stays possible as a fallback for titles nothing matched);
 *   error    — what failed, plus Retry, and whatever did load stays shown.
 *
 * The picker follows the order the design sets — **episode → source → server**: an
 * episode number from the title's own count, then a source row, then the player
 * asks for a server (the hand-off is `#/play/<src>/<animeId>/<epId>`, the
 * player's existing route — `ui/views/player.ts` is untouched). A source that
 * does not carry that episode says so and the choice stays. When the title's
 * count is not stated the page does not invent one: it offers "pick a source,
 * then an episode from that source's list" — the source-level page (`#/detail/
 * <src>/<id>`, R1) already shows that list.
 *
 * Progress is read by the **episode number the app showed** (`title_progress`,
 * ) — not by any source's id — which is what makes "continue from
 * episode 4 on another source" work. The continue hint appears only when this
 * title is in the library: an entry owns its progress.
 */
import { FILLER_WORDS, type FillerAnswer } from '../../shared/filler';
import { openPlayer, playOnComputerToggle } from '../remote/now-playing';
import {
  AliasInfo,
  AliasStats,
  CrossSourceResults,
  SearchOptions,
  AnimeRelationEntry,
  AnimeRecommendationEntry,
  LibraryEntryInfo,
  SourcesFindResult,
  TitleProgressRow
} from '../../shared/ipc';
import type { AnimeMeta } from '../../shared/mal';
import {
  anilistUrl,
  malUrl
} from '../../shared/mal';
import {
  episodeNumberMap
} from '../../shared/title-identity';
import { AnimeEntry } from '../../shared/extension-api';
import {
  CardSubject,
  cardEl,
  healthDotFor,
  paintHealthDots,
  setHealthMap
} from './cards';
import { attachCover, initialOf } from '../cover';
import {
  attachLongPress,
  isPhone,
  showActionSheet
} from '../mobile-ui';
import { loadHealthMap } from '../source-health';
import { sourceName, missingSourceBox, sourceInstalled } from '../sources';
import { recordSearch } from '../cross-links';
import { requestSearch } from '../pending-search';
import { getMode, setMode, type MediaMode } from '../media-mode';
import { openDownloadMenu } from '../download-menu';
import { episodesOfSource } from '../download-sources';
import { playHashFor } from './downloads';
import { noSourcesNote, readerHashOf } from './browse';
import type { MangaChapterInfo } from '../../shared/manga-api';

/** the kind of manga, in the words readers use. */
function mangaKindWord(m: AnimeMeta): string {
  const t = (m.mediaType || '').toLowerCase();
  if (t === 'novel') return 'Light novel';
  if (t === 'one shot') return 'One shot';
  if (m.country === 'KR') return 'Manhwa';
  if (m.country === 'CN' || m.country === 'TW') return 'Manhua';
  return 'Manga';
}

/** A chapter number as shown (10, 10.5). */
function chapterWord(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

const CARET_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>';

const BACK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"></path></svg>';

const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"></circle><path d="m16 16 5 5"></path></svg>';

const INFO_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 11v5"></path><path d="M12 8h.01"></path></svg>';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
  );
}

/** mm:ss (or h:mm:ss) — the same shape the player and library use locally. */
function clock(seconds: number): string {
  const t = Math.max(0, Math.round(seconds));
  const s = t % 60;
  const m = Math.floor(t / 60) % 60;
  const h = Math.floor(t / 3600);
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

/** The evidence a row carries, as words a user can read. Every word comes from
 *  the row's own data — what the resolver noticed, not what this page decided.
 *  A row's own title is shown by the card, which is how "Season 2" vs "2nd
 *  Season" stays visible. */
function evidenceWords(alias: AliasInfo): string {
  const parts: string[] = [];
  if (alias.verdict === 'ambiguous') {
    parts.push('could not be separated from the other rows');
  }
  parts.push(
    alias.mapping === 'position'
      ? 'episodes line up by order, not by number'
      : 'episodes line up by number'
  );
  for (const n of alias.notes) parts.push(n.replace(/-/g, ' '));
  return parts.join(' · ');
}

/** Manga rows: how the row was matched, in words. */
function mangaEvidenceWords(alias: AliasInfo): string {
  if (alias.verdict === 'user') return 'chosen by you';
  if (alias.notes.includes('source-states-anilist-id')) return 'the source links this AniList title';
  if (alias.notes.includes('same-title-words')) return 'same title words (the source names no AniList title)';
  return 'recorded for this title';
}

/** How many sources were asked, in words that do not read like a failure. */
function searchedWords(stats: AliasStats): string {
  const n = Number(stats.sourcesTried);
  return `${n} source${n === 1 ? '' : 's'} searched`;
}

/** A ruled section heading: sentence case, optional mono count. */
function sectionHead(text: string, count: number | null = null): HTMLElement {
  const head = document.createElement('div');
  head.className = 'section-head';
  const h = document.createElement('h3');
  h.textContent = text;
  head.appendChild(h);
  if (count !== null) {
    const c = document.createElement('span');
    c.className = 'count small';
    c.textContent = String(count);
    head.appendChild(c);
  }
  const rule = document.createElement('span');
  rule.className = 'section-rule';
  head.appendChild(rule);
  return head;
}

/**
 * the episode (or chapter) picked on a title page, per title, for the
 * session. Search -> title -> episode -> source -> player, then Back, lands on
 * the title with the same episode picked.
 */
const pickedMemory = new Map<string, number>();

export function titleView(
  root: HTMLElement,
  params: string[]
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'detail';
  root.appendChild(wrap);

  let destroyed = false;
  wrap.destroy = () => {
    destroyed = true;
  };

  const anilistId = Number((params[0] ?? '').trim());
  // the same page for a manga title, in manga mode (the switch).
  const media: MediaMode = getMode();
  const isManga = media === 'manga';
  wrap.dataset.media = media;

  const top = document.createElement('div');
  top.className = 'detail-top';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'icon-btn';
  back.innerHTML = BACK_ICON;
  back.addEventListener('click', () => {
    location.hash = '#/browse';
  });
  top.appendChild(back);
  wrap.appendChild(top);

  if (!Number.isInteger(anilistId) || anilistId <= 0) {
    const bad = document.createElement('p');
    bad.className = 'error-text';
    bad.textContent =
      'A title page needs the AniList id it was opened with.';
    wrap.appendChild(bad);
    return wrap;
  }

  // The caret is the page's own expandable state (same bar as elsewhere): it is
  // here so a collapsed page can still say "this is a title".
  void CARET_SVG;

  const header = document.createElement('div');
  header.className = 'detail-header';
  wrap.appendChild(header);

  // the facts column sits BESIDE the cover inside the
  // header, the same structure the Details page uses (cover | main column),
  // instead of a full-width cover with the title drawn over it.
  const facts = document.createElement('div');
  facts.className = 'detail-main';
  header.appendChild(facts);

  const skeleton = document.createElement('span');
  skeleton.className = 'skeleton skeleton-text';
  skeleton.textContent = isManga ? 'Finding where you can read this…' : 'Finding where you can watch this…';
  wrap.appendChild(skeleton);

  // episodes first, then where to watch them — the page reads in the
  // order you act on it ("pick an episode, then a source below").
  const episodesSec = document.createElement('div');
  episodesSec.className = 'detail-episodes';
  wrap.appendChild(episodesSec);

  const sourcesSec = document.createElement('div');
  sourcesSec.className = 'title-sources';
  sourcesSec.hidden = true;
  wrap.appendChild(sourcesSec);

  const relatedSec = document.createElement('div');
  relatedSec.className = 'detail-extras';
  relatedSec.hidden = true;
  wrap.appendChild(relatedSec);

  let meta: AnimeMeta | null = null;
  let libraryId: number | null = null;
  let progressRows: TitleProgressRow[] = [];
  const pickKey = `${media}:${anilistId}`;
  let chosenEpisode: number | null = pickedMemory.get(pickKey) ?? null;
  /** which episodes are filler (animefillerlist.com), when the site has the show */
  let filler: FillerAnswer | null = null;
  let hideFiller = false;
  try {
    hideFiller = localStorage.getItem('sakuga.hideFiller') === '1';
  } catch {
    /* the choice is a convenience */
  }
  // Manga: the entry this title is (its saved place), the chapters read by
  // number (any source row), and the chapter numbers the best row lists.
  let mangaEntry: LibraryEntryInfo | null = null;
  let mangaRead: Record<string, { page: number; pageCount: number; completed: boolean }> = {};
  let chapterNumbers: number[] | null = null;

  const sourceLabel = (sourceId: string, animeId: string): string =>
    `#/${isManga ? 'manga' : 'detail'}/${encodeURIComponent(sourceId)}/${encodeURIComponent(animeId)}`;

  // ---- the subject: AniList answers by its own id ----
  async function loadMeta(): Promise<void> {
    const sk = document.createElement('span');
    sk.className = 'skeleton';
    header.appendChild(sk);
    try {
      const got = await window.sakuga.getTitleMeta(anilistId, media);
      if (destroyed) return;
      meta = got;
    } catch (err) {
      // The title's sources are still asked for below; only its own metadata
      // failed, and that is what is said.
      state(header, `Metadata is unavailable: ${String((err as Error).message)}`,
        loadMeta);
      return;
    } finally {
      sk.remove();
    }
    if (!meta) {
      state(header, 'AniList does not have this title.', loadMeta);
      return;
    }
    // `meta` is a page-level variable other parts of the page read, so the
    // render below works from this page's copy.
    const m = meta;
    const coverBox = document.createElement('div');
    coverBox.className = 'detail-cover cover-frame';
    coverBox.dataset.initial = initialOf(m.title);
    coverBox.innerHTML = '<img loading="lazy" alt="">';
    const img = coverBox.querySelector('img');
    if (img) attachCover(img, m.coverUrl);
    facts.replaceChildren();
    header.replaceChildren(coverBox, facts);
    const h = document.createElement('h2');
    h.className = 'detail-title';
    h.textContent = m.title;
    facts.appendChild(h);
    const alt = [...new Set(m.altTitles.filter((t) => t && t !== m.title))].slice(0, 3);
    if (alt.length > 0) {
      const sub = document.createElement('div');
      sub.className = 'detail-alt';
      sub.textContent = alt.join(' · ');
      facts.appendChild(sub);
    }
    const links = document.createElement('div');
    links.className = 'detail-links';
    facts.appendChild(links);
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'mal-link';
    link.textContent = 'AniList website';
    link.addEventListener('click', () => {
      window.open(anilistUrl(anilistId, media), '_blank', 'noopener');
    });
    links.appendChild(link);
    // A title can exist on AniList without one on MyAnimeList: the second
    // link appears only when the id behind it is real.
    if (m.malId !== null) {
      const malLink = document.createElement('button');
      malLink.type = 'button';
      malLink.className = 'mal-link';
      malLink.textContent = 'Open on MyAnimeList';
      malLink.addEventListener('click', () => {
        void window.sakuga.openExternal(malUrl(Number(m.malId), media));
      });
      links.appendChild(malLink);
    }

    // ---- the facts AniList states about this title (the Details page's own
    // language: status + genres, key facts, synopsis clamped on the phone) ----
    if (m.status || m.genres.length > 0 || m.score !== null) {
      const meta2 = document.createElement('div');
      meta2.className = 'detail-meta';
      if (m.status) {
        const status = document.createElement('span');
        status.className = 'detail-status';
        // Manga words for AniList's shared status values.
        status.textContent = isManga
          ? ({ airing: 'Publishing', upcoming: 'Not yet published' } as Record<string, string>)[m.status.toLowerCase()] ?? m.status
          : m.status;
        meta2.appendChild(status);
      }
      for (const g of m.genres.slice(0, 12)) {
        const c = document.createElement('span');
        c.className = 'chip';
        c.textContent = g;
        meta2.appendChild(c);
      }
      if (m.score !== null) {
        const sc = document.createElement('span');
        sc.className = 'chip detail-score';
        sc.textContent = `Score ${m.score.toFixed(1)}`;
        meta2.appendChild(sc);
      }
      facts.appendChild(meta2);
    }
    const bits: string[] = [];
    if (isManga) {
      // Manga facts: who made it, how long it is, what kind it is.
      if (m.authors && m.authors.length > 0) bits.push(m.authors.join(', '));
      bits.push(mangaKindWord(m));
      if (m.chapters) bits.push(`${m.chapters} chapters`);
      if (m.volumes) bits.push(`${m.volumes} volumes`);
      if (m.year !== null) bits.push(String(m.year));
    }
    if (!isManga && m.studios.length > 0) bits.push(m.studios.join(', '));
    if (!isManga && m.episodes !== null) bits.push(`${m.episodes} episodes`);
    if (!isManga && (m.season || m.year !== null)) {
      const s0 = m.season
        ? m.season.charAt(0).toUpperCase() + m.season.slice(1)
        : '';
      bits.push(
        [s0, m.year !== null ? String(m.year) : '']
          .filter(Boolean)
          .join(' ')
      );
    }
    if (bits.length > 0) {
      const extra = document.createElement('div');
      extra.className = 'detail-extra';
      if (isPhone()) {
        for (const b of bits) {
          const c = document.createElement('span');
          c.className = 'chip';
          c.textContent = b;
          extra.appendChild(c);
        }
      } else {
        extra.textContent = bits.join(' \u00b7 ');
      }
      facts.appendChild(extra);
    }
    if (m.synopsis) {
      const p = document.createElement('p');
      p.className = 'detail-desc';
      p.textContent = m.synopsis;
      facts.appendChild(p);
      if (isPhone()) {
        void p.offsetWidth; // flush layout so the clamp is measurable
        if (p.scrollHeight > p.clientHeight + 1) {
          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'detail-more';
          more.textContent = 'More';
          more.addEventListener('click', () => {
            const open = p.classList.toggle('desc-open');
            more.textContent = open ? 'Less' : 'More';
          });
          facts.appendChild(more);
        }
      }
    }
  }

  // A stated failure and a button that re-asks for the part that failed — the
  // rest of the page stays exactly as it was. `again` is that part's loader,
  // never the whole page: a retry that reloads everything would redraw text.
  function state(where: HTMLElement, text: string, again: () => void): void {
    const p = document.createElement('p');
    p.className = 'error-text';
    p.setAttribute('role', 'status');
    p.textContent = text;
    where.appendChild(p);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn-ghost';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => {
      again();
    });
    where.appendChild(retry);
  }

  // ---- the library: this title's own entry, and its progress ----
  async function loadProgress(): Promise<void> {
    // the episode picker is drawn whether or not the title is in the
    // library — before, it was only drawn after a library hit, so a title you
    // had not added yet had no episode picker at all.
    try {
      const lib = await window.sakuga.listLibrary(null, media);
      if (destroyed) return;
      const entry = lib.filter((e: LibraryEntryInfo) =>
        Number(e.anilistId ?? 0) === anilistId
      )[0];
      if (entry) {
        libraryId = entry.id;
        if (isManga) {
          mangaEntry = entry;
          mangaRead = await window.sakuga.mangaTitleProgress(entry.id);
        } else {
          progressRows = await window.sakuga.titleProgressGet(entry.id);
        }
      }
    } finally {
      if (!destroyed) renderEpisodes();
    }
  }

  /** The next unfinished episode this title has. Episode progress is keyed by
 * the number the app showed, so this survives a source change and
   *  needs no other source's ids at all. */
  function resumable(): TitleProgressRow | null {
    let best: TitleProgressRow | null = null;
    for (const r of progressRows) {
      if (!r.completed && Number(r.position) > 0) {
        if (!best || Number(r.episodeNumber) < Number(best.episodeNumber)) {
          best = r;
        }
      }
    }
    return best;
  }

  function renderEpisodes(): void {
    if (isManga) {
      renderChapters();
      return;
    }
    episodesSec.replaceChildren();
    const count = meta && Number(meta.episodes) > 0
      ? Number(meta.episodes)
      : 0;
    const head = document.createElement('div');
    head.className = 'section-head';
    const h = document.createElement('h3');
    h.textContent = 'Episodes';
    const rule = document.createElement('span');
    rule.className = 'section-rule';
    head.append(h, rule);
    if (count > 0) {
      const c = document.createElement('span');
      c.className = 'count small';
      c.textContent = String(count);
      head.insertBefore(c, rule);
    }
    episodesSec.appendChild(head);
    const intro = document.createElement('p');
    intro.className = 'browse-status';
    episodesSec.appendChild(intro);
    if (count === 0) {
      // Unknown count: the page says so and hands the choice to a source, whose
      // own list the source-level page already shows. Nothing is invented.
      intro.textContent =
        'This title does not state an episode count. Pick a source, then an ' +
        'episode from that source’s list.';
      return;
    }
    intro.textContent = 'Pick an episode, then a source below.';
    const done = new Set(
      progressRows.filter((r) => r.completed).map((r) => Number(r.episodeNumber))
    );
    const resume = resumable();
    if (resume) {
      const hint = document.createElement('div');
      hint.className = 'ep-resume';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'btn-primary';
      go.textContent = `Continue episode ${resume.episodeNumber}`;
      go.addEventListener('click', () => {
        chosenEpisode = Number(resume.episodeNumber);
        markChosen(chosenEpisode);
        sourcesSec.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
      const at = document.createElement('span');
      at.className = 'mono small';
      at.textContent = `at ${clock(resume.position)} of ${clock(resume.duration)}`;
      hint.append(go, at);
      episodesSec.appendChild(hint);
    }
    // exposure sheet: one numbered cell per episode, like the frame
    // cells of an animator's timesheet — watched cells are inked, the one to
    // continue is outlined in red, the chosen one is lifted.
    const key = fillerKey();
    if (key) episodesSec.appendChild(key);
    const list = document.createElement('div');
    list.className = 'title-episode-list ep-sheet';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Episodes');
    episodesSec.appendChild(list);
    for (let n = 1; n <= count; n++) {
      const kind = filler?.kinds[String(n)];
      // a hidden filler episode stays when it is the one to continue or chosen
      if (kind === 'filler' && hideFiller && chosenEpisode !== n && Number(resume?.episodeNumber) !== n) continue;
      // The number is the TITLE's own — no source's number appears in
      // the picker, so nothing about it can be a source's idea.
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'episode-btn ep-cell';
      if (done.has(n)) b.classList.add('done');
      if (resume && Number(resume.episodeNumber) === n) b.classList.add('current');
      b.dataset.ep = String(n);
      b.setAttribute('role', 'option');
      if (kind === 'filler') b.classList.add('ep-filler');
      else if (kind === 'mixed') b.classList.add('ep-mixed');
      const kindWords = kind && kind !== 'anime-canon' ? `, ${FILLER_WORDS[kind].toLowerCase()}` : '';
      b.setAttribute('aria-label', `Episode ${n}${kindWords}${done.has(n) ? ', watched' : ''}`);
      if (kind && kind !== 'anime-canon') b.title = `Episode ${n}: ${FILLER_WORDS[kind]}`;
      const num = document.createElement('span');
      num.className = 'ep-num';
      num.textContent = String(n);
      b.appendChild(num);
      b.addEventListener('click', () => {
        chosenEpisode = n;
        markChosen(n);
      });
      list.appendChild(b);
    }
    if (chosenEpisode !== null) markChosen(chosenEpisode);
  }

  async function loadFiller(): Promise<void> {
    try {
      // the names this page already has (AniList title first)
      const got = meta
        ? await window.sakuga.fillerGet({
          names: [meta.title, ...(meta.altTitles ?? [])],
          episodes: Number(meta.episodes) > 0 ? Number(meta.episodes) : null
        })
        : await window.sakuga.fillerGet({ anilistId });
      if (destroyed || !got || Object.keys(got.kinds).length === 0) return;
      filler = got;
      renderEpisodes();
    } catch {
      /* no filler marks: the list is complete without them */
    }
  }

  /** The key under the episode sheet: what the marks mean, where they come
   *  from, and a way to hide filler episodes. */
  function fillerKey(): HTMLElement | null {
    if (!filler) return null;
    const kinds = Object.values(filler.kinds);
    const nFiller = kinds.filter((k) => k === 'filler').length;
    const nMixed = kinds.filter((k) => k === 'mixed').length;
    const row = document.createElement('div');
    row.className = 'filler-key';
    const words = document.createElement('span');
    words.className = 'small muted';
    const sw1 = document.createElement('span');
    sw1.className = 'filler-swatch ep-filler';
    sw1.setAttribute('aria-hidden', 'true');
    const sw2 = document.createElement('span');
    sw2.className = 'filler-swatch ep-mixed';
    sw2.setAttribute('aria-hidden', 'true');
    const t1 = document.createElement('span');
    t1.textContent = nFiller ? `${nFiller} filler` : '';
    const t2 = document.createElement('span');
    t2.textContent = nMixed ? `${nMixed} mixed canon and filler` : '';
    if (nFiller) words.append(sw1, t1);
    if (nMixed) words.append(sw2, t2);
    row.appendChild(words);
    if (nFiller) {
      const hide = document.createElement('button');
      hide.type = 'button';
      hide.className = 'btn-ghost';
      hide.textContent = hideFiller ? 'Show filler' : 'Hide filler';
      hide.setAttribute('aria-pressed', hideFiller ? 'true' : 'false');
      hide.addEventListener('click', () => {
        hideFiller = !hideFiller;
        try {
          localStorage.setItem('sakuga.hideFiller', hideFiller ? '1' : '0');
        } catch {
          /* the choice is a convenience */
        }
        renderEpisodes();
      });
      row.appendChild(hide);
    }
    const from = document.createElement('button');
    from.type = 'button';
    from.className = 'btn-ghost';
    from.textContent = 'animefillerlist.com';
    from.title = `Filler list for ${filler.show}`;
    const url = filler.url;
    from.addEventListener('click', () => {
      window.open(url, '_blank', 'noopener');
    });
    row.appendChild(from);
    return row;
  }

  /** Manga: the same exposure sheet, one cell per chapter number. */
  function renderChapters(): void {
    episodesSec.replaceChildren();
    const fromSource = chapterNumbers !== null && chapterNumbers.length > 0;
    const stated = meta && Number(meta.chapters) > 0 ? Number(meta.chapters) : 0;
    const numbers: number[] = fromSource
      ? (chapterNumbers as number[])
      : Array.from({ length: stated }, (_v, i) => i + 1);
    const head = document.createElement('div');
    head.className = 'section-head';
    const h = document.createElement('h3');
    h.textContent = 'Chapters';
    const rule = document.createElement('span');
    rule.className = 'section-rule';
    head.append(h, rule);
    if (numbers.length > 0) {
      const c = document.createElement('span');
      c.className = 'count small';
      c.textContent = String(numbers.length);
      head.insertBefore(c, rule);
    }
    episodesSec.appendChild(head);
    const intro = document.createElement('p');
    intro.className = 'browse-status';
    episodesSec.appendChild(intro);
    const e = mangaEntry;
    if (e && e.lastEpisodeId) {
      const hint = document.createElement('div');
      hint.className = 'ep-resume';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'btn-primary';
      const n = e.lastEpisodeNumber;
      go.textContent = n != null ? `Continue chapter ${chapterWord(n)}` : 'Continue reading';
      go.addEventListener('click', () => {
        const src = e.lastSourceId ?? e.sourceId;
        const id = e.lastAnimeId ?? e.animeId;
        location.hash = readerHashOf(src, id, e.lastEpisodeId as string, e.lastPosition);
      });
      const at = document.createElement('span');
      at.className = 'mono small';
      at.textContent =
        e.lastDuration > 0
          ? `page ${Math.min(e.lastDuration, Math.floor(e.lastPosition) + 1)} of ${e.lastDuration}`
          : '';
      hint.append(go, at);
      episodesSec.appendChild(hint);
    }
    if (numbers.length === 0) {
      intro.textContent =
        'This title does not state a chapter count. Pick a source, then a ' +
        'chapter from that source’s list.';
      return;
    }
    intro.textContent = 'Pick a chapter, then a source below.';
    const list = document.createElement('div');
    list.className = 'title-episode-list ep-sheet';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Chapters');
    episodesSec.appendChild(list);
    const current = e && e.lastEpisodeNumber != null ? String(e.lastEpisodeNumber) : null;
    for (const n of numbers) {
      const key = String(n);
      const read = mangaRead[key]?.completed === true;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'episode-btn ep-cell';
      if (read) b.classList.add('done');
      if (current === key && !read) b.classList.add('current');
      b.dataset.ep = key;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-label', `Chapter ${chapterWord(n)}${read ? ', read' : ''}`);
      const num = document.createElement('span');
      num.className = 'ep-num';
      num.textContent = chapterWord(n);
      b.appendChild(num);
      b.addEventListener('click', () => {
        chosenEpisode = n;
        markChosen(n);
      });
      list.appendChild(b);
    }
    if (chosenEpisode !== null) markChosen(chosenEpisode);
  }

  /** Manga: the chapter numbers the best row lists (the sheet's cells). */
  async function loadChapterNumbers(aliases: AliasInfo[]): Promise<void> {
    const best = aliases.find((a) => a.confidence >= 1) ?? aliases[0];
    if (!best) return;
    try {
      const got = await window.sakuga.mangaChapters(best.sourceId, best.animeId);
      if (destroyed) return;
      const nums = [...new Set(got.chapters.map((c) => c.number).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)))];
      nums.sort((a, b) => a - b);
      if (nums.length > 0) {
        chapterNumbers = nums;
        renderEpisodes();
      }
    } catch {
      /* the AniList count (or the "pick a source" words) stays */
    }
  }

  function markChosen(n: number): void {
    pickedMemory.set(pickKey, n);
    episodesSec.querySelectorAll<HTMLElement>('.episode-btn').forEach(
      (b) => {
        const on = b.dataset.ep === String(n);
        b.classList.toggle('selected', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      }
    );
  }

  /** The picker's second step: the row chosen, for the episode chosen. */
  async function chooseSource(alias: AliasInfo): Promise<void> {
    if (chosenEpisode === null) {
      // No episode chosen: this row is still a valid choice, and the next step
      // is that source's own list — the source-level page shows it.
      location.hash = sourceLabel(alias.sourceId, alias.animeId);
      return;
    }
    if (isManga) {
      // The chosen chapter on this row: the one with a saved place first,
      // then the first group the source lists (the language is the user's).
      const want = chosenEpisode;
      const got = await window.sakuga.mangaChapters(alias.sourceId, alias.animeId);
      if (destroyed) return;
      const same = got.chapters.filter((c: MangaChapterInfo) => c.number === want);
      const pick = same.find((c) => got.progress[c.id] && !got.progress[c.id].completed) ?? same[0];
      if (!pick) {
        const p = document.createElement('p');
        p.className = 'error-text';
        p.setAttribute('role', 'status');
        p.textContent = `That source does not have chapter ${chapterWord(want)}.`;
        sourcesSec.appendChild(p);
        return;
      }
      const saved = got.progress[pick.id];
      location.hash = readerHashOf(alias.sourceId, alias.animeId, pick.id, saved && !saved.completed ? saved.page : 0);
      return;
    }
    const got = await window.sakuga.getEpisodes(
      alias.sourceId,
      alias.animeId
    );
    if (destroyed) return;
    const rows = (Array.isArray(got) ? got : [])
      .map((raw) => {
        const e = raw as { number?: unknown; id?: unknown };
        return { number: Number(e.number ?? 0), id: String(e.id ?? '') };
      })
      .filter((e) => e.id !== '');
    // The row said how its own rows line up with the title's episodes
    // (`mapping`), and `episodeNumberMap` is that rule — the same module the
    // resolver recorded it with.
    const map = episodeNumberMap(null, rows);
    const at = map.at(chosenEpisode);
    if (at === null) {
      const p = document.createElement('p');
      p.className = 'error-text';
      p.setAttribute('role', 'status');
      p.textContent =
        `That source does not have episode ${chosenEpisode}.`;
      sourcesSec.appendChild(p);
      return;
    }
    // The server is the player's choice: the hand-off is its existing route,
    // and `ui/views/player.ts` is untouched.
    openPlayer(
      `#/play/${encodeURIComponent(alias.sourceId)}/${encodeURIComponent(
        alias.animeId
      )}/${encodeURIComponent(at)}`
    );
  }

  // A row this title can be played from, in the SAME grid the Browse page
  // uses: a card (the shared builder) plus the page's own words — the source's
  // name with its health dot, the source's own title (the card's), and the
  // evidence that row carries. Nothing here is a claim about the title.
  function sourceRow(
    sourceId: string,
    animeId: string,
    title: string,
    cover: string,
    noteWords: string,
    choose: () => void,
    onDownload?: () => void
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'title-source';
    const name = document.createElement('span');
    name.className = 'latest-name';
    name.textContent = sourceName(sourceId);
    name.prepend(healthDotFor(sourceId));
    row.appendChild(name);
    const entry: CardSubject = {
      id: animeId,
      title,
      cover
    };
    row.appendChild(
      cardEl({
        entry,
        sourceId,
        onOpen: (e, src) => {
          void e;
          void src;
          choose();
        }
      })
    );
    const note = document.createElement('div');
    note.className = 'card-note';
    note.textContent = noteWords;
    row.appendChild(note);
    if (onDownload) {
      // save episodes / chapters from this source (ui/download-menu.ts)
      const dl = document.createElement('button');
      dl.type = 'button';
      dl.className = 'btn-ghost dl-src-btn';
      dl.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 10.4 12 14l3.8-3.6"></path></svg><span>Download</span>';
      dl.title = `Download ${isManga ? 'chapters' : 'episodes'} from ${sourceName(sourceId)}`;
      dl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onDownload();
      });
      row.appendChild(dl);
    }
    // The phone's long-press sheet gets only what a title page can do: find
    // where this title is, and open that source's own page. "Add to library"
    // and "Resume playing" are not offered here — the entry, if there is one,
    // IS the title this page is about.
    attachLongPress(row, () => {
      showActionSheet(meta?.title ?? '', [
        {
          label: 'Find sources',
          icon: SEARCH_ICON,
          onClick: () => {
            void loadSources();
          }
        },
        {
          label: 'Open details',
          icon: INFO_ICON,
          onClick: () => {
            location.hash = sourceLabel(sourceId, animeId);
          }
        }
      ]);
    });
    return row;
  }

  async function loadSources(): Promise<void> {
    void loadHealthMap().then((m) => {
      setHealthMap(m);
      paintHealthDots(wrap);
    });
    const typed = (meta && meta.title) || '';
    const altTitles: string[] = [];
    if (meta) altTitles.push(meta.title);
    if (isManga) {
      const names = meta ? [meta.title, ...meta.altTitles] : [];
      const got = await window.sakuga.mangaFind(anilistId, names);
      if (destroyed) return;
      if (libraryId === null) libraryId = got.libraryId;
      renderSources(got);
      void loadChapterNumbers(got.aliases.filter((a) => a.sourceId !== 'anilist'));
      void loadHealthMap(true).then((m) => {
        if (destroyed) return;
        setHealthMap(m);
        paintHealthDots(wrap);
      });
      return;
    }
    // rows arrive one source at a time: each is drawn when its source is done,
    // so a slow site holds up only its own row
    const token = `t${anilistId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const early: AliasInfo[] = [];
    let settled = false;
    const off = window.sakuga.onSourcesPartial?.((p) => {
      if (destroyed || settled || !p || p.token !== token) return;
      early.push(p.alias);
      renderSources({ aliases: early.slice(), needsChoice: [], libraryId, stats: { nameSearches: 0, sourcesTried: 0, candidates: 0, cached: false, seconds: 0, errors: [] } }, true);
    });
    let found: SourcesFindResult;
    try {
      found = await window.sakuga.sourcesFind(
        anilistId,
        typed,
        altTitles,
        // The season of a multi-part title is stated by whoever asked about it;
        // this page shows one AniList title, which already IS a season or a
        // movie — nothing here reads "Season 2" out of a string.
        '',
        null,
        false,
        token
      );
    } finally {
      settled = true;
      off?.();
    }
    if (destroyed) return;
    if (libraryId === null) libraryId = found.libraryId;
    renderSources(found);
    // the searches above just counted toward each source's
    // health; the dots drawn before them read "not checked yet".
    void loadHealthMap(true).then((m) => {
      if (destroyed) return;
      setHealthMap(m);
      paintHealthDots(wrap);
    });
  }

  function renderSources(found: SourcesFindResult, stillSearching = false): void {
    // an entry imported from AniList carries a placeholder row
    // ('anilist') until a real source is found; it is never a place to watch.
    // the Downloads row is drawn by paintDownloadsRow, from the
    // download records themselves (not from the source rows).
    found = { ...found, aliases: found.aliases.filter((a) => a.sourceId !== 'anilist' && a.sourceId !== 'local') };
    // rows remembered from sources that are not installed any more are not
    // places to watch; they are named below with a way to install them
    const missing = [...new Set(found.aliases.filter((a) => !sourceInstalled(a.sourceId)).map((a) => a.sourceId))];
    found = { ...found, aliases: found.aliases.filter((a) => sourceInstalled(a.sourceId)) };
    downloadable = found.aliases;
    skeleton.remove();
    sourcesSec.hidden = false;
    sourcesSec.replaceChildren(sectionHead(isManga ? 'Where to read' : 'Where to watch', found.aliases.length || null));
    if (missing.length && found.aliases.length) sourcesSec.appendChild(missingSourcesLine(missing));
    if (!isManga && found.aliases.length) {
      const t = playOnComputerToggle();
      if (t) sourcesSec.appendChild(t);
    }
    if (found.aliases.length === 0 && missing.length) {
      sourcesSec.appendChild(missingSourceBox(missing[0], 'missing'));
      if (missing.length > 1) sourcesSec.appendChild(missingSourcesLine(missing.slice(1)));
      void paintDownloadsRow();
      return;
    }
    if (found.aliases.length === 0 && Number(found.stats.sourcesTried) === 0 && !found.stats.errors.length) {
      // nothing to search with: no source is installed (or all are off)
      sourcesSec.appendChild(noSourcesNote(isManga));
      void paintDownloadsRow();
      return;
    }
    if (found.aliases.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-text';
      p.textContent =
        `No ${isManga ? 'manga ' : ''}source has this title. ${searchedWords(found.stats)}.`;
      sourcesSec.appendChild(p);
      for (const e of found.stats.errors) {
        const q = document.createElement('p');
        q.className = 'error-text';
        q.textContent = `${sourceName(e.sourceId)}: ${e.message}`;
        sourcesSec.appendChild(q);
      }
      // the cross-source search stays possible as a fallback, for the
      // titles nothing matched. It is labelled as a search everywhere it is
      // shown — a row found this way is never presented as a match.
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-ghost';
      btn.innerHTML = `${SEARCH_ICON} Search all sources`;
      btn.addEventListener('click', () => {
        void runManualSearch();
      });
      sourcesSec.appendChild(btn);
      // downloaded episodes play whether or not a source has the title
      void paintDownloadsRow();
      return;
    }
    // The session cross-link table is what gives the source-level page its
    // "also available on" links. What fed it before this release was a search's
    // result rows; those rows no longer exist, so the verified rows of THIS
    // title are what record it — the same facts, from the place that knows them.
    void recordSearch(
      found.aliases.map((a) => ({
        sourceId: a.sourceId,
        animeId: a.animeId,
        title: a.title,
        cover: a.cover
      }))
    );
    for (const alias of found.aliases) {
      sourcesSec.appendChild(
        sourceRow(
          alias.sourceId,
          alias.animeId,
          alias.title,
          alias.cover,
          isManga ? mangaEvidenceWords(alias) : evidenceWords(alias),
          () => {
            void chooseSource(alias);
          },
          () => openDownloadsFor(alias)
        )
      );
    }
    if (stillSearching) {
      const p = document.createElement('p');
      p.className = 'muted sources-pending';
      p.textContent = 'Checking the other sources…';
      sourcesSec.appendChild(p);
    }
    void paintDownloadsRow();
  }

  /** the furthest episode / chapter finished, for "next 3". */
  function lastFinished(): number {
    if (isManga) {
      let n = 0;
      for (const [k, v] of Object.entries(mangaRead)) if (v.completed && Number(k) > n) n = Number(k);
      return n;
    }
    return progressRows.filter((r) => r.completed).reduce((m, r) => Math.max(m, Number(r.episodeNumber) || 0), 0);
  }

  /** every place this title can be downloaded from (the clicked one first). */
  let downloadable: AliasInfo[] = [];

  function episodesOfAlias(a: { sourceId: string; animeId: string }): Promise<Array<{ number: number; episodeId: string }>> {
    return episodesOfSource(isManga ? 'manga' : 'anime', a, meta?.episodes ?? 0);
  }

  function openDownloadsFor(alias: AliasInfo): void {
    const others = downloadable.filter((a) => !(a.sourceId === alias.sourceId && a.animeId === alias.animeId));
    void openDownloadMenu({
      media: isManga ? 'manga' : 'anime',
      sources: [alias, ...others].map((a) => ({ sourceId: a.sourceId, sourceName: sourceName(a.sourceId), animeId: a.animeId })),
      title: meta?.title || alias.title,
      anilistId,
      cover: meta?.coverUrl || alias.cover || '',
      picked: chosenEpisode,
      lastWatched: lastFinished(),
      episodesOf: (src) => episodesOfAlias(src)
    });
  }

  /** "Downloads" first under Where to watch / read, when this title has any. */
  async function paintDownloadsRow(): Promise<void> {
    let got: Array<{ id: string; number: number; key: string }> = [];
    try {
      got = await window.sakuga.downloadsFor(isManga ? 'manga' : 'anime', anilistId);
    } catch {
      got = [];
    }
    if (destroyed) return;
    sourcesSec.querySelector('.title-source.dl-local')?.remove();
    if (!got.length) return;
    const key = got[0].key;
    const nums = [...new Set(got.map((g) => g.number))].sort((a, b) => a - b);
    const words = `${nums.length} ${isManga ? 'chapter' : 'episode'}${nums.length === 1 ? '' : 's'} downloaded on this computer`;
    const row = sourceRow('local', key, meta?.title ?? '', meta?.coverUrl ?? '', words, () => {
      const n = chosenEpisode !== null && nums.includes(chosenEpisode) ? chosenEpisode : null;
      if (n === null) {
        location.hash = '#/downloads';
        return;
      }
      location.hash = playHashFor(isManga ? 'manga' : 'anime', key, n);
    });
    row.classList.add('dl-local');
    const head = sourcesSec.querySelector('.section-head, h2, h3');
    if (head && head.nextSibling) sourcesSec.insertBefore(row, head.nextSibling);
    else sourcesSec.prepend(row);
  }

  /** The empty state's fallback: the old cross-source search, shown as its own
   *  words. Attaching one of these rows to the title is a confirmation
   *  (`aliasConfirm`) when the title has an entry, or opening that source's
 * page when it does not — never this page's guess. */
  async function runManualSearch(): Promise<void> {
    const query = (meta && meta.title) || String(anilistId);
    let by: CrossSourceResults;
    if (isManga) {
      // Every manga source, asked by name (the same fallback as anime).
      const srcs = (await window.sakuga.mangaSources()).filter((m) => m.enabled && !m.loadError);
      by = { byExtension: {}, errors: {} } as unknown as CrossSourceResults;
      await Promise.all(
        srcs.map(async (m) => {
          try {
            (by.byExtension as Record<string, unknown[]>)[m.id] = await window.sakuga.mangaSearch(m.id, query, 1);
          } catch (e) {
            (by.errors as Record<string, string>)[m.id] = e instanceof Error ? e.message : String(e);
          }
        })
      );
    } else {
      by = (await window.sakuga.searchCross({ query, page: 1 })) as CrossSourceResults;
    }
    if (destroyed) return;
    const holder = document.createElement('div');
    holder.className = 'title-search';
    sourcesSec.appendChild(holder);
    let rows = 0;
    for (const [sourceId, entries] of Object.entries(by.byExtension)) {
      const kept = (Array.isArray(entries) ? entries : []).slice(0, 8);
      if (kept.length === 0) continue;
      const name = document.createElement('span');
      name.className = 'latest-name';
      name.textContent = sourceName(sourceId);
      name.prepend(healthDotFor(sourceId));
      holder.appendChild(name);
      for (const raw of kept) {
        const entry = raw as AnimeEntry;
        if (!entry || !entry.id) continue;
        rows++;
        holder.appendChild(
          sourceRow(
            sourceId,
            entry.id,
            entry.title,
            entry.cover,
            'found by search — not a match',
            () => {
              if (libraryId !== null) {
                // The user chose this row for this title: record it, and the
                // next ask is free.
                void window.sakuga.aliasConfirm(
                  libraryId,
                  sourceId,
                  entry.id
                );
                return;
              }
              location.hash = sourceLabel(sourceId, entry.id);
            }
          )
        );
      }
    }
    for (const [sourceId, message] of Object.entries(by.errors)) {
      const q = document.createElement('p');
      q.className = 'error-text';
      q.textContent = `${sourceName(sourceId)}: ${String(message)}`;
      holder.appendChild(q);
    }
    const p = document.createElement('p');
    p.className = 'empty-text';
    p.textContent =
      `${rows} row${rows === 1 ? '' : 's'} from the sources. This is a search, ` +
      'not a match: nothing here was verified to be this title.';
    holder.appendChild(p);
  }

  // ---- related titles: the same AniList edges the Details page reads ----
  // The same markup the Details page uses (`ex-sec`/`ex-rel`/`ex-card`), which
  // is the row shape the phone gates already accept for long titles. Only the
  // click differs: another AniList title has its OWN page, so a row that
  // carries an id opens that page; a row that only carries a MAL id has no
  // title page to name, so it runs a normal cross-source search instead —
  // never a guess about which title it is.
  async function loadRelated(): Promise<void> {
    const [rels, recs, trailer] = await Promise.all([
      window.sakuga.getMalRelations(null, anilistId, media),
      window.sakuga.getMalRecommendations(null, anilistId, media),
      isManga ? Promise.resolve(null) : window.sakuga.getMalTrailer(null, anilistId)
    ]);
    if (destroyed) return;
    const relList = Array.isArray(rels) ? rels : [];
    const recList = Array.isArray(recs) ? recs : [];
    const trailerUrl = trailer ? String(trailer) : '';
    if (relList.length === 0 && recList.length === 0 && !trailerUrl) return;
    relatedSec.hidden = false;

    if (trailerUrl) {
      const row = document.createElement('div');
      row.className = 'ex-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mal-link';
      btn.textContent = 'Open trailer';
      btn.addEventListener('click', () => {
        void window.sakuga.openExternal(trailerUrl);
      });
      row.appendChild(btn);
      relatedSec.appendChild(row);
    }

    if (relList.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'ex-sec';
      const head = document.createElement('div');
      head.className = 'ex-sec-title';
      head.textContent = 'Related';
      sec.appendChild(head);
      const list = document.createElement('div');
      list.className = 'ex-relations';
      for (const r of relList.slice(0, 12)) {
        const row = document.createElement('div');
        row.className = 'ex-rel';
        const img = document.createElement('img');
        img.className = 'ex-rel-cover';
        img.alt = '';
        img.loading = 'lazy';
        attachCover(img, r.cover);
        img.addEventListener('error', () => {
          img.remove();
        });
        row.appendChild(img);
        const main = document.createElement('div');
        main.className = 'ex-rel-main';
        const title = document.createElement('button');
        title.type = 'button';
        title.className = 'ex-rel-title';
        title.textContent = r.title;
        title.title = r.title;
        title.addEventListener('click', () => {
          const id = Number(r.anilistId ?? 0);
          // An AniList row has its own page; a row that only carries a MAL id
          // has no title to name, so it runs the normal cross-source search.
          // a relation of the other medium (the anime of a manga)
          // switches the mode first.
          if (id > 0) openTitle(id, r.media);
          else requestSearch(r.title);
        });
        main.appendChild(title);
        const rel = document.createElement('span');
        rel.className = 'ex-rel-relation';
        rel.textContent = r.relation;
        main.appendChild(rel);
        row.appendChild(main);
        list.appendChild(row);
      }
      sec.appendChild(list);
      relatedSec.appendChild(sec);
    }

    if (recList.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'ex-sec';
      const head = document.createElement('div');
      head.className = 'ex-sec-title';
      head.textContent = 'Recommended';
      sec.appendChild(head);
      const row = document.createElement('div');
      row.className = 'ex-reco-row';
      for (const r of recList.slice(0, 8)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ex-card';
        card.title = r.title;
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        attachCover(img, r.cover);
        img.addEventListener('error', () => {
          img.remove();
        });
        card.appendChild(img);
        const t = document.createElement('span');
        t.className = 'ex-card-title';
        t.textContent = r.title;
        card.appendChild(t);
        card.addEventListener('click', () => {
          const rec = r as AnimeRecommendationEntry;
          if (Number(rec.anilistId ?? 0) > 0) {
            openTitle(Number(rec.anilistId), rec.media);
          } else {
            requestSearch(rec.title);
          }
        });
        row.appendChild(card);
      }
      sec.appendChild(row);
      relatedSec.appendChild(sec);
    }
  }

  function openTitle(id: number, other?: 'anime' | 'manga'): void {
    if (other && other !== media) setMode(other);
    location.hash = `#/title/${id}`;
  }

  /** Everything the page asks for, once. A failure in one part states itself
   *  and leaves the rest (the same rule every other page follows). */
  async function loadAll(): Promise<void> {
    await loadMeta();
    if (destroyed) return;
    void loadProgress().catch(() => void 0);
    void loadRelated().catch(() => void 0);
    if (!isManga) void loadFiller();
    try {
      await loadSources();
    } catch (err) {
      // Stated, retryable, and the metadata above stays shown (the sources are
      // the only thing missing).
      state(sourcesSec, `Sources are unavailable: ${String(
        (err as Error).message
      )}`, loadSources);
    }
  }

  void loadAll();

  return wrap;
}

/** "Also on AnimeHeaven, ReAnime: not installed" with a way to install them. */
function missingSourcesLine(ids: string[]): HTMLElement {
  const p = document.createElement('p');
  p.className = 'xp-hint missing-sources';
  p.textContent = `Also matched on ${ids.map((i) => sourceName(i)).join(', ')}, which ${ids.length === 1 ? 'is' : 'are'} not installed. `;
  if ((window as unknown as { sakugaRemote?: boolean }).sakugaRemote !== true) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-ghost';
    b.textContent = 'Get sources';
    b.addEventListener('click', () => void import('../get-sources-dialog').then((m) => m.openGetSources()));
    p.appendChild(b);
  }
  return p;
}
