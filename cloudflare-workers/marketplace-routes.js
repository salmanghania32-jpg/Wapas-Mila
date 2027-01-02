import {
  FirestoreFieldValue,
  FirestoreTimestamp
} from "./firebase-rest.js";
import {
  currentMonthKey,
  sanitizeFirstName,
  sanitizeCity,
  escapeCnicAndPhone,
  normalizeHeroRecord
} from "../public/hero-wall-logic.js";
import {
  shouldHoldPayoutOnWalletChange,
  evaluateReferralFraud
} from "../public/partner-security-logic.js";
import { normalizeDeliveryLocation } from "../public/order-location-logic.js";
import {
  PRO_PLANS,
  normalizeBillingCycle,
  getEffectivePlanState,
  canAddNewProduct,
  computeProPlanExpiryMs,
  validateProPlanRequestInput
} from "../public/pro-plan-logic.js";
import {
  computeShopCommissionSummary,
  groupCommissionDuesByShop,
  validateSettlementInput
} from "../public/commission-settlement-logic.js";
import {
  MANUAL_PAYOUT_ACCOUNT,
  ledgerWalletDocId,
  emptyShopWallet,
  emptyUserWallet,
  computeSpendableShopBalance,
  isShopWalletResellerActive,
  validateOnboardingClaimInput,
  validateWalletTopupInput,
  validateResellerCodOrderInput,
  validatePayoutRequestInput,
  applyClaimApproval,
  applyTopupApproval,
  applyResellerOptInToggle,
  applyResellerOrderReserve,
  applyResellerOrderCancel,
  applyResellerOrderHold,
  applyResellerOrderSettle,
  applyPayoutMarkPaid
} from "../public/manual-payout-ledger-logic.js";
import {
  normalizePeriod,
  getMonthKey,
  getPreviousMonthKey,
  rankShops,
  rankResellers,
  rankPartners,
  buildWeeklyOrderBars,
  sortReviewsForAdmin,
  buildAdminAlerts,
  buildMonthlyChampionsPayload,
  computeRatingStats,
  isInPeriod
} from "../public/admin-report-logic.js";

const SHOPS_COLLECTION = "shops";
const SHOP_PRO_REQUESTS_COLLECTION = "shop_pro_requests";
const SHOP_PRODUCTS_COLLECTION = "shop_products";
const SHOP_MEDIA_COLLECTION = "shop_media";
const SHOP_ORDERS_COLLECTION = "shop_orders";
const SHOP_REVIEWS_COLLECTION = "shop_reviews";
const PARTNERS_COLLECTION = "partners";
const RESELLERS_COLLECTION = "resellers";
const RESELLER_LINKS_COLLECTION = "reseller_links";
const RESELLER_WITHDRAWALS_COLLECTION = "reseller_withdrawals";
const COMMISSIONS_COLLECTION = "referral_commissions";
const DEALS_COLLECTION = "featured_deals";
const PAYMENTS_COLLECTION = "payment_requests";
const PAYMENT_SHOTS_COLLECTION = "payment_screenshots";
const EARN_HIGHLIGHTS_COLLECTION = "earn_highlights";

const STANDARD_DELIVERY_FEE = 150;
const FREE_DELIVERY_THRESHOLD = 3000;
const MIN_WITHDRAWAL_PKR = 500;

const EARN_PLANS = Object.freeze([
  {
    id: "URGENT_24H",
    name: "Urgent Boost Post (24 Hours)",
    price: 150,
    durationHours: 24,
    kind: "URGENT",
    badge: "Most Popular",
    summary: "Pin your Lost, Found or Stolen post at the top of the public feed for 24 hours so nearby people see it first."
  },
  {
    id: "URGENT_72H",
    name: "Urgent Boost Post (72 Hours)",
    price: 300,
    durationHours: 72,
    kind: "URGENT",
    badge: "Best Reach",
    summary: "Keep your urgent post highlighted for 3 full days with priority city visibility."
  },
  {
    id: "SHOP_SPONSOR",
    name: "Local Shop Sponsor / Safe Handover Point",
    price: 2000,
    durationHours: 24 * 30,
    kind: "SPONSOR",
    badge: "Monthly",
    summary: "Feature your shop, mobile center, pharmacy or cafe as an Official Wapas Mila Safe Handover Point in your city."
  },
  {
    id: "QR_TAG",
    name: "QR Safety Tag Sticker (Pre-Order)",
    price: 150,
    durationHours: 0,
    kind: "QR_TAG",
    badge: "Pre-Order",
    summary: "Order a waterproof QR sticker for bikes, wallets, keys or bags so honest finders can contact you safely."
  }
]);
const EARN_PLAN_MAP = new Map(EARN_PLANS.map(p => [p.id, p]));

const PAYMENT_AI_TOOL_PATTERNS = [
  { regex: /\bmidjourney\b/i, kind: "AI_GENERATED", label: "Midjourney" },
  { regex: /\bdall[\s·-]*e\b/i, kind: "AI_GENERATED", label: "DALL-E" },
  { regex: /\bstable[\s_-]*diffusion\b/i, kind: "AI_GENERATED", label: "Stable Diffusion" },
  { regex: /\bcomfyui\b/i, kind: "AI_GENERATED", label: "ComfyUI" },
  { regex: /\bautomatic1111\b/i, kind: "AI_GENERATED", label: "Automatic1111" },
  { regex: /\badobe[\s_-]*firefly\b/i, kind: "AI_GENERATED", label: "Adobe Firefly" },
  { regex: /\bimagen\b/i, kind: "AI_GENERATED", label: "Imagen" },
  { regex: /\bsynthid\b/i, kind: "AI_GENERATED", label: "SynthID" },
  { regex: /\bleonardo\.?ai\b/i, kind: "AI_GENERATED", label: "Leonardo AI" },
  { regex: /\bideogram\b/i, kind: "AI_GENERATED", label: "Ideogram" },
  { regex: /\bai[\s_-]*generated\b/i, kind: "AI_GENERATED", label: "AI-generated marker" },
  { regex: /\baigc\b/i, kind: "AI_GENERATED", label: "AIGC marker" },
  { regex: /\bgemini\b.{0,40}\b(generat|imagen|synth|google ai)\b/i, kind: "AI_GENERATED", label: "Gemini generated image marker" },
  { regex: /\bc2pa\b.{0,80}\b(trainedalgorithmicmedia|ai|generat)\b/i, kind: "AI_GENERATED", label: "C2PA AI provenance marker" },
  { regex: /\badobe[\s_-]*photoshop\b/i, kind: "EDITED", label: "Adobe Photoshop" },
  { regex: /\bphotopea\b/i, kind: "EDITED", label: "Photopea" },
  { regex: /\bcanva\b/i, kind: "EDITED", label: "Canva" },
  { regex: /\bgimp\b/i, kind: "EDITED", label: "GIMP" },
  { regex: /\bpicsart\b/i, kind: "EDITED", label: "PicsArt" },
  { regex: /\bpixelmator\b/i, kind: "EDITED", label: "Pixelmator" },
  { regex: /\bsnapseed\b/i, kind: "EDITED", label: "Snapseed" },
  { regex: /\bcoreldraw\b/i, kind: "EDITED", label: "CorelDRAW" },
  { regex: /\bfigma\b/i, kind: "EDITED", label: "Figma" },
  { regex: /\bfake[\s_-]*receipt\b/i, kind: "EDITED", label: "Fake receipt editor marker" }
];

function normalizePaymentTid(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40);
}

function bytesToAscii(bytes, start, end) {
  let out = "";
  const stop = Math.min(end, bytes.length);
  for (let i = Math.max(0, start); i < stop; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function bytesToPrintable(bytes, start, end) {
  let out = "";
  const stop = Math.min(end, bytes.length);
  let lastSpace = true;
  for (let i = Math.max(0, start); i < stop; i++) {
    const c = bytes[i];
    if (c >= 0x20 && c <= 0x7e) {
      out += String.fromCharCode(c);
      lastSpace = false;
    } else if (!lastSpace) {
      out += " ";
      lastSpace = true;
    }
  }
  return out.trim();
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

function extractImageMetadataStringsWeb(bytes, mimeType) {
  const chunks = [];
  const pushSlice = (start, end) => {
    if (end <= start) return;
    const printable = bytesToPrintable(bytes, start, end);
    if (printable.length >= 4) chunks.push(printable);
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (mimeType === "image/png") {
    let offset = 8;
    while (offset + 8 <= bytes.length && chunks.length < 80) {
      const length = view.getUint32(offset, false);
      const type = bytesToAscii(bytes, offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd > bytes.length) break;
      if (type === "tEXt" || type === "iTXt" || type === "eXIf") {
        pushSlice(dataStart, Math.min(dataEnd, dataStart + 32768));
      }
      if (type === "IEND") break;
      offset = dataEnd + 4;
    }
  } else if (mimeType === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= bytes.length && chunks.length < 80) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segLen = view.getUint16(offset + 2, false);
      if (segLen < 2 || offset + 2 + segLen > bytes.length) break;
      if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
        pushSlice(offset + 4, Math.min(offset + 2 + segLen, offset + 4 + 32768));
      }
      offset += 2 + segLen;
    }
  } else if (mimeType === "image/webp") {
    let offset = 12;
    while (offset + 8 <= bytes.length && chunks.length < 80) {
      const fourcc = bytesToAscii(bytes, offset, offset + 4);
      const size = view.getUint32(offset + 4, true);
      const dataStart = offset + 8;
      const dataEnd = dataStart + size;
      if (dataEnd > bytes.length) break;
      if (fourcc === "EXIF" || fourcc === "XMP ") {
        pushSlice(dataStart, Math.min(dataEnd, dataStart + 32768));
      }
      offset = dataEnd + (size % 2);
    }
  }

  pushSlice(0, Math.min(16384, bytes.length));
  if (bytes.length > 24576) pushSlice(bytes.length - 8192, bytes.length);
  return chunks.join(" ").slice(0, 65536);
}

async function inspectPaymentScreenshotBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8 * 1024) {
    return { ok: false, blocked: true, verdict: "NOT_A_RECEIPT", reason: "Screenshot file is too small or corrupted. Please upload a clear payment receipt image (at least 8 KB)." };
  }
  if (bytes.length > 2.6 * 1024 * 1024) {
    return { ok: false, blocked: true, verdict: "INVALID_SIZE", reason: "Screenshot is too large (max 2.5 MB). Please upload the original screenshot directly." };
  }
  const format = detectImageFormatFromMagic(bytes);
  if (!format) {
    return { ok: false, blocked: true, verdict: "NOT_A_RECEIPT", reason: "Only real JPG, PNG, or WebP screenshots are allowed." };
  }
  const sha256 = await sha256Hex(bytes);
  const metadataText = extractImageMetadataStringsWeb(bytes, format.mimeType);
  for (const rule of PAYMENT_AI_TOOL_PATTERNS) {
    if (rule.regex.test(metadataText)) {
      return {
        ok: false,
        blocked: true,
        verdict: rule.kind,
        flagTool: rule.label,
        mimeType: format.mimeType,
        sha256,
        reason: rule.kind === "AI_GENERATED"
          ? `Blocked: This image appears to be AI-generated (${rule.label} signature detected). Only genuine SadaPay screenshots are accepted.`
          : `Blocked: This screenshot shows signs of editing software (${rule.label} detected). Please upload the original unedited screenshot from your wallet app.`
      };
    }
  }
  return {
    ok: true,
    blocked: false,
    mimeType: format.mimeType,
    ext: format.ext,
    sizeBytes: bytes.length,
    sha256
  };
}

function parsePaymentDataUrlWeb(dataUrl) {
  const str = String(dataUrl || "").trim();
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(str);
  if (!match) return null;
  const declaredMime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const b64 = match[2].replace(/\s+/g, "");
  if (!b64 || b64.length > 3.6 * 1024 * 1024) return null;
  try {
    const bytes = base64ToUint8Array(b64);
    if (!bytes.length) return null;
    return { declaredMime, base64: b64, bytes };
  } catch {
    return null;
  }
}

async function verifyScreenshotWithGeminiWeb(env, base64, mimeType, expected) {
  const apiKey = String(env?.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return {
      aiChecked: false,
      verdict: "BASIC_PASSED",
      confidence: 0,
      reasons: ["Automated AI visual scanner is awaiting GEMINI_API_KEY configuration. Basic file, metadata, and duplicate checks passed."],
      detectedRecipient: "",
      detectedNumber: "",
      detectedAmount: 0,
      detectedTid: ""
    };
  }

  const prompt = [
    "You are a strict payment receipt fraud and AI-image forensic verifier for Wapas Mila in Pakistan.",
    "Inspect this uploaded payment screenshot carefully.",
    `Expected recipient name: ${SADAPAY_DETAILS.accountName}`,
    `Expected recipient wallet/account: ${SADAPAY_DETAILS.method} ${SADAPAY_DETAILS.number} (last 4 digits ${SADAPAY_DETAILS.lastFour})`,
    `Expected minimum amount (PKR): ${expected.amount}`,
    `User-entered Transaction ID (TID): ${expected.tid}`,
    "Check for:",
    "1) Signs of AI-generated image (garbled text, weird fonts, distorted icons, glossy synthetic phone mockups, wrong currency symbols, inconsistent Urdu/English glyphs, fake status bar icons).",
    "2) Signs of photo editing or tampering (misaligned digits in amount/date/TID, mismatched font weights or background rectangles behind numbers, pasted text, cropped/blurry edited patches, Canva/Photoshop layout).",
    "3) Whether it is genuinely a Pakistani mobile banking/wallet payment confirmation screenshot (SadaPay, EasyPaisa, JazzCash, NayaPay, Raast, or Pakistani bank app).",
    "4) Whether the recipient name, number (if shown), amount, and Transaction ID match or conflict.",
    "Set verdict strictly to one of: AUTHENTIC, SUSPICIOUS, AI_GENERATED, EDITED, NOT_A_RECEIPT.",
    "Only use AUTHENTIC if it clearly looks like a genuine, unedited Pakistani payment receipt with no AI or tampering signs and no conflicting amount/recipient.",
    "Be conservative: if unsure or visually tampered, choose SUSPICIOUS or EDITED."
  ].join("\n");

  try {
    const geminiRes = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        "User-Agent": "aistudio-build"
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { inlineData: { mimeType, data: base64 } },
              { text: prompt }
            ]
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              verdict: {
                type: "STRING",
                enum: ["AUTHENTIC", "SUSPICIOUS", "AI_GENERATED", "EDITED", "NOT_A_RECEIPT"]
              },
              confidence: { type: "NUMBER" },
              reasons: {
                type: "ARRAY",
                items: { type: "STRING" }
              },
              detectedRecipient: { type: "STRING" },
              detectedNumber: { type: "STRING" },
              detectedAmount: { type: "NUMBER" },
              detectedTid: { type: "STRING" }
            },
            required: ["verdict", "confidence", "reasons"]
          }
        }
      })
    });
    if (!geminiRes.ok) throw new Error(`Gemini HTTP ${geminiRes.status}`);
    const payload = await geminiRes.json().catch(() => ({}));
    const raw = String(payload?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
    const parsed = JSON.parse(raw);
    const allowedVerdicts = new Set(["AUTHENTIC", "SUSPICIOUS", "AI_GENERATED", "EDITED", "NOT_A_RECEIPT"]);
    const verdict = allowedVerdicts.has(parsed?.verdict) ? parsed.verdict : "SUSPICIOUS";
    const confidence = Math.max(0, Math.min(1, Number(parsed?.confidence) || 0));
    const reasons = Array.isArray(parsed?.reasons)
      ? parsed.reasons.slice(0, 4).map(r => String(r || "").slice(0, 180)).filter(Boolean)
      : [];
    return {
      aiChecked: true,
      verdict,
      confidence,
      reasons,
      detectedRecipient: String(parsed?.detectedRecipient || "").slice(0, 100),
      detectedNumber: String(parsed?.detectedNumber || "").slice(0, 40),
      detectedAmount: Number.isFinite(Number(parsed?.detectedAmount)) ? Math.max(0, Math.round(Number(parsed.detectedAmount))) : 0,
      detectedTid: String(parsed?.detectedTid || "").slice(0, 64)
    };
  } catch {
    return {
      aiChecked: false,
      verdict: "BASIC_PASSED",
      confidence: 0,
      reasons: ["AI visual verifier could not respond right now; basic file, metadata, and duplicate checks passed. Admin will verify directly in SadaPay."],
      detectedRecipient: "",
      detectedNumber: "",
      detectedAmount: 0,
      detectedTid: ""
    };
  }
}

const SADAPAY_DETAILS = Object.freeze({
  method: "SadaPay",
  number: "03017088369",
  displayNumber: "0301 7088369",
  accountName: "Salman Ghani",
  lastFour: "8369"
});

const SHOP_CATEGORIES = new Set([
  "Mobile & Electronics", "Clothing & Fashion", "Grocery & General", "Food & Bakery",
  "Pharmacy & Health", "Bikes & Auto", "Books & Stationery", "Home & Hardware",
  "Beauty & Salon", "Agriculture & Livestock", "Services & Repair",
  "Mobile & Tech", "Clothes & Fashion", "Electronics & Repair", "Hardware & Tools",
  "Stationery & Books", "Bakery & Food", "Auto & Bike Parts", "Jewellery & Watches",
  "Home & Furniture", "Agriculture & Seeds", "Other"
]);

const PAYOUT_METHODS = new Set(["EASYPAISA", "JAZZCASH"]);
const ORDER_STATUSES = new Set(["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "RETURNED", "CANCELLED"]);
const RESELLER_LEVELS = [
  { number: 1, name: "Bronze", minOrders: 0, bonusPct: 0 },
  { number: 2, name: "Silver", minOrders: 5, bonusPct: 10 },
  { number: 3, name: "Gold", minOrders: 15, bonusPct: 15 },
  { number: 4, name: "Platinum", minOrders: 30, bonusPct: 25 }
];
function computeResellerLevel(deliveredOrders) {
  const count = Math.max(0, Math.floor(Number(deliveredOrders) || 0));
  let idx = 0;
  for (let i = 0; i < RESELLER_LEVELS.length; i++) {
    if (count >= RESELLER_LEVELS[i].minOrders) idx = i;
  }
  const current = RESELLER_LEVELS[idx];
  const next = RESELLER_LEVELS[idx + 1] || null;
  if (!next) {
    return { number: current.number, name: current.name, bonusPct: current.bonusPct, nextName: "", nextBonusPct: 0, progressPct: 100, ordersRemaining: 0, deliveredOrders: count, currentThreshold: current.minOrders, nextThreshold: current.minOrders };
  }
  const span = Math.max(1, next.minOrders - current.minOrders);
  return {
    number: current.number,
    name: current.name,
    bonusPct: current.bonusPct,
    nextName: next.name,
    nextBonusPct: next.bonusPct,
    progressPct: Math.min(100, Math.round((Math.max(0, count - current.minOrders) / span) * 100)),
    ordersRemaining: Math.max(0, next.minOrders - count),
    deliveredOrders: count,
    currentThreshold: current.minOrders,
    nextThreshold: next.minOrders
  };
}
function pktDayBounds(nowMs = Date.now()) {
  const PKT_OFFSET = 5 * 60 * 60 * 1000;
  const shifted = new Date(nowMs + PKT_OFFSET);
  const todayStart = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - PKT_OFFSET;
  return {
    todayStart,
    yesterdayStart: todayStart - 24 * 60 * 60 * 1000,
    monthStart: Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - PKT_OFFSET
  };
}
const PAYMENT_METHODS = new Set(["COD", "ONLINE_EASYPAISA", "ONLINE_JAZZCASH", "ONLINE_BANK"]);
const DEAL_PAYMENT_METHODS = new Set(["EASYPAISA", "JAZZCASH", "SADAPAY", "BANK"]);
const DEAL_MAX_ACTIVE = 6;
const DEAL_MIN_DISCOUNT_PCT = 10;

const DEAL_PLANS = Object.freeze([
  { id: "DEAL_24H", name: "Aaj Ki Deal (1 Din)", shortLabel: "1 Din (24h)", price: 200, durationHours: 24, badge: "1 Din Deal" },
  { id: "DEAL_7D", name: "Haftay Ki Deal (7 Din)", shortLabel: "7 Din", price: 500, durationHours: 168, badge: "7 Din Deal" }
]);
const DEAL_PLAN_MAP = new Map(DEAL_PLANS.map(p => [p.id, p]));

const MAX_MEDIA_BYTES = Math.floor(1.8 * 1024 * 1024);

function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function normalizePkWhatsapp(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(2);
  if (digits.startsWith("9203") && digits.length === 13) digits = `92${digits.slice(3)}`;
  if (/^923\d{9}$/.test(digits)) return digits;
  if (/^03\d{9}$/.test(digits)) return `92${digits.slice(1)}`;
  if (/^3\d{9}$/.test(digits)) return `92${digits}`;
  return "";
}

function normalizeReferralCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
}

function normalizeTid(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function cleanMoneySetting(raw, fallback, maxVal) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(maxVal, n);
}

function base64ToUint8Array(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function parseImageDataUrl(dataUrl) {
  const s = String(dataUrl || "").trim();
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(s);
  if (!match) return null;
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64) return null;
  try {
    const bytes = base64ToUint8Array(base64);
    if (!bytes.length) return null;
    return { mimeType: match[1].toLowerCase().replace("image/jpg", "image/jpeg"), base64, bytes };
  } catch {
    return null;
  }
}

function detectImageFormatFromMagic(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }
  return null;
}

const ALLOWED_SHOP_PAY_PROVIDERS = new Set(["EASYPAISA", "JAZZCASH", "SADAPAY", "NAYAPAY", "BANK"]);

function sanitizeShopPaymentAccounts(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (out.length >= 10) break;
    if (!raw || typeof raw !== "object") continue;
    const providerRaw = String(raw.provider || "").trim().toUpperCase();
    const provider = ALLOWED_SHOP_PAY_PROVIDERS.has(providerRaw) ? providerRaw : "EASYPAISA";
    const numRaw = String(raw.number || "").trim();
    const number = provider === "BANK"
      ? numRaw.replace(/[^\w\s-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60)
      : numRaw.replace(/[^\d+\s-]/g, "").replace(/\s+/g, "").slice(0, 30);
    if (!number || number.length < 8) continue;
    const key = `${provider}:${number.replace(/\s+/g, "").toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const labelMap = { EASYPAISA: "Easypaisa", JAZZCASH: "JazzCash", SADAPAY: "SadaPay", NAYAPAY: "NayaPay", BANK: "Bank" };
    out.push({
      id: String(raw.id || `pay_${provider.toLowerCase()}_${out.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48),
      provider,
      label: labelMap[provider] || "Easypaisa",
      number,
      title: String(raw.title || "").trim().slice(0, 80),
      bankName: provider === "BANK" ? String(raw.bankName || "").trim().slice(0, 80) : ""
    });
  }
  return out;
}

function extractShopCheckoutConfig(d = {}) {
  const paymentAccounts = sanitizeShopPaymentAccounts(d.paymentAccounts);
  const firstEp = paymentAccounts.find(a => a.provider === "EASYPAISA");
  const firstJc = paymentAccounts.find(a => a.provider === "JAZZCASH");
  const firstBk = paymentAccounts.find(a => a.provider === "BANK" || a.provider === "SADAPAY" || a.provider === "NAYAPAY");
  return {
    deliveryFee: cleanMoneySetting(d.deliveryFee, STANDARD_DELIVERY_FEE, 20000),
    freeDeliveryMin: cleanMoneySetting(d.freeDeliveryMin, FREE_DELIVERY_THRESHOLD, 1000000),
    easypaisaNumber: String(d.easypaisaNumber || firstEp?.number || "").trim().slice(0, 30),
    easypaisaTitle: String(d.easypaisaTitle || firstEp?.title || "").trim().slice(0, 80),
    jazzcashNumber: String(d.jazzcashNumber || firstJc?.number || "").trim().slice(0, 30),
    jazzcashTitle: String(d.jazzcashTitle || firstJc?.title || "").trim().slice(0, 80),
    bankName: String(d.bankName || (firstBk ? (firstBk.provider === "BANK" ? (firstBk.bankName || "Bank Transfer") : firstBk.label) : "")).trim().slice(0, 80),
    bankAccountTitle: String(d.bankAccountTitle || firstBk?.title || "").trim().slice(0, 80),
    bankAccountNumber: String(d.bankAccountNumber || firstBk?.number || "").trim().slice(0, 60),
    paymentAccounts
  };
}

function attachShopToProduct(pd, sd) {
  const cfg = extractShopCheckoutConfig(sd);
  return {
    ...pd,
    shopName: sd.name,
    shopCity: sd.city,
    shopWhatsapp: sd.whatsapp,
    shopVerified: true,
    shopDeliveryFee: cfg.deliveryFee,
    shopFreeDeliveryMin: cfg.freeDeliveryMin,
    shopEasypaisaNumber: cfg.easypaisaNumber,
    shopEasypaisaTitle: cfg.easypaisaTitle,
    shopJazzcashNumber: cfg.jazzcashNumber,
    shopJazzcashTitle: cfg.jazzcashTitle,
    shopBankName: cfg.bankName,
    shopBankAccountTitle: cfg.bankAccountTitle,
    shopBankAccountNumber: cfg.bankAccountNumber,
    shopLocation: normalizeDeliveryLocation(sd.shopLocation)
  };
}

function docToData(doc) {
  return doc ? (doc.fields || {}) : null;
}

function safeTimestampMs(value, toMillis) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return toMillis(value) || 0;
}

