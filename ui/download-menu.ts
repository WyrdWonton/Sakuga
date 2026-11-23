/**
 * The download menu: this episode / the next 3 / ones you pick / all of them,
 * from a source you choose, with audio, quality and folder. Used by the title
 * page, the source page, the player and the Downloads page.
 */
import { openSheet, isPhone } from './mobile-ui';
import { flashMessage } from './toast';
import { nextEpisodes, type DownloadAudio, type QualityPref } from '../shared/downloads';
import { offlineCapable } from './offline/store';
import { addPendingPhone } from './offline/pending';

export interface MenuSource {
  sourceId: string;
  sourceName: string;
  animeId: string;
}

export interface DownloadMenuOptions {
  media: 'anime' | 'manga';
  title: string;
  anilistId: number | null;
  cover: string;
  /** the episode / chapter picked on the page (null = none) */
  picked: number | null;
  /** the furthest number finished (for "next 3") */
  lastWatched: number;
  /** where it can come from; the first is chosen to start with */
  sources: MenuSource[];
  /** a source's own list, as the title's numbers -> its episode ids */
  episodesOf: (s: MenuSource) => Promise<Array<{ number: number; episodeId: string }>>;
  /** source offers sub/dub (shows the audio choice) */
  hasAudio?: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const isRemote = (): boolean => (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;

export async function openDownloadMenu(o: DownloadMenuOptions): Promise<void> {
  const word = o.media === 'manga' ? 'chapter' : 'episode';
  const Word = o.media === 'manga' ? 'Chapter' : 'Episode';
  const sources = o.sources.filter((s) => s.sourceId !== 'local' && s.sourceId !== 'anilist');
  if (!sources.length) {
    flashMessage('No source to download from.');
    return;
  }
  let snap: Awaited<ReturnType<typeof window.sakuga.downloadsList>>;
  try {
    snap = await window.sakuga.downloadsList(o.media);
  } catch (e) {
    flashMessage(e instanceof Error ? e.message : String(e));
    return;
  }
  const s = snap.settings;
  const box = el('div', 'dl-menu');

  if (!s.folders.length) {
    box.appendChild(el('p', 'sheet-text', isRemote() ? 'Choose a download folder on the computer first (Downloads page, Folders).' : 'Downloads need a folder. Choose where they should be saved.'));
    const sheet = openSheet({
      title: 'Download',
      content: box,
      actions: isRemote()
        ? [{ label: 'OK', primary: true, onClick: () => {} }]
        : [
            {
              label: 'Choose a folder',
              primary: true,
              onClick: () => {
                void window.sakuga.downloadsPickFolder().then((p) => {
                  if (p) void openDownloadMenu(o);
                });
              }
            },
            { label: 'Cancel', onClick: () => {} }
          ]
    });
    if (!isPhone()) sheet.root.querySelector('.sheet')?.classList.add('dl-sheet');
    return;
  }

  box.appendChild(el('p', 'sheet-text', o.title));
  const opts = el('div', 'dl-menu-opts');
  const mkSel = <T extends string>(label: string, value: T, items: Array<[T, string]>, into: HTMLElement = opts): HTMLSelectElement => {
    const wrapL = el('label', 'dl-setting');
    wrapL.appendChild(el('span', 'dl-setting-label', label));
    const sel = el('select', 'setting-select');
    for (const [v, t] of items) {
      const op = el('option', undefined, t);
      op.value = v;
      sel.appendChild(op);
    }
    sel.value = value;
    wrapL.appendChild(sel);
    into.appendChild(wrapL);
    return sel;
  };

  // ---- source ----
  let source = sources[0];
  const srcRow = el('div', 'dl-menu-opts');
  if (sources.length > 1) {
    const sel = mkSel(
      'Source',
      String(0),
      sources.map((x, i) => [String(i), x.sourceName] as [string, string]),
      srcRow
    );
    sel.addEventListener('change', () => {
      source = sources[Number(sel.value)] ?? sources[0];
      list = null;
      if (which === 'pick') void paintPicker();
    });
  } else {
    srcRow.appendChild(el('p', 'xp-hint', `From ${source.sourceName}.`));
  }
  box.appendChild(srcRow);

  // ---- which ----
  let list: Array<{ number: number; episodeId: string }> | null = null;
  const listFor = async (): Promise<Array<{ number: number; episodeId: string }>> => {
    if (!list) list = await o.episodesOf(source);
    return list;
  };
  type Which = 'picked' | 'next' | 'pick' | 'all';
  let which: Which = o.picked !== null ? 'picked' : 'next';
  const chosen = new Set<number>();
  const picker = el('div', 'dl-menu-pick');
  picker.hidden = true;
  async function paintPicker(): Promise<void> {
    picker.hidden = false;
    picker.replaceChildren(el('p', 'xp-hint', `Loading the ${word}s…`));
    let all: Array<{ number: number; episodeId: string }>;
    try {
      all = await listFor();
    } catch (e) {
      picker.replaceChildren(el('p', 'error-text small', `Could not list the ${word}s: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    const grid = el('div', 'dl-menu-grid');
    for (const ep of all) {
      const b = el('button', 'ep-cell dl-pick-cell' + (chosen.has(ep.number) ? ' selected' : ''), String(ep.number));
      b.type = 'button';
      b.setAttribute('aria-pressed', chosen.has(ep.number) ? 'true' : 'false');
      b.addEventListener('click', () => {
        if (chosen.has(ep.number)) chosen.delete(ep.number);
        else chosen.add(ep.number);
        b.classList.toggle('selected', chosen.has(ep.number));
        b.setAttribute('aria-pressed', chosen.has(ep.number) ? 'true' : 'false');
      });
      grid.appendChild(b);
    }
    picker.replaceChildren(grid);
    if (!all.length) picker.replaceChildren(el('p', 'xp-hint', `This source lists no ${word}s.`));
  }
  const choices = el('div', 'dl-menu-choices');
  const radio = (v: Which, label: string, disabled = false): HTMLElement => {
    const lab = el('label', 'dl-menu-choice' + (disabled ? ' disabled' : ''));
    const r = el('input');
    r.type = 'radio';
    r.name = 'dl-which';
    r.value = v;
    r.checked = which === v;
    r.disabled = disabled;
    r.addEventListener('change', () => {
      which = v;
      if (v === 'pick') void paintPicker();
      else picker.hidden = true;
    });
    lab.append(r, el('span', undefined, label));
    return lab;
  };
  choices.append(
    radio('picked', o.picked !== null ? `${Word} ${o.picked}` : `The picked ${word} (pick one first)`, o.picked === null),
    radio('next', `The next 3 ${word}s${o.lastWatched > 0 ? ` after ${o.lastWatched}` : ''}`),
    radio('pick', `${Word}s I choose`),
    radio('all', `Every ${word} this source has`)
  );
  box.append(choices, picker);

  const audioSel =
    o.media === 'anime' && o.hasAudio !== false
      ? mkSel<'none' | 'sub' | 'dub'>('Audio', (s.audio ?? 'none') as 'none' | 'sub' | 'dub', [['none', 'Whatever the server has'], ['sub', 'Sub'], ['dub', 'Dub']])
      : null;
  const qualSel = o.media === 'anime' ? mkSel<QualityPref>('Quality', s.quality, [['highest', 'Highest available'], ['1080p', '1080p or lower'], ['720p', '720p or lower'], ['480p', '480p or lower']]) : null;
  const folderSel = s.folders.length > 1 ? mkSel<string>('Folder', s.defaultFolder ?? s.folders[0], s.folders.map((f) => [f, f])) : null;
  box.appendChild(opts);

  const go = (toPhone: boolean): void => {
    void (async () => {
      let all: Array<{ number: number; episodeId: string }>;
      try {
        all = await listFor();
      } catch (e) {
        flashMessage(`Could not list the ${word}s: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      const have = new Set<number>();
      try {
        const got = o.anilistId ? await window.sakuga.downloadsFor(o.media, o.anilistId) : [];
        for (const g of got) have.add(g.number);
      } catch {
        /* nothing known */
      }
      let items: Array<{ number: number; episodeId: string }>;
      if (which === 'picked') items = all.filter((e) => e.number === o.picked).slice(0, 1);
      else if (which === 'next') items = nextEpisodes(all, o.lastWatched, 3, have);
      else if (which === 'pick') items = all.filter((e) => chosen.has(e.number));
      else items = all;
      if (!items.length) {
        flashMessage(
          which === 'picked'
            ? `${source.sourceName} does not have ${word} ${o.picked}.`
            : which === 'pick'
              ? `Choose the ${word}s first.`
              : `Nothing new to download from ${source.sourceName}.`
        );
        return;
      }
      try {
        const r = await window.sakuga.downloadsAdd({
          media: o.media,
          sourceId: source.sourceId,
          animeId: source.animeId,
          title: o.title,
          anilistId: o.anilistId,
          cover: o.cover,
          items: items.map((i) => ({ episodeId: i.episodeId, number: i.number })),
          audio: audioSel ? (audioSel.value === 'none' ? null : (audioSel.value as DownloadAudio)) : null,
          quality: (qualSel?.value as QualityPref) ?? 'highest',
          folder: folderSel?.value ?? null
        });
        if (toPhone) {
          // copied to this phone when each one is downloaded on the computer
          // (already-downloaded ones right away)
          await addPendingPhone(items.map((i) => ({ media: o.media, anilistId: o.anilistId, sourceId: source.sourceId, animeId: source.animeId, number: i.number })));
        }
        flashMessage(
          r.added > 0 || toPhone
            ? `${r.added} ${word}${r.added === 1 ? '' : 's'} added to Downloads${r.skipped ? ` (${r.skipped} already there)` : ''}${toPhone ? '; each one is copied to this phone when it is ready (keep Sakuga open)' : ''}.`
            : `Already downloaded or downloading.`
        );
      } catch (e) {
        flashMessage(e instanceof Error ? e.message : String(e));
      }
    })();
  };

  const actions = [{ label: 'Download', primary: true, onClick: () => go(false) }];
  if (isRemote() && offlineCapable()) actions.push({ label: 'Download to this phone', primary: false, onClick: () => go(true) });
  actions.push({ label: 'Cancel', primary: false, onClick: () => {} });
  const sheet = openSheet({ title: 'Download', content: box, actions });
  sheet.root.querySelector('.sheet-actions')?.classList.add('dl-menu-actions');
  if (!isPhone()) sheet.root.querySelector('.sheet')?.classList.add('dl-sheet');
}
