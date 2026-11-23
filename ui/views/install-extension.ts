/**
 * Install-from-URL warning flow.
 *
 * Multi-stage dialog; the extension code is NEVER loaded or executed
 * before the final confirmation:
 *   1. Red danger screen, plain language, deliberate "I understand, continue".
 *   2. Preview: URL entered, final raw URL, size, SHA-256, full source in a
 *      read-only monospace viewer (textContent, never executed) plus
 *      heuristic warning chips.
 *   3. Final: checkbox + typed INSTALL, Install disabled until both.
 */
import type { ExtensionPreview } from '../../shared/ipc';

const HEURISTICS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'child_process', re: /\bchild_process\b/ },
  { label: "require('fs')/fs.", re: /require\(['"]fs['"]\)|\bfs\./ },
  { label: 'eval(', re: /eval\(/ },
  { label: 'new Function', re: /new\s+Function/ },
  { label: 'process.env', re: /process\.env/ },
  { label: "require('os')", re: /require\(['"]os['"]\)/ },
  { label: 'net/dgram', re: /\bnet\b|\bdgram\b/ },
  { label: 'electron', re: /\belectron\b/ },
  { label: 'shell', re: /\bshell\b/ },
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function metaRow(label: string, value: string): HTMLElement {
  const row = el('div', 'inst-meta-row');
  const k = el('div', 'inst-meta-key small');
  k.textContent = label;
  const v = el('div', 'inst-meta-val small');
  v.textContent = value;
  row.appendChild(k);
  row.appendChild(v);
  return row;
}

export function openInstallDialog(onInstalled: () => void): void {
  const overlay = el('div', 'install-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const header = el('div', 'more-header');
  const title = el('div', 'more-title');
  title.textContent = 'Install extension from URL';
  header.appendChild(title);
  const closeBtn = el('button', 'btn-ghost');
  closeBtn.textContent = 'Close';
  header.appendChild(closeBtn);

  const body = el('div', 'more-body inst-body');
  const status = el('div', 'inst-status small');

  // ---- stage 1: danger screen ----
  const danger = el('div', 'inst-stage');
  const panel = el('div', 'inst-danger');
  const dh = el('h3');
  dh.textContent = 'Warning: extensions run with full access';
  panel.appendChild(dh);
  const lines = [
    'Extensions are real programs that run inside Sakuga with the same access to your computer as Sakuga itself.',
    'A malicious extension could read or delete your files, steal accounts or data, or use the network without you noticing.',
    'Sakuga cannot verify that an extension is safe. Only install extensions from authors you personally trust. If you are unsure, don\u2019t.',
  ];
  for (const line of lines) {
    const p = el('p');
    p.textContent = line;
    panel.appendChild(p);
  }
  danger.appendChild(panel);

  const urlRow = el('div', 'inst-url-row');
  const urlInput = document.createElement('input');
  urlInput.className = 'setting-input';
  urlInput.type = 'text';
  urlInput.placeholder = 'https://example.com/extension.js';
  urlInput.spellcheck = false;
  urlRow.appendChild(urlInput);

  const dangerBtns = el('div', 'inst-btns');
  const continueBtn = el('button', 'btn-primary');
  continueBtn.textContent = 'I understand, continue';
  continueBtn.disabled = true;
  dangerBtns.appendChild(continueBtn);
  danger.appendChild(urlRow);
  danger.appendChild(dangerBtns);

  // ---- stage 2: preview ----
  const preview = el('div', 'inst-stage');
  preview.hidden = true;
  const previewRows = el('div', 'inst-meta');
  preview.appendChild(previewRows);
  const srcLabel = el('div', 'inst-src-label small');
  srcLabel.textContent = 'Source code';
  preview.appendChild(srcLabel);
  const src = el('pre', 'inst-source');
  preview.appendChild(src);
  const chips = el('div', 'inst-chips');
  chips.hidden = true;
  const chipsNote = el('div', 'inst-chips-note small');
  chipsNote.hidden = true;
  chipsNote.textContent = 'Heuristic only, not a safety guarantee.';
  preview.appendChild(chips);
  preview.appendChild(chipsNote);
  const previewBtns = el('div', 'inst-btns');
  const nextBtn = el('button', 'btn-primary');
  nextBtn.textContent = 'Next';
  previewBtns.appendChild(nextBtn);
  preview.appendChild(previewBtns);

  // ---- stage 3: final confirmation ----
  const final = el('div', 'inst-stage');
  final.hidden = true;
  const checkRow = el('label', 'inst-check-row');
  const check = document.createElement('input');
  check.type = 'checkbox';
  checkRow.appendChild(check);
  const checkText = el('span');
  checkText.textContent = 'I have read the code or trust its author, and accept the risk';
  checkRow.appendChild(checkText);
  final.appendChild(checkRow);
  const typeRow = el('div', 'inst-type-row');
  const typeInput = document.createElement('input');
  typeInput.className = 'setting-input';
  typeInput.type = 'text';
  typeInput.placeholder = 'Type INSTALL to confirm';
  typeInput.spellcheck = false;
  typeRow.appendChild(typeInput);
  final.appendChild(typeRow);
  const finalBtns = el('div', 'inst-btns');
  const installBtn = el('button', 'btn-primary');
  installBtn.textContent = 'Install';
  installBtn.disabled = true;
  finalBtns.appendChild(installBtn);
  final.appendChild(finalBtns);

  body.appendChild(status);
  body.appendChild(danger);
  body.appendChild(preview);
  body.appendChild(final);
  overlay.appendChild(header);
  overlay.appendChild(body);

  let previewData: ExtensionPreview | null = null;

  function show(stage: HTMLElement): void {
    for (const s of [danger, preview, final]) s.hidden = s !== stage;
    status.textContent = '';
    body.scrollTop = 0;
  }

  function close(): void {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') close();
  }

  function updateDanger(): void {
    continueBtn.disabled = urlInput.value.trim().length === 0;
  }
  urlInput.addEventListener('input', updateDanger);

  function updateFinal(): void {
    installBtn.disabled = !check.checked || typeInput.value !== 'INSTALL';
  }
  check.addEventListener('change', updateFinal);
  typeInput.addEventListener('input', updateFinal);

  async function fetchPreview(): Promise<void> {
    show(preview);
    previewRows.innerHTML = '';
    src.textContent = '';
    chips.innerHTML = '';
    chips.hidden = true;
    chipsNote.hidden = true;
    status.textContent = 'Fetching\u2026';
    let data: ExtensionPreview;
    try {
      data = await window.sakuga.installExtensionPreview(urlInput.value.trim());
    } catch (err) {
      show(danger);
      status.textContent = err instanceof Error ? err.message : String(err);
      return;
    }
    previewData = data;
    previewRows.appendChild(metaRow('URL entered', data.sourceUrl));
    previewRows.appendChild(metaRow('Final URL', data.rawUrl));
    previewRows.appendChild(metaRow('File size', data.size + ' bytes'));
    previewRows.appendChild(metaRow('SHA-256', data.sha256));
    src.textContent = data.source;
    const hits = HEURISTICS.filter((h) => h.re.test(data.source));
    if (hits.length > 0) {
      chips.hidden = false;
      for (const h of hits) {
        const chip = el('span', 'inst-chip');
        chip.textContent = h.label;
        chips.appendChild(chip);
      }
      chipsNote.hidden = false;
    }
  }

  async function doInstall(): Promise<void> {
    if (!previewData) return;
    installBtn.disabled = true;
    status.textContent = 'Installing\u2026';
    try {
      await window.sakuga.installExtensionConfirm({
        sourceUrl: previewData.sourceUrl,
        rawUrl: previewData.rawUrl,
        sha256: previewData.sha256,
        fileContents: previewData.source,
      });
      close();
      onInstalled();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : String(err);
      installBtn.disabled = false;
    }
  }

  continueBtn.addEventListener('click', () => {
    void fetchPreview();
  });
  closeBtn.addEventListener('click', close);
  nextBtn.addEventListener('click', () => show(final));
  installBtn.addEventListener('click', () => {
    void doInstall();
  });
  overlay.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  urlInput.focus();
}
