// Pure, fast, Amazon-grade Bazaar search, synonym matching, filtering & sorting logic

export const SHOES_KEYWORDS = ["joota", "jootay", "shoe", "shoes", "chappal", "sandal", "sneaker", "boot", "heel", "loafer", "jogger", "khussa", "slipper"];

const SYNONYM_GROUPS = [
  ["cheeni", "chini", "sugar"],
  ["atta", "aata", "flour", "chakki"],
  ["chawal", "rice", "basmati"],
  ["oil", "tel", "cooking oil", "ghee", "banaspati"],
  ["chai", "tea", "patti", "tapal", "lipton"],
  ["doodh", "milk", "olpers"],
  ["sabun", "soap", "detergent", "surf"],
  ["namak", "salt"],
  ["daal", "dal", "lentil"],
  ["masala", "spice", "mirch", "haldi"],
  ["joota", "jootay", "shoe", "shoes", "chappal", "sandal", "sneaker", "jogger", "khussa"],
  ["kapray", "kapra", "suit", "lawn", "kurta", "shalwar", "kameez", "shirt", "dress"],
  ["mobile", "phone", "smartphone", "earbuds", "airpods", "charger", "handsfree", "cable"],
  ["dawai", "medicine", "tablet", "syrup", "panadol"],
  ["khana", "food", "bakery", "cake", "burger", "pizza", "biryani"],
  ["pani", "paani", "water"],
  ["shahad", "honey"]
];

export function expandSearchTerms(query) {
  const clean = String(query || "").trim().toLowerCase();
  if (!clean) return [];
  const tokens = clean.split(/\s+/).filter(Boolean);
  const groups = [];
  for (const tok of tokens) {
    const alts = new Set([tok]);
    for (const grp of SYNONYM_GROUPS) {
      if (grp.some(w => w === tok || (tok.length >= 3 && w.startsWith(tok)))) {
        for (const w of grp) alts.add(w);
      }
    }
    groups.push([...alts]);
  }
  return groups;
}

export function getDiscountPct(prod) {
  const price = Number(prod?.price) || 0;
  const orig = Number(prod?.originalPrice) || 0;
  if (orig <= price || price <= 0) return 0;
  return Math.round(((orig - price) / orig) * 100);
}

export function productMatchesSearch(prod, termGroups) {
  if (!termGroups || !termGroups.length) return true;
  const hay = `${prod.title || ""} ${prod.category || ""} ${prod.description || ""} ${prod.shopName || ""} ${prod.shopCity || ""} ${prod.shopArea || ""}`.toLowerCase();
  return termGroups.every(alts => alts.some(alt => hay.includes(alt)));
}

export function productMatchesCategory(prod, category) {
  const cat = String(category || "").trim();
  if (!cat) return true;
  if (cat === "__SHOES__") {
    const hay = `${prod.title || ""} ${prod.category || ""} ${prod.description || ""}`.toLowerCase();
    return SHOES_KEYWORDS.some(k => hay.includes(k));
  }
  const pCat = String(prod.category || "").toLowerCase();
  const target = cat.toLowerCase();
  if (pCat === target) return true;
  // Friendly legacy category aliasing
  if (target === "clothing & fashion" && pCat.includes("cloth")) return true;
  if (target === "mobile & electronics" && (pCat.includes("mobile") || pCat.includes("electronic"))) return true;
  if (target === "grocery & general" && (pCat.includes("grocery") || pCat.includes("general"))) return true;
  return pCat.includes(target);
}

function bestScore(prod, shopMap) {
  const shop = shopMap.get(prod.shopId) || {};
  const disc = getDiscountPct(prod);
  const rating = Number(shop.ratingAvg ?? prod.shopRatingAvg) || 0;
  const sales = Number(prod.orderCount ?? prod.salesCount) || 0;
  const isVerified = shop.verified !== false && prod.shopVerified !== false;
  const isInStock = prod.stockStatus !== "OUT_OF_STOCK";
  const hasPhoto = Boolean(prod.imageUrl);
  return (
    (hasPhoto ? 40 : 0) +
    (isInStock ? 30 : -80) +
    (isVerified ? 18 : 0) +
    (shop.isOpen !== false ? 8 : 0) +
    Math.min(35, sales * 5) +
    Math.min(25, disc * 0.6) +
    rating * 4
  );
}

