import { auth, API_BASE } from "./firebase-config.js";

const CACHE_KEY = "wm_detected_loc_v1";
const SESSION_KEY = "wm_loc_verified_session_v1";
const CACHE_FRESH_MS = 6 * 60 * 60 * 1000;
const SESSION_FRESH_MS = 15 * 60 * 1000;
const GATE_ID = "wmLocationGate";
let lastOptions = { requireLocation: false, allowDismiss: true, onUpdate: null };
let verifyPromise = null;
let permissionWatcherStarted = false;
let permissionStatusRef = null;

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
      district: location.district || "",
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
  if (!loc || typeof loc !== "object") return "Not detected yet (Tap Turn ON Location)";
  const distPart = loc.district && String(loc.district).toLowerCase() !== String(loc.city || "").toLowerCase()
    ? `Dist. ${loc.district}`
    : "";
  const parts = [loc.area, loc.city, distPart, loc.province, loc.country].filter(Boolean);
  if (!parts.length) return "Location detected";
  const badge = loc.source === "gps_geocoded" ? "Live GPS" : loc.source === "network_ip" ? "Auto City" : "Verified GPS";
  return `${parts.join(", ")} (${badge})`;
}

async function queryGeoPermission() {
  try {
    if (!navigator.permissions?.query) return "prompt";
    const status = await Promise.race([
      navigator.permissions.query({ name: "geolocation" }),
      new Promise(resolve => setTimeout(() => resolve(null), 300))
    ]);
    if (status && !permissionWatcherStarted) {
      permissionWatcherStarted = true;
      permissionStatusRef = status;
      status.onchange = () => {
        if (status.state === "granted") {
          closeGate();
          refreshLocationVerification({
            ...lastOptions,
            requireLocation: false,
            showPromptOnError: false,
            highAccuracy: true
          }).catch(() => {});
        }
      };
    }
    return status?.state || "prompt";
  } catch {
    return "prompt";
  }
}

export function startLocationPermissionWatcher(onGranted) {
  queryGeoPermission().then(state => {
    if (state === "granted" && typeof onGranted === "function") {
      onGranted();
    } else if (permissionStatusRef && typeof onGranted === "function") {
      const prev = permissionStatusRef.onchange;
      permissionStatusRef.onchange = () => {
        if (typeof prev === "function") prev();
        if (permissionStatusRef?.state === "granted") {
          onGranted();
        }
      };
    }
  }).catch(() => {});
}

/**
 * Invokes navigator.geolocation.getCurrentPosition SYNCHRONOUSLY so user-gesture
 * chains on Safari / iOS / Android Chrome trigger the native prompt in 1 click.
 */
export function requestBrowserPosition({ highAccuracy = false, timeoutMs = 4500 } = {}) {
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
    const guardTimer = setTimeout(() => finish({ coords: null, geoError: "timeout" }), timeoutMs + 400);
    try {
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
        {
          enableHighAccuracy: Boolean(highAccuracy),
          timeout: timeoutMs,
          maximumAge: highAccuracy ? 60000 : 300000
        }
      );
    } catch {
      finish({ coords: null, geoError: "unavailable" });
    }
  });
}

function closeGate() {
  const gate = document.getElementById(GATE_ID);
  if (gate) gate.remove();
  document.documentElement.classList.remove("wm-loc-locked");
}

function buildStepsList(mode, reason) {
  const steps = document.createElement("ol");
  steps.className = "wm-loc-steps";
  const items = mode === "vpn"
    ? [
      "VPN / Proxy app ko OFF karein (Disconnect VPN).",
      "Normal mobile data ya Wi-Fi connect rakhein.",
      "Neeche 'Re-check Network & Location' dabayein."
    ]
    : reason === "denied"
      ? [
        "Browser bar mein lock / site settings icon par tap karein → Location → Allow.",
        "Phone ki Settings se Location (GPS) ON karein.",
        "Jaise hi aap Allow karenge, website KHUD auto-detect kar legi (refresh ki zaroorat nahi!)."
      ]
      : [
        "Neeche 'Turn ON Location (1-Click)' dabayein — browser khud permission maangay ga.",
        "Popup par 'Allow' chunein — City, Province aur Area auto-fill ho jayenge.",
        "Agar phone GPS band hai to notification panel se Location ON kar dein."
      ];
  for (const text of items) {
    const li = document.createElement("li");
    li.textContent = text;
    steps.appendChild(li);
  }
  return steps;
}

