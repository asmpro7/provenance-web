// Offline support. The app shell is cached so Provenance opens without a
// network; your library lives in IndexedDB either way.
//
// Strategy: serve from cache immediately, refresh the copy in the background
// (stale-while-revalidate). Bump CACHE when the shell changes so old files are
// dropped.

const CACHE = 'provenance-shell-v1';
const SHELL = [
  './',
  './index.html',
  './assets/app.css',
  './assets/icon.svg',
  './js/app.js',
  './js/db.js',
  './js/store.js',
  './js/dom.js',
  './js/ui.js',
  './js/detail.js',
  './js/flows.js',
  './js/checkflow.js',
  './js/report.js',
  './js/engine.js',
  './js/check.js',
  './js/doi.js',
  './js/pdftext.js',
  './js/importexport.js',
  './vendor/fflate/fflate.min.js',
  './vendor/pdfjs/pdf.min.mjs',
  './vendor/pdfjs/pdf.worker.min.mjs',
  './manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    const network = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    }).catch(() => null);
    if (cached) return cached;
    const fresh = await network;
    if (fresh) return fresh;
    if (req.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    return new Response('Offline and not cached.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  })());
});
