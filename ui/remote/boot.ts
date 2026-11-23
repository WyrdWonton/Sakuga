/**
 * Remote boot. Loaded as a module BEFORE ui/main.ts.
 *
 * Inside Electron the preload has already set window.sakuga, so this does
 * nothing ("inside Electron nothing changes"). In a plain phone browser
 * window.sakuga is undefined, so this installs the remote bridge (the SAME
 * method surface as the preload) and, when the phone is not yet
 * authenticated, shows the pairing page.
 *
 * The bridge is installed synchronously (no blocking probe) so main.ts can
 * run unchanged; the 401 is detected by a lightweight /api/capabilities
 * probe and by the bridge's own 401 handling, both of which route to the
 * pairing page.
 *
 * The bridge's event-stream state is mirrored here so the offline
 * banner can reflect it ("Cannot reach your computer...") with a Retry
 * button; the bridge itself reconnects automatically with backoff.
 */
import { startNowPlaying } from './now-playing';
import { createRemoteBridge } from './bridge';
import { downloadFile } from './download';
import { renderPairingPage } from './pairing';

/** Connection state of the remote event stream (SSE at /api/events). */
export type RemoteStreamState = 'connecting' | 'online' | 'offline';

import { offlineCapable } from '../offline/store';
import { installOfflineLayer, setOffline } from '../offline/offline-bridge';
import { syncNow } from '../offline/sync';
import { checkPendingPhone, watchPendingPhone } from '../offline/pending';
import { runPhoneRules, watchPhoneRules } from '../offline/keep';

/** does the computer answer within 4 s? (401 = it answers) */
async function quickProbe(): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch('/api/capabilities', { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(t);
    return r.status < 500;
  } catch {
    return false;
  }
}

let pairingShown = false;
let pairingHandle: { destroy(): void } | null = null;
let streamState: RemoteStreamState = 'connecting';
let retryStream: (() => void) | null = null;
const streamListeners = new Set<(s: RemoteStreamState) => void>();

function setStreamState(s: RemoteStreamState): void {
  streamState = s;
  for (const cb of [...streamListeners]) {
    try {
      cb(s);
    } catch {
      /* one bad listener must not break the others */
    }
  }
}

/** Current event-stream state (read once, e.g. at banner init). */
export function remoteStreamState(): RemoteStreamState {
  return streamState;
}

/** Subscribe to event-stream state changes; the current state fires at once. */
export function onRemoteStreamState(cb: (s: RemoteStreamState) => void): void {
  streamListeners.add(cb);
  cb(streamState);
}

/** Force an immediate reconnect (offline banner Retry button). */
export function retryRemoteStream(): void {
  retryStream?.();
}

function showPairing(): void {
  if (pairingShown) return;
  pairingShown = true;
  const root = document.getElementById('app');
  if (!root) return;
  // The desktop layout (sidebar/topbar) is not useful on the pairing screen.
  pairingHandle = renderPairingPage(root, { appName: 'Sakuga' });
}

/**
 * Install the remote bridge when we are not inside Electron. Safe to call
 * more than once; a no-op once window.sakuga exists.
 */
export function ensureRemoteBridge(): void {
  const w = window as unknown as { sakuga?: unknown };
  if (w.sakuga) return; // desktop: preload already provided the bridge

  const bridge = createRemoteBridge({
    onUnauthenticated: () => showPairing(),
    download: downloadFile,
    openWindow: (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    // mirror the stream state for the offline banner and keep a handle
    // that force-reconnects the stream (Retry button).
    onStateChange: (s) => {
      setStreamState(s);
      // the stream dropped: a short check decides whether the
      // computer is gone (offline mode) or this was a hiccup
      if (s === 'offline' && offlineCapable()) void quickProbe().then((ok) => !ok && setOffline(true));
    },
    registerRetry: (fn) => {
      retryStream = fn;
    }
  });

  /*
 * a phone tab that was backgrounded loses its SSE stream more
   * often than not (mobile browsers throttle/freeze it, and a proxy in between
   * times out). Reconnecting on return to the foreground is what makes the page
   * live again without a manual reload - the bridge's silence watchdog covers
   * the case where the tab stays visible but the link goes quiet.
   */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') retryStream?.();
  });
  w.sakuga = bridge;
  // the computer's player, controlled from here
  setTimeout(() => startNowPlaying(), 0);
  // Settings hides its remote panel when the UI runs over the bridge.
  (w as unknown as { sakugaRemote?: boolean }).sakugaRemote = true;

  // the installed phone app works without the computer (HTTPS only:
  // offline storage and the service worker exist on secure pages only).
  if (offlineCapable()) {
    installOfflineLayer(bridge as unknown as Record<string, unknown>, quickProbe, () => {
      retryStream?.();
      void syncNow();
      void checkPendingPhone();
      void runPhoneRules();
    });
    // "Download to this phone" — copy each one when the computer has it
    setTimeout(() => watchPendingPhone(), 0);
    // "Keep on this phone" rules
    setTimeout(() => watchPhoneRules(), 0);
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          // a fresh copy of the app's files whenever the computer answers
          reg.active?.postMessage('refresh-shell');
        })
        .catch(() => {});
    }
  }

  // Probe auth immediately so an unpaired phone sees the pairing page at
  // once instead of waiting for the first data call.
  void (async () => {
    try {
      const res = await fetch('/api/capabilities');
      if (res.status === 401) {
        showPairing();
        return;
      }
      if (res.ok) {
        // Expose the capability flags to the UI.
        const caps = await res.json();
        (w as unknown as { sakuga: Record<string, unknown> }).sakuga
          .capabilities = caps;
        // the computer answers: send what was recorded offline, refresh the copy
        if (offlineCapable()) void syncNow();
      } else if (offlineCapable() && res.status >= 500) {
        setOffline(true); // tailscale serve answers, the app does not
      }
    } catch {
      /* offline: the offline banner handles it */
      if (offlineCapable()) setOffline(true);
    }
  })();
}

// Side-effect entry: index.html loads this module before main.ts.
ensureRemoteBridge();