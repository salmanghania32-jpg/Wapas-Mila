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

async function decodeImage(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { width: bitmap.width, height: bitmap.height, source: bitmap, cleanup: () => bitmap.close?.() };
    } catch {
      // Fall back to HTMLImageElement below for browsers/WebViews where createImageBitmap fails on certain images.
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read this photo. Please choose another JPG, PNG or WebP image."));
      el.src = objectUrl;
    });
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

export async function uploadProfilePhoto(user, file) {
  if (!user?.uid) throw new Error("Sign in before uploading a profile photo.");
  const blob = await compressPhoto(file);
  const storage = await getFirebaseStorage();
  const photoRef = ref(storage, `profile-photos/${user.uid}/avatar.jpg`);
  await uploadBytes(photoRef, blob, { contentType: "image/jpeg" });
  return photoRef.fullPath;
}

export async function readProfilePhoto(path) {
  const storage = await getFirebaseStorage();
  const bytes = await getBytes(ref(storage, path), MAX_STORED_BYTES);
  return new Blob([bytes], { type: "image/jpeg" });
}

export async function deleteProfilePhoto(uid) {
  const storage = await getFirebaseStorage();
  await deleteObject(ref(storage, `profile-photos/${uid}/avatar.jpg`));
}
