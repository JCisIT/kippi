// Kippi service worker: works offline after the first load.
// Precache the app shell; any other same-origin file (e.g. helper modules) is cached the first time it loads.
// Strategy: network first, cache when offline. Bump CACHE to force a refresh.
const CACHE = 'kippi-v6';

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/lessons.js',
  './js/rhythm.js',
  './js/clock.js',
  './js/progress.js',
  './js/take.js',
  './js/score.js',
  './js/ears.js',
  './js/music.js',
  './js/music-data.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // one missing file must not break the install
      Promise.all(SHELL.map((url) => cache.add(url).catch(() => {}))),
    ).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k.startsWith('kippi-')).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // dev-only stand-ins are never cached
  if (url.pathname.includes('/dev-stubs/')) return;

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req, { cache: 'no-cache' }) // always ask the server, so updates are never stuck
        .then((res) => {
          if (res && res.ok) cache.put(req.mode === 'navigate' ? './index.html' : req, res.clone()).catch(() => {});
          return res;
        })
        .catch(() => null);
      // network first so fixes show up right away; the cache is for offline
      const res = await network;
      if (res) return res;
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell) return shell;
      }
      return new Response('Offline', { status: 503, statusText: 'Offline' });
    }),
  );
});
