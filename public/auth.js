// Shared account services: validation, signup, login, profile and status helpers.
import { auth, db, API_BASE } from "./firebase-config.js";
import { firebaseAuthDiagnostic } from "./auth-diagnostics.js";
import { COUNTRY } from "./cities.js";
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect,
  getRedirectResult, GoogleAuthProvider, sendEmailVerification, sendPasswordResetEmail, signOut, updateProfile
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
  if (pw.length < 8) issues.push("at least 8 characters");
  if (!/[a-z]/.test(pw)) issues.push("a lowercase letter");
  if (!/[A-Z]/.test(pw)) issues.push("an uppercase letter");
  if (!/[0-9]/.test(pw)) issues.push("a number");
  if (!/[^A-Za-z0-9]/.test(pw)) issues.push("a symbol (e.g. @ # ! $)");
  return issues;
}
export function passwordScore(pw) {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
  if (/[0-9]/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return s; // 0..5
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
const PROFILE_HINT_TTL_MS = 30 * 1000;

export function saveProfileHint(uid, profile) {
  if (!uid || !profile) return;
  profileMemoryCache.set(uid, { savedAt: Date.now(), profile });
  try {
    sessionStorage.setItem(PROFILE_HINT_PREFIX + uid, JSON.stringify({ savedAt: Date.now(), profile }));
  } catch { /* ignore storage errors */ }
}

export function peekProfileHint(uid) {
  if (!uid) return null;
  const mem = profileMemoryCache.get(uid);
  if (mem && Date.now() - mem.savedAt <= PROFILE_HINT_TTL_MS) return mem.profile;
  try {
    const raw = sessionStorage.getItem(PROFILE_HINT_PREFIX + uid);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - parsed.savedAt > PROFILE_HINT_TTL_MS || !parsed.profile) {
      sessionStorage.removeItem(PROFILE_HINT_PREFIX + uid);
      return null;
    }
    return parsed.profile;
  } catch {
    return null;
  }
}

export function invalidateProfileCache(uid) {
  if (uid) {
    profileInFlight.delete(uid);
    profileMemoryCache.delete(uid);
    try { sessionStorage.removeItem(PROFILE_HINT_PREFIX + uid); } catch { /* ignore */ }
    return;
  }
  profileInFlight.clear();
  profileMemoryCache.clear();
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith(PROFILE_HINT_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch { /* ignore */ }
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
  const req = withTimeout(
    getDoc(doc(db, "users", uid)),
    9000,
    "Could not verify your account status in time. Please check your connection and try again."
  )
    .then(snap => {
      const data = snap.exists() ? snap.data() : null;
      if (data) saveProfileHint(uid, data);
      else profileMemoryCache.set(uid, { savedAt: Date.now(), profile: null });
      return data;
    })
    .finally(() => {
      if (profileInFlight.get(uid) === req) profileInFlight.delete(uid);
    });
  profileInFlight.set(uid, req);
  return req;
}

export async function loadCities() {
  const snap = await withTimeout(getDocs(collection(db, "cities")), 5000, "Could not load cities in time.");
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function loadPublicSettings() {
  const snap = await withTimeout(getDoc(doc(db, "website_settings", "public")), 5000, "Could not load registration settings in time.");
  return snap.exists() ? snap.data() : null;
}

const SIGNUP_CACHE_KEY = "wm-signup-bootstrap-v2";
const SIGNUP_CACHE_TTL = 30 * 60 * 1000;

export function getSignupBootstrapCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(SIGNUP_CACHE_KEY) || "null");
    if (!cached || Date.now() - cached.savedAt > SIGNUP_CACHE_TTL
      || !Array.isArray(cached.cities) || !cached.settings) return null;
    return { cities: cached.cities, settings: cached.settings };
  } catch {
    return null;
  }
}

