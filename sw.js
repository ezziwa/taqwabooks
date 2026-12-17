// App-shell caching tuned for slow / unreliable mobile data:
// the cached copy is served instantly, and refreshed in the background.
const CACHE = "taqwa-cashbook-v7";
const FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./assets/fonts/fraunces-latin-400-700.woff2",
  "./assets/fonts/instrument-sans-latin-400-700.woff2"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/api/" || url.pathname.startsWith("/api/")) return;

  const key = req.mode === "navigate" ? "./index.html" : req;
  event.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(key, { ignoreSearch: true });
      const refresh = fetch(req.mode === "navigate" ? url.pathname : req, { cache: "no-cache" })
        .then(res => { if (res && res.ok) cache.put(key, res.clone()); return res; })
        .catch(() => null);
      if (cached) { event.waitUntil(refresh); return cached; }
      return (await refresh) || (await cache.match("./index.html")) || Response.error();
    })
  );
});
