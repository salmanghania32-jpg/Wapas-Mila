// PWA install: one-tap install where the browser supports it, clear steps everywhere else.
let installPrompt = null;

const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

function markStandalone() {
  const standalone = isStandalone();
  document.documentElement.classList.toggle("is-standalone", standalone);
  if (standalone) {
    document.querySelectorAll("[data-install-app]").forEach(btn => { btn.hidden = true; });
  }
}
markStandalone();
window.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", markStandalone);
if (typeof navigator.getInstalledRelatedApps === "function") {
  navigator.getInstalledRelatedApps().then(apps => {
    if (Array.isArray(apps) && apps.length > 0) {
      document.documentElement.classList.add("is-standalone");
      document.querySelectorAll("[data-install-app]").forEach(btn => { btn.hidden = true; });
    }
  }).catch(() => {});
}

function platformSteps() {
  const ua = navigator.userAgent || "";
  if (/iphone|ipad|ipod/i.test(ua)) {
    return ["Open this site in Safari.", "Tap the Share button.", "Choose “Add to Home Screen”, then tap Add."];
  }
  if (/android/i.test(ua)) {
    return ["Tap the ⋮ menu in Chrome.", "Choose “Install app” or “Add to Home screen”.", "Confirm with Install."];
  }
  return ["Look for the install icon at the right end of the address bar.", "Click it, then choose Install.", "Wapas Mila opens in its own window like a normal app."];
}

function showHelp() {
  if (document.querySelector(".install-overlay")) return;
  const overlay = document.createElement("div");
  overlay.className = "install-overlay";
  overlay.innerHTML =
    '<div class="install-dialog" role="dialog" aria-modal="true" aria-labelledby="installTitle">' +
    '<button class="install-close" type="button" aria-label="Close">&times;</button>' +
    '<img src="assets/icon-192.png" alt="" width="68" height="68">' +
    '<h2 id="installTitle">Install Wapas Mila</h2>' +
    "<p>Add the app to your device for faster access and alerts.</p>" +
    '<ol class="install-steps"></ol>' +
    '<button class="btn btn-block" type="button" data-install-done>Got it</button></div>';
  const list = overlay.querySelector(".install-steps");
  platformSteps().forEach(text => { const li = document.createElement("li"); li.textContent = text; list.appendChild(li); });
  const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = e => { if (e.key === "Escape") close(); };
  overlay.addEventListener("click", e => { if (e.target === overlay || e.target.closest(".install-close,[data-install-done]")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  overlay.querySelector("[data-install-done]").focus();
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
});

export async function installApp() {
  if (!installPrompt) { showHelp(); return; }
  installPrompt.prompt();
  try {
    const choice = await installPrompt.userChoice;
    if (choice?.outcome === "accepted") {
      document.documentElement.classList.add("is-standalone");
      document.querySelectorAll("[data-install-app]").forEach(btn => { btn.hidden = true; });
    }
  } catch { /* ignore */ }
  installPrompt = null;
}

// Delegated, so buttons created later (menu copy, other pages) work too.
document.addEventListener("click", event => {
  if (event.target.closest("[data-install-app]")) { event.preventDefault(); installApp(); }
});

window.addEventListener("appinstalled", () => {
  document.documentElement.classList.add("is-standalone");
  document.querySelectorAll("[data-install-app]").forEach(btn => { btn.hidden = true; });
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
