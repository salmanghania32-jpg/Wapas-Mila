const CACHE = "wapas-mila-v34";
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
  "/welcome-intro.js",
  "/welcome-photos.js",
  "/i18n.js",
  "/photo-similarity.js",
  "/geo.js",
  "/push-alerts.js",
  "/manifest.webmanifest",
  "/assets/logo.svg",
  "/assets/icon-192.png",
  "/assets/icon-512.png",
  "/src/assets/images/wapas_mila_3d_crest_1796968755428.jpg"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(CORE).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);

  // Never intercept cross-origin requests (Google OAuth, Firebase Auth iframe/popup, Firestore, Storage)
  if (self.location && url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/api" || url.pathname.startsWith("/__/")) return;
  if (url.hostname === "apis.google.com" || url.hostname === "accounts.google.com"
      || url.hostname.includes("googleapis.com") || url.hostname.includes("gstatic.com")
      || url.hostname.includes("firebaseapp.com") || url.hostname.includes("firebaseio.com")) return;

  // Never cache private admin portal pages or scripts
  if (url.pathname === "/wm-ops-7x9k" || url.pathname === "/wm-ops-7x9k.html"
      || url.pathname === "/admin.html" || url.pathname === "/admin-portal" || url.pathname === "/staff-portal"
      || url.pathname === "/admin.js" || url.pathname === "/admin-extras.js") return;

  // Network-first for HTML navigations and app scripts/styles so updates apply immediately without stale auth flows
  const isDynamic = event.request.mode === "navigate"
    || url.pathname.endsWith(".html")
    || url.pathname.endsWith(".js")
    || url.pathname.endsWith(".css");

  event.respondWith(
    (async () => {
      if (isDynamic) {
        try {
          const response = await fetch(event.request);
          if (response.ok && (!self.location || url.origin === self.location.origin)) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
          }
          return response;
        } catch (error) {
          const cached = await caches.match(event.request, { ignoreSearch: true });
          if (cached) return cached;
          if (event.request.mode === "navigate") {
            const fallback = await caches.match("/index.html");
            if (fallback) return fallback;
          }
          throw error;
        }
      }

      const cached = await caches.match(event.request, { ignoreSearch: true });
      if (cached) return cached;

      const response = await fetch(event.request);
      if (response.ok && (!self.location || url.origin === self.location.origin)) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
      }
      return response;
    })()
  );
});
