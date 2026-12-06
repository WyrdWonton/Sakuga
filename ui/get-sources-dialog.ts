/**
 * First launch without sources: a dialog listing the official repository's
 * extensions, all checked, to install in one go. Sources the library already
 * refers to (an update from a version that shipped them) come first.
 */
import type { AvailableRow, ReposState } from '../shared/extension-repo';
import { shouldOfferSources, playerGrade, recommendedSource as recommended } from '../shared/extension-repo';
import { formatBytes } from '../shared/downloads';
import { openSheet, isPhone } from './mobile-ui';
import { flashMessage } from './toast';
import { offerWords } from './views/extensions';
import { reviewExtension } from './views/get-sources';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Sakuga's own player first: resume, Anime4K and downloads work there. */
function playerRank(p: string | null | undefined): number {
  return p === 'app' ? 0 : p === 'mixed' ? 1 : p === 'site' ? 3 : 2;
}

const isRemote = (): boolean => (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;

let open = false;

/** Open the dialog (also from Browse's empty state). */
export async function openGetSources(opts: { fromStart?: boolean } = {}): Promise<void> {
  if (open || isRemote()) return;
  open = true;
  const box = el('div', 'gs-dialog');
  const intro = el('p', 'sheet-text', "Sakuga finds anime and manga through sources: small extensions, one per website. Pick the ones to install. Sources marked Best play in Sakuga's own player, where resume, Anime4K and downloads work; you can add or remove sources later on the Sources page.");
  const quick = el('div', 'gs-quick');
  const list = el('div', 'gs-list');
  const status = el('p', 'xp-hint gs-status');
  status.setAttribute('role', 'status');
  box.append(intro, quick, list, status);
  let st: ReposState | null = null;
  const chosen = new Set<string>();
  let installing = false;

  const rowsOf = (s: ReposState): AvailableRow[] => {
    const used = new Map(s.usedIds.map((id, i) => [id, i]));
    return s.rows
      .filter((r) => r.official && !r.installed && !r.needsApp)
      .sort(
        (a, b) =>
          (used.get(a.ext.id) ?? 999) - (used.get(b.ext.id) ?? 999) ||
          (a.ext.type === b.ext.type ? playerRank(a.ext.player) - playerRank(b.ext.player) || a.ext.name.localeCompare(b.ext.name) : a.ext.type === 'anime' ? -1 : 1)
      );
  };

  const paintQuick = (rows: AvailableRow[]): void => {
    quick.replaceChildren();
    if (rows.length < 2) return;
    const pick = (label: string, which: (r: AvailableRow) => boolean): void => {
      const b = el('button', 'btn-ghost', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        chosen.clear();
        for (const r of rows) if (which(r)) chosen.add(r.ext.id);
        paint();
      });
      quick.appendChild(b);
    };
    pick('Recommended', (r) => recommended(r, st?.usedIds ?? []));
    pick('All', () => true);
    pick('None', () => false);
  };

  const paint = (): void => {
    list.replaceChildren();
    if (!st) {
      list.appendChild(el('p', 'xp-hint', 'Reading the extensions repository…'));
      return;
    }
    const official = st.repos.find((r) => r.official);
    const rows = rowsOf(st);
    if (!rows.length) {
      list.appendChild(el('p', 'error-text', official?.error ? `Could not reach the extensions repository: ${official.error}` : 'Could not reach the extensions repository.'));
      const retry = el('button', 'btn-ghost', 'Retry');
      retry.type = 'button';
      retry.addEventListener('click', () => void load(true));
      list.appendChild(retry);
      return;
    }
    paintQuick(rows);
    const used = new Set(st.usedIds);
    if (rows.some((r) => used.has(r.ext.id))) {
      intro.textContent = 'Sources are now installed separately from Sakuga. The ones your library uses are listed first; installing them brings everything back as it was.';
    }
    for (const kind of ['anime', 'manga'] as const) {
      const group = rows.filter((r) => r.ext.type === kind);
      if (!group.length) continue;
      list.appendChild(el('h3', 'gs-group', kind === 'anime' ? 'Anime' : 'Manga'));
      for (const r of group) {
        const row = el('label', 'gs-row');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = chosen.has(r.ext.id);
        cb.addEventListener('change', () => {
          if (cb.checked) chosen.add(r.ext.id);
          else chosen.delete(r.ext.id);
        });
        const w = el('span', 'gs-words');
        const t = el('span', 'gs-name', r.ext.name);
        const grade = kind === 'anime' ? playerGrade(r.ext.player) : null;
        if (grade) t.appendChild(el('span', `src-badge gs-grade gs-grade-${grade.key}`, grade.label));
        if (used.has(r.ext.id)) t.appendChild(el('span', 'src-badge', 'Used by your library'));
        w.append(t, el('span', 'xp-row-meta', [r.ext.site, ...offerWords({ audio: r.ext.audio, player: r.ext.player ?? undefined }), formatBytes(r.ext.size)].filter(Boolean).join(' · ')));
        const view = el('button', 'btn-ghost gs-view', 'View code');
        view.type = 'button';
        view.addEventListener('click', (e) => {
          e.preventDefault();
          void reviewExtension(r, 'Install');
        });
        row.append(cb, w, view);
        list.appendChild(row);
      }
    }
    list.appendChild(el('p', 'xp-hint', 'Extensions run with the same access to this computer as Sakuga. These come from the official repository and are signature-checked. Other repositories and Install from URL are on the Sources page.'));
  };

  async function load(refresh: boolean): Promise<void> {
    st = null;
    paint();
    try {
      st = refresh ? await window.sakuga.reposRefresh() : await window.sakuga.reposState();
      if (!refresh && !rowsOf(st).length) st = await window.sakuga.reposRefresh();
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
    }
    // the recommended ones start checked; the site's-own-player ones are a
    // choice, not a default
    if (st) for (const r of rowsOf(st)) if (recommended(r, st.usedIds)) chosen.add(r.ext.id);
    paint();
  }

  const finish = (): void => {
    open = false;
  };
  const sheet = openSheet({
    title: 'Get sources',
    content: box,
    actions: [
      {
        label: 'Install selected',
        primary: true,
        onClick: () => {
          if (!st || installing) return;
          const rows = rowsOf(st).filter((r) => chosen.has(r.ext.id));
          if (!rows.length) {
            flashMessage('Nothing selected.');
            return;
          }
          installing = true;
          flashMessage(`Installing ${rows.length} source${rows.length === 1 ? '' : 's'}…`);
          void window.sakuga
            .reposInstall(rows.map((r) => ({ repo: r.repo, id: r.ext.id })))
            .then((res) => {
              const bad = res.filter((x) => !x.ok);
              const ok = res.length - bad.length;
              flashMessage(bad.length ? `${ok} installed; ${bad.map((b) => `${b.id}: ${b.message}`).join('; ')}` : `${ok} source${ok === 1 ? '' : 's'} installed.`);
              // every page reads the source list when it opens: start fresh
              if (ok > 0) setTimeout(() => location.reload(), 1200);
            })
            .catch((e: unknown) => flashMessage(e instanceof Error ? e.message : String(e)))
            .finally(() => {
              installing = false;
            });
        }
      },
      { label: 'Not now', onClick: () => {} },
      ...(opts.fromStart
        ? [
            {
              label: "Don't show again",
              onClick: () => {
                void window.sakuga.reposSettings({ sourcesDismissed: true });
              }
            }
          ]
        : [])
    ],
    onClose: finish
  });
  if (!isPhone()) sheet.root.querySelector('.sheet')?.classList.add('dl-sheet', 'gs-sheet');
  await load(false);
}

/** On start (computer): offer sources when none is installed. */
export async function maybeOfferSources(): Promise<void> {
  if (isRemote()) return;
  try {
    const st = await window.sakuga.reposState();
    if (shouldOfferSources({ installedIds: st.installedIds, dismissed: st.sourcesDismissed, isPhone: false })) await openGetSources({ fromStart: true });
  } catch {
    /* the Sources page still offers them */
  }
}
