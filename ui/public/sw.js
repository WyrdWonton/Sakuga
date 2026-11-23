/*
 * Sakuga phone app service worker.
 *
 * Keeps the app's own files (the list comes from /offline-manifest.json) so
 * the installed phone app opens when the computer cannot be reached. Pages
 * are network-first (a fresh app when the computer answers), the app's files
 * cache-first. Nothing else is touched: the API, streams, covers and the
 * computer's downloads always go to the network. Saved videos are played by
 * the page itself from the phone's own storage (ui/offline/store.ts).
 */
const SHELL = 'sakuga-shell';
const META = 'sakuga-meta'; // not under the shell prefix (the cleanup deletes those)

async function currentVersion() {
  const c = await caches.open(META);
  const r = await c.match('/__version');
  return r ? r.text() : '';
}

async function refreshShell(force) {
  let man;
  try {
    const r = await fetch('/offline-manifest.json', { cache: 'no-store' });
    if (!r.ok) return false;
    man = await r.json();
  } catch {
    return false;
  }
  if (!man || !Array.isArray(man.files)) return false;
  if (!force && (await currentVersion()) === man.version) return true;
  const next = await caches.open(SHELL + '-' + man.version);
  const files = man.files.filter((f) => typeof f === 'string' && f.startsWith('/'));
  // the page itself under both names the app is opened by
  await next.addAll(['/', ...files]);
  const meta = await caches.open(META);
  await meta.put('/__version', new Response(man.version));
  for (const k of await caches.keys()) {
    if (k.startsWith(SHELL + '-') && k !== SHELL + '-' + man.version) await caches.delete(k);
  }
  return true;
}

async function shellCache() {
  const v = await currentVersion();
  return v ? caches.open(SHELL + '-' + v) : null;
}

self.addEventListener('install', (event) => {
  event.waitUntil(refreshShell(true).finally(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data === 'refresh-shell') event.waitUntil(refreshShell(false));
});

function isShellPath(p) {
  return (
    p.startsWith('/assets/') ||
    p.startsWith('/fonts/') ||
    p.startsWith('/icons/') ||
    p === '/theme-boot.js' ||
    p === '/manifest.webmanifest' ||
    p.endsWith('.js') ||
    p.endsWith('.css')
  );
}

const NEVER = ['/api/', '/proxy/', '/local/', '/cover/', '/mcache/', '/pair', '/offline-manifest.json'];

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER.some((p) => url.pathname.startsWith(p))) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 4000);
          const r = await fetch(req, { signal: ctrl.signal });
          clearTimeout(t);
          return r;
        } catch {
          const c = await shellCache();
          const hit = c && ((await c.match('/index.html')) || (await c.match('/')));
          return hit || new Response('Sakuga is not saved on this phone yet. Open it once while your computer is on.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        }
      })()
    );
    return;
  }

  if (isShellPath(url.pathname)) {
    event.respondWith(
      (async () => {
        const c = await shellCache();
        const hit = c && (await c.match(req, { ignoreSearch: url.pathname.startsWith('/icons/') }));
        if (hit) return hit;
        return fetch(req);
      })()
    );
  }
});
