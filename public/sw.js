const CACHE = "wapas-mila-v25";
const CORE = [
  "/",
  "/index.html",
  "/about.html",
  "/post.html",
  "/certificate.html",
  "/lost-found.html",
  "/chat.html",
  "/heroes.html",
  "/login.html",
  "/signup.html",
  "/profile.html",
  "/pending.html",
  "/workspace.html",
  "/style.css",
  "/workspace.css",
  "/site.js",
  "/i18n.js",
  "/photo-similarity.js",
  "/geo.js",
  "/push-alerts.js",
  "/manifest.webmanifest",
  "/assets/logo.svg",
  "/assets/icon-192.png",
  "/assets/icon-512.png",
  "/assets/photos/hero-wallet.webp",
  "/assets/photos/hero-wallet-640.webp"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/") || url.pathname === "/api"
      || url.hostname === "apis.google.com" || url.hostname === "accounts.google.com"
      || url.hostname.includes("googleapis.com") || url.hostname.includes("gstatic.com")) return;
  event.respondWith(
    (async () => {
      const cached = await caches.match(event.request, { ignoreSearch: true });
      if (cached) return cached;

      try {
        const response = await fetch(event.request);
        if (response.ok && url.origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, copy));
        }
        return response;
      } catch (error) {
        if (event.request.mode === "navigate") {
          const fallback = await caches.match("/index.html");
          if (fallback) return fallback;
        }
        throw error;
      }
    })()
  );
});
