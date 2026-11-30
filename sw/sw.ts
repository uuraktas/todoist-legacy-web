// Service worker: precaches the app shell (cache-first). Never touches API traffic: requests to
// other origins (api.todoist.com) are not intercepted at all, so responses are never cached here.
declare const __PRECACHE__: string[];
declare const __VERSION__: string;

/* eslint-disable @typescript-eslint/no-explicit-any */
const sw = self as any;
const PREFIX = 'todoist-legacy-web-';
const OLD_PREFIXES = [PREFIX, 'todoist-lite-']; // earlier name of the app
const CACHE = PREFIX + __VERSION__;

sw.addEventListener('install', (event: any) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(__PRECACHE__.map((p) => new Request(p, { cache: 'reload' }))))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener('activate', (event: any) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && OLD_PREFIXES.some((p) => k.indexOf(p) === 0)).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('fetch', (event: any) => {
  const req: Request = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== sw.location.origin) return; // API and anything foreign: straight to network

  if (req.mode === 'navigate') {
    // App shell: serve the cached index.html (works offline); fall back to network if missing.
    event.respondWith(
      caches.open(CACHE).then((c) => c.match('index.html')).then((hit) => hit || fetch(req)),
    );
    return;
  }
  event.respondWith(
    caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true })).then((hit) => hit || fetch(req)),
  );
});
