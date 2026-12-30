import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePkPhone,
  isValidOtpCode,
  normalizePayoutMethod,
  shouldHoldPayoutOnWalletChange,
  evaluateReferralFraud,
  validateSimplePartnerForm,
  checkWalletFormat
} from "../public/partner-security-logic.js";

test("normalizePkPhone normalizes valid Pakistani mobile formats", () => {
  assert.equal(normalizePkPhone("03001234567"), "923001234567");
  assert.equal(normalizePkPhone("+92 300-1234567"), "923001234567");
  assert.equal(normalizePkPhone("00923017654321"), "923017654321");
  assert.equal(normalizePkPhone("3001234567"), "923001234567");
  assert.equal(normalizePkPhone("12345"), "");
  assert.equal(normalizePkPhone("02134567890"), "");
});

test("isValidOtpCode validates strictly 6 numeric digits", () => {
  assert.equal(isValidOtpCode("482910"), true);
  assert.equal(isValidOtpCode(" 001234 "), true);
  assert.equal(isValidOtpCode("12345"), false);
  assert.equal(isValidOtpCode("12345a"), false);
});

test("normalizePayoutMethod allows only Easypaisa and JazzCash", () => {
  assert.equal(normalizePayoutMethod("easypaisa"), "EASYPAISA");
  assert.equal(normalizePayoutMethod("JAZZCASH"), "JAZZCASH");
  assert.equal(normalizePayoutMethod("BANK"), "");
  assert.equal(normalizePayoutMethod("SADAPAY"), "");
});

test("shouldHoldPayoutOnWalletChange triggers only when wallet changes", () => {
  assert.equal(shouldHoldPayoutOnWalletChange("03001234567", "923001234567"), false);
  assert.equal(shouldHoldPayoutOnWalletChange("03001234567", "03017654321"), true);
  assert.equal(shouldHoldPayoutOnWalletChange("", "03017654321"), false);
});

test("evaluateReferralFraud blocks self-orders, own shop, matching phone/wallet and flags repeat buyers", () => {
  // Normal genuine order
  const ok = evaluateReferralFraud({
    buyerUid: "buyer-1",
    buyerPhone: "03111111111",
    shopOwnerUid: "shop-owner",
    shopWhatsapp: "03222222222",
    resellerUid: "res-1",
    resellerPhone: "03001234567",
    resellerPayoutNumber: "03009999999",
    partnerUid: "part-1",
    partnerWhatsapp: "03444444444",
    partnerPayoutNumber: "03445555555",
    priorSamePhoneOrderCount: 0
  });
  assert.equal(ok.blockResellerCommission, false);
  assert.equal(ok.blockPartnerCommission, false);
  assert.equal(ok.flagRepeatPhone, false);

  // Reseller's own phone used as buyer
  const samePhone = evaluateReferralFraud({
    buyerUid: "buyer-2",
    buyerPhone: "+92 300 1234567",
    shopOwnerUid: "shop-owner",
    shopWhatsapp: "03222222222",
    resellerUid: "res-1",
    resellerPhone: "03001234567",
    resellerPayoutNumber: "03009999999"
  });
  assert.equal(samePhone.blockResellerCommission, true);
  assert.equal(samePhone.resellerReason, "SAME_PHONE_RESELLER");

  // Reseller's wallet phone used as buyer
  const sameWallet = evaluateReferralFraud({
    buyerUid: "buyer-3",
    buyerPhone: "03009999999",
    shopOwnerUid: "shop-owner",
    shopWhatsapp: "03222222222",
    resellerUid: "res-1",
    resellerPhone: "03001234567",
    resellerPayoutNumber: "03009999999"
  });
  assert.equal(sameWallet.blockResellerCommission, true);
  assert.equal(sameWallet.resellerReason, "SAME_WALLET_PHONE");

  // Reseller owns the shop
  const ownShop = evaluateReferralFraud({
    buyerUid: "buyer-4",
    buyerPhone: "03111111111",
    shopOwnerUid: "res-1",
    resellerUid: "res-1",
    resellerPhone: "03001234567"
  });
  assert.equal(ownShop.blockResellerCommission, true);
  assert.equal(ownShop.resellerReason, "OWN_SHOP");

  // Partner's phone matches buyer
  const partnerSelf = evaluateReferralFraud({
    buyerUid: "buyer-5",
    buyerPhone: "03444444444",
    partnerUid: "part-1",
    partnerWhatsapp: "03444444444"
  });
  assert.equal(partnerSelf.blockPartnerCommission, true);
  assert.equal(partnerSelf.partnerReason, "SAME_PHONE_PARTNER");

  // Repeat buyer phone (2 prior => 3rd order triggers alert)
  const repeat = evaluateReferralFraud({
    buyerUid: "buyer-6",
    buyerPhone: "03111111111",
    resellerUid: "res-1",
    resellerPhone: "03001234567",
    priorSamePhoneOrderCount: 2
  });
  assert.equal(repeat.flagRepeatPhone, true);
  assert.equal(repeat.samePhoneOrderCount, 3);
});

test("validateSimplePartnerForm enforces valid fields and clean Roman Urdu errors without OTP", () => {
  assert.equal(validateSimplePartnerForm({
    fullName: "Ahmed Raza",
    phone: "12345",
    city: "Shorkot",
    payoutMethod: "EASYPAISA",
    payoutNumber: "03001234567",
    payoutTitle: "Ahmed Raza"
  }), "Sahi WhatsApp number likhein (e.g. 03001234567).");

  assert.equal(validateSimplePartnerForm({
    fullName: "Ahmed Raza",
    phone: "03001234567",
    city: "Shorkot",
    payoutMethod: "JAZZCASH",
    payoutNumber: "03017654321",
    payoutTitle: "Ahmed Raza"
  }), "");
});

test("checkWalletFormat validates Pakistani wallets and Bank IBANs", () => {
  const ep = checkWalletFormat("EASYPAISA", "0300 1234567");
  assert.equal(ep.ok, true);
  assert.equal(ep.normalized, "923001234567");

  const jcBad = checkWalletFormat("JAZZCASH", "02134567890");
  assert.equal(jcBad.ok, false);

  const iban = checkWalletFormat("BANK", "PK36 MEZN 0002 1001 0123 4567");
  assert.equal(iban.ok, true);
  assert.equal(iban.normalized, "PK36MEZN0002100101234567");

  const empty = checkWalletFormat("SADAPAY", "");
  assert.equal(empty.ok, false);
});
