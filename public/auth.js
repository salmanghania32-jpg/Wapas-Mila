// Shared account services: validation, signup, login, profile and status helpers.
import { auth, db, API_BASE, isFirestoreUnavailableError, ensureAuthPersistence } from "./firebase-config.js";
import { firebaseAuthDiagnostic } from "./auth-diagnostics.js";
import {
  COUNTRY,
  DISTRICT_DATA,
  PROVINCES,
  cityId,
  isAllPakistanEnabled,
  mergeAllPakistanCities
} from "./cities.js?v=2";
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect,
  getRedirectResult, GoogleAuthProvider, sendEmailVerification, applyActionCode, sendPasswordResetEmail, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc, getDoc, getDocs, collection, writeBatch, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const STATUS_MESSAGES = {
  PENDING: "Your account is waiting for Admin Approval.",
  REJECTED: "Your registration was not approved. Contact Admin.",
  BLOCKED: "Your account has been blocked and cannot access Wapas Mila. Contact Admin if you think this is a mistake.",
  APPROVED: "Your account is approved. Welcome to Wapas Mila!"
};

// ---------- validation ----------
// Accepts 03XXXXXXXXX, 3XXXXXXXXX, 923XXXXXXXXX, +923XXXXXXXXX (spaces/dashes allowed).
// Returns "923XXXXXXXXX" or null.
export function normalizePkMobile(input) {
  const digits = String(input || "").replace(/[\s\-()]/g, "");
  const m = digits.match(/^(?:\+92|92|0)?(3\d{9})$/);
  return m ? "92" + m[1] : null;
}
export const formatMobile = n => (n && n.length === 12) ? `+${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}` : (n || "");

export function passwordIssues(pw) {
  const issues = [];
  if (String(pw || "").length < 8) issues.push("at least 8 characters");
  return issues;
}
export function passwordScore(pw) {
  const val = String(pw || "");
  if (!val.length) return 0;
  if (val.length < 8) return 1;
  let s = 3;
  if (val.length >= 10) s++;
  if ((/[A-Za-z]/.test(val) && /[0-9]/.test(val)) || /[^A-Za-z0-9]/.test(val)) s++;
  return Math.min(5, s); // 0..5
}
export const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

export function friendlyError(e) {
  const host = typeof location !== "undefined" ? location.hostname : "this domain";
  const map = {
    "auth/email-already-in-use": "This email / Gmail is already registered on Wapas Mila. Please log in instead.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/weak-password": "Password is too weak.",
    "auth/invalid-credential": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/user-not-found": "Wrong email or password.",
    "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
    "auth/popup-closed-by-user": "Google sign-in window was closed before completing.",
    "auth/cancelled-popup-request": "Google sign-in was cancelled.",
    "auth/popup-blocked": "Your browser blocked the Google pop-up. Allow pop-ups for this site or sign in with Email & Password below.",
    "auth/account-exists-with-different-credential": "This Gmail / email is already registered with another sign-in method. Please log in instead.",
    "auth/network-request-failed": "Connection was interrupted while contacting the authentication service. Please check your connection or use Email & Password.",
    "auth/internal-error": "Google sign-in could not complete in this window. Allow pop-ups or use Email & Password below.",
    "auth/unauthorized-domain": `Domain "${host}" is not authorized in Firebase Authentication. Sign in with Email & Password, or add "${host}" in Firebase Console > Authentication > Settings > Authorized domains.`,
    "auth/operation-not-allowed": "This sign-in method is not enabled in Firebase yet.",
    "auth/user-disabled": "This account has been disabled. Contact the Wapas Mila Admin team.",
    "auth/requires-recent-login": "For security, please sign in again before changing your password or sensitive settings.",
    "storage/unauthorized": "Profile photo upload was denied by Firebase Storage rules. Check image size (< 512 KB) and format (JPG/PNG/WebP).",
    "storage/retry-limit-exceeded": "Connection timed out while uploading your profile photo. Please try a smaller photo and retry.",
    "storage/canceled": "Profile photo upload was cancelled.",
    "storage/unknown": "Profile photo storage could not respond. Please retry uploading your photo.",
    "unavailable": "Could not reach Cloud Firestore right now. Check your internet connection and try again.",
    "permission-denied": "Could not save your details. This mobile number may already be registered to another account, or the selected city / registration is not open."
  };
  return map[e?.code] || (e?.message ? e.message : "Something went wrong: " + firebaseAuthDiagnostic(e).message);
}

