/**
 * Phone sync: when the computer answers, send what was recorded
 * offline (once), then refresh the phone's copy of the library, settings and
 * progress of the saved titles, so the next offline stretch starts current.
 */
import { allTitles, kvSet, outboxAll, outboxRemove } from './store';

let running: Promise<void> | null = null;

export function syncNow(): Promise<void> {
  if (running) return running;
  running = (async () => {
    try {
      await flushOutbox();
      await refreshSnapshot();
    } catch {
      /* the next reconnect tries again */
    } finally {
      running = null;
    }
  })();
  return running;
}

async function flushOutbox(): Promise<void> {
  const events = await outboxAll();
  if (!events.length) return;
  const r = await window.sakuga.offlineSync(events.map((e) => ({ channel: e.channel, args: e.args, at: e.at })));
  // applied or not (a newer record on the computer), they are dealt with
  await outboxRemove(events.map((e) => e.seq!).filter((s) => typeof s === 'number'));
  if (r.applied > 0) {
    try {
      const { flashMessage } = await import('../toast');
      flashMessage(`Synced ${r.applied} offline update${r.applied === 1 ? '' : 's'} with your computer.`);
    } catch {
      /* no toast */
    }
  }
}

async function refreshSnapshot(): Promise<void> {
  const s = window.sakuga;
  const [settings, info, anime, manga, shelves] = await Promise.all([
    s.getSettings().catch(() => null),
    s.appInfo().catch(() => null),
    s.listLibrary(null, 'anime').catch(() => null),
    s.listLibrary(null, 'manga').catch(() => null),
    s.listBookshelves().catch(() => null)
  ]);
  if (settings) await kvSet('snap:settings', settings);
  if (info) await kvSet('snap:appInfo', info);
  if (anime) await kvSet('snap:library:anime', anime);
  if (manga) await kvSet('snap:library:manga', manga);
  if (shelves) await kvSet('snap:shelves', shelves);
  for (const m of ['anime', 'manga'] as const) {
    const d = await s.downloadsList(m).catch(() => null);
    if (d) await kvSet(`snap:downloads:${m}`, d);
  }
  // progress of what is saved on the phone (the player / reader read these offline)
  const lib = [...((anime as Array<{ id: number; anilistId: number | null; media?: string }>) ?? []), ...((manga as Array<{ id: number; anilistId: number | null; media?: string }>) ?? [])];
  for (const t of await allTitles()) {
    if (t.media === 'anime') {
      const prog = await s.getProgress('local', t.titleKey).catch(() => null);
      if (prog) await kvSet(`prog:local:${t.titleKey}`, prog);
    }
    const entry = lib.find((e) => t.anilistId && Number(e.anilistId) === t.anilistId);
    if (entry && t.media === 'anime') {
      const rows = await s.titleProgressGet(entry.id).catch(() => null);
      if (rows) await kvSet(`snap:title:${entry.id}`, rows);
    }
  }
}
