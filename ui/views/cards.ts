/**
 * The one card builder every page shares.
 *
 * Browse's grid and a title page's source rows are the SAME thing — a cover, a
 * title, and an activation that carries the ids — so they are literally the same
 * function: the design's rule "Card markup is shared with Browse (one card
 * builder in one module, no copies)" is enforced by there being exactly one
 * `cardEl` in the repo, imported by both pages.
 *
 * `data-entry` carries `{sourceId, ...entry}`: the ids, never a URL. A card's
 * click hands those to whatever the page wanted (Browse opens the source's
 * details; a title page picks a source), which is why the page passes `onOpen`
 * instead of the builder knowing about either page.
 *
 * The health dot lives here too: it is the source's own state (`ui/source-
 * health`), and both pages ask "is this source working right now" of the rows
 * they show.
 */
import { attachCover, initialOf } from '../cover';
import type { SourceHealth } from '../../shared/extension-api';

/** A card's subject: what a card shows and what a click carries. A source row
 *  (an extension's own row) and a title row (an AniList title) both have these
 *  three words; anything richer is the caller's, not the builder's. */
export interface CardSubject {
  id: string;
  title: string;
  cover: string;
}

/** Same escape the views use locally (this module builds markup from strings). */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
  );
}

/** The health map the current page's dots should show. */
let healthMap: Record<string, SourceHealth> = {};

export function setHealthMap(m: Record<string, SourceHealth>): void {
  healthMap = m;
}

/** what a dot means, in words (hover title and accessible name). */
export function healthWords(level: string): string {
  switch (level) {
    case 'green':
      return 'Working: recent requests to this source succeeded';
    case 'yellow':
      return 'Unstable: some recent requests to this source failed';
    case 'red':
      return 'Failing: most recent requests to this source failed';
    default:
      return 'Not checked yet: no requests to this source so far';
  }
}

function labelDot(d: HTMLElement, level: string): void {
  d.classList.remove('green', 'yellow', 'red', 'gray');
  d.classList.add(level);
  d.title = healthWords(level);
  d.setAttribute('role', 'img');
  d.setAttribute('aria-label', healthWords(level));
}

/** A source's own state as a dot. Unknown sources are gray, never guessed. */
export function healthDotFor(sourceId: string): HTMLElement {
  const d = document.createElement('span');
  d.className = 'sh-dot';
  d.dataset.shSrc = sourceId;
  labelDot(d, healthMap[sourceId]?.status ?? 'gray');
  return d;
}

/** Re-paint the dots already inside `root` from a freshly loaded map. */
export function paintHealthDots(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-sh-src]').forEach((d) => {
    labelDot(d, healthMap[d.dataset.shSrc as string]?.status ?? 'gray');
  });
}

interface CardOpts {
  entry: CardSubject;
  sourceId: string;
  onOpen: (entry: CardSubject, sourceId: string) => void;
}

export function cardEl({ entry, sourceId, onOpen }: CardOpts): HTMLElement {
  const el = document.createElement('div');
  el.className = 'anime-card';
  el.dataset.entry = JSON.stringify({ sourceId, ...entry });
  el.innerHTML = `
    <div class="card-cover">
      <img loading="lazy" alt="">
    </div>
    <div class="card-title">${esc(entry.title)}</div>
  `;
  const cover = el.querySelector<HTMLElement>('.card-cover');
  if (cover) cover.dataset.initial = initialOf(entry.title);
  const cardImg = el.querySelector('img');
  // No inline onerror: the CSP (script-src 'self') blocks inline handlers;
  // attachCover wires load/error and the no-cover placeholder.
  if (cardImg) attachCover(cardImg, entry.cover);
  // a card is a real keyboard target (Tab, Enter/Space opens it).
  el.tabIndex = 0;
  el.setAttribute('role', 'link');
  el.setAttribute('aria-label', entry.title);
  el.addEventListener('click', () => onOpen(entry, sourceId));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(entry, sourceId);
    }
  });
  return el;
}
