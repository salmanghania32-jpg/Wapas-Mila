// Pure manual-payout ledger logic for Wapas Mila (zero automatic bank/API transfers).
// Shared across Express server, Cloudflare Worker, browser UI modules, and node:test.

export const MANUAL_PAYOUT_ACCOUNT = Object.freeze({
  method: "SadaPay",
  number: "03017088369",
  displayNumber: "0301 7088369",
  accountName: "Salman Ghani",
  methods: ["SadaPay"]
});

export const ONBOARDING_FEE_PKR = 500;
export const PARTNER_ONBOARDING_COMMISSION_PKR = 150;
export const PLATFORM_ONBOARDING_SHARE_PKR = 350;
export const MIN_SHOP_WALLET_FOR_RESELLER_PKR = 200;
export const MIN_PARTNER_PAYOUT_PKR = 150;
export const MIN_RESELLER_PAYOUT_PKR = 1000;
export const HOLD_WINDOW_MS = 48 * 60 * 60 * 1000;

export const CLAIM_PAYMENT_METHODS = Object.freeze(["SadaPay", "JazzCash", "Easypaisa", "Bank"]);
export const PAYOUT_WALLET_METHODS = Object.freeze(["JazzCash", "Easypaisa", "SadaPay"]);

export function ledgerWalletDocId(role, userId) {
  const r = String(role || "").toLowerCase() === "partner" ? "partner" : "reseller";
  const uid = String(userId || "").trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  return `${r}_${uid}`;
}

export function normalizeLedgerTid(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 40);
}

export function normalizeClaimMethod(raw) {
  const lower = String(raw || "").trim().toLowerCase();
  if (lower === "sadapay") return "SadaPay";
  if (lower === "easypaisa") return "Easypaisa";
  if (lower === "bank" || lower === "bank transfer") return "Bank";
  if (lower === "jazzcash") return "JazzCash";
  return "SadaPay";
}

export function normalizePayoutMethod(raw) {
  const lower = String(raw || "").trim().toLowerCase();
  return lower === "easypaisa" ? "Easypaisa" : "JazzCash";
}

export function normalizePkPhone(raw) {
  const digits = String(raw || "").replace(/\D+/g, "");
  if (digits.length === 11 && digits.startsWith("03")) return digits;
  if (digits.length === 12 && digits.startsWith("923")) return `0${digits.slice(2)}`;
  if (digits.length === 10 && digits.startsWith("3")) return `0${digits}`;
  return "";
}

