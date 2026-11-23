/**
 * Export page.
 *
 * Two cards: MyAnimeList (match the library, fix what needs a look, download a
 * file to import there) and AniList (connect once, then send). Every function
 * the older page had is still here — match with progress and cancel, pick a
 * candidate, paste a link, skip and undo, choose statuses, the two options,
 * connect, preview and write — but only what needs the user is open by
 * default: the titles that matched are a collapsed list, and so are the
 * options. Copy is short; the details live behind a click.
 */
import { STATUS_LABELS, STATUS_ORDER } from '../status';
import type { MalActionResult, MalReviewEntry } from '../../shared/ipc';
import { anilistSection } from './export-anilist';
import { anilistImportCard } from './import-anilist';
import { getMode, modeSwitch } from '../media-mode';
import { MANGA_STATUS_LABELS } from '../../shared/manga-api';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text = ''
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function button(label: string, cls = 'btn'): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  return b;
}

/** A collapsible list (closed by default). */
function fold(label: string): { root: HTMLDetailsElement; body: HTMLElement; setLabel: (t: string) => void } {
  const root = el('details', 'xp-fold');
  const sum = el('summary', 'xp-fold-sum', label);
  const body = el('div', 'xp-fold-body');
  root.append(sum, body);
  return { root, body, setLabel: (t) => (sum.textContent = t) };
}

