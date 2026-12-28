// PWA install: one-tap install + automatic mobile download prompt + live auto-update with internet.
let installPrompt = window.__wmDeferredPrompt || null;
const DISMISS_KEY = "wm_install_dismiss_at";
const DISMISS_TTL_MS = 12 * 60 * 60 * 1000;

const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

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
  document.documentElement.classList.toggle("is-standalone", standalone);
  if (standalone) hideInstallUI();
}
markStandalone();
window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", markStandalone);
if (typeof navigator.getInstalledRelatedApps === "function") {
  navigator.getInstalledRelatedApps().then(apps => {
    if (Array.isArray(apps) && apps.length > 0) {
      document.documentElement.classList.add("is-standalone");
      hideInstallUI();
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
        "Tap the Safari / Share icon at the bottom or top corner.",
        "Open this page in Safari.",
        "Tap Share → “Add to Home Screen” to install Wapas Mila."
      ];
    }
    return [
      "Tap the ⋮ menu in the top corner of this in-app browser.",
      "Choose “Open in Chrome” (or your main browser).",
      "Tap “Install App” for one-tap installation on your phone."
    ];
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return [
      "Open this website in Safari (at the bottom/top bar).",
      "Tap the Share button (square with arrow pointing up).",
      "Scroll down, tap “Add to Home Screen”, then tap Add."
    ];
  }
  if (/android/i.test(ua)) {
    return [
      "Tap the ⋮ menu in the top-right corner of Chrome.",
      "Choose “Install app” or “Add to Home screen”.",
      "Tap Install — Wapas Mila updates automatically whenever you are online."
    ];
  }
  return [
    "Look for the Install icon at the right end of your browser address bar.",
    "Click it and confirm Install.",
    "Wapas Mila opens in its own app window and stays synced online."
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
    "<p>Install on your phone home screen for one-tap access, full-screen view and automatic live updates.</p>" +
    '<ol class="install-steps"></ol>' +
    '<button class="btn btn-block" type="button" data-install-done>Got it</button></div>';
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
      ? "One-tap install · Always live & auto-updated"
      : (/iphone|ipad|ipod/i.test(navigator.userAgent || "")
          ? "Add to Home Screen · Fast mobile app view"
          : "Install on your phone · Fast & auto-updated");
  }
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  window.__wmDeferredPrompt = event;
  syncInstallButtonsCopy();
});

window.addEventListener("wm-install-ready", () => {
  if (window.__wmDeferredPrompt) {
    installPrompt = window.__wmDeferredPrompt;
    syncInstallButtonsCopy();
  }
});

export async function installApp() {
  const promptEvt = installPrompt || window.__wmDeferredPrompt;
  if (!promptEvt) {
    showHelp();
    return false;
  }
  promptEvt.prompt();
  try {
    const choice = await promptEvt.userChoice;
    if (choice?.outcome === "accepted") {
      document.documentElement.classList.add("is-standalone");
      hideInstallUI();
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
  document.documentElement.classList.add("is-standalone");
  hideInstallUI();
});

// ---------- Auto Mobile Download / Install App Bar ----------
function removeMobileInstallBar() {
  document.getElementById("wmMobileInstallBar")?.remove();
  document.body?.classList.remove("has-wm-install-bar");
}

function mountMobileInstallBar() {
  if (!document.body) return;
  if (isStandalone() || !isMobileBrowser() || wasRecentlyDismissed()) return;
  if (document.body.classList.contains("admin") || location.pathname.includes("wm-ops-7x9k")) return;
  if (document.getElementById("wmMobileInstallBar")) return;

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
      '<span id="wmInstallBarSub">Install for fast access &amp; auto updates</span>' +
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
  if (isStandalone() || !isMobileBrowser() || wasRecentlyDismissed()) return;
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
