// PWA install: automatic mobile prompt + one-tap install + never shows again once installed.
let installPrompt = window.__wmDeferredPrompt || null;
const DISMISS_KEY = "wm_install_dismiss_at";
const INSTALLED_KEY = "wm_app_installed";
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

function isMarkedInstalled() {
  try {
    return localStorage.getItem(INSTALLED_KEY) === "1";
  } catch {
    return false;
  }
}

function markAppInstalled() {
  try {
    localStorage.setItem(INSTALLED_KEY, "1");
  } catch { /* ignore */ }
  document.documentElement.classList.add("is-standalone");
  hideInstallUI();
}

const isAppInstalled = () => isStandalone() || isMarkedInstalled();

const isAuthFormPage = () => {
  const p = String(location.pathname || "").toLowerCase();
  return p.endsWith("/login.html") || p.endsWith("/signup.html") || p.endsWith("/verify-email.html");
};

const isMobileBrowser = () => {
  const ua = navigator.userAgent || "";
  return window.matchMedia?.("(max-width: 860px)")?.matches
    || window.matchMedia?.("(pointer: coarse)")?.matches
    || /android|iphone|ipad|ipod|mobile/i.test(ua);
};

const isInAppBrowser = () => /FBAN|FBAV|Instagram|WhatsApp|Line\/|MicroMessenger/i.test(navigator.userAgent || "");

function hideInstallUI() {
  document.querySelectorAll("[data-install-app]").forEach(btn => { btn.hidden = true; });
  removeMobileInstallBar();
}

function markStandalone() {
  const standalone = isStandalone();
  if (standalone) {
    markAppInstalled();
  } else {
    document.documentElement.classList.toggle("is-standalone", isMarkedInstalled());
    if (isMarkedInstalled()) hideInstallUI();
  }
}
markStandalone();
window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", markStandalone);
if (typeof navigator.getInstalledRelatedApps === "function") {
  navigator.getInstalledRelatedApps().then(apps => {
    if (Array.isArray(apps) && apps.length > 0) {
      markAppInstalled();
    }
  }).catch(() => {});
}