function posInt(v) {
  const n = Math.floor(Number(v) || 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function computeSpendableShopBalance(wallet = {}) {
  const prepaid = posInt(wallet?.prepaid_balance_pkr);
  const reserved = posInt(wallet?.reserved_pkr);
  return Math.max(0, prepaid - reserved);
}

export function computeResellerOrdersEnabled(prepaidBalancePkr, reservedPkr = 0) {
  const spendable = Math.max(0, posInt(prepaidBalancePkr) - posInt(reservedPkr));
  return spendable >= MIN_SHOP_WALLET_FOR_RESELLER_PKR;
}

export function isShopWalletResellerActive(wallet) {
  if (!wallet) return false;
  const prepaid = posInt(wallet.prepaid_balance_pkr);
  const reserved = posInt(wallet.reserved_pkr);
  const spendable = Math.max(0, prepaid - reserved);
  if (prepaid < MIN_SHOP_WALLET_FOR_RESELLER_PKR || spendable < MIN_SHOP_WALLET_FOR_RESELLER_PKR) return false;
  if (wallet.reseller_opt_in === false) return false;
  return Boolean(wallet.reseller_orders_enabled);
}

export function emptyShopWallet(shopId) {
  return {
    shop_id: String(shopId || ""),
    prepaid_balance_pkr: 0,
    reserved_pkr: 0,
    reseller_opt_in: false,
    reseller_orders_enabled: false
  };
}

export function emptyUserWallet(userId, role, payoutMethod = "JazzCash", payoutNumber = "") {
  const r = String(role || "").toLowerCase() === "partner" ? "partner" : "reseller";
  return {
    user_id: String(userId || ""),
    role: r,
    payout_method: normalizePayoutMethod(payoutMethod),
    payout_number: String(payoutNumber || ""),
    pending_pkr: 0,
    available_pkr: 0,
    total_paid_pkr: 0
  };
}

export function validateOnboardingClaimInput({ shopId, paymentTid, paymentMethod, feePaidPkr } = {}) {
  const cleanShopId = String(shopId || "").trim();
  if (!cleanShopId) return { ok: false, error: "Please select a valid shop." };
  const tid = String(paymentTid || "").trim().slice(0, 60);
  const tidNormalized = normalizeLedgerTid(tid);
  if (tidNormalized.length < 5) {
    return { ok: false, error: "Please enter a valid payment TID (at least 5 letters or numbers)." };
  }
  const fee = feePaidPkr === undefined || feePaidPkr === null || feePaidPkr === ""
    ? ONBOARDING_FEE_PKR
    : posInt(feePaidPkr);
  if (fee < ONBOARDING_FEE_PKR) {
    return { ok: false, error: `Onboarding fee must be at least Rs. ${ONBOARDING_FEE_PKR}.` };
  }
  const method = normalizeClaimMethod(paymentMethod);
  return {
    ok: true,
    value: {
      shop_id: cleanShopId,
      fee_paid_pkr: fee,
      partner_commission_pkr: PARTNER_ONBOARDING_COMMISSION_PKR,
      platform_share_pkr: Math.max(0, fee - PARTNER_ONBOARDING_COMMISSION_PKR),
      payment_tid: tid,
      payment_tid_norm: tidNormalized,
      payment_method: method
    }
  };
}

export function validateWalletTopupInput({ amountPkr, paymentTid, paymentMethod } = {}) {
  const amount = posInt(amountPkr);
  if (amount < 200 || amount > 500000) {
    return { ok: false, error: "Top-up amount must be between Rs. 200 and Rs. 500,000." };
  }
  const tid = String(paymentTid || "").trim().slice(0, 60);
  const tidNormalized = normalizeLedgerTid(tid);
  if (tidNormalized.length < 5) {
    return { ok: false, error: "Please enter a valid payment TID (at least 5 letters or numbers)." };
  }
  return {
    ok: true,
    value: {
      amount_pkr: amount,
      payment_tid: tid,
      payment_tid_norm: tidNormalized,
      payment_method: normalizeClaimMethod(paymentMethod)
    }
  };
}

export function validateResellerCodOrderInput({ basePricePkr, resellPricePkr, shopWallet } = {}) {
  const base = posInt(basePricePkr);
  const resell = posInt(resellPricePkr);
  if (base <= 0) return { ok: false, error: "Product base price must be greater than Rs. 0." };
  if (resell <= base) return { ok: false, error: "Resell price must be higher than the shop base price." };
  const margin = resell - base;
  const spendable = computeSpendableShopBalance(shopWallet);
  if (shopWallet?.reseller_opt_in === false) {
    return {
      ok: false,
      error: "This shop has temporarily turned off reseller orders."
    };
  }
  if (spendable < MIN_SHOP_WALLET_FOR_RESELLER_PKR || !computeResellerOrdersEnabled(shopWallet?.prepaid_balance_pkr, shopWallet?.reserved_pkr)) {
    return {
      ok: false,
      error: `Reseller orders are paused for this shop until prepaid commission balance is at least Rs. ${MIN_SHOP_WALLET_FOR_RESELLER_PKR}.`
    };
  }
  if (spendable < margin) {
    return {
      ok: false,
      error: `Shop prepaid balance (Rs. ${spendable.toLocaleString()} available) is lower than this order margin (Rs. ${margin.toLocaleString()}).`
    };
  }
  return {
    ok: true,
    value: {
      base_price_pkr: base,
      resell_price_pkr: resell,
      margin_pkr: margin,
      delivery_type: "shop_self_delivery_cod"
    }
  };
}

export function validatePayoutRequestInput({ role, amountPkr, availablePkr, payoutMethod, payoutNumber } = {}) {
  const r = String(role || "").toLowerCase() === "partner" ? "partner" : "reseller";
  const minAmt = r === "partner" ? MIN_PARTNER_PAYOUT_PKR : MIN_RESELLER_PAYOUT_PKR;
  const available = posInt(availablePkr);
  const amount = posInt(amountPkr);
  if (amount < minAmt) {
    return {
      ok: false,
      error: `Minimum payout for a ${r} is Rs. ${minAmt.toLocaleString()}.`
    };
  }
  if (amount > available) {
    return {
      ok: false,
      error: `Requested amount exceeds your available balance (Rs. ${available.toLocaleString()}).`
    };
  }
  const phone = normalizePkPhone(payoutNumber);
  if (!phone) {
    return { ok: false, error: "Please enter a valid 11-digit Pakistani JazzCash or Easypaisa number (e.g. 03001234567)." };
  }
  return {
    ok: true,
    value: {
      role: r,
      amount_pkr: amount,
      payout_method: normalizePayoutMethod(payoutMethod),
      payout_number: phone
    }
  };
}

// ---------- Idempotent State-Transition Helpers ----------

export function applyClaimApproval(claim, partnerWallet, nowMs = Date.now()) {
  if (!claim || claim.status === "approved_unpaid" || claim.status === "paid") {
    return { alreadyProcessed: true, claim, wallet: partnerWallet };
  }
  if (claim.status === "rejected") {
    return { ok: false, error: "Rejected claims cannot be approved." };
  }
  const hasPartner = Boolean(claim.partner_id);
  const fee = posInt(claim.fee_paid_pkr) || ONBOARDING_FEE_PKR;
  const partnerComm = hasPartner ? (posInt(claim.partner_commission_pkr) || PARTNER_ONBOARDING_COMMISSION_PKR) : 0;
  const platformShare = hasPartner ? Math.max(0, fee - partnerComm) : fee;
  const nextClaim = {
    ...claim,
    fee_paid_pkr: fee,
    partner_commission_pkr: partnerComm,
    platform_share_pkr: platformShare,
    status: "approved_unpaid",
    approved_at: nowMs
  };
  const nextWallet = hasPartner
    ? {
        ...emptyUserWallet(claim.partner_id, "partner", claim.payment_method, claim.partner_payout_number),
        ...partnerWallet,
        available_pkr: posInt(partnerWallet?.available_pkr) + partnerComm
      }
    : null;
  return { ok: true, alreadyProcessed: false, claim: nextClaim, wallet: nextWallet };
}

export function applyTopupApproval(topup, shopWallet, nowMs = Date.now()) {
  if (!topup || topup.status === "approved") {
    return { alreadyProcessed: true, topup, shopWallet };
  }
  if (topup.status === "rejected") {
    return { ok: false, error: "Rejected top-ups cannot be approved." };
  }
  const nextPrepaid = posInt(shopWallet?.prepaid_balance_pkr) + posInt(topup.amount_pkr);
  const reserved = posInt(shopWallet?.reserved_pkr);
  const hasMinBalance = nextPrepaid >= MIN_SHOP_WALLET_FOR_RESELLER_PKR;
  const canEnable = computeResellerOrdersEnabled(nextPrepaid, reserved);
  return {
    ok: true,
    alreadyProcessed: false,
    topup: { ...topup, status: "approved", approved_at: nowMs },
    shopWallet: {
      ...emptyShopWallet(topup.shop_id),
      ...shopWallet,
      prepaid_balance_pkr: nextPrepaid,
      reserved_pkr: reserved,
      reseller_opt_in: hasMinBalance ? true : Boolean(shopWallet?.reseller_opt_in),
      reseller_orders_enabled: hasMinBalance && canEnable
    }
  };
}

export function applyResellerOptInToggle(shopWallet, enabled) {
  const base = { ...emptyShopWallet(shopWallet?.shop_id), ...shopWallet };
  const prepaid = posInt(base.prepaid_balance_pkr);
  const reserved = posInt(base.reserved_pkr);
  const wantOn = Boolean(enabled);
  if (wantOn && prepaid < MIN_SHOP_WALLET_FOR_RESELLER_PKR) {
    return {
      ok: false,
      error: `Deposit at least Rs. ${MIN_SHOP_WALLET_FOR_RESELLER_PKR} to unlock reseller orders.`
    };
  }
  const canEnable = computeResellerOrdersEnabled(prepaid, reserved);
  if (wantOn && !canEnable) {
    return {
      ok: false,
      error: `Spendable balance is below Rs. ${MIN_SHOP_WALLET_FOR_RESELLER_PKR} due to reserved COD orders. Top up to enable new reseller orders.`
    };
  }
  return {
    ok: true,
    shopWallet: {
      ...base,
      prepaid_balance_pkr: prepaid,
      reserved_pkr: reserved,
      reseller_opt_in: wantOn,
      reseller_orders_enabled: wantOn && canEnable
    }
  };
}

export function resolveResellerToggleState({ wallet = {}, topups = [] } = {}) {
  const prepaid = posInt(wallet?.prepaid_balance_pkr);
  const reserved = posInt(wallet?.reserved_pkr);
  const spendable = Math.max(0, prepaid - reserved);
  const list = Array.isArray(topups) ? topups : [];
  const hasPending = list.some(t => String(t?.status || "").toLowerCase() === "pending");
  const hasApproved = list.some(t => String(t?.status || "").toLowerCase() === "approved");
  const optIn = wallet?.reseller_opt_in === true || (wallet?.reseller_opt_in === undefined && Boolean(wallet?.reseller_orders_enabled));
  const ordersEnabled = Boolean(wallet?.reseller_orders_enabled) && optIn && spendable >= MIN_SHOP_WALLET_FOR_RESELLER_PKR;

  if (prepaid < MIN_SHOP_WALLET_FOR_RESELLER_PKR) {
    if (hasPending) {
      return {
        state: "pending_approval",
        locked: true,
        canToggle: false,
        canSubmitDeposit: false,
        isOn: false,
        badgeText: "Deposit Pending Approval",
        badgeTone: "is-pend",
        buttonText: "Waiting for Admin Approval",
        buttonDisabled: true,
        buttonAction: "none",
        helperText: "Your deposit TID has been sent. Reseller toggle will unlock automatically once admin approves it.",
        prepaid,
        reserved,
        spendable
      };
    }
    const isLowTopup = hasApproved || prepaid > 0;
    return {
      state: isLowTopup ? "locked_low" : "locked_empty",
      locked: true,
      canToggle: false,
      canSubmitDeposit: true,
      isOn: false,
      badgeText: isLowTopup ? `Low Balance (< Rs. ${MIN_SHOP_WALLET_FOR_RESELLER_PKR})` : `Locked (< Rs. ${MIN_SHOP_WALLET_FOR_RESELLER_PKR})`,
      badgeTone: "is-bad",
      buttonText: isLowTopup ? "Top Up Deposit to Unlock" : "Pay Deposit to Unlock Resellers",
      buttonDisabled: false,
      buttonAction: "open_deposit",
      helperText: isLowTopup
        ? "Balance dropped below Rs. 200, so reseller orders are locked. Direct customer orders continue working normally."
        : "Pay a refundable Rs. 500 or Rs. 1,000 deposit to SadaPay 0301 7088369 (Salman Ghani) to unlock reseller COD orders.",
      prepaid,
      reserved,
      spendable
    };
  }

  if (optIn && spendable >= MIN_SHOP_WALLET_FOR_RESELLER_PKR && ordersEnabled) {
    return {
      state: "active",
      locked: false,
      canToggle: true,
      canSubmitDeposit: !hasPending,
      isOn: true,
      badgeText: "ON (Active)",
      badgeTone: "is-ok",
      buttonText: "Allow Resellers: ON",
      buttonDisabled: false,
      buttonAction: "toggle_off",
      helperText: `Your shop is visible for reseller COD orders. Spendable balance: Rs. ${spendable.toLocaleString("en-PK")}.`,
      prepaid,
      reserved,
      spendable
    };
  }

  if (!optIn) {
    return {
      state: "paused_by_shop",
      locked: false,
      canToggle: true,
      canSubmitDeposit: !hasPending,
      isOn: false,
      badgeText: "OFF (Paused)",
      badgeTone: "is-pend",
      buttonText: "Allow Resellers: OFF",
      buttonDisabled: false,
      buttonAction: "toggle_on",
      helperText: `Balance is Rs. ${prepaid.toLocaleString("en-PK")} (unlocked). Turn ON anytime without paying again.`,
      prepaid,
      reserved,
      spendable
    };
  }

  return {
    state: "paused_reserved",
    locked: false,
    canToggle: true,
    canSubmitDeposit: !hasPending,
    isOn: false,
    badgeText: hasPending ? "Deposit Pending Approval" : "Reserved (< Rs. 200 free)",
    badgeTone: "is-hold",
    buttonText: hasPending ? "Waiting for Admin Approval" : "Top Up Deposit to Unlock",
    buttonDisabled: hasPending,
    buttonAction: hasPending ? "none" : "open_deposit",
    helperText: `Rs. ${reserved.toLocaleString("en-PK")} is reserved for active COD orders. Free balance is Rs. ${spendable.toLocaleString("en-PK")}.`,
    prepaid,
    reserved,
    spendable
  };
}

export function applyResellerOrderReserve(shopWallet, resellerWallet, marginPkr) {
  const margin = posInt(marginPkr);
  const prepaid = posInt(shopWallet?.prepaid_balance_pkr);
  const nextReserved = posInt(shopWallet?.reserved_pkr) + margin;
  const optIn = shopWallet?.reseller_opt_in !== false;
  return {
    shopWallet: {
      ...shopWallet,
      prepaid_balance_pkr: prepaid,
      reserved_pkr: nextReserved,
      reseller_opt_in: optIn,
      reseller_orders_enabled: optIn && computeResellerOrdersEnabled(prepaid, nextReserved)
    },
    resellerWallet: {
      ...resellerWallet,
      pending_pkr: posInt(resellerWallet?.pending_pkr) + margin
    }
  };
}

export function applyResellerOrderCancel(order, shopWallet, resellerWallet) {
  if (!order || order.status === "cancelled") {
    return { alreadyProcessed: true, order, shopWallet, resellerWallet };
  }
  if (order.status === "settled") {
    return { ok: false, error: "Settled orders cannot be cancelled." };
  }
  const margin = posInt(order.margin_pkr);
  const prepaid = posInt(shopWallet?.prepaid_balance_pkr);
  const nextReserved = Math.max(0, posInt(shopWallet?.reserved_pkr) - margin);
  const optIn = shopWallet?.reseller_opt_in !== false;
  return {
    ok: true,
    alreadyProcessed: false,
    order: { ...order, status: "cancelled" },
    shopWallet: {
      ...shopWallet,
      prepaid_balance_pkr: prepaid,
      reserved_pkr: nextReserved,
      reseller_opt_in: optIn,
      reseller_orders_enabled: optIn && computeResellerOrdersEnabled(prepaid, nextReserved)
    },
    resellerWallet: {
      ...resellerWallet,
      pending_pkr: Math.max(0, posInt(resellerWallet?.pending_pkr) - margin)
    }
  };
}

export function applyResellerOrderHold(order, nowMs = Date.now()) {
  if (!order || order.status === "delivered_hold" || order.status === "settled") {
    return { alreadyProcessed: true, order };
  }
  if (order.status === "cancelled") {
    return { ok: false, error: "Cancelled orders cannot be marked delivered." };
  }
  return {
    ok: true,
    alreadyProcessed: false,
    order: {
      ...order,
      status: "delivered_hold",
      delivered_at: nowMs,
      settle_after: nowMs + HOLD_WINDOW_MS
    }
  };
}

export function applyResellerOrderSettle(order, shopWallet, resellerWallet, nowMs = Date.now()) {
  if (!order || order.status === "settled") {
    return { alreadyProcessed: true, order, shopWallet, resellerWallet };
  }
  if (order.status === "cancelled") {
    return { ok: false, error: "Cancelled orders cannot be settled." };
  }
  const margin = posInt(order.margin_pkr);
  const nextPrepaid = Math.max(0, posInt(shopWallet?.prepaid_balance_pkr) - margin);
  const nextReserved = Math.max(0, posInt(shopWallet?.reserved_pkr) - margin);
  const hasMinBalance = nextPrepaid >= MIN_SHOP_WALLET_FOR_RESELLER_PKR;
  const optIn = hasMinBalance ? shopWallet?.reseller_opt_in !== false : false;
  const deliveredAt = Number(order.delivered_at) || nowMs;
  const settleAfter = Number(order.settle_after) || deliveredAt + HOLD_WINDOW_MS;
  return {
    ok: true,
    alreadyProcessed: false,
    order: {
      ...order,
      status: "settled",
      delivered_at: deliveredAt,
      settle_after: settleAfter,
      settled_at: nowMs
    },
    shopWallet: {
      ...shopWallet,
      prepaid_balance_pkr: nextPrepaid,
      reserved_pkr: nextReserved,
      reseller_opt_in: optIn,
      reseller_orders_enabled: optIn && computeResellerOrdersEnabled(nextPrepaid, nextReserved)
    },
    resellerWallet: {
      ...resellerWallet,
      pending_pkr: Math.max(0, posInt(resellerWallet?.pending_pkr) - margin),
      available_pkr: posInt(resellerWallet?.available_pkr) + margin
    }
  };
}

export function applyPayoutMarkPaid(payoutReq, wallet, paidTid, nowMs = Date.now()) {
  if (!payoutReq || payoutReq.status === "paid") {
    return { alreadyProcessed: true, payoutReq, wallet };
  }
  if (payoutReq.status === "rejected") {
    return { ok: false, error: "Rejected payout requests cannot be marked paid." };
  }
  const cleanTid = String(paidTid || "").trim().slice(0, 60);
  if (normalizeLedgerTid(cleanTid).length < 4) {
    return { ok: false, error: "Please enter the outgoing JazzCash / Easypaisa paid TID." };
  }
  const amt = posInt(payoutReq.amount_pkr);
  return {
    ok: true,
    alreadyProcessed: false,
    payoutReq: {
      ...payoutReq,
      status: "paid",
      paid_tid: cleanTid,
      paid_at: nowMs
    },
    wallet: {
      ...wallet,
      available_pkr: Math.max(0, posInt(wallet?.available_pkr) - amt),
      total_paid_pkr: posInt(wallet?.total_paid_pkr) + amt
    }
  };
}
