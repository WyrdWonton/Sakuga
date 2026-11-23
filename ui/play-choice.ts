/**
 * "Watch the download or stream?".
 *
 * Library's play button, Continue watching and the tray's Continue go
 * through here. When the episode (or chapter) they would open is
 * downloaded, the setting decides: ask (default), always the download, or
 * always the source. Without an internet connection the download plays.
 */
import { openSheet, isPhone } from './mobile-ui';
import { playHashFor } from './views/downloads';
import { sourceName } from './sources';

export interface PlayTarget {
  media: 'anime' | 'manga';
  anilistId: number | null;
  /** the episode / chapter number the hash would open */
  number: number | null;
  /** the source row the hash plays from */
  sourceId: string;
}

/** Where to go: the hash as given, or the downloaded copy of the same episode. */
export async function choosePlayHash(hash: string, t: PlayTarget): Promise<string | null> {
  if (!t.anilistId || t.number === null || !Number.isFinite(t.number) || t.sourceId === 'local') return hash;
  let local = '';
  try {
    const got = await window.sakuga.downloadsFor(t.media, t.anilistId);
    const hit = got.find((g) => g.number === t.number);
    if (hit) local = playHashFor(t.media, hit.key, t.number);
  } catch {
    return hash;
  }
  if (!local) return hash;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return local;
  let pref: string = 'ask';
  try {
    pref = (await window.sakuga.getSettings()).downloadPlayChoice ?? 'ask';
  } catch {
    pref = 'ask';
  }
  if (pref === 'download') return local;
  if (pref === 'stream') return hash;
  return new Promise<string | null>((resolve) => {
    let decided = false;
    const box = document.createElement('div');
    box.className = 'dl-menu';
    const p = document.createElement('p');
    p.className = 'sheet-text';
    p.textContent = `${t.media === 'manga' ? 'Chapter' : 'Episode'} ${t.number} is downloaded on this computer.`;
    const lab = document.createElement('label');
    lab.className = 'dl-menu-choice';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    lab.append(cb, document.createTextNode(' Remember my choice'));
    box.append(p, lab);
    const pick = (which: 'download' | 'stream'): void => {
      decided = true;
      if (cb.checked) void window.sakuga.downloadsSettings({ playChoice: which }).catch(() => {});
      resolve(which === 'download' ? local : hash);
    };
    const sheet = openSheet({
      title: t.media === 'manga' ? 'Read the download?' : 'Watch the download?',
      content: box,
      actions: [
        { label: t.media === 'manga' ? 'Read the download' : 'Watch the download', primary: true, onClick: () => pick('download') },
        { label: `${t.media === 'manga' ? 'Read' : 'Stream'} from ${sourceName(t.sourceId)}`, onClick: () => pick('stream') }
      ],
      // The sheet closes itself BEFORE it runs the button's action, so "closed
      // without a choice" is decided a moment later (it dropped the choice).
      onClose: () => {
        setTimeout(() => {
          if (!decided) resolve(null);
        }, 0);
      }
    });
    if (!isPhone()) sheet.root.querySelector('.sheet')?.classList.add('dl-sheet');
  });
}

/** Navigate to `hash`, or to the download of the same episode (see above). */
export function goPlay(hash: string, t: PlayTarget): void {
  void choosePlayHash(hash, t).then((h) => {
    if (h) location.hash = h;
  });
}
