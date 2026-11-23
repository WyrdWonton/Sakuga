/**
 * Reusable entry details panel: score selector (1–10, clearable),
 * favorite star, notes with debounced autosave, tags editor with autocomplete
 * from existing tags, and editable start/finish dates. Used inline on the
 * detail page and inside the library card details dialog.
 */
import type { LibraryEntryInfo, LibraryFieldsPatch } from '../../shared/ipc';
import { isPhone } from '../mobile-ui';

const STAR_FILLED =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>';
const STAR_EMPTY =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>';

let seq = 0;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Epoch seconds (or null) to a yyyy-mm-dd value for <input type=date>. */
function epochToDateInput(ts: number | null): string {
  if (ts === null) return '';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** yyyy-mm-dd (or '' for unset) to local-midnight epoch seconds. */
function dateInputToEpoch(v: string): number | null {
  if (v === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  return Math.floor(
    new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() / 1000
  );
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  return MONTHS[d.getMonth()] + ' ' + d.getDate();
}

/** One-line collapsed summary for the phone panel. */
function buildSummary(e: LibraryEntryInfo): string {
  const parts: string[] = [];
  if (e.score !== null) parts.push('Score ' + e.score);
  if (e.startedAt !== null) parts.push('Started ' + fmtDate(e.startedAt));
  if (e.finishedAt !== null) parts.push('Finished ' + fmtDate(e.finishedAt));
  if (e.tags.length > 0) {
    parts.push(e.tags.length + (e.tags.length > 1 ? ' tags' : ' tag'));
  }
  if (parts.length === 0) return e.notes !== '' ? 'Notes' : 'Add score, dates, notes';
  return parts.join(' · ');
}

const ED_CARET_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>';

export function entryDetailsPanel(
  entry: LibraryEntryInfo,
  onUpdated: (e: LibraryEntryInfo) => void
): HTMLElement {
  let entryRef: LibraryEntryInfo = entry;
  let allTags: string[] = [];
  seq += 1;
  const listId = `ed-tags-${seq}`;

  const root = document.createElement('div');
  root.className = 'entry-details';

  const err = document.createElement('span');
  err.className = 'ed-err';
  root.appendChild(err);

  const phone = isPhone();
  let sumText: HTMLSpanElement | null = null;
  let grid: HTMLElement | null = null;
  let bodyHost: HTMLElement = root;
  if (phone) {
    // 3b: collapsible panel — collapsed summary line + chevron by default
    root.classList.add('ed-phone');
    const summary = document.createElement('button');
    summary.type = 'button';
    summary.className = 'ed-summary';
    summary.setAttribute('aria-expanded', 'false');
    sumText = document.createElement('span');
    sumText.className = 'ed-summary-text';
    const caret = document.createElement('span');
    caret.className = 'ed-caret';
    caret.innerHTML = ED_CARET_SVG;
    summary.appendChild(sumText);
    summary.appendChild(caret);
    summary.addEventListener('click', () => {
      const open = root.classList.toggle('ed-open');
      summary.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    root.insertBefore(summary, err);
  }

  const topRow = document.createElement('div');
  topRow.className = 'ed-row';

  const scoreLab = document.createElement('label');
  scoreLab.className = 'ed-label';
  scoreLab.textContent = 'Score';
  const scoreSel = document.createElement('select');
  scoreSel.className = 'ed-score';
  scoreSel.appendChild(Object.assign(document.createElement('option'), {
    value: '',
    textContent: 'Clear'
  }));
  for (let i = 1; i <= 10; i += 1) {
    scoreSel.appendChild(
      Object.assign(document.createElement('option'), {
        value: String(i),
        textContent: String(i)
      })
    );
  }
  scoreLab.appendChild(scoreSel);

  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'ed-star';
  star.title = 'Favorite';

  if (phone) {
    // 3b: two-column grid — row 1 Score + Favorite, row 2 Started + Finished
    grid = document.createElement('div');
    grid.className = 'ed-grid';
    const favLab = document.createElement('label');
    favLab.className = 'ed-label ed-fav-label';
    favLab.textContent = 'Favorite';
    favLab.appendChild(star);
    grid.appendChild(scoreLab);
    grid.appendChild(favLab);
    const b = document.createElement('div');
    b.className = 'ed-body';
    b.appendChild(grid);
    bodyHost = b;
    root.appendChild(b);
  } else {
    topRow.appendChild(scoreLab);
    topRow.appendChild(star);
    root.appendChild(topRow);
  }

  const dateRow = document.createElement('div');
  dateRow.className = 'ed-row';

  const startLab = document.createElement('label');
  startLab.className = 'ed-label ed-date-label';
  startLab.textContent = 'Started';
  const startInput = document.createElement('input');
  startInput.type = 'date';
  startInput.className = 'ed-date';
  startLab.appendChild(startInput);

  const finishLab = document.createElement('label');
  finishLab.className = 'ed-label ed-date-label';
  finishLab.textContent = 'Finished';
  const finishInput = document.createElement('input');
  finishInput.type = 'date';
  finishInput.className = 'ed-date';
  finishLab.appendChild(finishInput);

  if (phone) {
    if (grid !== null) {
      grid.appendChild(startLab);
      grid.appendChild(finishLab);
    }
  } else {
    dateRow.appendChild(startLab);
    dateRow.appendChild(finishLab);
    root.appendChild(dateRow);
  }

  const notesLab = document.createElement('label');
  notesLab.className = 'ed-notes-label';
  notesLab.textContent = 'Notes';
  bodyHost.appendChild(notesLab);
  const notes = document.createElement('textarea');
  notes.className = 'ed-notes';
  notes.rows = 3;
  notes.placeholder = 'Notes (autosaved)';
  bodyHost.appendChild(notes);

  const tagsLab = document.createElement('label');
  tagsLab.className = 'ed-notes-label';
  tagsLab.textContent = 'Tags';
  bodyHost.appendChild(tagsLab);

  const tagWrap = document.createElement('div');
  tagWrap.className = 'ed-tags';
  const chips = document.createElement('div');
  chips.className = 'ed-tag-chips';
  const tagInput = document.createElement('input');
  tagInput.className = 'ed-tag-input';
  tagInput.placeholder = 'Add a tag';
  tagInput.setAttribute('list', listId);
  const tagList = document.createElement('datalist');
  tagList.id = listId;
  tagWrap.appendChild(chips);
  tagWrap.appendChild(tagInput);
  tagWrap.appendChild(tagList);
  bodyHost.appendChild(tagWrap);

  function setError(msg: string): void {
    err.textContent = msg;
  }

  async function refresh(): Promise<void> {
    const next = await window.sakuga.getLibraryEntry(
      entryRef.sourceId,
      entryRef.animeId
    );
    if (!next) return;
    entryRef = next;
    allTags = await window.sakuga.listTags();
    syncDom();
    onUpdated(next);
  }

  function syncDom(): void {
    if (sumText !== null) sumText.textContent = buildSummary(entryRef);
    scoreSel.value = entryRef.score === null ? '' : String(entryRef.score);
    star.innerHTML = entryRef.favorite ? STAR_FILLED : STAR_EMPTY;
    star.classList.toggle('fav-on', entryRef.favorite);
    star.title = entryRef.favorite ? 'Unfavorite' : 'Favorite';
    if (document.activeElement !== notes) notes.value = entryRef.notes;
    startInput.value = epochToDateInput(entryRef.startedAt);
    finishInput.value = epochToDateInput(entryRef.finishedAt);

    chips.innerHTML = '';
    for (const t of entryRef.tags) {
      const chip = document.createElement('span');
      chip.className = 'ed-tag-chip';
      chip.textContent = t;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'ed-tag-x';
      x.textContent = '×';
      x.title = `Remove ${t}`;
      x.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void window.sakuga
          .removeLibraryTag(entryRef.sourceId, entryRef.animeId, t)
          .then(() => refresh())
          .catch((e: Error) => setError(e.message));
      });
      chip.appendChild(x);
      chips.appendChild(chip);
    }

    tagList.innerHTML = '';
    const attached = new Set(entryRef.tags.map((t) => t.toLowerCase()));
    for (const t of allTags) {
      if (attached.has(t.toLowerCase())) continue;
      tagList.appendChild(
        Object.assign(document.createElement('option'), { value: t })
      );
    }
  }

  async function update(patch: LibraryFieldsPatch): Promise<void> {
    try {
      await window.sakuga.updateLibraryFields(
        entryRef.sourceId,
        entryRef.animeId,
        patch
      );
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  scoreSel.addEventListener('change', () => {
    const v = scoreSel.value;
    void update({ score: v === '' ? null : Number(v) });
  });

  star.addEventListener('click', () => {
    void update({ favorite: !entryRef.favorite });
  });

  startInput.addEventListener('change', () => {
    const v = dateInputToEpoch(startInput.value);
    if (v === entryRef.startedAt) return;
    void update({ startedAt: v });
  });
  finishInput.addEventListener('change', () => {
    const v = dateInputToEpoch(finishInput.value);
    if (v === entryRef.finishedAt) return;
    void update({ finishedAt: v });
  });

  let notesTimer: number | null = null;
  notes.addEventListener('input', () => {
    if (notesTimer !== null) window.clearTimeout(notesTimer);
    notesTimer = window.setTimeout(() => {
      notesTimer = null;
      const v = notes.value;
      if (v === entryRef.notes) return;
      void update({ notes: v });
    }, 600);
  });

  async function addCurrentTag(): Promise<void> {
    const name = tagInput.value.trim();
    if (name === '') return;
    try {
      await window.sakuga.addLibraryTag(entryRef.sourceId, entryRef.animeId, name);
      tagInput.value = '';
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  tagInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ',') {
      ev.preventDefault();
      void addCurrentTag();
    }
  });
  tagInput.addEventListener('change', () => {
    void addCurrentTag();
  });

  syncDom();
  // Keep the datalist in sync even before the first user change.
  void window.sakuga
    .listTags()
    .then((t) => {
      allTags = t;
      syncDom();
    })
    .catch(() => {});

  return root;
}
