import test from "node:test";
import assert from "node:assert/strict";
import {
  getResellerTier,
  getPartnerTier,
  estimateResellerEarnings,
  estimatePartnerEarnings,
  formatRs,
  PARTNER_SHOP_MONTHLY_BONUS,
  PARTNER_DEAL_BONUS,
  MIN_WITHDRAWAL_RS
} from "../public/bazaar-guide-logic.js";

test("getResellerTier matches Bronze, Silver, and Gold thresholds", () => {
  assert.equal(getResellerTier(0).name, "Bronze");
  assert.equal(getResellerTier(4).bonusPct, 0);
  assert.equal(getResellerTier(5).name, "Silver");
  assert.equal(getResellerTier(5).bonusPct, 10);
  assert.equal(getResellerTier(15).name, "Gold");
  assert.equal(getResellerTier(20).bonusPct, 15);
});

test("getPartnerTier matches Bronze, Silver, Gold, and Diamond thresholds", () => {
  assert.equal(getPartnerTier(0).name, "Bronze Partner");
  assert.equal(getPartnerTier(3).name, "Silver Partner");
  assert.equal(getPartnerTier(8).name, "Gold Partner");
  assert.equal(getPartnerTier(15).name, "Diamond Partner");
});

test("estimateResellerEarnings applies bonus percentage and Rs. 500 withdrawal check", () => {
  const small = estimateResellerEarnings(3, 100);
  assert.equal(small.totalRs, 300);
  assert.equal(small.canWithdraw, false);

  const silver = estimateResellerEarnings(10, 100);
  assert.equal(silver.tier, "Silver");
  assert.equal(silver.effectivePerOrder, 110);
  assert.equal(silver.totalRs, 1100);
  assert.equal(silver.canWithdraw, true);

  const gold = estimateResellerEarnings(20, 100);
  assert.equal(gold.tier, "Gold");
  assert.equal(gold.effectivePerOrder, 115);
  assert.equal(gold.totalRs, 2300);
});

test("estimatePartnerEarnings sums shop bonus, deal bonus, and 10% team share", () => {
  const est = estimatePartnerEarnings({ activeShops: 4, dealsClosed: 2, teamCommissionRs: 1000 });
  assert.equal(est.tier, "Silver Partner");
  assert.equal(est.shopBonusRs, 4 * PARTNER_SHOP_MONTHLY_BONUS);
  assert.equal(est.dealBonusRs, 2 * PARTNER_DEAL_BONUS);
  assert.equal(est.teamShareRs, 100);
  assert.equal(est.totalRs, 1200);
  assert.equal(est.canWithdraw, est.totalRs >= MIN_WITHDRAWAL_RS);
});

test("formatRs uses Rs. prefix and never includes Indian rupee symbol", () => {
  const out = formatRs(12500);
  assert.ok(out.startsWith("Rs. "));
  assert.equal(out.includes("₹"), false);
  assert.equal(out, "Rs. 12,500");
});
