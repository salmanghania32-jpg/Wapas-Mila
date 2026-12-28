// ------------------------------------------------------------------
// STEP: paste YOUR Firebase web-app settings below (README Firebase setup).
// Firebase Console > Project settings > General > Your apps > Web app > Config.
// These values are NOT secret (they identify your project); security comes
// from Firebase Authentication + firestore.rules.
// ------------------------------------------------------------------
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  setPersistence
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeFirestore, getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import "./firebase-public-config.js";

export const firebaseConfig = globalThis.WAPAS_FIREBASE_CONFIG;
export const FCM_VAPID_KEY = globalThis.WAPAS_FCM_VAPID_KEY;

// Keep this empty when /api is proxied through the website's own domain.
export const API_BASE = "";

export const configured = !firebaseConfig.apiKey.startsWith("PASTE");

const app = initializeApp(firebaseConfig);
let usedExplicitInit = false;
export const auth = (() => {
  try {
    const instance = initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver
    });
    usedExplicitInit = true;
    return instance;
  } catch {
    return getAuth(app);
  }
})();

export const authPersistenceReady = (() => {
  if (usedExplicitInit) {
    return typeof auth.authStateReady === "function"
      ? auth.authStateReady().catch(() => {})
      : Promise.resolve();
  }
  try {
    return setPersistence(auth, indexedDBLocalPersistence)
      .catch(() => setPersistence(auth, browserLocalPersistence))
      .catch(() => {});
  } catch {
    return Promise.resolve();
  }
})();

export function ensureAuthPersistence() {
  return authPersistenceReady;
}

try {
  if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.persist === "function") {
    navigator.storage.persist().catch(() => {});
  }
} catch { /* ignore storage API unavailability */ }

export const db = (() => {
  try {
    return initializeFirestore(app, {
      experimentalAutoDetectLongPolling: true,
      ignoreUndefinedProperties: true
    });
  } catch {
    return getFirestore(app);
  }
})();

export function isFirestoreUnavailableError(err) {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return code === "unavailable"
    || code === "resource-exhausted"
    || msg.includes("could not reach cloud firestore")
    || msg.includes("quota exceeded")
    || msg.includes("the operation could not be completed");
}
export const getFirebaseStorage = async () => {
  const { getStorage } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js");
  return getStorage(app);
};
