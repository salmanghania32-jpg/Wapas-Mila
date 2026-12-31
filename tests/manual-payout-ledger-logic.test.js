import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyShopWallet,
  emptyUserWallet,
  validateOnboardingClaimInput,
  validateWalletTopupInput,
  validateResellerCodOrderInput,
  validatePayoutRequestInput,
  applyClaimApproval,
  applyTopupApproval,
  applyResellerOrderReserve,
  applyResellerOrderCancel,
  applyResellerOrderHold,
  applyResellerOrderSettle,
  applyPayoutMarkPaid,
  applyResellerOptInToggle,
  resolveResellerToggleState,
  isShopWalletResellerActive,
  HOLD_WINDOW_MS
} from "../public/manual-payout-ledger-logic.js";

test("Partner Rs. 500 onboarding claim approval credits +150 PKR, logs 350 platform share, and is idempotent", () => {
  const valid = validateOnboardingClaimInput({
    shopId: "shop_1",
    paymentTid: "JC-998811",
    paymentMethod: "JazzCash",
    feePaidPkr: 500
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.partner_commission_pkr, 150);
  assert.equal(valid.value.platform_share_pkr, 350);

  const claim = {
    id: "clm_1",
    ...valid.value,
    partner_id: "prt_user_1",
    status: "pending_approval"
  };
  const wallet = emptyUserWallet("prt_user_1", "partner", "JazzCash", "03001234567");
  const first = applyClaimApproval(claim, wallet, 1000);
  assert.equal(first.ok, true);
  assert.equal(first.alreadyProcessed, false);
  assert.equal(first.claim.status, "approved_unpaid");
  assert.equal(first.claim.platform_share_pkr, 350);
  assert.equal(first.wallet.available_pkr, 150);

  // Double-click approval must NOT double-credit
  const second = applyClaimApproval(first.claim, first.wallet, 2000);
  assert.equal(second.alreadyProcessed, true);
  assert.equal(second.wallet.available_pkr, 150);
});

test("Prepaid wallet top-up enables reseller orders at >= 200 PKR and blocks orders when balance is too low", () => {
  const shopWallet = emptyShopWallet("shop_1");
  const topup = validateWalletTopupInput({ amountPkr: 500, paymentTid: "EP-112233", paymentMethod: "Easypaisa" });
  assert.equal(topup.ok, true);

  const approved = applyTopupApproval({ id: "top_1", shop_id: "shop_1", ...topup.value, status: "pending" }, shopWallet, 1000);
  assert.equal(approved.shopWallet.prepaid_balance_pkr, 500);
  assert.equal(approved.shopWallet.reseller_orders_enabled, true);

  // Invalid resell_price <= base_price rejected
  assert.equal(validateResellerCodOrderInput({ basePricePkr: 1000, resellPricePkr: 1000, shopWallet: approved.shopWallet }).ok, false);
  // Margin exceeding balance rejected
  assert.equal(validateResellerCodOrderInput({ basePricePkr: 1000, resellPricePkr: 1600, shopWallet: approved.shopWallet }).ok, false);
  // Valid order with margin 350 reserved
  const validOrd = validateResellerCodOrderInput({ basePricePkr: 1000, resellPricePkr: 1350, shopWallet: approved.shopWallet });
  assert.equal(validOrd.ok, true);
  assert.equal(validOrd.value.margin_pkr, 350);

  const resellerWallet = emptyUserWallet("res_1", "reseller", "Easypaisa", "03009876543");
  const reserved = applyResellerOrderReserve(approved.shopWallet, resellerWallet, validOrd.value.margin_pkr);
  assert.equal(reserved.shopWallet.reserved_pkr, 350);
  // Remaining spendable is 150 (< 200), so reseller orders auto-pause!
  assert.equal(reserved.shopWallet.reseller_orders_enabled, false);
  assert.equal(reserved.resellerWallet.pending_pkr, 350);

  // Mark delivered hold sets 48h window
  const order = { id: "ro_1", status: "pending_delivery", margin_pkr: 350 };
  const held = applyResellerOrderHold(order, 5000);
  assert.equal(held.order.status, "delivered_hold");
  assert.equal(held.order.settle_after, 5000 + HOLD_WINDOW_MS);

  // Cancel releases reserve cleanly
  const cancelled = applyResellerOrderCancel(held.order, reserved.shopWallet, reserved.resellerWallet);
  assert.equal(cancelled.shopWallet.reserved_pkr, 0);
  assert.equal(cancelled.shopWallet.prepaid_balance_pkr, 500);
  assert.equal(cancelled.shopWallet.reseller_orders_enabled, true);
  assert.equal(cancelled.resellerWallet.pending_pkr, 0);

  // Settle permanently deducts from shop prepaid and moves pending -> available
  const settled = applyResellerOrderSettle(held.order, reserved.shopWallet, reserved.resellerWallet, 9000);
  assert.equal(settled.order.status, "settled");
  assert.equal(settled.shopWallet.prepaid_balance_pkr, 150);
  assert.equal(settled.shopWallet.reserved_pkr, 0);
  assert.equal(settled.shopWallet.reseller_orders_enabled, false);
  assert.equal(settled.resellerWallet.pending_pkr, 0);
  assert.equal(settled.resellerWallet.available_pkr, 350);

  // Double-settle is idempotent
  const settledAgain = applyResellerOrderSettle(settled.order, settled.shopWallet, settled.resellerWallet, 10000);
  assert.equal(settledAgain.alreadyProcessed, true);
  assert.equal(settledAgain.resellerWallet.available_pkr, 350);
});

test("Payout request enforces Partner min Rs 150, Reseller min Rs 1000, and Mark Paid updates balances idempotently", () => {
  assert.equal(validatePayoutRequestInput({ role: "partner", amountPkr: 100, availablePkr: 300, payoutMethod: "JazzCash", payoutNumber: "03001234567" }).ok, false);
  assert.equal(validatePayoutRequestInput({ role: "partner", amountPkr: 150, availablePkr: 300, payoutMethod: "JazzCash", payoutNumber: "03001234567" }).ok, true);
  assert.equal(validatePayoutRequestInput({ role: "reseller", amountPkr: 900, availablePkr: 1200, payoutMethod: "Easypaisa", payoutNumber: "03001234567" }).ok, false);
  const reqOk = validatePayoutRequestInput({ role: "reseller", amountPkr: 1000, availablePkr: 1200, payoutMethod: "Easypaisa", payoutNumber: "03001234567" });
  assert.equal(reqOk.ok, true);

  const paid = applyPayoutMarkPaid(
    { id: "po_1", ...reqOk.value, status: "requested" },
    { ...emptyUserWallet("res_1", "reseller"), available_pkr: 1200 },
    "EP-OUT-5544",
    8000
  );
  assert.equal(paid.ok, true);
  assert.equal(paid.payoutReq.status, "paid");
  assert.equal(paid.wallet.available_pkr, 200);
  assert.equal(paid.wallet.total_paid_pkr, 1000);

  const paidTwice = applyPayoutMarkPaid(paid.payoutReq, paid.wallet, "EP-OUT-5544", 9000);
  assert.equal(paidTwice.alreadyProcessed, true);
  assert.equal(paidTwice.wallet.total_paid_pkr, 1000);
});

test("Allow Resellers toggle unlocks only after admin approves >= 200 PKR deposit and blocks duplicate pending claims", () => {
  const wallet = emptyShopWallet("shop_2");
  const initial = resolveResellerToggleState({ wallet, topups: [] });
  assert.equal(initial.state, "locked_empty");
  assert.equal(initial.buttonText, "Pay Deposit to Unlock Resellers");
  assert.equal(initial.canToggle, false);
  assert.equal(isShopWalletResellerActive(wallet), false);
  assert.equal(applyResellerOptInToggle(wallet, true).ok, false);

  const pending = resolveResellerToggleState({ wallet, topups: [{ status: "pending", amount_pkr: 500 }] });
  assert.equal(pending.state, "pending_approval");
  assert.equal(pending.badgeText, "Deposit Pending Approval");
  assert.equal(pending.buttonText, "Waiting for Admin Approval");
  assert.equal(pending.buttonDisabled, true);
  assert.equal(pending.canSubmitDeposit, false);

  const approved = applyTopupApproval({ id: "t1", shop_id: "shop_2", amount_pkr: 500, status: "pending" }, wallet, 1000);
  assert.equal(approved.shopWallet.reseller_opt_in, true);
  assert.equal(approved.shopWallet.reseller_orders_enabled, true);
  assert.equal(isShopWalletResellerActive(approved.shopWallet), true);

  const activeState = resolveResellerToggleState({ wallet: approved.shopWallet, topups: [approved.topup] });
  assert.equal(activeState.state, "active");
  assert.equal(activeState.badgeText, "ON (Active)");
  assert.equal(activeState.buttonText, "Allow Resellers: ON");
  assert.equal(activeState.canToggle, true);

  const toggledOff = applyResellerOptInToggle(approved.shopWallet, false);
  assert.equal(toggledOff.ok, true);
  assert.equal(toggledOff.shopWallet.reseller_opt_in, false);
  assert.equal(toggledOff.shopWallet.reseller_orders_enabled, false);
  assert.equal(isShopWalletResellerActive(toggledOff.shopWallet), false);
  const pausedState = resolveResellerToggleState({ wallet: toggledOff.shopWallet, topups: [approved.topup] });
  assert.equal(pausedState.state, "paused_by_shop");
  assert.equal(pausedState.buttonText, "Allow Resellers: OFF");
  assert.equal(validateResellerCodOrderInput({ basePricePkr: 500, resellPricePkr: 700, shopWallet: toggledOff.shopWallet }).ok, false);

  // Can toggle back ON without paying again while balance >= 200
  const toggledBackOn = applyResellerOptInToggle(toggledOff.shopWallet, true);
  assert.equal(toggledBackOn.ok, true);
  assert.equal(toggledBackOn.shopWallet.reseller_orders_enabled, true);

  // Low balance after previously approved deposit locks again with Top Up copy
  const lowState = resolveResellerToggleState({
    wallet: { shop_id: "shop_2", prepaid_balance_pkr: 150, reserved_pkr: 0, reseller_opt_in: false, reseller_orders_enabled: false },
    topups: [approved.topup]
  });
  assert.equal(lowState.state, "locked_low");
  assert.equal(lowState.buttonText, "Top Up Deposit to Unlock");
  assert.equal(lowState.canToggle, false);
});
