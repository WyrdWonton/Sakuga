/**
 * Offline banner. Slim strip above the app. Shown when
 * navigator.onLine is false OR the main process observes repeated network
 * failures ('net:degraded'). Hidden on reconnect; a 'sakuga:reconnect'
 * window event lets views refresh rows that failed.
 *
 * Step 3d: on a remote client (phone browser) the banner instead reflects
 * the event-stream state from the remote bridge — the phone cannot see the
 * main process, so the SSE stream IS the connection. It then reads
 * "Cannot reach your computer. Is Sakuga running and awake?" and offers a
 * Retry button; the bridge also reconnects automatically with backoff.
 */
import { onRemoteStreamState, retryRemoteStream } from './remote/boot';
import { onOfflineChange } from './offline/offline-bridge';

export function initOfflineBanner(): void {
  const el = document.createElement('div');
  el.className = 'offline-banner';
  el.id = 'offline-banner';
  el.setAttribute('role', 'status');
  const textEl = document.createElement('span');
  textEl.textContent = 'You are offline. Some features are unavailable.';
  el.appendChild(textEl);
  const retryEl = document.createElement('button');
  retryEl.className = 'offline-retry';
  retryEl.textContent = 'Retry';
  retryEl.hidden = true;
  el.appendChild(retryEl);
  // the banner can be closed; it stays closed until the computer is back
  const closeEl = document.createElement('button');
  closeEl.className = 'offline-close';
  closeEl.type = 'button';
  closeEl.setAttribute('aria-label', 'Close');
  closeEl.title = 'Close';
  closeEl.textContent = '\u00d7';
  el.appendChild(closeEl);
  el.hidden = true;
  document.body.insertBefore(el, document.body.firstChild);

  const isRemote =
    (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;

  let degraded = false;
  let remoteDown = false;
  let shown = false;
  let dismissed = false;
  // (phone): while the banner is visible, publish its height
  // on <body> as --banner-h; the phone CSS adds it as .content top padding
  // so nothing hides under the fixed banner.
  const publishBannerHeight = (): void => {
    if (!shown) {
      document.body.style.removeProperty('--banner-h');
      return;
    }
    requestAnimationFrame(() => {
      document.body.style.setProperty('--banner-h', el.offsetHeight + 'px');
    });
  };
  const update = (): void => {
    const down = isRemote ? remoteDown : !navigator.onLine || degraded;
    if (!down) dismissed = false;
    const shouldShow = down && !dismissed;
    if (shouldShow === shown) return;
    shown = shouldShow;
    el.hidden = !shouldShow;
    document.body.classList.toggle('banner-visible', shouldShow);
    textEl.textContent = isRemote
      ? document.body.classList.contains('is-offline')
        ? 'Your computer cannot be reached. Episodes saved on this phone still play.'
        : 'Cannot reach your computer. Is Sakuga running and awake?'
      : 'You are offline. Some features are unavailable.';
    retryEl.hidden = !isRemote;
    publishBannerHeight();
    if (!shouldShow) window.dispatchEvent(new Event('sakuga:reconnect'));
  };

  retryEl.addEventListener('click', () => {
    retryRemoteStream();
  });
  closeEl.addEventListener('click', () => {
    dismissed = true;
    update();
  });

  if (isRemote) {
    onRemoteStreamState((s) => {
      // only a connection that works clears it. The stream retries
      // while the computer is away, and each try ('connecting') used to hide
      // the banner and the failure show it again: it slid in over and over
      // and the page jittered with it.
      if (s === 'offline') remoteDown = true;
      else if (s === 'online') remoteDown = false;
      update();
    });
  }
  window.sakuga.onNetDegraded((show: boolean) => {
    degraded = show;
    update();
  });
  // the wording follows whether saved items are being served (ui/offline/)
  onOfflineChange(() => {
    if (!shown) return;
    textEl.textContent = document.body.classList.contains('is-offline')
      ? 'Your computer cannot be reached. Episodes saved on this phone still play.'
      : 'Cannot reach your computer. Is Sakuga running and awake?';
    publishBannerHeight();
  });
  window.addEventListener('offline', update);
  window.addEventListener('online', update);
  window.addEventListener('resize', publishBannerHeight);
  update();
}