export function withTimeout(promise, ms, message = "Request timed out. Please try again.") {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]);
}

// ---------- Firestore reads + fast deduplication / handoff ----------
const profileInFlight = new Map();
const profileMemoryCache = new Map();
const PROFILE_MEM_TTL_MS = 15 * 1000;
const PROFILE_HINT_PREFIX = "wm_profile_hint_";
const PROFILE_HINT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_USER_KEY = "wm_session_user";

function safeProfileSnapshot(uid, profile) {
  if (!uid || !profile) return null;
  const createdMs = typeof profile.createdAt?.toMillis === "function"
    ? profile.createdAt.toMillis()
    : (Number(profile.createdAtMs || 0) || Date.now());
  return {
    uid,
    fullName: String(profile.fullName || ""),
    email: String(profile.email || ""),
    mobile: String(profile.mobile || ""),
    cityName: String(profile.cityName || ""),
    district: String(profile.district || ""),
    province: String(profile.province || ""),
    country: String(profile.country || COUNTRY),
    provider: String(profile.provider || "password"),
    role: String(profile.role || ""),
    profilePhotoPath: String(profile.profilePhotoPath || `profile-photos/${uid}/avatar.jpg`),
    status: String(profile.status || ""),
    rejectionReason: String(profile.rejectionReason || ""),
    blockReason: String(profile.blockReason || ""),
    emailVerified: profile.emailVerified === true,
    createdAtMs: createdMs
  };
}

export function saveSessionUserHint(user, profile = null) {
  if (!user?.uid) return;
  try {
    const payload = {
      uid: user.uid,
      displayName: String(profile?.fullName || user.displayName || "").trim(),
      email: String(user.email || profile?.email || "").trim(),
      photoURL: String(user.photoURL || "").trim(),
      savedAt: Date.now()
    };
    localStorage.setItem(SESSION_USER_KEY, JSON.stringify(payload));
    if (payload.displayName) localStorage.setItem("wm_user_first_name", payload.displayName);
  } catch { /* ignore storage errors */ }
}

export function clearSessionUserHint() {
  try {
    localStorage.removeItem(SESSION_USER_KEY);
    localStorage.removeItem("wm_user_first_name");
  } catch { /* ignore storage errors */ }
}

export function saveProfileHint(uid, profile) {
  if (!uid || !profile) return;
  profileMemoryCache.set(uid, { savedAt: Date.now(), profile });
  const snap = safeProfileSnapshot(uid, profile);
  const serialized = JSON.stringify({ savedAt: Date.now(), profile: snap || profile });
  try {
    sessionStorage.setItem(PROFILE_HINT_PREFIX + uid, serialized);
  } catch { /* ignore storage errors */ }
  try {
    localStorage.setItem(PROFILE_HINT_PREFIX + uid, serialized);
  } catch { /* ignore storage errors */ }
}

export function peekProfileHint(uid) {
  if (!uid) return null;
  const mem = profileMemoryCache.get(uid);
  if (mem && Date.now() - mem.savedAt <= PROFILE_HINT_TTL_MS) return mem.profile;
  for (const store of [sessionStorage, localStorage]) {
    try {
      const raw = store.getItem(PROFILE_HINT_PREFIX + uid);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || Date.now() - parsed.savedAt > PROFILE_HINT_TTL_MS || !parsed.profile) {
        store.removeItem(PROFILE_HINT_PREFIX + uid);
        continue;
      }
      const hydrated = { ...parsed.profile };
      if (!hydrated.createdAt && hydrated.createdAtMs) {
        const ms = Number(hydrated.createdAtMs) || Date.now();
        hydrated.createdAt = { toMillis: () => ms };
      }
      return hydrated;
    } catch { /* try next store */ }
  }
  return null;
}