function wasRecentlyDismissed() {
  try {
    const raw = Number(localStorage.getItem(DISMISS_KEY) || "0");
    return raw > 0 && (Date.now() - raw) < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

function saveDismissed() {
  try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* ignore */ }
}

function platformSteps() {
  const ua = navigator.userAgent || "";
  if (isInAppBrowser()) {
    if (/iphone|ipad|ipod/i.test(ua)) {
      return [
        "Safari / Share icon par tap karein.",
        "Yeh page Safari mein kholein.",
        "Share → “Add to Home Screen” par tap kar ke install karein."
      ];
    }
    return [
      "Top corner par ⋮ menu par tap karein.",
      "“Open in Chrome” select karein.",
      "Phir “Install App” par tap kar ke 1-tap install karein."
    ];
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return [
      "Yeh website Safari mein kholein.",
      "Neeche Share button (arrow wala icon) dabayein.",
      "“Add to Home Screen” chun kar Add par tap karein."
    ];
  }
  if (/android/i.test(ua)) {
    return [
      "Chrome ke top-right ⋮ menu par tap karein.",
      "“Install app” ya “Add to Home screen” par tap karein.",
      "Install dabate hi Wapas Mila mobile app ban jayegi."
    ];
  }
  return [
    "Browser address bar ke right side par Install icon par click karein.",
    "Install confirm karein.",
    "Wapas Mila apni alag app window mein khulegi aur auto update rahegi."
  ];
}

function showHelp() {
  if (document.querySelector(".install-overlay")) return;
  const overlay = document.createElement("div");
  overlay.className = "install-overlay";
  overlay.innerHTML =
    '<div class="install-dialog" role="dialog" aria-modal="true" aria-labelledby="installTitle">' +
    '<button class="install-close" type="button" aria-label="Close">&times;</button>' +
    '<img src="assets/icon-192.png" alt="Wapas Mila app icon" width="68" height="68">' +
    '<h2 id="installTitle">Install Wapas Mila App</h2>' +
    "<p>Apne mobile ki home screen par install karein — tez khulegi aur khud update hogi.</p>" +
    '<ol class="install-steps"></ol>' +
    '<button class="btn btn-block" type="button" data-install-done>Theek hai</button></div>';
  const list = overlay.querySelector(".install-steps");
  platformSteps().forEach(text => {
    const li = document.createElement("li");
    li.textContent = text;
    list.appendChild(li);
  });
  const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = e => { if (e.key === "Escape") close(); };
  overlay.addEventListener("click", e => {
    if (e.target === overlay || e.target.closest(".install-close,[data-install-done]")) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  overlay.querySelector("[data-install-done]")?.focus();
}

function syncInstallButtonsCopy() {
  const ready = Boolean(installPrompt);
  const barSub = document.getElementById("wmInstallBarSub");
  if (barSub) {
    barSub.textContent = ready
      ? "1-tap install · Bilkul muft"
      : (/iphone|ipad|ipod/i.test(navigator.userAgent || "")
          ? "Share → Add to Home Screen"
          : "Tez, asaan aur bilkul muft");
  }
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  window.__wmDeferredPrompt = event;
  syncInstallButtonsCopy();
  if (isMobileBrowser() && !isAppInstalled() && !wasRecentlyDismissed() && !isAuthFormPage()) {
    window.setTimeout(mountMobileInstallBar, 300);
  }
});

window.addEventListener("wm-install-ready", () => {
  if (window.__wmDeferredPrompt) {
    installPrompt = window.__wmDeferredPrompt;
    syncInstallButtonsCopy();
    if (isMobileBrowser() && !isAppInstalled() && !wasRecentlyDismissed() && !isAuthFormPage()) {
      window.setTimeout(mountMobileInstallBar, 300);
    }
  }
});

export async function installApp() {
  if (isAppInstalled()) {
    hideInstallUI();
    return true;
  }
  const promptEvt = installPrompt || window.__wmDeferredPrompt;
  if (!promptEvt) {
    showHelp();
    return false;
  }
  promptEvt.prompt();
  try {
    const choice = await promptEvt.userChoice;
    if (choice?.outcome === "accepted") {
      markAppInstalled();
      return true;
    }
  } catch { /* ignore */ }
  installPrompt = null;
  window.__wmDeferredPrompt = null;
  syncInstallButtonsCopy();
  return false;
}

// Delegated click handler so any Install button works immediately
document.addEventListener("click", event => {
  if (event.target.closest("[data-install-app]")) {
    event.preventDefault();
    installApp();
  }
});

window.addEventListener("appinstalled", () => {
  markAppInstalled();
});

// ---------- Auto Mobile Download / Install App Bar ----------
function removeMobileInstallBar() {
  document.getElementById("wmMobileInstallBar")?.remove();
  document.body?.classList.remove("has-wm-install-bar");
}

function mountMobileInstallBar() {
  if (!document.body) return;
  if (isAppInstalled() || !isMobileBrowser() || wasRecentlyDismissed() || isAuthFormPage()) return;
  if (document.body.classList.contains("admin") || location.pathname.includes("wm-ops-7x9k")) return;
  if (document.getElementById("wmMobileInstallBar")) {
    syncInstallButtonsCopy();
    return;
  }

  const bar = document.createElement("aside");
  bar.id = "wmMobileInstallBar";
  bar.className = "wm-install-bar";
  if (document.body.classList.contains("ws-body")) {
    bar.classList.add("above-ws-nav");
  }
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Download Wapas Mila mobile app");
  bar.innerHTML =
    '<img class="wm-install-bar-icon" src="/assets/icon-96.png?v=2028" alt="Wapas Mila" width="38" height="38">' +
    '<div class="wm-install-bar-copy">' +
      '<strong>Wapas Mila App</strong>' +
      '<span id="wmInstallBarSub">1-tap install · Tez aur bilkul muft</span>' +
    '</div>' +
    '<button type="button" class="wm-install-bar-cta" data-install-app>Install</button>' +
    '<button type="button" class="wm-install-bar-close" aria-label="Close install prompt">&times;</button>';

  bar.querySelector(".wm-install-bar-close")?.addEventListener("click", () => {
    saveDismissed();
    bar.classList.remove("is-visible");
    window.setTimeout(removeMobileInstallBar, 220);
  });

  document.body.appendChild(bar);
  document.body.classList.add("has-wm-install-bar");
  syncInstallButtonsCopy();
  requestAnimationFrame(() => bar.classList.add("is-visible"));
}

function scheduleAutoInstallPrompt() {
  if (isAppInstalled() || !isMobileBrowser() || wasRecentlyDismissed() || isAuthFormPage()) return;
  const curtain = document.getElementById("wmIntroCurtain");
  if (curtain && !curtain.hidden && !curtain.classList.contains("is-leaving")) {
    let shown = false;
    const revealAfterCurtain = () => {
      if (shown) return;
      shown = true;
      observer.disconnect();
      window.setTimeout(mountMobileInstallBar, 450);
    };
    const observer = new MutationObserver(() => {
      if (curtain.hidden || curtain.classList.contains("is-leaving")) {
        revealAfterCurtain();
      }
    });
    observer.observe(curtain, { attributes: true, attributeFilter: ["hidden", "class"] });
    window.setTimeout(() => {
      if (curtain.hidden || curtain.classList.contains("is-leaving")) revealAfterCurtain();
    }, 5200);
    return;
  }
  window.setTimeout(mountMobileInstallBar, 1000);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", scheduleAutoInstallPrompt, { once: true });
} else {
  scheduleAutoInstallPrompt();
}

// ---------- Internet Status Banner & Live App Auto-Update ----------
function syncOnlineUI() {
  const online = navigator.onLine !== false;
  let banner = document.getElementById("wmOfflineBanner");
  if (!online) {
    if (!banner && document.body) {
      banner = document.createElement("div");
      banner.id = "wmOfflineBanner";
      banner.className = "wm-offline-bar";
      banner.setAttribute("role", "status");
      banner.textContent = "No internet connection — Reconnect to load live posts, photos & chat.";
      document.body.appendChild(banner);
    }
  } else {
    banner?.remove();
  }
}

window.addEventListener("online", syncOnlineUI);
window.addEventListener("offline", syncOnlineUI);
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", syncOnlineUI, { once: true });
} else {
  syncOnlineUI();
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloadingForUpdate = false;

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloadingForUpdate) return;
      const p = String(location.pathname || "").toLowerCase();
      if (p.endsWith("/login.html") || p.endsWith("/signup.html") || p.endsWith("/verify-email.html") || p.endsWith("/post.html")) {
        return;
      }
      try {
        const last = Number(sessionStorage.getItem("wm_sw_reloaded_at") || "0");
        if (last && (Date.now() - last) < 10000) return;
        sessionStorage.setItem("wm_sw_reloaded_at", String(Date.now()));
      } catch { /* ignore */ }
      reloadingForUpdate = true;
      window.location.reload();
    });

    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
      .then(reg => {
        if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              worker.postMessage({ type: "SKIP_WAITING" });
            }
          });
        });

        const checkUpdate = () => {
          if (navigator.onLine !== false) reg.update().catch(() => {});
        };
        checkUpdate();
        window.setInterval(checkUpdate, 5 * 60 * 1000);
        window.addEventListener("online", checkUpdate);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") checkUpdate();
        });
      })
      .catch(() => {});
  });
}
