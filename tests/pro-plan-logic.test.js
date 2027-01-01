import test from "node:test";
import assert from "node:assert/strict";
import {
  FREE_PRODUCT_LIMIT,
  PRO_PRODUCT_LIMIT,
  PRO_PLANS,
  getEffectivePlanState,
  canAddNewProduct,
  computeProPlanExpiryMs,
  validateProPlanRequestInput,
  formatPlanExpiryShort
} from "../public/pro-plan-logic.js";

const DAY_MS = 24 * 60 * 60 * 1000;

test("PRO_PLANS exposes exact monthly Rs.500/30d and yearly Rs.5000/365d tiers", () => {
  assert.equal(FREE_PRODUCT_LIMIT, 20);
  assert.equal(PRO_PRODUCT_LIMIT, 100);
  assert.equal(PRO_PLANS.MONTHLY.pricePkr, 500);
  assert.equal(PRO_PLANS.MONTHLY.durationDays, 30);
  assert.equal(PRO_PLANS.YEARLY.pricePkr, 5000);
  assert.equal(PRO_PLANS.YEARLY.durationDays, 365);
});

test("getEffectivePlanState keeps active PRO, auto-expires past expiry, and tracks downgraded shops", () => {
  const now = Date.UTC(2027, 0, 10, 12, 0, 0);

  const free = getEffectivePlanState({ planTier: "FREE" }, now);
  assert.equal(free.planTier, "FREE");
  assert.equal(free.maxProducts, 20);
  assert.equal(free.isProActive, false);
  assert.equal(free.isExpired, false);

  const active = getEffectivePlanState({ planTier: "PRO", planExpiresAt: now + 5 * DAY_MS, planBillingCycle: "MONTHLY" }, now);
  assert.equal(active.planTier, "PRO");
  assert.equal(active.maxProducts, 100);
  assert.equal(active.isProActive, true);
  assert.equal(active.isExpired, false);
  assert.equal(active.daysLeft, 5);

  const expired = getEffectivePlanState({ planTier: "PRO", planExpiresAt: now - 1000 }, now);
  assert.equal(expired.planTier, "FREE");
  assert.equal(expired.rawPlanTier, "PRO");
  assert.equal(expired.maxProducts, 20);
  assert.equal(expired.isProActive, false);
  assert.equal(expired.isExpired, true);
  assert.equal(expired.daysLeft, 0);

  const downgraded = getEffectivePlanState({ planTier: "FREE", planExpiredAt: now - 2 * DAY_MS }, now);
  assert.equal(downgraded.planTier, "FREE");
  assert.equal(downgraded.isExpired, true);
});

test("canAddNewProduct blocks free/expired shops at >=20 products with upgrade code and allows active PRO up to 100", () => {
  const now = Date.UTC(2027, 0, 10, 12, 0, 0);

  assert.equal(canAddNewProduct({ planTier: "FREE" }, 19, now).allowed, true);
  const freeBlocked = canAddNewProduct({ planTier: "FREE" }, 20, now);
  assert.equal(freeBlocked.allowed, false);
  assert.equal(freeBlocked.code, "PRO_REQUIRED");
  assert.match(freeBlocked.message, /Rs\. 500/);

  const expiredBlocked = canAddNewProduct({ planTier: "PRO", planExpiresAt: now - 500 }, 24, now);
  assert.equal(expiredBlocked.allowed, false);
  assert.equal(expiredBlocked.code, "PRO_EXPIRED");
  assert.match(expiredBlocked.message, /khatam ho gaya/i);

  assert.equal(canAddNewProduct({ planTier: "PRO", planExpiresAt: now - 500 }, 15, now).allowed, true);
  assert.equal(canAddNewProduct({ planTier: "PRO", planExpiresAt: now + 10 * DAY_MS }, 50, now).allowed, true);

  const proFull = canAddNewProduct({ planTier: "PRO", planExpiresAt: now + 10 * DAY_MS }, 100, now);
  assert.equal(proFull.allowed, false);
  assert.equal(proFull.code, "PRO_LIMIT");
});

test("computeProPlanExpiryMs extends remaining active time or starts fresh when expired", () => {
  const now = Date.UTC(2027, 0, 10, 0, 0, 0);
  const activeExpiry = computeProPlanExpiryMs(now + 10 * DAY_MS, "MONTHLY", now);
  assert.equal(activeExpiry, now + 40 * DAY_MS);

  const freshYearly = computeProPlanExpiryMs(now - 5 * DAY_MS, "YEARLY", now);
  assert.equal(freshYearly, now + 365 * DAY_MS);
});

test("validateProPlanRequestInput validates plan, normalizes TID, and enforces server prices", () => {
  assert.equal(validateProPlanRequestInput({ billingCycle: "LIFETIME", tid: "SP123456" }).ok, false);
  assert.equal(validateProPlanRequestInput({ billingCycle: "MONTHLY", tid: "12" }).ok, false);

  const res = validateProPlanRequestInput({
    billingCycle: "YEARLY",
    paymentMethod: "jazzcash",
    tid: " jc-99887766 ",
    senderName: "Ali Khan",
    senderPhone: "0300 1234567"
  });
  assert.equal(res.ok, true);
  assert.equal(res.value.billingCycle, "YEARLY");
  assert.equal(res.value.amountPkr, 5000);
  assert.equal(res.value.durationDays, 365);
  assert.equal(res.value.paymentMethod, "JazzCash");
  assert.equal(res.value.tid, "JC99887766");
  assert.ok(formatPlanExpiryShort(Date.UTC(2027, 1, 15)).length > 0);
});
