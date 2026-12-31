// Shared shopkeeper reseller-commission settlement calculations and validation.
// Safe to import from browser ES modules, Node Express server, and Cloudflare Workers.

export const SETTLEMENT_PAYMENT_METHODS = Object.freeze([
  "SADAPAY",
  "EASYPAISA",
  "JAZZCASH",
  "BANK"
]);

const SETTLEMENT_METHOD_SET = new Set(SETTLEMENT_PAYMENT_METHODS);

export function normalizeSettlementTid(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 40);
}

export function normalizeSettlementMethod(raw) {
  const m = String(raw || "SADAPAY").trim().toUpperCase();
  return SETTLEMENT_METHOD_SET.has(m) ? m : "SADAPAY";
}

function isBillableOrderCommission(c) {
  if (!c || typeof c !== "object") return false;
  if (String(c.kind || "") !== "ORDER_REFERRAL") return false;
  const st = String(c.status || "").toUpperCase();
  return st === "APPROVED" || st === "PAID";
}

function safePositiveInt(v) {
  const n = Math.round(Number(v) || 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function computeShopCommissionSummary(commissions = [], settlements = []) {
  const safeComms = Array.isArray(commissions) ? commissions : [];
  const safeSets = Array.isArray(settlements) ? settlements : [];

  const billable = safeComms.filter(isBillableOrderCommission);
  const pendingOrderComms = safeComms.filter(
    c => c && String(c.kind || "") === "ORDER_REFERRAL" && String(c.status || "").toUpperCase() === "PENDING"
  );

  const totalCommissionDue = billable.reduce((s, c) => s + safePositiveInt(c.amount), 0);
  const pendingOrderCommission = pendingOrderComms.reduce((s, c) => s + safePositiveInt(c.amount), 0);

  let settledAmount = 0;
  let pendingVerificationAmount = 0;
  for (const stDoc of safeSets) {
    if (!stDoc) continue;
    const status = String(stDoc.status || "").toUpperCase();
    const amt = safePositiveInt(stDoc.amount);
    if (status === "APPROVED") settledAmount += amt;
    else if (status === "PENDING_ADMIN") pendingVerificationAmount += amt;
  }

  const remainingDue = Math.max(0, totalCommissionDue - settledAmount - pendingVerificationAmount);
  const orders = billable
    .map(c => ({
      id: String(c.id || ""),
      orderId: String(c.orderId || ""),
      orderCode: String(c.orderCode || ""),
      productTitle: String(c.productTitle || ""),
      resellerName: String(c.resellerName || ""),
      resellerCode: String(c.resellerCode || ""),
      amount: safePositiveInt(c.amount),
      status: String(c.status || "APPROVED").toUpperCase(),
      createdAt: Number(c.createdAt) || 0
    }))
    .sort((a, b) => b.createdAt - a.createdAt);

  return {
    totalCommissionDue,
    pendingOrderCommission,
    settledAmount,
    pendingVerificationAmount,
    remainingDue,
    billableOrderCount: billable.length,
    pendingOrderCount: pendingOrderComms.length,
    orders
  };
}

export function groupCommissionDuesByShop(commissions = [], settlements = []) {
  const safeComms = Array.isArray(commissions) ? commissions : [];
  const safeSets = Array.isArray(settlements) ? settlements : [];
  const buckets = new Map();

  const ensure = (shopId, shopName) => {
    const id = String(shopId || "").trim();
    if (!id) return null;
    if (!buckets.has(id)) {
      buckets.set(id, {
        shopId: id,
        shopName: String(shopName || "Shop").slice(0, 100),
        commissions: [],
        settlements: []
      });
    } else if (shopName && (!buckets.get(id).shopName || buckets.get(id).shopName === "Shop")) {
      buckets.get(id).shopName = String(shopName).slice(0, 100);
    }
    return buckets.get(id);
  };

  for (const c of safeComms) {
    if (!isBillableOrderCommission(c)) continue;
    const b = ensure(c.shopId, c.shopName);
    if (b) b.commissions.push(c);
  }
  for (const st of safeSets) {
    if (!st) continue;
    const b = ensure(st.shopId, st.shopName);
    if (b) b.settlements.push(st);
  }

  return [...buckets.values()]
    .map(b => {
      const summary = computeShopCommissionSummary(b.commissions, b.settlements);
      return {
        shopId: b.shopId,
        shopName: b.shopName,
        totalCommissionDue: summary.totalCommissionDue,
        settledAmount: summary.settledAmount,
        pendingVerificationAmount: summary.pendingVerificationAmount,
        remainingDue: summary.remainingDue,
        billableOrderCount: summary.billableOrderCount
      };
    })
    .filter(row => row.totalCommissionDue > 0 || row.pendingVerificationAmount > 0 || row.settledAmount > 0)
    .sort((a, b) =>
      b.remainingDue - a.remainingDue ||
      b.pendingVerificationAmount - a.pendingVerificationAmount ||
      b.totalCommissionDue - a.totalCommissionDue
    );
}

export function validateSettlementInput({ amount, tid, paymentMethod, remainingDue } = {}) {
  const cleanAmount = Math.floor(Number(amount));
  const due = Math.max(0, Math.floor(Number(remainingDue) || 0));
  if (due <= 0) {
    return { ok: false, error: "Abhi is dukaan ka koi reseller commission due nahi hai." };
  }
  if (!Number.isFinite(cleanAmount) || cleanAmount < 1) {
    return { ok: false, error: "Sahi payment amount (Rs mein) likhein." };
  }
  if (cleanAmount > due) {
    return { ok: false, error: `Amount baqi due (Rs. ${due.toLocaleString()}) se zyada nahi ho sakta.` };
  }

  const tidNormalized = normalizeSettlementTid(tid);
  if (tidNormalized.length < 5) {
    return { ok: false, error: "SadaPay / Easypaisa / JazzCash ka sahi Transaction ID (TID) likhein (kam se kam 5 huroof)." };
  }

  const cleanMethod = normalizeSettlementMethod(paymentMethod);
  return {
    ok: true,
    value: {
      amount: cleanAmount,
      tid: String(tid || "").trim().slice(0, 60),
      tidNormalized,
      paymentMethod: cleanMethod
    }
  };
}
