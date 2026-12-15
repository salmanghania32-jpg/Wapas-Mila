import { auth, API_BASE } from "./firebase-config.js";

const CACHE_KEY = "wm_detected_loc_v1";
const SESSION_KEY = "wm_loc_verified_session_v1";
const CACHE_FRESH_MS = 6 * 60 * 60 * 1000;
const SESSION_FRESH_MS = 15 * 60 * 1000;
const GATE_ID = "wmLocationGate";
let lastOptions = { requireLocation: true, onUpdate: null };
let verifyPromise = null;

export function getCachedLocation() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function saveCachedLocation(location) {
  if (!location || (!location.city && !location.country)) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      city: location.city || "",
      area: location.area || "",
      province: location.province || "",
      country: location.country || "",
      detectedAt: location.detectedAt || Date.now(),
      source: location.source || ""
    }));
  } catch { /* ignore storage quota errors */ }
}

function getSessionVerification() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Number.isFinite(parsed.at) || Date.now() - parsed.at > SESSION_FRESH_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveSessionVerification(data) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      at: Date.now(),
      vpnDetected: Boolean(data?.vpnDetected),
      cfCountry: data?.cfCountry || ""
    }));
  } catch { /* ignore */ }
}

function clearSessionVerification() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}

export function formatDetectedLocation(loc) {
  if (!loc || typeof loc !== "object") return "Not detected yet (Turn ON Location)";
  const parts = [loc.area, loc.city, loc.province, loc.country].filter(Boolean);
  if (!parts.length) return "Location detected";
  const badge = loc.source === "gps_geocoded" ? "Live GPS" : "Verified GPS";
  return `${parts.join(", ")} (${badge})`;
}

async function queryGeoPermission() {
  try {
    if (!navigator.permissions?.query) return "prompt";
    const status = await Promise.race([
      navigator.permissions.query({ name: "geolocation" }),
      new Promise(resolve => setTimeout(() => resolve(null), 300))
    ]);
    return status?.state || "prompt";
  } catch {
    return "prompt";
  }
}

function requestBrowserPosition() {
  return new Promise(resolve => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ coords: null, geoError: "unsupported" });
      return;
    }
    let settled = false;
    const finish = payload => {
      if (settled) return;
      settled = true;
      clearTimeout(guardTimer);
      resolve(payload);
    };
    const guardTimer = setTimeout(() => finish({ coords: null, geoError: "timeout" }), 3700);
    navigator.geolocation.getCurrentPosition(
      pos => {
        finish({
          coords: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy
          },
          geoError: ""
        });
      },
      err => {
        let geoError = "unavailable";
        if (err?.code === 1) geoError = "denied";
        else if (err?.code === 3) geoError = "timeout";
        finish({ coords: null, geoError });
      },
      { enableHighAccuracy: false, timeout: 3500, maximumAge: 300000 }
    );
  });
}

function closeGate() {
  const gate = document.getElementById(GATE_ID);
  if (gate) gate.remove();
  document.documentElement.classList.remove("wm-loc-locked");
}

function renderGate({ mode, reason, onRetry }) {
  let gate = document.getElementById(GATE_ID);
  if (!gate) {
    gate = document.createElement("div");
    gate.id = GATE_ID;
    gate.className = "wm-loc-gate";
    gate.setAttribute("role", "dialog");
    gate.setAttribute("aria-modal", "true");
    gate.setAttribute("aria-labelledby", "wmLocGateTitle");
    document.body.appendChild(gate);
  }
  document.documentElement.classList.add("wm-loc-locked");
  gate.replaceChildren();

  const card = document.createElement("div");
  card.className = `wm-loc-gate-card ${mode === "vpn" ? "is-vpn" : "is-gps"}`;

  const badge = document.createElement("span");
  badge.className = "wm-loc-gate-badge";
  badge.textContent = mode === "vpn" ? "VPN / Proxy Blocked" : "Location Required";

  const title = document.createElement("h2");
  title.id = "wmLocGateTitle";
  title.textContent = mode === "vpn"
    ? "VPN / Proxy Detected — Turn Off VPN to Continue"
    : "Location Must Be Turned ON";

  const lead = document.createElement("p");
  lead.className = "wm-loc-gate-lead";
  lead.textContent = mode === "vpn"
    ? "Please disconnect your VPN, proxy, or Tor connection to protect Wapas Mila members and verify your real Pakistani city."
    : "Wapas Mila requires live device Location (GPS) to be turned ON so your city is verified and safe handovers can work.";

  const detail = document.createElement("p");
  detail.className = "wm-loc-gate-reason";
  if (mode === "vpn") {
    detail.textContent = reason || "VPN band karein aur dobara check karein (Turn off VPN and click re-check).";
  } else {
    detail.textContent = reason === "denied"
      ? "Location permission is blocked in your browser settings. Allow Location access for this site (lock icon -> Location -> Allow), then tap Retry."
      : "Location permission on karein taake aapka city detect ho sake (Turn ON GPS / Location in your browser, then tap Retry).";
  }

  const actions = document.createElement("div");
  actions.className = "wm-loc-gate-actions";

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "wm-loc-gate-btn";
  retryBtn.textContent = mode === "vpn" ? "Re-check Network & Location" : "Enable Location & Retry";
  retryBtn.addEventListener("click", async () => {
    retryBtn.disabled = true;
    retryBtn.textContent = "Checking...";
    try {
      await onRetry();
    } finally {
      if (document.body.contains(retryBtn)) {
        retryBtn.disabled = false;
        retryBtn.textContent = mode === "vpn" ? "Re-check Network & Location" : "Enable Location & Retry";
      }
    }
  });

  if (mode !== "vpn") {
    const checkBtn = document.createElement("button");
    checkBtn.type = "button";
    checkBtn.className = "wm-loc-gate-btn-ghost";
    checkBtn.textContent = "Check Again";
    checkBtn.addEventListener("click", async () => {
      checkBtn.disabled = true;
      try { await onRetry(); } finally { checkBtn.disabled = false; }
    });
    actions.append(retryBtn, checkBtn);
  } else {
    actions.append(retryBtn);
  }

  card.append(badge, title, lead, detail, actions);
  gate.append(card);
}

