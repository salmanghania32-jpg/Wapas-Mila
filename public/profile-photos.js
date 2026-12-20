import { auth, API_BASE, getFirebaseStorage } from "./firebase-config.js";
import { getBytes, ref, uploadBytes, deleteObject } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_STORED_BYTES = 512 * 1024;
const MAX_FALLBACK_BYTES = 135 * 1024;
const ACCEPTED_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ACCEPTED_EXT_RE = /\.(jpe?g|png|webp)$/i;
const STORAGE_FALLBACK_KEY = "wm_storage_fallback_until";
const PHOTO_VERSION_PREFIX = "wm_photo_ts_";
const STORAGE_FALLBACK_TTL_MS = 5 * 60 * 1000;

let storageUnavailableUntil = 0;

function isStorageUnavailable() {
  if (Date.now() < storageUnavailableUntil) return true;
  try {
    const raw = Number(sessionStorage.getItem(STORAGE_FALLBACK_KEY) || 0);
    if (raw > Date.now()) {
      storageUnavailableUntil = raw;
      return true;
    }
  } catch { /* ignore sessionStorage unavailability */ }
  return false;
}

function markStorageUnavailable() {
  storageUnavailableUntil = Date.now() + STORAGE_FALLBACK_TTL_MS;
  try {
    sessionStorage.setItem(STORAGE_FALLBACK_KEY, String(storageUnavailableUntil));
  } catch { /* ignore sessionStorage unavailability */ }
}

export function getProfilePhotoVersion(uid) {
  if (!uid) return "";
  try {
    return localStorage.getItem(`${PHOTO_VERSION_PREFIX}${uid}`) || "";
  } catch {
    return "";
  }
}

export function markProfilePhotoUpdated(uid) {
  if (!uid) return "";
  const ts = String(Date.now());
  try {
    localStorage.setItem(`${PHOTO_VERSION_PREFIX}${uid}`, ts);
  } catch { /* ignore storage restrictions */ }
  return ts;
}

function isStorageUnavailableError(error) {
  const code = String(error?.code || "");
  const msg = String(error?.message || "");
  return code === "storage/unknown"
    || code === "storage/bucket-not-found"
    || code === "storage/project-not-found"
    || code === "storage/unauthenticated"
    || code === "storage/unauthorized"
    || code === "storage/retry-limit-exceeded"
    || /storage\/unknown|bucket-not-found|404|not found|timed out/i.test(msg);
}

export function validateProfilePhoto(file) {
  if (!file) return "Choose a profile photo.";
  const mime = String(file.type || "").toLowerCase();
  const extOk = ACCEPTED_EXT_RE.test(String(file.name || ""));
  if (!ACCEPTED_TYPES.has(mime) && !(mime === "" && extOk)) {
    return "Choose a JPG, PNG or WebP photo.";
  }
  if (file.size > MAX_SOURCE_BYTES) return "The selected photo must be 10 MB or smaller.";
  return "";
}

const STORAGE_TIMEOUT_MS = 12000;
const READ_STORAGE_TIMEOUT_MS = 4500;

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]);
}

async function decodeImage(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await withTimeout(createImageBitmap(file), 6000, "Could not decode image in time.");
      return { width: bitmap.width, height: bitmap.height, source: bitmap, cleanup: () => bitmap.close?.() };
    } catch {
      // Fall back to HTMLImageElement below for browsers/WebViews where createImageBitmap fails on certain images.
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await withTimeout(new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read this photo. Please choose another JPG, PNG or WebP image."));
      el.src = objectUrl;
    }), 6000, "Could not load this photo. Please choose another image.");
    return { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, source: img, cleanup: () => URL.revokeObjectURL(objectUrl) };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function renderCompressedJpeg(file, maxDimension, qualities, maxBytes) {
  const image = await decodeImage(file);
  try {
    const scale = Math.min(1, maxDimension / Math.max(1, image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not process the selected photo.");
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image.source, 0, 0, canvas.width, canvas.height);

    for (const quality of qualities) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= maxBytes) return blob;
    }
    return null;
  } finally {
    image.cleanup();
  }
}

