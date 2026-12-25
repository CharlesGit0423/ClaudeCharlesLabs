// Caches the app shell only. API responses (your financial data) are never cached.
const CACHE = 'shell-v1';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/icon.svg', '/manifest.webmanifest'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', (e) => { if (e.data?.assets) e.waitUntil(caches.open(CACHE).then((c) => Promise.all(e.data.assets.map((u) => c.match(u).then((m) => m || c.add(u)))))); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put('/', copy))); } return r; }).catch(() => caches.match('/')));
  } else if (u.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(e.request).then((m) => m || fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); } return r; })));
  } else e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
self.addEventListener('push', (e) => {
  const m = e.data.json();
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, icon: '/icon-192.png', tag: m.title, data: m, actions: m.pay ? [{ action: 'pay', title: 'Mark paid' }, { action: 'snooze', title: 'Snooze 3 days' }] : [] }));
});
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(self.clients.openWindow(e.notification.data[e.action] || e.notification.data.open)); });
