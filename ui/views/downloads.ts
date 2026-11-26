/**
 * Downloads page.
 *
 * Laid out like Export: the Anime | Manga switch, then cards — the queue, what
 * is downloaded (per title, its episodes or chapters), storage per folder,
 * the folders, and the download settings. Phones (connected to the computer)
 * see the computer's downloads and can queue, manage and delete; picking a
 * folder needs the computer. The phone's own saved copies (offline) are added
 * by ui/offline/ when the page runs on an installed phone app.
 */
import { getMode, modeSwitch } from '../media-mode';
import { attachCover } from '../cover';
import { formatBytes, type DownloadJobInfo } from '../../shared/downloads';
import type { DownloadsSnapshot, SnapshotTitle } from './downloads-types';
import { readerHashOf } from './browse';
import { openDownloadMenu, type MenuSource } from '../download-menu';
import { episodesOfSource, sourcesOfTitle } from '../download-sources';
import { sourceName } from '../sources';
import { openSheet, isPhone } from '../mobile-ui';
import { phoneDownloadsCard, phoneSaveButton, phoneSaveTitleButton, phoneStateKey } from '../offline/phone-downloads';
import { onSaverChange } from '../offline/saver';
import { openRuleSheet } from '../auto-rule';
import { ruleSummary } from '../../shared/auto-downloads';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(label: string, cls = 'btn-ghost', onClick?: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

const STATE_WORD: Record<string, string> = {
  queued: 'Waiting',
  downloading: 'Downloading',
  paused: 'Paused',
  failed: 'Failed',
  done: 'Done',
  cancelled: 'Cancelled'
};

export function playHashFor(media: 'anime' | 'manga', key: string, n: number): string {
  if (media === 'manga') return readerHashOf('local', key, `${key}:${n}`, 0);
  return `#/play/local/${encodeURIComponent(key)}/${encodeURIComponent(`${key}:${n}`)}`;
}

export function downloadsView(root: HTMLElement): HTMLElement {
  const wrap = el('div', 'downloads-page');
  root.appendChild(wrap);
  const media = getMode();
  const manga = media === 'manga';
  const isRemote = (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;
  const noun = manga ? 'chapter' : 'episode';

  const head = el('div', 'lib-head');
  head.append(el('h1', 'lib-title', 'Downloads'), modeSwitch());
  wrap.appendChild(head);
  wrap.appendChild(
    el(
      'p',
      'xp-lede',
      manga
        ? 'Chapters saved on this computer, for reading without a connection.'
        : 'Episodes saved on this computer, for watching without a connection. Download from a title page or the player.'
    )
  );
  const status = el('p', 'xp-status dl-status');
  status.setAttribute('role', 'status');
  wrap.appendChild(status);

  const grid = el('div', 'xp-grid dl-grid');
  wrap.appendChild(grid);

  // The phone's own copies (installed phone app only; null elsewhere).
  const phoneCard = phoneDownloadsCard(media);
  if (phoneCard) grid.appendChild(phoneCard.el);

  const queueCard = el('section', 'xp-card dl-queue');
  const listCard = el('section', 'xp-card dl-list');
  const autoCard = el('section', 'xp-card dl-auto-card');
  const storageCard = el('section', 'xp-card dl-storage');
  const foldersCard = el('section', 'xp-card dl-folders');
  const settingsCard = el('section', 'xp-card dl-settings');
  grid.append(queueCard, listCard, autoCard, storageCard, foldersCard, settingsCard);

  let snap: DownloadsSnapshot | null = null;
  let queueShape = '';
  const open = new Set<string>();
  let destroyed = false;

  function cardHead(card: HTMLElement, title: string, sub: string, actions?: HTMLElement[]): void {
    const h = el('header', 'xp-card-head dl-card-head');
    const words = el('div', 'dl-head-words');
    words.append(el('h2', 'xp-card-title', title), el('p', 'xp-sub', sub));
    h.appendChild(words);
    if (actions && actions.length) {
      const a = el('div', 'xp-actions');
      a.append(...actions);
      h.appendChild(a);
    }
    card.appendChild(h);
  }

  function act(p: Promise<unknown>, ok?: string): void {
    p.then(() => {
      if (ok) status.textContent = ok;
      void load();
    }).catch((e: Error) => {
      status.textContent = e.message;
    });
  }

  function progressText(j: DownloadJobInfo): string {
    if (j.state === 'done') return formatBytes(j.bytesTotal);
    if (j.bytesTotal <= 0) return j.state === 'downloading' ? 'Starting…' : '';
    if (j.unit === 'parts') return `Part ${j.bytesDone} of ${j.bytesTotal}`;
    const sp = j.speed > 0 ? ` · ${formatBytes(j.speed)}/s` : '';
    return `${formatBytes(j.bytesDone)} of ${formatBytes(j.bytesTotal)}${sp}`;
  }

  function jobMeta(j: DownloadJobInfo): string {
    return [STATE_WORD[j.state] ?? j.state, progressText(j), j.audio ? j.audio : ''].filter(Boolean).join(' · ');
  }
  function jobFill(j: DownloadJobInfo): string {
    return j.bytesTotal > 0 ? `${Math.min(100, (100 * j.bytesDone) / j.bytesTotal).toFixed(1)}%` : '0%';
  }

  function paintQueue(): void {
    // progress only (the same jobs in the same states): update the numbers in
    // place; rebuilding the card twice a second lost hovers and clicks
    const jobsNow = snap?.jobs ?? [];
    const shape = JSON.stringify(jobsNow.map((j) => [j.id, j.state, j.error, j.anilistId]));
    if (shape === queueShape) {
      for (const j of jobsNow) {
        const row = queueCard.querySelector<HTMLElement>(`.dl-job[data-job="${j.id}"]`);
        if (!row) continue;
        const meta = row.querySelector('.dl-job-meta');
        if (meta) meta.textContent = jobMeta(j);
        const fill = row.querySelector<HTMLElement>('.xp-progress-fill');
        if (fill) fill.style.width = jobFill(j);
      }
      return;
    }
    queueShape = shape;
    queueCard.innerHTML = '';
    const jobs = snap?.jobs ?? [];
    const active = jobs.some((j) => j.state === 'queued' || j.state === 'downloading');
    const paused = jobs.some((j) => j.state === 'paused');
    const finished = jobs.some((j) => j.state === 'done' || j.state === 'cancelled');
    const actions: HTMLElement[] = [];
    if (active) actions.push(btn('Pause all', 'btn-ghost', () => act(window.sakuga.downloadsAll('pause'))));
    if (paused) actions.push(btn('Resume all', 'btn-ghost', () => act(window.sakuga.downloadsAll('resume'))));
    if (finished) actions.push(btn('Clear finished', 'btn-ghost', () => act(window.sakuga.downloadsAll('clear'))));
    cardHead(queueCard, 'Queue', jobs.length ? `${jobs.filter((j) => j.state !== 'done' && j.state !== 'cancelled').length} to go` : 'Nothing is downloading.', actions);
    if (!jobs.length) {
      queueCard.appendChild(el('p', 'xp-empty', `Use Download on a title page (or in the player) to save ${noun}s here.`));
      return;
    }
    const rows = el('div', 'xp-rows');
    for (const j of jobs.slice().reverse()) {
      const row = el('div', `xp-row dl-job state-${j.state}`);
      row.dataset.job = String(j.id);
      const top = el('div', 'dl-job-top');
      const words = el('div', 'xp-row-words');
      words.append(
        el('div', 'xp-row-title', `${j.title} — ${manga ? 'Chapter' : 'Episode'} ${j.number}`),
        el('div', 'xp-row-meta dl-job-meta', jobMeta(j))
      );
      if (j.error) words.appendChild(el('div', j.state === 'failed' ? 'error-text small' : 'xp-row-meta', j.error));
      top.appendChild(words);
      const ctl = el('div', 'xp-row-ctl');
      if (j.state === 'downloading' || j.state === 'queued') ctl.appendChild(btn('Pause', 'btn-ghost', () => act(window.sakuga.downloadsJob('pause', j.id))));
      if (j.state === 'paused') ctl.appendChild(btn('Resume', 'btn-ghost', () => act(window.sakuga.downloadsJob('resume', j.id))));
      if (j.state === 'failed') ctl.appendChild(btn('Retry', 'btn-ghost', () => act(window.sakuga.downloadsJob('retry', j.id))));
      if ((j.state === 'failed' || j.state === 'paused' || j.state === 'queued' || j.state === 'downloading') && j.anilistId) {
        ctl.appendChild(btn('Change source', 'btn-ghost', () => void changeSource(j)));
      }
      if (j.state !== 'done' && j.state !== 'cancelled') ctl.appendChild(btn('Cancel', 'btn-ghost', () => act(window.sakuga.downloadsJob('cancel', j.id))));
      top.appendChild(ctl);
      row.appendChild(top);
      if (j.state === 'downloading' || j.state === 'paused' || j.state === 'queued') {
        const bar = el('div', 'xp-progress');
        const fill = el('div', 'xp-progress-fill');
        fill.style.width = jobFill(j);
        bar.appendChild(fill);
        row.appendChild(bar);
      }
      rows.appendChild(row);
    }
    queueCard.appendChild(rows);
  }

  /** download this job from another source that has the title. */
  async function changeSource(j: DownloadJobInfo): Promise<void> {
    status.textContent = 'Finding the sources that have this title…';
    let srcs: MenuSource[];
    try {
      srcs = (await sourcesOfTitle(j.media, j.anilistId!, j.title)).filter((x) => x.sourceId !== j.sourceId);
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    status.textContent = '';
    if (!srcs.length) {
      status.textContent = `No other source has ${j.title}.`;
      return;
    }
    const box = el('div', 'dl-menu');
    box.appendChild(el('p', 'sheet-text', `${j.title} — ${manga ? 'Chapter' : 'Episode'} ${j.number}, now from ${sourceName(j.sourceId)}.`));
    const sheet = openSheet({
      title: 'Change source',
      content: box,
      actions: [
        ...srcs.map((x) => ({
          label: x.sourceName,
          onClick: () => {
            void (async () => {
              try {
                const eps = await episodesOfSource(j.media, x);
                const ep = eps.find((e) => e.number === j.number);
                if (!ep) {
                  status.textContent = `${x.sourceName} does not have ${noun} ${j.number}.`;
                  return;
                }
                await window.sakuga.downloadsSwitch(j.id, { sourceId: x.sourceId, animeId: x.animeId, episodeId: ep.episodeId });
                status.textContent = `${manga ? 'Chapter' : 'Episode'} ${j.number} now downloads from ${x.sourceName}.`;
                void load();
              } catch (e) {
                status.textContent = e instanceof Error ? e.message : String(e);
              }
            })();
          }
        })),
        { label: 'Cancel', onClick: () => {} }
      ]
    });
    if (!isPhone()) sheet.root.querySelector('.sheet')?.classList.add('dl-sheet');
  }

  /** more episodes / chapters of a downloaded title, from any of its sources. */
  async function downloadMore(t: SnapshotTitle): Promise<void> {
    status.textContent = 'Finding the sources that have this title…';
    let srcs: MenuSource[];
    try {
      srcs = await sourcesOfTitle(t.media, t.anilistId!, t.title);
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    status.textContent = srcs.length ? '' : `No source has ${t.title} right now.`;
    if (!srcs.length) return;
    // the source the last download came from first
    const last = t.items.slice().reverse().find((i) => i.origin)?.origin?.sourceId;
    srcs.sort((a, b) => (a.sourceId === last ? -1 : b.sourceId === last ? 1 : 0));
    const watched = t.items.filter((i) => i.watched).reduce((m, i) => Math.max(m, i.number), 0);
    const have = t.items.reduce((m, i) => Math.max(m, i.number), 0);
    void openDownloadMenu({
      media: t.media,
      title: t.title,
      anilistId: t.anilistId,
      cover: '',
      picked: null,
      lastWatched: Math.max(watched, have),
      sources: srcs,
      episodesOf: (x) => episodesOfSource(t.media, x)
    });
  }

  function itemLine(t: SnapshotTitle, it: SnapshotTitle['items'][number]): HTMLElement {
    const row = el('div', 'dl-item' + (it.present ? '' : ' missing'));
    const words = el('div', 'xp-row-words');
    const label = `${manga ? 'Chapter' : 'Episode'} ${it.number}`;
    const meta = [
      [it.audio === 'dub' ? 'Dub' : it.audio === 'sub' ? 'Sub' : '', it.quality].filter(Boolean).join(' '),
      manga ? `${it.pages?.length ?? 0} pages` : '',
      formatBytes(it.bytes),
      it.watched ? (manga ? 'read' : 'watched') : '',
      it.present ? '' : 'file missing',
      it.origin ? `from ${it.origin.sourceId}` : ''
    ].filter(Boolean);
    words.append(el('div', 'xp-row-title', label), el('div', 'xp-row-meta', meta.join(' · ')));
    row.appendChild(words);
    const ctl = el('div', 'xp-row-ctl');
    if (it.present) {
      const go = btn(manga ? 'Read' : 'Play', 'btn-ghost', () => {
        location.hash = playHashFor(t.media, t.key, it.number);
      });
      ctl.appendChild(go);
    }
    const phone = phoneSaveButton(t, it);
    if (phone) ctl.appendChild(phone);
    ctl.appendChild(
      btn('Delete', 'btn-ghost', () => {
        if (!window.confirm(`Delete ${label} of ${t.title} from this computer?`)) return;
        act(window.sakuga.downloadsDelete({ titleId: t.id, keys: [it.key] }), `${label} deleted.`);
      })
    );
    row.appendChild(ctl);
    return row;
  }

  function paintList(): void {
    shown.list = JSON.stringify([snap?.titles, [...open], phoneStateKey()]);
    listCard.innerHTML = '';
    const titles = snap?.titles ?? [];
    const count = titles.reduce((a, t) => a + t.items.length, 0);
    cardHead(listCard, 'Downloaded', titles.length ? `${titles.length} title${titles.length === 1 ? '' : 's'}, ${count} ${noun}${count === 1 ? '' : 's'}` : `No ${noun}s downloaded yet.`);
    if (!titles.length) return;
    const rows = el('div', 'xp-rows');
    for (const t of titles) {
      const row = el('div', 'xp-row dl-title');
      const top = el('div', 'dl-title-top');
      const coverBox = el('div', 'dl-cover cover-frame');
      const img = el('img');
      img.alt = '';
      coverBox.appendChild(img);
      attachCover(img, t.cover);
      const words = el('div', 'xp-row-words');
      const watched = t.items.filter((i) => i.watched).length;
      words.append(
        el('div', 'xp-row-title', t.title),
        el('div', 'xp-row-meta', `${t.items.length} ${noun}${t.items.length === 1 ? '' : 's'} · ${formatBytes(t.bytes)}${watched ? ` · ${watched} ${manga ? 'read' : 'watched'}` : ''}`),
        el('div', 'xp-row-meta dl-folder', t.folder)
      );
      const ctl = el('div', 'xp-row-ctl');
      const toggle = btn(open.has(t.id) ? 'Hide' : `Show ${noun}s`, 'btn-ghost', () => {
        if (open.has(t.id)) open.delete(t.id);
        else open.add(t.id);
        paintList();
      });
      ctl.appendChild(toggle);
      if (t.anilistId) ctl.appendChild(btn(manga ? 'Download more' : 'Download more', 'btn-ghost', () => void downloadMore(t)));
      const phoneAll = phoneSaveTitleButton(t);
      if (phoneAll) ctl.appendChild(phoneAll);
      if (watched > 0) {
        ctl.appendChild(
          btn(manga ? 'Delete read' : 'Delete watched', 'btn-ghost', () => {
            if (!window.confirm(`Delete the ${watched} ${manga ? 'read' : 'watched'} ${noun}${watched === 1 ? '' : 's'} of ${t.title}?`)) return;
            act(window.sakuga.downloadsDelete({ titleId: t.id, watchedOnly: true }), 'Deleted.');
          })
        );
      }
      ctl.appendChild(
        btn('Delete all', 'btn-ghost', () => {
          if (!window.confirm(`Delete every downloaded ${noun} of ${t.title} (${formatBytes(t.bytes)})?`)) return;
          act(window.sakuga.downloadsDelete({ titleId: t.id, all: true }), `${t.title} deleted.`);
        })
      );
      top.append(coverBox, words, ctl);
      row.appendChild(top);
      if (open.has(t.id)) {
        const list = el('div', 'dl-items');
        for (const it of t.items) list.appendChild(itemLine(t, it));
        row.appendChild(list);
      }
      rows.appendChild(row);
    }
    listCard.appendChild(rows);
  }

  function ago(ms: number): string {
    if (!ms) return 'not checked yet';
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'checked just now';
    if (m < 60) return `checked ${m} min ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `checked ${h} h ago` : `checked ${Math.round(h / 24)} days ago`;
  }

  function paintAuto(): void {
    autoCard.innerHTML = '';
    const rules = snap?.rules ?? [];
    const paused = snap?.autoPaused === true;
    const actions: HTMLElement[] = [];
    if (rules.length || paused) {
      actions.push(btn(paused ? 'Resume' : 'Pause', 'btn-ghost dl-auto-pause', () => act(window.sakuga.downloadsAutoPause(!paused), paused ? 'Automatic downloads resumed.' : 'Automatic downloads paused.')));
    }
    cardHead(
      autoCard,
      'Automatic',
      paused ? 'Paused: no new downloads and no clean up until resumed.' : manga ? 'New chapters, the next ones kept downloaded, read ones cleaned up.' : 'New episodes, the next ones kept downloaded, watched ones cleaned up.',
      actions
    );
    if (!rules.length) {
      autoCard.appendChild(el('p', 'xp-empty', `Set this up with Automatic downloads in a title's Download menu.`));
      return;
    }
    const rows = el('div', 'xp-rows');
    for (const r of rules) {
      const row = el('div', 'xp-row dl-rule');
      const words = el('div', 'xp-row-words');
      const meta = `${sourceName(r.sourceId)} · ${ruleSummary(r)} · ${ago(r.checkedAt)}`;
      words.append(el('div', 'xp-row-title', r.title), el('div', 'xp-row-meta', meta));
      if (r.sourceMissing) words.appendChild(el('div', 'xp-row-meta error-text', 'The source is not installed or is turned off.'));
      else if (r.lastError) words.appendChild(el('div', 'xp-row-meta error-text', r.lastError));
      const a = el('div', 'xp-actions');
      a.append(
        btn('Edit', 'btn-ghost', () => openRuleSheet(r, () => void load())),
        btn('Remove', 'btn-ghost', () => act(window.sakuga.downloadsRuleRemove(r.id), 'Rule removed. Downloaded files stay.'))
      );
      row.append(words, a);
      rows.appendChild(row);
    }
    autoCard.appendChild(rows);
  }

  function paintStorage(): void {
    storageCard.innerHTML = '';
    const folders = snap?.folders ?? [];
    cardHead(storageCard, 'Storage', `Downloads use ${formatBytes(snap?.total ?? 0)} in all.`);
    if (!folders.length) {
      storageCard.appendChild(el('p', 'xp-empty', 'Add a download folder below to start.'));
      return;
    }
    const rows = el('div', 'xp-rows');
    for (const f of folders) {
      const row = el('div', 'xp-row dl-store');
      const words = el('div', 'xp-row-words');
      words.append(
        el('div', 'xp-row-title', f.path),
        el(
          'div',
          'xp-row-meta',
          f.connected ? `${formatBytes(f.used)} used by downloads · ${f.free !== null ? `${formatBytes(f.free)} free on this drive` : 'free space unknown'}` : 'Not connected (unplugged drive?) — its downloads come back when it is.'
        )
      );
      row.appendChild(words);
      if (f.connected && f.free !== null) {
        const bar = el('div', 'xp-progress dl-store-bar');
        const fill = el('div', 'xp-progress-fill');
        fill.style.width = `${Math.min(100, (100 * f.used) / Math.max(1, f.used + f.free)).toFixed(2)}%`;
        bar.appendChild(fill);
        row.appendChild(bar);
      }
      rows.appendChild(row);
    }
    storageCard.appendChild(rows);
  }

  function paintFolders(): void {
    foldersCard.innerHTML = '';
    const s = snap?.settings;
    const add = isRemote
      ? []
      : [
          btn('Add folder', 'btn-primary', () => {
            window.sakuga
              .downloadsPickFolder()
              .then((p) => {
                if (p) status.textContent = `Downloads can go to ${p} now.`;
                void load();
              })
              .catch((e: Error) => (status.textContent = e.message));
          })
        ];
    cardHead(foldersCard, 'Folders', 'Where downloads are saved. Sakuga only lists what it downloaded itself.', add);
    const folders = s?.folders ?? [];
    if (!folders.length) {
      foldersCard.appendChild(el('p', 'xp-empty', isRemote ? 'Add a download folder on the computer first.' : 'No folder yet. Add one to start downloading.'));
      return;
    }
    const rows = el('div', 'xp-rows');
    for (const f of folders) {
      const row = el('div', 'xp-row dl-folder-row');
      const words = el('div', 'xp-row-words');
      words.append(el('div', 'xp-row-title', f), el('div', 'xp-row-meta', s?.defaultFolder === f ? 'New downloads go here' : ''));
      const ctl = el('div', 'xp-row-ctl');
      if (s?.defaultFolder !== f) ctl.appendChild(btn('Make default', 'btn-ghost', () => act(window.sakuga.downloadsSetFolders(folders, f))));
      ctl.appendChild(
        btn('Remove', 'btn-ghost', () => {
          if (!window.confirm(`Stop using ${f}? The files stay in the folder; Sakuga just stops listing them.`)) return;
          act(window.sakuga.downloadsSetFolders(folders.filter((x) => x !== f), s?.defaultFolder === f ? null : (s?.defaultFolder ?? null)));
        })
      );
      row.append(words, ctl);
      rows.appendChild(row);
    }
    foldersCard.appendChild(rows);
  }

  function select<T extends string>(label: string, value: T, options: Array<[T, string]>, onChange: (v: T) => void): HTMLElement {
    const row = el('label', 'dl-setting');
    row.appendChild(el('span', 'dl-setting-label', label));
    const sel = el('select', 'setting-select');
    for (const [v, t] of options) {
      const o = el('option', undefined, t);
      o.value = v;
      sel.appendChild(o);
    }
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value as T));
    row.appendChild(sel);
    return row;
  }

  function paintSettings(): void {
    settingsCard.innerHTML = '';
    const s = snap?.settings;
    cardHead(settingsCard, 'Settings', 'How downloads are made and played.');
    if (!s) return;
    const box = el('div', 'dl-settings-box');
    box.append(
      select('Downloads at a time', String(s.concurrency) as '1' | '2' | '3', [['1', '1'], ['2', '2'], ['3', '3']], (v) => act(window.sakuga.downloadsSettings({ concurrency: Number(v) }))),
      select('Quality', s.quality, [['highest', 'Highest available'], ['1080p', '1080p or lower'], ['720p', '720p or lower'], ['480p', '480p or lower']], (v) => act(window.sakuga.downloadsSettings({ quality: v }))),
      select('Audio', (s.audio ?? 'none') as 'none' | 'sub' | 'dub', [['none', 'Whatever the server has'], ['sub', 'Sub'], ['dub', 'Dub']], (v) => act(window.sakuga.downloadsSettings({ audio: v === 'none' ? null : v }))),
      select(
        'When an episode is downloaded',
        s.playChoice,
        [['ask', 'Ask each time'], ['download', 'Play the download'], ['stream', 'Stream from the source']],
        (v) => act(window.sakuga.downloadsSettings({ playChoice: v }))
      )
    );
    settingsCard.appendChild(box);
    settingsCard.appendChild(el('p', 'xp-hint', 'Without an internet connection a downloaded episode always plays the download.'));
  }

  // what each card last showed: a card is rebuilt only when its own content
  // changed. Progress arrives twice a second while downloading, and
  // rebuilding the Downloaded list reloaded every cover each time (flashing).
  const shown: Record<string, string> = {};
  function changed(card: string, data: unknown): boolean {
    const k = JSON.stringify(data);
    if (shown[card] === k) return false;
    shown[card] = k;
    return true;
  }
  function paint(): void {
    paintQueue();
    if (changed('list', [snap?.titles, [...open], phoneStateKey()])) paintList();
    if (changed('auto', [snap?.rules, snap?.autoPaused])) paintAuto();
    if (changed('storage', [snap?.folders, snap?.total])) paintStorage();
    if (changed('folders', [snap?.folders?.map((f) => [f.path, f.connected]), snap?.settings.defaultFolder])) paintFolders();
    if (changed('settings', snap?.settings)) paintSettings();
  }

  let loading: Promise<void> | null = null;
  async function load(): Promise<void> {
    if (loading) return loading;
    loading = (async () => {
      try {
        snap = await window.sakuga.downloadsList(media);
        if (!destroyed) paint();
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  let t: ReturnType<typeof setTimeout> | null = null;
  const off = window.sakuga.onDownloadsChanged(() => {
    if (t) return;
    t = setTimeout(() => {
      t = null;
      void load();
    }, 300);
  });

  // the phone's Save to phone buttons follow what the phone saved
  let phoneKey = '';
  const offSaver = onSaverChange(() => {
    // only when something was added to or finished on the phone, not on
    // every progress step (each repaint moved the page)
    setTimeout(() => {
      const k = phoneStateKey();
      if (destroyed || !snap || k === phoneKey) return;
      phoneKey = k;
      paintList();
    }, 450);
  });
  void load();
  (wrap as HTMLElement & { destroy?: () => void }).destroy = () => {
    destroyed = true;
    off();
    offSaver();
    phoneCard?.destroy();
    if (t) clearTimeout(t);
  };
  return wrap;
}