export function invalidateProfileCache(uid) {
  if (uid) {
    profileInFlight.delete(uid);
    profileMemoryCache.delete(uid);
    try { sessionStorage.removeItem(PROFILE_HINT_PREFIX + uid); } catch { /* ignore */ }
    try { localStorage.removeItem(PROFILE_HINT_PREFIX + uid); } catch { /* ignore */ }
    return;
  }
  profileInFlight.clear();
  profileMemoryCache.clear();
  for (const store of [sessionStorage, localStorage]) {
    try {
      for (let i = store.length - 1; i >= 0; i--) {
        const key = store.key(i);
        if (key && key.startsWith(PROFILE_HINT_PREFIX)) store.removeItem(key);
      }
    } catch { /* ignore */ }
  }
}

export async function getProfile(uid, { force = false } = {}) {
  if (!uid) return null;
  if (!force) {
    const cached = profileMemoryCache.get(uid);
    if (cached && Date.now() - cached.savedAt <= PROFILE_MEM_TTL_MS) {
      return cached.profile;
    }
    if (profileInFlight.has(uid)) {
      return profileInFlight.get(uid);
    }
  }
  const req = (async () => {
    let data = null;
    let serverOk = false;
    if (auth.currentUser?.uid === uid) {
      try {
        const token = await auth.currentUser.getIdToken();
        if (token) {
          const res = await withTimeout(
            fetch(`${API_BASE}/api/account/status`, {
              headers: { Authorization: `Bearer ${token}` }
            }),
            5000,
            ""
          );
          if (res.ok) {
            serverOk = true;
            const payload = await res.json().catch(() => null);
            const acct = payload?.account;
            if (acct?.status) {
              data = {
                uid,
                fullName: acct.fullName || "",
                email: acct.email || auth.currentUser.email || "",
                mobile: acct.mobile || "",
                cityName: acct.cityName || "",
                district: acct.district || "",
                province: acct.province || "",
                country: acct.country || COUNTRY,
                provider: acct.provider || "password",
                role: acct.role || "",
                profilePhotoPath: acct.profilePhotoPath || `profile-photos/${uid}/avatar.jpg`,
                status: acct.status,
                rejectionReason: acct.rejectionReason || "",
                blockReason: acct.blockReason || "",
                warningCount: Number(acct.warningCount || 0),
                accountRestrictedUntil: acct.accountRestrictedUntil || 0,
                detectedLocation: acct.detectedLocation || null,
                vpnDetected: acct.vpnDetected === true,
                infoRequested: acct.infoRequested === true,
                infoRequestedReason: acct.infoRequestedReason || "",
                emailVerified: acct.emailVerified === true,
                createdAt: { toMillis: () => acct.submittedAt || Date.now() }
              };
            }
          } else if (res.status === 403 || res.status === 404) {
            serverOk = true;
          } else if (res.status === 429 || res.status === 503) {
            const cachedHint = peekProfileHint(uid);
            if (cachedHint) return cachedHint;
            throw new Error("Service is temporarily busy due to database quota limits. Please try again shortly.");
          }
        }
      } catch (err) {
        if (isFirestoreUnavailableError(err) || String(err?.message || "").includes("quota limits")) {
          throw err;
        }
        // Fall back to direct Firestore read if the API request fails
      }
    }

    let firestoreErr = null;
    if (!data && !serverOk) {
      try {
        const snap = await withTimeout(
          getDoc(doc(db, "users", uid)),
          9000,
          "Could not verify your account status in time. Please check your connection and try again."
        );
        data = snap?.exists() ? snap.data() : null;
      } catch (err) {
        firestoreErr = err;
      }
    }
    if (!data && firestoreErr && !serverOk) {
      if (isFirestoreUnavailableError(firestoreErr)) {
        const cachedHint = peekProfileHint(uid);
        if (cachedHint) return cachedHint;
        throw new Error("Service is temporarily busy or unable to reach the database. Please try again in a moment.");
      }
      throw firestoreErr;
    }
    if (data) saveProfileHint(uid, data);
    else profileMemoryCache.set(uid, { savedAt: Date.now(), profile: null });
    return data;
  })().finally(() => {
    if (profileInFlight.get(uid) === req) profileInFlight.delete(uid);
  });
  profileInFlight.set(uid, req);
  return req;
}

