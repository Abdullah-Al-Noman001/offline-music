// Offline Music service worker: keeps the app itself available offline and serves stored
// artwork at real URLs (art/<id>) so the iOS Lock Screen can show it.
const VERSION = 'om-v4'; // change on every release so phones pick up the new files
const SHELL = [
  './', './index.html', './app.css', './app.js', './meta.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never stores old files.
  event.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

function readArt(id) {
  return new Promise((resolve) => {
    let req;
    try { req = indexedDB.open('offline-music'); } catch (e) { resolve(null); return; }
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('art')) { db.close(); resolve(null); return; }
      const get = db.transaction('art', 'readonly').objectStore('art').get(id);
      get.onsuccess = () => {
        db.close();
        const v = get.result;
        resolve(v instanceof Blob ? v : v && v.buf ? new Blob([v.buf], { type: v.type || 'image/jpeg' }) : null);
      };
      get.onerror = () => { db.close(); resolve(null); };
    };
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const rel = url.pathname.slice(scope.pathname.length);

  if (rel.startsWith('art/')) {
    event.respondWith(readArt(decodeURIComponent(rel.slice(4))).then((blob) => blob
      ? new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg', 'Cache-Control': 'no-store' } })
      : fetch(new URL('icons/icon-512.png', scope))));
    return;
  }

  // App shell: answer from the cache immediately (works offline), refresh the cache in the background.
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const key = req.mode === 'navigate' ? './index.html' : req;
    const cached = await cache.match(key, { ignoreSearch: true });
    // A navigation request cannot be copied with new options, so fetch its URL instead.
    const fresh = req.mode === 'navigate' ? new Request(req.url, { cache: 'no-cache' }) : new Request(req, { cache: 'no-cache' });
    const network = fetch(fresh).then((res) => {
      if (res && res.ok && res.type === 'basic') cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { event.waitUntil(network); return cached; }
    return (await network) || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  })());
});
