// Cad3D service worker — offline con aggiornamenti affidabili
// - pagina e codice app: rete prima (con timeout), cache solo se offline
// - altri file (wasm, worker PDF, icone): cache, riscaricati a ogni nuova versione
const CACHE = 'cad3d-mxp5isv1';
const FILES = ["./","index.html","manifest.webmanifest","pdf.worker.min.mjs","manifold.wasm","icons/icon-180.png","icons/icon-192.png","icons/icon-512.png","dist/app.js","dist/chunk-4TLYZSSK.js","dist/chunk-RR2FX6OW.js","dist/chunk-XDBTKO7P.js"];
self.addEventListener('install', e => {
  // cache:'reload' salta la cache HTTP del browser (GitHub Pages: max-age 10 min)
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => (k.startsWith('sagoma-') || k.startsWith('cad3d-')) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });
const fresh = req => /\/(index\.html)?$|\.html$|\/dist\/app\.js$|\.webmanifest$/.test(new URL(req.url).pathname) || req.mode === 'navigate';
function networkFirst(req) {
  return new Promise(resolve => {
    let done = false; const fallback = () => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'));
    const t = setTimeout(() => { if (!done) fallback().then(r => { if (r && !done) { done = true; resolve(r); } }); }, 4000);
    fetch(req, { cache: 'no-cache' }).then(res => {
      if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
      if (!done) { done = true; clearTimeout(t); resolve(res); }
    }).catch(() => fallback().then(r => { if (!done) { done = true; clearTimeout(t); resolve(r || Response.error()); } }));
  });
}
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (fresh(req)) { e.respondWith(networkFirst(req)); return; }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(r => r || fetch(req).then(res => {
    if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
    return res;
  })));
});
