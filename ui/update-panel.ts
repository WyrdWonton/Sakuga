/**
 * Updates: the row in Settings > General, and a notice when the
 * start-up check finds a new version. The computer only: a phone uses the
 * computer's copy of the app, so there is nothing to update there.
 */
import type { UpdateStatus } from '../shared/updates';
import { flashMessage } from './toast';

const isRemote = (): boolean => (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;

function words(s: UpdateStatus): string {
  switch (s.state) {
    case 'unsupported':
      return s.reason;
    case 'checking':
      return 'Checking for updates…';
    case 'none':
      return `Sakuga ${s.current} is the newest version.`;
    case 'available':
      return `Sakuga ${s.latest} is available (you have ${s.current}).`;
    case 'downloading':
      return `Downloading Sakuga ${s.latest ?? ''}… ${s.percent}%`;
    case 'ready':
      return `Sakuga ${s.latest} is ready. Restart to finish updating; your library and downloads stay as they are.`;
    case 'error':
      return s.error || 'The update check failed.';
    default:
      return `You have Sakuga ${s.current}.`;
  }
}

/** The Updates row: status words and the one button that fits. */
export function updateRow(): HTMLElement | null {
  if (isRemote() || typeof window.sakuga.updateStatus !== 'function') return null;
  const row = document.createElement('div');
  row.className = 'setting-row update-row';
  const block = document.createElement('div');
  block.className = 'setting-label-block';
  const label = document.createElement('div');
  label.className = 'setting-label';
  label.textContent = 'Updates';
  const hint = document.createElement('div');
  hint.className = 'setting-hint update-words';
  hint.setAttribute('role', 'status');
  block.append(label, hint);
  const bar = document.createElement('div');
  bar.className = 'xp-progress update-progress';
  const fill = document.createElement('div');
  fill.className = 'xp-progress-fill';
  bar.appendChild(fill);
  block.appendChild(bar);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-primary update-btn';
  row.append(block, btn);

  let cur: UpdateStatus | null = null;
  const paint = (s: UpdateStatus): void => {
    cur = s;
    hint.textContent = words(s);
    bar.hidden = s.state !== 'downloading';
    fill.style.width = `${s.percent}%`;
    btn.hidden = s.state === 'unsupported';
    btn.disabled = s.state === 'checking' || s.state === 'downloading';
    btn.textContent =
      s.state === 'available' ? 'Download update' : s.state === 'ready' ? 'Restart and update' : s.state === 'downloading' ? 'Downloading…' : s.state === 'checking' ? 'Checking…' : 'Check for updates';
  };
  btn.addEventListener('click', () => {
    const s = cur;
    if (!s) return;
    if (s.state === 'available') void window.sakuga.updateDownload().then(paint);
    else if (s.state === 'ready') void window.sakuga.updateInstall();
    else void window.sakuga.updateCheck().then(paint);
  });
  void window.sakuga.updateStatus().then(paint).catch(() => {});
  const off = window.sakuga.onUpdateStatus((s) => {
    if (!row.isConnected) {
      off();
      return;
    }
    paint(s);
  });
  return row;
}

/** A notice once per run when a new version is found or ready. */
export function watchForUpdates(): void {
  if (isRemote() || typeof window.sakuga.onUpdateStatus !== 'function') return;
  let told = '';
  window.sakuga.onUpdateStatus((s) => {
    const key = `${s.state}:${s.latest}`;
    if (key === told) return;
    if (s.state === 'available') {
      told = key;
      flashMessage(`Sakuga ${s.latest} is available.`, false, {
        label: 'Update',
        onClick: () => void window.sakuga.updateDownload()
      });
    } else if (s.state === 'ready') {
      told = key;
      flashMessage(`Sakuga ${s.latest} is ready.`, false, {
        label: 'Restart',
        onClick: () => void window.sakuga.updateInstall()
      });
    }
  });
}
