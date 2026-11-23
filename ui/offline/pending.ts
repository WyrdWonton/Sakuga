/**
 * "Download to this phone": episodes the phone asked for that are
 * still downloading on the computer. Each is copied to the phone as soon as
 * the computer has it (and when the app is opened again later). Kept in the
 * phone's own storage, so a closed app picks up where it left off.
 */
import { kvGet, kvSet, offlineCapable } from './store';
import { saveToPhone } from './saver';
import type { DownloadsSnapshot } from '../views/downloads-types';

export interface PendingPhone {
  media: 'anime' | 'manga';
  anilistId: number | null;
  sourceId: string;
  animeId: string;
  number: number;
  at?: number;
}

const KEY = 'pendingPhone';

export async function addPendingPhone(items: PendingPhone[]): Promise<void> {
  const cur = (await kvGet<PendingPhone[]>(KEY)) ?? [];
  const key = (p: PendingPhone): string => `${p.media}|${p.anilistId ?? ''}|${p.sourceId}|${p.animeId}|${p.number}`;
  const seen = new Set(cur.map(key));
  for (const it of items) if (!seen.has(key(it))) cur.push({ ...it, at: Date.now() });
  await kvSet(KEY, cur);
  void checkPendingPhone();
}

let running = false;

/** Copy every asked-for episode the computer now has. */
export async function checkPendingPhone(): Promise<void> {
  if (running || !offlineCapable()) return;
  running = true;
  try {
    const pend = (await kvGet<PendingPhone[]>(KEY)) ?? [];
    if (!pend.length) return;
    const left: PendingPhone[] = [];
    const snaps: Partial<Record<'anime' | 'manga', DownloadsSnapshot>> = {};
    for (const p of pend) {
      const snap = (snaps[p.media] ??= (await window.sakuga.downloadsList(p.media)) as DownloadsSnapshot);
      let done = false;
      for (const t of snap.titles) {
        const same = p.anilistId ? t.anilistId === p.anilistId : t.items.some((i) => i.origin?.sourceId === p.sourceId && i.origin.animeId === p.animeId);
        if (!same) continue;
        const it = t.items.find((i) => i.present && i.number === p.number);
        if (it) {
          await saveToPhone(t, it);
          done = true;
          break;
        }
      }
      // gone from the computer's queue without arriving (failed / cancelled):
      // stop waiting once it has been asked for over a day
      const stale = (p.at ?? 0) < Date.now() - 86_400_000;
      if (!done && !stale) left.push(p);
    }
    await kvSet(KEY, left);
  } catch {
    /* the next change tries again */
  } finally {
    running = false;
  }
}

/** Watch the computer's downloads while the app is open. */
export function watchPendingPhone(): void {
  if (!offlineCapable()) return;
  let t: ReturnType<typeof setTimeout> | null = null;
  try {
    window.sakuga.onDownloadsChanged(() => {
      if (t) return;
      t = setTimeout(() => {
        t = null;
        void checkPendingPhone();
      }, 1500);
    });
  } catch {
    /* no event stream yet */
  }
  void checkPendingPhone();
}
