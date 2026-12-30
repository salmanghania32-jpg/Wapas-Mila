/**
 * Pure, dependency-free security & validation helpers for the Wapas Mila
 * Reseller & Partner application and anti-fraud system.
 */

export const PARTNER_PAYOUT_METHODS = Object.freeze(["EASYPAISA", "JAZZCASH"]);

export const REPEAT_ORDER_ALERT_THRESHOLD = 2; // 2 prior orders => 3rd order alerts Admin

export function normalizePkPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0092") && digits.length >= 13) {
    const rest = digits.slice(4);
    return /^3\d{9}$/.test(rest) ? `92${rest}` : "";
  }
  if (digits.startsWith("92") && digits.length === 12) {
    return /^923\d{9}$/.test(digits) ? digits : "";
  }
  if (digits.startsWith("0") && digits.length === 11) {
    return /^03\d{9}$/.test(digits) ? `92${digits.slice(1)}` : "";
  }
  if (digits.length === 10 && digits.startsWith("3")) {
    return `92${digits}`;
  }
  return "";
}

export function isValidOtpCode(code) {
  return /^\d{6}$/.test(String(code || "").trim());
}

export function normalizePayoutMethod(raw) {
  const upper = String(raw || "").trim().toUpperCase();
  return PARTNER_PAYOUT_METHODS.includes(upper) ? upper : "";
}

export function shouldHoldPayoutOnWalletChange(oldNumber, newNumber) {
  const prev = normalizePkPhone(oldNumber);
  const next = normalizePkPhone(newNumber);
  if (!prev || !next) return false;
  return prev !== next;
}

export function evaluateReferralFraud({
  buyerUid = "",
  buyerPhone = "",
  shopOwnerUid = "",
  shopWhatsapp = "",
  resellerUid = "",
  resellerPhone = "",
  resellerPayoutNumber = "",
  partnerUid = "",
  partnerWhatsapp = "",
  partnerPayoutNumber = "",
  priorSamePhoneOrderCount = 0
} = {}) {
  const bPhone = normalizePkPhone(buyerPhone);
  const sPhone = normalizePkPhone(shopWhatsapp);
  const rPhone = normalizePkPhone(resellerPhone);
  const rWallet = normalizePkPhone(resellerPayoutNumber);
  const pPhone = normalizePkPhone(partnerWhatsapp);
  const pWallet = normalizePkPhone(partnerPayoutNumber);

  let blockResellerCommission = false;
  let resellerReason = "";

  if (resellerUid && buyerUid && resellerUid === buyerUid) {
    blockResellerCommission = true;
    resellerReason = "SELF_BUYER";
  } else if (resellerUid && shopOwnerUid && resellerUid === shopOwnerUid) {
    blockResellerCommission = true;
    resellerReason = "OWN_SHOP";
  } else if (bPhone && rPhone && bPhone === rPhone) {
    blockResellerCommission = true;
    resellerReason = "SAME_PHONE_RESELLER";
  } else if (bPhone && rWallet && bPhone === rWallet) {
    blockResellerCommission = true;
    resellerReason = "SAME_WALLET_PHONE";
  } else if (bPhone && sPhone && bPhone === sPhone) {
    blockResellerCommission = true;
    resellerReason = "SAME_SHOP_PHONE";
  }

  let blockPartnerCommission = false;
  let partnerReason = "";

  if (partnerUid && buyerUid && partnerUid === buyerUid) {
    blockPartnerCommission = true;
    partnerReason = "SELF_BUYER";
  } else if (partnerUid && shopOwnerUid && partnerUid === shopOwnerUid) {
    blockPartnerCommission = true;
    partnerReason = "OWN_SHOP";
  } else if (bPhone && pPhone && bPhone === pPhone) {
    blockPartnerCommission = true;
    partnerReason = "SAME_PHONE_PARTNER";
  } else if (bPhone && pWallet && bPhone === pWallet) {
    blockPartnerCommission = true;
    partnerReason = "SAME_WALLET_PHONE";
  } else if (bPhone && sPhone && bPhone === sPhone) {
    blockPartnerCommission = true;
    partnerReason = "SAME_SHOP_PHONE";
  }

  const priorCount = Math.max(0, Math.floor(Number(priorSamePhoneOrderCount) || 0));
  const flagRepeatPhone = Boolean(bPhone) && priorCount >= REPEAT_ORDER_ALERT_THRESHOLD;

  return {
    blockResellerCommission,
    resellerReason,
    blockPartnerCommission,
    partnerReason,
    flagRepeatPhone,
    samePhoneOrderCount: priorCount + (bPhone ? 1 : 0)
  };
}

export function validateSimplePartnerForm({
  fullName = "",
  phone = "",
  city = "",
  payoutMethod = "",
  payoutNumber = "",
  payoutTitle = ""
} = {}) {
  const cleanName = String(fullName || "").trim();
  const cleanCity = String(city || "").trim();
  const cleanTitle = String(payoutTitle || "").trim();
  const normPhone = normalizePkPhone(phone);
  const normWallet = normalizePkPhone(payoutNumber);
  const method = normalizePayoutMethod(payoutMethod);

  if (cleanName.length < 2) return "Apna poora naam likhein.";
  if (!normPhone) return "Sahi WhatsApp number likhein (e.g. 03001234567).";
  if (cleanCity.length < 2) return "Apna shehar likhein.";
  if (!method) return "Easypaisa ya JazzCash me se aik chunein.";
  if (!normWallet) return "Sahi Easypaisa ya JazzCash number likhein.";
  if (cleanTitle.length < 2) return "Account wala naam likhein.";
  return "";
}

export const WALLET_CHECK_METHODS = Object.freeze([
  "EASYPAISA",
  "JAZZCASH",
  "SADAPAY",
  "NAYAPAY",
  "BANK"
]);

export function checkWalletFormat(method, rawNumber) {
  const m = String(method || "EASYPAISA").trim().toUpperCase();
  const safeMethod = WALLET_CHECK_METHODS.includes(m) ? m : "EASYPAISA";
  const raw = String(rawNumber || "").trim();
  if (!raw) {
    return {
      ok: false,
      method: safeMethod,
      normalized: "",
      message: "Pehle wallet ya account number likhein."
    };
  }
  if (safeMethod === "BANK") {
    const clean = raw.replace(/\s+/g, "").toUpperCase();
    const isIban = /^PK\d{2}[A-Z0-9]{20}$/.test(clean);
    const digits = clean.replace(/\D/g, "");
    const isAcct = digits.length >= 10 && digits.length <= 24;
    if (!isIban && !isAcct) {
      return {
        ok: false,
        method: safeMethod,
        normalized: "",
        message: "Sahi Bank account number ya IBAN likhein (PK... ya 10-24 hindse)."
      };
    }
    return {
      ok: true,
      method: safeMethod,
      normalized: isIban ? clean : digits,
      message: "Bank account format durust hai."
    };
  }
  const phone = normalizePkPhone(raw);
  if (!phone) {
    return {
      ok: false,
      method: safeMethod,
      normalized: "",
      message: `Sahi ${safeMethod === "JAZZCASH" ? "JazzCash" : safeMethod === "SADAPAY" ? "SadaPay" : safeMethod === "NAYAPAY" ? "NayaPay" : "Easypaisa"} number likhein (e.g. 03001234567).`
    };
  }
  return {
    ok: true,
    method: safeMethod,
    normalized: phone,
    message: "Wallet number format durust hai."
  };
}
