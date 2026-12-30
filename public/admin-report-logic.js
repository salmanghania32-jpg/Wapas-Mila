// Pure shared logic for Wapas Mila Admin Report, real ratings, weekly chart,
// Laal Khabar alerts, and privacy-safe Monthly Hero Wall Champions.
// Zero Node/DOM dependencies so it runs in browser, Express, Worker, and node:test.

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const ROMAN_DAYS = Object.freeze([
  "Itwar",    // 0 = Sun
  "Peer",     // 1 = Mon
  "Mangal",   // 2 = Tue
  "Budh",     // 3 = Wed
  "Jumeraat", // 4 = Thu
  "Jummah",   // 5 = Fri
  "Hafta"     // 6 = Sat
]);

export function formatRs(amount) {
  const n = Math.round(Number(amount) || 0);
  const sign = n < 0 ? "-" : "";
  return `${sign}Rs. ${Math.abs(n).toLocaleString("en-PK")}`;
}

export function normalizePeriod(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "today" || v === "aaj") return "today";
  if (v === "month" || v === "mahina") return "month";
  return "week";
}

function toPktDate(ms) {
  return new Date(Number(ms || 0) + PKT_OFFSET_MS);
}

export function getMonthKey(ms = Date.now()) {
  const d = toPktDate(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function getPreviousMonthKey(ms = Date.now()) {
  const d = toPktDate(ms);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth(); // 0..11; 0 => previous year Dec
  if (m === 0) {
    y -= 1;
    m = 12;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function getPeriodBounds(period = "week", nowMs = Date.now()) {
  const p = normalizePeriod(period);
  const pkt = toPktDate(nowMs);
  const startOfTodayPktMs = Date.UTC(pkt.getUTCFullYear(), pkt.getUTCMonth(), pkt.getUTCDate());
  if (p === "today") {
    return { period: p, startMs: startOfTodayPktMs - PKT_OFFSET_MS, endMs: nowMs + DAY_MS };
  }
  if (p === "month") {
    const startOfMonthPktMs = Date.UTC(pkt.getUTCFullYear(), pkt.getUTCMonth(), 1);
    return { period: p, startMs: startOfMonthPktMs - PKT_OFFSET_MS, endMs: nowMs + DAY_MS };
  }
  return { period: "week", startMs: startOfTodayPktMs - 6 * DAY_MS - PKT_OFFSET_MS, endMs: nowMs + DAY_MS };
}

export function isInPeriod(tsMs, period = "week", nowMs = Date.now()) {
  const n = Number(tsMs) || 0;
  if (n <= 0) return false;
  const { startMs, endMs } = getPeriodBounds(period, nowMs);
  return n >= startMs && n <= endMs;
}

export function isInMonthKey(tsMs, monthKey) {
  const n = Number(tsMs) || 0;
  if (n <= 0 || !monthKey) return false;
  return getMonthKey(n) === String(monthKey);
}

export function orderTimestampMs(order) {
  if (!order) return 0;
  return Number(order.deliveredAt || order.updatedAt || order.createdAt || 0) || 0;
}

export function normalizePkPhone(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(2);
  if (digits.startsWith("9203") && digits.length === 13) digits = `92${digits.slice(3)}`;
  if (/^923\d{9}$/.test(digits)) return digits;
  if (/^03\d{9}$/.test(digits)) return `92${digits.slice(1)}`;
  if (/^3\d{9}$/.test(digits)) return `92${digits}`;
  return "";
}

export function safeWhatsappHref(rawPhone, text = "") {
  const digits = normalizePkPhone(rawPhone);
  if (!digits) return "";
  const q = String(text || "").trim();
  return q ? `https://wa.me/${digits}?text=${encodeURIComponent(q.slice(0, 500))}` : `https://wa.me/${digits}`;
}

export function safeTelHref(rawPhone) {
  const digits = normalizePkPhone(rawPhone);
  if (!digits) return "";
  return `tel:+${digits}`;
}

export function computeRatingStats(reviews = []) {
  const list = Array.isArray(reviews) ? reviews : [];
  if (!list.length) return { avgRating: 0, reviewCount: 0, lowStarCount: 0 };
  let sum = 0;
  let low = 0;
  for (const r of list) {
    const s = Math.min(5, Math.max(1, Math.round(Number(r?.stars) || 0)));
    sum += s;
    if (s < 3) low++;
  }
  return {
    avgRating: Math.round((sum / list.length) * 10) / 10,
    reviewCount: list.length,
    lowStarCount: low
  };
}

function normCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
}

function inFilter(tsMs, period, nowMs, monthKeyOverride) {
  if (monthKeyOverride) return isInMonthKey(tsMs, monthKeyOverride);
  return isInPeriod(tsMs, period, nowMs);
}

/**
 * Rank shops strictly by DELIVERED orders in the requested period.
 * Returned / cancelled orders NEVER boost ranking.
 * Star ratings come exclusively from real customer reviews.
 */
export function rankShops({
  shops = [],
  orders = [],
  reviews = [],
  warnings = [],
  period = "week",
  nowMs = Date.now(),
  monthKey = ""
} = {}) {
  const reviewsByShop = new Map();
  for (const r of reviews || []) {
    const sid = String(r?.shopId || "").trim();
    if (!sid) continue;
    if (!reviewsByShop.has(sid)) reviewsByShop.set(sid, []);
    reviewsByShop.get(sid).push(r);
  }

  const warningsByShop = new Map();
  for (const w of warnings || []) {
    if (String(w?.entityType || "").toLowerCase() !== "shop") continue;
    const sid = String(w?.entityId || "").trim();
    if (!sid) continue;
    warningsByShop.set(sid, (warningsByShop.get(sid) || 0) + 1);
  }

  const statsByShop = new Map();
  for (const o of orders || []) {
    const sid = String(o?.shopId || "").trim();
    if (!sid) continue;
    const ts = String(o?.status || "").toUpperCase() === "DELIVERED"
      ? orderTimestampMs(o)
      : Number(o?.updatedAt || o?.createdAt || 0);
    if (!inFilter(ts, period, nowMs, monthKey)) continue;
    if (!statsByShop.has(sid)) {
      statsByShop.set(sid, { deliveredOrders: 0, totalOrders: 0, returnedCount: 0, cancelledCount: 0, sale: 0 });
    }
    const st = statsByShop.get(sid);
    const status = String(o?.status || "").toUpperCase();
    st.totalOrders += 1;
    if (status === "DELIVERED") {
      st.deliveredOrders += 1;
      st.sale += Math.max(0, Math.round(Number(o?.totalAmount || o?.subtotal || 0)));
    } else if (status === "RETURNED") {
      st.returnedCount += 1;
    } else if (status === "CANCELLED") {
      st.cancelledCount += 1;
    }
  }

  const ranked = (shops || []).map(shop => {
    const id = String(shop?.id || shop?.shopId || "").trim();
    const st = statsByShop.get(id) || { deliveredOrders: 0, totalOrders: 0, returnedCount: 0, cancelledCount: 0, sale: 0 };
    const shopReviews = reviewsByShop.get(id) || [];
    const rating = computeRatingStats(shopReviews);
    const warningCount = warningsByShop.get(id) || 0;
    const phone = String(shop?.whatsapp || shop?.phone || "").trim();
    return {
      id,
      ownerUid: String(shop?.ownerUid || "").trim(),
      name: String(shop?.name || "Dukaan").trim(),
      city: String(shop?.city || "Shorkot").trim(),
      category: String(shop?.category || "").trim(),
      status: String(shop?.status || "PENDING").trim().toUpperCase(),
      payoutHold: Boolean(shop?.payoutHold),
      whatsapp: phone,
      referralCodeUsed: normCode(shop?.referralCodeUsed),
      deliveredOrders: st.deliveredOrders,
      totalOrders: st.totalOrders,
      sale: st.sale,
      returnedCount: st.returnedCount,
      cancelledCount: st.cancelledCount,
      avgRating: rating.avgRating,
      reviewCount: rating.reviewCount,
      lowStarCount: rating.lowStarCount,
      warningCount
    };
  }).sort((a, b) =>
    (b.deliveredOrders - a.deliveredOrders) ||
    (b.sale - a.sale) ||
    (b.avgRating - a.avgRating) ||
    (a.returnedCount - b.returnedCount) ||
    a.name.localeCompare(b.name)
  );

  const activeRanked = ranked.filter(s => s.status !== "REJECTED");
  const bestShop = activeRanked.find(s => s.deliveredOrders > 0) || activeRanked[0] || null;

  // Weakest shop: prefer approved shops with low delivered orders, high returns, low star reviews, or warnings.
  const weakCandidates = activeRanked.filter(s => s.status === "APPROVED" && (!bestShop || s.id !== bestShop.id || activeRanked.length === 1));
  const pool = weakCandidates.length ? weakCandidates : activeRanked.filter(s => !bestShop || s.id !== bestShop.id);
  const weakestShop = pool.length
    ? [...pool].sort((a, b) => {
        const aRisk = (a.returnedCount * 3) + (a.lowStarCount * 4) + (a.warningCount * 5) - (a.deliveredOrders * 2);
        const bRisk = (b.returnedCount * 3) + (b.lowStarCount * 4) + (b.warningCount * 5) - (b.deliveredOrders * 2);
        if (bRisk !== aRisk) return bRisk - aRisk;
        return (a.deliveredOrders - b.deliveredOrders) || (b.returnedCount - a.returnedCount) || (a.avgRating - b.avgRating);
      })[0]
    : null;

  return { list: ranked, bestShop, weakestShop };
}

/**
 * Rank resellers strictly by DELIVERED orders in the requested period.
 * Pending and Paid commissions are reported separately in Rs.
 */
export function rankResellers({
  resellers = [],
  orders = [],
  commissions = [],
  period = "week",
  nowMs = Date.now(),
  monthKey = ""
} = {}) {
  const byCode = new Map();
  const byUid = new Map();

  const rows = (resellers || []).map(r => {
    const uid = String(r?.uid || r?.id || "").trim();
    const code = normCode(r?.code);
    const row = {
      id: uid,
      uid,
      code,
      name: String(r?.fullName || r?.name || "Reseller").trim(),
      city: String(r?.city || "Shorkot").trim(),
      whatsapp: String(r?.whatsapp || r?.phone || "").trim(),
      payoutNumber: String(r?.payoutNumber || "").trim(),
      status: String(r?.status || "APPROVED").trim().toUpperCase(),
      payoutHold: Boolean(r?.payoutHold),
      totalOrders: 0,
      deliveredOrders: 0,
      returnedOrders: 0,
      pendingAmount: 0,
      paidAmount: 0
    };
    if (code) byCode.set(code, row);
    if (uid) byUid.set(uid, row);
    return row;
  });

  for (const o of orders || []) {
    const code = normCode(o?.referralCode);
    const target = (code && byCode.get(code)) || null;
    if (!target) continue;
    const status = String(o?.status || "").toUpperCase();
    const ts = status === "DELIVERED" ? orderTimestampMs(o) : Number(o?.updatedAt || o?.createdAt || 0);
    if (!inFilter(ts, period, nowMs, monthKey)) continue;
    target.totalOrders += 1;
    if (status === "DELIVERED") target.deliveredOrders += 1;
    else if (status === "RETURNED") target.returnedOrders += 1;
  }

  for (const c of commissions || []) {
    const uid = String(c?.resellerUid || "").trim();
    const target = byUid.get(uid);
    if (!target) continue;
    const st = String(c?.status || "").toUpperCase();
    if (st === "CANCELLED" || st === "RETURNED" || st === "REJECTED") continue;
    const amount = Math.max(0, Math.round(Number(c?.amount) || 0));
    if (st === "PAID") target.paidAmount += amount;
    else target.pendingAmount += amount; // PENDING or APPROVED awaiting payout
  }

  rows.sort((a, b) =>
    (b.deliveredOrders - a.deliveredOrders) ||
    ((b.paidAmount + b.pendingAmount) - (a.paidAmount + a.pendingAmount)) ||
    (b.totalOrders - a.totalOrders) ||
    a.name.localeCompare(b.name)
  );

  return { list: rows, bestReseller: rows.find(r => r.deliveredOrders > 0) || rows[0] || null };
}

/**
 * Rank partners by shops brought and DELIVERED orders from those shops.
 * Pending and Paid commissions are reported separately in Rs.
 */
export function rankPartners({
  partners = [],
  shops = [],
  orders = [],
  commissions = [],
  period = "week",
  nowMs = Date.now(),
  monthKey = ""
} = {}) {
  const byCode = new Map();
  const byId = new Map();
  const byUid = new Map();
  const shopsByPartnerCode = new Map();

  for (const s of shops || []) {
    const code = normCode(s?.referralCodeUsed);
    if (!code) continue;
    const sid = String(s?.id || s?.shopId || "").trim();
    if (!sid) continue;
    if (!shopsByPartnerCode.has(code)) shopsByPartnerCode.set(code, new Set());
    shopsByPartnerCode.get(code).add(sid);
  }

  const deliveredByShop = new Map();
  for (const o of orders || []) {
    if (String(o?.status || "").toUpperCase() !== "DELIVERED") continue;
    if (!inFilter(orderTimestampMs(o), period, nowMs, monthKey)) continue;
    const sid = String(o?.shopId || "").trim();
    if (!sid) continue;
    deliveredByShop.set(sid, (deliveredByShop.get(sid) || 0) + 1);
  }

  const rows = (partners || []).map(p => {
    const id = String(p?.id || p?.uid || "").trim();
    const uid = String(p?.uid || "").trim();
    const code = normCode(p?.partnerCode || p?.code);
    const linkedShopIds = code ? (shopsByPartnerCode.get(code) || new Set()) : new Set();
    let shopDeliveredOrders = 0;
    for (const sid of linkedShopIds) {
      shopDeliveredOrders += deliveredByShop.get(sid) || 0;
    }
    const row = {
      id,
      uid,
      partnerCode: code,
      name: String(p?.fullName || p?.name || "Partner").trim(),
      city: String(p?.city || "Shorkot").trim(),
      whatsapp: String(p?.whatsapp || p?.phone || "").trim(),
      payoutNumber: String(p?.payoutNumber || "").trim(),
      status: String(p?.status || "APPROVED").trim().toUpperCase(),
      payoutHold: Boolean(p?.payoutHold),
      shopsCount: linkedShopIds.size,
      shopDeliveredOrders,
      pendingAmount: 0,
      paidAmount: 0
    };
    if (code) byCode.set(code, row);
    if (id) byId.set(id, row);
    if (uid) byUid.set(uid, row);
    return row;
  });

  for (const c of commissions || []) {
    const target = byId.get(String(c?.partnerId || "").trim()) || byUid.get(String(c?.partnerUid || "").trim());
    if (!target) continue;
    const st = String(c?.status || "").toUpperCase();
    if (st === "CANCELLED" || st === "RETURNED" || st === "REJECTED") continue;
    const amount = Math.max(0, Math.round(Number(c?.amount) || 0));
    if (st === "PAID") target.paidAmount += amount;
    else target.pendingAmount += amount;
  }

  rows.sort((a, b) =>
    (b.shopDeliveredOrders - a.shopDeliveredOrders) ||
    (b.shopsCount - a.shopsCount) ||
    ((b.paidAmount + b.pendingAmount) - (a.paidAmount + a.pendingAmount)) ||
    a.name.localeCompare(b.name)
  );

  return { list: rows, bestPartner: rows.find(p => p.shopDeliveredOrders > 0 || p.shopsCount > 0) || rows[0] || null };
}

/**
 * 7-day order bar chart ending today (PKT), Roman Urdu day names.
 * Excludes RETURNED and CANCELLED orders so counts reflect genuine orders.
 */
export function buildWeeklyOrderBars(orders = [], nowMs = Date.now()) {
  const pktNow = toPktDate(nowMs);
  const todayUtcMid = Date.UTC(pktNow.getUTCFullYear(), pktNow.getUTCMonth(), pktNow.getUTCDate());
  const buckets = [];
  const byDayKey = new Map();

  for (let i = 6; i >= 0; i--) {
    const dayPkt = new Date(todayUtcMid - i * DAY_MS);
    const key = dayPkt.toISOString().slice(0, 10);
    const label = ROMAN_DAYS[dayPkt.getUTCDay()];
    const b = { key, label, count: 0 };
    buckets.push(b);
    byDayKey.set(key, b);
  }

  let total = 0;
  for (const o of orders || []) {
    const status = String(o?.status || "").toUpperCase();
    if (status === "CANCELLED" || status === "RETURNED") continue;
    const ts = Number(o?.createdAt || o?.updatedAt || 0);
    if (!ts) continue;
    const key = toPktDate(ts).toISOString().slice(0, 10);
    const b = byDayKey.get(key);
    if (b) {
      b.count += 1;
      total += 1;
    }
  }

  return { bars: buckets, total };
}

/**
 * Sort reviews for Admin Report: < 3 stars strictly first (red priority),
 * then newest first.
 */
export function sortReviewsForAdmin(reviews = []) {
  return [...(reviews || [])].map(r => ({
    ...r,
    stars: Math.min(5, Math.max(1, Math.round(Number(r?.stars) || 0))),
    isLow: Math.min(5, Math.max(1, Math.round(Number(r?.stars) || 0))) < 3
  })).sort((a, b) => {
    if (a.isLow !== b.isLow) return a.isLow ? -1 : 1;
    if (a.isLow && b.isLow && a.stars !== b.stars) return a.stars - b.stars;
    return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
  });
}

/**
 * Build red "Laal Khabar" alerts for the Admin Report / Dashboard.
 */
export function buildAdminAlerts({
  shops = [],
  orders = [],
  reviews = [],
  feedback = [],
  resellers = [],
  partners = []
} = {}) {
  const alerts = [];
  const pendingShops = (shops || []).filter(s => String(s?.status || "").toUpperCase() === "PENDING").length;
  if (pendingShops > 0) {
    alerts.push({
      id: "pending-shops",
      kind: "shop",
      text: `${pendingShops} nayi dukaan approve karni hai`,
      target: "shops"
    });
  }

  const walletHolds =
    (resellers || []).filter(r => r?.payoutHold).length +
    (partners || []).filter(p => p?.payoutHold).length;
  if (walletHolds > 0) {
    alerts.push({
      id: "wallet-holds",
      kind: "wallet",
      text: `${walletHolds} wallet badla / paisa ruka hai`,
      target: "resellers"
    });
  }

  const phoneCounts = new Map();
  for (const o of orders || []) {
    const st = String(o?.status || "").toUpperCase();
    if (st === "CANCELLED") continue;
    const p = normalizePkPhone(o?.buyerPhone);
    if (!p) continue;
    phoneCounts.set(p, (phoneCounts.get(p) || 0) + 1);
  }
  const suspiciousPhones = [...phoneCounts.values()].filter(n => n >= 8);
  if (suspiciousPhones.length > 0) {
    const maxOrders = Math.max(...suspiciousPhones);
    alerts.push({
      id: "fraud-orders",
      kind: "fraud",
      text: `Ek number se ${maxOrders} order, shak hai`,
      target: "shops"
    });
  }

  const unansweredLowReviews = (reviews || []).filter(r => Number(r?.stars) < 3 && !String(r?.adminReply || "").trim()).length;
  if (unansweredLowReviews > 0) {
    alerts.push({
      id: "low-reviews",
      kind: "review",
      text: `${unansweredLowReviews} kharab review jawab ke muntazir`,
      target: "reviews"
    });
  }

  const openComplaints = (feedback || []).filter(f => !String(f?.adminReply || "").trim()).length;
  if (openComplaints > 0) {
    alerts.push({
      id: "open-feedback",
      kind: "feedback",
      text: `${openComplaints} nayi rai / shikayat aayi hai`,
      target: "feedback"
    });
  }

  return alerts;
}

/**
 * Privacy-safe payload for publishing monthly champions to the public Hero Wall.
 * Strips phone, email, CNIC, and payout wallet details.
 */
export function buildMonthlyChampionsPayload({ monthKey, shopRank, resellerRank, partnerRank, publishedAt = Date.now() } = {}) {
  const bestShop = shopRank?.bestShop && shopRank.bestShop.deliveredOrders > 0 ? shopRank.bestShop : null;
  const bestReseller = resellerRank?.bestReseller && resellerRank.bestReseller.deliveredOrders > 0 ? resellerRank.bestReseller : null;
  const bestPartner = partnerRank?.bestPartner && (partnerRank.bestPartner.shopDeliveredOrders > 0 || partnerRank.bestPartner.shopsCount > 0)
    ? partnerRank.bestPartner
    : null;

  const firstNameOnly = raw => String(raw || "").trim().split(/\s+/)[0].slice(0, 32) || "Champion";

  return {
    monthKey: String(monthKey || getPreviousMonthKey(publishedAt)),
    publishedAt: Number(publishedAt) || Date.now(),
    bestShop: bestShop ? {
      id: bestShop.id,
      name: String(bestShop.name || "Top Dukaan").slice(0, 80),
      city: String(bestShop.city || "Shorkot").slice(0, 40),
      deliveredOrders: Math.max(0, Math.round(Number(bestShop.deliveredOrders) || 0)),
      avgRating: Number(bestShop.avgRating) || 0
    } : null,
    bestReseller: bestReseller ? {
      firstName: firstNameOnly(bestReseller.name),
      city: String(bestReseller.city || "Shorkot").slice(0, 40),
      deliveredOrders: Math.max(0, Math.round(Number(bestReseller.deliveredOrders) || 0))
    } : null,
    bestPartner: bestPartner ? {
      firstName: firstNameOnly(bestPartner.name),
      city: String(bestPartner.city || "Shorkot").slice(0, 40),
      shopsCount: Math.max(0, Math.round(Number(bestPartner.shopsCount) || 0)),
      shopDeliveredOrders: Math.max(0, Math.round(Number(bestPartner.shopDeliveredOrders) || 0))
    } : null
  };
}