export async function loadCities() {
  const res = await withTimeout(
    fetch(`${API_BASE}/api/public/signup-bootstrap`).then(r => (r.ok ? r.json() : null)),
    4000,
    ""
  ).catch(() => null);
  if (Array.isArray(res?.cities)) return res.cities;
  try {
    const snap = await withTimeout(getDocs(collection(db, "cities")), 6000, "Could not load cities in time.");
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    const cached = getSignupBootstrapCache();
    if (Array.isArray(cached?.cities)) return cached.cities;
    if (isFirestoreUnavailableError(err)) {
      throw new Error("Locations could not be loaded right now. Please retry shortly.");
    }
    throw err;
  }
}
export async function loadPublicSettings() {
  const res = await withTimeout(
    fetch(`${API_BASE}/api/public/signup-bootstrap`).then(r => (r.ok ? r.json() : null)),
    4000,
    ""
  ).catch(() => null);
  if (res?.settings) return res.settings;
  try {
    const snap = await withTimeout(getDoc(doc(db, "website_settings", "public")), 6000, "Could not load registration settings in time.");
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    const cached = getSignupBootstrapCache();
    if (cached?.settings) return cached.settings;
    if (isFirestoreUnavailableError(err)) {
      return { registrationsOpen: true, maintenanceMode: false, allPakistanEnabled: true };
    }
    throw err;
  }
}

const SIGNUP_CACHE_KEY = "wm-signup-bootstrap-v3";
const SIGNUP_CACHE_TTL = 6 * 60 * 60 * 1000;

export function getSignupBootstrapCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(SIGNUP_CACHE_KEY) || "null");
    if (!cached || Date.now() - cached.savedAt > SIGNUP_CACHE_TTL
      || !Array.isArray(cached.cities) || !cached.settings) return null;
    const allPakistanEnabled = isAllPakistanEnabled(cached.settings);
    return {
      allPakistanEnabled,
      provinces: Array.isArray(cached.provinces) && cached.provinces.length ? cached.provinces : PROVINCES,
      districts: cached.districts && typeof cached.districts === "object" ? cached.districts : DISTRICT_DATA,
      cities: cached.cities,
      settings: { ...cached.settings, allPakistanEnabled }
    };
  } catch {
    return null;
  }
}

