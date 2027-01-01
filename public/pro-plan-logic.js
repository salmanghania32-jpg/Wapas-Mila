// Pure, zero-dependency PRO plan pricing, auto-expiry, product cap, and
// upgrade request validation logic for Wapas Mila Bazaar.
// Shared across Express server, Cloudflare Worker, Shop Manager, Admin, and unit tests.

export const FREE_PRODUCT_LIMIT = 20;
export const PRO_PRODUCT_LIMIT = 100;

export const PRO_PLAN_MONTHLY_PRICE_PKR = 500;
export const PRO_PLAN_YEARLY_PRICE_PKR = 5000;
export const PRO_PLAN_MONTHLY_DAYS = 30;
export const PRO_PLAN_YEARLY_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

export const PRO_PLANS = Object.freeze({
  MONTHLY: Object.freeze({
    id: "MONTHLY",
    label: "Monthly Pro",
    shortLabel: "1 Mahina",
    pricePkr: PRO_PLAN_MONTHLY_PRICE_PKR,
    durationDays: PRO_PLAN_MONTHLY_DAYS,
    durationMs: PRO_PLAN_MONTHLY_DAYS * DAY_MS,
    badge: "",
    subtitle: "30 din · 100 products · Verified PRO badge"
  }),
  YEARLY: Object.freeze({
    id: "YEARLY",
    label: "Yearly Pro",
    shortLabel: "1 Saal",
    pricePkr: PRO_PLAN_YEARLY_PRICE_PKR,
    durationDays: PRO_PLAN_YEARLY_DAYS,
    durationMs: PRO_PLAN_YEARLY_DAYS * DAY_MS,
    badge: "2 Mahine Free",
    subtitle: "365 din · 100 products · Rs. 1,000 bachat"
  })
});

export const PRO_PAYMENT_METHODS = Object.freeze(["SadaPay", "JazzCash", "Easypaisa", "Bank"]);

export function normalizeBillingCycle(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "YEARLY" || s === "YEAR" || s === "ANNUAL" || s === "SAAL" || s === "365") {
    return "YEARLY";
  }
  return "MONTHLY";
}

export function getProPlanMeta(raw) {
  return PRO_PLANS[normalizeBillingCycle(raw)];
}

export function toPlanTimestampMs(val) {
  if (!val) return 0;
  if (typeof val === "number") return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
  if (typeof val?.toMillis === "function") {
    const ms = Number(val.toMillis());
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  }
  if (typeof val?._seconds === "number") return Math.floor(val._seconds * 1000);
  if (typeof val?.seconds === "number") return Math.floor(val.seconds * 1000);
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  }
  if (typeof val === "string") {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return Math.floor(num);
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }
  return 0;
}

export function getEffectivePlanState(shop, nowMs = Date.now()) {
  const rawPlanTier = String(shop?.rawPlanTier || shop?.planTier || "FREE").trim().toUpperCase() === "PRO"
    ? "PRO"
    : "FREE";
  const planExpiresAtMs = toPlanTimestampMs(shop?.planExpiresAt);
  const billingCycle = shop?.planBillingCycle ? normalizeBillingCycle(shop.planBillingCycle) : "";

  if (rawPlanTier === "PRO") {
    if (planExpiresAtMs === 0) {
      return {
        planTier: "PRO",
        rawPlanTier: "PRO",
        isProActive: true,
        isExpired: false,
        maxProducts: PRO_PRODUCT_LIMIT,
        planExpiresAtMs: 0,
        daysLeft: null,
        billingCycle
      };
    }
    if (planExpiresAtMs > nowMs) {
      const daysLeft = Math.max(1, Math.ceil((planExpiresAtMs - nowMs) / DAY_MS));
      return {
        planTier: "PRO",
        rawPlanTier: "PRO",
        isProActive: true,
        isExpired: false,
        maxProducts: PRO_PRODUCT_LIMIT,
        planExpiresAtMs,
        daysLeft,
        billingCycle
      };
    }
    return {
      planTier: "FREE",
      rawPlanTier: "PRO",
      isProActive: false,
      isExpired: true,
      maxProducts: FREE_PRODUCT_LIMIT,
      planExpiresAtMs,
      daysLeft: 0,
      billingCycle
    };
  }

  // Also flag shops that were downgraded after expiry (planExpiredAt recorded)
  const wasExpired = Boolean(
    toPlanTimestampMs(shop?.planExpiredAt) > 0 ||
    (planExpiresAtMs > 0 && planExpiresAtMs <= nowMs)
  );

  return {
    planTier: "FREE",
    rawPlanTier: "FREE",
    isProActive: false,
    isExpired: wasExpired,
    maxProducts: FREE_PRODUCT_LIMIT,
    planExpiresAtMs,
    daysLeft: wasExpired ? 0 : null,
    billingCycle
  };
}

