const CACHE = "wapas-mila-v170";
const CORE = [
  "/",
  "/index.html",
  "/pro-plan-logic.js",
  "/qr-matrix.js",
  "/poster-theme-logic.js",
  "/shop-qr-poster.js",
  "/assets/poster/clothes-suit.jpg",
  "/assets/poster/clothes-mens.jpg",
  "/assets/poster/clothes-casual.jpg",
  "/assets/poster/shoes-sneakers.jpg",
  "/assets/poster/shoes-formal.jpg",
  "/assets/poster/shoes-sandals.jpg",
  "/about.html",
  "/contact.html",
  "/post.html",
  "/certificate.html",
  "/lost-found.html",
  "/chat.html",
  "/heroes.html",
  "/community.html",
  "/community.js",
  "/community-board.js",
  "/login.html",
  "/signup.html",
  "/auth-portal-logic.js",
  "/profile.html",
  "/pending.html",
  "/verify-email.html",
  "/verify-email.js",
  "/workspace.html",
  "/style.css",
  "/workspace.css",
  "/site.js",
  "/bell-logic.js",
  "/wm-bell.js",
  "/pwa.js",
  "/support-composer.js",
  "/share-post.js",
  "/feedback-widget.js",
  "/welcome-intro.js",
  "/ai-photo.js",
  "/bazaar-filter.js",
  "/hero-wall-logic.js",
  "/admin-report-logic.js",
  "/lost-found-logic.js",
  "/bazaar-guide.html",
  "/bazaar-guide.js",
  "/bazaar-guide-logic.js",
  "/shop-form-logic.js",
  "/product-specs-logic.js",
  "/nearby-logic.js",
  "/order-location-logic.js",
  "/commission-settlement-logic.js",
  "/manual-payout-ledger-logic.js",
  "/manual-payout-portal.js",
  "/admin-payout-queue.js",
  "/welcome-init.js",
  "/welcome-apply.js",
  "/welcome-feed.js",
  "/welcome-photos.js",
  "/i18n.js",
  "/photo-similarity.js",
  "/geo.js",
  "/location-guard.js",
  "/push-alerts.js",
  "/manifest.webmanifest",
  "/favicon.ico",
  "/assets/logo.svg",
  "/assets/icon-48.png",
  "/assets/icon-96.png",
  "/assets/icon-144.png",
  "/assets/icon-192.png",
  "/assets/icon-512.png",
  "/assets/icon-maskable-512.png",
  "/assets/apple-touch-icon.png",
  "/assets/og-wapas-mila.png",
  "/assets/welcome/scene-1-640.webp",
  "/assets/welcome/scene-2-640.webp",
  "/assets/welcome/scene-3-640.webp",
  "/assets/welcome/scene-4-640.webp",
  "/assets/welcome/scene-5-640.webp"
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

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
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
  if (url.pathname.startsWith("/wm-ops-7x9k")
      || url.pathname === "/admin.html" || url.pathname === "/admin" || url.pathname === "/admin/"
      || url.pathname.startsWith("/admin-portal") || url.pathname.startsWith("/staff-portal")
      || url.pathname === "/admin.js" || url.pathname === "/admin-extras.js" || url.pathname === "/admin-boot.js") return;

  // Always prefer fresh network response so any website updates appear automatically in the installed app;
  // fall back to cache only if offline.
  const isCodeOrDoc = event.request.mode === "navigate"
    || url.pathname === "/"
    || url.pathname.endsWith(".html")
    || url.pathname.endsWith(".js")
    || url.pathname.endsWith(".css")
    || url.pathname.endsWith(".webmanifest");

  event.respondWith(
    (async () => {
      try {
        const netReq = isCodeOrDoc
          ? new Request(event.request, { cache: "no-cache" })
          : event.request;
        const response = await fetch(netReq);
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
    })()
  );
});