export function exportView(root: HTMLElement): HTMLElement {
  const wrap = el('div', 'export-page');
  root.appendChild(wrap);

  const head = el('div', 'lib-head');
  const h = el('h1', 'lib-title');
  h.textContent = 'Export';
  head.appendChild(h);
  // the page exports the anime or the manga list, following the
  // app's Anime / Manga switch (shown here too).
  head.appendChild(modeSwitch());
  wrap.appendChild(head);
  const manga = getMode() === 'manga';
  wrap.appendChild(el('p', 'xp-lede', manga ? 'Send your manga library to MyAnimeList or AniList.' : 'Send your library to MyAnimeList or AniList.'));

  const grid = el('div', 'xp-grid');
  wrap.appendChild(grid);
  if (manga) {
    grid.appendChild(malMangaCard());
    grid.appendChild(anilistSection(root, 'manga'));
    return wrap;
  }

  /* =================== MyAnimeList card =================== */
  const card = el('section', 'xp-card export-mal');
  grid.appendChild(card);
  const cardHead = el('header', 'xp-card-head');
  const malTitle = el('h2', 'xp-card-title');
  malTitle.textContent = 'MyAnimeList';
  cardHead.append(malTitle, el('p', 'xp-sub', 'Download a file, then import it on MyAnimeList.'));
  card.appendChild(cardHead);

  // counts
  const chips = el('div', 'xp-chips');
  chips.setAttribute('aria-live', 'polite');
  card.appendChild(chips);

  // match
  const matchRow = el('div', 'xp-actions');
  const matchBtn = button('Find matches', 'btn-primary');
  const cancelBtn = button('Cancel');
  cancelBtn.hidden = true;
  matchRow.append(matchBtn, cancelBtn);
  card.appendChild(matchRow);
  const progress = el('div', 'xp-progress');
  progress.hidden = true;
  const progressFill = el('div', 'xp-progress-fill');
  progress.appendChild(progressFill);
  card.appendChild(progress);
  const statusEl = el('p', 'xp-status');
  card.appendChild(statusEl);
  const errEl = el('p', 'error-text');
  card.appendChild(errEl);

  // needs a look
  const needsBlock = el('div', 'xp-block');
  const needsTitle = el('h3', 'xp-block-title', 'Needs a look');
  const needsList = el('div', 'xp-rows');
  needsBlock.append(needsTitle, needsList);
  card.appendChild(needsBlock);

  const readyFold = fold('Ready');
  const skippedFold = fold('Skipped');
  card.append(readyFold.root, skippedFold.root);

  // download
  const dl = el('div', 'xp-block');
  dl.appendChild(el('h3', 'xp-block-title', 'Download'));
  dl.appendChild(el('p', 'xp-hint', 'Statuses to include'));
  const toggles = el('div', 'xp-toggles');
  const incBoxes: Record<string, HTMLInputElement> = {};
  for (const st of STATUS_ORDER) {
    const lab = el('label', 'xp-toggle');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    lab.append(box, el('span', '', STATUS_LABELS[st]));
    toggles.appendChild(lab);
    incBoxes[st] = box;
  }
  dl.appendChild(toggles);
  const opts = fold('Options');
  const optRow = (text: string): HTMLInputElement => {
    const lab = el('label', 'xp-check');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    lab.append(box, el('span', '', text));
    opts.body.appendChild(lab);
    return box;
  };
  const updBox = optRow('Update titles already on my MyAnimeList');
  opts.body.appendChild(el('p', 'xp-warn', 'This can overwrite progress there, including lowering an episode count.'));
  const exBox = optRow('Include score, notes, tags and dates');
  dl.appendChild(opts.root);
  const dlBtn = button('Download file', 'btn-primary');
  dl.appendChild(dlBtn);
  const dlErr = el('p', 'error-text');
  const dlInfo = el('div', 'xp-done');
  dl.append(dlErr, dlInfo);
  card.appendChild(dl);

  /* ---------- match ---------- */
  let running = false;
  let unsubscribe: (() => void) | null = null;
  wrap.destroy = () => unsubscribe?.();

  function setProgress(done: number, total: number, title: string): void {
    progress.hidden = false;
    progressFill.style.width = total > 0 ? `${Math.round((done / total) * 100)}%` : '0%';
    statusEl.textContent = total > 0 ? `${done} of ${total}${title ? ` · ${title}` : ''}` : 'Starting…';
  }

  async function onMatch(): Promise<void> {
    if (running) return;
    running = true;
    matchBtn.disabled = true;
    cancelBtn.hidden = false;
    errEl.textContent = '';
    setProgress(0, 0, '');
    unsubscribe = window.sakuga.onMalMatchProgress((p) => setProgress(p.done, p.total, p.title));
    try {
      const r = await window.sakuga.malMatch();
      if (r.serviceDown) {
        errEl.textContent = 'Anime data is unavailable right now, so matching stopped early. Try again later.';
      }
      statusEl.textContent = r.cancelled
        ? `Stopped. ${r.matched} matched so far.`
        : `Done. ${r.matched} of ${r.total} matched.`;
      progress.hidden = true; // the status line says it is done
    } catch (e) {
      errEl.textContent = e instanceof Error ? e.message : String(e);
      progress.hidden = true;
    } finally {
      unsubscribe?.();
      unsubscribe = null;
      running = false;
      matchBtn.disabled = false;
      cancelBtn.hidden = true;
      void loadReview();
    }
  }
  matchBtn.addEventListener('click', () => void onMatch());
  cancelBtn.addEventListener('click', () => void window.sakuga.malMatchCancel());

  /* ---------- review ---------- */
  let busy = false;

  async function act(run: () => Promise<MalActionResult | void>): Promise<void> {
    if (busy) return;
    busy = true;
    errEl.textContent = '';
    try {
      const r = await run();
      if (r && !r.ok && r.error) throw new Error(r.error);
      await loadReview();
    } catch (e) {
      errEl.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  function parseMalId(text: string): number | null {
    const t = text.trim();
    const m = /anime\/(\d+)/.exec(t);
    const digits = m ? m[1] : /^\d+$/.test(t) ? t : null;
    if (digits === null) return null;
    const n = Number(digits);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  function chip(label: string, n: number, cls: string): HTMLElement {
    const c = el('span', `xp-chip ${cls}`);
    c.append(el('b', '', String(n)), document.createTextNode(` ${label}`));
    return c;
  }

  function metaLine(r: MalReviewEntry): string {
    const watched = r.knownEpisodes ? `${r.watched}/${r.knownEpisodes} watched` : `${r.watched} watched`;
    return `${STATUS_LABELS[r.status]} · ${watched}`;
  }

  /** One title that needs the user: a picker (if there are candidates), paste, skip. */
  function needsRow(r: MalReviewEntry): HTMLElement {
    const row = el('div', 'xp-row');
    const words = el('div', 'xp-row-words');
    words.append(el('span', 'xp-row-title', r.title), el('span', 'xp-row-meta', metaLine(r)));
    if (r.mal && r.mal.verdict === 'uncertain') {
      words.appendChild(el('span', 'xp-row-meta', `Best guess: ${r.mal.title}`));
    }
    row.appendChild(words);
    const ctl = el('div', 'xp-row-ctl');
    if (r.mal && r.mal.candidates.length > 0) {
      const sel = el('select', 'setting-select xp-pick');
      sel.setAttribute('aria-label', `Choose the MyAnimeList entry for ${r.title}`);
      const o0 = el('option', '', 'Choose the right one…');
      o0.value = '';
      sel.appendChild(o0);
      for (const c of r.mal.candidates) {
        const o = el('option');
        o.value = String(c.malId);
        const anilistOnly = c.malId === c.anilistId && c.anilistId !== null;
        const base = c.episodes != null ? `${c.title} (${c.episodes} ep)` : c.title;
        o.textContent = anilistOnly ? `${base}, AniList only` : base;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        const v = Number(sel.value);
        if (v <= 0) return;
        const picked = r.mal!.candidates.find((c) => c.malId === v);
        void act(() => window.sakuga.malConfirm(r.libraryId, v, picked?.anilistId ?? null));
      });
      ctl.appendChild(sel);
    }
    const paste = el('div', 'xp-paste');
    const input = el('input', 'setting-input');
    input.type = 'text';
    input.placeholder = 'MyAnimeList link or id';
    input.setAttribute('aria-label', `MyAnimeList link or id for ${r.title}`);
    const add = button('Use');
    const go = (): void => {
      const id = parseMalId(input.value);
      if (id === null) {
        errEl.textContent = 'Paste a MyAnimeList link (myanimelist.net/anime/1234/…) or just the number.';
        return;
      }
      input.value = '';
      void act(async () => {
        const res = await window.sakuga.malConfirm(r.libraryId, id);
        if (!res.ok && res.error) throw new Error(res.error);
      });
    };
    add.addEventListener('click', go);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
    });
    paste.append(input, add);
    ctl.appendChild(paste);
    const skip = button('Skip', 'btn-ghost');
    skip.addEventListener('click', () => void act(() => window.sakuga.malSkip(r.libraryId)));
    ctl.appendChild(skip);
    row.appendChild(ctl);
    return row;
  }

  function renderReview(rows: MalReviewEntry[]): void {
    const ready: MalReviewEntry[] = [];
    const needs: MalReviewEntry[] = [];
    const skipped: MalReviewEntry[] = [];
    let notOnMal = 0;
    let neverMatched = true;
    for (const r of rows) {
      if (r.mal) neverMatched = false;
      if (r.skipped) skipped.push(r);
      else if (r.mal && r.mal.verdict !== 'uncertain') {
        ready.push(r);
        if (r.mal.idSpace === 'anilist') notOnMal++;
      } else needs.push(r);
    }
    matchBtn.textContent = neverMatched ? 'Find matches' : 'Match again';

    chips.replaceChildren();
    if (rows.length === 0) {
      chips.appendChild(el('span', 'xp-empty', 'Your library is empty. Add some anime first.'));
    } else if (neverMatched) {
      chips.appendChild(el('span', 'xp-empty', `${rows.length} ${rows.length === 1 ? 'title' : 'titles'} in your library. Start with Find matches.`));
    } else {
      chips.append(
        chip('ready', ready.length - notOnMal, 'ok'),
        chip('need a look', needs.length, needs.length > 0 ? 'warn' : ''),
        chip('skipped', skipped.length, '')
      );
      if (notOnMal > 0) chips.appendChild(chip('not on MyAnimeList', notOnMal, ''));
    }

    needsList.replaceChildren();
    needsBlock.hidden = neverMatched || rows.length === 0;
    if (needs.length === 0) {
      needsList.appendChild(el('p', 'xp-hint', 'Nothing needs a look.'));
    } else {
      for (const r of needs) needsList.appendChild(needsRow(r));
    }

    readyFold.setLabel(`Ready (${ready.length})`);
    readyFold.root.hidden = ready.length === 0;
    readyFold.body.replaceChildren();
    const rl = el('ul', 'xp-list');
    for (const r of ready) {
      const li = el('li');
      li.appendChild(el('span', 'xp-row-title', r.title));
      let note = r.mal!.episodes != null ? `${r.mal!.title} · ${r.mal!.episodes} ep` : r.mal!.title;
      if (r.mal!.idSpace === 'anilist') note = `${r.mal!.title} · not on MyAnimeList, left out`;
      else if (r.status === 'completed' && r.mal!.episodes == null) note += ' · goes in as Watching (episode count unknown)';
      li.appendChild(el('span', 'xp-row-meta', note));
      rl.appendChild(li);
    }
    readyFold.body.appendChild(rl);

    skippedFold.setLabel(`Skipped (${skipped.length})`);
    skippedFold.root.hidden = skipped.length === 0;
    skippedFold.body.replaceChildren();
    const sl = el('ul', 'xp-list');
    for (const r of skipped) {
      const li = el('li', 'xp-list-act');
      li.appendChild(el('span', 'xp-row-title', r.title));
      const undo = button('Undo', 'btn-ghost');
      undo.addEventListener('click', () => void act(() => window.sakuga.malUnskip(r.libraryId)));
      li.appendChild(undo);
      sl.appendChild(li);
    }
    skippedFold.body.appendChild(sl);
  }

  async function loadReview(): Promise<void> {
    try {
      renderReview(await window.sakuga.malReviewList());
    } catch (e) {
      errEl.textContent = e instanceof Error ? e.message : String(e);
    }
  }

  /* ---------- download ---------- */
  let dlBusy = false;
  async function onDownload(): Promise<void> {
    if (dlBusy) return;
    const include = STATUS_ORDER.filter((st) => incBoxes[st].checked);
    if (include.length === 0) {
      dlErr.textContent = 'Pick at least one status.';
      return;
    }
    dlBusy = true;
    dlBtn.disabled = true;
    dlErr.textContent = '';
    dlInfo.replaceChildren();
    try {
      const r = await window.sakuga.malExport(include, updBox.checked, exBox.checked);
      if (r.cancelled) return;
      if (!r.ok) {
        dlErr.textContent = r.error ?? 'The file could not be saved.';
        return;
      }
      const where = r.path ?? (r.filename ? `your downloads (${r.filename})` : 'the file you chose');
      const n = r.count ?? 0;
      dlInfo.appendChild(el('p', '', `Saved ${n} ${n === 1 ? 'title' : 'titles'} to ${where}.`));
      dlInfo.appendChild(el('p', 'xp-hint', 'On MyAnimeList, choose "MyAnimeList Import" and upload it.'));
      const open = button('Open MyAnimeList import');
      open.addEventListener('click', () => void window.sakuga.openExternal('https://myanimelist.net/import.php'));
      dlInfo.appendChild(open);
    } catch (e) {
      dlErr.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      dlBusy = false;
      dlBtn.disabled = false;
    }
  }
  dlBtn.addEventListener('click', () => void onDownload());

  void loadReview();

  /* =================== AniList card =================== */
  grid.appendChild(anilistSection(root));
  // automatic sync state and Import from AniList
  grid.appendChild(anilistImportCard());

  return wrap;
}