function renderGate({ mode, reason, onRetry, allowDismiss = true }) {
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

  // Start watching permission live so the moment user switches Block -> Allow, gate auto-closes!
  if (mode !== "vpn") {
    queryGeoPermission().catch(() => {});
  }

  const card = document.createElement("div");
  card.className = `wm-loc-gate-card ${mode === "vpn" ? "is-vpn" : "is-gps"}`;

  const top = document.createElement("div");
  top.className = "wm-loc-gate-top";
  const iconWrap = document.createElement("span");
  iconWrap.className = "wm-loc-gate-icon";
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.innerHTML = mode === "vpn"
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6l-7-3Z"/><path d="M12 8v4m0 4h.01"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>`;
  const badge = document.createElement("span");
  badge.className = "wm-loc-gate-badge";
  badge.textContent = mode === "vpn" ? "VPN / Proxy Blocked" : reason === "denied" ? "Auto-Listening" : "1-Click Location";
  top.append(iconWrap, badge);

  const title = document.createElement("h2");
  title.id = "wmLocGateTitle";
  title.textContent = mode === "vpn"
    ? "VPN / Proxy Band Karein"
    : reason === "denied"
      ? "Browser Settings Se Allow Karein (Auto-On)"
      : "Apni Location ON Karein (1-Click)";

  const lead = document.createElement("p");
  lead.className = "wm-loc-gate-lead";
  lead.textContent = mode === "vpn"
    ? "Wapas Mila members ki safety aur asli Pakistani city verify karne ke liye please apna VPN / proxy disconnect karein."
    : reason === "denied"
      ? "Security rules ki wajah se browser 'Blocked' permission ko website khud nahi badal sakti — bas ek baar lock icon se Allow karein, uske baad website khud hi GPS ON aur auto-fill kar legi."
      : "Ek click se browser aur device GPS permission ON karein — taake aapka shehar aur area post banate waqt khud fill ho jaye.";

  const detail = document.createElement("p");
  detail.className = "wm-loc-gate-reason";
  if (mode === "vpn") {
    detail.textContent = reason || "VPN ya proxy network detect hua hai. Band karein aur dobara check karein.";
  } else if (reason === "denied") {
    detail.textContent = "Website background mein intezar kar rahi hai — Allow karte hi yeh popup khud band hoga aur location auto-fill ho jayegi.";
  } else if (reason === "unsupported") {
    detail.textContent = "Yeh browser location support nahi karta. Chrome ya Safari use karein, ya city khud likh dein.";
  } else if (reason === "timeout") {
    detail.textContent = "GPS signal abhi nahi mila. Phone ki Location (GPS) ON karein aur button dobara dabayein — ya city manually select karein.";
  } else {
    detail.textContent = "Exact ghar ka address kabhi public nahi hota — sirf city aur qareebi area detect hota hai.";
  }

  const steps = buildStepsList(mode, reason);

  const actions = document.createElement("div");
  actions.className = "wm-loc-gate-actions";

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "wm-loc-gate-btn";
  retryBtn.textContent = mode === "vpn" ? "Re-check Network & Location" : "Turn ON Location (1-Click)";
  retryBtn.addEventListener("click", () => {
    const geoPromise = mode === "vpn"
      ? null
      : requestBrowserPosition({ highAccuracy: true, timeoutMs: 10000 });
    retryBtn.disabled = true;
    retryBtn.textContent = mode === "vpn" ? "Checking..." : "Waiting for GPS...";
    Promise.resolve(onRetry(geoPromise)).finally(() => {
      if (document.body.contains(retryBtn)) {
        retryBtn.disabled = false;
        retryBtn.textContent = mode === "vpn" ? "Re-check Network & Location" : "Turn ON Location (1-Click)";
      }
    });
  });
  actions.append(retryBtn);

  if (allowDismiss && mode !== "vpn") {
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wm-loc-gate-btn-ghost";
    closeBtn.textContent = "Continue & Fill Manually";
    closeBtn.addEventListener("click", closeGate);
    actions.append(closeBtn);
  }

  card.append(top, title, lead, detail, steps, actions);
  gate.append(card);
}