export function filterAndSortProducts(products, shops = [], filters = {}) {
  const list = Array.isArray(products) ? products : [];
  const shopMap = new Map();
  for (const s of Array.isArray(shops) ? shops : []) {
    if (s && s.id) shopMap.set(s.id, s);
  }

  const termGroups = expandSearchTerms(filters.search || "");
  const cityFilter = String(filters.city || "").trim().toLowerCase();
  const minPrice = filters.minPrice !== "" && filters.minPrice !== null && filters.minPrice !== undefined
    ? Number(filters.minPrice) : null;
  const maxPrice = filters.maxPrice !== "" && filters.maxPrice !== null && filters.maxPrice !== undefined
    ? Number(filters.maxPrice) : null;
  const minRating = Number(filters.minRating) || 0;
  const onlyDiscount = Boolean(filters.onlyDiscount);
  const onlyInStock = Boolean(filters.onlyInStock);
  const onlyOpen = Boolean(filters.onlyOpen);
  const onlyFreeDel = Boolean(filters.onlyFreeDel);

  const filtered = list.filter(p => {
    if (!p) return false;
    const shop = shopMap.get(p.shopId) || {};
    const price = Number(p.price) || 0;

    if (termGroups.length && !productMatchesSearch(p, termGroups)) return false;
    if (filters.category && !productMatchesCategory(p, filters.category)) return false;
    if (cityFilter) {
      const pCity = String(p.shopCity || shop.city || "").toLowerCase();
      if (!pCity.includes(cityFilter)) return false;
    }
    if (minPrice !== null && Number.isFinite(minPrice) && minPrice > 0 && price < minPrice) return false;
    if (maxPrice !== null && Number.isFinite(maxPrice) && maxPrice > 0 && price > maxPrice) return false;
    if (onlyDiscount && getDiscountPct(p) < 3) return false;
    if (onlyInStock && p.stockStatus === "OUT_OF_STOCK") return false;
    if (onlyOpen && shop.isOpen === false) return false;
    if (onlyFreeDel) {
      const fee = p.shopDeliveryFee !== undefined ? Number(p.shopDeliveryFee) : Number(shop.deliveryFee);
      if (Number.isFinite(fee) && fee > 0) return false;
    }
    if (minRating > 0) {
      const rating = Number(shop.ratingAvg ?? p.shopRatingAvg) || 0;
      if (rating < minRating) return false;
    }
    return true;
  });

  const sortBy = String(filters.sort || "best");
  return filtered.slice().sort((a, b) => {
    if (sortBy === "price_asc") {
      return (Number(a.price) || 0) - (Number(b.price) || 0);
    }
    if (sortBy === "price_desc") {
      return (Number(b.price) || 0) - (Number(a.price) || 0);
    }
    if (sortBy === "discount") {
      return getDiscountPct(b) - getDiscountPct(a) || (Number(a.price) || 0) - (Number(b.price) || 0);
    }
    if (sortBy === "bestseller") {
      const sa = (Number(a.orderCount ?? a.salesCount) || 0) * 100 + getDiscountPct(a);
      const sb = (Number(b.orderCount ?? b.salesCount) || 0) * 100 + getDiscountPct(b);
      return sb - sa || bestScore(b, shopMap) - bestScore(a, shopMap);
    }
    if (sortBy === "rating") {
      const ra = Number((shopMap.get(a.shopId) || {}).ratingAvg ?? a.shopRatingAvg) || 0;
      const rb = Number((shopMap.get(b.shopId) || {}).ratingAvg ?? b.shopRatingAvg) || 0;
      return rb - ra || bestScore(b, shopMap) - bestScore(a, shopMap);
    }
    if (sortBy === "newest") {
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    }
    if (sortBy === "nearest") {
      const hasA = typeof a.distanceKm === "number" && Number.isFinite(a.distanceKm);
      const hasB = typeof b.distanceKm === "number" && Number.isFinite(b.distanceKm);
      if (hasA && hasB && a.distanceKm !== b.distanceKm) {
        return a.distanceKm - b.distanceKm;
      }
      if (hasA && !hasB) return -1;
      if (!hasA && hasB) return 1;
      if (Boolean(a.isCityMatch) !== Boolean(b.isCityMatch)) {
        return a.isCityMatch ? -1 : 1;
      }
      return bestScore(b, shopMap) - bestScore(a, shopMap);
    }
    // "best" default: verified, in-stock, photo, sales, discount, rating
    return bestScore(b, shopMap) - bestScore(a, shopMap);
  });
}

export function buildSearchSuggestions(query, products = [], limit = 6) {
  const q = String(query || "").trim().toLowerCase();
  if (q.length < 1) return [];
  const groups = expandSearchTerms(q);
  const seen = new Set();
  const out = [];
  for (const p of Array.isArray(products) ? products : []) {
    if (!p?.title) continue;
    if (!productMatchesSearch(p, groups)) continue;
    const key = p.title.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: p.title, price: Number(p.price) || 0, category: p.category || "", shopCity: p.shopCity || "" });
    if (out.length >= limit) break;
  }
  return out;
}

export function computeActiveFilterCount(filters = {}) {
  let n = 0;
  if (filters.category) n++;
  if (filters.minPrice !== "" && filters.minPrice !== null && filters.minPrice !== undefined && Number(filters.minPrice) > 0) n++;
  if (filters.maxPrice !== "" && filters.maxPrice !== null && filters.maxPrice !== undefined && Number(filters.maxPrice) > 0) n++;
  if (Number(filters.minRating) > 0) n++;
  if (filters.onlyDiscount) n++;
  if (filters.onlyOpen) n++;
  if (filters.onlyFreeDel) n++;
  if (filters.sort && filters.sort !== "best") n++;
  return n;
}
