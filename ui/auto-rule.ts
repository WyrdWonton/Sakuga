/**
 * The automatic-downloads editor (new episodes, keep next N, delete watched),
 * used in the download menu and in the Downloads page's rule sheet.
 */
import { openSheet, isPhone } from './mobile-ui';
import { flashMessage } from './toast';
import { KEEP_AHEAD_CHOICES, ruleSummary, type DownloadRule, type DownloadRuleInput } from '../shared/auto-downloads';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export interface RuleValue {
  newEps: boolean;
  keepAhead: number;
  deleteAfterDays: number | null;
}

export interface RuleEditor {
  root: HTMLElement;
  value(): RuleValue;
  set(r: RuleValue | null): void;
}

const DELETE_LABELS: Array<[string, string]> = [
  ['never', 'Never'],
  ['0', 'Soon after watching'],
  ['1', 'After 1 day'],
  ['7', 'After 7 days'],
  ['30', 'After 30 days']
];

export function ruleEditor(media: 'anime' | 'manga', initial: RuleValue | null): RuleEditor {
  const word = media === 'manga' ? 'chapter' : 'episode';
  const root = el('div', 'dl-auto-fields');
  const newLab = el('label', 'dl-menu-choice');
  const newBox = el('input');
  newBox.type = 'checkbox';
  newBox.className = 'dl-auto-new';
  newLab.append(newBox, el('span', undefined, `Download new ${word}s when they come out`));
  root.appendChild(newLab);

  const mk = (label: string, items: Array<[string, string]>, cls: string): HTMLSelectElement => {
    const lab = el('label', 'dl-setting');
    lab.appendChild(el('span', 'dl-setting-label', label));
    const sel = el('select', 'setting-select ' + cls);
    for (const [v, t] of items) {
      const o = el('option', undefined, t);
      o.value = v;
      sel.appendChild(o);
    }
    lab.appendChild(sel);
    root.appendChild(lab);
    return sel;
  };
  const keepSel = mk(
    `Keep next unwatched ${word}s`,
    KEEP_AHEAD_CHOICES.map((n) => [String(n), n === 0 ? 'Off' : String(n)] as [string, string]),
    'dl-auto-keep'
  );
  const delSel = mk(media === 'manga' ? 'Delete read chapters' : 'Delete watched episodes', DELETE_LABELS, 'dl-auto-delete');

  const set = (r: RuleValue | null): void => {
    newBox.checked = r?.newEps ?? false;
    const k = r?.keepAhead ?? 0;
    if (![...keepSel.options].some((o) => o.value === String(k))) {
      const o = el('option', undefined, String(k));
      o.value = String(k);
      keepSel.appendChild(o);
    }
    keepSel.value = String(k);
    const d = r?.deleteAfterDays;
    const dv = d === null || d === undefined ? 'never' : String(d);
    if (![...delSel.options].some((o) => o.value === dv)) {
      const o = el('option', undefined, `After ${dv} days`);
      o.value = dv;
      delSel.appendChild(o);
    }
    delSel.value = dv;
  };
  set(initial);
  return {
    root,
    set,
    value: () => ({
      newEps: newBox.checked,
      keepAhead: Number(keepSel.value) || 0,
      deleteAfterDays: delSel.value === 'never' ? null : Number(delSel.value)
    })
  };
}

/** Save (or remove, when it does nothing) a rule; returns the stored rule. */
export async function saveRule(input: DownloadRuleInput): Promise<DownloadRule | null | undefined> {
  try {
    const r = await window.sakuga.downloadsRuleSet(input);
    flashMessage(r ? `Automatic downloads: ${ruleSummary(r)}.` : 'Automatic downloads are off for this title.');
    return r;
  } catch (e) {
    flashMessage(e instanceof Error ? e.message : String(e));
    return undefined;
  }
}