export async function refreshSignupBootstrap() {
  let rawCities = [];
  let settings = null;
  let districts = DISTRICT_DATA;
  let provinces = PROVINCES;
  let serverReachable = false;

  const serverResult = await withTimeout(
    fetch(`${API_BASE}/api/public/signup-bootstrap`)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null),
    2400,
    ""
  ).catch(() => null);

  if (serverResult) {
    serverReachable = true;
    if (Array.isArray(serverResult.cities)) rawCities = serverResult.cities;
    if (serverResult.settings) settings = serverResult.settings;
    if (serverResult.districts && typeof serverResult.districts === "object") districts = serverResult.districts;
    if (Array.isArray(serverResult.provinces) && serverResult.provinces.length) provinces = serverResult.provinces;
  }

  if (!rawCities.length || !settings) {
    const [loadedCities, loadedSettings] = await Promise.all([
      !rawCities.length ? loadCities().catch(() => []) : Promise.resolve(rawCities),
      !settings ? loadPublicSettings().catch(() => null) : Promise.resolve(settings)
    ]);
    if (!rawCities.length && Array.isArray(loadedCities) && loadedCities.length) {
      rawCities = loadedCities;
    }
    if (!settings && loadedSettings) {
      settings = loadedSettings;
    }
  }

  if (!settings) {
    if (typeof navigator !== "undefined" && navigator.onLine === false && !serverReachable) {
      throw new Error("You appear to be offline. Connect to the internet and try again.");
    }
    settings = { registrationOpen: true, allPakistanEnabled: true, countries: { [COUNTRY]: true } };
  }

  const allPakistanEnabled = isAllPakistanEnabled(settings);
  const normalizedSettings = { ...settings, allPakistanEnabled };
  const cities = mergeAllPakistanCities(rawCities, normalizedSettings);

  try {
    localStorage.setItem(
      SIGNUP_CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), allPakistanEnabled, provinces, districts, cities, settings: normalizedSettings })
    );
  } catch {
    // Ignore storage unavailability
  }
  return { allPakistanEnabled, provinces, districts, cities, settings: normalizedSettings };
}

export async function checkRegistrationAvailability({ email = "", mobile = "" } = {}) {
  const payload = {};
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (isEmail(cleanEmail)) payload.email = cleanEmail;
  const normalizedMobile = normalizePkMobile(mobile);
  if (normalizedMobile) payload.mobile = normalizedMobile;
  if (!payload.email && !payload.mobile) {
    return { ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false };
  }
  try {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return { ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false };
    }
    const sendCheck = async (forceRefreshToken = false) => {
      const headers = { "Content-Type": "application/json" };
      if (auth.currentUser) {
        const token = await auth.currentUser.getIdToken(forceRefreshToken).catch(() => "");
        if (token) headers.Authorization = `Bearer ${token}`;
      }
      const res = await withTimeout(
        fetch(`${API_BASE}/api/public/check-registration`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload)
        }),
        2500,
        ""
      );
      if (!res || !res.ok) return null;
      return res.json().catch(() => null);
    };
    let data = await sendCheck(false);
    const currentEmail = String(auth.currentUser?.email || "").trim().toLowerCase();
    if (data && data.serverChecked && data.emailAvailable === false && currentEmail && cleanEmail === currentEmail) {
      const retryData = await sendCheck(true);
      if (retryData) data = retryData;
    }
    if (!data) {
      return { ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false };
    }
    return {
      ok: true,
      emailAvailable: data.emailAvailable !== false,
      mobileAvailable: data.mobileAvailable !== false,
      serverChecked: Boolean(data.serverChecked)
    };
  } catch {
    return { ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false };
  }
}

export async function uploadProfilePhoto(user, file) {
  const photos = await import("./profile-photos.js?v=2");
  return photos.uploadProfilePhoto(user, file);
}

export async function deleteProfilePhoto(uid) {
  const photos = await import("./profile-photos.js?v=2");
  return photos.deleteProfilePhoto(uid);
}

