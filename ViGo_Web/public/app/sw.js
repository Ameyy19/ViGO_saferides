// ViGo passenger app service worker: installable, opens offline (the 112 demo and your emergency card still work).
const CACHE = 'vigo-app-v2';
const SHELL = ['/app/', '/app/app.js', '/app/app.css', '/app/ble.js', '/js/util.js', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/img/favicon.svg', '/app/icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // network first so updates arrive; cache as fallback
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request).then((r) => r || caches.match('/app/'))));
});
