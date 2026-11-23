/**
 * "Keep on this phone": per title, the next N unwatched episodes are kept
 * on the phone and watched copies are removed after a set time. Rules live
 * in the phone's own storage and run while the phone app is open: on start,
 * when the computer's downloads change, and every 10 minutes.
 *
 * An episode the computer has is copied to the phone; one it does not have
 * is queued on the computer and copied when it is ready (the "Download to
 * this phone" path). The computer's files are never removed from here.
 */
import { kvGet, kvSet, offlineCapable, allItems } from './store';
import { saveToPhone, removeFromPhone } from './saver';
import { addPendingPhone } from './pending';
import { episodesOfSource } from '../download-sources';
import { planPhoneKeep, phoneRuleKey, type PhoneRule } from '../../shared/auto-downloads';
import type { DownloadsSnapshot, SnapshotTitle } from '../views/downloads-types';

const RULES = 'phoneRules';
const SEEN = 'phoneWatchedSince';
const LIST_TTL = 30 * 60 * 1000;
const lists = new Map<string, { at: number; list: Array<{ number: number; episodeId: string }> | null }>();

export async function phoneRules(): Promise<PhoneRule[]> {
  return (await kvGet<PhoneRule[]>(RULES)) ?? [];
}

export async function phoneRuleFor(r: { media: 'anime' | 'manga'; anilistId: number | null; sourceId: string; animeId: string }): Promise<PhoneRule | null> {
  const k = phoneRuleKey(r);
  return (await phoneRules()).find((x) => phoneRuleKey(x) === k) ?? null;
}

/** Store (or remove, when it does nothing) a rule, then run it. */
export async function setPhoneRule(r: PhoneRule): Promise<void> {
  const k = phoneRuleKey(r);
  const rest = (await phoneRules()).filter((x) => phoneRuleKey(x) !== k);
  if (r.keepAhead > 0 || r.removeAfterDays !== null) rest.push(r);
  await kvSet(RULES, rest);
  lists.delete(k);
  void runPhoneRules();
}

function sameTitle(t: SnapshotTitle, r: PhoneRule): boolean {
  if (t.media !== r.media) return false;
  return r.anilistId ? t.anilistId === r.anilistId : t.items.some((i) => i.origin?.sourceId === r.sourceId && i.origin.animeId === r.animeId);
}

let running = false;

export async function runPhoneRules(): Promise<void> {
  if (running || !offlineCapable()) return;
  const rules = await phoneRules();
  if (!rules.length) return;
  running = true;
  try {
    const seen = (await kvGet<Record<string, number>>(SEEN)) ?? {};
    const phoneItems = await allItems();
    const snaps: Partial<Record<'anime' | 'manga', DownloadsSnapshot>> = {};
    const now = Date.now();
    for (const r of rules) {
      let snap: DownloadsSnapshot;
      try {
        snap = snaps[r.media] ??= (await window.sakuga.downloadsList(r.media)) as DownloadsSnapshot;
      } catch {
        return; // the computer cannot be reached: try again later
      }
      const titles = snap.titles.filter((t) => sameTitle(t, r));
      const computer = new Map<number, { t: SnapshotTitle; it: SnapshotTitle['items'][number] }>();
      const watched = new Set<number>();
      const ids = new Set<string>();
      for (const t of titles) {
        for (const it of t.items) {
          ids.add(it.id);
          if (it.watched) watched.add(it.number);
          if (it.present && !computer.has(it.number)) computer.set(it.number, { t, it });
        }
      }
      // the phone's copies of this title: by the computer's item ids, and by
      // title, so a copy the computer has since deleted is still this title's
      const keys = new Set(titles.map((t) => t.key));
      if (r.anilistId) keys.add(`a${r.anilistId}`);
      const mine = phoneItems.filter((i) => i.media === r.media && (ids.has(i.id) || keys.has(i.titleKey)));
      const watchedSince = new Map<number, number>();
      for (const i of mine) {
        // watched: the computer says so, or the phone saw it watched before
        // (a copy the computer no longer lists has no mark there)
        if (watched.has(i.number)) seen[i.id] ??= now;
        if (seen[i.id] === undefined) continue;
        watched.add(i.number);
        watchedSince.set(i.number, seen[i.id]);
      }
      let listed: number[] | null = null;
      const k = phoneRuleKey(r);
      if (r.keepAhead > 0 && r.sourceId) {
        const c = lists.get(k);
        if (!c || now - c.at >= LIST_TTL) {
          let list: Array<{ number: number; episodeId: string }> | null = null;
          try {
            list = await episodesOfSource(r.media, { sourceId: r.sourceId, animeId: r.animeId });
          } catch {
            list = null;
          }
          lists.set(k, { at: now, list });
        }
        listed = lists.get(k)?.list?.map((e) => e.number) ?? null;
      }
      const plan = planPhoneKeep({
        keepAhead: r.keepAhead,
        removeAfterDays: r.removeAfterDays,
        computer: [...computer.keys()],
        phone: mine.map((i) => i.number),
        watched,
        watchedSince,
        listed,
        now
      });
      for (const n of plan.save) {
        const c = computer.get(n);
        if (c) await saveToPhone(c.t, c.it);
      }
      if (plan.queue.length) {
        const list = lists.get(k)?.list ?? [];
        const items = plan.queue.map((n) => list.find((e) => e.number === n)).filter((e): e is { number: number; episodeId: string } => !!e);
        if (items.length) {
          try {
            await window.sakuga.downloadsAdd({
              media: r.media,
              sourceId: r.sourceId,
              animeId: r.animeId,
              title: r.title,
              anilistId: r.anilistId,
              cover: r.cover,
              items: items.map((i) => ({ episodeId: i.episodeId, number: i.number })),
              audio: null,
              quality: 'highest',
              folder: null
            });
            await addPendingPhone(items.map((i) => ({ media: r.media, anilistId: r.anilistId, sourceId: r.sourceId, animeId: r.animeId, number: i.number })));
          } catch {
            /* no folder on the computer, or the source is off: shown on the computer */
          }
        }
      }
      if (plan.remove.length) {
        const gone = mine.filter((i) => plan.remove.includes(i.number)).map((i) => i.id);
        await removeFromPhone(gone);
        for (const id of gone) delete seen[id];
      }
    }
    await kvSet(SEEN, seen);
  } finally {
    running = false;
  }
}

/** Run the rules while the app is open. */
export function watchPhoneRules(): void {
  if (!offlineCapable()) return;
  let t: ReturnType<typeof setTimeout> | null = null;
  const soon = (): void => {
    if (t) return;
    t = setTimeout(() => {
      t = null;
      void runPhoneRules();
    }, 2500);
  };
  try {
    window.sakuga.onDownloadsChanged(soon);
  } catch {
    /* no event stream yet */
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') soon();
  });
  setInterval(() => void runPhoneRules(), 10 * 60 * 1000);
  soon();
}