export function canAddNewProduct(shop, currentProductCount = 0, nowMs = Date.now()) {
  const count = Math.max(0, Math.floor(Number(currentProductCount) || 0));
  const state = getEffectivePlanState(shop, nowMs);
  if (count < state.maxProducts) {
    return {
      allowed: true,
      ...state,
      count,
      code: "",
      message: ""
    };
  }
  if (state.isProActive) {
    return {
      allowed: false,
      ...state,
      count,
      code: "PRO_LIMIT",
      message: `PRO plan ki limit poori ho gayi (${PRO_PRODUCT_LIMIT} products). Nayi product lagane se pehle purani product hata dein.`
    };
  }
  if (state.isExpired) {
    return {
      allowed: false,
      ...state,
      count,
      code: "PRO_EXPIRED",
      message: "Aap ka PRO plan khatam ho gaya hai. Nayi product add karne ke liye PRO plan dobara lein (Rs. 500/mahina ya Rs. 5,000/saal)."
    };
  }
  return {
    allowed: false,
    ...state,
    count,
    code: "PRO_REQUIRED",
    message: `Free plan mein ${FREE_PRODUCT_LIMIT} products ki limit poori ho gayi hai. 100 products ke liye PRO plan lein (Rs. 500/mahina ya Rs. 5,000/saal).`
  };
}

export function computeProPlanExpiryMs(currentExpiresAt, billingCycle, nowMs = Date.now()) {
  const plan = getProPlanMeta(billingCycle);
  const currMs = toPlanTimestampMs(currentExpiresAt);
  const baseMs = currMs > nowMs ? currMs : nowMs;
  return baseMs + plan.durationMs;
}

export function normalizeProTid(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 40);
}

export function normalizeProPaymentMethod(raw) {
  const lower = String(raw || "").trim().toLowerCase();
  if (lower === "easypaisa") return "Easypaisa";
  if (lower === "jazzcash") return "JazzCash";
  if (lower === "bank" || lower === "bank transfer") return "Bank";
  return "SadaPay";
}

export function validateProPlanRequestInput(body = {}) {
  const rawCycle = String(body?.billingCycle || "MONTHLY").trim().toUpperCase();
  if (rawCycle !== "MONTHLY" && rawCycle !== "YEARLY") {
    return { ok: false, error: "Sahi plan chunein (Monthly ya Yearly)." };
  }
  const plan = getProPlanMeta(rawCycle);
  const tid = normalizeProTid(body?.tid || body?.paymentTid);
  if (tid.length < 5) {
    return { ok: false, error: "Sahi unique Payment TID likhein (kam se kam 5 harf/number)." };
  }
  const paymentMethod = normalizeProPaymentMethod(body?.paymentMethod);
  const senderName = String(body?.senderName || "").trim().slice(0, 80);
  const senderPhone = String(body?.senderPhone || "").trim().replace(/[^0-9+ -]/g, "").slice(0, 20);
  const note = String(body?.note || "").trim().slice(0, 200);

  return {
    ok: true,
    value: {
      billingCycle: plan.id,
      planLabel: plan.label,
      amountPkr: plan.pricePkr,
      durationDays: plan.durationDays,
      durationMs: plan.durationMs,
      paymentMethod,
      tid,
      senderName,
      senderPhone,
      note
    }
  };
}

export function formatPlanExpiryShort(ms) {
  const n = toPlanTimestampMs(ms);
  if (!n) return "";
  try {
    return new Date(n).toLocaleDateString("en-PK", {
      day: "numeric",
      month: "short",
      year: "numeric"
    });
  } catch {
    return "";
  }
}
