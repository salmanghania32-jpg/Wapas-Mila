// WAPAS MILA - secure server (Phase 1)
// * Serves the website from /public (so "npm start" is all you need locally)
// * Verifies the private admin access code (server-side only)
// * Performs every admin action (approve/reject/block/unblock, cities, settings)
//   with the Firebase Admin SDK and writes the Admin Activity Log.
import "dotenv/config";
import express from "express";
import cors from "cors";
import nodemailer from "nodemailer";
import { GoogleGenAI, Type } from "@google/genai";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { inflateSync } from "node:zlib";
import path from "path";
import { fileURLToPath } from "url";
import { adminConfigured, adminAuth, adminDb, adminMessaging, adminStorage, FieldValue, Timestamp, FIREBASE_PROJECT_ID } from "./firebaseAdmin.js";
import { verifyCode } from "./codeHash.js";
import { currentMonthKey, sanitizeFirstName, sanitizeCity, escapeCnicAndPhone, normalizeHeroRecord } from "../public/hero-wall-logic.js";
import { shouldHoldPayoutOnWalletChange, evaluateReferralFraud } from "../public/partner-security-logic.js";
import { normalizeDeliveryLocation } from "../public/order-location-logic.js";
import {
  PRO_PLANS,
  normalizeBillingCycle,
  getEffectivePlanState,
  canAddNewProduct,
  computeProPlanExpiryMs,
  validateProPlanRequestInput
} from "../public/pro-plan-logic.js";
import { computeShopCommissionSummary, groupCommissionDuesByShop, validateSettlementInput } from "../public/commission-settlement-logic.js";
import {
  MANUAL_PAYOUT_ACCOUNT,
  ledgerWalletDocId,
  normalizeLedgerTid,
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
import {
  cityId,
  PROVINCES,
  COUNTRY,
  CITY_DATA,
  DISTRICT_DATA,
  isAllPakistanEnabled,
  mergeAllPakistanCities
} from "../public/cities.js";
import { isPubliclyVisiblePost, matchesSavedSearch, ownsNotification, resolveReturnParties, scoreMatch } from "./domain.js";
import {
  REVIEW_LIMITS, REVIEW_OPEN_STATUSES, REVIEW_ADMIN_STATUSES, EMAIL_MAX_ATTEMPTS,
  evaluateReviewEligibility, emailDeliveryId, approvalEmail, retryDelayMs, shouldAttempt,
  itemSnapshotFrom, isReturnedPost, canMarkReturned, buildMemberReturnedItem, heroSummary,
  detectProhibitedShare, extractAsciiAndPdfStrings, extractPdfInspectableText,
  findNearestPakistanCity, evaluateVpnSignals, analyzeLostFoundQuery,
  COMMUNITY_CATEGORIES, normalizeCommunityCategory, formatCommunityAuthorName, sanitizeCommunityPostForMember
} from "../cloudflare-workers/workspace-logic.js";
import { toMs, unreadCount } from "../public/chat-receipts.js";
import { fetchDailyOnlineWelcomePhotos } from "../public/welcome-feed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;

const rawSessionMinutes = Number(process.env.ADMIN_SESSION_MINUTES);
const sessionMinutes = Number.isFinite(rawSessionMinutes) && rawSessionMinutes >= 5 ? rawSessionMinutes : 120;
if (!process.env.ADMIN_SESSION_MINUTES) {
  console.warn("INFO: ADMIN_SESSION_MINUTES not set; defaulting to 120 minutes.");
}

const rawOwnerEmail = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
const OWNER_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawOwnerEmail) ? rawOwnerEmail : "";
const SCRYPT_HASH_PATTERN = /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/i;
const rawAdminHash = String(process.env.ADMIN_CODE_HASH || "");
const rawIdCardHash = String(process.env.ADMIN_ID_CARD_HASH || "");
const rawFavThingHash = String(process.env.ADMIN_FAV_THING_HASH || "");
const ADMIN_HASH_VALID = SCRYPT_HASH_PATTERN.test(rawAdminHash);
const ADMIN_PAIR_VALID = SCRYPT_HASH_PATTERN.test(rawIdCardHash) && SCRYPT_HASH_PATTERN.test(rawFavThingHash);
const ADMIN_SECRET_VALID = ADMIN_PAIR_VALID || ADMIN_HASH_VALID;
const adminUnlockReady = adminConfigured && Boolean(OWNER_EMAIL);
if (!adminUnlockReady) {
  console.warn("INFO: Admin panel unlock is disabled until OWNER_EMAIL and Firebase Admin credentials are configured.");
}

const SESSION_MS = sessionMinutes * 60 * 1000;
const RATE_LIMIT_HMAC_KEY = String(process.env.RATE_LIMIT_HMAC_KEY || "").length >= 32
  ? String(process.env.RATE_LIMIT_HMAC_KEY)
  : randomBytes(32).toString("hex");
if (String(process.env.RATE_LIMIT_HMAC_KEY || "").length < 32) {
  console.warn("INFO: RATE_LIMIT_HMAC_KEY not configured (min 32 chars); using ephemeral in-memory rate-limit key.");
}
const DEFAULT_PUBLIC_SITE_URL = "https://wapasmila.store";
const EMAIL_KEY_CANDIDATES = [
  "EMAIL_API_KEY",
  "RESEND_API_KEY",
  "RESEND_KEY",
  "MAIL_API_KEY",
  "EMAIL_KEY",
  "RESEND_TOKEN",
  "EMAIL_TOKEN",
  "EMAIL_SECRET",
  "RESEND_SECRET",
  "MAIL_KEY"
];
const EMAIL_KEY_NORMALIZED = new Set([
  "EMAILAPIKEY",
  "RESENDAPIKEY",
  "RESENDKEY",
  "MAILAPIKEY",
  "EMAILKEY",
  "RESENDTOKEN",
  "EMAILTOKEN",
  "EMAILSECRET",
  "RESENDSECRET",
  "MAILKEY",
  "RESENDAPI",
  "EMAILAPI",
  "MAILAPI"
]);
const NON_KEY_EMAIL_ENVS = new Set(["EMAILFROM", "MAILFROM", "RESENDFROM", "EMAILAPIURL", "OWNEREMAIL", "PUBLICSITEURL"]);

function cleanSecretEnvValue(raw) {
  let value = String(raw ?? "").trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (/^bearer\s+/i.test(value)) {
    value = value.replace(/^bearer\s+/i, "").trim();
  }
  return value;
}

function normalizeEnvKeyName(key) {
  return String(key || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function resolveEmailApiKeyExpress(env = process.env) {
  for (const name of EMAIL_KEY_CANDIDATES) {
    const cleaned = cleanSecretEnvValue(env?.[name]);
    if (cleaned) return { apiKey: cleaned, source: name };
  }
  const keys = Object.keys(env || {});
  for (const key of keys) {
    if (typeof env[key] !== "string") continue;
    const norm = normalizeEnvKeyName(key);
    if (!norm || NON_KEY_EMAIL_ENVS.has(norm)) continue;
    if (EMAIL_KEY_NORMALIZED.has(norm)) {
      const cleaned = cleanSecretEnvValue(env[key]);
      if (cleaned) return { apiKey: cleaned, source: key };
    }
  }
  for (const key of keys) {
    if (typeof env[key] !== "string") continue;
    const norm = normalizeEnvKeyName(key);
    if (!norm || NON_KEY_EMAIL_ENVS.has(norm)) continue;
    if (!/(EMAIL|RESEND|MAIL|SMTP)/.test(norm)) continue;
    const cleaned = cleanSecretEnvValue(env[key]);
    if (cleaned.startsWith("re_") && cleaned.length >= 16) {
      return { apiKey: cleaned, source: key };
    }
  }
  return { apiKey: "", source: "" };
}

function resolveEmailFromExpress(env = process.env) {
  for (const name of ["EMAIL_FROM", "MAIL_FROM", "RESEND_FROM"]) {
    let value = String(env?.[name] ?? "").trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1).trim();
    }
    if (value) return value;
  }
  return "";
}

const EMAIL_FROM = resolveEmailFromExpress(process.env);
const EMAIL_KEY_INFO = resolveEmailApiKeyExpress(process.env);
const EMAIL_API_KEY = EMAIL_KEY_INFO.apiKey;
const EMAIL_API_URL = cleanSecretEnvValue(process.env.EMAIL_API_URL) || "https://api.resend.com/emails";
const PUBLIC_SITE_URL = String(process.env.PUBLIC_SITE_URL || "").replace(/\/+$/, "");
let mailTransport = null;
if (process.env.EMAIL_SMTP_URL && EMAIL_FROM) {
  try {
    mailTransport = nodemailer.createTransport(process.env.EMAIL_SMTP_URL);
  } catch (error) {
    console.warn("INFO: Invalid EMAIL_SMTP_URL; SMTP alerts disabled:", error.message);
  }
}
const emailAlertsEnabled = Boolean((mailTransport || EMAIL_API_KEY) && EMAIL_FROM);

function resolveSiteUrlExpress(req, fallback = "") {
  const configuredUrl = String(PUBLIC_SITE_URL || fallback || "").trim().replace(/\/+$/, "");
  if (configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
    } catch { /* ignore invalid */ }
  }
  if (req) {
    const host = String(req.get?.("host") || "").trim();
    const proto = String(req.protocol || "https").toLowerCase();
    if (host && (proto === "https" || proto === "http")) {
      try {
        return new URL(`${proto}://${host}`).origin;
      } catch { /* ignore invalid */ }
    }
  }
  return DEFAULT_PUBLIC_SITE_URL;
}

function getEmailConfigStatusExpress(req) {
  const hasSmtp = Boolean(mailTransport);
  const hasResend = Boolean(EMAIL_API_KEY);
  const hasFrom = Boolean(EMAIL_FROM);
  const resolvedSite = resolveSiteUrlExpress(req);
  const hasSiteUrl = Boolean(resolvedSite);
  const missing = [];
  if (!hasSmtp && !hasResend) missing.push("EMAIL_SMTP_URL or EMAIL_API_KEY");
  if (!hasFrom) missing.push("EMAIL_FROM");
  if (!hasSiteUrl) missing.push("PUBLIC_SITE_URL");
  return {
    configured: Boolean((hasSmtp || hasResend) && hasFrom && hasSiteUrl),
    provider: hasSmtp ? "SMTP" : hasResend ? "RESEND" : "NONE",
    runtime: "node-express",
    providerSource: hasSmtp ? "EMAIL_SMTP_URL" : EMAIL_KEY_INFO.source,
    fromAddress: EMAIL_FROM,
    hasProvider: hasSmtp || hasResend,
    hasFrom,
    hasSiteUrl,
    siteUrl: resolvedSite,
    missing
  };
}

if (!emailAlertsEnabled) console.warn("INFO: Optional email alerts are disabled until EMAIL_SMTP_URL (or EMAIL_API_KEY / RESEND_API_KEY) and EMAIL_FROM are configured.");
if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);

app.disable("x-powered-by");
const defaultJsonParser = express.json({ limit: "300kb" });
const paymentUploadJsonParser = express.json({ limit: "4mb" });
app.use((req, res, next) => {
  const isPaymentUpload = req.method === "POST" && (req.path === "/api/payments/verify-and-submit" || req.path === "/api/deals");
  const isShopMediaUpload = (req.method === "POST" || req.method === "PUT")
    && /^\/api\/(shops|products)(\/|$)/.test(req.path);
  if (isPaymentUpload || isShopMediaUpload) {
    return paymentUploadJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});
app.use((err, _req, res, next) => {
  if (!err) return next();
  if (err.type === "entity.too.large" || err.status === 413) {
    return res.status(413).json({ error: "Image or request is too large (max 4 MB). Please upload a smaller photo." });
  }
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ error: "Invalid request data. Please refresh and try again." });
  }
  return next(err);
});
function stripUnsafeKeys(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) stripUnsafeKeys(value[i], depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      delete value[key];
    } else {
      stripUnsafeKeys(value[key], depth + 1);
    }
  }
  return value;
}
app.use((req, _res, next) => {
  if (req.body && typeof req.body === "object") stripUnsafeKeys(req.body);
  if (req.query && typeof req.query === "object") stripUnsafeKeys(req.query);
  next();
});
const origins = (process.env.CORS_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
if (origins.length) app.use("/api", cors({ origin: origins }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("X-Download-Options", "noopen");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com https://*.run.app",
    "script-src 'self' https://www.gstatic.com https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://*.googleusercontent.com https://firebasestorage.googleapis.com https://www.bing.com https://picsum.photos https://fastly.picsum.photos",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebaseapp.com https://firebasestorage.googleapis.com https://apis.google.com https://accounts.google.com https://www.gstatic.com https://*.cloudfunctions.net",
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://apis.google.com",
    "worker-src 'self'",
    "manifest-src 'self'"
  ].join("; "));
  next();
});
app.use("/api", (req, res, next) => {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.get("/api/health", (req, res) => res.json({
  ok: true,
  provinces: PROVINCES.length,
  runtime: "node-express",
  adminConfigured,
  ownerEmailConfigured: Boolean(OWNER_EMAIL),
  adminCodeConfigured: ADMIN_SECRET_VALID,
  adminPairConfigured: ADMIN_PAIR_VALID,
  adminPasscodeConfigured: ADMIN_HASH_VALID,
  adminUnlockReady,
  emailConfigured: emailAlertsEnabled,
  emailFromConfigured: Boolean(EMAIL_FROM),
  emailProviderSource: mailTransport ? "EMAIL_SMTP_URL" : EMAIL_KEY_INFO.source,
  publicSiteUrl: resolveSiteUrlExpress(req)
}));

function decodeRestValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("nullValue" in val) return null;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("stringValue" in val) return String(val.stringValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("timestampValue" in val) {
    const ms = Date.parse(val.timestampValue);
    return Number.isFinite(ms) ? Timestamp.fromMillis(ms) : null;
  }
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(decodeRestValue);
  if ("mapValue" in val) return decodeRestFields(val.mapValue.fields || {});
  return null;
}

function decodeRestFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decodeRestValue(v)]));
}

async function fetchProfileViaRest(uid, idToken) {
  if (!uid || !idToken) return null;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${idToken}` } });
    if (!response.ok) return null;
    const docData = await response.json();
    if (!docData?.fields) return null;
    const profile = decodeRestFields(docData.fields);
    await adminDb.doc("users/" + uid).set(profile, { merge: true }).catch(() => {});
    return profile;
  } catch {
    return null;
  }
}

async function recoverProfileByVerifiedEmail(decoded) {
  if (!adminConfigured || !decoded?.uid || decoded.email_verified !== true) return null;
  const email = String(decoded.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  try {
    const matches = await adminDb.collection("users").where("email", "==", email).limit(5).get();
    let candidate = matches.docs.find(d => d.id !== decoded.uid && String(d.data()?.email || "").trim().toLowerCase() === email);
    if (!candidate) {
      const authByEmail = await adminAuth.getUserByEmail(email).catch(() => null);
      if (authByEmail?.uid && authByEmail.uid !== decoded.uid) {
        const directSnap = await adminDb.doc("users/" + authByEmail.uid).get().catch(() => null);
        if (directSnap?.exists) candidate = directSnap;
      }
    }
    if (!candidate) return null;
    const oldUid = candidate.id;
    const oldData = candidate.data() || {};
    // Ensure the previous UID is either orphaned or belongs to the exact same email.
    try {
      const oldAuth = await adminAuth.getUser(oldUid);
      if (oldAuth?.email && String(oldAuth.email).trim().toLowerCase() !== email) {
        return null;
      }
    } catch (err) {
      if (err?.code !== "auth/user-not-found") return null;
    }
    const isOwner = Boolean(OWNER_EMAIL && email === OWNER_EMAIL);
    const recovered = {
      ...oldData,
      uid: decoded.uid,
      email,
      role: isOwner ? oldData.role || "user" : "user",
      linkedFromUid: oldUid,
      updatedAt: FieldValue.serverTimestamp()
    };
    const batch = adminDb.batch();
    batch.set(adminDb.doc("users/" + decoded.uid), recovered, { merge: true });
    if (oldData.fullName) {
      batch.set(adminDb.doc("profile_cards/" + decoded.uid), {
        uid: decoded.uid,
        displayName: oldData.fullName,
        ...(oldData.cityName ? { cityName: oldData.cityName } : {}),
        ...(oldData.profilePhotoPath ? { photoPath: oldData.profilePhotoPath } : {}),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    }
    await batch.commit();
    if (oldData.mobile) {
      const phoneRef = adminDb.doc("phones/" + oldData.mobile);
      const phoneSnap = await phoneRef.get().catch(() => null);
      if (phoneSnap?.exists && phoneSnap.data()?.uid === oldUid) {
        await phoneRef.set({ uid: decoded.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
      }
    }
    await writeLog(
      { uid: decoded.uid, email },
      "ACCOUNT_RELINKED_VERIFIED_EMAIL",
      "user",
      decoded.uid,
      `Relinked profile from ${oldUid} for verified email ${email}`
    ).catch(() => {});
    return recovered;
  } catch (err) {
    console.warn("Verified email profile recovery skipped:", err?.message || err);
    return null;
  }
}

async function getProfileWithFallback(uid, idToken, decoded = null) {
  const snap = await adminDb.doc("users/" + uid).get();
  if (snap.exists) return snap.data();
  if (!adminConfigured && idToken) {
    return fetchProfileViaRest(uid, idToken);
  }
  if (adminConfigured && decoded?.email_verified === true) {
    return recoverProfileByVerifiedEmail(decoded);
  }
  return null;
}

app.get("/api/public/welcome-photos", async (_req, res) => {
  try {
    const payload = await fetchDailyOnlineWelcomePhotos();
    res.setHeader("Cache-Control", "public, max-age=1800, stale-while-revalidate=3600");
    res.json(payload);
  } catch {
    const fallback = await fetchDailyOnlineWelcomePhotos({ fetchImpl: null });
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(fallback);
  }
});

app.get("/api/public/signup-bootstrap", async (_req, res) => {
  try {
    if (adminConfigured) {
      const [citiesSnap, settingsSnap] = await Promise.all([
        adminDb.collection("cities").get(),
        adminDb.doc("website_settings/public").get()
      ]);
      const rawCities = citiesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      const rawSettings = settingsSnap.exists ? (settingsSnap.data() || {}) : { registrationOpen: true, countries: { [COUNTRY]: true } };
      const allPakistanEnabled = isAllPakistanEnabled(rawSettings);
      const settings = { ...rawSettings, allPakistanEnabled };
      const cities = mergeAllPakistanCities(rawCities, settings);
      return res.json({ ok: true, allPakistanEnabled, provinces: PROVINCES, districts: DISTRICT_DATA, cities, settings });
    }
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/(default)/documents`;
    const [citiesRes, settingsRes] = await Promise.all([
      fetch(`${base}/cities?pageSize=500`).catch(() => null),
      fetch(`${base}/website_settings/public`).catch(() => null)
    ]);
    let rawCities = [];
    if (citiesRes?.ok) {
      const payload = await citiesRes.json().catch(() => ({}));
      rawCities = (payload.documents || []).map(d => ({
        id: String(d.name || "").split("/").pop(),
        ...decodeRestFields(d.fields || {})
      }));
    }
    let rawSettings = { registrationOpen: true, countries: { [COUNTRY]: true } };
    if (settingsRes?.ok) {
      const sDoc = await settingsRes.json().catch(() => null);
      if (sDoc?.fields) rawSettings = decodeRestFields(sDoc.fields);
    }
    const allPakistanEnabled = isAllPakistanEnabled(rawSettings);
    const settings = { ...rawSettings, allPakistanEnabled };
    const cities = mergeAllPakistanCities(rawCities, settings);
    res.json({ ok: true, allPakistanEnabled, provinces: PROVINCES, districts: DISTRICT_DATA, cities, settings });
  } catch {
    const settings = { registrationOpen: true, allPakistanEnabled: true, countries: { [COUNTRY]: true } };
    res.json({ ok: true, allPakistanEnabled: true, provinces: PROVINCES, districts: DISTRICT_DATA, cities: mergeAllPakistanCities([], settings), settings });
  }
});

const memoryRateLimits = new Map();
function rateLimit(maxRequests, windowMs, scope) {
  return async (req, res, next) => {
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const resetAt = windowStart + windowMs;
    const identity = req.ip || req.socket.remoteAddress || "unknown";
    const id = createHmac("sha256", RATE_LIMIT_HMAC_KEY)
      .update(`${scope}|${identity}|${windowStart}`)
      .digest("hex");

    const checkMemoryRateLimit = () => {
      const entry = memoryRateLimits.get(id);
      const count = entry && entry.resetAt > now ? entry.count : 0;
      if (count >= maxRequests) {
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
        return res.status(429).json({ error: "Too many requests. Please wait and try again." });
      }
      memoryRateLimits.set(id, { count: count + 1, resetAt });
      if (memoryRateLimits.size > 5000) {
        for (const [key, val] of memoryRateLimits) {
          if (val.resetAt <= now) memoryRateLimits.delete(key);
        }
      }
      return next();
    };

    if (!adminConfigured) {
      return checkMemoryRateLimit();
    }

    const ref = adminDb.doc("api_rate_limits/" + id);
    try {
      const allowed = await adminDb.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        const count = snapshot.exists ? Number(snapshot.data().count) || 0 : 0;
        if (count >= maxRequests) return false;
        transaction.set(ref, {
          count: count + 1,
          expiresAt: Timestamp.fromMillis(resetAt + 24 * 60 * 60 * 1000)
        });
        return true;
      });
      if (!allowed) {
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
        return res.status(429).json({ error: "Too many requests. Please wait and try again." });
      }
      next();
    } catch (error) {
      console.warn("Shared API rate limiter unavailable, using in-memory fallback:", error.message);
      return checkMemoryRateLimit();
    }
  };
}
app.use("/api", rateLimit(300, 60 * 1000, "api"));
app.use("/api/admin/unlock", rateLimit(10, 15 * 60 * 1000, "admin-unlock"));
app.use("/api/public/check-registration", rateLimit(25, 15 * 60 * 1000, "check-registration"));
app.use("/api/account/register", rateLimit(10, 15 * 60 * 1000, "account-register"));
app.use("/api/account/profile-photo", rateLimit(20, 15 * 60 * 1000, "profile-photo"));
app.use("/api/contact", rateLimit(15, 15 * 60 * 1000, "member-contact"));
const createPostLimiter = rateLimit(20, 15 * 60 * 1000, "create-post");
const chatMessageLimiter = rateLimit(60, 60 * 1000, "chat-message");
app.use("/api/posts", (req, res, next) => req.method === "POST" && req.path === "/" ? createPostLimiter(req, res, next) : next());

const normalizeServerPkMobile = input => {
  if (input !== null && input !== undefined && typeof input !== "string" && typeof input !== "number") return null;
  const digits = String(input || "").replace(/[\s\-()]/g, "");
  const m = digits.match(/^(?:\+92|92|0)?(3\d{9})$/);
  return m ? "92" + m[1] : null;
};

app.post("/api/public/check-registration", async (req, res) => {
  try {
    if (!adminConfigured) {
      return res.json({ ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false });
    }
    let callerUid = "";
    const tok = bearer(req);
    if (tok) {
      try { callerUid = (await adminAuth.verifyIdToken(tok))?.uid || ""; } catch { /* treat as anonymous */ }
    }
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail);
    const mobile = normalizeServerPkMobile(req.body?.mobile);

    let emailAvailable = true;
    let mobileAvailable = true;

    if (emailValid) {
      const [usersByEmail, authUser] = await Promise.all([
        adminDb.collection("users").where("email", "==", rawEmail).limit(5).get().catch(() => ({ docs: [] })),
        adminAuth.getUserByEmail(rawEmail).catch(() => null)
      ]);
      const profileExistsForOther = usersByEmail.docs.some(d => d.id !== callerUid);
      let authProfileExistsForOther = false;
      if (!profileExistsForOther && authUser && authUser.uid !== callerUid) {
        const authProfileSnap = await adminDb.doc("users/" + authUser.uid).get().catch(() => ({ exists: false }));
        authProfileExistsForOther = Boolean(authProfileSnap?.exists);
      }
      if (profileExistsForOther || authProfileExistsForOther) emailAvailable = false;
    }

    if (mobile) {
      const [phoneSnap, usersByMobile] = await Promise.all([
        adminDb.doc("phones/" + mobile).get().catch(() => ({ exists: false })),
        adminDb.collection("users").where("mobile", "==", mobile).limit(5).get().catch(() => ({ docs: [] }))
      ]);
      const phoneTaken = phoneSnap.exists && phoneSnap.data()?.uid !== callerUid;
      const userHasMobile = usersByMobile.docs.some(d => d.id !== callerUid);
      if (phoneTaken || userHasMobile) mobileAvailable = false;
    }

    res.json({ ok: true, emailAvailable, mobileAvailable, serverChecked: true });
  } catch (err) {
    console.warn("Registration availability check failed:", err?.message || err);
    res.json({ ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false });
  }
});

const deterministicId = value => createHash("sha256").update(value).digest("hex");

// ---------- helpers ----------
const bearer = req => (req.headers.authorization || "").replace(/^Bearer\s+/i, "");

let ownerCache = { at: 0, data: null };
async function getOwner() {
  if (Date.now() - ownerCache.at < 60_000 && ownerCache.data) return ownerCache.data;
  const snap = await adminDb.doc("website_settings/owner").get();
  ownerCache = { at: Date.now(), data: snap.exists ? snap.data() : null };
  return ownerCache.data;
}

async function writeLog(actor, action, targetType, targetId, details = "") {
  await adminDb.collection("admin_logs").add({
    action, targetType, targetId: String(targetId || ""), details: String(details).slice(0, 300),
    actorUid: actor.uid, actorEmail: actor.email || "", createdAt: FieldValue.serverTimestamp()
  });
}

// Very small in-memory brute-force limiter for the access code.
const attempts = new Map();
function limited(key) {
  const now = Date.now();
  const e = attempts.get(key);
  if (!e || e.resetAt < now) return false;
  return e.count >= 5;
}
function noteFailure(key) {
  const now = Date.now();
  const e = attempts.get(key);
  if (!e || e.resetAt < now) attempts.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
  else e.count += 1;
}

async function requireAdmin(req, res, next) {
  try {
    const d = await adminAuth.verifyIdToken(bearer(req), true);
    const owner = await getOwner();
    const ok = owner && d.uid === owner.uid && d.email_verified === true &&
      d.superAdmin === true && Number(d.unlockUntil) > Date.now();
    if (!ok) return res.status(403).json({ error: "Admin access required. Please unlock the admin panel again." });
    req.admin = { uid: d.uid, email: d.email };
    next();
  } catch {
    res.status(401).json({ error: "Your login has expired. Please sign in again." });
  }
}

const cleanText = (v, min, max) => {
  if (v !== null && v !== undefined && typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length >= min && s.length <= max ? s : null;
};

// ---------- 1) unlock the admin panel (access code verified here, never in the browser) ----------
app.post("/api/admin/unlock", async (req, res) => {
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(bearer(req), true);
  } catch {
    return res.status(401).json({ error: "Please sign in first." });
  }
  const key = decoded.uid + "|" + req.ip;
  if (limited(key)) return res.status(429).json({ error: "Too many wrong attempts. Try again in 15 minutes." });

  try {
    if (!adminUnlockReady) {
      if (!adminConfigured && Boolean(OWNER_EMAIL)) {
        return res.status(503).json({
          error: "Firebase Admin credentials (FIREBASE_SERVICE_ACCOUNT_JSON) are required on the server to unlock the dashboard."
        });
      }
      return res.status(503).json({ error: "Admin panel is not configured on this server yet." });
    }
    let owner = await getOwner();
    const decodedEmail = String(decoded.email || "").toLowerCase();
    const ownerDocEmail = String(owner?.email || "").trim().toLowerCase();
    if (req.body?.direct === true && !req.body?.idCard && !req.body?.favoriteThing && !req.body?.code
      && decoded.email_verified === true && OWNER_EMAIL && decodedEmail === OWNER_EMAIL
      && (!owner || (ownerDocEmail === OWNER_EMAIL && owner.uid !== decoded.uid))) {
      owner = {
        uid: decoded.uid,
        email: OWNER_EMAIL,
        ownerName: process.env.OWNER_NAME || "Owner",
        boundAt: FieldValue.serverTimestamp()
      };
      await adminDb.doc("website_settings/owner").set(owner);
      ownerCache = { at: Date.now(), data: owner };
    }
    if (!owner) return res.status(403).json({ error: "Admin is not set up yet. Run: npm run setup-admin" });

    const isOwner = decoded.uid === owner.uid && decoded.email_verified === true &&
      decodedEmail === OWNER_EMAIL;

    const hasProvidedCredentials = Boolean(req.body?.idCard || req.body?.favoriteThing || req.body?.code);
    const directUnlock = req.body?.direct === true && !hasProvidedCredentials;
    const normalizedIdCard = String(req.body?.idCard || "").replace(/[\s-]+/g, "").trim();
    const normalizedFavThing = String(req.body?.favoriteThing || "").trim().toLowerCase();
    const pairValid = ADMIN_PAIR_VALID
      && verifyCode(normalizedIdCard, rawIdCardHash)
      && verifyCode(normalizedFavThing, rawFavThingHash);
    const codeValid = ADMIN_HASH_VALID && verifyCode(req.body?.code, rawAdminHash);

    // Same answer for "not owner" and "wrong credentials" so nothing is revealed.
    if (!isOwner || (!directUnlock && !pairValid && !codeValid)) {
      noteFailure(key);
      if (isOwner) await writeLog({ uid: decoded.uid, email: decoded.email }, "ADMIN_UNLOCK_FAILED", "admin", decoded.uid, "Wrong security verification");
      return res.status(403).json({ error: "Access denied." });
    }

    attempts.delete(key);
    const unlockUntil = Date.now() + SESSION_MS;
    await adminAuth.setCustomUserClaims(decoded.uid, { superAdmin: true, unlockUntil });
    await writeLog({ uid: decoded.uid, email: decoded.email }, "ADMIN_UNLOCKED", "admin", decoded.uid, "Admin panel unlocked");
    res.json({ ok: true, unlockUntil });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Server error. Check the server window for details." });
  }
});

// ---------- 2) user status actions ----------
const TRANSITIONS = {
  approve: { from: ["PENDING", "REJECTED", "BLOCKED"], to: "APPROVED", log: "USER_APPROVED" },
  reject:  { from: ["PENDING"], to: "REJECTED", log: "USER_REJECTED" },
  block:   { from: ["PENDING", "APPROVED", "REJECTED"], to: "BLOCKED", log: "USER_BLOCKED" },
  unblock: { from: ["BLOCKED"], to: null, log: "USER_UNBLOCKED" },
  "request-info": { from: ["PENDING", "REJECTED"], to: "PENDING", log: "USER_INFO_REQUESTED" }
};

app.post("/api/admin/users/:uid/:action", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.uid)) return res.status(400).json({ error: "Invalid user ID." });
    const t = TRANSITIONS[req.params.action];
    if (!t) return res.status(400).json({ error: "Unknown action." });
    const owner = await getOwner();
    if (req.params.uid === owner?.uid) return res.status(400).json({ error: "The Super Admin account cannot be changed." });

    const ref = adminDb.doc("users/" + req.params.uid);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "User not found." });
    const u = snap.data();
    if (!t.from.includes(u.status)) return res.status(409).json({ error: `Cannot ${req.params.action} a user who is ${u.status}.` });

    const reason = cleanText(req.body?.reason, 0, 500) || "";
    const update = { status: t.to, statusUpdatedAt: FieldValue.serverTimestamp(), statusUpdatedBy: req.admin.uid };
    if (req.params.action === "approve") {
      update.infoRequested = false;
      update.infoRequestedReason = FieldValue.delete();
      update.rejectionReason = FieldValue.delete();
      update.statusBeforeBlock = FieldValue.delete();
      update.blockReason = FieldValue.delete();
      update.blockedAt = FieldValue.delete();
      update.accountRestrictedUntil = FieldValue.delete();
      update.warningCount = 0;
    }
    if (req.params.action === "reject" && reason) update.rejectionReason = reason;
    if (req.params.action === "block") {
      update.statusBeforeBlock = u.status;
      update.blockedAt = FieldValue.serverTimestamp();
      if (reason) update.blockReason = reason;
    }
    if (req.params.action === "unblock") {
      update.status = u.statusBeforeBlock === "APPROVED" ? "APPROVED" : "PENDING";
      update.statusBeforeBlock = FieldValue.delete();
      update.blockReason = FieldValue.delete();
      update.blockedAt = FieldValue.delete();
      update.accountRestrictedUntil = FieldValue.delete();
      update.warningCount = 0;
    }
    if (req.params.action === "request-info") {
      if (!reason) return res.status(400).json({ error: "Please enter what additional information is needed." });
      update.infoRequested = true;
      update.infoRequestedReason = reason;
      update.infoRequestedAt = FieldValue.serverTimestamp();
    }
    const writeTasks = [
      ref.update(update),
      writeLog(req.admin, t.log, "user", req.params.uid, `${u.fullName} <${u.email}>: ${u.status} -> ${update.status}${reason ? ` (${reason.slice(0, 120)})` : ""}`)
    ];
    if (update.status === "APPROVED") {
      const cityName = u.detectedLocation?.city || u.cityName || "";
      writeTasks.push(adminDb.doc("profile_cards/" + req.params.uid).set({
        uid: req.params.uid,
        displayName: u.fullName || "Wapas Mila member",
        ...(cityName ? { cityName } : {}),
        ...(u.profilePhotoPath ? { photoPath: u.profilePhotoPath } : {}),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true }).catch(() => {}));
    }
    if (req.params.action === "block") {
      writeTasks.push(adminAuth.revokeRefreshTokens(req.params.uid).catch(() => {}));
    }
    await Promise.all(writeTasks);

    let email;
    if (req.params.action === "approve") {
      email = await afterApprovalExpress(req.params.uid, u, resolveSiteUrlExpress(req));
    } else if (req.params.action === "unblock" && update.status === "APPROVED") {
      await createNotificationOnce(`unblocked_${req.params.uid}_${Date.now()}`, {
        uid: req.params.uid, type: "ACCOUNT_UNBLOCKED", title: "Account Unblocked & Restored",
        message: "Admin has restored your Wapas Mila account and reset your warning count.",
        read: false, createdAt: Timestamp.now()
      }).catch(() => {});
    } else if (req.params.action === "reject") {
      await createNotificationOnce(`rejected_${req.params.uid}_${Date.now()}`, {
        uid: req.params.uid, type: "ACCOUNT_REJECTED", title: "Account application update",
        message: reason ? `Your registration was not approved: ${reason}` : "Your registration was not approved.",
        read: false, createdAt: Timestamp.now()
      }).catch(() => {});
    } else if (req.params.action === "request-info") {
      await createNotificationOnce(`info_${req.params.uid}_${Date.now()}`, {
        uid: req.params.uid, type: "INFO_REQUESTED", title: "Additional information requested",
        message: reason, read: false, createdAt: Timestamp.now()
      }).catch(() => {});
    }
    res.json({ ok: true, status: update.status, ...(email ? { email } : {}) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not update the user." });
  }
});

// ---------- 3) cities ----------
const CITY_KINDS = new Set(["City", "University", "Campus", "College", "Town / Area", "Other"]);
function readCityBody(body) {
  const name = cleanText(body.name, 2, 80);
  const province = cleanText(body.province, 2, 80);
  const country = cleanText(body.country, 2, 60);
  const kind = CITY_KINDS.has(body.kind) ? body.kind : "City";
  return { name, province, country, kind };
}

app.post("/api/admin/cities", requireAdmin, async (req, res) => {
  try {
    const { name, province, country, kind } = readCityBody(req.body || {});
    if (!name || !province || !country) return res.status(400).json({ error: "Name, province and country are required (2-80 characters)." });
    const enabled = req.body?.enabled === true;
    const id = cityId(country, province, name);
    const ref = adminDb.doc("cities/" + id);
    if ((await ref.get()).exists) return res.status(409).json({ error: "This location already exists." });
    await ref.set({ name, province, country, kind, enabled, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    await writeLog(req.admin, "CITY_ADDED", "city", id, `${name} (${kind}), ${province}, ${country}${enabled ? " [ENABLED]" : ""}`);
    res.json({ ok: true, id, enabled });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not add the location." }); }
});

app.put("/api/admin/cities/:id", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Location not found." });
    const { name, province, country, kind } = readCityBody(req.body || {});
    if (!name || !province || !country) return res.status(400).json({ error: "Name, province and country are required." });
    const ref = adminDb.doc("cities/" + req.params.id);
    if (!(await ref.get()).exists) return res.status(404).json({ error: "Location not found." });
    const update = { name, province, country, kind, updatedAt: FieldValue.serverTimestamp() };
    if (typeof req.body?.enabled === "boolean") update.enabled = req.body.enabled;
    await ref.update(update);
    await writeLog(req.admin, "CITY_EDITED", "city", req.params.id, `${name} (${kind}), ${province}, ${country}`);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not edit the location." }); }
});

app.post("/api/admin/cities/:id/toggle", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "City not found." });
    const enabled = req.body?.enabled === true;
    const ref = adminDb.doc("cities/" + req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "City not found." });
    await ref.update({ enabled, updatedAt: FieldValue.serverTimestamp() });
    await writeLog(req.admin, enabled ? "CITY_ENABLED" : "CITY_DISABLED", "city", req.params.id, snap.data().name);
    res.json({ ok: true, enabled });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not change the city." }); }
});

app.post("/api/admin/cities/all-pakistan", requireAdmin, async (req, res) => {
  try {
    const enabled = req.body?.enabled === true;
    const existingSnap = await adminDb.collection("cities").get();
    const existingIds = new Set(existingSnap.docs.map(d => d.id));
    const entries = [];
    for (const [province, list] of Object.entries(CITY_DATA)) {
      for (const name of list) {
        entries.push({ id: cityId(COUNTRY, province, name), name, province, country: COUNTRY, kind: "City" });
      }
    }
    for (let i = 0; i < entries.length; i += 400) {
      const batch = adminDb.batch();
      const chunk = entries.slice(i, i + 400);
      for (const item of chunk) {
        const ref = adminDb.doc("cities/" + item.id);
        const payload = {
          name: item.name,
          province: item.province,
          country: item.country,
          kind: item.kind,
          enabled,
          updatedAt: FieldValue.serverTimestamp()
        };
        if (!existingIds.has(item.id)) payload.createdAt = FieldValue.serverTimestamp();
        batch.set(ref, payload, { merge: true });
      }
      await batch.commit();
    }
    const settingsRef = adminDb.doc("website_settings/public");
    const settingsSnap = await settingsRef.get();
    const prevCountries = settingsSnap.exists && settingsSnap.data()?.countries && typeof settingsSnap.data().countries === "object"
      ? settingsSnap.data().countries
      : {};
    await settingsRef.set({
      allPakistanEnabled: enabled,
      ...(enabled ? { countries: { ...prevCountries, [COUNTRY]: true } } : {}),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    await writeLog(
      req.admin,
      enabled ? "ALL_PAKISTAN_ENABLED" : "ALL_PAKISTAN_DISABLED",
      "cities",
      "all-pakistan",
      `${enabled ? "Enabled" : "Disabled"} ${entries.length} Pakistani cities across ${PROVINCES.length} provinces`
    );
    res.json({ ok: true, enabled, allPakistanEnabled: enabled, count: entries.length });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not update All Pakistan city coverage." });
  }
});

// ---------- 4) website settings (registration switch, country availability, notice) ----------
app.get("/api/admin/settings", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.doc("website_settings/public").get();
    const s = snap.exists ? (snap.data() || {}) : {};
    res.json({
      ok: true,
      settings: {
        registrationOpen: s.registrationOpen !== false,
        maintenanceMode: s.maintenanceMode === true,
        autoApproveUsers: s.autoApproveUsers === true,
        autoApprovePosts: s.autoApprovePosts === true,
        autoApproveShops: s.autoApproveShops === true,
        allPakistanEnabled: isAllPakistanEnabled(s),
        announcement: String(s.announcement || ""),
        countries: s.countries && typeof s.countries === "object" ? s.countries : { [COUNTRY]: true }
      }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load settings." });
  }
});

app.put("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const update = { updatedAt: FieldValue.serverTimestamp() };
    if (typeof b.registrationOpen === "boolean") update.registrationOpen = b.registrationOpen;
    if (typeof b.maintenanceMode === "boolean") update.maintenanceMode = b.maintenanceMode;
    if (typeof b.autoApproveUsers === "boolean") update.autoApproveUsers = b.autoApproveUsers;
    if (typeof b.autoApprovePosts === "boolean") update.autoApprovePosts = b.autoApprovePosts;
    if (typeof b.autoApproveShops === "boolean") update.autoApproveShops = b.autoApproveShops;
    if (typeof b.allPakistanEnabled === "boolean") update.allPakistanEnabled = b.allPakistanEnabled;
    if (typeof b.announcement === "string") update.announcement = b.announcement.slice(0, 200);
    if (b.countries && typeof b.countries === "object") {
      const countries = {};
      for (const [k, v] of Object.entries(b.countries)) {
        const name = cleanText(k, 2, 60);
        if (name && typeof v === "boolean") countries[name] = v;
      }
      update.countries = countries;
    }
    await adminDb.doc("website_settings/public").set(update, { merge: true });
    await writeLog(req.admin, "SETTINGS_CHANGED", "settings", "public", JSON.stringify({
      registrationOpen: update.registrationOpen,
      autoApproveUsers: update.autoApproveUsers,
      autoApprovePosts: update.autoApprovePosts,
      autoApproveShops: update.autoApproveShops,
      countries: update.countries
    }).slice(0, 280));
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not save settings." }); }
});

// ---------- pending-account review requests ----------
app.post("/api/account/review-request", async (req, res) => {
  let decoded;
  try { decoded = await adminAuth.verifyIdToken(bearer(req), true); }
  catch { return res.status(401).json({ error: "Please sign in again." }); }
  try {
    const profileSnap = await adminDb.doc("users/" + decoded.uid).get();
    if (!profileSnap.exists || profileSnap.data().status !== "PENDING") {
      return res.status(403).json({ error: "Only pending accounts can request an approval review." });
    }
    const reason = cleanText(req.body?.reason, 10, 1000);
    if (!reason) return res.status(400).json({ error: "Please explain why your account should be reviewed." });
    const requests = await adminDb.collection("pending_review_requests")
      .where("uid", "==", decoded.uid).where("status", "==", "OPEN").limit(1).get();
    if (!requests.empty) return res.status(409).json({ error: "You already have a review request waiting for Admin." });
    const ref = await adminDb.collection("pending_review_requests").add({
      uid: decoded.uid, name: String(profileSnap.data().fullName || "").slice(0, 100),
      email: String(decoded.email || "").slice(0, 254), reason, status: "OPEN",
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
    res.status(201).json({ ok: true, id: ref.id, status: "OPEN" });
  } catch (error) {
    console.error("Pending account review request failed:", error.message);
    res.status(500).json({ error: "Could not submit your review request." });
  }
});

app.get("/api/account/review-request", async (req, res) => {
  let decoded;
  try { decoded = await adminAuth.verifyIdToken(bearer(req), true); }
  catch { return res.status(401).json({ error: "Please sign in again." }); }
  try {
    const snapshot = await adminDb.collection("pending_review_requests")
      .where("uid", "==", decoded.uid).orderBy("createdAt", "desc").limit(5).get();
    res.json({ ok: true, requests: snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (error) {
    console.error("Pending account review lookup failed:", error.message);
    res.status(500).json({ error: "Could not load your review requests." });
  }
});

app.get("/api/admin/pending-review-requests", requireAdmin, async (_req, res) => {
  try {
    const snapshot = await adminDb.collection("pending_review_requests")
      .orderBy("createdAt", "desc").limit(200).get();
    res.json({ ok: true, requests: snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (error) {
    console.error("Admin review request list failed:", error.message);
    res.status(500).json({ error: "Could not load pending review requests." });
  }
});

app.post("/api/admin/pending-review-requests/:id/reply", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Review request not found." });
    const reply = cleanText(req.body?.reply, 2, 1000);
    if (!reply) return res.status(400).json({ error: "Write a reply before sending." });
    const ref = adminDb.doc("pending_review_requests/" + req.params.id);
    const snapshot = await ref.get();
    if (!snapshot.exists) return res.status(404).json({ error: "Review request not found." });
    const request = snapshot.data();
    if (request.status !== "OPEN") return res.status(409).json({ error: "This request has already been answered." });
    await ref.update({ status: "ANSWERED", adminReply: reply, repliedBy: req.admin.uid,
      repliedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    await createNotificationOnce("review_" + req.params.id, {
      uid: request.uid, type: "ACCOUNT_REVIEW_REPLY", title: "Admin replied to your approval review",
      message: reply.slice(0, 300), read: false, createdAt: FieldValue.serverTimestamp()
    });
    await writeLog(req.admin, "PENDING_REVIEW_REPLIED", "user", request.uid, req.params.id);
    res.json({ ok: true });
  } catch (error) {
    console.error("Admin review request reply failed:", error.message);
    res.status(500).json({ error: "Could not send the reply." });
  }
});

// ---------- shared member verification ----------
async function requireApproved(req, res, next) {
  try {
    const token = bearer(req);
    const decoded = await adminAuth.verifyIdToken(token, true);
    const profile = await getProfileWithFallback(decoded.uid, token, decoded);
    if (!profile || profile.status !== "APPROVED" || decoded.email_verified !== true) {
      return res.status(403).json({ error: "An approved and verified account is required." });
    }
    const publicSettings = await adminDb.doc("website_settings/public").get();
    if (publicSettings.exists && publicSettings.data().maintenanceMode === true) {
      return res.status(503).json({ error: "Wapas Mila is temporarily in maintenance mode." });
    }
    if (profile.accountRestrictedUntil && profile.accountRestrictedUntil.toMillis?.() > Date.now()) {
      return res.status(403).json({ error: "Your account is temporarily restricted. Submit an appeal to the Admin." });
    }
    req.member = { uid: decoded.uid, email: decoded.email || "", profile };
    next();
  } catch {
    res.status(401).json({ error: "Please sign in again." });
  }
}

async function optionalMemberUid(req) {
  try {
    const token = bearer(req);
    if (!token) return "";
    const decoded = await adminAuth.verifyIdToken(token, false);
    return decoded?.uid || "";
  } catch {
    return "";
  }
}

const POST_TYPES = ["LOST", "FOUND", "STOLEN"];
const CATEGORIES = [
  "Mobile", "Wallet", "ID Card", "Keys", "Bag", "Laptop", "Watch", "Jewellery",
  "Documents", "Pets", "Animals & Livestock", "Vehicles", "Machinery & Tools",
  "Electronics", "Stolen / Theft", "Clothing & Shoes", "Home & Furniture", "Other"
];
const POST_STATUSES = new Set(["PENDING","APPROVED","REJECTED","REMOVED","EXPIRED"]);
const postIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const chatIdPattern = /^[A-Za-z0-9_-]{5,180}$/;

async function isPublicPost(postId, post) {
  if (!post || post.status !== "APPROVED" || post.expiryDate?.toMillis?.() <= Date.now()) return false;
  const returnSnapshot = await adminDb.doc("returns/" + postId).get();
  return isPubliclyVisiblePost(post, returnSnapshot.exists ? returnSnapshot.data() : null);
}

async function filterPublicPosts(documents) {
  if (!documents.length) return [];
  const returnSnapshots = await adminDb.getAll(
    ...documents.map(document => adminDb.doc("returns/" + document.id))
  );
  const returnById = new Map(returnSnapshots.map(snapshot => [snapshot.id, snapshot.exists ? snapshot.data() : null]));
  return documents.filter(document =>
    isPubliclyVisiblePost(document.data(), returnById.get(document.id))
  );
}

function publicPost(postId, data, viewerUid = "") {
  const coordinates = data.approxCoordinates;
  return {
    id: postId,
    postType: data.postType,
    status: data.status,
    title: data.title,
    description: data.description,
    category: data.category,
    brand: data.brand || "",
    color: data.color || "",
    cityName: data.cityName,
    district: data.district || "",
    province: data.province,
    country: data.country,
    approximateLocation: data.approximateLocation,
    approxCoordinates: coordinates
      && Number.isFinite(coordinates.latitude) && Number.isFinite(coordinates.longitude)
      ? { latitude: coordinates.latitude, longitude: coordinates.longitude }
      : null,
    eventDate: data.eventDate,
    photoCount: Math.min(5, Math.max(0, Number(data.photoCount) || 0)),
    publishedAt: data.publishedAt || data.createdAt,
    expiryDate: data.expiryDate,
    ...(viewerUid ? { isOwner: data.ownerId === viewerUid } : {})
  };
}

async function hasValidImageSignature(file, contentType) {
  const [sample] = await file.download({ start: 0, end: 15 });
  if (contentType === "image/jpeg") {
    return sample.length >= 3 && sample[0] === 0xff && sample[1] === 0xd8 && sample[2] === 0xff;
  }
  if (contentType === "image/png") {
    return sample.length >= 8 && sample.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (contentType === "image/webp") {
    return sample.length >= 12 && sample.toString("ascii", 0, 4) === "RIFF"
      && sample.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

async function findCandidateMatches(post) {
  const targetTypes = post.postType === "FOUND" ? ["LOST", "STOLEN"] : ["FOUND"];
  const snapshots = await Promise.all(targetTypes.map(type =>
    adminDb.collection("lost_found_posts")
      .where("status", "==", "APPROVED")
      .where("postType", "==", type)
      .limit(150)
      .get()
  ));
  const mergedDocs = snapshots.flatMap(s => s.docs);
  const visibleDocuments = await filterPublicPosts(mergedDocs);
  return visibleDocuments
    .filter(doc => doc.data().ownerId !== post.ownerId)
    .map(doc => ({ id: doc.id, data: doc.data(), score: scoreMatch(post, doc.data()) }))
    .filter(match => match.score >= 38)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
}

async function deliverPushNotification(data) {
  if (!data.uid) return;
  const tokenSnapshot = await adminDb.collection("push_tokens")
    .where("uid", "==", data.uid).limit(250).get();
  if (tokenSnapshot.empty) return;
  const registrations = tokenSnapshot.docs
    .map(document => ({ ref: document.ref, token: document.data().token }))
    .filter(registration => typeof registration.token === "string" && registration.token.length > 0);
  const tokens = registrations.map(registration => registration.token);
  if (!tokens.length) return;
  const postUrl = data.postId ? `/post.html?id=${encodeURIComponent(data.postId)}` : "/profile.html";
  const result = await adminMessaging.sendEachForMulticast({
    tokens,
    data: {
      title: String(data.title || "Wapas Mila update").slice(0, 100),
      body: String(data.message || "You have a new Wapas Mila notification.").slice(0, 200),
      url: postUrl,
      tag: String(data.type || "update").slice(0, 40)
    }
  });
  const invalidTokenCodes = new Set([
    "messaging/invalid-registration-token",
    "messaging/registration-token-not-registered"
  ]);
  const cleanup = adminDb.batch();
  let removeCount = 0;
  result.responses.forEach((response, index) => {
    if (!response.success && invalidTokenCodes.has(response.error?.code)) {
      cleanup.delete(registrations[index].ref);
      removeCount++;
    }
  });
  if (removeCount) await cleanup.commit();
  if (result.failureCount) {
    console.error(`Push delivery had ${result.failureCount} failed device(s) for one notification.`);
  }
}

async function createNotificationOnce(notificationId, data) {
  const ref = adminDb.doc("notifications/" + notificationId);
  const created = await adminDb.runTransaction(async transaction => {
    const existing = await transaction.get(ref);
    if (existing.exists) return false;
    transaction.create(ref, data);
    return true;
  });
  if (created) {
    try {
      await deliverPushNotification(data);
    } catch (error) {
      console.error("Could not deliver optional push notification:", error.message);
    }
  }
}

async function sendSavedSearchEmail(uid, post) {
  if (!emailAlertsEnabled) return;
  const deliveryRef = adminDb.doc("email_alert_deliveries/" + deterministicId(uid + "|" + post.id));
  const claim = await adminDb.runTransaction(async transaction => {
    const snapshot = await transaction.get(deliveryRef);
    const state = snapshot.exists ? snapshot.data() : {};
    const updatedAt = state.updatedAt?.toMillis?.() || 0;
    if (state.status === "sent" || (state.status === "sending" && Date.now() - updatedAt < 15 * 60 * 1000)) {
      return false;
    }
    transaction.set(deliveryRef, {
      status: "sending",
      updatedAt: Timestamp.now(),
      expiresAt: Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    return true;
  });
  if (!claim) return;
  try {
    const account = await adminAuth.getUser(uid);
    if (!account.emailVerified || !account.email) {
      await deliveryRef.delete();
      return;
    }
    const itemUrl = new URL(`/post.html?id=${encodeURIComponent(post.id)}`, resolveSiteUrlExpress(null, DEFAULT_PUBLIC_SITE_URL)).href;
    await sendEmailExpress({
      to: account.email,
      idempotencyKey: `saved_search_${deterministicId(uid + "|" + post.id)}`,
      subject: "A Wapas Mila saved search matched",
      text: [
        `A new ${post.postType.toLowerCase()} item may match your saved search.`,
        `Item: ${post.title}`,
        `City: ${post.cityName}`,
        `View the public listing: ${itemUrl}`,
        "",
        "This message contains public listing information only."
      ].join("\n")
    });
    await deliveryRef.update({ status: "sent", updatedAt: Timestamp.now() });
  } catch (error) {
    await deliveryRef.update({ status: "failed", updatedAt: Timestamp.now() });
    throw error;
  }
}

async function sendApprovalEmail(uid) {
  const deliveryRef = adminDb.doc("approval_email_deliveries/" + uid);
  const now = Timestamp.now();
  if (!emailAlertsEnabled) {
    await deliveryRef.set({ status: "skipped", reason: "EMAIL_NOT_CONFIGURED", updatedAt: now }, { merge: true });
    return "skipped";
  }
  try {
    const account = await adminAuth.getUser(uid);
    if (!account.email || !account.emailVerified) {
      await deliveryRef.set({ status: "skipped", reason: "EMAIL_NOT_VERIFIED", updatedAt: now }, { merge: true });
      return "skipped";
    }
    await deliveryRef.set({ status: "sending", updatedAt: now }, { merge: true });
    const profileUrl = new URL("/profile.html", resolveSiteUrlExpress(null, DEFAULT_PUBLIC_SITE_URL)).href;
    await sendEmailExpress({
      to: account.email,
      idempotencyKey: `approval_legacy_${uid}`,
      subject: "Your Wapas Mila account is approved",
      text: [
        "Good news! Your Wapas Mila account has been approved.",
        "You can now sign in and use your member workspace to report lost or found items, chat securely and follow return updates.",
        `Open your account: ${profileUrl}`,
        "",
        "Thank you for helping make Wapas Mila a trusted community."
      ].join("\n")
    });
    await deliveryRef.set({ status: "sent", updatedAt: Timestamp.now() }, { merge: true });
    return "sent";
  } catch {
    await deliveryRef.set({ status: "failed", updatedAt: Timestamp.now() }, { merge: true });
    console.error("Approval email delivery failed.");
    return "failed";
  }
}

async function notifyPostMatches(postId, post) {
  const matches = await findCandidateMatches(post);
  for (const match of matches) {
    const postPair = [postId, match.id].sort().join("|");
    const description = `A possible ${post.postType.toLowerCase()} and found-item match is ready to review.`;
    for (const uid of new Set([post.ownerId, match.data.ownerId])) {
      if (!uid) continue;
      const id = "match_" + deterministicId(postPair + "|" + uid);
      await createNotificationOnce(id, {
        uid, type: "POSSIBLE_MATCH", postId, matchPostId: match.id,
        score: match.score, title: "Possible item match", message: description,
        read: false, createdAt: Timestamp.now()
      });
    }
  }

  const savedSearches = await adminDb.collection("saved_searches").limit(500).get();
  const emailRecipients = new Set();
  for (const searchDoc of savedSearches.docs) {
    const search = searchDoc.data();
    if (!search.uid || search.uid === post.ownerId || !matchesSavedSearch(search, post)) continue;
    await createNotificationOnce("saved_" + deterministicId(searchDoc.id + "|" + postId), {
      uid: search.uid, type: "SAVED_SEARCH_MATCH", postId,
      title: "A saved search has a new match",
      message: `A new ${post.postType.toLowerCase()} item matches your saved search.`,
      read: false, createdAt: Timestamp.now()
    });
    if (search.emailAlerts === true) emailRecipients.add(search.uid);
  }
  for (const uid of emailRecipients) {
    try {
      await sendSavedSearchEmail(uid, { ...post, id: postId });
    } catch (error) {
      console.error("Could not send optional saved-search email:", error.message);
    }
  }
}

function contactViolation(text) {
  return detectProhibitedShare(text).blocked;
}

function suspiciousContent(text) {
  const s = String(text || "").toLowerCase();
  const threats = /\b(kill|hurt|attack|murder|bomb|threat)\b/.test(s);
  const harassment = /\b(stupid|idiot|harass|abuse|bitch|bastard)\b/.test(s);
  const scam = /\b(advance fee|pay.*fee|urgent payment|gift card|crypto|western union|cod.*payment)\b/.test(s);
  const unsafeUrl = /\b(https?:\/\/|bit\.ly|tinyurl|t\.me|wa\.me)\b/.test(s);
  return threats || harassment || scam || unsafeUrl;
}

function validateAttachmentSignatureBytes(bytes, contentType) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 5) return false;
  if (contentType === "application/pdf") {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  }
  if (contentType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (contentType === "image/png") {
    return bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (contentType === "image/webp") {
    return bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF"
      && Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP";
  }
  return false;
}

async function inspectAttachmentBytesExpress({ bytes, contentType }) {
  if (!validateAttachmentSignatureBytes(bytes, contentType)) {
    return { valid: false, error: "File contents do not match the selected attachment format." };
  }
  const isPdf = contentType === "application/pdf";
  const extracted = isPdf
    ? await extractPdfInspectableText(bytes, slice => inflateSync(Buffer.from(slice)))
    : extractAsciiAndPdfStrings(bytes);
  const textMatch = detectProhibitedShare(extracted);
  if (textMatch.blocked) {
    return {
      valid: true,
      violation: true,
      reasons: textMatch.reasons,
      scanStatus: "VIOLATION_BLOCKED",
      summary: `Prohibited ${textMatch.reasons.join(" and ")} detected in uploaded ${isPdf ? "PDF" : "file"}.`
    };
  }

  const ai = getGeminiClient();
  const shouldInspectMultimodal = Boolean(ai) && bytes.length <= 6 * 1024 * 1024
    && (!isPdf || extracted.trim().length < 240);
  if (shouldInspectMultimodal) {
    try {
      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: "Inspect this uploaded Lost & Found chat file carefully. Detect whether it shows or embeds ANY phone/mobile/WhatsApp/Telegram number (including digits written in English, Urdu, spaces, or images), email address, or external website URL/link/QR target. Return strict JSON."
              },
              {
                inlineData: {
                  mimeType: contentType,
                  data: Buffer.from(bytes).toString("base64")
                }
              }
            ]
          }
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              containsPhoneOrContact: { type: Type.BOOLEAN },
              containsExternalLink: { type: Type.BOOLEAN },
              detectedReason: { type: Type.STRING }
            },
            required: ["containsPhoneOrContact", "containsExternalLink", "detectedReason"]
          }
        }
      });
      const parsed = JSON.parse((response.text ?? "{}").trim());
      if (parsed.containsPhoneOrContact || parsed.containsExternalLink) {
        const reasons = [];
        if (parsed.containsPhoneOrContact) reasons.push("phone number / contact info");
        if (parsed.containsExternalLink) reasons.push("external link");
        return {
          valid: true,
          violation: true,
          reasons,
          scanStatus: "VIOLATION_BLOCKED",
          summary: String(parsed.detectedReason || `Prohibited ${reasons.join(" and ")} detected inside attachment.`).slice(0, 240)
        };
      }
      return { valid: true, violation: false, scanStatus: "CLEAN", summary: "Automated content check passed." };
    } catch (err) {
      console.warn("Attachment Gemini check fallback:", err?.message || err);
    }
  }

  return {
    valid: true,
    violation: false,
    scanStatus: (!isPdf || extracted.trim().length < 240) ? "NEEDS_ADMIN_VISUAL_CHECK" : "CLEAN",
    summary: isPdf && extracted.trim().length >= 240
      ? "Automated PDF text and link check passed."
      : "Queued for Admin visual verification."
  };
}

async function issueUserModerationStrikeExpress({ uid, chatId, type, snippet, blockDetail }) {
  const now = Timestamp.now();
  await adminDb.collection("warnings").add({
    uid,
    chatId: chatId || "",
    type,
    text: String(snippet || "").slice(0, 300),
    level: 0,
    createdAt: now
  });
  const userRef = adminDb.doc("users/" + uid);
  const userSnap = await userRef.get();
  const prev = userSnap.exists ? userSnap.data() : {};
  const warnings = Number(prev?.warningCount || 0) + 1;
  const blocked = warnings >= 3;
  const updates = { warningCount: warnings, updatedAt: now };
  if (blocked) {
    updates.status = "BLOCKED";
    updates.statusBeforeBlock = prev?.status && prev.status !== "BLOCKED" ? prev.status : "APPROVED";
    updates.blockReason = blockDetail;
    updates.blockedAt = now;
    updates.accountRestrictedUntil = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
  }
  await userRef.update(updates);
  if (warnings === 3) {
    await adminDb.collection("reports").add({
      targetType: "user",
      targetId: uid,
      reporterId: "SYSTEM",
      reason: blockDetail,
      status: "OPEN",
      createdAt: now
    });
    await adminDb.collection("notifications").add({
      uid,
      type: "ACCOUNT_BLOCKED",
      title: "Account Blocked (3/3 Warnings)",
      message: `${blockDetail} Submit an appeal from your status page for Admin review.`,
      read: false,
      createdAt: now
    }).catch(() => {});
  }
  await adminDb.collection("admin_logs").add({
    action: type === "ATTACHMENT_VIOLATION" ? "ATTACHMENT_VIOLATION" : "CHAT_VIOLATION",
    targetType: "user",
    targetId: uid,
    details: `${type} (${warnings}/3)${blocked ? " - ACCOUNT BLOCKED" : ""}`,
    actorUid: "SYSTEM",
    createdAt: now
  });
  return { warnings, blocked };
}

// ---------- posts ----------
app.post("/api/posts", requireApproved, async (req, res) => {
  try {
    const b = req.body || {};
    const title = cleanText(b.title, 5, 100);
    const description = cleanText(b.description, 10, 1500);
    const category = CATEGORIES.includes(b.category) ? b.category : null;
    const city = cleanText(b.cityName, 2, 80);
    const district = cleanText(b.district, 0, 80) || "";
    const province = cleanText(b.province, 2, 80);
    const approximateLocation = cleanText(b.approximateLocation, 3, 160);
    const brand = cleanText(b.brand, 0, 60) || "";
    const color = cleanText(b.color, 0, 40) || "";
    const eventDate = String(b.eventDate || "").slice(0, 10);
    const publicText = [title, description, brand, color, city, district, province, approximateLocation].join(" ");
    const photoCount = Math.max(0, Math.min(5, Math.floor(Number(b.photoCount) || 0)));
    let approxCoordinates = null;
    if (b.approxCoordinates != null) {
      const { latitude, longitude } = b.approxCoordinates;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
          || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return res.status(400).json({ error: "Approximate coordinates are invalid." });
      }
      approxCoordinates = {
        latitude: Math.round(latitude * 10) / 10,
        longitude: Math.round(longitude * 10) / 10
      };
    }
    if (!title || !description || !category || !city || !province || !approximateLocation) {
      return res.status(400).json({ error: "Title, category, description, city, province and approximate location are required." });
    }
    if (!POST_TYPES.includes(b.postType) || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate)) || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return res.status(400).json({ error: "Choose a valid post type and event date." });
    }
    if (contactViolation(publicText) || suspiciousContent(publicText)) {
      return res.status(400).json({ error: "Private contact details or suspicious content are not allowed in public posts." });
    }
    const settingsSnap = await adminDb.doc("website_settings/public").get().catch(() => null);
    const autoApprovePosts = Boolean(settingsSnap?.exists && settingsSnap.data()?.autoApprovePosts === true);
    const now = Timestamp.now();
    const ref = adminDb.collection("lost_found_posts").doc();
    const expiryDate = autoApprovePosts ? Timestamp.fromMillis(now.toMillis() + 14 * 24 * 60 * 60 * 1000) : null;
    const publicPost = {
      postType: b.postType,
      status: autoApprovePosts ? "APPROVED" : "PENDING",
      title, description, category,
      brand, color,
      cityName: city, district, province, country: "Pakistan",
      approximateLocation,
      ...(approxCoordinates ? { approxCoordinates } : {}),
      eventDate,
      ownerId: req.member.uid,
      createdAt: now, updatedAt: now,
      photoCount,
      ...(autoApprovePosts ? { publishedAt: now, expiryDate, expiryReminderSent: false, autoApproved: true } : {})
    };
    await ref.set(publicPost);
    await adminDb.doc("lost_found_private/" + ref.id).set({
      ownerId: req.member.uid,
      exactLocation: cleanText(b.exactLocation, 0, 240) || "",
      privateClues: cleanText(b.privateClues, 0, 500) || "",
      adminNotes: "",
      createdAt: now
    });
    if (autoApprovePosts) {
      Promise.allSettled([
        createNotificationOnce("post_" + deterministicId(ref.id + "|APPROVED|" + now.toMillis()), {
          uid: req.member.uid, type: "POST_APPROVED", postId: ref.id,
          title: "Post published live", message: `${title} is now visible across Wapas Mila for 14 days.`,
          read: false, createdAt: now
        }),
        notifyPostMatches(ref.id, publicPost),
        writeLog({ uid: req.member.uid, email: req.member.email || "member" }, "POST_AUTO_APPROVED", "lost_found_post", ref.id, title)
      ]).catch(() => {});
    }
    res.status(201).json({ ok: true, id: ref.id, status: publicPost.status });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not submit the post." }); }
});

app.post("/api/posts/:id/report", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const post = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!post.exists || !(await isPublicPost(post.id, post.data()))) return res.status(404).json({ error: "Post not found." });
    const reason = cleanText(req.body?.reason, 5, 500);
    if (!reason) return res.status(400).json({ error: "Please explain the report." });
    await adminDb.collection("reports").add({
      targetType: "post", targetId: req.params.id, reporterId: req.member.uid,
      reason, status: "OPEN", createdAt: Timestamp.now()
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: "Could not submit the report." }); }
});

app.post("/api/posts/:id/upload-url", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const snap = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!snap.exists || snap.data().ownerId !== req.member.uid || !["PENDING", "APPROVED"].includes(snap.data().status)) {
      return res.status(404).json({ error: "Post not found." });
    }
    const contentType = String(req.body?.contentType || "");
    if (!["image/jpeg","image/png","image/webp"].includes(contentType)) return res.status(400).json({ error: "Only JPG, PNG and WebP photos are allowed." });
    const index = Number(req.body?.index);
    const photoCount = Number(snap.data().photoCount) || 0;
    if (!Number.isInteger(index) || index < 0 || index >= Math.min(5, photoCount)) {
      return res.status(400).json({ error: "Photo index is outside the submitted photo limit." });
    }
    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const file = adminStorage.bucket().file(`lost-found/${req.member.uid}/${req.params.id}/${index}.${ext}`);
    const [url] = await file.getSignedUrl({ version: "v4", action: "write", expires: Date.now() + 10 * 60 * 1000, contentType });
    res.json({ ok: true, uploadUrl: url, path: file.name });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not create a secure upload link." }); }
});

const POST_PHOTO_COLLECTION = "lost_found_photos";
const MAX_INLINE_POST_PHOTO_BYTES = 180 * 1024;

function isValidPostPhotoBytes(buf, contentType) {
  if (!buf || buf.length < 16 || buf.length > MAX_INLINE_POST_PHOTO_BYTES) return false;
  if (contentType === "image/jpeg") return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (contentType === "image/png") return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (contentType === "image/webp") return buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
  return false;
}

app.post("/api/posts/:id/photos/:index", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id) || !/^[0-4]$/.test(String(req.params.index))) {
      return res.status(404).json({ error: "Photo slot not found." });
    }
    const index = Number(req.params.index);
    const snap = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!snap.exists || snap.data().ownerId !== req.member.uid || !["PENDING", "APPROVED"].includes(snap.data().status)) {
      return res.status(404).json({ error: "Post not found." });
    }
    const photoCount = Math.min(5, Number(snap.data().photoCount) || 0);
    if (index >= Math.max(index + 1, photoCount) || index >= 5) {
      return res.status(400).json({ error: "Photo index is outside the submitted photo limit." });
    }
    const rawDataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl.trim() : "";
    const rawBase64 = typeof req.body?.dataBase64 === "string" ? req.body.dataBase64.trim() : "";
    let contentType = String(req.body?.contentType || "").split(";")[0].trim().toLowerCase();
    let base64Input = "";
    if (rawDataUrl) {
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
      if (!m) return res.status(400).json({ error: "Photo must be a valid JPG, PNG, or WebP image." });
      contentType = m[1].toLowerCase();
      base64Input = m[2];
    } else if (rawBase64) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        return res.status(400).json({ error: "Only JPG, PNG, and WebP photos are allowed." });
      }
      base64Input = rawBase64;
    } else {
      return res.status(400).json({ error: "Photo data is required." });
    }
    const clean = String(base64Input).replace(/\s+/g, "");
    if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) {
      return res.status(400).json({ error: "Invalid photo encoding." });
    }
    const buf = Buffer.from(clean, "base64");
    if (!isValidPostPhotoBytes(buf, contentType)) {
      return res.status(400).json({ error: "Compressed photo must be a valid image (180 KB or smaller)." });
    }
    await adminDb.doc(`${POST_PHOTO_COLLECTION}/${req.params.id}_${index}`).set({
      postId: req.params.id,
      ownerId: req.member.uid,
      index,
      contentType,
      dataBase64: clean,
      size: buf.length,
      updatedAt: FieldValue.serverTimestamp()
    });
    res.json({ ok: true, index, storage: "firestore" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not save photo." });
  }
});

app.get("/api/public/posts/:id", async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const snap = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!snap.exists || !(await isPublicPost(snap.id, snap.data()))) return res.status(404).json({ error: "Post not found." });
    const viewerUid = await optionalMemberUid(req);
    const post = publicPost(snap.id, snap.data(), viewerUid);
    post.photos = [];
    if (post.photoCount > 0) {
      const indexSet = new Set();
      const inlineDocs = await Promise.all(
        Array.from({ length: Math.min(5, post.photoCount) }, (_, idx) =>
          adminDb.doc(`${POST_PHOTO_COLLECTION}/${snap.id}_${idx}`).get().catch(() => null))
      );
      inlineDocs.forEach((doc, idx) => {
        if (doc?.exists && doc.data()?.dataBase64) indexSet.add(idx);
      });
      try {
        const prefix = `lost-found/${snap.data().ownerId}/${snap.id}/`;
        const [files] = await adminStorage.bucket().getFiles({ prefix });
        files.forEach(file => {
          const match = /^(0|1|2|3|4)\.(jpg|png|webp)$/i.exec(path.basename(file.name));
          if (match && Number(match[1]) < post.photoCount) indexSet.add(Number(match[1]));
        });
      } catch { /* Storage optional on Spark free tier */ }
      post.photos = [...indexSet]
        .sort((a, b) => a - b)
        .map(idx => `/api/public/posts/${encodeURIComponent(snap.id)}/photos/${idx}`);
    }
    res.json({ ok: true, post });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load this post." });
  }
});

app.get("/api/public/posts", async (req, res) => {
  try {
    const viewerUid = await optionalMemberUid(req);
    const snapshot = await adminDb.collection("lost_found_posts")
      .where("status", "==", "APPROVED")
      .where("expiryDate", ">", Timestamp.now())
      .orderBy("expiryDate", "desc")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();
    const visibleDocuments = await filterPublicPosts(snapshot.docs);
    const posts = visibleDocuments
      .map(document => publicPost(document.id, document.data(), viewerUid))
      .sort((a, b) => toMs(b.publishedAt) - toMs(a.publishedAt));
    res.json({
      ok: true,
      posts
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load approved posts." });
  }
});

app.get("/api/public/posts/:id/photos/:index", async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id) || !/^\d$/.test(req.params.index)) {
      return res.status(404).json({ error: "Photo not found." });
    }
    const postSnap = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!postSnap.exists || !(await isPublicPost(postSnap.id, postSnap.data()))) return res.status(404).json({ error: "Photo not found." });
    await servePostPhotoFromStorage(res, postSnap.data(), req.params.id, req.params.index, "private, max-age=60");
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: "Could not load this photo." });
    else res.destroy(e);
  }
});

app.get("/api/saved-searches", requireApproved, async (req, res) => {
  try {
    const snapshot = await adminDb.collection("saved_searches")
      .where("uid", "==", req.member.uid).limit(25).get();
    res.json({
      ok: true,
      searches: snapshot.docs.map(doc => ({
        id: doc.id, query: doc.data().query, cityName: doc.data().cityName,
        category: doc.data().category, postType: doc.data().postType,
        emailAlerts: doc.data().emailAlerts === true,
        createdAt: doc.data().createdAt
      }))
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load saved searches." });
  }
});

app.post("/api/saved-searches", requireApproved, async (req, res) => {
  try {
    const body = req.body || {};
    const search = {
      uid: req.member.uid,
      query: cleanText(body.query, 0, 80) || "",
      cityName: cleanText(body.cityName, 0, 80) || "",
      category: CATEGORIES.includes(body.category) ? body.category : "",
      postType: POST_TYPES.includes(body.postType) ? body.postType : "",
      emailAlerts: body.emailAlerts === true,
      createdAt: Timestamp.now()
    };
    if (search.emailAlerts && !emailAlertsEnabled) {
      return res.status(503).json({ error: "Email alerts are unavailable until the server email provider is configured." });
    }
    if (!search.query && !search.cityName && !search.category && !search.postType) {
      return res.status(400).json({ error: "Choose at least one search filter." });
    }
    const current = await adminDb.collection("saved_searches")
      .where("uid", "==", req.member.uid).limit(25).get();
    const duplicate = current.docs.find(doc => {
      const value = doc.data();
      return value.query === search.query && value.cityName === search.cityName
        && value.category === search.category && value.postType === search.postType;
    });
    if (duplicate) {
      const currentEmailPreference = duplicate.data().emailAlerts === true;
      if (currentEmailPreference === search.emailAlerts) {
        return res.status(409).json({ error: "This search is already saved." });
      }
      await duplicate.ref.update({ emailAlerts: search.emailAlerts, updatedAt: Timestamp.now() });
      return res.json({ ok: true, id: duplicate.id, updated: true });
    }
    if (current.size >= 25) return res.status(409).json({ error: "You can save up to 25 searches." });
    const ref = await adminDb.collection("saved_searches").add(search);
    res.status(201).json({ ok: true, id: ref.id });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not save this search." });
  }
});

app.delete("/api/saved-searches/:id", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Saved search not found." });
    const ref = adminDb.doc("saved_searches/" + req.params.id);
    const snapshot = await ref.get();
    if (!snapshot.exists || snapshot.data().uid !== req.member.uid) {
      return res.status(404).json({ error: "Saved search not found." });
    }
    await ref.delete();
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not delete this saved search." });
  }
});

app.get("/api/notification-capabilities", (req, res) => {
  res.json({ ok: true, emailAlerts: emailAlertsEnabled, pushAlerts: true });
});

function validPushToken(token) {
  return token.length >= 100 && token.length <= 4096 && !/[^\x21-\x7e]/.test(token);
}

app.post("/api/push-tokens/status", requireApproved, async (req, res) => {
  try {
    const token = String(req.body?.token || "");
    if (!validPushToken(token)) return res.status(400).json({ error: "The push registration token is invalid." });
    const snapshot = await adminDb.doc("push_tokens/" + deterministicId(token)).get();
    res.json({ ok: true, enabled: snapshot.exists && snapshot.data().uid === req.member.uid });
  } catch (error) {
    console.error("Could not read push registration:", error.message);
    res.status(500).json({ error: "Could not read push alert settings." });
  }
});

app.post("/api/push-tokens", requireApproved, async (req, res) => {
  try {
    const token = String(req.body?.token || "");
    if (!validPushToken(token)) {
      return res.status(400).json({ error: "The push registration token is invalid." });
    }
    const ref = adminDb.doc("push_tokens/" + deterministicId(token));
    await ref.set({
      uid: req.member.uid,
      token,
      updatedAt: Timestamp.now()
    });
    res.json({ ok: true });
  } catch (error) {
    console.error("Could not register push token:", error.message);
    res.status(500).json({ error: "Could not enable push alerts." });
  }
});

app.delete("/api/push-tokens", requireApproved, async (req, res) => {
  try {
    const token = String(req.body?.token || "");
    if (!validPushToken(token)) {
      return res.status(400).json({ error: "The push registration token is invalid." });
    }
    const ref = adminDb.doc("push_tokens/" + deterministicId(token));
    const result = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data().uid !== req.member.uid) return false;
      transaction.delete(ref);
      return true;
    });
    if (!result) return res.status(404).json({ error: "Push registration was not found." });
    res.json({ ok: true });
  } catch (error) {
    console.error("Could not remove push token:", error.message);
    res.status(500).json({ error: "Could not disable push alerts." });
  }
});

app.get("/api/posts/:id/matches", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const snapshot = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!snapshot.exists || snapshot.data().ownerId !== req.member.uid || !(await isPublicPost(snapshot.id, snapshot.data()))) {
      return res.status(404).json({ error: "Post not found." });
    }
    const matches = await findCandidateMatches(snapshot.data());
    res.json({
      ok: true,
      matches: matches.map(match => ({
        ...publicPost(match.id, match.data),
        score: match.score
      }))
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not check possible matches." });
  }
});

async function isBlockedBetween(firstUid, secondUid) {
  if (!firstUid || !secondUid) return false;
  const [forward, backward] = await Promise.all([
    adminDb.doc(`user_blocks/${firstUid}__${secondUid}`).get(),
    adminDb.doc(`user_blocks/${secondUid}__${firstUid}`).get()
  ]);
  return forward.exists || backward.exists;
}

// ---------- private chat and moderation ----------
app.post("/api/chats/:chatId/messages", chatMessageLimiter, requireApproved, async (req, res) => {
  try {
    if (!chatIdPattern.test(req.params.chatId)) return res.status(404).json({ error: "Chat not found." });
    const text = cleanText(req.body?.text, 1, 2000);
    if (!text) return res.status(400).json({ error: "Message cannot be empty." });
    const chatRef = adminDb.doc("chats/" + req.params.chatId);
    const chatSnap = await chatRef.get();
    if (!chatSnap.exists) return res.status(404).json({ error: "Chat not found." });
    const chat = chatSnap.data();
    if (!chat.participantIds?.includes(req.member.uid)) return res.status(403).json({ error: "You are not a participant in this chat." });
    if (chat.status !== "OPEN") return res.status(403).json({ error: "This chat is closed or under review." });
    const recipientId = chat.participantIds.find(id => id !== req.member.uid) || "";
    if (recipientId && await isBlockedBetween(req.member.uid, recipientId)) {
      return res.status(403).json({ error: "This conversation is unavailable." });
    }
    const mod = detectProhibitedShare(text);
    if (mod.blocked) {
      const hasExternalLink = mod.reasons.includes("external link");
      const violationType = hasExternalLink && !mod.reasons.includes("phone number") ? "EXTERNAL_LINK" : "CONTACT_SHARING";
      const strike = await issueUserModerationStrikeExpress({
        uid: req.member.uid,
        chatId: req.params.chatId,
        type: violationType,
        snippet: text,
        blockDetail: `Three chat moderation warnings reached (${mod.reasons.join(", ")}); account blocked. Admin review needed.`
      });
      return res.status(400).json({
        error: strike.blocked
          ? `Prohibited ${mod.reasons.join(" / ")} blocked. Warning ${strike.warnings}/3 - Your account has been blocked. You may submit an appeal for Admin review.`
          : `Prohibited ${mod.reasons.join(" / ")} cannot be shared in chat. Warning ${strike.warnings} of 3 (account blocks at 3/3).`,
        violation: true,
        warningCount: strike.warnings,
        blocked: strike.blocked,
        restricted: strike.blocked,
        reasons: mod.reasons
      });
    }
    const suspicious = suspiciousContent(text);
    await chatRef.collection("messages").add({
      senderId: req.member.uid, text: suspicious ? "[Message held for Admin review]" : text,
      suspicious, status: suspicious ? "PENDING_REVIEW" : "SENT",
      createdAt: Timestamp.now()
    });
    const now = Timestamp.now();
    const preview = suspicious ? "Message held for Admin review" : text.slice(0, 120);
    await adminDb.runTransaction(async tx => {
      const snapshot = await tx.get(chatRef);
      const current = snapshot.exists ? snapshot.data() : chat;
      const unread = { ...(current.unread || {}) };
      if (recipientId) unread[recipientId] = Number(unread[recipientId] || 0) + 1;
      tx.update(chatRef, {
        lastMessageAt: now, updatedAt: now, lastMessagePreview: preview,
        unread,
        lastReadAt: { ...(current.lastReadAt || {}), [req.member.uid]: now },
        lastDeliveredAt: { ...(current.lastDeliveredAt || {}), [req.member.uid]: now }
      });
    });
    if (recipientId) {
      await adminDb.doc("notifications/msg_" + deterministicId(`${req.params.chatId}|${recipientId}`)).set({
        uid: recipientId, type: "NEW_MESSAGE", chatId: req.params.chatId,
        title: "New private message", message: `You have a new message about "${chat.postTitle || "a Lost & Found item"}".`,
        read: false, createdAt: now
      }).catch(() => {});
    }
    res.json({ ok: true, suspicious });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not send the message." }); }
});

app.post("/api/chats", requireApproved, async (req, res) => {
  try {
    const postId = cleanText(req.body?.postId, 5, 100);
    const requestedUid = cleanText(req.body?.otherUid, 0, 100);
    if (!postId || !postIdPattern.test(postId) || (requestedUid && !postIdPattern.test(requestedUid))) {
      return res.status(400).json({ error: "A valid post is required." });
    }
    const post = await adminDb.doc("lost_found_posts/" + postId).get();
    if (!post.exists || post.data().status !== "APPROVED") return res.status(404).json({ error: "Post is not available." });
    const otherUid = post.data().ownerId;
    if (requestedUid && requestedUid !== otherUid) return res.status(400).json({ error: "Chat recipient must own this post." });
    if (otherUid === req.member.uid) return res.status(400).json({ error: "You cannot start a chat with yourself." });
    const recipient = await adminDb.doc("users/" + otherUid).get();
    if (!recipient.exists || recipient.data().status !== "APPROVED") {
      return res.status(403).json({ error: "The post owner is not currently approved to chat." });
    }
    const recipientAuth = await adminAuth.getUser(otherUid);
    if (!recipientAuth.emailVerified || recipientAuth.disabled) {
      return res.status(403).json({ error: "The post owner cannot currently use chat." });
    }
    if (await isBlockedBetween(req.member.uid, otherUid)) {
      return res.status(403).json({ error: "This conversation is unavailable." });
    }
    const chatId = [req.member.uid, otherUid].sort().join("_") + "_" + postId;
    const chatRef = adminDb.doc("chats/" + chatId);
    const existing = await chatRef.get();
    if (existing.exists && existing.data().status !== "OPEN") {
      return res.status(409).json({ error: "This conversation is closed or under Admin review." });
    }
    const now = Timestamp.now();
    await chatRef.set({
      chatId, postId, postTitle: post.data().title,
      participantIds: [req.member.uid, otherUid],
      status: "OPEN", createdAt: existing.exists ? existing.data().createdAt : now, updatedAt: now
    }, { merge: true });
    res.json({ ok: true, chatId });
  } catch (e) { res.status(500).json({ error: "Could not create the chat." }); }
});

app.post("/api/chats/:chatId/report", requireApproved, async (req, res) => {
  try {
    if (!chatIdPattern.test(req.params.chatId)) return res.status(404).json({ error: "Chat not found." });
    const reason = cleanText(req.body?.reason, 5, 500);
    if (!reason) return res.status(400).json({ error: "Please explain the report." });
    const chat = await adminDb.doc("chats/" + req.params.chatId).get();
    if (!chat.exists || !chat.data().participantIds?.includes(req.member.uid)) {
      return res.status(403).json({ error: "Only chat participants can report this conversation." });
    }
    await adminDb.collection("reports").add({
      targetType: "chat", targetId: req.params.chatId, reporterId: req.member.uid,
      reason, status: "OPEN", createdAt: Timestamp.now()
    });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not submit the chat report." });
  }
});

app.post("/api/appeals", async (req, res) => {
  try {
    const decoded = await adminAuth.verifyIdToken(bearer(req), true);
    const profileSnap = await adminDb.doc("users/" + decoded.uid).get();
    const profile = profileSnap.exists ? profileSnap.data() : null;
    if (!profile || !["APPROVED", "BLOCKED"].includes(profile.status) || decoded.email_verified !== true) {
      return res.status(403).json({ error: "A verified account is required to submit an appeal." });
    }
    const reason = cleanText(req.body?.reason, 10, 1000);
    if (!reason) return res.status(400).json({ error: "Add a clear explanation for the appeal." });
    const existing = await adminDb.collection("appeals").where("uid", "==", decoded.uid).limit(10).get();
    if (existing.docs.some(doc => doc.data().status === "PENDING")) {
      return res.status(409).json({ error: "You already have an appeal awaiting Admin review." });
    }
    const ref = await adminDb.collection("appeals").add({
      uid: decoded.uid,
      fullName: profile.fullName || "",
      email: decoded.email || profile.email || "",
      blockReason: profile.blockReason || "",
      reason,
      status: "PENDING",
      createdAt: Timestamp.now()
    });
    res.status(201).json({ ok: true, id: ref.id });
  } catch (e) {
    console.error(e);
    res.status(401).json({ error: "Please sign in again before appealing." });
  }
});

// ---------- attachments ----------
app.post("/api/attachments/upload-url", requireApproved, async (req, res) => {
  try {
    const chatId = cleanText(req.body?.chatId, 5, 160);
    const contentType = String(req.body?.contentType || "");
    const size = Number(req.body?.size);
    if (!chatId || !chatIdPattern.test(chatId) || !["application/pdf","image/jpeg","image/png","image/webp"].includes(contentType)) {
      return res.status(400).json({ error: "Only PDF, JPG, PNG and WebP attachments are allowed." });
    }
    if (!Number.isSafeInteger(size) || size <= 0 || size > 10 * 1024 * 1024) {
      return res.status(400).json({ error: "Attachments must be 10 MB or smaller." });
    }
    const chat = await adminDb.doc("chats/" + chatId).get();
    if (!chat.exists || !chat.data().participantIds?.includes(req.member.uid) || chat.data().status !== "OPEN") {
      return res.status(403).json({ error: "Chat access denied." });
    }
    const ext = contentType === "application/pdf" ? "pdf" : contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const file = adminStorage.bucket().file(`chat-private/${chatId}/${req.member.uid}/${Date.now()}-${randomUUID()}.${ext}`);
    const [url] = await file.getSignedUrl({ version: "v4", action: "write", expires: Date.now() + 10 * 60 * 1000, contentType });
    const attachmentRef = await adminDb.collection("pending_attachments").add({
      chatId, uploaderId: req.member.uid, path: file.name, contentType,
      declaredSize: size, status: "PENDING", scanStatus: "UPLOADING", suspicious: true, createdAt: Timestamp.now()
    });
    res.json({ ok: true, id: attachmentRef.id, uploadUrl: url, status: "PENDING" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not create a secure attachment upload." });
  }
});

app.post("/api/attachments/:id/scan", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Attachment not found." });
    const ref = adminDb.doc("pending_attachments/" + req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Attachment not found." });
    const attachment = snap.data();
    if (attachment.uploaderId !== req.member.uid) {
      return res.status(403).json({ error: "Only the uploader can scan this attachment." });
    }
    if (attachment.status !== "PENDING") {
      return res.json({ ok: true, id: req.params.id, status: attachment.status, scanStatus: attachment.scanStatus || "SCANNED" });
    }
    const file = adminStorage.bucket().file(attachment.path);
    const [rawBuffer] = await file.download();
    const bytes = new Uint8Array(rawBuffer);
    const inspection = await inspectAttachmentBytesExpress({ bytes, contentType: attachment.contentType });
    const now = Timestamp.now();

    if (!inspection.valid) {
      await file.delete({ ignoreNotFound: true }).catch(() => {});
      await ref.update({ status: "REJECTED", scanStatus: "INVALID_FILE", scanReason: inspection.error, scannedAt: now });
      return res.status(400).json({ error: inspection.error });
    }
    if (inspection.violation) {
      await file.delete({ ignoreNotFound: true }).catch(() => {});
      await ref.update({
        status: "REJECTED",
        scanStatus: "VIOLATION_BLOCKED",
        scanReason: inspection.summary,
        scannedAt: now
      });
      const strike = await issueUserModerationStrikeExpress({
        uid: req.member.uid,
        chatId: attachment.chatId,
        type: "ATTACHMENT_VIOLATION",
        snippet: `[Attachment: ${path.basename(attachment.path)}] ${inspection.summary}`,
        blockDetail: `Three moderation warnings reached (prohibited number or external link in attachment); account blocked.`
      });
      return res.status(400).json({
        error: strike.blocked
          ? `${inspection.summary} Warning ${strike.warnings}/3 - Your account has been blocked. Submit an appeal for Admin review.`
          : `${inspection.summary} Warning ${strike.warnings} of 3 (account blocks at 3/3).`,
        violation: true,
        warningCount: strike.warnings,
        blocked: strike.blocked,
        restricted: strike.blocked
      });
    }

    await ref.update({
      scanStatus: inspection.scanStatus,
      scanReason: inspection.summary || "",
      suspicious: inspection.scanStatus !== "CLEAN",
      scannedAt: now
    });
    await adminDb.doc("chats/" + attachment.chatId).update({
      attachmentsUpdatedAt: now,
      lastMessageAt: now,
      updatedAt: now,
      lastMessagePreview: "A file was submitted for Admin review"
    }).catch(() => {});
    res.json({ ok: true, id: req.params.id, status: "PENDING", scanStatus: inspection.scanStatus });
  } catch (e) {
    console.error("Attachment scan failed:", e);
    res.status(500).json({ error: "Could not inspect this attachment. Please try again." });
  }
});

app.get("/api/chats/:chatId/attachments", requireApproved, async (req, res) => {
  try {
    if (!chatIdPattern.test(req.params.chatId)) return res.status(403).json({ error: "Chat access denied." });
    const chat = await adminDb.doc("chats/" + req.params.chatId).get();
    if (!chat.exists || !chat.data().participantIds?.includes(req.member.uid)) {
      return res.status(403).json({ error: "Chat access denied." });
    }
    const attachments = await adminDb.collection("pending_attachments")
      .where("chatId", "==", req.params.chatId)
      .where("status", "==", "APPROVED").get();
    const files = await Promise.all(attachments.docs.map(async attachment => {
      const data = attachment.data();
      const file = adminStorage.bucket().file(data.path);
      const [downloadUrl] = await file.getSignedUrl({
        version: "v4", action: "read", expires: Date.now() + 5 * 60 * 1000
      });
      return {
        id: attachment.id,
        fileName: path.basename(data.path),
        contentType: data.contentType,
        downloadUrl
      };
    }));
    res.json({ ok: true, attachments: files });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load approved chat attachments." });
  }
});

// ---------- returns and heroes ----------
app.post("/api/returns/:postId/confirm", requireApproved, async (req, res) => {
  try {
    const chatId = cleanText(req.body?.chatId, 5, 160);
    if (!chatId || !chatIdPattern.test(chatId) || !postIdPattern.test(req.params.postId)) {
      return res.status(400).json({ error: "A valid post and conversation are required." });
    }
    const postRef = adminDb.doc("lost_found_posts/" + req.params.postId);
    const chatRef = adminDb.doc("chats/" + chatId);
    const returnRef = adminDb.doc("returns/" + req.params.postId);
    const result = await adminDb.runTransaction(async transaction => {
      const [postSnapshot, chatSnapshot, returnSnapshot] = await Promise.all([
        transaction.get(postRef), transaction.get(chatRef), transaction.get(returnRef)
      ]);
      if (!postSnapshot.exists || !["APPROVED", "EXPIRED"].includes(postSnapshot.data().status)) {
        return { statusCode: 404, error: "Post not found." };
      }
      const post = postSnapshot.data();
      const parties = resolveReturnParties(req.params.postId, post, chatSnapshot.exists ? chatSnapshot.data() : null, req.member.uid);
      if (!parties) return { statusCode: 403, error: "An active conversation participant is required to confirm this return." };

      const current = returnSnapshot.exists ? returnSnapshot.data() : null;
      if (current && (current.status === "VERIFIED" || current.status === "DISPUTED")) {
        return { statusCode: 409, error: "This return case is already closed or under investigation." };
      }
      if (current && (current.ownerId !== parties.ownerId || current.finderId !== parties.finderId)) {
        return { statusCode: 409, error: "This post already has a return case for a different conversation." };
      }

      const confirmations = { ...(current?.confirmations || {}) };
      if (confirmations[req.member.uid]) {
        return { statusCode: 200, status: current.status, alreadyConfirmed: true };
      }
      confirmations[req.member.uid] = Timestamp.now();
      const status = parties.participantIds.every(uid => confirmations[uid])
        ? "AWAITING_ADMIN" : "PENDING_CONFIRMATION";
      transaction.set(returnRef, {
        postId: req.params.postId, chatId, ownerId: parties.ownerId, finderId: parties.finderId,
        participantIds: parties.participantIds, confirmations, status, updatedAt: Timestamp.now()
      }, { merge: true });
      return { statusCode: 200, status };
    });
    if (result.statusCode !== 200) return res.status(result.statusCode).json({ error: result.error });
    res.json({ ok: true, status: result.status, alreadyConfirmed: result.alreadyConfirmed === true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not confirm this return." });
  }
});

async function requireAccount(req, res, next) {
  try {
    const token = bearer(req);
    const decoded = await adminAuth.verifyIdToken(token, true);
    const profile = await getProfileWithFallback(decoded.uid, token, decoded);
    if (!profile) return res.status(403).json({ error: "Please finish creating your account first." });
    req.account = {
      uid: decoded.uid,
      email: decoded.email || profile.email || "",
      emailVerified: decoded.email_verified === true,
      profile
    };
    next();
  } catch {
    res.status(401).json({ error: "Please sign in again." });
  }
}

app.post("/api/notifications/:id/read", requireAccount, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Notification not found." });
    const ref = adminDb.doc("notifications/" + req.params.id);
    const result = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || !ownsNotification(snapshot.data(), req.account.uid)) return false;
      transaction.update(ref, { read: true, readAt: Timestamp.now() });
      return true;
    });
    if (!result) return res.status(404).json({ error: "Notification not found." });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not update this notification." });
  }
});

// ---------- Super Admin moderation for Phase 2-4 ----------
app.post("/api/admin/posts/:id/edit", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const body = req.body || {};
    const title = cleanText(body.title, 5, 100);
    const description = cleanText(body.description, 10, 1500);
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const cityName = cleanText(body.cityName, 2, 80);
    const district = cleanText(body.district, 0, 80) || "";
    const province = cleanText(body.province, 2, 80);
    const approximateLocation = cleanText(body.approximateLocation, 3, 160);
    const brand = cleanText(body.brand, 0, 60) || "";
    const color = cleanText(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "");
    if (!title || !description || !category || !cityName || !province || !approximateLocation
        || !POST_TYPES.includes(body.postType)
        || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate))
        || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return res.status(400).json({ error: "Complete all required public post fields with valid values." });
    }
    if (contactViolation([title, description, brand, color, cityName, district, province, approximateLocation].join(" "))
        || suspiciousContent([title, description, brand, color, cityName, district, province, approximateLocation].join(" "))) {
      return res.status(400).json({ error: "Private contact details or suspicious content are not allowed in public posts." });
    }
    const ref = adminDb.doc("lost_found_posts/" + req.params.id);
    const snapshot = await ref.get();
    if (!snapshot.exists) return res.status(404).json({ error: "Post not found." });
    if (isReturnedPost(snapshot.data())) {
      return res.status(409).json({ error: "A returned item's historical record cannot be edited." });
    }
    await ref.update({
      postType: body.postType, title, description, category, brand, color,
      cityName, district, province, approximateLocation, eventDate, updatedAt: Timestamp.now()
    });
    await writeLog(req.admin, "POST_EDITED", "lost_found_post", req.params.id, title);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not edit this post." });
  }
});

app.post("/api/admin/posts/:id/:action", requireAdmin, async (req, res) => {
  try {
    const transitions = {
      approve: { from: ["PENDING"], to: "APPROVED" },
      reject: { from: ["PENDING"], to: "REJECTED" },
      remove: { from: ["APPROVED"], to: "REMOVED" },
      restore: { from: ["REMOVED", "EXPIRED", "REJECTED"], to: "APPROVED" }
    };
    const action = req.params.action;
    const transition = transitions[action];
    if (!transition) return res.status(400).json({ error: "Unknown post action." });
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });

    const ref = adminDb.doc("lost_found_posts/" + req.params.id);
    const result = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return { statusCode: 404 };
      const post = snapshot.data();
      if (action === "restore" && post.privateDataPurged) {
        return { statusCode: 409, currentStatus: "permanently purged" };
      }
      if (!transition.from.includes(post.status)) return { statusCode: 409, currentStatus: post.status };
      const now = Timestamp.now();
      const update = { status: transition.to, updatedAt: now };
      if (transition.to === "APPROVED") {
        update.publishedAt = now;
        update.expiryDate = Timestamp.fromMillis(now.toMillis() + 14 * 24 * 60 * 60 * 1000);
        update.expiryReminderSent = false;
      }
      transaction.update(ref, update);
      return { post, status: transition.to, now };
    });
    if (result.statusCode === 404) return res.status(404).json({ error: "Post not found." });
    if (result.statusCode === 409) {
      return res.status(409).json({ error: action === "restore" && result.currentStatus === "permanently purged"
        ? "Private data for this expired post was permanently deleted; create a new report instead."
        : `Cannot ${action} a post while it is ${result.currentStatus}.` });
    }

    let notificationWarning = "";
    const sideTasks = [
      writeLog(req.admin, "POST_" + action.toUpperCase(), "lost_found_post", req.params.id, result.post.title).catch(() => {})
    ];
    if (result.status === "APPROVED") {
      const statusId = "post_" + deterministicId(req.params.id + "|APPROVED|" + result.now.toMillis());
      sideTasks.push(
        Promise.all([
          createNotificationOnce(statusId, {
            uid: result.post.ownerId, type: "POST_APPROVED", postId: req.params.id,
            title: "Post approved", message: `${result.post.title} is now visible for 14 days.`,
            read: false, createdAt: result.now
          }),
          notifyPostMatches(req.params.id, {
            ...result.post, status: "APPROVED", publishedAt: result.now,
            expiryDate: Timestamp.fromMillis(result.now.toMillis() + 14 * 24 * 60 * 60 * 1000)
          })
        ]).catch(e => {
          console.error(e);
          notificationWarning = "Post status was saved, but some notifications could not be created.";
        })
      );
    }
    await Promise.all(sideTasks);
    res.json({ ok: true, status: result.status, notificationWarning });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not update the post." });
  }
});

app.post("/api/admin/posts/:id/extend", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const days = Number(req.body?.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return res.status(400).json({ error: "Choose an extension from 1 to 365 days." });
    }
    const ref = adminDb.doc("lost_found_posts/" + req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Post not found." });
    const post = snap.data();
    if (post.privateDataPurged) {
      return res.status(409).json({ error: "Private data for this expired post was permanently deleted; create a new report instead." });
    }
    if (!["APPROVED", "EXPIRED", "REMOVED"].includes(post.status)) {
      return res.status(409).json({ error: "Only approved, removed or expired posts can be extended." });
    }
    const now = Timestamp.now();
    const base = post.expiryDate?.toMillis?.() > now.toMillis() ? post.expiryDate.toMillis() : now.toMillis();
    const expiryDate = Timestamp.fromMillis(base + days * 24 * 60 * 60 * 1000);
    await ref.update({
      status: "APPROVED", expiryDate, publishedAt: post.publishedAt || now,
      expiryReminderSent: false, updatedAt: now
    });
    await writeLog(req.admin, "POST_EXPIRY_EXTENDED", "lost_found_post", req.params.id, `${days} days`);
    res.json({ ok: true, expiryDate: expiryDate.toMillis() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not extend this post." });
  }
});

app.delete("/api/admin/posts/:id", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const postId = req.params.id;
    const ref = adminDb.doc("lost_found_posts/" + postId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Post not found." });
    const post = snap.data() || {};
    if (isReturnedPost(post)) {
      return res.status(409).json({ error: "Verified returned items are kept in permanent history and cannot be deleted." });
    }
    if (post.ownerId) {
      const prefix = `lost-found/${post.ownerId}/${postId}/`;
      const [files] = await adminStorage.bucket().getFiles({ prefix }).catch(() => [[]]);
      await Promise.all((files || []).map(file => file.delete({ ignoreNotFound: true }).catch(() => {})));
    }
    await Promise.all([0, 1, 2, 3, 4].map(idx =>
      adminDb.doc(`${POST_PHOTO_COLLECTION}/${postId}_${idx}`).delete().catch(() => {})
    ));
    await ref.delete();
    await adminDb.doc("expired_posts/" + postId).delete().catch(() => {});
    await writeLog(req.admin, "POST_DELETED", "lost_found_post", postId, `${post.postType || "ITEM"}: ${post.title || postId}`);
    res.json({ ok: true, deleted: true, id: postId });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not permanently delete this post." });
  }
});

app.post("/api/admin/appeals/:id/:action", requireAdmin, async (req, res) => {
  if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Appeal not found." });
  if (!["approve","reject"].includes(req.params.action)) return res.status(400).json({ error: "Unknown appeal action." });
  const ref = adminDb.doc("appeals/" + req.params.id);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: "Appeal not found." });
  const appeal = snap.data();
  const now = Timestamp.now();
  const tasks = [
    ref.update({
      status: req.params.action === "approve" ? "APPROVED" : "REJECTED",
      reviewedBy: req.admin.uid,
      reviewedAt: now
    }),
    writeLog(req.admin, "APPEAL_" + req.params.action.toUpperCase(), "user", appeal.uid, req.params.id).catch(() => {})
  ];
  if (req.params.action === "approve") {
    const userRef = adminDb.doc("users/" + appeal.uid);
    const userSnap = await userRef.get();
    const u = userSnap.exists ? userSnap.data() : {};
    const cityName = u.detectedLocation?.city || u.cityName || "";
    tasks.push(
      userRef.update({
        status: "APPROVED",
        warningCount: 0,
        accountRestrictedUntil: FieldValue.delete(),
        blockReason: FieldValue.delete(),
        statusBeforeBlock: FieldValue.delete(),
        blockedAt: FieldValue.delete(),
        statusUpdatedAt: now,
        statusUpdatedBy: req.admin.uid,
        updatedAt: now
      }),
      adminDb.doc("profile_cards/" + appeal.uid).set({
        uid: appeal.uid,
        displayName: u.fullName || "Wapas Mila member",
        ...(cityName ? { cityName } : {}),
        ...(u.profilePhotoPath ? { photoPath: u.profilePhotoPath } : {}),
        updatedAt: now
      }, { merge: true }).catch(() => {}),
      adminDb.collection("reports")
        .where("targetType", "==", "user")
        .where("targetId", "==", appeal.uid)
        .where("status", "==", "OPEN").limit(20).get()
        .then(openReports => Promise.all(openReports.docs.map(d => d.ref.update({ status: "RESOLVED", resolvedAt: now, resolvedBy: req.admin.uid }))))
        .catch(() => {}),
      adminDb.collection("notifications").add({
        uid: appeal.uid,
        type: "APPEAL_APPROVED",
        title: "Appeal Approved — Account Restored",
        message: "Admin reviewed your appeal and restored your Wapas Mila account.",
        read: false,
        createdAt: now
      }).catch(() => {})
    );
  } else {
    tasks.push(
      adminDb.collection("notifications").add({
        uid: appeal.uid,
        type: "APPEAL_REJECTED",
        title: "Appeal Decision",
        message: "Admin reviewed your appeal and it was not approved at this time.",
        read: false,
        createdAt: now
      }).catch(() => {})
    );
  }
  await Promise.all(tasks);
  res.json({ ok: true });
});

app.post("/api/admin/reports/:id/:action", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Report not found." });
    if (!["resolve", "dismiss"].includes(req.params.action)) return res.status(400).json({ error: "Unknown report action." });
    const note = req.body?.note ? cleanText(req.body.note, 0, 500) : "";
    if (note === null) return res.status(400).json({ error: "Note must be 500 characters or fewer." });
    const ref = adminDb.doc("reports/" + req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Report not found." });
    const report = snap.data();
    const nextStatus = req.params.action === "resolve" ? "RESOLVED" : "DISMISSED";
    const now = Timestamp.now();
    await ref.update({
      status: nextStatus,
      resolvedBy: req.admin.uid,
      resolvedAt: now,
      ...(note ? { resolutionNote: note } : {})
    });
    await writeLog(
      req.admin,
      `REPORT_${nextStatus}`,
      report.targetType || "report",
      report.targetId || req.params.id,
      note || req.params.id
    );
    res.json({ ok: true, id: req.params.id, status: nextStatus });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not update this report." }); }
});

app.post("/api/admin/returns/:postId/verify", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.postId)) return res.status(404).json({ error: "Return record not found." });
    const ref = adminDb.doc("returns/" + req.params.postId);
    const initial = await ref.get();
    if (!initial.exists) return res.status(404).json({ error: "Return record not found." });
    const initialData = initial.data();
    if (initialData.status === "VERIFIED") {
      return res.json({ ok: true, alreadyVerified: true });
    }
    if (initialData.status !== "AWAITING_ADMIN"
        || !Array.isArray(initialData.participantIds)
        || initialData.participantIds.length !== 2
        || !initialData.participantIds.includes(initialData.ownerId)
        || !initialData.participantIds.includes(initialData.finderId)
        || !initialData.confirmations
        || !initialData.participantIds.every(uid => initialData.confirmations[uid])) {
      return res.status(409).json({ error: "Both verified participants must confirm this return first." });
    }

    const finderId = initialData.finderId;
    const finderAuth = await adminAuth.getUser(finderId);
    if (finderAuth.disabled || !finderAuth.emailVerified) {
      return res.status(409).json({ error: "The finder account must be enabled and email-verified." });
    }
    const finderRef = adminDb.doc("users/" + finderId);
    const heroRef = adminDb.doc("heroes/" + finderId);
    const rewardRef = adminDb.doc("reward_history/" + req.params.postId);
    const certificateRef = adminDb.doc("certificates/" + req.params.postId);
    const postRef = adminDb.doc("lost_found_posts/" + req.params.postId);
    const monthKey = new Date().toISOString().slice(0, 7);
    const outcome = await adminDb.runTransaction(async transaction => {
      const [returnSnapshot, finderSnapshot, heroSnapshot, rewardSnapshot, certificateSnapshot, postSnapshot] = await Promise.all([
        transaction.get(ref), transaction.get(finderRef), transaction.get(heroRef),
        transaction.get(rewardRef), transaction.get(certificateRef), transaction.get(postRef)
      ]);
      if (!returnSnapshot.exists) return { statusCode: 404 };
      const current = returnSnapshot.data();
      if (current.status === "VERIFIED") return { alreadyVerified: true };
      if (current.status !== "AWAITING_ADMIN"
          || current.finderId !== finderId
          || current.ownerId !== initialData.ownerId
          || !current.participantIds?.every(uid => current.confirmations?.[uid])) {
        return { statusCode: 409 };
      }
      if (rewardSnapshot.exists || certificateSnapshot.exists) return { statusCode: 409 };
      if (!finderSnapshot.exists || finderSnapshot.data().status !== "APPROVED") return { statusCode: 409 };
      if (!postSnapshot.exists || !canMarkReturned(postSnapshot.data())) return { statusCode: 409 };

      const finder = finderSnapshot.data();
      const now = Timestamp.now();
      const verifiedReturns = Number(finder.verifiedReturns || 0) + 1;
      const monthlyStars = finder.starMonth === monthKey ? Number(finder.monthlyStars || 0) + 1 : 1;
      const reputationScore = Number(finder.reputationScore || 100) + 2;
      transaction.update(finderRef, {
        verifiedReturns, monthlyStars, starMonth: monthKey, reputationScore, updatedAt: now
      });
      transaction.set(heroRef, {
        uid: finderId, displayName: finder.publicAlias || "Wapas Mila Hero",
        verifiedReturns, monthlyStars, reputationScore, month: monthKey, updatedAt: now
      }, { merge: true });
      transaction.update(ref, {
        status: "VERIFIED", verifiedBy: req.admin.uid, verifiedAt: now,
        itemSnapshot: itemSnapshotFrom(postSnapshot.data())
      });
      transaction.update(postRef, {
        status: "RETURNED", statusBeforeReturn: postSnapshot.data().status,
        returnedAt: now, returnVerifiedBy: req.admin.uid, updatedAt: now
      });
      transaction.create(rewardRef, {
        uid: finderId, type: "VERIFIED_RETURN_STAR", stars: 1,
        month: monthKey, postId: req.params.postId, createdAt: now
      });
      transaction.create(certificateRef, {
        uid: finderId, postId: req.params.postId, status: "VERIFIED",
        title: "Wapas Mila Verified Return Certificate",
        verifiedBy: req.admin.uid, issuedAt: now
      });
      return { verifiedReturns, monthlyStars };
    });
    if (outcome.statusCode === 404) return res.status(404).json({ error: "Return record not found." });
    if (outcome.statusCode === 409) return res.status(409).json({ error: "Return case changed or reward already issued; review it before retrying." });
    if (outcome.alreadyVerified) return res.json({ ok: true, alreadyVerified: true });
    await writeLog(req.admin, "RETURN_VERIFIED", "return", req.params.postId, "Return verified and one reward issued.");
    res.json({ ok: true, ...outcome });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not verify this return." });
  }
});

app.post("/api/admin/returns/:postId/dispute", requireAdmin, async (req, res) => {
  if (!postIdPattern.test(req.params.postId)) return res.status(404).json({ error: "Return record not found." });
  await adminDb.doc("returns/" + req.params.postId).set({
    status: "DISPUTED", dispute: cleanText(req.body?.reason, 5, 1000) || "Admin investigation",
    escalatedBy: req.admin.uid, updatedAt: Timestamp.now()
  }, { merge: true });
  await writeLog(req.admin, "RETURN_DISPUTED", "return", req.params.postId, cleanText(req.body?.reason, 0, 200) || "");
  res.json({ ok: true });
});

app.post("/api/admin/users/:uid/reputation-penalty", requireAdmin, async (req, res) => {
  if (!postIdPattern.test(req.params.uid)) return res.status(400).json({ error: "Invalid user ID." });
  const points = Math.min(50, Math.max(1, Number(req.body?.points) || 5));
  const reason = cleanText(req.body?.reason, 5, 500);
  if (!reason) return res.status(400).json({ error: "Penalty reason is required." });
  const ref = adminDb.doc("users/" + req.params.uid);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: "User not found." });
  const current = Number(snap.data().reputationScore || 100);
  await ref.update({ reputationScore: Math.max(0, current - points), updatedAt: Timestamp.now() });
  await adminDb.doc("heroes/" + req.params.uid).set({
    reputationScore: Math.max(0, current - points), updatedAt: Timestamp.now()
  }, { merge: true }).catch(() => null);
  await writeLog(req.admin, "REPUTATION_PENALTY", "user", req.params.uid, `-${points}: ${reason}`);
  res.json({ ok: true, reputationScore: Math.max(0, current - points) });
});

app.post("/api/admin/rewards/:uid/approve", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.uid)) return res.status(400).json({ error: "Invalid user ID." });
    const month = new Date().toISOString().slice(0, 7);
    const userRef = adminDb.doc("users/" + req.params.uid);
    const rewardRef = adminDb.doc("approved_rewards/" + deterministicId(req.params.uid + "|" + month));
    const result = await adminDb.runTransaction(async transaction => {
      const [userSnapshot, rewardSnapshot] = await Promise.all([
        transaction.get(userRef), transaction.get(rewardRef)
      ]);
      if (!userSnapshot.exists) return { statusCode: 404 };
      if (rewardSnapshot.exists) return { statusCode: 409 };
      const stars = Number(userSnapshot.data().monthlyStars || 0);
      if (stars < 10) return { statusCode: 422 };
      transaction.create(rewardRef, {
        uid: req.params.uid, month, stars, status: "APPROVED",
        approvedBy: req.admin.uid, approvedAt: Timestamp.now()
      });
      return { stars };
    });
    if (result.statusCode === 404) return res.status(404).json({ error: "User not found." });
    if (result.statusCode === 409) return res.status(409).json({ error: "This monthly reward was already approved." });
    if (result.statusCode === 422) return res.status(422).json({ error: "At least 10 monthly Hero Stars are required." });
    await writeLog(req.admin, "MONTHLY_REWARD_APPROVED", "user", req.params.uid, `${result.stars} stars for ${month}`);
    res.json({ ok: true, stars: result.stars });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not approve this monthly reward." });
  }
});

app.post("/api/admin/attachments/:id/:action", requireAdmin, async (req, res) => {
  if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Attachment not found." });
  if (!["approve","reject"].includes(req.params.action)) return res.status(400).json({ error: "Unknown attachment action." });
  const ref = adminDb.doc("pending_attachments/" + req.params.id);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: "Attachment not found." });
  const attachment = snap.data();
  const now = Timestamp.now();
  const chatRef = adminDb.doc("chats/" + attachment.chatId);
  const [, chat] = await Promise.all([
    ref.update({
      status: req.params.action === "approve" ? "APPROVED" : "REJECTED",
      reviewedBy: req.admin.uid,
      reviewedAt: now
    }),
    chatRef.get()
  ]);
  const tasks = [
    writeLog(req.admin, "ATTACHMENT_" + req.params.action.toUpperCase(), "attachment", req.params.id, attachment.chatId || "").catch(() => {})
  ];
  if (chat.exists) {
    tasks.push(
      chatRef.update({
        attachmentsUpdatedAt: now,
        updatedAt: now,
        lastMessageAt: now,
        lastMessagePreview: req.params.action === "approve" ? "An attachment was approved" : "An attachment was rejected"
      }),
      ...(chat.data().participantIds || []).map(uid => adminDb.collection("notifications").add({
        uid,
        title: req.params.action === "approve" ? "Chat attachment approved" : "Chat attachment rejected",
        message: req.params.action === "approve" ? "An attachment in your conversation is now available." : "An attachment in your conversation was rejected.",
        read: false,
        createdAt: now
      }))
    );
  }
  if (req.params.action === "reject") {
    tasks.push(adminStorage.bucket().file(attachment.path).delete({ ignoreNotFound: true }).catch(() => {}));
  }
  await Promise.all(tasks);
  res.json({ ok: true });
});

app.get("/api/admin/chats/:chatId", requireAdmin, async (req, res) => {
  if (!chatIdPattern.test(req.params.chatId)) return res.status(404).json({ error: "Chat not found." });
  const chat = await adminDb.doc("chats/" + req.params.chatId).get();
  if (!chat.exists) return res.status(404).json({ error: "Chat not found." });
  await writeLog(req.admin, "PRIVATE_CHAT_ACCESSED", "chat", req.params.chatId, "Super Admin reviewed private conversation");
  const messages = await chat.ref.collection("messages").orderBy("createdAt", "asc").limit(500).get();
  res.json({
    ok: true,
    chat: chat.data(),
    messages: messages.docs.map(d => ({ id: d.id, ...d.data() }))
  });
});

// =====================================================================================
// Design 3 + Shared Public/Member/Admin parity routes
// =====================================================================================
const REVIEW_COLLECTION = "account_review_requests";
const REVIEW_STATE = "account_review_state";
const EMAIL_COLLECTION = "email_deliveries";

function memberReviewView(id, data) {
  return {
    id,
    status: data.status,
    message: data.message || "",
    createdAt: toMs(data.createdAt),
    updatedAt: toMs(data.updatedAt),
    replies: (Array.isArray(data.replies) ? data.replies : []).map(reply => ({
      from: reply?.from || "",
      message: reply?.message || "",
      status: reply?.status || "",
      at: toMs(reply?.at)
    }))
  };
}

async function resolveOpenReviewRequestExpress(uid) {
  await adminDb.runTransaction(async tx => {
    const stateRef = adminDb.doc(`${REVIEW_STATE}/${uid}`);
    const stateSnap = await tx.get(stateRef);
    const openId = stateSnap.exists ? stateSnap.data().openRequestId : "";
    if (!openId) return;
    const reqRef = adminDb.doc(`${REVIEW_COLLECTION}/${openId}`);
    const reqSnap = await tx.get(reqRef);
    const now = Timestamp.now();
    if (reqSnap.exists) {
      const replies = Array.isArray(reqSnap.data().replies) ? reqSnap.data().replies : [];
      tx.update(reqRef, {
        status: "RESOLVED", updatedAt: now,
        replies: [...replies, { message: "Your account has been approved. Welcome to Wapas Mila!", status: "RESOLVED", at: now }]
      });
    }
    tx.set(stateRef, { openRequestId: "", updatedAt: now }, { merge: true });
  });
}

async function sendEmailExpress({ to, subject, text, html, replyTo, idempotencyKey }) {
  if (mailTransport && EMAIL_FROM) {
    await mailTransport.sendMail({ from: EMAIL_FROM, to, ...(replyTo ? { replyTo } : {}), subject, text, html });
    return;
  }
  if (EMAIL_API_KEY && EMAIL_FROM) {
    const res = await fetch(EMAIL_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${EMAIL_API_KEY}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject,
        text,
        ...(html ? { html } : {})
      }),
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(10_000) : undefined
    });
    if (!res.ok) {
      const err = new Error(`HTTP_${res.status}`);
      err.code = `HTTP_${res.status}`;
      throw err;
    }
    return;
  }
  throw new Error("NOT_CONFIGURED");
}

async function deliverEmailExpress(deliveryId, { force = false, siteUrlOverride = "" } = {}) {
  const ref = adminDb.doc(`${EMAIL_COLLECTION}/${deliveryId}`);
  const startedAt = Date.now();
  const claim = await adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { skipped: "MISSING" };
    const delivery = snap.data();
    const decision = shouldAttempt({
      status: delivery.status, attempts: delivery.attempts,
      nextRetryAtMs: toMs(delivery.nextRetryAt), leaseUntilMs: toMs(delivery.leaseUntil)
    }, startedAt, { force });
    if (!decision.attempt) return { skipped: decision.reason, delivery };
    tx.update(ref, {
      status: "SENDING", leaseUntil: Timestamp.fromMillis(startedAt + 2 * 60_000),
      updatedAt: Timestamp.fromMillis(startedAt)
    });
    return { delivery };
  });
  if (claim.skipped) return { status: claim.delivery?.status || "MISSING", skipped: claim.skipped };
  const delivery = claim.delivery;
  const siteUrl = resolveSiteUrlExpress(null, siteUrlOverride);
  if ((!mailTransport && !EMAIL_API_KEY) || !EMAIL_FROM || !siteUrl) {
    const now = Timestamp.now();
    await ref.update({
      status: "NOT_CONFIGURED", lastError: "NOT_CONFIGURED", lastAttemptAt: now,
      leaseUntil: FieldValue.delete(), nextRetryAt: Timestamp.fromMillis(now.toMillis() + 15 * 60_000), updatedAt: now
    });
    return { status: "NOT_CONFIGURED", attempts: Number(delivery.attempts || 0), lastError: "NOT_CONFIGURED" };
  }
  const previousAttempts = Number(delivery.attempts || 0);
  try {
    const loginUrl = new URL("/login.html", siteUrl).href;
    const content = approvalEmail({ name: delivery.recipientName, loginUrl });
    await sendEmailExpress({ to: delivery.to, idempotencyKey: deliveryId, ...content });
    const finishedAt = Timestamp.now();
    await ref.update({
      status: "SENT", attempts: previousAttempts + 1, sentAt: finishedAt, lastAttemptAt: finishedAt,
      lastError: FieldValue.delete(), leaseUntil: FieldValue.delete(), nextRetryAt: FieldValue.delete(), updatedAt: finishedAt
    });
    return { status: "SENT", attempts: previousAttempts + 1, lastError: "" };
  } catch (err) {
    const finishedAt = Timestamp.now();
    const attemptsCount = previousAttempts + 1;
    const status = attemptsCount >= EMAIL_MAX_ATTEMPTS ? "FAILED_PERMANENT" : "FAILED";
    const lastError = String(err?.code || "SMTP_ERROR").slice(0, 40);
    await ref.update({
      status, attempts: attemptsCount, lastError,
      lastAttemptAt: finishedAt, leaseUntil: FieldValue.delete(),
      ...(status === "FAILED_PERMANENT" ? { nextRetryAt: FieldValue.delete() } : { nextRetryAt: Timestamp.fromMillis(finishedAt.toMillis() + retryDelayMs(attemptsCount)) }),
      updatedAt: finishedAt
    });
    return { status, attempts: attemptsCount, lastError };
  }
}

async function afterApprovalExpress(uid, user, siteUrlOverride = "") {
  const result = { status: "UNKNOWN" };
  const id = emailDeliveryId("approval", uid);
  const to = String(user.email || "").trim();
  const now = Timestamp.now();
  await Promise.allSettled([
    createNotificationOnce(`approved_${uid}`, {
      uid, type: "ACCOUNT_APPROVED", title: "Your account is approved",
      message: "Your full member dashboard is now available.", read: false, createdAt: Timestamp.now()
    }),
    resolveOpenReviewRequestExpress(uid),
    (async () => {
      try {
        await adminDb.doc(`${EMAIL_COLLECTION}/${id}`).create({
          kind: "APPROVAL", uid, to, recipientName: String(user.fullName || "").slice(0, 80),
          status: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to) ? "QUEUED" : "FAILED_PERMANENT",
          attempts: 0, createdAt: now, updatedAt: now
        }).catch(() => {});
        const outcome = await deliverEmailExpress(id, { siteUrlOverride });
        result.status = outcome.status;
        if (outcome.skipped) result.skipped = outcome.skipped;
      } catch {
        result.status = "ERROR";
      }
    })()
  ]);
  return result;
}

app.get("/api/account/status", requireAccount, async (req, res) => {
  try {
    const [stateSnap, requestsSnap, notifSnap, appealsSnap] = await Promise.all([
      adminDb.doc(`${REVIEW_STATE}/${req.account.uid}`).get(),
      adminDb.collection(REVIEW_COLLECTION).where("uid", "==", req.account.uid).limit(20).get(),
      adminDb.collection("notifications").where("uid", "==", req.account.uid).orderBy("createdAt", "desc").limit(20).get(),
      adminDb.collection("appeals").where("uid", "==", req.account.uid).limit(10).get()
    ]);
    const state = stateSnap.exists ? stateSnap.data() : {};
    const eligibility = evaluateReviewEligibility({
      status: req.account.profile.status,
      state: { openRequestId: state.openRequestId, lastRequestAtMs: state.lastRequestAtMs, total: state.total }
    });
    const requests = requestsSnap.docs
      .map(d => memberReviewView(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 5);
    const appeals = appealsSnap.docs
      .map(d => ({
        id: d.id,
        status: d.data().status || "PENDING",
        reason: d.data().reason || "",
        createdAt: toMs(d.data().createdAt),
        reviewedAt: toMs(d.data().reviewedAt)
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 5);
    res.json({
      ok: true,
      account: {
        status: req.account.profile.status,
        fullName: req.account.profile.fullName || "",
        email: req.account.email,
        mobile: req.account.profile.mobile || "",
        cityName: req.account.profile.cityName || "",
        district: req.account.profile.district || "",
        province: req.account.profile.province || "",
        country: req.account.profile.country || "",
        provider: req.account.profile.provider || "",
        role: req.account.profile.role || "",
        profilePhotoPath: req.account.profile.profilePhotoPath || "",
        rejectionReason: req.account.profile.rejectionReason || "",
        blockReason: req.account.profile.blockReason || "",
        warningCount: Number(req.account.profile.warningCount || 0),
        accountRestrictedUntil: toMs(req.account.profile.accountRestrictedUntil),
        detectedLocation: req.account.profile.detectedLocation || null,
        vpnDetected: req.account.profile.vpnDetected === true,
        infoRequested: req.account.profile.infoRequested === true,
        infoRequestedReason: req.account.profile.infoRequestedReason || "",
        emailVerified: req.account.emailVerified,
        submittedAt: toMs(req.account.profile.createdAt)
      },
      notifications: notifSnap.docs.map(d => ({
        id: d.id, title: d.data().title || "Update", message: d.data().message || "",
        type: d.data().type || "", read: d.data().read === true, createdAt: toMs(d.data().createdAt)
      })),
      appeals,
      review: {
        canRequest: eligibility.allowed,
        reason: eligibility.allowed ? "" : eligibility.message,
        code: eligibility.code,
        nextAllowedAt: eligibility.nextAllowedAt || 0,
        maxMessageLength: REVIEW_LIMITS.maxMessageLength,
        requests
      }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load your account status." });
  }
});

app.post("/api/account/review-requests", requireAccount, async (req, res) => {
  try {
    const rawMsg = req.body?.message;
    const message = rawMsg === undefined || rawMsg === null || rawMsg === "" ? "" : cleanText(rawMsg, 0, REVIEW_LIMITS.maxMessageLength);
    if (message === null) return res.status(400).json({ error: `Please keep your message under ${REVIEW_LIMITS.maxMessageLength} characters.` });
    if (message && suspiciousContent(message)) return res.status(400).json({ error: "Please keep your message polite and without links." });
    const id = randomUUID();
    const result = await adminDb.runTransaction(async tx => {
      const stateRef = adminDb.doc(`${REVIEW_STATE}/${req.account.uid}`);
      const userRef = adminDb.doc(`users/${req.account.uid}`);
      const [stateSnap, userSnap] = await Promise.all([tx.get(stateRef), tx.get(userRef)]);
      const state = stateSnap.exists ? stateSnap.data() : {};
      const nowMs = Date.now();
      const eligibility = evaluateReviewEligibility({
        status: userSnap.exists ? userSnap.data().status : "",
        state: { openRequestId: state.openRequestId, lastRequestAtMs: state.lastRequestAtMs, total: state.total },
        now: nowMs
      });
      if (!eligibility.allowed) return { eligibility };
      const now = Timestamp.fromMillis(nowMs);
      tx.create(adminDb.doc(`${REVIEW_COLLECTION}/${id}`), {
        uid: req.account.uid, email: req.account.email, fullName: userSnap.data().fullName || "",
        emailVerified: req.account.emailVerified, message: message || "", status: "OPEN",
        replies: [], createdAt: now, updatedAt: now
      });
      tx.set(stateRef, {
        openRequestId: id, lastRequestAtMs: nowMs, total: Number(state.total || 0) + 1, updatedAt: now
      }, { merge: true });
      return { created: true };
    });
    if (!result.created) {
      const { eligibility } = result;
      if (eligibility.retryAfterSeconds) res.setHeader("Retry-After", String(eligibility.retryAfterSeconds));
      return res.status(eligibility.httpStatus).json({ error: eligibility.message, code: eligibility.code, nextAllowedAt: eligibility.nextAllowedAt || 0 });
    }
    res.status(201).json({ ok: true, id, status: "OPEN" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not send your review request." });
  }
});

app.post("/api/account/review-requests/:id/followup", requireAccount, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Review request not found." });
    const message = cleanText(req.body?.message, 5, REVIEW_LIMITS.maxMessageLength);
    if (!message) return res.status(400).json({ error: `Write a clear message between 5 and ${REVIEW_LIMITS.maxMessageLength} characters.` });
    if (suspiciousContent(message) || contactViolation(message)) {
      return res.status(400).json({ error: "Please keep your follow-up polite without links or contact details." });
    }
    const ref = adminDb.doc(`${REVIEW_COLLECTION}/${req.params.id}`);
    const outcome = await adminDb.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().uid !== req.account.uid) return { statusCode: 404 };
      const reqDoc = snap.data();
      if (!REVIEW_OPEN_STATUSES.includes(reqDoc.status)) {
        return { statusCode: 409, error: "This review request has already been resolved." };
      }
      const replies = Array.isArray(reqDoc.replies) ? reqDoc.replies : [];
      if (replies.filter(r => r?.from === "MEMBER").length >= 3) {
        return { statusCode: 429, error: "You have already added the maximum follow-ups for this request." };
      }
      const now = Timestamp.now();
      tx.update(ref, { updatedAt: now, replies: [...replies, { from: "MEMBER", message, status: reqDoc.status, at: now }] });
      return { statusCode: 200 };
    });
    if (outcome.statusCode !== 200) return res.status(outcome.statusCode).json({ error: outcome.error || "Review request not found." });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not send follow-up message." });
  }
});

app.post("/api/account/profile", requireAccount, async (req, res) => {
  try {
    const fullName = cleanText(req.body?.fullName, 3, 80);
    const publicAlias = req.body?.publicAlias !== undefined ? cleanText(req.body.publicAlias, 0, 50) : "";
    if (!fullName) return res.status(400).json({ error: "Full name must be 3-80 characters." });
    if (publicAlias === null) return res.status(400).json({ error: "Display alias must be 50 characters or fewer." });
    const updates = { fullName, updatedAt: FieldValue.serverTimestamp() };
    if (req.body?.publicAlias !== undefined) updates.publicAlias = publicAlias;
    const expectedPhotoPath = `profile-photos/${req.account.uid}/avatar.jpg`;
    const photoPath = req.body?.photoPath === expectedPhotoPath ? expectedPhotoPath : undefined;
    if (photoPath) updates.profilePhotoPath = photoPath;
    let updatedCityName = "";
    const rawCityName = cleanText(req.body?.cityName, 0, 80);
    const rawDistrict = cleanText(req.body?.district, 0, 80);
    const rawProvince = cleanText(req.body?.province, 0, 80);
    const rawCountry = cleanText(req.body?.country, 0, 60) || COUNTRY;
    if (rawDistrict === null) return res.status(400).json({ error: "District must be 80 characters or fewer." });
    if (rawCityName || rawProvince || req.body?.cityId) {
      const settingsSnap = await adminDb.doc("website_settings/public").get().catch(() => null);
      const publicSettings = settingsSnap?.exists ? settingsSnap.data() : null;
      const allPakistan = isAllPakistanEnabled(publicSettings);
      const selectedCityId = req.body?.cityId ? cleanText(req.body.cityId, 2, 120) : "";
      if (req.body?.cityId && (!selectedCityId || !postIdPattern.test(selectedCityId))) {
        return res.status(400).json({ error: "Selected city is not valid." });
      }
      const targetId = selectedCityId || (rawCityName && rawProvince ? cityId(rawCountry, rawProvince, rawCityName) : "");
      const citySnap = targetId ? await adminDb.doc(`cities/${targetId}`).get() : null;
      const cityDoc = citySnap?.exists ? citySnap.data() : null;
      if (cityDoc && cityDoc.enabled === false) {
        return res.status(400).json({ error: "Selected city is currently disabled by Admin." });
      }
      if (cityDoc && cityDoc.enabled === true && !rawCityName) {
        updates.cityId = targetId;
        updates.cityName = cityDoc.name;
        updates.province = cityDoc.province;
        updates.country = cityDoc.country || COUNTRY;
        if (req.body?.district !== undefined) updates.district = rawDistrict;
        updatedCityName = cityDoc.name || "";
      } else {
        const cleanCity = cleanText(rawCityName || cityDoc?.name || "", 2, 80);
        const cleanProv = cleanText(rawProvince || cityDoc?.province || "", 2, 80);
        if (!cleanCity || !cleanProv) {
          return res.status(400).json({ error: "Enter both your city and province (2-80 characters)." });
        }
        const locCheck = [cleanCity, rawDistrict, cleanProv].join(" ");
        if (contactViolation(locCheck) || suspiciousContent(locCheck)) {
          return res.status(400).json({ error: "Enter a valid city, district and province without links or contact details." });
        }
        const finalId = cityId(rawCountry, cleanProv, cleanCity);
        let finalDoc = cityDoc;
        if (finalId !== targetId) {
          const finalSnap = await adminDb.doc(`cities/${finalId}`).get();
          finalDoc = finalSnap.exists ? finalSnap.data() : null;
        }
        if (finalDoc && finalDoc.enabled === false) {
          return res.status(400).json({ error: "Selected city is currently disabled by Admin." });
        }
        if ((!finalDoc || finalDoc.enabled !== true) && !(allPakistan && rawCountry === COUNTRY)) {
          return res.status(400).json({ error: "Selected city is not currently available." });
        }
        updates.cityId = finalId;
        updates.cityName = cleanCity;
        updates.province = cleanProv;
        updates.country = rawCountry;
        if (req.body?.district !== undefined) updates.district = rawDistrict;
        updatedCityName = cleanCity;
      }
    } else if (req.body?.district !== undefined) {
      if (rawDistrict && (contactViolation(rawDistrict) || suspiciousContent(rawDistrict))) {
        return res.status(400).json({ error: "Enter a valid district without links or contact details." });
      }
      updates.district = rawDistrict;
    }
    await adminDb.doc(`users/${req.account.uid}`).update(updates);
    const cardCity = updatedCityName || req.account.profile?.detectedLocation?.city || req.account.profile?.cityName || "";
    await adminDb.doc(`profile_cards/${req.account.uid}`).set({
      uid: req.account.uid,
      displayName: fullName,
      ...(cardCity ? { cityName: cardCity } : {}),
      ...(photoPath ? { photoPath } : {}),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({
      ok: true,
      fullName,
      ...(updates.cityId ? { cityId: updates.cityId, cityName: updates.cityName, province: updates.province, country: updates.country } : {}),
      ...(updates.district !== undefined ? { district: updates.district } : {}),
      ...(photoPath ? { photoPath } : {})
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not update your profile." });
  }
});

app.post("/api/account/register", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const email = String(req.authUser.email || "").trim().toLowerCase();
    const isQuickCommerce = req.body?.signupMode === "quick_commerce";
    const signupPortal = ["shop", "bazaar", "earn"].includes(String(req.body?.signupPortal || "").toLowerCase())
      ? String(req.body.signupPortal).toLowerCase()
      : "bazaar";
    const fullName = cleanText(req.body?.fullName, isQuickCommerce ? 2 : 3, 80);
    const mobile = normalizeServerPkMobile(req.body?.mobile);
    const rawCityId = cleanText(req.body?.cityId, 0, 120) || "";
    const rawCityName = cleanText(req.body?.cityName, 0, 80) || "";
    const rawDistrict = cleanText(req.body?.district, 0, 80);
    const rawProvince = cleanText(req.body?.province, 0, 80) || "";
    const rawCountry = cleanText(req.body?.country, 0, 60) || COUNTRY;
    const provider = req.body?.provider === "google" ? "google" : "password";
    const expectedPhotoPath = `profile-photos/${uid}/avatar.jpg`;
    const photoPath = req.body?.photoPath === expectedPhotoPath ? expectedPhotoPath : "";

    if (!fullName) return res.status(400).json({ error: isQuickCommerce ? "Full name must be 2-80 characters." : "Full name must be 3-80 characters." });
    if (!email) return res.status(400).json({ error: "A valid email address is required." });
    if (!mobile) return res.status(400).json({ error: "Enter a valid Pakistani mobile number, e.g. 0300 1234567." });
    if (rawDistrict === null) return res.status(400).json({ error: "District must be 80 characters or fewer." });
    if (rawCityId && !postIdPattern.test(rawCityId)) return res.status(400).json({ error: "Selected city is not valid." });
    if (!isQuickCommerce && !photoPath) return res.status(400).json({ error: "A valid profile photo is required." });

    let publicSettings = null;
    const settingsRef = adminDb.doc("website_settings/public");
    const settingsSnap = await settingsRef.get();
    if (settingsSnap.exists) {
      publicSettings = settingsSnap.data();
    } else if (!adminConfigured) {
      const sRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/(default)/documents/website_settings/public`
      ).catch(() => null);
      if (sRes?.ok) {
        const sDoc = await sRes.json().catch(() => null);
        if (sDoc?.fields) publicSettings = decodeRestFields(sDoc.fields);
      }
    }

    if (publicSettings) {
      if (publicSettings.registrationOpen === false) {
        return res.status(403).json({ error: "New registrations are temporarily closed by the Admin." });
      }
      if (publicSettings.countries && publicSettings.countries[rawCountry] === false) {
        return res.status(403).json({ error: `Registration is not currently open in ${rawCountry}.` });
      }
    } else if (adminConfigured) {
      await settingsRef.set({
        siteName: "Wapas Mila",
        registrationOpen: true,
        allPakistanEnabled: true,
        countries: { [COUNTRY]: true },
        announcement: "",
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true }).catch(() => {});
    }

    const fetchCityDoc = async id => {
      if (!id) return null;
      const snap = await adminDb.doc(`cities/${id}`).get();
      if (snap.exists) return snap.data();
      if (!adminConfigured) {
        const cityRes = await fetch(
          `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/(default)/documents/cities/${encodeURIComponent(id)}`
        ).catch(() => null);
        if (cityRes?.ok) {
          const cityDoc = await cityRes.json().catch(() => null);
          if (cityDoc?.fields) return decodeRestFields(cityDoc.fields);
        }
      }
      return null;
    };

    const allPakistan = isAllPakistanEnabled(publicSettings);
    const lookupId = rawCityId || (rawCityName && rawProvince ? cityId(rawCountry, rawProvince, rawCityName) : "");
    const existingCity = await fetchCityDoc(lookupId);

    let finalCityId = "";
    let finalCityName = "";
    let finalProvince = "";
    let finalCountry = rawCountry;

    if (isQuickCommerce && !rawCityId && !rawCityName) {
      finalCountry = COUNTRY;
      finalProvince = "";
      finalCityName = "";
      finalCityId = "";
    } else if (existingCity && existingCity.enabled === false) {
      return res.status(400).json({ error: "The selected city or university is currently disabled by Admin." });
    } else if (existingCity && existingCity.enabled === true) {
      finalCityId = lookupId;
      finalCityName = String(existingCity.name || rawCityName).trim();
      finalProvince = String(existingCity.province || rawProvince).trim();
      finalCountry = String(existingCity.country || rawCountry).trim() || COUNTRY;
    } else if (allPakistan && rawCountry === COUNTRY) {
      const cleanCity = cleanText(rawCityName, 2, 80);
      const cleanProv = cleanText(rawProvince, 2, 80);
      if (!cleanCity || !cleanProv) {
        return res.status(400).json({ error: "Please enter your city and select your province." });
      }
      const locCheck = [cleanCity, rawDistrict, cleanProv].join(" ");
      if (contactViolation(locCheck) || suspiciousContent(locCheck)) {
        return res.status(400).json({ error: "Please enter a valid city, district and province without links or contact details." });
      }
      finalCityId = cityId(COUNTRY, cleanProv, cleanCity);
      const checkByComputed = finalCityId === lookupId ? existingCity : await fetchCityDoc(finalCityId);
      if (checkByComputed && checkByComputed.enabled === false) {
        return res.status(400).json({ error: "The selected city is currently disabled by Admin." });
      }
      finalCityName = cleanCity;
      finalProvince = cleanProv;
      finalCountry = COUNTRY;
    } else {
      return res.status(400).json({ error: "The selected city or university is not currently available." });
    }

    if (rawDistrict && (contactViolation(rawDistrict) || suspiciousContent(rawDistrict))) {
      return res.status(400).json({ error: "Please enter a valid district without links or contact details." });
    }

    if (adminConfigured) {
      const dupUsers = await adminDb.collection("users").where("mobile", "==", mobile).limit(5).get().catch(() => ({ docs: [] }));
      if (dupUsers.docs.some(d => d.id !== uid)) {
        return res.status(409).json({ error: "This mobile number is already registered to another Wapas Mila account. Please use a different number." });
      }
    }

    const autoApproveUsers = Boolean(publicSettings?.autoApproveUsers === true);
    const userDoc = {
      uid,
      fullName,
      email,
      mobile,
      country: finalCountry,
      province: finalProvince,
      district: rawDistrict || "",
      cityId: finalCityId,
      cityName: finalCityName,
      role: "user",
      status: autoApproveUsers ? "APPROVED" : "PENDING",
      provider,
      profilePhotoPath: photoPath,
      ...(isQuickCommerce ? { quickCommerceAccount: true, signupPortal } : {}),
      createdAt: FieldValue.serverTimestamp(),
      ...(autoApproveUsers ? {
        statusUpdatedAt: FieldValue.serverTimestamp(),
        statusUpdatedBy: "AUTO_APPROVE",
        autoApproved: true,
        warningCount: 0
      } : {})
    };

    const txResult = await adminDb.runTransaction(async tx => {
      const userRef = adminDb.doc(`users/${uid}`);
      const phoneRef = adminDb.doc(`phones/${mobile}`);
      const cardRef = adminDb.doc(`profile_cards/${uid}`);
      const [existingUser, existingPhone] = await Promise.all([tx.get(userRef), tx.get(phoneRef)]);

      if (existingUser.exists) {
        return { alreadyExists: true, profile: existingUser.data() };
      }
      if (existingPhone.exists && existingPhone.data()?.uid !== uid) {
        return { mobileTaken: true };
      }

      tx.set(phoneRef, { uid, createdAt: FieldValue.serverTimestamp() });
      tx.set(userRef, userDoc);
      tx.set(cardRef, {
        uid,
        displayName: fullName,
        ...(autoApproveUsers && userDoc.cityName ? { cityName: userDoc.cityName } : {}),
        ...(photoPath ? { photoPath } : {}),
        createdAt: FieldValue.serverTimestamp()
      });
      return { created: true };
    });

    if (txResult.mobileTaken) {
      return res.status(409).json({ error: "This mobile number is already registered to another Wapas Mila account. Please use a different number." });
    }
    if (txResult.alreadyExists) {
      return res.json({ ok: true, alreadyExists: true, profile: txResult.profile });
    }
    if (autoApproveUsers) {
      Promise.allSettled([
        afterApprovalExpress(uid, userDoc, resolveSiteUrlExpress(req)),
        writeLog({ uid, email }, "USER_AUTO_APPROVED", "user", uid, `${fullName} <${email}>: auto-approved`)
      ]).catch(() => {});
    }
    res.status(201).json({
      ok: true,
      profile: {
        ...userDoc,
        createdAt: Date.now()
      }
    });
  } catch (e) {
    console.error("Account registration error:", e);
    res.status(500).json({ error: "Could not save your account details. Please try again." });
  }
});

const geoReverseCache = new Map();
const GEO_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

app.post("/api/location/verify", async (req, res) => {
  try {
    const rawLat = req.body?.latitude;
    const rawLng = req.body?.longitude;
    const lat = rawLat !== undefined && rawLat !== null && rawLat !== "" ? Number(rawLat) : null;
    const lng = rawLng !== undefined && rawLng !== null && rawLng !== "" ? Number(rawLng) : null;
    const hasCoords = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng)
      && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
    const accuracy = Number.isFinite(Number(req.body?.accuracy)) ? Math.round(Number(req.body.accuracy)) : null;
    const timezone = cleanText(req.body?.timezone, 0, 80) || "";
    const permissionState = cleanText(req.body?.permissionState, 0, 30) || "";
    const clientIp = String(req.headers["cf-connecting-ip"] || req.ip || "").split(",")[0].trim();

    const vpn = evaluateVpnSignals({
      cf: req.cf || null,
      headers: req.headers || {},
      ip: clientIp,
      latitude: hasCoords ? lat : null,
      longitude: hasCoords ? lng : null,
      timezone
    });

    let location = null;
    if (hasCoords) {
      const fallback = findNearestPakistanCity(lat, lng);
      const cacheKey = `${lat.toFixed(2)},${lng.toFixed(2)}`;
      const cachedGeo = geoReverseCache.get(cacheKey);
      let city = "";
      let district = "";
      let area = "";
      let province = "";
      let country = "";
      let source = "gps_nearest";
      let hasExactAddrCity = false;

      if (cachedGeo && Date.now() - cachedGeo.at < GEO_CACHE_TTL_MS) {
        ({ city, district = "", area, province, country, source, hasExactAddrCity } = cachedGeo);
      } else {
        try {
          const nomUrl = new URL("https://nominatim.openstreetmap.org/reverse");
          nomUrl.searchParams.set("format", "jsonv2");
          nomUrl.searchParams.set("lat", lat.toFixed(5));
          nomUrl.searchParams.set("lon", lng.toFixed(5));
          nomUrl.searchParams.set("zoom", "14");
          nomUrl.searchParams.set("addressdetails", "1");
          nomUrl.searchParams.set("accept-language", "en");
          const nomTimeout = fallback && fallback.distanceKm <= 25 ? 850 : 1800;
          const geoRes = await fetch(nomUrl.href, {
            headers: {
              "User-Agent": "WapasMila/1.0 (+https://wapas-mila.com)",
              Accept: "application/json",
              "Accept-Language": "en"
            },
            signal: AbortSignal.timeout(nomTimeout)
          });
          if (geoRes.ok) {
            const geoJson = await geoRes.json();
            const addr = geoJson?.address || {};
            hasExactAddrCity = Boolean(addr.city);
            city = cleanText(addr.city || addr.town || addr.municipality || addr.state_district || addr.county || "", 0, 80) || "";
            if (!/^[A-Za-z0-9\s.'-]+$/.test(city)) city = "";
            city = city.replace(/\s+(?:District|Tehsil)$/i, "").trim();
            const rawGeoDistrict = cleanText(addr.state_district || addr.county || "", 0, 80) || "";
            district = /^[A-Za-z0-9\s.'-]+$/.test(rawGeoDistrict)
              ? rawGeoDistrict.replace(/\s+(?:District|Tehsil|Division)$/i, "").trim()
              : "";
            area = cleanText(addr.suburb || addr.neighbourhood || addr.quarter || addr.road || "", 0, 100) || "";
            province = cleanText(addr.state || addr.region || "", 0, 80) || "";
            country = cleanText(addr.country || "", 0, 80) || "";
            if (city || country) source = "gps_geocoded";
          }
        } catch { /* fallback to local PK matcher */ }

        if (city || fallback) {
          if (geoReverseCache.size > 1000) geoReverseCache.clear();
          geoReverseCache.set(cacheKey, { at: Date.now(), city, district, area, province, country, source, hasExactAddrCity });
        }
      }

      if (fallback) {
        if (!city || (fallback.distanceKm <= 25 && (!hasExactAddrCity || city.toLowerCase().includes(fallback.city.toLowerCase())))) {
          city = fallback.city;
        }
        province = province || fallback.province;
        country = country || fallback.country;
      }
      location = {
        city: city || (vpn.cfCountry === "PK" ? "Pakistan" : ""),
        district: typeof district === "string" ? district : "",
        area,
        province,
        country: country || (vpn.cfCountry === "PK" ? "Pakistan" : ""),
        accuracy,
        detectedAt: Date.now(),
        source
      };
    }

    const token = bearer(req);
    if (token && adminConfigured) {
      void adminAuth.verifyIdToken(token, false).then(async decoded => {
        if (!decoded?.uid) return;
        const userUpdate = { vpnDetected: vpn.vpnDetected, updatedAt: FieldValue.serverTimestamp() };
        if (location) userUpdate.detectedLocation = location;
        await adminDb.doc(`users/${decoded.uid}`).update(userUpdate).catch(() => {});
        if (location?.city) {
          await adminDb.doc(`profile_cards/${decoded.uid}`).set({
            uid: decoded.uid,
            cityName: location.city,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true }).catch(() => {});
        }
      }).catch(() => {});
    }

    res.json({
      ok: true,
      vpnDetected: vpn.vpnDetected,
      vpnReason: vpn.vpnReason,
      reasons: vpn.reasons,
      cfCountry: vpn.cfCountry,
      location,
      permissionRequired: permissionState === "denied" || (!hasCoords && permissionState !== "granted")
    });
  } catch (e) {
    console.error("Location verify error:", e);
    res.status(500).json({ error: "Could not verify your live location." });
  }
});

app.get("/api/admin/review-requests", requireAdmin, async (req, res) => {
  try {
    const wanted = req.query.status;
    let q = adminDb.collection(REVIEW_COLLECTION);
    if (["OPEN", "IN_REVIEW", "RESOLVED"].includes(wanted)) q = q.where("status", "==", wanted);
    const snap = await q.limit(200).get();
    const requests = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
      .map(r => ({
        ...memberReviewView(r.id, r),
        uid: r.uid, fullName: r.fullName || "", email: r.email || "",
        emailVerified: r.emailVerified === true
      }));
    res.json({ ok: true, requests });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load review requests." }); }
});

app.post("/api/admin/review-requests/:id/reply", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Review request not found." });
    const status = REVIEW_ADMIN_STATUSES.includes(req.body?.status) ? req.body.status : null;
    const reply = req.body?.message === undefined || req.body?.message === "" ? "" : cleanText(req.body.message, 0, 1000);
    if (reply === null) return res.status(400).json({ error: "Reply must be 1000 characters or fewer." });
    if (!status) return res.status(400).json({ error: "Choose a review status: IN_REVIEW or RESOLVED." });
    if (!reply && status !== "RESOLVED") return res.status(400).json({ error: "Write a short reply for the member." });
    const ref = adminDb.doc(`${REVIEW_COLLECTION}/${req.params.id}`);
    const outcome = await adminDb.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { statusCode: 404 };
      const request = snap.data();
      const stateRef = adminDb.doc(`${REVIEW_STATE}/${request.uid}`);
      const stateSnap = await tx.get(stateRef);
      const now = Timestamp.now();
      const replies = Array.isArray(request.replies) ? request.replies : [];
      const entry = { message: reply || "Your review request has been marked as resolved.", status, at: now };
      tx.update(ref, { status, updatedAt: now, repliedBy: req.admin.uid, replies: [...replies, entry] });
      if (status === "RESOLVED" && stateSnap.exists && stateSnap.data().openRequestId === req.params.id) {
        tx.set(stateRef, { openRequestId: "", updatedAt: now }, { merge: true });
      }
      return { request, count: replies.length + 1, now };
    });
    if (outcome.statusCode === 404) return res.status(404).json({ error: "Review request not found." });
    await writeLog(req.admin, "REVIEW_REQUEST_REPLY", "review_request", req.params.id, `status ${status}`);
    await createNotificationOnce(`review_${req.params.id}_${outcome.count}`, {
      uid: outcome.request.uid, type: "REVIEW_REPLY",
      title: "The Admin team replied to your review request",
      message: status === "RESOLVED" ? "Your review request was marked resolved." : "Your review request is being looked at.",
      read: false, createdAt: outcome.now
    }).catch(() => {});
    res.json({ ok: true, status });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not save the reply." }); }
});

app.get("/api/admin/email-deliveries", requireAdmin, async (req, res) => {
  try {
    const snap = await adminDb.collection(EMAIL_COLLECTION).limit(200).get();
    const deliveries = snap.docs.map(d => {
      const x = d.data();
      return {
        id: d.id, kind: x.kind, uid: x.uid, to: x.to, recipientName: x.recipientName || "",
        status: x.status, attempts: Number(x.attempts || 0), lastError: x.lastError || "",
        createdAt: toMs(x.createdAt), sentAt: toMs(x.sentAt), handledAt: toMs(x.handledAt),
        handledBy: x.handledBy || "", lastAttemptAt: toMs(x.lastAttemptAt), nextRetryAt: toMs(x.nextRetryAt)
      };
    }).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, deliveries, emailConfig: getEmailConfigStatusExpress(req) });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load e-mail deliveries." }); }
});

app.post("/api/admin/email-deliveries/retry-all", requireAdmin, async (req, res) => {
  try {
    const emailConfig = getEmailConfigStatusExpress(req);
    if (!emailConfig.configured) {
      return res.status(400).json({
        error: `Automated email sending is not configured yet (missing: ${emailConfig.missing.join(", ")}).`,
        emailConfig
      });
    }
    const snap = await adminDb.collection(EMAIL_COLLECTION).limit(200).get();
    const pendingIds = snap.docs
      .filter(d => ["NOT_CONFIGURED", "FAILED", "QUEUED"].includes(String(d.data()?.status || "")))
      .slice(0, 25)
      .map(d => d.id);
    const siteUrlOverride = resolveSiteUrlExpress(req);
    let attempted = 0;
    let sent = 0;
    let failed = 0;
    for (const id of pendingIds) {
      const outcome = await deliverEmailExpress(id, { force: true, siteUrlOverride });
      if (!outcome.skipped) {
        attempted++;
        if (outcome.status === "SENT") sent++;
        else failed++;
      }
    }
    await writeLog(req.admin, "EMAIL_RETRY_ALL", "email_delivery", "batch", `attempted ${attempted}, sent ${sent}, failed ${failed}`);
    res.json({ ok: true, attempted, sent, failed, emailConfig });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not retry pending e-mails." }); }
});

app.post("/api/admin/email-deliveries/:id/retry", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Delivery not found." });
    const emailConfig = getEmailConfigStatusExpress(req);
    const outcome = await deliverEmailExpress(req.params.id, { force: true, siteUrlOverride: resolveSiteUrlExpress(req) });
    if (outcome.skipped === "MISSING") return res.status(404).json({ error: "Delivery not found." });
    await writeLog(req.admin, "EMAIL_RETRY", "email_delivery", req.params.id, `result ${outcome.status}${outcome.lastError ? ` (${outcome.lastError})` : ""}`);
    res.json({ ok: true, ...outcome, emailConfig });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not retry this e-mail." }); }
});

app.post("/api/admin/email-deliveries/test", requireAdmin, async (req, res) => {
  try {
    const emailConfig = getEmailConfigStatusExpress(req);
    if (!emailConfig.configured) {
      return res.status(400).json({
        error: `Automated email sending is not configured yet (missing: ${emailConfig.missing.join(", ")}).`,
        emailConfig
      });
    }
    const targetEmail = String(req.admin.email || OWNER_EMAIL || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(targetEmail)) {
      return res.status(400).json({ error: "No valid admin email address is available for the test." });
    }
    const siteUrl = resolveSiteUrlExpress(req);
    try {
      await sendEmailExpress({
        idempotencyKey: `admin_test_${req.admin.uid}_${Date.now()}`,
        to: targetEmail,
        subject: "Wapas Mila Automated Email Test",
        text: `Assalam-o-Alaikum,\n\nYour Wapas Mila email configuration is active and working.\nSender: ${EMAIL_FROM}\nSite: ${siteUrl}`,
        html: `<p>Assalam-o-Alaikum,</p><p>Your <strong>Wapas Mila</strong> automated email configuration is active and working.</p><p>Sender: <code>${escapeHtmlText(EMAIL_FROM)}</code><br>Site: ${escapeHtmlText(siteUrl)}</p>`
      });
      await writeLog(req.admin, "EMAIL_TEST_SENT", "email_delivery", targetEmail, "ok");
      res.json({ ok: true, to: targetEmail, emailConfig });
    } catch (mailError) {
      const code = String(mailError?.code || mailError?.message || "ERROR");
      const message = code === "HTTP_401"
        ? "Email provider rejected your API key (HTTP 401). Check EMAIL_API_KEY / RESEND_API_KEY."
        : code === "HTTP_403"
          ? "Email provider rejected the sender domain or key (HTTP 403). Verify wapasmila.store in Resend."
          : `Test email failed (${code}).`;
      await writeLog(req.admin, "EMAIL_TEST_FAILED", "email_delivery", targetEmail, code);
      res.status(400).json({ error: message, code, emailConfig });
    }
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not send the test e-mail." }); }
});

app.post("/api/admin/email-deliveries/:id/mark-handled", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Delivery not found." });
    const ref = adminDb.doc(`${EMAIL_COLLECTION}/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Delivery not found." });
    const current = snap.data();
    if (current.status === "SENT") {
      return res.json({ ok: true, status: "SENT", alreadySent: true });
    }
    const now = Timestamp.now();
    await ref.update({
      status: "HANDLED_MANUALLY",
      handledAt: now,
      handledBy: req.admin.uid,
      lastError: FieldValue.delete(),
      leaseUntil: FieldValue.delete(),
      nextRetryAt: FieldValue.delete(),
      updatedAt: now
    });
    if (current.uid && req.body?.notifyInApp !== false) {
      await createNotificationOnce(`approved_${current.uid}`, {
        uid: current.uid,
        type: "ACCOUNT_APPROVED",
        title: "Your account is approved",
        message: "Your full member dashboard is now available.",
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await writeLog(req.admin, "EMAIL_HANDLED_MANUALLY", "email_delivery", req.params.id, `marked handled for ${current.to || current.uid}`);
    res.json({ ok: true, status: "HANDLED_MANUALLY", handledAt: now.toMillis() });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not mark delivery as handled." }); }
});

app.get("/api/admin/warnings", requireAdmin, async (req, res) => {
  try {
    const uid = req.query.uid;
    let q = adminDb.collection("warnings");
    if (uid && postIdPattern.test(uid)) q = q.where("uid", "==", uid);
    const snap = await q.limit(200).get();
    const names = new Map();
    const warnings = [];
    for (const docSnap of snap.docs.sort((a, b) => toMs(b.data().createdAt) - toMs(a.data().createdAt))) {
      const data = docSnap.data();
      if (!names.has(data.uid)) {
        const uSnap = await adminDb.doc(`users/${data.uid}`).get();
        const u = uSnap.exists ? uSnap.data() : {};
        names.set(data.uid, { fullName: u.fullName || "", warningCount: Number(u.warningCount || 0), restrictedUntil: toMs(u.accountRestrictedUntil) });
      }
      warnings.push({ id: docSnap.id, uid: data.uid, chatId: data.chatId || "", type: data.type || "", text: data.text || "", createdAt: toMs(data.createdAt), ...names.get(data.uid) });
    }
    res.json({ ok: true, warnings });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load warning history." }); }
});

async function displayNameForExpress(uid) {
  if (!uid) return "";
  const snap = await adminDb.doc(`profile_cards/${uid}`).get();
  return snap.exists ? snap.data().displayName || "" : "";
}

async function verifiedReturnsForExpress(uid) {
  const [asOwner, asFinder] = await Promise.all([
    adminDb.collection("returns").where("ownerId", "==", uid).where("status", "==", "VERIFIED").limit(100).get(),
    adminDb.collection("returns").where("finderId", "==", uid).where("status", "==", "VERIFIED").limit(100).get()
  ]);
  const seen = new Set();
  return [...asOwner.docs, ...asFinder.docs].filter(d => !seen.has(d.id) && seen.add(d.id));
}

app.get("/api/me/returned-items", requireApproved, async (req, res) => {
  try {
    const records = await verifiedReturnsForExpress(req.member.uid);
    const items = [];
    for (const d of records) {
      const record = d.data();
      const post = record.itemSnapshot ? null : (await adminDb.doc(`lost_found_posts/${d.id}`).get()).data();
      const counterpartId = record.ownerId === req.member.uid ? record.finderId : record.ownerId;
      items.push(buildMemberReturnedItem({
        postId: d.id, record, post, viewerUid: req.member.uid,
        counterpartName: await displayNameForExpress(counterpartId), toMillis: toMs
      }));
    }
    items.sort((a, b) => b.returnedAt - a.returnedAt);
    res.json({ ok: true, items });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load your returned items." }); }
});

async function servePostPhotoFromStorage(res, post, postId, indexStr, cacheControl) {
  if (!/^\d$/.test(indexStr)) return res.status(404).json({ error: "Photo not found." });
  const index = Number(indexStr);
  if (index >= Math.min(5, Number(post.photoCount) || 0)) return res.status(404).json({ error: "Photo not found." });
  const inlineSnap = await adminDb.doc(`${POST_PHOTO_COLLECTION}/${postId}_${index}`).get().catch(() => null);
  if (inlineSnap?.exists && inlineSnap.data()?.dataBase64) {
    const data = inlineSnap.data();
    const contentType = String(data.contentType || "").toLowerCase();
    const buf = Buffer.from(String(data.dataBase64).replace(/\s+/g, ""), "base64");
    if (["image/jpeg", "image/png", "image/webp"].includes(contentType) && isValidPostPhotoBytes(buf, contentType)) {
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", cacheControl);
      res.setHeader("Content-Disposition", "inline");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(buf);
      return;
    }
  }
  let files = [];
  try {
    [files] = await adminStorage.bucket().getFiles({ prefix: `lost-found/${post.ownerId}/${postId}/` });
  } catch {
    return res.status(404).json({ error: "Photo not found." });
  }
  const file = files.find(item => /^(0|1|2|3|4)\.(jpg|png|webp)$/i.test(path.basename(item.name)) && Number.parseInt(path.basename(item.name), 10) === index);
  if (!file) return res.status(404).json({ error: "Photo not found." });
  const [metadata] = await file.getMetadata();
  if (!["image/jpeg", "image/png", "image/webp"].includes(metadata.contentType) || Number(metadata.size) > 5 * 1024 * 1024) {
    return res.status(415).json({ error: "This photo cannot be displayed." });
  }
  if (!await hasValidImageSignature(file, metadata.contentType)) {
    return res.status(415).json({ error: "This photo cannot be displayed." });
  }
  res.setHeader("Content-Type", metadata.contentType);
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("X-Content-Type-Options", "nosniff");
  await new Promise((resolve, reject) => {
    const stream = file.createReadStream();
    stream.on("error", reject);
    res.on("finish", resolve);
    stream.pipe(res);
  });
}

app.get("/api/me/returned-items/:id/photos/:index", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Photo not found." });
    const recSnap = await adminDb.doc(`returns/${req.params.id}`).get();
    if (!recSnap.exists || recSnap.data().status !== "VERIFIED" || ![recSnap.data().ownerId, recSnap.data().finderId].includes(req.member.uid)) {
      return res.status(404).json({ error: "Photo not found." });
    }
    const postSnap = await adminDb.doc(`lost_found_posts/${req.params.id}`).get();
    if (!postSnap.exists) return res.status(404).json({ error: "Photo not found." });
    await servePostPhotoFromStorage(res, postSnap.data(), req.params.id, req.params.index, "private, no-store");
  } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: "Could not load this photo." }); }
});

app.get("/api/admin/returned-items", requireAdmin, async (_req, res) => {
  try {
    const [snap, awaitingSnap, disputedSnap] = await Promise.all([
      adminDb.collection("returns").where("status", "==", "VERIFIED").limit(300).get(),
      adminDb.collection("returns").where("status", "==", "AWAITING_ADMIN").limit(150).get().catch(() => ({ docs: [] })),
      adminDb.collection("returns").where("status", "==", "DISPUTED").limit(100).get().catch(() => ({ docs: [] }))
    ]);
    const items = [];
    for (const d of snap.docs) {
      const record = d.data();
      const [postSnap, ownerSnap, finderSnap] = await Promise.all([
        adminDb.doc(`lost_found_posts/${d.id}`).get(),
        adminDb.doc(`users/${record.ownerId}`).get(),
        adminDb.doc(`users/${record.finderId}`).get()
      ]);
      const post = postSnap.exists ? postSnap.data() : null;
      const owner = ownerSnap.exists ? ownerSnap.data() : {};
      const finder = finderSnap.exists ? finderSnap.data() : {};
      const snapshot = record.itemSnapshot || (post ? itemSnapshotFrom(post) : {});
      items.push({
        id: d.id, badge: "Returned", postStatus: post?.status || "MISSING",
        title: snapshot.title || "", description: snapshot.description || "", category: snapshot.category || "",
        postType: snapshot.postType || "", cityName: snapshot.cityName || "", province: snapshot.province || "",
        eventDate: snapshot.eventDate || "", photoCount: Number(snapshot.photoCount || 0),
        ownerId: record.ownerId, ownerName: owner.fullName || "", ownerEmail: owner.email || "",
        finderId: record.finderId, finderName: finder.fullName || "", finderEmail: finder.email || "",
        chatId: record.chatId || "", verifiedBy: record.verifiedBy || "",
        returnedAt: toMs(record.verifiedAt), snapshotPreserved: Boolean(record.itemSnapshot),
        stillPublic: post ? isPubliclyVisiblePost(post, record) : false
      });
    }
    items.sort((a, b) => b.returnedAt - a.returnedAt);

    const pending = [];
    const seenPending = new Set();
    for (const d of [...awaitingSnap.docs, ...disputedSnap.docs]) {
      if (!d.id || seenPending.has(d.id)) continue;
      seenPending.add(d.id);
      const record = d.data();
      const [postSnap, ownerSnap, finderSnap] = await Promise.all([
        adminDb.doc(`lost_found_posts/${d.id}`).get(),
        adminDb.doc(`users/${record.ownerId}`).get(),
        adminDb.doc(`users/${record.finderId}`).get()
      ]);
      const post = postSnap.exists ? postSnap.data() : null;
      const owner = ownerSnap.exists ? ownerSnap.data() : {};
      const finder = finderSnap.exists ? finderSnap.data() : {};
      const snapshot = record.itemSnapshot || (post ? itemSnapshotFrom(post) : {});
      pending.push({
        id: d.id,
        status: record.status || "AWAITING_ADMIN",
        postStatus: post?.status || "MISSING",
        title: snapshot.title || "",
        description: snapshot.description || "",
        category: snapshot.category || "",
        postType: snapshot.postType || "",
        cityName: snapshot.cityName || "",
        photoCount: Number(snapshot.photoCount || 0),
        ownerId: record.ownerId || "",
        ownerName: owner.fullName || "",
        ownerEmail: owner.email || "",
        finderId: record.finderId || "",
        finderName: finder.fullName || "",
        finderEmail: finder.email || "",
        ownerConfirmed: Boolean(record.confirmations?.[record.ownerId]),
        finderConfirmed: Boolean(record.confirmations?.[record.finderId]),
        chatId: record.chatId || "",
        dispute: record.dispute || "",
        updatedAt: toMs(record.updatedAt)
      });
    }
    pending.sort((a, b) => b.updatedAt - a.updatedAt);

    res.json({ ok: true, items, pending });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load returned items." }); }
});

app.get("/api/admin/returned-items/:id/photos/:index", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Photo not found." });
    const recSnap = await adminDb.doc(`returns/${req.params.id}`).get();
    const postSnap = recSnap.exists ? await adminDb.doc(`lost_found_posts/${req.params.id}`).get() : null;
    if (!recSnap.exists || recSnap.data().status !== "VERIFIED" || !postSnap?.exists) return res.status(404).json({ error: "Photo not found." });
    await servePostPhotoFromStorage(res, postSnap.data(), req.params.id, req.params.index, "private, no-store");
  } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: "Could not load this photo." }); }
});

app.get("/api/admin/posts/:id/photos/:index", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Photo not found." });
    const postSnap = await adminDb.doc(`lost_found_posts/${req.params.id}`).get();
    if (!postSnap.exists) return res.status(404).json({ error: "Photo not found." });
    await servePostPhotoFromStorage(res, postSnap.data(), req.params.id, req.params.index, "private, no-store");
  } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: "Could not load this photo." }); }
});

app.post("/api/admin/returns/reconcile", requireAdmin, async (req, res) => {
  try {
    const snap = await adminDb.collection("returns").where("status", "==", "VERIFIED").limit(500).get();
    const summary = { checked: snap.size, closed: 0, alreadyReturned: 0, missingPost: 0 };
    for (const d of snap.docs) {
      const outcome = await adminDb.runTransaction(async tx => {
        const postRef = adminDb.doc(`lost_found_posts/${d.id}`);
        const returnRef = adminDb.doc(`returns/${d.id}`);
        const [postSnap, returnSnap] = await Promise.all([tx.get(postRef), tx.get(returnRef)]);
        if (!postSnap.exists) return "missing";
        const post = postSnap.data();
        const record = returnSnap.data();
        const now = Timestamp.now();
        if (!record.itemSnapshot) tx.update(returnRef, { itemSnapshot: itemSnapshotFrom(post) });
        if (!canMarkReturned(post)) return "already";
        tx.update(postRef, {
          status: "RETURNED", statusBeforeReturn: post.status,
          returnedAt: record.verifiedAt || now, returnVerifiedBy: record.verifiedBy || req.admin.uid, updatedAt: now
        });
        return "closed";
      });
      if (outcome === "closed") summary.closed++;
      else if (outcome === "already") summary.alreadyReturned++;
      else summary.missingPost++;
    }
    await writeLog(req.admin, "RETURNS_RECONCILED", "return", "all", JSON.stringify(summary));
    res.json({ ok: true, ...summary });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not reconcile returned items." }); }
});

async function buildChatSummariesExpress(uid, limitCount = 30) {
  const chats = await adminDb.collection("chats").where("participantIds", "array-contains", uid).limit(limitCount).get();
  const summaries = [];
  for (const d of chats.docs) {
    const chat = d.data();
    const otherUid = (chat.participantIds || []).find(id => id !== uid) || "";
    const [cardSnap, blockSnap] = await Promise.all([
      otherUid ? adminDb.doc(`profile_cards/${otherUid}`).get() : Promise.resolve({ exists: false }),
      otherUid ? adminDb.doc(`user_blocks/${uid}__${otherUid}`).get() : Promise.resolve({ exists: false })
    ]);
    let partnerCity = cardSnap.exists ? (cardSnap.data().cityName || "") : "";
    let partnerPhotoPath = cardSnap.exists ? (cardSnap.data().photoPath || "") : "";
    if ((!partnerCity || !partnerPhotoPath) && otherUid) {
      const otherSnap = await adminDb.doc(`users/${otherUid}`).get().catch(() => ({ exists: false }));
      const otherData = otherSnap.exists ? otherSnap.data() : null;
      if (otherData) {
        if (!partnerCity) partnerCity = otherData.detectedLocation?.city || otherData.cityName || "";
        if (!partnerPhotoPath) partnerPhotoPath = otherData.profilePhotoPath || "";
      }
      if (!partnerPhotoPath) {
        const photoSnap = await adminDb.doc(`${PROFILE_PHOTO_COLLECTION}/${otherUid}`).get().catch(() => ({ exists: false }));
        if (photoSnap.exists && photoSnap.data()?.dataBase64) {
          partnerPhotoPath = `profile-photos/${otherUid}/avatar.jpg`;
        }
      }
      if (partnerCity || partnerPhotoPath) {
        await adminDb.doc(`profile_cards/${otherUid}`).set({
          uid: otherUid,
          displayName: (cardSnap.exists && cardSnap.data().displayName) || otherData?.fullName || "Wapas Mila member",
          ...(partnerCity ? { cityName: partnerCity } : {}),
          ...(partnerPhotoPath ? { photoPath: partnerPhotoPath } : {}),
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true }).catch(() => {});
      }
    }
    summaries.push({
      chatId: d.id, postId: chat.postId || "", postTitle: chat.postTitle || "Lost & Found conversation",
      status: chat.status || "OPEN", otherUid,
      displayName: cardSnap.exists ? (cardSnap.data().displayName || "Wapas Mila member") : "Wapas Mila member",
      photoPath: partnerPhotoPath,
      cityName: partnerCity,
      unread: unreadCount(chat, uid), blockedByMe: blockSnap.exists,
      lastMessagePreview: chat.lastMessagePreview || "Conversation started",
      lastMessageAt: toMs(chat.lastMessageAt) || toMs(chat.updatedAt) || toMs(chat.createdAt)
    });
  }
  return summaries.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
}

async function recordChatReceiptsExpress(chatId, uid, { read }) {
  const ref = adminDb.doc(`chats/${chatId}`);
  await adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || !snap.data().participantIds?.includes(uid)) return;
    const chat = snap.data();
    const now = Timestamp.now();
    const update = { lastDeliveredAt: { ...(chat.lastDeliveredAt || {}), [uid]: now } };
    if (read) {
      update.lastReadAt = { ...(chat.lastReadAt || {}), [uid]: now };
      update.unread = { ...(chat.unread || {}), [uid]: 0 };
    }
    tx.update(ref, update);
  });
}

app.get("/api/me/chats", requireApproved, async (req, res) => {
  try {
    const conversations = await buildChatSummariesExpress(req.member.uid);
    for (const c of conversations.filter(item => item.unread > 0)) {
      await recordChatReceiptsExpress(c.chatId, req.member.uid, { read: false }).catch(() => {});
    }
    res.json({ ok: true, conversations });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load your conversations." }); }
});

app.post("/api/chats/:chatId/read", requireApproved, async (req, res) => {
  try {
    if (!chatIdPattern.test(req.params.chatId)) return res.status(403).json({ error: "You are not a participant in this chat." });
    const chat = await adminDb.doc(`chats/${req.params.chatId}`).get();
    if (!chat.exists || !chat.data().participantIds?.includes(req.member.uid)) {
      return res.status(403).json({ error: "You are not a participant in this chat." });
    }
    await recordChatReceiptsExpress(req.params.chatId, req.member.uid, { read: true });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not update this conversation." }); }
});

app.post("/api/chats/:chatId/block", requireApproved, async (req, res) => {
  try {
    if (!chatIdPattern.test(req.params.chatId)) return res.status(403).json({ error: "You are not a participant in this chat." });
    const chat = await adminDb.doc(`chats/${req.params.chatId}`).get();
    if (!chat.exists || !chat.data().participantIds?.includes(req.member.uid)) {
      return res.status(403).json({ error: "You are not a participant in this chat." });
    }
    const otherUid = chat.data().participantIds.find(id => id !== req.member.uid);
    if (!otherUid) return res.status(400).json({ error: "Nobody to block in this conversation." });
    const ref = adminDb.doc(`user_blocks/${req.member.uid}__${otherUid}`);
    if (req.body?.blocked === false) {
      await ref.delete();
      return res.json({ ok: true, blocked: false });
    }
    await ref.set({ blockerId: req.member.uid, blockedId: otherUid, chatId: req.params.chatId, createdAt: Timestamp.now() });
    res.json({ ok: true, blocked: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not update the block setting." }); }
});

app.get("/api/me/dashboard", requireApproved, async (req, res) => {
  try {
    const uid = req.member.uid;
    const now = Timestamp.now();
    const galleryPromise = adminDb.collection("lost_found_posts")
      .where("status", "==", "APPROVED")
      .where("expiryDate", ">", now)
      .orderBy("expiryDate", "desc")
      .orderBy("createdAt", "desc")
      .limit(12)
      .get()
      .catch(async err => {
        console.error("Dashboard gallery primary query failed:", err?.message || err);
        return adminDb.collection("lost_found_posts").where("status", "==", "APPROVED").limit(24).get();
      });
    const [postsRes, notifRes, returnsRes, chatsRes, galleryRes] = await Promise.allSettled([
      adminDb.collection("lost_found_posts").where("ownerId", "==", uid).limit(100).get(),
      adminDb.collection("notifications").where("uid", "==", uid).orderBy("createdAt", "desc").limit(10).get(),
      verifiedReturnsForExpress(uid),
      buildChatSummariesExpress(uid),
      galleryPromise
    ]);
    if (postsRes.status === "rejected") console.error("Dashboard ownPosts query failed:", postsRes.reason?.message || postsRes.reason);
    if (notifRes.status === "rejected") console.error("Dashboard notifications query failed:", notifRes.reason?.message || notifRes.reason);
    if (returnsRes.status === "rejected") console.error("Dashboard returns query failed:", returnsRes.reason?.message || returnsRes.reason);
    if (chatsRes.status === "rejected") console.error("Dashboard chats query failed:", chatsRes.reason?.message || chatsRes.reason);
    if (galleryRes.status === "rejected") console.error("Dashboard gallery fallback failed:", galleryRes.reason?.message || galleryRes.reason);
    const postsDocs = postsRes.status === "fulfilled" ? postsRes.value.docs : [];
    const notifDocs = notifRes.status === "fulfilled" ? notifRes.value.docs : [];
    const returns = returnsRes.status === "fulfilled" && Array.isArray(returnsRes.value) ? returnsRes.value : [];
    const conversations = chatsRes.status === "fulfilled" && Array.isArray(chatsRes.value) ? chatsRes.value : [];
    const galleryDocs = galleryRes.status === "fulfilled" ? galleryRes.value.docs : [];
    const ownPosts = postsDocs.map(d => ({ id: d.id, ...d.data() }));
    const activePosts = ownPosts.filter(p => p.status === "PENDING" || isPubliclyVisiblePost(p, null)).length;
    const totalLostPosts = ownPosts.filter(p => (p.postType === "LOST" || p.postType === "STOLEN") && p.status !== "REMOVED").length;
    const totalFoundPosts = ownPosts.filter(p => p.postType === "FOUND" && p.status !== "REMOVED").length;
    const pendingPosts = ownPosts.filter(p => p.status === "PENDING").length;
    const profile = req.member.profile || {};
    const activity = [
      ...notifDocs.map(d => ({ type: "NOTIFICATION", title: d.data().title || "Update", detail: d.data().message || "", at: toMs(d.data().createdAt) })),
      ...ownPosts.map(p => ({ type: "POST", title: `${p.postType === "FOUND" ? "Found" : p.postType === "STOLEN" ? "Stolen" : "Lost"} report: ${p.title || "Untitled"}`, detail: `Status ${p.status}`, at: toMs(p.updatedAt) || toMs(p.createdAt), href: p.status === "APPROVED" ? `post.html?id=${encodeURIComponent(p.id)}` : "" })),
      ...returns.map(d => ({ type: "RETURN", title: `Return verified: ${d.data().itemSnapshot?.title || "item"}`, detail: "Recorded in your return history", at: toMs(d.data().verifiedAt) }))
    ].sort((a, b) => b.at - a.at).slice(0, 10);
    const visibleGallery = galleryDocs.length ? await filterPublicPosts(galleryDocs).catch(() => []) : [];
    res.json({
      ok: true,
      profile: {
        fullName: profile.fullName || "", cityName: profile.cityName || "", district: profile.district || "", province: profile.province || "",
        country: profile.country || "Pakistan", cityId: profile.cityId || "",
        mobile: profile.mobile || "", provider: profile.provider || "",
        publicAlias: profile.publicAlias || "",
        warningCount: Number(profile.warningCount || 0),
        detectedLocation: profile.detectedLocation || null,
        status: profile.status, email: req.member.email, photoPath: profile.profilePhotoPath || "",
        memberSince: toMs(profile.createdAt), approvedAt: toMs(profile.statusUpdatedAt)
      },
      stats: {
        activePosts, totalLostPosts, totalFoundPosts, pendingRequests: pendingPosts,
        unreadMessages: conversations.reduce((s, c) => s + c.unread, 0),
        returnedItems: returns.length, stars: Number(profile.monthlyStars || 0),
        rewardsEarned: Number(profile.monthlyStars || 0), verifiedReturns: Number(profile.verifiedReturns || 0)
      },
      activity,
      conversations: conversations.slice(0, 4),
      gallery: visibleGallery
        .map(d => publicPost(d.id, d.data()))
        .sort((a, b) => toMs(b.publishedAt) - toMs(a.publishedAt))
        .map(post => ({
          id: post.id, postType: post.postType, title: post.title, cityName: post.cityName,
          category: post.category, photoCount: post.photoCount, publishedAt: post.publishedAt,
          photoUrl: post.photoCount > 0 ? `/api/public/posts/${encodeURIComponent(post.id)}/photos/0` : ""
        }))
    });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load your dashboard." }); }
});

app.get("/api/me/rewards", requireApproved, async (req, res) => {
  try {
    const [prizesSnap, historySnap] = await Promise.all([
      adminDb.collection("approved_rewards").where("uid", "==", req.member.uid).limit(100).get(),
      adminDb.collection("reward_history").where("uid", "==", req.member.uid).limit(200).get()
    ]);
    const summary = heroSummary({
      monthlyStars: req.member.profile.monthlyStars,
      verifiedReturns: req.member.profile.verifiedReturns,
      approvedPrizeCount: prizesSnap.size
    });
    res.json({
      ok: true,
      ...summary,
      reputationScore: Number(req.member.profile.reputationScore ?? 100),
      prizes: prizesSnap.docs.map(d => ({ id: d.id, month: d.data().month || "", stars: Number(d.data().stars || 0), approvedAt: toMs(d.data().approvedAt) })).sort((a, b) => b.approvedAt - a.approvedAt),
      history: historySnap.docs.map(d => ({ id: d.id, stars: Number(d.data().stars || 0), month: d.data().month || "", postId: d.data().postId || "", at: toMs(d.data().createdAt) })).sort((a, b) => b.at - a.at)
    });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load your rewards." }); }
});

app.get("/api/home/showcase", async (_req, res) => {
  if (!adminConfigured) {
    try {
      const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_PROJECT_ID)}/databases/(default)/documents`;
      const [citiesRes, settingsRes] = await Promise.all([
        fetch(`${base}/cities?pageSize=500`, {
          signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(3000) : undefined
        }).catch(() => null),
        fetch(`${base}/website_settings/public`, {
          signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(3000) : undefined
        }).catch(() => null)
      ]);
      let rawCities = [];
      if (citiesRes?.ok) {
        const payload = await citiesRes.json().catch(() => ({}));
        rawCities = (payload.documents || []).map(d => ({
          id: String(d.name || "").split("/").pop(),
          ...decodeRestFields(d.fields || {})
        }));
      }
      let publicSettings = { allPakistanEnabled: true, countries: { [COUNTRY]: true } };
      if (settingsRes?.ok) {
        const sDoc = await settingsRes.json().catch(() => null);
        if (sDoc?.fields) publicSettings = decodeRestFields(sDoc.fields);
      }
      const cities = mergeAllPakistanCities(rawCities, publicSettings)
        .filter(c => c.enabled === true)
        .map(({ id, name, province, country, kind }) => ({ id, name, province, country, kind }));
      return res.json({
        ok: true,
        recentItems: [],
        returnStories: [],
        allPakistanEnabled: isAllPakistanEnabled(publicSettings),
        cities,
        stats: { activePosts: 0, verifiedReturns: 0, enabledCities: cities.length },
        unconfigured: true
      });
    } catch {
      const cities = mergeAllPakistanCities([], { allPakistanEnabled: true }).map(({ id, name, province, country, kind }) => ({ id, name, province, country, kind }));
      return res.json({ ok: true, recentItems: [], returnStories: [], allPakistanEnabled: true, cities, stats: { activePosts: 0, verifiedReturns: 0, enabledCities: cities.length }, unconfigured: true });
    }
  }
  try {
    const now = Timestamp.now();
    const [postsSnap, returnsSnap, citiesSnap, settingsSnap] = await Promise.all([
      adminDb.collection("lost_found_posts").where("status", "==", "APPROVED").where("expiryDate", ">", now).orderBy("expiryDate", "desc").orderBy("createdAt", "desc").limit(24).get(),
      adminDb.collection("returns").where("status", "==", "VERIFIED").limit(12).get(),
      adminDb.collection("cities").limit(500).get(),
      adminDb.doc("website_settings/public").get().catch(() => null)
    ]);
    const publicSettings = settingsSnap?.exists ? settingsSnap.data() : { allPakistanEnabled: true, countries: { [COUNTRY]: true } };
    const mergedCities = mergeAllPakistanCities(
      citiesSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      publicSettings
    ).filter(c => c.enabled);
    const visible = await filterPublicPosts(postsSnap.docs);
    const recentItems = visible.slice(0, 8).map(d => {
      const p = d.data();
      return {
        id: d.id, postType: p.postType || "LOST", title: p.title || "Item", category: p.category || "Other",
        cityName: p.cityName || "", district: p.district || "", province: p.province || "", approximateLocation: p.approximateLocation || "",
        eventDate: p.eventDate || "", publishedAt: toMs(p.publishedAt) || toMs(p.createdAt)
      };
    });
    const returnStories = returnsSnap.docs
      .filter(d => d.data()?.status === "VERIFIED")
      .map(d => {
        const r = d.data(), snap = r.itemSnapshot || {};
        return {
          id: d.id,
          status: "VERIFIED",
          verified: true,
          title: snap.title || "Returned item",
          postType: snap.postType || "FOUND",
          category: snap.category || "Item",
          cityName: snap.cityName || "",
          returnedAt: toMs(r.verifiedAt)
        };
      })
      .sort((a, b) => b.returnedAt - a.returnedAt)
      .slice(0, 6);
    res.json({
      ok: true,
      recentItems,
      returnStories,
      allPakistanEnabled: isAllPakistanEnabled(publicSettings),
      cities: mergedCities.map(({ id, name, province, country, kind }) => ({ id, name, province, country, kind })),
      stats: { activePosts: recentItems.length, verifiedReturns: returnsSnap.size, enabledCities: mergedCities.length }
    });
  } catch {
    res.json({ ok: true, recentItems: [], returnStories: [], cities: [], stats: { activePosts: 0, verifiedReturns: 0, enabledCities: 0 } });
  }
});

app.put("/api/posts/:id", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const ref = adminDb.doc(`lost_found_posts/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.member.uid) return res.status(404).json({ error: "Post not found." });
    if (isReturnedPost(snap.data())) return res.status(409).json({ error: "Returned items cannot be edited." });
    const body = req.body || {};
    const title = cleanText(body.title, 5, 100);
    const description = cleanText(body.description, 10, 1500);
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const cityName = cleanText(body.cityName, 2, 80);
    const district = cleanText(body.district, 0, 80) || "";
    const province = cleanText(body.province, 2, 80);
    const approximateLocation = cleanText(body.approximateLocation, 3, 160);
    const brand = cleanText(body.brand, 0, 60) || "";
    const color = cleanText(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "");
    if (!title || !description || !category || !cityName || !province || !approximateLocation
        || !POST_TYPES.includes(body.postType) || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate)) || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return res.status(400).json({ error: "Complete all required post fields with valid values." });
    }
    const publicText = [title, description, brand, color, cityName, district, province, approximateLocation].join(" ");
    if (contactViolation(publicText) || suspiciousContent(publicText)) {
      return res.status(400).json({ error: "Private contact details or suspicious content are not allowed in public posts." });
    }
    await ref.update({ postType: body.postType, title, description, category, brand, color, cityName, district, province, approximateLocation, eventDate, updatedAt: Timestamp.now() });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not update your post." }); }
});

app.delete("/api/posts/:id", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const ref = adminDb.doc(`lost_found_posts/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.member.uid) return res.status(404).json({ error: "Post not found." });
    if (isReturnedPost(snap.data())) return res.status(409).json({ error: "Verified returned items stay in private history." });
    await ref.update({ status: "REMOVED", removedByOwner: true, updatedAt: Timestamp.now() });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not remove your post." }); }
});

app.post("/api/posts/:id/close", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const ref = adminDb.doc(`lost_found_posts/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== req.member.uid) return res.status(404).json({ error: "Post not found." });
    if (isReturnedPost(snap.data())) return res.status(409).json({ error: "This post is already marked returned." });
    await ref.update({ status: "REMOVED", removedByOwner: true, closedReason: cleanText(req.body?.reason, 0, 120) || "OWNER_CLOSED", updatedAt: Timestamp.now() });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not close your post." }); }
});

app.get("/api/admin/members", requireAdmin, async (req, res) => {
  try {
    const status = req.query.status;
    let q = adminDb.collection("users");
    if (["PENDING", "APPROVED", "REJECTED", "BLOCKED"].includes(status)) q = q.where("status", "==", status);
    const snap = await q.limit(300).get();
    const members = snap.docs.map(d => {
      const u = d.data();
      return {
        uid: d.id, fullName: u.fullName || "", email: u.email || "", mobile: u.mobile || "",
        cityName: u.cityName || "", province: u.province || "", country: u.country || "Pakistan",
        status: u.status || "PENDING", role: u.role || "user", provider: u.provider || "",
        profilePhotoPath: u.profilePhotoPath || "",
        verifiedReturns: Number(u.verifiedReturns || 0), monthlyStars: Number(u.monthlyStars || 0),
        warningCount: Number(u.warningCount || 0), reputationScore: Number(u.reputationScore ?? 100),
        rejectionReason: u.rejectionReason || "", blockReason: u.blockReason || "",
        detectedLocation: u.detectedLocation || null,
        infoRequested: u.infoRequested === true, infoRequestedReason: u.infoRequestedReason || "",
        createdAt: toMs(u.createdAt), statusUpdatedAt: toMs(u.statusUpdatedAt)
      };
    }).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, members });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load members." }); }
});

app.get("/api/admin/members/:uid", requireAdmin, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.uid)) return res.status(404).json({ error: "Member not found." });
    const uSnap = await adminDb.doc(`users/${req.params.uid}`).get();
    if (!uSnap.exists) return res.status(404).json({ error: "Member not found." });
    const u = uSnap.data();
    const [postsSnap, warningsSnap, reviewsSnap] = await Promise.all([
      adminDb.collection("lost_found_posts").where("ownerId", "==", req.params.uid).limit(50).get(),
      adminDb.collection("warnings").where("uid", "==", req.params.uid).limit(20).get(),
      adminDb.collection(REVIEW_COLLECTION).where("uid", "==", req.params.uid).limit(10).get()
    ]);
    res.json({
      ok: true,
      member: {
        uid: req.params.uid, fullName: u.fullName || "", email: u.email || "", mobile: u.mobile || "",
        cityName: u.cityName || "", province: u.province || "", country: u.country || "",
        status: u.status || "", role: u.role || "user", provider: u.provider || "",
        profilePhotoPath: u.profilePhotoPath || "",
        verifiedReturns: Number(u.verifiedReturns || 0), monthlyStars: Number(u.monthlyStars || 0),
        warningCount: Number(u.warningCount || 0), reputationScore: Number(u.reputationScore ?? 100),
        rejectionReason: u.rejectionReason || "", blockReason: u.blockReason || "",
        detectedLocation: u.detectedLocation || null,
        infoRequested: u.infoRequested === true, infoRequestedReason: u.infoRequestedReason || "",
        createdAt: toMs(u.createdAt), statusUpdatedAt: toMs(u.statusUpdatedAt)
      },
      posts: postsSnap.docs.map(p => ({ id: p.id, title: p.data().title, postType: p.data().postType, status: p.data().status, cityName: p.data().cityName, createdAt: toMs(p.data().createdAt) })),
      warnings: warningsSnap.docs.map(w => ({ id: w.id, type: w.data().type, text: w.data().text, createdAt: toMs(w.data().createdAt) })),
      reviews: reviewsSnap.docs.map(r => memberReviewView(r.id, r.data()))
    });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load member details." }); }
});

app.post("/api/admin/notifications", requireAdmin, async (req, res) => {
  try {
    const title = cleanText(req.body?.title, 3, 100);
    const message = cleanText(req.body?.message, 5, 500);
    const uid = cleanText(req.body?.uid, 0, 128) || "";
    if (!title || !message) return res.status(400).json({ error: "Title and message are required." });
    const now = Timestamp.now();
    if (uid) {
      if (!postIdPattern.test(uid)) return res.status(400).json({ error: "Invalid recipient user ID." });
      await adminDb.collection("notifications").add({ uid, type: "ADMIN_NOTICE", title, message, read: false, createdAt: now });
      await writeLog(req.admin, "ADMIN_NOTIFICATION_SENT", "user", uid, title);
      return res.json({ ok: true, sent: 1 });
    }
    const targetStatus = ["APPROVED", "PENDING"].includes(req.body?.targetStatus) ? req.body.targetStatus : "APPROVED";
    const usersSnap = await adminDb.collection("users").where("status", "==", targetStatus).limit(200).get();
    await Promise.all(usersSnap.docs.map(d => adminDb.collection("notifications").add({
      uid: d.id, type: "ADMIN_BROADCAST", title, message, read: false, createdAt: now
    })));
    await writeLog(req.admin, "ADMIN_BROADCAST_SENT", "users", targetStatus, `${title} (${usersSnap.size})`);
    res.json({ ok: true, sent: usersSnap.size });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not send notification." }); }
});

// ---------- Contact Us (Salman Ghani: Admin Dashboard + Gmail) ----------
const CONTACT_COLLECTION = "contact_messages";
const DEFAULT_CONTACT_EMAIL = "salmanghania32@gmail.com";
const escapeHtmlText = value => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

async function requireSignedIn(req, res, next) {
  try {
    const token = bearer(req);
    const decoded = await adminAuth.verifyIdToken(token, true);
    const profile = await getProfileWithFallback(decoded.uid, token, decoded).catch(() => null);
    req.authUser = {
      uid: decoded.uid,
      email: decoded.email || profile?.email || "",
      displayName: profile?.fullName || decoded.name || decoded.email || "Wapas Mila Member",
      profile
    };
    next();
  } catch {
    res.status(401).json({ error: "Please sign in first." });
  }
}

app.post("/api/contact", requireSignedIn, async (req, res) => {
  try {
    const subject = cleanText(req.body?.subject, 3, 120);
    const message = cleanText(req.body?.message, 10, 2000);
    const category = cleanText(req.body?.category, 2, 60) || "General Inquiry";
    if (!subject || !message) {
      return res.status(400).json({ error: "Please enter a subject (3+ chars) and message (10+ chars)." });
    }
    const recipientEmail = OWNER_EMAIL || DEFAULT_CONTACT_EMAIL;
    const now = Timestamp.now();
    const record = {
      uid: req.authUser.uid,
      senderName: String(req.authUser.displayName || "").slice(0, 100),
      senderEmail: String(req.authUser.email || "").slice(0, 254),
      accountStatus: String(req.authUser.profile?.status || "USER").slice(0, 30),
      category,
      subject,
      message,
      recipientName: "Salman Ghani",
      recipientEmail,
      status: "NEW",
      emailStatus: "ADMIN_DASHBOARD_ONLY",
      createdAt: now,
      updatedAt: now
    };
    const docRef = await adminDb.collection(CONTACT_COLLECTION).add(record);
    let emailSent = false;
    if ((mailTransport || EMAIL_API_KEY) && EMAIL_FROM) {
      try {
        await sendEmailExpress({
          idempotencyKey: `contact_${docRef.id}`,
          to: recipientEmail,
          replyTo: record.senderEmail || undefined,
          subject: `[Wapas Mila Contact] ${subject}`,
          text: `From: ${record.senderName} (${record.senderEmail})\nStatus: ${record.accountStatus}\nTopic: ${category}\n\n${message}`,
          html: `<p><strong>From:</strong> ${escapeHtmlText(record.senderName)} (${escapeHtmlText(record.senderEmail)})</p>` +
            `<p><strong>Account Status:</strong> ${escapeHtmlText(record.accountStatus)}<br><strong>Topic:</strong> ${escapeHtmlText(category)}</p>` +
            `<p>${escapeHtmlText(message).replace(/\n/g, "<br>")}</p>`
        });
        emailSent = true;
        await docRef.update({ emailStatus: "SENT", updatedAt: Timestamp.now() });
      } catch (mailError) {
        console.warn("Contact Us email failed, saved to Admin Dashboard:", mailError.message);
        await docRef.update({ emailStatus: "FAILED", updatedAt: Timestamp.now() }).catch(() => {});
      }
    }
    res.status(201).json({ ok: true, id: docRef.id, emailSent, recipientEmail });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not submit your message." }); }
});

app.post("/api/public/contact", rateLimit(10, 15 * 60 * 1000, "public-contact"), async (req, res) => {
  try {
    const senderName = cleanText(req.body?.name, 2, 100);
    const rawEmail = String(req.body?.email || "").trim().toLowerCase();
    const senderEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail) && rawEmail.length <= 254 ? rawEmail : "";
    const subject = cleanText(req.body?.subject, 3, 120);
    const message = cleanText(req.body?.message, 10, 2000);
    const category = cleanText(req.body?.category, 2, 60) || "General Inquiry";
    if (!senderName || !senderEmail) {
      return res.status(400).json({ error: "Please enter your name (2+ chars) and a valid email address." });
    }
    if (!subject || !message) {
      return res.status(400).json({ error: "Please enter a subject (3+ chars) and message (10+ chars)." });
    }
    const recipientEmail = OWNER_EMAIL || DEFAULT_CONTACT_EMAIL;
    const now = Timestamp.now();
    const record = {
      uid: "",
      senderName,
      senderEmail,
      accountStatus: "GUEST",
      category,
      subject,
      message,
      recipientName: "Salman Ghani",
      recipientEmail,
      status: "NEW",
      emailStatus: "ADMIN_DASHBOARD_ONLY",
      createdAt: now,
      updatedAt: now
    };
    const docRef = await adminDb.collection(CONTACT_COLLECTION).add(record);
    let emailSent = false;
    if ((mailTransport || EMAIL_API_KEY) && EMAIL_FROM) {
      try {
        await sendEmailExpress({
          idempotencyKey: `contact_${docRef.id}`,
          to: recipientEmail,
          replyTo: senderEmail,
          subject: `[Wapas Mila Guest Contact] ${subject}`,
          text: `From: ${senderName} (${senderEmail})\nStatus: GUEST\nTopic: ${category}\n\n${message}`,
          html: `<p><strong>From:</strong> ${escapeHtmlText(senderName)} (${escapeHtmlText(senderEmail)})</p>` +
            `<p><strong>Account Status:</strong> GUEST<br><strong>Topic:</strong> ${escapeHtmlText(category)}</p>` +
            `<p>${escapeHtmlText(message).replace(/\n/g, "<br>")}</p>`
        });
        emailSent = true;
        await docRef.update({ emailStatus: "SENT", updatedAt: Timestamp.now() });
      } catch (mailError) {
        console.warn("Guest Contact Us email failed, saved to Admin Dashboard:", mailError.message);
        await docRef.update({ emailStatus: "FAILED", updatedAt: Timestamp.now() }).catch(() => {});
      }
    }
    res.status(201).json({ ok: true, id: docRef.id, emailSent, recipientEmail });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not submit your message." }); }
});

app.get("/api/me/contact-messages", requireSignedIn, async (req, res) => {
  try {
    const snap = await adminDb.collection(CONTACT_COLLECTION)
      .where("uid", "==", req.authUser.uid)
      .limit(50)
      .get();
    const messages = snap.docs
      .map(d => {
        const m = d.data();
        return {
          id: d.id,
          category: m.category || "General Inquiry",
          subject: m.subject || "",
          message: m.message || "",
          status: m.status || "NEW",
          adminReply: m.adminReply || "",
          createdAt: toMs(m.createdAt),
          repliedAt: toMs(m.repliedAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 25);
    res.json({ ok: true, messages });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load your support messages." }); }
});

const PROFILE_PHOTO_COLLECTION = "profile_photos";
const MAX_PROFILE_PHOTO_BYTES = 145 * 1024;

function decodeProfilePhotoBase64(base64) {
  const clean = String(base64 || "").replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) return null;
  try {
    return { clean, buf: Buffer.from(clean, "base64") };
  } catch {
    return null;
  }
}

function parseProfilePhotoPayload(body) {
  const rawDataUrl = typeof body?.dataUrl === "string" ? body.dataUrl.trim() : "";
  const rawBase64 = typeof body?.dataBase64 === "string" ? body.dataBase64.trim() : "";
  let base64Input = "";
  if (rawDataUrl) {
    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
    if (!match) return { error: "Profile photo must be a valid JPEG image." };
    base64Input = match[1];
  } else if (rawBase64) {
    base64Input = rawBase64;
  } else {
    return { error: "Profile photo data is required." };
  }
  const decoded = decodeProfilePhotoBase64(base64Input);
  if (!decoded) return { error: "Invalid profile photo encoding." };
  if (decoded.buf.length < 16 || decoded.buf.length > MAX_PROFILE_PHOTO_BYTES) {
    return { error: "Compressed profile photo must be 145 KB or smaller." };
  }
  if (!(decoded.buf[0] === 0xff && decoded.buf[1] === 0xd8 && decoded.buf[2] === 0xff)) {
    return { error: "Profile photo must be a valid JPEG image." };
  }
  return decoded;
}

app.post("/api/account/profile-photo", requireSignedIn, async (req, res) => {
  try {
    const parsed = parseProfilePhotoPayload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const photoPath = `profile-photos/${req.authUser.uid}/avatar.jpg`;
    await adminDb.doc(`${PROFILE_PHOTO_COLLECTION}/${req.authUser.uid}`).set({
      uid: req.authUser.uid,
      contentType: "image/jpeg",
      dataBase64: parsed.clean,
      size: parsed.buf.length,
      updatedAt: FieldValue.serverTimestamp()
    });
    try {
      const userRef = adminDb.doc(`users/${req.authUser.uid}`);
      const userSnap = await userRef.get();
      if (userSnap.exists) {
        await userRef.set({ profilePhotoPath: photoPath, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        await adminDb.doc(`profile_cards/${req.authUser.uid}`).set({ photoPath, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
    } catch { /* best-effort user profile sync */ }
    res.json({
      ok: true,
      photoPath,
      storage: "firestore"
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not upload your profile photo." });
  }
});

app.delete("/api/account/profile-photo", requireSignedIn, async (req, res) => {
  try {
    await adminDb.doc(`${PROFILE_PHOTO_COLLECTION}/${req.authUser.uid}`).delete().catch(() => {});
    try {
      const userRef = adminDb.doc(`users/${req.authUser.uid}`);
      const userSnap = await userRef.get();
      if (userSnap.exists) {
        await userRef.set({ profilePhotoPath: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        await adminDb.doc(`profile_cards/${req.authUser.uid}`).set({ photoPath: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
    } catch { /* best-effort user profile sync */ }
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not delete your profile photo." });
  }
});

function detectProfilePhotoMime(buf, declaredType = "") {
  if (!Buffer.isBuffer(buf) || buf.length < 16 || buf.length > 512 * 1024) return "";
  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isWebp = buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
  const normalizedDeclared = String(declaredType || "").split(";")[0].trim().toLowerCase();
  if (normalizedDeclared === "image/jpeg" && isJpg) return "image/jpeg";
  if (normalizedDeclared === "image/png" && isPng) return "image/png";
  if (normalizedDeclared === "image/webp" && isWebp) return "image/webp";
  if (isJpg) return "image/jpeg";
  if (isPng) return "image/png";
  if (isWebp) return "image/webp";
  return "";
}

app.get("/api/profile-photos/:uid", requireSignedIn, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.uid)) return res.status(404).json({ error: "Profile photo not found." });
    const snap = await adminDb.doc(`${PROFILE_PHOTO_COLLECTION}/${req.params.uid}`).get().catch(() => null);
    const dataBase64 = snap?.exists ? snap.data()?.dataBase64 : "";
    if (dataBase64) {
      const decoded = decodeProfilePhotoBase64(dataBase64);
      if (decoded && decoded.buf[0] === 0xff && decoded.buf[1] === 0xd8 && decoded.buf[2] === 0xff) {
        res.set({
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-cache",
          "Content-Disposition": "inline",
          "X-Content-Type-Options": "nosniff"
        });
        return res.send(decoded.buf);
      }
    }
    try {
      const file = adminStorage.bucket().file(`profile-photos/${req.params.uid}/avatar.jpg`);
      const [exists] = await file.exists();
      if (exists) {
        const [metadata] = await file.getMetadata();
        if (Number(metadata.size || 0) <= 512 * 1024) {
          const [buf] = await file.download();
          const mime = detectProfilePhotoMime(buf, metadata.contentType);
          if (mime) {
            res.set({
              "Content-Type": mime,
              "Cache-Control": "private, no-cache",
              "Content-Disposition": "inline",
              "X-Content-Type-Options": "nosniff"
            });
            return res.send(buf);
          }
        }
      }
    } catch {
      // Storage fallback is best-effort; return 404 when photo is absent.
    }
    return res.status(404).json({ error: "Profile photo not found." });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load profile photo." });
  }
});

app.get("/api/admin/contact-messages", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.collection(CONTACT_COLLECTION).orderBy("createdAt", "desc").limit(100).get();
    res.json({
      ok: true,
      messages: snap.docs.map(d => {
        const m = d.data();
        return {
          id: d.id,
          uid: m.uid || "",
          senderName: m.senderName || "",
          senderEmail: m.senderEmail || "",
          accountStatus: m.accountStatus || "USER",
          category: m.category || "General",
          subject: m.subject || "",
          message: m.message || "",
          recipientEmail: m.recipientEmail || DEFAULT_CONTACT_EMAIL,
          status: m.status || "NEW",
          emailStatus: m.emailStatus || "ADMIN_DASHBOARD_ONLY",
          adminReply: m.adminReply || "",
          createdAt: toMs(m.createdAt),
          repliedAt: toMs(m.repliedAt)
        };
      })
    });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load contact messages." }); }
});

app.post("/api/admin/contact-messages/:id/reply", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return res.status(400).json({ error: "Invalid message id." });
    const reply = cleanText(req.body?.reply, 3, 1000);
    const status = req.body?.status === "RESOLVED" ? "RESOLVED" : "REPLIED";
    if (!reply) return res.status(400).json({ error: "Please write a reply message." });
    const ref = adminDb.doc(`${CONTACT_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Message not found." });
    const msg = snap.data();
    const now = Timestamp.now();
    await ref.update({ adminReply: reply, status, repliedBy: req.admin.uid, repliedAt: now, updatedAt: now });
    if (msg.uid) {
      await adminDb.collection("notifications").add({
        uid: msg.uid, type: "CONTACT_REPLY", title: `Reply from Salman Ghani: ${msg.subject || "Support"}`,
        message: reply, read: false, createdAt: now
      });
    }
    if ((mailTransport || EMAIL_API_KEY) && EMAIL_FROM && msg.senderEmail) {
      sendEmailExpress({
        idempotencyKey: `contact_reply_${id}_${Date.now()}`,
        to: msg.senderEmail,
        subject: `Re: ${msg.subject || "Wapas Mila Support"}`,
        text: `Salman Ghani (Wapas Mila Admin) replied to your message:\n\n${reply}`,
        html: `<p>Salman Ghani (Wapas Mila Admin) replied to your message:</p><p>${escapeHtmlText(reply).replace(/\n/g, "<br>")}</p>`
      }).catch(() => {});
    }
    await writeLog(req.admin, "CONTACT_MESSAGE_REPLIED", "contact_message", id, `${status}: ${msg.senderEmail || msg.uid}`);
    res.json({ ok: true, status });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not save reply." }); }
});

// ---------- Community Feedback & Suggestions Board ----------
const COMMUNITY_COLLECTION = "community_messages";

app.get("/api/community/messages", requireSignedIn, async (req, res) => {
  try {
    const snap = await adminDb.collection(COMMUNITY_COLLECTION).orderBy("createdAt", "desc").limit(200).get();
    const visible = snap.docs
      .filter(d => String(d.data()?.status || "VISIBLE") !== "HIDDEN")
      .map(d => sanitizeCommunityPostForMember(d.id, d.data(), req.authUser.uid, toMs))
      .sort((a, b) => b.createdAt - a.createdAt);
    const repliedCount = visible.filter(m => Boolean(m.adminReply)).length;
    res.json({
      ok: true,
      categories: COMMUNITY_CATEGORIES,
      messages: visible.slice(0, 120),
      stats: { totalVisible: visible.length, repliedCount }
    });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load community messages." }); }
});

app.post("/api/community/messages", requireSignedIn, rateLimit(12, 15 * 60 * 1000, "community-post"), async (req, res) => {
  try {
    if (req.authUser.profile?.status === "BLOCKED") {
      return res.status(403).json({ error: "Blocked accounts cannot post to Community Feedback." });
    }
    const message = cleanText(req.body?.message, 5, 1200);
    if (!message) {
      return res.status(400).json({ error: "Please write your feedback between 5 and 1200 characters." });
    }
    if (contactViolation(message)) {
      return res.status(400).json({ error: "For your privacy, do not include phone numbers, email addresses, CNIC numbers, or personal contact info." });
    }
    if (suspiciousContent(message)) {
      return res.status(400).json({ error: "External links, abusive language, or payment requests are not allowed in Community Feedback." });
    }
    const category = normalizeCommunityCategory(req.body?.category);
    const rawRating = Number(req.body?.rating);
    const rating = Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5 ? rawRating : null;
    const authorDisplayName = formatCommunityAuthorName(req.authUser.profile, req.authUser.displayName);
    const authorCity = String(req.authUser.profile?.cityName || "Pakistan").replace(/\s+/g, " ").trim().slice(0, 60) || "Pakistan";
    const accountStatus = String(req.authUser.profile?.status || "PENDING").slice(0, 30);
    const now = Timestamp.now();
    const record = {
      uid: req.authUser.uid,
      authorFullName: String(req.authUser.displayName || "").slice(0, 100),
      authorEmail: String(req.authUser.email || "").slice(0, 254),
      authorDisplayName,
      authorCity,
      accountStatus,
      category,
      rating,
      message,
      status: "VISIBLE",
      adminReply: "",
      repliedBy: "",
      repliedAt: null,
      createdAt: now,
      updatedAt: now
    };
    const docRef = await adminDb.collection(COMMUNITY_COLLECTION).add(record);
    const item = sanitizeCommunityPostForMember(docRef.id, record, req.authUser.uid, toMs);
    res.status(201).json({ ok: true, id: docRef.id, item });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not publish your feedback." }); }
});

app.delete("/api/community/messages/:id", requireSignedIn, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid feedback id." });
    const ref = adminDb.doc(`${COMMUNITY_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Feedback message not found." });
    if (snap.data()?.uid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only delete your own community feedback." });
    }
    await ref.delete();
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not delete your feedback." }); }
});

app.get("/api/admin/community-messages", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.collection(COMMUNITY_COLLECTION).orderBy("createdAt", "desc").limit(200).get();
    res.json({
      ok: true,
      categories: COMMUNITY_CATEGORIES,
      messages: snap.docs.map(d => {
        const m = d.data();
        return {
          id: d.id,
          uid: m.uid || "",
          authorFullName: m.authorFullName || "",
          authorEmail: m.authorEmail || "",
          authorDisplayName: m.authorDisplayName || formatCommunityAuthorName(null, m.authorFullName),
          authorCity: m.authorCity || "Pakistan",
          accountStatus: m.accountStatus || "PENDING",
          category: normalizeCommunityCategory(m.category),
          rating: Number.isInteger(Number(m.rating)) ? Number(m.rating) : null,
          message: m.message || "",
          status: m.status || "VISIBLE",
          adminReply: m.adminReply || "",
          createdAt: toMs(m.createdAt),
          repliedAt: toMs(m.repliedAt)
        };
      })
    });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not load community feedback." }); }
});

app.post("/api/admin/community-messages/:id/reply", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid feedback id." });
    const ref = adminDb.doc(`${COMMUNITY_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Feedback message not found." });
    const msg = snap.data();
    const action = String(req.body?.action || "REPLY").toUpperCase();
    const now = Timestamp.now();

    if (action === "DELETE") {
      await ref.delete();
      await writeLog(req.admin, "COMMUNITY_MESSAGE_DELETED", "community_message", id, `${msg.authorEmail || msg.uid}`);
      return res.json({ ok: true, deleted: true });
    }

    if (action === "HIDE" || action === "SHOW") {
      const nextStatus = action === "HIDE" ? "HIDDEN" : (msg.adminReply ? "REPLIED" : "VISIBLE");
      await ref.update({ status: nextStatus, updatedAt: now });
      await writeLog(req.admin, `COMMUNITY_MESSAGE_${action}`, "community_message", id, `${nextStatus}: ${msg.authorEmail || msg.uid}`);
      return res.json({ ok: true, status: nextStatus });
    }

    const reply = cleanText(req.body?.reply, 3, 1000);
    if (!reply) return res.status(400).json({ error: "Please write a reply message (3+ characters)." });
    await ref.update({
      adminReply: reply,
      status: "REPLIED",
      repliedBy: req.admin.uid,
      repliedAt: now,
      updatedAt: now
    });
    if (msg.uid) {
      await adminDb.collection("notifications").add({
        uid: msg.uid,
        type: "COMMUNITY_REPLY",
        title: "Admin replied to your Community feedback",
        message: reply,
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await writeLog(req.admin, "COMMUNITY_MESSAGE_REPLIED", "community_message", id, `REPLIED: ${msg.authorEmail || msg.uid}`);
    res.json({ ok: true, status: "REPLIED", adminReply: reply });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not update community feedback." }); }
});

// ---------- Gemini AI Lost & Found assistant ----------
let geminiClient = null;
function getGeminiClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
  }
  return geminiClient;
}

app.post("/api/ai/assist", rateLimit(25, 10 * 60 * 1000, "ai-assist"), async (req, res) => {
  try {
    const query = cleanText(req.body?.query, 4, 600);
    const requestedType = POST_TYPES.includes(req.body?.postType) ? req.body.postType : "";
    if (!query) {
      return res.status(400).json({ error: "Describe the lost, found, or stolen item in at least 4 characters." });
    }

    const parsed = analyzeLostFoundQuery(query, requestedType);
    const normalizedType = POST_TYPES.includes(parsed.postType) ? parsed.postType : "LOST";
    const normalizedCategory = CATEGORIES.includes(parsed.category) ? parsed.category : "Other";
    const searchCity = String(parsed.city || "").trim();
    const searchColor = String(parsed.color || "").trim();

    let matches = [];
    if (adminConfigured && adminDb) {
      try {
        const targetTypes = normalizedType === "FOUND" ? ["LOST", "STOLEN"] : ["FOUND"];
        const snaps = await Promise.all(targetTypes.map(t =>
          adminDb.collection("lost_found_posts")
            .where("status", "==", "APPROVED")
            .where("postType", "==", t)
            .limit(40)
            .get()
        ));
        const visible = await filterPublicPosts(snaps.flatMap(s => s.docs));
        const pseudoPost = {
          postType: normalizedType,
          category: normalizedCategory,
          title: String(parsed.suggestedTitle || query),
          description: parsed.sanitizedQuery || query,
          brand: String(parsed.brand || ""),
          color: searchColor,
          cityName: searchCity
        };
        matches = visible
          .map(d => ({ id: d.id, data: d.data(), score: scoreMatch(pseudoPost, d.data()) }))
          .filter(m => m.score >= 30)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3)
          .map(m => ({
            id: m.id,
            postType: m.data.postType,
            title: m.data.title,
            category: m.data.category,
            cityName: m.data.cityName,
            publishedAt: toMs(m.data.publishedAt || m.data.createdAt)
          }));
      } catch {
        matches = [];
      }
    }

    res.json({
      ok: true,
      freeEngine: true,
      assist: {
        postType: normalizedType,
        category: normalizedCategory,
        suggestedTitle: String(parsed.suggestedTitle || "").slice(0, 100),
        brand: String(parsed.brand || "").slice(0, 60),
        color: searchColor.slice(0, 40),
        city: searchCity.slice(0, 60),
        replySummary: String(parsed.replySummary || "").slice(0, 500),
        verificationQuestions: Array.isArray(parsed.verificationQuestions)
          ? parsed.verificationQuestions.slice(0, 3).map(q => String(q).slice(0, 180))
          : [],
        safetyAdvice: String(parsed.safetyAdvice || "").slice(0, 300)
      },
      matches
    });
  } catch (error) {
    const status = Number(error?.status) || 500;
    const message = error?.message || "Could not analyze item details right now.";
    console.error("Smart assistant error:", message);
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
  }
});

// ---------- SadaPay payments, Earn & Boost, and Anti-AI Screenshot Verification Gate ----------
const PAYMENTS_COLLECTION = "payment_requests";
const PAYMENT_SHOTS_COLLECTION = "payment_screenshots";
const EARN_HIGHLIGHTS_COLLECTION = "earn_highlights";

const SADAPAY_DETAILS = Object.freeze({
  method: "SadaPay",
  number: "03017088369",
  displayNumber: "0301 7088369",
  accountName: "Salman Ghani",
  lastFour: "8369"
});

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

function detectImageFormatFromMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mimeType: "image/png", ext: "png" };
  }
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mimeType: "image/webp", ext: "webp" };
  }
  return null;
}

function extractImageMetadataStrings(buf, mimeType) {
  const chunks = [];
  const pushSlice = (start, end) => {
    if (end <= start) return;
    const raw = buf.subarray(start, Math.min(end, buf.length)).toString("latin1");
    const printable = raw.replace(/[^\x20-\x7e]+/g, " ").trim();
    if (printable.length >= 4) chunks.push(printable);
  };

  if (mimeType === "image/png") {
    let offset = 8;
    while (offset + 8 <= buf.length && chunks.length < 80) {
      const length = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd > buf.length) break;
      if (type === "tEXt" || type === "iTXt" || type === "eXIf") {
        pushSlice(dataStart, Math.min(dataEnd, dataStart + 32768));
      } else if (type === "zTXt" && length > 2) {
        try {
          const nul = buf.indexOf(0, dataStart);
          if (nul > dataStart && nul + 2 < dataEnd) {
            const key = buf.subarray(dataStart, nul).toString("latin1");
            const inflated = inflateSync(buf.subarray(nul + 2, dataEnd), { maxOutputLength: 32768 });
            chunks.push(`${key} ${inflated.toString("latin1").replace(/[^\x20-\x7e]+/g, " ")}`);
          }
        } catch {
          // Ignore malformed compressed metadata chunk.
        }
      }
      if (type === "IEND") break;
      offset = dataEnd + 4;
    }
  } else if (mimeType === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= buf.length && chunks.length < 80) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buf.length) break;
      if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
        pushSlice(offset + 4, Math.min(offset + 2 + segLen, offset + 4 + 32768));
      }
      offset += 2 + segLen;
    }
  } else if (mimeType === "image/webp") {
    let offset = 12;
    while (offset + 8 <= buf.length && chunks.length < 80) {
      const fourcc = buf.subarray(offset, offset + 4).toString("ascii");
      const size = buf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;
      const dataEnd = dataStart + size;
      if (dataEnd > buf.length) break;
      if (fourcc === "EXIF" || fourcc === "XMP ") {
        pushSlice(dataStart, Math.min(dataEnd, dataStart + 32768));
      }
      offset = dataEnd + (size % 2);
    }
  }

  // Also sample first 16KB and last 8KB for C2PA/JUMBF or generator tags appended outside standard chunks.
  pushSlice(0, Math.min(16384, buf.length));
  if (buf.length > 24576) pushSlice(buf.length - 8192, buf.length);
  return chunks.join(" ").slice(0, 65536);
}

function inspectPaymentScreenshotBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 * 1024) {
    return { ok: false, blocked: true, verdict: "NOT_A_RECEIPT", reason: "Screenshot file is too small or corrupted. Please upload a clear payment receipt image (at least 8 KB)." };
  }
  if (buf.length > 2.6 * 1024 * 1024) {
    return { ok: false, blocked: true, verdict: "INVALID_SIZE", reason: "Screenshot is too large (max 2.5 MB). Please upload the original screenshot directly." };
  }
  const format = detectImageFormatFromMagic(buf);
  if (!format) {
    return { ok: false, blocked: true, verdict: "NOT_A_RECEIPT", reason: "Only real JPG, PNG, or WebP screenshots are allowed." };
  }
  const metadataText = extractImageMetadataStrings(buf, format.mimeType);
  for (const rule of PAYMENT_AI_TOOL_PATTERNS) {
    if (rule.regex.test(metadataText)) {
      return {
        ok: false,
        blocked: true,
        verdict: rule.kind,
        flagTool: rule.label,
        mimeType: format.mimeType,
        sha256: createHash("sha256").update(buf).digest("hex"),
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
    sizeBytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex")
  };
}

function parsePaymentDataUrl(dataUrl) {
  const str = String(dataUrl || "").trim();
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(str);
  if (!match) return null;
  const declaredMime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const b64 = match[2].replace(/\s+/g, "");
  if (!b64 || b64.length > 3.6 * 1024 * 1024) return null;
  const buffer = Buffer.from(b64, "base64");
  if (!buffer.length) return null;
  return { declaredMime, base64: b64, buffer };
}

async function verifyScreenshotWithGemini(base64, mimeType, expected) {
  const ai = getGeminiClient();
  if (!ai) {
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

  const schema = {
    type: "object",
    properties: {
      verdict: {
        type: "string",
        enum: ["AUTHENTIC", "SUSPICIOUS", "AI_GENERATED", "EDITED", "NOT_A_RECEIPT"]
      },
      confidence: { type: "number" },
      reasons: {
        type: "array",
        items: { type: "string" }
      },
      detectedRecipient: { type: "string" },
      detectedNumber: { type: "string" },
      detectedAmount: { type: "number" },
      detectedTid: { type: "string" }
    },
    required: ["verdict", "confidence", "reasons"]
  };

  try {
    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: [
        { type: "image", mime_type: mimeType, data: base64 },
        { type: "text", text: prompt }
      ],
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema
      },
      store: false
    });
    const raw = String(interaction?.output_text || "").trim();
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
  } catch (err) {
    console.warn("Gemini screenshot check error:", err?.message || err);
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

function normalizeTid(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40);
}

app.get("/api/public/earn-highlights", async (_req, res) => {
  try {
    const nowMs = Date.now();
    let sponsors = [];
    let urgentPosts = [];
    try {
      const snap = await adminDb.collection(EARN_HIGHLIGHTS_COLLECTION)
        .where("active", "==", true)
        .limit(60)
        .get();
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      sponsors = rows
        .filter(r => r.kind === "SPONSOR" && (!r.expiresAtMs || r.expiresAtMs > nowMs))
        .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
        .slice(0, 20)
        .map(r => ({
          id: r.id,
          shopName: String(r.shopName || "").slice(0, 80),
          city: String(r.city || "").slice(0, 60),
          notes: String(r.notes || "").slice(0, 160),
          expiresAtMs: Number(r.expiresAtMs) || 0
        }));
      urgentPosts = rows
        .filter(r => r.kind === "URGENT" && (!r.expiresAtMs || r.expiresAtMs > nowMs))
        .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt))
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
    res.setHeader("Cache-Control", "public, max-age=30");
    res.json({
      ok: true,
      paymentDetails: SADAPAY_DETAILS,
      plans: EARN_PLANS,
      sponsors,
      urgentPosts
    });
  } catch (e) {
    console.error("earn-highlights error:", e);
    res.status(500).json({ error: "Could not load earning & boost details." });
  }
});

app.get("/api/payments/my", requireSignedIn, async (req, res) => {
  try {
    const snap = await adminDb.collection(PAYMENTS_COLLECTION)
      .where("uid", "==", req.authUser.uid)
      .limit(30)
      .get();
    const items = snap.docs
      .map(d => {
        const m = d.data();
        return {
          id: d.id,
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
          createdAt: toMs(m.createdAt),
          reviewedAt: toMs(m.reviewedAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, requests: items });
  } catch (e) {
    console.error("payments/my error:", e);
    res.status(500).json({ error: "Could not load your payment history." });
  }
});

app.post("/api/payments/verify-and-submit", rateLimit(10, 15 * 60 * 1000, "payment-submit"), requireSignedIn, async (req, res) => {
  try {
    const planId = String(req.body?.planId || "").trim().toUpperCase();
    const plan = EARN_PLAN_MAP.get(planId);
    if (!plan) {
      return res.status(400).json({ error: "Please select a valid Boost, Sponsor, or QR Tag plan." });
    }

    const amount = Math.round(Number(req.body?.amount));
    if (!Number.isFinite(amount) || amount < plan.price || amount > 500000) {
      return res.status(400).json({ error: `Minimum payment for ${plan.name} is Rs. ${plan.price}.` });
    }

    const tid = normalizeTid(req.body?.tid);
    if (tid.length < 5) {
      return res.status(400).json({ error: "Please enter a valid SadaPay Transaction ID / Reference (at least 5 characters)." });
    }

    const city = cleanText(req.body?.city, 2, 60) || "";
    const shopName = cleanText(req.body?.shopName, 0, 80) || "";
    const postId = cleanText(req.body?.postId, 0, 100) || "";
    const notes = cleanText(req.body?.notes, 0, 300) || "";
    if (plan.kind === "SPONSOR" && shopName.length < 2) {
      return res.status(400).json({ error: "Please enter your Shop or Safe Handover Point name." });
    }
    if (plan.kind === "URGENT" && !postId && notes.length < 4) {
      return res.status(400).json({ error: "Please add your Post ID or item title so Admin knows which post to boost." });
    }

    const parsedShot = parsePaymentDataUrl(req.body?.screenshotDataUrl);
    if (!parsedShot) {
      return res.status(400).json({ error: "Please attach a valid JPG, PNG, or WebP payment screenshot (max 2.5 MB)." });
    }

    // 1. Magic-byte, size, and EXIF/XMP/PNG AI & photo-editor metadata inspection.
    const metaCheck = inspectPaymentScreenshotBuffer(parsedShot.buffer);
    if (!metaCheck.ok || metaCheck.blocked) {
      return res.status(422).json({
        ok: false,
        blocked: true,
        verdict: metaCheck.verdict,
        error: metaCheck.reason
      });
    }

    // 2. Duplicate Transaction ID (TID) and duplicate image hash checks.
    const [tidDupSnap, hashDupSnap] = await Promise.all([
      adminDb.collection(PAYMENTS_COLLECTION).where("tid", "==", tid).limit(1).get(),
      adminDb.collection(PAYMENTS_COLLECTION).where("imageSha256", "==", metaCheck.sha256).limit(1).get()
    ]);
    if (!tidDupSnap.empty) {
      return res.status(409).json({
        ok: false,
        blocked: true,
        verdict: "DUPLICATE_TID",
        error: "Blocked: This Transaction ID (TID) has already been submitted before."
      });
    }
    if (!hashDupSnap.empty) {
      return res.status(409).json({
        ok: false,
        blocked: true,
        verdict: "DUPLICATE_SCREENSHOT",
        error: "Blocked: This exact screenshot has already been uploaded before."
      });
    }

    // 3. Server-side Gemini Vision forensic verification (runs automatically when GEMINI_API_KEY is configured).
    const aiCheck = await verifyScreenshotWithGemini(parsedShot.base64, metaCheck.mimeType, {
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
        return res.status(422).json({
          ok: false,
          blocked: true,
          verdict: aiCheck.verdict,
          reasons: aiCheck.reasons,
          error: `${verdictMessages[aiCheck.verdict] || verdictMessages.SUSPICIOUS}${detail}`
        });
      }

      if (aiCheck.detectedAmount > 0 && aiCheck.detectedAmount < plan.price) {
        return res.status(422).json({
          ok: false,
          blocked: true,
          verdict: "AMOUNT_MISMATCH",
          error: `Blocked: Screenshot shows Rs. ${aiCheck.detectedAmount}, which is less than Rs. ${plan.price} required for ${plan.name}.`
        });
      }

      const detectedDigits = String(aiCheck.detectedNumber || "").replace(/\D/g, "");
      if (detectedDigits.length >= 4 && !detectedDigits.endsWith(SADAPAY_DETAILS.lastFour)) {
        return res.status(422).json({
          ok: false,
          blocked: true,
          verdict: "WRONG_RECIPIENT",
          error: `Blocked: Screenshot recipient number does not match SadaPay ${SADAPAY_DETAILS.displayNumber} (${SADAPAY_DETAILS.accountName}).`
        });
      }
    }

    // 4. Passed all active checks — save screenshot privately and enqueue for Admin approval.
    const requestId = `pay_${randomBytes(10).toString("hex")}`;
    const now = Timestamp.now();
    await adminDb.doc(`${PAYMENT_SHOTS_COLLECTION}/${requestId}`).set({
      uid: req.authUser.uid,
      mimeType: metaCheck.mimeType,
      base64: parsedShot.base64,
      sizeBytes: metaCheck.sizeBytes,
      sha256: metaCheck.sha256,
      createdAt: now
    });

    const record = {
      uid: req.authUser.uid,
      userName: String(req.authUser.displayName || "").slice(0, 100),
      userEmail: String(req.authUser.email || "").slice(0, 254),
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
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${PAYMENTS_COLLECTION}/${requestId}`).set(record);

    res.status(201).json({
      ok: true,
      requestId,
      status: "PENDING_ADMIN",
      aiChecked: aiCheck.aiChecked,
      verificationVerdict: aiCheck.verdict,
      verificationReasons: aiCheck.reasons,
      message: aiCheck.aiChecked
        ? "Screenshot passed AI authenticity checks and was sent to Admin for final SadaPay confirmation."
        : "Screenshot passed file, metadata, and duplicate checks and was sent to Admin for SadaPay verification."
    });
  } catch (e) {
    console.error("verify-and-submit error:", e);
    res.status(500).json({ error: "Could not verify or submit your payment screenshot right now." });
  }
});

app.get("/api/admin/payment-requests", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.collection(PAYMENTS_COLLECTION).limit(100).get();
    const requests = snap.docs
      .map(d => {
        const m = d.data();
        return {
          id: d.id,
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
          createdAt: toMs(m.createdAt),
          reviewedAt: toMs(m.reviewedAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, paymentDetails: SADAPAY_DETAILS, requests });
  } catch (e) {
    console.error("admin payment-requests error:", e);
    res.status(500).json({ error: "Could not load payment requests." });
  }
});

app.get("/api/admin/payment-requests/:id/screenshot", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid payment id." });
    const snap = await adminDb.doc(`${PAYMENT_SHOTS_COLLECTION}/${id}`).get();
    if (!snap.exists) return res.status(404).json({ error: "Screenshot not found." });
    const shot = snap.data();
    const mime = ["image/jpeg", "image/png", "image/webp"].includes(shot.mimeType) ? shot.mimeType : "image/jpeg";
    const buf = Buffer.from(String(shot.base64 || ""), "base64");
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.send(buf);
  } catch (e) {
    console.error("admin payment screenshot error:", e);
    res.status(500).json({ error: "Could not load screenshot." });
  }
});

app.post("/api/admin/payment-requests/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid payment id." });
    if (action !== "approve" && action !== "reject") {
      return res.status(400).json({ error: "Invalid action." });
    }
    const ref = adminDb.doc(`${PAYMENTS_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Payment request not found." });
    const reqData = snap.data();
    const now = Timestamp.now();
    const adminNote = cleanText(req.body?.note, 0, 300) || "";
    const nextStatus = action === "approve" ? "APPROVED" : "REJECTED";

    await ref.update({
      status: nextStatus,
      adminNote,
      reviewedBy: req.admin.uid,
      reviewedAt: now,
      updatedAt: now
    });

    if (action === "approve" && (reqData.planKind === "SPONSOR" || reqData.planKind === "URGENT")) {
      const durationHours = Math.max(1, Number(reqData.durationHours) || 24);
      const expiresAtMs = Date.now() + durationHours * 3600_000;
      await adminDb.doc(`${EARN_HIGHLIGHTS_COLLECTION}/${id}`).set({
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
        createdAt: now
      });
    } else if (action === "reject") {
      await adminDb.doc(`${EARN_HIGHLIGHTS_COLLECTION}/${id}`).delete().catch(() => {});
    }

    if (reqData.uid) {
      await adminDb.collection("notifications").add({
        uid: reqData.uid,
        type: "PAYMENT_STATUS",
        title: action === "approve" ? `Payment Approved: ${reqData.planName}` : `Payment Rejected: ${reqData.planName}`,
        message: action === "approve"
          ? `Your SadaPay payment (TID: ${reqData.tid}) was confirmed by Admin and activated.${adminNote ? ` Note: ${adminNote}` : ""}`
          : `Your SadaPay payment request (TID: ${reqData.tid}) could not be approved.${adminNote ? ` Reason: ${adminNote}` : ""}`,
        read: false,
        createdAt: now
      }).catch(() => {});
    }

    await writeLog(req.admin, `PAYMENT_${nextStatus}`, "payment_request", id, `${reqData.planId} Rs.${reqData.amount} TID:${reqData.tid}`);
    res.json({ ok: true, status: nextStatus, adminNote });
  } catch (e) {
    console.error("admin payment action error:", e);
    res.status(500).json({ error: "Could not update payment request." });
  }
});

// ---------- Verified Local Shops, Products CRUD, Resellers & Partners ----------
const SHOPS_COLLECTION = "shops";
const SHOP_PRODUCTS_COLLECTION = "shop_products";
const SHOP_MEDIA_COLLECTION = "shop_media";
const SHOP_PRO_REQUESTS_COLLECTION = "shop_pro_requests";
const PARTNERS_COLLECTION = "partners";
const RESELLERS_COLLECTION = "resellers";
const COMMISSIONS_COLLECTION = "referral_commissions";

async function notifyAdminSecurityAlert({ type, title, message }) {
  try {
    const ownerSnap = await adminDb.doc("website_settings/owner").get();
    const ownerUid = ownerSnap.exists ? String(ownerSnap.data()?.uid || "") : "";
    if (!ownerUid) return;
    await adminDb.collection("notifications").add({
      uid: ownerUid,
      type: String(type || "ADMIN_SECURITY_ALERT"),
      title: String(title || "Security Alert").slice(0, 120),
      message: String(message || "").slice(0, 400),
      read: false,
      createdAt: Timestamp.now()
    });
  } catch { /* non-fatal */ }
}

async function isPayoutWalletTaken(uid, payoutNumber) {
  if (!payoutNumber) return false;
  const [rSnap, pSnap] = await Promise.all([
    adminDb.collection(RESELLERS_COLLECTION).where("payoutNumber", "==", payoutNumber).limit(5).get(),
    adminDb.collection(PARTNERS_COLLECTION).where("payoutNumber", "==", payoutNumber).limit(5).get()
  ]);
  const rDup = rSnap.docs.some(d => d.id !== uid);
  const pDup = pSnap.docs.some(d => (d.data()?.uid || d.id) !== uid);
  return rDup || pDup;
}

const SHOP_REVIEWS_COLLECTION = "shop_reviews";

const SHOP_CATEGORIES = new Set([
  "Mobile & Electronics", "Clothing & Fashion", "Grocery & General", "Food & Bakery",
  "Pharmacy & Health", "Bikes & Auto", "Books & Stationery", "Home & Hardware",
  "Beauty & Salon", "Agriculture & Livestock", "Services & Repair",
  "Mobile & Tech", "Clothes & Fashion", "Electronics & Repair", "Hardware & Tools",
  "Stationery & Books", "Bakery & Food", "Auto & Bike Parts", "Jewellery & Watches",
  "Home & Furniture", "Agriculture & Seeds", "Other"
]);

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

async function saveShopMediaImage(ownerUid, dataUrl) {
  const parsed = parsePaymentDataUrl(dataUrl);
  if (!parsed) return { error: "Only JPG, PNG, or WebP images are allowed." };
  if (parsed.buffer.length > 1.8 * 1024 * 1024) {
    return { error: "Image is too large (max 1.8 MB). Please use a smaller photo." };
  }
  const format = detectImageFormatFromMagic(parsed.buffer);
  if (!format) return { error: "Invalid image file content. Please upload a real JPG, PNG, or WebP image." };
  const mediaId = `med_${randomBytes(10).toString("hex")}`;
  await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${mediaId}`).set({
    ownerUid,
    mimeType: format.mimeType,
    base64: parsed.base64,
    sizeBytes: parsed.buffer.length,
    createdAt: Timestamp.now()
  });
  return { mediaId, url: `/api/public/media/${mediaId}` };
}

function cleanMoneySetting(raw, fallback, maxVal) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(maxVal, n);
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

function serializeShop(id, d, includePrivate = false) {
  const cfg = extractShopCheckoutConfig(d);
  const out = {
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
    createdAt: toMs(d.createdAt),
    updatedAt: toMs(d.updatedAt)
  };
  return out;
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

function serializeProduct(id, d) {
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
    createdAt: toMs(d.createdAt),
    updatedAt: toMs(d.updatedAt)
  };
}

async function generateUniqueReferralCode(nameSeed = "") {
  const cleanSeed = String(nameSeed || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4) || "WM";
  for (let i = 0; i < 6; i++) {
    const suffix = randomBytes(2).toString("hex").toUpperCase();
    const candidate = `WM-${cleanSeed}${suffix}`;
    const snap = await adminDb.collection(RESELLERS_COLLECTION).where("code", "==", candidate).limit(1).get();
    if (snap.empty) return candidate;
  }
  return `WM-${randomBytes(3).toString("hex").toUpperCase()}`;
}

async function generateUniquePartnerCode(nameSeed = "") {
  const cleanSeed = String(nameSeed || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "PT";
  for (let i = 0; i < 6; i++) {
    const suffix = randomBytes(2).toString("hex").toUpperCase();
    const candidate = `WM-P${cleanSeed}${suffix}`;
    const snap = await adminDb.collection(PARTNERS_COLLECTION).where("partnerCode", "==", candidate).limit(1).get();
    if (snap.empty) return candidate;
  }
  return `WM-P${randomBytes(3).toString("hex").toUpperCase()}`;
}

async function createShopReferralCommission({ shopId, shopData, kind, amount, description }) {
  const code = normalizeReferralCode(shopData.referralCodeUsed);
  if (!code) return;
  const rSnap = await adminDb.collection(RESELLERS_COLLECTION).where("code", "==", code).limit(1).get();
  if (rSnap.empty) return;
  const resellerDoc = rSnap.docs[0];
  const reseller = resellerDoc.data();
  if (!reseller?.uid || reseller.uid === shopData.ownerUid) return; // Block self-referral
  const commId = `com_${shopId}_${kind}`;
  const existing = await adminDb.doc(`${COMMISSIONS_COLLECTION}/${commId}`).get();
  if (existing.exists) return;
  await adminDb.doc(`${COMMISSIONS_COLLECTION}/${commId}`).set({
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
    createdAt: Timestamp.now()
  });
}

// Public media endpoint (strict MIME allowlist + nosniff)
app.get("/api/public/media/:mediaId", async (req, res) => {
  try {
    const mediaId = String(req.params.mediaId || "");
    if (!postIdPattern.test(mediaId)) return res.status(400).send("Invalid media id");
    const snap = await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${mediaId}`).get();
    if (!snap.exists) return res.status(404).send("Not found");
    const media = snap.data();
    const mime = ["image/jpeg", "image/png", "image/webp"].includes(media.mimeType) ? media.mimeType : "image/jpeg";
    const buf = Buffer.from(String(media.base64 || ""), "base64");
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(buf);
  } catch (e) {
    console.error("public media error:", e);
    res.status(500).send("Unavailable");
  }
});

// Privacy-safe automatic buyer location fallback (no GPS popup required)
function isPrivateClientIp(ip) {
  const s = String(ip || "").trim().toLowerCase();
  if (!s) return true;
  if (s === "::1" || s === "127.0.0.1" || s === "localhost") return true;
  if (s.startsWith("::ffff:")) return isPrivateClientIp(s.slice(7));
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(s)) return true;
  if (s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe80:")) return true;
  return false;
}

app.get("/api/public/geo", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    // 1) Free zero-latency CDN / proxy geo headers
    const headerLat = req.get("cf-iplatitude") || req.get("x-vercel-ip-latitude") || "";
    const headerLng = req.get("cf-iplongitude") || req.get("x-vercel-ip-longitude") || "";
    const headerCity = req.get("cf-ipcity") || req.get("x-vercel-ip-city") || req.get("x-appengine-city") || "";
    const headerRegion = req.get("cf-region") || req.get("x-vercel-ip-country-region") || req.get("x-appengine-region") || "";
    let loc = normalizeDeliveryLocation({ lat: headerLat, lng: headerLng });
    if (!loc) {
      const appEngineLL = String(req.get("x-appengine-citylatlong") || "");
      const parts = appEngineLL.split(",");
      if (parts.length === 2) loc = normalizeDeliveryLocation({ lat: parts[0], lng: parts[1] });
    }
    const cleanCity = headerCity && headerCity !== "?" ? String(headerCity).slice(0, 60) : "";
    if (loc || cleanCity) {
      return res.json({
        ok: true,
        lat: loc ? loc.lat : null,
        lng: loc ? loc.lng : null,
        city: cleanCity,
        region: String(headerRegion || "").slice(0, 60),
        source: "auto"
      });
    }

    // 2) Fast HTTPS IP lookup fallback for non-Cloudflare hosts (never stores or logs IP)
    const fwd = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
    const rawIp = fwd || String(req.socket?.remoteAddress || "").trim();
    if (!isPrivateClientIp(rawIp)) {
      const resp = await fetch(`https://ipwho.is/${encodeURIComponent(rawIp)}`, {
        signal: AbortSignal.timeout(2500)
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (data && data.success !== false) {
          const ipLoc = normalizeDeliveryLocation({ lat: data.latitude, lng: data.longitude });
          const ipCity = String(data.city || "").trim().slice(0, 60);
          if (ipLoc || ipCity) {
            return res.json({
              ok: true,
              lat: ipLoc ? ipLoc.lat : null,
              lng: ipLoc ? ipLoc.lng : null,
              city: ipCity,
              region: String(data.region || "").trim().slice(0, 60),
              source: "auto"
            });
          }
        }
      }
    }
    return res.json({ ok: false, source: "none" });
  } catch {
    return res.json({ ok: false, source: "none" });
  }
});

// Public shops list
app.get("/api/public/shops", async (req, res) => {
  try {
    const city = String(req.query.city || "").trim().toLowerCase();
    const category = String(req.query.category || "").trim().toLowerCase();
    const search = String(req.query.search || "").trim().toLowerCase();
    const snap = await adminDb.collection(SHOPS_COLLECTION).limit(150).get();
    const shops = snap.docs
      .map(d => serializeShop(d.id, d.data(), false))
      .filter(s => s.status === "APPROVED")
      .filter(s => (!city || s.city.toLowerCase().includes(city)))
      .filter(s => (!category || s.category.toLowerCase() === category))
      .filter(s => (!search || `${s.name} ${s.category} ${s.city} ${s.area} ${s.description}`.toLowerCase().includes(search)))
      .sort((a, b) => {
        if (b.featured !== a.featured) return Number(b.featured) - Number(a.featured);
        if ((b.planTier === "PRO") !== (a.planTier === "PRO")) return Number(b.planTier === "PRO") - Number(a.planTier === "PRO");
        return b.createdAt - a.createdAt;
      });
    res.json({ ok: true, shops, categories: [...SHOP_CATEGORIES] });
  } catch (e) {
    console.error("public shops error:", e);
    res.json({ ok: true, shops: [], categories: [...SHOP_CATEGORIES] });
  }
});

// Public single shop + its products
app.get("/api/public/shops/:shopId", async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data();
    if (shopData.status !== "APPROVED") return res.status(404).json({ error: "Shop is not live yet." });
    const prodSnap = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(100).get();
    const products = prodSnap.docs
      .map(d => serializeProduct(d.id, attachShopToProduct(d.data(), shopData)))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, shop: serializeShop(shopId, shopData, false), products });
  } catch (e) {
    console.error("public shop detail error:", e);
    res.status(500).json({ error: "Could not load shop." });
  }
});

// Public products feed across approved shops
app.get("/api/public/products", async (req, res) => {
  try {
    const city = String(req.query.city || "").trim().toLowerCase();
    const search = String(req.query.search || "").trim().toLowerCase();
    const limitN = Math.min(60, Math.max(1, Number(req.query.limit) || 24));
    const [shopsSnap, prodsSnap] = await Promise.all([
      adminDb.collection(SHOPS_COLLECTION).limit(150).get(),
      adminDb.collection(SHOP_PRODUCTS_COLLECTION).limit(200).get()
    ]);
    const approvedShops = new Map();
    shopsSnap.docs.forEach(d => {
      const sd = d.data();
      if (sd.status === "APPROVED") approvedShops.set(d.id, sd);
    });
    const products = prodsSnap.docs
      .map(d => {
        const pd = d.data();
        const sd = approvedShops.get(pd.shopId);
        if (!sd) return null;
        return serializeProduct(d.id, attachShopToProduct(pd, sd));
      })
      .filter(Boolean)
      .filter(p => (!city || p.shopCity.toLowerCase().includes(city)))
      .filter(p => (!search || `${p.title} ${p.description} ${p.category} ${p.shopName} ${p.shopCity}`.toLowerCase().includes(search)))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limitN);
    res.json({ ok: true, products });
  } catch (e) {
    console.error("public products error:", e);
    res.json({ ok: true, products: [] });
  }
});

// Public partners & homepage marketplace snapshot
app.get("/api/public/partners", async (req, res) => {
  try {
    const city = String(req.query.city || "").trim().toLowerCase();
    const snap = await adminDb.collection(PARTNERS_COLLECTION).limit(100).get();
    const partners = snap.docs
      .map(d => {
        const m = d.data();
        return {
          id: d.id,
          role: m.role || "SAFE_HANDOVER",
          name: m.name || "",
          shopName: m.shopName || "",
          city: m.city || "",
          area: m.area || "",
          status: m.status || "PENDING_ADMIN",
          createdAt: toMs(m.createdAt)
        };
      })
      .filter(p => p.status === "APPROVED")
      .filter(p => (!city || p.city.toLowerCase().includes(city)))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, partners });
  } catch (e) {
    console.error("public partners error:", e);
    res.json({ ok: true, partners: [] });
  }
});

app.get("/api/public/home-marketplace", async (_req, res) => {
  try {
    const [shopsSnap, prodsSnap, partnersSnap] = await Promise.all([
      adminDb.collection(SHOPS_COLLECTION).limit(100).get(),
      adminDb.collection(SHOP_PRODUCTS_COLLECTION).limit(120).get(),
      adminDb.collection(PARTNERS_COLLECTION).limit(100).get()
    ]);
    const approvedMap = new Map();
    const shops = shopsSnap.docs
      .map(d => {
        const sd = d.data();
        if (sd.status === "APPROVED") approvedMap.set(d.id, sd);
        return serializeShop(d.id, sd, false);
      })
      .filter(s => s.status === "APPROVED")
      .sort((a, b) => (Number(b.featured) - Number(a.featured)) || (b.createdAt - a.createdAt));

    const products = prodsSnap.docs
      .map(d => {
        const pd = d.data();
        const sd = approvedMap.get(pd.shopId);
        if (!sd) return null;
        return serializeProduct(d.id, attachShopToProduct(pd, sd));
      })
      .filter(Boolean)
      .sort((a, b) => b.createdAt - a.createdAt);

    const partnerCount = partnersSnap.docs.filter(d => d.data().status === "APPROVED").length;
    res.json({
      ok: true,
      counts: { shops: shops.length, products: products.length, partners: partnerCount },
      shops: shops.slice(0, 4),
      products: products.slice(0, 4)
    });
  } catch (e) {
    console.error("home marketplace error:", e);
    res.json({ ok: true, counts: { shops: 0, products: 0, partners: 0 }, shops: [], products: [] });
  }
});

// Member: my shops CRUD
app.get("/api/my/shops", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection(SHOPS_COLLECTION).where("ownerUid", "==", uid).limit(20).get();
    const pendingSnap = await adminDb.collection(SHOP_PRO_REQUESTS_COLLECTION)
      .where("ownerUid", "==", uid)
      .where("status", "==", "PENDING_ADMIN")
      .limit(20)
      .get()
      .catch(() => ({ docs: [] }));
    const pendingByShop = new Map();
    for (const pd of pendingSnap.docs) {
      const p = pd.data() || {};
      if (p.shopId && !pendingByShop.has(p.shopId)) {
        pendingByShop.set(p.shopId, {
          id: pd.id,
          billingCycle: p.billingCycle || "MONTHLY",
          planLabel: p.planLabel || "Monthly Pro",
          amountPkr: Number(p.amountPkr) || 0,
          durationDays: Number(p.durationDays) || 30,
          paymentMethod: p.paymentMethod || "SadaPay",
          tid: p.tid || "",
          status: p.status || "PENDING_ADMIN",
          createdAt: toMs(p.createdAt)
        });
      }
    }
    const shops = snap.docs
      .map(d => ({
        ...serializeShop(d.id, d.data(), true),
        pendingProRequest: pendingByShop.get(d.id) || null
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, shops, categories: [...SHOP_CATEGORIES], proPlans: PRO_PLANS, manualAccount: MANUAL_PAYOUT_ACCOUNT });
  } catch (e) {
    console.error("my shops error:", e);
    res.status(500).json({ error: "Could not load your shops." });
  }
});

app.post("/api/shops", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const existing = await adminDb.collection(SHOPS_COLLECTION).where("ownerUid", "==", uid).limit(10).get();
    if (existing.size >= 5) {
      return res.status(400).json({ error: "You can manage up to 5 shops per account." });
    }
    const name = cleanText(req.body?.name, 2, 80);
    const category = SHOP_CATEGORIES.has(req.body?.category) ? req.body.category : "Other";
    const customCategory = category === "Other" ? (cleanText(req.body?.customCategory, 0, 60) || "") : "";
    const city = cleanText(req.body?.city, 2, 60);
    const area = cleanText(req.body?.area, 0, 100) || "";
    const whatsapp = normalizePkWhatsapp(req.body?.whatsapp);
    const timing = cleanText(req.body?.timing, 0, 80) || "9:00 AM – 9:00 PM";
    const description = cleanText(req.body?.description, 0, 600) || "";
    const isHandoverPoint = Boolean(req.body?.isHandoverPoint);
    const shopLocation = normalizeDeliveryLocation(req.body?.shopLocation);
    const referralCodeUsed = normalizeReferralCode(req.body?.referralCode);
    const cfg = extractShopCheckoutConfig({
      deliveryFee: req.body?.deliveryFee,
      freeDeliveryMin: req.body?.freeDeliveryMin,
      easypaisaNumber: cleanText(req.body?.easypaisaNumber, 0, 30) || "",
      easypaisaTitle: cleanText(req.body?.easypaisaTitle, 0, 80) || "",
      jazzcashNumber: cleanText(req.body?.jazzcashNumber, 0, 30) || "",
      jazzcashTitle: cleanText(req.body?.jazzcashTitle, 0, 80) || "",
      bankName: cleanText(req.body?.bankName, 0, 80) || "",
      bankAccountTitle: cleanText(req.body?.bankAccountTitle, 0, 80) || "",
      bankAccountNumber: cleanText(req.body?.bankAccountNumber, 0, 60) || "",
      paymentAccounts: req.body?.paymentAccounts
    });
    if (!name) return res.status(400).json({ error: "Please enter a valid Shop Name (2 to 80 characters)." });
    if (!city) return res.status(400).json({ error: "Please enter your City name (at least 2 characters)." });
    if (!whatsapp) {
      return res.status(400).json({ error: "Sahi Pakistani WhatsApp number likhein (e.g. 03001234567)." });
    }
    let coverMediaId = "";
    if (req.body?.coverImageDataUrl) {
      const saved = await saveShopMediaImage(uid, req.body.coverImageDataUrl);
      if (saved.error) return res.status(400).json({ error: saved.error });
      coverMediaId = saved.mediaId;
    }
    let logoMediaId = "";
    if (req.body?.logoImageDataUrl) {
      const savedLogo = await saveShopMediaImage(uid, req.body.logoImageDataUrl);
      if (savedLogo.error) return res.status(400).json({ error: `Shop logo: ${savedLogo.error}` });
      logoMediaId = savedLogo.mediaId;
    }
    const settingsSnap = await adminDb.doc("website_settings/public").get().catch(() => null);
    const autoApproveShops = Boolean(settingsSnap?.exists && settingsSnap.data()?.autoApproveShops === true);
    const shopId = `shop_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      ownerUid: uid,
      ownerName: String(req.authUser.displayName || "").slice(0, 100),
      ownerEmail: String(req.authUser.email || "").slice(0, 254),
      name, category, customCategory, city, area, whatsapp, timing, description,
      coverMediaId,
      logoMediaId,
      isHandoverPoint,
      ...(shopLocation ? { shopLocation } : {}),
      ...cfg,
      planTier: "FREE",
      featured: false,
      status: autoApproveShops ? "APPROVED" : "PENDING_ADMIN",
      ...(autoApproveShops ? { autoApproved: true, approvedAt: now } : {}),
      productCount: 0,
      ratingAvg: 0,
      ratingCount: 0,
      referralCodeUsed,
      adminNote: "",
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).set(record);
    if (autoApproveShops) {
      await addNotification({
        uid,
        type: "SHOP_APPROVED",
        title: `Shop Approved: ${name}`,
        message: "Your shop is now live on Wapas Mila Local Shops! Share it on WhatsApp and add more products anytime."
      }).catch(() => {});
      await writeLog({ email: "auto-approve-system" }, "SHOP_AUTO_APPROVED", "shop", shopId, name).catch(() => {});
    }
    res.status(201).json({ ok: true, shop: serializeShop(shopId, record, true) });
  } catch (e) {
    console.error("create shop error:", e);
    res.status(500).json({ error: "Could not create shop right now. Please try again." });
  }
});

app.put("/api/shops/:shopId", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const ref = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Shop not found." });
    const current = snap.data();
    if (current.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only edit your own shop." });
    }
    if (String(current.status || "").toUpperCase() !== "APPROVED") {
      return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
    }
    const name = cleanText(req.body?.name, 2, 80);
    const category = SHOP_CATEGORIES.has(req.body?.category) ? req.body.category : current.category;
    const customCategory = category === "Other"
      ? (req.body?.customCategory !== undefined ? (cleanText(req.body.customCategory, 0, 60) || "") : String(current.customCategory || "").slice(0, 60))
      : "";
    const city = cleanText(req.body?.city, 2, 60);
    const area = cleanText(req.body?.area, 0, 100) || "";
    const whatsapp = normalizePkWhatsapp(req.body?.whatsapp);
    const timing = cleanText(req.body?.timing, 0, 80) || "9:00 AM – 9:00 PM";
    const description = cleanText(req.body?.description, 0, 600) || "";
    const isHandoverPoint = Boolean(req.body?.isHandoverPoint);
    const shopLocation = req.body?.shopLocation !== undefined
      ? normalizeDeliveryLocation(req.body.shopLocation)
      : normalizeDeliveryLocation(current.shopLocation);
    if (!name) return res.status(400).json({ error: "Please enter a valid Shop Name (2 to 80 characters)." });
    if (!city) return res.status(400).json({ error: "Please enter your City name." });
    if (!whatsapp) {
      return res.status(400).json({ error: "Please enter a valid Pakistani WhatsApp number (e.g. 03001234567)." });
    }
    let coverMediaId = current.coverMediaId || "";
    if (req.body?.removeCover) {
      if (coverMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${coverMediaId}`).delete().catch(() => {});
      coverMediaId = "";
    } else if (req.body?.coverImageDataUrl) {
      const saved = await saveShopMediaImage(req.authUser.uid, req.body.coverImageDataUrl);
      if (saved.error) return res.status(400).json({ error: saved.error });
      if (coverMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${coverMediaId}`).delete().catch(() => {});
      coverMediaId = saved.mediaId;
    }
    let logoMediaId = current.logoMediaId || "";
    if (req.body?.removeLogo) {
      if (logoMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${logoMediaId}`).delete().catch(() => {});
      logoMediaId = "";
    } else if (req.body?.logoImageDataUrl) {
      const savedLogo = await saveShopMediaImage(req.authUser.uid, req.body.logoImageDataUrl);
      if (savedLogo.error) return res.status(400).json({ error: `Shop logo: ${savedLogo.error}` });
      if (logoMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${logoMediaId}`).delete().catch(() => {});
      logoMediaId = savedLogo.mediaId;
    }
    const cfg = extractShopCheckoutConfig({
      deliveryFee: req.body?.deliveryFee !== undefined ? req.body.deliveryFee : current.deliveryFee,
      freeDeliveryMin: req.body?.freeDeliveryMin !== undefined ? req.body.freeDeliveryMin : current.freeDeliveryMin,
      easypaisaNumber: req.body?.easypaisaNumber !== undefined ? (cleanText(req.body.easypaisaNumber, 0, 30) || "") : current.easypaisaNumber,
      easypaisaTitle: req.body?.easypaisaTitle !== undefined ? (cleanText(req.body.easypaisaTitle, 0, 80) || "") : current.easypaisaTitle,
      jazzcashNumber: req.body?.jazzcashNumber !== undefined ? (cleanText(req.body.jazzcashNumber, 0, 30) || "") : current.jazzcashNumber,
      jazzcashTitle: req.body?.jazzcashTitle !== undefined ? (cleanText(req.body.jazzcashTitle, 0, 80) || "") : current.jazzcashTitle,
      bankName: req.body?.bankName !== undefined ? (cleanText(req.body.bankName, 0, 80) || "") : current.bankName,
      bankAccountTitle: req.body?.bankAccountTitle !== undefined ? (cleanText(req.body.bankAccountTitle, 0, 80) || "") : current.bankAccountTitle,
      bankAccountNumber: req.body?.bankAccountNumber !== undefined ? (cleanText(req.body.bankAccountNumber, 0, 60) || "") : current.bankAccountNumber,
      paymentAccounts: req.body?.paymentAccounts !== undefined ? req.body.paymentAccounts : current.paymentAccounts
    });
    const patch = {
      name, category, customCategory, city, area, whatsapp, timing, description, isHandoverPoint,
      shopLocation: shopLocation || null,
      ...cfg,
      coverMediaId, logoMediaId, updatedAt: Timestamp.now()
    };
    await ref.update(patch);
    res.json({ ok: true, shop: serializeShop(shopId, { ...current, ...patch }, true) });
  } catch (e) {
    console.error("update shop error:", e);
    res.status(500).json({ error: "Could not update shop." });
  }
});

app.patch("/api/shops/:shopId/open", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const ref = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Shop not found." });
    const current = snap.data();
    if (current.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only update your own shop." });
    }
    if (String(current.status || "").toUpperCase() !== "APPROVED") {
      return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
    }
    const isOpen = req.body?.isOpen !== false;
    await ref.update({ isOpen, updatedAt: Timestamp.now() });
    res.json({ ok: true, isOpen });
  } catch (e) {
    console.error("shop open toggle error:", e);
    res.status(500).json({ error: "Could not update shop status." });
  }
});

app.delete("/api/shops/:shopId", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const ref = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Shop not found." });
    const current = snap.data();
    if (current.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only delete your own shop." });
    }
    const prodSnap = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(200).get();
    for (const pDoc of prodSnap.docs) {
      const pd = pDoc.data();
      if (pd.imageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${pd.imageMediaId}`).delete().catch(() => {});
      await pDoc.ref.delete().catch(() => {});
    }
    if (current.coverMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${current.coverMediaId}`).delete().catch(() => {});
    if (current.logoMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${current.logoMediaId}`).delete().catch(() => {});
    await ref.delete();
    res.json({ ok: true });
  } catch (e) {
    console.error("delete shop error:", e);
    res.status(500).json({ error: "Could not delete shop." });
  }
});

// Member: shop products CRUD
app.get("/api/my/shops/:shopId/products", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    if (shopSnap.data().ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "Access denied." });
    }
    const prodSnap = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(150).get();
    const products = prodSnap.docs
      .map(d => serializeProduct(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, products });
  } catch (e) {
    console.error("my shop products error:", e);
    res.status(500).json({ error: "Could not load products." });
  }
});

app.post("/api/shops/:shopId/products", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopRef = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data();
    if (shopData.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only add products to your own shop." });
    }
    if (String(shopData.status || "").toUpperCase() !== "APPROVED") {
      return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
    }
    const existingProds = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(105).get();
    const planState = getEffectivePlanState(shopData);
    if (planState.rawPlanTier === "PRO" && planState.isExpired) {
      await shopRef.update({
        planTier: "FREE",
        planExpiredAt: Timestamp.now(),
        updatedAt: Timestamp.now()
      }).catch(() => {});
    }
    const addCheck = canAddNewProduct(shopData, existingProds.size);
    if (!addCheck.allowed) {
      return res.status(402).json({
        error: addCheck.message,
        code: addCheck.code,
        planTier: addCheck.planTier,
        planExpired: addCheck.isExpired,
        maxProducts: addCheck.maxProducts,
        proPlans: PRO_PLANS,
        manualAccount: MANUAL_PAYOUT_ACCOUNT
      });
    }
    const title = cleanText(req.body?.title, 2, 100);
    const price = Math.round(Number(req.body?.price) || 0);
    const originalPrice = Math.max(0, Math.round(Number(req.body?.originalPrice) || 0));
    const category = SHOP_CATEGORIES.has(req.body?.category) ? req.body.category : (shopData.category || "Other");
    const stockCount = req.body?.stockCount !== undefined && req.body?.stockCount !== ""
      ? Math.max(0, Math.min(1000000, Math.floor(Number(req.body.stockCount) || 0)))
      : 10;
    const stockStatus = req.body?.stockStatus === "OUT_OF_STOCK" || stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK";
    const description = cleanText(req.body?.description, 0, 500) || "";
    const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(req.body?.resellerBonus) || 0)));
    if (!title || price <= 0 || price > 100000000) {
      return res.status(400).json({ error: "Please enter a valid product title and price (PKR)." });
    }
    let imageMediaId = "";
    let originalImageMediaId = "";
    if (req.body?.imageDataUrl) {
      const saved = await saveShopMediaImage(req.authUser.uid, req.body.imageDataUrl);
      if (saved.error) return res.status(400).json({ error: saved.error });
      imageMediaId = saved.mediaId;
    }
    if (req.body?.originalImageDataUrl && req.body.originalImageDataUrl !== req.body.imageDataUrl) {
      const savedOrig = await saveShopMediaImage(req.authUser.uid, req.body.originalImageDataUrl);
      if (!savedOrig.error && savedOrig.mediaId) originalImageMediaId = savedOrig.mediaId;
    } else if (imageMediaId) {
      originalImageMediaId = imageMediaId;
    }
    const extraImageMediaIds = [];
    if (Array.isArray(req.body?.extraImageDataUrls)) {
      for (const extraDataUrl of req.body.extraImageDataUrls.slice(0, 2)) {
        if (!extraDataUrl) continue;
        const savedExtra = await saveShopMediaImage(req.authUser.uid, extraDataUrl);
        if (savedExtra.error) return res.status(400).json({ error: savedExtra.error });
        if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
      }
    }
    const specs = sanitizeProductSpecs(req.body?.specs);
    const productId = `prd_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      shopId,
      ownerUid: req.authUser.uid,
      title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
      specs,
      imageMediaId,
      extraImageMediaIds,
      originalImageMediaId,
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`).set(record);
    await shopRef.update({ productCount: existingProds.size + 1, updatedAt: now });
    res.status(201).json({ ok: true, product: serializeProduct(productId, record) });
  } catch (e) {
    console.error("create product error:", e);
    res.status(500).json({ error: "Could not add product." });
  }
});

app.put("/api/products/:productId", requireSignedIn, async (req, res) => {
  try {
    const productId = String(req.params.productId || "");
    if (!postIdPattern.test(productId)) return res.status(400).json({ error: "Invalid product id." });
    const ref = adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Product not found." });
    const current = snap.data();
    if (current.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only edit your own products." });
    }
    if (current.shopId) {
      const parentShopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${current.shopId}`).get();
      const parentShop = parentShopSnap.exists ? parentShopSnap.data() : null;
      if (!parentShop || String(parentShop.status || "").toUpperCase() !== "APPROVED") {
        return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
      }
    }
    const title = cleanText(req.body?.title, 2, 100);
    const price = Math.round(Number(req.body?.price) || 0);
    const originalPrice = Math.max(0, Math.round(Number(req.body?.originalPrice) || 0));
    const category = SHOP_CATEGORIES.has(req.body?.category) ? req.body.category : current.category;
    const stockCount = req.body?.stockCount !== undefined && req.body?.stockCount !== ""
      ? Math.max(0, Math.min(1000000, Math.floor(Number(req.body.stockCount) || 0)))
      : (Number(current.stockCount) || 0);
    const stockStatus = req.body?.stockStatus === "OUT_OF_STOCK" ? "OUT_OF_STOCK" : (req.body?.stockCount !== undefined && stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK");
    const description = cleanText(req.body?.description, 0, 500) || "";
    const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(req.body?.resellerBonus) || 0)));
    if (!title || price <= 0 || price > 100000000) {
      return res.status(400).json({ error: "Please enter a valid product title and price." });
    }
    let imageMediaId = current.imageMediaId || "";
    let originalImageMediaId = current.originalImageMediaId || "";
    if (req.body?.removeImage) {
      if (imageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).delete().catch(() => {});
      if (originalImageMediaId && originalImageMediaId !== imageMediaId) {
        await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${originalImageMediaId}`).delete().catch(() => {});
      }
      imageMediaId = "";
      originalImageMediaId = "";
    } else if (req.body?.imageDataUrl) {
      const saved = await saveShopMediaImage(req.authUser.uid, req.body.imageDataUrl);
      if (saved.error) return res.status(400).json({ error: saved.error });
      if (imageMediaId && imageMediaId !== originalImageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).delete().catch(() => {});
      imageMediaId = saved.mediaId;
    }
    const prevExtraIds = Array.isArray(current.extraImageMediaIds)
      ? current.extraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean).slice(0, 2)
      : [];
    let extraImageMediaIds = [...prevExtraIds];
    if (Array.isArray(req.body?.keepExtraImageMediaIds)) {
      const keepSet = new Set(req.body.keepExtraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean));
      for (const oldId of prevExtraIds) {
        if (!keepSet.has(oldId)) {
          await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${oldId}`).delete().catch(() => {});
        }
      }
      extraImageMediaIds = prevExtraIds.filter(oldId => keepSet.has(oldId));
    }
    if (Array.isArray(req.body?.extraImageDataUrls)) {
      for (const extraDataUrl of req.body.extraImageDataUrls) {
        if (extraImageMediaIds.length >= 2) break;
        if (!extraDataUrl) continue;
        const savedExtra = await saveShopMediaImage(req.authUser.uid, extraDataUrl);
        if (savedExtra.error) return res.status(400).json({ error: savedExtra.error });
        if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
      }
    }
    const specs = req.body?.specs !== undefined ? sanitizeProductSpecs(req.body.specs) : sanitizeProductSpecs(current.specs);
    const patch = {
      title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
      specs,
      imageMediaId, extraImageMediaIds: extraImageMediaIds.slice(0, 2), originalImageMediaId, updatedAt: Timestamp.now()
    };
    await ref.update(patch);
    res.json({ ok: true, product: serializeProduct(productId, { ...current, ...patch }) });
  } catch (e) {
    console.error("update product error:", e);
    res.status(500).json({ error: "Could not update product." });
  }
});

app.delete("/api/products/:productId", requireSignedIn, async (req, res) => {
  try {
    const productId = String(req.params.productId || "");
    if (!postIdPattern.test(productId)) return res.status(400).json({ error: "Invalid product id." });
    const ref = adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Product not found." });
    const current = snap.data();
    if (current.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "You can only delete your own products." });
    }
    if (current.shopId) {
      const parentShopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${current.shopId}`).get();
      const parentShop = parentShopSnap.exists ? parentShopSnap.data() : null;
      if (!parentShop || String(parentShop.status || "").toUpperCase() !== "APPROVED") {
        return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
      }
    }
    if (current.imageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${current.imageMediaId}`).delete().catch(() => {});
    if (Array.isArray(current.extraImageMediaIds)) {
      for (const extraId of current.extraImageMediaIds) {
        if (extraId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${extraId}`).delete().catch(() => {});
      }
    }
    await ref.delete();
    if (current.shopId) {
      const remaining = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", current.shopId).limit(150).get();
      await adminDb.doc(`${SHOPS_COLLECTION}/${current.shopId}`).update({ productCount: remaining.size, updatedAt: Timestamp.now() }).catch(() => {});
    }
    res.json({ ok: true });
  } catch (e) {
    console.error("delete product error:", e);
    res.status(500).json({ error: "Could not delete product." });
  }
});

const RESELLER_LINKS_COLLECTION = "reseller_links";
const RESELLER_WITHDRAWALS_COLLECTION = "reseller_withdrawals";
const MIN_WITHDRAWAL_PKR = 500;
const PAYOUT_METHODS = new Set(["EASYPAISA", "JAZZCASH"]);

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
    return {
      number: current.number,
      name: current.name,
      bonusPct: current.bonusPct,
      nextName: "",
      nextBonusPct: 0,
      progressPct: 100,
      ordersRemaining: 0,
      deliveredOrders: count,
      currentThreshold: current.minOrders,
      nextThreshold: current.minOrders
    };
  }
  const span = Math.max(1, next.minOrders - current.minOrders);
  const doneInTier = Math.max(0, count - current.minOrders);
  return {
    number: current.number,
    name: current.name,
    bonusPct: current.bonusPct,
    nextName: next.name,
    nextBonusPct: next.bonusPct,
    progressPct: Math.min(100, Math.round((doneInTier / span) * 100)),
    ordersRemaining: Math.max(0, next.minOrders - count),
    deliveredOrders: count,
    currentThreshold: current.minOrders,
    nextThreshold: next.minOrders
  };
}

function pktDayBounds(nowMs = Date.now()) {
  const PKT_OFFSET = 5 * 60 * 60 * 1000;
  const shifted = new Date(nowMs + PKT_OFFSET);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  const todayStart = Date.UTC(y, m, d) - PKT_OFFSET;
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const monthStart = Date.UTC(y, m, 1) - PKT_OFFSET;
  return { todayStart, yesterdayStart, monthStart };
}

async function computeResellerWallet(uid, clickCount = 0) {
  const [commSnap, wSnap, linksSnap] = await Promise.all([
    adminDb.collection(COMMISSIONS_COLLECTION).where("resellerUid", "==", uid).limit(300).get(),
    adminDb.collection(RESELLER_WITHDRAWALS_COLLECTION).where("resellerUid", "==", uid).limit(150).get(),
    adminDb.collection(RESELLER_LINKS_COLLECTION).where("resellerUid", "==", uid).limit(200).get()
  ]);
  const commissions = commSnap.docs
    .map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt), approvedAt: toMs(d.data().approvedAt) }))
    .sort((a, b) => b.createdAt - a.createdAt);
  const withdrawals = wSnap.docs
    .map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt), paidAt: toMs(d.data().paidAt) }))
    .sort((a, b) => b.createdAt - a.createdAt);
  const links = linksSnap.docs
    .map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt), updatedAt: toMs(d.data().updatedAt) }))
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
  const todayEarnings = activeComms
    .filter(c => commTime(c) >= todayStart)
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const yesterdayEarnings = activeComms
    .filter(c => commTime(c) >= yesterdayStart && commTime(c) < todayStart)
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const monthEarnings = activeComms
    .filter(c => commTime(c) >= monthStart)
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const todayVsYesterdayPct = yesterdayEarnings > 0
    ? Math.round(((todayEarnings - yesterdayEarnings) / yesterdayEarnings) * 100)
    : (todayEarnings > 0 ? 100 : 0);

  const level = computeResellerLevel(deliveredOrders);

  return {
    commissions,
    withdrawals,
    links,
    level,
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
      number: current.number,
      name: current.name,
      shortName: current.shortName,
      nextName: "",
      progressPct: 100,
      shopsRemaining: 0,
      totalShops: count,
      currentThreshold: current.minShops,
      nextThreshold: current.minShops
    };
  }
  const span = Math.max(1, next.minShops - current.minShops);
  const doneInTier = Math.max(0, count - current.minShops);
  return {
    number: current.number,
    name: current.name,
    shortName: current.shortName,
    nextName: next.shortName,
    progressPct: Math.min(100, Math.round((doneInTier / span) * 100)),
    shopsRemaining: Math.max(0, next.minShops - count),
    totalShops: count,
    currentThreshold: current.minShops,
    nextThreshold: next.minShops
  };
}

async function findApprovedPartnerByCode(rawCode) {
  const code = normalizeReferralCode(rawCode);
  if (!code) return null;
  const snap = await adminDb.collection(PARTNERS_COLLECTION).where("partnerCode", "==", code).limit(1).get();
  if (snap.empty) return null;
  const doc = snap.docs[0];
  const data = doc.data() || {};
  if (data.status !== "APPROVED" || !data.uid) return null;
  return { id: doc.id, ...data };
}

async function creditPartnerCommission({ commId, partnerCode, excludeUid = "", kind, amount, status = "APPROVED", description = "", shopId = "", shopName = "", resellerUid = "", resellerName = "", orderId = "", orderCode = "" }) {
  const amt = Math.round(Number(amount) || 0);
  if (!commId || amt <= 0) return null;
  const partner = await findApprovedPartnerByCode(partnerCode);
  if (!partner || (excludeUid && partner.uid === excludeUid)) return null;
  const ref = adminDb.doc(`${PARTNER_COMMISSIONS_COLLECTION}/${commId}`);
  const existing = await ref.get();
  if (existing.exists) return existing.data();
  const now = Timestamp.now();
  const rec = {
    partnerUid: partner.uid,
    partnerId: partner.id,
    partnerCode: partner.partnerCode,
    kind,
    amount: amt,
    status,
    description: String(description || "").slice(0, 200),
    shopId: String(shopId || ""),
    shopName: String(shopName || "").slice(0, 100),
    resellerUid: String(resellerUid || ""),
    resellerName: String(resellerName || "").slice(0, 100),
    orderId: String(orderId || ""),
    orderCode: String(orderCode || ""),
    createdAt: now,
    ...(status === "APPROVED" ? { approvedAt: now } : {})
  };
  await ref.set(rec);
  return rec;
}

async function computePartnerWallet(uid) {
  const [commSnap, wSnap] = await Promise.all([
    adminDb.collection(PARTNER_COMMISSIONS_COLLECTION).where("partnerUid", "==", uid).limit(300).get(),
    adminDb.collection(PARTNER_WITHDRAWALS_COLLECTION).where("partnerUid", "==", uid).limit(150).get()
  ]);
  const commissions = commSnap.docs
    .map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt), approvedAt: toMs(d.data().approvedAt) }))
    .sort((a, b) => b.createdAt - a.createdAt);
  const withdrawals = wSnap.docs
    .map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt), paidAt: toMs(d.data().paidAt) }))
    .sort((a, b) => b.createdAt - a.createdAt);

  const isDeducted = c => c.status === "CANCELLED" || c.status === "REJECTED" || c.status === "RETURNED";
  const pendingEarnings = commissions
    .filter(c => c.status === "PENDING")
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const approvedEarned = commissions
    .filter(c => c.status === "APPROVED" || c.status === "PAID")
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const withdrawnPaid = withdrawals
    .filter(w => w.status === "PAID")
    .reduce((s, w) => s + Math.max(0, Number(w.amount) || 0), 0);
  const reservedWithdrawals = withdrawals
    .filter(w => w.status === "PENDING_ADMIN" || w.status === "APPROVED")
    .reduce((s, w) => s + Math.max(0, Number(w.amount) || 0), 0);
  const availableBalance = Math.max(0, approvedEarned - withdrawnPaid - reservedWithdrawals);

  const { todayStart, monthStart } = pktDayBounds();
  const activeComms = commissions.filter(c => !isDeducted(c));
  const commTime = c => Number(c.approvedAt || c.createdAt || 0);
  const todayEarnings = activeComms
    .filter(c => commTime(c) >= todayStart)
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const monthEarnings = activeComms
    .filter(c => commTime(c) >= monthStart)
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);

  const fromShops = activeComms
    .filter(c => c.kind === "SHOP_MONTHLY")
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const fromDeals = activeComms
    .filter(c => c.kind === "DEAL_BONUS")
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);
  const fromTeam = activeComms
    .filter(c => c.kind === "TEAM_SHARE")
    .reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0);

  return {
    commissions,
    withdrawals,
    wallet: {
      minWithdraw: MIN_WITHDRAWAL_PKR,
      todayEarnings,
      monthEarnings,
      pendingEarnings,
      paidEarnings: approvedEarned,
      availableBalance,
      reservedWithdrawals,
      totalWithdrawn: withdrawnPaid,
      fromShops,
      fromDeals,
      fromTeam
    }
  };
}


// ---------- Shared User Notifications Bell API (Shops, Resellers, Partners & Members) ----------
app.get("/api/my/notifications", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection("notifications")
      .where("uid", "==", uid)
      .limit(40)
      .get();
    const notifications = snap.docs
      .map(d => {
        const data = d.data() || {};
        return {
          id: d.id,
          type: String(data.type || "UPDATE"),
          title: String(data.title || "Update").slice(0, 140),
          message: String(data.message || "").slice(0, 420),
          read: Boolean(data.read),
          createdAt: toMs(data.createdAt),
          readAt: toMs(data.readAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const unreadCount = notifications.filter(n => !n.read).length;
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, notifications, unreadCount });
  } catch (e) {
    console.error("my/notifications error:", e);
    res.status(500).json({ error: "Could not load notifications." });
  }
});

app.post("/api/my/notifications/read-all", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const requestedIds = Array.isArray(req.body?.ids)
      ? req.body.ids.map(v => String(v || "").trim()).filter(v => postIdPattern.test(v)).slice(0, 40)
      : null;
    const now = Timestamp.now();
    let updated = 0;

    if (requestedIds && requestedIds.length) {
      await Promise.all(requestedIds.map(async id => {
        const ref = adminDb.doc(`notifications/${id}`);
        const snap = await ref.get();
        if (!snap.exists || !ownsNotification(snap.data(), uid)) return;
        if (!snap.data().read) {
          await ref.update({ read: true, readAt: now });
          updated++;
        }
      }));
    } else {
      const snap = await adminDb.collection("notifications")
        .where("uid", "==", uid)
        .limit(40)
        .get();
      const unreadDocs = snap.docs.filter(d => !d.data()?.read);
      await Promise.all(unreadDocs.map(d => d.ref.update({ read: true, readAt: now })));
      updated = unreadDocs.length;
    }

    res.json({ ok: true, updated });
  } catch (e) {
    console.error("my/notifications/read-all error:", e);
    res.status(500).json({ error: "Could not mark notifications as read." });
  }
});

// Reseller & Partner endpoints
app.get("/api/my/partner-status", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const [resSnap, partSnap] = await Promise.all([
      adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`).get(),
      adminDb.collection(PARTNERS_COLLECTION).where("uid", "==", uid).limit(5).get()
    ]);
    const resellerRaw = resSnap.exists ? resSnap.data() : null;
    const walletData = await computeResellerWallet(uid, resellerRaw?.clickCount || 0);
    let resellerCode = resellerRaw?.code || "";
    if (resellerRaw && !resellerCode) {
      resellerCode = await generateUniqueReferralCode(resellerRaw.displayName || "WM");
      await adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`).update({ code: resellerCode }).catch(() => {});
    }
    const resellerStatus = resellerRaw
      ? (resellerRaw.status === "ACTIVE" ? "APPROVED" : (resellerRaw.status || "PENDING_ADMIN"))
      : "";
    const reseller = resellerRaw ? {
      ...resellerRaw,
      code: resellerCode,
      // Treat legacy ACTIVE accounts as APPROVED for backward compatibility
      status: resellerStatus,
      referralLinkPath: resellerStatus === "APPROVED" && resellerCode ? `/shops.html?ref=${encodeURIComponent(resellerCode)}` : "",
      shopInvitePath: resellerStatus === "APPROVED" && resellerCode ? `/shop-manager.html?ref=${encodeURIComponent(resellerCode)}` : "",
      createdAt: toMs(resellerRaw.createdAt),
      updatedAt: toMs(resellerRaw.updatedAt)
    } : null;
    let partner = null;
    if (!partSnap.empty) {
      const pDoc = partSnap.docs[0];
      const pData = pDoc.data();
      let partnerCode = pData.partnerCode || "";
      if (pData.status === "APPROVED" && !partnerCode) {
        partnerCode = await generateUniquePartnerCode(pData.shopName || pData.name || "PT");
        await pDoc.ref.update({ partnerCode }).catch(() => {});
      }
      partner = {
        id: pDoc.id,
        ...pData,
        partnerCode,
        referralLinkPath: pData.status === "APPROVED" && partnerCode ? `/shops.html?ref=${encodeURIComponent(partnerCode)}` : "",
        shopInvitePath: pData.status === "APPROVED" && partnerCode ? `/shop-manager.html?ref=${encodeURIComponent(partnerCode)}` : "",
        directoryLinkPath: pData.status === "APPROVED" ? `/partners.html?partner=${encodeURIComponent(pDoc.id)}` : "",
        createdAt: toMs(pData.createdAt),
        updatedAt: toMs(pData.updatedAt)
      };
    }
    let referredShops = [];
    if (reseller?.code) {
      const rs = await adminDb.collection(SHOPS_COLLECTION).where("referralCodeUsed", "==", reseller.code).limit(50).get();
      referredShops = rs.docs.map(d => ({ id: d.id, name: d.data().name, city: d.data().city, planTier: d.data().planTier || "FREE", status: d.data().status }));
    }
    res.json({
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
    console.error("partner status error:", e);
    res.status(500).json({ error: "Could not load partner details." });
  }
});

const resellerJoinLimiter = rateLimit(10, 60 * 60 * 1000, "reseller-join");
app.post("/api/resellers/join", resellerJoinLimiter, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const fullName = cleanText(req.body?.fullName, 2, 80) || cleanText(req.authUser.displayName, 2, 80);
    const phone = normalizePkWhatsapp(req.body?.phone || req.body?.payoutNumber);
    const city = cleanText(req.body?.city, 2, 60);
    const area = cleanText(req.body?.area, 0, 100) || "";
    const payoutMethodRaw = String(req.body?.payoutMethod || "EASYPAISA").toUpperCase();
    if (!PAYOUT_METHODS.has(payoutMethodRaw)) {
      return res.status(400).json({ error: "Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai." });
    }
    const payoutMethod = payoutMethodRaw;
    const payoutTitle = cleanText(req.body?.payoutTitle, 2, 80) || fullName;
    const payoutNumberRaw = cleanText(req.body?.payoutNumber, 6, 60) || "";
    const payoutNumber = normalizePkWhatsapp(payoutNumberRaw);
    const promotionChannel = cleanText(req.body?.promotionChannel, 0, 80) || "";
    const note = cleanText(req.body?.note, 0, 500) || "";
    const partnerCodeInput = normalizeReferralCode(req.body?.partnerCode || req.body?.referralCode || "");

    if (!fullName || !city) {
      return res.status(400).json({ error: "Apna poora naam aur shehar likhein." });
    }
    if (!phone) {
      return res.status(400).json({ error: "Sahi WhatsApp number likhein (e.g. 03001234567)." });
    }
    if (!payoutNumber) {
      return res.status(400).json({ error: "Sahi Easypaisa ya JazzCash number likhein (e.g. 03001234567)." });
    }

    // Anti-fraud: one payout wallet per unique account across BOTH Resellers and Partners
    if (await isPayoutWalletTaken(uid, payoutNumber)) {
      return res.status(409).json({ error: "Yeh Easypaisa/JazzCash number pehle se kisi aur account par laga hua hai." });
    }

    const ref = adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`);
    const existing = await ref.get();
    const curr = existing.exists ? existing.data() : null;

    const now = Timestamp.now();
    if (existing.exists) {
      const walletChanged = shouldHoldPayoutOnWalletChange(curr.payoutNumber, payoutNumber);
      const currentStatus = curr.status === "ACTIVE" ? "APPROVED" : (curr.status || "PENDING_ADMIN");
      const nextStatus = currentStatus === "REJECTED" ? "PENDING_ADMIN" : (walletChanged ? "PENDING_ADMIN" : currentStatus);
      const patch = {
        displayName: fullName,
        phone,
        city,
        area,
        payoutMethod,
        payoutTitle,
        payoutNumber,
        promotionChannel,
        note,
        ...((!curr.referredByPartnerCode && partnerCodeInput) ? { referredByPartnerCode: partnerCodeInput } : {}),
        ...(walletChanged ? { payoutHold: true, payoutHoldReason: "WALLET_CHANGED", walletChangedAt: now } : {}),
        status: nextStatus,
        updatedAt: now
      };
      await ref.update(patch);
      if (walletChanged) {
        await notifyAdminSecurityAlert({
          type: "ADMIN_WALLET_CHANGED",
          title: "Reseller Wallet Badla Gaya — Check Zaroori",
          message: `${fullName} (${curr.code || uid}) ne apna payout number badal kar ${payoutNumber} kiya hai. Payout rok diya gaya hai.`
        });
      }
      return res.json({ ok: true, reseller: { ...curr, ...patch, createdAt: toMs(curr.createdAt), updatedAt: toMs(now) } });
    }
    const code = await generateUniqueReferralCode(fullName);
    const record = {
      uid,
      displayName: fullName,
      email: String(req.authUser.email || "").slice(0, 254),
      phone,
      city,
      area,
      payoutMethod,
      payoutTitle,
      payoutNumber,
      promotionChannel,
      note,
      code,
      referredByPartnerCode: partnerCodeInput,
      payoutHold: false,
      payoutHoldReason: "",
      status: "PENDING_ADMIN",
      adminNote: "",
      createdAt: now,
      updatedAt: now
    };
    await ref.set(record);
    res.status(201).json({ ok: true, reseller: { ...record, createdAt: toMs(now), updatedAt: toMs(now) } });
  } catch (e) {
    console.error("reseller join error:", e);
    res.status(500).json({ error: "Could not submit reseller application." });
  }
});

// Approved Reseller Workspace (Live Catalog + Shared Links + Wallet + Withdrawals)
app.get("/api/reseller/workspace", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const resSnap = await adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`).get();
    if (!resSnap.exists) {
      return res.json({ ok: true, approved: false, status: "NOT_APPLIED", minWithdraw: MIN_WITHDRAWAL_PKR });
    }
    const r = resSnap.data();
    const status = r.status === "ACTIVE" ? "APPROVED" : (r.status || "PENDING_ADMIN");
    if (status !== "APPROVED") {
      return res.json({
        ok: true,
        approved: false,
        status,
        adminNote: r.adminNote || "",
        minWithdraw: MIN_WITHDRAWAL_PKR
      });
    }
    const [walletData, shopsSnap, prodsSnap, referredSnap, shopWalletsSnap] = await Promise.all([
      computeResellerWallet(uid, r.clickCount || 0),
      adminDb.collection(SHOPS_COLLECTION).limit(150).get(),
      adminDb.collection(SHOP_PRODUCTS_COLLECTION).limit(200).get(),
      adminDb.collection(SHOPS_COLLECTION).where("referralCodeUsed", "==", r.code).limit(50).get(),
      adminDb.collection(SHOP_WALLETS_COLLECTION).limit(250).get().catch(() => ({ docs: [] }))
    ]);

    const resellerActiveShopIds = new Set();
    shopWalletsSnap.docs.forEach(d => {
      if (isShopWalletResellerActive(d.data())) resellerActiveShopIds.add(d.id);
    });

    const approvedShops = new Map();
    shopsSnap.docs.forEach(d => {
      const sd = d.data();
      if (sd.status === "APPROVED" && resellerActiveShopIds.has(d.id)) approvedShops.set(d.id, sd);
    });

    const activeLinks = walletData.links.filter(l => l && approvedShops.has(l.shopId));
    const linkByProd = new Map();
    activeLinks.forEach(l => linkByProd.set(l.productId, l));
    const prodImgById = new Map();
    const prodTitleById = new Map();
    prodsSnap.docs.forEach(d => {
      const pd = d.data() || {};
      if (pd.imageMediaId) prodImgById.set(d.id, `/api/public/media/${encodeURIComponent(pd.imageMediaId)}`);
      if (pd.title) prodTitleById.set(d.id, pd.title);
    });

    const soldCountByProd = new Map();
    walletData.links.forEach(l => {
      if (l.productId && Number(l.ordersCount) > 0) {
        soldCountByProd.set(l.productId, (soldCountByProd.get(l.productId) || 0) + Number(l.ordersCount));
      }
    });
    const enrichedCommissions = walletData.commissions.map(c => ({
      ...c,
      productTitle: c.productTitle || prodTitleById.get(c.productId) || "",
      productImageUrl: c.productImageUrl || prodImgById.get(c.productId) || ""
    }));

    const products = prodsSnap.docs
      .map(d => {
        const pd = d.data();
        const sd = approvedShops.get(pd.shopId);
        if (!sd || pd.stockStatus === "OUT_OF_STOCK") return null;
        const basePrice = Math.max(0, Math.round(Number(pd.price) || 0));
        const configuredBonus = Math.max(0, Math.round(Number(pd.resellerBonus) || 0));
        const estimatedCommission = configuredBonus > 0
          ? Math.min(configuredBonus, Math.round(basePrice * 0.5))
          : Math.min(2000, Math.max(20, Math.round(basePrice * 0.05)));
        const saved = linkByProd.get(d.id) || null;
        return {
          id: d.id,
          title: pd.title || "",
          category: pd.category || "Other",
          basePrice,
          originalPrice: Number(pd.originalPrice) || 0,
          resellerBonus: configuredBonus,
          estimatedCommission,
          soldCount: (soldCountByProd.get(d.id) || 0) + (Number(pd.soldCount) || 0),
          description: pd.description || "",
          imageUrl: pd.imageMediaId ? `/api/public/media/${encodeURIComponent(pd.imageMediaId)}` : "",
          shopId: pd.shopId,
          shopName: sd.name || "",
          shopCity: sd.city || "",
          shopWhatsapp: sd.whatsapp || "",
          shopRatingAvg: Number(sd.ratingAvg) || 0,
          savedLink: saved
        };
      })
      .filter(Boolean)
      .sort((a, b) => (b.soldCount - a.soldCount) || (Number(Boolean(b.savedLink)) - Number(Boolean(a.savedLink))) || (b.estimatedCommission - a.estimatedCommission));

    res.json({
      ok: true,
      approved: true,
      reseller: {
        ...r,
        status,
        referralLinkPath: `/shops.html?ref=${encodeURIComponent(r.code)}`,
        shopInvitePath: `/shop-manager.html?ref=${encodeURIComponent(r.code)}`,
        createdAt: toMs(r.createdAt),
        updatedAt: toMs(r.updatedAt)
      },
      level: walletData.level,
      wallet: walletData.wallet,
      products,
      links: activeLinks,
      commissions: enrichedCommissions,
      withdrawals: walletData.withdrawals,
      referredShops: referredSnap.docs.map(d => ({ id: d.id, name: d.data().name, city: d.data().city, planTier: d.data().planTier || "FREE", status: d.data().status }))
    });
  } catch (e) {
    console.error("reseller workspace error:", e);
    res.status(500).json({ error: "Could not load reseller workspace." });
  }
});

// Track referral link click (public, rate-limited, no login required)
const refClickLimiter = rateLimit(60, 60 * 1000, "reseller-click");
app.post("/api/public/reseller-click", refClickLimiter, async (req, res) => {
  try {
    const code = normalizeReferralCode(req.body?.code);
    if (!code || code.length < 3) return res.json({ ok: true, tracked: false });
    const snap = await adminDb.collection(RESELLERS_COLLECTION).where("code", "==", code).limit(1).get();
    if (snap.empty) return res.json({ ok: true, tracked: false });
    const docSnap = snap.docs[0];
    const data = docSnap.data() || {};
    const status = data.status === "ACTIVE" ? "APPROVED" : data.status;
    if (status !== "APPROVED") return res.json({ ok: true, tracked: false });
    const nextClicks = Math.max(0, Math.floor(Number(data.clickCount) || 0)) + 1;
    await docSnap.ref.update({ clickCount: nextClicks, lastClickAt: Timestamp.now() });
    res.json({ ok: true, tracked: true });
  } catch {
    res.json({ ok: true, tracked: false });
  }
});

// Save or update a product referral link with reseller's custom selling price
app.post("/api/reseller/links", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const resSnap = await adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`).get();
    if (!resSnap.exists) return res.status(403).json({ error: "Please apply as a reseller first." });
    const r = resSnap.data();
    const status = r.status === "ACTIVE" ? "APPROVED" : r.status;
    if (status !== "APPROVED") return res.status(403).json({ error: "Your reseller account must be approved by Admin first." });

    const productId = String(req.body?.productId || "");
    if (!postIdPattern.test(productId)) return res.status(400).json({ error: "Invalid product id." });
    const prodSnap = await adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`).get();
    if (!prodSnap.exists) return res.status(404).json({ error: "Product not found." });
    const prod = prodSnap.data();
    const [shopSnap, swSnap] = await Promise.all([
      adminDb.doc(`${SHOPS_COLLECTION}/${prod.shopId}`).get(),
      adminDb.doc(`${SHOP_WALLETS_COLLECTION}/${prod.shopId}`).get()
    ]);
    if (!shopSnap.exists || shopSnap.data().status !== "APPROVED") {
      return res.status(404).json({ error: "Shop is not currently live." });
    }
    if (!swSnap.exists || !isShopWalletResellerActive(swSnap.data())) {
      return res.status(403).json({ error: "This shop has not turned on Allow Resellers yet." });
    }
    const shop = shopSnap.data();
    const basePrice = Math.max(1, Math.round(Number(prod.price) || 0));
    const customPriceRaw = Math.round(Number(req.body?.customPrice) || basePrice);
    if (customPriceRaw < basePrice) {
      return res.status(400).json({ error: `Your custom price cannot be lower than the shop price (Rs. ${basePrice.toLocaleString()}).` });
    }
    if (customPriceRaw > basePrice * 3) {
      return res.status(400).json({ error: "Custom price is too high (max 3x base price to protect buyers)." });
    }
    const margin = customPriceRaw - basePrice;
    const linkId = `lnk_${uid.slice(0, 12)}_${productId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
    const ref = adminDb.doc(`${RESELLER_LINKS_COLLECTION}/${linkId}`);
    const existing = await ref.get();
    const now = Timestamp.now();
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
      ordersCount: existing.exists ? (Number(existing.data().ordersCount) || 0) : 0,
      totalSales: existing.exists ? (Number(existing.data().totalSales) || 0) : 0,
      createdAt: existing.exists ? existing.data().createdAt : now,
      updatedAt: now
    };
    await ref.set(record);
    res.status(existing.exists ? 200 : 201).json({ ok: true, link: { id: linkId, ...record, createdAt: toMs(record.createdAt), updatedAt: toMs(now) } });
  } catch (e) {
    console.error("save reseller link error:", e);
    res.status(500).json({ error: "Could not save product link." });
  }
});

app.delete("/api/reseller/links/:linkId", requireSignedIn, async (req, res) => {
  try {
    const linkId = String(req.params.linkId || "");
    if (!postIdPattern.test(linkId)) return res.status(400).json({ error: "Invalid link id." });
    const ref = adminDb.doc(`${RESELLER_LINKS_COLLECTION}/${linkId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Link not found." });
    if (snap.data().resellerUid !== req.authUser.uid) return res.status(403).json({ error: "Access denied." });
    await ref.delete();
    res.json({ ok: true });
  } catch (e) {
    console.error("delete reseller link error:", e);
    res.status(500).json({ error: "Could not remove link." });
  }
});

// Reseller withdrawal request (STRICT minimum Rs. 1,000 + server balance check)
const withdrawLimiter = rateLimit(8, 60 * 60 * 1000, "reseller-withdraw");
app.post("/api/reseller/withdrawals", withdrawLimiter, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const resSnap = await adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`).get();
    if (!resSnap.exists) return res.status(403).json({ error: "Reseller account not found." });
    const r = resSnap.data();
    const status = r.status === "ACTIVE" ? "APPROVED" : r.status;
    if (status !== "APPROVED") return res.status(403).json({ error: "Only approved resellers can request withdrawals." });
    if (r.payoutHold) return res.status(403).json({ error: "Wallet number badalne ki wajah se paisa ruka hua hai. Admin check ke baad khulega." });

    const amount = Math.round(Number(req.body?.amount) || 0);
    if (amount < MIN_WITHDRAWAL_PKR) {
      return res.status(400).json({ error: `Kam se kam withdrawal Rs. ${MIN_WITHDRAWAL_PKR.toLocaleString()} hai.` });
    }
    const reqMethod = req.body?.payoutMethod ? String(req.body.payoutMethod).toUpperCase() : "";
    if (reqMethod && !PAYOUT_METHODS.has(reqMethod)) {
      return res.status(400).json({ error: "Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai." });
    }
    const savedMethod = PAYOUT_METHODS.has(String(r.payoutMethod || "").toUpperCase())
      ? String(r.payoutMethod).toUpperCase()
      : "EASYPAISA";
    const payoutMethod = reqMethod || savedMethod;
    const { wallet } = await computeResellerWallet(uid, r.clickCount || 0);
    if (amount > wallet.availableBalance) {
      return res.status(400).json({ error: `Balance kam hai (Available: Rs. ${wallet.availableBalance.toLocaleString()}).` });
    }
    const withdrawalId = `wdr_${randomBytes(7).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      resellerUid: uid,
      resellerCode: r.code || "",
      resellerName: r.displayName || req.authUser.displayName || "",
      resellerEmail: r.email || req.authUser.email || "",
      amount,
      payoutMethod,
      payoutTitle: r.payoutTitle || r.displayName || "",
      payoutNumber: r.payoutNumber || "",
      status: "PENDING_ADMIN",
      txRef: "",
      adminNote: "",
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${RESELLER_WITHDRAWALS_COLLECTION}/${withdrawalId}`).set(record);
    res.status(201).json({ ok: true, withdrawal: { id: withdrawalId, ...record, createdAt: toMs(now) } });
  } catch (e) {
    console.error("reseller withdraw error:", e);
    res.status(500).json({ error: "Could not submit withdrawal request." });
  }
});

const partnerApplyLimiter = rateLimit(6, 60 * 60 * 1000, "partner-apply");
app.post("/api/partners/apply", partnerApplyLimiter, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const role = req.body?.role === "SAFE_HANDOVER" ? "SAFE_HANDOVER" : "CITY_PARTNER";
    const name = cleanText(req.body?.name, 2, 80) || req.authUser.displayName;
    const shopName = cleanText(req.body?.shopName, 0, 80) || "";
    const city = cleanText(req.body?.city, 2, 60);
    const area = cleanText(req.body?.area, 0, 100) || "";
    const address = cleanText(req.body?.address, 0, 200) || "";
    const operatingHours = cleanText(req.body?.operatingHours, 0, 80) || "9:00 AM – 9:00 PM";
    const whatsapp = normalizePkWhatsapp(req.body?.whatsapp || req.body?.phone);
    const message = cleanText(req.body?.message, 0, 600) || "";
    const payoutMethodRaw = String(req.body?.payoutMethod || "EASYPAISA").toUpperCase();
    if (!PAYOUT_METHODS.has(payoutMethodRaw)) {
      return res.status(400).json({ error: "Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai." });
    }
    const payoutTitle = cleanText(req.body?.payoutTitle, 0, 80) || name;
    const payoutNumberRaw = cleanText(req.body?.payoutNumber, 0, 60) || "";
    const payoutNumber = payoutNumberRaw ? normalizePkWhatsapp(payoutNumberRaw) : whatsapp;
    if (!city || !whatsapp) {
      return res.status(400).json({ error: "Apna shehar aur sahi WhatsApp number likhein." });
    }
    if (!payoutNumber) {
      return res.status(400).json({ error: "Sahi Easypaisa ya JazzCash number likhein." });
    }
    if (await isPayoutWalletTaken(uid, payoutNumber)) {
      return res.status(409).json({ error: "Yeh Easypaisa/JazzCash number pehle se kisi aur account par laga hua hai." });
    }
    const existing = await adminDb.collection(PARTNERS_COLLECTION).where("uid", "==", uid).limit(3).get();
    const currData = existing.empty ? null : existing.docs[0].data();
    if (currData && currData.status === "PENDING_ADMIN") {
      return res.status(409).json({ error: "Aapki Partner application pehle se Admin check ke liye bheji hui hai." });
    }
    const partnerId = existing.empty ? `prt_${randomBytes(8).toString("hex")}` : existing.docs[0].id;
    const partnerCode = currData?.partnerCode
      ? currData.partnerCode
      : await generateUniquePartnerCode(shopName || name || "PT");
    const walletChanged = Boolean(currData && shouldHoldPayoutOnWalletChange(currData.payoutNumber, payoutNumber));
    const now = Timestamp.now();
    const record = {
      uid, role, name, shopName, city, area, address, operatingHours, whatsapp, message,
      payoutMethod: payoutMethodRaw,
      payoutTitle,
      payoutNumber,
      partnerCode,
      email: String(req.authUser.email || "").slice(0, 254),
      payoutHold: walletChanged,
      payoutHoldReason: walletChanged ? "WALLET_CHANGED" : "",
      ...(walletChanged ? { walletChangedAt: now } : {}),
      status: "PENDING_ADMIN",
      adminNote: "",
      createdAt: existing.empty ? now : currData.createdAt,
      updatedAt: now
    };
    await adminDb.doc(`${PARTNERS_COLLECTION}/${partnerId}`).set(record);
    if (walletChanged) {
      await notifyAdminSecurityAlert({
        type: "ADMIN_WALLET_CHANGED",
        title: "Partner Wallet Badla Gaya — Check Zaroori",
        message: `${name} (${partnerCode}) ne apna payout number badal kar ${payoutNumber} kiya hai. Payout rok diya gaya hai.`
      });
    }
    res.status(201).json({ ok: true, partner: { id: partnerId, ...record, createdAt: toMs(record.createdAt), updatedAt: toMs(now) } });
  } catch (e) {
    console.error("partner apply error:", e);
    res.status(500).json({ error: "Could not submit partner application." });
  }
});

app.get("/api/partner/workspace", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection(PARTNERS_COLLECTION).where("uid", "==", uid).limit(3).get();
    if (snap.empty) return res.json({ ok: true, approved: false, status: "NOT_APPLIED", minWithdraw: MIN_WITHDRAWAL_PKR });
    const pDoc = snap.docs[0];
    const p = pDoc.data() || {};
    if (p.status !== "APPROVED") {
      return res.json({ ok: true, approved: false, status: p.status || "PENDING_ADMIN", adminNote: p.adminNote || "", minWithdraw: MIN_WITHDRAWAL_PKR });
    }
    let partnerCode = p.partnerCode || "";
    if (!partnerCode) {
      partnerCode = await generateUniquePartnerCode(p.shopName || p.name || "PT");
      await pDoc.ref.update({ partnerCode }).catch(() => {});
    }
    const nowMs = Date.now();
    const [walletData, shopsSnap, resSnap, dealsSnap] = await Promise.all([
      computePartnerWallet(uid),
      adminDb.collection(SHOPS_COLLECTION).where("referralCodeUsed", "==", partnerCode).limit(100).get(),
      adminDb.collection(RESELLERS_COLLECTION).where("referredByPartnerCode", "==", partnerCode).limit(100).get(),
      adminDb.collection(DEALS_COLLECTION).limit(100).get()
    ]);

    const activeDealShopIds = new Set();
    dealsSnap.docs.forEach(d => {
      const dd = d.data() || {};
      if (isDealCurrentlyActive(dd, nowMs)) activeDealShopIds.add(String(dd.shopId || ""));
    });

    const shops = shopsSnap.docs.map(d => {
      const sd = d.data() || {};
      const planTier = String(sd.planTier || "FREE").toUpperCase();
      const planExpiresAt = toMs(sd.planExpiresAt);
      const hasActiveDeal = activeDealShopIds.has(d.id);
      const msLeft = planExpiresAt ? (planExpiresAt - nowMs) : null;
      const daysLeft = msLeft !== null ? Math.ceil(msLeft / (24 * 60 * 60 * 1000)) : null;
      let state = "FREE";
      if (hasActiveDeal) state = "DEAL_ACTIVE";
      else if (planTier === "PRO") {
        if (planExpiresAt && msLeft <= 0) state = "EXPIRED";
        else if (planExpiresAt && msLeft <= PARTNER_EXPIRY_WARN_MS) state = "EXPIRING_SOON";
        else state = "PAID";
      } else if (planExpiresAt && msLeft <= 0) {
        state = "EXPIRED";
      }
      return {
        id: d.id,
        name: sd.name || "Shop",
        city: sd.city || p.city || "",
        area: sd.area || "",
        whatsapp: sd.whatsapp || "",
        status: sd.status || "PENDING",
        planTier,
        planExpiresAt,
        daysLeft,
        hasActiveDeal,
        state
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

    const team = resSnap.docs.map(d => {
      const rd = d.data() || {};
      return {
        uid: d.id,
        displayName: rd.displayName || "Reseller",
        city: rd.city || "",
        status: rd.status === "ACTIVE" ? "APPROVED" : (rd.status || "PENDING_ADMIN"),
        partnerShareEarned: shareByReseller.get(d.id) || 0,
        ordersCount: ordersByReseller.get(d.id) || 0
      };
    }).sort((a, b) => b.partnerShareEarned - a.partnerShareEarned);

    const level = computePartnerLevel(shops.length);

    res.json({
      ok: true,
      approved: true,
      partner: {
        id: pDoc.id,
        ...p,
        partnerCode,
        payoutMethod: PAYOUT_METHODS.has(String(p.payoutMethod || "").toUpperCase()) ? String(p.payoutMethod).toUpperCase() : "EASYPAISA",
        payoutTitle: p.payoutTitle || p.name || "",
        payoutNumber: p.payoutNumber || p.whatsapp || "",
        referralLinkPath: `/shops.html?ref=${encodeURIComponent(partnerCode)}`,
        shopInvitePath: `/shop-manager.html?ref=${encodeURIComponent(partnerCode)}`,
        resellerInvitePath: `/partners.html?pref=${encodeURIComponent(partnerCode)}#reseller`,
        directoryLinkPath: `/partners.html?partner=${encodeURIComponent(pDoc.id)}`,
        createdAt: toMs(p.createdAt),
        updatedAt: toMs(p.updatedAt)
      },
      level,
      wallet: walletData.wallet,
      shops,
      expiringShops,
      team,
      commissions: walletData.commissions.slice(0, 50),
      withdrawals: walletData.withdrawals
    });
  } catch (e) {
    console.error("partner workspace error:", e);
    res.status(500).json({ error: "Could not load partner dashboard." });
  }
});

app.put("/api/partner/workspace", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection(PARTNERS_COLLECTION).where("uid", "==", uid).limit(3).get();
    if (snap.empty) return res.status(404).json({ error: "No partner profile found." });
    const doc = snap.docs[0];
    const curr = doc.data();
    if (curr.status !== "APPROVED") return res.status(403).json({ error: "Partner workspace unlocks after Admin approval." });
    const operatingHours = cleanText(req.body?.operatingHours, 2, 80) || curr.operatingHours || "9:00 AM – 9:00 PM";
    const address = cleanText(req.body?.address, 0, 200) ?? (curr.address || "");
    const message = cleanText(req.body?.message, 0, 600) ?? (curr.message || "");
    const reqMethod = req.body?.payoutMethod ? String(req.body.payoutMethod).toUpperCase() : "";
    if (reqMethod && !PAYOUT_METHODS.has(reqMethod)) {
      return res.status(400).json({ error: "Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai." });
    }
    const payoutTitle = req.body?.payoutTitle ? (cleanText(req.body.payoutTitle, 2, 80) || curr.payoutTitle || curr.name || "") : (curr.payoutTitle || curr.name || "");
    const payoutNumber = req.body?.payoutNumber ? (normalizePkWhatsapp(req.body.payoutNumber) || curr.payoutNumber || curr.whatsapp || "") : (curr.payoutNumber || curr.whatsapp || "");
    if (payoutNumber && await isPayoutWalletTaken(uid, payoutNumber)) {
      return res.status(409).json({ error: "Yeh Easypaisa/JazzCash number pehle se kisi aur account par laga hua hai." });
    }
    const walletChanged = shouldHoldPayoutOnWalletChange(curr.payoutNumber, payoutNumber);
    const now = Timestamp.now();
    const patch = {
      operatingHours,
      address,
      message,
      payoutMethod: reqMethod || (PAYOUT_METHODS.has(String(curr.payoutMethod || "").toUpperCase()) ? String(curr.payoutMethod).toUpperCase() : "EASYPAISA"),
      payoutTitle,
      payoutNumber,
      ...(walletChanged ? { status: "PENDING_ADMIN", payoutHold: true, payoutHoldReason: "WALLET_CHANGED", walletChangedAt: now } : {}),
      updatedAt: now
    };
    await doc.ref.update(patch);
    if (walletChanged) {
      await notifyAdminSecurityAlert({
        type: "ADMIN_WALLET_CHANGED",
        title: "Partner Wallet Badla Gaya — Check Zaroori",
        message: `${curr.name || uid} ne payout number badal kar ${payoutNumber} kiya hai. Payout rok diya gaya hai.`
      });
    }
    res.json({ ok: true, walletChanged, partner: { id: doc.id, ...curr, ...patch, createdAt: toMs(curr.createdAt), updatedAt: toMs(now) } });
  } catch (e) {
    console.error("update partner workspace error:", e);
    res.status(500).json({ error: "Could not update partner profile." });
  }
});

app.post("/api/partner/withdrawals", withdrawLimiter, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection(PARTNERS_COLLECTION).where("uid", "==", uid).limit(3).get();
    if (snap.empty) return res.status(403).json({ error: "Partner account not found." });
    const p = snap.docs[0].data() || {};
    if (p.status !== "APPROVED") return res.status(403).json({ error: "Only approved partners can request withdrawals." });
    if (p.payoutHold) return res.status(403).json({ error: "Wallet number badalne ki wajah se paisa ruka hua hai. Admin check ke baad khulega." });
    const amount = Math.round(Number(req.body?.amount) || 0);
    if (amount < MIN_WITHDRAWAL_PKR) {
      return res.status(400).json({ error: `Kam se kam withdrawal Rs. ${MIN_WITHDRAWAL_PKR.toLocaleString()} hai.` });
    }
    const reqMethod = req.body?.payoutMethod ? String(req.body.payoutMethod).toUpperCase() : "";
    if (reqMethod && !PAYOUT_METHODS.has(reqMethod)) {
      return res.status(400).json({ error: "Sirf Easypaisa ya JazzCash allowed hai. Bank transfer available nahi hai." });
    }
    const savedMethod = PAYOUT_METHODS.has(String(p.payoutMethod || "").toUpperCase()) ? String(p.payoutMethod).toUpperCase() : "EASYPAISA";
    const payoutMethod = reqMethod || savedMethod;
    const payoutNumber = normalizePkWhatsapp(req.body?.payoutNumber || p.payoutNumber || p.whatsapp || "");
    if (!payoutNumber) {
      return res.status(400).json({ error: "Apna valid Easypaisa ya JazzCash number likhein." });
    }
    const { wallet } = await computePartnerWallet(uid);
    if (amount > wallet.availableBalance) {
      return res.status(400).json({ error: `Balance kam hai (Available: Rs. ${wallet.availableBalance.toLocaleString()}).` });
    }
    const withdrawalId = `pwdr_${randomBytes(7).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      partnerUid: uid,
      partnerCode: p.partnerCode || "",
      partnerName: p.name || req.authUser.displayName || "",
      partnerEmail: p.email || req.authUser.email || "",
      amount,
      payoutMethod,
      payoutTitle: p.payoutTitle || p.name || "",
      payoutNumber,
      status: "PENDING_ADMIN",
      txRef: "",
      adminNote: "",
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${PARTNER_WITHDRAWALS_COLLECTION}/${withdrawalId}`).set(record);
    res.status(201).json({ ok: true, withdrawal: { id: withdrawalId, ...record, createdAt: toMs(now) } });
  } catch (e) {
    console.error("partner withdraw error:", e);
    res.status(500).json({ error: "Could not submit withdrawal request." });
  }
});

// Admin: shops, partners, resellers & commissions
app.get("/api/admin/shops", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.collection(SHOPS_COLLECTION).limit(200).get();
    const rawShops = snap.docs.map(d => ({ id: d.id, data: d.data() }));
    const ownerUids = [...new Set(rawShops.map(s => String(s.data?.ownerUid || "").trim()).filter(Boolean))];
    const userMap = new Map();
    await Promise.all(ownerUids.map(async uid => {
      const uSnap = await adminDb.doc(`users/${uid}`).get().catch(() => null);
      if (uSnap?.exists) userMap.set(uid, uSnap.data() || {});
    }));
    const shops = rawShops
      .map(({ id, data }) => {
        const owner = userMap.get(String(data?.ownerUid || "").trim()) || {};
        return {
          ...serializeShop(id, data, true),
          ownerEmail: data?.ownerEmail || owner.email || "",
          ownerPhotoPath: owner.profilePhotoPath || owner.photoPath || "",
          ownerPhotoURL: owner.photoURL || ""
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, shops });
  } catch (e) {
    console.error("admin shops error:", e);
    res.status(500).json({ error: "Could not load shops." });
  }
});

app.post("/api/admin/shops/:shopId/:action", requireAdmin, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const ref = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = snap.data();
    const now = Timestamp.now();
    const adminNote = cleanText(req.body?.note, 0, 250) || "";

    if (action === "delete") {
      const prodSnap = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(200).get();
      for (const pDoc of prodSnap.docs) {
        const pd = pDoc.data();
        if (pd.imageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${pd.imageMediaId}`).delete().catch(() => {});
        await pDoc.ref.delete().catch(() => {});
      }
      if (shopData.coverMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${shopData.coverMediaId}`).delete().catch(() => {});
      await ref.delete();
      await writeLog(req.admin, "SHOP_DELETED", "shop", shopId, shopData.name || "");
      return res.json({ ok: true, deleted: true });
    }

    let patch = { updatedAt: now };
    if (action === "approve") patch = { ...patch, status: "APPROVED", adminNote };
    else if (action === "reject") patch = { ...patch, status: "REJECTED", adminNote };
    else if (action === "pro") {
      const billingCycle = normalizeBillingCycle(req.body?.billingCycle || "MONTHLY");
      const newExpMs = computeProPlanExpiryMs(shopData.planExpiresAt, billingCycle);
      patch = {
        ...patch,
        planTier: "PRO",
        planBillingCycle: billingCycle,
        planExpiredAt: null,
        status: "APPROVED",
        planExpiresAt: Timestamp.fromMillis(newExpMs)
      };
    } else if (action === "free") patch = { ...patch, planTier: "FREE" };
    else if (action === "feature") patch = { ...patch, featured: true, status: "APPROVED" };
    else if (action === "unfeature") patch = { ...patch, featured: false };
    else return res.status(400).json({ error: "Invalid action." });

    await ref.update(patch);

    if (action === "pro") {
      await createShopReferralCommission({
        shopId,
        shopData: { ...shopData, ...patch },
        kind: "PRO_UPGRADE",
        amount: 150,
        description: `Pro Shop referral bonus (${shopData.name})`
      });
      // Partner earns Rs. 200 per shop monthly Pro cycle
      const cycleKey = new Date().toISOString().slice(0, 7).replace("-", "");
      await creditPartnerCommission({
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
      await adminDb.collection("notifications").add({
        uid: shopData.ownerUid,
        ...notifMap[action],
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await writeLog(req.admin, `SHOP_${action.toUpperCase()}`, "shop", shopId, shopData.name || "");
    res.json({ ok: true, shop: serializeShop(shopId, { ...shopData, ...patch }, true) });
  } catch (e) {
    console.error("admin shop action error:", e);
    res.status(500).json({ error: "Could not update shop." });
  }
});

// Admin: view, add, edit & delete ANY shop's products and photos (synced with owner)
app.get("/api/admin/shops/:shopId/products", requireAdmin, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data() || {};
    const snap = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(200).get();
    const products = snap.docs
      .map(d => serializeProduct(d.id, d.data() || {}))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({
      ok: true,
      shop: serializeShop(shopId, shopData, true),
      products,
      categories: [...SHOP_CATEGORIES]
    });
  } catch (e) {
    console.error("admin shop products list error:", e);
    res.status(500).json({ error: "Could not load shop products." });
  }
});

app.post("/api/admin/shops/:shopId/products", requireAdmin, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopRef = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data() || {};
    const ownerUid = String(shopData.ownerUid || req.admin.uid);

    const title = cleanText(req.body?.title, 2, 100);
    const price = Math.round(Number(req.body?.price) || 0);
    const originalPrice = Math.max(0, Math.round(Number(req.body?.originalPrice) || 0));
    const category = SHOP_CATEGORIES.has(req.body?.category) ? req.body.category : (shopData.category || "Other");
    const stockCount = req.body?.stockCount !== undefined && req.body?.stockCount !== ""
      ? Math.max(0, Math.min(1000000, Math.floor(Number(req.body.stockCount) || 0)))
      : 10;
    const stockStatus = req.body?.stockStatus === "OUT_OF_STOCK" || stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK";
    const description = cleanText(req.body?.description, 0, 500) || "";
    const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(req.body?.resellerBonus) || 0)));
    if (!title || price <= 0 || price > 100000000) {
      return res.status(400).json({ error: "Please enter a valid product title and price (PKR)." });
    }

    let imageMediaId = "";
    let originalImageMediaId = "";
    if (req.body?.imageDataUrl) {
      const saved = await saveShopMediaImage(ownerUid, req.body.imageDataUrl);
      if (saved.error) return res.status(400).json({ error: saved.error });
      imageMediaId = saved.mediaId;
      originalImageMediaId = saved.mediaId;
    }
    const extraImageMediaIds = [];
    if (Array.isArray(req.body?.extraImageDataUrls)) {
      for (const extraDataUrl of req.body.extraImageDataUrls.slice(0, 2)) {
        if (!extraDataUrl) continue;
        const savedExtra = await saveShopMediaImage(ownerUid, extraDataUrl);
        if (savedExtra.error) return res.status(400).json({ error: savedExtra.error });
        if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
      }
    }

    const specs = sanitizeProductSpecs(req.body?.specs);
    const existingProds = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(250).get();
    const productId = `prd_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      shopId,
      ownerUid,
      title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
      specs,
      imageMediaId,
      extraImageMediaIds,
      originalImageMediaId,
      updatedByAdmin: true,
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`).set(record);
    await shopRef.update({ productCount: existingProds.size + 1, updatedAt: now }).catch(() => {});

    if (shopData.ownerUid) {
      await addNotification({
        uid: shopData.ownerUid,
        type: "SHOP_PRODUCT_ADMIN",
        title: `Naya Product Add Hua: ${title}`,
        message: `Admin ne aap ki dukaan "${shopData.name || "My Shop"}" mein "${title}" (Rs. ${price.toLocaleString()}) add kar diya hai.`
      }).catch(() => {});
    }
    await writeLog(req.admin, "ADMIN_PRODUCT_CREATED", "product", productId, `${shopData.name || shopId}: ${title}`);
    res.status(201).json({
      ok: true,
      product: serializeProduct(productId, record),
      productCount: existingProds.size + 1
    });
  } catch (e) {
    console.error("admin create product error:", e);
    res.status(500).json({ error: "Could not add product." });
  }
});

app.put("/api/admin/shops/:shopId/products/:productId", requireAdmin, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    const productId = String(req.params.productId || "");
    if (!postIdPattern.test(shopId) || !postIdPattern.test(productId)) {
      return res.status(400).json({ error: "Invalid shop or product id." });
    }
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data() || {};
    const ref = adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Product not found." });
    const current = snap.data() || {};
    if (String(current.shopId || "") !== shopId) {
      return res.status(404).json({ error: "Product does not belong to this shop." });
    }
    const ownerUid = String(current.ownerUid || shopData.ownerUid || req.admin.uid);

    const title = cleanText(req.body?.title, 2, 100);
    const price = Math.round(Number(req.body?.price) || 0);
    const originalPrice = Math.max(0, Math.round(Number(req.body?.originalPrice) || 0));
    const category = SHOP_CATEGORIES.has(req.body?.category) ? req.body.category : (current.category || shopData.category || "Other");
    const stockCount = req.body?.stockCount !== undefined && req.body?.stockCount !== ""
      ? Math.max(0, Math.min(1000000, Math.floor(Number(req.body.stockCount) || 0)))
      : (Number(current.stockCount) || 0);
    const stockStatus = req.body?.stockStatus === "OUT_OF_STOCK"
      ? "OUT_OF_STOCK"
      : (req.body?.stockCount !== undefined && stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK");
    const description = cleanText(req.body?.description, 0, 500) || "";
    const resellerBonus = Math.max(0, Math.min(50000, Math.round(Number(req.body?.resellerBonus) || 0)));
    if (!title || price <= 0 || price > 100000000) {
      return res.status(400).json({ error: "Please enter a valid product title and price." });
    }

    let imageMediaId = current.imageMediaId || "";
    let originalImageMediaId = current.originalImageMediaId || "";
    if (req.body?.removeImage) {
      if (imageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).delete().catch(() => {});
      if (originalImageMediaId && originalImageMediaId !== imageMediaId) {
        await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${originalImageMediaId}`).delete().catch(() => {});
      }
      imageMediaId = "";
      originalImageMediaId = "";
    } else if (req.body?.imageDataUrl) {
      const saved = await saveShopMediaImage(ownerUid, req.body.imageDataUrl);
      if (saved.error) return res.status(400).json({ error: saved.error });
      if (imageMediaId && imageMediaId !== saved.mediaId) {
        await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${imageMediaId}`).delete().catch(() => {});
      }
      if (originalImageMediaId && originalImageMediaId !== imageMediaId && originalImageMediaId !== saved.mediaId) {
        await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${originalImageMediaId}`).delete().catch(() => {});
      }
      imageMediaId = saved.mediaId;
      originalImageMediaId = saved.mediaId;
    }

    const prevExtraIds = Array.isArray(current.extraImageMediaIds)
      ? current.extraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean).slice(0, 2)
      : [];
    let extraImageMediaIds = [...prevExtraIds];
    if (Array.isArray(req.body?.keepExtraImageMediaIds)) {
      const keepSet = new Set(req.body.keepExtraImageMediaIds.map(x => String(x || "").trim()).filter(Boolean));
      for (const oldId of prevExtraIds) {
        if (!keepSet.has(oldId)) {
          await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${oldId}`).delete().catch(() => {});
        }
      }
      extraImageMediaIds = prevExtraIds.filter(oldId => keepSet.has(oldId));
    }
    if (Array.isArray(req.body?.extraImageDataUrls)) {
      for (const extraDataUrl of req.body.extraImageDataUrls) {
        if (extraImageMediaIds.length >= 2) break;
        if (!extraDataUrl) continue;
        const savedExtra = await saveShopMediaImage(ownerUid, extraDataUrl);
        if (savedExtra.error) return res.status(400).json({ error: savedExtra.error });
        if (savedExtra.mediaId) extraImageMediaIds.push(savedExtra.mediaId);
      }
    }

    const specs = req.body?.specs !== undefined ? sanitizeProductSpecs(req.body.specs) : sanitizeProductSpecs(current.specs);
    const now = Timestamp.now();
    const patch = {
      title, price, originalPrice, category, stockStatus, stockCount, description, resellerBonus,
      specs,
      imageMediaId,
      extraImageMediaIds: extraImageMediaIds.slice(0, 2),
      originalImageMediaId,
      updatedByAdmin: true,
      updatedAt: now
    };
    await ref.update(patch);

    if (shopData.ownerUid) {
      await addNotification({
        uid: shopData.ownerUid,
        type: "SHOP_PRODUCT_ADMIN",
        title: `Product Update Hua: ${title}`,
        message: `Admin ne aap ki dukaan "${shopData.name || "My Shop"}" ke product "${title}" (Rs. ${price.toLocaleString()}) ya us ki photo mein tabdeeli ki hai.`
      }).catch(() => {});
    }
    await writeLog(req.admin, "ADMIN_PRODUCT_UPDATED", "product", productId, `${shopData.name || shopId}: ${title}`);
    res.json({ ok: true, product: serializeProduct(productId, { ...current, ...patch }) });
  } catch (e) {
    console.error("admin update product error:", e);
    res.status(500).json({ error: "Could not update product." });
  }
});

app.delete("/api/admin/shops/:shopId/products/:productId", requireAdmin, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    const productId = String(req.params.productId || "");
    if (!postIdPattern.test(shopId) || !postIdPattern.test(productId)) {
      return res.status(400).json({ error: "Invalid shop or product id." });
    }
    const shopRef = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data() || {};
    const ref = adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Product not found." });
    const current = snap.data() || {};
    if (String(current.shopId || "") !== shopId) {
      return res.status(404).json({ error: "Product does not belong to this shop." });
    }

    if (current.imageMediaId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${current.imageMediaId}`).delete().catch(() => {});
    if (current.originalImageMediaId && current.originalImageMediaId !== current.imageMediaId) {
      await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${current.originalImageMediaId}`).delete().catch(() => {});
    }
    if (Array.isArray(current.extraImageMediaIds)) {
      for (const extraId of current.extraImageMediaIds) {
        if (extraId) await adminDb.doc(`${SHOP_MEDIA_COLLECTION}/${extraId}`).delete().catch(() => {});
      }
    }
    await ref.delete();
    const remaining = await adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(250).get();
    await shopRef.update({ productCount: remaining.size, updatedAt: Timestamp.now() }).catch(() => {});

    if (shopData.ownerUid) {
      await addNotification({
        uid: shopData.ownerUid,
        type: "SHOP_PRODUCT_ADMIN",
        title: `Product Hataya Gaya: ${current.title || "Product"}`,
        message: `Admin ne aap ki dukaan "${shopData.name || "My Shop"}" se "${current.title || "product"}" delete kar diya hai.`
      }).catch(() => {});
    }
    await writeLog(req.admin, "ADMIN_PRODUCT_DELETED", "product", productId, `${shopData.name || shopId}: ${current.title || ""}`);
    res.json({ ok: true, deleted: true, productCount: remaining.size });
  } catch (e) {
    console.error("admin delete product error:", e);
    res.status(500).json({ error: "Could not delete product." });
  }
});

// Member: submit Monthly (Rs.500/30d) or Yearly (Rs.5000/365d) PRO plan upgrade request
app.post("/api/shops/:shopId/pro-plan/request", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data() || {};
    if (shopData.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "Sirf apni dukaan ke liye PRO plan request bhej sakte hain." });
    }
    if (String(shopData.status || "").toUpperCase() !== "APPROVED") {
      return res.status(403).json({ error: "Pehle Admin se dukaan approve hone ka intezar karein." });
    }
    const parsed = validateProPlanRequestInput(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const val = parsed.value;

    const [dupTidSnap, pendingSnap] = await Promise.all([
      adminDb.collection(SHOP_PRO_REQUESTS_COLLECTION).where("tid", "==", val.tid).limit(1).get(),
      adminDb.collection(SHOP_PRO_REQUESTS_COLLECTION).where("shopId", "==", shopId).where("status", "==", "PENDING_ADMIN").limit(1).get()
    ]);
    if (!dupTidSnap.empty) {
      return res.status(409).json({ error: "Yeh TID pehle istemal ho chuka hai. Naya sahi Payment TID likhein." });
    }
    if (!pendingSnap.empty) {
      return res.status(409).json({ error: "Aap ki ek PRO request pehle hi Admin approval ke intezar mein hai." });
    }

    const reqId = `pro_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      shopId,
      shopName: String(shopData.name || "Dukaan").slice(0, 100),
      shopCity: String(shopData.city || "").slice(0, 60),
      ownerUid: req.authUser.uid,
      ownerName: String(req.authUser.displayName || shopData.ownerName || "").slice(0, 100),
      ownerEmail: String(req.authUser.email || "").slice(0, 254),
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
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${SHOP_PRO_REQUESTS_COLLECTION}/${reqId}`).set(record);
    await notifyAdminSecurityAlert({
      type: "ADMIN_PRO_REQUEST",
      title: `PRO Plan Request: ${record.shopName}`,
      message: `${val.planLabel} (Rs. ${val.amountPkr}) · ${val.paymentMethod} TID ${val.tid}`
    });
    res.status(201).json({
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
        createdAt: toMs(now)
      }
    });
  } catch (e) {
    console.error("pro plan request error:", e);
    res.status(500).json({ error: "PRO plan request submit nahi ho saki." });
  }
});

// Admin: list & approve/reject PRO plan upgrade requests
app.get("/api/admin/pro-plan-requests", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.collection(SHOP_PRO_REQUESTS_COLLECTION).limit(150).get();
    const requests = snap.docs
      .map(d => {
        const x = d.data() || {};
        return {
          id: d.id,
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
          createdAt: toMs(x.createdAt),
          reviewedAt: toMs(x.reviewedAt)
        };
      })
      .sort((a, b) => {
        const pa = a.status === "PENDING_ADMIN" ? 0 : 1;
        const pb = b.status === "PENDING_ADMIN" ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return b.createdAt - a.createdAt;
      });
    res.json({ ok: true, requests });
  } catch (e) {
    console.error("admin pro plan requests error:", e);
    res.status(500).json({ error: "Could not load PRO plan requests." });
  }
});

app.post("/api/admin/pro-plan-requests/:requestId/:action", requireAdmin, async (req, res) => {
  try {
    const requestId = String(req.params.requestId || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(requestId)) return res.status(400).json({ error: "Invalid request id." });
    if (action !== "approve" && action !== "reject") return res.status(400).json({ error: "Invalid action." });
    const reqRef = adminDb.doc(`${SHOP_PRO_REQUESTS_COLLECTION}/${requestId}`);
    const reqSnap = await reqRef.get();
    if (!reqSnap.exists) return res.status(404).json({ error: "PRO plan request not found." });
    const reqData = reqSnap.data() || {};
    if (reqData.status !== "PENDING_ADMIN") {
      return res.status(409).json({ error: "This request has already been reviewed." });
    }
    const adminNote = cleanText(req.body?.note, 0, 250) || "";
    const now = Timestamp.now();

    if (action === "reject") {
      await reqRef.update({ status: "REJECTED", adminNote, reviewedAt: now, updatedAt: now });
      if (reqData.ownerUid) {
        await adminDb.collection("notifications").add({
          uid: reqData.ownerUid,
          type: "SHOP_PRO",
          title: `PRO Request Rejected: ${reqData.shopName}`,
          message: `Aap ki ${reqData.planLabel} request verify nahi ho saki.${adminNote ? ` Wajah: ${adminNote}` : ""}`,
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      await writeLog(req.admin, "PRO_REQUEST_REJECT", "pro_request", requestId, `${reqData.shopName} ${reqData.tid}`);
      return res.json({ ok: true, status: "REJECTED" });
    }

    const shopRef = adminDb.doc(`${SHOPS_COLLECTION}/${reqData.shopId}`);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shopData = shopSnap.data() || {};
    const billingCycle = normalizeBillingCycle(reqData.billingCycle);
    const newExpMs = computeProPlanExpiryMs(shopData.planExpiresAt, billingCycle);
    const shopPatch = {
      planTier: "PRO",
      planBillingCycle: billingCycle,
      planExpiredAt: null,
      status: "APPROVED",
      planExpiresAt: Timestamp.fromMillis(newExpMs),
      updatedAt: now
    };
    await shopRef.update(shopPatch);
    await reqRef.update({
      status: "APPROVED",
      adminNote,
      reviewedAt: now,
      updatedAt: now,
      grantedExpiresAt: Timestamp.fromMillis(newExpMs)
    });

    await createShopReferralCommission({
      shopId: reqData.shopId,
      shopData: { ...shopData, ...shopPatch },
      kind: "PRO_UPGRADE",
      amount: 150,
      description: `${reqData.planLabel} referral bonus (${reqData.shopName})`
    }).catch(() => {});
    const cycleKey = new Date().toISOString().slice(0, 7).replace("-", "");
    await creditPartnerCommission({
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
      await adminDb.collection("notifications").add({
        uid: reqData.ownerUid,
        type: "SHOP_PRO",
        title: `PRO Plan Active: ${reqData.shopName}`,
        message: `Mubarak! Aap ka ${reqData.planLabel} (${reqData.durationDays} din) active ho gaya hai — ab 100 products add kar sakte hain.`,
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await writeLog(req.admin, "PRO_REQUEST_APPROVE", "pro_request", requestId, `${reqData.shopName} ${billingCycle} Rs.${reqData.amountPkr}`);
    res.json({ ok: true, status: "APPROVED", planExpiresAt: newExpMs, shop: serializeShop(reqData.shopId, { ...shopData, ...shopPatch }, true) });
  } catch (e) {
    console.error("admin pro plan request action error:", e);
    res.status(500).json({ error: "Could not review PRO plan request." });
  }
});

app.get("/api/admin/partners", requireAdmin, async (_req, res) => {
  try {
    const [partSnap, resSnap, commSnap, wSnap, setSnap, shopSnap] = await Promise.all([
      adminDb.collection(PARTNERS_COLLECTION).limit(150).get(),
      adminDb.collection(RESELLERS_COLLECTION).limit(150).get(),
      adminDb.collection(COMMISSIONS_COLLECTION).limit(350).get(),
      adminDb.collection(RESELLER_WITHDRAWALS_COLLECTION).limit(150).get(),
      adminDb.collection(SHOP_SETTLEMENTS_COLLECTION).limit(200).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOPS_COLLECTION).limit(200).get().catch(() => ({ docs: [] }))
    ]);
    const uids = new Set();
    for (const d of partSnap.docs) { const u = String(d.data()?.uid || "").trim(); if (u) uids.add(u); }
    for (const d of resSnap.docs) { const u = String(d.data()?.uid || d.id || "").trim(); if (u) uids.add(u); }
    for (const d of wSnap.docs) { const u = String(d.data()?.resellerUid || "").trim(); if (u) uids.add(u); }
    const userMap = new Map();
    await Promise.all([...uids].map(async uid => {
      const uSnap = await adminDb.doc(`users/${uid}`).get().catch(() => null);
      if (uSnap?.exists) userMap.set(uid, uSnap.data() || {});
    }));
    const shopById = new Map();
    const shopByOwner = new Map();
    for (const d of shopSnap.docs) {
      const s = serializeShop(d.id, d.data(), true);
      shopById.set(d.id, s);
      if (s.ownerUid && !shopByOwner.has(s.ownerUid)) shopByOwner.set(s.ownerUid, s);
    }
    const partners = partSnap.docs
      .map(d => {
        const pd = d.data() || {};
        const uid = String(pd.uid || "").trim();
        const u = userMap.get(uid) || {};
        const linked = uid ? shopByOwner.get(uid) : null;
        return {
          id: d.id,
          ...pd,
          email: pd.email || u.email || "",
          photoPath: pd.photoPath || u.profilePhotoPath || u.photoPath || "",
          photoURL: pd.photoURL || u.photoURL || "",
          shopLogoUrl: pd.shopLogoUrl || linked?.logoUrl || "",
          shopCoverUrl: pd.shopCoverUrl || linked?.coverUrl || "",
          linkedShopId: linked?.id || "",
          linkedShopName: linked?.name || "",
          createdAt: toMs(pd.createdAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const resellers = resSnap.docs
      .map(d => {
        const rd = d.data() || {};
        const uid = String(rd.uid || d.id || "").trim();
        const u = userMap.get(uid) || {};
        const linked = uid ? shopByOwner.get(uid) : null;
        return {
          id: d.id,
          ...rd,
          email: rd.email || u.email || "",
          photoPath: rd.photoPath || u.profilePhotoPath || u.photoPath || "",
          photoURL: rd.photoURL || u.photoURL || "",
          shopLogoUrl: linked?.logoUrl || "",
          linkedShopName: linked?.name || "",
          status: rd.status === "ACTIVE" ? "APPROVED" : (rd.status || "PENDING_ADMIN"),
          createdAt: toMs(rd.createdAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const commissions = commSnap.docs
      .map(d => {
        const cd = d.data() || {};
        const u = userMap.get(String(cd.resellerUid || "").trim()) || {};
        return {
          id: d.id,
          ...cd,
          photoPath: u.profilePhotoPath || u.photoPath || "",
          photoURL: u.photoURL || "",
          createdAt: toMs(cd.createdAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const withdrawals = wSnap.docs
      .map(d => {
        const wd = d.data() || {};
        const u = userMap.get(String(wd.resellerUid || "").trim()) || {};
        return {
          id: d.id,
          ...wd,
          photoPath: u.profilePhotoPath || u.photoPath || "",
          photoURL: u.photoURL || "",
          createdAt: toMs(wd.createdAt),
          paidAt: toMs(wd.paidAt)
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const shopSettlements = setSnap.docs
      .map(d => {
        const s = serializeSettlement(d.id, d.data());
        const linked = shopById.get(s.shopId);
        return { ...s, shopLogoUrl: linked?.logoUrl || "" };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    const shopCommissionDues = groupCommissionDuesByShop(commissions, shopSettlements).map(row => ({
      ...row,
      shopLogoUrl: shopById.get(row.shopId)?.logoUrl || ""
    }));
    res.json({ ok: true, partners, resellers, commissions, withdrawals, shopSettlements, shopCommissionDues });
  } catch (e) {
    console.error("admin partners error:", e);
    res.status(500).json({ error: "Could not load partners." });
  }
});

app.post("/api/admin/resellers/:uid/:action", requireAdmin, async (req, res) => {
  try {
    const uid = String(req.params.uid || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(uid)) return res.status(400).json({ error: "Invalid reseller id." });
    const ref = adminDb.doc(`${RESELLERS_COLLECTION}/${uid}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Reseller not found." });
    const data = snap.data();
    const adminNote = cleanText(req.body?.note, 0, 250) || "";
    if (action === "delete") {
      await ref.delete();
      return res.json({ ok: true, deleted: true });
    }
    const statusMap = { approve: "APPROVED", reject: "REJECTED", suspend: "SUSPENDED" };
    const status = statusMap[action];
    if (!status) return res.status(400).json({ error: "Invalid action." });
    let nextCode = data.code || "";
    if (status === "APPROVED" && !nextCode) {
      nextCode = await generateUniqueReferralCode(data.displayName || "WM");
    }
    await ref.update({
      status,
      adminNote,
      ...(status === "APPROVED" ? { payoutHold: false, payoutHoldReason: "" } : {}),
      ...(nextCode ? { code: nextCode } : {}),
      updatedAt: Timestamp.now()
    });
    await adminDb.collection("notifications").add({
      uid,
      type: "RESELLER_STATUS",
      title: status === "APPROVED" ? "Reseller Workspace Approved!" : `Reseller Account ${status}`,
      message: status === "APPROVED"
        ? `Your unique referral code (${nextCode}) and referral link are now active on your Reseller Dashboard! Share products, set your price margin, and withdraw at Rs. 500.`
        : `Your reseller account status is now ${status}.${adminNote ? ` Note: ${adminNote}` : ""}`,
      read: false,
      createdAt: Timestamp.now()
    }).catch(() => {});
    await writeLog(req.admin, `RESELLER_${status}`, "reseller", uid, `${data.displayName || ""} (${nextCode || ""})`);
    res.json({ ok: true, status, code: nextCode });
  } catch (e) {
    console.error("admin reseller action error:", e);
    res.status(500).json({ error: "Could not update reseller." });
  }
});

app.post("/api/admin/withdrawals/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid withdrawal id." });
    const ref = adminDb.doc(`${RESELLER_WITHDRAWALS_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Withdrawal request not found." });
    const data = snap.data();
    const txRef = cleanText(req.body?.txRef || req.body?.note, 0, 120) || "";
    const adminNote = cleanText(req.body?.note, 0, 250) || "";
    const now = Timestamp.now();
    if (action === "mark-paid") {
      await ref.update({ status: "PAID", txRef, adminNote, paidAt: now, paidBy: req.admin.uid, updatedAt: now });
      if (data.resellerUid) {
        await adminDb.collection("notifications").add({
          uid: data.resellerUid,
          type: "WITHDRAWAL_PAID",
          title: `Withdrawal Paid: Rs. ${Number(data.amount || 0).toLocaleString()}`,
          message: `Your withdrawal was sent to ${data.payoutMethod} (${data.payoutNumber}).${txRef ? ` Ref/TID: ${txRef}` : ""}`,
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      return res.json({ ok: true, status: "PAID" });
    }
    if (action === "reject") {
      await ref.update({ status: "REJECTED", adminNote, updatedAt: now });
      if (data.resellerUid) {
        await adminDb.collection("notifications").add({
          uid: data.resellerUid,
          type: "WITHDRAWAL_REJECTED",
          title: `Withdrawal Returned: Rs. ${Number(data.amount || 0).toLocaleString()}`,
          message: `Your withdrawal was returned to your Available Balance.${adminNote ? ` Reason: ${adminNote}` : ""}`,
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      return res.json({ ok: true, status: "REJECTED" });
    }
    return res.status(400).json({ error: "Invalid action." });
  } catch (e) {
    console.error("admin withdrawal action error:", e);
    res.status(500).json({ error: "Could not update withdrawal." });
  }
});

app.post("/api/admin/partners/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid partner id." });
    const ref = adminDb.doc(`${PARTNERS_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Application not found." });
    const data = snap.data();
    if (action === "delete") {
      await ref.delete();
      return res.json({ ok: true, deleted: true });
    }
    if (action !== "approve" && action !== "reject") return res.status(400).json({ error: "Invalid action." });
    const status = action === "approve" ? "APPROVED" : "REJECTED";
    const adminNote = cleanText(req.body?.note, 0, 250) || "";
    let partnerCode = data.partnerCode || "";
    if (action === "approve" && !partnerCode) {
      partnerCode = await generateUniquePartnerCode(data.shopName || data.name || "PT");
    }
    await ref.update({
      status,
      adminNote,
      ...(status === "APPROVED" ? { payoutHold: false, payoutHoldReason: "" } : {}),
      ...(partnerCode ? { partnerCode } : {}),
      updatedAt: Timestamp.now()
    });
    if (data.uid) {
      await adminDb.collection("notifications").add({
        uid: data.uid,
        type: "PARTNER_STATUS",
        title: action === "approve" ? "Partner Application Approved!" : "Partner Application Update",
        message: action === "approve"
          ? `Welcome! Your ${data.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point"} workspace in ${data.city} is active. Your unique Partner Code is ${partnerCode}.`
          : `Your partner application could not be approved.${adminNote ? ` Reason: ${adminNote}` : ""}`,
        read: false,
        createdAt: Timestamp.now()
      }).catch(() => {});
    }
    await writeLog(req.admin, `PARTNER_${status}`, "partner", id, `${data.name || ""} (${data.city || ""} · ${partnerCode || ""})`);
    res.json({ ok: true, status, partnerCode });
  } catch (e) {
    console.error("admin partner action error:", e);
    res.status(500).json({ error: "Could not update partner application." });
  }
});

app.post("/api/admin/commissions/:id/mark-paid", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid commission id." });
    const ref = adminDb.doc(`${COMMISSIONS_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Commission record not found." });
    const data = snap.data();
    await ref.update({ status: "PAID", paidAt: Timestamp.now(), paidBy: req.admin.uid });
    if (data.resellerUid) {
      await adminDb.collection("notifications").add({
        uid: data.resellerUid,
        type: "COMMISSION_PAID",
        title: `Commission Paid: Rs. ${data.amount}`,
        message: `Your referral commission for ${data.shopName || "a Pro Shop"} has been sent to your payout number.`,
        read: false,
        createdAt: Timestamp.now()
      }).catch(() => {});
    }
    res.json({ ok: true, status: "PAID" });
  } catch (e) {
    console.error("mark commission paid error:", e);
    res.status(500).json({ error: "Could not update commission." });
  }
});

// ---------- Shop Orders (COD + Online Payment Checkout) ----------
const SHOP_ORDERS_COLLECTION = "shop_orders";
const ORDER_STATUSES = new Set(["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "RETURNED", "CANCELLED"]);
const PAYMENT_METHODS = new Set(["COD", "ONLINE_EASYPAISA", "ONLINE_JAZZCASH", "ONLINE_BANK"]);
const FREE_DELIVERY_THRESHOLD = 3000;
const STANDARD_DELIVERY_FEE = 150;

function serializeOrder(id, data) {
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
    createdAt: toMs(data.createdAt) || 0,
    updatedAt: toMs(data.updatedAt) || 0
  };
}

const createOrderLimiter = rateLimit(25, 10 * 60 * 1000, "create-order");
const DEAL_SUBMIT_LIMITER = rateLimit(10, 15 * 60 * 1000, "submit-deal");
const DEALS_COLLECTION = "featured_deals";
const DEAL_MAX_ACTIVE = 6;
const DEAL_MIN_DISCOUNT_PCT = 10;
const DEAL_PLANS = Object.freeze([
  { id: "DEAL_24H", name: "Aaj Ki Deal (1 Din)", shortLabel: "1 Din (24h)", price: 200, durationHours: 24, badge: "1 Din Deal" },
  { id: "DEAL_7D", name: "Haftay Ki Deal (7 Din)", shortLabel: "7 Din", price: 500, durationHours: 168, badge: "7 Din Deal" }
]);
const DEAL_PLAN_MAP = new Map(DEAL_PLANS.map(p => [p.id, p]));
const DEAL_PAYMENT_METHODS = new Set(["EASYPAISA", "JAZZCASH", "SADAPAY", "BANK"]);

function isDealCurrentlyActive(deal, nowMs = Date.now()) {
  if (!deal || deal.status !== "APPROVED") return false;
  const start = toMs(deal.startsAt) || 0;
  const end = toMs(deal.expiresAt) || 0;
  return start <= nowMs && end > nowMs;
}

const SHOP_SETTLEMENTS_COLLECTION = "shop_commission_settlements";
const settlementLimiter = rateLimit(12, 15 * 60 * 1000, "commission-settlement");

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
    createdAt: toMs(d.createdAt) || 0,
    updatedAt: toMs(d.updatedAt) || 0,
    reviewedAt: toMs(d.reviewedAt) || 0
  };
}

async function isDuplicateTid(tidNorm, excludeId = "") {
  if (!tidNorm || tidNorm.length < 5) return false;
  try {
    const [dealSnap, paySnap, setSnap] = await Promise.all([
      adminDb.collection(DEALS_COLLECTION).where("tidNormalized", "==", tidNorm).limit(5).get(),
      adminDb.collection(PAYMENTS_COLLECTION).limit(200).get(),
      adminDb.collection(SHOP_SETTLEMENTS_COLLECTION).where("tidNormalized", "==", tidNorm).limit(5).get().catch(() => ({ docs: [] }))
    ]);
    if (dealSnap.docs.some(d => d.id !== excludeId && d.data()?.status !== "REJECTED")) return true;
    if (paySnap.docs.some(d => normalizeTid(d.data()?.tid) === tidNorm && d.data()?.status !== "REJECTED")) return true;
    if (setSnap.docs.some(d => d.id !== excludeId && d.data()?.status !== "REJECTED")) return true;
  } catch { /* fail soft only if query unavailable */ }
  return false;
}

function serializeDeal(id, data, includePrivate = false, nowMs = Date.now()) {
  const startsAt = toMs(data.startsAt) || 0;
  const expiresAt = toMs(data.expiresAt) || 0;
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
    createdAt: toMs(data.createdAt) || 0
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

app.get("/api/public/deals", async (req, res) => {
  try {
    const city = String(req.query?.city || "").trim().toLowerCase();
    const nowMs = Date.now();
    const snap = await adminDb.collection(DEALS_COLLECTION).limit(100).get();
    let deals = snap.docs
      .map(d => serializeDeal(d.id, d.data(), false, nowMs))
      .filter(d => d.active && d.discountPct >= DEAL_MIN_DISCOUNT_PCT && Boolean(d.imageUrl));
    if (city) {
      deals = deals.filter(d => d.shopCity.toLowerCase().includes(city));
    }
    deals.sort((a, b) => {
      if (a.planId !== b.planId) return a.planId === "DEAL_24H" ? -1 : 1;
      return b.discountPct - a.discountPct || a.expiresAt - b.expiresAt;
    });
    deals = deals.slice(0, DEAL_MAX_ACTIVE);
    res.json({ ok: true, deals, plans: DEAL_PLANS, maxActive: DEAL_MAX_ACTIVE });
  } catch (e) {
    console.error("public deals error:", e);
    res.json({ ok: true, deals: [], plans: DEAL_PLANS, maxActive: DEAL_MAX_ACTIVE });
  }
});

app.get("/api/my/deals", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection(DEALS_COLLECTION).where("ownerUid", "==", uid).limit(60).get();
    const nowMs = Date.now();
    const deals = snap.docs
      .map(d => serializeDeal(d.id, d.data(), true, nowMs))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, deals, plans: DEAL_PLANS, paymentDetails: SADAPAY_DETAILS });
  } catch (e) {
    console.error("my deals error:", e);
    res.status(500).json({ error: "Could not load your deal promotions." });
  }
});

app.post("/api/deals", DEAL_SUBMIT_LIMITER, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const shopId = String(req.body?.shopId || "");
    const productId = String(req.body?.productId || "");
    const planId = String(req.body?.planId || "DEAL_24H");
    const plan = DEAL_PLAN_MAP.get(planId);
    if (!postIdPattern.test(shopId) || !postIdPattern.test(productId)) {
      return res.status(400).json({ error: "Please select a valid shop and product." });
    }
    if (!plan) return res.status(400).json({ error: "Please select either the 24-hour or 7-day deal package." });

    const [shopSnap, prodSnap] = await Promise.all([
      adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get(),
      adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`).get()
    ]);
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shop = shopSnap.data();
    if (shop.ownerUid !== uid) return res.status(403).json({ error: "You can only promote deals for your own shop." });
    if (String(shop.status || "").toUpperCase() !== "APPROVED") {
      return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
    }
    if (!prodSnap.exists || prodSnap.data().shopId !== shopId) {
      return res.status(404).json({ error: "Selected product does not belong to this shop." });
    }
    const prod = prodSnap.data();
    if (!String(prod.imageMediaId || "").trim()) {
      return res.status(400).json({ error: "Is product par asal photo lazmi hai. Pehle product mein photo lagayein phir deal lagayein." });
    }

    const fallbackOriginal = Math.max(Math.round(Number(prod.originalPrice) || 0), Math.round(Number(prod.price) || 0));
    const reqOriginal = Math.round(Number(req.body?.originalPrice) || 0);
    const originalPrice = reqOriginal >= 1 ? Math.min(100000000, reqOriginal) : fallbackOriginal;
    const dealPrice = Math.round(Number(req.body?.dealPrice));
    if (!Number.isFinite(originalPrice) || originalPrice < 1) {
      return res.status(400).json({ error: "Please enter a valid original price (Purana Rate)." });
    }
    if (!Number.isFinite(dealPrice) || dealPrice < 1 || dealPrice >= originalPrice) {
      return res.status(400).json({ error: `Naya rate Rs. 0 se bara aur Purana Rate Rs. ${originalPrice.toLocaleString()} se kam hona chahiye.` });
    }
    const discountPct = Math.round(((originalPrice - dealPrice) / originalPrice) * 100);
    if (discountPct < DEAL_MIN_DISCOUNT_PCT || discountPct > 90) {
      return res.status(400).json({ error: "Deal ka naya rate kam se kam 10% (aur zyada se zyada 90%) kam hona chahiye." });
    }

    const headline = cleanText(req.body?.headline, 0, 90) || `${discountPct}% Off — ${String(prod.title || "").slice(0, 60)}`;
    const paymentMethod = DEAL_PAYMENT_METHODS.has(req.body?.paymentMethod) ? req.body.paymentMethod : "EASYPAISA";
    const paymentRef = cleanText(req.body?.paymentRef, 5, 60);
    const tidNormalized = normalizeTid(paymentRef);
    if (!paymentRef || tidNormalized.length < 5) {
      return res.status(400).json({ error: "Please enter a valid payment Transaction ID (TID / Reference, at least 5 characters)." });
    }

    const dup = await isDuplicateTid(tidNormalized);
    if (dup) {
      return res.status(409).json({ error: "This Transaction ID (TID) has already been submitted. Each payment can only be used once." });
    }

    const dealId = `deal_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    let hasProof = false;
    if (req.body?.proofDataUrl) {
      const parsed = parsePaymentDataUrl(req.body.proofDataUrl);
      if (!parsed) return res.status(400).json({ error: "Payment proof must be a JPG, PNG, or WebP screenshot." });
      if (parsed.buffer.length > 1.8 * 1024 * 1024) {
        return res.status(400).json({ error: "Payment screenshot is too large (max 1.8 MB)." });
      }
      const format = detectImageFormatFromMagic(parsed.buffer);
      if (!format) return res.status(400).json({ error: "Invalid payment screenshot file content." });
      await adminDb.doc(`${PAYMENT_SHOTS_COLLECTION}/${dealId}`).set({
        uid,
        mimeType: format.mimeType,
        base64: parsed.base64,
        sizeBytes: parsed.buffer.length,
        createdAt: now
      });
      hasProof = true;
    }

    const fraudFlags = [];
    if (discountPct >= 70) fraudFlags.push("HIGH_DISCOUNT");
    if (!hasProof) fraudFlags.push("NO_SCREENSHOT");

    const shopCfg = extractShopCheckoutConfig(shop);
    const record = {
      ownerUid: uid,
      ownerName: String(req.authUser.displayName || shop.ownerName || "").slice(0, 100),
      ownerEmail: String(req.authUser.email || "").slice(0, 254),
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
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${DEALS_COLLECTION}/${dealId}`).set(record);
    res.status(201).json({ ok: true, deal: serializeDeal(dealId, record, true) });
  } catch (e) {
    console.error("create deal error:", e);
    res.status(500).json({ error: "Could not submit your deal promotion." });
  }
});

app.get("/api/admin/deals", requireAdmin, async (_req, res) => {
  try {
    const nowMs = Date.now();
    const snap = await adminDb.collection(DEALS_COLLECTION).limit(200).get();
    const deals = snap.docs
      .map(d => serializeDeal(d.id, d.data(), true, nowMs))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, deals, plans: DEAL_PLANS });
  } catch (e) {
    console.error("admin deals error:", e);
    res.status(500).json({ error: "Could not load featured deals." });
  }
});

app.get("/api/admin/deals/:dealId/proof", requireAdmin, async (req, res) => {
  try {
    const dealId = String(req.params.dealId || "");
    if (!postIdPattern.test(dealId)) return res.status(400).json({ error: "Invalid deal id." });
    const snap = await adminDb.doc(`${PAYMENT_SHOTS_COLLECTION}/${dealId}`).get();
    if (!snap.exists) return res.status(404).json({ error: "Payment proof not found." });
    const shot = snap.data();
    const mime = ["image/jpeg", "image/png", "image/webp"].includes(shot.mimeType) ? shot.mimeType : "image/jpeg";
    const buf = Buffer.from(String(shot.base64 || ""), "base64");
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.send(buf);
  } catch (e) {
    console.error("admin deal proof error:", e);
    res.status(500).json({ error: "Could not load payment proof." });
  }
});

app.post("/api/admin/deals/:dealId/:action", requireAdmin, async (req, res) => {
  try {
    const dealId = String(req.params.dealId || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(dealId)) return res.status(400).json({ error: "Invalid deal id." });
    const ref = adminDb.doc(`${DEALS_COLLECTION}/${dealId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Deal not found." });
    const deal = snap.data();
    const nowMs = Date.now();
    const now = Timestamp.now();
    const adminNote = cleanText(req.body?.note, 0, 250) || "";

    if (action === "delete") {
      if (deal.hasProof) await adminDb.doc(`${PAYMENT_SHOTS_COLLECTION}/${dealId}`).delete().catch(() => {});
      await ref.delete();
      await writeLog(req.admin, "DEAL_DELETED", "deal", dealId, deal.productTitle || "");
      return res.json({ ok: true, deleted: true });
    }

    let patch = { updatedAt: now, adminNote };
    if (action === "approve") {
      if (!String(deal.productImageMediaId || "").trim()) {
        return res.status(400).json({ error: "Cannot approve: Asal product photo lazmi hai." });
      }
      const orig = Math.max(0, Math.round(Number(deal.originalPrice) || 0));
      const sale = Math.max(0, Math.round(Number(deal.dealPrice) || 0));
      const pct = orig > sale && orig > 0 ? Math.round(((orig - sale) / orig) * 100) : 0;
      if (pct < DEAL_MIN_DISCOUNT_PCT) {
        return res.status(400).json({ error: "Cannot approve: Deal discount kam se kam 10% hona chahiye." });
      }
      const activeSnap = await adminDb.collection(DEALS_COLLECTION).limit(100).get();
      const activeCount = activeSnap.docs.filter(d => {
        if (d.id === dealId) return false;
        const dd = d.data() || {};
        const dOrig = Math.max(0, Math.round(Number(dd.originalPrice) || 0));
        const dSale = Math.max(0, Math.round(Number(dd.dealPrice) || 0));
        const dPct = dOrig > dSale && dOrig > 0 ? Math.round(((dOrig - dSale) / dOrig) * 100) : 0;
        return isDealCurrentlyActive(dd, nowMs) && dPct >= DEAL_MIN_DISCOUNT_PCT && Boolean(dd.productImageMediaId);
      }).length;
      if (activeCount >= DEAL_MAX_ACTIVE) {
        return res.status(409).json({ error: "Ek time par sirf 6 deals live ho sakti hain. Pehle koi deal end karein ya us ka time khatam hone dein." });
      }
      const dup = await isDuplicateTid(deal.tidNormalized, dealId);
      if (dup) return res.status(409).json({ error: "Blocked: This Transaction ID (TID) is already used by another approved/pending request." });
      const durationMs = Math.max(1, Number(deal.durationHours) || 24) * 3600 * 1000;
      patch = {
        ...patch,
        status: "APPROVED",
        startsAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromMillis(nowMs + durationMs),
        approvedBy: req.admin.uid
      };
    } else if (action === "reject") {
      patch = { ...patch, status: "REJECTED", startsAt: 0, expiresAt: 0 };
    } else if (action === "end") {
      patch = { ...patch, status: "ENDED", expiresAt: Timestamp.fromMillis(nowMs) };
    } else {
      return res.status(400).json({ error: "Invalid deal action." });
    }

    await ref.update(patch);
    await writeLog(req.admin, `DEAL_${action.toUpperCase()}`, "deal", dealId, `${deal.shopName}: ${deal.productTitle} (${deal.planId})`);

    // Partner earns Rs. 150 per approved paid deal from a referred shop
    if (action === "approve" && deal.shopId) {
      const sSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${deal.shopId}`).get().catch(() => null);
      const sd = sSnap?.exists ? sSnap.data() : null;
      if (sd?.referralCodeUsed) {
        await creditPartnerCommission({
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
      await adminDb.collection("notifications").add({
        uid: deal.ownerUid,
        type: "DEAL_STATUS",
        title: action === "approve" ? `Deal Live: ${deal.productTitle}` : `Deal Update: ${deal.productTitle}`,
        message: msgMap[action] || "Deal status updated.",
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    res.json({ ok: true, deal: serializeDeal(dealId, { ...deal, ...patch }, true, nowMs) });
  } catch (e) {
    console.error("admin deal action error:", e);
    res.status(500).json({ error: "Could not update deal." });
  }
});

app.post("/api/orders", createOrderLimiter, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const productId = String(req.body?.productId || "");
    if (!postIdPattern.test(productId)) return res.status(400).json({ error: "Invalid product selected." });

    const quantity = Math.floor(Number(req.body?.quantity));
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      return res.status(400).json({ error: "Quantity must be between 1 and 20." });
    }
    const buyerName = cleanText(req.body?.buyerName, 2, 80);
    const buyerPhone = normalizePkWhatsapp(req.body?.buyerPhone);
    const city = cleanText(req.body?.city, 2, 60);
    const area = cleanText(req.body?.area, 0, 100) || "";
    const address = cleanText(req.body?.address, 6, 260);
    const landmark = cleanText(req.body?.landmark, 0, 140) || "";
    const orderNote = cleanText(req.body?.orderNote, 0, 300) || "";
    const deliveryLocation = normalizeDeliveryLocation(req.body?.deliveryLocation);
    const paymentMethod = PAYMENT_METHODS.has(req.body?.paymentMethod) ? req.body.paymentMethod : "COD";
    const paymentRef = cleanText(req.body?.paymentRef, 0, 60) || "";
    const paymentRefNorm = normalizeTid(paymentRef);
    const referralCode = normalizeReferralCode(req.body?.referralCode);

    if (!buyerName || !buyerPhone || !city || !address) {
      return res.status(400).json({ error: "Please enter your full name, valid Pakistani mobile number, city, and complete delivery address." });
    }

    // Anti-fraud: block reusing an already-submitted online payment TID across orders
    if (paymentMethod !== "COD" && paymentRefNorm.length >= 5) {
      const dupOrders = await adminDb.collection(SHOP_ORDERS_COLLECTION).where("paymentRefNorm", "==", paymentRefNorm).limit(3).get().catch(() => ({ empty: true, docs: [] }));
      if (!dupOrders.empty && dupOrders.docs.some(d => d.data()?.status !== "CANCELLED")) {
        return res.status(409).json({ error: "This Transaction ID (TID) has already been used on another order. Please double-check your payment receipt." });
      }
    }

    const prodSnap = await adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`).get();
    if (!prodSnap.exists) return res.status(404).json({ error: "Product not found." });
    const prod = prodSnap.data();
    if (prod.stockStatus === "OUT_OF_STOCK") {
      return res.status(400).json({ error: "This product is currently out of stock." });
    }

    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${prod.shopId}`).get();
    if (!shopSnap.exists || shopSnap.data().status !== "APPROVED") {
      return res.status(404).json({ error: "This shop is not currently accepting orders." });
    }
    const shop = shopSnap.data();

    // Server-verified pricing: honor active approved Today's Deal / Weekly Sale price automatically
    let unitPrice = Math.max(0, Math.round(Number(prod.price) || 0));
    let activeDealId = "";
    let activeDealPlan = "";
    try {
      const nowMs = Date.now();
      const dealSnap = await adminDb.collection(DEALS_COLLECTION).where("productId", "==", productId).limit(5).get();
      const liveDeal = dealSnap.docs
        .map(d => ({ id: d.id, data: d.data() }))
        .find(x => isDealCurrentlyActive(x.data, nowMs) && Number(x.data.dealPrice) > 0 && Number(x.data.dealPrice) < unitPrice);
      if (liveDeal) {
        unitPrice = Math.round(Number(liveDeal.data.dealPrice));
        activeDealId = liveDeal.id;
        activeDealPlan = String(liveDeal.data.planId || "");
      }
    } catch { /* fall back to standard product price */ }

    const subtotal = unitPrice * quantity;
    const shopCfg = extractShopCheckoutConfig(shop);
    const deliveryFee = (shopCfg.deliveryFee === 0 || (shopCfg.freeDeliveryMin > 0 && subtotal >= shopCfg.freeDeliveryMin))
      ? 0
      : shopCfg.deliveryFee;
    const totalAmount = subtotal + deliveryFee;

    const orderId = `ord_${randomBytes(8).toString("hex")}`;
    const orderCode = `WM-${randomBytes(3).toString("hex").toUpperCase()}`;
    const now = Timestamp.now();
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
      selectedOptions: sanitizeSelectedOptions(req.body?.selectedOptions),
      variantSummary: buildVariantSummary(sanitizeSelectedOptions(req.body?.selectedOptions)),
      ...(deliveryLocation ? { deliveryLocation } : {}),
      referralCode,
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${SHOP_ORDERS_COLLECTION}/${orderId}`).set(record);

    // Automatic Reseller Commission on Order (PENDING until shop marks DELIVERED; self-referral blocked)
    if (referralCode) {
      try {
        const rSnap = await adminDb.collection(RESELLERS_COLLECTION).where("code", "==", referralCode).limit(1).get();
        if (!rSnap.empty) {
          const rDoc = rSnap.docs[0];
          const r = rDoc.data();
          const rStatus = r.status === "ACTIVE" ? "APPROVED" : r.status;
          let partnerDoc = null;
          if (r.referredByPartnerCode) {
            const pSnap = await adminDb.collection(PARTNERS_COLLECTION).where("partnerCode", "==", r.referredByPartnerCode).limit(1).get().catch(() => null);
            if (pSnap && !pSnap.empty) partnerDoc = pSnap.docs[0].data() || null;
          }
          const samePhoneSnap = buyerPhone
            ? await adminDb.collection(SHOP_ORDERS_COLLECTION).where("buyerPhone", "==", buyerPhone).limit(10).get().catch(() => null)
            : null;
          const priorSamePhoneOrderCount = samePhoneSnap
            ? samePhoneSnap.docs.filter(d => d.id !== orderId).length
            : 0;
          const fraud = evaluateReferralFraud({
            buyerUid: uid,
            buyerPhone,
            shopOwnerUid: shop.ownerUid || "",
            shopWhatsapp: shop.whatsapp || "",
            resellerUid: rDoc.id,
            resellerPhone: r.phone || "",
            resellerPayoutNumber: r.payoutNumber || "",
            partnerUid: partnerDoc?.uid || "",
            partnerWhatsapp: partnerDoc?.whatsapp || "",
            partnerPayoutNumber: partnerDoc?.payoutNumber || "",
            priorSamePhoneOrderCount
          });
          if (fraud.flagRepeatPhone) {
            await notifyAdminSecurityAlert({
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
              await adminDb.doc(`${COMMISSIONS_COLLECTION}/${commId}`).set({
                kind: "ORDER_REFERRAL",
                orderId,
                orderCode,
                productId,
                productTitle: record.productTitle,
                shopId: prod.shopId,
                shopName: record.shopName,
                resellerUid: rDoc.id,
                resellerCode: r.code || referralCode,
                resellerName: r.displayName || "",
                payoutNumber: r.payoutNumber || "",
                amount: commissionAmt,
                description: `Order ${orderCode}: ${record.productTitle} × ${quantity}`,
                status: "PENDING",
                ...(fraud.flagRepeatPhone ? { fraudFlag: "REPEAT_BUYER_PHONE", samePhoneOrderCount: fraud.samePhoneOrderCount } : {}),
                createdAt: now
              });
              // Update reseller link stats if saved
              const linkId = `lnk_${rDoc.id.slice(0, 12)}_${productId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
              const linkRef = adminDb.doc(`${RESELLER_LINKS_COLLECTION}/${linkId}`);
              const linkSnap = await linkRef.get().catch(() => null);
              if (linkSnap?.exists) {
                await linkRef.update({
                  ordersCount: (Number(linkSnap.data().ordersCount) || 0) + 1,
                  totalSales: (Number(linkSnap.data().totalSales) || 0) + subtotal,
                  updatedAt: now
                }).catch(() => {});
              }
              await adminDb.collection("notifications").add({
                uid: rDoc.id,
                type: "REFERRAL_ORDER_PENDING",
                title: `Referral Order ${orderCode}: Rs. ${commissionAmt.toLocaleString()} Pending`,
                message: `Someone ordered ${quantity}× ${record.productTitle} using your link! Rs. ${commissionAmt.toLocaleString()} moves to your Available Balance when delivered.`,
                read: false,
                createdAt: now
              }).catch(() => {});
              // Partner earns 10% of reseller's order commission (blocked on self-order/phone match)
              if (r.referredByPartnerCode && !fraud.blockPartnerCommission) {
                const partnerShare = Math.round(commissionAmt * (PARTNER_TEAM_COMMISSION_PCT / 100));
                if (partnerShare > 0) {
                  await creditPartnerCommission({
                    commId: `pcom_ord_${orderId}`,
                    partnerCode: r.referredByPartnerCode,
                    excludeUid: uid,
                    kind: "TEAM_SHARE",
                    amount: partnerShare,
                    status: "PENDING",
                    description: `Team 10% (${r.displayName || "Reseller"} · ${orderCode})`,
                    shopId: prod.shopId,
                    shopName: record.shopName,
                    resellerUid: rDoc.id,
                    resellerName: r.displayName || "",
                    orderId,
                    orderCode
                  }).catch(() => {});
                }
              }
            }
          }
        }
      } catch (commErr) {
        console.warn("auto order commission warning:", commErr?.message || commErr);
      }
    }

    if (shop.ownerUid) {
      await adminDb.collection("notifications").add({
        uid: shop.ownerUid,
        type: "NEW_SHOP_ORDER",
        title: `New Order ${orderCode}: Rs. ${totalAmount.toLocaleString()}`,
        message: `${buyerName} (${city}) ordered ${quantity}× ${record.productTitle} via ${paymentMethod === "COD" ? "Cash on Delivery" : paymentMethod.replace("ONLINE_", "")}.`,
        read: false,
        createdAt: now
      }).catch(() => {});
    }

    res.status(201).json({ ok: true, order: serializeOrder(orderId, record) });
  } catch (e) {
    console.error("create order error:", e);
    res.status(500).json({ error: "Could not place order right now. Please try again." });
  }
});

app.get("/api/my/orders", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const snap = await adminDb.collection(SHOP_ORDERS_COLLECTION).where("buyerUid", "==", uid).limit(60).get();
    const orders = snap.docs
      .map(d => serializeOrder(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, orders });
  } catch (e) {
    console.error("my orders error:", e);
    res.status(500).json({ error: "Could not load your orders." });
  }
});

app.get("/api/my/shops/:shopId/orders", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const isAdmin = req.authUser.emailVerified && String(req.authUser.email || "").toLowerCase() === ADMIN_EMAIL;
    if (shopSnap.data().ownerUid !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ error: "Not authorized to view orders for this shop." });
    }
    const snap = await adminDb.collection(SHOP_ORDERS_COLLECTION).where("shopId", "==", shopId).limit(100).get();
    const orders = snap.docs
      .map(d => serializeOrder(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ ok: true, orders });
  } catch (e) {
    console.error("shop orders error:", e);
    res.status(500).json({ error: "Could not load shop orders." });
  }
});

// ---------- Shopkeeper Reseller-Commission Due & SadaPay TID Settlement ----------
app.get("/api/my/shops/:shopId/commission-due", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const isAdmin = req.authUser.emailVerified && String(req.authUser.email || "").toLowerCase() === ADMIN_EMAIL;
    if (shopSnap.data().ownerUid !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ error: "Not authorized to view commission dues for this shop." });
    }
    const [commSnap, setSnap] = await Promise.all([
      adminDb.collection(COMMISSIONS_COLLECTION).where("shopId", "==", shopId).limit(250).get(),
      adminDb.collection(SHOP_SETTLEMENTS_COLLECTION).where("shopId", "==", shopId).limit(100).get().catch(() => ({ docs: [] }))
    ]);
    const commissions = commSnap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt) || 0 }));
    const settlements = setSnap.docs
      .map(d => serializeSettlement(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt);
    const summary = computeShopCommissionSummary(commissions, settlements);
    res.json({ ok: true, summary, settlements, paymentDetails: SADAPAY_DETAILS });
  } catch (e) {
    console.error("shop commission due error:", e);
    res.status(500).json({ error: "Could not load commission dues." });
  }
});

app.post("/api/my/shops/:shopId/commission-settlements", settlementLimiter, requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shop = shopSnap.data();
    if (shop.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "Only the shop owner can submit commission payment TID." });
    }
    if (String(shop.status || "").toUpperCase() !== "APPROVED") {
      return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai." });
    }

    const [commSnap, setSnap] = await Promise.all([
      adminDb.collection(COMMISSIONS_COLLECTION).where("shopId", "==", shopId).limit(250).get(),
      adminDb.collection(SHOP_SETTLEMENTS_COLLECTION).where("shopId", "==", shopId).limit(100).get().catch(() => ({ docs: [] }))
    ]);
    const commissions = commSnap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: toMs(d.data().createdAt) || 0 }));
    const existingSettlements = setSnap.docs.map(d => serializeSettlement(d.id, d.data()));
    const currentSummary = computeShopCommissionSummary(commissions, existingSettlements);

    const validated = validateSettlementInput({
      amount: req.body?.amount,
      tid: req.body?.tid,
      paymentMethod: req.body?.paymentMethod,
      remainingDue: currentSummary.remainingDue
    });
    if (!validated.ok) return res.status(400).json({ error: validated.error });

    const dup = await isDuplicateTid(validated.value.tidNormalized);
    if (dup) {
      return res.status(409).json({ error: "Yeh Transaction ID (TID) pehle hi use ho chuka hai. Sahi payment receipt check karein." });
    }

    const note = cleanText(req.body?.note, 0, 200) || "";
    const settlementId = `set_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    const record = {
      shopId,
      shopName: String(shop.name || "").slice(0, 100),
      ownerUid: req.authUser.uid,
      amount: validated.value.amount,
      paymentMethod: validated.value.paymentMethod,
      tid: validated.value.tid,
      tidNormalized: validated.value.tidNormalized,
      note,
      status: "PENDING_ADMIN",
      adminNote: "",
      createdAt: now,
      updatedAt: now
    };
    await adminDb.doc(`${SHOP_SETTLEMENTS_COLLECTION}/${settlementId}`).set(record);

    await notifyAdminSecurityAlert({
      type: "ADMIN_COMMISSION_SETTLEMENT",
      title: `Commission Payment TID: Rs. ${record.amount.toLocaleString()}`,
      message: `${record.shopName} ne ${record.paymentMethod} TID (${record.tid}) submit kiya hai. Admin → Partners mein check kar ke approve karein.`
    }).catch(() => {});

    const serialized = serializeSettlement(settlementId, record);
    const nextSettlements = [serialized, ...existingSettlements];
    res.status(201).json({
      ok: true,
      settlement: serialized,
      summary: computeShopCommissionSummary(commissions, nextSettlements)
    });
  } catch (e) {
    console.error("submit commission settlement error:", e);
    res.status(500).json({ error: "Could not submit payment TID right now." });
  }
});

app.post("/api/admin/commission-settlements/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid settlement id." });
    if (action !== "approve" && action !== "reject") return res.status(400).json({ error: "Invalid action." });
    const ref = adminDb.doc(`${SHOP_SETTLEMENTS_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Settlement record not found." });
    const data = snap.data();
    const adminNote = cleanText(req.body?.note, 0, 250) || "";
    const now = Timestamp.now();

    if (action === "approve") {
      const dup = await isDuplicateTid(String(data.tidNormalized || normalizeTid(data.tid)), id);
      if (dup) {
        return res.status(409).json({ error: "Duplicate TID detected — cannot approve." });
      }
      await ref.update({ status: "APPROVED", adminNote, reviewedAt: now, reviewedBy: req.admin.uid, updatedAt: now });
      if (data.ownerUid) {
        await adminDb.collection("notifications").add({
          uid: data.ownerUid,
          type: "COMMISSION_SETTLEMENT_APPROVED",
          title: `Commission Payment Confirmed: Rs. ${Number(data.amount || 0).toLocaleString()}`,
          message: `Aap ka ${data.paymentMethod} TID (${data.tid}) ${data.shopName} ke liye verify ho gaya hai.`,
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      await writeLog(req.admin, "COMMISSION_SETTLEMENT_APPROVE", "settlement", id, `${data.shopName} Rs.${data.amount}`);
      return res.json({ ok: true, status: "APPROVED" });
    }

    await ref.update({ status: "REJECTED", adminNote, reviewedAt: now, reviewedBy: req.admin.uid, updatedAt: now });
    if (data.ownerUid) {
      await adminDb.collection("notifications").add({
        uid: data.ownerUid,
        type: "COMMISSION_SETTLEMENT_REJECTED",
        title: `Commission TID Rejected: Rs. ${Number(data.amount || 0).toLocaleString()}`,
        message: `Aap ka ${data.paymentMethod} TID (${data.tid}) verify nahi ho saka.${adminNote ? ` Reason: ${adminNote}` : ""} Dobara sahi TID bhejein.`,
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await writeLog(req.admin, "COMMISSION_SETTLEMENT_REJECT", "settlement", id, `${data.shopName} Rs.${data.amount}`);
    return res.json({ ok: true, status: "REJECTED" });
  } catch (e) {
    console.error("admin commission settlement action error:", e);
    res.status(500).json({ error: "Could not update settlement." });
  }
});

// ---------- Manual-Payout Ledger System (Zero Automatic Bank/API Transfers) ----------
const LEDGER_CLAIMS_COLLECTION = "partner_onboarding_claims";
const SHOP_WALLETS_COLLECTION = "shop_commission_wallets";
const SHOP_TOPUPS_COLLECTION = "shop_wallet_topups";
const RESELLER_ORDERS_COLLECTION = "reseller_orders";
const USER_WALLETS_COLLECTION = "user_wallets";
const PAYOUT_REQUESTS_COLLECTION = "payout_requests";

const ledgerSubmitLimiter = rateLimit(20, 15 * 60 * 1000, "manual-ledger-submit");

function serializeLedgerClaim(id, d = {}) {
  return {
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
    created_at: toMs(d.created_at) || 0,
    approved_at: toMs(d.approved_at) || 0,
    paid_at: toMs(d.paid_at) || 0
  };
}

function serializeShopWallet(shopId, d = {}) {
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
}

function serializeTopup(id, d = {}) {
  return {
    id,
    shop_id: String(d.shop_id || ""),
    shop_name: String(d.shop_name || ""),
    amount_pkr: Math.max(0, Math.round(Number(d.amount_pkr) || 0)),
    payment_tid: String(d.payment_tid || ""),
    payment_method: String(d.payment_method || "JazzCash"),
    status: String(d.status || "pending"),
    created_at: toMs(d.created_at) || 0,
    approved_at: toMs(d.approved_at) || 0
  };
}

function serializeResellerOrder(id, d = {}) {
  return {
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
    created_at: toMs(d.created_at) || 0,
    delivered_at: toMs(d.delivered_at) || 0,
    settle_after: toMs(d.settle_after) || 0,
    settled_at: toMs(d.settled_at) || 0
  };
}

function serializeUserWallet(id, d = {}) {
  return {
    id,
    user_id: String(d.user_id || ""),
    role: String(d.role || "reseller"),
    display_name: String(d.display_name || ""),
    payout_method: String(d.payout_method || "JazzCash"),
    payout_number: String(d.payout_number || ""),
    pending_pkr: Math.max(0, Math.round(Number(d.pending_pkr) || 0)),
    available_pkr: Math.max(0, Math.round(Number(d.available_pkr) || 0)),
    total_paid_pkr: Math.max(0, Math.round(Number(d.total_paid_pkr) || 0))
  };
}

function serializePayoutRequest(id, d = {}) {
  return {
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
    requested_at: toMs(d.requested_at) || 0,
    paid_at: toMs(d.paid_at) || 0
  };
}

async function isLedgerTidUsed(tidNorm, excludeId = "") {
  if (!tidNorm || tidNorm.length < 5) return false;
  try {
    const [claimSnap, topupSnap, legacyDup] = await Promise.all([
      adminDb.collection(LEDGER_CLAIMS_COLLECTION).where("payment_tid_norm", "==", tidNorm).limit(5).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_TOPUPS_COLLECTION).where("payment_tid_norm", "==", tidNorm).limit(5).get().catch(() => ({ docs: [] })),
      isDuplicateTid(tidNorm, excludeId)
    ]);
    if (legacyDup) return true;
    if (claimSnap.docs.some(d => d.id !== excludeId && d.data()?.status !== "rejected")) return true;
    if (topupSnap.docs.some(d => d.id !== excludeId && d.data()?.status !== "rejected")) return true;
  } catch { /* fail soft only if query unavailable */ }
  return false;
}

app.get("/api/ledger/my-summary", requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const pWalletId = ledgerWalletDocId("partner", uid);
    const rWalletId = ledgerWalletDocId("reseller", uid);
    const [pwSnap, rwSnap, reqSnap, claimSnap, roSnap, swAllSnap] = await Promise.all([
      adminDb.doc(`${USER_WALLETS_COLLECTION}/${pWalletId}`).get(),
      adminDb.doc(`${USER_WALLETS_COLLECTION}/${rWalletId}`).get(),
      adminDb.collection(PAYOUT_REQUESTS_COLLECTION).where("user_id", "==", uid).limit(60).get().catch(() => ({ docs: [] })),
      adminDb.collection(LEDGER_CLAIMS_COLLECTION).where("partner_id", "==", uid).limit(60).get().catch(() => ({ docs: [] })),
      adminDb.collection(RESELLER_ORDERS_COLLECTION).where("reseller_id", "==", uid).limit(80).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_WALLETS_COLLECTION).limit(250).get().catch(() => ({ docs: [] }))
    ]);
    const activeResellerShopIds = swAllSnap.docs
      .filter(d => isShopWalletResellerActive(d.data()))
      .map(d => d.id);
    res.json({
      ok: true,
      manualAccount: MANUAL_PAYOUT_ACCOUNT,
      partnerWallet: serializeUserWallet(pWalletId, pwSnap.exists ? pwSnap.data() : emptyUserWallet(uid, "partner")),
      resellerWallet: serializeUserWallet(rWalletId, rwSnap.exists ? rwSnap.data() : emptyUserWallet(uid, "reseller")),
      payoutRequests: reqSnap.docs.map(d => serializePayoutRequest(d.id, d.data())).sort((a, b) => b.requested_at - a.requested_at),
      onboardingClaims: claimSnap.docs.map(d => serializeLedgerClaim(d.id, d.data())).sort((a, b) => b.created_at - a.created_at),
      resellerOrders: roSnap.docs.map(d => serializeResellerOrder(d.id, d.data())).sort((a, b) => b.created_at - a.created_at),
      activeResellerShopIds
    });
  } catch (e) {
    console.error("ledger my summary error:", e);
    res.status(500).json({ error: "Could not load payout ledger summary." });
  }
});

app.post("/api/ledger/onboarding-claims", ledgerSubmitLimiter, requireSignedIn, async (req, res) => {
  try {
    const validated = validateOnboardingClaimInput({
      shopId: req.body?.shop_id ?? req.body?.shopId,
      paymentTid: req.body?.payment_tid ?? req.body?.paymentTid,
      paymentMethod: req.body?.payment_method ?? req.body?.paymentMethod,
      feePaidPkr: req.body?.fee_paid_pkr ?? req.body?.feePaidPkr
    });
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    const shopId = validated.value.shop_id;
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop ID." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shop = shopSnap.data();

    const dup = await isLedgerTidUsed(validated.value.payment_tid_norm);
    if (dup) {
      return res.status(409).json({ error: "This payment TID has already been submitted. Duplicate TIDs are not allowed." });
    }

    // Resolve optional partner from referral code or caller's partner profile
    let partnerId = "";
    let partnerName = "";
    let partnerPayoutNumber = "";
    const partnerCode = String(req.body?.partner_code || req.body?.partnerCode || "").trim().toUpperCase();
    if (partnerCode) {
      const pSnap = await adminDb.collection(PARTNERS_COLLECTION).where("partnerCode", "==", partnerCode).limit(1).get().catch(() => ({ empty: true, docs: [] }));
      if (!pSnap.empty) {
        const pd = pSnap.docs[0].data();
        partnerId = String(pd.uid || pSnap.docs[0].id || "");
        partnerName = String(pd.name || pd.shopName || "");
        partnerPayoutNumber = String(pd.payoutNumber || pd.whatsapp || "");
      }
    }
    if (!partnerId && req.authUser.uid !== shop.ownerUid) {
      const myPartnerSnap = await adminDb.collection(PARTNERS_COLLECTION).where("uid", "==", req.authUser.uid).limit(1).get().catch(() => ({ empty: true, docs: [] }));
      if (!myPartnerSnap.empty) {
        const pd = myPartnerSnap.docs[0].data();
        partnerId = req.authUser.uid;
        partnerName = String(pd.name || req.authUser.displayName || "");
        partnerPayoutNumber = String(pd.payoutNumber || pd.whatsapp || "");
      }
    }
    if (req.body?.partner_payout_number && !partnerPayoutNumber) {
      partnerPayoutNumber = normalizePkWhatsapp(req.body.partner_payout_number) || "";
    }
    if (!partnerId && shop.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "Only the shop owner or a registered partner can submit this onboarding claim." });
    }

    const claimId = `clm_${randomBytes(8).toString("hex")}`;
    const nowMs = Date.now();
    const hasPartner = Boolean(partnerId);
    const record = {
      shop_id: shopId,
      shop_name: String(shop.name || "").slice(0, 100),
      submitted_by_uid: req.authUser.uid,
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
      created_at: Timestamp.fromMillis(nowMs),
      approved_at: null,
      paid_at: null
    };
    await adminDb.doc(`${LEDGER_CLAIMS_COLLECTION}/${claimId}`).set(record);
    await notifyAdminSecurityAlert({
      type: "ADMIN_ONBOARDING_CLAIM",
      title: `Onboarding Claim: Rs. ${record.fee_paid_pkr} (${record.shop_name})`,
      message: `${record.payment_method} TID ${record.payment_tid}${partnerName ? ` · Partner: ${partnerName}` : ""}. Review in Payout Queue.`
    }).catch(() => {});
    res.status(201).json({ ok: true, claim: serializeLedgerClaim(claimId, record) });
  } catch (e) {
    console.error("create onboarding claim error:", e);
    res.status(500).json({ error: "Could not submit onboarding claim." });
  }
});

app.get("/api/my/shops/:shopId/commission-wallet", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop ID." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const isAdmin = req.authUser.emailVerified && String(req.authUser.email || "").toLowerCase() === ADMIN_EMAIL;
    if (shopSnap.data().ownerUid !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ error: "Not authorized to view this shop commission wallet." });
    }
    const [walletSnap, topupSnap, roSnap, claimSnap] = await Promise.all([
      adminDb.doc(`${SHOP_WALLETS_COLLECTION}/${shopId}`).get(),
      adminDb.collection(SHOP_TOPUPS_COLLECTION).where("shop_id", "==", shopId).limit(50).get().catch(() => ({ docs: [] })),
      adminDb.collection(RESELLER_ORDERS_COLLECTION).where("shop_id", "==", shopId).limit(80).get().catch(() => ({ docs: [] })),
      adminDb.collection(LEDGER_CLAIMS_COLLECTION).where("shop_id", "==", shopId).limit(20).get().catch(() => ({ docs: [] }))
    ]);
    res.json({
      ok: true,
      manualAccount: MANUAL_PAYOUT_ACCOUNT,
      wallet: serializeShopWallet(shopId, walletSnap.exists ? walletSnap.data() : { shop_name: shopSnap.data().name }),
      topups: topupSnap.docs.map(d => serializeTopup(d.id, d.data())).sort((a, b) => b.created_at - a.created_at),
      resellerOrders: roSnap.docs.map(d => serializeResellerOrder(d.id, d.data())).sort((a, b) => b.created_at - a.created_at),
      onboardingClaims: claimSnap.docs.map(d => serializeLedgerClaim(d.id, d.data())).sort((a, b) => b.created_at - a.created_at)
    });
  } catch (e) {
    console.error("shop commission wallet error:", e);
    res.status(500).json({ error: "Could not load shop commission wallet." });
  }
});

app.post("/api/my/shops/:shopId/wallet-topups", ledgerSubmitLimiter, requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop ID." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shop = shopSnap.data();
    if (shop.ownerUid !== req.authUser.uid) {
      return res.status(403).json({ error: "Only the shop owner can submit a wallet top-up." });
    }
    const validated = validateWalletTopupInput({
      amountPkr: req.body?.amount_pkr ?? req.body?.amountPkr,
      paymentTid: req.body?.payment_tid ?? req.body?.paymentTid,
      paymentMethod: req.body?.payment_method ?? req.body?.paymentMethod
    });
    if (!validated.ok) return res.status(400).json({ error: validated.error });
    const existingTopupsSnap = await adminDb.collection(SHOP_TOPUPS_COLLECTION).where("shop_id", "==", shopId).limit(30).get().catch(() => ({ docs: [] }));
    const hasPendingTopup = existingTopupsSnap.docs.some(d => String(d.data()?.status || "").toLowerCase() === "pending");
    if (hasPendingTopup) {
      return res.status(409).json({ error: "A deposit is already pending admin approval for this shop. Please wait before submitting another TID." });
    }
    const dup = await isLedgerTidUsed(validated.value.payment_tid_norm);
    if (dup) {
      return res.status(409).json({ error: "This payment TID has already been used. Please double-check your receipt." });
    }
    const topupId = `top_${randomBytes(8).toString("hex")}`;
    const record = {
      shop_id: shopId,
      shop_name: String(shop.name || "").slice(0, 100),
      owner_uid: req.authUser.uid,
      amount_pkr: validated.value.amount_pkr,
      payment_tid: validated.value.payment_tid,
      payment_tid_norm: validated.value.payment_tid_norm,
      payment_method: validated.value.payment_method,
      status: "pending",
      created_at: Timestamp.now(),
      approved_at: null
    };
    await adminDb.doc(`${SHOP_TOPUPS_COLLECTION}/${topupId}`).set(record);
    await notifyAdminSecurityAlert({
      type: "ADMIN_WALLET_TOPUP",
      title: `Shop Wallet Top-up: Rs. ${record.amount_pkr} (${record.shop_name})`,
      message: `${record.payment_method} TID ${record.payment_tid} sent to ${MANUAL_PAYOUT_ACCOUNT.displayNumber}. Review in Payout Queue.`
    }).catch(() => {});
    res.status(201).json({ ok: true, topup: serializeTopup(topupId, record) });
  } catch (e) {
    console.error("wallet topup error:", e);
    res.status(500).json({ error: "Could not submit wallet top-up." });
  }
});

app.post("/api/my/shops/:shopId/reseller-toggle", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop ID." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shop = shopSnap.data();
    const isAdmin = req.authUser.emailVerified && String(req.authUser.email || "").toLowerCase() === ADMIN_EMAIL;
    if (shop.ownerUid !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ error: "Only the shop owner can change Allow Resellers." });
    }
    const rawEnabled = req.body?.enabled ?? req.body?.reseller_opt_in;
    if (typeof rawEnabled !== "boolean") {
      return res.status(400).json({ error: "Please specify enabled as true or false." });
    }
    const swRef = adminDb.doc(`${SHOP_WALLETS_COLLECTION}/${shopId}`);
    const txResult = await adminDb.runTransaction(async tx => {
      const swSnap = await tx.get(swRef);
      const current = swSnap.exists ? { ...emptyShopWallet(shopId), ...swSnap.data() } : emptyShopWallet(shopId);
      const toggled = applyResellerOptInToggle(current, rawEnabled);
      if (!toggled.ok) return toggled;
      tx.set(swRef, { ...toggled.shopWallet, shop_name: shop.name || "" }, { merge: true });
      return toggled;
    });
    if (!txResult.ok) return res.status(400).json({ error: txResult.error });
    res.json({ ok: true, wallet: serializeShopWallet(shopId, txResult.shopWallet) });
  } catch (e) {
    console.error("reseller toggle error:", e);
    res.status(500).json({ error: "Could not update Allow Resellers setting." });
  }
});

app.post("/api/ledger/reseller-orders", ledgerSubmitLimiter, requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.body?.shop_id || req.body?.shopId || "").trim();
    const productId = String(req.body?.product_id || req.body?.productId || "").trim();
    const resellPricePkr = req.body?.resell_price_pkr ?? req.body?.resellPricePkr;
    if (!postIdPattern.test(shopId) || !postIdPattern.test(productId)) {
      return res.status(400).json({ error: "Invalid shop or product ID." });
    }
    const [shopSnap, prodSnap] = await Promise.all([
      adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get(),
      adminDb.doc(`${SHOP_PRODUCTS_COLLECTION}/${productId}`).get()
    ]);
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    if (!prodSnap.exists) return res.status(404).json({ error: "Product not found." });
    const shop = shopSnap.data();
    const prod = prodSnap.data();
    if (prod.shopId !== shopId) return res.status(400).json({ error: "Product does not belong to this shop." });
    if (shop.ownerUid === req.authUser.uid) {
      return res.status(400).json({ error: "Shop owners cannot place reseller COD orders on their own shop." });
    }
    const basePricePkr = Math.max(0, Math.round(Number(prod.price) || 0));
    const orderId = String(req.body?.order_id || `RO-${randomBytes(4).toString("hex").toUpperCase()}`).slice(0, 60);
    const resellerOrderId = `rord_${randomBytes(8).toString("hex")}`;
    const swRef = adminDb.doc(`${SHOP_WALLETS_COLLECTION}/${shopId}`);
    const rwId = ledgerWalletDocId("reseller", req.authUser.uid);
    const rwRef = adminDb.doc(`${USER_WALLETS_COLLECTION}/${rwId}`);
    const roRef = adminDb.doc(`${RESELLER_ORDERS_COLLECTION}/${resellerOrderId}`);

    const txResult = await adminDb.runTransaction(async tx => {
      const [swSnap, rwSnap] = await Promise.all([tx.get(swRef), tx.get(rwRef)]);
      const currentShopWallet = swSnap.exists ? { ...emptyShopWallet(shopId), ...swSnap.data() } : emptyShopWallet(shopId);
      const check = validateResellerCodOrderInput({
        basePricePkr,
        resellPricePkr,
        shopWallet: currentShopWallet
      });
      if (!check.ok) return check;
      const currentResellerWallet = rwSnap.exists
        ? { ...emptyUserWallet(req.authUser.uid, "reseller"), ...rwSnap.data() }
        : emptyUserWallet(req.authUser.uid, "reseller");
      const updated = applyResellerOrderReserve(currentShopWallet, currentResellerWallet, check.value.margin_pkr);
      const record = {
        order_id: orderId,
        shop_id: shopId,
        shop_name: String(shop.name || "").slice(0, 100),
        reseller_id: req.authUser.uid,
        reseller_name: String(req.authUser.displayName || req.authUser.email || "Reseller").slice(0, 100),
        product_id: productId,
        product_title: String(prod.title || "").slice(0, 120),
        base_price_pkr: check.value.base_price_pkr,
        resell_price_pkr: check.value.resell_price_pkr,
        margin_pkr: check.value.margin_pkr,
        delivery_type: "shop_self_delivery_cod",
        buyer_name: cleanText(req.body?.buyer_name || req.body?.buyerName, 0, 80) || "",
        buyer_phone: normalizePkWhatsapp(req.body?.buyer_phone || req.body?.buyerPhone) || "",
        buyer_address: cleanText(req.body?.buyer_address || req.body?.buyerAddress, 0, 260) || "",
        status: "pending_delivery",
        created_at: Timestamp.now(),
        delivered_at: null,
        settle_after: null,
        settled_at: null
      };
      tx.set(swRef, { ...updated.shopWallet, shop_name: String(shop.name || "").slice(0, 100) }, { merge: true });
      tx.set(rwRef, { ...updated.resellerWallet, display_name: record.reseller_name }, { merge: true });
      tx.set(roRef, record);
      return { ok: true, record, shopWallet: updated.shopWallet };
    });

    if (!txResult.ok) return res.status(400).json({ error: txResult.error });
    res.status(201).json({
      ok: true,
      resellerOrder: serializeResellerOrder(resellerOrderId, txResult.record),
      shopWallet: serializeShopWallet(shopId, txResult.shopWallet)
    });
  } catch (e) {
    console.error("create reseller cod order error:", e);
    res.status(500).json({ error: "Could not create reseller COD order." });
  }
});

app.post("/api/ledger/payout-requests", ledgerSubmitLimiter, requireSignedIn, async (req, res) => {
  try {
    const uid = req.authUser.uid;
    const role = String(req.body?.role || "reseller").toLowerCase() === "partner" ? "partner" : "reseller";
    const walletId = ledgerWalletDocId(role, uid);
    const walletRef = adminDb.doc(`${USER_WALLETS_COLLECTION}/${walletId}`);
    const reqId = `po_${randomBytes(8).toString("hex")}`;
    const reqRef = adminDb.doc(`${PAYOUT_REQUESTS_COLLECTION}/${reqId}`);

    const txResult = await adminDb.runTransaction(async tx => {
      const [wSnap, pendingSnap] = await Promise.all([
        tx.get(walletRef),
        adminDb.collection(PAYOUT_REQUESTS_COLLECTION)
          .where("user_id", "==", uid)
          .limit(30)
          .get()
          .catch(() => ({ docs: [] }))
      ]);
      const wallet = wSnap.exists ? { ...emptyUserWallet(uid, role), ...wSnap.data() } : emptyUserWallet(uid, role);
      const alreadyRequested = pendingSnap.docs
        .map(d => d.data())
        .filter(d => d.role === role && d.status === "requested")
        .reduce((sum, d) => sum + Math.max(0, Math.round(Number(d.amount_pkr) || 0)), 0);
      const unreservedAvailable = Math.max(0, (Number(wallet.available_pkr) || 0) - alreadyRequested);
      const check = validatePayoutRequestInput({
        role,
        amountPkr: req.body?.amount_pkr ?? req.body?.amountPkr,
        availablePkr: unreservedAvailable,
        payoutMethod: req.body?.payout_method ?? req.body?.payoutMethod ?? wallet.payout_method,
        payoutNumber: req.body?.payout_number ?? req.body?.payoutNumber ?? wallet.payout_number
      });
      if (!check.ok) return check;
      const record = {
        user_id: uid,
        user_name: String(req.authUser.displayName || req.authUser.email || role).slice(0, 100),
        role: check.value.role,
        amount_pkr: check.value.amount_pkr,
        payout_method: check.value.payout_method,
        payout_number: check.value.payout_number,
        status: "requested",
        paid_tid: null,
        admin_note: "",
        requested_at: Timestamp.now(),
        paid_at: null
      };
      tx.set(walletRef, {
        ...wallet,
        payout_method: check.value.payout_method,
        payout_number: check.value.payout_number,
        display_name: record.user_name
      }, { merge: true });
      tx.set(reqRef, record);
      return { ok: true, record };
    });

    if (!txResult.ok) return res.status(400).json({ error: txResult.error });
    await notifyAdminSecurityAlert({
      type: "ADMIN_PAYOUT_REQUEST",
      title: `Payout Request: Rs. ${txResult.record.amount_pkr} (${txResult.record.role})`,
      message: `${txResult.record.user_name} requested Rs. ${txResult.record.amount_pkr} via ${txResult.record.payout_method} (${txResult.record.payout_number}).`
    }).catch(() => {});
    res.status(201).json({ ok: true, payoutRequest: serializePayoutRequest(reqId, txResult.record) });
  } catch (e) {
    console.error("create payout request error:", e);
    res.status(500).json({ error: "Could not submit payout request." });
  }
});

app.get("/api/admin/payout-ledger", requireAdmin, async (_req, res) => {
  try {
    const [claimsSnap, walletsSnap, topupsSnap, roSnap, uwSnap, prSnap] = await Promise.all([
      adminDb.collection(LEDGER_CLAIMS_COLLECTION).limit(200).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_WALLETS_COLLECTION).limit(200).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_TOPUPS_COLLECTION).limit(200).get().catch(() => ({ docs: [] })),
      adminDb.collection(RESELLER_ORDERS_COLLECTION).limit(250).get().catch(() => ({ docs: [] })),
      adminDb.collection(USER_WALLETS_COLLECTION).limit(250).get().catch(() => ({ docs: [] })),
      adminDb.collection(PAYOUT_REQUESTS_COLLECTION).limit(250).get().catch(() => ({ docs: [] }))
    ]);
    const claims = claimsSnap.docs.map(d => serializeLedgerClaim(d.id, d.data())).sort((a, b) => b.created_at - a.created_at);
    const shopWallets = walletsSnap.docs.map(d => serializeShopWallet(d.id, d.data()));
    const topups = topupsSnap.docs.map(d => serializeTopup(d.id, d.data())).sort((a, b) => b.created_at - a.created_at);
    const resellerOrders = roSnap.docs.map(d => serializeResellerOrder(d.id, d.data())).sort((a, b) => b.created_at - a.created_at);
    const userWallets = uwSnap.docs.map(d => serializeUserWallet(d.id, d.data()));
    const payoutRequests = prSnap.docs.map(d => serializePayoutRequest(d.id, d.data())).sort((a, b) => b.requested_at - a.requested_at);

    const platformSharePkr = claims
      .filter(c => c.status === "approved_unpaid" || c.status === "paid")
      .reduce((s, c) => s + c.platform_share_pkr, 0);
    const totalPaidPkr = payoutRequests
      .filter(p => p.status === "paid")
      .reduce((s, p) => s + p.amount_pkr, 0);

    res.json({
      ok: true,
      manualAccount: MANUAL_PAYOUT_ACCOUNT,
      claims,
      shopWallets,
      topups,
      resellerOrders,
      userWallets,
      payoutRequests,
      summary: {
        pendingClaims: claims.filter(c => c.status === "pending_approval").length,
        pendingTopups: topups.filter(t => t.status === "pending").length,
        pendingOrders: resellerOrders.filter(o => o.status === "pending_delivery" || o.status === "delivered_hold").length,
        pendingPayouts: payoutRequests.filter(p => p.status === "requested").length,
        platformSharePkr,
        totalPaidPkr
      }
    });
  } catch (e) {
    console.error("admin payout ledger error:", e);
    res.status(500).json({ error: "Could not load payout ledger." });
  }
});

app.post("/api/admin/onboarding-claims/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid claim ID." });
    if (action !== "approve" && action !== "reject") return res.status(400).json({ error: "Invalid action." });
    const claimRef = adminDb.doc(`${LEDGER_CLAIMS_COLLECTION}/${id}`);
    const nowMs = Date.now();

    if (action === "reject") {
      const snap = await claimRef.get();
      if (!snap.exists) return res.status(404).json({ error: "Onboarding claim not found." });
      await claimRef.update({ status: "rejected", approved_at: null });
      await writeLog(req.admin, "ONBOARDING_CLAIM_REJECT", "claim", id, snap.data().shop_name || "");
      return res.json({ ok: true, status: "rejected" });
    }

    const txResult = await adminDb.runTransaction(async tx => {
      const claimSnap = await tx.get(claimRef);
      if (!claimSnap.exists) return { notFound: true };
      const claim = claimSnap.data();
      const walletRef = claim.partner_id
        ? adminDb.doc(`${USER_WALLETS_COLLECTION}/${ledgerWalletDocId("partner", claim.partner_id)}`)
        : null;
      const walletSnap = walletRef ? await tx.get(walletRef) : null;
      const resApp = applyClaimApproval(claim, walletSnap?.exists ? walletSnap.data() : null, nowMs);
      if (resApp.alreadyProcessed) return resApp;
      if (!resApp.ok) return resApp;
      tx.update(claimRef, {
        fee_paid_pkr: resApp.claim.fee_paid_pkr,
        partner_commission_pkr: resApp.claim.partner_commission_pkr,
        platform_share_pkr: resApp.claim.platform_share_pkr,
        status: "approved_unpaid",
        approved_at: Timestamp.fromMillis(nowMs)
      });
      if (walletRef && resApp.wallet) {
        tx.set(walletRef, { ...resApp.wallet, display_name: claim.partner_name || "Partner" }, { merge: true });
      }
      return resApp;
    });

    if (txResult.notFound) return res.status(404).json({ error: "Onboarding claim not found." });
    if (txResult.ok === false) return res.status(400).json({ error: txResult.error });
    if (!txResult.alreadyProcessed) {
      await writeLog(req.admin, "ONBOARDING_CLAIM_APPROVE", "claim", id, `${txResult.claim.shop_name} +Rs.${txResult.claim.partner_commission_pkr}`);
    }
    res.json({ ok: true, alreadyProcessed: Boolean(txResult.alreadyProcessed), claim: serializeLedgerClaim(id, txResult.claim) });
  } catch (e) {
    console.error("admin onboarding claim action error:", e);
    res.status(500).json({ error: "Could not update onboarding claim." });
  }
});

app.post("/api/admin/wallet-topups/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid top-up ID." });
    if (action !== "approve" && action !== "reject") return res.status(400).json({ error: "Invalid action." });
    const topupRef = adminDb.doc(`${SHOP_TOPUPS_COLLECTION}/${id}`);
    const nowMs = Date.now();

    if (action === "reject") {
      const snap = await topupRef.get();
      if (!snap.exists) return res.status(404).json({ error: "Top-up not found." });
      await topupRef.update({ status: "rejected" });
      await writeLog(req.admin, "SHOP_TOPUP_REJECT", "topup", id, snap.data().shop_name || "");
      return res.json({ ok: true, status: "rejected" });
    }

    const txResult = await adminDb.runTransaction(async tx => {
      const topSnap = await tx.get(topupRef);
      if (!topSnap.exists) return { notFound: true };
      const topup = topSnap.data();
      const swRef = adminDb.doc(`${SHOP_WALLETS_COLLECTION}/${topup.shop_id}`);
      const swSnap = await tx.get(swRef);
      const resApp = applyTopupApproval(topup, swSnap.exists ? swSnap.data() : emptyShopWallet(topup.shop_id), nowMs);
      if (resApp.alreadyProcessed) return resApp;
      if (!resApp.ok) return resApp;
      tx.update(topupRef, { status: "approved", approved_at: Timestamp.fromMillis(nowMs) });
      tx.set(swRef, { ...resApp.shopWallet, shop_name: topup.shop_name || "" }, { merge: true });
      return resApp;
    });

    if (txResult.notFound) return res.status(404).json({ error: "Top-up not found." });
    if (txResult.ok === false) return res.status(400).json({ error: txResult.error });
    if (!txResult.alreadyProcessed) {
      await writeLog(req.admin, "SHOP_TOPUP_APPROVE", "topup", id, `${txResult.topup.shop_name} +Rs.${txResult.topup.amount_pkr}`);
    }
    res.json({ ok: true, alreadyProcessed: Boolean(txResult.alreadyProcessed), topup: serializeTopup(id, txResult.topup), shopWallet: serializeShopWallet(txResult.topup.shop_id, txResult.shopWallet) });
  } catch (e) {
    console.error("admin wallet topup action error:", e);
    res.status(500).json({ error: "Could not update wallet top-up." });
  }
});

app.post("/api/admin/reseller-orders/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid reseller order ID." });
    if (!["mark-delivered-hold", "settle", "cancel"].includes(action)) {
      return res.status(400).json({ error: "Invalid action." });
    }
    const roRef = adminDb.doc(`${RESELLER_ORDERS_COLLECTION}/${id}`);
    const nowMs = Date.now();

    const txResult = await adminDb.runTransaction(async tx => {
      const roSnap = await tx.get(roRef);
      if (!roSnap.exists) return { notFound: true };
      const order = roSnap.data();
      if (action === "mark-delivered-hold") {
        const holdRes = applyResellerOrderHold(order, nowMs);
        if (holdRes.alreadyProcessed || holdRes.ok === false) return holdRes;
        tx.update(roRef, {
          status: "delivered_hold",
          delivered_at: Timestamp.fromMillis(holdRes.order.delivered_at),
          settle_after: Timestamp.fromMillis(holdRes.order.settle_after)
        });
        return holdRes;
      }

      const swRef = adminDb.doc(`${SHOP_WALLETS_COLLECTION}/${order.shop_id}`);
      const rwRef = adminDb.doc(`${USER_WALLETS_COLLECTION}/${ledgerWalletDocId("reseller", order.reseller_id)}`);
      const [swSnap, rwSnap] = await Promise.all([tx.get(swRef), tx.get(rwRef)]);
      const sw = swSnap.exists ? swSnap.data() : emptyShopWallet(order.shop_id);
      const rw = rwSnap.exists ? rwSnap.data() : emptyUserWallet(order.reseller_id, "reseller");

      if (action === "cancel") {
        const cancelRes = applyResellerOrderCancel(order, sw, rw);
        if (cancelRes.alreadyProcessed || cancelRes.ok === false) return cancelRes;
        tx.update(roRef, { status: "cancelled" });
        tx.set(swRef, cancelRes.shopWallet, { merge: true });
        tx.set(rwRef, cancelRes.resellerWallet, { merge: true });
        return cancelRes;
      }

      const settleRes = applyResellerOrderSettle(order, sw, rw, nowMs);
      if (settleRes.alreadyProcessed || settleRes.ok === false) return settleRes;
      tx.update(roRef, {
        status: "settled",
        delivered_at: Timestamp.fromMillis(settleRes.order.delivered_at),
        settle_after: Timestamp.fromMillis(settleRes.order.settle_after),
        settled_at: Timestamp.fromMillis(nowMs)
      });
      tx.set(swRef, settleRes.shopWallet, { merge: true });
      tx.set(rwRef, settleRes.resellerWallet, { merge: true });
      return settleRes;
    });

    if (txResult.notFound) return res.status(404).json({ error: "Reseller order not found." });
    if (txResult.ok === false) return res.status(400).json({ error: txResult.error });
    if (!txResult.alreadyProcessed) {
      await writeLog(req.admin, `RESELLER_ORDER_${action.toUpperCase()}`, "reseller_order", id, txResult.order.order_id || "");
    }
    res.json({ ok: true, alreadyProcessed: Boolean(txResult.alreadyProcessed), resellerOrder: serializeResellerOrder(id, txResult.order) });
  } catch (e) {
    console.error("admin reseller order action error:", e);
    res.status(500).json({ error: "Could not update reseller order." });
  }
});

app.post("/api/admin/payout-requests/:id/:action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const action = String(req.params.action || "").toLowerCase();
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid payout request ID." });
    if (action !== "mark-paid" && action !== "reject") return res.status(400).json({ error: "Invalid action." });
    const reqRef = adminDb.doc(`${PAYOUT_REQUESTS_COLLECTION}/${id}`);
    const nowMs = Date.now();
    const paidTid = cleanText(req.body?.paid_tid ?? req.body?.paidTid ?? req.body?.txRef, 0, 60) || "";
    const adminNote = cleanText(req.body?.note, 0, 200) || "";

    if (action === "reject") {
      const snap = await reqRef.get();
      if (!snap.exists) return res.status(404).json({ error: "Payout request not found." });
      await reqRef.update({ status: "rejected", admin_note: adminNote });
      await writeLog(req.admin, "PAYOUT_REQUEST_REJECT", "payout", id, `${snap.data().user_name} Rs.${snap.data().amount_pkr}`);
      return res.json({ ok: true, status: "rejected" });
    }

    const txResult = await adminDb.runTransaction(async tx => {
      const pSnap = await tx.get(reqRef);
      if (!pSnap.exists) return { notFound: true };
      const payoutReq = pSnap.data();
      const wRef = adminDb.doc(`${USER_WALLETS_COLLECTION}/${ledgerWalletDocId(payoutReq.role, payoutReq.user_id)}`);
      const wSnap = await tx.get(wRef);
      const wallet = wSnap.exists ? wSnap.data() : emptyUserWallet(payoutReq.user_id, payoutReq.role, payoutReq.payout_method, payoutReq.payout_number);
      const resPaid = applyPayoutMarkPaid(payoutReq, wallet, paidTid, nowMs);
      if (resPaid.alreadyProcessed || resPaid.ok === false) return resPaid;
      tx.update(reqRef, {
        status: "paid",
        paid_tid: resPaid.payoutReq.paid_tid,
        admin_note: adminNote,
        paid_at: Timestamp.fromMillis(nowMs)
      });
      tx.set(wRef, resPaid.wallet, { merge: true });
      return resPaid;
    });

    if (txResult.notFound) return res.status(404).json({ error: "Payout request not found." });
    if (txResult.ok === false) return res.status(400).json({ error: txResult.error });
    if (!txResult.alreadyProcessed) {
      await writeLog(req.admin, "PAYOUT_REQUEST_PAID", "payout", id, `${txResult.payoutReq.user_name} Rs.${txResult.payoutReq.amount_pkr} TID:${txResult.payoutReq.paid_tid}`);
    }
    res.json({ ok: true, alreadyProcessed: Boolean(txResult.alreadyProcessed), payoutRequest: serializePayoutRequest(id, txResult.payoutReq) });
  } catch (e) {
    console.error("admin payout request action error:", e);
    res.status(500).json({ error: "Could not update payout request." });
  }
});

app.post("/api/orders/:orderId/status", requireSignedIn, async (req, res) => {
  try {
    const orderId = String(req.params.orderId || "");
    if (!postIdPattern.test(orderId)) return res.status(400).json({ error: "Invalid order id." });
    const nextStatus = String(req.body?.status || "").toUpperCase();
    if (!ORDER_STATUSES.has(nextStatus)) return res.status(400).json({ error: "Invalid order status." });
    const ref = adminDb.doc(`${SHOP_ORDERS_COLLECTION}/${orderId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Order not found." });
    const data = snap.data();
    const isAdmin = req.authUser.emailVerified && String(req.authUser.email || "").toLowerCase() === ADMIN_EMAIL;
    if (data.shopOwnerUid !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ error: "Not authorized to update this order." });
    }
    if (!isAdmin && data.shopId) {
      const parentShopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${data.shopId}`).get();
      const parentShop = parentShopSnap.exists ? parentShopSnap.data() : null;
      if (!parentShop || String(parentShop.status || "").toUpperCase() !== "APPROVED") {
        return res.status(403).json({ error: "Aap ki dukaan abhi Admin approval ke intezar mein hai. Approval ke baad dashboard khulega." });
      }
    }
    const patch = { status: nextStatus, updatedAt: Timestamp.now() };
    if (nextStatus === "DELIVERED") patch.paymentStatus = "PAID";
    else if (nextStatus === "CONFIRMED" && data.paymentMethod !== "COD" && req.body?.markPaid) patch.paymentStatus = "PAID";
    else if (nextStatus === "CANCELLED" || nextStatus === "RETURNED") patch.paymentStatus = nextStatus;
    await ref.update(patch);

    // Sync automatic reseller commission when order is DELIVERED, RETURNED or CANCELLED
    if (nextStatus === "DELIVERED" || nextStatus === "RETURNED" || nextStatus === "CANCELLED") {
      try {
        const commRef = adminDb.doc(`${COMMISSIONS_COLLECTION}/com_ord_${orderId}`);
        const commSnap = await commRef.get();
        if (commSnap.exists) {
          const c = commSnap.data();
          if (nextStatus === "DELIVERED" && c.status === "PENDING") {
            await commRef.update({ status: "APPROVED", approvedAt: Timestamp.now() });
            if (c.resellerUid) {
              await adminDb.collection("notifications").add({
                uid: c.resellerUid,
                type: "COMMISSION_APPROVED",
                title: `Rs. ${Number(c.amount || 0).toLocaleString()} Added to Balance!`,
                message: `Order ${data.orderCode} was delivered! You can withdraw once your balance reaches Rs. ${MIN_WITHDRAWAL_PKR}.`,
                read: false,
                createdAt: Timestamp.now()
              }).catch(() => {});
            }
          } else if ((nextStatus === "CANCELLED" || nextStatus === "RETURNED") && c.status !== "PAID") {
            await commRef.update({ status: nextStatus, updatedAt: Timestamp.now() });
          }
        }
        // Sync matching Partner 10% Team Share
        const pCommRef = adminDb.doc(`${PARTNER_COMMISSIONS_COLLECTION}/pcom_ord_${orderId}`);
        const pCommSnap = await pCommRef.get();
        if (pCommSnap.exists) {
          const pc = pCommSnap.data();
          if (nextStatus === "DELIVERED" && pc.status === "PENDING") {
            await pCommRef.update({ status: "APPROVED", approvedAt: Timestamp.now() });
          } else if ((nextStatus === "CANCELLED" || nextStatus === "RETURNED") && pc.status !== "PAID") {
            await pCommRef.update({ status: nextStatus, updatedAt: Timestamp.now() });
          }
        }
      } catch { /* ignore sync warning */ }
    }

    if (data.buyerUid) {
      await adminDb.collection("notifications").add({
        uid: data.buyerUid,
        type: "ORDER_STATUS_UPDATE",
        title: `Order ${data.orderCode}: ${nextStatus}`,
        message: `${data.shopName || "The shop"} updated your order for ${data.productTitle || "your item"} to ${nextStatus}.`,
        read: false,
        createdAt: Timestamp.now()
      }).catch(() => {});
    }
    res.json({ ok: true, order: serializeOrder(orderId, { ...data, ...patch }) });
  } catch (e) {
    console.error("update order status error:", e);
    res.status(500).json({ error: "Could not update order status." });
  }
});

// Seller analytics (Today, Weekly 7-day chart, Order breakdown, Products & Ratings)
app.get("/api/my/shops/:shopId/analytics", requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`).get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const isAdmin = req.authUser.emailVerified && String(req.authUser.email || "").toLowerCase() === ADMIN_EMAIL;
    if (shopSnap.data().ownerUid !== req.authUser.uid && !isAdmin) {
      return res.status(403).json({ error: "Not authorized to view analytics for this shop." });
    }
    const [ordersSnap, prodsSnap, reviewsSnap] = await Promise.all([
      adminDb.collection(SHOP_ORDERS_COLLECTION).where("shopId", "==", shopId).limit(400).get(),
      adminDb.collection(SHOP_PRODUCTS_COLLECTION).where("shopId", "==", shopId).limit(200).get(),
      adminDb.collection(SHOP_REVIEWS_COLLECTION).where("shopId", "==", shopId).limit(200).get()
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
      const entry = {
        dateKey: key,
        label: i === 0 ? "Today" : dayNames[d.getUTCDay()],
        orders: 0,
        revenue: 0
      };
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

    for (const doc of ordersSnap.docs) {
      const o = doc.data();
      const status = String(o.status || "PENDING").toUpperCase();
      const amount = Math.max(0, Math.round(Number(o.totalAmount) || 0));
      const ms = toMs(o.createdAt);
      const key = ms ? toPkDateKey(ms) : "";
      totalOrders++;
      if (status === "PENDING") pendingOrders++;
      else if (status === "CONFIRMED") confirmedOrders++;
      else if (status === "SHIPPED") shippedOrders++;
      else if (status === "DELIVERED") deliveredOrders++;
      else if (status === "CANCELLED") cancelledOrders++;

      if (status !== "CANCELLED") {
        totalRevenue += amount;
        if (key === todayKey) {
          ordersToday++;
          revenueToday += amount;
        }
        const w = weeklyMap.get(key);
        if (w) {
          w.orders++;
          w.revenue += amount;
          weeklyOrders++;
          weeklyRevenue += amount;
        }
      } else if (key === todayKey) {
        ordersToday++;
      }
    }

    let inStockProducts = 0;
    let outOfStockProducts = 0;
    for (const doc of prodsSnap.docs) {
      const p = doc.data();
      if (p.stockStatus === "OUT_OF_STOCK") outOfStockProducts++;
      else inStockProducts++;
    }

    const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    let ratingSum = 0;
    const recentReviews = [];
    for (const doc of reviewsSnap.docs) {
      const r = doc.data();
      const stars = Math.min(5, Math.max(1, Math.round(Number(r.stars) || 0)));
      distribution[stars] = (distribution[stars] || 0) + 1;
      ratingSum += stars;
      recentReviews.push({
        id: doc.id,
        stars,
        comment: String(r.comment || ""),
        reviewerName: String(r.reviewerName || "Verified Buyer"),
        createdAt: toMs(r.updatedAt || r.createdAt)
      });
    }
    recentReviews.sort((a, b) => b.createdAt - a.createdAt);
    const totalReviews = reviewsSnap.size;
    const avgRating = totalReviews ? Math.round((ratingSum / totalReviews) * 10) / 10 : 0;

    res.json({
      ok: true,
      today: { orders: ordersToday, revenue: revenueToday },
      weekly: { orders: weeklyOrders, revenue: weeklyRevenue, days: weekly },
      summary: {
        totalOrders,
        totalRevenue,
        pendingOrders,
        confirmedOrders,
        shippedOrders,
        deliveredOrders,
        cancelledOrders,
        totalProducts: prodsSnap.size,
        inStockProducts,
        outOfStockProducts
      },
      ratings: {
        avgRating,
        totalReviews,
        distribution,
        recentReviews: recentReviews.slice(0, 12)
      }
    });
  } catch (e) {
    console.error("shop analytics error:", e);
    res.status(500).json({ error: "Could not load shop analytics right now." });
  }
});

// Public shop ratings & reviews (strictly real customer reviews — never exposes buyer phone)
app.get("/api/public/shops/:shopId/reviews", async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const snap = await adminDb.collection(SHOP_REVIEWS_COLLECTION).where("shopId", "==", shopId).limit(100).get();
    const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    let sum = 0;
    const reviews = snap.docs.map(d => {
      const r = d.data();
      const stars = Math.min(5, Math.max(1, Math.round(Number(r.stars) || 0)));
      distribution[stars] = (distribution[stars] || 0) + 1;
      sum += stars;
      return {
        id: d.id,
        stars,
        comment: String(r.comment || ""),
        reviewerName: String(r.reviewerName || "Buyer"),
        reviewerCity: String(r.reviewerCity || ""),
        adminReply: String(r.adminReply || ""),
        repliedAt: toMs(r.repliedAt),
        createdAt: toMs(r.updatedAt || r.createdAt)
      };
    }).sort((a, b) => b.createdAt - a.createdAt);
    const totalReviews = reviews.length;
    const avgRating = totalReviews ? Math.round((sum / totalReviews) * 10) / 10 : 0;
    res.json({ ok: true, avgRating, totalReviews, distribution, reviews: reviews.slice(0, 25) });
  } catch (e) {
    console.error("public shop reviews error:", e);
    res.json({ ok: true, avgRating: 0, totalReviews: 0, distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }, reviews: [] });
  }
});

const shopReviewLimiter = rateLimit(15, 60 * 60 * 1000, "shop-review");
app.post("/api/shops/:shopId/reviews", shopReviewLimiter, requireSignedIn, async (req, res) => {
  try {
    const shopId = String(req.params.shopId || "");
    if (!postIdPattern.test(shopId)) return res.status(400).json({ error: "Invalid shop id." });
    const shopRef = adminDb.doc(`${SHOPS_COLLECTION}/${shopId}`);
    const shopSnap = await shopRef.get();
    if (!shopSnap.exists) return res.status(404).json({ error: "Shop not found." });
    const shop = shopSnap.data();
    if (shop.status !== "APPROVED") return res.status(400).json({ error: "Reviews are enabled for approved shops." });
    if (shop.ownerUid === req.authUser.uid) {
      return res.status(403).json({ error: "Shop owners cannot review their own shop." });
    }
    // Only buyers with at least one DELIVERED order at this shop can leave a review.
    const buyerOrdersSnap = await adminDb.collection(SHOP_ORDERS_COLLECTION)
      .where("buyerUid", "==", req.authUser.uid)
      .limit(100)
      .get();
    const deliveredOrderDoc = buyerOrdersSnap.docs.find(d => {
      const o = d.data() || {};
      return String(o.shopId || "") === shopId && String(o.status || "").toUpperCase() === "DELIVERED";
    });
    if (!deliveredOrderDoc) {
      return res.status(403).json({
        error: "Review sirf order deliver honay ke baad diya ja sakta hai."
      });
    }
    const orderData = deliveredOrderDoc.data() || {};
    const stars = Math.round(Number(req.body?.stars));
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ error: "1 se 5 star ke darmiyan rating chunein." });
    }
    const comment = cleanText(req.body?.comment, 0, 500) || "";
    const reviewId = `rev_${shopId}_${req.authUser.uid}`.slice(0, 120);
    const now = Timestamp.now();
    await adminDb.doc(`${SHOP_REVIEWS_COLLECTION}/${reviewId}`).set({
      shopId,
      shopName: String(shop.name || "Dukaan").slice(0, 100),
      orderId: deliveredOrderDoc.id,
      orderCode: String(orderData.orderCode || "").slice(0, 24),
      reviewerUid: req.authUser.uid,
      reviewerName: String(orderData.buyerName || req.authUser.displayName || "Verified Buyer").slice(0, 80),
      reviewerCity: String(orderData.city || "").slice(0, 60),
      reviewerPhone: normalizePkWhatsapp(orderData.buyerPhone) || String(orderData.buyerPhone || "").slice(0, 24),
      stars,
      comment,
      createdAt: now,
      updatedAt: now
    }, { merge: true });

    const allReviews = await adminDb.collection(SHOP_REVIEWS_COLLECTION).where("shopId", "==", shopId).limit(200).get();
    const stats = computeRatingStats(allReviews.docs.map(d => d.data()));
    await shopRef.update({ ratingAvg: stats.avgRating, ratingCount: stats.reviewCount, updatedAt: now }).catch(() => {});

    res.status(201).json({ ok: true, ratingAvg: stats.avgRating, ratingCount: stats.reviewCount });
  } catch (e) {
    console.error("submit shop review error:", e);
    res.status(500).json({ error: "Could not submit review right now." });
  }
});

// ---------- User Feedback & Shop Complaints (public/signed-in submit, admin reply/manage) ----------
const USER_FEEDBACK_COLLECTION = "user_feedback";
const ADMIN_WARNINGS_COLLECTION = "admin_warnings";
const MONTHLY_CHAMPIONS_COLLECTION = "monthly_champions";

const feedbackLimiter = rateLimit(10, 60 * 60 * 1000, "user-feedback");
app.post("/api/feedback", feedbackLimiter, async (req, res) => {
  try {
    if (!adminConfigured || !adminDb) return res.status(503).json({ error: "Service abhi ready nahi." });
    const rawKind = String(req.body?.kind || "SUGGESTION").trim().toUpperCase();
    const kind = ["SUGGESTION", "COMPLAINT", "SHOP_COMPLAINT"].includes(rawKind) ? rawKind : "SUGGESTION";
    const name = cleanText(req.body?.name, 2, 80);
    const message = cleanText(req.body?.message, 5, 1000);
    if (!name) return res.status(400).json({ error: "Apna naam likhein (kam az kam 2 haroof)." });
    if (!message) return res.status(400).json({ error: "Apni rai ya shikayat likhein (kam az kam 5 haroof)." });
    const city = cleanText(req.body?.city, 0, 60) || "";
    const phone = normalizePkWhatsapp(req.body?.phone) || cleanText(req.body?.phone, 0, 24) || "";
    const shopName = cleanText(req.body?.shopName, 0, 100) || "";
    const shopId = postIdPattern.test(String(req.body?.shopId || "")) ? String(req.body.shopId) : "";
    const pageSource = cleanText(req.body?.pageSource, 0, 40) || "home";
    let uid = "";
    const authHeader = String(req.headers.authorization || "");
    if (authHeader.startsWith("Bearer ")) {
      try {
        const decoded = await adminAuth.verifyIdToken(authHeader.slice(7));
        uid = String(decoded.uid || "");
      } catch { /* anonymous feedback is allowed */ }
    }
    const id = `fb_${randomBytes(8).toString("hex")}`;
    const now = Timestamp.now();
    await adminDb.doc(`${USER_FEEDBACK_COLLECTION}/${id}`).set({
      kind, name, city, phone, shopName, shopId, message, pageSource, uid,
      adminReply: "", repliedAt: null, status: "OPEN",
      createdAt: now, updatedAt: now
    });
    res.status(201).json({ ok: true, id, message: "Shukriya! Aap ki rai / shikayat Admin ko mil gayi hai." });
  } catch (e) {
    console.error("feedback submit error:", e);
    res.status(500).json({ error: "Abhi send nahi ho saka. Dobara koshish karein." });
  }
});

app.get("/api/admin/feedback", requireAdmin, async (_req, res) => {
  try {
    const snap = await adminDb.collection(USER_FEEDBACK_COLLECTION).limit(200).get();
    const items = snap.docs.map(d => {
      const f = d.data() || {};
      return {
        id: d.id,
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
        repliedAt: toMs(f.repliedAt),
        createdAt: toMs(f.createdAt)
      };
    }).sort((a, b) => {
      const aOpen = !a.adminReply;
      const bOpen = !b.adminReply;
      if (aOpen !== bOpen) return aOpen ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
    res.json({ ok: true, feedback: items });
  } catch (e) {
    console.error("admin feedback list error:", e);
    res.status(500).json({ error: "Feedback load nahi ho saka." });
  }
});

app.post("/api/admin/feedback/:id/action", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!postIdPattern.test(id)) return res.status(400).json({ error: "Invalid feedback id." });
    const ref = adminDb.doc(`${USER_FEEDBACK_COLLECTION}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Feedback nahi mila." });
    const data = snap.data() || {};
    const action = String(req.body?.action || "").trim().toUpperCase();
    const now = Timestamp.now();

    if (action === "DELETE") {
      await ref.delete();
      return res.json({ ok: true, deleted: true, id });
    }
    if (action === "REPLY") {
      const reply = cleanText(req.body?.reply, 2, 1000);
      if (!reply) return res.status(400).json({ error: "Jawab likhein." });
      await ref.update({ adminReply: reply, status: "REPLIED", repliedAt: now, updatedAt: now });
      if (data.uid) {
        await adminDb.collection("notifications").add({
          uid: data.uid,
          type: "ADMIN_REPLY",
          title: "Wapas Mila Admin ka Jawab",
          message: reply.slice(0, 400),
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      return res.json({ ok: true, id, adminReply: reply, status: "REPLIED" });
    }
    if (action === "WARN_SHOP") {
      if (!data.shopId) return res.status(400).json({ error: "Is shikayat ke sath koi shop ID juri nahi hai." });
      const warnMsg = cleanText(req.body?.message, 3, 600) || `Customer shikayat: ${String(data.message || "").slice(0, 200)}`;
      const shopSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${data.shopId}`).get();
      if (!shopSnap.exists) return res.status(404).json({ error: "Dukaan nahi mili." });
      const ownerUid = String(shopSnap.data()?.ownerUid || "");
      await adminDb.collection(ADMIN_WARNINGS_COLLECTION).add({
        entityType: "shop",
        entityId: data.shopId,
        ownerUid,
        message: warnMsg,
        sourceFeedbackId: id,
        adminUid: req.admin?.uid || "",
        createdAt: now
      });
      if (ownerUid) {
        await adminDb.collection("notifications").add({
          uid: ownerUid,
          type: "ADMIN_WARNING",
          title: "Admin Warning — Dukaan",
          message: warnMsg.slice(0, 400),
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      await ref.update({ status: "WARNED", updatedAt: now });
      return res.json({ ok: true, id, status: "WARNED" });
    }
    return res.status(400).json({ error: "Invalid action." });
  } catch (e) {
    console.error("admin feedback action error:", e);
    res.status(500).json({ error: "Action poora nahi ho saka." });
  }
});

// Helper: compute & persist monthly champions snapshot (strictly public-safe fields)
async function buildAdminReportData(periodInput = "week") {
  const nowMs = Date.now();
  const period = normalizePeriod(periodInput);
  const currentMk = getMonthKey(nowMs);
  const prevMk = getPreviousMonthKey(nowMs);

  const [
    shopsSnap, ordersSnap, reviewsSnap, resellersSnap, partnersSnap,
    resCommSnap, prtCommSnap, warningsSnap, feedbackSnap, prevChampSnap
  ] = await Promise.all([
    adminDb.collection(SHOPS_COLLECTION).limit(300).get().catch(() => ({ docs: [] })),
    adminDb.collection(SHOP_ORDERS_COLLECTION).limit(1000).get().catch(() => ({ docs: [] })),
    adminDb.collection(SHOP_REVIEWS_COLLECTION).limit(500).get().catch(() => ({ docs: [] })),
    adminDb.collection(RESELLERS_COLLECTION).limit(300).get().catch(() => ({ docs: [] })),
    adminDb.collection(PARTNERS_COLLECTION).limit(300).get().catch(() => ({ docs: [] })),
    adminDb.collection(COMMISSIONS_COLLECTION).limit(1000).get().catch(() => ({ docs: [] })),
    adminDb.collection(PARTNER_COMMISSIONS_COLLECTION).limit(1000).get().catch(() => ({ docs: [] })),
    adminDb.collection(ADMIN_WARNINGS_COLLECTION).limit(500).get().catch(() => ({ docs: [] })),
    adminDb.collection(USER_FEEDBACK_COLLECTION).limit(200).get().catch(() => ({ docs: [] })),
    adminDb.doc(`${MONTHLY_CHAMPIONS_COLLECTION}/${prevMk}`).get().catch(() => ({ exists: false }))
  ]);

  const shops = shopsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }));
  const orders = ordersSnap.docs.map(d => {
    const o = d.data() || {};
    return {
      id: d.id,
      ...o,
      createdAt: toMs(o.createdAt),
      updatedAt: toMs(o.updatedAt),
      deliveredAt: toMs(o.deliveredAt)
    };
  });
  const shopNameById = new Map(shops.map(s => [s.id, s.name || "Dukaan"]));
  const reviews = reviewsSnap.docs.map(d => {
    const r = d.data() || {};
    return {
      id: d.id,
      shopId: String(r.shopId || ""),
      shopName: String(r.shopName || shopNameById.get(String(r.shopId || "")) || "Dukaan"),
      reviewerUid: String(r.reviewerUid || ""),
      reviewerName: String(r.reviewerName || "Buyer"),
      reviewerCity: String(r.reviewerCity || ""),
      reviewerPhone: String(r.reviewerPhone || ""),
      stars: Math.min(5, Math.max(1, Math.round(Number(r.stars) || 0))),
      comment: String(r.comment || ""),
      adminReply: String(r.adminReply || ""),
      repliedAt: toMs(r.repliedAt),
      createdAt: toMs(r.updatedAt || r.createdAt)
    };
  });
  const resellers = resellersSnap.docs.map(d => ({ uid: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }));
  const partners = partnersSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }));
  const resComms = resCommSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }));
  const prtComms = prtCommSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }));
  const warnings = warningsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }));
  const feedback = feedbackSnap.docs.map(d => {
    const f = d.data() || {};
    return {
      id: d.id,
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
      repliedAt: toMs(f.repliedAt),
      createdAt: toMs(f.createdAt)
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

  // KPI cards (Today snapshot matching dashboard)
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

  // Auto-publish previous completed month champions to Hero Wall if not saved yet.
  let monthlyChampions = prevChampSnap.exists ? prevChampSnap.data() : null;
  let autoPublished = false;
  if (!prevChampSnap.exists) {
    const prevShopRank = rankShops({ shops, orders, reviews, warnings, monthKey: prevMk, nowMs });
    const prevResRank = rankResellers({ resellers, orders, commissions: resComms, monthKey: prevMk, nowMs });
    const prevPrtRank = rankPartners({ partners, shops, orders, commissions: prtComms, monthKey: prevMk, nowMs });
    const candidate = buildMonthlyChampionsPayload({
      monthKey: prevMk,
      shopRank: prevShopRank,
      resellerRank: prevResRank,
      partnerRank: prevPrtRank,
      publishedAt: nowMs
    });
    if (candidate.bestShop || candidate.bestReseller || candidate.bestPartner) {
      await adminDb.doc(`${MONTHLY_CHAMPIONS_COLLECTION}/${prevMk}`).set(candidate).catch(() => {});
      monthlyChampions = candidate;
      autoPublished = true;
    }
  }

  return {
    ok: true,
    period,
    monthKey: currentMk,
    previousMonthKey: prevMk,
    autoPublished,
    kpis: { todayOrders, todaySale, pendingEarnings, newApps },
    alerts,
    shops: shopRank.list,
    bestShop: shopRank.bestShop,
    weakestShop: shopRank.weakestShop,
    resellers: resellerRank.list,
    bestReseller: resellerRank.bestReseller,
    partners: partnerRank.list,
    bestPartner: partnerRank.bestPartner,
    reviews: sortedReviews,
    feedback,
    weeklyBars,
    monthlyChampions
  };
}

app.get("/api/admin/report", requireAdmin, async (req, res) => {
  try {
    const report = await buildAdminReportData(req.query.period);
    res.set("Cache-Control", "no-store");
    res.json(report);
  } catch (e) {
    console.error("admin report error:", e);
    res.status(500).json({ error: "Report load nahi ho saka." });
  }
});

app.get("/api/admin/report/history", requireAdmin, async (req, res) => {
  try {
    const type = String(req.query.type || "").trim().toLowerCase();
    const id = String(req.query.id || "").trim();
    if (!["shop", "reseller", "partner"].includes(type) || !postIdPattern.test(id)) {
      return res.status(400).json({ error: "Invalid type ya id." });
    }
    const [warningsSnap, allOrdersSnap] = await Promise.all([
      adminDb.collection(ADMIN_WARNINGS_COLLECTION).where("entityId", "==", id).limit(50).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_ORDERS_COLLECTION).limit(600).get().catch(() => ({ docs: [] }))
    ]);
    const warnings = warningsSnap.docs
      .map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }))
      .filter(w => String(w.entityType || "").toLowerCase() === type)
      .sort((a, b) => b.createdAt - a.createdAt);

    let entity = null;
    let orders = [];
    let reviews = [];
    let commissions = [];
    let linkedShops = [];
    let ownerUid = "";

    if (type === "shop") {
      const sSnap = await adminDb.doc(`${SHOPS_COLLECTION}/${id}`).get();
      if (!sSnap.exists) return res.status(404).json({ error: "Dukaan nahi mili." });
      const s = sSnap.data() || {};
      ownerUid = String(s.ownerUid || "");
      entity = { id, name: s.name || "Dukaan", city: s.city || "", whatsapp: s.whatsapp || "", status: s.status || "", payoutHold: Boolean(s.payoutHold) };
      orders = allOrdersSnap.docs
        .map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt), deliveredAt: toMs(d.data()?.deliveredAt) }))
        .filter(o => o.shopId === id)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 60);
      const revSnap = await adminDb.collection(SHOP_REVIEWS_COLLECTION).where("shopId", "==", id).limit(50).get().catch(() => ({ docs: [] }));
      reviews = revSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.updatedAt || d.data()?.createdAt) }))
        .sort((a, b) => b.createdAt - a.createdAt);
    } else if (type === "reseller") {
      const rSnap = await adminDb.doc(`${RESELLERS_COLLECTION}/${id}`).get();
      if (!rSnap.exists) return res.status(404).json({ error: "Reseller nahi mila." });
      const r = rSnap.data() || {};
      ownerUid = id;
      const code = normalizeReferralCode(r.code);
      entity = { id, name: r.fullName || r.name || "Reseller", city: r.city || "", whatsapp: r.whatsapp || "", code, status: r.status || "", payoutHold: Boolean(r.payoutHold) };
      orders = allOrdersSnap.docs
        .map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt), deliveredAt: toMs(d.data()?.deliveredAt) }))
        .filter(o => normalizeReferralCode(o.referralCode) === code && code)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 60);
      const cSnap = await adminDb.collection(COMMISSIONS_COLLECTION).where("resellerUid", "==", id).limit(80).get().catch(() => ({ docs: [] }));
      commissions = cSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }))
        .sort((a, b) => b.createdAt - a.createdAt);
    } else {
      const pSnap = await adminDb.doc(`${PARTNERS_COLLECTION}/${id}`).get();
      if (!pSnap.exists) return res.status(404).json({ error: "Partner nahi mila." });
      const p = pSnap.data() || {};
      ownerUid = String(p.uid || "");
      const code = normalizeReferralCode(p.partnerCode || p.code);
      entity = { id, name: p.fullName || p.name || "Partner", city: p.city || "", whatsapp: p.whatsapp || "", code, status: p.status || "", payoutHold: Boolean(p.payoutHold) };
      if (code) {
        const lsSnap = await adminDb.collection(SHOPS_COLLECTION).where("referralCodeUsed", "==", code).limit(50).get().catch(() => ({ docs: [] }));
        linkedShops = lsSnap.docs.map(d => ({ id: d.id, name: d.data()?.name || "Dukaan", city: d.data()?.city || "", status: d.data()?.status || "" }));
        const sIds = new Set(linkedShops.map(x => x.id));
        orders = allOrdersSnap.docs
          .map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt), deliveredAt: toMs(d.data()?.deliveredAt) }))
          .filter(o => sIds.has(o.shopId))
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 60);
      }
      const pcSnap = await adminDb.collection(PARTNER_COMMISSIONS_COLLECTION).where("partnerId", "==", id).limit(80).get().catch(() => ({ docs: [] }));
      commissions = pcSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }))
        .sort((a, b) => b.createdAt - a.createdAt);
    }

    let messages = [];
    if (ownerUid) {
      const mSnap = await adminDb.collection("notifications").where("uid", "==", ownerUid).limit(40).get().catch(() => ({ docs: [] }));
      messages = mSnap.docs
        .map(d => ({ id: d.id, ...(d.data() || {}), createdAt: toMs(d.data()?.createdAt) }))
        .filter(m => String(m.type || "").startsWith("ADMIN_"))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 20);
    }

    res.json({ ok: true, type, entity, orders, reviews, commissions, linkedShops, warnings, messages });
  } catch (e) {
    console.error("admin report history error:", e);
    res.status(500).json({ error: "History load nahi ho saki." });
  }
});

app.post("/api/admin/entity-action", requireAdmin, async (req, res) => {
  try {
    const type = String(req.body?.type || "").trim().toLowerCase();
    const id = String(req.body?.id || "").trim();
    const action = String(req.body?.action || "").trim().toUpperCase();
    if (!["shop", "reseller", "partner"].includes(type) || !postIdPattern.test(id)) {
      return res.status(400).json({ error: "Invalid type ya id." });
    }
    const collectionName = type === "shop" ? SHOPS_COLLECTION : type === "reseller" ? RESELLERS_COLLECTION : PARTNERS_COLLECTION;
    const ref = adminDb.doc(`${collectionName}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Record nahi mila." });
    const data = snap.data() || {};
    const ownerUid = type === "reseller" ? id : String(data.ownerUid || data.uid || "");
    const now = Timestamp.now();

    if (action === "DELETE") {
      await ref.delete();
      return res.json({ ok: true, deleted: true, type, id });
    }
    if (action === "HOLD" || action === "RELEASE") {
      const hold = action === "HOLD";
      await ref.update({ payoutHold: hold, updatedAt: now });
      return res.json({ ok: true, type, id, payoutHold: hold });
    }
    if (action === "MESSAGE" || action === "WARN") {
      const msg = cleanText(req.body?.message, 2, 600);
      if (!msg) return res.status(400).json({ error: "Paigham likhein." });
      if (action === "WARN") {
        await adminDb.collection(ADMIN_WARNINGS_COLLECTION).add({
          entityType: type,
          entityId: id,
          ownerUid,
          message: msg,
          adminUid: req.admin?.uid || "",
          createdAt: now
        });
      }
      if (ownerUid) {
        const label = type === "shop" ? "Dukaan" : type === "reseller" ? "Reseller" : "Partner";
        await adminDb.collection("notifications").add({
          uid: ownerUid,
          type: action === "WARN" ? "ADMIN_WARNING" : "ADMIN_MESSAGE",
          title: action === "WARN" ? `Admin Warning — ${label}` : `Admin Paigham — ${label}`,
          message: msg,
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      return res.json({ ok: true, type, id, action });
    }
    return res.status(400).json({ error: "Invalid action." });
  } catch (e) {
    console.error("admin entity action error:", e);
    res.status(500).json({ error: "Action poora nahi ho saka." });
  }
});

app.post("/api/admin/reviews/:reviewId/action", requireAdmin, async (req, res) => {
  try {
    const reviewId = String(req.params.reviewId || "").trim();
    if (!postIdPattern.test(reviewId)) return res.status(400).json({ error: "Invalid review id." });
    const ref = adminDb.doc(`${SHOP_REVIEWS_COLLECTION}/${reviewId}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Review nahi mila." });
    const data = snap.data() || {};
    const action = String(req.body?.action || "").trim().toUpperCase();
    const now = Timestamp.now();

    if (action === "DELETE") {
      await ref.delete();
      if (data.shopId) {
        const allRev = await adminDb.collection(SHOP_REVIEWS_COLLECTION).where("shopId", "==", data.shopId).limit(200).get();
        const stats = computeRatingStats(allRev.docs.map(d => d.data()));
        await adminDb.doc(`${SHOPS_COLLECTION}/${data.shopId}`).update({
          ratingAvg: stats.avgRating, ratingCount: stats.reviewCount, updatedAt: now
        }).catch(() => {});
      }
      return res.json({ ok: true, deleted: true, reviewId });
    }
    if (action === "REPLY") {
      const reply = cleanText(req.body?.reply, 2, 600);
      if (!reply) return res.status(400).json({ error: "Jawab likhein." });
      await ref.update({ adminReply: reply, repliedAt: now, updatedAt: now });
      if (data.reviewerUid) {
        await adminDb.collection("notifications").add({
          uid: data.reviewerUid,
          type: "ADMIN_REVIEW_REPLY",
          title: "Aap ke review par Admin ka jawab",
          message: reply.slice(0, 400),
          read: false,
          createdAt: now
        }).catch(() => {});
      }
      return res.json({ ok: true, reviewId, adminReply: reply });
    }
    return res.status(400).json({ error: "Invalid action." });
  } catch (e) {
    console.error("admin review action error:", e);
    res.status(500).json({ error: "Review action poora nahi ho saka." });
  }
});

app.post("/api/admin/hero-wall/publish-champions", requireAdmin, async (req, res) => {
  try {
    const nowMs = Date.now();
    const requestedMk = String(req.body?.monthKey || "").trim();
    const targetMk = /^\d{4}-\d{2}$/.test(requestedMk) ? requestedMk : getMonthKey(nowMs);
    const [shopsSnap, ordersSnap, reviewsSnap, resellersSnap, partnersSnap, resCommSnap, prtCommSnap, warningsSnap] = await Promise.all([
      adminDb.collection(SHOPS_COLLECTION).limit(300).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_ORDERS_COLLECTION).limit(1000).get().catch(() => ({ docs: [] })),
      adminDb.collection(SHOP_REVIEWS_COLLECTION).limit(500).get().catch(() => ({ docs: [] })),
      adminDb.collection(RESELLERS_COLLECTION).limit(300).get().catch(() => ({ docs: [] })),
      adminDb.collection(PARTNERS_COLLECTION).limit(300).get().catch(() => ({ docs: [] })),
      adminDb.collection(COMMISSIONS_COLLECTION).limit(1000).get().catch(() => ({ docs: [] })),
      adminDb.collection(PARTNER_COMMISSIONS_COLLECTION).limit(1000).get().catch(() => ({ docs: [] })),
      adminDb.collection(ADMIN_WARNINGS_COLLECTION).limit(500).get().catch(() => ({ docs: [] }))
    ]);
    const shops = shopsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
    const orders = ordersSnap.docs.map(d => {
      const o = d.data() || {};
      return { id: d.id, ...o, createdAt: toMs(o.createdAt), updatedAt: toMs(o.updatedAt), deliveredAt: toMs(o.deliveredAt) };
    });
    const reviews = reviewsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
    const resellers = resellersSnap.docs.map(d => ({ uid: d.id, ...(d.data() || {}) }));
    const partners = partnersSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
    const resComms = resCommSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
    const prtComms = prtCommSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
    const warnings = warningsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));

    const shopRank = rankShops({ shops, orders, reviews, warnings, monthKey: targetMk, nowMs });
    const resellerRank = rankResellers({ resellers, orders, commissions: resComms, monthKey: targetMk, nowMs });
    const partnerRank = rankPartners({ partners, shops, orders, commissions: prtComms, monthKey: targetMk, nowMs });

    const payload = buildMonthlyChampionsPayload({
      monthKey: targetMk, shopRank, resellerRank, partnerRank, publishedAt: nowMs
    });
    await adminDb.doc(`${MONTHLY_CHAMPIONS_COLLECTION}/${targetMk}`).set(payload);
    res.json({ ok: true, monthlyChampions: payload });
  } catch (e) {
    console.error("publish champions error:", e);
    res.status(500).json({ error: "Hero Wall update nahi ho saka." });
  }
});

// ---------- Public Hero Wall (strict privacy: first name + city only, zero phone/CNIC/email) ----------
app.get("/api/public/hero-wall", async (_req, res) => {
  const monthKey = currentMonthKey();
  if (!adminConfigured || !adminDb) {
    return res.json({ ok: true, heroes: [], monthlyTotalReturned: 0, allTimeTotalReturned: 0, monthKey });
  }
  try {
    const [heroesSnap, returnsSnap, thanksSnap] = await Promise.all([
      adminDb.collection("heroes").orderBy("verifiedReturns", "desc").limit(100).get().catch(() => ({ docs: [] })),
      adminDb.collection("returns").where("status", "==", "VERIFIED").limit(200).get().catch(() => ({ docs: [] })),
      adminDb.collection("hero_thanks").limit(200).get().catch(() => ({ docs: [] }))
    ]);
    const thanksByUid = new Map();
    for (const d of thanksSnap.docs || []) {
      thanksByUid.set(d.id, Math.max(0, Math.floor(Number(d.data()?.count) || 0)));
    }
    const latestReturnByFinder = new Map();
    const monthlyCountByFinder = new Map();
    const totalVerifiedByFinder = new Map();
    let monthlyTotalReturned = 0;
    let allTimeTotalReturned = 0;
    for (const d of returnsSnap.docs || []) {
      const r = d.data() || {};
      if (r.status !== "VERIFIED") continue;
      allTimeTotalReturned++;
      const verifiedAtMs = toMs(r.verifiedAt) || toMs(r.updatedAt) || 0;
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
    const heroes = (heroesSnap.docs || [])
      .map(d => {
        const h = d.data() || {};
        if (h.status === "PENDING" || h.status === "REJECTED") return null;
        const uid = String(h.uid || d.id || "").trim();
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
          lastReturnedAt: lr?.verifiedAtMs || toMs(h.updatedAt) || 0,
          verified: true
        }, monthKey);
      })
      .filter(Boolean);
    const champsSnap = await adminDb.collection(MONTHLY_CHAMPIONS_COLLECTION).limit(24).get().catch(() => ({ docs: [] }));
    const monthlyChampions = (champsSnap.docs || [])
      .map(d => ({ monthKey: d.id, ...(d.data() || {}) }))
      .sort((a, b) => String(b.monthKey || "").localeCompare(String(a.monthKey || "")))[0] || null;
    res.set("Cache-Control", "public, max-age=30");
    return res.json({ ok: true, heroes, monthlyTotalReturned, allTimeTotalReturned, monthKey, monthlyChampions });
  } catch (e) {
    console.error("public hero-wall error:", e);
    return res.json({ ok: true, heroes: [], monthlyTotalReturned: 0, allTimeTotalReturned: 0, monthKey, monthlyChampions: null });
  }
});

app.post("/api/public/hero-wall/:heroId/thank", async (req, res) => {
  const heroId = String(req.params.heroId || "").trim();
  if (!postIdPattern.test(heroId)) return res.status(400).json({ error: "Hero ID sahi nahi hai." });
  if (!adminConfigured || !adminDb) return res.status(503).json({ error: "Service abhi ready nahi." });
  try {
    const heroSnap = await adminDb.doc(`heroes/${heroId}`).get();
    if (!heroSnap.exists || (Number(heroSnap.data()?.verifiedReturns) || 0) <= 0) {
      return res.status(404).json({ error: "Hero nahi mila." });
    }
    const ref = adminDb.doc(`hero_thanks/${heroId}`);
    await ref.set({ count: FieldValue.increment(1), updatedAt: Timestamp.now() }, { merge: true });
    const after = await ref.get();
    return res.json({ ok: true, heroId, thanksCount: Math.max(1, Math.floor(Number(after.data()?.count) || 1)) });
  } catch (e) {
    console.error("hero thank error:", e);
    return res.status(500).json({ error: "Shukriya save nahi ho saka." });
  }
});

// ---------- website files + private bookmarkable admin portal route ----------
const adminHtmlPath = path.join(__dirname, "private-admin.html");
app.get(["/admin.html", "/admin", "/admin/", "/admin-portal", "/admin-portal/", "/staff-portal", "/staff-portal/", "/wm-ops-7x9k.html"], (_req, res) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.status(404).send("Not Found");
});
app.get(["/wm-ops-7x9k"], (req, res) => {
  if (req.path === "/wm-ops-7x9k/") return res.redirect(302, "/wm-ops-7x9k");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(adminHtmlPath);
});
app.use("/assets", express.static(path.join(__dirname, "..", "public", "assets"), { maxAge: "7d" }));
app.use("/src/assets/images", express.static(path.join(__dirname, "..", "src", "assets", "images"), { maxAge: "7d" }));
app.use(express.static(path.join(__dirname, "..", "public")));

if (!process.env.VERCEL) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`\nWapas Mila is running:  http://0.0.0.0:${PORT}`);
    console.log(`Private Admin portal:   http://0.0.0.0:${PORT}/wm-ops-7x9k\n`);
  });
}

export default app;
