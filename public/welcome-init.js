// Lightweight instant daily welcome photo initializer (runs in <head> before paint).
(function () {
  var STORAGE_KEY = "wm_daily_welcome_v2";
  var FALLBACK_WELCOME_PHOTOS = [
    {
      src: "assets/welcome/scene-1.webp",
      src640: "assets/welcome/scene-1-640.webp",
      fallbackSrc: "assets/welcome/scene-1.webp",
      fallbackSrc640: "assets/welcome/scene-1-640.webp",
      alt: "Two smiling community members in a sunlit Lahore park returning a leather satchel and keys",
      title: "Find, Buy & Grow Together",
      subtitle: "Lost & Found returns, COD local shopping & verified partner stores",
      source: "local-fallback"
    },
    {
      src: "assets/welcome/scene-buy-shop.jpg",
      src640: "assets/welcome/scene-buy-shop.jpg",
      fallbackSrc: "assets/welcome/scene-buy-shop.jpg",
      fallbackSrc640: "assets/welcome/scene-buy-shop.jpg",
      alt: "A smiling Pakistani customer receiving a Cash on Delivery parcel and green shopping bag from a local shopkeeper",
      title: "Shop Local with Cash on Delivery",
      subtitle: "Order from verified shops with COD, Easypaisa, JazzCash & bank transfer",
      source: "local-fallback"
    },
    {
      src: "assets/welcome/scene-shops-partners.jpg",
      src640: "assets/welcome/scene-shops-partners.jpg",
      fallbackSrc: "assets/welcome/scene-shops-partners.jpg",
      fallbackSrc640: "assets/welcome/scene-shops-partners.jpg",
      alt: "A proud Pakistani shopkeeper inside a bright boutique store confirming an online order on a smartphone",
      title: "Grow Your Shop & Partner Network",
      subtitle: "Free online store, reseller earnings & direct customer orders",
      source: "local-fallback"
    },
    {
      src: "assets/welcome/scene-2.webp",
      src640: "assets/welcome/scene-2-640.webp",
      fallbackSrc: "assets/welcome/scene-2.webp",
      fallbackSrc640: "assets/welcome/scene-2-640.webp",
      alt: "A smartphone, leather wallet, wristwatch, brass keys with a green leather fob, and morning chai on stone",
      title: "Safe & honest recoveries",
      subtitle: "Wallets, phones, watches and keys reunited daily",
      source: "local-fallback"
    },
    {
      src: "assets/welcome/scene-3.webp",
      src640: "assets/welcome/scene-3-640.webp",
      fallbackSrc: "assets/welcome/scene-3.webp",
      fallbackSrc640: "assets/welcome/scene-3-640.webp",
      alt: "A smiling student in a sunny Islamabad campus courtyard returning a forgotten backpack and notebook",
      title: "Campus & neighbourhood trust",
      subtitle: "Students, buyers and local shops helping each other daily",
      source: "local-fallback"
    },
    {
      src: "assets/welcome/scene-4.webp",
      src640: "assets/welcome/scene-4-640.webp",
      fallbackSrc: "assets/welcome/scene-4.webp",
      fallbackSrc640: "assets/welcome/scene-4-640.webp",
      alt: "A helpful cafe owner in Karachi presenting a safely kept wallet and keys across a wooden counter",
      title: "Honest hands everywhere",
      subtitle: "Local cafes and partner shops serving as trusted community hubs",
      source: "local-fallback"
    },
    {
      src: "assets/welcome/scene-5.webp",
      src640: "assets/welcome/scene-5-640.webp",
      fallbackSrc: "assets/welcome/scene-5.webp",
      fallbackSrc640: "assets/welcome/scene-5-640.webp",
      alt: "A joyful homeowner at a sunlit doorway receiving back a lost set of house keys with a green tag",
      title: "Back where it belongs",
      subtitle: "Lost & Found returns, trusted shopping & community growth",
      source: "local-fallback"
    }
  ];

  function cloneFallback() {
    return FALLBACK_WELCOME_PHOTOS.map(function (item) {
      return Object.assign({}, item);
    });
  }

  function utcDateKey(date) {
    var d = date || new Date();
    var y = d.getUTCFullYear();
    var m = String(d.getUTCMonth() + 1).padStart(2, "0");
    var day = String(d.getUTCDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function isSafePhotoUrl(url) {
    if (typeof url !== "string" || !url) return false;
    return /^https:\/\/(?:www\.bing\.com\/th\?|picsum\.photos\/id\/|fastly\.picsum\.photos\/id\/)/.test(url)
      || /^assets\/welcome\/scene-[1-5](?:-640)?\.webp$/.test(url);
  }

  function sanitizePhotoList(list) {
    if (!Array.isArray(list) || list.length < 5) return null;
    var out = [];
    for (var i = 0; i < 5; i++) {
      var raw = list[i];
      var fb = FALLBACK_WELCOME_PHOTOS[i];
      if (!raw || typeof raw !== "object" || !isSafePhotoUrl(raw.src)) return null;
      var src640 = isSafePhotoUrl(raw.src640) ? raw.src640 : raw.src;
      out.push({
        src: raw.src,
        src640: src640,
        fallbackSrc: fb.fallbackSrc,
        fallbackSrc640: fb.fallbackSrc640,
        alt: String(raw.alt || fb.alt).slice(0, 220),
        title: String(raw.title || fb.title).slice(0, 80),
        subtitle: String(raw.subtitle || fb.subtitle).slice(0, 140),
        source: String(raw.source || "online-daily")
      });
    }
    return out;
  }

  function readCachedDaily(todayKey) {
    try {
      if (typeof localStorage === "undefined") return null;
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.dateKey !== todayKey) return null;
      var photos = sanitizePhotoList(parsed.photos);
      if (!photos) return null;
      return {
        dateKey: parsed.dateKey,
        source: parsed.source || "online-daily",
        photos: photos
      };
    } catch {
      return null;
    }
  }

  function writeCachedDaily(dateKey, source, photos) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        dateKey: dateKey,
        source: source,
        photos: photos
      }));
    } catch {
      // Ignore storage quota or private-mode restrictions
    }
  }

  var initialKey = utcDateKey();
  var cached = readCachedDaily(initialKey);
  var WELCOME_PHOTOS = cached ? cached.photos : cloneFallback();
  var feedState = {
    dateKey: initialKey,
    source: cached ? cached.source : "local-fallback",
    inFlight: null
  };

  function getDailyIndex(date) {
    if (feedState.source !== "local-fallback" && !date) {
      return 0;
    }
    var d = date || new Date();
    var utcDay = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
    return ((utcDay % WELCOME_PHOTOS.length) + WELCOME_PHOTOS.length) % WELCOME_PHOTOS.length;
  }

  function getDailyPhoto(date) {
    return WELCOME_PHOTOS[getDailyIndex(date)];
  }

  function srcsetFor(item) {
    if (!item || !item.src) return "";
    if (!item.src640 || item.src640 === item.src) return item.src;
    var smallW = item.src.indexOf("bing.com/") !== -1 ? "800w" : "640w";
    var largeW = item.src.indexOf("bing.com/") !== -1 ? "1366w" : "960w";
    return item.src640 + " " + smallW + ", " + item.src + " " + largeW;
  }

  function markBroken(index) {
    var idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= WELCOME_PHOTOS.length) return null;
    var fb = FALLBACK_WELCOME_PHOTOS[idx];
    if (!fb) return null;
    WELCOME_PHOTOS[idx] = Object.assign({}, fb);
    if (WELCOME_PHOTOS.every(function (item) { return item.source === "local-fallback"; })) {
      feedState.source = "local-fallback";
    }
    writeCachedDaily(feedState.dateKey, feedState.source, WELCOME_PHOTOS);
    return WELCOME_PHOTOS[idx];
  }

  function loadDailyPhotos(options) {
    var opts = options || {};
    var todayKey = utcDateKey();
    if (!opts.force && feedState.dateKey === todayKey && feedState.source !== "local-fallback") {
      return Promise.resolve({ photos: WELCOME_PHOTOS, updated: false, source: feedState.source, dateKey: todayKey });
    }
    if (!opts.force && feedState.inFlight) return feedState.inFlight;
    if (typeof fetch !== "function") {
      return Promise.resolve({ photos: WELCOME_PHOTOS, updated: false, source: feedState.source, dateKey: todayKey });
    }

    feedState.inFlight = fetch("/api/public/welcome-photos", { cache: "default" })
      .then(function (res) {
        if (!res || !res.ok) return null;
        return res.json().catch(function () { return null; });
      })
      .then(function (data) {
        var cleaned = data && data.ok ? sanitizePhotoList(data.photos) : null;
        if (!cleaned) {
          return { photos: WELCOME_PHOTOS, updated: false, source: feedState.source, dateKey: todayKey };
        }
        var changed = false;
        for (var i = 0; i < 5; i++) {
          if (!WELCOME_PHOTOS[i] || WELCOME_PHOTOS[i].src !== cleaned[i].src || WELCOME_PHOTOS[i].title !== cleaned[i].title) {
            changed = true;
            break;
          }
        }
        Array.prototype.splice.apply(WELCOME_PHOTOS, [0, WELCOME_PHOTOS.length].concat(cleaned));
        feedState.dateKey = String(data.dateKey || todayKey);
        feedState.source = String(data.source || "online-daily");
        if (feedState.source !== "local-fallback") {
          writeCachedDaily(feedState.dateKey, feedState.source, WELCOME_PHOTOS);
        }
        return { photos: WELCOME_PHOTOS, updated: changed, source: feedState.source, dateKey: feedState.dateKey };
      })
      .catch(function () {
        return { photos: WELCOME_PHOTOS, updated: false, source: feedState.source, dateKey: todayKey };
      })
      .finally(function () {
        feedState.inFlight = null;
      });

    return feedState.inFlight;
  }

  function preloadHeadImage(href, srcset, sizes) {
    if (!document || !document.head) return;
    var link = document.createElement("link");
    link.rel = "preload";
    link.as = "image";
    link.href = href;
    if (srcset) link.setAttribute("imagesrcset", srcset);
    if (sizes) link.setAttribute("imagesizes", sizes);
    link.setAttribute("fetchpriority", "high");
    document.head.appendChild(link);
  }

  function applyInitial() {
    var daily = getDailyPhoto();
    var heroImg = document.getElementById("heroWelcomeImg");
    if (heroImg && !heroImg.dataset.wmReady) {
      heroImg.dataset.wmReady = "1";
      heroImg.srcset = srcsetFor(daily);
      heroImg.sizes = "(max-width: 900px) 94vw, 600px";
      heroImg.src = daily.src640 || daily.src;
      heroImg.alt = daily.alt;
      heroImg.dataset.sceneKey = getDailyIndex() + "|" + daily.src;
      var t = document.getElementById("heroNoteTitle");
      var s = document.getElementById("heroNoteSubtitle");
      var c = document.getElementById("heroPhotoCaption");
      if (t) t.textContent = daily.title;
      if (s) s.textContent = daily.subtitle;
      if (c) c.textContent = "Daily Spotlight: " + daily.title + " — " + daily.subtitle + ".";
    }
    var authImg = document.getElementById("authWelcomeImg");
    if (authImg && !authImg.dataset.wmReady) {
      authImg.dataset.wmReady = "1";
      authImg.srcset = srcsetFor(daily);
      authImg.sizes = "(max-width: 900px) 100vw, 520px";
      authImg.src = daily.src640 || daily.src;
      authImg.alt = daily.alt;
      authImg.dataset.sceneKey = getDailyIndex() + "|" + daily.src;
      var at = document.getElementById("authPhotoTitle");
      var as = document.getElementById("authPhotoSubtitle");
      if (at) at.textContent = daily.title;
      if (as) as.textContent = daily.subtitle;
    }
  }

  globalThis.WM_WELCOME = {
    photos: WELCOME_PHOTOS,
    getDateKey: function () { return feedState.dateKey; },
    getSource: function () { return feedState.source; },
    getDailyIndex: getDailyIndex,
    getDailyPhoto: getDailyPhoto,
    srcsetFor: srcsetFor,
    markBroken: markBroken,
    loadDailyPhotos: loadDailyPhotos,
    applyInitial: applyInitial
  };

  if (typeof document !== "undefined" && document.head) {
    var today = getDailyPhoto();
    var path = (typeof location !== "undefined" && location.pathname) || "/";
    var isHome = path === "/" || /\/index\.html?$/i.test(path);
    if (isHome) {
      var willShowIntro = true;
      try {
        var rawCycle = localStorage.getItem("wm_intro_cycle_v3") ?? sessionStorage.getItem("wm_intro_cycle_v3");
        if (rawCycle !== null && rawCycle !== "") {
          var rem = Number.parseInt(rawCycle, 10);
          if (Number.isFinite(rem) && rem > 0) willShowIntro = false;
        }
      } catch { willShowIntro = true; }
      if (willShowIntro) {
        preloadHeadImage("assets/aistudio/Gemini_Generated_Image_8db5f01039101c61_d9f20aec.jpeg");
      }
      preloadHeadImage(today.src640 || today.src, srcsetFor(today), "(max-width: 900px) 94vw, 600px");
    } else if (/\/(login|signup)\.html?$/i.test(path)) {
      preloadHeadImage(today.src640 || today.src, srcsetFor(today), "(max-width: 900px) 100vw, 520px");
    }
  }

  if (typeof window !== "undefined" && !window.__wmInstallHookBound) {
    window.__wmInstallHookBound = true;
    window.addEventListener("beforeinstallprompt", function (event) {
      event.preventDefault();
      window.__wmDeferredPrompt = event;
      try { window.dispatchEvent(new CustomEvent("wm-install-ready")); } catch { /* ignore */ }
    });
  }
})();
