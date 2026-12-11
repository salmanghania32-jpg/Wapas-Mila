// Daily rotating welcome photography for Wapas Mila (Hero, Login, and Signup).
const FALLBACK_WELCOME_PHOTOS = [
  {
    src: "assets/welcome/scene-1.webp",
    src640: "assets/welcome/scene-1-640.webp",
    alt: "Two smiling community members in a sunlit Lahore park returning a leather satchel and keys",
    title: "Every item has a way home",
    subtitle: "Trusted community returns across Pakistan"
  },
  {
    src: "assets/welcome/scene-2.webp",
    src640: "assets/welcome/scene-2-640.webp",
    alt: "A smartphone, leather wallet, wristwatch, brass keys with a green leather fob, and morning chai on stone",
    title: "Safe & honest recoveries",
    subtitle: "Wallets, phones, watches and keys reunited daily"
  },
  {
    src: "assets/welcome/scene-3.webp",
    src640: "assets/welcome/scene-3-640.webp",
    alt: "A smiling student in a sunny Islamabad campus courtyard returning a forgotten backpack and notebook",
    title: "Campus & neighbourhood trust",
    subtitle: "Students and neighbours helping each other out"
  },
  {
    src: "assets/welcome/scene-4.webp",
    src640: "assets/welcome/scene-4-640.webp",
    alt: "A helpful cafe owner in Karachi presenting a safely kept wallet and keys across a wooden counter",
    title: "Honest hands everywhere",
    subtitle: "Local cafes and shops helping return lost essentials"
  },
  {
    src: "assets/welcome/scene-5.webp",
    src640: "assets/welcome/scene-5-640.webp",
    alt: "A joyful homeowner at a sunlit doorway receiving back a lost set of house keys with a green tag",
    title: "Back where it belongs",
    subtitle: "Small acts of honesty that brighten someone's day"
  }
];

export const WELCOME_PHOTOS = globalThis.WM_WELCOME?.photos || FALLBACK_WELCOME_PHOTOS;

export function welcomeSrcset(item) {
  if (globalThis.WM_WELCOME?.srcsetFor) return globalThis.WM_WELCOME.srcsetFor(item);
  return item?.src640 ? `${item.src640} 640w, ${item.src} 960w` : (item?.src || "");
}

export function getDailyWelcomeIndex(date = new Date()) {
  if (globalThis.WM_WELCOME?.getDailyIndex) return globalThis.WM_WELCOME.getDailyIndex(date);
  const utcDay = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  return ((utcDay % WELCOME_PHOTOS.length) + WELCOME_PHOTOS.length) % WELCOME_PHOTOS.length;
}

export function getDailyWelcomePhoto(date = new Date()) {
  return WELCOME_PHOTOS[getDailyWelcomeIndex(date)];
}
