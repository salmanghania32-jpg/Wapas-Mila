// Pure real-data calculations for the Wapas Mila Shopify-style Admin Dashboard.
// Zero DOM / network access; unit-tested in tests/admin-dashboard-logic.test.js.
// Currency rule: strictly "Rs." (never Indian Rupee symbol).

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export const ROMAN_WEEKDAYS = ["Itwar", "Peer", "Mangal", "Budh", "Jumeraat", "Jummah", "Hafta"];

export function toMs(val) {
  if (!val) return 0;
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val.toMillis === "function") return Number(val.toMillis()) || 0;
  if (typeof val.toDate === "function") return Number(val.toDate().getTime()) || 0;
  if (typeof val === "object" && typeof val.seconds === "number") {
    return val.seconds * 1000 + Math.round((val.nanoseconds || 0) / 1e6);
  }
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatRs(amount) {
  const n = Math.round(Number(amount) || 0);
  const abs = Math.abs(n).toLocaleString("en-PK");
  return n < 0 ? `-Rs. ${abs}` : `Rs. ${abs}`;
}

export function formatCompactRs(amount) {
  const n = Math.round(Number(amount) || 0);
  if (n >= 1000000) return `Rs. ${(n / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `Rs. ${(n / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  return `Rs. ${n}`;
}

export function computePercentDelta(current, previous) {
  const cur = Number(current) || 0;
  const prev = Number(previous) || 0;
  if (prev <= 0) return null; // Never fabricate fake % when prior week has no data
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

export function relativeTimeLabel(ts, nowMs = Date.now()) {
  const ms = toMs(ts);
  if (!ms) return "—";
  const diff = Math.max(0, nowMs - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "Abhi";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return "1 din ago";
  if (days < 30) return `${days} din ago`;
  return new Date(ms).toLocaleDateString("en-PK", { day: "numeric", month: "short" });
}

export function isPendingStatus(status) {
  const s = String(status || "").toUpperCase().trim();
  return s === "PENDING" || s === "PENDING_ADMIN" || s === "PENDING_APPROVAL" || s === "PENDING_REVIEW" || s === "SUBMITTED" || s === "OPEN" || s === "REQUESTED";
}

export function isApprovedStatus(status) {
  const s = String(status || "").toUpperCase().trim();
  return s === "APPROVED" || s === "ACTIVE" || s === "VERIFIED" || s === "LIVE";
}

export function isDeliveredOrder(status) {
  return String(status || "").toUpperCase().trim() === "DELIVERED";
}

export function isCancelledOrder(status) {
  const s = String(status || "").toUpperCase().trim();
  return s === "CANCELLED" || s === "RETURNED" || s === "REJECTED";
}

export function getDayStartMs(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function computeSalesAnalyticsSeries({ weeklyBars = [], orders = [], nowMs = Date.now(), days = 7 } = {}) {
  const todayStart = getDayStartMs(nowMs);
  const buckets = [];
  for (let i = days - 1; i >= 0; i--) {
    const start = todayStart - i * DAY_MS;
    const d = new Date(start);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    buckets.push({
      key,
      startMs: start,
      endMs: start + DAY_MS,
      dayLabel: ROMAN_WEEKDAYS[d.getDay()],
      dateLabel: d.toLocaleDateString("en-PK", { day: "numeric", month: "short" }),
      orders: 0,
      sales: 0
    });
  }

  if (Array.isArray(orders) && orders.length > 0) {
    for (const o of orders) {
      if (isCancelledOrder(o?.status)) continue;
      const ts = isDeliveredOrder(o?.status)
        ? toMs(o?.deliveredAt || o?.updatedAt || o?.createdAt)
        : toMs(o?.createdAt || o?.updatedAt);
      if (!ts) continue;
      const bucket = buckets.find(b => ts >= b.startMs && ts < b.endMs);
      if (!bucket) continue;
      bucket.orders += 1;
      bucket.sales += Math.max(0, Math.round(Number(o?.totalAmount || o?.subtotal || 0)));
    }
    return buckets;
  }

  // Fallback to real weeklyBars array returned by /api/admin/report
  if (Array.isArray(weeklyBars) && weeklyBars.length > 0) {
    const len = Math.min(buckets.length, weeklyBars.length);
    for (let i = 0; i < len; i++) {
      const src = weeklyBars[weeklyBars.length - len + i] || {};
      const dst = buckets[buckets.length - len + i];
      dst.orders = Math.max(0, Math.round(Number(src.count ?? src.orders ?? 0)));
      dst.sales = Math.max(0, Math.round(Number(src.sales ?? src.revenue ?? 0)));
      if (src.label) dst.dayLabel = String(src.label);
    }
  }
  return buckets;
}

export function computeOrderStatusBreakdown({ reportShops = [], orders = [] } = {}) {
  let delivered = 0;
  let pending = 0;
  let cancelled = 0;

  if (Array.isArray(orders) && orders.length > 0) {
    for (const o of orders) {
      const st = String(o?.status || "").toUpperCase();
      if (isDeliveredOrder(st)) delivered += 1;
      else if (isCancelledOrder(st)) cancelled += 1;
      else pending += 1;
    }
  } else if (Array.isArray(reportShops) && reportShops.length > 0) {
    for (const s of reportShops) {
      const del = Math.max(0, Math.round(Number(s?.deliveredOrders ?? s?.completedOrders ?? 0)));
      const ret = Math.max(0, Math.round(Number(s?.returnedOrders ?? s?.cancelledOrders ?? 0)));
      const tot = Math.max(del + ret, Math.round(Number(s?.totalOrders ?? s?.orders ?? del + ret)));
      delivered += del;
      cancelled += ret;
      pending += Math.max(0, tot - del - ret);
    }
  }

  const total = delivered + pending + cancelled;
  const pct = n => (total > 0 ? Math.round((n / total) * 100) : 0);
  return {
    delivered,
    pending,
    cancelled,
    total,
    deliveredPct: pct(delivered),
    pendingPct: pct(pending),
    cancelledPct: pct(cancelled)
  };
}

export function computePriority({ kind, amountRs = 0, createdAt = 0, nowMs = Date.now() }) {
  const ageHrs = createdAt ? Math.max(0, (nowMs - toMs(createdAt)) / 3600000) : 0;
  if (kind === "withdrawals" && amountRs >= 2000) return "High";
  if (kind === "deals" && ageHrs >= 6) return "High";
  if (kind === "shops" && ageHrs >= 12) return "High";
  if (kind === "lost" && ageHrs >= 6) return "High";
  if (kind === "withdrawals" || ageHrs >= 2) return "Medium";
  return "Low";
}

export function buildApprovalQueueItems({
  deals = [],
  shops = [],
  resellers = [],
  partners = [],
  withdrawals = [],
  posts = [],
  nowMs = Date.now()
} = {}) {
  const items = [];

  for (const d of deals) {
    if (!isPendingStatus(d?.status)) continue;
    const orig = Math.max(0, Math.round(Number(d?.originalPrice || 0)));
    const deal = Math.max(0, Math.round(Number(d?.dealPrice || d?.price || 0)));
    const discountPct = orig > deal && orig > 0 ? Math.round(((orig - deal) / orig) * 100) : 0;
    const createdAt = toMs(d?.createdAt);
    items.push({
      id: String(d?.id || ""),
      kind: "deals",
      kindLabel: "Deal",
      title: String(d?.productTitle || d?.title || "Aaj Ki Deal"),
      subtitle: `${d?.shopName || "Dukaan"}${d?.shopCity || d?.city ? ` • ${d.shopCity || d.city}` : ""}${d?.paymentRef ? ` • TID ${d.paymentRef}` : ""}`,
      photoUrl: d?.imageUrl || d?.productImageUrl || "",
      photoPath: "",
      uid: d?.ownerUid || "",
      hasProof: Boolean(d?.hasProof || d?.proofMediaId),
      oldPrice: orig,
      newPrice: deal,
      discountPct,
      amountRs: deal,
      priority: computePriority({ kind: "deals", amountRs: deal, createdAt, nowMs }),
      ageLabel: relativeTimeLabel(createdAt, nowMs),
      createdAt,
      raw: d
    });
  }

  for (const s of shops) {
    if (!isPendingStatus(s?.status)) continue;
    const createdAt = toMs(s?.createdAt);
    items.push({
      id: String(s?.id || ""),
      kind: "shops",
      kindLabel: "Shop",
      title: String(s?.name || "Nayi Dukaan"),
      subtitle: `${s?.city || "Pakistan"}${s?.category ? ` • ${s.category}` : ""}`,
      photoUrl: s?.logoUrl || s?.coverUrl || s?.ownerPhotoURL || "",
      photoPath: s?.ownerPhotoPath || "",
      uid: s?.ownerUid || "",
      hasProof: false,
      oldPrice: 0,
      newPrice: 0,
      discountPct: 0,
      amountRs: 0,
      priority: computePriority({ kind: "shops", createdAt, nowMs }),
      ageLabel: relativeTimeLabel(createdAt, nowMs),
      createdAt,
      raw: s
    });
  }

  for (const r of resellers) {
    if (!isPendingStatus(r?.status)) continue;
    const createdAt = toMs(r?.createdAt);
    items.push({
      id: String(r?.id || r?.uid || ""),
      kind: "resellers",
      kindLabel: "Reseller",
      title: String(r?.fullName || r?.displayName || r?.name || "Naya Reseller"),
      subtitle: `Reseller${r?.city ? ` • ${r.city}` : ""}${r?.phone ? ` • ${r.phone}` : ""}`,
      photoUrl: r?.photoURL || r?.shopLogoUrl || "",
      photoPath: r?.photoPath || "",
      uid: r?.uid || r?.id || "",
      hasProof: false,
      oldPrice: 0,
      newPrice: 0,
      discountPct: 0,
      amountRs: 0,
      priority: computePriority({ kind: "resellers", createdAt, nowMs }),
      ageLabel: relativeTimeLabel(createdAt, nowMs),
      createdAt,
      raw: r
    });
  }

  for (const p of partners) {
    if (!isPendingStatus(p?.status)) continue;
    const createdAt = toMs(p?.createdAt);
    items.push({
      id: String(p?.id || p?.uid || ""),
      kind: "resellers",
      kindLabel: "Partner",
      title: String(p?.shopName || p?.fullName || p?.name || "Naya Partner"),
      subtitle: `Partner${p?.city ? ` • ${p.city}` : ""}${p?.whatsapp || p?.phone ? ` • ${p.whatsapp || p.phone}` : ""}`,
      photoUrl: p?.shopLogoUrl || p?.photoURL || "",
      photoPath: p?.photoPath || "",
      uid: p?.uid || "",
      hasProof: false,
      oldPrice: 0,
      newPrice: 0,
      discountPct: 0,
      amountRs: 0,
      priority: computePriority({ kind: "resellers", createdAt, nowMs }),
      ageLabel: relativeTimeLabel(createdAt, nowMs),
      createdAt,
      raw: p
    });
  }

  for (const w of withdrawals) {
    const st = String(w?.status || "").toUpperCase();
    if (!isPendingStatus(st) && st !== "UNPAID") continue;
    const amountRs = Math.max(0, Math.round(Number(w?.amount || 0)));
    const createdAt = toMs(w?.createdAt);
    const wMethod = w?.payoutMethod || w?.method || "Wallet";
    const wNumber = w?.payoutNumber || w?.accountNumber || "";
    items.push({
      id: String(w?.id || ""),
      kind: "withdrawals",
      kindLabel: "Withdrawal",
      title: String(w?.resellerName || w?.fullName || w?.accountTitle || "Withdrawal Request"),
      subtitle: `${wMethod}${wNumber ? ` • ${wNumber}` : ""}`,
      photoUrl: w?.photoURL || "",
      photoPath: w?.photoPath || "",
      uid: w?.resellerUid || "",
      hasProof: false,
      oldPrice: 0,
      newPrice: 0,
      discountPct: 0,
      amountRs,
      priority: computePriority({ kind: "withdrawals", amountRs, createdAt, nowMs }),
      ageLabel: relativeTimeLabel(createdAt, nowMs),
      createdAt,
      raw: w
    });
  }

  for (const p of posts) {
    if (!isPendingStatus(p?.status)) continue;
    const createdAt = toMs(p?.createdAt);
    items.push({
      id: String(p?.id || ""),
      kind: "lost",
      kindLabel: String(p?.type || "POST").toUpperCase(),
      title: String(p?.title || "Lost / Found Post"),
      subtitle: `${p?.category || "Item"}${p?.city ? ` • ${p.city}` : ""}`,
      photoUrl: "",
      hasProof: Boolean(p?.photoCount || p?.photos?.length),
      oldPrice: 0,
      newPrice: 0,
      discountPct: 0,
      amountRs: 0,
      priority: computePriority({ kind: "lost", createdAt, nowMs }),
      ageLabel: relativeTimeLabel(createdAt, nowMs),
      createdAt,
      raw: p
    });
  }

  const pRank = { High: 0, Medium: 1, Low: 2 };
  items.sort((a, b) => {
    const pd = (pRank[a.priority] ?? 2) - (pRank[b.priority] ?? 2);
    if (pd !== 0) return pd;
    return b.createdAt - a.createdAt;
  });

  const counts = {
    all: items.length,
    deals: items.filter(i => i.kind === "deals").length,
    shops: items.filter(i => i.kind === "shops").length,
    resellers: items.filter(i => i.kind === "resellers").length,
    withdrawals: items.filter(i => i.kind === "withdrawals").length,
    lost: items.filter(i => i.kind === "lost").length
  };

  return { items, counts };
}

export function buildLiveActivityFeed({
  deals = [],
  shops = [],
  resellers = [],
  partners = [],
  withdrawals = [],
  posts = [],
  returnedItems = [],
  orders = [],
  limit = 10,
  nowMs = Date.now()
} = {}) {
  const feed = [];

  for (const o of orders.slice(0, 12)) {
    const ts = toMs(o?.createdAt || o?.updatedAt);
    if (!ts) continue;
    feed.push({
      id: `ord_${o.id}`,
      tone: "emerald",
      kind: "order",
      title: `Order #${String(o.id || "").slice(-6).toUpperCase()}`,
      meta: `${formatRs(o.totalAmount || o.subtotal || 0)}${o.buyerCity ? ` • ${o.buyerCity}` : ""}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const d of deals.slice(0, 10)) {
    const ts = toMs(d?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `deal_${d.id}`,
      tone: "gold",
      kind: "deal",
      title: isApprovedStatus(d?.status) ? "Deal Approved" : "Nayi Deal Request",
      meta: `${d.title || "Deal"} • ${d.shopName || "Dukaan"}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const s of shops.slice(0, 10)) {
    const ts = toMs(s?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `shop_${s.id}`,
      tone: "emerald",
      kind: "shop",
      title: isApprovedStatus(s?.status) ? "Dukaan Live Hui" : "Nayi Dukaan Apply",
      meta: `${s.name || "Shop"}${s.city ? ` • ${s.city}` : ""}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const r of resellers.slice(0, 8)) {
    const ts = toMs(r?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `res_${r.id || r.uid}`,
      tone: "teal",
      kind: "reseller",
      title: "Reseller Join Hua",
      meta: `${r.fullName || r.name || "Reseller"}${r.city ? ` • ${r.city}` : ""}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const p of partners.slice(0, 8)) {
    const ts = toMs(p?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `prt_${p.id || p.uid}`,
      tone: "teal",
      kind: "partner",
      title: "Partner Join Hua",
      meta: `${p.fullName || p.name || "Partner"}${p.city ? ` • ${p.city}` : ""}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const w of withdrawals.slice(0, 8)) {
    const ts = toMs(w?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `wd_${w.id}`,
      tone: "amber",
      kind: "withdrawal",
      title: "Withdrawal Request",
      meta: `${formatRs(w.amount || 0)} • ${w.resellerName || w.fullName || w.method || "Wallet"}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const p of posts.slice(0, 10)) {
    const ts = toMs(p?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `post_${p.id}`,
      tone: "rose",
      kind: "lost",
      title: `Nayi ${String(p.type || "POST").toUpperCase()} Post`,
      meta: `${p.title || p.category || "Item"}${p.city ? ` • ${p.city}` : ""}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }
  for (const ret of returnedItems.slice(0, 8)) {
    const ts = toMs(ret?.returnedAt || ret?.verifiedAt || ret?.updatedAt || ret?.createdAt);
    if (!ts) continue;
    feed.push({
      id: `ret_${ret.id}`,
      tone: "emerald",
      kind: "match",
      title: "Cheez Wapas Mil Gayi!",
      meta: `${ret.title || ret.category || "Item"}${ret.city ? ` • ${ret.city}` : ""}`,
      ts,
      timeLabel: relativeTimeLabel(ts, nowMs)
    });
  }

  return feed.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

export function buildTopShopsAndProducts({ reportShops = [], orders = [], deals = [], shops = [], limit = 5 } = {}) {
  const logoById = new Map();
  const logoByName = new Map();
  for (const s of shops || []) {
    const logo = String(s?.logoUrl || s?.coverUrl || "");
    if (!logo) continue;
    if (s?.id) logoById.set(String(s.id), logo);
    if (s?.name) logoByName.set(String(s.name).trim().toLowerCase(), logo);
  }
  const shopList = (reportShops || [])
    .map(s => {
      const id = String(s?.id || s?.shopId || "");
      const name = String(s?.name || "Dukaan");
      return {
        id,
        name,
        logoUrl: String(s?.logoUrl || logoById.get(id) || logoByName.get(name.trim().toLowerCase()) || ""),
        city: String(s?.city || ""),
        category: String(s?.category || ""),
        orders: Math.max(0, Math.round(Number(s?.deliveredOrders ?? s?.totalOrders ?? s?.orders ?? 0))),
        sales: Math.max(0, Math.round(Number(s?.totalSales ?? s?.sales ?? 0))),
        rating: Number(s?.avgRating ?? s?.rating ?? 0)
      };
    })
    .filter(s => s.name)
    .sort((a, b) => b.sales - a.sales || b.orders - a.orders)
    .slice(0, limit);

  const maxShopSales = Math.max(1, ...shopList.map(s => s.sales || s.orders || 0));
  const topShops = shopList.map(s => ({
    ...s,
    pct: s.sales > 0 || s.orders > 0
      ? Math.max(8, Math.round(((s.sales || s.orders) / maxShopSales) * 100))
      : 0
  }));

  const prodMap = new Map();
  for (const o of orders) {
    if (isCancelledOrder(o?.status)) continue;
    const title = String(o?.productTitle || o?.itemTitle || "").trim();
    if (!title) continue;
    const key = title.toLowerCase();
    const cur = prodMap.get(key) || {
      title,
      shopName: String(o?.shopName || ""),
      price: Math.max(0, Math.round(Number(o?.unitPrice || o?.subtotal || o?.totalAmount || 0))),
      sold: 0,
      revenue: 0,
      imageUrl: String(o?.productImageUrl || "")
    };
    const qty = Math.max(1, Math.round(Number(o?.quantity || 1)));
    cur.sold += qty;
    cur.revenue += Math.max(0, Math.round(Number(o?.totalAmount || o?.subtotal || 0)));
    prodMap.set(key, cur);
  }

  let prodList = [...prodMap.values()].sort((a, b) => b.sold - a.sold || b.revenue - a.revenue).slice(0, limit);
  if (prodList.length === 0 && Array.isArray(deals) && deals.length > 0) {
    // Show real approved deals if orders list is empty or unavailable
    prodList = deals
      .filter(d => isApprovedStatus(d?.status))
      .slice(0, limit)
      .map(d => ({
        title: String(d.title || "Deal"),
        shopName: String(d.shopName || ""),
        price: Math.max(0, Math.round(Number(d.dealPrice || d.originalPrice || 0))),
        sold: Math.max(0, Math.round(Number(d.views || 0))),
        revenue: Math.max(0, Math.round(Number(d.dealPrice || 0))),
        imageUrl: String(d.imageUrl || ""),
        isDealFallback: true
      }));
  }

  const maxProdMetric = Math.max(1, ...prodList.map(p => p.sold || p.price || 0));
  const topProducts = prodList.map(p => ({
    ...p,
    pct: (p.sold || p.price) > 0 ? Math.max(10, Math.round(((p.sold || p.price) / maxProdMetric) * 100)) : 0
  }));

  return { topShops, topProducts };
}

export function computeDashboardKpis({
  reportShops = [],
  reportKpis = {},
  weeklyBars = [],
  orders = [],
  deals = [],
  shops = [],
  resellers = [],
  partners = [],
  withdrawals = [],
  posts = [],
  returnedItems = [],
  pendingMembersCount = 0,
  nowMs = Date.now()
} = {}) {
  const queue = buildApprovalQueueItems({ deals, shops, resellers, partners, withdrawals, posts, nowMs });
  const totalPending = queue.counts.all + Math.max(0, Math.round(Number(pendingMembersCount) || 0));

  const series = computeSalesAnalyticsSeries({ weeklyBars, orders, nowMs, days: 7 });
  const prevWeekStart = getDayStartMs(nowMs) - 14 * DAY_MS;
  const curWeekStart = getDayStartMs(nowMs) - 7 * DAY_MS;

  let totalSale = 0;
  let totalOrders = 0;
  let prevWeekSale = 0;
  let prevWeekOrders = 0;

  if (Array.isArray(orders) && orders.length > 0) {
    for (const o of orders) {
      if (isCancelledOrder(o?.status)) continue;
      const amt = Math.max(0, Math.round(Number(o?.totalAmount || o?.subtotal || 0)));
      const ts = toMs(o?.createdAt || o?.updatedAt);
      totalSale += amt;
      totalOrders += 1;
      if (ts >= prevWeekStart && ts < curWeekStart) {
        prevWeekSale += amt;
        prevWeekOrders += 1;
      }
    }
  } else {
    totalSale = (reportShops || []).reduce((s, x) => s + Math.max(0, Math.round(Number(x?.totalSales || x?.sales || 0))), 0);
    totalOrders = (reportShops || []).reduce((s, x) => s + Math.max(0, Math.round(Number(x?.deliveredOrders ?? x?.totalOrders ?? x?.orders ?? 0))), 0);
    if (totalSale === 0 && Number(reportKpis?.todaySale || 0) > 0) totalSale = Math.round(Number(reportKpis.todaySale));
    if (totalOrders === 0 && Number(reportKpis?.todayOrders || 0) > 0) totalOrders = Math.round(Number(reportKpis.todayOrders));
  }

  const curWeekSale = series.reduce((s, b) => s + b.sales, 0);
  const curWeekOrders = series.reduce((s, b) => s + b.orders, 0);
  const returnedCount = Array.isArray(returnedItems) ? returnedItems.length : 0;

  const todayStart = getDayStartMs(nowMs);
  const newPendingToday = queue.items.filter(i => i.createdAt >= todayStart).length;

  const returnedSeries = series.map(b =>
    (returnedItems || []).filter(r => {
      const ts = toMs(r?.returnedAt || r?.verifiedAt || r?.createdAt);
      return ts >= b.startMs && ts < b.endMs;
    }).length
  );

  const pendingSeries = series.map(b =>
    queue.items.filter(i => i.createdAt >= b.startMs && i.createdAt < b.endMs).length
  );

  return {
    totalSale,
    totalOrders,
    totalPending,
    newPendingToday,
    returnedCount,
    saleDeltaPct: computePercentDelta(curWeekSale, prevWeekSale),
    ordersDeltaPct: computePercentDelta(curWeekOrders, prevWeekOrders),
    saleSpark: series.map(b => b.sales),
    ordersSpark: series.map(b => b.orders),
    pendingSpark: pendingSeries,
    matchSpark: returnedSeries,
    series,
    queue
  };
}