export async function refreshSignupBootstrap() {
  let cities = [];
  let settings = null;
  let serverReachable = false;

  const [firestoreResult, serverResult] = await Promise.all([
    Promise.all([
      loadCities().catch(() => []),
      loadPublicSettings().catch(() => null)
    ]).catch(() => [[], null]),
    withTimeout(
      fetch(`${API_BASE}/api/public/signup-bootstrap`)
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null),
      4500,
      ""
    ).catch(() => null)
  ]);

  const [loadedCities, loadedSettings] = firestoreResult || [[], null];
  cities = Array.isArray(loadedCities) ? loadedCities : [];
  settings = loadedSettings || null;

  if (serverResult) {
    serverReachable = true;
    if (!cities.length && Array.isArray(serverResult.cities) && serverResult.cities.length) {
      cities = serverResult.cities;
    }
    if (!settings && serverResult.settings) {
      settings = serverResult.settings;
    }
  }

  if (!settings) {
    if (typeof navigator !== "undefined" && navigator.onLine === false && !serverReachable) {
      throw new Error("You appear to be offline. Connect to the internet and try again.");
    }
    settings = { registrationOpen: true, countries: { [COUNTRY]: true } };
  }

  try {
    localStorage.setItem(SIGNUP_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), cities, settings }));
  } catch {
    // Ignore storage unavailability
  }
  return { cities, settings };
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
    const headers = { "Content-Type": "application/json" };
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken().catch(() => "");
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
    if (!res || !res.ok) {
      return { ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false };
    }
    const data = await res.json().catch(() => null);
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
  const photos = await import("./profile-photos.js");
  return photos.uploadProfilePhoto(user, file);
}

export async function deleteProfilePhoto(uid) {
  const photos = await import("./profile-photos.js");
  return photos.deleteProfilePhoto(uid);
}

// ---------- profile creation (status is always PENDING; rules enforce it) ----------
export async function createProfile(user, data, provider, photoPath) {
  if (photoPath !== `profile-photos/${user.uid}/avatar.jpg`) {
    throw new Error("A valid profile photo is required.");
  }
  const userDoc = {
    uid: user.uid,
    fullName: data.fullName,
    email: user.email,
    mobile: data.mobile,
    country: data.country,
    province: data.province,
    cityId: data.cityId,
    cityName: data.cityName,
    role: "user",
    status: "PENDING",
    provider,
    profilePhotoPath: photoPath,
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
  await withTimeout(
    batch.commit(),
    12000,
    "Saving your profile took too long. Please check your connection and try again."
  );
  saveProfileHint(user.uid, { ...userDoc, createdAt: { toMillis: () => Date.now() } });
}

// ---------- auth actions ----------
export async function registerWithEmail({ email, password, photoFile, ...data }) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  let photoUploaded = false;
  try {
    const [, photoPath] = await Promise.all([
      updateProfile(cred.user, { displayName: data.fullName }).catch(() => {}),
      uploadProfilePhoto(cred.user, photoFile).then(path => {
        photoUploaded = true;
        return path;
      })
    ]);
    await createProfile(cred.user, data, "password", photoPath);
  } catch (e) {
    if (photoUploaded) {
      await deleteProfilePhoto(cred.user.uid).catch(() => {
        console.warn("[Wapas Mila] Could not clean up an incomplete profile photo upload.");
      });
    }
    await cred.user.delete().catch(() => {
      console.warn("[Wapas Mila] Could not clean up an incomplete account registration.");
    });
    throw e;
  }
  await Promise.race([
    sendEmailVerification(cred.user).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, 150))
  ]);
  return cred.user;
}

export async function loginWithEmail(email, password) {
  return (await signInWithEmailAndPassword(auth, email, password)).user;
}

export async function consumeGoogleRedirect() {
  try {
    const result = await getRedirectResult(auth);
    return result?.user || null;
  } catch {
    return null;
  }
}

export async function loginWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    return (await signInWithPopup(auth, provider)).user;
  } catch (error) {
    const inIframe = (() => { try { return window.self !== window.top; } catch { return true; } })();
    if (!inIframe && (error?.code === "auth/popup-blocked" || error?.code === "auth/operation-not-supported-in-this-environment")) {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw error;
  }
}

export const resetPassword = email => sendPasswordResetEmail(auth, email);
export const resendVerification = user => sendEmailVerification(user);
export const logout = () => {
  invalidateProfileCache();
  return signOut(auth);
};

// ---------- access rule used by every protected feature ----------
export function canAccess(user, profile) {
  return !!user && !!profile && profile.status === "APPROVED" && user.emailVerified === true;
}
