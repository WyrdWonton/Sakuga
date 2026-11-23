/**
 * The AniList card of the Export page.
 *
 * One status line (not set up / ready to connect / connected), three buttons
 * (connect, open the Anime data settings, send) and a one-line summary of
 * what a send would write, with the full list behind a click. The list is
 * rendered from the SAME plan the write sends (`core/anilist/export.ts`'s
 * `collectAnilistPlan`), so the summary cannot disagree with the write. A row
 * AniList rejects is reported in AniList's own words.
 *
 * Connecting needs the browser where Sakuga runs and sending changes another
 * site's list, so on a phone both stay on the computer; the card says so.
 */
import { STATUS_LABELS } from '../status';
import { isRemote } from '../remote/capabilities';
import { MANGA_STATUS_LABELS } from '../../shared/manga-api';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export function anilistSection(root: HTMLElement, media: 'anime' | 'manga' = 'anime'): HTMLElement {
  const card = el('section', 'xp-card export-anilist');
  const remote = isRemote();
  let connected = false;
  let planCount = 0;
  /** Why Send cannot go now, or '' when it can (shown on click, never as a greyed button). */
  const sendBlocker = (): string =>
    remote
      ? 'Sending happens on the computer running Sakuga.'
      : !connected
        ? 'Connect AniList first.'
        : planCount === 0
          ? 'Nothing to send yet.'
          : '';
  const updateSend = (): void => {
    sendBtn.title = sendBlocker();
  };

  const head = el('header', 'xp-card-head');
  const h = el('h2', 'xp-card-title');
  h.textContent = 'AniList';
  head.append(h, el('p', 'xp-sub', media === 'manga' ? 'Send your manga list straight to your AniList account.' : 'Send your list straight to your AniList account.'));
  card.appendChild(head);

  const state = el('p', 'xp-state');
  card.appendChild(state);

  const actions = el('div', 'xp-actions');
  const connectBtn = el('button', 'btn', 'Connect AniList');
  connectBtn.type = 'button';
  const settingsBtn = el('button', 'btn', 'Anime data settings');
  settingsBtn.type = 'button';
  actions.append(connectBtn, settingsBtn);
  card.appendChild(actions);
  const connectMsg = el('p', 'xp-status');
  card.appendChild(connectMsg);

  const block = el('div', 'xp-block');
  block.appendChild(el('h3', 'xp-block-title', 'What gets sent'));
  const summary = el('p', 'xp-summary', 'Working out what would be sent…');
  block.appendChild(summary);
  const listFold = el('details', 'xp-fold');
  const listSum = el('summary', 'xp-fold-sum', 'See the list');
  const listBody = el('div', 'xp-fold-body anilist-preview-list');
  const list = el('ul', 'xp-list anilist-preview-rows');
  listBody.appendChild(list);
  listFold.append(listSum, listBody);
  // Opening the list re-reads the plan, so it is the write as of now (the
  // library may have changed since the page opened).
  listFold.addEventListener('toggle', () => {
    if (listFold.open) void loadPlan();
  });
  block.appendChild(listFold);
  const sendBtn = el('button', 'btn xp-send', 'Send to AniList');
  sendBtn.type = 'button';
  block.appendChild(sendBtn);
  const sendMsg = el('p', 'xp-status');
  block.appendChild(sendMsg);
  card.appendChild(block);

  if (remote) {
    card.insertBefore(el('p', 'xp-hint', 'Connecting and sending happen on the computer running Sakuga.'), actions);
  }

  async function loadStatus(): Promise<void> {
    let st = { hasClientId: false, connected: false, expired: false };
    try {
      st = await window.sakuga.anilistStatus();
    } catch {
      /* keep "not set up" */
    }
    state.classList.remove('ok', 'warn');
    connected = st.connected;
    updateSend();
    if (st.connected) {
      state.textContent = 'Connected. Ready to send.';
      state.classList.add('ok');
      connectBtn.textContent = 'Reconnect';
    } else if (st.hasClientId) {
      state.textContent = st.expired ? 'The connection expired. Connect again.' : 'Set up. Connect to send.';
      state.classList.add('warn');
      connectBtn.textContent = 'Connect AniList';
    } else {
      state.textContent = 'Not set up yet. Add your AniList app Client ID in Anime data settings first.';
      state.classList.add('warn');
      connectBtn.textContent = 'Connect AniList';
    }
  }

  async function loadPlan(): Promise<void> {
    list.replaceChildren();
    let plan: { writes: Array<{ title: string; status: string; fields: string[] }>; skipped: Array<{ title: string; reason: string }> };
    try {
      plan = await window.sakuga.anilistPlan(media);
    } catch (e) {
      summary.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    const n = plan.writes.length;
    const m = plan.skipped.length;
    summary.textContent =
      `${n} ${n === 1 ? 'title' : 'titles'} will be sent` + (m > 0 ? ` · ${m} left out` : '') + '.';
    for (const w of plan.writes) {
      const li = el('li');
      li.textContent =
        w.title + ' — ' + ((media === 'manga' ? MANGA_STATUS_LABELS[w.status] : STATUS_LABELS[w.status as keyof typeof STATUS_LABELS]) ?? w.status) +
        ((): string => {
          const extra = w.fields.filter((f) => f !== 'status');
          return extra.length > 0 ? ', with ' + extra.join(', ') : '';
        })();
      list.appendChild(li);
    }
    for (const s of plan.skipped) {
      const li = el('li', 'xp-left-out');
      li.textContent = s.title + ' — not written: ' + s.reason;
      list.appendChild(li);
    }
    listFold.hidden = n + m === 0;
    planCount = n;
    updateSend();
  }

  async function onConnect(): Promise<void> {
    if (remote) {
      connectMsg.textContent = 'Connect from the computer running Sakuga.';
      return;
    }
    connectMsg.textContent = 'Opening AniList in your browser…';
    let r: { ok?: boolean; failure?: string; message?: string; redirectUri?: string };
    try {
      r = await window.sakuga.anilistConnect();
    } catch (e) {
      connectMsg.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    if (r && r.ok) {
      connectMsg.textContent = 'Connected. The sign-in stays on this computer only.';
    } else {
      const why = r && r.failure ? r.failure : 'unknown';
      connectMsg.textContent =
        why === 'no-registration'
          ? 'Add your AniList app Client ID in Anime data settings first.'
          : why === 'unregistered-client'
            ? 'AniList does not recognise that Client ID. Check it in Anime data settings.'
            : why === 'no-code'
              ? `The browser never came back. Your AniList app's redirect address must be ${r && r.redirectUri ? r.redirectUri : 'the one shown in Anime data settings'}.`
              : `AniList said: ${(r && r.message) || why}`;
    }
    void loadStatus();
  }

  async function onSend(): Promise<void> {
    const blocked = sendBlocker();
    if (blocked) {
      sendMsg.textContent = blocked;
      return;
    }
    if (sendBtn.disabled) return;
    sendBtn.disabled = true;
    sendMsg.textContent = 'Sending…';
    let r: { ok?: boolean; written?: number; rejected?: Array<{ title: string; message: string }>; rateLimited?: boolean; failure?: string };
    try {
      r = await window.sakuga.anilistWrite(media);
    } catch (e) {
      sendMsg.textContent = e instanceof Error ? e.message : String(e);
      sendBtn.disabled = false;
      return;
    }
    sendBtn.disabled = false;
    if (!r) {
      sendMsg.textContent = 'AniList did not answer. Try again in a moment.';
      return;
    }
    const written = Number(r.written ?? 0);
    const parts = [`Sent ${written} ${written === 1 ? 'title' : 'titles'}.`];
    const rejected = r.rejected ?? [];
    if (rejected.length > 0) {
      parts.push(`${rejected.length} not accepted: ` + rejected.map((x) => `${x.title} (${x.message})`).join('; ') + '.');
    }
    if (r.rateLimited) parts.push('AniList asked to slow down, so the rest was not sent. Send again in a moment.');
    if (r.failure === 'anonymous-schema') parts.push('This Client ID is not allowed to write. Connect again.');
    sendMsg.textContent = parts.join(' ');
  }

  connectBtn.addEventListener('click', () => void onConnect());
  settingsBtn.addEventListener('click', () => {
    location.hash = '#/settings/anime-data';
  });
  sendBtn.addEventListener('click', () => void onSend());

  void loadStatus();
  void loadPlan();
  void root;
  return card;
}