function emitResult(opts, result) {
  try { opts.onUpdate?.(result); } catch { /* ignore listener errors */ }
  try { window.dispatchEvent(new CustomEvent("wm:location-updated", { detail: result })); } catch { /* ignore */ }
  return result;
}

async function performLiveVerify(opts, permissionState, cachedLoc, prestartedGeoPromise = null) {
  let coords = null;
  let geoError = "";

  if (prestartedGeoPromise) {
    const res = await prestartedGeoPromise;
    coords = res.coords;
    geoError = res.geoError;
    if (geoError === "denied") permissionState = "denied";
    else if (coords) permissionState = "granted";
  } else if (opts.requireLocation || permissionState === "granted") {
    const res = await requestBrowserPosition({ highAccuracy: Boolean(opts.highAccuracy), timeoutMs: opts.highAccuracy ? 10000 : 4500 });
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
  const fetchTimer = controller ? setTimeout(() => controller.abort(), 5000) : null;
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
      allowDismiss: false,
      onRetry: geoPromise => refreshLocationVerification(opts, geoPromise)
    });
  } else if (opts.requireLocation && (!location || (geoError && !hasFreshCached))) {
    renderGate({
      mode: "gps",
      reason: geoError || (data?.permissionRequired ? "denied" : "unavailable"),
      allowDismiss: opts.allowDismiss !== false,
      onRetry: geoPromise => refreshLocationVerification(opts, geoPromise)
    });
  } else if (opts.showPromptOnError && geoError) {
    renderGate({
      mode: "gps",
      reason: geoError,
      allowDismiss: true,
      onRetry: geoPromise => refreshLocationVerification({ ...opts, requireLocation: false, showPromptOnError: true, allowDismiss: true }, geoPromise)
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
    coords,
    permissionState,
    geoError
  });
}

async function runLocationVerify(options = {}, prestartedGeoPromise = null) {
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
  if (prestartedGeoPromise) {
    return performLiveVerify(opts, "prompt", cached, prestartedGeoPromise);
  }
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
    performLiveVerify(opts, permissionState, cached).catch(() => {});
    return fastResult;
  }

  return performLiveVerify(opts, permissionState, cached);
}

export function initLocationVpnGuard(options = {}) {
  lastOptions = { requireLocation: false, allowDismiss: true, onUpdate: null, ...options };
  if (new URLSearchParams(location.search).get("preview") === "1") {
    return Promise.resolve({ ok: true, skipped: true, vpnDetected: false, location: null });
  }
  queryGeoPermission().catch(() => {});
  if (!verifyPromise) {
    verifyPromise = runLocationVerify(lastOptions).finally(() => {
      verifyPromise = null;
    });
  }
  return verifyPromise;
}

export function refreshLocationVerification(options = {}, prestartedGeoPromise = null) {
  clearSessionVerification();
  lastOptions = { ...lastOptions, ...options, force: true };
  verifyPromise = runLocationVerify(lastOptions, prestartedGeoPromise).finally(() => {
    verifyPromise = null;
  });
  return verifyPromise;
}

/**
 * Call directly inside a button click handler or Create Post open event to
 * trigger the native browser GPS permission prompt immediately (no async gap
 * before getCurrentPosition) and auto-listen for permission changes.
 */
export function triggerOneClickLocation(options = {}) {
  queryGeoPermission().catch(() => {});
  const geoPromise = requestBrowserPosition({ highAccuracy: true, timeoutMs: 10000 });
  return refreshLocationVerification(
    { requireLocation: false, allowDismiss: true, showPromptOnError: true, highAccuracy: true, ...options },
    geoPromise
  );
}
