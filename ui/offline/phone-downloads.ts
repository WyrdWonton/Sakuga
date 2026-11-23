/**
 * "On this phone" on the Downloads page: what is saved for offline
 * use, its space, and the Save to phone buttons on the computer's downloads.
 * Only on a paired phone; the saving itself needs the HTTPS address.
 */
import { phoneRules, setPhoneRule } from './keep';
import { formatBytes } from '../../shared/downloads';
import { allItems, allTitles, askPersist, isInstalled, kvGet, offlineCapable, storageInfo, type PhoneItem } from './store';
import { live, onSaverChange, removeFromPhone, saveToPhone, saving } from './saver';
import { isOfflineNow } from './offline-bridge';
import type { SnapshotTitle } from '../views/downloads-types';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function btn(label: string, cls: string, on: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', on);
  return b;
}

const remote = (): boolean => (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;

let savedIds = new Set<string>();
let completeIds = new Set<string>();
async function refreshIds(): Promise<void> {
  const items = await allItems();
  savedIds = new Set(items.map((i) => i.id));
  completeIds = new Set(items.filter((i) => i.complete).map((i) => i.id));
}

/** Changes when an item is added to or finished on the phone (not on progress). */
export function phoneStateKey(): string {
  return `${[...savedIds].sort().join(',')}|${[...completeIds].sort().join(',')}`;
}

/** A Save to phone control for one downloaded item (null when not a phone that can). */
export function phoneSaveButton(t: SnapshotTitle, it: SnapshotTitle['items'][number]): HTMLElement | null {
  if (!remote() || !offlineCapable() || !it.present) return null;
  if (completeIds.has(it.id)) return el('span', 'xp-row-meta dl-on-phone', 'On this phone');
  if (savedIds.has(it.id)) return el('span', 'xp-row-meta dl-on-phone', 'Saving…');
  return btn('Save to phone', 'btn-ghost', () => {
    void saveToPhone(t, it);
  });
}

/** Save every downloaded item of a title to the phone. */
export function phoneSaveTitleButton(t: SnapshotTitle): HTMLElement | null {
  if (!remote() || !offlineCapable()) return null;
  const missing = t.items.filter((i) => i.present && !savedIds.has(i.id));
  if (!missing.length) return null;
  return btn('Save all to phone', 'btn-ghost', () => {
    for (const it of missing) void saveToPhone(t, it);
  });
}

export function phoneDownloadsCard(media: 'anime' | 'manga'): { el: HTMLElement; destroy(): void } | null {
  if (!remote()) return null;
  const card = el('section', 'xp-card dl-phone');
  if (!offlineCapable()) {
    const h = el('header', 'xp-card-head');
    h.append(el('h2', 'xp-card-title', 'On this phone'), el('p', 'xp-sub', 'Watch without your computer.'));
    card.append(
      h,
      el(
        'p',
        'xp-hint',
        'Saving episodes on this phone needs the secure address: open Sakuga at https://<your computer>.<tailnet>.ts.net (Tailscale serve), add it to your Home Screen, and save from there.'
      )
    );
    return { el: card, destroy() {} };
  }
  const noun = media === 'manga' ? 'chapter' : 'episode';
  let destroyed = false;

  async function paint(): Promise<void> {
    await refreshIds();
    if (destroyed) return;
    // built off the page and swapped in at once: emptying the card while the
    // storage numbers were read made everything below it jump (flashing)
    const frag = document.createDocumentFragment();
    try {
      await fill(frag);
    } finally {
      if (!destroyed) card.replaceChildren(frag);
    }
  }

  async function fill(card: DocumentFragment): Promise<void> {
    const info = await storageInfo();
    const titles = (await allTitles()).filter((t) => t.media === media);
    const items = (await allItems()).filter((i) => i.media === media);
    const used = items.reduce((a, i) => a + (i.pages ? 0 : i.bytesDone), 0);
    const h = el('header', 'xp-card-head dl-card-head');
    const words = el('div', 'dl-head-words');
    words.append(
      el('h2', 'xp-card-title', 'On this phone'),
      el('p', 'xp-sub', `${items.length} ${noun}${items.length === 1 ? '' : 's'} saved · ${formatBytes(used)}${info.quota ? ` · ${formatBytes(Math.max(0, info.quota - info.usage))} available` : ''}`)
    );
    h.appendChild(words);
    card.appendChild(h);
    if (!isInstalled()) {
      card.appendChild(el('p', 'xp-hint', 'Add Sakuga to your Home Screen first (iPhone: Share › Add to Home Screen), then save from the Home Screen app: its storage is its own.'));
    }
    if (!info.persisted) {
      const row = el('div', 'xp-actions');
      row.append(
        btn('Keep my downloads', 'btn-ghost', () => {
          void askPersist().then(() => paint());
        })
      );
      card.append(el('p', 'xp-hint', 'The phone may clear website storage when it runs out of space. Ask it to keep Sakuga’s:'), row);
    }
    const kept = (await phoneRules()).filter((r) => r.media === media);
    if (kept.length) {
      const box = el('div', 'xp-rows dl-keep-list');
      for (const r of kept) {
        const row = el('div', 'xp-row dl-rule');
        const w = el('div', 'xp-row-words');
        const parts = [r.keepAhead > 0 ? `Keep next ${r.keepAhead}` : '', r.removeAfterDays === null ? '' : r.removeAfterDays === 0 ? 'remove when watched' : `remove after ${r.removeAfterDays} day${r.removeAfterDays === 1 ? '' : 's'}`].filter(Boolean);
        w.append(el('div', 'xp-row-title', r.title), el('div', 'xp-row-meta', `Kept on this phone: ${parts.join(', ')}`));
        const ctl = el('div', 'xp-row-ctl');
        ctl.appendChild(btn('Stop', 'btn-ghost', () => void setPhoneRule({ ...r, keepAhead: 0, removeAfterDays: null }).then(() => paint())));
        row.append(w, ctl);
        box.appendChild(row);
      }
      card.appendChild(box);
      card.appendChild(el('p', 'xp-hint', `Change these with Keep on this phone in a title's Download menu.`));
    }
    if (saving() > 0) card.appendChild(el('p', 'xp-hint', `Saving ${saving()} file${saving() === 1 ? '' : 's'}… keep Sakuga open (phones pause downloads in the background).`));
    if (isOfflineNow()) card.appendChild(el('p', 'xp-hint', 'Offline: your computer cannot be reached. Saved items play; changes sync when it is back.'));
    if (!titles.length) {
      card.appendChild(el('p', 'xp-empty', isOfflineNow() ? `Nothing saved on this phone.` : `Use Save to phone on a downloaded ${noun} below.`));
      return;
    }
    // watched marks come from the computer's last list
    const snap = (await kvGet<{ titles?: SnapshotTitle[] }>(`snap:downloads:${media}`)) ?? {};
    const watched = new Set<string>();
    for (const t of snap.titles ?? []) for (const i of t.items) if (i.watched) watched.add(i.id);
    const rows = el('div', 'xp-rows');
    for (const t of titles.sort((a, b) => a.title.localeCompare(b.title))) {
      const its = items.filter((i) => i.titleKey === t.titleKey).sort((a, b) => a.number - b.number);
      const row = el('div', 'xp-row dl-title');
      const top = el('div', 'dl-title-top');
      const w = el('div', 'xp-row-words');
      w.append(el('div', 'xp-row-title', t.title), el('div', 'xp-row-meta', `${its.length} ${noun}${its.length === 1 ? '' : 's'}`));
      const ctl = el('div', 'xp-row-ctl');
      const seen = its.filter((i) => watched.has(i.id));
      if (seen.length) ctl.appendChild(btn(media === 'manga' ? 'Delete read' : 'Delete watched', 'btn-ghost', () => void removeFromPhone(seen.map((i) => i.id))));
      ctl.appendChild(
        btn('Delete all', 'btn-ghost', () => {
          if (window.confirm(`Delete ${t.title} from this phone? (It stays on your computer.)`)) void removeFromPhone(its.map((i) => i.id));
        })
      );
      top.append(w, ctl);
      row.appendChild(top);
      const list = el('div', 'dl-items');
      for (const it of its) list.appendChild(itemLine(t.titleKey, it, watched.has(it.id)));
      row.appendChild(list);
      rows.appendChild(row);
    }
    card.appendChild(rows);
  }

  function itemLine(titleKey: string, it: PhoneItem, seen: boolean): HTMLElement {
    const row = el('div', 'dl-item');
    const w = el('div', 'xp-row-words');
    const l = live.get(it.id);
    const prog = it.complete
      ? formatBytes(it.pages ? 0 : it.bytes).replace(/^0 B$/, `${it.pages?.length ?? 0} pages`)
      : l?.error
        ? `stopped: ${l.error}`
        : `saving ${it.pages ? `${it.bytesDone} of ${it.pages.length} pages` : `${formatBytes(it.bytesDone)} of ${formatBytes(it.bytes)}`}`;
    w.append(
      el('div', 'xp-row-title', `${media === 'manga' ? 'Chapter' : 'Episode'} ${it.number}`),
      el('div', 'xp-row-meta', [[it.audio === 'dub' ? 'Dub' : it.audio === 'sub' ? 'Sub' : '', it.quality].filter(Boolean).join(' '), prog, seen ? (media === 'manga' ? 'read' : 'watched') : ''].filter(Boolean).join(' · '))
    );
    const ctl = el('div', 'xp-row-ctl');
    if (it.complete) {
      ctl.appendChild(
        btn(media === 'manga' ? 'Read' : 'Play', 'btn-ghost', () => {
          location.hash =
            media === 'manga'
              ? `#/read/local/${encodeURIComponent(titleKey)}/${encodeURIComponent(`${titleKey}:${it.number}`)}?page=0`
              : `#/play/local/${encodeURIComponent(titleKey)}/${encodeURIComponent(`${titleKey}:${it.number}`)}`;
        })
      );
    }
    ctl.appendChild(btn('Delete', 'btn-ghost', () => void removeFromPhone([it.id])));
    row.append(w, ctl);
    return row;
  }

  let t: ReturnType<typeof setTimeout> | null = null;
  const off = onSaverChange(() => {
    if (t) return;
    t = setTimeout(() => {
      t = null;
      void paint();
    }, 400);
  });
  void paint();
  return {
    el: card,
    destroy() {
      destroyed = true;
      off();
      if (t) clearTimeout(t);
    }
  };
}
