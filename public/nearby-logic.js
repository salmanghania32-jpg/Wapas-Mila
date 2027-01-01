// Pure, zero-dependency nearby shop & distance logic for Wapas Mila Bazaar.
// Shared across Bazaar, Shop Manager, filters, and unit tests.

export const NEARBY_RADIUS_KM = 10;

function parseCoord(val) {
  if (val === null || val === undefined || val === "") return NaN;
  const n = Number(val);
  return Number.isFinite(n) ? n : NaN;
}

export function normalizeShopLocation(input) {
  if (!input || typeof input !== "object") return null;
  const latRaw = parseCoord(input.lat ?? input.latitude);
  const lngRaw = parseCoord(input.lng ?? input.longitude);
  if (!Number.isFinite(latRaw) || !Number.isFinite(lngRaw)) return null;
  if (latRaw < -90 || latRaw > 90 || lngRaw < -180 || lngRaw > 180) return null;

  const lat = Number(latRaw.toFixed(6));
  const lng = Number(lngRaw.toFixed(6));
  const accRaw = parseCoord(input.accuracy);
  const accuracy = Number.isFinite(accRaw) && accRaw >= 0 && accRaw <= 50000
    ? Math.round(accRaw)
    : null;

  return { lat, lng, accuracy };
}

export function calculateDistanceKm(fromLoc, toLoc) {
  const a = normalizeShopLocation(fromLoc);
  const b = normalizeShopLocation(toLoc);
  if (!a || !b) return null;

  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  const km = 6371 * c;
  if (!Number.isFinite(km) || km < 0) return null;
  return km < 10 ? Math.round(km * 10) / 10 : Math.round(km);
}

export function isNearbyDistance(distanceKm, maxKm = NEARBY_RADIUS_KM) {
  return typeof distanceKm === "number" && Number.isFinite(distanceKm) && distanceKm >= 0 && distanceKm <= maxKm;
}

export function formatDistanceBadge(distanceKm) {
  if (typeof distanceKm !== "number" || !Number.isFinite(distanceKm) || distanceKm < 0) return "";
  if (distanceKm < 0.2) return "Bilkul paas";
  if (distanceKm < 10) return `${distanceKm.toFixed(1).replace(/\.0$/, "")} km`;
  return `${Math.round(distanceKm)} km`;
}

export function resolveShopLocationForProduct(prod, shopMap) {
  const direct = normalizeShopLocation(prod?.shopLocation);
  if (direct) return direct;
  if (shopMap && prod?.shopId) {
    const shop = shopMap.get(prod.shopId);
    if (shop) return normalizeShopLocation(shop.shopLocation || shop.location);
  }
  return null;
}

