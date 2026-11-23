/**
 * The source controls, built in one place.
 *
 * the design notes moves source management onto the Extensions page, whose
 * heading becomes "Sources & Extensions". Four controls move here unchanged in
 * behaviour, unchanged in setting keys and unchanged in storage: Default
 * source, Source order, Server name order, Sub / dub preference — plus the
 * source-health rows that belonged to the same block.
 *
 * They are a module rather than a block inside `ui/views/settings.ts` because
 * copied blocks drift apart. One builder means one
 * behaviour, one set of classes, and one place for the copy to be wrong.
 *
 * The page that renders these is the Extensions page; `ui/views/settings.ts`
 * no longer renders them and asks this module what the values currently are,
 * because its save payload writes the whole settings document (`settings:save`
 * takes a full SettingsData, so a save from Settings must not drop what the
 * Extensions page wrote).
 */
import type { SettingsData } from '../../shared/ipc';
import type { SubDubPref } from '../../shared/server-pick';

const UP_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"></path></svg>';

const DOWN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>';

/** The three settings the source controls own. */
type SourceSettings = {
  defaultExtensionId: string | null;
  sourcePriority: string[];
  subDubPreference: SubDubPref;
};

/**
 * What the controls hold now. The Settings page reads this when it saves, so
 * one owner of the DOM cannot disagree with the other owner of the file.
 * `null` means this renderer never built the controls (nothing to override —
 * the caller keeps whatever the settings document already says).
 */
let known: SourceSettings | null = null;

export function sourceSettingsNow(): SourceSettings | null {
  return known;
}

/** The source settings as stored now (also what the Settings page saves). */
export async function loadSourceSettings(): Promise<SourceSettings> {
  let base: SettingsData;
  try {
    base = await window.sakuga.getSettings();
  } catch {
    base = {} as SettingsData;
  }
  const cur: SourceSettings = {
    defaultExtensionId: base.defaultExtensionId ?? null,
    sourcePriority: [...(base.sourcePriority ?? [])],
    subDubPreference:
      base.subDubPreference === 'sub' || base.subDubPreference === 'dub'
        ? base.subDubPreference
        : 'none'
  };
  known = cur;
  return cur;
}

/**
 * Write the whole settings document with the source fields changed. The
 * Sources page has no save bar of its own — these settings are saved where
 * they are changed, and a save re-reads the document first so nothing another
 * page holds is dropped.
 */
export function saveSourceSettings(patch: Partial<SourceSettings>): Promise<void> {
  known = { ...(known ?? { defaultExtensionId: null, sourcePriority: [], subDubPreference: 'none' }), ...patch };
  const next = known;
  return window.sakuga
    .getSettings()
    .then((fresh) => window.sakuga.saveSettings({ ...fresh, ...next }))
    .catch(() => {
      /* the value stays in the control; the next save writes it */
    });
}

/** The sources in the order Browse uses: the saved order, then any new ones. */
export function sourceOrder(priority: string[], extIds: string[]): string[] {
  const known = new Set(extIds);
  const out = priority.filter((id) => known.has(id));
  const seen = new Set(out);
  for (const id of extIds) if (!seen.has(id)) out.push(id);
  return out;
}

export function moveIn(arr: string[], i: number, dir: -1 | 1): string[] {
  const next = arr.slice();
  const j = i + dir;
  if (j < 0 || j >= next.length) return next;
  const t = next[i];
  next[i] = next[j];
  next[j] = t;
  return next;
}

export function orderButtons(index: number, total: number, onMove: (dir: -1 | 1) => void, label: string): HTMLElement {
  const btns = document.createElement('span');
  btns.className = 'prio-btns';
  const mkBtn = (title: string, dir: -1 | 1, disabled: boolean, svg: string): void => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'prio-btn';
    b.title = title;
    b.setAttribute('aria-label', `${title}: ${label}`);
    b.disabled = disabled;
    b.innerHTML = svg;
    b.addEventListener('click', () => onMove(dir));
    btns.appendChild(b);
  };
  mkBtn('Move up', -1, index === 0, UP_SVG);
  mkBtn('Move down', 1, index === total - 1, DOWN_SVG);
  return btns;
}

