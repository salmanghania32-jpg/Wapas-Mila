// Shared delivery GPS location validation, formatting, Google Maps links,
// and fast mobile/laptop browser Geolocation helper.

function parseCoord(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return NaN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

export function normalizeDeliveryLocation(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const latRaw = parseCoord(input.lat);
  const lngRaw = parseCoord(input.lng);
  if (!Number.isFinite(latRaw) || !Number.isFinite(lngRaw)) return null;
  if (latRaw < -90 || latRaw > 90) return null;
  if (lngRaw < -180 || lngRaw > 180) return null;

  const lat = Number(latRaw.toFixed(6));
  const lng = Number(lngRaw.toFixed(6));

  let accuracy = null;
  if (input.accuracy !== null && input.accuracy !== undefined && input.accuracy !== "") {
    const accRaw = parseCoord(input.accuracy);
    if (Number.isFinite(accRaw) && accRaw >= 0 && accRaw <= 50000) {
      accuracy = Math.round(accRaw);
    }
  }

  return { lat, lng, accuracy };
}

export function mapsPinUrl(input) {
  const loc = normalizeDeliveryLocation(input);
  if (!loc) return "";
  return `https://www.google.com/maps?q=${loc.lat},${loc.lng}`;
}

export function mapsDirectionsUrl(input) {
  const loc = normalizeDeliveryLocation(input);
  if (!loc) return "";
  return `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}`;
}

export function formatLocationCoords(input) {
  const loc = normalizeDeliveryLocation(input);
  if (!loc) return "";
  return `${loc.lat.toFixed(6)}, ${loc.lng.toFixed(6)}`;
}

export function formatLocationAccuracy(input) {
  const loc = normalizeDeliveryLocation(input);
  if (!loc || loc.accuracy === null) return "";
  if (loc.accuracy <= 40) return `±${loc.accuracy} m (exact GPS)`;
  if (loc.accuracy <= 300) return `±${loc.accuracy} m (approx)`;
  return `±${loc.accuracy} m (area level)`;
}

export const MAX_EXACT_GPS_ACCURACY_METERS = 500;
export const DEFAULT_TARGET_GPS_ACCURACY_METERS = 80;

export function getLocationErrorMessage(err) {
  const code = err && typeof err.code !== "undefined" ? err.code : 0;
  if (code === "UNSUPPORTED") {
    return "Is browser mein live location support nahi hai. Mukammal pata likh kar order kar dein.";
  }
  if (code === "LOW_ACCURACY") {
    return "Exact GPS abhi nahi mila (yeh area-level/galat shehar ho sakta hai). Upar mobile Location ON kar ke khuli jagah par dobara try karein.";
  }
  if (code === 1) {
    return "Location permission band hai. Browser ya mobile settings se Location allow karein, ya manually pata likhein.";
  }
  if (code === 3) {
    return "Location milne mein waqt zyada lag gaya. Dobara koshish karein ya manually pata likhein.";
  }
  return "Abhi exact location nahi mil saki. GPS/Wi-Fi check karein ya manually pata likhein.";
}

function getPositionOnce(geo, options) {
  return new Promise((resolve, reject) => {
    geo.getCurrentPosition(resolve, reject, options);
  });
}

function makeLocationError(code, fallbackMsg) {
  const err = new Error(fallbackMsg || getLocationErrorMessage({ code }));
  err.code = code;
  return err;
}

// Strict mobile/device GPS lock: always uses enableHighAccuracy: true and maximumAge: 0,
// watches for the tightest satellite accuracy reading, and rejects coarse cell-tower/ISP
// estimates (> maxAccuracyMeters) so a wrong city (like Faisalabad instead of Shorkot)
// is never saved or shown.
export async function requestExactGpsLocation(nav = typeof navigator !== "undefined" ? navigator : null, options = {}) {
  const geo = nav && nav.geolocation;
  const hasWatch = Boolean(geo && typeof geo.watchPosition === "function");
  const hasOnce = Boolean(geo && typeof geo.getCurrentPosition === "function");
  if (!hasWatch && !hasOnce) {
    throw makeLocationError("UNSUPPORTED");
  }

  const maxWaitMs = Math.max(1000, Number(options.maxWaitMs) || 12000);
  const targetAccuracyMeters = Math.max(5, Number(options.targetAccuracyMeters) || DEFAULT_TARGET_GPS_ACCURACY_METERS);
  const maxAccuracyMeters = Math.max(targetAccuracyMeters, Number(options.maxAccuracyMeters) || MAX_EXACT_GPS_ACCURACY_METERS);
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

  const isAccurateEnough = (loc, limit) => (
    Boolean(loc && loc.accuracy !== null && loc.accuracy <= limit)
  );

  if (!hasWatch) {
    let pos;
    try {
      pos = await getPositionOnce(geo, {
        enableHighAccuracy: true,
        timeout: maxWaitMs,
        maximumAge: 0
      });
    } catch (err) {
      const code = err && typeof err.code !== "undefined" ? err.code : 2;
      throw makeLocationError(code);
    }
    const loc = normalizeDeliveryLocation({
      lat: pos && pos.coords ? pos.coords.latitude : undefined,
      lng: pos && pos.coords ? pos.coords.longitude : undefined,
      accuracy: pos && pos.coords ? pos.coords.accuracy : null
    });
    if (!loc) throw makeLocationError(2);
    if (!isAccurateEnough(loc, maxAccuracyMeters)) {
      throw makeLocationError("LOW_ACCURACY");
    }
    return loc;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let watchId = null;
    let timer = null;
    let best = null;
    let lastError = null;
    let sawCoarse = false;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (watchId !== null && typeof geo.clearWatch === "function") {
        try { geo.clearWatch(watchId); } catch { /* ignore */ }
        watchId = null;
      }
    };

    const finishResolve = (loc) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(loc);
    };

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    timer = setTimeout(() => {
      if (isAccurateEnough(best, maxAccuracyMeters)) {
        finishResolve(best);
        return;
      }
      if (best || sawCoarse) {
        finishReject(makeLocationError("LOW_ACCURACY"));
        return;
      }
      const code = lastError && typeof lastError.code !== "undefined" ? lastError.code : 3;
      finishReject(makeLocationError(code));
    }, maxWaitMs);

    try {
      watchId = geo.watchPosition(
        (pos) => {
          if (settled) return;
          const loc = normalizeDeliveryLocation({
            lat: pos && pos.coords ? pos.coords.latitude : undefined,
            lng: pos && pos.coords ? pos.coords.longitude : undefined,
            accuracy: pos && pos.coords ? pos.coords.accuracy : null
          });
          if (!loc) return;
          if (loc.accuracy === null) {
            sawCoarse = true;
            return;
          }
          if (loc.accuracy > maxAccuracyMeters) {
            sawCoarse = true;
          }
          if (!best || best.accuracy === null || loc.accuracy < best.accuracy) {
            best = loc;
          }
          if (onProgress) {
            try { onProgress(best); } catch { /* ignore */ }
          }
          if (isAccurateEnough(best, targetAccuracyMeters)) {
            finishResolve(best);
          }
        },
        (err) => {
          if (settled) return;
          if (err && err.code === 1) {
            finishReject(makeLocationError(1));
            return;
          }
          lastError = err;
        },
        {
          enableHighAccuracy: true,
          timeout: maxWaitMs,
          maximumAge: 0
        }
      );
    } catch (err) {
      const code = err && typeof err.code !== "undefined" ? err.code : 2;
      finishReject(makeLocationError(code));
    }
  });
}

