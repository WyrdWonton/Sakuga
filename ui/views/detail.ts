/**
 * Detail view: one anime from one source.
 *
 * Header (cover, title, status, genres, description), the episode list,
 * and a per-episode server picker. Clicking a server navigates to the
 * player via the hash router.
 */
import { FILLER_WORDS, type FillerKind } from '../../shared/filler';
import { openPlayer, playOnComputerToggle } from '../remote/now-playing';
import { isExtensionError } from '../guards';
import { attachCover, keepAsPlaceholder } from '../cover';
import type { AnimeDetails, Episode, Server } from '../../shared/extension-api';
import { sortServersByPriority } from '../../shared/source-priority';
import { alreadyInLibraryWords } from '../../shared/library-identity';
import type {
  LibraryEntryInfo,
  LibraryStatus,
  ProgressMapInfo
} from '../../shared/ipc';
import { findMatches } from '../cross-links';
import { requestSearch } from '../pending-search';
import { sourceName, missingSourceBox, sourceState, titlePageButton } from '../sources';
import { titleSim } from '../match';
import { malUrl, type AnimeMeta } from '../../shared/mal';
import { STATUS_LABELS, STATUS_ORDER, toggleFixedMenu } from '../status';
import { isOpenedOnly } from '../../shared/watched';
import { attachLongPress, isPhone, showActionSheet } from '../mobile-ui';
import type { ActionItem } from '../mobile-ui';
import { entryDetailsPanel } from './entry-details';
import { openDownloadMenu } from '../download-menu';

/** A MAL search hit is "confident" when its title (or an alt title) is
 *  this similar to the extension's title (same bar as cross-source links). */
const MAL_MATCH_MIN = 0.8;

const CARET_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>';

const BACK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"></path></svg>';

function iconBtn(icon: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'icon-btn';
  b.title = label;
  b.innerHTML = icon;
  return b;
}

function setTopTitle(text: string): void {
  const el = document.getElementById('page-title');
  if (el) el.textContent = text;
}

function exNote(): HTMLElement {
  const p = document.createElement('p');
  p.className = 'ex-note';
  p.textContent = 'Unavailable right now.';
  return p;
}

function exRelationSkeleton(): HTMLElement {
  const d = document.createElement('div');
  d.className = 'ex-rel';
  const c = document.createElement('span');
  c.className = 'skeleton ex-rel-cover';
  d.appendChild(c);
  const m = document.createElement('span');
  m.className = 'skeleton ex-skel-line';
  d.appendChild(m);
  return d;
}

function playHash(
  source: string,
  anime: string,
  episode: string,
  server: string
): string {
  return (
    `#/play/${encodeURIComponent(source)}/${encodeURIComponent(anime)}` +
    `/${encodeURIComponent(episode)}/${encodeURIComponent(server)}`
  );
}

const DOWNLOAD_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 10.4 12 14l3.8-3.6"></path></svg>';

