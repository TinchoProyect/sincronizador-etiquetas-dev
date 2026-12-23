// Service Worker para PWA LAMDA Móvil
const CACHE_NAME = 'lamda-movil-v4-20261223';

self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    // Network-first con fallback a cache
    event.respondWith(
        fetch(event.request).catch(() => caches.match(event.request))
    );
});
