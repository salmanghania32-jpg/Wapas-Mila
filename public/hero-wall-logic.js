// Pure, privacy-first Hero Wall helpers (shared by browser, server, Worker, and unit tests).

const CNIC_OR_PHONE_RE = /(?:\+?\d[\d\s\-()]{6,}\d)|\b\d{5}-?\d{7}-?\d\b/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function escapeCnicAndPhone(value, fallback = "") {
  const cleaned = String(value || "")
    .replace(EMAIL_RE, "")
    .replace(CNIC_OR_PHONE_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function sanitizeFirstName(raw) {
  const noPii = String(raw || "")
    .replace(EMAIL_RE, " ")
    .replace(CNIC_OR_PHONE_RE, " ")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!noPii) return "Hero";
  const first = noPii.split(" ")[0].slice(0, 18);
  if (!first) return "Hero";
  const lower = first.toLowerCase();
  if (lower === "wapas" || lower === "member" || lower === "user" || lower === "anonymous") {
    return "Hero";
  }
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

export function sanitizeCity(raw) {
  const cleaned = escapeCnicAndPhone(String(raw || "").replace(/[^\p{L}\s-]/gu, " ").trim());
  if (!cleaned) return "Shorkot";
  return cleaned.split(" ").slice(0, 2).map(w => w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : "").join(" ").trim() || "Shorkot";
}

export function currentMonthKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatRelativeDays(tsMs, nowMs = Date.now()) {
  const ms = Number(tsMs) || 0;
  if (!ms) return "Haal hi mein";
  const diffDays = Math.floor(Math.max(0, nowMs - ms) / 86400000);
  if (diffDays <= 0) return "Aaj";
  if (diffDays === 1) return "1 din pehle";
  if (diffDays < 7) return `${diffDays} din pehle`;
  const weeks = Math.floor(diffDays / 7);
  if (weeks === 1) return "1 hafta pehle";
  if (diffDays < 30) return `${weeks} haftay pehle`;
  const months = Math.floor(diffDays / 30);
  return months === 1 ? "1 mahina pehle" : `${months} mahine pehle`;
}

export function formatReturnItemLabel(itemTitle, category) {
  const cat = String(category || "").toLowerCase();
  const safeTitle = escapeCnicAndPhone(itemTitle, "").slice(0, 38);
  const lowTitle = safeTitle.toLowerCase();

  if (cat.includes("id card") || lowTitle.includes("cnic") || lowTitle.includes("id card") || lowTitle.includes("shanakhti")) {
    return { title: "CNIC", sub: "CNIC wapas kiya", icon: "id" };
  }
  if (cat.includes("mobile") || lowTitle.includes("phone") || lowTitle.includes("iphone") || lowTitle.includes("samsung") || lowTitle.includes("mobile")) {
    return { title: "Mobile Phone", sub: "Mobile wapas kiya", icon: "phone" };
  }
  if (cat.includes("wallet") || lowTitle.includes("wallet") || lowTitle.includes("purse") || lowTitle.includes("batwa")) {
    return { title: "Wallet / Batwa", sub: "Wallet wapas kiya", icon: "wallet" };
  }
  if (cat.includes("keys") || lowTitle.includes("chabi") || lowTitle.includes("key")) {
    return { title: "Chabiyan", sub: "Chabi wapas ki", icon: "key" };
  }
  if (cat.includes("bag") || lowTitle.includes("bag") || lowTitle.includes("basta")) {
    return { title: "Bag", sub: "Bag wapas kiya", icon: "bag" };
  }
  if (cat.includes("document") || lowTitle.includes("document") || lowTitle.includes("kaghaz") || lowTitle.includes("passport") || lowTitle.includes("degree")) {
    return { title: "Zaroori Kaghaz", sub: "Documents wapas kiye", icon: "doc" };
  }
  if (cat.includes("bike") || cat.includes("vehicle") || lowTitle.includes("bike") || lowTitle.includes("motorcycle") || lowTitle.includes("car")) {
    return { title: "Gaari / Bike", sub: "Gaari wapas ki", icon: "bike" };
  }
  if (cat.includes("jewel") || lowTitle.includes("ring") || lowTitle.includes("gold") || lowTitle.includes("sona")) {
    return { title: "Zewar", sub: "Zewar wapas kiya", icon: "gift" };
  }
  const cleanTitle = safeTitle || escapeCnicAndPhone(category, "Khoi Cheez");
  return { title: cleanTitle.slice(0, 26), sub: `${cleanTitle.split(" ")[0] || "Cheez"} wapas ki`, icon: "gift" };
}

export function normalizeHeroRecord(raw = {}, monthKey = currentMonthKey()) {
  const verifiedReturns = Math.max(0, Math.floor(Number(raw.verifiedReturns) || 0));
  const monthlyReturns = Math.max(
    0,
    Math.floor(Number(raw.monthlyReturns !== undefined ? raw.monthlyReturns : (raw.month === monthKey ? raw.monthlyStars : 0)) || 0)
  );
  const thanksCount = Math.max(0, Math.floor(Number(raw.thanksCount) || 0));
  return {
    uid: String(raw.uid || raw.id || "").trim(),
    firstName: sanitizeFirstName(raw.firstName || raw.displayName || raw.publicAlias || "Hero"),
    city: sanitizeCity(raw.city || raw.cityName || "Shorkot"),
    photoUrl: typeof raw.photoUrl === "string" && (raw.photoUrl.startsWith("/") || /^https?:\/\//i.test(raw.photoUrl)) ? raw.photoUrl : "",
    verifiedReturns,
    monthlyReturns,
    monthlyStars: Math.max(0, Math.floor(Number(raw.monthlyStars) || monthlyReturns)),
    reputationScore: Math.max(0, Math.round(Number(raw.reputationScore) || 100)),
    thanksCount,
    lastItemTitle: escapeCnicAndPhone(raw.lastItemTitle || "", ""),
    lastItemCategory: escapeCnicAndPhone(raw.lastItemCategory || "", ""),
    lastReturnedAt: Number(raw.lastReturnedAt || 0),
    verified: raw.verified !== false && verifiedReturns > 0
  };
}

export function filterAndSortHeroes(heroes = [], { tab = "month", city = "" } = {}) {
  const cityLow = String(city || "").trim().toLowerCase();
  const list = (Array.isArray(heroes) ? heroes : [])
    .filter(h => h && h.verified && h.verifiedReturns > 0)
    .filter(h => !cityLow || String(h.city || "").toLowerCase().includes(cityLow));

  const sorted = [...list].sort((a, b) => {
    if (tab === "month") {
      if (b.monthlyReturns !== a.monthlyReturns) return b.monthlyReturns - a.monthlyReturns;
    }
    if (b.verifiedReturns !== a.verifiedReturns) return b.verifiedReturns - a.verifiedReturns;
    if (b.thanksCount !== a.thanksCount) return b.thanksCount - a.thanksCount;
    return (b.lastReturnedAt || 0) - (a.lastReturnedAt || 0);
  });

  if (tab === "month") {
    const monthlyOnly = sorted.filter(h => h.monthlyReturns > 0);
    return monthlyOnly;
  }
  return sorted;
}

export function buildPodium(sortedHeroes = []) {
  return {
    first: sortedHeroes[0] || null,
    second: sortedHeroes[1] || null,
    third: sortedHeroes[2] || null
  };
}
