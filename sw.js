// Offline support: app shell cached, card images cached, API responses network-first with cached fallback.
const V = 'cv-1.3.0';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'api.js', 'match.js', 'scan.js', 'live-worker.js', 'detect.js', 'recognize.js', 'tracker.js', 'fingerprint.js', 'fp/pokemon-v2.bin', 'fp/pokemon-ids-v2.json', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(V + '-shell').then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k.endsWith('-shell') && k !== V + '-shell').map((k) => caches.delete(k))
  )).then(() => self.clients.claim()));
});

const IMG_HOSTS = ['assets.tcgdex.net', 'cards.scryfall.io', 'images.ygoprodeck.com', 'cdn.jsdelivr.net']; // jsdelivr = scanner engine (versioned, never changes)
const API_HOSTS = ['api.tcgdex.net', 'api.scryfall.com', 'db.ygoprodeck.com', 'api.frankfurter.dev', 'open.er-api.com'];

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // big scanner engine never changes: keep it after the first download
  if (url.origin === location.origin && url.pathname.includes('/vendor/')) {
    e.respondWith(caches.open('cv-lib').then(async (c) => { const hit = await c.match(req); if (hit) return hit; const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res; }));
    return;
  }

  // app shell: network first so updates arrive, cache when offline
  if (url.origin === location.origin) {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(V + '-shell').then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
    return;
  }

  // card images: cache first (they never change)
  if (IMG_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open('cv-img').then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') c.put(req, res.clone());
      return res;
    }));
    return;
  }

  // price APIs: network first, fall back to last cached answer when offline
  if (API_HOSTS.includes(url.hostname)) {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open('cv-api').then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.open('cv-api').then((c) => c.match(req)).then((r) => r || Response.error())));
  }
});
