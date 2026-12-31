// Cache dell'app per l'uso offline; i dati vengono sempre presi freschi quando c'è rete.
const CACHE = "dunkcoach-v18";
const SHELL = ["./", "index.html", "style.css", "app.js", "optimizer.js", "globale.js", "mercato.js", "manifest.webmanifest", "icon-180.png", "icon-512.png"];

self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // rete prima, cache come riserva (così vedi sempre la versione più recente).
  // "no-cache" fa sempre verificare al server se il file è cambiato (GitHub Pages lo terrebbe 10 minuti).
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => {
    const copy = r.clone();
    const key = url.pathname.endsWith("data.json") ? "data.json" : e.request;
    caches.open(CACHE).then(c => c.put(key, copy));
    return r;
  }).catch(() => caches.match(url.pathname.endsWith("data.json") ? "data.json" : e.request)));
});
