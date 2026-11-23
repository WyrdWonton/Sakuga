/**
 * Command palette. Modal with a text input; results come from
 * the host app via buildActions(query): pages, settings sections, library
 * anime by title, and a search fallback. Arrow keys navigate, Enter runs,
 * Esc closes. The fuzzy ranking lives in shared/fuzzy.ts (pure, tested).
 */
import { fuzzyFilter } from '../shared/fuzzy';

export interface PaletteAction {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export interface PaletteApi {
  open(): void;
  close(): void;
  toggle(): void;
}

const MAX_ROWS = 50;

export function initCommandPalette(
  buildActions: (query: string) => Promise<PaletteAction[]>
): PaletteApi {
  const overlay = document.createElement('div');
  overlay.className = 'palette-overlay';
  overlay.hidden = true;
  const panel = document.createElement('div');
  panel.className = 'palette';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Command palette');
  const input = document.createElement('input');
  input.className = 'palette-input';
  input.type = 'text';
  input.placeholder = 'Page, settings section, anime… or type to search';
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('autocomplete', 'off');
  const list = document.createElement('div');
  list.className = 'palette-list';
  const empty = document.createElement('div');
  empty.className = 'palette-empty';
  empty.textContent = 'No matches.';
  empty.hidden = true;
  panel.appendChild(input);
  panel.appendChild(list);
  panel.appendChild(empty);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  let actions: PaletteAction[] = [];
  let active = -1;
  let seq = 0;
  let isOpen = false;

  function render(): void {
    list.innerHTML = '';
    empty.hidden = actions.length > 0;
    for (let i = 0; i < actions.length; i++) {
      const row = document.createElement('div');
      row.className = 'palette-row' + (i === active ? ' active' : '');
      const label = document.createElement('span');
      label.className = 'palette-label';
      label.textContent = actions[i].label;
      const hint = document.createElement('span');
      hint.className = 'palette-hint';
      hint.textContent = actions[i].hint;
      row.appendChild(label);
      row.appendChild(hint);
      row.addEventListener('mousedown', (e) => {
        e.preventDefault(); // keep the input focused
        select(i);
      });
      list.appendChild(row);
    }
    scrollActive();
  }

  function rows(): HTMLElement[] {
    return [...list.querySelectorAll<HTMLElement>('.palette-row')];
  }

  function scrollActive(): void {
    const all = rows();
    all[active]?.scrollIntoView({ block: 'nearest' });
  }

  function setActive(i: number): void {
    if (actions.length === 0) {
      active = -1;
      return;
    }
    active = ((i % actions.length) + actions.length) % actions.length;
    rows().forEach((r, j) => r.classList.toggle('active', j === active));
    scrollActive();
  }

  async function refresh(query: string): Promise<void> {
    const my = ++seq;
    let all: PaletteAction[];
    try {
      all = await buildActions(query);
    } catch (e) {
      if (my !== seq) return;
      actions = [];
      active = -1;
      window.sakuga.log(
        'warn',
        'ui',
        'palette: building actions failed',
        { error: e instanceof Error ? e.message : String(e) }
      );
      render();
      return;
    }
    if (my !== seq) return;
    const q = query.trim();
    actions =
      q === ''
        ? all
        : fuzzyFilter(all, (a) => a.label, q, MAX_ROWS).map((h) => h.item);
    active = actions.length > 0 ? 0 : -1;
    render();
  }

  function select(i: number): void {
    const a = actions[i];
    if (!a) return;
    close();
    a.run();
  }

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    overlay.hidden = false;
    input.value = '';
    input.focus();
    void refresh('');
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    overlay.hidden = true;
    seq++; // invalidate any in-flight build
  }

  input.addEventListener('input', () => void refresh(input.value));
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(active - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0) select(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  overlay.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.target === overlay) close();
  });

  return {
    open,
    close,
    toggle: () => (isOpen ? close() : open())
  };
}