export function matchesBuyerCity(itemCity, buyerCity) {
  const a = String(itemCity || "").trim().toLowerCase();
  const b = String(buyerCity || "").trim().toLowerCase();
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

export function extractAvailableCities(shops = [], limit = 6) {
  const seen = new Map();
  for (const s of Array.isArray(shops) ? shops : []) {
    const raw = String(s?.city || "").trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!seen.has(key)) seen.set(key, { name: raw, count: 1 });
    else seen.get(key).count += 1;
  }
  return [...seen.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(c => c.name);
}

export function enrichShopWithDistance(shop, buyerLoc, maxKm = NEARBY_RADIUS_KM, buyerCity = "") {
  if (!shop) return shop;
  const shopLoc = normalizeShopLocation(shop.shopLocation || shop.location);
  const distanceKm = buyerLoc && shopLoc ? calculateDistanceKm(buyerLoc, shopLoc) : null;
  const isNearby = isNearbyDistance(distanceKm, maxKm);
  const distanceLabel = formatDistanceBadge(distanceKm);
  const isCityMatch = !distanceLabel && matchesBuyerCity(shop.city, buyerCity);
  return {
    ...shop,
    shopLocation: shopLoc,
    distanceKm,
    isNearby,
    distanceLabel,
    isCityMatch
  };
}

export function enrichProductWithDistance(prod, buyerLoc, shopMap, maxKm = NEARBY_RADIUS_KM, buyerCity = "") {
  if (!prod) return prod;
  const shopLoc = resolveShopLocationForProduct(prod, shopMap);
  const distanceKm = buyerLoc && shopLoc ? calculateDistanceKm(buyerLoc, shopLoc) : null;
  const isNearby = isNearbyDistance(distanceKm, maxKm);
  const distanceLabel = formatDistanceBadge(distanceKm);
  const shopCity = prod.shopCity || (shopMap && prod.shopId ? shopMap.get(prod.shopId)?.city : "") || "";
  const isCityMatch = !distanceLabel && matchesBuyerCity(shopCity, buyerCity);
  return {
    ...prod,
    shopLocation: shopLoc,
    distanceKm,
    isNearby,
    distanceLabel,
    isCityMatch
  };
}

// Always keeps ALL shops visible. Pinned shops sort closest-first at the top,
// matching buyerCity shops appear next, and all other shops remain below.
export function sortShopsByNearest(shops = [], buyerLoc = null, maxKm = NEARBY_RADIUS_KM, buyerCity = "") {
  const hasLoc = Boolean(normalizeShopLocation(buyerLoc));
  const cleanCity = String(buyerCity || "").trim();
  const list = (Array.isArray(shops) ? shops : []).map(s => enrichShopWithDistance(s, buyerLoc, maxKm, cleanCity));
  if (!hasLoc && !cleanCity) return list;

  return list.slice().sort((a, b) => {
    const hasA = typeof a.distanceKm === "number";
    const hasB = typeof b.distanceKm === "number";
    if (hasA && hasB) {
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    } else if (hasA) {
      return -1;
    } else if (hasB) {
      return 1;
    }
    if (a.isCityMatch !== b.isCityMatch) {
      return a.isCityMatch ? -1 : 1;
    }
    const openDiff = (b.isOpen !== false ? 1 : 0) - (a.isOpen !== false ? 1 : 0);
    if (openDiff) return openDiff;
    return (Number(b.ratingAvg) || 0) - (Number(a.ratingAvg) || 0);
  });
}

// Always keeps ALL products visible. Products from closest pinned shops appear first,
// then matching buyerCity products, then everything else.
export function sortProductsByNearest(products = [], buyerLoc = null, shops = [], maxKm = NEARBY_RADIUS_KM, buyerCity = "") {
  const shopMap = new Map();
  for (const s of Array.isArray(shops) ? shops : []) {
    if (s && s.id) shopMap.set(s.id, s);
  }
  const hasLoc = Boolean(normalizeShopLocation(buyerLoc));
  const cleanCity = String(buyerCity || "").trim();
  const list = (Array.isArray(products) ? products : []).map(p => enrichProductWithDistance(p, buyerLoc, shopMap, maxKm, cleanCity));
  if (!hasLoc && !cleanCity) return list;

  return list.slice().sort((a, b) => {
    const hasA = typeof a.distanceKm === "number";
    const hasB = typeof b.distanceKm === "number";
    if (hasA && hasB) {
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    } else if (hasA) {
      return -1;
    } else if (hasB) {
      return 1;
    }
    if (a.isCityMatch !== b.isCityMatch) {
      return a.isCityMatch ? -1 : 1;
    }
    return 0;
  });
}

export function buildNearbyStatusText(buyerLoc, shops = [], maxKm = NEARBY_RADIUS_KM, opts = {}) {
  const buyerCity = String(opts.buyerCity || buyerLoc?.city || "").trim();
  const source = String(opts.source || buyerLoc?.source || "gps");
  const norm = normalizeShopLocation(buyerLoc);

  if (!norm && !buyerCity) {
    return "Sab se qareeb dukaanen aur un ke products upar dekho — baqi sab bhi show honge.";
  }

  const enriched = (Array.isArray(shops) ? shops : []).map(s => enrichShopWithDistance(s, norm, maxKm, buyerCity));
  const pinnedCount = enriched.filter(s => typeof s.distanceKm === "number").length;
  const nearCount = enriched.filter(s => s.isNearby).length;
  const cityCount = enriched.filter(s => s.isCityMatch).length;

  const accTxt = source === "gps" && norm?.accuracy !== null && norm?.accuracy !== undefined ? ` (±${norm.accuracy} m)` : "";

  if (nearCount > 0) {
    return `${nearCount} nazdeeki dukaan${nearCount === 1 ? "" : "en"}${accTxt} sab se upar hain — baqi sab neeche show hain.`;
  }
  if (pinnedCount > 0) {
    return `Exact GPS on hai${accTxt} · Qareeb tareen dukaanen upar hain, baqi sab neeche show hain.`;
  }
  if (buyerCity && cityCount > 0) {
    return `${buyerCity} ki ${cityCount} dukaan${cityCount === 1 ? "" : "en"} sab se upar hain — baqi sab neeche show hain.`;
  }
  if (buyerCity) {
    return `Selected shehar: ${buyerCity} · Sab dukaanen show hain.`;
  }
  return `Exact GPS on hai${accTxt} · Abhi kisi dukaan ne GPS pin nahi lagayi, sab dukaanen show hain.`;
}
