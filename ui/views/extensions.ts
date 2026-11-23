/**
 * Sources page.
 *
 * laid out like Export — the app's Anime | Manga switch in the header
 * and cards, so the page answers "which sources do I have, what does each one
 * give me, and which comes first" without reading settings prose:
 *
 *  - Your sources: one row per source with what it offers in plain words
 *    (sub / dub, whose player it plays in), its health and a test button, an
 *    on/off switch, up/down order and a Default mark. The separate "Default
 *    source" and "Source order" controls are this list now.
 *  - Picking servers (anime): sub / dub preference and the learned
 *    server-name order (`ui/views/source-settings.ts`).
 *  - Add a source: Install from URL, with what installing means.
 *
 * Phones (remote clients) see the same list; installing, enabling and
 * removing stay on the computer, where extensions run.
 */
import type { ExtensionInfo } from '../../shared/ipc';
import { openInstallDialog } from './install-extension';
import {
  loadSourceSettings,
  moveIn,
  orderButtons,
  renderServerPicking,
  saveSourceSettings,
  sourceOrder
} from './source-settings';
import { renderSourceHealthRow } from '../source-health';
import { getMode, modeSwitch } from '../media-mode';
import { getSourcesCard } from './get-sources';
import { refreshSourceNames } from '../sources';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** What a source offers, in plain words (from its metadata). */
export function offerWords(x: Pick<ExtensionInfo, 'audio' | 'player'>): string[] {
  const out: string[] = [];
  const a = x.audio ?? [];
  if (a.includes('sub') && a.includes('dub')) out.push('Sub and dub');
  else if (a.includes('dub')) out.push('Dub');
  else if (a.includes('sub')) out.push('Sub only');
  if (x.player === 'app') out.push("Plays in Sakuga's player: resume and Anime4K work");
  else if (x.player === 'site') out.push("Plays in the site's own player: no resume or Anime4K");
  else if (x.player === 'mixed') out.push("Some servers play in Sakuga's player, some in the site's");
  return out;
}

