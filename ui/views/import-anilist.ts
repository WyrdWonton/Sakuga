/**
 * Export page: AniList sync and import.
 *
 * - Automatic sync's state (Settings > Anime data turns it on): on/off, the
 *   last write, the last problem.
 * - Import from AniList: the connected account's own lists, or any public list
 *   by username, into the Library (core/anilist/import.ts).
 */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

export function anilistImportCard(): HTMLElement {
  const card = el('section', 'xp-card export-anilist-import');
  const head = el('header', 'xp-card-head');
  head.append(el('h2', 'xp-card-title', 'AniList sync and import'), el('p', 'xp-sub', 'Keep AniList up to date as you watch and read, or bring an AniList list into your library.'));
  card.appendChild(head);

  // ---- automatic sync state ----
  const sync = el('div', 'xp-block');
  sync.appendChild(el('h3', 'xp-block-title', 'Automatic sync'));
  const syncLine = el('p', 'xp-hint', 'Checking…');
  sync.appendChild(syncLine);
  card.appendChild(sync);
  void Promise.all([window.sakuga.anilistAutoSyncStatus(), window.sakuga.anilistStatus().catch(() => null)])
    .then(([st, conn]) => {
      if (!st.enabled) {
        syncLine.textContent = 'Off. Turn it on in Settings > Anime data > Sync progress to AniList automatically.';
        return;
      }
      if (conn && !conn.connected) {
        syncLine.textContent = 'On, but AniList is not connected: connect it in the AniList card on this page.';
        return;
      }
      const parts = ['On.'];
      if (st.lastSyncAt) parts.push(`Last update: ${st.lastTitle ?? 'a title'}, ${ago(st.lastSyncAt)}.`);
      else parts.push('Nothing sent yet this session.');
      if (st.lastError) parts.push(`Last problem: ${st.lastError} (tried again with the next change).`);
      syncLine.textContent = parts.join(' ');
    })
    .catch(() => {
      syncLine.textContent = 'Its state could not be read.';
    });

  // ---- import ----
  const imp = el('div', 'xp-block');
  imp.appendChild(el('h3', 'xp-block-title', 'Import from AniList'));
  const who = el('p', 'xp-hint', '');
  imp.appendChild(who);
  const nameRow = el('label', 'xp-field');
  nameRow.appendChild(el('span', '', 'AniList username'));
  const name = el('input', 'setting-input');
  name.type = 'text';
  name.placeholder = 'Leave empty to use your connected account';
  name.autocomplete = 'off';
  nameRow.appendChild(name);
  imp.appendChild(nameRow);
  const toggles = el('div', 'xp-toggles');
  const box = (label: string, on: boolean): HTMLInputElement => {
    const lab = el('label', 'xp-toggle');
    const b = el('input');
    b.type = 'checkbox';
    b.checked = on;
    lab.append(b, el('span', '', label));
    toggles.appendChild(lab);
    return b;
  };
  const animeBox = box('Anime list', true);
  const mangaBox = box('Manga list', true);
  imp.appendChild(toggles);
  const takeLab = el('label', 'xp-check');
  const take = el('input');
  take.type = 'checkbox';
  take.checked = false;
  takeLab.append(take, el('span', '', 'Also take status and score from AniList for titles already in the library'));
  imp.appendChild(takeLab);
  imp.appendChild(
    el(
      'p',
      'xp-hint',
      'New titles are added with their status, score, notes, dates and progress. Titles already in the library keep their data; their progress moves forward when AniList is ahead.'
    )
  );
  const go = el('button', 'btn-primary', 'Import');
  go.type = 'button';
  const result = el('div', 'xp-done');
  result.setAttribute('role', 'status');
  imp.append(go, result);
  card.appendChild(imp);

  void window.sakuga
    .anilistStatus()
    .then((st) => {
      who.textContent = st.connected
        ? 'Connected to AniList: leave the username empty to import your own lists (private ones too).'
        : 'Not connected: type the username of a public AniList list, or connect AniList on this page first.';
    })
    .catch(() => {});

  go.addEventListener('click', async () => {
    if (!animeBox.checked && !mangaBox.checked) {
      result.textContent = 'Pick the anime list, the manga list, or both.';
      return;
    }
    go.disabled = true;
    result.textContent = 'Importing…';
    try {
      const r = await window.sakuga.anilistImport({
        userName: name.value.trim(),
        anime: animeBox.checked,
        manga: mangaBox.checked,
        takeStatus: take.checked
      });
      result.textContent = r.ok
        ? `Imported ${r.user ? `${r.user}'s list` : 'the list'}: ${r.added} added, ${r.updated} updated, ${r.unchanged} already up to date.`
        : r.error ?? 'The import did not finish.';
      result.classList.toggle('error-text', !r.ok);
    } catch (e) {
      result.textContent = e instanceof Error ? e.message : String(e);
      result.classList.add('error-text');
    } finally {
      go.disabled = false;
    }
  });
  return card;
}
