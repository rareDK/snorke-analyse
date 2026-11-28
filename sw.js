// Offline-cache. __BUILD__ udskiftes ved udgivelse, så hver udgivelse får sin egen cache.
const CACHE = 'snorke-__BUILD__';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'detector.js', 'worklet.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Netværk først, cache som reserve. cache: 'no-cache' får browseren til altid at spørge
// GitHub om filen er ændret (i stedet for at bruge sin egen kopi i op til 10 min).
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((r) => {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request)),
  );
});
