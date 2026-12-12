// Lightweight instant daily welcome photo initializer (runs in <head> before paint).
(function () {
  var WELCOME_PHOTOS = [
    {
      src: "assets/welcome/scene-1.webp",
      src640: "assets/welcome/scene-1-640.webp",
      alt: "Two smiling community members in a sunlit Lahore park returning a leather satchel and keys",
      title: "Every item has a way home",
      subtitle: "Trusted community returns across Pakistan"
    },
    {
      src: "assets/welcome/scene-2.webp",
      src640: "assets/welcome/scene-2-640.webp",
      alt: "A smartphone, leather wallet, wristwatch, brass keys with a green leather fob, and morning chai on stone",
      title: "Safe & honest recoveries",
      subtitle: "Wallets, phones, watches and keys reunited daily"
    },
    {
      src: "assets/welcome/scene-3.webp",
      src640: "assets/welcome/scene-3-640.webp",
      alt: "A smiling student in a sunny Islamabad campus courtyard returning a forgotten backpack and notebook",
      title: "Campus & neighbourhood trust",
      subtitle: "Students and neighbours helping each other out"
    },
    {
      src: "assets/welcome/scene-4.webp",
      src640: "assets/welcome/scene-4-640.webp",
      alt: "A helpful cafe owner in Karachi presenting a safely kept wallet and keys across a wooden counter",
      title: "Honest hands everywhere",
      subtitle: "Local cafes and shops helping return lost essentials"
    },
    {
      src: "assets/welcome/scene-5.webp",
      src640: "assets/welcome/scene-5-640.webp",
      alt: "A joyful homeowner at a sunlit doorway receiving back a lost set of house keys with a green tag",
      title: "Back where it belongs",
      subtitle: "Small acts of honesty that brighten someone's day"
    }
  ];

  function getDailyIndex(date) {
    var d = date || new Date();
    var utcDay = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
    return ((utcDay % WELCOME_PHOTOS.length) + WELCOME_PHOTOS.length) % WELCOME_PHOTOS.length;
  }

  function getDailyPhoto(date) {
    return WELCOME_PHOTOS[getDailyIndex(date)];
  }

  function srcsetFor(item) {
    return item.src640 ? (item.src640 + " 640w, " + item.src + " 960w") : item.src;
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
      var t = document.getElementById("heroNoteTitle");
      var s = document.getElementById("heroNoteSubtitle");
      var c = document.getElementById("heroPhotoCaption");
      if (t) t.textContent = daily.title;
      if (s) s.textContent = daily.subtitle;
      if (c) c.textContent = "Demo Spotlight: " + daily.title + " — " + daily.subtitle + ".";
    }
    var authImg = document.getElementById("authWelcomeImg");
    if (authImg && !authImg.dataset.wmReady) {
      authImg.dataset.wmReady = "1";
      authImg.srcset = srcsetFor(daily);
      authImg.sizes = "(max-width: 900px) 100vw, 520px";
      authImg.src = daily.src640 || daily.src;
      authImg.alt = daily.alt;
      var at = document.getElementById("authPhotoTitle");
      var as = document.getElementById("authPhotoSubtitle");
      if (at) at.textContent = daily.title;
      if (as) as.textContent = daily.subtitle;
    }
  }

  globalThis.WM_WELCOME = {
    photos: WELCOME_PHOTOS,
    getDailyIndex: getDailyIndex,
    getDailyPhoto: getDailyPhoto,
    srcsetFor: srcsetFor,
    applyInitial: applyInitial
  };

  if (typeof document !== "undefined" && document.head) {
    var today = getDailyPhoto();
    var path = (typeof location !== "undefined" && location.pathname) || "/";
    var isHome = path === "/" || /\/index\.html?$/i.test(path);
    if (isHome) {
      preloadHeadImage("assets/welcome/crest-3d.webp?v=2");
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
