import { FALLBACK_WELCOME_PHOTOS } from "./welcome-feed.js";

// Daily rotating welcome photography for Wapas Mila (Hero, Login, and Signup).
const LOCAL_WELCOME_PHOTOS = FALLBACK_WELCOME_PHOTOS.map(item => ({ ...item }));

export const WELCOME_PHOTOS = globalThis.WM_WELCOME?.photos || LOCAL_WELCOME_PHOTOS;

export function welcomeSrcset(item) {
  if (globalThis.WM_WELCOME?.srcsetFor) return globalThis.WM_WELCOME.srcsetFor(item);
  if (!item?.src640 || item.src640 === item.src) return item?.src || "";
  const smallW = item.src.includes("bing.com/") ? "800w" : "640w";
  const largeW = item.src.includes("bing.com/") ? "1366w" : "960w";
  return `${item.src640} ${smallW}, ${item.src} ${largeW}`;
}

export function getDailyWelcomeIndex(date = new Date()) {
  if (globalThis.WM_WELCOME?.getDailyIndex) return globalThis.WM_WELCOME.getDailyIndex(date);
  const utcDay = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  return ((utcDay % WELCOME_PHOTOS.length) + WELCOME_PHOTOS.length) % WELCOME_PHOTOS.length;
}

export function getDailyWelcomePhoto(date = new Date()) {
  return WELCOME_PHOTOS[getDailyWelcomeIndex(date)];
}

export function fallbackWelcomeScene(index) {
  if (globalThis.WM_WELCOME?.markBroken) return globalThis.WM_WELCOME.markBroken(index);
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= WELCOME_PHOTOS.length) return null;
  WELCOME_PHOTOS[idx] = { ...LOCAL_WELCOME_PHOTOS[idx] };
  return WELCOME_PHOTOS[idx];
}

export async function loadDailyWelcomePhotos(options) {
  if (globalThis.WM_WELCOME?.loadDailyPhotos) {
    return globalThis.WM_WELCOME.loadDailyPhotos(options);
  }
  return { photos: WELCOME_PHOTOS, updated: false, source: "local-fallback" };
}
