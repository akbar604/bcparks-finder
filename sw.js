// Network-first service worker: always tries for fresh data, falls back to the last copy offline.
const CACHE = 'bcpf-v1';
const SHELL = ['./', 'index.html', 'app.js', 'scripts/lib.mjs', 'manifest.json', 'icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.github.com') return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && (url.origin === location.origin || url.hostname === 'raw.githubusercontent.com')) {
          const copy = res.clone();
          const key = url.origin + url.pathname; // ignore cache-busting query
          caches.open(CACHE).then((c) => c.put(key, copy));
        }
        return res;
      })
      .catch(() => caches.match(url.origin + url.pathname).then((r) => r || caches.match(e.request))),
  );
});
