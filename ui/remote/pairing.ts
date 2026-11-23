/**
 * Remote pairing page.
 *
 * Shown in the phone browser when the app is not yet authenticated
 * (`/api/hello` says pairing is required or a protected call answers 401).
 * A clear, self-contained screen: a 6-digit code input (numeric keypad on
 * phones), a device-label field, error/lockout messages, and automatic
 * handling of a `/pair#<secret>` link from the QR code. On success the page
 * drops the hash and reloads so the app loads normally.
 *
 * DOM-only; no bridge or server imports so it can be loaded standalone.
 */

interface PairResult {
  ok?: boolean;
  error?: string;
}

/** Extract a pairing secret from the URL hash, if present. */
export function secretFromHash(hash: string): string | null {
  const h = hash.replace(/^#/, '');
  // Accept "#<secret>" or "#pair#<secret>" / "#pair=<secret>".
  const m = h.match(/(?:^pair[#=]|^)([0-9a-f]{64})$/i);
  return m ? m[1] : null;
}

/**
 * Render the pairing page into `root` (replacing its contents). Returns a
 * destroy() that removes the page and its listeners.
 */
export function renderPairingPage(
  root: HTMLElement,
  opts: { appName?: string; fetchImpl?: typeof fetch } = {}
): { destroy(): void } {
  const appName = opts.appName ?? 'Sakuga';
  const fetchImpl = opts.fetchImpl ?? fetch;
  root.innerHTML = '';

  const wrap = document.createElement('div');
  wrap.className = 'pairing-page';
  wrap.style.cssText =
    'min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;background:var(--bg);';

  const card = document.createElement('div');
  card.style.cssText =
    'width:100%;max-width:380px;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:28px;color:var(--text);font-family:var(--font-body);';

  const title = document.createElement('h1');
  title.textContent = appName;
  title.style.cssText = 'margin:0 0 4px;font-size:22px;';
  const sub = document.createElement('p');
  sub.textContent = 'Enter the 6-digit code from Settings → Remote access on your computer.';
  sub.style.cssText = 'margin:0 0 20px;font-size:13px;opacity:0.75;';

  const labelField = document.createElement('label');
  labelField.style.cssText = 'display:block;font-size:13px;margin-bottom:14px;';
  const labelText = document.createElement('span');
  labelText.textContent = 'Device name';
  labelText.style.cssText = 'display:block;margin-bottom:6px;opacity:0.75;';
  const labelInput = document.createElement('input');
  labelInput.type = 'text';
  labelInput.placeholder = 'e.g. Phone';
  labelInput.maxLength = 40;
  labelInput.style.cssText =
    'width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--surface-2);color:inherit;font-size:15px;';
  labelField.append(labelText, labelInput);

  const codeField = document.createElement('label');
  codeField.style.cssText = 'display:block;font-size:13px;margin-bottom:18px;';
  const codeLabelText = document.createElement('span');
  codeLabelText.textContent = 'Pairing code';
  codeLabelText.style.cssText = 'display:block;margin-bottom:6px;opacity:0.75;';
  const codeInput = document.createElement('input');
  codeInput.type = 'text';
  codeInput.inputMode = 'numeric';
  codeInput.autocomplete = 'one-time-code';
  codeInput.placeholder = '123456';
  codeInput.maxLength = 6;
  codeInput.style.cssText =
    'width:100%;box-sizing:border-box;padding:12px;font-size:24px;letter-spacing:8px;text-align:center;border-radius:10px;border:1px solid var(--border);background:var(--surface-2);color:inherit;';
  codeField.append(codeLabelText, codeInput);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Pair this device';
  btn.style.cssText =
    'width:100%;padding:12px;border:none;border-radius:10px;background:var(--accent);color:var(--accent-on);font-size:15px;font-weight:600;cursor:pointer;';

  const status = document.createElement('p');
  status.style.cssText = 'min-height:18px;margin:16px 0 0;font-size:13px;color:var(--danger-text);';

  card.append(title, sub, labelField, codeField, btn, status);
  wrap.appendChild(card);
  root.appendChild(wrap);

  let destroyed = false;

  function showError(message: string): void {
    status.textContent = message;
  }

  async function submit(value: string, label: string): Promise<void> {
    btn.disabled = true;
    btn.textContent = 'Pairing…';
    showError('');
    let res: Response;
    try {
      res = await fetchImpl('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value, label })
      });
    } catch {
      showError('Could not reach the computer. Check your connection.');
      btn.disabled = false;
      btn.textContent = 'Pair this device';
      return;
    }
    let body: PairResult = {};
    try {
      body = (await res.json()) as PairResult;
    } catch {
      /* non-JSON */
    }
    if (res.ok && body.ok) {
      // Paired: the server set the auth cookie. Drop the hash (the secret is
      // single-use) and reload so the app loads normally.
      try {
        history.replaceState(null, '', location.pathname + location.search);
      } catch {
        /* ignore */
      }
      window.location.reload();
      return;
    }
    btn.disabled = false;
    btn.textContent = 'Pair this device';
    if (res.status === 429) {
      showError('Too many attempts. Wait a minute and try again.');
    } else if (body.error) {
      showError(body.error);
    } else {
      showError('Pairing failed. Check the code and try again.');
    }
  }

  function onCodeInput(): void {
    // Keep only digits, max 6.
    const cleaned = codeInput.value.replace(/\D/g, '').slice(0, 6);
    if (cleaned !== codeInput.value) codeInput.value = cleaned;
  }

  function onSubmit(): void {
    const value = codeInput.value.trim();
    if (!/^\d{6}$/.test(value)) {
      showError('Enter the 6-digit code.');
      return;
    }
    void submit(value, labelInput.value.trim());
  }

  codeInput.addEventListener('input', onCodeInput);
  btn.addEventListener('click', onSubmit);
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onSubmit();
  });

  // Automatic handling of a /pair#<secret> link from the QR code.
  const secret = secretFromHash(location.hash);
  if (secret) {
    codeInput.value = '(pairing…)';
    codeInput.disabled = true;
    btn.disabled = true;
    btn.textContent = 'Pairing…';
    void submit(secret, labelInput.value.trim() || 'Paired device');
  }

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      codeInput.removeEventListener('input', onCodeInput);
      btn.removeEventListener('click', onSubmit);
      root.innerHTML = '';
    }
  };
}
