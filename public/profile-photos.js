import { getFirebaseStorage } from "./firebase-config.js";
import { getBytes, ref, uploadBytes, deleteObject } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_STORED_BYTES = 512 * 1024;
const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function validateProfilePhoto(file) {
  if (!file) return "Choose a profile photo.";
  if (!ACCEPTED_TYPES.has(file.type)) return "Choose a JPG, PNG or WebP photo.";
  if (file.size > MAX_SOURCE_BYTES) return "The selected photo must be 10 MB or smaller.";
  return "";
}

const STORAGE_TIMEOUT_MS = 15000;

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

async function compressPhoto(file) {
  const validationError = validateProfilePhoto(file);
  if (validationError) throw new Error(validationError);

  const image = await decodeImage(file);
  try {
    const scale = Math.min(1, 512 / Math.max(1, image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not process the selected photo.");
    context.drawImage(image.source, 0, 0, canvas.width, canvas.height);

    for (const quality of [0.82, 0.72, 0.62, 0.52, 0.42]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size < MAX_STORED_BYTES) return blob;
    }
    throw new Error("Could not compress this photo enough. Please choose another image.");
  } finally {
    image.cleanup();
  }
}

const compressedBlobCache = new WeakMap();
let storageWarmPromise = null;

export function warmProfilePhotoStorage() {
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

export async function uploadProfilePhoto(user, file) {
  if (!user?.uid) throw new Error("Sign in before uploading a profile photo.");
  const [blob, storage] = await Promise.all([
    precompressProfilePhoto(file),
    withTimeout(
      warmProfilePhotoStorage().then(s => s || getFirebaseStorage()),
      8000,
      "Storage service took too long to connect. Please try again."
    )
  ]);
  const photoRef = ref(storage, `profile-photos/${user.uid}/avatar.jpg`);
  await withTimeout(
    uploadBytes(photoRef, blob, { contentType: "image/jpeg" }),
    STORAGE_TIMEOUT_MS,
    "Profile photo upload timed out. Please check your internet connection or choose a smaller photo."
  );
  return photoRef.fullPath;
}

export async function readProfilePhoto(path) {
  const storage = await withTimeout(getFirebaseStorage(), 6000, "Could not connect to photo storage.");
  const bytes = await withTimeout(getBytes(ref(storage, path), MAX_STORED_BYTES), 8000, "Photo download timed out.");
  return new Blob([bytes], { type: "image/jpeg" });
}

export async function deleteProfilePhoto(uid) {
  const storage = await withTimeout(getFirebaseStorage(), 6000, "Could not connect to photo storage.");
  await withTimeout(deleteObject(ref(storage, `profile-photos/${uid}/avatar.jpg`)), 8000, "Could not clean up photo.");
}