export function detailView(root: HTMLElement, params?: string[]): HTMLElement {
  const sourceId = (params && params[0]) || '';
  const animeId = (params && params[1]) || '';

  const wrap = document.createElement('div');
  wrap.className = 'detail';

  const top = document.createElement('div');
  top.className = 'detail-top';
  const back = iconBtn(BACK_ICON, 'Back to browse');
  back.addEventListener('click', () => {
    location.hash = '#/browse';
  });
  top.appendChild(back);
  wrap.appendChild(top);

  const body = document.createElement('div');
  body.className = 'detail-body';
  wrap.appendChild(body);
  root.appendChild(wrap);

  setTopTitle('Details');

  if (!sourceId || !animeId) {
    const p = document.createElement('p');
    p.className = 'error-text';
    p.textContent = 'Invalid detail link.';
    body.appendChild(p);
    return wrap;
  }

  let destroyed = false;
  let episodesEl: HTMLElement | null = null;
  let epSec: HTMLElement | null = null;
  let epErrEl: HTMLSpanElement | null = null;
  let serverRow: HTMLElement | null = null;
  let libEntry: LibraryEntryInfo | null = null;
  let libRowEl: HTMLElement | null = null;
  let libErrEl: HTMLSpanElement | null = null;
  let libNoteEl: HTMLSpanElement | null = null;
  let detailsRef: AnimeDetails | null = null;
  let malRef: AnimeMeta | null = null;
  let epsRef: Episode[] = [];
  /** which episodes are filler (animefillerlist.com), once known */
  let fillerKinds: Record<string, FillerKind> | null = null;
  let progRef: ProgressMapInfo = {};

  wrap.destroy = () => {
    destroyed = true;
  };

  body.innerHTML = `
    <div class="detail-skel">
      <div class="sk-cover-lg"></div>
      <div class="skel-main">
        <div class="sk-line w60"></div>
        <div class="sk-line w80"></div>
        <div class="sk-line"></div>
      </div>
    </div>`;

  void init();

  async function init(): Promise<void> {
    const st = await sourceState(sourceId);
    if (destroyed) return;
    if (st !== 'ok') {
      body.replaceChildren(missingSourceBox(sourceId, st));
      return;
    }
    const failed = (e: unknown) => ({ error: true as const, message: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e) });
    const [det, eps, prog, lib] = await Promise.all([
      window.sakuga.getDetails(sourceId, animeId).catch(failed),
      window.sakuga.getEpisodes(sourceId, animeId).catch(failed),
      window.sakuga.getProgress(sourceId, animeId).catch(() => ({})),
      window.sakuga.getLibraryEntry(sourceId, animeId).catch(() => null)
    ]);
    if (destroyed) return;
    if (isExtensionError(eps)) {
      body.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'error-text';
      p.textContent = `Could not load episodes: ${eps.message}`;
      body.appendChild(p);
      return;
    }
    const details: AnimeDetails = isExtensionError(det)
      ? { title: animeId, description: '', cover: '', genres: [], status: 'unknown' }
      : det;
    libEntry = lib;
    malRef = await loadMal(details, libEntry);
    if (destroyed) return;
    renderBody(details, eps as Episode[], prog as ProgressMapInfo);
  }

  /**
 * MAL enrichment for the header. A mal_id already stored on
   * the library row is authoritative; otherwise search MAL by title and
   * keep only a confident title/alt-title match. Never rejects — on any
   * failure the extension's own details are used instead.
   */
  async function loadMal(
    d: AnimeDetails,
    lib: LibraryEntryInfo | null
  ): Promise<AnimeMeta | null> {
    try {
      if (lib?.malId) {
        const m = await window.sakuga.getMalAnime(lib.malId);
        if (m) return m;
      }
      const res = await window.sakuga.malSearch(d.title);
      let best: AnimeMeta | null = null;
      let bestScore = 0;
      for (const m of res.entries) {
        const scores = [titleSim(d.title, m.title)];
        for (const alt of m.altTitles) scores.push(titleSim(d.title, alt));
        const s = Math.max(...scores);
        if (s > bestScore) {
          bestScore = s;
          best = m;
        }
      }
      if (best && bestScore >= MAL_MATCH_MIN) return best;
      return null;
    } catch {
      return null;
    }
  }

  function renderBody(
    d: AnimeDetails,
    eps: Episode[],
    prog: ProgressMapInfo
  ): void {
    detailsRef = d;
    epsRef = eps;
    progRef = prog;
    setTopTitle(d.title);
    body.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'detail-header';
    const cover = document.createElement('img');
    cover.className = 'detail-cover';
    cover.alt = '';
    cover.loading = 'lazy';
    attachCover(cover, d.cover);
    cover.onerror = () => keepAsPlaceholder(cover);
    header.appendChild(cover);

    const main = document.createElement('div');
    main.className = 'detail-main';
    const h2 = document.createElement('h2');
    h2.className = 'detail-title';
    h2.textContent = d.title;
    main.appendChild(h2);

    const libRow = document.createElement('div');
    libRow.className = 'detail-lib-row';
    libRowEl = libRow;
    main.appendChild(libRow);
    renderLibButton();

    // Download and the in-app AniList page, side by side
    const actions = document.createElement('div');
    actions.className = 'detail-actions';
    // download this source's episodes (ui/download-menu.ts)
    if (sourceId !== 'local') {
      const dl = document.createElement('button');
      dl.type = 'button';
      dl.className = 'btn-ghost dl-src-btn detail-download';
      dl.innerHTML = `${DOWNLOAD_ICON}<span>Download</span>`;
      dl.addEventListener('click', () => {
        const done = eps.filter((e) => (prog as Record<string, { completed?: boolean }>)[e.id]?.completed).map((e) => Number(e.number) || 0);
        void openDownloadMenu({
          media: 'anime',
          sources: [{ sourceId, sourceName: sourceName(sourceId), animeId }],
          title: d.title,
          anilistId: Number(libEntry?.anilistId ?? 0) > 0 ? Number(libEntry!.anilistId) : null,
          cover: /^https?:/.test(d.cover) ? d.cover : '',
          picked: null,
          lastWatched: Math.max(0, ...done, Number(libEntry?.lastEpisodeNumber ?? 0)),
          episodesOf: async () => eps.map((e) => ({ number: Number(e.number), episodeId: e.id })).filter((e) => Number.isFinite(e.number))
        });
      });
      actions.appendChild(dl);
    }
    {
      const known = Number(libEntry?.anilistId ?? 0) > 0 ? Number(libEntry!.anilistId) : null;
      actions.appendChild(titlePageButton({ media: 'anime', sourceId, animeId, title: () => d.title, anilistId: known }));
    }
    main.appendChild(actions);
    const playOn = playOnComputerToggle();
    if (playOn) main.appendChild(playOn);

    const mal = malRef;
    const statusText = mal && mal.status ? mal.status : d.status;
    const genres = mal ? mal.genres : d.genres;
    if (statusText || genres.length > 0) {
      const meta = document.createElement('div');
      meta.className = 'detail-meta';
      const status = document.createElement('span');
      status.className = 'detail-status';
      status.textContent = statusText;
      meta.appendChild(status);
      for (const g of genres) {
        const c = document.createElement('span');
        c.className = 'chip';
        c.textContent = g;
        meta.appendChild(c);
      }
      if (mal && mal.score !== null) {
        const sc = document.createElement('span');
        sc.className = 'chip detail-score';
        sc.textContent = `Score ${mal.score.toFixed(1)}`;
        meta.appendChild(sc);
      }
      main.appendChild(meta);
    }
    if (mal) {
      const bits: string[] = [];
      if (mal.studios.length > 0) bits.push(mal.studios.join(', '));
      if (mal.episodes !== null) bits.push(`${mal.episodes} episodes`);
      if (mal.season || mal.year !== null) {
        const s = mal.season.charAt(0).toUpperCase() + mal.season.slice(1);
        bits.push(
          [s, mal.year !== null ? String(mal.year) : ''].filter(Boolean).join(' ')
        );
      }
      if (bits.length > 0) {
        const extra = document.createElement('div');
        extra.className = 'detail-extra';
        if (isPhone()) {
          // Key facts (studios / episodes / season-year) as small chips
          for (const b of bits) {
            const c = document.createElement('span');
            c.className = 'chip';
            c.textContent = b;
            extra.appendChild(c);
          }
        } else {
          extra.textContent = bits.join(' · ');
        }
        main.appendChild(extra);
      }
    }
    const desc = mal ? mal.synopsis || d.description : d.description;
    if (desc) {
      const p = document.createElement('p');
      p.className = 'detail-desc';
      p.textContent = desc;
      main.appendChild(p);
      if (isPhone()) {
        // Synopsis clamped to 4 lines (CSS) with a More/Less toggle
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
          main.appendChild(more);
        }
      }
    }
    // AniList answers most titles now, and a title can exist there without a
    // MAL id. The link appears only when the id behind it is real.
    if (mal && typeof mal.malId === 'number') {
      const malId = mal.malId;
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'mal-link';
      link.textContent = 'Open on MyAnimeList';
      link.addEventListener('click', () => {
        void window.sakuga.openExternal(malUrl(malId));
      });
      main.appendChild(link);
    }
    header.appendChild(main);
    body.appendChild(header);

    // My score / notes / tags / dates panel; library entries only.
    if (libEntry !== null) {
      const panel = document.createElement('div');
      panel.className = 'detail-entry-details';
      panel.appendChild(
        entryDetailsPanel(libEntry, (next) => {
          libEntry = next;
        })
      );
      body.appendChild(panel);
    }

    // Cross-source picker (phase 6): same title on another source?
    const others = findMatches(d.title, sourceId);
    if (others.length > 0) {
      const also = document.createElement('div');
      also.className = 'also-row';
      const go = (o: (typeof others)[number]): void => {
        location.hash = `#/detail/${encodeURIComponent(o.sourceId)}/${encodeURIComponent(o.animeId)}`;
      };
      if (isPhone()) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'server-btn';
        b.textContent = `Also available on ${others.length} other source${
          others.length > 1 ? 's' : ''
        }`;
        b.addEventListener('click', () =>
          showActionSheet(
            'Also available on',
            others.map((o) => ({ label: sourceName(o.sourceId), onClick: () => go(o) }))
          )
        );
        also.appendChild(b);
      } else {
        const lab = document.createElement('span');
        lab.className = 'also-label';
        lab.textContent = 'Also available on:';
        also.appendChild(lab);
        for (const o of others) {
          const b = document.createElement('button');
          b.className = 'server-btn';
          b.textContent = sourceName(o.sourceId);
          b.title = o.title;
          b.addEventListener('click', () => go(o));
          also.appendChild(b);
        }
      }
      body.appendChild(also);
    }

    // Detail extras: trailer, relations, recommendations. AniList
    // answers these now, so either id is enough to ask.
    if (mal) {
      renderMalExtras(mal);
    }

    const sec = document.createElement('div');
    sec.className = 'detail-episodes';
    const st = document.createElement('div');
    st.className = 'section-title';
    const stTitle = document.createElement('span');
    stTitle.textContent = `Episodes (${eps.length})`;
    st.appendChild(stTitle);
    const unall = document.createElement('button');
    unall.type = 'button';
    unall.className = 'ep-unall';
    unall.textContent = 'Mark all as unwatched';
    unall.addEventListener('click', () => void onMarkAllUnwatched());
    st.appendChild(unall);
    const epErr = document.createElement('span');
    epErr.className = 'ep-err';
    epErrEl = epErr;
    st.appendChild(epErr);
    const list = document.createElement('div');
    list.className = 'episode-list';
    sec.appendChild(list);
    const row = document.createElement('div');
    row.className = 'server-row';
    row.hidden = true;
    sec.appendChild(row);
    body.appendChild(sec);
    episodesEl = list;
    epSec = sec;
    serverRow = row;

    renderEpisodesInto(eps, prog);
    void loadFiller();
  }

  async function loadFiller(): Promise<void> {
    const known = Number(libEntry?.anilistId ?? 0);
    try {
      const got = await window.sakuga.fillerGet(
        known > 0 ? { anilistId: known } : { sourceId, animeId, title: detailsRef?.title ?? '' }
      );
      if (destroyed || !got || Object.keys(got.kinds).length === 0) return;
      fillerKinds = got.kinds;
      paintFillerTags();
    } catch {
      /* no filler tags: the list is complete without them */
    }
  }

  /** A "Filler" / "Mixed" tag on each episode row the filler list names. */
  function paintFillerTags(): void {
    if (!fillerKinds || !episodesEl) return;
    for (const b of episodesEl.querySelectorAll<HTMLElement>('.episode-btn[data-num]')) {
      if (b.querySelector('.ep-tag')) continue;
      const kind = fillerKinds[String(b.dataset.num)];
      if (kind !== 'filler' && kind !== 'mixed') continue;
      const tag = document.createElement('span');
      tag.className = `ep-tag ep-${kind}`;
      tag.textContent = kind === 'filler' ? 'Filler' : 'Mixed';
      tag.title = FILLER_WORDS[kind];
      const title = b.querySelector('.ep-title');
      if (title) title.after(tag);
      else b.appendChild(tag);
    }
  }

  /**
 * Detail extras: trailer, relations (sequels/prequels),
   * and recommendations. Only shown when an id is known (AniList or MAL); every part loads
   * lazily with its own skeleton / "unavailable" / empty handling, and a
   * failed fetch never breaks the rest of the page.
   */
  function renderMalExtras(m: AnimeMeta): void {
    const malId = typeof m.malId === 'number' ? m.malId : null;
    const anilistId = typeof m.anilistId === 'number' ? m.anilistId : null;
    if (malId === null && anilistId === null) return;
    const sec = document.createElement('div');
    sec.className = 'detail-extras';

    // Trailer row: skeleton pill until the fetch settles.
    const trailerRow = document.createElement('div');
    trailerRow.className = 'ex-row';
    const trailerSk = document.createElement('span');
    trailerSk.className = 'skeleton ex-pill';
    trailerRow.appendChild(trailerSk);
    sec.appendChild(trailerRow);

    // Relations sub-section.
    const relSec = document.createElement('div');
    relSec.className = 'ex-sec';
    const relHead = document.createElement('div');
    relHead.className = 'ex-sec-title';
    relHead.textContent = 'Related';
    relSec.appendChild(relHead);
    const relList = document.createElement('div');
    relList.className = 'ex-relations';
    for (let i = 0; i < 2; i++) relList.appendChild(exRelationSkeleton());
    relSec.appendChild(relList);
    sec.appendChild(relSec);

    // Recommendations sub-section.
    const recSec = document.createElement('div');
    recSec.className = 'ex-sec';
    const recHead = document.createElement('div');
    recHead.className = 'ex-sec-title';
    recHead.textContent = 'Recommended';
    recSec.appendChild(recHead);
    const recRow = document.createElement('div');
    recRow.className = 'ex-reco-row';
    for (let i = 0; i < 8; i++) {
      const sk = document.createElement('div');
      sk.className = 'skeleton ex-card';
      recRow.appendChild(sk);
    }
    recSec.appendChild(recRow);
    sec.appendChild(recSec);

    body.appendChild(sec);

    void (async (): Promise<void> => {
      const [trailer, rels, recs] = await Promise.all([
        window.sakuga.getMalTrailer(malId, anilistId).catch(() => null),
        window.sakuga.getMalRelations(malId, anilistId).catch(() => null),
        window.sakuga.getMalRecommendations(malId, anilistId).catch(() => null)
      ]);
      if (destroyed) return;

      // Trailer: the button only exists when a URL was found.
      trailerRow.innerHTML = '';
      if (trailer) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mal-link';
        btn.textContent = 'Open trailer';
        btn.addEventListener('click', () =>
          void window.sakuga.openExternal(trailer)
        );
        trailerRow.appendChild(btn);
      } else {
        trailerRow.remove();
      }

      // Relations: list rows; a 'Watch next season' button on the first
      // direct sequel runs a normal cross-source search for it.
      relList.innerHTML = '';
      if (rels === null) {
        relList.appendChild(exNote());
      } else if (rels.length === 0) {
        relSec.remove();
      } else {
        let nextDone = false;
        for (const r of rels) {
          const row = document.createElement('div');
          row.className = 'ex-rel';
          const img = document.createElement('img');
          img.className = 'ex-rel-cover';
          img.alt = '';
          img.loading = 'lazy';
          attachCover(img, r.cover);
          img.onerror = () => keepAsPlaceholder(img);
          row.appendChild(img);
          const main = document.createElement('div');
          main.className = 'ex-rel-main';
          const title = document.createElement('button');
          title.type = 'button';
          title.className = 'ex-rel-title';
          title.textContent = r.title;
          title.title = r.title;
          title.addEventListener('click', () => requestSearch(r.title));
          main.appendChild(title);
          const rel = document.createElement('span');
          rel.className = 'ex-rel-relation';
          rel.textContent = r.relation;
          main.appendChild(rel);
          row.appendChild(main);
          if (!nextDone && (r.relation === 'Sequel' || r.relation === 'Sequel series')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ex-next-btn';
            btn.textContent = 'Watch next season';
            btn.addEventListener('click', () => requestSearch(r.title));
            row.appendChild(btn);
            nextDone = true;
          }
          relList.appendChild(row);
        }
      }

      // Recommendations: top 8 in a row.
      recRow.innerHTML = '';
      if (recs === null) {
        recSec.appendChild(exNote());
      } else if (recs.length === 0) {
        recSec.remove();
      } else {
        for (const r of recs) {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'ex-card';
          card.title = r.title;
          const img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          attachCover(img, r.cover);
          img.onerror = () => keepAsPlaceholder(img);
          card.appendChild(img);
          const t = document.createElement('span');
          t.className = 'ex-card-title';
          t.textContent = r.title;
          card.appendChild(t);
          card.addEventListener('click', () => requestSearch(r.title));
          recRow.appendChild(card);
        }
      }

      // Nothing at all for this title? Drop the whole section.
      if (
        trailerRow.parentElement === null &&
        relSec.parentElement === null &&
        recSec.parentElement === null
      ) {
        sec.remove();
      }
    })();
  }

  /** Phone (spec 3c): episode row actions live in a sheet, since the row
   *  only keeps the badge, title and status icons. */
  function openEpSheet(ep: Episode, index: number, done: boolean): void {
    const items: ActionItem[] = [
      {
        label: `Mark up to Ep ${ep.number} as watched`,
        onClick: () => {
          void onMarkUpTo(ep, index);
        }
      },
      {
        label: done ? 'Mark as unwatched' : 'Mark as watched',
        onClick: () => {
          void onToggleWatched(ep, done);
        }
      }
    ];
    const notes = body.querySelector<HTMLTextAreaElement>('textarea.ed-notes');
    if (notes) {
      items.push({
        label: 'Add a note',
        onClick: () => {
          const panel = notes.closest('.entry-details');
          if (panel) {
            panel.classList.add('ed-open');
            panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }
          notes.focus();
        }
      });
    }
    showActionSheet(`Episode ${ep.number}`, items);
  }

  function renderEpisodesInto(eps: Episode[], prog: ProgressMapInfo): void {
    const list = episodesEl;
    if (!list) return;
    const phone = isPhone();
    for (const c of body.querySelectorAll('.continue-btn')) c.remove();
    list.innerHTML = '';
    if (eps.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-text';
      p.textContent = 'This source has no episodes for this title.';
      list.appendChild(p);
      return;
    }
    const episodeBtns = new Map<string, HTMLButtonElement>();
    if (libEntry && libEntry.lastEpisodeId) {
      const lastEpId = libEntry.lastEpisodeId;
      const lastEp = eps.find((x) => x.id === lastEpId);
      if (lastEp) {
        const cont = document.createElement('button');
        cont.className = 'btn-primary continue-btn';
        cont.textContent = `Continue episode ${lastEp.number}`;
        cont.addEventListener('click', () => {
          const eb = episodeBtns.get(lastEp.id);
          if (eb) {
            void onPickEpisode(lastEp, eb);
            eb.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
        });
        if (epSec) body.insertBefore(cont, epSec);
      }
    }
    eps.forEach((ep, i) => {
      const b = document.createElement('button');
      b.className = 'episode-btn';
      b.dataset.num = String(ep.number);
      const num = document.createElement('span');
      num.className = 'ep-num';
      num.textContent = String(ep.number);
      const t = document.createElement('span');
      t.className = 'ep-title';
      t.textContent = ep.title;
      b.appendChild(num);
      b.appendChild(t);
      const p = prog[ep.id];
      if (p && !p.completed) {
        if (p.position > 0) {
          const pb = document.createElement('span');
          pb.className = 'ep-progress';
          const fill = document.createElement('span');
          fill.className = 'ep-progress-fill';
          fill.style.width =
            p.duration > 0
              ? `${Math.min(100, (p.position / p.duration) * 100).toFixed(1)}%`
              : '0%';
          pb.appendChild(fill);
          b.appendChild(pb);
        } else if (isOpenedOnly(p)) {
          // Opened through an embed server: no measurable tracking.
          const n = document.createElement('span');
          n.className = 'ep-note';
          n.textContent = 'Opened — exact tracking unavailable';
          b.appendChild(n);
        }
      }
      const done = Boolean(p && p.completed);
      if (!phone) {
        const up = document.createElement('span');
        up.className = 'ep-up';
        up.textContent = '↓';
        up.title = 'Mark all up to here as watched';
        up.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void onMarkUpTo(ep, i);
        });
        b.appendChild(up);
      }
      const tog = document.createElement('span');
      tog.className = 'ep-toggle' + (done ? ' done' : '');
      tog.textContent = done ? '✓' : '○';
      tog.title = done ? 'Mark as unwatched' : 'Mark as watched';
      if (!phone) {
        tog.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void onToggleWatched(ep, done);
        });
      }
      b.appendChild(tog);
      if (phone) {
        // Row actions move to a sheet (spec 3c): long-press the row, or
        // tap the trailing "more" affordance.
        const more = document.createElement('span');
        more.className = 'ep-more';
        more.setAttribute('role', 'button');
        more.textContent = '⋯';
        more.title = 'Episode actions';
        more.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openEpSheet(ep, i, done);
        });
        b.appendChild(more);
        attachLongPress(b, () => openEpSheet(ep, i, done));
      }
      if (libEntry && libEntry.lastEpisodeId === ep.id) b.classList.add('current');
      episodeBtns.set(ep.id, b);
      b.addEventListener('click', () => void onPickEpisode(ep, b));
      list.appendChild(b);
    });
    paintFillerTags();
  }

  function setEpErr(msg: string): void {
    if (epErrEl) epErrEl.textContent = msg;
  }

  async function refreshProgress(): Promise<void> {
    const [prog, lib] = await Promise.all([
      window.sakuga.getProgress(sourceId, animeId),
      window.sakuga.getLibraryEntry(sourceId, animeId).catch(() => null)
    ]);
    if (destroyed) return;
    progRef = prog;
    libEntry = lib;
    setEpErr('');
    renderEpisodesInto(epsRef, prog);
  }

  async function onToggleWatched(ep: Episode, done: boolean): Promise<void> {
    try {
      await window.sakuga.setEpisodeWatched(
        sourceId,
        animeId,
        ep.id,
        !done,
        ep.number
      );
      await refreshProgress();
    } catch (e) {
      setEpErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function onMarkUpTo(ep: Episode, index: number): Promise<void> {
    const prefix = epsRef.slice(0, index + 1);
    const toChange = prefix.filter(
      (x) => !(progRef[x.id] && progRef[x.id].completed)
    ).length;
    if (toChange === 0) return;
    if (toChange > 5 && !confirm(`Mark ${toChange} episodes as watched?`)) {
      return;
    }
    try {
      await window.sakuga.markUpToWatched(
        sourceId,
        animeId,
        prefix.map((x) => x.id),
        prefix.map((x) => x.number)
      );
      await refreshProgress();
    } catch (e) {
      setEpErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function onMarkAllUnwatched(): Promise<void> {
    const n = Object.values(progRef).filter((p) => p.completed).length;
    if (n === 0) return;
    if (
      !confirm(
        `Mark all ${n} episodes as unwatched? This clears all progress for this show.`
      )
    ) {
      return;
    }
    try {
      await window.sakuga.clearProgress(sourceId, animeId);
      await refreshProgress();
    } catch (e) {
      setEpErr(e instanceof Error ? e.message : String(e));
    }
  }

  function renderLibButton(): void {
    const row = libRowEl;
    if (!row) return;
    row.innerHTML = '';
    const err = document.createElement('span');
    err.className = 'detail-status-err';
    libErrEl = err;
    // Item 7: a second source's add is the SAME entry, and the page
    // says so. The note is a statement, so it is not the error line — an
    // error line would say the add failed, which it did not.
    const note = document.createElement('span');
    note.className = 'detail-lib-note';
    libNoteEl = note;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'detail-lib-btn' + (libEntry === null ? ' btn-primary' : '');
    const lab = document.createElement('span');
    lab.textContent =
      libEntry === null ? 'Add to library' : STATUS_LABELS[libEntry.status];
    const caret = document.createElement('span');
    caret.className = 'detail-lib-caret';
    caret.innerHTML = CARET_SVG;
    btn.appendChild(lab);
    btn.appendChild(caret);

    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const inLib = libEntry !== null;
      if (isPhone()) {
        if (inLib) {
          showActionSheet(
            'Library status',
            [
              ...STATUS_ORDER.map((s) => ({
                label: STATUS_LABELS[s] + (s === libEntry!.status ? ' (current)' : ''),
                onClick: () => void changeLibStatus(s)
              })),
              {
                label: 'Remove from library',
                danger: true,
                onClick: () => void removeLib()
              }
            ]
          );
        } else {
          showActionSheet('Add to library', [
            { label: 'Plan to Watch', onClick: () => void addLib('plan_to_watch') },
            { label: 'Watching', onClick: () => void addLib('watching') }
          ]);
        }
        return;
      }
      toggleFixedMenu(btn, () =>
        inLib
          ? [
              ...STATUS_ORDER.map((s) => ({
                label: STATUS_LABELS[s],
                current: s === libEntry!.status,
                onPick: () => void changeLibStatus(s)
              })),
              { separator: true },
              {
                label: 'Remove from library',
                danger: true,
                onPick: () => void removeLib()
              }
            ]
          : [
              {
                label: 'Plan to Watch',
                current: true,
                onPick: () => void addLib('plan_to_watch')
              },
              { label: 'Watching', onPick: () => void addLib('watching') }
            ]
      );
    });
    row.appendChild(btn);
    row.appendChild(err);
    row.appendChild(note);
  }

  function setLibNote(msg: string): void {
    if (libNoteEl) libNoteEl.textContent = msg;
  }

  function setLibErr(msg: string): void {
    if (libErrEl) libErrEl.textContent = msg;
  }

  async function addLib(status: LibraryStatus): Promise<void> {
    const d = detailsRef;
    if (!d) return;
    try {
      const added = await window.sakuga.addLibrary(
        sourceId,
        animeId,
        d.title,
        d.cover,
        status,
        malRef?.malId ?? null
      );
      libEntry = await window.sakuga.getLibraryEntry(sourceId, animeId);
      setLibErr('');
      renderLibButton();
      // The title was already there (one entry per anime). Set AFTER
      // the re-render, which builds a fresh note element — text set before it
      // would be cleared by the rebuild.
      setLibNote(
        added && added.alreadyInLibrary
          ? alreadyInLibraryWords(
              added.joinedExisting && libEntry
                ? sourceName(String(libEntry.sourceId))
                : null
            )
          : ''
      );
    } catch (e) {
      setLibErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function changeLibStatus(status: LibraryStatus): Promise<void> {
    try {
      await window.sakuga.setLibraryStatus(sourceId, animeId, status);
      libEntry = await window.sakuga.getLibraryEntry(sourceId, animeId);
      setLibErr('');
      renderLibButton();
    } catch (e) {
      setLibErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function removeLib(): Promise<void> {
    try {
      await window.sakuga.removeLibrary(sourceId, animeId);
      libEntry = null;
      setLibErr('');
      if (detailsRef) renderBody(detailsRef, epsRef, progRef);
      else renderLibButton();
    } catch (e) {
      setLibErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function onPickEpisode(ep: Episode, btn: HTMLElement): Promise<void> {
    for (const b of episodesEl ? episodesEl.querySelectorAll('.episode-btn') : []) {
      b.classList.remove('selected');
    }
    btn.classList.add('selected');
    const row = serverRow;
    if (!row) return;
    row.hidden = false;
    row.innerHTML = '';
    const loading = document.createElement('span');
    loading.className = 'server-label';
    loading.textContent = 'Loading servers…';
    row.appendChild(loading);

    const [res, learned] = await Promise.all([
      window.sakuga.getServers(sourceId, ep.id),
      window.sakuga.serverNamePriority().catch(() => [] as string[])
    ]);
    if (destroyed) return;
    if (isPhone()) {
      if (isExtensionError(res)) {
        showActionSheet('Servers', [{ label: res.message, onClick: () => {} }]);
        return;
      }
      const servers = sortServersByPriority(res as Server[], learned);
      if (servers.length === 0) {
        showActionSheet(`Ep ${ep.number} — pick a server`, [
          { label: 'No servers found for this episode.', onClick: () => {} }
        ]);
        return;
      }
      showActionSheet(
        `Ep ${ep.number} — pick a server`,
        servers.map((s) => ({
          label: s.name,
          onClick: () => {
            openPlayer(playHash(sourceId, animeId, ep.id, s.id));
          }
        }))
      );
      return;
    }
    row.innerHTML = '';
    if (isExtensionError(res)) {
      const p = document.createElement('span');
      p.className = 'error-text';
      p.textContent = res.message;
      row.appendChild(p);
      return;
    }
    // Learned server name order before rendering the buttons.
    const servers = sortServersByPriority(res as Server[], learned);
    if (servers.length === 0) {
      const p = document.createElement('span');
      p.className = 'empty-text';
      p.textContent = 'No servers found for this episode.';
      row.appendChild(p);
      return;
    }
    const lab = document.createElement('span');
    lab.className = 'server-label';
    lab.textContent = `Ep ${ep.number} — pick a server:`;
    row.appendChild(lab);
    for (const s of servers) {
      const b = document.createElement('button');
      b.className = 'server-btn';
      b.textContent = s.name;
      b.addEventListener('click', () => {
        openPlayer(playHash(sourceId, animeId, ep.id, s.id));
      });
      row.appendChild(b);
    }
  }

  return wrap;
}