function emitResult(opts, result) {
  try { opts.onUpdate?.(result); } catch { /* ignore listener errors */ }
  try { window.dispatchEvent(new CustomEvent("wm:location-updated", { detail: result })); } catch { /* ignore */ }
  return result;
}

async function performLiveVerify(opts, permissionState, cachedLoc) {
  let coords = null;
  let geoError = "";

  if (opts.requireLocation || permissionState === "granted") {
    const res = await requestBrowserPosition();
    coords = res.coords;
    geoError = res.geoError;
    if (geoError === "denied") permissionState = "denied";
    else if (coords) permissionState = "granted";
  }

  const headers = { "Content-Type": "application/json" };
  try {
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
  } catch { /* ignore token error */ }

  let timezone = "";
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch { /* ignore */ }

  let data = null;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const fetchTimer = controller ? setTimeout(() => controller.abort(), 3800) : null;
  try {
    const response = await fetch(`${API_BASE}/api/location/verify`, {
      method: "POST",
      headers,
      signal: controller?.signal,
      body: JSON.stringify({
        ...(coords ? { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy } : {}),
        timezone,
        permissionState
      })
    });
    data = await response.json().catch(() => null);
  } catch {
    data = null;
  } finally {
    if (fetchTimer) clearTimeout(fetchTimer);
  }

  const vpnDetected = Boolean(data?.vpnDetected);
  const hasFreshCached = Boolean(
    cachedLoc && (cachedLoc.city || cachedLoc.country)
    && Number.isFinite(cachedLoc.detectedAt)
    && Date.now() - cachedLoc.detectedAt < 24 * 60 * 60 * 1000
    && geoError !== "denied"
  );
  const location = data?.location || (hasFreshCached ? cachedLoc : null);
  if (data?.location) saveCachedLocation(data.location);
  if (data && !vpnDetected) saveSessionVerification(data);
  else if (vpnDetected) clearSessionVerification();

  if (vpnDetected) {
    renderGate({
      mode: "vpn",
      reason: data?.vpnReason || "VPN or proxy network detected.",
      onRetry: () => refreshLocationVerification(opts)
    });
  } else if (opts.requireLocation && (!location || (geoError && !hasFreshCached))) {
    renderGate({
      mode: "gps",
      reason: geoError || (data?.permissionRequired ? "denied" : "unavailable"),
      onRetry: () => refreshLocationVerification(opts)
    });
  } else {
    closeGate();
  }

  return emitResult(opts, {
    ok: !vpnDetected && (!opts.requireLocation || Boolean(location)),
    vpnDetected,
    vpnReason: data?.vpnReason || "",
    cfCountry: data?.cfCountry || "",
    location,
    permissionState,
    geoError
  });
}

async function runLocationVerify(options = {}) {
  if (new URLSearchParams(location.search).get("preview") === "1") {
    return { ok: true, skipped: true, vpnDetected: false, location: null };
  }
  const opts = { force: false, ...lastOptions, ...options };
  lastOptions = opts;

  const cached = getCachedLocation();
  const hasFreshLoc = Boolean(
    cached && (cached.city || cached.country)
    && Number.isFinite(cached.detectedAt)
    && Date.now() - cached.detectedAt < CACHE_FRESH_MS
  );
  const permissionState = await queryGeoPermission();
  const sessionVerify = getSessionVerification();

  if (!opts.force && hasFreshLoc && permissionState !== "denied") {
    closeGate();
    const fastResult = emitResult(opts, {
      ok: true,
      vpnDetected: false,
      vpnReason: "",
      cfCountry: sessionVerify?.cfCountry || "",
      location: cached,
      permissionState,
      geoError: "",
      cached: true
    });
    if (sessionVerify && !sessionVerify.vpnDetected) {
      return fastResult;
    }
    // Refresh in background without blocking the user on mobile
    performLiveVerify(opts, permissionState, cached).catch(() => {});
    return fastResult;
  }

  return performLiveVerify(opts, permissionState, cached);
}

export function initLocationVpnGuard(options = {}) {
  lastOptions = { requireLocation: true, onUpdate: null, ...options };
  if (new URLSearchParams(location.search).get("preview") === "1") {
    return Promise.resolve({ ok: true, skipped: true, vpnDetected: false, location: null });
  }
  if (!verifyPromise) {
    verifyPromise = runLocationVerify(lastOptions).finally(() => {
      verifyPromise = null;
    });
  }
  return verifyPromise;
}

export function refreshLocationVerification(options = {}) {
  clearSessionVerification();
  lastOptions = { ...lastOptions, ...options, force: true };
  verifyPromise = runLocationVerify(lastOptions).finally(() => {
    verifyPromise = null;
  });
  return verifyPromise;
}
