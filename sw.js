// sw.js: opens the app without internet, shows push notifications, opens the card when one is tapped.
// Network first, so a new version on GitHub Pages appears on the next load; cache when offline.
const CACHE = 'or-loyalty-v6';
const FILES = [
  './', 'index.html', 'app.js', 'staff.html', 'staff-app.js', 'boot.js', 'styles.css', 'manifest.webmanifest', 'staff.webmanifest',
  'config/defaults.js', 'config/setup-sql.js',
  'core/b64.js', 'core/crypto.js', 'core/dates.js', 'core/device.js', 'core/dom.js', 'core/image.js', 'core/mobile.js', 'core/points.js', 'core/qr.js', 'core/router.js', 'core/session.js',
  'db/idb.js', 'db/migrate.js',
  'repositories/audit.js', 'repositories/catalog.js', 'repositories/device.js', 'repositories/loyalty.js', 'repositories/myCard.js', 'repositories/offers.js', 'repositories/settings.js', 'repositories/staff.js',
  'services/auth.js', 'services/backup.js', 'services/cloud.js', 'services/connect.js', 'services/customerCard.js', 'services/export.js', 'services/loyalty.js', 'services/merge.js', 'services/notify.js', 'services/rules.js', 'services/sync.js',
  'views/admin.js', 'views/customer.js', 'views/setup.js', 'views/shell.js', 'views/staff.js',
  'vendor/qrcode.js', 'vendor/jsQR.js', 'assets/icon.svg', 'assets/icon-192.png', 'assets/icon-512.png',
];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request)
    .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return res; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'OR coffee', {
    body: d.body || '', icon: 'assets/icon-192.png', badge: 'assets/icon-192.png', tag: d.tag || 'offer', data: { url: d.url || '#/card' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = self.registration.scope + (e.notification.data?.url || '#/card');
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => c.url.startsWith(self.registration.scope));
    if (w) { await w.focus(); return w.navigate(target).catch(() => {}); }
    return self.clients.openWindow(target);
  })());
});