async function compressPhoto(file) {
  const validationError = validateProfilePhoto(file);
  if (validationError) throw new Error(validationError);

  const blob = await renderCompressedJpeg(file, 512, [0.82, 0.72, 0.62, 0.52, 0.42], MAX_STORED_BYTES - 1);
  if (blob) return blob;
  throw new Error("Could not compress this photo enough. Please choose another image.");
}

async function compressPhotoForFallback(file, existingBlob) {
  if (existingBlob && existingBlob.size <= MAX_FALLBACK_BYTES) return existingBlob;
  const medium = await renderCompressedJpeg(file, 384, [0.72, 0.6, 0.48, 0.36, 0.28], MAX_FALLBACK_BYTES);
  if (medium) return medium;
  const small = await renderCompressedJpeg(file, 256, [0.55, 0.42, 0.3], MAX_FALLBACK_BYTES);
  if (small) return small;
  throw new Error("Could not compress this photo enough. Please choose another image.");
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not prepare photo for upload."));
    reader.readAsDataURL(blob);
  });
}

async function uploadProfilePhotoViaServer(user, initialBlob, file) {
  const fallbackBlob = await compressPhotoForFallback(file, initialBlob);
  const dataUrl = await blobToDataUrl(fallbackBlob);
  const token = await user.getIdToken();
  const res = await withTimeout(
    fetch(`${API_BASE}/api/account/profile-photo`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ dataUrl })
    }),
    STORAGE_TIMEOUT_MS,
    "Profile photo upload timed out. Please check your connection and try again."
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Could not upload profile photo.");
  }
  return data.photoPath || `profile-photos/${user.uid}/avatar.jpg`;
}

function uidFromPhotoPath(path) {
  const match = /^profile-photos\/([A-Za-z0-9_-]{1,128})\/avatar\.jpg$/i.exec(String(path || "").trim());
  return match ? match[1] : "";
}