/** The Downloads page's Edit sheet for one rule. */
export function openRuleSheet(rule: DownloadRule, onDone: () => void): void {
  const box = el('div', 'dl-menu');
  box.appendChild(el('p', 'sheet-text', rule.title));
  const ed = ruleEditor(rule.media, rule);
  box.appendChild(ed.root);
  const sheet = openSheet({
    title: 'Automatic downloads',
    content: box,
    actions: [
      {
        label: 'Save',
        primary: true,
        onClick: () => {
          void saveRule({ ...rule, ...ed.value() }).then(onDone);
        }
      },
      {
        label: 'Turn off',
        onClick: () => {
          void window.sakuga.downloadsRuleRemove(rule.id).then(onDone, (e) => flashMessage(e instanceof Error ? e.message : String(e)));
        }
      },
      { label: 'Cancel', onClick: () => {} }
    ]
  });
  if (!isPhone()) sheet.root.querySelector('.sheet')?.classList.add('dl-sheet');
}

// ---------------------------------------------------------------- keep on this phone

const PHONE_REMOVE_LABELS: Array<[string, string]> = [
  ['never', 'Never'],
  ['0', 'Soon after watching'],
  ['1', 'After 1 day'],
  ['7', 'After 7 days']
];

/** "Keep on this phone" controls for one title (stored on the phone). */
export function phoneKeepSection(o: {
  media: 'anime' | 'manga';
  anilistId: number | null;
  title: string;
  cover: string;
  source: () => { sourceId: string; animeId: string };
}): HTMLElement {
  const word = o.media === 'manga' ? 'chapter' : 'episode';
  const box = el('details', 'dl-auto dl-keep-phone');
  const sum = el('summary', 'dl-auto-summary');
  const state = el('span', 'dl-auto-state xp-hint', 'Off');
  sum.append(el('span', undefined, 'Keep on this phone'), state);
  box.appendChild(sum);
  const fields = el('div', 'dl-auto-fields');
  const mk = (label: string, items: Array<[string, string]>, cls: string): HTMLSelectElement => {
    const lab = el('label', 'dl-setting');
    lab.appendChild(el('span', 'dl-setting-label', label));
    const sel = el('select', 'setting-select ' + cls);
    for (const [v, t] of items) {
      const op = el('option', undefined, t);
      op.value = v;
      sel.appendChild(op);
    }
    lab.appendChild(sel);
    fields.appendChild(lab);
    return sel;
  };
  const keep = mk(`Keep next unwatched ${word}s`, [['0', 'Off'], ['1', '1'], ['2', '2'], ['3', '3'], ['5', '5']], 'dl-keep-n');
  const rem = mk(o.media === 'manga' ? 'Remove read chapters' : 'Remove watched episodes', PHONE_REMOVE_LABELS, 'dl-keep-remove');
  fields.appendChild(el('p', 'xp-hint', 'Runs while Sakuga is open on this phone. Episodes the computer does not have yet are downloaded there first.'));
  box.appendChild(fields);
  const row = el('div', 'dl-auto-actions');
  const save = el('button', 'btn btn-primary', 'Save');
  save.type = 'button';
  row.appendChild(save);
  box.appendChild(row);
  const summary = (k: number, r: number | null): string =>
    [k > 0 ? `Keep ${k}` : '', r === null ? '' : r === 0 ? 'Remove when watched' : `Remove after ${r} day${r === 1 ? '' : 's'}`].filter(Boolean).join(' · ') || 'Off';
  void (async () => {
    const { phoneRuleFor } = await import('./offline/keep');
    const r = await phoneRuleFor({ media: o.media, anilistId: o.anilistId, ...o.source() });
    keep.value = String(r?.keepAhead ?? 0);
    rem.value = r?.removeAfterDays === null || r?.removeAfterDays === undefined ? 'never' : String(r.removeAfterDays);
    state.textContent = summary(r?.keepAhead ?? 0, r?.removeAfterDays ?? null);
  })();
  save.addEventListener('click', () => {
    const k = Number(keep.value) || 0;
    const r = rem.value === 'never' ? null : Number(rem.value);
    void (async () => {
      const { setPhoneRule } = await import('./offline/keep');
      await setPhoneRule({ media: o.media, anilistId: o.anilistId, title: o.title, cover: o.cover, keepAhead: k, removeAfterDays: r, ...o.source() });
      state.textContent = summary(k, r);
      flashMessage(k > 0 || r !== null ? `Kept on this phone: ${summary(k, r)}.` : 'Not kept on this phone any more.');
    })();
  });
  return box;
}