// ---------- profile creation (server enforces PENDING or auto-approve policy) ----------
export async function createProfile(user, data, provider, photoPath) {
  const isQuickCommerce = data.signupMode === "quick_commerce";
  const cleanPhotoPath = photoPath === `profile-photos/${user.uid}/avatar.jpg` ? photoPath : "";
  if (!isQuickCommerce && !cleanPhotoPath) {
    throw new Error("A valid profile photo is required.");
  }
  const tokenResult = await user.getIdTokenResult().catch(() => null);
  const authEmail = String(tokenResult?.claims?.email || user.email || "").trim();
  const hasCity = Boolean(data.cityName && data.province);
  const computedCityId = hasCity
    ? (data.cityId || cityId(data.country || COUNTRY, data.province || "", data.cityName || ""))
    : "";
  const baseUserDoc = {
    uid: user.uid,
    fullName: data.fullName,
    email: authEmail,
    mobile: data.mobile,
    country: data.country || COUNTRY,
    province: data.province || "",
    district: data.district || "",
    cityId: computedCityId,
    cityName: data.cityName || "",
    role: "user",
    status: "PENDING",
    provider,
    profilePhotoPath: cleanPhotoPath,
    ...(isQuickCommerce ? { quickCommerceAccount: true, signupPortal: data.signupPortal || "bazaar" } : {})
  };

  let shouldFallback = false;
  let apiRejected = false;
  try {
    const token = await user.getIdToken();
    const regRes = await withTimeout(
      fetch(`${API_BASE}/api/account/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          fullName: data.fullName,
          mobile: data.mobile,
          country: data.country || COUNTRY,
          province: data.province || "",
          district: data.district || "",
          cityId: computedCityId,
          cityName: data.cityName || "",
          provider,
          photoPath: cleanPhotoPath,
          ...(isQuickCommerce ? { signupMode: "quick_commerce", signupPortal: data.signupPortal || "bazaar" } : {})
        })
      }),
      12000,
      "Saving your profile took too long. Please check your connection and try again."
    );
    const regData = await regRes.json().catch(() => ({}));
    if (regRes.ok) {
      const savedProfile = regData.profile || { ...baseUserDoc, createdAt: { toMillis: () => Date.now() } };
      saveProfileHint(user.uid, savedProfile);
      return savedProfile;
    }
    if (regRes.status >= 400 && regRes.status < 500 && regRes.status !== 404) {
      apiRejected = true;
      throw new Error(regData.error || "Could not save your account details. Please try again.");
    }
    shouldFallback = true;
  } catch (apiErr) {
    if (apiRejected) throw apiErr;
    shouldFallback = true;
  }

  if (!shouldFallback) return null;

  const settingsSnap = await withTimeout(getDoc(doc(db, "website_settings", "public")), 5000, "").catch(() => null);
  if (settingsSnap?.exists() && settingsSnap.data()?.autoApproveUsers === true) {
    throw new Error("Could not reach the registration server to activate your account. Please try again.");
  }

  const userDoc = {
    ...baseUserDoc,
    createdAt: serverTimestamp()
  };
  const batch = writeBatch(db);
  batch.set(doc(db, "phones", data.mobile), { uid: user.uid, createdAt: serverTimestamp() });
  batch.set(doc(db, "users", user.uid), userDoc);
  batch.set(doc(db, "profile_cards", user.uid), {
    uid: user.uid,
    displayName: data.fullName,
    photoPath,
    createdAt: serverTimestamp()
  });
  try {
    await withTimeout(
      batch.commit(),
      12000,
      "Saving your profile took too long. Please check your connection and try again."
    );
    const localProfile = { ...userDoc, createdAt: { toMillis: () => Date.now() } };
    saveProfileHint(user.uid, localProfile);
    return localProfile;
  } catch (err) {
    if (err?.code !== "permission-denied") {
      throw err;
    }

    const [existingUserSnap, citySnap, avail] = await Promise.all([
      withTimeout(getDoc(doc(db, "users", user.uid)), 5000, "").catch(() => null),
      withTimeout(getDoc(doc(db, "cities", data.cityId)), 5000, "").catch(() => null),
      checkRegistrationAvailability({ mobile: data.mobile }).catch(() => ({ mobileAvailable: true, serverChecked: false }))
    ]);

    if (existingUserSnap?.exists()) {
      const existingData = existingUserSnap.data();
      saveProfileHint(user.uid, existingData);
      return existingData;
    }
    if (settingsSnap?.exists()) {
      const s = settingsSnap.data() || {};
      if (s.registrationOpen === false) {
        throw new Error("New registrations are temporarily closed by the Admin.");
      }
      if (s.countries && s.countries[data.country] !== true) {
        throw new Error(`Registration is not open in ${data.country} yet.`);
      }
    }
    if (citySnap) {
      if (!citySnap.exists() || citySnap.data()?.enabled !== true) {
        throw new Error("The selected city or university is no longer available. Please refresh and choose an enabled location.");
      }
      const c = citySnap.data();
      if (c.name !== data.cityName || c.province !== data.province || c.country !== data.country) {
        throw new Error("Selected location details changed. Please refresh the page and try again.");
      }
    }
    if (avail?.serverChecked && !avail.mobileAvailable) {
      throw new Error("This mobile number is already registered to another Wapas Mila account. Please use a different number.");
    }

    throw new Error("This mobile number is already registered to another Wapas Mila account. Please use a different Pakistani mobile number.");
  }
}

// ---------- auth actions ----------
export async function registerWithEmail({ email, password, photoFile, ...data }) {
  const isQuickCommerce = data.signupMode === "quick_commerce";
  await ensureAuthPersistence();
  let cred;
  let resumedIncomplete = false;
  try {
    cred = await createUserWithEmailAndPassword(auth, email, password);
  } catch (createErr) {
    if (createErr?.code !== "auth/email-already-in-use") throw createErr;
    let signedInCred = null;
    try {
      signedInCred = await signInWithEmailAndPassword(auth, email, password);
    } catch {
      throw createErr;
    }
    const existingSnap = await getDoc(doc(db, "users", signedInCred.user.uid)).catch(() => null);
    if (existingSnap?.exists()) {
      await signOut(auth).catch(() => {});
      throw createErr;
    }
    cred = signedInCred;
    resumedIncomplete = true;
  }
  let photoUploaded = false;
  try {
    let photoPath = "";
    if (photoFile) {
      const [, uploadedPath] = await Promise.all([
        updateProfile(cred.user, { displayName: data.fullName }).catch(() => {}),
        uploadProfilePhoto(cred.user, photoFile).then(path => {
          photoUploaded = true;
          return path;
        })
      ]);
      photoPath = uploadedPath;
    } else if (isQuickCommerce) {
      await updateProfile(cred.user, { displayName: data.fullName }).catch(() => {});
    } else {
      throw new Error("Choose a profile photo.");
    }
    await createProfile(cred.user, data, "password", photoPath);
  } catch (e) {
    if (photoUploaded) {
      await deleteProfilePhoto(cred.user.uid).catch(() => {
        console.warn("[Wapas Mila] Could not clean up an incomplete profile photo upload.");
      });
    }
    if (!resumedIncomplete) {
      await cred.user.delete().catch(() => {
        console.warn("[Wapas Mila] Could not clean up an incomplete account registration.");
      });
    }
    throw e;
  }
  if (!cred.user.emailVerified) {
    if (isQuickCommerce) {
      // Send verification silently in background so buyers & shopkeepers enter immediately
      sendSmartEmailVerification(cred.user).catch(() => {});
    } else {
      const sent = await Promise.race([
        sendSmartEmailVerification(cred.user).then(() => true).catch(() => false),
        new Promise(resolve => setTimeout(() => resolve(false), 4500))
      ]);
      try {
        sessionStorage.setItem("wm_verify_email_just_sent", sent ? "1" : "0");
        if (sent) sessionStorage.setItem("wm_verify_email_sent_at", String(Date.now()));
      } catch { /* ignore storage errors */ }
    }
  }
  if (cred?.user) saveSessionUserHint(cred.user, { fullName: data.fullName, email: cred.user.email || email });
  return cred.user;
}

export async function loginWithEmail(email, password) {
  await ensureAuthPersistence();
  const user = (await signInWithEmailAndPassword(auth, email, password)).user;
  saveSessionUserHint(user);
  return user;
}

export async function consumeGoogleRedirect() {
  try {
    const result = await getRedirectResult(auth);
    if (result?.user) saveSessionUserHint(result.user);
    return result?.user || null;
  } catch {
    return null;
  }
}

export async function loginWithGoogle() {
  await ensureAuthPersistence();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    const user = (await signInWithPopup(auth, provider)).user;
    saveSessionUserHint(user);
    return user;
  } catch (error) {
    const inIframe = (() => { try { return window.self !== window.top; } catch { return true; } })();
    if (!inIframe && (error?.code === "auth/popup-blocked" || error?.code === "auth/operation-not-supported-in-this-environment")) {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw error;
  }
}

export function getEmailInboxInfo(email) {
  const clean = String(email || "").trim().toLowerCase();
  const domain = clean.includes("@") ? clean.split("@").pop() : "";
  if (domain === "gmail.com" || domain === "googlemail.com") {
    return {
      provider: "gmail",
      label: "Open Gmail Inbox",
      spamLabel: "Check Gmail Spam",
      inboxUrl: "https://mail.google.com/mail/u/0/#inbox",
      spamUrl: "https://mail.google.com/mail/u/0/#spam"
    };
  }
  if (["outlook.com", "hotmail.com", "live.com", "msn.com"].includes(domain)) {
    return {
      provider: "outlook",
      label: "Open Outlook Inbox",
      spamLabel: "Check Junk Email",
      inboxUrl: "https://outlook.live.com/mail/0/inbox",
      spamUrl: "https://outlook.live.com/mail/0/junkemail"
    };
  }
  if (domain === "yahoo.com" || domain.startsWith("yahoo.")) {
    return {
      provider: "yahoo",
      label: "Open Yahoo Mail",
      spamLabel: "Check Spam Folder",
      inboxUrl: "https://mail.yahoo.com/",
      spamUrl: "https://mail.yahoo.com/"
    };
  }
  if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") {
    return {
      provider: "icloud",
      label: "Open iCloud Mail",
      spamLabel: "",
      inboxUrl: "https://www.icloud.com/mail/",
      spamUrl: ""
    };
  }
  return {
    provider: "other",
    label: "Open Email App",
    spamLabel: "",
    inboxUrl: "",
    spamUrl: ""
  };
}

function buildVerifyActionSettings() {
  if (typeof location === "undefined" || !/^https?:$/i.test(location.protocol)) return null;
  return {
    url: `${location.origin}/verify-email.html?verified=1`,
    handleCodeInApp: false
  };
}

export async function sendSmartEmailVerification(user) {
  if (!user) throw new Error("Sign in first to verify your email.");
  const settings = buildVerifyActionSettings();
  if (settings) {
    try {
      await sendEmailVerification(user, settings);
      try {
        sessionStorage.setItem("wm_verify_email_just_sent", "1");
        sessionStorage.setItem("wm_verify_email_sent_at", String(Date.now()));
      } catch { /* ignore storage errors */ }
      return true;
    } catch (err) {
      const code = String(err?.code || "");
      const canFallback = code === "auth/unauthorized-continue-uri"
        || code === "auth/invalid-continue-uri"
        || code === "auth/missing-continue-uri"
        || /continue-uri|continue url/i.test(String(err?.message || ""));
      if (!canFallback) throw err;
    }
  }
  await sendEmailVerification(user);
  try {
    sessionStorage.setItem("wm_verify_email_just_sent", "1");
    sessionStorage.setItem("wm_verify_email_sent_at", String(Date.now()));
  } catch { /* ignore storage errors */ }
  return true;
}

export const applyEmailVerificationCode = oobCode => applyActionCode(auth, oobCode);
export const resetPassword = email => sendPasswordResetEmail(auth, email);
export const resendVerification = user => sendSmartEmailVerification(user);
export const logout = () => {
  invalidateProfileCache();
  clearSessionUserHint();
  return signOut(auth);
};

// ---------- access rule used by every protected feature ----------
export function canAccess(user, profile) {
  return !!user && !!profile && profile.status === "APPROVED" && user.emailVerified === true;
}
