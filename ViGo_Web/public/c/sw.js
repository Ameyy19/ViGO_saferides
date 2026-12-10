// ViGo safety-circle alerts (web push). Shows SOS notifications even when the browser is closed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: 'ViGo alert', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'ViGo alert', {
    body: d.body || '', tag: d.tag || 'vigo', renotify: true, requireInteraction: !!d.urgent,
    vibrate: d.urgent ? [400, 150, 400, 150, 800] : [200], icon: '/app/icon-192.png', badge: '/app/icon-192.png', data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow(e.notification.data.url));
});