/** the MyAnimeList card for the manga list (ids come from the source). */
function malMangaCard(): HTMLElement {
  const card = el('section', 'xp-card export-mal');
  const head = el('header', 'xp-card-head');
  const t = el('h2', 'xp-card-title');
  t.textContent = 'MyAnimeList';
  head.append(t, el('p', 'xp-sub', 'Download a manga file, then import it on MyAnimeList.'));
  card.appendChild(head);
  const chips = el('div', 'xp-chips');
  card.appendChild(chips);
  const missing = fold('Not on MyAnimeList');
  card.appendChild(missing.root);

  const dl = el('div', 'xp-block');
  dl.appendChild(el('h3', 'xp-block-title', 'Download'));
  dl.appendChild(el('p', 'xp-hint', 'Statuses to include'));
  const toggles = el('div', 'xp-toggles');
  const boxes: Record<string, HTMLInputElement> = {};
  for (const st of STATUS_ORDER) {
    const lab = el('label', 'xp-toggle');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    lab.append(box, el('span', '', MANGA_STATUS_LABELS[st]));
    toggles.appendChild(lab);
    boxes[st] = box;
  }
  dl.appendChild(toggles);
  const opts = fold('Options');
  const optRow = (text: string): HTMLInputElement => {
    const lab = el('label', 'xp-check');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    lab.append(box, el('span', '', text));
    opts.body.appendChild(lab);
    return box;
  };
  const upd = optRow('Update titles already on my MyAnimeList');
  opts.body.appendChild(el('p', 'xp-warn', 'This can overwrite progress there, including lowering a chapter count.'));
  const extras = optRow('Include score and notes');
  dl.appendChild(opts.root);
  const btn = button('Download file', 'btn-primary');
  const err = el('p', 'error-text');
  const done = el('div', 'xp-done');
  dl.append(btn, err, done);
  card.appendChild(dl);

  void window.sakuga.listLibrary(null, 'manga').then((rows) => {
    const ready = rows.filter((r) => r.malId !== null);
    const none = rows.filter((r) => r.malId === null);
    chips.replaceChildren();
    if (rows.length === 0) {
      chips.appendChild(el('span', 'xp-empty', 'Your manga library is empty. Read something first.'));
    } else {
      const c1 = el('span', 'xp-chip ok');
      c1.append(el('b', '', String(ready.length)), document.createTextNode(' ready'));
      chips.appendChild(c1);
      if (none.length > 0) {
        const c2 = el('span', 'xp-chip');
        c2.append(el('b', '', String(none.length)), document.createTextNode(' not on MyAnimeList'));
        chips.appendChild(c2);
      }
    }
    missing.setLabel(`Not on MyAnimeList (${none.length})`);
    missing.root.hidden = none.length === 0;
    const ul = el('ul', 'xp-list');
    for (const r of none) {
      const li = el('li');
      li.append(el('span', 'xp-row-title', r.title), el('span', 'xp-row-meta', 'The source does not name a MyAnimeList entry, so it is left out.'));
      ul.appendChild(li);
    }
    missing.body.replaceChildren(ul);
  });

  btn.addEventListener('click', async () => {
    const include = STATUS_ORDER.filter((st) => boxes[st].checked);
    if (include.length === 0) {
      err.textContent = 'Pick at least one status.';
      return;
    }
    err.textContent = '';
    done.replaceChildren();
    btn.disabled = true;
    try {
      const r = await window.sakuga.malExport(include, upd.checked, extras.checked, 'manga');
      if (r.cancelled) return;
      if (!r.ok) {
        err.textContent = r.error ?? 'The file could not be saved.';
        return;
      }
      const where = r.path ?? (r.filename ? `your downloads (${r.filename})` : 'the file you chose');
      const n = r.count ?? 0;
      done.appendChild(el('p', '', `Saved ${n} ${n === 1 ? 'title' : 'titles'} to ${where}.`));
      done.appendChild(el('p', 'xp-hint', 'On MyAnimeList, choose "MyAnimeList Import" and upload it.'));
      const open = button('Open MyAnimeList import');
      open.addEventListener('click', () => void window.sakuga.openExternal('https://myanimelist.net/import.php'));
      done.appendChild(open);
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      btn.disabled = false;
    }
  });
  return card;
}
