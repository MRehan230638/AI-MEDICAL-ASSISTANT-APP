const CACHE_NAME = "cliniq-v5";
const ASSETS = ["./", "./index.html", "./styles.css", "./engine.js", "./app.js", "./samples.js", "./manifest.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/auth/")) {
    event.respondWith(fetch(event.request).catch(() => new Response(
      JSON.stringify({ error: "Authentication server is offline." }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    )));
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(() => caches.match(event.request).then((cachedResponse) => cachedResponse || caches.match("./index.html"))))
  );
});
