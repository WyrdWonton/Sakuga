/**
 * Extension repositories on the Sources page (computer only): what the
 * repositories offer, installing and updating with the code shown first,
 * the repository list, and automatic updates for the official repository.
 */
import type { AvailableRow, ReposState } from '../../shared/extension-repo';
import { playerGrade } from '../../shared/extension-repo';
import { formatBytes } from '../../shared/downloads';
import { openSheet } from '../mobile-ui';
import { flashMessage } from '../toast';
import { offerWords } from './extensions';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** Show an extension's code and details; resolves true when the user installs it. */
export async function reviewExtension(row: AvailableRow, verb: 'Install' | 'Update'): Promise<boolean> {
  let p: Awaited<ReturnType<typeof window.sakuga.reposPreview>>;
  try {
    p = await window.sakuga.reposPreview(row.repo, row.ext.id);
  } catch (e) {
    flashMessage(e instanceof Error ? e.message : String(e));
    return false;
  }
  return new Promise((resolve) => {
    let decided = false;
    const box = el('div', 'repo-review');
    box.append(
      el('p', 'sheet-text', `${p.name} ${p.version} from ${row.repoName}${p.official ? ' (official, signature checked)' : ''}.`),
      el('p', 'xp-hint', `${formatBytes(p.size)} · SHA-256 ${p.sha256}`)
    );
    if (p.changes) box.appendChild(el('p', 'xp-hint', `Changes: ${p.changes}`));
    box.appendChild(el('p', 'xp-hint', 'Extensions run with the same access to this computer as Sakuga.'));
    const code = el('pre', 'repo-code');
    code.textContent = p.source;
    box.appendChild(code);
    const sheet = openSheet({
      title: `${verb} ${p.name}`,
      content: box,
      actions: [
        {
          label: verb,
          primary: true,
          onClick: () => {
            decided = true;
            resolve(true);
          }
        },
        { label: 'Cancel', onClick: () => {} }
      ],
      onClose: () => setTimeout(() => !decided && resolve(false), 0)
    });
    sheet.root.querySelector('.sheet')?.classList.add('dl-sheet', 'repo-sheet');
  });
}

async function install(rows: AvailableRow[]): Promise<number> {
  const res = await window.sakuga.reposInstall(rows.map((r) => ({ repo: r.repo, id: r.ext.id })));
  const bad = res.filter((r) => !r.ok);
  for (const b of bad) flashMessage(`${b.id}: ${b.message ?? 'not installed'}`);
  return res.length - bad.length;
}