// Fast two-stage Geolocation: high accuracy first (great for mobile GPS),
// automatic Wi-Fi/coarse fallback on timeout or unavailable (fast for laptops/indoors).
export async function requestBrowserLocation(nav = typeof navigator !== "undefined" ? navigator : null, options = {}) {
  const geo = nav && nav.geolocation;
  if (!geo || typeof geo.getCurrentPosition !== "function") {
    const err = new Error(getLocationErrorMessage({ code: "UNSUPPORTED" }));
    err.code = "UNSUPPORTED";
    throw err;
  }

  const primaryOpts = {
    enableHighAccuracy: true,
    timeout: Number(options.highAccuracyTimeout) || 10000,
    maximumAge: Number(options.highAccuracyMaxAge) || 60000
  };
  const fallbackOpts = {
    enableHighAccuracy: false,
    timeout: Number(options.fallbackTimeout) || 8000,
    maximumAge: Number(options.fallbackMaxAge) || 120000
  };

  let pos;
  try {
    pos = await getPositionOnce(geo, primaryOpts);
  } catch (err) {
    const code = err && err.code;
    if (code === 1) {
      const denied = new Error(getLocationErrorMessage(err));
      denied.code = 1;
      throw denied;
    }
    try {
      pos = await getPositionOnce(geo, fallbackOpts);
    } catch (fallbackErr) {
      const mapped = new Error(getLocationErrorMessage(fallbackErr));
      mapped.code = fallbackErr && fallbackErr.code;
      throw mapped;
    }
  }

  const loc = normalizeDeliveryLocation({
    lat: pos && pos.coords ? pos.coords.latitude : undefined,
    lng: pos && pos.coords ? pos.coords.longitude : undefined,
    accuracy: pos && pos.coords ? pos.coords.accuracy : null
  });
  if (!loc) {
    const invalid = new Error(getLocationErrorMessage({ code: 2 }));
    invalid.code = 2;
    throw invalid;
  }
  return loc;
}
