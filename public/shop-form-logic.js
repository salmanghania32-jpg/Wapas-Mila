export const QUICK_SHOP_CATEGORIES = [
  { id: "kiryana", label: "Kiryana", value: "Grocery & General" },
  { id: "mobile", label: "Mobile", value: "Mobile & Electronics" },
  { id: "kapray", label: "Kapray", value: "Clothing & Fashion" },
  { id: "khana", label: "Khana", value: "Food & Bakery" },
  { id: "other", label: "Other", value: "Other" }
];

export const OTHER_SHOP_CATEGORY_SUGGESTIONS = [
  "Pharmacy & Health",
  "Beauty & Salon",
  "Home & Hardware",
  "Bikes & Auto",
  "Books & Stationery",
  "Agriculture & Livestock",
  "Services & Repair"
];

export const PAYMENT_PROVIDERS = [
  { id: "EASYPAISA", label: "Easypaisa", short: "EP", placeholder: "0300 1234567", needsBank: false },
  { id: "JAZZCASH", label: "JazzCash", short: "JC", placeholder: "0301 1234567", needsBank: false },
  { id: "SADAPAY", label: "SadaPay", short: "SP", placeholder: "0300 1234567", needsBank: false },
  { id: "NAYAPAY", label: "NayaPay", short: "NP", placeholder: "0300 1234567", needsBank: false },
  { id: "BANK", label: "Bank", short: "BK", placeholder: "Account / IBAN number", needsBank: true }
];

const PROVIDER_MAP = new Map(PAYMENT_PROVIDERS.map(p => [p.id, p]));
export const MAX_PAYMENT_ACCOUNTS = 10;

export function getQuickCategoryValue(rawCategory) {
  const s = String(rawCategory || "").trim();
  const byValue = QUICK_SHOP_CATEGORIES.find(c => c.value === s);
  if (byValue) return byValue.value;
  const byId = QUICK_SHOP_CATEGORIES.find(c => c.id === s.toLowerCase() || c.label.toLowerCase() === s.toLowerCase());
  return byId ? byId.value : s || "Grocery & General";
}

export function isOtherQuickCategory(rawCategory) {
  const s = String(rawCategory || "").trim();
  if (!s) return false;
  if (s.toLowerCase() === "other") return true;
  const primaryFour = QUICK_SHOP_CATEGORIES.slice(0, 4);
  return !primaryFour.some(c => c.value === s || c.id === s.toLowerCase() || c.label.toLowerCase() === s.toLowerCase());
}

export function getCategoryDisplayLabel(category, customCategory = "") {
  const custom = String(customCategory || "").trim();
  const cat = String(category || "").trim();
  if (cat === "Other" && custom) return custom;
  const hit = QUICK_SHOP_CATEGORIES.find(c => c.value === cat);
  return hit ? hit.label : (cat || "Kiryana");
}

export function getPaymentProviderMeta(providerId) {
  const key = String(providerId || "EASYPAISA").trim().toUpperCase();
  return PROVIDER_MAP.get(key) || PROVIDER_MAP.get("EASYPAISA");
}

export function cleanPkPhoneDigits(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(2);
  if (digits.startsWith("92") && digits.length >= 12) digits = `0${digits.slice(2)}`;
  return digits.slice(0, 15);
}

export function isValidPkWhatsapp(raw) {
  const digits = cleanPkPhoneDigits(raw);
  return /^03\d{9}$/.test(digits) || (digits.length >= 10 && digits.length <= 13);
}

