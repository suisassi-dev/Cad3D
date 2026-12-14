// Sagoma service worker — funzionamento offline (cache-first)
const CACHE = 'sagoma-mxn79cvt';
const FILES = ["./","index.html","manifest.webmanifest","pdf.worker.min.mjs","manifold.wasm","icons/icon-180.png","icons/icon-192.png","icons/icon-512.png","dist/app.js","dist/chunk-4TLYZSSK.js","dist/chunk-RR2FX6OW.js","dist/chunk-XDBTKO7P.js"];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).then(res => {
    if (res.ok && new URL(e.request.url).origin === location.origin) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); }
    return res;
  }).catch(() => caches.match('index.html'))));
});
