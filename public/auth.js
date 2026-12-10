// Shared account services: validation, signup, login, profile and status helpers.
// Future phases import from here (e.g. canAccess) so Phase 1 never has to be rebuilt.
import { auth, db } from "./firebase-config.js";
import { firebaseAuthDiagnostic } from "./auth-diagnostics.js";
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithPopup, GoogleAuthProvider,
  sendEmailVerification, sendPasswordResetEmail, signOut, updateProfile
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
  const map = {
    "auth/email-already-in-use": "This email is already registered. Please log in instead.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/weak-password": "Password is too weak.",
    "auth/invalid-credential": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/user-not-found": "Wrong email or password.",
    "auth/too-many-requests": "Too many attempts. Please wait a few minutes and try again.",
    "auth/popup-closed-by-user": "Google sign-in was cancelled.",
    "auth/cancelled-popup-request": "Google sign-in was cancelled.",
    "auth/popup-blocked": "Your browser blocked the Google pop-up. Allow pop-ups and try again.",
    "auth/account-exists-with-different-credential": "This email already has an account with another sign-in method. Log in with email and password.",
    "auth/network-request-failed": "No internet connection. Please try again.",
    "auth/internal-error": "Google sign-in failed internally. Check the browser console diagnostic and Firebase Google provider/domain settings.",
    "auth/unauthorized-domain": "This website address is not authorised in Firebase (Authentication > Settings > Authorized domains).",
    "auth/operation-not-allowed": "This sign-in method is not enabled in Firebase yet (README step 4-5).",
    "auth/user-disabled": "This account has been disabled. Contact the Wapas Mila Admin team.",
    "auth/requires-recent-login": "For security, please sign in again before changing your password or sensitive settings.",
    "unavailable": "Could not reach Cloud Firestore right now. Check your internet connection and try again.",
    "permission-denied": "Could not save your details. This mobile number may already be registered, or the selected city / registration is not open."
  };
  return map[e?.code] || "Something went wrong: " + firebaseAuthDiagnostic(e).message;
}

// ---------- Firestore reads ----------
export async function getProfile(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? snap.data() : null;
}
export async function loadCities() {
  const snap = await getDocs(collection(db, "cities"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function loadPublicSettings() {
  const snap = await getDoc(doc(db, "website_settings", "public"));
  return snap.exists() ? snap.data() : null;
}

const SIGNUP_CACHE_KEY = "wm-signup-bootstrap-v1";
const SIGNUP_CACHE_TTL = 5 * 60 * 1000;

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
  const [cities, settings] = await Promise.all([loadCities(), loadPublicSettings()]);
  if (!settings) throw new Error("Public registration settings are unavailable.");
  try {
    localStorage.setItem(SIGNUP_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), cities, settings }));
  } catch {
    // The form still works if browser storage is unavailable.
  }
  return { cities, settings };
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
  const batch = writeBatch(db);
  batch.set(doc(db, "phones", data.mobile), { uid: user.uid, createdAt: serverTimestamp() });
  batch.set(doc(db, "users", user.uid), {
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
  });
  batch.set(doc(db, "profile_cards", user.uid), {
    uid: user.uid,
    displayName: data.fullName,
    photoPath,
    createdAt: serverTimestamp()
  });
  await batch.commit();
}

// ---------- auth actions ----------
export async function registerWithEmail({ email, password, photoFile, ...data }) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  let photoUploaded = false;
  try {
    const photoPath = await uploadProfilePhoto(cred.user, photoFile).then(path => {
      photoUploaded = true;
      return path;
    });
    await updateProfile(cred.user, { displayName: data.fullName });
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
  await sendEmailVerification(cred.user);
  return cred.user;
}
export async function loginWithEmail(email, password) {
  return (await signInWithEmailAndPassword(auth, email, password)).user;
}
export async function loginWithGoogle() {
  return (await signInWithPopup(auth, new GoogleAuthProvider())).user;
}
export const resetPassword = email => sendPasswordResetEmail(auth, email);
export const resendVerification = user => sendEmailVerification(user);
export const logout = () => signOut(auth);

// ---------- access rule used by every protected feature (now and in later phases) ----------
// Only APPROVED users (with a verified email) may use protected features.
export function canAccess(user, profile) {
  return !!user && !!profile && profile.status === "APPROVED" && user.emailVerified === true;
}