export function extensionsView(root: HTMLElement): HTMLElement {
  const wrap = el('div', 'ext-page');
  root.appendChild(wrap);
  const manga = getMode() === 'manga';
  const isRemote = (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;

  const head = el('div', 'lib-head');
  const h = el('h1', 'lib-title', 'Sources');
  head.append(h, modeSwitch());
  wrap.appendChild(head);
  wrap.appendChild(
    el(
      'p',
      'xp-lede',
      manga
        ? 'The sites Sakuga reads manga from. Turn them on or off here.'
        : 'The sites Sakuga plays anime from. Turn them on or off, and choose which comes first.'
    )
  );

  const grid = el('div', 'xp-grid');
  wrap.appendChild(grid);

  // ---- Your sources ----
  const listCard = el('section', 'xp-card src-card');
  const listHead = el('header', 'xp-card-head');
  listHead.append(
    el('h2', 'xp-card-title', manga ? 'Your manga sources' : 'Your anime sources'),
    el(
      'p',
      'xp-sub',
      manga
        ? 'Title pages list chapters from every source that is on.'
        : 'Browse rows and title pages follow this order; the Default source always comes first.'
    )
  );
  const list = el('div', 'xp-rows src-list');
  list.setAttribute('data-control', 'your sources');
  const status = el('p', 'xp-status');
  status.setAttribute('role', 'status');
  listCard.append(listHead, list, status);
  grid.appendChild(listCard);

  // ---- Picking servers (anime) ----
  if (!manga) {
    const pickCard = el('section', 'xp-card src-pick');
    const ph = el('header', 'xp-card-head');
    ph.append(
      el('h2', 'xp-card-title', 'Picking servers'),
      el('p', 'xp-sub', 'How Sakuga chooses a server when it picks one for you.')
    );
    const body = el('div', 'settings-section src-pick-body');
    pickCard.append(ph, body);
    grid.appendChild(pickCard);
    void renderServerPicking(body).catch(() => {
      body.textContent = 'Could not load these settings.';
    });
  }

  // ---- Get sources (repositories) and Install from URL ----
  let getCard: { el: HTMLElement; destroy(): void } | null = null;
  if (!isRemote) {
    getCard = getSourcesCard(manga ? 'manga' : 'anime', () => void load());
    grid.appendChild(getCard.el);
    const addCard = el('section', 'xp-card src-add');
    const ah = el('header', 'xp-card-head');
    ah.append(
      el('h2', 'xp-card-title', 'Install from URL'),
      el('p', 'xp-sub', 'A single extension file someone gave you a link to. It is not updated automatically.')
    );
    const warn = el(
      'p',
      'xp-hint',
      'Extensions are programs with the same access to your computer as Sakuga. Only install them from people you trust.'
    );
    const actions = el('div', 'xp-actions');
    const installBtn = el('button', 'btn-primary', 'Install from URL');
    installBtn.type = 'button';
    installBtn.addEventListener('click', () => openInstallDialog(() => void load()));
    actions.appendChild(installBtn);
    addCard.append(ah, warn, actions);
    grid.appendChild(addCard);
  } else {
    const note = el(
      'p',
      'xp-hint',
      'Sources run on the computer: install, turn on or off and remove them there. Order and Default can be changed here.'
    );
    listCard.appendChild(note);
  }

  let defaultId: string | null = null;
  let order: string[] = [];

  function sourceRow(x: ExtensionInfo, index: number, total: number, canOrder: boolean): HTMLElement {
    const row = el('div', 'xp-row src-row' + (x.enabled ? '' : ' off'));
    row.dataset.id = x.id;
    const top = el('div', 'src-top');
    const words = el('div', 'xp-row-words');
    const title = el('div', 'xp-row-title');
    title.textContent = x.name;
    if (!manga && defaultId === x.id) {
      const badge = el('span', 'src-badge', 'Default');
      title.append(' ', badge);
    }
    words.appendChild(title);
    const offers = offerWords(x);
    for (const w of offers) words.appendChild(el('div', 'xp-row-meta src-offer', w));
    if (x.loadError) words.appendChild(el('div', 'error-text small', `Did not load: ${x.loadError}`));
    words.appendChild(el('div', 'xp-row-meta src-version', `${x.userInstalled ? (x.fromRepo ? 'From a repository' : 'Installed from a URL: no updates') : 'Built in (test source)'} · v${x.version || '?'}`));
    top.appendChild(words);

    const ctl = el('div', 'xp-row-ctl src-ctl');
    if (!isRemote) {
      const sw = el('label', 'src-switch');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.setAttribute('role', 'switch');
      cb.checked = x.enabled;
      cb.setAttribute('aria-label', `${x.name} on`);
      const knob = el('span', 'src-switch-track');
      sw.append(cb, knob, el('span', 'src-switch-word', x.enabled ? 'On' : 'Off'));
      cb.addEventListener('change', () => {
        cb.disabled = true;
        window.sakuga
          .setExtensionEnabled(x.id, cb.checked)
          .then(() => {
            status.textContent = `${x.name} ${cb.checked ? 'turned on' : 'turned off'}.`;
            void load();
          })
          .catch(() => {
            cb.checked = !cb.checked;
            status.textContent = `Could not change ${x.name}.`;
          })
          .finally(() => {
            cb.disabled = false;
          });
      });
      ctl.appendChild(sw);
    }
    if (canOrder) {
      ctl.appendChild(
        orderButtons(index, total, (dir) => {
          order = moveIn(order, index, dir);
          void saveSourceSettings({ sourcePriority: order });
          paint();
        }, x.name)
      );
      if (defaultId !== x.id) {
        const mk = el('button', 'btn-ghost src-default', 'Make default');
        mk.type = 'button';
        mk.addEventListener('click', () => {
          defaultId = x.id;
          void saveSourceSettings({ defaultExtensionId: x.id });
          status.textContent = `${x.name} is the default source.`;
          paint();
        });
        ctl.appendChild(mk);
      } else {
        const un = el('button', 'btn-ghost src-default', 'No default');
        un.type = 'button';
        un.title = 'Stop putting this source first';
        un.addEventListener('click', () => {
          defaultId = null;
          void saveSourceSettings({ defaultExtensionId: null });
          status.textContent = 'No default source.';
          paint();
        });
        ctl.appendChild(un);
      }
    }
    if (!isRemote && x.userInstalled) {
      const rm = el('button', 'btn-ghost ext-remove', 'Remove');
      rm.type = 'button';
      rm.addEventListener('click', () => {
        if (!window.confirm(`Remove ${x.name}? This cannot be undone.`)) return;
        rm.disabled = true;
        window.sakuga
          .removeExtension(x.id)
          .then(() => {
            status.textContent = `${x.name} removed.`;
            void load();
          })
          .catch(() => {
            status.textContent = `Could not remove ${x.name}.`;
          })
          .finally(() => {
            rm.disabled = false;
          });
      });
      ctl.appendChild(rm);
    }
    top.appendChild(ctl);
    row.appendChild(top);

    if (!manga) {
      const health = el('div', 'src-health');
      renderSourceHealthRow(health, {
        sourceId: x.id,
        name: x.name,
        enabled: x.enabled && !x.loadError,
        loadError: x.loadError
      });
      row.appendChild(health);
    }
    return row;
  }

  let items: ExtensionInfo[] = [];

  function paint(): void {
    list.innerHTML = '';
    if (items.length === 0) {
      list.appendChild(el('p', 'xp-empty', manga ? 'No manga source installed. Install one under Get sources.' : 'No anime source installed. Install one under Get sources.'));
      return;
    }
    if (manga) {
      items.forEach((x, i) => list.appendChild(sourceRow(x, i, items.length, false)));
      return;
    }
    const byId = new Map(items.map((x) => [x.id, x] as const));
    order = sourceOrder(order, items.map((x) => x.id));
    order.forEach((id, i) => {
      const x = byId.get(id);
      if (x) list.appendChild(sourceRow(x, i, order.length, true));
    });
  }

  async function load(): Promise<void> {
    status.textContent = 'Loading…';
    try {
      if (manga) {
        const ms = await window.sakuga.mangaSources();
        items = ms.map((m) => ({
          id: m.id,
          name: m.name,
          version: m.version,
          baseUrl: m.baseUrl,
          enabled: m.enabled,
          hasLatest: m.hasLatest,
          userInstalled: m.userInstalled,
          fromRepo: m.fromRepo,
          loadError: m.loadError
        }));
      } else {
        const [exts, cur] = await Promise.all([window.sakuga.listExtensions(), loadSourceSettings()]);
        items = exts;
        defaultId = cur.defaultExtensionId;
        order = cur.sourcePriority;
      }
    } catch {
      status.textContent = 'Could not load the sources.';
      return;
    }
    status.textContent = '';
    // title pages and menus read the installed set from the same names
    void refreshSourceNames();
    paint();
  }

  void load();
  (wrap as HTMLElement & { destroy?: () => void }).destroy = () => getCard?.destroy();
  return wrap;
}
