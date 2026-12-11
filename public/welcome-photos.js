// Daily rotating welcome photography for Wapas Mila (Hero, Login, and Signup).
export const WELCOME_PHOTOS = [
  {
    src: "/src/assets/images/welcome_community_return_1796965645044.jpg",
    alt: "Two smiling community members in a sunlit Lahore park returning a leather satchel and keys",
    title: "Every item has a way home",
    subtitle: "Trusted community returns across Pakistan"
  },
  {
    src: "/src/assets/images/welcome_everyday_essentials_1796965645826.jpg",
    alt: "A smartphone, leather wallet, wristwatch, brass keys with a green leather fob, and morning chai on stone",
    title: "Safe & honest recoveries",
    subtitle: "Wallets, phones, watches and keys reunited daily"
  },
  {
    src: "/src/assets/images/welcome_campus_help_1796965645145.jpg",
    alt: "A smiling student in a sunny Islamabad campus courtyard returning a forgotten backpack and notebook",
    title: "Campus & neighbourhood trust",
    subtitle: "Students and neighbours helping each other out"
  },
  {
    src: "/src/assets/images/welcome_cafe_honesty_1796965647212.jpg",
    alt: "A helpful cafe owner in Karachi presenting a safely kept wallet and keys across a wooden counter",
    title: "Honest hands everywhere",
    subtitle: "Local cafes and shops helping return lost essentials"
  },
  {
    src: "/src/assets/images/welcome_home_keys_1796965647627.jpg",
    alt: "A joyful homeowner at a sunlit doorway receiving back a lost set of house keys with a green tag",
    title: "Back where it belongs",
    subtitle: "Small acts of honesty that brighten someone's day"
  }
];

export function getDailyWelcomeIndex(date = new Date()) {
  const startOfYear = new Date(date.getFullYear(), 0, 0);
  const diffMs = date - startOfYear;
  const dayOfYear = Math.floor(diffMs / 86_400_000);
  return ((dayOfYear % WELCOME_PHOTOS.length) + WELCOME_PHOTOS.length) % WELCOME_PHOTOS.length;
}

export function getDailyWelcomePhoto(date = new Date()) {
  return WELCOME_PHOTOS[getDailyWelcomeIndex(date)];
}
