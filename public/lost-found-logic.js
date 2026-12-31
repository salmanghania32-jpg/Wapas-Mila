export const LF_CATEGORY_TILES = [
  { id: "ID Card", label: "CNIC", iconKey: "cnic" },
  { id: "Mobile", label: "Mobile", iconKey: "mobile" },
  { id: "Wallet", label: "Wallet", iconKey: "wallet" },
  { id: "Documents", label: "Documents", iconKey: "docs" },
  { id: "Animals & Livestock", label: "Bakri", iconKey: "livestock" },
  { id: "Other", label: "Paisay", iconKey: "cash" },
  { id: "Keys", label: "Keys", iconKey: "keys" },
  { id: "Vehicles", label: "Vehicles", iconKey: "vehicle" },
  { id: "Bag", label: "Bag", iconKey: "bag" },
  { id: "Watch", label: "Watch", iconKey: "watch" },
  { id: "Jewellery", label: "Jewellery", iconKey: "jewellery" },
  { id: "Laptop", label: "Laptop", iconKey: "laptop" }
];

export function getPostTypeMeta(rawType) {
  const type = String(rawType || "LOST").trim().toUpperCase();
  if (type === "FOUND") {
    return { key: "FOUND", label: "MILA HAI", badgeClass: "is-found" };
  }
  if (type === "STOLEN") {
    return { key: "STOLEN", label: "CHORI", badgeClass: "is-stolen" };
  }
  return { key: "LOST", label: "GUM HO GAYI", badgeClass: "is-lost" };
}

export function formatRelativeTimeUr(value, nowMs = Date.now()) {
  if (!value) return "Abhi";
  let ts = 0;
  if (typeof value === "number") {
    ts = value;
  } else if (typeof value?.toMillis === "function") {
    ts = value.toMillis();
  } else if (typeof value === "object" && value !== null && Number.isFinite(Number(value.seconds || value._seconds))) {
    ts = Number(value.seconds ?? value._seconds) * 1000;
  } else {
    const parsed = Date.parse(String(value));
    ts = Number.isFinite(parsed) ? parsed : 0;
  }
  if (!ts) return "Abhi";
  const diffMs = Math.max(0, Number(nowMs) - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 2) return "Abhi";
  if (mins < 60) return `${mins} min pehle`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ghante pehle`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} din pehle`;
  const months = Math.floor(days / 30);
  return `${months} mahine pehle`;
}

export function getMemberWorkspaceState(user, profile, { loadError = false } = {}) {
  if (!user) return "guest";
  if (loadError) return "error";
  if (!profile) return "incomplete";
  const status = String(profile.status || "").trim().toUpperCase();
  if (status === "BLOCKED") return "blocked";
  if (status === "PENDING") return "pending";
  if (status !== "APPROVED") return "rejected";
  if (user.emailVerified !== true) return "unverified";
  return "approved";
}

export function getFirstPhotoUrl(post, apiBase = "") {
  if (!post) return "";
  if (Array.isArray(post.photos) && post.photos.length) {
    const first = String(post.photos[0] || "").trim();
    if (first.startsWith("http://") || first.startsWith("https://") || first.startsWith("/")) {
      return first.startsWith("/") ? `${apiBase}${first}` : first;
    }
  }
  if (Number(post.photoCount) > 0 && post.id) {
    return `${apiBase}/api/public/posts/${encodeURIComponent(post.id)}/photos/0`;
  }
  return "";
}