function labelBlock(title: string, hint: string): HTMLElement {
  const b = document.createElement('div');
  b.className = 'setting-label-block';
  b.dataset.control = title.toLowerCase();
  const l = document.createElement('div');
  l.className = 'setting-label';
  l.textContent = title;
  b.appendChild(l);
  const hh = document.createElement('div');
  hh.className = 'setting-hint';
  hh.textContent = hint;
  b.appendChild(hh);
  return b;
}

/**
 * the "Picking servers" card's controls — sub / dub preference and the
 * learned server-name order. (Default source and source order moved into the
 * Sources list itself.)
 */
export async function renderServerPicking(host: HTMLElement): Promise<void> {
  const cur = known ?? (await loadSourceSettings());
  let serverNames: string[] = [];
  try {
    serverNames = await window.sakuga.serverNamePriority();
  } catch {
    serverNames = [];
  }

  // ---- Sub / dub preference ----
  const sdRow = document.createElement('div');
  sdRow.className = 'setting-row setting-row-radio';
  sdRow.appendChild(
    labelBlock(
      'Sub / dub preference',
      'Which audio Sakuga tries first when it picks a server itself (playing an episode, autoplay, after a server fails). Only matters for sources that have both.'
    )
  );
  const sdBox = document.createElement('span');
  sdBox.className = 'sd-opts';
  const sdRadios: HTMLInputElement[] = [];
  for (const o of [
    { v: 'none', label: 'No preference' },
    { v: 'sub', label: 'Prefer sub' },
    { v: 'dub', label: 'Prefer dub' }
  ]) {
    const lab = document.createElement('label');
    lab.className = 'sd-opt';
    const cb = document.createElement('input');
    cb.type = 'radio';
    cb.name = 'subdub-pref';
    cb.value = o.v;
    cb.checked = cur.subDubPreference === o.v;
    sdRadios.push(cb);
    lab.appendChild(cb);
    const sp = document.createElement('span');
    sp.textContent = o.label;
    lab.appendChild(sp);
    sdBox.appendChild(lab);
  }
  sdRow.appendChild(sdBox);
  host.appendChild(sdRow);
  for (const cb of sdRadios) {
    cb.addEventListener('change', () => {
      const picked = sdRadios.find((r) => r.checked)?.value;
      void saveSourceSettings({ subDubPreference: picked === 'sub' || picked === 'dub' ? picked : 'none' });
    });
  }

  // ---- Server name order ----
  const srvHost = document.createElement('div');
  srvHost.className = 'prio-list';
  const srvRow = document.createElement('div');
  srvRow.className = 'setting-row';
  srvRow.appendChild(
    labelBlock(
      'Server name order',
      'Server names Sakuga has seen, favourite first. Learned as you play; used when Sakuga picks a server on its own.'
    )
  );
  srvRow.appendChild(srvHost);
  host.appendChild(srvRow);
  function renderServerNames(): void {
    srvHost.innerHTML = '';
    if (serverNames.length === 0) {
      const e = document.createElement('div');
      e.className = 'prio-empty small';
      e.textContent = 'None yet. They appear here as you play.';
      srvHost.appendChild(e);
      return;
    }
    serverNames.forEach((name, i) => {
      const row = document.createElement('div');
      row.className = 'prio-row';
      const nm = document.createElement('span');
      nm.className = 'prio-name';
      nm.textContent = name;
      row.appendChild(nm);
      row.appendChild(
        orderButtons(i, serverNames.length, (dir) => {
          serverNames = moveIn(serverNames, i, dir);
          renderServerNames();
          void window.sakuga.setServerNamePriority(serverNames);
        }, name)
      );
      srvHost.appendChild(row);
    });
  }
  renderServerNames();
}