export function registerMarketplaceRoutes(helpers) {
  const {
    register,
    json,
    apiError,
    text,
    toMillis,
    readDocument,
    writeLog,
    fieldFilter,
    uidFromDocument,
    POST_ID,
    rateLimit,
    cleanError,
    getOwner
  } = helpers;

  const tsMs = value => safeTimestampMs(value, toMillis);

  async function isOwnerOrAdmin(authUser, db, env) {
    if (!authUser?.uid) return false;
    try {
      const owner = await getOwner(db, env);
      return Boolean(owner && owner.uid === authUser.uid && authUser.emailVerified === true);
    } catch {
      return false;
    }
  }

  function serializeShop(id, d = {}, includePrivate = false) {
    const cfg = extractShopCheckoutConfig(d);
    return {
      id,
      ownerUid: includePrivate ? (d.ownerUid || "") : "",
      ownerName: d.ownerName || "",
      name: d.name || "",
      category: d.category || "Other",
      customCategory: String(d.customCategory || "").slice(0, 60),
      city: d.city || "",
      area: d.area || "",
      shopLocation: normalizeDeliveryLocation(d.shopLocation),
      whatsapp: d.whatsapp || "",
      timing: d.timing || "",
      description: d.description || "",
      coverMediaId: d.coverMediaId || "",
      coverUrl: d.coverMediaId ? `/api/public/media/${d.coverMediaId}` : "",
      logoMediaId: d.logoMediaId || "",
      logoUrl: d.logoMediaId ? `/api/public/media/${d.logoMediaId}` : "",
      isHandoverPoint: Boolean(d.isHandoverPoint),
      isOpen: d.isOpen !== false,
      ...(() => {
        const plan = getEffectivePlanState(d);
        return {
          planTier: plan.planTier,
          rawPlanTier: plan.rawPlanTier,
          planBillingCycle: plan.billingCycle,
          planExpiresAt: plan.planExpiresAtMs || 0,
          planDaysLeft: plan.daysLeft,
          planExpired: plan.isExpired,
          maxProducts: plan.maxProducts
        };
      })(),
      featured: Boolean(d.featured),
      verified: d.status === "APPROVED",
      status: d.status || "PENDING_ADMIN",
      productCount: Number(d.productCount) || 0,
      ratingAvg: Math.max(0, Math.min(5, Math.round((Number(d.ratingAvg) || 0) * 10) / 10)),
      ratingCount: Math.max(0, Math.round(Number(d.ratingCount) || 0)),
      deliveryFee: cfg.deliveryFee,
      freeDeliveryMin: cfg.freeDeliveryMin,
      easypaisaNumber: cfg.easypaisaNumber,
      easypaisaTitle: cfg.easypaisaTitle,
      jazzcashNumber: cfg.jazzcashNumber,
      jazzcashTitle: cfg.jazzcashTitle,
      bankName: cfg.bankName,
      bankAccountTitle: cfg.bankAccountTitle,
      bankAccountNumber: cfg.bankAccountNumber,
      paymentAccounts: cfg.paymentAccounts,
      referralCodeUsed: includePrivate ? (d.referralCodeUsed || "") : "",
      adminNote: includePrivate ? (d.adminNote || "") : "",
      createdAt: tsMs(d.createdAt),
      updatedAt: tsMs(d.updatedAt)
    };
  }

  const ALLOWED_PRODUCT_SPEC_KEYS = new Set([
    "brand", "ram", "storage", "color", "size", "fabric", "material",
    "condition", "ptaStatus", "warranty", "battery", "gender", "pieces",
    "weight", "flavour", "skinType"
  ]);
  const PRODUCT_SPEC_LABELS = {
    ram: "RAM", storage: "Storage", color: "Color", size: "Size",
    weight: "Wazan", flavour: "Variety", brand: "Brand", fabric: "Fabric",
    material: "Material", ptaStatus: "PTA", condition: "Condition",
    gender: "Type", pieces: "Pieces", warranty: "Warranty",
    battery: "Battery/Camera", skinType: "Type"
  };
  function sanitizeProductSpecs(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k || "").trim();
      if (!ALLOWED_PRODUCT_SPEC_KEYS.has(key)) continue;
      const val = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
      if (!val) continue;
      out[key] = val;
    }
    return out;
  }
  function sanitizeSelectedOptions(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k || "").trim();
      if (!ALLOWED_PRODUCT_SPEC_KEYS.has(key)) continue;
      const val = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      if (!val) continue;
      out[key] = val;
    }
    return out;
  }
  function buildVariantSummary(selectedOptions) {
    const parts = [];
    for (const [k, v] of Object.entries(selectedOptions || {})) {
      if (!v) continue;
      parts.push(`${PRODUCT_SPEC_LABELS[k] || k}: ${v}`);
    }
    return parts.join(" • ").slice(0, 220);
  }

  function serializeProduct(id, d = {}) {
    const mainUrl = d.imageMediaId ? `/api/public/media/${d.imageMediaId}` : "";
    const extraIds = Array.isArray(d.extraImageMediaIds)
      ? d.extraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean).slice(0, 2)
      : [];
    const extraImages = extraIds.map(mediaId => ({ mediaId, url: `/api/public/media/${mediaId}` }));
    const images = [mainUrl, ...extraImages.map(x => x.url)].filter(Boolean).slice(0, 3);
    return {
      id,
      shopId: d.shopId || "",
      shopName: d.shopName || "",
      shopCity: d.shopCity || "",
      shopLocation: normalizeDeliveryLocation(d.shopLocation),
      shopWhatsapp: d.shopWhatsapp || "",
      shopVerified: Boolean(d.shopVerified),
      shopDeliveryFee: cleanMoneySetting(d.shopDeliveryFee, STANDARD_DELIVERY_FEE, 20000),
      shopFreeDeliveryMin: cleanMoneySetting(d.shopFreeDeliveryMin, FREE_DELIVERY_THRESHOLD, 1000000),
      shopEasypaisaNumber: String(d.shopEasypaisaNumber || ""),
      shopEasypaisaTitle: String(d.shopEasypaisaTitle || ""),
      shopJazzcashNumber: String(d.shopJazzcashNumber || ""),
      shopJazzcashTitle: String(d.shopJazzcashTitle || ""),
      shopBankName: String(d.shopBankName || ""),
      shopBankAccountTitle: String(d.shopBankAccountTitle || ""),
      shopBankAccountNumber: String(d.shopBankAccountNumber || ""),
      title: d.title || "",
      price: Number(d.price) || 0,
      originalPrice: Number(d.originalPrice) || 0,
      category: d.category || "Other",
      stockStatus: d.stockStatus === "OUT_OF_STOCK" ? "OUT_OF_STOCK" : "IN_STOCK",
      stockCount: Math.max(0, Math.floor(Number(d.stockCount) || 0)),
      description: d.description || "",
      specs: sanitizeProductSpecs(d.specs),
      imageMediaId: d.imageMediaId || "",
      imageUrl: mainUrl,
      extraImageMediaIds: extraIds,
      extraImages,
      images,
      originalImageMediaId: d.originalImageMediaId || "",
      originalImageUrl: d.originalImageMediaId ? `/api/public/media/${d.originalImageMediaId}` : "",
      resellerBonus: Number(d.resellerBonus) || 0,
      createdAt: tsMs(d.createdAt),
      updatedAt: tsMs(d.updatedAt)
    };
  }

  function serializeOrder(id, data = {}) {
    return {
      id,
      orderCode: String(data.orderCode || ""),
      status: String(data.status || "PENDING"),
      paymentMethod: String(data.paymentMethod || "COD"),
      paymentStatus: String(data.paymentStatus || "COD_DUE"),
      paymentRef: String(data.paymentRef || ""),
      quantity: Number(data.quantity) || 1,
      unitPrice: Number(data.unitPrice) || 0,
      subtotal: Number(data.subtotal) || 0,
      deliveryFee: Number(data.deliveryFee) || 0,
      totalAmount: Number(data.totalAmount) || 0,
      productId: String(data.productId || ""),
      productTitle: String(data.productTitle || ""),
      productImageUrl: data.productImageUrl || "",
      shopId: String(data.shopId || ""),
      shopName: String(data.shopName || ""),
      shopCity: String(data.shopCity || ""),
      shopWhatsapp: String(data.shopWhatsapp || ""),
      buyerUid: String(data.buyerUid || ""),
      buyerName: String(data.buyerName || ""),
      buyerPhone: String(data.buyerPhone || ""),
      city: String(data.city || ""),
      area: String(data.area || ""),
      address: String(data.address || ""),
      landmark: String(data.landmark || ""),
      orderNote: String(data.orderNote || ""),
      selectedOptions: sanitizeSelectedOptions(data.selectedOptions),
      variantSummary: String(data.variantSummary || ""),
      deliveryLocation: normalizeDeliveryLocation(data.deliveryLocation),
      referralCode: String(data.referralCode || ""),
      createdAt: tsMs(data.createdAt),
      updatedAt: tsMs(data.updatedAt)
    };
  }

  function isDealCurrentlyActive(deal, nowMs = Date.now()) {
    if (!deal || deal.status !== "APPROVED") return false;
    const start = tsMs(deal.startsAt);
    const end = tsMs(deal.expiresAt);
    return start <= nowMs && end > nowMs;
  }

  function serializeDeal(id, data = {}, includePrivate = false, nowMs = Date.now()) {
    const startsAt = tsMs(data.startsAt);
    const expiresAt = tsMs(data.expiresAt);
    const orig = Math.max(0, Math.round(Number(data.originalPrice) || 0));
    const sale = Math.max(0, Math.round(Number(data.dealPrice) || 0));
    const discountPct = orig > sale && orig > 0 ? Math.round(((orig - sale) / orig) * 100) : 0;
    const active = isDealCurrentlyActive(data, nowMs);
    const base = {
      id,
      planId: String(data.planId || "DEAL_24H"),
      planName: String(data.planName || "Aaj Ki Deal (1 Din)"),
      durationHours: Number(data.durationHours) || 24,
      feeAmount: Number(data.feeAmount) || 200,
      headline: String(data.headline || "").slice(0, 90),
      productId: String(data.productId || ""),
      productTitle: String(data.productTitle || ""),
      category: String(data.category || "Other"),
      imageUrl: data.productImageMediaId ? `/api/public/media/${encodeURIComponent(data.productImageMediaId)}` : "",
      originalPrice: orig,
      dealPrice: sale,
      discountPct,
      shopId: String(data.shopId || ""),
      shopName: String(data.shopName || ""),
      shopCity: String(data.shopCity || ""),
      shopWhatsapp: String(data.shopWhatsapp || ""),
      shopVerified: data.shopVerified === true,
      isHandoverPoint: data.isHandoverPoint === true,
      deliveryFee: cleanMoneySetting(data.deliveryFee, STANDARD_DELIVERY_FEE, 20000),
      freeDeliveryMin: cleanMoneySetting(data.freeDeliveryMin, FREE_DELIVERY_THRESHOLD, 1000000),
      shopEasypaisaNumber: String(data.shopEasypaisaNumber || ""),
      shopEasypaisaTitle: String(data.shopEasypaisaTitle || ""),
      shopJazzcashNumber: String(data.shopJazzcashNumber || ""),
      shopJazzcashTitle: String(data.shopJazzcashTitle || ""),
      shopBankName: String(data.shopBankName || ""),
      shopBankAccountTitle: String(data.shopBankAccountTitle || ""),
      shopBankAccountNumber: String(data.shopBankAccountNumber || ""),
      status: String(data.status || "PENDING_ADMIN"),
      active,
      startsAt,
      expiresAt,
      remainingMs: active ? Math.max(0, expiresAt - nowMs) : 0,
      createdAt: tsMs(data.createdAt)
    };
    if (includePrivate) {
      return {
        ...base,
        ownerUid: String(data.ownerUid || ""),
        ownerName: String(data.ownerName || ""),
        ownerEmail: String(data.ownerEmail || ""),
        paymentMethod: String(data.paymentMethod || "SADAPAY"),
        paymentRef: String(data.paymentRef || ""),
        hasProof: Boolean(data.hasProof),
        adminNote: String(data.adminNote || ""),
        fraudFlags: Array.isArray(data.fraudFlags) ? data.fraudFlags : []
      };
    }
    return base;
  }

  async function saveShopMediaImage(db, ownerUid, dataUrl) {
    const parsed = parseImageDataUrl(dataUrl);
    if (!parsed) return { error: "Only JPG, PNG, or WebP images are allowed." };
    if (parsed.bytes.length > MAX_MEDIA_BYTES) {
      return { error: "Image is too large (max 1.8 MB). Please use a smaller photo." };
    }
    const format = detectImageFormatFromMagic(parsed.bytes);
    if (!format) return { error: "Invalid image file content. Please upload a real JPG, PNG, or WebP image." };
    const mediaId = `med_${randomHex(10)}`;
    await db.setDocument(`${SHOP_MEDIA_COLLECTION}/${mediaId}`, {
      ownerUid,
      mimeType: format.mimeType,
      base64: parsed.base64,
      sizeBytes: parsed.bytes.length,
      createdAt: FirestoreFieldValue.serverTimestamp()
    });
    return { mediaId, url: `/api/public/media/${mediaId}` };
  }

  async function generateUniqueReferralCode(db, nameSeed = "") {
    const cleanSeed = String(nameSeed || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4) || "WM";
    for (let i = 0; i < 6; i++) {
      const candidate = `WM-${cleanSeed}${randomHex(2).toUpperCase()}`;
      const rows = await db.queryCollection(RESELLERS_COLLECTION, {
        filters: [fieldFilter("code", candidate)],
        limit: 1
      });
      if (!rows.length) return candidate;
    }
    return `WM-${randomHex(3).toUpperCase()}`;
  }

  async function generateUniquePartnerCode(db, nameSeed = "") {
    const cleanSeed = String(nameSeed || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "PT";
    for (let i = 0; i < 6; i++) {
      const candidate = `WM-P${cleanSeed}${randomHex(2).toUpperCase()}`;
      const rows = await db.queryCollection(PARTNERS_COLLECTION, {
        filters: [fieldFilter("partnerCode", candidate)],
        limit: 1
      });
      if (!rows.length) return candidate;
    }
    return `WM-P${randomHex(3).toUpperCase()}`;
  }

  async function createShopReferralCommission(db, { shopId, shopData, kind, amount, description }) {
    const code = normalizeReferralCode(shopData.referralCodeUsed);
    if (!code) return;
    const rows = await db.queryCollection(RESELLERS_COLLECTION, {
      filters: [fieldFilter("code", code)],
      limit: 1
    });
    if (!rows.length) return;
    const reseller = docToData(rows[0]);
    if (!reseller?.uid || reseller.uid === shopData.ownerUid) return;
    const commId = `com_${shopId}_${kind}`;
    const existing = await db.getDocument(`${COMMISSIONS_COLLECTION}/${commId}`);
    if (existing) return;
    await db.setDocument(`${COMMISSIONS_COLLECTION}/${commId}`, {
      resellerUid: reseller.uid,
      resellerName: reseller.displayName || "",
      resellerCode: code,
      payoutNumber: reseller.payoutNumber || "",
      shopId,
      shopName: shopData.name || "",
      kind,
      amount: Number(amount) || 0,
      description: String(description || "").slice(0, 200),
      status: "APPROVED",
      createdAt: FirestoreFieldValue.serverTimestamp()
    });
  }

  async function computeResellerWallet(db, uid, clickCount = 0) {
    const [commRows, wRows, linkRows] = await Promise.all([
      db.queryCollection(COMMISSIONS_COLLECTION, { filters: [fieldFilter("resellerUid", uid)], limit: 300 }),
      db.queryCollection(RESELLER_WITHDRAWALS_COLLECTION, { filters: [fieldFilter("resellerUid", uid)], limit: 150 }),
      db.queryCollection(RESELLER_LINKS_COLLECTION, { filters: [fieldFilter("resellerUid", uid)], limit: 200 })
    ]);
    const commissions = commRows
      .map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt), approvedAt: tsMs(d.fields?.approvedAt) }))
      .sort((a, b) => b.createdAt - a.createdAt);
    const withdrawals = wRows
      .map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt), paidAt: tsMs(d.fields?.paidAt) }))
      .sort((a, b) => b.createdAt - a.createdAt);
    const links = linkRows
      .map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt), updatedAt: tsMs(d.fields?.updatedAt) }))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const isDeducted = c => c.status === "CANCELLED" || c.status === "RETURNED";
    const pendingCommission = commissions
      .filter(c => c.status === "PENDING")
      .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const approvedEarned = commissions
      .filter(c => c.status === "APPROVED" || c.status === "PAID")
      .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const legacyPaid = commissions
      .filter(c => c.status === "PAID")
      .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const withdrawnPaid = withdrawals
      .filter(w => w.status === "PAID")
      .reduce((s, w) => s + Math.max(0, Number(w.amount) || 0), 0);
    const reservedWithdrawals = withdrawals
      .filter(w => w.status === "PENDING_ADMIN")
      .reduce((s, w) => s + Math.max(0, Number(w.amount) || 0), 0);

    const availableBalance = Math.max(0, approvedEarned - legacyPaid - withdrawnPaid - reservedWithdrawals);
    const totalWithdrawn = legacyPaid + withdrawnPaid;
    const totalOrdersGenerated = commissions.filter(c => c.kind === "ORDER_REFERRAL" && !isDeducted(c)).length;
    const returnedOrders = commissions.filter(c => c.kind === "ORDER_REFERRAL" && isDeducted(c)).length;
    const deliveredOrders = commissions.filter(c => c.kind === "ORDER_REFERRAL" && (c.status === "APPROVED" || c.status === "PAID")).length;
    const { todayStart, yesterdayStart, monthStart } = pktDayBounds();
    const activeComms = commissions.filter(c => !isDeducted(c));
    const commTime = c => Number(c.approvedAt || c.createdAt || 0);
    const todayEarnings = activeComms.filter(c => commTime(c) >= todayStart).reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const yesterdayEarnings = activeComms.filter(c => commTime(c) >= yesterdayStart && commTime(c) < todayStart).reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const monthEarnings = activeComms.filter(c => commTime(c) >= monthStart).reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const todayVsYesterdayPct = yesterdayEarnings > 0
      ? Math.round(((todayEarnings - yesterdayEarnings) / yesterdayEarnings) * 100)
      : (todayEarnings > 0 ? 100 : 0);

    return {
      commissions,
      withdrawals,
      links,
      level: computeResellerLevel(deliveredOrders),
      wallet: {
        minWithdraw: MIN_WITHDRAWAL_PKR,
        totalEarned: approvedEarned,
        paidEarnings: approvedEarned,
        pendingCommission,
        availableBalance,
        reservedWithdrawals,
        totalWithdrawn,
        todayEarnings,
        yesterdayEarnings,
        todayVsYesterdayPct,
        monthEarnings,
        clicks: Math.max(0, Math.floor(Number(clickCount) || 0)),
        totalProductsShared: links.length,
        totalOrdersGenerated,
        deliveredOrders,
        returnedOrders
      }
    };
  }

  // ---------- Partner Earnings, Levels & Withdrawals ----------
  const PARTNER_COMMISSIONS_COLLECTION = "partner_commissions";
  const PARTNER_WITHDRAWALS_COLLECTION = "partner_withdrawals";
  const PARTNER_SHOP_MONTHLY_BONUS = 200;
  const PARTNER_DEAL_BONUS = 150;
  const PARTNER_TEAM_COMMISSION_PCT = 10;
  const PARTNER_MONTH_MS = 30 * 24 * 60 * 60 * 1000;
  const PARTNER_EXPIRY_WARN_MS = 3 * 24 * 60 * 60 * 1000;

  const PARTNER_LEVELS = [
    { number: 1, name: "Bronze Partner", shortName: "Bronze", minShops: 0 },
    { number: 2, name: "Silver Partner", shortName: "Silver", minShops: 3 },
    { number: 3, name: "Gold Partner", shortName: "Gold", minShops: 8 },
    { number: 4, name: "Diamond Partner", shortName: "Diamond", minShops: 15 }
  ];

  function computePartnerLevel(shopCount) {
    const count = Math.max(0, Math.floor(Number(shopCount) || 0));
    let idx = 0;
    for (let i = 0; i < PARTNER_LEVELS.length; i++) {
      if (count >= PARTNER_LEVELS[i].minShops) idx = i;
    }
    const current = PARTNER_LEVELS[idx];
    const next = PARTNER_LEVELS[idx + 1] || null;
    if (!next) {
      return {
        number: current.number, name: current.name, shortName: current.shortName,
        nextName: "", progressPct: 100, shopsRemaining: 0, totalShops: count,
        currentThreshold: current.minShops, nextThreshold: current.minShops
      };
    }
    const span = Math.max(1, next.minShops - current.minShops);
    const doneInTier = Math.max(0, count - current.minShops);
    return {
      number: current.number, name: current.name, shortName: current.shortName,
      nextName: next.shortName,
      progressPct: Math.min(100, Math.round((doneInTier / span) * 100)),
      shopsRemaining: Math.max(0, next.minShops - count),
      totalShops: count,
      currentThreshold: current.minShops, nextThreshold: next.minShops
    };
  }

  async function findApprovedPartnerByCode(db, rawCode) {
    const code = normalizeReferralCode(rawCode);
    if (!code) return null;
    const rows = await db.queryCollection(PARTNERS_COLLECTION, {
      filters: [fieldFilter("partnerCode", code)],
      limit: 1
    });
    if (!rows.length) return null;
    const id = uidFromDocument(rows[0]);
    const data = rows[0].fields || {};
    if (data.status !== "APPROVED" || !data.uid) return null;
    return { id, ...data };
  }

  async function creditPartnerCommission(db, { commId, partnerCode, excludeUid = "", kind, amount, status = "APPROVED", description = "", shopId = "", shopName = "", resellerUid = "", resellerName = "", orderId = "", orderCode = "" }) {
    const amt = Math.round(Number(amount) || 0);
    if (!commId || amt <= 0) return null;
    const partner = await findApprovedPartnerByCode(db, partnerCode);
    if (!partner || (excludeUid && partner.uid === excludeUid)) return null;
    const existing = await readDocument(db, `${PARTNER_COMMISSIONS_COLLECTION}/${commId}`);
    if (existing) return existing;
    const nowTs = FirestoreTimestamp.fromMillis(Date.now());
    const rec = {
      partnerUid: partner.uid,
      partnerId: partner.id,
      partnerCode: partner.partnerCode,
      kind, amount: amt, status,
      description: String(description || "").slice(0, 200),
      shopId: String(shopId || ""),
      shopName: String(shopName || "").slice(0, 100),
      resellerUid: String(resellerUid || ""),
      resellerName: String(resellerName || "").slice(0, 100),
      orderId: String(orderId || ""),
      orderCode: String(orderCode || ""),
      createdAt: nowTs,
      ...(status === "APPROVED" ? { approvedAt: nowTs } : {})
    };
    await db.setDocument(`${PARTNER_COMMISSIONS_COLLECTION}/${commId}`, rec);
    return rec;
  }

  async function computePartnerWallet(db, uid) {
    const [commRows, wRows] = await Promise.all([
      db.queryCollection(PARTNER_COMMISSIONS_COLLECTION, { filters: [fieldFilter("partnerUid", uid)], limit: 300 }),
      db.queryCollection(PARTNER_WITHDRAWALS_COLLECTION, { filters: [fieldFilter("partnerUid", uid)], limit: 150 })
    ]);
    const commissions = commRows
      .map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt), approvedAt: tsMs(d.fields?.approvedAt) }))
      .sort((a, b) => b.createdAt - a.createdAt);
    const withdrawals = wRows
      .map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt), paidAt: tsMs(d.fields?.paidAt) }))
      .sort((a, b) => b.createdAt - a.createdAt);

    const isDeducted = c => c.status === "CANCELLED" || c.status === "REJECTED" || c.status === "RETURNED";
    const pendingEarnings = commissions.filter(c => c.status === "PENDING").reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const approvedEarned = commissions.filter(c => c.status === "APPROVED" || c.status === "PAID").reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const withdrawnPaid = withdrawals.filter(w => w.status === "PAID").reduce((s, w) => s + Math.max(0, Number(w.amount) || 0), 0);
    const reservedWithdrawals = withdrawals.filter(w => w.status === "PENDING_ADMIN" || w.status === "APPROVED").reduce((s, w) => s + Math.max(0, Number(w.amount) || 0), 0);
    const availableBalance = Math.max(0, approvedEarned - withdrawnPaid - reservedWithdrawals);

    const { todayStart, monthStart } = pktDayBounds();
    const activeComms = commissions.filter(c => !isDeducted(c));
    const commTime = c => Number(c.approvedAt || c.createdAt || 0);
    const todayEarnings = activeComms.filter(c => commTime(c) >= todayStart).reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const monthEarnings = activeComms.filter(c => commTime(c) >= monthStart).reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const fromShops = activeComms.filter(c => c.kind === "SHOP_MONTHLY").reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const fromDeals = activeComms.filter(c => c.kind === "DEAL_BONUS").reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
    const fromTeam = activeComms.filter(c => c.kind === "TEAM_SHARE").reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);

    return {
      commissions, withdrawals,
      wallet: {
        minWithdraw: MIN_WITHDRAWAL_PKR,
        todayEarnings, monthEarnings, pendingEarnings,
        paidEarnings: approvedEarned, availableBalance, reservedWithdrawals,
        totalWithdrawn: withdrawnPaid, fromShops, fromDeals, fromTeam
      }
    };
  }

  const SHOP_SETTLEMENTS_COLLECTION = "shop_commission_settlements";

  function serializeSettlement(id, d = {}) {
    return {
      id,
      shopId: String(d.shopId || ""),
      shopName: String(d.shopName || ""),
      amount: Math.max(0, Math.round(Number(d.amount) || 0)),
      paymentMethod: String(d.paymentMethod || "SADAPAY"),
      tid: String(d.tid || ""),
      note: String(d.note || ""),
      status: String(d.status || "PENDING_ADMIN"),
      adminNote: String(d.adminNote || ""),
      createdAt: tsMs(d.createdAt),
      updatedAt: tsMs(d.updatedAt),
      reviewedAt: tsMs(d.reviewedAt)
    };
  }

  async function isDuplicateTid(db, tidNorm, excludeId = "") {
    if (!tidNorm || tidNorm.length < 5) return false;
    try {
      const [dealRows, payRows, setRows] = await Promise.all([
        db.queryCollection(DEALS_COLLECTION, { filters: [fieldFilter("tidNormalized", tidNorm)], limit: 5 }),
        db.queryCollection(PAYMENTS_COLLECTION, { limit: 200 }),
        db.queryCollection(SHOP_SETTLEMENTS_COLLECTION, { filters: [fieldFilter("tidNormalized", tidNorm)], limit: 5 }).catch(() => [])
      ]);
      if (dealRows.some(d => uidFromDocument(d) !== excludeId && d.fields?.status !== "REJECTED")) return true;
      if (payRows.some(d => normalizeTid(d.fields?.tid) === tidNorm && d.fields?.status !== "REJECTED")) return true;
      if (setRows.some(d => uidFromDocument(d) !== excludeId && d.fields?.status !== "REJECTED")) return true;
    } catch { /* fail soft only if query unavailable */ }
    return false;
  }

  async function addNotification(db, payload) {
    try {
      await db.addDocument("notifications", {
        ...payload,
        read: false,
        createdAt: FirestoreFieldValue.serverTimestamp()
      });
    } catch { /* non-fatal */ }
  }

  // ---------- Public Endpoints ----------

  register("GET", "/api/public/media/:mediaId", "public", async ({ params, db }) => {
    try {
      const mediaId = String(params.mediaId || "");
      if (!POST_ID.test(mediaId)) return new Response("Invalid media id", { status: 400 });
      const media = await readDocument(db, `${SHOP_MEDIA_COLLECTION}/${mediaId}`);
      if (!media) return new Response("Not found", { status: 404 });
      const mime = ["image/jpeg", "image/png", "image/webp"].includes(media.mimeType) ? media.mimeType : "image/jpeg";
      const bytes = base64ToUint8Array(String(media.base64 || ""));
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "public, max-age=86400"
        }
      });
    } catch (e) {
      cleanError(e, "Public media");
      return new Response("Unavailable", { status: 500 });
    }
  });

  // Privacy-safe automatic buyer location fallback using Cloudflare request.cf
  register("GET", "/api/public/geo", "public", async ({ request }) => {
    try {
      const cf = request?.cf || {};
      const loc = normalizeDeliveryLocation({
        lat: cf.latitude ?? request?.headers?.get?.("cf-iplatitude"),
        lng: cf.longitude ?? request?.headers?.get?.("cf-iplongitude")
      });
      const city = String(cf.city || request?.headers?.get?.("cf-ipcity") || "").trim().slice(0, 60);
      const region = String(cf.region || request?.headers?.get?.("cf-region") || "").trim().slice(0, 60);
      if (loc || city) {
        return json({
          ok: true,
          lat: loc ? loc.lat : null,
          lng: loc ? loc.lng : null,
          city,
          region,
          source: "auto"
        });
      }
      return json({ ok: false, source: "none" });
    } catch {
      return json({ ok: false, source: "none" });
    }
  });

  register("GET", "/api/public/shops", "public", async ({ url, db }) => {
    try {
      const city = String(url.searchParams.get("city") || "").trim().toLowerCase();
      const category = String(url.searchParams.get("category") || "").trim().toLowerCase();
      const search = String(url.searchParams.get("search") || "").trim().toLowerCase();
      const rows = await db.queryCollection(SHOPS_COLLECTION, { limit: 150 });
      const shops = rows
        .map(d => serializeShop(uidFromDocument(d), d.fields, false))
        .filter(s => s.status === "APPROVED")
        .filter(s => (!city || s.city.toLowerCase().includes(city)))
        .filter(s => (!category || s.category.toLowerCase() === category))
        .filter(s => (!search || `${s.name} ${s.category} ${s.city} ${s.area} ${s.description}`.toLowerCase().includes(search)))
        .sort((a, b) => {
          if (b.featured !== a.featured) return Number(b.featured) - Number(a.featured);
          if ((b.planTier === "PRO") !== (a.planTier === "PRO")) return Number(b.planTier === "PRO") - Number(a.planTier === "PRO");
          return b.createdAt - a.createdAt;
        });
      return json({ ok: true, shops, categories: [...SHOP_CATEGORIES] });
    } catch (e) {
      cleanError(e, "Public shops");
      return json({ ok: true, shops: [], categories: [...SHOP_CATEGORIES] });
    }
  });

  register("GET", "/api/public/shops/:shopId", "public", async ({ params, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      if (shopData.status !== "APPROVED") return apiError("Shop is not live yet.", 404);
      const prodRows = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 100
      });
      const products = prodRows
        .map(d => serializeProduct(uidFromDocument(d), attachShopToProduct(d.fields, shopData)))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, shop: serializeShop(shopId, shopData, false), products });
    } catch (e) {
      cleanError(e, "Public shop detail");
      return apiError("Could not load shop.");
    }
  });

  register("GET", "/api/public/products", "public", async ({ url, db }) => {
    try {
      const city = String(url.searchParams.get("city") || "").trim().toLowerCase();
      const search = String(url.searchParams.get("search") || "").trim().toLowerCase();
      const limitN = Math.min(60, Math.max(1, Number(url.searchParams.get("limit")) || 24));
      const [shopRows, prodRows] = await Promise.all([
        db.queryCollection(SHOPS_COLLECTION, { limit: 150 }),
        db.queryCollection(SHOP_PRODUCTS_COLLECTION, { limit: 200 })
      ]);
      const approvedShops = new Map();
      shopRows.forEach(d => {
        if (d.fields?.status === "APPROVED") approvedShops.set(uidFromDocument(d), d.fields);
      });
      const products = prodRows
        .map(d => {
          const pd = d.fields || {};
          const sd = approvedShops.get(pd.shopId);
          if (!sd) return null;
          return serializeProduct(uidFromDocument(d), attachShopToProduct(pd, sd));
        })
        .filter(Boolean)
        .filter(p => (!city || p.shopCity.toLowerCase().includes(city)))
        .filter(p => (!search || `${p.title} ${p.description} ${p.category} ${p.shopName} ${p.shopCity}`.toLowerCase().includes(search)))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limitN);
      return json({ ok: true, products });
    } catch (e) {
      cleanError(e, "Public products");
      return json({ ok: true, products: [] });
    }
  });

  register("GET", "/api/public/partners", "public", async ({ url, db }) => {
    try {
      const city = String(url.searchParams.get("city") || "").trim().toLowerCase();
      const rows = await db.queryCollection(PARTNERS_COLLECTION, { limit: 100 });
      const partners = rows
        .map(d => {
          const m = d.fields || {};
          return {
            id: uidFromDocument(d),
            role: m.role || "SAFE_HANDOVER",
            name: m.name || "",
            shopName: m.shopName || "",
            city: m.city || "",
            area: m.area || "",
            status: m.status || "PENDING_ADMIN",
            createdAt: tsMs(m.createdAt)
          };
        })
        .filter(p => p.status === "APPROVED")
        .filter(p => (!city || p.city.toLowerCase().includes(city)))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, partners });
    } catch (e) {
      cleanError(e, "Public partners");
      return json({ ok: true, partners: [] });
    }
  });

  register("GET", "/api/public/home-marketplace", "public", async ({ db }) => {
    try {
      const [shopRows, prodRows, partnerRows] = await Promise.all([
        db.queryCollection(SHOPS_COLLECTION, { limit: 100 }),
        db.queryCollection(SHOP_PRODUCTS_COLLECTION, { limit: 120 }),
        db.queryCollection(PARTNERS_COLLECTION, { limit: 100 })
      ]);
      const approvedMap = new Map();
      const shops = shopRows
        .map(d => {
          const sd = d.fields || {};
          const id = uidFromDocument(d);
          if (sd.status === "APPROVED") approvedMap.set(id, sd);
          return serializeShop(id, sd, false);
        })
        .filter(s => s.status === "APPROVED")
        .sort((a, b) => (Number(b.featured) - Number(a.featured)) || (b.createdAt - a.createdAt));

      const products = prodRows
        .map(d => {
          const pd = d.fields || {};
          const sd = approvedMap.get(pd.shopId);
          if (!sd) return null;
          return serializeProduct(uidFromDocument(d), attachShopToProduct(pd, sd));
        })
        .filter(Boolean)
        .sort((a, b) => b.createdAt - a.createdAt);

      const partnerCount = partnerRows.filter(d => d.fields?.status === "APPROVED").length;
      return json({
        ok: true,
        counts: { shops: shops.length, products: products.length, partners: partnerCount },
        shops: shops.slice(0, 4),
        products: products.slice(0, 4)
      });
    } catch (e) {
      cleanError(e, "Home marketplace");
      return json({ ok: true, counts: { shops: 0, products: 0, partners: 0 }, shops: [], products: [] });
    }
  });

  register("GET", "/api/public/deals", "public", async ({ url, db }) => {
    try {
      const city = String(url.searchParams.get("city") || "").trim().toLowerCase();
      const nowMs = Date.now();
      const rows = await db.queryCollection(DEALS_COLLECTION, { limit: 100 });
      let deals = rows
        .map(d => serializeDeal(uidFromDocument(d), d.fields, false, nowMs))
        .filter(d => d.active && d.discountPct >= DEAL_MIN_DISCOUNT_PCT && Boolean(d.imageUrl));
      if (city) deals = deals.filter(d => d.shopCity.toLowerCase().includes(city));
      deals.sort((a, b) => {
        if (a.planId !== b.planId) return a.planId === "DEAL_24H" ? -1 : 1;
        return b.discountPct - a.discountPct || a.expiresAt - b.expiresAt;
      });
      deals = deals.slice(0, DEAL_MAX_ACTIVE);
      return json({ ok: true, deals, plans: DEAL_PLANS, maxActive: DEAL_MAX_ACTIVE });
    } catch (e) {
      cleanError(e, "Public deals");
      return json({ ok: true, deals: [], plans: DEAL_PLANS, maxActive: DEAL_MAX_ACTIVE });
    }
  });

  register("GET", "/api/public/shops/:shopId/reviews", "public", async ({ params, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const rows = await db.queryCollection(SHOP_REVIEWS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 100
      });
      const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
      let sum = 0;
      const reviews = rows.map(d => {
        const r = d.fields || {};
        const stars = Math.min(5, Math.max(1, Math.round(Number(r.stars) || 0)));
        distribution[stars] = (distribution[stars] || 0) + 1;
        sum += stars;
        return {
          id: uidFromDocument(d),
          stars,
          comment: String(r.comment || ""),
          reviewerName: String(r.reviewerName || "Buyer"),
          reviewerCity: String(r.reviewerCity || ""),
          adminReply: String(r.adminReply || ""),
          repliedAt: tsMs(r.repliedAt),
          createdAt: tsMs(r.updatedAt || r.createdAt)
        };
      }).sort((a, b) => b.createdAt - a.createdAt);
      const totalReviews = reviews.length;
      const avgRating = totalReviews ? Math.round((sum / totalReviews) * 10) / 10 : 0;
      return json({ ok: true, avgRating, totalReviews, distribution, reviews: reviews.slice(0, 25) });
    } catch (e) {
      cleanError(e, "Public shop reviews");
      return json({ ok: true, avgRating: 0, totalReviews: 0, distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }, reviews: [] });
    }
  });

  // ---------- Shared User Notifications Bell API (Shops, Resellers, Partners & Members) ----------

  register("GET", "/api/my/notifications", "auth", async ({ authUser, db }) => {
    try {
      const rows = await db.queryCollection("notifications", {
        filters: [fieldFilter("uid", authUser.uid)],
        limit: 40
      });
      const notifications = rows
        .map(d => {
          const data = d.fields || {};
          return {
            id: uidFromDocument(d),
            type: String(data.type || "UPDATE"),
            title: String(data.title || "Update").slice(0, 140),
            message: String(data.message || "").slice(0, 420),
            read: Boolean(data.read),
            createdAt: tsMs(data.createdAt),
            readAt: tsMs(data.readAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      const unreadCount = notifications.filter(n => !n.read).length;
      return json({ ok: true, notifications, unreadCount }, 200, { "Cache-Control": "no-store" });
    } catch (e) {
      cleanError(e, "My notifications");
      return apiError("Could not load notifications.");
    }
  });

  register("POST", "/api/my/notifications/read-all", "auth", async ({ authUser, body, db }) => {
    try {
      const uid = authUser.uid;
      const requestedIds = Array.isArray(body?.ids)
        ? body.ids.map(v => String(v || "").trim()).filter(v => POST_ID.test(v)).slice(0, 40)
        : null;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      let updated = 0;

      if (requestedIds && requestedIds.length) {
        await Promise.all(requestedIds.map(async id => {
          const data = await readDocument(db, `notifications/${id}`);
          if (!data || data.uid !== uid || data.read) return;
          await db.updateDocument(`notifications/${id}`, { read: true, readAt: nowTs });
          updated++;
        }));
      } else {
        const rows = await db.queryCollection("notifications", {
          filters: [fieldFilter("uid", uid)],
          limit: 40
        });
        const unreadRows = rows.filter(d => !d.fields?.read);
        await Promise.all(unreadRows.map(d =>
          db.updateDocument(`notifications/${uidFromDocument(d)}`, { read: true, readAt: nowTs })
        ));
        updated = unreadRows.length;
      }

      return json({ ok: true, updated });
    } catch (e) {
      cleanError(e, "Mark all notifications read");
      return apiError("Could not mark notifications as read.");
    }
  });

  // ---------- Member: Shops & Products CRUD ----------

  register("GET", "/api/my/shops", "auth", async ({ authUser, db }) => {
    try {
      const rows = await db.queryCollection(SHOPS_COLLECTION, {
        filters: [fieldFilter("ownerUid", authUser.uid)],
        limit: 20
      });
      const pendingRows = await db.queryCollection(SHOP_PRO_REQUESTS_COLLECTION, {
        filters: [fieldFilter("ownerUid", authUser.uid), fieldFilter("status", "PENDING_ADMIN")],
        limit: 20
      }).catch(() => []);
      const pendingByShop = new Map();
      for (const pd of pendingRows) {
        const p = pd.fields || {};
        if (p.shopId && !pendingByShop.has(p.shopId)) {
          pendingByShop.set(p.shopId, {
            id: uidFromDocument(pd),
            billingCycle: p.billingCycle || "MONTHLY",
            planLabel: p.planLabel || "Monthly Pro",
            amountPkr: Number(p.amountPkr) || 0,
            durationDays: Number(p.durationDays) || 30,
            paymentMethod: p.paymentMethod || "SadaPay",
            tid: p.tid || "",
            status: p.status || "PENDING_ADMIN",
            createdAt: tsMs(p.createdAt)
          });
        }
      }
      const shops = rows
        .map(d => {
          const sid = uidFromDocument(d);
          return {
            ...serializeShop(sid, d.fields, true),
            pendingProRequest: pendingByShop.get(sid) || null
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, shops, categories: [...SHOP_CATEGORIES], proPlans: PRO_PLANS, manualAccount: MANUAL_PAYOUT_ACCOUNT });
    } catch (e) {
      cleanError(e, "My shops");
      return apiError("Could not load your shops.");
    }
  });

  register("POST", "/api/shops", "auth", async ({ authUser, body, db }) => {
    try {
      const uid = authUser.uid;
      const existing = await db.queryCollection(SHOPS_COLLECTION, {
        filters: [fieldFilter("ownerUid", uid)],
        limit: 10
      });
      if (existing.length >= 5) {
        return apiError("You can manage up to 5 shops per account.", 400);
      }
      const name = text(body?.name, 2, 80);
      const category = SHOP_CATEGORIES.has(body?.category) ? body.category : "Other";
      const customCategory = category === "Other" ? (text(body?.customCategory, 0, 60) || "") : "";
      const city = text(body?.city, 2, 60);
      const area = text(body?.area, 0, 100) || "";
      const whatsapp = normalizePkWhatsapp(body?.whatsapp);
      const timing = text(body?.timing, 0, 80) || "9:00 AM – 9:00 PM";
      const description = text(body?.description, 0, 600) || "";
      const isHandoverPoint = Boolean(body?.isHandoverPoint);
      const shopLocation = normalizeDeliveryLocation(body?.shopLocation);
      const referralCodeUsed = normalizeReferralCode(body?.referralCode);
      const cfg = extractShopCheckoutConfig({
        deliveryFee: body?.deliveryFee,
        freeDeliveryMin: body?.freeDeliveryMin,
        easypaisaNumber: text(body?.easypaisaNumber, 0, 30) || "",
        easypaisaTitle: text(body?.easypaisaTitle, 0, 80) || "",
        jazzcashNumber: text(body?.jazzcashNumber, 0, 30) || "",
        jazzcashTitle: text(body?.jazzcashTitle, 0, 80) || "",
        bankName: text(body?.bankName, 0, 80) || "",
        bankAccountTitle: text(body?.bankAccountTitle, 0, 80) || "",
        bankAccountNumber: text(body?.bankAccountNumber, 0, 60) || "",
        paymentAccounts: body?.paymentAccounts
      });
      if (!name) return apiError("Please enter a valid Shop Name (2 to 80 characters).", 400);
      if (!city) return apiError("Please enter your City name (at least 2 characters).", 400);
      if (!whatsapp) {
        return apiError("Sahi Pakistani WhatsApp number likhein (e.g. 03001234567).", 400);
      }
      let coverMediaId = "";
      if (body?.coverImageDataUrl) {
        const saved = await saveShopMediaImage(db, uid, body.coverImageDataUrl);
        if (saved.error) return apiError(saved.error, 400);
        coverMediaId = saved.mediaId;
      }
      let logoMediaId = "";
      if (body?.logoImageDataUrl) {
        const savedLogo = await saveShopMediaImage(db, uid, body.logoImageDataUrl);
        if (savedLogo.error) return apiError(`Shop logo: ${savedLogo.error}`, 400);
        logoMediaId = savedLogo.mediaId;
      }
      const publicSettings = await readDocument(db, "website_settings/public").catch(() => null);
      const autoApproveShops = Boolean(publicSettings?.autoApproveShops === true);
      const shopId = `shop_${randomHex(8)}`;
      const nowMs = Date.now();
      const nowTs = FirestoreTimestamp.fromMillis(nowMs);
      const record = {
        ownerUid: uid,
        ownerName: String(authUser.displayName || "").slice(0, 100),
        ownerEmail: String(authUser.email || "").slice(0, 254),
        name, category, customCategory, city, area, whatsapp, timing, description,
        coverMediaId,
        logoMediaId,
        isHandoverPoint,
        ...(shopLocation ? { shopLocation } : {}),
        ...cfg,
        planTier: "FREE",
        featured: false,
        status: autoApproveShops ? "APPROVED" : "PENDING_ADMIN",
        ...(autoApproveShops ? { autoApproved: true, approvedAt: nowTs } : {}),
        productCount: 0,
        ratingAvg: 0,
        ratingCount: 0,
        referralCodeUsed,
        adminNote: "",
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${SHOPS_COLLECTION}/${shopId}`, record);
      if (autoApproveShops) {
        await addNotification(db, {
          uid,
          type: "SHOP_APPROVED",
          title: `Shop Approved: ${name}`,
          message: "Your shop is now live on Wapas Mila Local Shops! Share it on WhatsApp and add more products anytime."
        }).catch(() => {});
        await writeLog(db, { email: "auto-approve-system" }, "SHOP_AUTO_APPROVED", "shop", shopId, name).catch(() => {});
      }
      return json({ ok: true, shop: serializeShop(shopId, record, true) }, 201);
    } catch (e) {
      cleanError(e, "Create shop");
      return apiError("Could not create shop right now. Please try again.");
    }
  });

  register("PUT", "/api/shops/:shopId", "auth", async ({ authUser, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const current = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!current) return apiError("Shop not found.", 404);
      if (current.ownerUid !== authUser.uid) return apiError("You can only edit your own shop.", 403);
      if (String(current.status || "").toUpperCase() !== "APPROVED") {
        return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
      }
      const name = text(body?.name, 2, 80);
      const category = SHOP_CATEGORIES.has(body?.category) ? body.category : current.category;
      const customCategory = category === "Other"
        ? (body?.customCategory !== undefined ? (text(body.customCategory, 0, 60) || "") : String(current.customCategory || "").slice(0, 60))
        : "";
      const city = text(body?.city, 2, 60);
      const area = text(body?.area, 0, 100) || "";
      const whatsapp = normalizePkWhatsapp(body?.whatsapp);
      const timing = text(body?.timing, 0, 80) || "9:00 AM – 9:00 PM";
      const description = text(body?.description, 0, 600) || "";
      const isHandoverPoint = Boolean(body?.isHandoverPoint);
      const shopLocation = body?.shopLocation !== undefined
        ? normalizeDeliveryLocation(body.shopLocation)
        : normalizeDeliveryLocation(current.shopLocation);
      if (!name) return apiError("Please enter a valid Shop Name (2 to 80 characters).", 400);
      if (!city) return apiError("Please enter your City name.", 400);
      if (!whatsapp) return apiError("Please enter a valid Pakistani WhatsApp number (e.g. 03001234567).", 400);

      let coverMediaId = current.coverMediaId || "";
      if (body?.removeCover) {
        if (coverMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${coverMediaId}`).catch(() => {});
        coverMediaId = "";
      } else if (body?.coverImageDataUrl) {
        const saved = await saveShopMediaImage(db, authUser.uid, body.coverImageDataUrl);
        if (saved.error) return apiError(saved.error, 400);
        if (coverMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${coverMediaId}`).catch(() => {});
        coverMediaId = saved.mediaId;
      }
      let logoMediaId = current.logoMediaId || "";
      if (body?.removeLogo) {
        if (logoMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${logoMediaId}`).catch(() => {});
        logoMediaId = "";
      } else if (body?.logoImageDataUrl) {
        const savedLogo = await saveShopMediaImage(db, authUser.uid, body.logoImageDataUrl);
        if (savedLogo.error) return apiError(`Shop logo: ${savedLogo.error}`, 400);
        if (logoMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${logoMediaId}`).catch(() => {});
        logoMediaId = savedLogo.mediaId;
      }
      const cfg = extractShopCheckoutConfig({
        deliveryFee: body?.deliveryFee !== undefined ? body.deliveryFee : current.deliveryFee,
        freeDeliveryMin: body?.freeDeliveryMin !== undefined ? body.freeDeliveryMin : current.freeDeliveryMin,
        easypaisaNumber: body?.easypaisaNumber !== undefined ? (text(body.easypaisaNumber, 0, 30) || "") : current.easypaisaNumber,
        easypaisaTitle: body?.easypaisaTitle !== undefined ? (text(body.easypaisaTitle, 0, 80) || "") : current.easypaisaTitle,
        jazzcashNumber: body?.jazzcashNumber !== undefined ? (text(body.jazzcashNumber, 0, 30) || "") : current.jazzcashNumber,
        jazzcashTitle: body?.jazzcashTitle !== undefined ? (text(body.jazzcashTitle, 0, 80) || "") : current.jazzcashTitle,
        bankName: body?.bankName !== undefined ? (text(body.bankName, 0, 80) || "") : current.bankName,
        bankAccountTitle: body?.bankAccountTitle !== undefined ? (text(body.bankAccountTitle, 0, 80) || "") : current.bankAccountTitle,
        bankAccountNumber: body?.bankAccountNumber !== undefined ? (text(body.bankAccountNumber, 0, 60) || "") : current.bankAccountNumber,
        paymentAccounts: body?.paymentAccounts !== undefined ? body.paymentAccounts : current.paymentAccounts
      });
      const patch = {
        name, category, customCategory, city, area, whatsapp, timing, description, isHandoverPoint,
        shopLocation: shopLocation || null,
        ...cfg,
        coverMediaId, logoMediaId, updatedAt: FirestoreTimestamp.fromMillis(Date.now())
      };
      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, patch);
      return json({ ok: true, shop: serializeShop(shopId, { ...current, ...patch }, true) });
    } catch (e) {
      cleanError(e, "Update shop");
      return apiError("Could not update shop.");
    }
  });

  register("PATCH", "/api/shops/:shopId/open", "auth", async ({ authUser, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const current = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!current) return apiError("Shop not found.", 404);
      if (current.ownerUid !== authUser.uid) return apiError("You can only update your own shop.", 403);
      if (String(current.status || "").toUpperCase() !== "APPROVED") {
        return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
      }
      const isOpen = body?.isOpen !== false;
      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, { isOpen, updatedAt: FirestoreTimestamp.fromMillis(Date.now()) });
      return json({ ok: true, isOpen });
    } catch (e) {
      cleanError(e, "Shop open toggle");
      return apiError("Could not update shop status.");
    }
  });

  register("DELETE", "/api/shops/:shopId", "auth", async ({ authUser, params, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const current = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!current) return apiError("Shop not found.", 404);
      if (current.ownerUid !== authUser.uid) return apiError("You can only delete your own shop.", 403);
      const prodRows = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 200
      });
      for (const pDoc of prodRows) {
        if (pDoc.fields?.imageMediaId) {
          await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${pDoc.fields.imageMediaId}`).catch(() => {});
        }
        await db.deleteDocument(`${SHOP_PRODUCTS_COLLECTION}/${uidFromDocument(pDoc)}`).catch(() => {});
      }
      if (current.coverMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${current.coverMediaId}`).catch(() => {});
      if (current.logoMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${current.logoMediaId}`).catch(() => {});
      await db.deleteDocument(`${SHOPS_COLLECTION}/${shopId}`);
      return json({ ok: true });
    } catch (e) {
      cleanError(e, "Delete shop");
      return apiError("Could not delete shop.");
    }
  });

  register("GET", "/api/my/shops/:shopId/products", "auth", async ({ authUser, params, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      if (shop.ownerUid !== authUser.uid) return apiError("Access denied.", 403);
      const prodRows = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 150
      });
      const products = prodRows
        .map(d => serializeProduct(uidFromDocument(d), d.fields))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, products });
    } catch (e) {
      cleanError(e, "My shop products");
      return apiError("Could not load products.");
    }
  });

  register("POST", "/api/shops/:shopId/products", "auth", async ({ authUser, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      if (shopData.ownerUid !== authUser.uid) return apiError("You can only add products to your own shop.", 403);
      if (String(shopData.status || "").toUpperCase() !== "APPROVED") {
        return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
      }
      const existingProds = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 105
      });
      const planState = getEffectivePlanState(shopData);
      if (planState.rawPlanTier === "PRO" && planState.isExpired) {
        const expNow = FirestoreTimestamp.fromMillis(Date.now());
        await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, {
          planTier: "FREE",
          planExpiredAt: expNow,
          updatedAt: expNow
        }).catch(() => {});
      }
      const addCheck = canAddNewProduct(shopData, existingProds.length);
      if (!addCheck.allowed) {
        return json({
          error: addCheck.message,
          code: addCheck.code,
          planTier: addCheck.planTier,
          planExpired: addCheck.isExpired,
          maxProducts: addCheck.maxProducts,
          proPlans: PRO_PLANS,
          manualAccount: MANUAL_PAYOUT_ACCOUNT
        }, 402);
      }
      const title = text(body?.title, 2, 100);
      const price = Math.round(Number(body?.price) || 0);
      const originalPrice = Math.max(0, Math.round(Number(body?.originalPrice) || 0));
      const category = SHOP_CATEGORIES.has(body?.category) ? body.category : (shopData.category || "Other");
      const stockCount = body?.stockCount !== undefined && body?.stockCount !== ""
        ? Math.max(0, Math.min(1000000, Math.floor(Number(body.stockCount) || 0)))
        : 10;
      const stockStatus = body?.stockStatus === "OUT_OF_STOCK" || stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK";
      const description = text(body?.description, 0, 500) || "";
      const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(body?.resellerBonus) || 0)));
      if (!title || price <= 0 || price > 100000000) {
        return apiError("Please enter a valid product title and price (PKR).", 400);
      }
      let imageMediaId = "";
      let originalImageMediaId = "";
      if (body?.imageDataUrl) {
        const saved = await saveShopMediaImage(db, authUser.uid, body.imageDataUrl);
        if (saved.error) return apiError(saved.error, 400);
        imageMediaId = saved.mediaId;
      }
      if (body?.originalImageDataUrl && body.originalImageDataUrl !== body.imageDataUrl) {
        const savedOrig = await saveShopMediaImage(db, authUser.uid, body.originalImageDataUrl);
        if (!savedOrig.error && savedOrig.mediaId) originalImageMediaId = savedOrig.mediaId;
      } else if (imageMediaId) {
        originalImageMediaId = imageMediaId;
      }
      const extraImageMediaIds = [];
      if (Array.isArray(body?.extraImageDataUrls)) {
        for (const extraDataUrl of body.extraImageDataUrls.slice(0, 2)) {
          if (!extraDataUrl) continue;
          const savedExtra = await saveShopMediaImage(db, authUser.uid, extraDataUrl);
          if (savedExtra.error) return apiError(savedExtra.error, 400);
          if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
        }
      }
      const specs = sanitizeProductSpecs(body?.specs);
      const productId = `prd_${randomHex(8)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        shopId,
        ownerUid: authUser.uid,
        title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
        specs,
        imageMediaId, extraImageMediaIds, originalImageMediaId,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${SHOP_PRODUCTS_COLLECTION}/${productId}`, record);
      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, { productCount: existingProds.length + 1, updatedAt: nowTs }).catch(() => {});
      return json({ ok: true, product: serializeProduct(productId, record) }, 201);
    } catch (e) {
      cleanError(e, "Create product");
      return apiError("Could not add product.");
    }
  });

  register("PUT", "/api/products/:productId", "auth", async ({ authUser, params, body, db }) => {
    try {
      const productId = String(params.productId || "");
      if (!POST_ID.test(productId)) return apiError("Invalid product id.", 400);
      const current = await readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (!current) return apiError("Product not found.", 404);
      if (current.ownerUid !== authUser.uid) return apiError("You can only edit your own products.", 403);
      if (current.shopId) {
        const parentShop = await readDocument(db, `${SHOPS_COLLECTION}/${current.shopId}`);
        if (!parentShop || String(parentShop.status || "").toUpperCase() !== "APPROVED") {
          return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
        }
      }
      const title = text(body?.title, 2, 100);
      const price = Math.round(Number(body?.price) || 0);
      const originalPrice = Math.max(0, Math.round(Number(body?.originalPrice) || 0));
      const category = SHOP_CATEGORIES.has(body?.category) ? body.category : current.category;
      const stockCount = body?.stockCount !== undefined && body?.stockCount !== ""
        ? Math.max(0, Math.min(1000000, Math.floor(Number(body.stockCount) || 0)))
        : (Number(current.stockCount) || 0);
      const stockStatus = body?.stockStatus === "OUT_OF_STOCK" ? "OUT_OF_STOCK" : (body?.stockCount !== undefined && stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK");
      const description = text(body?.description, 0, 500) || "";
      const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(body?.resellerBonus) || 0)));
      if (!title || price <= 0 || price > 100000000) {
        return apiError("Please enter a valid product title and price.", 400);
      }
      let imageMediaId = current.imageMediaId || "";
      let originalImageMediaId = current.originalImageMediaId || "";
      if (body?.removeImage) {
        if (imageMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).catch(() => {});
        if (originalImageMediaId && originalImageMediaId !== imageMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${originalImageMediaId}`).catch(() => {});
        imageMediaId = "";
        originalImageMediaId = "";
      } else if (body?.imageDataUrl) {
        const saved = await saveShopMediaImage(db, authUser.uid, body.imageDataUrl);
        if (saved.error) return apiError(saved.error, 400);
        if (imageMediaId && imageMediaId !== originalImageMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).catch(() => {});
        imageMediaId = saved.mediaId;
      }
      const prevExtraIds = Array.isArray(current.extraImageMediaIds)
        ? current.extraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean).slice(0, 2)
        : [];
      let extraImageMediaIds = [...prevExtraIds];
      if (Array.isArray(body?.keepExtraImageMediaIds)) {
        const keepSet = new Set(body.keepExtraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean));
        for (const oldId of prevExtraIds) {
          if (!keepSet.has(oldId)) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${oldId}`).catch(() => {});
        }
        extraImageMediaIds = prevExtraIds.filter(oldId => keepSet.has(oldId));
      }
      if (Array.isArray(body?.extraImageDataUrls)) {
        for (const extraDataUrl of body.extraImageDataUrls) {
          if (extraImageMediaIds.length >= 2) break;
          if (!extraDataUrl) continue;
          const savedExtra = await saveShopMediaImage(db, authUser.uid, extraDataUrl);
          if (savedExtra.error) return apiError(savedExtra.error, 400);
          if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
        }
      }
      const specs = body?.specs !== undefined ? sanitizeProductSpecs(body.specs) : sanitizeProductSpecs(current.specs);
      const patch = {
        title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
        specs,
        imageMediaId, extraImageMediaIds: extraImageMediaIds.slice(0, 2), originalImageMediaId, updatedAt: FirestoreTimestamp.fromMillis(Date.now())
      };
      await db.updateDocument(`${SHOP_PRODUCTS_COLLECTION}/${productId}`, patch);
      return json({ ok: true, product: serializeProduct(productId, { ...current, ...patch }) });
    } catch (e) {
      cleanError(e, "Update product");
      return apiError("Could not update product.");
    }
  });

  register("DELETE", "/api/products/:productId", "auth", async ({ authUser, params, db }) => {
    try {
      const productId = String(params.productId || "");
      if (!POST_ID.test(productId)) return apiError("Invalid product id.", 400);
      const current = await readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (!current) return apiError("Product not found.", 404);
      if (current.ownerUid !== authUser.uid) return apiError("You can only delete your own products.", 403);
      if (current.shopId) {
        const parentShop = await readDocument(db, `${SHOPS_COLLECTION}/${current.shopId}`);
        if (!parentShop || String(parentShop.status || "").toUpperCase() !== "APPROVED") {
          return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
        }
      }
      if (current.imageMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${current.imageMediaId}`).catch(() => {});
      if (Array.isArray(current.extraImageMediaIds)) {
        for (const extraId of current.extraImageMediaIds) {
          if (extraId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${extraId}`).catch(() => {});
        }
      }
      await db.deleteDocument(`${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (current.shopId) {
        const remaining = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
          filters: [fieldFilter("shopId", current.shopId)],
          limit: 150
        });
        await db.updateDocument(`${SHOPS_COLLECTION}/${current.shopId}`, {
          productCount: remaining.length,
          updatedAt: FirestoreTimestamp.fromMillis(Date.now())
        }).catch(() => {});
      }
      return json({ ok: true });
    } catch (e) {
      cleanError(e, "Delete product");
      return apiError("Could not delete product.");
    }
  });

  // ---------- Reseller & Partner Endpoints ----------

  register("GET", "/api/my/partner-status", "auth", async ({ authUser, db }) => {
    try {
      const uid = authUser.uid;
      const [resellerRaw, partRows, walletData] = await Promise.all([
        readDocument(db, `${RESELLERS_COLLECTION}/${uid}`),
        db.queryCollection(PARTNERS_COLLECTION, { filters: [fieldFilter("uid", uid)], limit: 5 }),
        computeResellerWallet(db, uid)
      ]);
      let resellerCode = resellerRaw?.code || "";
      if (resellerRaw && !resellerCode) {
        resellerCode = await generateUniqueReferralCode(db, resellerRaw.displayName || "WM");
        await db.updateDocument(`${RESELLERS_COLLECTION}/${uid}`, { code: resellerCode }).catch(() => {});
      }
      const resellerStatus = resellerRaw
        ? (resellerRaw.status === "ACTIVE" ? "APPROVED" : (resellerRaw.status || "PENDING_ADMIN"))
        : "";
      const reseller = resellerRaw ? {
        ...resellerRaw,
        code: resellerCode,
        status: resellerStatus,
        referralLinkPath: resellerStatus === "APPROVED" && resellerCode ? `/shops.html?ref=${encodeURIComponent(resellerCode)}` : "",
        shopInvitePath: resellerStatus === "APPROVED" && resellerCode ? `/shop-manager.html?ref=${encodeURIComponent(resellerCode)}` : "",
        createdAt: tsMs(resellerRaw.createdAt),
        updatedAt: tsMs(resellerRaw.updatedAt)
      } : null;

      let partner = null;
      if (partRows.length) {
        const pId = uidFromDocument(partRows[0]);
        const pData = partRows[0].fields || {};
        let partnerCode = pData.partnerCode || "";
        if (pData.status === "APPROVED" && !partnerCode) {
          partnerCode = await generateUniquePartnerCode(db, pData.shopName || pData.name || "PT");
          await db.updateDocument(`${PARTNERS_COLLECTION}/${pId}`, { partnerCode }).catch(() => {});
        }
        partner = {
          id: pId,
          ...pData,
          partnerCode,
          referralLinkPath: pData.status === "APPROVED" && partnerCode ? `/shops.html?ref=${encodeURIComponent(partnerCode)}` : "",
          shopInvitePath: pData.status === "APPROVED" && partnerCode ? `/shop-manager.html?ref=${encodeURIComponent(partnerCode)}` : "",
          directoryLinkPath: pData.status === "APPROVED" ? `/partners.html?partner=${encodeURIComponent(pId)}` : "",
          createdAt: tsMs(pData.createdAt),
          updatedAt: tsMs(pData.updatedAt)
        };
      }

      let referredShops = [];
      if (reseller?.code) {
        const rs = await db.queryCollection(SHOPS_COLLECTION, {
          filters: [fieldFilter("referralCodeUsed", reseller.code)],
          limit: 50
        });
        referredShops = rs.map(d => ({
          id: uidFromDocument(d),
          name: d.fields?.name,
          city: d.fields?.city,
          planTier: d.fields?.planTier || "FREE",
          status: d.fields?.status
        }));
      }

      return json({
        ok: true,
        reseller,
        partner,
        commissions: walletData.commissions,
        withdrawals: walletData.withdrawals,
        links: walletData.links,
        wallet: walletData.wallet,
        approvedBalance: walletData.wallet.availableBalance,
        paidTotal: walletData.wallet.totalWithdrawn,
        referredShops
      });
    } catch (e) {
      cleanError(e, "Partner status");
      return apiError("Could not load partner details.");
    }
  });

  async function notifyAdminSecurityAlert(db, { type, title, message }) {
    try {
      const ownerDoc = await readDocument(db, "website_settings/owner");
      const ownerUid = String(ownerDoc?.uid || "");
      if (!ownerUid) return;
      await addNotification(db, {
        uid: ownerUid,
        type: String(type || "ADMIN_SECURITY_ALERT"),
        title: String(title || "Security Alert").slice(0, 120),
        message: String(message || "").slice(0, 400)
      });
    } catch { /* non-fatal */ }
  }

  async function isPayoutWalletTaken(db, uid, payoutNumber) {
    if (!payoutNumber) return false;
    const [rRows, pRows] = await Promise.all([
      db.queryCollection(RESELLERS_COLLECTION, { filters: [fieldFilter("payoutNumber", payoutNumber)], limit: 5 }),
      db.queryCollection(PARTNERS_COLLECTION, { filters: [fieldFilter("payoutNumber", payoutNumber)], limit: 5 })
    ]);
    const rDup = rRows.some(d => uidFromDocument(d) !== uid);
    const pDup = pRows.some(d => (d.fields?.uid || uidFromDocument(d)) !== uid);
    return rDup || pDup;
  }

  register("POST", "/api/resellers/join", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 10, 60 * 60 * 1000, "reseller-join");
      if (lim) return lim;
      const uid = authUser.uid;
      const fullName = text(body?.fullName, 2, 80) || text(authUser.displayName, 2, 80);
      const phone = normalizePkWhatsapp(body?.phone || body?.payoutNumber);
      const city = text(body?.city, 2, 60);
      const area = text(body?.area, 0, 100) || "";
      const payoutMethodRaw = String(body?.payoutMethod || "EASYPAISA").toUpperCase();
      if (!PAYOUT_METHODS.has(payoutMethodRaw)) {
        return apiError("Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai.", 400);
      }
      const payoutMethod = payoutMethodRaw;
      const payoutTitle = text(body?.payoutTitle, 2, 80) || fullName;
      const payoutNumberRaw = text(body?.payoutNumber, 6, 60) || "";
      const payoutNumber = normalizePkWhatsapp(payoutNumberRaw);
      const promotionChannel = text(body?.promotionChannel, 0, 80) || "";
      const note = text(body?.note, 0, 500) || "";
      const partnerCodeInput = normalizeReferralCode(body?.partnerCode || body?.referralCode || "");

      if (!fullName || !city) return apiError("Apna poora naam aur shehar likhein.", 400);
      if (!phone) return apiError("Sahi WhatsApp number likhein (e.g. 03001234567).", 400);
      if (!payoutNumber) return apiError("Sahi Easypaisa ya JazzCash number likhein (e.g. 03001234567).", 400);

      if (await isPayoutWalletTaken(db, uid, payoutNumber)) {
        return apiError("Yeh Easypaisa/JazzCash number pehle se kisi aur account par laga hua hai.", 409);
      }

      const existing = await readDocument(db, `${RESELLERS_COLLECTION}/${uid}`);

      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      if (existing) {
        const walletChanged = shouldHoldPayoutOnWalletChange(existing.payoutNumber, payoutNumber);
        const currentStatus = existing.status === "ACTIVE" ? "APPROVED" : (existing.status || "PENDING_ADMIN");
        const nextStatus = currentStatus === "REJECTED" ? "PENDING_ADMIN" : (walletChanged ? "PENDING_ADMIN" : currentStatus);
        const patch = {
          displayName: fullName,
          phone, city, area, payoutMethod, payoutTitle, payoutNumber, promotionChannel, note,
          ...((!existing.referredByPartnerCode && partnerCodeInput) ? { referredByPartnerCode: partnerCodeInput } : {}),
          ...(walletChanged ? { payoutHold: true, payoutHoldReason: "WALLET_CHANGED", walletChangedAt: nowTs } : {}),
          status: nextStatus,
          updatedAt: nowTs
        };
        await db.updateDocument(`${RESELLERS_COLLECTION}/${uid}`, patch);
        if (walletChanged) {
          await notifyAdminSecurityAlert(db, {
            type: "ADMIN_WALLET_CHANGED",
            title: "Reseller Wallet Badla Gaya — Check Zaroori",
            message: `${fullName} (${existing.code || uid}) ne apna payout number badal kar ${payoutNumber} kiya hai. Payout rok diya gaya hai.`
          });
        }
        return json({ ok: true, reseller: { ...existing, ...patch, createdAt: tsMs(existing.createdAt), updatedAt: tsMs(nowTs) } });
      }
      const code = await generateUniqueReferralCode(db, fullName);
      const record = {
        uid,
        displayName: fullName,
        email: String(authUser.email || "").slice(0, 254),
        phone, city, area, payoutMethod, payoutTitle, payoutNumber, promotionChannel, note,
        code,
        referredByPartnerCode: partnerCodeInput,
        payoutHold: false,
        payoutHoldReason: "",
        status: "PENDING_ADMIN",
        adminNote: "",
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${RESELLERS_COLLECTION}/${uid}`, record);
      return json({ ok: true, reseller: { ...record, createdAt: tsMs(nowTs), updatedAt: tsMs(nowTs) } }, 201);
    } catch (e) {
      cleanError(e, "Reseller join");
      return apiError("Could not submit reseller application.");
    }
  });

  register("GET", "/api/reseller/workspace", "auth", async ({ authUser, db }) => {
    try {
      const uid = authUser.uid;
      const r = await readDocument(db, `${RESELLERS_COLLECTION}/${uid}`);
      if (!r) return json({ ok: true, approved: false, status: "NOT_APPLIED", minWithdraw: MIN_WITHDRAWAL_PKR });
      const status = r.status === "ACTIVE" ? "APPROVED" : (r.status || "PENDING_ADMIN");
      if (status !== "APPROVED") {
        return json({ ok: true, approved: false, status, adminNote: r.adminNote || "", minWithdraw: MIN_WITHDRAWAL_PKR });
      }
      let code = r.code || "";
      if (!code) {
        code = await generateUniqueReferralCode(db, r.displayName || "WM");
        await db.updateDocument(`${RESELLERS_COLLECTION}/${uid}`, { code }).catch(() => {});
      }
      const [walletData, shopRows, prodRows, referredRows, swRows] = await Promise.all([
        computeResellerWallet(db, uid, r.clickCount || 0),
        db.queryCollection(SHOPS_COLLECTION, { limit: 150 }),
        db.queryCollection(SHOP_PRODUCTS_COLLECTION, { limit: 200 }),
        db.queryCollection(SHOPS_COLLECTION, { filters: [fieldFilter("referralCodeUsed", code)], limit: 50 }),
        db.queryCollection(SHOP_WALLETS_COLLECTION, { limit: 250 }).catch(() => [])
      ]);
      const resellerActiveShopIds = new Set();
      swRows.forEach(d => {
        if (isShopWalletResellerActive(d.fields)) resellerActiveShopIds.add(uidFromDocument(d));
      });
      const approvedShops = new Map();
      shopRows.forEach(d => {
        const sid = uidFromDocument(d);
        if (d.fields?.status === "APPROVED" && resellerActiveShopIds.has(sid)) approvedShops.set(sid, d.fields);
      });
      const activeLinks = walletData.links.filter(l => l && approvedShops.has(l.shopId));
      const linkByProd = new Map();
      const soldCountByProd = new Map();
      walletData.links.forEach(l => {
        if (l.productId && Number(l.ordersCount) > 0) {
          soldCountByProd.set(l.productId, (soldCountByProd.get(l.productId) || 0) + Number(l.ordersCount));
        }
      });
      activeLinks.forEach(l => {
        linkByProd.set(l.productId, l);
      });
      const prodImgById = new Map();
      const prodTitleById = new Map();
      prodRows.forEach(d => {
        const id = uidFromDocument(d);
        const pd = d.fields || {};
        if (pd.imageMediaId) prodImgById.set(id, `/api/public/media/${encodeURIComponent(pd.imageMediaId)}`);
        if (pd.title) prodTitleById.set(id, pd.title);
      });
      const enrichedCommissions = walletData.commissions.map(c => ({
        ...c,
        productTitle: c.productTitle || prodTitleById.get(c.productId) || "",
        productImageUrl: c.productImageUrl || prodImgById.get(c.productId) || ""
      }));
      const products = prodRows
        .map(d => {
          const id = uidFromDocument(d);
          const pd = d.fields || {};
          const sd = approvedShops.get(pd.shopId);
          if (!sd || pd.stockStatus === "OUT_OF_STOCK") return null;
          const basePrice = Math.max(0, Math.round(Number(pd.price) || 0));
          const configuredBonus = Math.max(0, Math.round(Number(pd.resellerBonus) || 0));
          const estimatedCommission = configuredBonus > 0
            ? Math.min(configuredBonus, Math.round(basePrice * 0.5))
            : Math.min(2000, Math.max(20, Math.round(basePrice * 0.05)));
          return {
            id,
            title: pd.title || "",
            category: pd.category || "Other",
            basePrice,
            originalPrice: Number(pd.originalPrice) || 0,
            resellerBonus: configuredBonus,
            estimatedCommission,
            soldCount: (soldCountByProd.get(id) || 0) + (Number(pd.soldCount) || 0),
            description: pd.description || "",
            imageUrl: pd.imageMediaId ? `/api/public/media/${encodeURIComponent(pd.imageMediaId)}` : "",
            shopId: pd.shopId,
            shopName: sd.name || "",
            shopCity: sd.city || "",
            shopWhatsapp: sd.whatsapp || "",
            shopRatingAvg: Number(sd.ratingAvg) || 0,
            savedLink: linkByProd.get(id) || null
          };
        })
        .filter(Boolean)
        .sort((a, b) => (b.soldCount - a.soldCount) || (Number(Boolean(b.savedLink)) - Number(Boolean(a.savedLink))) || (b.estimatedCommission - a.estimatedCommission));

      return json({
        ok: true,
        approved: true,
        reseller: {
          ...r,
          code,
          status,
          referralLinkPath: `/shops.html?ref=${encodeURIComponent(code)}`,
          shopInvitePath: `/shop-manager.html?ref=${encodeURIComponent(code)}`,
          createdAt: tsMs(r.createdAt),
          updatedAt: tsMs(r.updatedAt)
        },
        level: walletData.level,
        wallet: walletData.wallet,
        products,
        links: activeLinks,
        commissions: enrichedCommissions,
        withdrawals: walletData.withdrawals,
        referredShops: referredRows.map(d => ({
          id: uidFromDocument(d),
          name: d.fields?.name,
          city: d.fields?.city,
          planTier: d.fields?.planTier || "FREE",
          status: d.fields?.status
        }))
      });
    } catch (e) {
      cleanError(e, "Reseller workspace");
      return apiError("Could not load reseller workspace.");
    }
  });

  register("POST", "/api/public/reseller-click", "public", async ({ request, env, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 60, 60 * 1000, "reseller-click");
      if (lim) return lim;
      const code = normalizeReferralCode(body?.code);
      if (!code || code.length < 3) return json({ ok: true, tracked: false });
      const rows = await db.queryCollection(RESELLERS_COLLECTION, {
        filters: [fieldFilter("code", code)],
        limit: 1
      });
      if (!rows.length) return json({ ok: true, tracked: false });
      const rDoc = rows[0];
      const d = rDoc.fields || {};
      const status = d.status === "ACTIVE" ? "APPROVED" : d.status;
      if (status !== "APPROVED") return json({ ok: true, tracked: false });
      const nextClicks = Math.max(0, Math.floor(Number(d.clickCount) || 0)) + 1;
      await db.updateDocument(`${RESELLERS_COLLECTION}/${uidFromDocument(rDoc)}`, {
        clickCount: nextClicks,
        lastClickAt: FirestoreTimestamp.fromMillis(Date.now())
      });
      return json({ ok: true, tracked: true });
    } catch {
      return json({ ok: true, tracked: false });
    }
  });

  register("POST", "/api/reseller/links", "auth", async ({ authUser, body, db }) => {
    try {
      const uid = authUser.uid;
      const r = await readDocument(db, `${RESELLERS_COLLECTION}/${uid}`);
      if (!r) return apiError("Please apply as a reseller first.", 403);
      const status = r.status === "ACTIVE" ? "APPROVED" : r.status;
      if (status !== "APPROVED") return apiError("Your reseller account must be approved by Admin first.", 403);

      const productId = String(body?.productId || "");
      if (!POST_ID.test(productId)) return apiError("Invalid product id.", 400);
      const prod = await readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (!prod) return apiError("Product not found.", 404);
      const [shop, sw] = await Promise.all([
        readDocument(db, `${SHOPS_COLLECTION}/${prod.shopId}`),
        readDocument(db, `${SHOP_WALLETS_COLLECTION}/${prod.shopId}`)
      ]);
      if (!shop || shop.status !== "APPROVED") return apiError("Shop is not currently live.", 404);
      if (!sw || !isShopWalletResellerActive(sw)) {
        return apiError("This shop has not turned on Allow Resellers yet.", 403);
      }

      const basePrice = Math.max(1, Math.round(Number(prod.price) || 0));
      const customPriceRaw = Math.round(Number(body?.customPrice) || basePrice);
      if (customPriceRaw < basePrice) {
        return apiError(`Your custom price cannot be lower than the shop price (Rs. ${basePrice.toLocaleString()}).`, 400);
      }
      if (customPriceRaw > basePrice * 3) {
        return apiError("Custom price is too high (max 3x base price to protect buyers).", 400);
      }
      const margin = customPriceRaw - basePrice;
      const linkId = `lnk_${uid.slice(0, 12)}_${productId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
      const existing = await readDocument(db, `${RESELLER_LINKS_COLLECTION}/${linkId}`);
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const sharePath = `/shops.html?shop=${encodeURIComponent(prod.shopId)}&product=${encodeURIComponent(productId)}&ref=${encodeURIComponent(r.code)}&rp=${customPriceRaw}`;
      const record = {
        resellerUid: uid,
        resellerCode: r.code,
        productId,
        productTitle: String(prod.title || "").slice(0, 120),
        productImageUrl: prod.imageMediaId ? `/api/public/media/${encodeURIComponent(prod.imageMediaId)}` : "",
        shopId: prod.shopId,
        shopName: String(shop.name || "").slice(0, 100),
        shopCity: String(shop.city || "").slice(0, 60),
        basePrice,
        customPrice: customPriceRaw,
        margin,
        sharePath,
        ordersCount: existing ? (Number(existing.ordersCount) || 0) : 0,
        totalSales: existing ? (Number(existing.totalSales) || 0) : 0,
        createdAt: existing ? existing.createdAt : nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${RESELLER_LINKS_COLLECTION}/${linkId}`, record);
      return json({
        ok: true,
        link: { id: linkId, ...record, createdAt: tsMs(record.createdAt), updatedAt: tsMs(nowTs) }
      }, existing ? 200 : 201);
    } catch (e) {
      cleanError(e, "Save reseller link");
      return apiError("Could not save product link.");
    }
  });

  register("DELETE", "/api/reseller/links/:linkId", "auth", async ({ authUser, params, db }) => {
    try {
      const linkId = String(params.linkId || "");
      if (!POST_ID.test(linkId)) return apiError("Invalid link id.", 400);
      const existing = await readDocument(db, `${RESELLER_LINKS_COLLECTION}/${linkId}`);
      if (!existing) return apiError("Link not found.", 404);
      if (existing.resellerUid !== authUser.uid) return apiError("Access denied.", 403);
      await db.deleteDocument(`${RESELLER_LINKS_COLLECTION}/${linkId}`);
      return json({ ok: true });
    } catch (e) {
      cleanError(e, "Delete reseller link");
      return apiError("Could not remove link.");
    }
  });

  register("POST", "/api/reseller/withdrawals", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 8, 60 * 60 * 1000, "reseller-withdraw");
      if (lim) return lim;
      const uid = authUser.uid;
      const r = await readDocument(db, `${RESELLERS_COLLECTION}/${uid}`);
      if (!r) return apiError("Reseller account not found.", 403);
      const status = r.status === "ACTIVE" ? "APPROVED" : r.status;
      if (status !== "APPROVED") return apiError("Only approved resellers can request withdrawals.", 403);
      if (r.payoutHold) return apiError("Wallet number badalne ki wajah se paisa ruka hua hai. Admin check ke baad khulega.", 403);

      const amount = Math.round(Number(body?.amount) || 0);
      if (amount < MIN_WITHDRAWAL_PKR) {
        return apiError(`Kam se kam withdrawal Rs. ${MIN_WITHDRAWAL_PKR.toLocaleString()} hai.`, 400);
      }
      const reqMethod = body?.payoutMethod ? String(body.payoutMethod).toUpperCase() : "";
      if (reqMethod && !PAYOUT_METHODS.has(reqMethod)) {
        return apiError("Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai.", 400);
      }
      const savedMethod = PAYOUT_METHODS.has(String(r.payoutMethod || "").toUpperCase())
        ? String(r.payoutMethod).toUpperCase()
        : "EASYPAISA";
      const payoutMethod = reqMethod || savedMethod;
      const { wallet } = await computeResellerWallet(db, uid, r.clickCount || 0);
      if (amount > wallet.availableBalance) {
        return apiError(`Balance kam hai (Available: Rs. ${wallet.availableBalance.toLocaleString()}).`, 400);
      }
      const withdrawalId = `wdr_${randomHex(7)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        resellerUid: uid,
        resellerCode: r.code || "",
        resellerName: r.displayName || authUser.displayName || "",
        resellerEmail: r.email || authUser.email || "",
        amount,
        payoutMethod,
        payoutTitle: r.payoutTitle || r.displayName || "",
        payoutNumber: r.payoutNumber || "",
        status: "PENDING_ADMIN",
        txRef: "",
        adminNote: "",
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${RESELLER_WITHDRAWALS_COLLECTION}/${withdrawalId}`, record);
      return json({ ok: true, withdrawal: { id: withdrawalId, ...record, createdAt: tsMs(nowTs) } }, 201);
    } catch (e) {
      cleanError(e, "Reseller withdraw");
      return apiError("Could not submit withdrawal request.");
    }
  });

  register("POST", "/api/partners/apply", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 6, 60 * 60 * 1000, "partner-apply");
      if (lim) return lim;
      const uid = authUser.uid;
      const role = body?.role === "SAFE_HANDOVER" ? "SAFE_HANDOVER" : "CITY_PARTNER";
      const name = text(body?.name, 2, 80) || authUser.displayName;
      const shopName = text(body?.shopName, 0, 80) || "";
      const city = text(body?.city, 2, 60);
      const area = text(body?.area, 0, 100) || "";
      const address = text(body?.address, 0, 200) || "";
      const operatingHours = text(body?.operatingHours, 0, 80) || "9:00 AM – 9:00 PM";
      const whatsapp = normalizePkWhatsapp(body?.whatsapp || body?.phone);
      const message = text(body?.message, 0, 600) || "";
      const payoutMethodRaw = String(body?.payoutMethod || "EASYPAISA").toUpperCase();
      if (!PAYOUT_METHODS.has(payoutMethodRaw)) {
        return apiError("Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai.", 400);
      }
      const payoutTitle = text(body?.payoutTitle, 0, 80) || name;
      const payoutNumberRaw = text(body?.payoutNumber, 0, 60) || "";
      const payoutNumber = payoutNumberRaw ? normalizePkWhatsapp(payoutNumberRaw) : whatsapp;
      if (!city || !whatsapp) {
        return apiError("Apna shehar aur sahi WhatsApp number likhein.", 400);
      }
      if (!payoutNumber) {
        return apiError("Sahi Easypaisa ya JazzCash number likhein.", 400);
      }
      if (await isPayoutWalletTaken(db, uid, payoutNumber)) {
        return apiError("Yeh Easypaisa/JazzCash number pehle se kisi aur account par laga hua hai.", 409);
      }
      const existing = await db.queryCollection(PARTNERS_COLLECTION, {
        filters: [fieldFilter("uid", uid)],
        limit: 3
      });
      const existingData = existing.length ? existing[0].fields : null;
      if (existingData && existingData.status === "PENDING_ADMIN") {
        return apiError("Aapki Partner application pehle se Admin check ke liye bheji hui hai.", 409);
      }
      const partnerId = existing.length ? uidFromDocument(existing[0]) : `prt_${randomHex(8)}`;
      const partnerCode = existingData?.partnerCode
        ? existingData.partnerCode
        : await generateUniquePartnerCode(db, shopName || name || "PT");
      const walletChanged = Boolean(existingData && shouldHoldPayoutOnWalletChange(existingData.payoutNumber, payoutNumber));
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        uid, role, name, shopName, city, area, address, operatingHours, whatsapp, message,
        payoutMethod: payoutMethodRaw,
        payoutTitle,
        payoutNumber,
        partnerCode,
        email: String(authUser.email || "").slice(0, 254),
        payoutHold: walletChanged,
        payoutHoldReason: walletChanged ? "WALLET_CHANGED" : "",
        ...(walletChanged ? { walletChangedAt: nowTs } : {}),
        status: "PENDING_ADMIN",
        adminNote: "",
        createdAt: existingData ? existingData.createdAt : nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${PARTNERS_COLLECTION}/${partnerId}`, record);
      if (walletChanged) {
        await notifyAdminSecurityAlert(db, {
          type: "ADMIN_WALLET_CHANGED",
          title: "Partner Wallet Badla Gaya — Check Zaroori",
          message: `${name} (${partnerCode}) ne apna payout number badal kar ${payoutNumber} kiya hai. Payout rok diya gaya hai.`
        });
      }
      return json({
        ok: true,
        partner: { id: partnerId, ...record, createdAt: tsMs(record.createdAt), updatedAt: tsMs(nowTs) }
      }, 201);
    } catch (e) {
      cleanError(e, "Partner apply");
      return apiError("Could not submit partner application.");
    }
  });

  register("GET", "/api/partner/workspace", "auth", async ({ authUser, db }) => {
    try {
      const uid = authUser.uid;
      const rows = await db.queryCollection(PARTNERS_COLLECTION, { filters: [fieldFilter("uid", uid)], limit: 3 });
      if (!rows.length) return json({ ok: true, approved: false, status: "NOT_APPLIED", minWithdraw: MIN_WITHDRAWAL_PKR });
      const pId = uidFromDocument(rows[0]);
      const p = rows[0].fields || {};
      if (p.status !== "APPROVED") {
        return json({ ok: true, approved: false, status: p.status || "PENDING_ADMIN", adminNote: p.adminNote || "", minWithdraw: MIN_WITHDRAWAL_PKR });
      }
      let partnerCode = p.partnerCode || "";
      if (!partnerCode) {
        partnerCode = await generateUniquePartnerCode(db, p.shopName || p.name || "PT");
        await db.updateDocument(`${PARTNERS_COLLECTION}/${pId}`, { partnerCode }).catch(() => {});
      }
      const nowMs = Date.now();
      const [walletData, shopRows, resRows, dealRows] = await Promise.all([
        computePartnerWallet(db, uid),
        db.queryCollection(SHOPS_COLLECTION, { filters: [fieldFilter("referralCodeUsed", partnerCode)], limit: 100 }),
        db.queryCollection(RESELLERS_COLLECTION, { filters: [fieldFilter("referredByPartnerCode", partnerCode)], limit: 100 }),
        db.queryCollection(DEALS_COLLECTION, { limit: 100 })
      ]);
      const activeDealShopIds = new Set();
      dealRows.forEach(d => {
        const dd = d.fields || {};
        if (isDealCurrentlyActive(dd, nowMs)) activeDealShopIds.add(String(dd.shopId || ""));
      });
      const shops = shopRows.map(d => {
        const id = uidFromDocument(d);
        const sd = d.fields || {};
        const planTier = String(sd.planTier || "FREE").toUpperCase();
        const planExpiresAt = tsMs(sd.planExpiresAt);
        const hasActiveDeal = activeDealShopIds.has(id);
        const msLeft = planExpiresAt ? (planExpiresAt - nowMs) : null;
        const daysLeft = msLeft !== null ? Math.ceil(msLeft / (24 * 60 * 60 * 1000)) : null;
        let state = "FREE";
        if (hasActiveDeal) state = "DEAL_ACTIVE";
        else if (planTier === "PRO") {
          if (planExpiresAt && msLeft <= 0) state = "EXPIRED";
          else if (planExpiresAt && msLeft <= PARTNER_EXPIRY_WARN_MS) state = "EXPIRING_SOON";
          else state = "PAID";
        } else if (planExpiresAt && msLeft <= 0) state = "EXPIRED";
        return {
          id, name: sd.name || "Shop", city: sd.city || p.city || "", area: sd.area || "",
          whatsapp: sd.whatsapp || "", status: sd.status || "PENDING", planTier, planExpiresAt, daysLeft, hasActiveDeal, state
        };
      }).sort((a, b) => {
        const rank = { EXPIRED: 0, EXPIRING_SOON: 1, DEAL_ACTIVE: 2, PAID: 3, FREE: 4 };
        return (rank[a.state] ?? 5) - (rank[b.state] ?? 5);
      });
      const expiringShops = shops.filter(s => s.state === "EXPIRED" || s.state === "EXPIRING_SOON");
      const shareByReseller = new Map();
      const ordersByReseller = new Map();
      walletData.commissions.forEach(c => {
        if (c.kind === "TEAM_SHARE" && c.resellerUid && c.status !== "CANCELLED" && c.status !== "RETURNED" && c.status !== "REJECTED") {
          shareByReseller.set(c.resellerUid, (shareByReseller.get(c.resellerUid) || 0) + Math.max(0, Number(c.amount) || 0));
          ordersByReseller.set(c.resellerUid, (ordersByReseller.get(c.resellerUid) || 0) + 1);
        }
      });
      const team = resRows.map(d => {
        const id = uidFromDocument(d);
        const rd = d.fields || {};
        return {
          uid: id, displayName: rd.displayName || "Reseller", city: rd.city || "",
          status: rd.status === "ACTIVE" ? "APPROVED" : (rd.status || "PENDING_ADMIN"),
          partnerShareEarned: shareByReseller.get(id) || 0,
          ordersCount: ordersByReseller.get(id) || 0
        };
      }).sort((a, b) => b.partnerShareEarned - a.partnerShareEarned);
      return json({
        ok: true, approved: true,
        partner: {
          id: pId, ...p, partnerCode,
          payoutMethod: PAYOUT_METHODS.has(String(p.payoutMethod || "").toUpperCase()) ? String(p.payoutMethod).toUpperCase() : "EASYPAISA",
          payoutTitle: p.payoutTitle || p.name || "",
          payoutNumber: p.payoutNumber || p.whatsapp || "",
          referralLinkPath: `/shops.html?ref=${encodeURIComponent(partnerCode)}`,
          shopInvitePath: `/shop-manager.html?ref=${encodeURIComponent(partnerCode)}`,
          resellerInvitePath: `/partners.html?pref=${encodeURIComponent(partnerCode)}#reseller`,
          directoryLinkPath: `/partners.html?partner=${encodeURIComponent(pId)}`,
          createdAt: tsMs(p.createdAt), updatedAt: tsMs(p.updatedAt)
        },
        level: computePartnerLevel(shops.length),
        wallet: walletData.wallet,
        shops, expiringShops, team,
        commissions: walletData.commissions.slice(0, 50),
        withdrawals: walletData.withdrawals
      });
    } catch (e) {
      cleanError(e, "Partner workspace");
      return apiError("Could not load partner dashboard.");
    }
  });

  register("PUT", "/api/partner/workspace", "auth", async ({ authUser, body, db }) => {
    try {
      const uid = authUser.uid;
      const rows = await db.queryCollection(PARTNERS_COLLECTION, {
        filters: [fieldFilter("uid", uid)],
        limit: 3
      });
      if (!rows.length) return apiError("No partner profile found.", 404);
      const docId = uidFromDocument(rows[0]);
      const curr = rows[0].fields || {};
      if (curr.status !== "APPROVED") return apiError("Partner workspace unlocks after Admin approval.", 403);
      const operatingHours = text(body?.operatingHours, 2, 80) || curr.operatingHours || "9:00 AM – 9:00 PM";
      const address = text(body?.address, 0, 200) ?? (curr.address || "");
      const message = text(body?.message, 0, 600) ?? (curr.message || "");
      const reqMethod = body?.payoutMethod ? String(body.payoutMethod).toUpperCase() : "";
      if (reqMethod && !PAYOUT_METHODS.has(reqMethod)) {
        return apiError("Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai.", 400);
      }
      const payoutTitle = body?.payoutTitle ? (text(body.payoutTitle, 2, 80) || curr.payoutTitle || curr.name || "") : (curr.payoutTitle || curr.name || "");
      const payoutNumber = body?.payoutNumber ? (normalizePkWhatsapp(body.payoutNumber) || curr.payoutNumber || curr.whatsapp || "") : (curr.payoutNumber || curr.whatsapp || "");
      if (payoutNumber && await isPayoutWalletTaken(db, uid, payoutNumber)) {
        return apiError("Yeh Easypaisa/JazzCash number pehle se kisi aur account par laga hua hai.", 409);
      }
      const walletChanged = shouldHoldPayoutOnWalletChange(curr.payoutNumber, payoutNumber);
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const patch = {
        operatingHours, address, message,
        payoutMethod: reqMethod || (PAYOUT_METHODS.has(String(curr.payoutMethod || "").toUpperCase()) ? String(curr.payoutMethod).toUpperCase() : "EASYPAISA"),
        payoutTitle, payoutNumber,
        ...(walletChanged ? { status: "PENDING_ADMIN", payoutHold: true, payoutHoldReason: "WALLET_CHANGED", walletChangedAt: nowTs } : {}),
        updatedAt: nowTs
      };
      await db.updateDocument(`${PARTNERS_COLLECTION}/${docId}`, patch);
      if (walletChanged) {
        await notifyAdminSecurityAlert(db, {
          type: "ADMIN_WALLET_CHANGED",
          title: "Partner Wallet Badla Gaya — Check Zaroori",
          message: `${curr.name || uid} ne payout number badal kar ${payoutNumber} kiya hai. Payout rok diya gaya hai.`
        });
      }
      return json({
        ok: true, walletChanged,
        partner: { id: docId, ...curr, ...patch, createdAt: tsMs(curr.createdAt), updatedAt: tsMs(nowTs) }
      });
    } catch (e) {
      cleanError(e, "Update partner workspace");
      return apiError("Could not update partner profile.");
    }
  });

  register("POST", "/api/partner/withdrawals", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 8, 60 * 60 * 1000, "partner-withdraw");
      if (lim) return lim;
      const uid = authUser.uid;
      const rows = await db.queryCollection(PARTNERS_COLLECTION, { filters: [fieldFilter("uid", uid)], limit: 3 });
      if (!rows.length) return apiError("Partner account not found.", 403);
      const p = rows[0].fields || {};
      if (p.status !== "APPROVED") return apiError("Only approved partners can request withdrawals.", 403);
      if (p.payoutHold) return apiError("Wallet number badalne ki wajah se paisa ruka hua hai. Admin check ke baad khulega.", 403);
      const amount = Math.round(Number(body?.amount) || 0);
      if (amount < MIN_WITHDRAWAL_PKR) return apiError(`Kam se kam withdrawal Rs. ${MIN_WITHDRAWAL_PKR.toLocaleString()} hai.`, 400);
      const reqMethod = body?.payoutMethod ? String(body.payoutMethod).toUpperCase() : "";
      if (reqMethod && !PAYOUT_METHODS.has(reqMethod)) {
        return apiError("Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai.", 400);
      }
      const savedMethod = PAYOUT_METHODS.has(String(p.payoutMethod || "").toUpperCase()) ? String(p.payoutMethod).toUpperCase() : "EASYPAISA";
      const payoutMethod = reqMethod || savedMethod;
      const payoutNumber = normalizePkWhatsapp(body?.payoutNumber || p.payoutNumber || p.whatsapp || "");
      if (!payoutNumber) return apiError("Apna valid Easypaisa ya JazzCash number likhein.", 400);
      const { wallet } = await computePartnerWallet(db, uid);
      if (amount > wallet.availableBalance) return apiError(`Balance kam hai (Available: Rs. ${wallet.availableBalance.toLocaleString()}).`, 400);
      const withdrawalId = `pwdr_${randomHex(7)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        partnerUid: uid, partnerCode: p.partnerCode || "", partnerName: p.name || authUser.displayName || "",
        partnerEmail: p.email || authUser.email || "", amount, payoutMethod,
        payoutTitle: p.payoutTitle || p.name || "", payoutNumber,
        status: "PENDING_ADMIN", txRef: "", adminNote: "", createdAt: nowTs, updatedAt: nowTs
      };
      await db.setDocument(`${PARTNER_WITHDRAWALS_COLLECTION}/${withdrawalId}`, record);
      return json({ ok: true, withdrawal: { id: withdrawalId, ...record, createdAt: tsMs(nowTs) } }, 201);
    } catch (e) {
      cleanError(e, "Partner withdraw");
      return apiError("Could not submit withdrawal request.");
    }
  });

  // ---------- Featured Deals ----------

  register("GET", "/api/my/deals", "auth", async ({ authUser, db }) => {
    try {
      const rows = await db.queryCollection(DEALS_COLLECTION, {
        filters: [fieldFilter("ownerUid", authUser.uid)],
        limit: 60
      });
      const nowMs = Date.now();
      const deals = rows
        .map(d => serializeDeal(uidFromDocument(d), d.fields, true, nowMs))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, deals, plans: DEAL_PLANS, paymentDetails: SADAPAY_DETAILS });
    } catch (e) {
      cleanError(e, "My deals");
      return apiError("Could not load your deal promotions.");
    }
  });

  register("POST", "/api/deals", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 10, 15 * 60 * 1000, "submit-deal");
      if (lim) return lim;
      const uid = authUser.uid;
      const shopId = String(body?.shopId || "");
      const productId = String(body?.productId || "");
      const planId = String(body?.planId || "DEAL_24H");
      const plan = DEAL_PLAN_MAP.get(planId);
      if (!POST_ID.test(shopId) || !POST_ID.test(productId)) {
        return apiError("Please select a valid shop and product.", 400);
      }
      if (!plan) return apiError("Please select either the 24-hour or 7-day deal package.", 400);

      const [shop, prod] = await Promise.all([
        readDocument(db, `${SHOPS_COLLECTION}/${shopId}`),
        readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`)
      ]);
      if (!shop) return apiError("Shop not found.", 404);
      if (shop.ownerUid !== uid) return apiError("You can only promote deals for your own shop.", 403);
      if (String(shop.status || "").toUpperCase() !== "APPROVED") {
        return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
      }
      if (!prod || prod.shopId !== shopId) {
        return apiError("Selected product does not belong to this shop.", 404);
      }
      if (!String(prod.imageMediaId || "").trim()) {
        return apiError("Is product par asal photo lazmi hai. Pehle product mein photo lagayein phir deal lagayein.", 400);
      }

      const fallbackOriginal = Math.max(Math.round(Number(prod.originalPrice) || 0), Math.round(Number(prod.price) || 0));
      const reqOriginal = Math.round(Number(body?.originalPrice) || 0);
      const originalPrice = reqOriginal >= 1 ? Math.min(100000000, reqOriginal) : fallbackOriginal;
      const dealPrice = Math.round(Number(body?.dealPrice));
      if (!Number.isFinite(originalPrice) || originalPrice < 1) {
        return apiError("Please enter a valid original price (Purana Rate).", 400);
      }
      if (!Number.isFinite(dealPrice) || dealPrice < 1 || dealPrice >= originalPrice) {
        return apiError(`Naya rate Rs. 0 se bara aur Purana Rate Rs. ${originalPrice.toLocaleString()} se kam hona chahiye.`, 400);
      }
      const discountPct = Math.round(((originalPrice - dealPrice) / originalPrice) * 100);
      if (discountPct < DEAL_MIN_DISCOUNT_PCT || discountPct > 90) {
        return apiError("Deal ka naya rate kam se kam 10% (aur zyada se zyada 90%) kam hona chahiye.", 400);
      }
      const headline = text(body?.headline, 0, 90) || `${discountPct}% Off — ${String(prod.title || "").slice(0, 60)}`;
      const paymentMethod = DEAL_PAYMENT_METHODS.has(body?.paymentMethod) ? body.paymentMethod : "EASYPAISA";
      const paymentRef = text(body?.paymentRef, 5, 60);
      const tidNormalized = normalizeTid(paymentRef);
      if (!paymentRef || tidNormalized.length < 5) {
        return apiError("Please enter a valid payment Transaction ID (TID / Reference, at least 5 characters).", 400);
      }
      if (await isDuplicateTid(db, tidNormalized)) {
        return apiError("This Transaction ID (TID) has already been submitted. Each payment can only be used once.", 409);
      }

      const dealId = `deal_${randomHex(8)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      let hasProof = false;
      if (body?.proofDataUrl) {
        const parsed = parseImageDataUrl(body.proofDataUrl);
        if (!parsed) return apiError("Payment proof must be a JPG, PNG, or WebP screenshot.", 400);
        if (parsed.bytes.length > MAX_MEDIA_BYTES) return apiError("Payment screenshot is too large (max 1.8 MB).", 400);
        const format = detectImageFormatFromMagic(parsed.bytes);
        if (!format) return apiError("Invalid payment screenshot file content.", 400);
        await db.setDocument(`${PAYMENT_SHOTS_COLLECTION}/${dealId}`, {
          uid,
          mimeType: format.mimeType,
          base64: parsed.base64,
          sizeBytes: parsed.bytes.length,
          createdAt: nowTs
        });
        hasProof = true;
      }

      const fraudFlags = [];
      if (discountPct >= 70) fraudFlags.push("HIGH_DISCOUNT");
      if (!hasProof) fraudFlags.push("NO_SCREENSHOT");

      const shopCfg = extractShopCheckoutConfig(shop);
      const record = {
        ownerUid: uid,
        ownerName: String(authUser.displayName || shop.ownerName || "").slice(0, 100),
        ownerEmail: String(authUser.email || "").slice(0, 254),
        shopId,
        shopName: String(shop.name || "").slice(0, 100),
        shopCity: String(shop.city || "").slice(0, 60),
        shopWhatsapp: String(shop.whatsapp || "").slice(0, 20),
        shopVerified: shop.status === "APPROVED",
        isHandoverPoint: Boolean(shop.isHandoverPoint),
        ...shopCfg,
        productId,
        productTitle: String(prod.title || "").slice(0, 120),
        category: String(prod.category || shop.category || "Other").slice(0, 60),
        productImageMediaId: String(prod.imageMediaId || ""),
        planId: plan.id,
        planName: plan.name,
        durationHours: plan.durationHours,
        feeAmount: plan.price,
        originalPrice,
        dealPrice,
        headline,
        paymentMethod,
        paymentRef,
        tidNormalized,
        hasProof,
        fraudFlags,
        status: "PENDING_ADMIN",
        adminNote: "",
        startsAt: 0,
        expiresAt: 0,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${DEALS_COLLECTION}/${dealId}`, record);
      return json({ ok: true, deal: serializeDeal(dealId, record, true) }, 201);
    } catch (e) {
      cleanError(e, "Create deal");
      return apiError("Could not submit your deal promotion.");
    }
  });

  // ---------- Orders, Seller Analytics & Shop Reviews ----------

  register("POST", "/api/orders", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 25, 10 * 60 * 1000, "create-order");
      if (lim) return lim;
      const uid = authUser.uid;
      const productId = String(body?.productId || "");
      if (!POST_ID.test(productId)) return apiError("Invalid product selected.", 400);

      const quantity = Math.floor(Number(body?.quantity));
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
        return apiError("Quantity must be between 1 and 20.", 400);
      }
      const buyerName = text(body?.buyerName, 2, 80);
      const buyerPhone = normalizePkWhatsapp(body?.buyerPhone);
      const city = text(body?.city, 2, 60);
      const area = text(body?.area, 0, 100) || "";
      const address = text(body?.address, 6, 260);
      const landmark = text(body?.landmark, 0, 140) || "";
      const orderNote = text(body?.orderNote, 0, 300) || "";
      const deliveryLocation = normalizeDeliveryLocation(body?.deliveryLocation);
      const paymentMethod = PAYMENT_METHODS.has(body?.paymentMethod) ? body.paymentMethod : "COD";
      const paymentRef = text(body?.paymentRef, 0, 60) || "";
      const paymentRefNorm = normalizeTid(paymentRef);
      const referralCode = normalizeReferralCode(body?.referralCode);

      if (!buyerName || !buyerPhone || !city || !address) {
        return apiError("Please enter your full name, valid Pakistani mobile number, city, and complete delivery address.", 400);
      }

      if (paymentMethod !== "COD" && paymentRefNorm.length >= 5) {
        const dupOrders = await db.queryCollection(SHOP_ORDERS_COLLECTION, {
          filters: [fieldFilter("paymentRefNorm", paymentRefNorm)],
          limit: 3
        }).catch(() => []);
        if (dupOrders.some(d => d.fields?.status !== "CANCELLED")) {
          return apiError("This Transaction ID (TID) has already been used on another order. Please double-check your payment receipt.", 409);
        }
      }

      const prod = await readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (!prod) return apiError("Product not found.", 404);
      if (prod.stockStatus === "OUT_OF_STOCK") return apiError("This product is currently out of stock.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${prod.shopId}`);
      if (!shop || shop.status !== "APPROVED") return apiError("This shop is not currently accepting orders.", 404);

      let unitPrice = Math.max(0, Math.round(Number(prod.price) || 0));
      let activeDealId = "";
      let activeDealPlan = "";
      try {
        const nowMs = Date.now();
        const dealRows = await db.queryCollection(DEALS_COLLECTION, {
          filters: [fieldFilter("productId", productId)],
          limit: 5
        });
        const liveDeal = dealRows.find(d => isDealCurrentlyActive(d.fields, nowMs) && Number(d.fields?.dealPrice) > 0 && Number(d.fields?.dealPrice) < unitPrice);
        if (liveDeal) {
          unitPrice = Math.round(Number(liveDeal.fields.dealPrice));
          activeDealId = uidFromDocument(liveDeal);
          activeDealPlan = String(liveDeal.fields.planId || "");
        }
      } catch { /* fall back to standard product price */ }

      const subtotal = unitPrice * quantity;
      const shopCfg = extractShopCheckoutConfig(shop);
      const deliveryFee = (shopCfg.deliveryFee === 0 || (shopCfg.freeDeliveryMin > 0 && subtotal >= shopCfg.freeDeliveryMin))
        ? 0
        : shopCfg.deliveryFee;
      const totalAmount = subtotal + deliveryFee;

      const orderId = `ord_${randomHex(8)}`;
      const orderCode = `WM-${randomHex(3).toUpperCase()}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        orderCode,
        status: "PENDING",
        paymentMethod,
        paymentStatus: paymentMethod === "COD" ? "COD_DUE" : (paymentRef ? "VERIFYING" : "AWAITING_PAYMENT"),
        paymentRef,
        paymentRefNorm,
        dealId: activeDealId,
        dealPlan: activeDealPlan,
        quantity,
        unitPrice,
        subtotal,
        deliveryFee,
        totalAmount,
        productId,
        productTitle: String(prod.title || "").slice(0, 120),
        productImageUrl: prod.imageMediaId ? `/api/public/media/${encodeURIComponent(prod.imageMediaId)}` : "",
        shopId: prod.shopId,
        shopOwnerUid: String(shop.ownerUid || ""),
        shopName: String(shop.name || "").slice(0, 100),
        shopCity: String(shop.city || "").slice(0, 60),
        shopWhatsapp: String(shop.whatsapp || "").slice(0, 20),
        buyerUid: uid,
        buyerName,
        buyerPhone,
        city,
        area,
        address,
        landmark,
        orderNote,
        selectedOptions: sanitizeSelectedOptions(body?.selectedOptions),
        variantSummary: buildVariantSummary(sanitizeSelectedOptions(body?.selectedOptions)),
        ...(deliveryLocation ? { deliveryLocation } : {}),
        referralCode,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${SHOP_ORDERS_COLLECTION}/${orderId}`, record);

      if (referralCode) {
        try {
          const rRows = await db.queryCollection(RESELLERS_COLLECTION, {
            filters: [fieldFilter("code", referralCode)],
            limit: 1
          });
          if (rRows.length) {
            const rUid = uidFromDocument(rRows[0]);
            const r = rRows[0].fields || {};
            const rStatus = r.status === "ACTIVE" ? "APPROVED" : r.status;
            let partnerDoc = null;
            if (r.referredByPartnerCode) {
              const pRows = await db.queryCollection(PARTNERS_COLLECTION, {
                filters: [fieldFilter("partnerCode", r.referredByPartnerCode)],
                limit: 1
              }).catch(() => []);
              if (pRows.length) partnerDoc = pRows[0].fields || null;
            }
            const samePhoneRows = buyerPhone
              ? await db.queryCollection(SHOP_ORDERS_COLLECTION, {
                  filters: [fieldFilter("buyerPhone", buyerPhone)],
                  limit: 10
                }).catch(() => [])
              : [];
            const priorSamePhoneOrderCount = samePhoneRows.filter(d => uidFromDocument(d) !== orderId).length;
            const fraud = evaluateReferralFraud({
              buyerUid: uid,
              buyerPhone,
              shopOwnerUid: shop.ownerUid || "",
              shopWhatsapp: shop.whatsapp || "",
              resellerUid: rUid,
              resellerPhone: r.phone || "",
              resellerPayoutNumber: r.payoutNumber || "",
              partnerUid: partnerDoc?.uid || "",
              partnerWhatsapp: partnerDoc?.whatsapp || "",
              partnerPayoutNumber: partnerDoc?.payoutNumber || "",
              priorSamePhoneOrderCount
            });
            if (fraud.flagRepeatPhone) {
              await notifyAdminSecurityAlert(db, {
                type: "ADMIN_REPEAT_ORDER_ALERT",
                title: "Ek Number Se Zyada Orders",
                message: `Phone ${buyerPhone} se ${fraud.samePhoneOrderCount} orders aa chuke hain (Order ${orderCode}, Code ${referralCode}). Check kar lein.`
              });
            }
            if (rStatus === "APPROVED" && !fraud.blockResellerCommission) {
              const perUnitBonus = Math.max(0, Math.round(Number(prod.resellerBonus) || 0));
              const commissionAmt = perUnitBonus > 0
                ? Math.min(perUnitBonus * quantity, Math.round(subtotal * 0.5))
                : Math.min(2000, Math.max(20, Math.round(subtotal * 0.05)));
              if (commissionAmt > 0) {
                const commId = `com_ord_${orderId}`;
                await db.setDocument(`${COMMISSIONS_COLLECTION}/${commId}`, {
                  kind: "ORDER_REFERRAL",
                  orderId,
                  orderCode,
                  productId,
                  productTitle: record.productTitle,
                  shopId: prod.shopId,
                  shopName: record.shopName,
                  resellerUid: rUid,
                  resellerCode: r.code || referralCode,
                  resellerName: r.displayName || "",
                  payoutNumber: r.payoutNumber || "",
                  amount: commissionAmt,
                  description: `Order ${orderCode}: ${record.productTitle} × ${quantity}`,
                  status: "PENDING",
                  ...(fraud.flagRepeatPhone ? { fraudFlag: "REPEAT_BUYER_PHONE", samePhoneOrderCount: fraud.samePhoneOrderCount } : {}),
                  createdAt: nowTs
                });
                const linkId = `lnk_${rUid.slice(0, 12)}_${productId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
                const linkDoc = await readDocument(db, `${RESELLER_LINKS_COLLECTION}/${linkId}`).catch(() => null);
                if (linkDoc) {
                  await db.updateDocument(`${RESELLER_LINKS_COLLECTION}/${linkId}`, {
                    ordersCount: (Number(linkDoc.ordersCount) || 0) + 1,
                    totalSales: (Number(linkDoc.totalSales) || 0) + subtotal,
                    updatedAt: nowTs
                  }).catch(() => {});
                }
                await addNotification(db, {
                  uid: rUid,
                  type: "REFERRAL_ORDER_PENDING",
                  title: `Referral Order ${orderCode}: Rs. ${commissionAmt.toLocaleString()} Pending`,
                  message: `Someone ordered ${quantity}× ${record.productTitle} using your link! Rs. ${commissionAmt.toLocaleString()} moves to your Available Balance when delivered.`
                });
                if (r.referredByPartnerCode && !fraud.blockPartnerCommission) {
                  const partnerShare = Math.round(commissionAmt * (PARTNER_TEAM_COMMISSION_PCT / 100));
                  if (partnerShare > 0) {
                    await creditPartnerCommission(db, {
                      commId: `pcom_ord_${orderId}`,
                      partnerCode: r.referredByPartnerCode,
                      excludeUid: uid,
                      kind: "TEAM_SHARE",
                      amount: partnerShare,
                      status: "PENDING",
                      description: `Team 10% (${r.displayName || "Reseller"} · ${orderCode})`,
                      shopId: prod.shopId,
                      shopName: record.shopName,
                      resellerUid: rUid,
                      resellerName: r.displayName || "",
                      orderId,
                      orderCode
                    }).catch(() => {});
                  }
                }
              }
            }
          }
        } catch { /* non-fatal */ }
      }

      if (shop.ownerUid) {
        await addNotification(db, {
          uid: shop.ownerUid,
          type: "NEW_SHOP_ORDER",
          title: `New Order ${orderCode}: Rs. ${totalAmount.toLocaleString()}`,
          message: `${buyerName} (${city}) ordered ${quantity}× ${record.productTitle} via ${paymentMethod === "COD" ? "Cash on Delivery" : paymentMethod.replace("ONLINE_", "")}.`
        });
      }

      return json({ ok: true, order: serializeOrder(orderId, record) }, 201);
    } catch (e) {
      cleanError(e, "Create order");
      return apiError("Could not place order right now. Please try again.");
    }
  });

  register("GET", "/api/my/orders", "auth", async ({ authUser, db }) => {
    try {
      const rows = await db.queryCollection(SHOP_ORDERS_COLLECTION, {
        filters: [fieldFilter("buyerUid", authUser.uid)],
        limit: 60
      });
      const orders = rows
        .map(d => serializeOrder(uidFromDocument(d), d.fields))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, orders });
    } catch (e) {
      cleanError(e, "My orders");
      return apiError("Could not load your orders.");
    }
  });

  register("GET", "/api/my/shops/:shopId/orders", "auth", async ({ authUser, params, db, env }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      const adminOk = await isOwnerOrAdmin(authUser, db, env);
      if (shop.ownerUid !== authUser.uid && !adminOk) {
        return apiError("Not authorized to view orders for this shop.", 403);
      }
      const rows = await db.queryCollection(SHOP_ORDERS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 100
      });
      const orders = rows
        .map(d => serializeOrder(uidFromDocument(d), d.fields))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, orders });
    } catch (e) {
      cleanError(e, "Shop orders");
      return apiError("Could not load shop orders.");
    }
  });

  register("GET", "/api/my/shops/:shopId/commission-due", "auth", async ({ authUser, params, db, env }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      const adminOk = await isOwnerOrAdmin(authUser, db, env);
      if (shop.ownerUid !== authUser.uid && !adminOk) {
        return apiError("Not authorized to view commission dues for this shop.", 403);
      }
      const [commRows, setRows] = await Promise.all([
        db.queryCollection(COMMISSIONS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 250 }),
        db.queryCollection(SHOP_SETTLEMENTS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 100 }).catch(() => [])
      ]);
      const commissions = commRows.map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt) }));
      const settlements = setRows
        .map(d => serializeSettlement(uidFromDocument(d), d.fields))
        .sort((a, b) => b.createdAt - a.createdAt);
      const summary = computeShopCommissionSummary(commissions, settlements);
      return json({ ok: true, summary, settlements, paymentDetails: SADAPAY_DETAILS });
    } catch (e) {
      cleanError(e, "Shop commission due");
      return apiError("Could not load commission dues.");
    }
  });

  register("POST", "/api/my/shops/:shopId/commission-settlements", "auth", async ({ request, env, authUser, params, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 12, 15 * 60 * 1000, "commission-settlement");
      if (lim) return lim;
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      if (shop.ownerUid !== authUser.uid) {
        return apiError("Only the shop owner can submit commission payment TID.", 403);
      }
      if (String(shop.status || "").toUpperCase() !== "APPROVED") {
        return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai.", 403);
      }
      const [commRows, setRows] = await Promise.all([
        db.queryCollection(COMMISSIONS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 250 }),
        db.queryCollection(SHOP_SETTLEMENTS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 100 }).catch(() => [])
      ]);
      const commissions = commRows.map(d => ({ id: uidFromDocument(d), ...d.fields, createdAt: tsMs(d.fields?.createdAt) }));
      const existingSettlements = setRows.map(d => serializeSettlement(uidFromDocument(d), d.fields));
      const currentSummary = computeShopCommissionSummary(commissions, existingSettlements);

      const validated = validateSettlementInput({
        amount: body?.amount,
        tid: body?.tid,
        paymentMethod: body?.paymentMethod,
        remainingDue: currentSummary.remainingDue
      });
      if (!validated.ok) return apiError(validated.error, 400);

      if (await isDuplicateTid(db, validated.value.tidNormalized)) {
        return apiError("Yeh Transaction ID (TID) pehle hi use ho chuka hai. Sahi payment receipt check karein.", 409);
      }

      const note = text(body?.note, 0, 200) || "";
      const settlementId = `set_${randomHex(8)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        shopId,
        shopName: String(shop.name || "").slice(0, 100),
        ownerUid: authUser.uid,
        amount: validated.value.amount,
        paymentMethod: validated.value.paymentMethod,
        tid: validated.value.tid,
        tidNormalized: validated.value.tidNormalized,
        note,
        status: "PENDING_ADMIN",
        adminNote: "",
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${SHOP_SETTLEMENTS_COLLECTION}/${settlementId}`, record);
      await notifyAdminSecurityAlert(db, {
        type: "ADMIN_COMMISSION_SETTLEMENT",
        title: `Commission Payment TID: Rs. ${record.amount.toLocaleString()}`,
        message: `${record.shopName} ne ${record.paymentMethod} TID (${record.tid}) submit kiya hai. Admin → Partners mein check kar ke approve karein.`
      }).catch(() => {});

      const serialized = serializeSettlement(settlementId, record);
      return json({
        ok: true,
        settlement: serialized,
        summary: computeShopCommissionSummary(commissions, [serialized, ...existingSettlements])
      }, 201);
    } catch (e) {
      cleanError(e, "Submit commission settlement");
      return apiError("Could not submit payment TID right now.");
    }
  });

  register("POST", "/api/admin/commission-settlements/:id/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid settlement id.", 400);
      if (action !== "approve" && action !== "reject") return apiError("Invalid action.", 400);
      const data = await readDocument(db, `${SHOP_SETTLEMENTS_COLLECTION}/${id}`);
      if (!data) return apiError("Settlement record not found.", 404);
      const adminNote = text(body?.note, 0, 250) || "";
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());

      if (action === "approve") {
        if (await isDuplicateTid(db, String(data.tidNormalized || normalizeTid(data.tid)), id)) {
          return apiError("Duplicate TID detected — cannot approve.", 409);
        }
        await db.updateDocument(`${SHOP_SETTLEMENTS_COLLECTION}/${id}`, {
          status: "APPROVED", adminNote, reviewedAt: nowTs, reviewedBy: admin.uid, updatedAt: nowTs
        });
        if (data.ownerUid) {
          await addNotification(db, {
            uid: data.ownerUid,
            type: "COMMISSION_SETTLEMENT_APPROVED",
            title: `Commission Payment Confirmed: Rs. ${Number(data.amount || 0).toLocaleString()}`,
            message: `Aap ka ${data.paymentMethod} TID (${data.tid}) ${data.shopName} ke liye verify ho gaya hai.`
          });
        }
        await writeLog(db, admin, "COMMISSION_SETTLEMENT_APPROVE", "settlement", id, `${data.shopName} Rs.${data.amount}`);
        return json({ ok: true, status: "APPROVED" });
      }

      await db.updateDocument(`${SHOP_SETTLEMENTS_COLLECTION}/${id}`, {
        status: "REJECTED", adminNote, reviewedAt: nowTs, reviewedBy: admin.uid, updatedAt: nowTs
      });
      if (data.ownerUid) {
        await addNotification(db, {
          uid: data.ownerUid,
          type: "COMMISSION_SETTLEMENT_REJECTED",
          title: `Commission TID Rejected: Rs. ${Number(data.amount || 0).toLocaleString()}`,
          message: `Aap ka ${data.paymentMethod} TID (${data.tid}) verify nahi ho saka.${adminNote ? ` Reason: ${adminNote}` : ""} Dobara sahi TID bhejein.`
        });
      }
      await writeLog(db, admin, "COMMISSION_SETTLEMENT_REJECT", "settlement", id, `${data.shopName} Rs.${data.amount}`);
      return json({ ok: true, status: "REJECTED" });
    } catch (e) {
      cleanError(e, "Admin commission settlement action");
      return apiError("Could not update settlement.");
    }
  });

  // ---------- Manual-Payout Ledger System (Cloudflare Worker Parity) ----------
  const LEDGER_CLAIMS_COLLECTION = "partner_onboarding_claims";
  const SHOP_WALLETS_COLLECTION = "shop_commission_wallets";
  const SHOP_TOPUPS_COLLECTION = "shop_wallet_topups";
  const RESELLER_ORDERS_COLLECTION = "reseller_orders";
  const USER_WALLETS_COLLECTION = "user_wallets";
  const PAYOUT_REQUESTS_COLLECTION = "payout_requests";

  const sClaim = (id, d = {}) => ({
    id,
    shop_id: String(d.shop_id || ""),
    shop_name: String(d.shop_name || ""),
    partner_id: String(d.partner_id || ""),
    partner_name: String(d.partner_name || ""),
    partner_payout_number: String(d.partner_payout_number || ""),
    fee_paid_pkr: Math.max(0, Math.round(Number(d.fee_paid_pkr) || 0)),
    partner_commission_pkr: Math.max(0, Math.round(Number(d.partner_commission_pkr) || 0)),
    platform_share_pkr: Math.max(0, Math.round(Number(d.platform_share_pkr) || 0)),
    payment_tid: String(d.payment_tid || ""),
    payment_method: String(d.payment_method || "JazzCash"),
    status: String(d.status || "pending_approval"),
    payout_tid: d.payout_tid || null,
    created_at: tsMs(d.created_at),
    approved_at: tsMs(d.approved_at),
    paid_at: tsMs(d.paid_at)
  });
  const sShopWallet = (shopId, d = {}) => {
    const base = { ...emptyShopWallet(shopId), ...d, shop_id: shopId };
    return {
      shop_id: shopId,
      prepaid_balance_pkr: Math.max(0, Math.round(Number(base.prepaid_balance_pkr) || 0)),
      reserved_pkr: Math.max(0, Math.round(Number(base.reserved_pkr) || 0)),
      spendable_pkr: computeSpendableShopBalance(base),
      reseller_opt_in: Boolean(base.reseller_opt_in),
      reseller_orders_enabled: Boolean(base.reseller_orders_enabled),
      shop_name: String(d.shop_name || "")
    };
  };
  const sTopup = (id, d = {}) => ({
    id,
    shop_id: String(d.shop_id || ""),
    shop_name: String(d.shop_name || ""),
    amount_pkr: Math.max(0, Math.round(Number(d.amount_pkr) || 0)),
    payment_tid: String(d.payment_tid || ""),
    payment_method: String(d.payment_method || "JazzCash"),
    status: String(d.status || "pending"),
    created_at: tsMs(d.created_at),
    approved_at: tsMs(d.approved_at)
  });
  const sResellerOrder = (id, d = {}) => ({
    id,
    order_id: String(d.order_id || id),
    shop_id: String(d.shop_id || ""),
    shop_name: String(d.shop_name || ""),
    reseller_id: String(d.reseller_id || ""),
    reseller_name: String(d.reseller_name || ""),
    product_id: String(d.product_id || ""),
    product_title: String(d.product_title || ""),
    base_price_pkr: Math.max(0, Math.round(Number(d.base_price_pkr) || 0)),
    resell_price_pkr: Math.max(0, Math.round(Number(d.resell_price_pkr) || 0)),
    margin_pkr: Math.max(0, Math.round(Number(d.margin_pkr) || 0)),
    delivery_type: "shop_self_delivery_cod",
    buyer_name: String(d.buyer_name || ""),
    buyer_phone: String(d.buyer_phone || ""),
    buyer_address: String(d.buyer_address || ""),
    status: String(d.status || "pending_delivery"),
    created_at: tsMs(d.created_at),
    delivered_at: tsMs(d.delivered_at),
    settle_after: tsMs(d.settle_after),
    settled_at: tsMs(d.settled_at)
  });
  const sUserWallet = (id, d = {}) => ({
    id,
    user_id: String(d.user_id || ""),
    role: String(d.role || "reseller"),
    display_name: String(d.display_name || ""),
    payout_method: String(d.payout_method || "JazzCash"),
    payout_number: String(d.payout_number || ""),
    pending_pkr: Math.max(0, Math.round(Number(d.pending_pkr) || 0)),
    available_pkr: Math.max(0, Math.round(Number(d.available_pkr) || 0)),
    total_paid_pkr: Math.max(0, Math.round(Number(d.total_paid_pkr) || 0))
  });
  const sPayoutReq = (id, d = {}) => ({
    id,
    user_id: String(d.user_id || ""),
    user_name: String(d.user_name || ""),
    role: String(d.role || "reseller"),
    amount_pkr: Math.max(0, Math.round(Number(d.amount_pkr) || 0)),
    payout_method: String(d.payout_method || "JazzCash"),
    payout_number: String(d.payout_number || ""),
    status: String(d.status || "requested"),
    paid_tid: d.paid_tid || null,
    admin_note: String(d.admin_note || ""),
    requested_at: tsMs(d.requested_at),
    paid_at: tsMs(d.paid_at)
  });

  async function isLedgerTidUsed(db, tidNorm, excludeId = "") {
    if (!tidNorm || tidNorm.length < 5) return false;
    try {
      const [claimRows, topupRows, legacyDup] = await Promise.all([
        db.queryCollection(LEDGER_CLAIMS_COLLECTION, { filters: [fieldFilter("payment_tid_norm", tidNorm)], limit: 5 }).catch(() => []),
        db.queryCollection(SHOP_TOPUPS_COLLECTION, { filters: [fieldFilter("payment_tid_norm", tidNorm)], limit: 5 }).catch(() => []),
        isDuplicateTid(db, tidNorm, excludeId)
      ]);
      if (legacyDup) return true;
      if (claimRows.some(d => uidFromDocument(d) !== excludeId && d.fields?.status !== "rejected")) return true;
      if (topupRows.some(d => uidFromDocument(d) !== excludeId && d.fields?.status !== "rejected")) return true;
    } catch { /* fail soft */ }
    return false;
  }

  register("GET", "/api/ledger/my-summary", "auth", async ({ authUser, db }) => {
    try {
      const uid = authUser.uid;
      const pWalletId = ledgerWalletDocId("partner", uid);
      const rWalletId = ledgerWalletDocId("reseller", uid);
      const [pw, rw, prRows, cRows, roRows, swRows] = await Promise.all([
        readDocument(db, `${USER_WALLETS_COLLECTION}/${pWalletId}`),
        readDocument(db, `${USER_WALLETS_COLLECTION}/${rWalletId}`),
        db.queryCollection(PAYOUT_REQUESTS_COLLECTION, { filters: [fieldFilter("user_id", uid)], limit: 60 }).catch(() => []),
        db.queryCollection(LEDGER_CLAIMS_COLLECTION, { filters: [fieldFilter("partner_id", uid)], limit: 60 }).catch(() => []),
        db.queryCollection(RESELLER_ORDERS_COLLECTION, { filters: [fieldFilter("reseller_id", uid)], limit: 80 }).catch(() => []),
        db.queryCollection(SHOP_WALLETS_COLLECTION, { limit: 250 }).catch(() => [])
      ]);
      const activeResellerShopIds = swRows
        .filter(d => isShopWalletResellerActive(d.fields))
        .map(d => uidFromDocument(d));
      return json({
        ok: true,
        manualAccount: MANUAL_PAYOUT_ACCOUNT,
        partnerWallet: sUserWallet(pWalletId, pw || emptyUserWallet(uid, "partner")),
        resellerWallet: sUserWallet(rWalletId, rw || emptyUserWallet(uid, "reseller")),
        payoutRequests: prRows.map(d => sPayoutReq(uidFromDocument(d), d.fields)).sort((a, b) => b.requested_at - a.requested_at),
        onboardingClaims: cRows.map(d => sClaim(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at),
        resellerOrders: roRows.map(d => sResellerOrder(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at),
        activeResellerShopIds
      });
    } catch (e) {
      cleanError(e, "Ledger my summary");
      return apiError("Could not load payout ledger summary.");
    }
  });

  register("POST", "/api/ledger/onboarding-claims", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 20, 15 * 60 * 1000, "manual-ledger-submit");
      if (lim) return lim;
      const validated = validateOnboardingClaimInput({
        shopId: body?.shop_id ?? body?.shopId,
        paymentTid: body?.payment_tid ?? body?.paymentTid,
        paymentMethod: body?.payment_method ?? body?.paymentMethod,
        feePaidPkr: body?.fee_paid_pkr ?? body?.feePaidPkr
      });
      if (!validated.ok) return apiError(validated.error, 400);
      const shopId = validated.value.shop_id;
      if (!POST_ID.test(shopId)) return apiError("Invalid shop ID.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      if (await isLedgerTidUsed(db, validated.value.payment_tid_norm)) {
        return apiError("This payment TID has already been submitted. Duplicate TIDs are not allowed.", 409);
      }

      let partnerId = "";
      let partnerName = "";
      let partnerPayoutNumber = "";
      const partnerCode = String(body?.partner_code || body?.partnerCode || "").trim().toUpperCase();
      if (partnerCode) {
        const pRows = await db.queryCollection(PARTNERS_COLLECTION, { filters: [fieldFilter("partnerCode", partnerCode)], limit: 1 }).catch(() => []);
        if (pRows.length) {
          const pd = pRows[0].fields || {};
          partnerId = String(pd.uid || uidFromDocument(pRows[0]) || "");
          partnerName = String(pd.name || pd.shopName || "");
          partnerPayoutNumber = String(pd.payoutNumber || pd.whatsapp || "");
        }
      }
      if (!partnerId && authUser.uid !== shop.ownerUid) {
        const myRows = await db.queryCollection(PARTNERS_COLLECTION, { filters: [fieldFilter("uid", authUser.uid)], limit: 1 }).catch(() => []);
        if (myRows.length) {
          const pd = myRows[0].fields || {};
          partnerId = authUser.uid;
          partnerName = String(pd.name || authUser.displayName || "");
          partnerPayoutNumber = String(pd.payoutNumber || pd.whatsapp || "");
        }
      }
      if (body?.partner_payout_number && !partnerPayoutNumber) {
        partnerPayoutNumber = normalizePkWhatsapp(body.partner_payout_number) || "";
      }
      if (!partnerId && shop.ownerUid !== authUser.uid) {
        return apiError("Only the shop owner or a registered partner can submit this onboarding claim.", 403);
      }
      const claimId = `clm_${randomHex(8)}`;
      const hasPartner = Boolean(partnerId);
      const record = {
        shop_id: shopId,
        shop_name: String(shop.name || "").slice(0, 100),
        submitted_by_uid: authUser.uid,
        partner_id: partnerId,
        partner_name: partnerName.slice(0, 100),
        partner_payout_number: partnerPayoutNumber.slice(0, 20),
        fee_paid_pkr: validated.value.fee_paid_pkr,
        partner_commission_pkr: hasPartner ? validated.value.partner_commission_pkr : 0,
        platform_share_pkr: hasPartner ? validated.value.platform_share_pkr : validated.value.fee_paid_pkr,
        payment_tid: validated.value.payment_tid,
        payment_tid_norm: validated.value.payment_tid_norm,
        payment_method: validated.value.payment_method,
        status: "pending_approval",
        payout_tid: null,
        created_at: FirestoreTimestamp.fromMillis(Date.now()),
        approved_at: null,
        paid_at: null
      };
      await db.setDocument(`${LEDGER_CLAIMS_COLLECTION}/${claimId}`, record);
      return json({ ok: true, claim: sClaim(claimId, record) }, 201);
    } catch (e) {
      cleanError(e, "Onboarding claim");
      return apiError("Could not submit onboarding claim.");
    }
  });

  register("GET", "/api/my/shops/:shopId/commission-wallet", "auth", async ({ authUser, params, db, env }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop ID.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      const adminOk = await isOwnerOrAdmin(authUser, db, env);
      if (shop.ownerUid !== authUser.uid && !adminOk) return apiError("Not authorized to view this shop commission wallet.", 403);
      const [wallet, topRows, roRows, clmRows] = await Promise.all([
        readDocument(db, `${SHOP_WALLETS_COLLECTION}/${shopId}`),
        db.queryCollection(SHOP_TOPUPS_COLLECTION, { filters: [fieldFilter("shop_id", shopId)], limit: 50 }).catch(() => []),
        db.queryCollection(RESELLER_ORDERS_COLLECTION, { filters: [fieldFilter("shop_id", shopId)], limit: 80 }).catch(() => []),
        db.queryCollection(LEDGER_CLAIMS_COLLECTION, { filters: [fieldFilter("shop_id", shopId)], limit: 20 }).catch(() => [])
      ]);
      return json({
        ok: true,
        manualAccount: MANUAL_PAYOUT_ACCOUNT,
        wallet: sShopWallet(shopId, wallet || { shop_name: shop.name }),
        topups: topRows.map(d => sTopup(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at),
        resellerOrders: roRows.map(d => sResellerOrder(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at),
        onboardingClaims: clmRows.map(d => sClaim(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at)
      });
    } catch (e) {
      cleanError(e, "Shop commission wallet");
      return apiError("Could not load shop commission wallet.");
    }
  });

  register("POST", "/api/my/shops/:shopId/wallet-topups", "auth", async ({ request, env, authUser, params, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 20, 15 * 60 * 1000, "manual-ledger-submit");
      if (lim) return lim;
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop ID.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      if (shop.ownerUid !== authUser.uid) return apiError("Only the shop owner can submit a wallet top-up.", 403);
      const validated = validateWalletTopupInput({
        amountPkr: body?.amount_pkr ?? body?.amountPkr,
        paymentTid: body?.payment_tid ?? body?.paymentTid,
        paymentMethod: body?.payment_method ?? body?.paymentMethod
      });
      if (!validated.ok) return apiError(validated.error, 400);
      const existingTopups = await db.queryCollection(SHOP_TOPUPS_COLLECTION, { filters: [fieldFilter("shop_id", shopId)], limit: 30 }).catch(() => []);
      if (existingTopups.some(d => String(d.fields?.status || "").toLowerCase() === "pending")) {
        return apiError("A deposit is already pending admin approval for this shop. Please wait before submitting another TID.", 409);
      }
      if (await isLedgerTidUsed(db, validated.value.payment_tid_norm)) {
        return apiError("This payment TID has already been used. Please double-check your receipt.", 409);
      }
      const topupId = `top_${randomHex(8)}`;
      const record = {
        shop_id: shopId,
        shop_name: String(shop.name || "").slice(0, 100),
        owner_uid: authUser.uid,
        amount_pkr: validated.value.amount_pkr,
        payment_tid: validated.value.payment_tid,
        payment_tid_norm: validated.value.payment_tid_norm,
        payment_method: validated.value.payment_method,
        status: "pending",
        created_at: FirestoreTimestamp.fromMillis(Date.now()),
        approved_at: null
      };
      await db.setDocument(`${SHOP_TOPUPS_COLLECTION}/${topupId}`, record);
      return json({ ok: true, topup: sTopup(topupId, record) }, 201);
    } catch (e) {
      cleanError(e, "Wallet topup");
      return apiError("Could not submit wallet top-up.");
    }
  });

  register("POST", "/api/my/shops/:shopId/reseller-toggle", "auth", async ({ authUser, params, body, db, env }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop ID.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      const adminOk = await isOwnerOrAdmin(authUser, db, env);
      if (shop.ownerUid !== authUser.uid && !adminOk) return apiError("Only the shop owner can change Allow Resellers.", 403);
      const rawEnabled = body?.enabled ?? body?.reseller_opt_in;
      if (typeof rawEnabled !== "boolean") return apiError("Please specify enabled as true or false.", 400);
      const current = (await readDocument(db, `${SHOP_WALLETS_COLLECTION}/${shopId}`)) || emptyShopWallet(shopId);
      const toggled = applyResellerOptInToggle({ ...emptyShopWallet(shopId), ...current }, rawEnabled);
      if (!toggled.ok) return apiError(toggled.error, 400);
      await db.setDocument(`${SHOP_WALLETS_COLLECTION}/${shopId}`, { ...toggled.shopWallet, shop_name: shop.name || "" });
      return json({ ok: true, wallet: sShopWallet(shopId, toggled.shopWallet) });
    } catch (e) {
      cleanError(e, "Reseller toggle");
      return apiError("Could not update Allow Resellers setting.");
    }
  });

  register("POST", "/api/ledger/reseller-orders", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 20, 15 * 60 * 1000, "manual-ledger-submit");
      if (lim) return lim;
      const shopId = String(body?.shop_id || body?.shopId || "").trim();
      const productId = String(body?.product_id || body?.productId || "").trim();
      if (!POST_ID.test(shopId) || !POST_ID.test(productId)) return apiError("Invalid shop or product ID.", 400);
      const [shop, prod] = await Promise.all([
        readDocument(db, `${SHOPS_COLLECTION}/${shopId}`),
        readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`)
      ]);
      if (!shop) return apiError("Shop not found.", 404);
      if (!prod) return apiError("Product not found.", 404);
      if (prod.shopId !== shopId) return apiError("Product does not belong to this shop.", 400);
      if (shop.ownerUid === authUser.uid) return apiError("Shop owners cannot place reseller COD orders on their own shop.", 400);

      const swExisting = (await readDocument(db, `${SHOP_WALLETS_COLLECTION}/${shopId}`)) || emptyShopWallet(shopId);
      const check = validateResellerCodOrderInput({
        basePricePkr: Math.max(0, Math.round(Number(prod.price) || 0)),
        resellPricePkr: body?.resell_price_pkr ?? body?.resellPricePkr,
        shopWallet: swExisting
      });
      if (!check.ok) return apiError(check.error, 400);

      const rwId = ledgerWalletDocId("reseller", authUser.uid);
      const rwExisting = (await readDocument(db, `${USER_WALLETS_COLLECTION}/${rwId}`)) || emptyUserWallet(authUser.uid, "reseller");
      const updated = applyResellerOrderReserve(swExisting, rwExisting, check.value.margin_pkr);
      const roId = `rord_${randomHex(8)}`;
      const record = {
        order_id: String(body?.order_id || `RO-${randomHex(3).toUpperCase()}`).slice(0, 60),
        shop_id: shopId,
        shop_name: String(shop.name || "").slice(0, 100),
        reseller_id: authUser.uid,
        reseller_name: String(authUser.displayName || authUser.email || "Reseller").slice(0, 100),
        product_id: productId,
        product_title: String(prod.title || "").slice(0, 120),
        base_price_pkr: check.value.base_price_pkr,
        resell_price_pkr: check.value.resell_price_pkr,
        margin_pkr: check.value.margin_pkr,
        delivery_type: "shop_self_delivery_cod",
        buyer_name: text(body?.buyer_name || body?.buyerName, 0, 80) || "",
        buyer_phone: normalizePkWhatsapp(body?.buyer_phone || body?.buyerPhone) || "",
        buyer_address: text(body?.buyer_address || body?.buyerAddress, 0, 260) || "",
        status: "pending_delivery",
        created_at: FirestoreTimestamp.fromMillis(Date.now()),
        delivered_at: null,
        settle_after: null,
        settled_at: null
      };
      await Promise.all([
        db.setDocument(`${SHOP_WALLETS_COLLECTION}/${shopId}`, { ...updated.shopWallet, shop_name: record.shop_name }),
        db.setDocument(`${USER_WALLETS_COLLECTION}/${rwId}`, { ...updated.resellerWallet, display_name: record.reseller_name }),
        db.setDocument(`${RESELLER_ORDERS_COLLECTION}/${roId}`, record)
      ]);
      return json({ ok: true, resellerOrder: sResellerOrder(roId, record), shopWallet: sShopWallet(shopId, updated.shopWallet) }, 201);
    } catch (e) {
      cleanError(e, "Reseller COD order");
      return apiError("Could not create reseller COD order.");
    }
  });

  register("POST", "/api/ledger/payout-requests", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 20, 15 * 60 * 1000, "manual-ledger-submit");
      if (lim) return lim;
      const uid = authUser.uid;
      const role = String(body?.role || "reseller").toLowerCase() === "partner" ? "partner" : "reseller";
      const walletId = ledgerWalletDocId(role, uid);
      const [walletRaw, prRows] = await Promise.all([
        readDocument(db, `${USER_WALLETS_COLLECTION}/${walletId}`),
        db.queryCollection(PAYOUT_REQUESTS_COLLECTION, { filters: [fieldFilter("user_id", uid)], limit: 30 }).catch(() => [])
      ]);
      const wallet = walletRaw ? { ...emptyUserWallet(uid, role), ...walletRaw } : emptyUserWallet(uid, role);
      const alreadyRequested = prRows
        .map(d => d.fields || {})
        .filter(d => d.role === role && d.status === "requested")
        .reduce((sum, d) => sum + Math.max(0, Math.round(Number(d.amount_pkr) || 0)), 0);
      const check = validatePayoutRequestInput({
        role,
        amountPkr: body?.amount_pkr ?? body?.amountPkr,
        availablePkr: Math.max(0, (Number(wallet.available_pkr) || 0) - alreadyRequested),
        payoutMethod: body?.payout_method ?? body?.payoutMethod ?? wallet.payout_method,
        payoutNumber: body?.payout_number ?? body?.payoutNumber ?? wallet.payout_number
      });
      if (!check.ok) return apiError(check.error, 400);
      const reqId = `po_${randomHex(8)}`;
      const record = {
        user_id: uid,
        user_name: String(authUser.displayName || authUser.email || role).slice(0, 100),
        role: check.value.role,
        amount_pkr: check.value.amount_pkr,
        payout_method: check.value.payout_method,
        payout_number: check.value.payout_number,
        status: "requested",
        paid_tid: null,
        admin_note: "",
        requested_at: FirestoreTimestamp.fromMillis(Date.now()),
        paid_at: null
      };
      await Promise.all([
        db.setDocument(`${USER_WALLETS_COLLECTION}/${walletId}`, { ...wallet, payout_method: check.value.payout_method, payout_number: check.value.payout_number, display_name: record.user_name }),
        db.setDocument(`${PAYOUT_REQUESTS_COLLECTION}/${reqId}`, record)
      ]);
      return json({ ok: true, payoutRequest: sPayoutReq(reqId, record) }, 201);
    } catch (e) {
      cleanError(e, "Payout request");
      return apiError("Could not submit payout request.");
    }
  });

  register("GET", "/api/admin/payout-ledger", "admin", async ({ db }) => {
    try {
      const [cRows, swRows, tRows, roRows, uwRows, prRows] = await Promise.all([
        db.queryCollection(LEDGER_CLAIMS_COLLECTION, { limit: 200 }).catch(() => []),
        db.queryCollection(SHOP_WALLETS_COLLECTION, { limit: 200 }).catch(() => []),
        db.queryCollection(SHOP_TOPUPS_COLLECTION, { limit: 200 }).catch(() => []),
        db.queryCollection(RESELLER_ORDERS_COLLECTION, { limit: 250 }).catch(() => []),
        db.queryCollection(USER_WALLETS_COLLECTION, { limit: 250 }).catch(() => []),
        db.queryCollection(PAYOUT_REQUESTS_COLLECTION, { limit: 250 }).catch(() => [])
      ]);
      const claims = cRows.map(d => sClaim(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at);
      const shopWallets = swRows.map(d => sShopWallet(uidFromDocument(d), d.fields));
      const topups = tRows.map(d => sTopup(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at);
      const resellerOrders = roRows.map(d => sResellerOrder(uidFromDocument(d), d.fields)).sort((a, b) => b.created_at - a.created_at);
      const userWallets = uwRows.map(d => sUserWallet(uidFromDocument(d), d.fields));
      const payoutRequests = prRows.map(d => sPayoutReq(uidFromDocument(d), d.fields)).sort((a, b) => b.requested_at - a.requested_at);
      return json({
        ok: true,
        manualAccount: MANUAL_PAYOUT_ACCOUNT,
        claims, shopWallets, topups, resellerOrders, userWallets, payoutRequests,
        summary: {
          pendingClaims: claims.filter(c => c.status === "pending_approval").length,
          pendingTopups: topups.filter(t => t.status === "pending").length,
          pendingOrders: resellerOrders.filter(o => o.status === "pending_delivery" || o.status === "delivered_hold").length,
          pendingPayouts: payoutRequests.filter(p => p.status === "requested").length,
          platformSharePkr: claims.filter(c => c.status === "approved_unpaid" || c.status === "paid").reduce((s, c) => s + c.platform_share_pkr, 0),
          totalPaidPkr: payoutRequests.filter(p => p.status === "paid").reduce((s, p) => s + p.amount_pkr, 0)
        }
      });
    } catch (e) {
      cleanError(e, "Admin payout ledger");
      return apiError("Could not load payout ledger.");
    }
  });

  register("POST", "/api/admin/onboarding-claims/:id/:action", "admin", async ({ admin, params, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid claim ID.", 400);
      if (action !== "approve" && action !== "reject") return apiError("Invalid action.", 400);
      const claim = await readDocument(db, `${LEDGER_CLAIMS_COLLECTION}/${id}`);
      if (!claim) return apiError("Onboarding claim not found.", 404);
      if (action === "reject") {
        await db.updateDocument(`${LEDGER_CLAIMS_COLLECTION}/${id}`, { status: "rejected", approved_at: null });
        await writeLog(db, admin, "ONBOARDING_CLAIM_REJECT", "claim", id, claim.shop_name || "");
        return json({ ok: true, status: "rejected" });
      }
      const wId = claim.partner_id ? ledgerWalletDocId("partner", claim.partner_id) : "";
      const wExisting = wId ? await readDocument(db, `${USER_WALLETS_COLLECTION}/${wId}`) : null;
      const nowMs = Date.now();
      const resApp = applyClaimApproval(claim, wExisting, nowMs);
      if (resApp.ok === false) return apiError(resApp.error, 400);
      if (!resApp.alreadyProcessed) {
        await db.updateDocument(`${LEDGER_CLAIMS_COLLECTION}/${id}`, {
          fee_paid_pkr: resApp.claim.fee_paid_pkr,
          partner_commission_pkr: resApp.claim.partner_commission_pkr,
          platform_share_pkr: resApp.claim.platform_share_pkr,
          status: "approved_unpaid",
          approved_at: FirestoreTimestamp.fromMillis(nowMs)
        });
        if (wId && resApp.wallet) {
          await db.setDocument(`${USER_WALLETS_COLLECTION}/${wId}`, { ...resApp.wallet, display_name: claim.partner_name || "Partner" });
        }
        await writeLog(db, admin, "ONBOARDING_CLAIM_APPROVE", "claim", id, `${resApp.claim.shop_name} +Rs.${resApp.claim.partner_commission_pkr}`);
      }
      return json({ ok: true, alreadyProcessed: Boolean(resApp.alreadyProcessed), claim: sClaim(id, resApp.claim) });
    } catch (e) {
      cleanError(e, "Admin onboarding claim action");
      return apiError("Could not update onboarding claim.");
    }
  });

  register("POST", "/api/admin/wallet-topups/:id/:action", "admin", async ({ admin, params, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid top-up ID.", 400);
      if (action !== "approve" && action !== "reject") return apiError("Invalid action.", 400);
      const topup = await readDocument(db, `${SHOP_TOPUPS_COLLECTION}/${id}`);
      if (!topup) return apiError("Top-up not found.", 404);
      if (action === "reject") {
        await db.updateDocument(`${SHOP_TOPUPS_COLLECTION}/${id}`, { status: "rejected" });
        await writeLog(db, admin, "SHOP_TOPUP_REJECT", "topup", id, topup.shop_name || "");
        return json({ ok: true, status: "rejected" });
      }
      const swExisting = (await readDocument(db, `${SHOP_WALLETS_COLLECTION}/${topup.shop_id}`)) || emptyShopWallet(topup.shop_id);
      const nowMs = Date.now();
      const resApp = applyTopupApproval(topup, swExisting, nowMs);
      if (resApp.ok === false) return apiError(resApp.error, 400);
      if (!resApp.alreadyProcessed) {
        await Promise.all([
          db.updateDocument(`${SHOP_TOPUPS_COLLECTION}/${id}`, { status: "approved", approved_at: FirestoreTimestamp.fromMillis(nowMs) }),
          db.setDocument(`${SHOP_WALLETS_COLLECTION}/${topup.shop_id}`, { ...resApp.shopWallet, shop_name: topup.shop_name || "" })
        ]);
        await writeLog(db, admin, "SHOP_TOPUP_APPROVE", "topup", id, `${resApp.topup.shop_name} +Rs.${resApp.topup.amount_pkr}`);
      }
      return json({ ok: true, alreadyProcessed: Boolean(resApp.alreadyProcessed), topup: sTopup(id, resApp.topup), shopWallet: sShopWallet(topup.shop_id, resApp.shopWallet) });
    } catch (e) {
      cleanError(e, "Admin wallet topup action");
      return apiError("Could not update wallet top-up.");
    }
  });

  register("POST", "/api/admin/reseller-orders/:id/:action", "admin", async ({ admin, params, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid reseller order ID.", 400);
      if (!["mark-delivered-hold", "settle", "cancel"].includes(action)) return apiError("Invalid action.", 400);
      const order = await readDocument(db, `${RESELLER_ORDERS_COLLECTION}/${id}`);
      if (!order) return apiError("Reseller order not found.", 404);
      const nowMs = Date.now();
      if (action === "mark-delivered-hold") {
        const holdRes = applyResellerOrderHold(order, nowMs);
        if (holdRes.ok === false) return apiError(holdRes.error, 400);
        if (!holdRes.alreadyProcessed) {
          await db.updateDocument(`${RESELLER_ORDERS_COLLECTION}/${id}`, {
            status: "delivered_hold",
            delivered_at: FirestoreTimestamp.fromMillis(holdRes.order.delivered_at),
            settle_after: FirestoreTimestamp.fromMillis(holdRes.order.settle_after)
          });
        }
        return json({ ok: true, alreadyProcessed: Boolean(holdRes.alreadyProcessed), resellerOrder: sResellerOrder(id, holdRes.order) });
      }
      const rwId = ledgerWalletDocId("reseller", order.reseller_id);
      const [sw, rw] = await Promise.all([
        readDocument(db, `${SHOP_WALLETS_COLLECTION}/${order.shop_id}`),
        readDocument(db, `${USER_WALLETS_COLLECTION}/${rwId}`)
      ]);
      const curSw = sw || emptyShopWallet(order.shop_id);
      const curRw = rw || emptyUserWallet(order.reseller_id, "reseller");
      if (action === "cancel") {
        const cRes = applyResellerOrderCancel(order, curSw, curRw);
        if (cRes.ok === false) return apiError(cRes.error, 400);
        if (!cRes.alreadyProcessed) {
          await Promise.all([
            db.updateDocument(`${RESELLER_ORDERS_COLLECTION}/${id}`, { status: "cancelled" }),
            db.setDocument(`${SHOP_WALLETS_COLLECTION}/${order.shop_id}`, cRes.shopWallet),
            db.setDocument(`${USER_WALLETS_COLLECTION}/${rwId}`, cRes.resellerWallet)
          ]);
        }
        return json({ ok: true, alreadyProcessed: Boolean(cRes.alreadyProcessed), resellerOrder: sResellerOrder(id, cRes.order) });
      }
      const sRes = applyResellerOrderSettle(order, curSw, curRw, nowMs);
      if (sRes.ok === false) return apiError(sRes.error, 400);
      if (!sRes.alreadyProcessed) {
        await Promise.all([
          db.updateDocument(`${RESELLER_ORDERS_COLLECTION}/${id}`, {
            status: "settled",
            delivered_at: FirestoreTimestamp.fromMillis(sRes.order.delivered_at),
            settle_after: FirestoreTimestamp.fromMillis(sRes.order.settle_after),
            settled_at: FirestoreTimestamp.fromMillis(nowMs)
          }),
          db.setDocument(`${SHOP_WALLETS_COLLECTION}/${order.shop_id}`, sRes.shopWallet),
          db.setDocument(`${USER_WALLETS_COLLECTION}/${rwId}`, sRes.resellerWallet)
        ]);
        await writeLog(db, admin, "RESELLER_ORDER_SETTLE", "reseller_order", id, sRes.order.order_id || "");
      }
      return json({ ok: true, alreadyProcessed: Boolean(sRes.alreadyProcessed), resellerOrder: sResellerOrder(id, sRes.order) });
    } catch (e) {
      cleanError(e, "Admin reseller order action");
      return apiError("Could not update reseller order.");
    }
  });

  register("POST", "/api/admin/payout-requests/:id/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid payout request ID.", 400);
      if (action !== "mark-paid" && action !== "reject") return apiError("Invalid action.", 400);
      const payoutReq = await readDocument(db, `${PAYOUT_REQUESTS_COLLECTION}/${id}`);
      if (!payoutReq) return apiError("Payout request not found.", 404);
      const adminNote = text(body?.note, 0, 200) || "";
      if (action === "reject") {
        await db.updateDocument(`${PAYOUT_REQUESTS_COLLECTION}/${id}`, { status: "rejected", admin_note: adminNote });
        await writeLog(db, admin, "PAYOUT_REQUEST_REJECT", "payout", id, `${payoutReq.user_name} Rs.${payoutReq.amount_pkr}`);
        return json({ ok: true, status: "rejected" });
      }
      const paidTid = text(body?.paid_tid ?? body?.paidTid ?? body?.txRef, 0, 60) || "";
      const wId = ledgerWalletDocId(payoutReq.role, payoutReq.user_id);
      const wExisting = (await readDocument(db, `${USER_WALLETS_COLLECTION}/${wId}`)) || emptyUserWallet(payoutReq.user_id, payoutReq.role, payoutReq.payout_method, payoutReq.payout_number);
      const nowMs = Date.now();
      const resPaid = applyPayoutMarkPaid(payoutReq, wExisting, paidTid, nowMs);
      if (resPaid.ok === false) return apiError(resPaid.error, 400);
      if (!resPaid.alreadyProcessed) {
        await Promise.all([
          db.updateDocument(`${PAYOUT_REQUESTS_COLLECTION}/${id}`, { status: "paid", paid_tid: resPaid.payoutReq.paid_tid, admin_note: adminNote, paid_at: FirestoreTimestamp.fromMillis(nowMs) }),
          db.setDocument(`${USER_WALLETS_COLLECTION}/${wId}`, resPaid.wallet)
        ]);
        await writeLog(db, admin, "PAYOUT_REQUEST_PAID", "payout", id, `${resPaid.payoutReq.user_name} Rs.${resPaid.payoutReq.amount_pkr}`);
      }
      return json({ ok: true, alreadyProcessed: Boolean(resPaid.alreadyProcessed), payoutRequest: sPayoutReq(id, resPaid.payoutReq) });
    } catch (e) {
      cleanError(e, "Admin payout request action");
      return apiError("Could not update payout request.");
    }
  });

  register("POST", "/api/orders/:orderId/status", "auth", async ({ authUser, params, body, db, env }) => {
    try {
      const orderId = String(params.orderId || "");
      if (!POST_ID.test(orderId)) return apiError("Invalid order id.", 400);
      const nextStatus = String(body?.status || "").toUpperCase();
      if (!ORDER_STATUSES.has(nextStatus)) return apiError("Invalid order status.", 400);
      const data = await readDocument(db, `${SHOP_ORDERS_COLLECTION}/${orderId}`);
      if (!data) return apiError("Order not found.", 404);
      const adminOk = await isOwnerOrAdmin(authUser, db, env);
      if (data.shopOwnerUid !== authUser.uid && !adminOk) {
        return apiError("Not authorized to update this order.", 403);
      }
      if (!adminOk && data.shopId) {
        const parentShop = await readDocument(db, `${SHOPS_COLLECTION}/${data.shopId}`);
        if (!parentShop || String(parentShop.status || "").toUpperCase() !== "APPROVED") {
          return apiError("Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega.", 403);
        }
      }
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const patch = { status: nextStatus, updatedAt: nowTs };
      if (nextStatus === "DELIVERED") patch.paymentStatus = "PAID";
      else if (nextStatus === "CONFIRMED" && data.paymentMethod !== "COD" && body?.markPaid) patch.paymentStatus = "PAID";
      else if (nextStatus === "CANCELLED" || nextStatus === "RETURNED") patch.paymentStatus = nextStatus;
      await db.updateDocument(`${SHOP_ORDERS_COLLECTION}/${orderId}`, patch);

      if (nextStatus === "DELIVERED" || nextStatus === "RETURNED" || nextStatus === "CANCELLED") {
        try {
          const commPath = `${COMMISSIONS_COLLECTION}/com_ord_${orderId}`;
          const c = await readDocument(db, commPath);
          if (c) {
            if (nextStatus === "DELIVERED" && c.status === "PENDING") {
              await db.updateDocument(commPath, { status: "APPROVED", approvedAt: nowTs });
              if (c.resellerUid) {
                await addNotification(db, {
                  uid: c.resellerUid,
                  type: "COMMISSION_APPROVED",
                  title: `Rs. ${Number(c.amount || 0).toLocaleString()} Added to Balance!`,
                  message: `Order ${data.orderCode} was delivered! You can withdraw once your balance reaches Rs. ${MIN_WITHDRAWAL_PKR}.`
                });
              }
            } else if ((nextStatus === "CANCELLED" || nextStatus === "RETURNED") && c.status !== "PAID") {
              await db.updateDocument(commPath, { status: nextStatus, updatedAt: nowTs });
            }
          }
          const pCommPath = `${PARTNER_COMMISSIONS_COLLECTION}/pcom_ord_${orderId}`;
          const pc = await readDocument(db, pCommPath);
          if (pc) {
            if (nextStatus === "DELIVERED" && pc.status === "PENDING") {
              await db.updateDocument(pCommPath, { status: "APPROVED", approvedAt: nowTs });
            } else if ((nextStatus === "CANCELLED" || nextStatus === "RETURNED") && pc.status !== "PAID") {
              await db.updateDocument(pCommPath, { status: nextStatus, updatedAt: nowTs });
            }
          }
        } catch { /* non-fatal */ }
      }

      if (data.buyerUid) {
        await addNotification(db, {
          uid: data.buyerUid,
          type: "ORDER_STATUS_UPDATE",
          title: `Order ${data.orderCode}: ${nextStatus}`,
          message: `${data.shopName || "The shop"} updated your order for ${data.productTitle || "your item"} to ${nextStatus}.`
        });
      }
      return json({ ok: true, order: serializeOrder(orderId, { ...data, ...patch }) });
    } catch (e) {
      cleanError(e, "Update order status");
      return apiError("Could not update order status.");
    }
  });

  register("GET", "/api/my/shops/:shopId/analytics", "auth", async ({ authUser, params, db, env }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      const adminOk = await isOwnerOrAdmin(authUser, db, env);
      if (shop.ownerUid !== authUser.uid && !adminOk) {
        return apiError("Not authorized to view analytics for this shop.", 403);
      }
      const [orderRows, prodRows, reviewRows] = await Promise.all([
        db.queryCollection(SHOP_ORDERS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 400 }),
        db.queryCollection(SHOP_PRODUCTS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 200 }),
        db.queryCollection(SHOP_REVIEWS_COLLECTION, { filters: [fieldFilter("shopId", shopId)], limit: 200 })
      ]);

      const pkOffsetMs = 5 * 60 * 60 * 1000;
      const toPkDateKey = ms => {
        const d = new Date(ms + pkOffsetMs);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
      };
      const nowMs = Date.now();
      const todayKey = toPkDateKey(nowMs);
      const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const weekly = [];
      const weeklyMap = new Map();
      for (let i = 6; i >= 0; i--) {
        const ts = nowMs - i * 86400_000;
        const key = toPkDateKey(ts);
        const d = new Date(ts + pkOffsetMs);
        const entry = { dateKey: key, label: i === 0 ? "Today" : dayNames[d.getUTCDay()], orders: 0, revenue: 0 };
        weekly.push(entry);
        weeklyMap.set(key, entry);
      }

      let ordersToday = 0;
      let revenueToday = 0;
      let totalOrders = 0;
      let totalRevenue = 0;
      let pendingOrders = 0;
      let confirmedOrders = 0;
      let shippedOrders = 0;
      let deliveredOrders = 0;
      let cancelledOrders = 0;
      let weeklyOrders = 0;
      let weeklyRevenue = 0;

      for (const doc of orderRows) {
        const o = doc.fields || {};
        const status = String(o.status || "PENDING").toUpperCase();
        const amount = Math.max(0, Math.round(Number(o.totalAmount) || 0));
        const ms = tsMs(o.createdAt);
        const key = ms ? toPkDateKey(ms) : "";
        totalOrders++;
        if (status === "PENDING") pendingOrders++;
        else if (status === "CONFIRMED") confirmedOrders++;
        else if (status === "SHIPPED") shippedOrders++;
        else if (status === "DELIVERED") deliveredOrders++;
        else if (status === "CANCELLED") cancelledOrders++;

        if (status !== "CANCELLED") {
          totalRevenue += amount;
          if (key === todayKey) { ordersToday++; revenueToday += amount; }
          const w = weeklyMap.get(key);
          if (w) { w.orders++; w.revenue += amount; weeklyOrders++; weeklyRevenue += amount; }
        } else if (key === todayKey) {
          ordersToday++;
        }
      }

      let inStockProducts = 0;
      let outOfStockProducts = 0;
      for (const doc of prodRows) {
        if (doc.fields?.stockStatus === "OUT_OF_STOCK") outOfStockProducts++;
        else inStockProducts++;
      }

      const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
      let ratingSum = 0;
      const recentReviews = [];
      for (const doc of reviewRows) {
        const r = doc.fields || {};
        const stars = Math.min(5, Math.max(1, Math.round(Number(r.stars) || 0)));
        distribution[stars] = (distribution[stars] || 0) + 1;
        ratingSum += stars;
        recentReviews.push({
          id: uidFromDocument(doc),
          stars,
          comment: String(r.comment || ""),
          reviewerName: String(r.reviewerName || "Verified Buyer"),
          createdAt: tsMs(r.updatedAt || r.createdAt)
        });
      }
      recentReviews.sort((a, b) => b.createdAt - a.createdAt);
      const totalReviews = reviewRows.length;
      const avgRating = totalReviews ? Math.round((ratingSum / totalReviews) * 10) / 10 : 0;

      return json({
        ok: true,
        today: { orders: ordersToday, revenue: revenueToday },
        weekly: { orders: weeklyOrders, revenue: weeklyRevenue, days: weekly },
        summary: {
          totalOrders, totalRevenue, pendingOrders, confirmedOrders, shippedOrders,
          deliveredOrders, cancelledOrders, totalProducts: prodRows.length,
          inStockProducts, outOfStockProducts
        },
        ratings: { avgRating, totalReviews, distribution, recentReviews: recentReviews.slice(0, 12) }
      });
    } catch (e) {
      cleanError(e, "Shop analytics");
      return apiError("Could not load shop analytics right now.");
    }
  });

  register("POST", "/api/shops/:shopId/reviews", "auth", async ({ request, env, authUser, params, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 15, 60 * 60 * 1000, "shop-review");
      if (lim) return lim;
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shop = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shop) return apiError("Shop not found.", 404);
      if (shop.status !== "APPROVED") return apiError("Reviews are enabled for approved shops.", 400);
      if (shop.ownerUid === authUser.uid) return apiError("Shop owners cannot review their own shop.", 403);
      const buyerOrders = await db.queryCollection(SHOP_ORDERS_COLLECTION, {
        filters: [fieldFilter("buyerUid", authUser.uid)],
        limit: 100
      });
      const deliveredOrder = buyerOrders.find(d => {
        const o = d.fields || {};
        return String(o.shopId || "") === shopId && String(o.status || "").toUpperCase() === "DELIVERED";
      });
      if (!deliveredOrder) {
        return apiError("Review sirf order deliver honay ke baad diya ja sakta hai.", 403);
      }
      const orderData = deliveredOrder.fields || {};
      const stars = Math.round(Number(body?.stars));
      if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
        return apiError("1 se 5 star ke darmiyan rating chunein.", 400);
      }
      const comment = text(body?.comment, 0, 500) || "";
      const reviewId = `rev_${shopId}_${authUser.uid}`.slice(0, 120);
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      await db.setDocument(`${SHOP_REVIEWS_COLLECTION}/${reviewId}`, {
        shopId,
        shopName: String(shop.name || "Dukaan").slice(0, 100),
        orderId: uidFromDocument(deliveredOrder),
        orderCode: String(orderData.orderCode || "").slice(0, 24),
        reviewerUid: authUser.uid,
        reviewerName: String(orderData.buyerName || authUser.displayName || "Verified Buyer").slice(0, 80),
        reviewerCity: String(orderData.city || "").slice(0, 60),
        reviewerPhone: normalizePkWhatsapp(orderData.buyerPhone) || String(orderData.buyerPhone || "").slice(0, 24),
        stars, comment, createdAt: nowTs, updatedAt: nowTs
      }, { merge: true });

      const allReviews = await db.queryCollection(SHOP_REVIEWS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 200
      });
      const stats = computeRatingStats(allReviews.map(d => d.fields || {}));
      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, { ratingAvg: stats.avgRating, ratingCount: stats.reviewCount, updatedAt: nowTs }).catch(() => {});
      return json({ ok: true, ratingAvg: stats.avgRating, ratingCount: stats.reviewCount }, 201);
    } catch (e) {
      cleanError(e, "Submit shop review");
      return apiError("Could not submit review right now.");
    }
  });

  // ---------- User Feedback, Admin Report, Entity Controls & Monthly Hero Wall Champions ----------
  const USER_FEEDBACK_COLLECTION = "user_feedback";
  const ADMIN_WARNINGS_COLLECTION = "admin_warnings";
  const MONTHLY_CHAMPIONS_COLLECTION = "monthly_champions";

  register("POST", "/api/feedback", "public", async ({ request, env, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 10, 60 * 60 * 1000, "user-feedback");
      if (lim) return lim;
      const rawKind = String(body?.kind || "SUGGESTION").trim().toUpperCase();
      const kind = ["SUGGESTION", "COMPLAINT", "SHOP_COMPLAINT"].includes(rawKind) ? rawKind : "SUGGESTION";
      const name = text(body?.name, 2, 80);
      const message = text(body?.message, 5, 1000);
      if (!name) return apiError("Apna naam likhein (kam az kam 2 haroof).", 400);
      if (!message) return apiError("Apni rai ya shikayat likhein (kam az kam 5 haroof).", 400);
      const city = text(body?.city, 0, 60) || "";
      const phone = normalizePkWhatsapp(body?.phone) || text(body?.phone, 0, 24) || "";
      const shopName = text(body?.shopName, 0, 100) || "";
      const shopId = POST_ID.test(String(body?.shopId || "")) ? String(body.shopId) : "";
      const pageSource = text(body?.pageSource, 0, 40) || "home";
      const id = `fb_${randomHex(8)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      await db.setDocument(`${USER_FEEDBACK_COLLECTION}/${id}`, {
        kind, name, city, phone, shopName, shopId, message, pageSource, uid: "",
        adminReply: "", repliedAt: null, status: "OPEN",
        createdAt: nowTs, updatedAt: nowTs
      });
      return json({ ok: true, id, message: "Shukriya! Aap ki rai / shikayat Admin ko mil gayi hai." }, 201);
    } catch (e) {
      cleanError(e, "Feedback submit");
      return apiError("Abhi send nahi ho saka. Dobara koshish karein.");
    }
  });

  register("GET", "/api/admin/feedback", "admin", async ({ db }) => {
    try {
      const rows = await db.queryCollection(USER_FEEDBACK_COLLECTION, { limit: 200 });
      const feedback = rows.map(d => {
        const f = d.fields || {};
        return {
          id: uidFromDocument(d),
          kind: String(f.kind || "SUGGESTION"),
          name: String(f.name || "Member"),
          city: String(f.city || ""),
          phone: String(f.phone || ""),
          shopName: String(f.shopName || ""),
          shopId: String(f.shopId || ""),
          message: String(f.message || ""),
          pageSource: String(f.pageSource || ""),
          uid: String(f.uid || ""),
          adminReply: String(f.adminReply || ""),
          status: String(f.status || "OPEN"),
          repliedAt: tsMs(f.repliedAt),
          createdAt: tsMs(f.createdAt)
        };
      }).sort((a, b) => {
        const aOpen = !a.adminReply;
        const bOpen = !b.adminReply;
        if (aOpen !== bOpen) return aOpen ? -1 : 1;
        return b.createdAt - a.createdAt;
      });
      return json({ ok: true, feedback });
    } catch (e) {
      cleanError(e, "Admin feedback list");
      return apiError("Feedback load nahi ho saka.");
    }
  });

  register("POST", "/api/admin/feedback/:id/action", "admin", async ({ admin, params, body, db }) => {
    try {
      const id = String(params.id || "");
      if (!POST_ID.test(id)) return apiError("Invalid feedback id.", 400);
      const data = await readDocument(db, `${USER_FEEDBACK_COLLECTION}/${id}`);
      if (!data) return apiError("Feedback nahi mila.", 404);
      const action = String(body?.action || "").trim().toUpperCase();
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());

      if (action === "DELETE") {
        await db.deleteDocument(`${USER_FEEDBACK_COLLECTION}/${id}`);
        return json({ ok: true, deleted: true, id });
      }
      if (action === "REPLY") {
        const reply = text(body?.reply, 2, 1000);
        if (!reply) return apiError("Jawab likhein.", 400);
        await db.updateDocument(`${USER_FEEDBACK_COLLECTION}/${id}`, {
          adminReply: reply, status: "REPLIED", repliedAt: nowTs, updatedAt: nowTs
        });
        if (data.uid) {
          await db.addDocument("notifications", {
            uid: data.uid, type: "ADMIN_REPLY", title: "Wapas Mila Admin ka Jawab",
            message: reply.slice(0, 400), read: false, createdAt: nowTs
          }).catch(() => {});
        }
        return json({ ok: true, id, adminReply: reply, status: "REPLIED" });
      }
      if (action === "WARN_SHOP") {
        if (!data.shopId) return apiError("Is shikayat ke sath koi shop ID juri nahi hai.", 400);
        const warnMsg = text(body?.message, 3, 600) || `Customer shikayat: ${String(data.message || "").slice(0, 200)}`;
        const shop = await readDocument(db, `${SHOPS_COLLECTION}/${data.shopId}`);
        if (!shop) return apiError("Dukaan nahi mili.", 404);
        const ownerUid = String(shop.ownerUid || "");
        await db.addDocument(ADMIN_WARNINGS_COLLECTION, {
          entityType: "shop", entityId: data.shopId, ownerUid, message: warnMsg,
          sourceFeedbackId: id, adminUid: admin?.uid || "", createdAt: nowTs
        });
        if (ownerUid) {
          await db.addDocument("notifications", {
            uid: ownerUid, type: "ADMIN_WARNING", title: "Admin Warning — Dukaan",
            message: warnMsg.slice(0, 400), read: false, createdAt: nowTs
          }).catch(() => {});
        }
        await db.updateDocument(`${USER_FEEDBACK_COLLECTION}/${id}`, { status: "WARNED", updatedAt: nowTs });
        return json({ ok: true, id, status: "WARNED" });
      }
      return apiError("Invalid action.", 400);
    } catch (e) {
      cleanError(e, "Admin feedback action");
      return apiError("Action poora nahi ho saka.");
    }
  });

  register("GET", "/api/admin/report", "admin", async ({ url, db }) => {
    try {
      const nowMs = Date.now();
      const period = normalizePeriod(url?.searchParams?.get("period"));
      const currentMk = getMonthKey(nowMs);
      const prevMk = getPreviousMonthKey(nowMs);

      const [
        shopDocs, orderDocs, reviewDocs, resellerDocs, partnerDocs,
        resCommDocs, prtCommDocs, warningDocs, feedbackDocs, prevChamp
      ] = await Promise.all([
        db.queryCollection(SHOPS_COLLECTION, { limit: 300 }).catch(() => []),
        db.queryCollection(SHOP_ORDERS_COLLECTION, { limit: 1000 }).catch(() => []),
        db.queryCollection(SHOP_REVIEWS_COLLECTION, { limit: 500 }).catch(() => []),
        db.queryCollection(RESELLERS_COLLECTION, { limit: 300 }).catch(() => []),
        db.queryCollection(PARTNERS_COLLECTION, { limit: 300 }).catch(() => []),
        db.queryCollection(COMMISSIONS_COLLECTION, { limit: 1000 }).catch(() => []),
        db.queryCollection(PARTNER_COMMISSIONS_COLLECTION, { limit: 1000 }).catch(() => []),
        db.queryCollection(ADMIN_WARNINGS_COLLECTION, { limit: 500 }).catch(() => []),
        db.queryCollection(USER_FEEDBACK_COLLECTION, { limit: 200 }).catch(() => []),
        readDocument(db, `${MONTHLY_CHAMPIONS_COLLECTION}/${prevMk}`).catch(() => null)
      ]);

      const shops = (shopDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }));
      const orders = (orderDocs || []).map(d => {
        const o = d.fields || {};
        return { id: uidFromDocument(d), ...o, createdAt: tsMs(o.createdAt), updatedAt: tsMs(o.updatedAt), deliveredAt: tsMs(o.deliveredAt) };
      });
      const shopNameById = new Map(shops.map(s => [s.id, s.name || "Dukaan"]));
      const reviews = (reviewDocs || []).map(d => {
        const r = d.fields || {};
        return {
          id: uidFromDocument(d),
          shopId: String(r.shopId || ""),
          shopName: String(r.shopName || shopNameById.get(String(r.shopId || "")) || "Dukaan"),
          reviewerUid: String(r.reviewerUid || ""),
          reviewerName: String(r.reviewerName || "Buyer"),
          reviewerCity: String(r.reviewerCity || ""),
          reviewerPhone: String(r.reviewerPhone || ""),
          stars: Math.min(5, Math.max(1, Math.round(Number(r.stars) || 0))),
          comment: String(r.comment || ""),
          adminReply: String(r.adminReply || ""),
          repliedAt: tsMs(r.repliedAt),
          createdAt: tsMs(r.updatedAt || r.createdAt)
        };
      });
      const resellers = (resellerDocs || []).map(d => ({ uid: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }));
      const partners = (partnerDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }));
      const resComms = (resCommDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }));
      const prtComms = (prtCommDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }));
      const warnings = (warningDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }));
      const feedback = (feedbackDocs || []).map(d => {
        const f = d.fields || {};
        return {
          id: uidFromDocument(d),
          kind: String(f.kind || "SUGGESTION"),
          name: String(f.name || "Member"),
          city: String(f.city || ""),
          phone: String(f.phone || ""),
          shopName: String(f.shopName || ""),
          shopId: String(f.shopId || ""),
          message: String(f.message || ""),
          pageSource: String(f.pageSource || ""),
          adminReply: String(f.adminReply || ""),
          status: String(f.status || "OPEN"),
          repliedAt: tsMs(f.repliedAt),
          createdAt: tsMs(f.createdAt)
        };
      }).sort((a, b) => {
        const aOpen = !a.adminReply;
        const bOpen = !b.adminReply;
        if (aOpen !== bOpen) return aOpen ? -1 : 1;
        return b.createdAt - a.createdAt;
      });

      const shopRank = rankShops({ shops, orders, reviews, warnings, period, nowMs });
      const resellerRank = rankResellers({ resellers, orders, commissions: resComms, period, nowMs });
      const partnerRank = rankPartners({ partners, shops, orders, commissions: prtComms, period, nowMs });
      const weeklyBars = buildWeeklyOrderBars(orders, nowMs);
      const sortedReviews = sortReviewsForAdmin(reviews);
      const alerts = buildAdminAlerts({ shops, orders, reviews, feedback, resellers, partners });

      let todayOrders = 0;
      let todaySale = 0;
      for (const o of orders) {
        const st = String(o.status || "").toUpperCase();
        if (st === "CANCELLED" || st === "RETURNED") continue;
        const ts = st === "DELIVERED" ? (o.deliveredAt || o.updatedAt || o.createdAt) : (o.createdAt || o.updatedAt);
        if (isInPeriod(ts, "today", nowMs)) {
          todayOrders += 1;
          if (st === "DELIVERED") todaySale += Math.max(0, Math.round(Number(o.totalAmount || o.subtotal || 0)));
        }
      }
      const pendingEarnings =
        resellerRank.list.reduce((s, r) => s + r.pendingAmount, 0) +
        partnerRank.list.reduce((s, p) => s + p.pendingAmount, 0);
      const newApps =
        shops.filter(s => String(s.status || "").toUpperCase() === "PENDING").length +
        resellers.filter(r => String(r.status || "").toUpperCase() === "PENDING").length +
        partners.filter(p => String(p.status || "").toUpperCase() === "PENDING").length;

      let monthlyChampions = prevChamp || null;
      let autoPublished = false;
      if (!prevChamp) {
        const prevShopRank = rankShops({ shops, orders, reviews, warnings, monthKey: prevMk, nowMs });
        const prevResRank = rankResellers({ resellers, orders, commissions: resComms, monthKey: prevMk, nowMs });
        const prevPrtRank = rankPartners({ partners, shops, orders, commissions: prtComms, monthKey: prevMk, nowMs });
        const candidate = buildMonthlyChampionsPayload({
          monthKey: prevMk, shopRank: prevShopRank, resellerRank: prevResRank, partnerRank: prevPrtRank, publishedAt: nowMs
        });
        if (candidate.bestShop || candidate.bestReseller || candidate.bestPartner) {
          await db.setDocument(`${MONTHLY_CHAMPIONS_COLLECTION}/${prevMk}`, candidate).catch(() => {});
          monthlyChampions = candidate;
          autoPublished = true;
        }
      }

      return json({
        ok: true, period, monthKey: currentMk, previousMonthKey: prevMk, autoPublished,
        kpis: { todayOrders, todaySale, pendingEarnings, newApps },
        alerts,
        shops: shopRank.list, bestShop: shopRank.bestShop, weakestShop: shopRank.weakestShop,
        resellers: resellerRank.list, bestReseller: resellerRank.bestReseller,
        partners: partnerRank.list, bestPartner: partnerRank.bestPartner,
        reviews: sortedReviews, feedback, weeklyBars, monthlyChampions
      }, 200, { "Cache-Control": "no-store" });
    } catch (e) {
      cleanError(e, "Admin report");
      return apiError("Report load nahi ho saka.");
    }
  });

  register("GET", "/api/admin/report/history", "admin", async ({ url, db }) => {
    try {
      const type = String(url?.searchParams?.get("type") || "").trim().toLowerCase();
      const id = String(url?.searchParams?.get("id") || "").trim();
      if (!["shop", "reseller", "partner"].includes(type) || !POST_ID.test(id)) {
        return apiError("Invalid type ya id.", 400);
      }
      const [warningDocs, allOrderDocs] = await Promise.all([
        db.queryCollection(ADMIN_WARNINGS_COLLECTION, { filters: [fieldFilter("entityId", id)], limit: 50 }).catch(() => []),
        db.queryCollection(SHOP_ORDERS_COLLECTION, { limit: 600 }).catch(() => [])
      ]);
      const warnings = (warningDocs || [])
        .map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }))
        .filter(w => String(w.entityType || "").toLowerCase() === type)
        .sort((a, b) => b.createdAt - a.createdAt);

      let entity = null;
      let orders = [];
      let reviews = [];
      let commissions = [];
      let linkedShops = [];
      let ownerUid = "";

      if (type === "shop") {
        const s = await readDocument(db, `${SHOPS_COLLECTION}/${id}`);
        if (!s) return apiError("Dukaan nahi mili.", 404);
        ownerUid = String(s.ownerUid || "");
        entity = { id, name: s.name || "Dukaan", city: s.city || "", whatsapp: s.whatsapp || "", status: s.status || "", payoutHold: Boolean(s.payoutHold) };
        orders = (allOrderDocs || [])
          .map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt), deliveredAt: tsMs(d.fields?.deliveredAt) }))
          .filter(o => o.shopId === id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
        const revDocs = await db.queryCollection(SHOP_REVIEWS_COLLECTION, { filters: [fieldFilter("shopId", id)], limit: 50 }).catch(() => []);
        reviews = (revDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.updatedAt || d.fields?.createdAt) }))
          .sort((a, b) => b.createdAt - a.createdAt);
      } else if (type === "reseller") {
        const r = await readDocument(db, `${RESELLERS_COLLECTION}/${id}`);
        if (!r) return apiError("Reseller nahi mila.", 404);
        ownerUid = id;
        const code = normalizeReferralCode(r.code);
        entity = { id, name: r.fullName || r.name || "Reseller", city: r.city || "", whatsapp: r.whatsapp || "", code, status: r.status || "", payoutHold: Boolean(r.payoutHold) };
        orders = (allOrderDocs || [])
          .map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt), deliveredAt: tsMs(d.fields?.deliveredAt) }))
          .filter(o => normalizeReferralCode(o.referralCode) === code && code).sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
        const cDocs = await db.queryCollection(COMMISSIONS_COLLECTION, { filters: [fieldFilter("resellerUid", id)], limit: 80 }).catch(() => []);
        commissions = (cDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }))
          .sort((a, b) => b.createdAt - a.createdAt);
      } else {
        const p = await readDocument(db, `${PARTNERS_COLLECTION}/${id}`);
        if (!p) return apiError("Partner nahi mila.", 404);
        ownerUid = String(p.uid || "");
        const code = normalizeReferralCode(p.partnerCode || p.code);
        entity = { id, name: p.fullName || p.name || "Partner", city: p.city || "", whatsapp: p.whatsapp || "", code, status: p.status || "", payoutHold: Boolean(p.payoutHold) };
        if (code) {
          const lsDocs = await db.queryCollection(SHOPS_COLLECTION, { filters: [fieldFilter("referralCodeUsed", code)], limit: 50 }).catch(() => []);
          linkedShops = (lsDocs || []).map(d => ({ id: uidFromDocument(d), name: d.fields?.name || "Dukaan", city: d.fields?.city || "", status: d.fields?.status || "" }));
          const sIds = new Set(linkedShops.map(x => x.id));
          orders = (allOrderDocs || [])
            .map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt), deliveredAt: tsMs(d.fields?.deliveredAt) }))
            .filter(o => sIds.has(o.shopId)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
        }
        const pcDocs = await db.queryCollection(PARTNER_COMMISSIONS_COLLECTION, { filters: [fieldFilter("partnerId", id)], limit: 80 }).catch(() => []);
        commissions = (pcDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }))
          .sort((a, b) => b.createdAt - a.createdAt);
      }

      let messages = [];
      if (ownerUid) {
        const mDocs = await db.queryCollection("notifications", { filters: [fieldFilter("uid", ownerUid)], limit: 40 }).catch(() => []);
        messages = (mDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}), createdAt: tsMs(d.fields?.createdAt) }))
          .filter(m => String(m.type || "").startsWith("ADMIN_")).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20);
      }
      return json({ ok: true, type, entity, orders, reviews, commissions, linkedShops, warnings, messages });
    } catch (e) {
      cleanError(e, "Admin report history");
      return apiError("History load nahi ho saki.");
    }
  });

  register("POST", "/api/admin/entity-action", "admin", async ({ admin, body, db }) => {
    try {
      const type = String(body?.type || "").trim().toLowerCase();
      const id = String(body?.id || "").trim();
      const action = String(body?.action || "").trim().toUpperCase();
      if (!["shop", "reseller", "partner"].includes(type) || !POST_ID.test(id)) {
        return apiError("Invalid type ya id.", 400);
      }
      const collectionName = type === "shop" ? SHOPS_COLLECTION : type === "reseller" ? RESELLERS_COLLECTION : PARTNERS_COLLECTION;
      const data = await readDocument(db, `${collectionName}/${id}`);
      if (!data) return apiError("Record nahi mila.", 404);
      const ownerUid = type === "reseller" ? id : String(data.ownerUid || data.uid || "");
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());

      if (action === "DELETE") {
        await db.deleteDocument(`${collectionName}/${id}`);
        return json({ ok: true, deleted: true, type, id });
      }
      if (action === "HOLD" || action === "RELEASE") {
        const hold = action === "HOLD";
        await db.updateDocument(`${collectionName}/${id}`, { payoutHold: hold, updatedAt: nowTs });
        return json({ ok: true, type, id, payoutHold: hold });
      }
      if (action === "MESSAGE" || action === "WARN") {
        const msg = text(body?.message, 2, 600);
        if (!msg) return apiError("Paigham likhein.", 400);
        if (action === "WARN") {
          await db.addDocument(ADMIN_WARNINGS_COLLECTION, {
            entityType: type, entityId: id, ownerUid, message: msg,
            adminUid: admin?.uid || "", createdAt: nowTs
          });
        }
        if (ownerUid) {
          const label = type === "shop" ? "Dukaan" : type === "reseller" ? "Reseller" : "Partner";
          await db.addDocument("notifications", {
            uid: ownerUid,
            type: action === "WARN" ? "ADMIN_WARNING" : "ADMIN_MESSAGE",
            title: action === "WARN" ? `Admin Warning — ${label}` : `Admin Paigham — ${label}`,
            message: msg, read: false, createdAt: nowTs
          }).catch(() => {});
        }
        return json({ ok: true, type, id, action });
      }
      return apiError("Invalid action.", 400);
    } catch (e) {
      cleanError(e, "Admin entity action");
      return apiError("Action poora nahi ho saka.");
    }
  });

  register("POST", "/api/admin/reviews/:reviewId/action", "admin", async ({ params, body, db }) => {
    try {
      const reviewId = String(params.reviewId || "").trim();
      if (!POST_ID.test(reviewId)) return apiError("Invalid review id.", 400);
      const data = await readDocument(db, `${SHOP_REVIEWS_COLLECTION}/${reviewId}`);
      if (!data) return apiError("Review nahi mila.", 404);
      const action = String(body?.action || "").trim().toUpperCase();
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());

      if (action === "DELETE") {
        await db.deleteDocument(`${SHOP_REVIEWS_COLLECTION}/${reviewId}`);
        if (data.shopId) {
          const allRev = await db.queryCollection(SHOP_REVIEWS_COLLECTION, {
            filters: [fieldFilter("shopId", data.shopId)], limit: 200
          });
          const stats = computeRatingStats(allRev.map(d => d.fields || {}));
          await db.updateDocument(`${SHOPS_COLLECTION}/${data.shopId}`, {
            ratingAvg: stats.avgRating, ratingCount: stats.reviewCount, updatedAt: nowTs
          }).catch(() => {});
        }
        return json({ ok: true, deleted: true, reviewId });
      }
      if (action === "REPLY") {
        const reply = text(body?.reply, 2, 600);
        if (!reply) return apiError("Jawab likhein.", 400);
        await db.updateDocument(`${SHOP_REVIEWS_COLLECTION}/${reviewId}`, {
          adminReply: reply, repliedAt: nowTs, updatedAt: nowTs
        });
        if (data.reviewerUid) {
          await db.addDocument("notifications", {
            uid: data.reviewerUid, type: "ADMIN_REVIEW_REPLY",
            title: "Aap ke review par Admin ka jawab",
            message: reply.slice(0, 400), read: false, createdAt: nowTs
          }).catch(() => {});
        }
        return json({ ok: true, reviewId, adminReply: reply });
      }
      return apiError("Invalid action.", 400);
    } catch (e) {
      cleanError(e, "Admin review action");
      return apiError("Review action poora nahi ho saka.");
    }
  });

  register("POST", "/api/admin/hero-wall/publish-champions", "admin", async ({ body, db }) => {
    try {
      const nowMs = Date.now();
      const requestedMk = String(body?.monthKey || "").trim();
      const targetMk = /^\d{4}-\d{2}$/.test(requestedMk) ? requestedMk : getMonthKey(nowMs);
      const [shopDocs, orderDocs, reviewDocs, resellerDocs, partnerDocs, resCommDocs, prtCommDocs, warningDocs] = await Promise.all([
        db.queryCollection(SHOPS_COLLECTION, { limit: 300 }).catch(() => []),
        db.queryCollection(SHOP_ORDERS_COLLECTION, { limit: 1000 }).catch(() => []),
        db.queryCollection(SHOP_REVIEWS_COLLECTION, { limit: 500 }).catch(() => []),
        db.queryCollection(RESELLERS_COLLECTION, { limit: 300 }).catch(() => []),
        db.queryCollection(PARTNERS_COLLECTION, { limit: 300 }).catch(() => []),
        db.queryCollection(COMMISSIONS_COLLECTION, { limit: 1000 }).catch(() => []),
        db.queryCollection(PARTNER_COMMISSIONS_COLLECTION, { limit: 1000 }).catch(() => []),
        db.queryCollection(ADMIN_WARNINGS_COLLECTION, { limit: 500 }).catch(() => [])
      ]);
      const shops = (shopDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));
      const orders = (orderDocs || []).map(d => {
        const o = d.fields || {};
        return { id: uidFromDocument(d), ...o, createdAt: tsMs(o.createdAt), updatedAt: tsMs(o.updatedAt), deliveredAt: tsMs(o.deliveredAt) };
      });
      const reviews = (reviewDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));
      const resellers = (resellerDocs || []).map(d => ({ uid: uidFromDocument(d), ...(d.fields || {}) }));
      const partners = (partnerDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));
      const resComms = (resCommDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));
      const prtComms = (prtCommDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));
      const warnings = (warningDocs || []).map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));

      const shopRank = rankShops({ shops, orders, reviews, warnings, monthKey: targetMk, nowMs });
      const resellerRank = rankResellers({ resellers, orders, commissions: resComms, monthKey: targetMk, nowMs });
      const partnerRank = rankPartners({ partners, shops, orders, commissions: prtComms, monthKey: targetMk, nowMs });
      const payload = buildMonthlyChampionsPayload({
        monthKey: targetMk, shopRank, resellerRank, partnerRank, publishedAt: nowMs
      });
      await db.setDocument(`${MONTHLY_CHAMPIONS_COLLECTION}/${targetMk}`, payload);
      return json({ ok: true, monthlyChampions: payload });
    } catch (e) {
      cleanError(e, "Publish champions");
      return apiError("Hero Wall update nahi ho saka.");
    }
  });

  // ---------- Admin Marketplace Endpoints ----------

  register("GET", "/api/admin/shops", "admin", async ({ db }) => {
    try {
      const rows = await db.queryCollection(SHOPS_COLLECTION, { limit: 200 });
      const rawShops = rows.map(d => ({ id: uidFromDocument(d), fields: d.fields || {} }));
      const ownerUids = [...new Set(rawShops.map(s => String(s.fields?.ownerUid || "").trim()).filter(Boolean))];
      const userMap = new Map();
      await Promise.all(ownerUids.map(async uid => {
        const u = await readDocument(db, `users/${uid}`).catch(() => null);
        if (u) userMap.set(uid, u);
      }));
      const shops = rawShops
        .map(({ id, fields }) => {
          const owner = userMap.get(String(fields?.ownerUid || "").trim()) || {};
          return {
            ...serializeShop(id, fields, true),
            ownerEmail: fields?.ownerEmail || owner.email || "",
            ownerPhotoPath: owner.profilePhotoPath || owner.photoPath || "",
            ownerPhotoURL: owner.photoURL || ""
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, shops });
    } catch (e) {
      cleanError(e, "Admin shops");
      return apiError("Could not load shops.");
    }
  });

  register("POST", "/api/admin/shops/:shopId/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const adminNote = text(body?.note, 0, 250) || "";

      if (action === "delete") {
        const prodRows = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
          filters: [fieldFilter("shopId", shopId)],
          limit: 200
        });
        for (const pDoc of prodRows) {
          if (pDoc.fields?.imageMediaId) {
            await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${pDoc.fields.imageMediaId}`).catch(() => {});
          }
          await db.deleteDocument(`${SHOP_PRODUCTS_COLLECTION}/${uidFromDocument(pDoc)}`).catch(() => {});
        }
        if (shopData.coverMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${shopData.coverMediaId}`).catch(() => {});
        if (shopData.logoMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${shopData.logoMediaId}`).catch(() => {});
        await db.deleteDocument(`${SHOPS_COLLECTION}/${shopId}`);
        await writeLog(db, admin, "SHOP_DELETED", "shop", shopId, shopData.name || "");
        return json({ ok: true, deleted: true });
      }

      let patch = { updatedAt: nowTs };
      if (action === "approve") patch = { ...patch, status: "APPROVED", adminNote };
      else if (action === "reject") patch = { ...patch, status: "REJECTED", adminNote };
      else if (action === "pro") {
        const billingCycle = normalizeBillingCycle(body?.billingCycle || "MONTHLY");
        const newExpMs = computeProPlanExpiryMs(shopData.planExpiresAt, billingCycle);
        patch = {
          ...patch,
          planTier: "PRO",
          planBillingCycle: billingCycle,
          planExpiredAt: null,
          status: "APPROVED",
          planExpiresAt: FirestoreTimestamp.fromMillis(newExpMs)
        };
      } else if (action === "free") patch = { ...patch, planTier: "FREE" };
      else if (action === "feature") patch = { ...patch, featured: true, status: "APPROVED" };
      else if (action === "unfeature") patch = { ...patch, featured: false };
      else return apiError("Invalid action.", 400);

      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, patch);

      if (action === "pro") {
        await createShopReferralCommission(db, {
          shopId,
          shopData: { ...shopData, ...patch },
          kind: "PRO_UPGRADE",
          amount: 150,
          description: `Pro Shop referral bonus (${shopData.name})`
        });
        const cycleKey = new Date().toISOString().slice(0, 7).replace("-", "");
        await creditPartnerCommission(db, {
          commId: `pcom_shop_${shopId}_${cycleKey}`,
          partnerCode: shopData.referralCodeUsed,
          excludeUid: shopData.ownerUid,
          kind: "SHOP_MONTHLY",
          amount: PARTNER_SHOP_MONTHLY_BONUS,
          status: "APPROVED",
          description: `Mahina fee hissa: ${shopData.name}`,
          shopId,
          shopName: shopData.name
        }).catch(() => {});
      }
      if ((action === "approve" || action === "reject" || action === "pro" || action === "feature") && shopData.ownerUid) {
        const notifMap = {
          approve: {
            type: "SHOP_APPROVED",
            title: `Shop Approved: ${shopData.name}`,
            message: "Your shop is now live on Wapas Mila Local Shops! Share it on WhatsApp and add more products anytime."
          },
          pro: {
            type: "SHOP_PRO",
            title: `Pro Shop Active: ${shopData.name}`,
            message: "Your store has been upgraded to PRO with priority trust badge and featured reach!"
          },
          feature: {
            type: "SHOP_FEATURED",
            title: `Shop Featured: ${shopData.name}`,
            message: "Awesome news! Your shop is now featured for buyers across Wapas Mila Bazaar."
          },
          reject: {
            type: "SHOP_STATUS",
            title: `Shop Rejected: ${shopData.name}`,
            message: `Your shop could not be approved.${adminNote ? ` Reason: ${adminNote}` : ""}`
          }
        };
        await addNotification(db, {
          uid: shopData.ownerUid,
          ...notifMap[action]
        });
      }
      await writeLog(db, admin, `SHOP_${action.toUpperCase()}`, "shop", shopId, shopData.name || "");
      return json({ ok: true, shop: serializeShop(shopId, { ...shopData, ...patch }, true) });
    } catch (e) {
      cleanError(e, "Admin shop action");
      return apiError("Could not update shop.");
    }
  });

  // Admin: view, add, edit & delete ANY shop's products and photos (synced with owner)
  register("GET", "/api/admin/shops/:shopId/products", "admin", async ({ params, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      const rows = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 200
      });
      const products = rows
        .map(d => serializeProduct(uidFromDocument(d), d.fields || {}))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({
        ok: true,
        shop: serializeShop(shopId, shopData, true),
        products,
        categories: [...SHOP_CATEGORIES]
      });
    } catch (e) {
      cleanError(e, "Admin shop products list");
      return apiError("Could not load shop products.");
    }
  });

  register("POST", "/api/admin/shops/:shopId/products", "admin", async ({ admin, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      const ownerUid = String(shopData.ownerUid || admin.uid);

      const title = text(body?.title, 2, 100);
      const price = Math.round(Number(body?.price) || 0);
      const originalPrice = Math.max(0, Math.round(Number(body?.originalPrice) || 0));
      const category = SHOP_CATEGORIES.has(body?.category) ? body.category : (shopData.category || "Other");
      const stockCount = body?.stockCount !== undefined && body?.stockCount !== ""
        ? Math.max(0, Math.min(1000000, Math.floor(Number(body.stockCount) || 0)))
        : 10;
      const stockStatus = body?.stockStatus === "OUT_OF_STOCK" || stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK";
      const description = text(body?.description, 0, 500) || "";
      const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(body?.resellerBonus) || 0)));
      if (!title || price <= 0 || price > 100000000) {
        return apiError("Please enter a valid product title and price (PKR).", 400);
      }

      let imageMediaId = "";
      let originalImageMediaId = "";
      if (body?.imageDataUrl) {
        const saved = await saveShopMediaImage(db, ownerUid, body.imageDataUrl);
        if (saved.error) return apiError(saved.error, 400);
        imageMediaId = saved.mediaId;
        originalImageMediaId = saved.mediaId;
      }
      const extraImageMediaIds = [];
      if (Array.isArray(body?.extraImageDataUrls)) {
        for (const extraDataUrl of body.extraImageDataUrls.slice(0, 2)) {
          if (!extraDataUrl) continue;
          const savedExtra = await saveShopMediaImage(db, ownerUid, extraDataUrl);
          if (savedExtra.error) return apiError(savedExtra.error, 400);
          if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
        }
      }

      const specs = sanitizeProductSpecs(body?.specs);
      const existingProds = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 250
      });
      const productId = `prd_${randomHex(8)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        shopId,
        ownerUid,
        title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
        specs,
        imageMediaId,
        extraImageMediaIds,
        originalImageMediaId,
        updatedByAdmin: true,
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${SHOP_PRODUCTS_COLLECTION}/${productId}`, record);
      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, {
        productCount: existingProds.length + 1,
        updatedAt: nowTs
      }).catch(() => {});

      if (shopData.ownerUid) {
        await addNotification(db, {
          uid: shopData.ownerUid,
          type: "SHOP_PRODUCT_ADMIN",
          title: `Naya Product Add Hua: ${title}`,
          message: `Admin ne aap ki dukaan "${shopData.name || "My Shop"}" mein "${title}" (Rs. ${price.toLocaleString()}) add kar diya hai.`
        }).catch(() => {});
      }
      await writeLog(db, admin, "ADMIN_PRODUCT_CREATED", "product", productId, `${shopData.name || shopId}: ${title}`);
      return json({
        ok: true,
        product: serializeProduct(productId, record),
        productCount: existingProds.length + 1
      }, 201);
    } catch (e) {
      cleanError(e, "Admin create product");
      return apiError("Could not add product.");
    }
  });

  register("PUT", "/api/admin/shops/:shopId/products/:productId", "admin", async ({ admin, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      const productId = String(params.productId || "");
      if (!POST_ID.test(shopId) || !POST_ID.test(productId)) {
        return apiError("Invalid shop or product id.", 400);
      }
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      const current = await readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (!current) return apiError("Product not found.", 404);
      if (String(current.shopId || "") !== shopId) {
        return apiError("Product does not belong to this shop.", 404);
      }
      const ownerUid = String(current.ownerUid || shopData.ownerUid || admin.uid);

      const title = text(body?.title, 2, 100);
      const price = Math.round(Number(body?.price) || 0);
      const originalPrice = Math.max(0, Math.round(Number(body?.originalPrice) || 0));
      const category = SHOP_CATEGORIES.has(body?.category) ? body.category : (current.category || shopData.category || "Other");
      const stockCount = body?.stockCount !== undefined && body?.stockCount !== ""
        ? Math.max(0, Math.min(1000000, Math.floor(Number(body.stockCount) || 0)))
        : (Number(current.stockCount) || 0);
      const stockStatus = body?.stockStatus === "OUT_OF_STOCK"
        ? "OUT_OF_STOCK"
        : (body?.stockCount !== undefined && stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK");
      const description = text(body?.description, 0, 500) || "";
      const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(body?.resellerBonus) || 0)));
      if (!title || price <= 0 || price > 100000000) {
        return apiError("Please enter a valid product title and price.", 400);
      }

      let imageMediaId = current.imageMediaId || "";
      let originalImageMediaId = current.originalImageMediaId || "";
      if (body?.removeImage) {
        if (imageMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).catch(() => {});
        if (originalImageMediaId && originalImageMediaId !== imageMediaId) {
          await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${originalImageMediaId}`).catch(() => {});
        }
        imageMediaId = "";
        originalImageMediaId = "";
      } else if (body?.imageDataUrl) {
        const saved = await saveShopMediaImage(db, ownerUid, body.imageDataUrl);
        if (saved.error) return apiError(saved.error, 400);
        if (imageMediaId && imageMediaId !== saved.mediaId) {
          await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).catch(() => {});
        }
        if (originalImageMediaId && originalImageMediaId !== imageMediaId && originalImageMediaId !== saved.mediaId) {
          await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${originalImageMediaId}`).catch(() => {});
        }
        imageMediaId = saved.mediaId;
        originalImageMediaId = saved.mediaId;
      }

      const prevExtraIds = Array.isArray(current.extraImageMediaIds)
        ? current.extraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean).slice(0, 2)
        : [];
      let extraImageMediaIds = [...prevExtraIds];
      if (Array.isArray(body?.keepExtraImageMediaIds)) {
        const keepSet = new Set(body.keepExtraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean));
        for (const oldId of prevExtraIds) {
          if (!keepSet.has(oldId)) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${oldId}`).catch(() => {});
        }
        extraImageMediaIds = prevExtraIds.filter(oldId => keepSet.has(oldId));
      }
      if (Array.isArray(body?.extraImageDataUrls)) {
        for (const extraDataUrl of body.extraImageDataUrls) {
          if (extraImageMediaIds.length >= 2) break;
          if (!extraDataUrl) continue;
          const savedExtra = await saveShopMediaImage(db, ownerUid, extraDataUrl);
          if (savedExtra.error) return apiError(savedExtra.error, 400);
          if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
        }
      }

      const specs = body?.specs !== undefined ? sanitizeProductSpecs(body.specs) : sanitizeProductSpecs(current.specs);
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const patch = {
        title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
        specs,
        imageMediaId,
        extraImageMediaIds: extraImageMediaIds.slice(0, 2),
        originalImageMediaId,
        updatedByAdmin: true,
        updatedAt: nowTs
      };
      await db.updateDocument(`${SHOP_PRODUCTS_COLLECTION}/${productId}`, patch);

      if (shopData.ownerUid) {
        await addNotification(db, {
          uid: shopData.ownerUid,
          type: "SHOP_PRODUCT_ADMIN",
          title: `Product Update Hua: ${title}`,
          message: `Admin ne aap ki dukaan "${shopData.name || "My Shop"}" ke product "${title}" (Rs. ${price.toLocaleString()}) ya us ki photo mein tabdeeli ki hai.`
        }).catch(() => {});
      }
      await writeLog(db, admin, "ADMIN_PRODUCT_UPDATED", "product", productId, `${shopData.name || shopId}: ${title}`);
      return json({ ok: true, product: serializeProduct(productId, { ...current, ...patch }) });
    } catch (e) {
      cleanError(e, "Admin update product");
      return apiError("Could not update product.");
    }
  });

  register("DELETE", "/api/admin/shops/:shopId/products/:productId", "admin", async ({ admin, params, db }) => {
    try {
      const shopId = String(params.shopId || "");
      const productId = String(params.productId || "");
      if (!POST_ID.test(shopId) || !POST_ID.test(productId)) {
        return apiError("Invalid shop or product id.", 400);
      }
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      const current = await readDocument(db, `${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      if (!current) return apiError("Product not found.", 404);
      if (String(current.shopId || "") !== shopId) {
        return apiError("Product does not belong to this shop.", 404);
      }

      if (current.imageMediaId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${current.imageMediaId}`).catch(() => {});
      if (current.originalImageMediaId && current.originalImageMediaId !== current.imageMediaId) {
        await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${current.originalImageMediaId}`).catch(() => {});
      }
      if (Array.isArray(current.extraImageMediaIds)) {
        for (const extraId of current.extraImageMediaIds) {
          if (extraId) await db.deleteDocument(`${SHOP_MEDIA_COLLECTION}/${extraId}`).catch(() => {});
        }
      }
      await db.deleteDocument(`${SHOP_PRODUCTS_COLLECTION}/${productId}`);
      const remaining = await db.queryCollection(SHOP_PRODUCTS_COLLECTION, {
        filters: [fieldFilter("shopId", shopId)],
        limit: 250
      });
      await db.updateDocument(`${SHOPS_COLLECTION}/${shopId}`, {
        productCount: remaining.length,
        updatedAt: FirestoreTimestamp.fromMillis(Date.now())
      }).catch(() => {});

      if (shopData.ownerUid) {
        await addNotification(db, {
          uid: shopData.ownerUid,
          type: "SHOP_PRODUCT_ADMIN",
          title: `Product Hataya Gaya: ${current.title || "Product"}`,
          message: `Admin ne aap ki dukaan "${shopData.name || "My Shop"}" se "${current.title || "product"}" delete kar diya hai.`
        }).catch(() => {});
      }
      await writeLog(db, admin, "ADMIN_PRODUCT_DELETED", "product", productId, `${shopData.name || shopId}: ${current.title || ""}`);
      return json({ ok: true, deleted: true, productCount: remaining.length });
    } catch (e) {
      cleanError(e, "Admin delete product");
      return apiError("Could not delete product.");
    }
  });

  register("POST", "/api/shops/:shopId/pro-plan/request", "auth", async ({ authUser, params, body, db }) => {
    try {
      const shopId = String(params.shopId || "");
      if (!POST_ID.test(shopId)) return apiError("Invalid shop id.", 400);
      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      if (shopData.ownerUid !== authUser.uid) {
        return apiError("Sirf apni dukaan ke liye PRO plan request bhej sakte hain.", 403);
      }
      if (String(shopData.status || "").toUpperCase() !== "APPROVED") {
        return apiError("Pehle Admin se dukaan approve hone ka intezar karein.", 403);
      }
      const parsed = validateProPlanRequestInput(body);
      if (!parsed.ok) return apiError(parsed.error, 400);
      const val = parsed.value;

      const [dupTidRows, pendingRows] = await Promise.all([
        db.queryCollection(SHOP_PRO_REQUESTS_COLLECTION, { filters: [fieldFilter("tid", val.tid)], limit: 1 }),
        db.queryCollection(SHOP_PRO_REQUESTS_COLLECTION, {
          filters: [fieldFilter("shopId", shopId), fieldFilter("status", "PENDING_ADMIN")],
          limit: 1
        })
      ]);
      if (dupTidRows.length) {
        return apiError("Yeh TID pehle istemal ho chuka hai. Naya sahi Payment TID likhein.", 409);
      }
      if (pendingRows.length) {
        return apiError("Aap ki ek PRO request pehle hi Admin approval ke intezar mein hai.", 409);
      }

      const reqId = `pro_${randomHex(8)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      const record = {
        shopId,
        shopName: String(shopData.name || "Dukaan").slice(0, 100),
        shopCity: String(shopData.city || "").slice(0, 60),
        ownerUid: authUser.uid,
        ownerName: String(authUser.displayName || shopData.ownerName || "").slice(0, 100),
        ownerEmail: String(authUser.email || "").slice(0, 254),
        billingCycle: val.billingCycle,
        planLabel: val.planLabel,
        amountPkr: val.amountPkr,
        durationDays: val.durationDays,
        paymentMethod: val.paymentMethod,
        tid: val.tid,
        senderName: val.senderName,
        senderPhone: val.senderPhone,
        note: val.note,
        status: "PENDING_ADMIN",
        adminNote: "",
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${SHOP_PRO_REQUESTS_COLLECTION}/${reqId}`, record);
      await notifyAdminSecurityAlert(db, {
        type: "ADMIN_PRO_REQUEST",
        title: `PRO Plan Request: ${record.shopName}`,
        message: `${val.planLabel} (Rs. ${val.amountPkr}) · ${val.paymentMethod} TID ${val.tid}`
      }).catch(() => {});
      return json({
        ok: true,
        request: {
          id: reqId,
          billingCycle: record.billingCycle,
          planLabel: record.planLabel,
          amountPkr: record.amountPkr,
          durationDays: record.durationDays,
          paymentMethod: record.paymentMethod,
          tid: record.tid,
          status: record.status,
          createdAt: tsMs(nowTs)
        }
      }, 201);
    } catch (e) {
      cleanError(e, "Pro plan request");
      return apiError("PRO plan request submit nahi ho saki.");
    }
  });

  register("GET", "/api/admin/pro-plan-requests", "admin", async ({ db }) => {
    try {
      const rows = await db.queryCollection(SHOP_PRO_REQUESTS_COLLECTION, { limit: 150 });
      const requests = rows
        .map(d => {
          const x = d.fields || {};
          return {
            id: uidFromDocument(d),
            shopId: x.shopId || "",
            shopName: x.shopName || "Dukaan",
            shopCity: x.shopCity || "",
            ownerUid: x.ownerUid || "",
            ownerName: x.ownerName || "",
            ownerEmail: x.ownerEmail || "",
            billingCycle: x.billingCycle || "MONTHLY",
            planLabel: x.planLabel || "Monthly Pro",
            amountPkr: Number(x.amountPkr) || 0,
            durationDays: Number(x.durationDays) || 30,
            paymentMethod: x.paymentMethod || "SadaPay",
            tid: x.tid || "",
            senderName: x.senderName || "",
            senderPhone: x.senderPhone || "",
            note: x.note || "",
            status: x.status || "PENDING_ADMIN",
            adminNote: x.adminNote || "",
            createdAt: tsMs(x.createdAt),
            reviewedAt: tsMs(x.reviewedAt)
          };
        })
        .sort((a, b) => {
          const pa = a.status === "PENDING_ADMIN" ? 0 : 1;
          const pb = b.status === "PENDING_ADMIN" ? 0 : 1;
          if (pa !== pb) return pa - pb;
          return b.createdAt - a.createdAt;
        });
      return json({ ok: true, requests });
    } catch (e) {
      cleanError(e, "Admin pro plan requests");
      return apiError("Could not load PRO plan requests.");
    }
  });

  register("POST", "/api/admin/pro-plan-requests/:requestId/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const requestId = String(params.requestId || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(requestId)) return apiError("Invalid request id.", 400);
      if (action !== "approve" && action !== "reject") return apiError("Invalid action.", 400);
      const reqData = await readDocument(db, `${SHOP_PRO_REQUESTS_COLLECTION}/${requestId}`);
      if (!reqData) return apiError("PRO plan request not found.", 404);
      if (reqData.status !== "PENDING_ADMIN") return apiError("This request has already been reviewed.", 409);
      const adminNote = text(body?.note, 0, 250) || "";
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());

      if (action === "reject") {
        await db.updateDocument(`${SHOP_PRO_REQUESTS_COLLECTION}/${requestId}`, {
          status: "REJECTED", adminNote, reviewedAt: nowTs, updatedAt: nowTs
        });
        if (reqData.ownerUid) {
          await addNotification(db, {
            uid: reqData.ownerUid,
            type: "SHOP_PRO",
            title: `PRO Request Rejected: ${reqData.shopName}`,
            message: `Aap ki ${reqData.planLabel} request verify nahi ho saki.${adminNote ? ` Wajah: ${adminNote}` : ""}`
          }).catch(() => {});
        }
        await writeLog(db, admin, "PRO_REQUEST_REJECT", "pro_request", requestId, `${reqData.shopName} ${reqData.tid}`);
        return json({ ok: true, status: "REJECTED" });
      }

      const shopData = await readDocument(db, `${SHOPS_COLLECTION}/${reqData.shopId}`);
      if (!shopData) return apiError("Shop not found.", 404);
      const billingCycle = normalizeBillingCycle(reqData.billingCycle);
      const newExpMs = computeProPlanExpiryMs(shopData.planExpiresAt, billingCycle);
      const shopPatch = {
        planTier: "PRO",
        planBillingCycle: billingCycle,
        planExpiredAt: null,
        status: "APPROVED",
        planExpiresAt: FirestoreTimestamp.fromMillis(newExpMs),
        updatedAt: nowTs
      };
      await db.updateDocument(`${SHOPS_COLLECTION}/${reqData.shopId}`, shopPatch);
      await db.updateDocument(`${SHOP_PRO_REQUESTS_COLLECTION}/${requestId}`, {
        status: "APPROVED",
        adminNote,
        reviewedAt: nowTs,
        updatedAt: nowTs,
        grantedExpiresAt: FirestoreTimestamp.fromMillis(newExpMs)
      });

      await createShopReferralCommission(db, {
        shopId: reqData.shopId,
        shopData: { ...shopData, ...shopPatch },
        kind: "PRO_UPGRADE",
        amount: 150,
        description: `${reqData.planLabel} referral bonus (${reqData.shopName})`
      }).catch(() => {});
      const cycleKey = new Date().toISOString().slice(0, 7).replace("-", "");
      await creditPartnerCommission(db, {
        commId: `pcom_shop_${reqData.shopId}_${cycleKey}`,
        partnerCode: shopData.referralCodeUsed,
        excludeUid: shopData.ownerUid,
        kind: "SHOP_MONTHLY",
        amount: PARTNER_SHOP_MONTHLY_BONUS,
        status: "APPROVED",
        description: `PRO plan bonus: ${reqData.shopName}`,
        shopId: reqData.shopId,
        shopName: reqData.shopName
      }).catch(() => {});
      if (reqData.ownerUid) {
        await addNotification(db, {
          uid: reqData.ownerUid,
          type: "SHOP_PRO",
          title: `PRO Plan Active: ${reqData.shopName}`,
          message: `Mubarak! Aap ka ${reqData.planLabel} (${reqData.durationDays} din) active ho gaya hai — ab 100 products add kar sakte hain.`
        }).catch(() => {});
      }
      await writeLog(db, admin, "PRO_REQUEST_APPROVE", "pro_request", requestId, `${reqData.shopName} ${billingCycle} Rs.${reqData.amountPkr}`);
      return json({ ok: true, status: "APPROVED", planExpiresAt: newExpMs, shop: serializeShop(reqData.shopId, { ...shopData, ...shopPatch }, true) });
    } catch (e) {
      cleanError(e, "Admin pro plan request action");
      return apiError("Could not review PRO plan request.");
    }
  });

  register("GET", "/api/admin/partners", "admin", async ({ db }) => {
    try {
      const [partRows, resRows, commRows, wRows, setRows, shopRows] = await Promise.all([
        db.queryCollection(PARTNERS_COLLECTION, { limit: 150 }),
        db.queryCollection(RESELLERS_COLLECTION, { limit: 150 }),
        db.queryCollection(COMMISSIONS_COLLECTION, { limit: 350 }),
        db.queryCollection(RESELLER_WITHDRAWALS_COLLECTION, { limit: 150 }),
        db.queryCollection(SHOP_SETTLEMENTS_COLLECTION, { limit: 200 }).catch(() => []),
        db.queryCollection(SHOPS_COLLECTION, { limit: 200 }).catch(() => [])
      ]);
      const uids = new Set();
      for (const d of partRows) { const u = String(d.fields?.uid || "").trim(); if (u) uids.add(u); }
      for (const d of resRows) { const u = String(d.fields?.uid || uidFromDocument(d) || "").trim(); if (u) uids.add(u); }
      for (const d of wRows) { const u = String(d.fields?.resellerUid || "").trim(); if (u) uids.add(u); }
      const userMap = new Map();
      await Promise.all([...uids].map(async uid => {
        const u = await readDocument(db, `users/${uid}`).catch(() => null);
        if (u) userMap.set(uid, u);
      }));
      const shopById = new Map();
      const shopByOwner = new Map();
      for (const d of shopRows) {
        const sid = uidFromDocument(d);
        const s = serializeShop(sid, d.fields || {}, true);
        shopById.set(sid, s);
        if (s.ownerUid && !shopByOwner.has(s.ownerUid)) shopByOwner.set(s.ownerUid, s);
      }
      const partners = partRows
        .map(d => {
          const pd = d.fields || {};
          const uid = String(pd.uid || "").trim();
          const u = userMap.get(uid) || {};
          const linked = uid ? shopByOwner.get(uid) : null;
          return {
            id: uidFromDocument(d),
            ...pd,
            email: pd.email || u.email || "",
            photoPath: pd.photoPath || u.profilePhotoPath || u.photoPath || "",
            photoURL: pd.photoURL || u.photoURL || "",
            shopLogoUrl: pd.shopLogoUrl || linked?.logoUrl || "",
            shopCoverUrl: pd.shopCoverUrl || linked?.coverUrl || "",
            linkedShopId: linked?.id || "",
            linkedShopName: linked?.name || "",
            createdAt: tsMs(pd.createdAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      const resellers = resRows
        .map(d => {
          const rd = d.fields || {};
          const uid = String(rd.uid || uidFromDocument(d) || "").trim();
          const u = userMap.get(uid) || {};
          const linked = uid ? shopByOwner.get(uid) : null;
          return {
            id: uidFromDocument(d),
            ...rd,
            email: rd.email || u.email || "",
            photoPath: rd.photoPath || u.profilePhotoPath || u.photoPath || "",
            photoURL: rd.photoURL || u.photoURL || "",
            shopLogoUrl: linked?.logoUrl || "",
            linkedShopName: linked?.name || "",
            status: rd.status === "ACTIVE" ? "APPROVED" : (rd.status || "PENDING_ADMIN"),
            createdAt: tsMs(rd.createdAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      const commissions = commRows
        .map(d => {
          const cd = d.fields || {};
          const u = userMap.get(String(cd.resellerUid || "").trim()) || {};
          return {
            id: uidFromDocument(d),
            ...cd,
            photoPath: u.profilePhotoPath || u.photoPath || "",
            photoURL: u.photoURL || "",
            createdAt: tsMs(cd.createdAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      const withdrawals = wRows
        .map(d => {
          const wd = d.fields || {};
          const u = userMap.get(String(wd.resellerUid || "").trim()) || {};
          return {
            id: uidFromDocument(d),
            ...wd,
            photoPath: u.profilePhotoPath || u.photoPath || "",
            photoURL: u.photoURL || "",
            createdAt: tsMs(wd.createdAt),
            paidAt: tsMs(wd.paidAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      const shopSettlements = setRows
        .map(d => {
          const s = serializeSettlement(uidFromDocument(d), d.fields);
          const linked = shopById.get(s.shopId);
          return { ...s, shopLogoUrl: linked?.logoUrl || "" };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      const shopCommissionDues = groupCommissionDuesByShop(commissions, shopSettlements).map(row => ({
        ...row,
        shopLogoUrl: shopById.get(row.shopId)?.logoUrl || ""
      }));
      return json({ ok: true, partners, resellers, commissions, withdrawals, shopSettlements, shopCommissionDues });
    } catch (e) {
      cleanError(e, "Admin partners");
      return apiError("Could not load partners.");
    }
  });

  register("POST", "/api/admin/resellers/:uid/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const uid = String(params.uid || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(uid)) return apiError("Invalid reseller id.", 400);
      const data = await readDocument(db, `${RESELLERS_COLLECTION}/${uid}`);
      if (!data) return apiError("Reseller not found.", 404);
      const adminNote = text(body?.note, 0, 250) || "";
      if (action === "delete") {
        await db.deleteDocument(`${RESELLERS_COLLECTION}/${uid}`);
        return json({ ok: true, deleted: true });
      }
      const statusMap = { approve: "APPROVED", reject: "REJECTED", suspend: "SUSPENDED" };
      const status = statusMap[action];
      if (!status) return apiError("Invalid action.", 400);
      let nextCode = data.code || "";
      if (status === "APPROVED" && !nextCode) {
        nextCode = await generateUniqueReferralCode(db, data.displayName || "WM");
      }
      await db.updateDocument(`${RESELLERS_COLLECTION}/${uid}`, {
        status,
        adminNote,
        ...(status === "APPROVED" ? { payoutHold: false, payoutHoldReason: "" } : {}),
        ...(nextCode ? { code: nextCode } : {}),
        updatedAt: FirestoreTimestamp.fromMillis(Date.now())
      });
      await addNotification(db, {
        uid,
        type: "RESELLER_STATUS",
        title: status === "APPROVED" ? "Reseller Workspace Approved!" : `Reseller Account ${status}`,
        message: status === "APPROVED"
          ? `Your unique referral code (${nextCode}) and referral link are now active on your Reseller Dashboard! Share products, set your price margin, and withdraw at Rs. 1,000.`
          : `Your reseller account status is now ${status}.${adminNote ? ` Note: ${adminNote}` : ""}`
      });
      await writeLog(db, admin, `RESELLER_${status}`, "reseller", uid, `${data.displayName || ""} (${nextCode || ""})`);
      return json({ ok: true, status, code: nextCode });
    } catch (e) {
      cleanError(e, "Admin reseller action");
      return apiError("Could not update reseller.");
    }
  });

  register("POST", "/api/admin/withdrawals/:id/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid withdrawal id.", 400);
      const data = await readDocument(db, `${RESELLER_WITHDRAWALS_COLLECTION}/${id}`);
      if (!data) return apiError("Withdrawal request not found.", 404);
      const txRef = text(body?.txRef || body?.note, 0, 120) || "";
      const adminNote = text(body?.note, 0, 250) || "";
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      if (action === "mark-paid") {
        await db.updateDocument(`${RESELLER_WITHDRAWALS_COLLECTION}/${id}`, {
          status: "PAID", txRef, adminNote, paidAt: nowTs, paidBy: admin.uid, updatedAt: nowTs
        });
        if (data.resellerUid) {
          await addNotification(db, {
            uid: data.resellerUid,
            type: "WITHDRAWAL_PAID",
            title: `Withdrawal Paid: Rs. ${Number(data.amount || 0).toLocaleString()}`,
            message: `Your withdrawal was sent to ${data.payoutMethod} (${data.payoutNumber}).${txRef ? ` Ref/TID: ${txRef}` : ""}`
          });
        }
        return json({ ok: true, status: "PAID" });
      }
      if (action === "reject") {
        await db.updateDocument(`${RESELLER_WITHDRAWALS_COLLECTION}/${id}`, { status: "REJECTED", adminNote, updatedAt: nowTs });
        if (data.resellerUid) {
          await addNotification(db, {
            uid: data.resellerUid,
            type: "WITHDRAWAL_REJECTED",
            title: `Withdrawal Returned: Rs. ${Number(data.amount || 0).toLocaleString()}`,
            message: `Your withdrawal was returned to your Available Balance.${adminNote ? ` Reason: ${adminNote}` : ""}`
          });
        }
        return json({ ok: true, status: "REJECTED" });
      }
      return apiError("Invalid action.", 400);
    } catch (e) {
      cleanError(e, "Admin withdrawal action");
      return apiError("Could not update withdrawal.");
    }
  });

  register("POST", "/api/admin/partners/:id/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid partner id.", 400);
      const data = await readDocument(db, `${PARTNERS_COLLECTION}/${id}`);
      if (!data) return apiError("Application not found.", 404);
      if (action === "delete") {
        await db.deleteDocument(`${PARTNERS_COLLECTION}/${id}`);
        return json({ ok: true, deleted: true });
      }
      if (action !== "approve" && action !== "reject") return apiError("Invalid action.", 400);
      const status = action === "approve" ? "APPROVED" : "REJECTED";
      const adminNote = text(body?.note, 0, 250) || "";
      let partnerCode = data.partnerCode || "";
      if (action === "approve" && !partnerCode) {
        partnerCode = await generateUniquePartnerCode(db, data.shopName || data.name || "PT");
      }
      await db.updateDocument(`${PARTNERS_COLLECTION}/${id}`, {
        status,
        adminNote,
        ...(status === "APPROVED" ? { payoutHold: false, payoutHoldReason: "" } : {}),
        ...(partnerCode ? { partnerCode } : {}),
        updatedAt: FirestoreTimestamp.fromMillis(Date.now())
      });
      if (data.uid) {
        await addNotification(db, {
          uid: data.uid,
          type: "PARTNER_STATUS",
          title: action === "approve" ? "Partner Application Approved!" : "Partner Application Update",
          message: action === "approve"
            ? `Welcome! Your ${data.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point"} workspace in ${data.city} is active. Your unique Partner Code is ${partnerCode}.`
            : `Your partner application could not be approved.${adminNote ? ` Reason: ${adminNote}` : ""}`
        });
      }
      await writeLog(db, admin, `PARTNER_${status}`, "partner", id, `${data.name || ""} (${data.city || ""} · ${partnerCode || ""})`);
      return json({ ok: true, status, partnerCode });
    } catch (e) {
      cleanError(e, "Admin partner action");
      return apiError("Could not update partner application.");
    }
  });

  register("POST", "/api/admin/commissions/:id/mark-paid", "admin", async ({ params, admin, db }) => {
    try {
      const id = String(params.id || "");
      if (!POST_ID.test(id)) return apiError("Invalid commission id.", 400);
      const data = await readDocument(db, `${COMMISSIONS_COLLECTION}/${id}`);
      if (!data) return apiError("Commission record not found.", 404);
      await db.updateDocument(`${COMMISSIONS_COLLECTION}/${id}`, {
        status: "PAID", paidAt: FirestoreTimestamp.fromMillis(Date.now()), paidBy: admin.uid
      });
      if (data.resellerUid) {
        await addNotification(db, {
          uid: data.resellerUid,
          type: "COMMISSION_PAID",
          title: `Commission Paid: Rs. ${data.amount}`,
          message: `Your referral commission for ${data.shopName || "a Pro Shop"} has been sent to your payout number.`
        });
      }
      return json({ ok: true, status: "PAID" });
    } catch (e) {
      cleanError(e, "Mark commission paid");
      return apiError("Could not update commission.");
    }
  });

  register("GET", "/api/admin/deals", "admin", async ({ db }) => {
    try {
      const nowMs = Date.now();
      const rows = await db.queryCollection(DEALS_COLLECTION, { limit: 200 });
      const deals = rows
        .map(d => serializeDeal(uidFromDocument(d), d.fields, true, nowMs))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, deals, plans: DEAL_PLANS });
    } catch (e) {
      cleanError(e, "Admin deals");
      return apiError("Could not load featured deals.");
    }
  });

  register("GET", "/api/admin/deals/:dealId/proof", "admin", async ({ params, db }) => {
    try {
      const dealId = String(params.dealId || "");
      if (!POST_ID.test(dealId)) return apiError("Invalid deal id.", 400);
      const shot = await readDocument(db, `${PAYMENT_SHOTS_COLLECTION}/${dealId}`);
      if (!shot) return apiError("Payment proof not found.", 404);
      const mime = ["image/jpeg", "image/png", "image/webp"].includes(shot.mimeType) ? shot.mimeType : "image/jpeg";
      const bytes = base64ToUint8Array(String(shot.base64 || ""));
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store"
        }
      });
    } catch (e) {
      cleanError(e, "Admin deal proof");
      return apiError("Could not load payment proof.");
    }
  });

  register("POST", "/api/admin/deals/:dealId/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const dealId = String(params.dealId || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(dealId)) return apiError("Invalid deal id.", 400);
      const deal = await readDocument(db, `${DEALS_COLLECTION}/${dealId}`);
      if (!deal) return apiError("Deal not found.", 404);
      const nowMs = Date.now();
      const nowTs = FirestoreTimestamp.fromMillis(nowMs);
      const adminNote = text(body?.note, 0, 250) || "";

      if (action === "delete") {
        if (deal.hasProof) await db.deleteDocument(`${PAYMENT_SHOTS_COLLECTION}/${dealId}`).catch(() => {});
        await db.deleteDocument(`${DEALS_COLLECTION}/${dealId}`);
        await writeLog(db, admin, "DEAL_DELETED", "deal", dealId, deal.productTitle || "");
        return json({ ok: true, deleted: true });
      }

      let patch = { updatedAt: nowTs, adminNote };
      if (action === "approve") {
        if (!String(deal.productImageMediaId || "").trim()) {
          return apiError("Cannot approve: Asal product photo lazmi hai.", 400);
        }
        const orig = Math.max(0, Math.round(Number(deal.originalPrice) || 0));
        const sale = Math.max(0, Math.round(Number(deal.dealPrice) || 0));
        const pct = orig > sale && orig > 0 ? Math.round(((orig - sale) / orig) * 100) : 0;
        if (pct < DEAL_MIN_DISCOUNT_PCT) {
          return apiError("Cannot approve: Deal discount kam se kam 10% hona chahiye.", 400);
        }
        const activeRows = await db.queryCollection(DEALS_COLLECTION, { limit: 100 });
        const activeCount = activeRows.filter(row => {
          if (uidFromDocument(row) === dealId) return false;
          const dd = row.fields || {};
          const dOrig = Math.max(0, Math.round(Number(dd.originalPrice) || 0));
          const dSale = Math.max(0, Math.round(Number(dd.dealPrice) || 0));
          const dPct = dOrig > dSale && dOrig > 0 ? Math.round(((dOrig - dSale) / dOrig) * 100) : 0;
          return isDealCurrentlyActive(dd, nowMs) && dPct >= DEAL_MIN_DISCOUNT_PCT && Boolean(dd.productImageMediaId);
        }).length;
        if (activeCount >= DEAL_MAX_ACTIVE) {
          return apiError("Ek time par sirf 6 deals live ho sakti hain. Pehle koi deal end karein ya us ka time khatam hone dein.", 409);
        }
        if (await isDuplicateTid(db, deal.tidNormalized, dealId)) {
          return apiError("Blocked: This Transaction ID (TID) is already used by another approved/pending request.", 409);
        }
        const durationMs = Math.max(1, Number(deal.durationHours) || 24) * 3600 * 1000;
        patch = {
          ...patch,
          status: "APPROVED",
          startsAt: FirestoreTimestamp.fromMillis(nowMs),
          expiresAt: FirestoreTimestamp.fromMillis(nowMs + durationMs),
          approvedBy: admin.uid
        };
      } else if (action === "reject") {
        patch = { ...patch, status: "REJECTED", startsAt: 0, expiresAt: 0 };
      } else if (action === "end") {
        patch = { ...patch, status: "ENDED", expiresAt: FirestoreTimestamp.fromMillis(nowMs) };
      } else {
        return apiError("Invalid deal action.", 400);
      }

      await db.updateDocument(`${DEALS_COLLECTION}/${dealId}`, patch);
      await writeLog(db, admin, `DEAL_${action.toUpperCase()}`, "deal", dealId, `${deal.shopName}: ${deal.productTitle} (${deal.planId})`);

      if (action === "approve" && deal.shopId) {
        const sd = await readDocument(db, `${SHOPS_COLLECTION}/${deal.shopId}`).catch(() => null);
        if (sd?.referralCodeUsed) {
          await creditPartnerCommission(db, {
            commId: `pcom_deal_${dealId}`,
            partnerCode: sd.referralCodeUsed,
            excludeUid: deal.ownerUid,
            kind: "DEAL_BONUS",
            amount: PARTNER_DEAL_BONUS,
            status: "APPROVED",
            description: `Deal hissa: ${deal.shopName} (${deal.productTitle})`,
            shopId: deal.shopId,
            shopName: deal.shopName
          }).catch(() => {});
        }
      }

      if (deal.ownerUid) {
        const msgMap = {
          approve: `Your ${deal.planName} for "${deal.productTitle}" is now LIVE at the top of Buy & Shop!`,
          reject: `Your deal request for "${deal.productTitle}" was rejected.${adminNote ? ` Reason: ${adminNote}` : ""}`,
          end: `Your featured deal for "${deal.productTitle}" has been ended by Admin.`
        };
        await addNotification(db, {
          uid: deal.ownerUid,
          type: "DEAL_STATUS",
          title: action === "approve" ? `Deal Live: ${deal.productTitle}` : `Deal Update: ${deal.productTitle}`,
          message: msgMap[action] || "Deal status updated."
        });
      }
      return json({ ok: true, deal: serializeDeal(dealId, { ...deal, ...patch }, true, nowMs) });
    } catch (e) {
      cleanError(e, "Admin deal action");
      return apiError("Could not update deal.");
    }
  });

  // ---------- SadaPay payments, Earn & Boost, and Anti-AI Screenshot Verification Gate ----------

  register("GET", "/api/public/earn-highlights", "public", async ({ db }) => {
    try {
      const nowMs = Date.now();
      let sponsors = [];
      let urgentPosts = [];
      try {
        const rows = await db.queryCollection(EARN_HIGHLIGHTS_COLLECTION, {
          filters: [fieldFilter("active", true)],
          limit: 60
        });
        const items = rows.map(d => ({ id: uidFromDocument(d), ...(d.fields || {}) }));
        sponsors = items
          .filter(r => r.kind === "SPONSOR" && (!r.expiresAtMs || r.expiresAtMs > nowMs))
          .sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt))
          .slice(0, 20)
          .map(r => ({
            id: r.id,
            shopName: String(r.shopName || "").slice(0, 80),
            city: String(r.city || "").slice(0, 60),
            notes: String(r.notes || "").slice(0, 160),
            expiresAtMs: Number(r.expiresAtMs) || 0
          }));
        urgentPosts = items
          .filter(r => r.kind === "URGENT" && (!r.expiresAtMs || r.expiresAtMs > nowMs))
          .sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt))
          .slice(0, 12)
          .map(r => ({
            id: r.id,
            postId: String(r.postId || "").slice(0, 80),
            title: String(r.title || r.notes || "Urgent Boosted Post").slice(0, 100),
            city: String(r.city || "").slice(0, 60),
            expiresAtMs: Number(r.expiresAtMs) || 0
          }));
      } catch {
        sponsors = [];
        urgentPosts = [];
      }
      return json({
        ok: true,
        paymentDetails: SADAPAY_DETAILS,
        plans: EARN_PLANS,
        sponsors,
        urgentPosts
      }, 200, { "Cache-Control": "public, max-age=30" });
    } catch (e) {
      cleanError(e, "Earn highlights");
      return apiError("Could not load earning & boost details.");
    }
  });

  register("GET", "/api/payments/my", "auth", async ({ authUser, db }) => {
    try {
      const rows = await db.queryCollection(PAYMENTS_COLLECTION, {
        filters: [fieldFilter("uid", authUser.uid)],
        limit: 30
      });
      const requests = rows
        .map(d => {
          const m = d.fields || {};
          return {
            id: uidFromDocument(d),
            planId: m.planId,
            planName: m.planName,
            amount: Number(m.amount) || 0,
            tid: m.tid,
            status: m.status,
            city: m.city || "",
            shopName: m.shopName || "",
            postId: m.postId || "",
            verificationVerdict: m.verificationVerdict || "BASIC_PASSED",
            aiChecked: Boolean(m.aiChecked),
            adminNote: m.adminNote || "",
            createdAt: tsMs(m.createdAt),
            reviewedAt: tsMs(m.reviewedAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, requests });
    } catch (e) {
      cleanError(e, "My payments");
      return apiError("Could not load your payment history.");
    }
  });

  register("POST", "/api/payments/verify-and-submit", "auth", async ({ request, env, authUser, body, db }) => {
    try {
      const lim = await rateLimit(request, db, env, 10, 15 * 60 * 1000, "payment-submit");
      if (lim) return lim;

      const planId = String(body?.planId || "").trim().toUpperCase();
      const plan = EARN_PLAN_MAP.get(planId);
      if (!plan) {
        return apiError("Please select a valid Boost, Sponsor, or QR Tag plan.", 400);
      }

      const amount = Math.round(Number(body?.amount));
      if (!Number.isFinite(amount) || amount < plan.price || amount > 500000) {
        return apiError(`Minimum payment for ${plan.name} is Rs. ${plan.price}.`, 400);
      }

      const tid = normalizePaymentTid(body?.tid);
      if (tid.length < 5) {
        return apiError("Please enter a valid SadaPay Transaction ID / Reference (at least 5 characters).", 400);
      }

      const city = text(body?.city, 2, 60) || "";
      const shopName = text(body?.shopName, 0, 80) || "";
      const postId = text(body?.postId, 0, 100) || "";
      const notes = text(body?.notes, 0, 300) || "";
      if (plan.kind === "SPONSOR" && shopName.length < 2) {
        return apiError("Please enter your Shop or Safe Handover Point name.", 400);
      }
      if (plan.kind === "URGENT" && !postId && notes.length < 4) {
        return apiError("Please add your Post ID or item title so Admin knows which post to boost.", 400);
      }

      const parsedShot = parsePaymentDataUrlWeb(body?.screenshotDataUrl);
      if (!parsedShot) {
        return apiError("Please attach a valid JPG, PNG, or WebP payment screenshot (max 2.5 MB).", 400);
      }

      // 1. Magic-byte, size, and EXIF/XMP/PNG AI & photo-editor metadata inspection.
      const metaCheck = await inspectPaymentScreenshotBytes(parsedShot.bytes);
      if (!metaCheck.ok || metaCheck.blocked) {
        return json({
          ok: false,
          blocked: true,
          verdict: metaCheck.verdict,
          error: metaCheck.reason
        }, 422);
      }

      // 2. Duplicate Transaction ID (TID) and duplicate image hash checks.
      const [tidDupRows, hashDupRows] = await Promise.all([
        db.queryCollection(PAYMENTS_COLLECTION, { filters: [fieldFilter("tid", tid)], limit: 1 }),
        db.queryCollection(PAYMENTS_COLLECTION, { filters: [fieldFilter("imageSha256", metaCheck.sha256)], limit: 1 })
      ]);
      if (tidDupRows.length) {
        return json({
          ok: false,
          blocked: true,
          verdict: "DUPLICATE_TID",
          error: "Blocked: This Transaction ID (TID) has already been submitted before."
        }, 409);
      }
      if (hashDupRows.length) {
        return json({
          ok: false,
          blocked: true,
          verdict: "DUPLICATE_SCREENSHOT",
          error: "Blocked: This exact screenshot has already been uploaded before."
        }, 409);
      }

      // 3. Server-side Gemini Vision forensic verification when GEMINI_API_KEY is configured.
      const aiCheck = await verifyScreenshotWithGeminiWeb(env, parsedShot.base64, metaCheck.mimeType, {
        amount: plan.price,
        tid
      });

      if (aiCheck.aiChecked) {
        if (aiCheck.verdict !== "AUTHENTIC") {
          const verdictMessages = {
            AI_GENERATED: "Blocked: Our screenshot checker detected signs that this image may be AI-generated. It was NOT sent to Admin.",
            EDITED: "Blocked: Our screenshot checker detected signs of editing or tampering on this receipt. It was NOT sent to Admin.",
            NOT_A_RECEIPT: "Blocked: The uploaded image does not look like a genuine SadaPay or Pakistani wallet payment receipt. It was NOT sent to Admin.",
            SUSPICIOUS: "Blocked: This screenshot could not pass authenticity checks. Please upload a clear, original unedited SadaPay screenshot."
          };
          const detail = aiCheck.reasons.length ? ` (${aiCheck.reasons[0]})` : "";
          return json({
            ok: false,
            blocked: true,
            verdict: aiCheck.verdict,
            reasons: aiCheck.reasons,
            error: `${verdictMessages[aiCheck.verdict] || verdictMessages.SUSPICIOUS}${detail}`
          }, 422);
        }

        if (aiCheck.detectedAmount > 0 && aiCheck.detectedAmount < plan.price) {
          return json({
            ok: false,
            blocked: true,
            verdict: "AMOUNT_MISMATCH",
            error: `Blocked: Screenshot shows Rs. ${aiCheck.detectedAmount}, which is less than Rs. ${plan.price} required for ${plan.name}.`
          }, 422);
        }

        const detectedDigits = String(aiCheck.detectedNumber || "").replace(/\D/g, "");
        if (detectedDigits.length >= 4 && !detectedDigits.endsWith(SADAPAY_DETAILS.lastFour)) {
          return json({
            ok: false,
            blocked: true,
            verdict: "WRONG_RECIPIENT",
            error: `Blocked: Screenshot recipient number does not match SadaPay ${SADAPAY_DETAILS.displayNumber} (${SADAPAY_DETAILS.accountName}).`
          }, 422);
        }
      }

      // 4. Passed all active checks — save screenshot privately and enqueue for Admin approval.
      const requestId = `pay_${randomHex(10)}`;
      const nowTs = FirestoreTimestamp.fromMillis(Date.now());
      await db.setDocument(`${PAYMENT_SHOTS_COLLECTION}/${requestId}`, {
        uid: authUser.uid,
        mimeType: metaCheck.mimeType,
        base64: parsedShot.base64,
        sizeBytes: metaCheck.sizeBytes,
        sha256: metaCheck.sha256,
        createdAt: nowTs
      });

      const record = {
        uid: authUser.uid,
        userName: String(authUser.displayName || "").slice(0, 100),
        userEmail: String(authUser.email || "").slice(0, 254),
        planId: plan.id,
        planName: plan.name,
        planKind: plan.kind,
        durationHours: plan.durationHours,
        amount,
        expectedAmount: plan.price,
        tid,
        city,
        shopName,
        postId,
        notes,
        imageSha256: metaCheck.sha256,
        imageMimeType: metaCheck.mimeType,
        imageSizeBytes: metaCheck.sizeBytes,
        aiChecked: aiCheck.aiChecked,
        verificationVerdict: aiCheck.verdict,
        verificationConfidence: aiCheck.confidence,
        verificationReasons: aiCheck.reasons,
        detectedRecipient: aiCheck.detectedRecipient,
        detectedNumber: aiCheck.detectedNumber,
        detectedAmount: aiCheck.detectedAmount,
        detectedTid: aiCheck.detectedTid,
        status: "PENDING_ADMIN",
        adminNote: "",
        createdAt: nowTs,
        updatedAt: nowTs
      };
      await db.setDocument(`${PAYMENTS_COLLECTION}/${requestId}`, record);

      return json({
        ok: true,
        requestId,
        status: "PENDING_ADMIN",
        aiChecked: aiCheck.aiChecked,
        verificationVerdict: aiCheck.verdict,
        verificationReasons: aiCheck.reasons,
        message: aiCheck.aiChecked
          ? "Screenshot passed AI authenticity checks and was sent to Admin for final SadaPay confirmation."
          : "Screenshot passed file, metadata, and duplicate checks and was sent to Admin for SadaPay verification."
      }, 201);
    } catch (e) {
      cleanError(e, "Payment verify-and-submit");
      return apiError("Could not verify or submit your payment screenshot right now.");
    }
  });

  register("GET", "/api/admin/payment-requests", "admin", async ({ db }) => {
    try {
      const rows = await db.queryCollection(PAYMENTS_COLLECTION, { limit: 100 });
      const requests = rows
        .map(d => {
          const m = d.fields || {};
          return {
            id: uidFromDocument(d),
            uid: m.uid,
            userName: m.userName || "",
            userEmail: m.userEmail || "",
            planId: m.planId,
            planName: m.planName,
            planKind: m.planKind || "URGENT",
            amount: Number(m.amount) || 0,
            expectedAmount: Number(m.expectedAmount) || 0,
            tid: m.tid,
            city: m.city || "",
            shopName: m.shopName || "",
            postId: m.postId || "",
            notes: m.notes || "",
            imageMimeType: m.imageMimeType || "image/jpeg",
            imageSizeBytes: Number(m.imageSizeBytes) || 0,
            aiChecked: Boolean(m.aiChecked),
            verificationVerdict: m.verificationVerdict || "BASIC_PASSED",
            verificationConfidence: Number(m.verificationConfidence) || 0,
            verificationReasons: Array.isArray(m.verificationReasons) ? m.verificationReasons : [],
            detectedRecipient: m.detectedRecipient || "",
            detectedNumber: m.detectedNumber || "",
            detectedAmount: Number(m.detectedAmount) || 0,
            detectedTid: m.detectedTid || "",
            status: m.status || "PENDING_ADMIN",
            adminNote: m.adminNote || "",
            createdAt: tsMs(m.createdAt),
            reviewedAt: tsMs(m.reviewedAt)
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ ok: true, paymentDetails: SADAPAY_DETAILS, requests });
    } catch (e) {
      cleanError(e, "Admin payment-requests");
      return apiError("Could not load payment requests.");
    }
  });

  register("GET", "/api/admin/payment-requests/:id/screenshot", "admin", async ({ params, db }) => {
    try {
      const id = String(params.id || "");
      if (!POST_ID.test(id)) return apiError("Invalid payment id.", 400);
      const shot = await readDocument(db, `${PAYMENT_SHOTS_COLLECTION}/${id}`);
      if (!shot) return apiError("Screenshot not found.", 404);
      const mime = ["image/jpeg", "image/png", "image/webp"].includes(shot.mimeType) ? shot.mimeType : "image/jpeg";
      const bytes = base64ToUint8Array(String(shot.base64 || ""));
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store"
        }
      });
    } catch (e) {
      cleanError(e, "Admin payment screenshot");
      return apiError("Could not load screenshot.");
    }
  });

  register("POST", "/api/admin/payment-requests/:id/:action", "admin", async ({ admin, params, body, db }) => {
    try {
      const id = String(params.id || "");
      const action = String(params.action || "").toLowerCase();
      if (!POST_ID.test(id)) return apiError("Invalid payment id.", 400);
      if (action !== "approve" && action !== "reject") {
        return apiError("Invalid action.", 400);
      }
      const reqData = await readDocument(db, `${PAYMENTS_COLLECTION}/${id}`);
      if (!reqData) return apiError("Payment request not found.", 404);
      const nowMs = Date.now();
      const nowTs = FirestoreTimestamp.fromMillis(nowMs);
      const adminNote = text(body?.note, 0, 300) || "";
      const nextStatus = action === "approve" ? "APPROVED" : "REJECTED";

      await db.updateDocument(`${PAYMENTS_COLLECTION}/${id}`, {
        status: nextStatus,
        adminNote,
        reviewedBy: admin.uid,
        reviewedAt: nowTs,
        updatedAt: nowTs
      });

      if (action === "approve" && (reqData.planKind === "SPONSOR" || reqData.planKind === "URGENT")) {
        const durationHours = Math.max(1, Number(reqData.durationHours) || 24);
        const expiresAtMs = nowMs + durationHours * 3600_000;
        await db.setDocument(`${EARN_HIGHLIGHTS_COLLECTION}/${id}`, {
          active: true,
          kind: reqData.planKind,
          planId: reqData.planId,
          uid: reqData.uid,
          shopName: reqData.shopName || "",
          postId: reqData.postId || "",
          title: reqData.planKind === "SPONSOR" ? (reqData.shopName || "Safe Handover Point") : (reqData.notes || reqData.postId || "Urgent Boosted Post"),
          city: reqData.city || "",
          notes: reqData.notes || "",
          expiresAtMs,
          createdAt: nowTs
        });
      } else if (action === "reject") {
        await db.deleteDocument(`${EARN_HIGHLIGHTS_COLLECTION}/${id}`).catch(() => {});
      }

      if (reqData.uid) {
        await addNotification(db, {
          uid: reqData.uid,
          type: "PAYMENT_STATUS",
          title: action === "approve" ? `Payment Approved: ${reqData.planName}` : `Payment Rejected: ${reqData.planName}`,
          message: action === "approve"
            ? `Your SadaPay payment (TID: ${reqData.tid}) was confirmed by Admin and activated.${adminNote ? ` Note: ${adminNote}` : ""}`
            : `Your SadaPay payment request (TID: ${reqData.tid}) could not be approved.${adminNote ? ` Reason: ${adminNote}` : ""}`
        });
      }

      await writeLog(db, admin, `PAYMENT_${nextStatus}`, "payment_request", id, `${reqData.planId} Rs.${reqData.amount} TID:${reqData.tid}`);
      return json({ ok: true, status: nextStatus, adminNote });
    } catch (e) {
      cleanError(e, "Admin payment action");
      return apiError("Could not update payment request.");
    }
  });

  // ---------- Public Hero Wall (privacy-first: first name + city only) ----------
  register("GET", "/api/public/hero-wall", "public", async ({ db }) => {
    const monthKey = currentMonthKey();
    try {
      const [heroDocs, returnDocs, thanksDocs] = await Promise.all([
        db.queryCollection("heroes", { limit: 100 }).catch(() => []),
        db.queryCollection("returns", { filters: [fieldFilter("status", "VERIFIED")], limit: 200 }).catch(() => []),
        db.queryCollection("hero_thanks", { limit: 200 }).catch(() => [])
      ]);
      const thanksByUid = new Map();
      for (const d of thanksDocs || []) {
        thanksByUid.set(uidFromDocument(d), Math.max(0, Math.floor(Number(d.fields?.count) || 0)));
      }
      const latestReturnByFinder = new Map();
      const monthlyCountByFinder = new Map();
      const totalVerifiedByFinder = new Map();
      let monthlyTotalReturned = 0;
      let allTimeTotalReturned = 0;
      for (const d of returnDocs || []) {
        const r = d.fields || {};
        if (r.status !== "VERIFIED") continue;
        allTimeTotalReturned++;
        const verifiedAtMs = toMillis(r.verifiedAt) || toMillis(r.updatedAt) || 0;
        const inMonth = verifiedAtMs > 0 && currentMonthKey(verifiedAtMs) === monthKey;
        if (inMonth) monthlyTotalReturned++;
        const fid = String(r.finderId || "").trim();
        if (!fid) continue;
        totalVerifiedByFinder.set(fid, (totalVerifiedByFinder.get(fid) || 0) + 1);
        if (inMonth) monthlyCountByFinder.set(fid, (monthlyCountByFinder.get(fid) || 0) + 1);
        const prev = latestReturnByFinder.get(fid);
        if (!prev || verifiedAtMs > prev.verifiedAtMs) {
          const snap = r.itemSnapshot || {};
          latestReturnByFinder.set(fid, {
            title: escapeCnicAndPhone(snap.title || "", ""),
            category: escapeCnicAndPhone(snap.category || "", ""),
            city: sanitizeCity(snap.cityName || ""),
            verifiedAtMs
          });
        }
      }
      const heroes = (heroDocs || [])
        .map(d => {
          const h = d.fields || {};
          if (h.status === "PENDING" || h.status === "REJECTED") return null;
          const uid = String(h.uid || uidFromDocument(d) || "").trim();
          const lr = latestReturnByFinder.get(uid);
          const verifiedReturns = Math.max(Number(h.verifiedReturns) || 0, totalVerifiedByFinder.get(uid) || 0);
          if (verifiedReturns <= 0) return null;
          const monthlyReturns = Math.max(
            monthlyCountByFinder.get(uid) || 0,
            h.month === monthKey ? (Number(h.monthlyStars) || 0) : 0
          );
          return normalizeHeroRecord({
            uid,
            firstName: sanitizeFirstName(h.firstName || h.displayName || "Hero"),
            city: sanitizeCity(lr?.city || h.city || "Shorkot"),
            photoUrl: uid ? `/api/profile-photos/${encodeURIComponent(uid)}` : "",
            verifiedReturns,
            monthlyReturns,
            monthlyStars: Number(h.monthlyStars) || monthlyReturns,
            reputationScore: Number(h.reputationScore) || 100,
            thanksCount: thanksByUid.get(uid) || 0,
            lastItemTitle: lr?.title || "",
            lastItemCategory: lr?.category || "",
            lastReturnedAt: lr?.verifiedAtMs || toMillis(h.updatedAt) || 0,
            verified: true
          }, monthKey);
        })
        .filter(Boolean);
      const champDocs = await db.queryCollection(MONTHLY_CHAMPIONS_COLLECTION, { limit: 24 }).catch(() => []);
      const monthlyChampions = (champDocs || [])
        .map(d => ({ monthKey: uidFromDocument(d), ...(d.fields || {}) }))
        .sort((a, b) => String(b.monthKey || "").localeCompare(String(a.monthKey || "")))[0] || null;
      return json({ ok: true, heroes, monthlyTotalReturned, allTimeTotalReturned, monthKey, monthlyChampions }, 200, {
        "Cache-Control": "public, max-age=30"
      });
    } catch (e) {
      cleanError(e, "Public hero-wall");
      return json({ ok: true, heroes: [], monthlyTotalReturned: 0, allTimeTotalReturned: 0, monthKey, monthlyChampions: null });
    }
  });

  register("POST", "/api/public/hero-wall/:heroId/thank", "public", async ({ request, params, db, env }) => {
    const lim = await rateLimit(request, db, env, 30, 60 * 1000, "hero-thank");
    if (lim) return lim;
    const heroId = String(params.heroId || "").trim();
    if (!POST_ID.test(heroId)) return apiError("Hero ID sahi nahi hai.", 400);
    try {
      const hero = await readDocument(db, `heroes/${heroId}`);
      if (!hero || (Number(hero.verifiedReturns) || 0) <= 0) {
        return apiError("Hero nahi mila.", 404);
      }
      const existing = await readDocument(db, `hero_thanks/${heroId}`);
      const nextCount = Math.max(0, Math.floor(Number(existing?.count) || 0)) + 1;
      await db.setDocument(`hero_thanks/${heroId}`, {
        count: nextCount,
        updatedAt: FirestoreTimestamp.fromMillis(Date.now())
      });
      return json({ ok: true, heroId, thanksCount: nextCount });
    } catch (e) {
      cleanError(e, "Hero thank");
      return apiError("Shukriya save nahi ho saka.");
    }
  });
}
