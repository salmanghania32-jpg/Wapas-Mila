import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSettlementTid,
  normalizeSettlementMethod,
  computeShopCommissionSummary,
  groupCommissionDuesByShop,
  validateSettlementInput
} from "../public/commission-settlement-logic.js";

test("normalizeSettlementTid strips spaces/symbols and uppercases", () => {
  assert.equal(normalizeSettlementTid("sp-4829 1038"), "SP48291038");
  assert.equal(normalizeSettlementTid(""), "");
});

test("normalizeSettlementMethod falls back safely to SADAPAY", () => {
  assert.equal(normalizeSettlementMethod("easypaisa"), "EASYPAISA");
  assert.equal(normalizeSettlementMethod("CRYPTO"), "SADAPAY");
});

test("computeShopCommissionSummary counts only delivered/paid referral orders and subtracts pending/approved settlements", () => {
  const commissions = [
    { id: "c1", kind: "ORDER_REFERRAL", orderCode: "WM-AAA", amount: 150, status: "APPROVED", createdAt: 200 },
    { id: "c2", kind: "ORDER_REFERRAL", orderCode: "WM-BBB", amount: 250, status: "PAID", createdAt: 300 },
    { id: "c3", kind: "ORDER_REFERRAL", orderCode: "WM-CCC", amount: 100, status: "PENDING", createdAt: 400 },
    { id: "c4", kind: "ORDER_REFERRAL", orderCode: "WM-DDD", amount: 300, status: "CANCELLED", createdAt: 100 },
    { id: "c5", kind: "BONUS", orderCode: "", amount: 500, status: "APPROVED", createdAt: 500 }
  ];
  const settlements = [
    { id: "s1", amount: 100, status: "APPROVED" },
    { id: "s2", amount: 50, status: "PENDING_ADMIN" },
    { id: "s3", amount: 200, status: "REJECTED" }
  ];
  const res = computeShopCommissionSummary(commissions, settlements);
  assert.equal(res.totalCommissionDue, 400);
  assert.equal(res.pendingOrderCommission, 100);
  assert.equal(res.settledAmount, 100);
  assert.equal(res.pendingVerificationAmount, 50);
  assert.equal(res.remainingDue, 250);
  assert.equal(res.billableOrderCount, 2);
  assert.equal(res.pendingOrderCount, 1);
  assert.equal(res.orders[0].orderCode, "WM-BBB");
});

test("groupCommissionDuesByShop sorts shops by highest remaining due first", () => {
  const commissions = [
    { kind: "ORDER_REFERRAL", shopId: "s_low", shopName: "Low Shop", amount: 100, status: "APPROVED" },
    { kind: "ORDER_REFERRAL", shopId: "s_high", shopName: "High Shop", amount: 500, status: "APPROVED" }
  ];
  const settlements = [
    { shopId: "s_high", shopName: "High Shop", amount: 150, status: "APPROVED" }
  ];
  const grouped = groupCommissionDuesByShop(commissions, settlements);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].shopId, "s_high");
  assert.equal(grouped[0].remainingDue, 350);
  assert.equal(grouped[1].shopId, "s_low");
  assert.equal(grouped[1].remainingDue, 100);
});

test("validateSettlementInput enforces due balance cap, min amount, and valid TID", () => {
  assert.equal(validateSettlementInput({ amount: 100, tid: "12345", remainingDue: 0 }).ok, false);
  assert.equal(validateSettlementInput({ amount: 0, tid: "12345", remainingDue: 300 }).ok, false);
  assert.equal(validateSettlementInput({ amount: 400, tid: "12345", remainingDue: 300 }).ok, false);
  assert.equal(validateSettlementInput({ amount: 100, tid: "12", remainingDue: 300 }).ok, false);

  const ok = validateSettlementInput({
    amount: 200,
    tid: "4829-10384",
    paymentMethod: "jazzcash",
    remainingDue: 300
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, {
    amount: 200,
    tid: "4829-10384",
    tidNormalized: "482910384",
    paymentMethod: "JAZZCASH"
  });
});