async function readProfilePhotoFromServer(uid) {
  if (!uid) throw new Error("Profile photo not found.");
  const headers = {};
  if (auth.currentUser) {
    const token = await auth.currentUser.getIdToken().catch(() => "");
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const v = getProfilePhotoVersion(uid);
  const qs = v ? `?v=${encodeURIComponent(v)}` : "";
  const res = await withTimeout(
    fetch(`${API_BASE}/api/profile-photos/${encodeURIComponent(uid)}${qs}`, {
      headers,
      cache: v ? "no-store" : "no-cache"
    }),
    6500,
    "Photo download timed out."
  );
  if (!res.ok) throw new Error("Profile photo not found.");
  const blob = await res.blob();
  if (!blob || blob.size < 16 || (blob.type && !/^image\//i.test(blob.type))) {
    throw new Error("Profile photo could not be read.");
  }
  return blob;
}

async function readProfilePhotoFromStorage(path) {
  const storage = await withTimeout(getFirebaseStorage(), READ_STORAGE_TIMEOUT_MS, "Could not connect to photo storage.");
  const bytes = await withTimeout(getBytes(ref(storage, path), MAX_STORED_BYTES), READ_STORAGE_TIMEOUT_MS, "Photo download timed out.");
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (arr.length < 16) throw new Error("Profile photo could not be read.");
  return new Blob([arr], { type: "image/jpeg" });
}

const compressedBlobCache = new WeakMap();
let storageWarmPromise = null;

export function warmProfilePhotoStorage() {
  if (isStorageUnavailable()) return Promise.resolve(null);
  if (!storageWarmPromise) {
    storageWarmPromise = getFirebaseStorage().catch(() => {
      storageWarmPromise = null;
      return null;
    });
  }
  return storageWarmPromise;
}

export function precompressProfilePhoto(file) {
  if (!file) return Promise.resolve(null);
  const cached = compressedBlobCache.get(file);
  if (cached) return cached;
  const promise = compressPhoto(file).catch(err => {
    compressedBlobCache.delete(file);
    throw err;
  });
  compressedBlobCache.set(file, promise);
  return promise;
}

async function uploadProfilePhotoToStorage(user, blob) {
  const storage = await withTimeout(
    warmProfilePhotoStorage().then(s => s || getFirebaseStorage()),
    6000,
    "Storage service took too long to connect."
  );
  const photoRef = ref(storage, `profile-photos/${user.uid}/avatar.jpg`);
  await withTimeout(
    uploadBytes(photoRef, blob, { contentType: "image/jpeg" }),
    STORAGE_TIMEOUT_MS,
    "Profile photo upload timed out."
  );
  return photoRef.fullPath;
}

export async function uploadProfilePhoto(user, file) {
  if (!user?.uid) throw new Error("Sign in before uploading a profile photo.");
  const blob = await precompressProfilePhoto(file);
  const expectedPath = `profile-photos/${user.uid}/avatar.jpg`;

  if (isStorageUnavailable()) {
    const path = await uploadProfilePhotoViaServer(user, blob, file);
    markProfilePhotoUpdated(user.uid);
    return path || expectedPath;
  }

  // Run server mirror and Firebase Storage in parallel and always await the server upload
  // before returning, so navigation (e.g. signup redirect) never cancels profile_photos/{uid}.
  const serverPromise = uploadProfilePhotoViaServer(user, blob, file)
    .then(path => ({ ok: true, path }))
    .catch(err => ({ ok: false, err }));

  const storagePromise = uploadProfilePhotoToStorage(user, blob)
    .then(path => ({ ok: true, path }))
    .catch(err => {
      if (isStorageUnavailableError(err)) markStorageUnavailable();
      return { ok: false, err };
    });

  const serverRes = await serverPromise;
  if (serverRes.ok) {
    await Promise.race([
      storagePromise,
      new Promise(resolve => setTimeout(resolve, 2500))
    ]);
    markProfilePhotoUpdated(user.uid);
    return serverRes.path || expectedPath;
  }

  const storageRes = await storagePromise;
  if (storageRes.ok) {
    markProfilePhotoUpdated(user.uid);
    return storageRes.path || expectedPath;
  }

  throw serverRes.err || storageRes.err || new Error("Could not upload profile photo.");
}

export async function readProfilePhoto(path) {
  const cleanPath = String(path || "").trim();
  const uid = uidFromPhotoPath(cleanPath);

  if (uid && isStorageUnavailable()) {
    try {
      return await readProfilePhotoFromServer(uid);
    } catch {
      return await readProfilePhotoFromStorage(cleanPath);
    }
  }

  if (uid) {
    if (auth.authStateReady) {
      await withTimeout(auth.authStateReady().catch(() => {}), 2000, "").catch(() => {});
    }
    if (auth.currentUser) {
      try {
        // Server API reads Firestore fallback AND Firebase Storage without browser CORS issues;
        // race with direct Storage read for fastest resolution.
        return await Promise.any([
          readProfilePhotoFromServer(uid),
          readProfilePhotoFromStorage(cleanPath).catch(err => {
            if (isStorageUnavailableError(err)) markStorageUnavailable();
            throw err;
          })
        ]);
      } catch {
        throw new Error("Profile photo not found.");
      }
    }
  }

  try {
    return await readProfilePhotoFromStorage(cleanPath);
  } catch (err) {
    if (isStorageUnavailableError(err)) markStorageUnavailable();
    if (uid) return await readProfilePhotoFromServer(uid);
    throw err;
  }
}

export async function deleteProfilePhoto(uid) {
  if (!uid) return;
  markProfilePhotoUpdated(uid);
  if (auth.currentUser?.uid === uid) {
    try {
      const token = await auth.currentUser.getIdToken();
      await withTimeout(
        fetch(`${API_BASE}/api/account/profile-photo`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` }
        }),
        6000,
        "Could not clean up photo."
      );
    } catch { /* best-effort fallback cleanup */ }
  }
  if (isStorageUnavailable()) return;
  try {
    const storage = await withTimeout(getFirebaseStorage(), 5000, "Could not connect to photo storage.");
    await withTimeout(deleteObject(ref(storage, `profile-photos/${uid}/avatar.jpg`)), 6000, "Could not clean up photo.");
  } catch (err) {
    if (err?.code === "storage/object-not-found" || isStorageUnavailableError(err)) {
      if (isStorageUnavailableError(err)) markStorageUnavailable();
      return;
    }
    throw err;
  }
}
