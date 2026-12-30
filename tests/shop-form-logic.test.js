import test from "node:test";
import assert from "node:assert/strict";
import {
  QUICK_SHOP_CATEGORIES,
  getQuickCategoryValue,
  isOtherQuickCategory,
  getCategoryDisplayLabel,
  isValidPkWhatsapp,
  normalizePaymentNumber,
  addPaymentAccount,
  removePaymentAccount,
  hydratePaymentAccountsFromShop,
  serializePaymentAccountsToLegacyFields,
  validateQuickCreateFields,
  isShopApproved,
  SHOP_LOCKED_ERROR
} from "../public/shop-form-logic.js";

test("quick shop categories include Kiryana, Mobile, Kapray, Khana, Other", () => {
  assert.deepEqual(
    QUICK_SHOP_CATEGORIES.map(c => c.label),
    ["Kiryana", "Mobile", "Kapray", "Khana", "Other"]
  );
  assert.equal(getQuickCategoryValue("kiryana"), "Grocery & General");
  assert.equal(getQuickCategoryValue("Mobile & Electronics"), "Mobile & Electronics");
  assert.equal(getQuickCategoryValue("other"), "Other");
  assert.equal(isOtherQuickCategory("Grocery & General"), false);
  assert.equal(isOtherQuickCategory("Other"), true);
  assert.equal(isOtherQuickCategory("Pharmacy & Health"), true);
  assert.equal(getCategoryDisplayLabel("Other", "Cosmetics"), "Cosmetics");
  assert.equal(getCategoryDisplayLabel("Other", ""), "Other");
  assert.equal(getCategoryDisplayLabel("Clothing & Fashion", ""), "Kapray");
});

test("WhatsApp and payment number normalization handles Pakistani formats", () => {
  assert.equal(isValidPkWhatsapp("0300 1234567"), true);
  assert.equal(isValidPkWhatsapp("+923017088369"), true);
  assert.equal(isValidPkWhatsapp("12345"), false);
  assert.equal(normalizePaymentNumber("0300-1234567", "EASYPAISA"), "03001234567");
  assert.equal(normalizePaymentNumber("+92 301 7088369", "JAZZCASH"), "03017088369");
  assert.equal(normalizePaymentNumber("PK00 MEZN 1234 5678", "BANK"), "PK00 MEZN 1234 5678");
});

test("addPaymentAccount supports multiple accounts and rejects duplicates", () => {
  let list = [];
  const r1 = addPaymentAccount(list, { provider: "EASYPAISA", number: "0300 1234567", title: "Ahmed" });
  assert.equal(r1.ok, true);
  list = r1.accounts;

  const rDup = addPaymentAccount(list, { provider: "EASYPAISA", number: "03001234567", title: "Ahmed" });
  assert.equal(rDup.ok, false);

  const r2 = addPaymentAccount(list, { provider: "JAZZCASH", number: "0301 7654321", title: "Ahmed Ali" });
  assert.equal(r2.ok, true);
  list = r2.accounts;

  const r3 = addPaymentAccount(list, { provider: "EASYPAISA", number: "0345 9998887", title: "Second EP" });
  assert.equal(r3.ok, true);
  list = r3.accounts;

  assert.equal(list.length, 3);
  list = removePaymentAccount(list, list[1].id);
  assert.equal(list.length, 2);
  assert.equal(list[0].provider, "EASYPAISA");
  assert.equal(list[1].number, "03459998887");
});

test("hydratePaymentAccountsFromShop & serializePaymentAccountsToLegacyFields preserve backwards compatibility", () => {
  const fromLegacy = hydratePaymentAccountsFromShop({
    easypaisaNumber: "03001234567",
    easypaisaTitle: "Khan Store",
    jazzcashNumber: "03011234567",
    bankName: "SadaPay",
    bankAccountNumber: "03021234567",
    bankAccountTitle: "Salman"
  });
  assert.equal(fromLegacy.length, 3);
  assert.equal(fromLegacy[0].provider, "EASYPAISA");
  assert.equal(fromLegacy[1].provider, "JAZZCASH");
  assert.equal(fromLegacy[2].provider, "SADAPAY");

  const payload = serializePaymentAccountsToLegacyFields(fromLegacy);
  assert.equal(payload.easypaisaNumber, "03001234567");
  assert.equal(payload.jazzcashNumber, "03011234567");
  assert.equal(payload.bankName, "SadaPay");
  assert.equal(payload.bankAccountNumber, "03021234567");
  assert.equal(payload.paymentAccounts.length, 3);
});

test("validateQuickCreateFields returns live checkmark flags", () => {
  assert.deepEqual(
    validateQuickCreateFields({ name: "Ahmed Kiryana", city: "Shorkot", whatsapp: "0300 1234567" }),
    { nameOk: true, cityOk: true, waOk: true, allOk: true }
  );
  assert.deepEqual(
    validateQuickCreateFields({ name: "A", city: "", whatsapp: "0300" }),
    { nameOk: false, cityOk: false, waOk: false, allOk: false }
  );
});

test("isShopApproved strictly locks every non-APPROVED shop status", () => {
  assert.equal(isShopApproved({ status: "APPROVED" }), true);
  assert.equal(isShopApproved({ status: "approved" }), true);
  assert.equal(isShopApproved({ status: "PENDING" }), false);
  assert.equal(isShopApproved({ status: "PENDING_ADMIN" }), false);
  assert.equal(isShopApproved({ status: "REJECTED" }), false);
  assert.equal(isShopApproved({}), false);
  assert.equal(isShopApproved(null), false);
  assert.match(SHOP_LOCKED_ERROR, /Admin approval/i);
});