export function getSourcesCard(media: 'anime' | 'manga', onInstalled: () => void): { el: HTMLElement; destroy(): void } {
  const card = el('section', 'xp-card src-get');
  let st: ReposState | null = null;
  let busy = false;

  const paint = (): void => {
    card.replaceChildren();
    const head = el('header', 'xp-card-head dl-card-head');
    const words = el('div', 'dl-head-words');
    words.append(el('h2', 'xp-card-title', 'Get sources'), el('p', 'xp-sub', 'From extension repositories. Updates are checked once a day.'));
    const acts = el('div', 'xp-actions');
    acts.appendChild(
      btn('Check now', 'btn-ghost', () => {
        void run(async () => {
          st = await window.sakuga.reposRefresh();
        });
      })
    );
    head.append(words, acts);
    card.appendChild(head);
    if (!st) {
      card.appendChild(el('p', 'xp-hint', 'Loading…'));
      return;
    }
    const rows = st.rows.filter((r) => r.ext.type === media);
    const updates = st.rows.filter((r) => r.update && !r.needsApp);
    if (updates.length) {
      const bar = el('div', 'repo-updates');
      bar.append(
        el('span', undefined, `${updates.length} update${updates.length === 1 ? '' : 's'} available`),
        btn('Update all', 'btn-primary', () => {
          void run(async () => {
            const n = await install(updates);
            flashMessage(`${n} extension${n === 1 ? '' : 's'} updated.`);
            onInstalled();
          });
        })
      );
      card.appendChild(bar);
    }
    const list = el('div', 'xp-rows');
    if (!rows.length) list.appendChild(el('p', 'xp-empty', st.repos.some((r) => r.count) ? `The repositories list no ${media} sources.` : 'No repository could be read yet. Check your connection, then Check now.'));
    for (const r of rows) {
      const row = el('div', 'xp-row repo-row');
      const w = el('div', 'xp-row-words');
      const title = el('div', 'xp-row-title gs-name', r.ext.name);
      const grade = r.ext.type === 'anime' ? playerGrade(r.ext.player) : null;
      if (grade) title.appendChild(el('span', `src-badge gs-grade gs-grade-${grade.key}`, grade.label));
      w.appendChild(title);
      const meta = [r.ext.site, `v${r.ext.version}`, formatBytes(r.ext.size), r.official ? 'Official' : r.repoName].filter(Boolean).join(' · ');
      w.appendChild(el('div', 'xp-row-meta', meta));
      for (const o of offerWords({ audio: r.ext.audio, player: r.ext.player ?? undefined })) w.appendChild(el('div', 'xp-row-meta src-offer', o));
      if (r.update && r.ext.changes) w.appendChild(el('div', 'xp-row-meta', `New: ${r.ext.changes}`));
      const ctl = el('div', 'xp-row-ctl');
      if (r.needsApp) ctl.appendChild(el('span', 'xp-hint', `Needs Sakuga ${r.ext.minAppVersion}`));
      else if (r.update) {
        ctl.appendChild(
          btn(`Update ${r.installed?.version} → ${r.ext.version}`, 'btn-primary', () => {
            void run(async () => {
              if (!(await reviewExtension(r, 'Update'))) return;
              if (await install([r])) flashMessage(`${r.ext.name} updated.`);
              onInstalled();
            });
          })
        );
      } else if (r.installed) {
        ctl.appendChild(el('span', 'xp-hint', r.installed.repo === r.repo ? `Installed v${r.installed.version}` : 'Installed from elsewhere'));
      } else {
        ctl.appendChild(
          btn('Install', 'btn-primary', () => {
            void run(async () => {
              if (!(await reviewExtension(r, 'Install'))) return;
              if (await install([r])) flashMessage(`${r.ext.name} installed.`);
              onInstalled();
            });
          })
        );
      }
      row.append(w, ctl);
      list.appendChild(row);
    }
    card.appendChild(list);

    // repositories
    const reposBox = el('div', 'repo-list');
    reposBox.appendChild(el('h3', 'repo-subtitle', 'Repositories'));
    for (const r of st.repos) {
      const row = el('div', 'xp-row repo-src');
      const w = el('div', 'xp-row-words');
      w.appendChild(el('div', 'xp-row-title', r.name || (r.official ? 'Sakuga extensions' : r.url)));
      w.appendChild(el('div', 'xp-row-meta', r.official ? 'Official · signed' : r.url));
      if (r.error) w.appendChild(el('div', 'xp-row-meta error-text', r.error));
      else if (r.count) w.appendChild(el('div', 'xp-row-meta', `${r.count} extension${r.count === 1 ? '' : 's'}`));
      row.appendChild(w);
      if (!r.official) {
        const ctl = el('div', 'xp-row-ctl');
        ctl.appendChild(
          btn('Remove', 'btn-ghost', () => {
            void run(async () => {
              st = await window.sakuga.reposRemove(r.url);
            });
          })
        );
        row.appendChild(ctl);
      }
      reposBox.appendChild(row);
    }
    const add = el('form', 'repo-add');
    const input = el('input', 'setting-input');
    input.type = 'url';
    input.placeholder = 'https://… index.json or GitHub repository';
    input.setAttribute('aria-label', 'Repository address');
    add.append(input, btn('Add repository', 'btn-ghost', () => add.requestSubmit()));
    add.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      void run(async () => {
        st = await window.sakuga.reposAdd(input.value.trim());
      });
    });
    reposBox.append(add, el('p', 'xp-hint', 'Code from a repository runs with full access to this computer. Add only repositories you trust; extensions from them are never updated without your OK.'));
    const auto = el('label', 'dl-menu-choice repo-auto');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = st.autoUpdate;
    cb.addEventListener('change', () => {
      void run(async () => {
        st = await window.sakuga.reposSettings({ autoUpdate: cb.checked });
      });
    });
    auto.append(cb, el('span', undefined, 'Update official extensions automatically'));
    reposBox.appendChild(auto);
    card.appendChild(reposBox);
  };

  async function run(f: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    card.classList.add('busy');
    try {
      await f();
    } catch (e) {
      flashMessage(e instanceof Error ? e.message : String(e));
    } finally {
      busy = false;
      card.classList.remove('busy');
      try {
        st = await window.sakuga.reposState();
      } catch {
        /* keep the last state */
      }
      paint();
    }
  }

  paint();
  void (async () => {
    try {
      st = await window.sakuga.reposState();
      // never checked yet (fresh install): check now
      if (!st.repos.some((r) => r.checkedAt)) st = await window.sakuga.reposRefresh();
    } catch {
      /* shown as loading */
    }
    paint();
  })();
  const off = window.sakuga.onReposChanged(() => {
    void window.sakuga.reposState().then((s) => {
      st = s;
      paint();
    });
  });
  return { el: card, destroy: off };
}