export function normalizePaymentNumber(raw, providerId) {
  const meta = getPaymentProviderMeta(providerId);
  const s = String(raw || "").trim();
  if (!s) return "";
  if (meta.needsBank) {
    return s.replace(/[^\w\s-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  }
  const digits = cleanPkPhoneDigits(s);
  if (/^03\d{9}$/.test(digits)) return digits;
  return digits.slice(0, 30);
}

export function validatePaymentAccountDraft(draft = {}) {
  const meta = getPaymentProviderMeta(draft.provider);
  const number = normalizePaymentNumber(draft.number, meta.id);
  const title = String(draft.title || "").trim().slice(0, 80);
  const bankName = meta.needsBank ? String(draft.bankName || "").trim().slice(0, 80) : "";

  if (!number) {
    return { ok: false, error: `${meta.label} number likho.` };
  }
  if (meta.needsBank) {
    if (number.replace(/\s+/g, "").length < 8) {
      return { ok: false, error: "Sahi bank account ya IBAN number likho." };
    }
  } else if (number.length < 10) {
    return { ok: false, error: `Sahi ${meta.label} number likho (e.g. 03001234567).` };
  }

  return {
    ok: true,
    account: {
      id: String(draft.id || `pay_${meta.id.toLowerCase()}_${number.replace(/\W/g, "").slice(-6)}_${Math.random().toString(36).slice(2, 6)}`),
      provider: meta.id,
      label: meta.label,
      number,
      title,
      bankName
    }
  };
}

export function addPaymentAccount(list, draft) {
  const current = Array.isArray(list) ? list : [];
  if (current.length >= MAX_PAYMENT_ACCOUNTS) {
    return { ok: false, error: `Zyada se zyada ${MAX_PAYMENT_ACCOUNTS} payment account add ho sakte hain.`, accounts: current };
  }
  const checked = validatePaymentAccountDraft(draft);
  if (!checked.ok) {
    return { ok: false, error: checked.error, accounts: current };
  }
  const nextItem = checked.account;
  const dupKey = `${nextItem.provider}:${nextItem.number.replace(/\s+/g, "").toLowerCase()}`;
  const exists = current.some(a =>
    a.id !== nextItem.id && `${String(a.provider || "").toUpperCase()}:${String(a.number || "").replace(/\s+/g, "").toLowerCase()}` === dupKey
  );
  if (exists) {
    return { ok: false, error: `${nextItem.label} ka ye number pehle se list me hai.`, accounts: current };
  }
  const idx = current.findIndex(a => a.id === draft?.id);
  const accounts = idx >= 0
    ? current.map((a, i) => (i === idx ? { ...nextItem, id: a.id } : a))
    : [...current, nextItem];
  return { ok: true, account: nextItem, accounts };
}

export function removePaymentAccount(list, accountId) {
  const current = Array.isArray(list) ? list : [];
  return current.filter(a => a.id !== accountId);
}

export function sanitizePaymentAccountsArray(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (out.length >= MAX_PAYMENT_ACCOUNTS) break;
    if (!raw || typeof raw !== "object") continue;
    const checked = validatePaymentAccountDraft(raw);
    if (!checked.ok) continue;
    const key = `${checked.account.provider}:${checked.account.number.replace(/\s+/g, "").toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(checked.account);
  }
  return out;
}

export function hydratePaymentAccountsFromShop(shop = {}) {
  if (!shop || typeof shop !== "object") return [];
  const structured = sanitizePaymentAccountsArray(shop.paymentAccounts);
  if (structured.length) return structured;

  const list = [];
  if (String(shop.easypaisaNumber || "").trim()) {
    list.push({
      id: "legacy_easypaisa",
      provider: "EASYPAISA",
      label: "Easypaisa",
      number: normalizePaymentNumber(shop.easypaisaNumber, "EASYPAISA") || String(shop.easypaisaNumber).trim(),
      title: String(shop.easypaisaTitle || "").trim(),
      bankName: ""
    });
  }
  if (String(shop.jazzcashNumber || "").trim()) {
    list.push({
      id: "legacy_jazzcash",
      provider: "JAZZCASH",
      label: "JazzCash",
      number: normalizePaymentNumber(shop.jazzcashNumber, "JAZZCASH") || String(shop.jazzcashNumber).trim(),
      title: String(shop.jazzcashTitle || "").trim(),
      bankName: ""
    });
  }
  if (String(shop.bankAccountNumber || "").trim() || String(shop.bankName || "").trim()) {
    const rawBank = String(shop.bankName || "").trim();
    const isSada = /sadapay/i.test(rawBank);
    const isNaya = /nayapay/i.test(rawBank);
    const provider = isSada ? "SADAPAY" : isNaya ? "NAYAPAY" : "BANK";
    const meta = getPaymentProviderMeta(provider);
    list.push({
      id: "legacy_bank",
      provider: meta.id,
      label: meta.label,
      number: String(shop.bankAccountNumber || "").trim(),
      title: String(shop.bankAccountTitle || "").trim(),
      bankName: meta.needsBank ? rawBank : ""
    });
  }
  return list;
}

export function serializePaymentAccountsToLegacyFields(list) {
  const accounts = sanitizePaymentAccountsArray(list);
  const ep = accounts.find(a => a.provider === "EASYPAISA");
  const jc = accounts.find(a => a.provider === "JAZZCASH");
  const bk = accounts.find(a => a.provider === "BANK" || a.provider === "SADAPAY" || a.provider === "NAYAPAY");
  return {
    paymentAccounts: accounts,
    easypaisaNumber: ep ? ep.number : "",
    easypaisaTitle: ep ? ep.title : "",
    jazzcashNumber: jc ? jc.number : "",
    jazzcashTitle: jc ? jc.title : "",
    bankName: bk ? (bk.provider === "BANK" ? (bk.bankName || "Bank Transfer") : bk.label) : "",
    bankAccountTitle: bk ? bk.title : "",
    bankAccountNumber: bk ? bk.number : ""
  };
}

export function validateQuickCreateFields(fields = {}) {
  const nameOk = String(fields.name || "").trim().length >= 2;
  const cityOk = String(fields.city || "").trim().length >= 2;
  const waOk = isValidPkWhatsapp(fields.whatsapp);
  return { nameOk, cityOk, waOk, allOk: nameOk && cityOk && waOk };
}

export const SHOP_LOCKED_ERROR = "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.";

export function isShopApproved(shop) {
  return String(shop?.status || "").trim().toUpperCase() === "APPROVED";
}

