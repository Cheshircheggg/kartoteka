// Офлайн: файлы приложения отдаём из кэша и тихо обновляем в фоне (новая версия — со следующего запуска).
// Библиотеки расшифровки с jsdelivr (версии зафиксированы) — кэш навсегда. Модель Whisper кэширует сама библиотека.
const CACHE = 'kartoteka-v1';
const CORE = ['./', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'vendor/fflate.js',
  'whisper-worker.js', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = url.origin === location.origin;
  if (!own && url.hostname !== 'cdn.jsdelivr.net') return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: own });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (hit) { if (own) net.catch(() => {}); return hit; }
    return net;
  }));
});
