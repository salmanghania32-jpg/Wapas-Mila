import scryptModule from "scrypt-js";
import {
  CITY_DATA,
  COUNTRY,
  DISTRICT_DATA,
  PROVINCES,
  cityId,
  isAllPakistanEnabled,
  mergeAllPakistanCities
} from "../public/cities.js";
import {
  matchesSavedSearch,
  ownsNotification,
  resolveReturnParties,
  scoreMatch
} from "../server/domain.js";
import {
  FirebaseRestAdapter,
  FirebaseRestError,
  FirestoreFieldValue,
  FirestoreTimestamp
} from "./firebase-rest.js";
import {
  EMAIL_MAX_ATTEMPTS,
  REVIEW_ADMIN_STATUSES,
  REVIEW_LIMITS,
  REVIEW_OPEN_STATUSES,
  approvalEmail,
  buildMemberReturnedItem,
  canMarkReturned,
  classifyEmailHttpFailure,
  detectProhibitedShare,
  emailDeliveryId,
  evaluateReviewEligibility,
  evaluateVpnSignals,
  extractAsciiAndPdfStrings,
  extractPdfInspectableText,
  findNearestPakistanCity,
  analyzeLostFoundQuery,
  heroSummary,
  isReturnedPost,
  itemSnapshotFrom,
  retryDelayMs,
  shouldAttempt,
  COMMUNITY_CATEGORIES,
  normalizeCommunityCategory,
  formatCommunityAuthorName,
  sanitizeCommunityPostForMember
} from "./workspace-logic.js";
import { unreadCount } from "../public/chat-receipts.js";
import { fetchDailyOnlineWelcomePhotos } from "../public/welcome-feed.js";
import { registerMarketplaceRoutes } from "./marketplace-routes.js";

const POST_TYPES = ["LOST", "FOUND", "STOLEN"];
const CATEGORIES = [
  "Mobile", "Wallet", "ID Card", "Keys", "Bag", "Laptop", "Watch", "Jewellery",
  "Documents", "Pets", "Animals & Livestock", "Vehicles", "Machinery & Tools",
  "Electronics", "Stolen / Theft", "Clothing & Shoes", "Home & Furniture", "Other"
];
const POST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_BODY_BYTES = 300 * 1024;
const MAX_UPLOAD_BODY_BYTES = 4 * 1024 * 1024;
const { scrypt } = scryptModule;
const attempts = new Map();
const ownerCache = new WeakMap();
const utf8 = new TextEncoder();

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers }
  });
}

function text(value, min, max) {
  if (value !== null && value !== undefined && typeof value !== "string" && typeof value !== "number") return null;
  const result = String(value ?? "").replace(/\s+/g, " ").trim();
  return result.length >= min && result.length <= max ? result : null;
}

function uidFromDocument(document) {
  return document?.name?.split("/").pop() || "";
}

function toMillis(value) {
  if (value instanceof FirestoreTimestamp) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (value && Number.isFinite(value.seconds)) return value.seconds * 1000 + (value.nanoseconds || 0) / 1e6;
  return 0;
}

function cleanError(error, operation) {
  if (error instanceof FirebaseRestError) {
    console.error(`${operation} failed (${error.status}, ${error.code}).`);
  } else {
    console.error(`${operation} failed.`);
  }
}

function apiError(message, status = 500) {
  return json({ error: message }, status);
}

function decodeHex(value) {
  const result = new Uint8Array(value.length / 2);
  for (let index = 0; index < result.length; index++) {
    result[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return result;
}

async function verifyAdminCode(code, stored) {
  const match = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/i.exec(String(stored || ""));
  if (!match) return false;
  const expected = decodeHex(match[2]);
  const actual = await scrypt(utf8.encode(String(code)), decodeHex(match[1]), 16384, 8, 1, expected.length);
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= expected[index] ^ actual[index];
  return difference === 0;
}

function getBearer(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match?.[1] || "";
}

const CHAT_ID = /^[A-Za-z0-9_-]{5,180}$/;

function routeParams(pathname, route) {
  const actual = pathname.split("/").filter(Boolean);
  const expected = route.split("/").filter(Boolean);
  if (actual.length !== expected.length) return null;
  const params = {};
  for (let index = 0; index < expected.length; index++) {
    if (expected[index].startsWith(":")) {
      const key = expected[index].slice(1);
      let decoded;
      try {
        decoded = decodeURIComponent(actual[index]);
      } catch {
        return null;
      }
      if (!decoded || decoded.includes("/") || decoded.includes("..")) return null;
      if (key === "chatId" && !CHAT_ID.test(decoded)) return null;
      if (["id", "uid", "postId", "mediaId", "shopId", "productId", "linkId", "dealId", "orderId"].includes(key) && !POST_ID.test(decoded)) return null;
      params[key] = decoded;
    } else if (expected[index] !== actual[index]) {
      return null;
    }
  }
  return params;
}

function contentViolation(value) {
  return detectProhibitedShare(value).blocked;
}

function suspiciousContent(value) {
  const content = String(value || "").toLowerCase();
  return /\b(kill|hurt|attack|murder|bomb|threat)\b/.test(content)
    || /\b(stupid|idiot|harass|abuse|bitch|bastard)\b/.test(content)
    || /\b(advance fee|pay.*fee|urgent payment|gift card|crypto|western union|cod.*payment)\b/.test(content)
    || /\b(https?:\/\/|bit\.ly|tinyurl|t\.me|wa\.me)\b/.test(content);
}

function validateAttachmentSignatureWorker(bytes, contentType) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 5) return false;
  if (contentType === "application/pdf") {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  }
  return validImageSignature(bytes, contentType);
}

async function inflateDeflateBytes(slice) {
  if (typeof DecompressionStream === "undefined") return null;
  const stream = new Blob([slice]).stream().pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length) {
        chunks.push(value);
        total += value.length;
      }
    }
  } catch (err) {
    if (!total) throw err;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function bytesToBase64Worker(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function inspectAttachmentBytesWorker({ bytes, contentType, env }) {
  if (!validateAttachmentSignatureWorker(bytes, contentType)) {
    return { valid: false, error: "File contents do not match the selected attachment format." };
  }
  const isPdf = contentType === "application/pdf";
  const extracted = isPdf
    ? await extractPdfInspectableText(bytes, inflateDeflateBytes)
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

  const apiKey = String(env?.GEMINI_API_KEY || "").trim();
  const shouldInspectMultimodal = Boolean(apiKey) && bytes.length <= 6 * 1024 * 1024
    && (!isPdf || extracted.trim().length < 240);
  if (shouldInspectMultimodal) {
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
                {
                  text: "Inspect this uploaded Lost & Found chat file carefully. Detect whether it shows or embeds ANY phone/mobile/WhatsApp/Telegram number (including digits written in English, Urdu, spaces, or images), email address, or external website URL/link/QR target. Return strict JSON."
                },
                {
                  inlineData: {
                    mimeType: contentType,
                    data: bytesToBase64Worker(bytes)
                  }
                }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                containsPhoneOrContact: { type: "BOOLEAN" },
                containsExternalLink: { type: "BOOLEAN" },
                detectedReason: { type: "STRING" }
              },
              required: ["containsPhoneOrContact", "containsExternalLink", "detectedReason"]
            }
          }
        })
      });
      if (geminiRes.ok) {
        const geminiPayload = await geminiRes.json().catch(() => ({}));
        const parsed = JSON.parse(geminiPayload?.candidates?.[0]?.content?.parts?.[0]?.text || "{}");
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
      }
    } catch {
      // Fallback safely to Admin visual review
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

async function issueUserModerationStrikeWorker(db, { uid, chatId, type, snippet, blockDetail }) {
  const now = FirestoreTimestamp.now();
  await db.addDocument("warnings", {
    uid,
    chatId: chatId || "",
    type,
    text: String(snippet || "").slice(0, 300),
    level: 0,
    createdAt: now
  });
  const profile = await readDocument(db, `users/${uid}`);
  const warnings = Number(profile?.warningCount || 0) + 1;
  const blocked = warnings >= 3;
  const updates = { warningCount: warnings, updatedAt: now };
  if (blocked) {
    updates.status = "BLOCKED";
    updates.statusBeforeBlock = profile?.status && profile.status !== "BLOCKED" ? profile.status : "APPROVED";
    updates.blockReason = blockDetail;
    updates.blockedAt = now;
    updates.accountRestrictedUntil = FirestoreTimestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
  }
  await db.updateDocument(`users/${uid}`, updates);
  if (warnings === 3) {
    await db.addDocument("reports", {
      targetType: "user",
      targetId: uid,
      reporterId: "SYSTEM",
      reason: blockDetail,
      status: "OPEN",
      createdAt: now
    });
    await db.addDocument("notifications", {
      uid,
      type: "ACCOUNT_BLOCKED",
      title: "Account Blocked (3/3 Warnings)",
      message: `${blockDetail} Submit an appeal from your status page for Admin review.`,
      read: false,
      createdAt: now
    }).catch(() => {});
  }
  await db.addDocument("admin_logs", {
    action: type === "ATTACHMENT_VIOLATION" ? "ATTACHMENT_VIOLATION" : "CHAT_VIOLATION",
    targetType: "user",
    targetId: uid,
    details: `${type} (${warnings}/3)${blocked ? " - ACCOUNT BLOCKED" : ""}`,
    actorUid: "SYSTEM",
    createdAt: now
  });
  return { warnings, blocked };
}

function publicPost(id, data, viewerUid = "") {
  const coordinates = data.approxCoordinates;
  return {
    id,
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
    isOwner: Boolean(viewerUid && data.ownerId === viewerUid)
  };
}

function isPublicPost(post, now = Date.now()) {
  // A returned item must never be public: check the status AND the returnedAt marker so a post
  // whose status was not migrated yet still stays hidden.
  return post?.status === "APPROVED" && !post.returnedAt && toMillis(post.expiryDate) > now;
}

function validPushToken(token) {
  return token.length >= 100 && token.length <= 4096 && !/[^\x21-\x7e]/.test(token);
}

function validImageSignature(bytes, contentType) {
  if (contentType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (contentType === "image/png") {
    return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      .every((value, index) => bytes[index] === value);
  }
  return contentType === "image/webp" && bytes.length >= 12
    && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF"
    && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
}

function stripUnsafeKeysWorker(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) stripUnsafeKeysWorker(value[i], depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      delete value[key];
    } else {
      stripUnsafeKeysWorker(value[key], depth + 1);
    }
  }
  return value;
}

async function parseBody(request, maxBytes = MAX_BODY_BYTES) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > maxBytes) return { error: apiError("Request body is too large.", 413) };
  const raw = await request.text();
  if (utf8.encode(raw).length > maxBytes) return { error: apiError("Request body is too large.", 413) };
  if (!raw) return { body: {} };
  try {
    return { body: stripUnsafeKeysWorker(JSON.parse(raw)) };
  } catch {
    return { error: apiError("Request body must be valid JSON.", 400) };
  }
}

function fieldFilter(field, value, op = "EQUAL") {
  return { field, value, op };
}

function makeRoute(method, path, handler, access = "public") {
  return { method, path, handler, access };
}

export const apiRoutes = [];

function register(method, path, access, handler) {
  apiRoutes.push(makeRoute(method, path, handler, access));
}

async function readDocument(db, path) {
  const document = await db.getDocument(path);
  return document ? { id: uidFromDocument(document), ...document.fields } : null;
}

async function writeLog(db, actor, action, targetType, targetId, details = "") {
  await db.addDocument("admin_logs", {
    action,
    targetType,
    targetId: String(targetId || ""),
    details: String(details).slice(0, 300),
    actorUid: actor.uid,
    actorEmail: actor.email || "",
    createdAt: FirestoreFieldValue.serverTimestamp()
  });
}

async function getOwner(db, env) {
  const now = Date.now();
  const cached = ownerCache.get(env);
  if (cached && now - cached.at < 60_000) return cached.data;
  const owner = await readDocument(db, "website_settings/owner");
  ownerCache.set(env, { at: now, data: owner });
  return owner;
}

const publicSettingsCache = new WeakMap();

async function readPublicSettingsCached(db) {
  if (!(db instanceof FirebaseRestAdapter)) {
    return readDocument(db, "website_settings/public");
  }
  const now = Date.now();
  const cached = publicSettingsCache.get(db);
  if (cached && now - cached.at < 30_000) return cached.data;
  const settings = await readDocument(db, "website_settings/public");
  publicSettingsCache.set(db, { at: now, data: settings });
  return settings;
}

async function verifyMember(request, db) {
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return { response: apiError("Please sign in again.", 401) };
  }
  let profile;
  try {
    const [loadedProfile, settings] = await Promise.all([
      readDocument(db, `users/${decoded.uid}`),
      readPublicSettingsCached(db)
    ]);
    profile = loadedProfile;
    if (!profile || profile.status !== "APPROVED" || decoded.email_verified !== true) {
      return { response: apiError("An approved and verified account is required.", 403) };
    }
    if (settings?.maintenanceMode === true) {
      return { response: apiError("Wapas Mila is temporarily in maintenance mode.", 503) };
    }
    if (toMillis(profile.accountRestrictedUntil) > Date.now()) {
      return { response: apiError("Your account is temporarily restricted. Submit an appeal to the Admin.", 403) };
    }
  } catch (error) {
    cleanError(error, "Member authorization");
    return { response: apiError("Please sign in again.", 401) };
  }
  return { member: { uid: decoded.uid, email: decoded.email || "", profile }, decoded };
}

async function optionalMemberUid(request, db) {
  try {
    const token = getBearer(request);
    if (!token) return "";
    const decoded = await db.verifyIdToken(token, { checkRevoked: false });
    return decoded?.uid || "";
  } catch {
    return "";
  }
}

// Any signed-in user who has a profile, whatever its status. Used only for the pending-approval
// page and review requests; it grants NO access to member features (those use verifyMember).
async function verifyAccount(request, db) {
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return { response: apiError("Please sign in again.", 401) };
  }
  try {
    const profile = await readDocument(db, `users/${decoded.uid}`);
    if (!profile) return { response: apiError("Please finish creating your account first.", 403) };
    return {
      account: {
        uid: decoded.uid,
        email: decoded.email || profile.email || "",
        emailVerified: decoded.email_verified === true,
        profile
      }
    };
  } catch (error) {
    cleanError(error, "Account authorization");
    return { response: apiError("Please sign in again.", 401) };
  }
}

async function verifySignedIn(request, db) {
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return { response: apiError("Please sign in first.", 401) };
  }
  const profile = await readDocument(db, `users/${decoded.uid}`).catch(() => null);
  return {
    authUser: {
      uid: decoded.uid,
      email: decoded.email || profile?.email || "",
      emailVerified: decoded.email_verified === true,
      displayName: profile?.fullName || decoded.name || decoded.email || "Wapas Mila Member",
      profile
    }
  };
}

async function verifyAdmin(request, db, env) {
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return { response: apiError("Your login has expired. Please sign in again.", 401) };
  }
  try {
    const owner = await getOwner(db, env);
    if (!owner || decoded.uid !== owner.uid || decoded.email_verified !== true
        || decoded.superAdmin !== true || Number(decoded.unlockUntil) <= Date.now()) {
      return { response: apiError("Admin access required. Please unlock the admin panel again.", 403) };
    }
    return { admin: { uid: decoded.uid, email: decoded.email || "" } };
  } catch (error) {
    cleanError(error, "Admin authorization");
    return { response: apiError("Your login has expired. Please sign in again.", 401) };
  }
}

const memoryRateLimits = new Map();
let ephemeralRateLimitKey = "";

function getRateLimitKey(env) {
  const configured = String(env.RATE_LIMIT_HMAC_KEY || "");
  if (configured.length >= 32) return configured;
  if (!ephemeralRateLimitKey) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    ephemeralRateLimitKey = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  return ephemeralRateLimitKey;
}

async function rateLimit(request, db, env, maxRequests, windowMs, scope) {
  const key = getRateLimitKey(env);
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const resetAt = windowStart + windowMs;
  const identity = request.headers.get("CF-Connecting-IP") || "unknown";
  const cryptoKey = await crypto.subtle.importKey("raw", utf8.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, utf8.encode(`${scope}|${identity}|${windowStart}`));
  const id = Array.from(new Uint8Array(mac), byte => byte.toString(16).padStart(2, "0")).join("");

  const checkMemoryRateLimit = () => {
    const entry = memoryRateLimits.get(id);
    const count = entry && entry.resetAt > now ? entry.count : 0;
    if (count >= maxRequests) {
      return json(
        { error: "Too many requests. Please wait and try again." },
        429,
        { "Retry-After": String(Math.max(1, Math.ceil((resetAt - now) / 1000))) }
      );
    }
    memoryRateLimits.set(id, { count: count + 1, resetAt });
    if (memoryRateLimits.size > 5000) {
      for (const [entryKey, val] of memoryRateLimits) {
        if (val.resetAt <= now) memoryRateLimits.delete(entryKey);
      }
    }
    return null;
  };

  const hasSharedRateStore = Boolean(
    scope !== "api"
    && (env.FIREBASE_SERVICE_ACCOUNT_JSON
      || env.FIRESTORE_EMULATOR_HOST
      || !(db instanceof FirebaseRestAdapter))
  );
  if (!hasSharedRateStore) {
    return checkMemoryRateLimit();
  }

  try {
    const allowed = await db.runTransaction(async tx => {
      const current = await tx.getDocument(`api_rate_limits/${id}`);
      const count = current ? Number(current.fields.count) || 0 : 0;
      if (count >= maxRequests) return false;
      tx.set(`api_rate_limits/${id}`, {
        count: count + 1,
        expiresAt: FirestoreTimestamp.fromMillis(resetAt + 24 * 60 * 60 * 1000)
      });
      return true;
    });
    if (!allowed) {
      return json(
        { error: "Too many requests. Please wait and try again." },
        429,
        { "Retry-After": String(Math.max(1, Math.ceil((resetAt - now) / 1000))) }
      );
    }
    return null;
  } catch (error) {
    cleanError(error, "Shared API rate limiter");
    return checkMemoryRateLimit();
  }
}

async function createNotificationOnce(db, data, id) {
  try {
    await db.createDocument(`notifications/${id}`, data);
  } catch (error) {
    if (error?.code === "ALREADY_EXISTS" || error?.status === 409) return false;
    throw error;
  }
  try {
    await sendPush(db, data);
  } catch (error) {
    cleanError(error, "Optional push delivery");
  }
  return true;
}

async function sendPush(db, data) {
  if (!data.uid) return;
  const tokens = await db.queryCollection("push_tokens", {
    filters: [fieldFilter("uid", data.uid)],
    limit: 250
  });
  const projectId = db.projectId;
  if (!tokens.length) return;
  const accessToken = await db.getServiceAccessToken("https://www.googleapis.com/auth/firebase.messaging");
  const postUrl = data.postId ? `/post.html?id=${encodeURIComponent(data.postId)}` : "/profile.html";
  for (const tokenDocument of tokens) {
    const token = tokenDocument.fields.token;
    if (typeof token !== "string" || !token) continue;
    const response = await db.fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          message: {
            token,
            data: {
              title: String(data.title || "Wapas Mila update").slice(0, 100),
              body: String(data.message || "You have a new Wapas Mila notification.").slice(0, 200),
              url: postUrl,
              tag: String(data.type || "update").slice(0, 40)
            }
          }
        })
      }
    );
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      const errorCode = error?.error?.details?.[0]?.errorCode;
      if (["UNREGISTERED", "INVALID_ARGUMENT"].includes(errorCode)) {
        await db.deleteDocument(`push_tokens/${tokenDocument.name.split("/").pop()}`);
      } else {
        throw new FirebaseRestError("push notification", response.status, error?.error?.status || "UNKNOWN");
      }
    }
  }
}

async function findCandidateMatches(db, post) {
  const targetTypes = post.postType === "FOUND" ? ["LOST", "STOLEN"] : ["FOUND"];
  const candidateSets = await Promise.all(targetTypes.map(type =>
    db.queryCollection("lost_found_posts", {
      filters: [
        fieldFilter("status", "APPROVED"),
        fieldFilter("postType", type)
      ],
      limit: 150
    })
  ));
  const candidates = candidateSets.flat();
  return candidates
    .map(document => ({ id: uidFromDocument(document), data: document.fields }))
    .filter(candidate => candidate.data.ownerId !== post.ownerId && isPublicPost(candidate.data))
    .map(candidate => ({ ...candidate, score: scoreMatch(post, candidate.data) }))
    .filter(match => match.score >= 38)
    .sort((left, right) => right.score - left.score)
    .slice(0, 10);
}

async function notifyPostMatches(db, postId, post) {
  const matches = await findCandidateMatches(db, post);
  for (const match of matches) {
    const pair = [postId, match.id].sort().join("|");
    const message = `A possible ${post.postType.toLowerCase()} and found-item match is ready to review.`;
    for (const uid of new Set([post.ownerId, match.data.ownerId])) {
      if (!uid) continue;
      const id = "match_" + await sha256Hex(`${pair}|${uid}`);
      await createNotificationOnce(db, {
        uid, type: "POSSIBLE_MATCH", postId, matchPostId: match.id, score: match.score,
        title: "Possible item match", message, read: false, createdAt: FirestoreTimestamp.now()
      }, id);
    }
  }
  const savedSearches = await db.queryCollection("saved_searches", { limit: 500 });
  for (const searchDocument of savedSearches) {
    const search = searchDocument.fields;
    if (!search.uid || search.uid === post.ownerId || !matchesSavedSearch(search, post)) continue;
    const id = "saved_" + await sha256Hex(`${uidFromDocument(searchDocument)}|${postId}`);
    await createNotificationOnce(db, {
      uid: search.uid,
      type: "SAVED_SEARCH_MATCH",
      postId,
      title: "A saved search has a new match",
      message: `A new ${post.postType.toLowerCase()} item matches your saved search.`,
      read: false,
      createdAt: FirestoreTimestamp.now()
    }, id);
  }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

register("POST", "/api/admin/unlock", "public", async context => {
  const { request, body, db, env } = context;
  const token = getBearer(request);
  if (!token) return apiError("Please sign in first.", 401);
  if (db instanceof FirebaseRestAdapter && !env.FIREBASE_SERVICE_ACCOUNT_JSON && !env.FIREBASE_CLIENT_EMAIL && !env.FIRESTORE_EMULATOR_HOST) {
    return apiError("Server setup incomplete: add FIREBASE_SERVICE_ACCOUNT_JSON in Cloudflare Worker Settings -> Variables and Secrets before unlocking.", 503);
  }
  let decoded;
  try {
    decoded = await db.verifyIdToken(token, { checkRevoked: true });
  } catch (error) {
    const msg = String(error?.message || "");
    if (error instanceof FirebaseRestError || msg.includes("FIREBASE_SERVICE_ACCOUNT_JSON")
        || msg.includes("FIREBASE_PROJECT_ID") || msg.includes("service-account")
        || msg.includes("private key") || msg.includes("PKCS#8")
        || msg.includes("OAuth token exchange") || msg.includes("ID token key retrieval")) {
      cleanError(error, "Admin token verification");
      return apiError(`Server Firebase Admin credential error (${error?.code || error?.status || "CONFIG"}): ${msg}`, 503);
    }
    return apiError(msg || "Please sign in first.", 401);
  }
  const hasOwnerEmail = Boolean(String(env.OWNER_EMAIL || "").trim());
  const hasPairSecret = Boolean(env.ADMIN_ID_CARD_HASH && env.ADMIN_FAV_THING_HASH);
  const hasCodeSecret = Boolean(env.ADMIN_CODE_HASH);
  if (!hasOwnerEmail) {
    return apiError("Server setup incomplete: add OWNER_EMAIL in your server/Worker environment variables before unlocking.", 503);
  }
  const hasProvidedCredentials = Boolean(body.idCard || body.favoriteThing || body.code);
  const directUnlock = body.direct === true && !hasProvidedCredentials;
  if (!directUnlock && !hasPairSecret && !hasCodeSecret) {
    return apiError("Server setup incomplete: add ADMIN_ID_CARD_HASH & ADMIN_FAV_THING_HASH (or ADMIN_CODE_HASH) in your server/Worker Secrets before unlocking.", 503);
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = `${decoded.uid}|${ip}`;
  const current = attempts.get(key);
  if (current && current.resetAt > Date.now() && current.count >= 5) {
    return apiError("Too many wrong attempts. Try again in 15 minutes.", 429);
  }
  try {
    let owner = await getOwner(db, env);
    const ownerEmail = String(env.OWNER_EMAIL || "").trim().toLowerCase();
    const decodedEmail = String(decoded.email || "").toLowerCase();
    const ownerDocEmail = String(owner?.email || "").trim().toLowerCase();
    const canAutoBindOwner = directUnlock && decoded.email_verified === true && ownerEmail && decodedEmail === ownerEmail
      && (!owner || (ownerDocEmail === ownerEmail && owner.uid !== decoded.uid));
    if (canAutoBindOwner) {
      const ownerDoc = {
        uid: decoded.uid,
        email: ownerEmail,
        ownerName: String(env.OWNER_NAME || "Owner").trim() || "Owner",
        boundAt: FirestoreFieldValue.serverTimestamp()
      };
      await db.setDocument("website_settings/owner", ownerDoc);
      ownerCache.set(env, { at: Date.now(), data: ownerDoc });
      owner = ownerDoc;
    }
    if (!owner) return apiError("Admin is not set up yet. Run: npm run setup-admin", 403);
    const isOwner = decoded.uid === owner.uid && decoded.email_verified === true
      && decodedEmail === ownerEmail;
    let codeMatches = directUnlock;
    if (!codeMatches) {
      try {
        const hasPair = Boolean(env.ADMIN_ID_CARD_HASH && env.ADMIN_FAV_THING_HASH);
        if (hasPair) {
          const normalizedIdCard = String(body.idCard || "").replace(/[\s-]+/g, "").trim();
          const normalizedFavThing = String(body.favoriteThing || "").trim().toLowerCase();
          const idOk = await verifyAdminCode(normalizedIdCard, env.ADMIN_ID_CARD_HASH);
          const favOk = await verifyAdminCode(normalizedFavThing, env.ADMIN_FAV_THING_HASH);
          codeMatches = idOk && favOk;
        }
        if (!codeMatches && env.ADMIN_CODE_HASH) {
          codeMatches = await verifyAdminCode(body.code, env.ADMIN_CODE_HASH);
        }
      } catch (error) {
        cleanError(error, "Admin access-code verification");
        return apiError("Server error. Check the server logs for details.", 500);
      }
    }
    if (!isOwner || !codeMatches) {
      const latest = attempts.get(key);
      if (!latest || latest.resetAt <= Date.now()) attempts.set(key, { count: 1, resetAt: Date.now() + 15 * 60 * 1000 });
      else latest.count++;
      if (isOwner) {
        await writeLog(db, { uid: decoded.uid, email: decoded.email }, "ADMIN_UNLOCK_FAILED", "admin", decoded.uid, "Wrong access code");
      }
      return apiError("Access denied.", 403);
    }
    attempts.delete(key);
    const rawSessionMinutes = Number(env.ADMIN_SESSION_MINUTES);
    const sessionMinutes = Number.isFinite(rawSessionMinutes) && rawSessionMinutes >= 5 ? rawSessionMinutes : 120;
    const unlockUntil = Date.now() + sessionMinutes * 60 * 1000;
    await Promise.all([
      db.setCustomUserClaims(decoded.uid, { superAdmin: true, unlockUntil }),
      writeLog(db, { uid: decoded.uid, email: decoded.email }, "ADMIN_UNLOCKED", "admin", decoded.uid, "Admin panel unlocked")
    ]);
    return json({ ok: true, unlockUntil });
  } catch (error) {
    cleanError(error, "Admin unlock");
    const msg = String(error?.message || "");
    if (error instanceof FirebaseRestError || msg.includes("FIREBASE_SERVICE_ACCOUNT_JSON")
        || msg.includes("service-account") || msg.includes("private key") || msg.includes("FIREBASE_PROJECT_ID")) {
      if (msg.includes("does not exist")) {
        return apiError("Firestore database (default) has not been created in Firebase project yet. Open Firebase Console -> Firestore Database -> Create database.", 503);
      }
      const code = error?.code || error?.status || "CREDENTIAL_ERROR";
      return apiError(`Firebase Admin credential check failed (${code}): ${msg.slice(0, 220)} Re-check FIREBASE_SERVICE_ACCOUNT_JSON & IAM permissions in Firebase Console / Cloudflare Worker Secrets.`, 503);
    }
    return apiError("Server error. Check the server logs for details.");
  }
});

register("POST", "/api/admin/users/:uid/:action", "admin", async ({ request, params, body, admin, db, env }) => {
  const transitions = {
    approve: { from: ["PENDING", "REJECTED", "BLOCKED"], to: "APPROVED", log: "USER_APPROVED" },
    reject: { from: ["PENDING"], to: "REJECTED", log: "USER_REJECTED" },
    block: { from: ["PENDING", "APPROVED", "REJECTED"], to: "BLOCKED", log: "USER_BLOCKED" },
    unblock: { from: ["BLOCKED"], to: null, log: "USER_UNBLOCKED" },
    "request-info": { from: ["PENDING", "REJECTED"], to: "PENDING", log: "USER_INFO_REQUESTED" }
  };
  const transition = transitions[params.action];
  if (!transition) return apiError("Unknown action.", 400);
  try {
    const owner = await getOwner(db, db.env);
    if (params.uid === owner?.uid) return apiError("The Super Admin account cannot be changed.", 400);
    const path = `users/${params.uid}`;
    const user = await readDocument(db, path);
    if (!user) return apiError("User not found.", 404);
    if (!transition.from.includes(user.status)) {
      return apiError(`Cannot ${params.action} a user who is ${user.status}.`, 409);
    }
    const reason = text(body?.reason, 0, 500) || "";
    const update = {
      status: transition.to,
      statusUpdatedAt: FirestoreFieldValue.serverTimestamp(),
      statusUpdatedBy: admin.uid
    };
    if (params.action === "approve") {
      update.infoRequested = false;
      update.infoRequestedReason = FirestoreFieldValue.delete();
      update.rejectionReason = FirestoreFieldValue.delete();
      update.statusBeforeBlock = FirestoreFieldValue.delete();
      update.blockReason = FirestoreFieldValue.delete();
      update.blockedAt = FirestoreFieldValue.delete();
      update.accountRestrictedUntil = FirestoreFieldValue.delete();
      update.warningCount = 0;
    }
    if (params.action === "reject" && reason) update.rejectionReason = reason;
    if (params.action === "block") {
      update.statusBeforeBlock = user.status;
      update.blockedAt = FirestoreFieldValue.serverTimestamp();
      if (reason) update.blockReason = reason;
    }
    if (params.action === "unblock") {
      update.status = user.statusBeforeBlock === "APPROVED" ? "APPROVED" : "PENDING";
      update.statusBeforeBlock = FirestoreFieldValue.delete();
      update.blockReason = FirestoreFieldValue.delete();
      update.blockedAt = FirestoreFieldValue.delete();
      update.accountRestrictedUntil = FirestoreFieldValue.delete();
      update.warningCount = 0;
    }
    if (params.action === "request-info") {
      if (!reason) return apiError("Please enter what additional information is needed.", 400);
      update.infoRequested = true;
      update.infoRequestedReason = reason;
      update.infoRequestedAt = FirestoreFieldValue.serverTimestamp();
    }
    await db.updateDocument(path, update);
    if (update.status === "APPROVED") {
      const cityName = user.detectedLocation?.city || user.cityName || "";
      await db.setDocument(`profile_cards/${params.uid}`, {
        uid: params.uid,
        displayName: user.fullName || "Wapas Mila member",
        ...(cityName ? { cityName } : {}),
        ...(user.profilePhotoPath ? { photoPath: user.profilePhotoPath } : {}),
        updatedAt: FirestoreFieldValue.serverTimestamp()
      }, { merge: true }).catch(() => {});
    }
    if (params.action === "block") await db.revokeRefreshTokens(params.uid);
    await writeLog(
      db, admin, transition.log, "user", params.uid,
      `${user.fullName} <${user.email}>: ${user.status} -> ${update.status}${reason ? ` (${reason.slice(0, 120)})` : ""}`
    );
    let email = null;
    if (params.action === "approve") {
      // The approval itself is already saved; follow-up work must never turn it into an error.
      email = await afterApproval(db, env, params.uid, user, resolveSiteUrlWorker(env, request));
    } else if (params.action === "unblock" && update.status === "APPROVED") {
      try {
        await createNotificationOnce(db, {
          uid: params.uid, type: "ACCOUNT_UNBLOCKED", title: "Account Unblocked & Restored",
          message: "Admin has restored your Wapas Mila account and reset your warning count.",
          read: false, createdAt: FirestoreTimestamp.now()
        }, `unblocked_${params.uid}_${Date.now()}`);
      } catch (err) { cleanError(err, "Unblock notification"); }
    } else if (params.action === "reject") {
      try {
        await createNotificationOnce(db, {
          uid: params.uid, type: "ACCOUNT_REJECTED", title: "Account application update",
          message: reason ? `Your registration was not approved: ${reason}` : "Your registration was not approved.",
          read: false, createdAt: FirestoreTimestamp.now()
        }, `rejected_${params.uid}_${Date.now()}`);
      } catch (err) { cleanError(err, "Rejection notification"); }
    } else if (params.action === "request-info") {
      try {
        await createNotificationOnce(db, {
          uid: params.uid, type: "INFO_REQUESTED", title: "Additional information requested",
          message: reason, read: false, createdAt: FirestoreTimestamp.now()
        }, `info_${params.uid}_${Date.now()}`);
      } catch (err) { cleanError(err, "Info-requested notification"); }
    }
    return json({ ok: true, status: update.status, ...(email ? { email } : {}) });
  } catch (error) {
    cleanError(error, "Admin user status update");
    return apiError("Could not update the user.");
  }
});

const WORKER_CITY_KINDS = new Set(["City", "University", "Campus", "College", "Town / Area", "Other"]);
function cityBody(body) {
  return {
    name: text(body.name, 2, 80),
    province: text(body.province, 2, 80),
    country: text(body.country, 2, 60),
    kind: WORKER_CITY_KINDS.has(body.kind) ? body.kind : "City"
  };
}

register("POST", "/api/admin/cities", "admin", async ({ body, admin, db }) => {
  try {
    const city = cityBody(body);
    if (!city.name || !city.province || !city.country) {
      return apiError("Name, province and country are required (2-80 characters).", 400);
    }
    const enabled = body.enabled === true;
    const id = cityId(city.country, city.province, city.name);
    if (await readDocument(db, `cities/${id}`)) return apiError("This location already exists.", 409);
    await db.setDocument(`cities/${id}`, {
      ...city, enabled, createdAt: FirestoreFieldValue.serverTimestamp(),
      updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    await writeLog(db, admin, "CITY_ADDED", "city", id, `${city.name} (${city.kind}), ${city.province}, ${city.country}`);
    return json({ ok: true, id, enabled });
  } catch (error) {
    cleanError(error, "City creation");
    return apiError("Could not add the location.");
  }
});

register("PUT", "/api/admin/cities/:id", "admin", async ({ params, body, admin, db }) => {
  try {
    const city = cityBody(body);
    if (!city.name || !city.province || !city.country) return apiError("Name, province and country are required.", 400);
    if (!await readDocument(db, `cities/${params.id}`)) return apiError("Location not found.", 404);
    const update = { ...city, updatedAt: FirestoreFieldValue.serverTimestamp() };
    if (typeof body.enabled === "boolean") update.enabled = body.enabled;
    await db.updateDocument(`cities/${params.id}`, update);
    await writeLog(db, admin, "CITY_EDITED", "city", params.id, `${city.name} (${city.kind}), ${city.province}, ${city.country}`);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "City update");
    return apiError("Could not edit the location.");
  }
});

register("POST", "/api/admin/cities/:id/toggle", "admin", async ({ params, body, admin, db }) => {
  try {
    const city = await readDocument(db, `cities/${params.id}`);
    if (!city) return apiError("City not found.", 404);
    const enabled = body.enabled === true;
    await db.updateDocument(`cities/${params.id}`, { enabled, updatedAt: FirestoreFieldValue.serverTimestamp() });
    await writeLog(db, admin, enabled ? "CITY_ENABLED" : "CITY_DISABLED", "city", params.id, city.name);
    return json({ ok: true, enabled });
  } catch (error) {
    cleanError(error, "City toggle");
    return apiError("Could not change the city.");
  }
});

register("POST", "/api/admin/cities/all-pakistan", "admin", async ({ body, admin, db }) => {
  try {
    const enabled = body?.enabled === true;
    const entries = [];
    for (const [province, list] of Object.entries(CITY_DATA)) {
      for (const name of list) {
        entries.push({ id: cityId(COUNTRY, province, name), name, province, country: COUNTRY, kind: "City" });
      }
    }
    const existingSettings = await readDocument(db, "website_settings/public").catch(() => null);
    await db.runTransaction(tx => {
      for (const item of entries) {
        tx.set(`cities/${item.id}`, {
          name: item.name,
          province: item.province,
          country: item.country,
          kind: item.kind,
          enabled,
          updatedAt: FirestoreFieldValue.serverTimestamp()
        }, { merge: true });
      }
      const prevCountries = existingSettings?.countries && typeof existingSettings.countries === "object"
        ? existingSettings.countries
        : {};
      tx.set("website_settings/public", {
        allPakistanEnabled: enabled,
        ...(enabled ? { countries: { ...prevCountries, [COUNTRY]: true } } : {}),
        updatedAt: FirestoreFieldValue.serverTimestamp()
      }, { merge: true });
    });
    publicSettingsCache.delete(db);
    await writeLog(
      db,
      admin,
      enabled ? "ALL_PAKISTAN_ENABLED" : "ALL_PAKISTAN_DISABLED",
      "cities",
      "all-pakistan",
      `${enabled ? "Enabled" : "Disabled"} ${entries.length} Pakistani cities across ${PROVINCES.length} provinces`
    );
    return json({ ok: true, enabled, allPakistanEnabled: enabled, count: entries.length });
  } catch (error) {
    cleanError(error, "All Pakistan cities toggle");
    return apiError("Could not update All Pakistan city coverage.");
  }
});

register("GET", "/api/admin/settings", "admin", async ({ db }) => {
  try {
    const s = await readDocument(db, "website_settings/public") || {};
    return json({
      ok: true,
      settings: {
        registrationOpen: s.registrationOpen !== false,
        maintenanceMode: s.maintenanceMode === true,
        autoApproveUsers: s.autoApproveUsers === true,
        autoApprovePosts: s.autoApprovePosts === true,
        autoApproveShops: s.autoApproveShops === true,
        allPakistanEnabled: isAllPakistanEnabled(s),
        announcement: String(s.announcement || ""),
        countries: s.countries && typeof s.countries === "object" ? s.countries : { Pakistan: true }
      }
    });
  } catch (error) {
    cleanError(error, "Website settings load");
    return apiError("Could not load settings.");
  }
});

register("PUT", "/api/admin/settings", "admin", async ({ body, admin, db }) => {
  try {
    const update = { updatedAt: FirestoreFieldValue.serverTimestamp() };
    if (typeof body.registrationOpen === "boolean") update.registrationOpen = body.registrationOpen;
    if (typeof body.maintenanceMode === "boolean") update.maintenanceMode = body.maintenanceMode;
    if (typeof body.autoApproveUsers === "boolean") update.autoApproveUsers = body.autoApproveUsers;
    if (typeof body.autoApprovePosts === "boolean") update.autoApprovePosts = body.autoApprovePosts;
    if (typeof body.autoApproveShops === "boolean") update.autoApproveShops = body.autoApproveShops;
    if (typeof body.allPakistanEnabled === "boolean") update.allPakistanEnabled = body.allPakistanEnabled;
    if (body.announcement !== undefined) update.announcement = String(body.announcement).slice(0, 200);
    if (body.countries && typeof body.countries === "object" && !Array.isArray(body.countries)) {
      const countries = {};
      for (const [name, enabled] of Object.entries(body.countries)) {
        const normalized = text(name, 2, 60);
        if (normalized && typeof enabled === "boolean") countries[normalized] = enabled;
      }
      update.countries = countries;
    }
    await db.setDocument("website_settings/public", update, { merge: true });
    publicSettingsCache.delete(db);
    await writeLog(db, admin, "SETTINGS_CHANGED", "settings", "public",
      JSON.stringify({
        registrationOpen: update.registrationOpen,
        autoApproveUsers: update.autoApproveUsers,
        autoApprovePosts: update.autoApprovePosts,
        autoApproveShops: update.autoApproveShops,
        countries: update.countries
      }).slice(0, 280));
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Website settings update");
    return apiError("Could not save settings.");
  }
});

register("POST", "/api/posts", "member", async ({ body, member, db }) => {
  try {
    const title = text(body.title, 5, 100);
    const description = text(body.description, 10, 1500);
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const city = text(body.cityName, 2, 80);
    const district = text(body.district, 0, 80) || "";
    const province = text(body.province, 2, 80);
    const approximateLocation = text(body.approximateLocation, 3, 160);
    const brand = text(body.brand, 0, 60) || "";
    const color = text(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "").slice(0, 10);
    const publicText = [title, description, brand, color, city, district, province, approximateLocation].join(" ");
    const photoCount = Math.max(0, Math.min(5, Math.floor(Number(body.photoCount) || 0)));
    let approxCoordinates = null;
    if (body.approxCoordinates != null) {
      const { latitude, longitude } = body.approxCoordinates;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
          || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return apiError("Approximate coordinates are invalid.", 400);
      }
      approxCoordinates = {
        latitude: Math.round(latitude * 10) / 10,
        longitude: Math.round(longitude * 10) / 10
      };
    }
    if (!title || !description || !category || !city || !province || !approximateLocation) {
      return apiError("Title, category, description, city, province and approximate location are required.", 400);
    }
    if (!POST_TYPES.includes(body.postType) || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate)) || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return apiError("Choose a valid post type and event date.", 400);
    }
    if (contentViolation(publicText) || suspiciousContent(publicText)) {
      return apiError("Private contact details or suspicious content are not allowed in public posts.", 400);
    }
    const publicSettings = await readDocument(db, "website_settings/public").catch(() => null);
    const autoApprovePosts = Boolean(publicSettings?.autoApprovePosts === true);
    const now = FirestoreTimestamp.now();
    const expiryDate = autoApprovePosts ? FirestoreTimestamp.fromMillis(now.toMillis() + 14 * 24 * 60 * 60 * 1000) : null;
    const postPayload = {
      postType: body.postType,
      status: autoApprovePosts ? "APPROVED" : "PENDING",
      title, description, category, brand, color,
      cityName: city, district, province, country: "Pakistan", approximateLocation,
      ...(approxCoordinates ? { approxCoordinates } : {}),
      eventDate, ownerId: member.uid, createdAt: now, updatedAt: now, photoCount,
      ...(autoApprovePosts ? { publishedAt: now, expiryDate, expiryReminderSent: false, autoApproved: true } : {})
    };
    const id = await db.addDocument("lost_found_posts", postPayload);
    await db.setDocument(`lost_found_private/${id}`, {
      ownerId: member.uid,
      exactLocation: text(body.exactLocation, 0, 240) || "",
      privateClues: text(body.privateClues, 0, 500) || "",
      adminNotes: "",
      createdAt: now
    });
    if (autoApprovePosts) {
      const statusId = "post_" + await sha256Hex(`${id}|APPROVED|${now.toMillis()}`);
      await Promise.allSettled([
        createNotificationOnce(db, {
          uid: member.uid,
          type: "POST_APPROVED",
          postId: id,
          title: "Post published live",
          message: `${title} is now visible across Wapas Mila for 14 days.`,
          read: false,
          createdAt: now
        }, statusId),
        notifyPostMatches(db, id, postPayload),
        writeLog(db, { uid: member.uid, email: member.email || "member" }, "POST_AUTO_APPROVED", "lost_found_post", id, title)
      ]);
    }
    return json({ ok: true, id, status: postPayload.status }, 201);
  } catch (error) {
    cleanError(error, "Post creation");
    return apiError("Could not submit the post.");
  }
});

register("POST", "/api/posts/:id/report", "member", async ({ params, body, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post || !isPublicPost(post)) return apiError("Post not found.", 404);
    const reason = text(body.reason, 5, 500);
    if (!reason) return apiError("Please explain the report.", 400);
    await db.addDocument("reports", {
      targetType: "post", targetId: params.id, reporterId: member.uid,
      reason, status: "OPEN", createdAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Post report");
    return apiError("Could not submit the report.");
  }
});

register("POST", "/api/posts/:id/upload-url", "member", async ({ params, body, member, db }) => {
  try {
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post || post.ownerId !== member.uid || !["PENDING", "APPROVED"].includes(post.status)) return apiError("Post not found.", 404);
    const contentType = String(body.contentType || "");
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
      return apiError("Only JPG, PNG and WebP photos are allowed.", 400);
    }
    const index = Number(body.index);
    if (!Number.isInteger(index) || index < 0 || index >= Math.min(5, Number(post.photoCount) || 0)) {
      return apiError("Photo index is outside the submitted photo limit.", 400);
    }
    const extension = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const path = `lost-found/${member.uid}/${params.id}/${index}.${extension}`;
    const uploadUrl = await db.createStorageSignedUrl(path, {
      action: "write", expiresAt: Date.now() + 10 * 60 * 1000, contentType
    });
    return json({ ok: true, uploadUrl, path });
  } catch (error) {
    cleanError(error, "Post upload URL");
    return apiError("Could not create a secure upload link.");
  }
});

const POST_PHOTO_COLLECTION = "lost_found_photos";
const MAX_INLINE_POST_PHOTO_BYTES = 180 * 1024;

function parsePostPhotoPayload(body) {
  const rawDataUrl = typeof body?.dataUrl === "string" ? body.dataUrl.trim() : "";
  const rawBase64 = typeof body?.dataBase64 === "string" ? body.dataBase64.trim() : "";
  let declaredType = String(body?.contentType || "").split(";")[0].trim().toLowerCase();
  let base64Input = "";
  if (rawDataUrl) {
    const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
    if (!match) return { error: "Photo must be a valid JPG, PNG, or WebP image." };
    declaredType = match[1].toLowerCase();
    base64Input = match[2];
  } else if (rawBase64) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(declaredType)) {
      return { error: "Only JPG, PNG, and WebP photos are allowed." };
    }
    base64Input = rawBase64;
  } else {
    return { error: "Photo data is required." };
  }
  const decoded = decodeProfilePhotoBase64(base64Input);
  if (!decoded) return { error: "Invalid photo encoding." };
  if (decoded.bytes.length < 16 || decoded.bytes.length > MAX_INLINE_POST_PHOTO_BYTES) {
    return { error: "Compressed photo must be 180 KB or smaller." };
  }
  if (!validImageSignature(decoded.bytes, declaredType)) {
    return { error: "Photo file does not match its image type." };
  }
  return { contentType: declaredType, clean: decoded.clean, bytes: decoded.bytes };
}

register("POST", "/api/posts/:id/photos/:index", "member", async ({ params, body, member, db }) => {
  try {
    if (!POST_ID.test(params.id) || !/^[0-4]$/.test(String(params.index))) {
      return apiError("Photo slot not found.", 404);
    }
    const index = Number(params.index);
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post || post.ownerId !== member.uid || !["PENDING", "APPROVED"].includes(post.status)) {
      return apiError("Post not found.", 404);
    }
    const maxAllowed = Math.max(index + 1, Math.min(5, Number(post.photoCount) || 0));
    if (index >= 5 || index >= maxAllowed) {
      return apiError("Photo index is outside the submitted photo limit.", 400);
    }
    const parsed = parsePostPhotoPayload(body);
    if (parsed.error) return apiError(parsed.error, 400);
    await db.setDocument(`${POST_PHOTO_COLLECTION}/${params.id}_${index}`, {
      postId: params.id,
      ownerId: member.uid,
      index,
      contentType: parsed.contentType,
      dataBase64: parsed.clean,
      size: parsed.bytes.length,
      updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    return json({ ok: true, index, storage: "firestore" });
  } catch (error) {
    cleanError(error, "Inline post photo upload");
    return apiError("Could not save photo.");
  }
});

register("GET", "/api/public/posts/:id", "public", async ({ params, request, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const data = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!data || !isPublicPost(data)) return apiError("Post not found.", 404);
    const viewerUid = await optionalMemberUid(request, db);
    const post = publicPost(params.id, data, viewerUid);
    post.photos = [];
    if (post.photoCount > 0) {
      const indexSet = new Set();
      const inlineChecks = await Promise.all(
        Array.from({ length: Math.min(5, post.photoCount) }, (_, idx) =>
          readDocument(db, `${POST_PHOTO_COLLECTION}/${params.id}_${idx}`).catch(() => null))
      );
      inlineChecks.forEach((doc, idx) => {
        if (doc?.dataBase64) indexSet.add(idx);
      });
      try {
        const files = await db.listStorageFiles(`lost-found/${data.ownerId}/${params.id}/`);
        files.forEach(file => {
          const match = /^(0|1|2|3|4)\.(jpg|png|webp)$/i.exec(file.name.split("/").pop());
          if (match && Number(match[1]) < post.photoCount) indexSet.add(Number(match[1]));
        });
      } catch { /* Storage optional on Spark free tier */ }
      post.photos = [...indexSet]
        .sort((left, right) => left - right)
        .map(index => `/api/public/posts/${encodeURIComponent(params.id)}/photos/${index}`);
    }
    return json({ ok: true, post });
  } catch (error) {
    cleanError(error, "Public post read");
    return apiError("Could not load this post.");
  }
});

register("GET", "/api/public/posts", "public", async ({ request, db }) => {
  try {
    const [viewerUid, documents] = await Promise.all([
      optionalMemberUid(request, db),
      db.queryCollection("lost_found_posts", {
        filters: [
          fieldFilter("status", "APPROVED"),
          fieldFilter("expiryDate", FirestoreTimestamp.now(), "GREATER_THAN")
        ],
        orderBy: [{ field: "expiryDate", direction: "desc" }, { field: "createdAt", direction: "desc" }],
        limit: 100
      })
    ]);
    return json({
      ok: true,
      posts: documents
        .filter(document => isPublicPost(document.fields))
        .map(document => publicPost(uidFromDocument(document), document.fields, viewerUid))
        .sort((left, right) => toMillis(right.publishedAt) - toMillis(left.publishedAt))
    });
  } catch (error) {
    cleanError(error, "Public post listing");
    return apiError("Could not load approved posts.");
  }
});

// Shared by the public photo route and the private returned-item history routes, so photos are
// always validated the same way (type, size and magic-byte signature) before they are served.
async function postPhotoResponse(db, post, postId, indexParam, cacheControl) {
  if (!POST_ID.test(postId) || !/^\d$/.test(String(indexParam))) return apiError("Photo not found.", 404);
  const index = Number(indexParam);
  if (index >= Math.min(5, Number(post.photoCount) || 0)) return apiError("Photo not found.", 404);
  const inlineDoc = await readDocument(db, `${POST_PHOTO_COLLECTION}/${postId}_${index}`).catch(() => null);
  if (inlineDoc?.dataBase64) {
    const contentType = String(inlineDoc.contentType || "").toLowerCase();
    const decoded = decodeProfilePhotoBase64(inlineDoc.dataBase64);
    if (decoded && ["image/jpeg", "image/png", "image/webp"].includes(contentType)
        && decoded.bytes.length <= MAX_INLINE_POST_PHOTO_BYTES
        && validImageSignature(decoded.bytes, contentType)) {
      return new Response(decoded.bytes, {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": cacheControl,
          "Content-Disposition": "inline",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }
  }
  let files = [];
  try {
    files = await db.listStorageFiles(`lost-found/${post.ownerId}/${postId}/`);
  } catch {
    return apiError("Photo not found.", 404);
  }
  const file = files.find(item => {
    const name = item.name.split("/").pop();
    return /^(0|1|2|3|4)\.(jpg|png|webp)$/i.test(name) && Number.parseInt(name, 10) === index;
  });
  if (!file) return apiError("Photo not found.", 404);
  const metadata = await db.getStorageMetadata(file.name);
  if (!["image/jpeg", "image/png", "image/webp"].includes(metadata.contentType)
      || Number(metadata.size) > 5 * 1024 * 1024) return apiError("This photo cannot be displayed.", 415);
  const image = await db.readStorageObject(file.name);
  if (!validImageSignature(image.bytes, metadata.contentType)) return apiError("This photo cannot be displayed.", 415);
  return new Response(image.bytes, {
    headers: {
      "Content-Type": metadata.contentType,
      "Cache-Control": cacheControl,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

register("GET", "/api/public/posts/:id/photos/:index", "public", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.id) || !/^\d$/.test(params.index)) return apiError("Photo not found.", 404);
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post || !isPublicPost(post)) return apiError("Photo not found.", 404);
    return await postPhotoResponse(db, post, params.id, params.index, "private, max-age=60");
  } catch (error) {
    cleanError(error, "Public post photo");
    return apiError("Could not load this photo.");
  }
});

register("GET", "/api/saved-searches", "member", async ({ member, db }) => {
  try {
    const docs = await db.queryCollection("saved_searches", {
      filters: [fieldFilter("uid", member.uid)], limit: 25
    });
    return json({
      ok: true,
      searches: docs.map(document => ({
        id: uidFromDocument(document),
        query: document.fields.query,
        cityName: document.fields.cityName,
        category: document.fields.category,
        postType: document.fields.postType,
        emailAlerts: document.fields.emailAlerts === true,
        createdAt: document.fields.createdAt
      }))
    });
  } catch (error) {
    cleanError(error, "Saved search list");
    return apiError("Could not load saved searches.");
  }
});

register("POST", "/api/saved-searches", "member", async ({ body, member, db }) => {
  const search = {
    uid: member.uid,
    query: text(body.query, 0, 80) || "",
    cityName: text(body.cityName, 0, 80) || "",
    category: CATEGORIES.includes(body.category) ? body.category : "",
    postType: POST_TYPES.includes(body.postType) ? body.postType : "",
    emailAlerts: body.emailAlerts === true,
    createdAt: FirestoreTimestamp.now()
  };
  if (search.emailAlerts) {
    return apiError("Email alerts are unavailable on the Worker until a compatible email provider is configured.", 503);
  }
  if (!search.query && !search.cityName && !search.category && !search.postType) {
    return apiError("Choose at least one search filter.", 400);
  }
  try {
    const current = await db.queryCollection("saved_searches", {
      filters: [fieldFilter("uid", member.uid)], limit: 25
    });
    const duplicate = current.find(document => {
      const value = document.fields;
      return value.query === search.query && value.cityName === search.cityName
        && value.category === search.category && value.postType === search.postType;
    });
    if (duplicate) {
      if ((duplicate.fields.emailAlerts === true) === search.emailAlerts) {
        return apiError("This search is already saved.", 409);
      }
      const id = uidFromDocument(duplicate);
      await db.updateDocument(`saved_searches/${id}`, {
        emailAlerts: search.emailAlerts, updatedAt: FirestoreTimestamp.now()
      });
      return json({ ok: true, id, updated: true });
    }
    if (current.length >= 25) return apiError("You can save up to 25 searches.", 409);
    const id = await db.addDocument("saved_searches", search);
    return json({ ok: true, id }, 201);
  } catch (error) {
    cleanError(error, "Saved search create");
    return apiError("Could not save this search.");
  }
});

register("DELETE", "/api/saved-searches/:id", "member", async ({ params, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Saved search not found.", 404);
    const search = await readDocument(db, `saved_searches/${params.id}`);
    if (!search || search.uid !== member.uid) return apiError("Saved search not found.", 404);
    await db.deleteDocument(`saved_searches/${params.id}`);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Saved search deletion");
    return apiError("Could not delete this saved search.");
  }
});

register("GET", "/api/notification-capabilities", "public", async ({ env }) => {
  const emailAlerts = Boolean(resolveEmailApiKey(env).apiKey && resolveEmailFrom(env));
  return json({ ok: true, emailAlerts, pushAlerts: Boolean(env.FIREBASE_PROJECT_ID) });
});

register("POST", "/api/push-tokens/status", "member", async ({ body, member, db }) => {
  try {
    const token = String(body.token || "");
    if (!validPushToken(token)) return apiError("The push registration token is invalid.", 400);
    const id = await sha256Hex(token);
    const document = await readDocument(db, `push_tokens/${id}`);
    return json({ ok: true, enabled: Boolean(document && document.uid === member.uid) });
  } catch (error) {
    cleanError(error, "Push token status");
    return apiError("Could not read push alert settings.");
  }
});

register("POST", "/api/push-tokens", "member", async ({ body, member, db }) => {
  try {
    const token = String(body.token || "");
    if (!validPushToken(token)) return apiError("The push registration token is invalid.", 400);
    const id = await sha256Hex(token);
    await db.setDocument(`push_tokens/${id}`, {
      uid: member.uid, token, updatedAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Push token registration");
    return apiError("Could not enable push alerts.");
  }
});

register("DELETE", "/api/push-tokens", "member", async ({ body, member, db }) => {
  try {
    const token = String(body.token || "");
    if (!validPushToken(token)) return apiError("The push registration token is invalid.", 400);
    const id = await sha256Hex(token);
    const result = await db.runTransaction(async tx => {
      const document = await tx.getDocument(`push_tokens/${id}`);
      if (!document || document.fields.uid !== member.uid) return false;
      tx.delete(`push_tokens/${id}`);
      return true;
    });
    if (!result) return apiError("Push registration was not found.", 404);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Push token removal");
    return apiError("Could not disable push alerts.");
  }
});

register("GET", "/api/posts/:id/matches", "member", async ({ params, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post || post.ownerId !== member.uid || !isPublicPost(post)) return apiError("Post not found.", 404);
    const matches = await findCandidateMatches(db, post);
    return json({
      ok: true,
      matches: matches.map(match => ({ ...publicPost(match.id, match.data), score: match.score }))
    });
  } catch (error) {
    cleanError(error, "Post matching");
    return apiError("Could not check possible matches.");
  }
});

register("POST", "/api/chats/:chatId/messages", "member", async ({ params, body, member, db }) => {
  try {
    const message = text(body.text, 1, 2000);
    if (!message) return apiError("Message cannot be empty.", 400);
    const chatPath = `chats/${params.chatId}`;
    const chat = await readDocument(db, chatPath);
    if (!chat) return apiError("Chat not found.", 404);
    if (!chat.participantIds?.includes(member.uid)) return apiError("You are not a participant in this chat.", 403);
    if (chat.status !== "OPEN") return apiError("This chat is closed or under review.", 403);
    const recipientId = chat.participantIds.find(id => id !== member.uid) || "";
    if (recipientId && await isBlockedBetween(db, member.uid, recipientId)) {
      return apiError("This conversation is unavailable.", 403);
    }
    const mod = detectProhibitedShare(message);
    if (mod.blocked) {
      const hasExternalLink = mod.reasons.includes("external link");
      const violationType = hasExternalLink && !mod.reasons.includes("phone number") ? "EXTERNAL_LINK" : "CONTACT_SHARING";
      const strike = await issueUserModerationStrikeWorker(db, {
        uid: member.uid,
        chatId: params.chatId,
        type: violationType,
        snippet: message,
        blockDetail: `Three chat moderation warnings reached (${mod.reasons.join(", ")}); account blocked. Admin review needed.`
      });
      return json({
        error: strike.blocked
          ? `Prohibited ${mod.reasons.join(" / ")} blocked. Warning ${strike.warnings}/3 - Your account has been blocked. You may submit an appeal for Admin review.`
          : `Prohibited ${mod.reasons.join(" / ")} cannot be shared in chat. Warning ${strike.warnings} of 3 (account blocks at 3/3).`,
        violation: true,
        warningCount: strike.warnings,
        blocked: strike.blocked,
        restricted: strike.blocked,
        reasons: mod.reasons
      }, 400);
    }
    const suspicious = suspiciousContent(message);
    await db.addDocument(`${chatPath}/messages`, {
      senderId: member.uid,
      text: suspicious ? "[Message held for Admin review]" : message,
      suspicious,
      status: suspicious ? "PENDING_REVIEW" : "SENT",
      createdAt: FirestoreTimestamp.now()
    });
    const now = FirestoreTimestamp.now();
    const preview = suspicious ? "Message held for Admin review" : message.slice(0, 120);
    // Unread counters and receipt timestamps are read-modify-write, so do them in a transaction.
    await db.runTransaction(async tx => {
      const snapshot = await tx.getDocument(chatPath);
      const current = snapshot?.fields || chat;
      const unread = { ...(current.unread || {}) };
      if (recipientId) unread[recipientId] = Number(unread[recipientId] || 0) + 1;
      tx.update(chatPath, {
        lastMessageAt: now,
        updatedAt: now,
        lastMessagePreview: preview,
        unread,
        lastReadAt: { ...(current.lastReadAt || {}), [member.uid]: now },
        lastDeliveredAt: { ...(current.lastDeliveredAt || {}), [member.uid]: now }
      });
    });
    if (recipientId) {
      try {
        // One rolling "new message" notification per conversation, not one per message.
        await db.setDocument(`notifications/msg_${await sha256Hex(`${params.chatId}|${recipientId}`)}`, {
          uid: recipientId, type: "NEW_MESSAGE", chatId: params.chatId,
          title: "New private message", message: `You have a new message about "${chat.postTitle || "a Lost & Found item"}".`,
          read: false, createdAt: now
        });
      } catch (error) {
        cleanError(error, "Chat message notification");
      }
    }
    return json({ ok: true, suspicious });
  } catch (error) {
    cleanError(error, "Chat message");
    return apiError("Could not send the message.");
  }
});

register("POST", "/api/chats", "member", async ({ body, member, db }) => {
  try {
    const postId = text(body.postId, 5, 100);
    const requestedUid = text(body.otherUid, 0, 100);
    if (!postId) return apiError("A post is required.", 400);
    const post = await readDocument(db, `lost_found_posts/${postId}`);
    if (!post || post.status !== "APPROVED") return apiError("Post is not available.", 404);
    const otherUid = post.ownerId;
    if (requestedUid && requestedUid !== otherUid) return apiError("Chat recipient must own this post.", 400);
    if (otherUid === member.uid) return apiError("You cannot start a chat with yourself.", 400);
    const recipient = await readDocument(db, `users/${otherUid}`);
    if (!recipient || recipient.status !== "APPROVED") {
      return apiError("The post owner is not currently approved to chat.", 403);
    }
    const recipientAuth = await db.getUser(otherUid);
    if (!recipientAuth.emailVerified || recipientAuth.disabled) {
      return apiError("The post owner cannot currently use chat.", 403);
    }
    if (await isBlockedBetween(db, member.uid, otherUid)) {
      return apiError("This conversation is unavailable.", 403);
    }
    const chatId = [member.uid, otherUid].sort().join("_") + "_" + postId;
    const current = await readDocument(db, `chats/${chatId}`);
    if (current && current.status !== "OPEN") {
      return apiError("This conversation is closed or under Admin review.", 409);
    }
    const now = FirestoreTimestamp.now();
    await db.setDocument(`chats/${chatId}`, {
      chatId,
      postId,
      postTitle: post.title,
      participantIds: [member.uid, otherUid],
      status: "OPEN",
      createdAt: current?.createdAt || now,
      updatedAt: now
    }, { merge: true });
    return json({ ok: true, chatId });
  } catch (error) {
    cleanError(error, "Chat creation");
    return apiError("Could not create the chat.");
  }
});

register("POST", "/api/chats/:chatId/report", "member", async ({ params, body, member, db }) => {
  try {
    const reason = text(body.reason, 5, 500);
    if (!reason) return apiError("Please explain the report.", 400);
    const chat = await readDocument(db, `chats/${params.chatId}`);
    if (!chat || !chat.participantIds?.includes(member.uid)) {
      return apiError("Only chat participants can report this conversation.", 403);
    }
    await db.addDocument("reports", {
      targetType: "chat", targetId: params.chatId, reporterId: member.uid,
      reason, status: "OPEN", createdAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Chat report");
    return apiError("Could not submit the chat report.");
  }
});

register("POST", "/api/appeals", "auth", async ({ request, body, db }) => {
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return apiError("Please sign in again before appealing.", 401);
  }
  try {
    const profile = await readDocument(db, `users/${decoded.uid}`);
    if (!profile || !["APPROVED", "BLOCKED"].includes(profile.status) || decoded.email_verified !== true) {
      return apiError("A verified account is required to submit an appeal.", 403);
    }
    const reason = text(body.reason, 10, 1000);
    if (!reason) return apiError("Add a clear explanation for the appeal.", 400);
    const existing = await db.queryCollection("appeals", {
      filters: [fieldFilter("uid", decoded.uid)], limit: 10
    });
    if (existing.some(document => document.fields.status === "PENDING")) {
      return apiError("You already have an appeal awaiting Admin review.", 409);
    }
    const id = await db.addDocument("appeals", {
      uid: decoded.uid,
      fullName: profile.fullName || "",
      email: decoded.email || profile.email || "",
      blockReason: profile.blockReason || "",
      reason,
      status: "PENDING",
      createdAt: FirestoreTimestamp.now()
    });
    return json({ ok: true, id }, 201);
  } catch (error) {
    cleanError(error, "Appeal creation");
    return apiError("Please sign in again before appealing.", 401);
  }
});

register("POST", "/api/attachments/upload-url", "member", async ({ body, member, db }) => {
  try {
    const chatId = text(body.chatId, 5, 160);
    const contentType = String(body.contentType || "");
    const size = Number(body.size);
    if (!chatId || !["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(contentType)) {
      return apiError("Only PDF, JPG, PNG and WebP attachments are allowed.", 400);
    }
    if (!Number.isSafeInteger(size) || size <= 0 || size > 10 * 1024 * 1024) {
      return apiError("Attachments must be 10 MB or smaller.", 400);
    }
    const chat = await readDocument(db, `chats/${chatId}`);
    if (!chat || !chat.participantIds?.includes(member.uid) || chat.status !== "OPEN") {
      return apiError("Chat access denied.", 403);
    }
    const extension = contentType === "application/pdf" ? "pdf"
      : contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const path = `chat-private/${chatId}/${member.uid}/${Date.now()}-${crypto.randomUUID()}.${extension}`;
    const uploadUrl = await db.createStorageSignedUrl(path, {
      action: "write", expiresAt: Date.now() + 10 * 60 * 1000, contentType
    });
    const attachmentId = await db.addDocument("pending_attachments", {
      chatId, uploaderId: member.uid, path, contentType,
      declaredSize: size, status: "PENDING", scanStatus: "UPLOADING", suspicious: true, createdAt: FirestoreTimestamp.now()
    });
    return json({ ok: true, id: attachmentId, uploadUrl, status: "PENDING" });
  } catch (error) {
    cleanError(error, "Chat attachment upload URL");
    return apiError("Could not create a secure attachment upload.");
  }
});

register("POST", "/api/attachments/:id/scan", "member", async ({ params, member, db, env }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Attachment not found.", 404);
    const attachmentPath = `pending_attachments/${params.id}`;
    const attachment = await readDocument(db, attachmentPath);
    if (!attachment) return apiError("Attachment not found.", 404);
    if (attachment.uploaderId !== member.uid) {
      return apiError("Only the uploader can scan this attachment.", 403);
    }
    if (attachment.status !== "PENDING") {
      return json({ ok: true, id: params.id, status: attachment.status, scanStatus: attachment.scanStatus || "SCANNED" });
    }
    const stored = await db.readStorageObject(attachment.path);
    const inspection = await inspectAttachmentBytesWorker({
      bytes: stored?.bytes || new Uint8Array(),
      contentType: attachment.contentType,
      env
    });
    const now = FirestoreTimestamp.now();

    if (!inspection.valid) {
      await db.deleteStorageObject(attachment.path).catch(() => {});
      await db.updateDocument(attachmentPath, {
        status: "REJECTED",
        scanStatus: "INVALID_FILE",
        scanReason: inspection.error,
        scannedAt: now
      });
      return apiError(inspection.error, 400);
    }
    if (inspection.violation) {
      await db.deleteStorageObject(attachment.path).catch(() => {});
      await db.updateDocument(attachmentPath, {
        status: "REJECTED",
        scanStatus: "VIOLATION_BLOCKED",
        scanReason: inspection.summary,
        scannedAt: now
      });
      const fileName = String(attachment.path || "").split("/").pop() || "file";
      const strike = await issueUserModerationStrikeWorker(db, {
        uid: member.uid,
        chatId: attachment.chatId,
        type: "ATTACHMENT_VIOLATION",
        snippet: `[Attachment: ${fileName}] ${inspection.summary}`,
        blockDetail: "Three moderation warnings reached (prohibited number or external link in attachment); account blocked."
      });
      return json({
        error: strike.blocked
          ? `${inspection.summary} Warning ${strike.warnings}/3 - Your account has been blocked. Submit an appeal for Admin review.`
          : `${inspection.summary} Warning ${strike.warnings} of 3 (account blocks at 3/3).`,
        violation: true,
        warningCount: strike.warnings,
        blocked: strike.blocked,
        restricted: strike.blocked
      }, 400);
    }

    await db.updateDocument(attachmentPath, {
      scanStatus: inspection.scanStatus,
      scanReason: inspection.summary || "",
      suspicious: inspection.scanStatus !== "CLEAN",
      scannedAt: now
    });
    await db.updateDocument(`chats/${attachment.chatId}`, {
      attachmentsUpdatedAt: now,
      lastMessageAt: now,
      updatedAt: now,
      lastMessagePreview: "A file was submitted for Admin review"
    }).catch(() => {});
    return json({ ok: true, id: params.id, status: "PENDING", scanStatus: inspection.scanStatus });
  } catch (error) {
    cleanError(error, "Attachment scan");
    return apiError("Could not inspect this attachment. Please try again.");
  }
});

register("GET", "/api/chats/:chatId/attachments", "member", async ({ params, member, db }) => {
  try {
    const chat = await readDocument(db, `chats/${params.chatId}`);
    if (!chat || !chat.participantIds?.includes(member.uid)) return apiError("Chat access denied.", 403);
    const attachments = await db.queryCollection("pending_attachments", {
      filters: [
        fieldFilter("chatId", params.chatId),
        fieldFilter("status", "APPROVED")
      ]
    });
    const result = await Promise.all(attachments.map(async document => {
      const attachment = document.fields;
      const downloadUrl = await db.createStorageSignedUrl(attachment.path, {
        action: "read", expiresAt: Date.now() + 5 * 60 * 1000
      });
      return {
        id: uidFromDocument(document),
        fileName: attachment.path.split("/").pop(),
        contentType: attachment.contentType,
        downloadUrl
      };
    }));
    return json({ ok: true, attachments: result });
  } catch (error) {
    cleanError(error, "Chat attachment list");
    return apiError("Could not load approved chat attachments.");
  }
});

register("POST", "/api/returns/:postId/confirm", "member", async ({ params, body, member, db }) => {
  try {
    const chatId = text(body.chatId, 5, 160);
    if (!chatId || !POST_ID.test(params.postId)) return apiError("A valid post and conversation are required.", 400);
    const outcome = await db.runTransaction(async tx => {
      const [postSnapshot, chatSnapshot, returnSnapshot] = await Promise.all([
        tx.getDocument(`lost_found_posts/${params.postId}`),
        tx.getDocument(`chats/${chatId}`),
        tx.getDocument(`returns/${params.postId}`)
      ]);
      if (!postSnapshot || !["APPROVED", "EXPIRED"].includes(postSnapshot.fields.status)) {
        return { statusCode: 404, error: "Post not found." };
      }
      const post = postSnapshot.fields;
      const parties = resolveReturnParties(
        params.postId, post, chatSnapshot?.fields || null, member.uid
      );
      if (!parties) return { statusCode: 403, error: "An active conversation participant is required to confirm this return." };
      const current = returnSnapshot?.fields || null;
      if (current && ["VERIFIED", "DISPUTED"].includes(current.status)) {
        return { statusCode: 409, error: "This return case is already closed or under investigation." };
      }
      if (current && (current.ownerId !== parties.ownerId || current.finderId !== parties.finderId)) {
        return { statusCode: 409, error: "This post already has a return case for a different conversation." };
      }
      const confirmations = { ...(current?.confirmations || {}) };
      if (confirmations[member.uid]) {
        return { statusCode: 200, status: current.status, alreadyConfirmed: true };
      }
      confirmations[member.uid] = FirestoreTimestamp.now();
      const status = parties.participantIds.every(uid => confirmations[uid])
        ? "AWAITING_ADMIN" : "PENDING_CONFIRMATION";
      tx.set(`returns/${params.postId}`, {
        postId: params.postId,
        chatId,
        ownerId: parties.ownerId,
        finderId: parties.finderId,
        participantIds: parties.participantIds,
        confirmations,
        status,
        updatedAt: FirestoreTimestamp.now()
      }, { merge: true });
      return { statusCode: 200, status };
    });
    if (outcome.statusCode !== 200) return apiError(outcome.error, outcome.statusCode);
    return json({ ok: true, status: outcome.status, alreadyConfirmed: outcome.alreadyConfirmed === true });
  } catch (error) {
    cleanError(error, "Return confirmation");
    return apiError("Could not confirm this return.");
  }
});

register("POST", "/api/notifications/:id/read", "account", async ({ params, account, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Notification not found.", 404);
    const updated = await db.runTransaction(async tx => {
      const snapshot = await tx.getDocument(`notifications/${params.id}`);
      if (!snapshot || !ownsNotification(snapshot.fields, account.uid)) return false;
      tx.update(`notifications/${params.id}`, {
        read: true, readAt: FirestoreTimestamp.now()
      });
      return true;
    });
    if (!updated) return apiError("Notification not found.", 404);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Notification read state");
    return apiError("Could not update this notification.");
  }
});

register("POST", "/api/admin/posts/:id/edit", "admin", async ({ params, body, admin, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const title = text(body.title, 5, 100);
    const description = text(body.description, 10, 1500);
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const cityName = text(body.cityName, 2, 80);
    const district = text(body.district, 0, 80) || "";
    const province = text(body.province, 2, 80);
    const approximateLocation = text(body.approximateLocation, 3, 160);
    const brand = text(body.brand, 0, 60) || "";
    const color = text(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "");
    if (!title || !description || !category || !cityName || !province || !approximateLocation
        || !POST_TYPES.includes(body.postType)
        || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate))
        || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return apiError("Complete all required public post fields with valid values.", 400);
    }
    const publicText = [title, description, brand, color, cityName, district, province, approximateLocation].join(" ");
    if (contentViolation(publicText) || suspiciousContent(publicText)) {
      return apiError("Private contact details or suspicious content are not allowed in public posts.", 400);
    }
    const path = `lost_found_posts/${params.id}`;
    const existing = await readDocument(db, path);
    if (!existing) return apiError("Post not found.", 404);
    if (existing.status === "RETURNED" || existing.returnedAt) {
      return apiError("A returned item's historical record cannot be edited.", 409);
    }
    await db.updateDocument(path, {
      postType: body.postType, title, description, category, brand, color,
      cityName, district, province, approximateLocation, eventDate, updatedAt: FirestoreTimestamp.now()
    });
    await writeLog(db, admin, "POST_EDITED", "lost_found_post", params.id, title);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin post edit");
    return apiError("Could not edit this post.");
  }
});

register("POST", "/api/admin/posts/:id/:action", "admin", async ({ params, admin, db }) => {
  const transitions = {
    approve: { from: ["PENDING"], to: "APPROVED" },
    reject: { from: ["PENDING"], to: "REJECTED" },
    remove: { from: ["APPROVED"], to: "REMOVED" },
    restore: { from: ["REMOVED", "EXPIRED", "REJECTED"], to: "APPROVED" }
  };
  const transition = transitions[params.action];
  if (!transition) return apiError("Unknown post action.", 400);
  if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
  try {
    const result = await db.runTransaction(async tx => {
      const snapshot = await tx.getDocument(`lost_found_posts/${params.id}`);
      if (!snapshot) return { statusCode: 404 };
      const post = snapshot.fields;
      if (params.action === "restore" && post.privateDataPurged) {
        return { statusCode: 409, currentStatus: "permanently purged" };
      }
      if (!transition.from.includes(post.status)) return { statusCode: 409, currentStatus: post.status };
      const now = FirestoreTimestamp.now();
      const update = { status: transition.to, updatedAt: now };
      if (transition.to === "APPROVED") {
        update.publishedAt = now;
        update.expiryDate = FirestoreTimestamp.fromMillis(now.toMillis() + 14 * 24 * 60 * 60 * 1000);
        update.expiryReminderSent = false;
      }
      tx.update(`lost_found_posts/${params.id}`, update);
      return { post, status: transition.to, now };
    });
    if (result.statusCode === 404) return apiError("Post not found.", 404);
    if (result.statusCode === 409) {
      const message = params.action === "restore" && result.currentStatus === "permanently purged"
        ? "Private data for this expired post was permanently deleted; create a new report instead."
        : `Cannot ${params.action} a post while it is ${result.currentStatus}.`;
      return apiError(message, 409);
    }
    await writeLog(db, admin, `POST_${params.action.toUpperCase()}`, "lost_found_post", params.id, result.post.title);
    let notificationWarning = "";
    if (result.status === "APPROVED") {
      try {
        const statusId = "post_" + await sha256Hex(`${params.id}|APPROVED|${result.now.toMillis()}`);
        await createNotificationOnce(db, {
          uid: result.post.ownerId,
          type: "POST_APPROVED",
          postId: params.id,
          title: "Post approved",
          message: `${result.post.title} is now visible for 14 days.`,
          read: false,
          createdAt: result.now
        }, statusId);
        await notifyPostMatches(db, params.id, {
          ...result.post,
          status: "APPROVED",
          publishedAt: result.now,
          expiryDate: FirestoreTimestamp.fromMillis(result.now.toMillis() + 14 * 24 * 60 * 60 * 1000)
        });
      } catch (error) {
        cleanError(error, "Post approval notifications");
        notificationWarning = "Post status was saved, but some notifications could not be created.";
      }
    }
    return json({ ok: true, status: result.status, notificationWarning });
  } catch (error) {
    cleanError(error, "Admin post transition");
    return apiError("Could not update the post.");
  }
});

register("POST", "/api/admin/posts/:id/extend", "admin", async ({ params, body, admin, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const days = Number(body.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return apiError("Choose an extension from 1 to 365 days.", 400);
    }
    const path = `lost_found_posts/${params.id}`;
    const post = await readDocument(db, path);
    if (!post) return apiError("Post not found.", 404);
    if (post.privateDataPurged) {
      return apiError("Private data for this expired post was permanently deleted; create a new report instead.", 409);
    }
    if (!["APPROVED", "EXPIRED", "REMOVED"].includes(post.status)) {
      return apiError("Only approved, removed or expired posts can be extended.", 409);
    }
    const now = FirestoreTimestamp.now();
    const base = toMillis(post.expiryDate) > now.toMillis() ? toMillis(post.expiryDate) : now.toMillis();
    const expiryDate = FirestoreTimestamp.fromMillis(base + days * 24 * 60 * 60 * 1000);
    await db.updateDocument(path, {
      status: "APPROVED",
      expiryDate,
      publishedAt: post.publishedAt || now,
      expiryReminderSent: false,
      updatedAt: now
    });
    await writeLog(db, admin, "POST_EXPIRY_EXTENDED", "lost_found_post", params.id, `${days} days`);
    return json({ ok: true, expiryDate: expiryDate.toMillis() });
  } catch (error) {
    cleanError(error, "Admin post extension");
    return apiError("Could not extend this post.");
  }
});

register("DELETE", "/api/admin/posts/:id", "admin", async ({ params, admin, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const postId = params.id;
    const path = `lost_found_posts/${postId}`;
    const post = await readDocument(db, path);
    if (!post) return apiError("Post not found.", 404);
    if (post.status === "RETURNED" || post.returnedAt) {
      return apiError("Verified returned items are kept in permanent history and cannot be deleted.", 409);
    }
    if (post.ownerId) {
      const files = await db.listStorageFiles(`lost-found/${post.ownerId}/${postId}/`).catch(() => []);
      await Promise.all((files || []).map(file => db.deleteStorageObject(file.name).catch(() => {})));
    }
    await Promise.all([0, 1, 2, 3, 4].map(idx =>
      db.deleteDocument(`${POST_PHOTO_COLLECTION}/${postId}_${idx}`).catch(() => {})
    ));
    await db.deleteDocument(path);
    await db.deleteDocument(`expired_posts/${postId}`).catch(() => {});
    await writeLog(db, admin, "POST_DELETED", "lost_found_post", postId, `${post.postType || "ITEM"}: ${post.title || postId}`);
    return json({ ok: true, deleted: true, id: postId });
  } catch (error) {
    cleanError(error, "Admin post delete");
    return apiError("Could not permanently delete this post.");
  }
});

register("POST", "/api/admin/appeals/:id/:action", "admin", async ({ params, admin, db }) => {
  if (!["approve", "reject"].includes(params.action)) return apiError("Unknown appeal action.", 400);
  try {
    const appealPath = `appeals/${params.id}`;
    const appeal = await readDocument(db, appealPath);
    if (!appeal) return apiError("Appeal not found.", 404);
    const now = FirestoreTimestamp.now();
    if (params.action === "approve") {
      const user = await readDocument(db, `users/${appeal.uid}`);
      await db.updateDocument(`users/${appeal.uid}`, {
        status: "APPROVED",
        warningCount: 0,
        accountRestrictedUntil: FirestoreFieldValue.delete(),
        blockReason: FirestoreFieldValue.delete(),
        statusBeforeBlock: FirestoreFieldValue.delete(),
        blockedAt: FirestoreFieldValue.delete(),
        statusUpdatedAt: now,
        statusUpdatedBy: admin.uid,
        updatedAt: now
      });
      const cityName = user?.detectedLocation?.city || user?.cityName || "";
      await db.setDocument(`profile_cards/${appeal.uid}`, {
        uid: appeal.uid,
        displayName: user?.fullName || "Wapas Mila member",
        ...(cityName ? { cityName } : {}),
        ...(user?.profilePhotoPath ? { photoPath: user.profilePhotoPath } : {}),
        updatedAt: now
      }, { merge: true }).catch(() => {});
      const reports = await db.queryCollection("reports", {
        filters: [fieldFilter("targetId", appeal.uid), fieldFilter("status", "OPEN")],
        limit: 20
      }).catch(() => []);
      await Promise.all(reports
        .filter(r => r.fields?.targetType === "user")
        .map(r => db.updateDocument(`reports/${uidFromDocument(r)}`, {
          status: "RESOLVED", resolvedAt: now, resolvedBy: admin.uid
        })));
      await db.addDocument("notifications", {
        uid: appeal.uid,
        type: "APPEAL_APPROVED",
        title: "Appeal Approved — Account Restored",
        message: "Admin reviewed your appeal and restored your Wapas Mila account.",
        read: false,
        createdAt: now
      }).catch(() => {});
    } else {
      await db.addDocument("notifications", {
        uid: appeal.uid,
        type: "APPEAL_REJECTED",
        title: "Appeal Decision",
        message: "Admin reviewed your appeal and it was not approved at this time.",
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await db.updateDocument(appealPath, {
      status: params.action === "approve" ? "APPROVED" : "REJECTED",
      reviewedBy: admin.uid,
      reviewedAt: now
    });
    await writeLog(db, admin, `APPEAL_${params.action.toUpperCase()}`, "user", appeal.uid, params.id);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin appeal review");
    return apiError("Could not review this appeal.");
  }
});

register("POST", "/api/admin/reports/:id/:action", "admin", async ({ params, body, admin, db }) => {
  if (!POST_ID.test(params.id)) return apiError("Report not found.", 404);
  if (!["resolve", "dismiss"].includes(params.action)) return apiError("Unknown report action.", 400);
  const note = body?.note ? text(body.note, 0, 500) : "";
  if (note === null) return apiError("Note must be 500 characters or fewer.", 400);
  try {
    const reportPath = `reports/${params.id}`;
    const report = await readDocument(db, reportPath);
    if (!report) return apiError("Report not found.", 404);
    const nextStatus = params.action === "resolve" ? "RESOLVED" : "DISMISSED";
    const now = FirestoreTimestamp.now();
    await db.updateDocument(reportPath, {
      status: nextStatus,
      resolvedBy: admin.uid,
      resolvedAt: now,
      ...(note ? { resolutionNote: note } : {})
    });
    await writeLog(
      db,
      admin,
      `REPORT_${nextStatus}`,
      report.targetType || "report",
      report.targetId || params.id,
      note || params.id
    );
    return json({ ok: true, id: params.id, status: nextStatus });
  } catch (error) {
    cleanError(error, "Admin report action");
    return apiError("Could not update this report.");
  }
});

register("POST", "/api/admin/returns/:postId/verify", "admin", async ({ params, admin, db }) => {
  try {
    if (!POST_ID.test(params.postId)) return apiError("Return record not found.", 404);
    const returnPath = `returns/${params.postId}`;
    const initial = await readDocument(db, returnPath);
    if (!initial) return apiError("Return record not found.", 404);
    if (initial.status === "VERIFIED") return json({ ok: true, alreadyVerified: true });
    if (initial.status !== "AWAITING_ADMIN"
        || !Array.isArray(initial.participantIds)
        || initial.participantIds.length !== 2
        || !initial.participantIds.includes(initial.ownerId)
        || !initial.participantIds.includes(initial.finderId)
        || !initial.confirmations
        || !initial.participantIds.every(uid => initial.confirmations[uid])) {
      return apiError("Both verified participants must confirm this return first.", 409);
    }
    const finderId = initial.finderId;
    const finderAuth = await db.getUser(finderId);
    if (finderAuth.disabled || !finderAuth.emailVerified) {
      return apiError("The finder account must be enabled and email-verified.", 409);
    }
    const month = new Date().toISOString().slice(0, 7);
    const outcome = await db.runTransaction(async tx => {
      const userPath = `users/${finderId}`;
      const [returnSnapshot, finderSnapshot, heroSnapshot, rewardSnapshot, certificateSnapshot, postSnapshot] = await Promise.all([
        tx.getDocument(returnPath),
        tx.getDocument(userPath),
        tx.getDocument(`heroes/${finderId}`),
        tx.getDocument(`reward_history/${params.postId}`),
        tx.getDocument(`certificates/${params.postId}`),
        tx.getDocument(`lost_found_posts/${params.postId}`)
      ]);
      if (!returnSnapshot) return { statusCode: 404 };
      const current = returnSnapshot.fields;
      if (current.status === "VERIFIED") return { alreadyVerified: true };
      if (current.status !== "AWAITING_ADMIN" || current.finderId !== finderId
          || current.ownerId !== initial.ownerId
          || !current.participantIds?.every(uid => current.confirmations?.[uid])) return { statusCode: 409 };
      if (rewardSnapshot || certificateSnapshot) return { statusCode: 409 };
      if (!finderSnapshot || finderSnapshot.fields.status !== "APPROVED") return { statusCode: 409 };
      // The post must still be returnable; RETURNED here would mean it was already closed out.
      if (!postSnapshot || !canMarkReturned(postSnapshot.fields)) return { statusCode: 409 };
      const finder = finderSnapshot.fields;
      const now = FirestoreTimestamp.now();
      const verifiedReturns = Number(finder.verifiedReturns || 0) + 1;
      const monthlyStars = finder.starMonth === month ? Number(finder.monthlyStars || 0) + 1 : 1;
      const reputationScore = Number(finder.reputationScore || 100) + 2;
      tx.update(userPath, {
        verifiedReturns, monthlyStars, starMonth: month, reputationScore, updatedAt: now
      });
      tx.set(`heroes/${finderId}`, {
        uid: finderId,
        displayName: finder.publicAlias || "Wapas Mila Hero",
        verifiedReturns, monthlyStars, reputationScore, month, updatedAt: now
      }, { merge: true });
      tx.update(returnPath, {
        status: "VERIFIED", verifiedBy: admin.uid, verifiedAt: now,
        itemSnapshot: itemSnapshotFrom(postSnapshot.fields)
      });
      // Close the listing: status leaves APPROVED so every public query stops returning it, while
      // the whole record (photos, private notes, owner) stays in place for private history.
      tx.update(`lost_found_posts/${params.postId}`, {
        status: "RETURNED",
        statusBeforeReturn: postSnapshot.fields.status,
        returnedAt: now,
        returnVerifiedBy: admin.uid,
        updatedAt: now
      });
      tx.create(`reward_history/${params.postId}`, {
        uid: finderId, type: "VERIFIED_RETURN_STAR", stars: 1,
        month, postId: params.postId, createdAt: now
      });
      tx.create(`certificates/${params.postId}`, {
        uid: finderId, postId: params.postId, status: "VERIFIED",
        title: "Wapas Mila Verified Return Certificate",
        verifiedBy: admin.uid, issuedAt: now
      });
      return { verifiedReturns, monthlyStars };
    });
    if (outcome.statusCode === 404) return apiError("Return record not found.", 404);
    if (outcome.statusCode === 409) return apiError("Return case changed or reward already issued; review it before retrying.", 409);
    if (outcome.alreadyVerified) return json({ ok: true, alreadyVerified: true });
    await writeLog(db, admin, "RETURN_VERIFIED", "return", params.postId, "Return verified and one reward issued.");
    return json({ ok: true, ...outcome });
  } catch (error) {
    cleanError(error, "Admin return verification");
    return apiError("Could not verify this return.");
  }
});

register("POST", "/api/admin/returns/:postId/dispute", "admin", async ({ params, body, admin, db }) => {
  try {
    const reason = text(body.reason, 5, 1000) || "Admin investigation";
    await db.setDocument(`returns/${params.postId}`, {
      status: "DISPUTED",
      dispute: reason,
      escalatedBy: admin.uid,
      updatedAt: FirestoreTimestamp.now()
    }, { merge: true });
    await writeLog(db, admin, "RETURN_DISPUTED", "return", params.postId, body.reason || "");
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin return dispute");
    return apiError("Could not dispute this return.");
  }
});

register("POST", "/api/admin/users/:uid/reputation-penalty", "admin", async ({ params, body, admin, db }) => {
  const points = Math.min(50, Math.max(1, Number(body.points) || 5));
  const reason = text(body.reason, 5, 500);
  if (!reason) return apiError("Penalty reason is required.", 400);
  try {
    const path = `users/${params.uid}`;
    const user = await readDocument(db, path);
    if (!user) return apiError("User not found.", 404);
    const reputationScore = Math.max(0, Number(user.reputationScore || 100) - points);
    await db.updateDocument(path, { reputationScore, updatedAt: FirestoreTimestamp.now() });
    await db.setDocument(`heroes/${params.uid}`, {
      reputationScore, updatedAt: FirestoreTimestamp.now()
    }, { merge: true });
    await writeLog(db, admin, "REPUTATION_PENALTY", "user", params.uid, `-${points}: ${reason}`);
    return json({ ok: true, reputationScore });
  } catch (error) {
    cleanError(error, "Admin reputation penalty");
    return apiError("Could not apply the reputation penalty.");
  }
});

register("POST", "/api/admin/rewards/:uid/approve", "admin", async ({ params, admin, db }) => {
  try {
    if (!params.uid || params.uid.includes("/")) return apiError("Invalid user ID.", 400);
    const month = new Date().toISOString().slice(0, 7);
    const userPath = `users/${params.uid}`;
    const rewardPath = `approved_rewards/${await sha256Hex(`${params.uid}|${month}`)}`;
    const result = await db.runTransaction(async tx => {
      const [user, reward] = await Promise.all([
        tx.getDocument(userPath), tx.getDocument(rewardPath)
      ]);
      if (!user) return { statusCode: 404 };
      if (reward) return { statusCode: 409 };
      const stars = Number(user.fields.monthlyStars || 0);
      if (stars < 10) return { statusCode: 422 };
      tx.create(rewardPath, {
        uid: params.uid, month, stars, status: "APPROVED",
        approvedBy: admin.uid, approvedAt: FirestoreTimestamp.now()
      });
      return { stars };
    });
    if (result.statusCode === 404) return apiError("User not found.", 404);
    if (result.statusCode === 409) return apiError("This monthly reward was already approved.", 409);
    if (result.statusCode === 422) return apiError("At least 10 monthly Hero Stars are required.", 422);
    await writeLog(db, admin, "MONTHLY_REWARD_APPROVED", "user", params.uid, `${result.stars} stars for ${month}`);
    return json({ ok: true, stars: result.stars });
  } catch (error) {
    cleanError(error, "Admin monthly reward approval");
    return apiError("Could not approve this monthly reward.");
  }
});

register("POST", "/api/admin/attachments/:id/:action", "admin", async ({ params, admin, db }) => {
  if (!["approve", "reject"].includes(params.action)) return apiError("Unknown attachment action.", 400);
  try {
    const attachmentPath = `pending_attachments/${params.id}`;
    const attachment = await readDocument(db, attachmentPath);
    if (!attachment) return apiError("Attachment not found.", 404);
    const now = FirestoreTimestamp.now();
    await db.updateDocument(attachmentPath, {
      status: params.action === "approve" ? "APPROVED" : "REJECTED",
      reviewedBy: admin.uid, reviewedAt: now
    });
    const chatPath = `chats/${attachment.chatId}`;
    const chat = await readDocument(db, chatPath);
    if (chat) {
      await db.updateDocument(chatPath, {
        attachmentsUpdatedAt: now,
        updatedAt: now,
        lastMessageAt: now,
        lastMessagePreview: params.action === "approve" ? "An attachment was approved" : "An attachment was rejected"
      });
      await Promise.all((chat.participantIds || []).map(uid => db.addDocument("notifications", {
        uid,
        title: params.action === "approve" ? "Chat attachment approved" : "Chat attachment rejected",
        message: params.action === "approve"
          ? "An attachment in your conversation is now available."
          : "An attachment in your conversation was rejected.",
        read: false,
        createdAt: now
      })));
    }
    if (params.action === "reject") await db.deleteStorageObject(attachment.path);
    await writeLog(db, admin, `ATTACHMENT_${params.action.toUpperCase()}`, "attachment", params.id, attachment.chatId || "");
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin attachment review");
    return apiError("Could not review this attachment.");
  }
});

register("GET", "/api/admin/chats/:chatId", "admin", async ({ params, admin, db }) => {
  try {
    const chat = await readDocument(db, `chats/${params.chatId}`);
    if (!chat) return apiError("Chat not found.", 404);
    await writeLog(db, admin, "PRIVATE_CHAT_ACCESSED", "chat", params.chatId, "Super Admin reviewed private conversation");
    const messages = await db.queryCollection(`chats/${params.chatId}/messages`, {
      orderBy: [{ field: "createdAt", direction: "asc" }],
      limit: 500
    });
    return json({
      ok: true,
      chat,
      messages: messages.map(document => ({ id: uidFromDocument(document), ...document.fields }))
    });
  } catch (error) {
    cleanError(error, "Admin chat review");
    return apiError("Could not load this conversation.");
  }
});

// =====================================================================================
// Design 3: pending-approval review requests, approval e-mail, member workspace,
// private returned-item history, chat read/block state, rewards and Admin read APIs.
// =====================================================================================

const REVIEW_COLLECTION = "account_review_requests";
const REVIEW_STATE = "account_review_state";
const EMAIL_COLLECTION = "email_deliveries";
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function memberReviewView(id, data) {
  return {
    id,
    status: data.status,
    message: data.message || "",
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
    // Replies deliberately carry no Admin identity or contact details.
    replies: (Array.isArray(data.replies) ? data.replies : []).map(reply => ({
      from: reply?.from || "",
      message: reply?.message || "",
      status: reply?.status || "",
      at: toMillis(reply?.at)
    }))
  };
}

async function isBlockedBetween(db, firstUid, secondUid) {
  if (!firstUid || !secondUid) return false;
  const [forward, backward] = await Promise.all([
    db.getDocument(`user_blocks/${firstUid}__${secondUid}`),
    db.getDocument(`user_blocks/${secondUid}__${firstUid}`)
  ]);
  return Boolean(forward || backward);
}

// ---------------------------------------------------------------------------
// Approval e-mail: one delivery document per user, claimed with a short lease so two
// concurrent calls can never both send. A SENT delivery is never sent again.
// ---------------------------------------------------------------------------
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

function resolveEmailApiKey(env = {}) {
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

function listSeenEmailEnvKeys(env = {}) {
  const hints = [];
  for (const key of Object.keys(env || {})) {
    const norm = normalizeEnvKeyName(key);
    if (!norm || NON_KEY_EMAIL_ENVS.has(norm)) continue;
    if (!/(EMAIL|RESEND|MAIL|SMTP)/.test(norm)) continue;
    const raw = env[key];
    const hasVal = typeof raw === "string" ? cleanSecretEnvValue(raw).length > 0 : Boolean(raw);
    hints.push(hasVal ? key : `${key} (empty)`);
  }
  return hints.slice(0, 8);
}

function resolveEmailFrom(env = {}) {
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

async function sendEmail(db, env, message) {
  const { apiKey } = resolveEmailApiKey(env);
  const from = resolveEmailFrom(env);
  if (!apiKey || !from) return { ok: false, code: "NOT_CONFIGURED", retryable: true };
  const doFetch = typeof db.fetch === "function"
    ? (...args) => db.fetch(...args)
    : (...args) => globalThis.fetch(...args);
  let response;
  try {
    response = await doFetch(cleanSecretEnvValue(env.EMAIL_API_URL) || "https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "idempotency-key": message.idempotencyKey
      },
      body: JSON.stringify({
        from,
        to: [message.to],
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        subject: message.subject,
        text: message.text,
        html: message.html
      }),
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(10_000) : undefined
    });
  } catch {
    return { ok: false, code: "NETWORK", retryable: true };
  }
  if (!response.ok) return classifyEmailHttpFailure(response.status);
  let providerMessageId = "";
  try {
    const data = await response.json();
    providerMessageId = String(data?.id || data?.messageId || "").slice(0, 128);
  } catch {
    // The provider accepted the message; the id is only informational.
  }
  return { ok: true, providerMessageId };
}

function resolveSiteUrlWorker(env, request, fallback = "") {
  const configuredUrl = String(env.PUBLIC_SITE_URL || fallback || "").trim().replace(/\/+$/, "");
  if (configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
    } catch { /* ignore */ }
  }
  if (request?.url) {
    try {
      const parsed = new URL(request.url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
    } catch { /* ignore */ }
  }
  return DEFAULT_PUBLIC_SITE_URL;
}

function getEmailConfigStatusWorker(env, request) {
  const keyInfo = resolveEmailApiKey(env);
  const fromAddress = resolveEmailFrom(env);
  const hasApiKey = Boolean(keyInfo.apiKey);
  const hasFrom = Boolean(fromAddress);
  const resolvedSite = resolveSiteUrlWorker(env, request);
  const hasSiteUrl = Boolean(resolvedSite);
  const missing = [];
  if (!hasApiKey) missing.push("EMAIL_API_KEY");
  if (!hasFrom) missing.push("EMAIL_FROM");
  if (!hasSiteUrl) missing.push("PUBLIC_SITE_URL");
  const seenEmailEnvKeys = hasApiKey ? [] : listSeenEmailEnvKeys(env);
  return {
    configured: Boolean(hasApiKey && hasFrom && hasSiteUrl),
    provider: hasApiKey ? "RESEND" : "NONE",
    runtime: "cloudflare-workers",
    providerSource: keyInfo.source,
    fromAddress,
    hasProvider: hasApiKey,
    hasFrom,
    hasSiteUrl,
    siteUrl: resolvedSite,
    missing,
    seenEmailEnvKeys
  };
}

async function deliverEmail(db, env, deliveryId, { force = false, siteUrlOverride = "" } = {}) {
  const path = `${EMAIL_COLLECTION}/${deliveryId}`;
  const startedAt = Date.now();
  const claim = await db.runTransaction(async tx => {
    const snapshot = await tx.getDocument(path);
    if (!snapshot) return { skipped: "MISSING" };
    const delivery = snapshot.fields;
    const decision = shouldAttempt({
      status: delivery.status,
      attempts: delivery.attempts,
      nextRetryAtMs: toMillis(delivery.nextRetryAt),
      leaseUntilMs: toMillis(delivery.leaseUntil)
    }, startedAt, { force });
    if (!decision.attempt) return { skipped: decision.reason, delivery };
    tx.update(path, {
      status: "SENDING",
      leaseUntil: FirestoreTimestamp.fromMillis(startedAt + 2 * 60_000),
      updatedAt: FirestoreTimestamp.fromMillis(startedAt)
    });
    return { delivery };
  });
  if (claim.skipped) {
    return { status: claim.delivery?.status || "MISSING", skipped: claim.skipped };
  }
  const delivery = claim.delivery;
  const siteUrl = resolveSiteUrlWorker(env, null, siteUrlOverride);
  let loginUrl = "";
  try {
    loginUrl = new URL("/login.html", siteUrl).href;
  } catch {
    loginUrl = "";
  }
  let outcome;
  if (!loginUrl || !/^https?:$/.test(new URL(loginUrl).protocol)) {
    outcome = { ok: false, code: "NOT_CONFIGURED", retryable: true };
  } else {
    const content = approvalEmail({ name: delivery.recipientName, loginUrl });
    try {
      outcome = await sendEmail(db, env, { to: delivery.to, idempotencyKey: deliveryId, ...content });
    } catch {
      outcome = { ok: false, code: "UNEXPECTED", retryable: true };
    }
  }
  const finishedAt = FirestoreTimestamp.now();
  const previousAttempts = Number(delivery.attempts || 0);
  if (outcome.ok) {
    await db.updateDocument(path, {
      status: "SENT", attempts: previousAttempts + 1, sentAt: finishedAt, lastAttemptAt: finishedAt,
      providerMessageId: outcome.providerMessageId || "", lastError: FirestoreFieldValue.delete(),
      leaseUntil: FirestoreFieldValue.delete(), nextRetryAt: FirestoreFieldValue.delete(), updatedAt: finishedAt
    });
    return { status: "SENT", attempts: previousAttempts + 1, lastError: "" };
  }
  if (outcome.code === "NOT_CONFIGURED") {
    // Not a real attempt: nothing was sent. The sweep retries once the provider is configured.
    await db.updateDocument(path, {
      status: "NOT_CONFIGURED", lastError: "NOT_CONFIGURED", lastAttemptAt: finishedAt,
      leaseUntil: FirestoreFieldValue.delete(),
      nextRetryAt: FirestoreTimestamp.fromMillis(finishedAt.toMillis() + 15 * 60_000), updatedAt: finishedAt
    });
    return { status: "NOT_CONFIGURED", attempts: previousAttempts, lastError: "NOT_CONFIGURED" };
  }
  const attempts = previousAttempts + 1;
  const giveUp = !outcome.retryable || attempts >= EMAIL_MAX_ATTEMPTS;
  const status = giveUp ? "FAILED_PERMANENT" : "FAILED";
  const lastError = String(outcome.code).slice(0, 40);
  await db.updateDocument(path, {
    status, attempts, lastError, lastAttemptAt: finishedAt,
    leaseUntil: FirestoreFieldValue.delete(),
    ...(giveUp
      ? { nextRetryAt: FirestoreFieldValue.delete() }
      : { nextRetryAt: FirestoreTimestamp.fromMillis(finishedAt.toMillis() + retryDelayMs(attempts)) }),
    updatedAt: finishedAt
  });
  return { status, attempts, lastError };
}

async function queueApprovalEmail(db, env, uid, user, siteUrlOverride = "") {
  const id = emailDeliveryId("approval", uid);
  const to = String(user.email || "").trim();
  const now = FirestoreTimestamp.now();
  try {
    await db.createDocument(`${EMAIL_COLLECTION}/${id}`, {
      kind: "APPROVAL", uid, to,
      recipientName: String(user.fullName || "").slice(0, 80),
      status: EMAIL_SHAPE.test(to) ? "QUEUED" : "FAILED_PERMANENT",
      attempts: 0,
      ...(EMAIL_SHAPE.test(to) ? {} : { lastError: "INVALID_RECIPIENT" }),
      createdAt: now, updatedAt: now
    });
  } catch (error) {
    // ALREADY_EXISTS means this member was approved before; deliverEmail() will skip a SENT one.
    if (!(error?.code === "ALREADY_EXISTS" || error?.status === 409)) throw error;
  }
  return deliverEmail(db, env, id, { siteUrlOverride });
}

async function resolveOpenReviewRequest(db, uid) {
  await db.runTransaction(async tx => {
    const stateSnapshot = await tx.getDocument(`${REVIEW_STATE}/${uid}`);
    const openId = stateSnapshot?.fields?.openRequestId;
    if (!openId) return;
    const requestSnapshot = await tx.getDocument(`${REVIEW_COLLECTION}/${openId}`);
    const now = FirestoreTimestamp.now();
    if (requestSnapshot) {
      const replies = Array.isArray(requestSnapshot.fields.replies) ? requestSnapshot.fields.replies : [];
      tx.update(`${REVIEW_COLLECTION}/${openId}`, {
        status: "RESOLVED", updatedAt: now,
        replies: [...replies, { message: "Your account has been approved. Welcome to Wapas Mila!", status: "RESOLVED", at: now }]
      });
    }
    tx.set(`${REVIEW_STATE}/${uid}`, { openRequestId: "", updatedAt: now }, { merge: true });
  });
}

async function afterApproval(db, env, uid, user, siteUrlOverride = "") {
  const result = { status: "UNKNOWN" };
  try {
    await createNotificationOnce(db, {
      uid, type: "ACCOUNT_APPROVED", title: "Your account is approved",
      message: "Your full member dashboard is now available.", read: false, createdAt: FirestoreTimestamp.now()
    }, `approved_${uid}`);
  } catch (error) {
    cleanError(error, "Approval notification");
  }
  try {
    await resolveOpenReviewRequest(db, uid);
  } catch (error) {
    cleanError(error, "Resolve review request on approval");
  }
  try {
    const outcome = await queueApprovalEmail(db, env, uid, user, siteUrlOverride);
    result.status = outcome.status;
    if (outcome.skipped) result.skipped = outcome.skipped;
  } catch (error) {
    cleanError(error, "Approval e-mail");
    result.status = "ERROR";
  }
  return result;
}

// Used by the scheduled trigger: retries deliveries that failed or were waiting for e-mail setup.
export async function runEmailRetrySweep(env, options = {}) {
  const db = options.adapter || getAdapter(env);
  const summary = { checked: 0, attempted: 0, sent: 0 };
  const now = Date.now();
  for (const status of ["FAILED", "NOT_CONFIGURED", "QUEUED", "SENDING"]) {
    const documents = await db.queryCollection(EMAIL_COLLECTION, {
      filters: [fieldFilter("status", status)], limit: 25
    });
    for (const document of documents) {
      summary.checked++;
      const delivery = document.fields;
      const decision = shouldAttempt({
        status: delivery.status, attempts: delivery.attempts,
        nextRetryAtMs: toMillis(delivery.nextRetryAt), leaseUntilMs: toMillis(delivery.leaseUntil)
      }, now);
      if (!decision.attempt) continue;
      summary.attempted++;
      const outcome = await deliverEmail(db, env, uidFromDocument(document));
      if (outcome.status === "SENT") summary.sent++;
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Pending-approval page: account status + secure review requests
// ---------------------------------------------------------------------------
register("GET", "/api/account/status", "account", async ({ account, db }) => {
  try {
    const [state, requests, notifications, appealDocs] = await Promise.all([
      readDocument(db, `${REVIEW_STATE}/${account.uid}`),
      db.queryCollection(REVIEW_COLLECTION, { filters: [fieldFilter("uid", account.uid)], limit: 20 }),
      db.queryCollection("notifications", {
        filters: [fieldFilter("uid", account.uid)],
        orderBy: [{ field: "createdAt", direction: "desc" }],
        limit: 20
      }),
      db.queryCollection("appeals", { filters: [fieldFilter("uid", account.uid)], limit: 10 }).catch(() => [])
    ]);
    const eligibility = evaluateReviewEligibility({
      status: account.profile.status,
      state: { openRequestId: state?.openRequestId, lastRequestAtMs: state?.lastRequestAtMs, total: state?.total }
    });
    const views = requests
      .map(document => memberReviewView(uidFromDocument(document), document.fields))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 5);
    const appeals = appealDocs
      .map(document => ({
        id: uidFromDocument(document),
        status: document.fields.status || "PENDING",
        reason: document.fields.reason || "",
        createdAt: toMillis(document.fields.createdAt),
        reviewedAt: toMillis(document.fields.reviewedAt)
      }))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 5);
    return json({
      ok: true,
      account: {
        status: account.profile.status,
        fullName: account.profile.fullName || "",
        email: account.email,
        mobile: account.profile.mobile || "",
        cityName: account.profile.cityName || "",
        district: account.profile.district || "",
        province: account.profile.province || "",
        country: account.profile.country || "",
        provider: account.profile.provider || "",
        role: account.profile.role || "",
        profilePhotoPath: account.profile.profilePhotoPath || "",
        rejectionReason: account.profile.rejectionReason || "",
        blockReason: account.profile.blockReason || "",
        warningCount: Number(account.profile.warningCount || 0),
        accountRestrictedUntil: toMillis(account.profile.accountRestrictedUntil),
        detectedLocation: account.profile.detectedLocation || null,
        vpnDetected: account.profile.vpnDetected === true,
        infoRequested: account.profile.infoRequested === true,
        infoRequestedReason: account.profile.infoRequestedReason || "",
        emailVerified: account.emailVerified,
        submittedAt: toMillis(account.profile.createdAt)
      },
      notifications: notifications.map(document => ({
        id: uidFromDocument(document),
        title: document.fields.title || "Update",
        message: document.fields.message || "",
        type: document.fields.type || "",
        read: document.fields.read === true,
        createdAt: toMillis(document.fields.createdAt)
      })),
      appeals,
      review: {
        canRequest: eligibility.allowed,
        reason: eligibility.allowed ? "" : eligibility.message,
        code: eligibility.code,
        nextAllowedAt: eligibility.nextAllowedAt || 0,
        maxMessageLength: REVIEW_LIMITS.maxMessageLength,
        requests: views
      }
    });
  } catch (error) {
    cleanError(error, "Account status");
    return apiError("Could not load your account status.");
  }
});

register("POST", "/api/account/review-requests", "account", async ({ account, body, db }) => {
  try {
    const message = text(body.message, 0, REVIEW_LIMITS.maxMessageLength);
    if (message === null) {
      return apiError(`Please keep your message under ${REVIEW_LIMITS.maxMessageLength} characters.`, 400);
    }
    if (message && suspiciousContent(message)) {
      return apiError("Please keep your message polite and without links.", 400);
    }
    const id = crypto.randomUUID();
    const result = await db.runTransaction(async tx => {
      const [stateSnapshot, userSnapshot] = await Promise.all([
        tx.getDocument(`${REVIEW_STATE}/${account.uid}`),
        tx.getDocument(`users/${account.uid}`)
      ]);
      const state = stateSnapshot?.fields || {};
      const nowMs = Date.now();
      const eligibility = evaluateReviewEligibility({
        status: userSnapshot?.fields?.status,
        state: { openRequestId: state.openRequestId, lastRequestAtMs: state.lastRequestAtMs, total: state.total },
        now: nowMs
      });
      if (!eligibility.allowed) return { eligibility };
      const now = FirestoreTimestamp.fromMillis(nowMs);
      tx.create(`${REVIEW_COLLECTION}/${id}`, {
        uid: account.uid, email: account.email, fullName: userSnapshot.fields.fullName || "",
        emailVerified: account.emailVerified, message: message || "",
        status: "OPEN", replies: [], createdAt: now, updatedAt: now
      });
      tx.set(`${REVIEW_STATE}/${account.uid}`, {
        openRequestId: id, lastRequestAtMs: nowMs, total: Number(state.total || 0) + 1, updatedAt: now
      }, { merge: true });
      return { created: true };
    });
    if (!result.created) {
      const { eligibility } = result;
      return json({ error: eligibility.message, code: eligibility.code, nextAllowedAt: eligibility.nextAllowedAt || 0 },
        eligibility.httpStatus, eligibility.retryAfterSeconds ? { "Retry-After": String(eligibility.retryAfterSeconds) } : {});
    }
    return json({ ok: true, id, status: "OPEN" }, 201);
  } catch (error) {
    cleanError(error, "Account review request");
    return apiError("Could not send your review request. Please try again later.");
  }
});

register("GET", "/api/admin/review-requests", "admin", async ({ url, db }) => {
  try {
    const wanted = url.searchParams.get("status");
    const documents = await db.queryCollection(REVIEW_COLLECTION, {
      ...(["OPEN", "IN_REVIEW", "RESOLVED"].includes(wanted) ? { filters: [fieldFilter("status", wanted)] } : {}),
      limit: 200
    });
    const requests = documents
      .map(document => ({ id: uidFromDocument(document), ...document.fields }))
      .sort((left, right) => toMillis(right.createdAt) - toMillis(left.createdAt))
      .map(request => ({
        ...memberReviewView(request.id, request),
        uid: request.uid, fullName: request.fullName || "", email: request.email || "",
        emailVerified: request.emailVerified === true
      }));
    return json({ ok: true, requests });
  } catch (error) {
    cleanError(error, "Admin review request list");
    return apiError("Could not load review requests.");
  }
});

register("POST", "/api/admin/review-requests/:id/reply", "admin", async ({ params, body, admin, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Review request not found.", 404);
    const status = REVIEW_ADMIN_STATUSES.includes(body.status) ? body.status : null;
    const reply = text(body.message, 0, 1000);
    if (reply === null) return apiError("Reply must be 1000 characters or fewer.", 400);
    if (!status) return apiError("Choose a review status: IN_REVIEW or RESOLVED.", 400);
    if (!reply && status !== "RESOLVED") return apiError("Write a short reply for the member.", 400);
    const path = `${REVIEW_COLLECTION}/${params.id}`;
    const outcome = await db.runTransaction(async tx => {
      const snapshot = await tx.getDocument(path);
      if (!snapshot) return { statusCode: 404 };
      const request = snapshot.fields;
      const stateSnapshot = await tx.getDocument(`${REVIEW_STATE}/${request.uid}`);
      const now = FirestoreTimestamp.now();
      const replies = Array.isArray(request.replies) ? request.replies : [];
      const entry = {
        message: reply || "Your review request has been marked as resolved.", status, at: now
      };
      tx.update(path, { status, updatedAt: now, repliedBy: admin.uid, replies: [...replies, entry] });
      if (status === "RESOLVED" && stateSnapshot?.fields?.openRequestId === params.id) {
        tx.set(`${REVIEW_STATE}/${request.uid}`, { openRequestId: "", updatedAt: now }, { merge: true });
      }
      return { request, count: replies.length + 1, now, entry };
    });
    if (outcome.statusCode === 404) return apiError("Review request not found.", 404);
    await writeLog(db, admin, "REVIEW_REQUEST_REPLY", "review_request", params.id, `status ${status}`);
    try {
      await createNotificationOnce(db, {
        uid: outcome.request.uid, type: "REVIEW_REPLY",
        title: "The Admin team replied to your review request",
        message: status === "RESOLVED" ? "Your review request was marked resolved." : "Your review request is being looked at.",
        read: false, createdAt: outcome.now
      }, `review_${params.id}_${outcome.count}`);
    } catch (error) {
      cleanError(error, "Review reply notification");
    }
    return json({ ok: true, status });
  } catch (error) {
    cleanError(error, "Admin review reply");
    return apiError("Could not save the reply.");
  }
});

// ---------------------------------------------------------------------------
// Admin: e-mail delivery tracking, warning history
// ---------------------------------------------------------------------------
register("GET", "/api/admin/email-deliveries", "admin", async ({ request, db, env }) => {
  try {
    const documents = await db.queryCollection(EMAIL_COLLECTION, { limit: 200 });
    const deliveries = documents
      .map(document => ({ id: uidFromDocument(document), ...document.fields }))
      .sort((left, right) => toMillis(right.createdAt) - toMillis(left.createdAt))
      .map(delivery => ({
        id: delivery.id, kind: delivery.kind, uid: delivery.uid, to: delivery.to,
        recipientName: delivery.recipientName || "", status: delivery.status,
        attempts: Number(delivery.attempts || 0), lastError: delivery.lastError || "",
        createdAt: toMillis(delivery.createdAt), sentAt: toMillis(delivery.sentAt),
        handledAt: toMillis(delivery.handledAt), handledBy: delivery.handledBy || "",
        lastAttemptAt: toMillis(delivery.lastAttemptAt), nextRetryAt: toMillis(delivery.nextRetryAt)
      }));
    return json({ ok: true, deliveries, emailConfig: getEmailConfigStatusWorker(env, request) });
  } catch (error) {
    cleanError(error, "Admin e-mail delivery list");
    return apiError("Could not load e-mail deliveries.");
  }
});

register("POST", "/api/admin/email-deliveries/retry-all", "admin", async ({ request, admin, db, env }) => {
  try {
    const emailConfig = getEmailConfigStatusWorker(env, request);
    if (!emailConfig.configured) {
      return json({
        error: `Automated email sending is not configured yet (missing: ${emailConfig.missing.join(", ")}).`,
        emailConfig
      }, 400);
    }
    const documents = await db.queryCollection(EMAIL_COLLECTION, { limit: 200 });
    const pendingIds = documents
      .filter(d => ["NOT_CONFIGURED", "FAILED", "QUEUED"].includes(String(d.fields?.status || "")))
      .slice(0, 25)
      .map(uidFromDocument);
    const siteUrlOverride = resolveSiteUrlWorker(env, request);
    let attempted = 0;
    let sent = 0;
    let failed = 0;
    for (const id of pendingIds) {
      const outcome = await deliverEmail(db, env, id, { force: true, siteUrlOverride });
      if (!outcome.skipped) {
        attempted++;
        if (outcome.status === "SENT") sent++;
        else failed++;
      }
    }
    await writeLog(db, admin, "EMAIL_RETRY_ALL", "email_delivery", "batch", `attempted ${attempted}, sent ${sent}, failed ${failed}`);
    return json({ ok: true, attempted, sent, failed, emailConfig });
  } catch (error) {
    cleanError(error, "Admin e-mail retry all");
    return apiError("Could not retry pending e-mails.");
  }
});

register("POST", "/api/admin/email-deliveries/:id/retry", "admin", async ({ request, params, admin, db, env }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Delivery not found.", 404);
    const emailConfig = getEmailConfigStatusWorker(env, request);
    const outcome = await deliverEmail(db, env, params.id, { force: true, siteUrlOverride: resolveSiteUrlWorker(env, request) });
    if (outcome.skipped === "MISSING") return apiError("Delivery not found.", 404);
    await writeLog(db, admin, "EMAIL_RETRY", "email_delivery", params.id, `result ${outcome.status}${outcome.lastError ? ` (${outcome.lastError})` : ""}`);
    return json({ ok: true, ...outcome, emailConfig });
  } catch (error) {
    cleanError(error, "Admin e-mail retry");
    return apiError("Could not retry this e-mail.");
  }
});

register("POST", "/api/admin/email-deliveries/test", "admin", async ({ request, admin, db, env }) => {
  try {
    const emailConfig = getEmailConfigStatusWorker(env, request);
    if (!emailConfig.configured) {
      return json({
        error: `Automated email sending is not configured yet (missing: ${emailConfig.missing.join(", ")}).`,
        emailConfig
      }, 400);
    }
    const targetEmail = String(admin.email || env.OWNER_EMAIL || "").trim();
    if (!EMAIL_SHAPE.test(targetEmail)) {
      return apiError("No valid admin email address is available for the test.", 400);
    }
    const siteUrl = resolveSiteUrlWorker(env, request);
    const outcome = await sendEmail(db, env, {
      idempotencyKey: `admin_test_${admin.uid}_${Date.now()}`,
      to: targetEmail,
      subject: "Wapas Mila Automated Email Test",
      text: `Assalam-o-Alaikum,\n\nYour Wapas Mila email configuration is active and working.\nSender: ${emailConfig.fromAddress}\nSite: ${siteUrl}\nRuntime: cloudflare-workers`,
      html: `<p>Assalam-o-Alaikum,</p><p>Your <strong>Wapas Mila</strong> automated email configuration is active and working.</p><p>Sender: <code>${escapeHtmlText(emailConfig.fromAddress)}</code><br>Site: ${escapeHtmlText(siteUrl)}</p>`
    });
    if (!outcome.ok) {
      const code = outcome.code || "ERROR";
      const message = code === "HTTP_401"
        ? "Email provider rejected your API key (HTTP 401). Check EMAIL_API_KEY / RESEND_API_KEY in Cloudflare Worker Secrets."
        : code === "HTTP_403"
          ? "Email provider rejected the sender domain or key (HTTP 403). Verify wapasmila.store in Resend."
          : code === "HTTP_422"
            ? "Email provider rejected the sender or recipient format (HTTP 422)."
            : `Test email failed (${code}).`;
      await writeLog(db, admin, "EMAIL_TEST_FAILED", "email_delivery", targetEmail, code);
      return json({ error: message, code, emailConfig }, 400);
    }
    await writeLog(db, admin, "EMAIL_TEST_SENT", "email_delivery", targetEmail, `id ${outcome.providerMessageId || "ok"}`);
    return json({ ok: true, to: targetEmail, providerMessageId: outcome.providerMessageId || "", emailConfig });
  } catch (error) {
    cleanError(error, "Admin e-mail test");
    return apiError("Could not send the test e-mail.");
  }
});

register("POST", "/api/admin/email-deliveries/:id/mark-handled", "admin", async ({ params, body, admin, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Delivery not found.", 404);
    const path = `${EMAIL_COLLECTION}/${params.id}`;
    const current = await readDocument(db, path);
    if (!current) return apiError("Delivery not found.", 404);
    if (current.status === "SENT") {
      return json({ ok: true, status: "SENT", alreadySent: true });
    }
    const now = FirestoreTimestamp.now();
    await db.updateDocument(path, {
      status: "HANDLED_MANUALLY",
      handledAt: now,
      handledBy: admin.uid,
      lastError: FirestoreFieldValue.delete(),
      leaseUntil: FirestoreFieldValue.delete(),
      nextRetryAt: FirestoreFieldValue.delete(),
      updatedAt: now
    });
    if (current.uid && body?.notifyInApp !== false) {
      try {
        await createNotificationOnce(db, {
          uid: current.uid,
          type: "ACCOUNT_APPROVED",
          title: "Your account is approved",
          message: "Your full member dashboard is now available.",
          read: false,
          createdAt: now
        }, `approved_${current.uid}`);
      } catch (err) {
        cleanError(err, "Email mark-handled notification");
      }
    }
    await writeLog(db, admin, "EMAIL_HANDLED_MANUALLY", "email_delivery", params.id, `marked handled for ${current.to || current.uid}`);
    return json({ ok: true, status: "HANDLED_MANUALLY", handledAt: now.toMillis() });
  } catch (error) {
    cleanError(error, "Admin e-mail mark handled");
    return apiError("Could not mark delivery as handled.");
  }
});

register("GET", "/api/admin/warnings", "admin", async ({ url, db }) => {
  try {
    const uid = url.searchParams.get("uid");
    const documents = await db.queryCollection("warnings", {
      ...(uid && POST_ID.test(uid) ? { filters: [fieldFilter("uid", uid)] } : {}),
      limit: 200
    });
    const names = new Map();
    const warnings = [];
    for (const document of documents.sort((a, b) => toMillis(b.fields.createdAt) - toMillis(a.fields.createdAt))) {
      const data = document.fields;
      if (!names.has(data.uid)) {
        const profile = await readDocument(db, `users/${data.uid}`);
        names.set(data.uid, { fullName: profile?.fullName || "", warningCount: Number(profile?.warningCount || 0),
          restrictedUntil: toMillis(profile?.accountRestrictedUntil) });
      }
      warnings.push({
        id: uidFromDocument(document), uid: data.uid, chatId: data.chatId || "", type: data.type || "",
        text: data.text || "", createdAt: toMillis(data.createdAt), ...names.get(data.uid)
      });
    }
    return json({ ok: true, warnings });
  } catch (error) {
    cleanError(error, "Admin warning history");
    return apiError("Could not load warning history.");
  }
});

// ---------------------------------------------------------------------------
// Returned items: private member history + Admin records
// ---------------------------------------------------------------------------
async function displayNameFor(db, uid) {
  if (!uid) return "";
  const card = await readDocument(db, `profile_cards/${uid}`);
  return card?.displayName || "";
}

async function verifiedReturnsFor(db, uid) {
  const [asOwner, asFinder] = await Promise.all([
    db.queryCollection("returns", { filters: [fieldFilter("ownerId", uid), fieldFilter("status", "VERIFIED")], limit: 100 }),
    db.queryCollection("returns", { filters: [fieldFilter("finderId", uid), fieldFilter("status", "VERIFIED")], limit: 100 })
  ]);
  const seen = new Set();
  return [...asOwner, ...asFinder].filter(document => {
    const id = uidFromDocument(document);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

register("GET", "/api/me/returned-items", "member", async ({ member, db }) => {
  try {
    const records = await verifiedReturnsFor(db, member.uid);
    const items = [];
    for (const document of records) {
      const postId = uidFromDocument(document);
      const record = document.fields;
      const post = record.itemSnapshot ? null : await readDocument(db, `lost_found_posts/${postId}`);
      const counterpartId = record.ownerId === member.uid ? record.finderId : record.ownerId;
      items.push(buildMemberReturnedItem({
        postId, record, post, viewerUid: member.uid,
        counterpartName: await displayNameFor(db, counterpartId), toMillis
      }));
    }
    items.sort((left, right) => right.returnedAt - left.returnedAt);
    return json({ ok: true, items });
  } catch (error) {
    cleanError(error, "Member returned-item history");
    return apiError("Could not load your returned items.");
  }
});

register("GET", "/api/me/returned-items/:id/photos/:index", "member", async ({ params, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Photo not found.", 404);
    const record = await readDocument(db, `returns/${params.id}`);
    // Only the owner or the finder of a VERIFIED return may see its photos.
    if (!record || record.status !== "VERIFIED" || ![record.ownerId, record.finderId].includes(member.uid)) {
      return apiError("Photo not found.", 404);
    }
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post) return apiError("Photo not found.", 404);
    return await postPhotoResponse(db, post, params.id, params.index, "private, no-store");
  } catch (error) {
    cleanError(error, "Returned item photo");
    return apiError("Could not load this photo.");
  }
});

register("GET", "/api/admin/returned-items", "admin", async ({ db }) => {
  try {
    const [documents, awaitingDocs, disputedDocs] = await Promise.all([
      db.queryCollection("returns", { filters: [fieldFilter("status", "VERIFIED")], limit: 300 }),
      db.queryCollection("returns", { filters: [fieldFilter("status", "AWAITING_ADMIN")], limit: 150 }).catch(() => []),
      db.queryCollection("returns", { filters: [fieldFilter("status", "DISPUTED")], limit: 100 }).catch(() => [])
    ]);
    const items = [];
    for (const document of documents) {
      const postId = uidFromDocument(document);
      const record = document.fields;
      const [post, owner, finder] = await Promise.all([
        readDocument(db, `lost_found_posts/${postId}`),
        readDocument(db, `users/${record.ownerId}`),
        readDocument(db, `users/${record.finderId}`)
      ]);
      const snapshot = record.itemSnapshot || (post ? itemSnapshotFrom(post) : {});
      items.push({
        id: postId, badge: "Returned", postStatus: post?.status || "MISSING",
        title: snapshot.title || "", description: snapshot.description || "", category: snapshot.category || "",
        postType: snapshot.postType || "", cityName: snapshot.cityName || "", province: snapshot.province || "",
        eventDate: snapshot.eventDate || "", photoCount: Number(snapshot.photoCount || 0),
        ownerId: record.ownerId, ownerName: owner?.fullName || "", ownerEmail: owner?.email || "",
        finderId: record.finderId, finderName: finder?.fullName || "", finderEmail: finder?.email || "",
        chatId: record.chatId || "", verifiedBy: record.verifiedBy || "",
        returnedAt: toMillis(record.verifiedAt), snapshotPreserved: Boolean(record.itemSnapshot),
        stillPublic: post ? isPublicPost(post) : false
      });
    }
    items.sort((left, right) => right.returnedAt - left.returnedAt);

    const pending = [];
    const seenPending = new Set();
    for (const document of [...awaitingDocs, ...disputedDocs]) {
      const postId = uidFromDocument(document);
      if (!postId || seenPending.has(postId)) continue;
      seenPending.add(postId);
      const record = document.fields;
      const [post, owner, finder] = await Promise.all([
        readDocument(db, `lost_found_posts/${postId}`),
        readDocument(db, `users/${record.ownerId}`),
        readDocument(db, `users/${record.finderId}`)
      ]);
      const snapshot = record.itemSnapshot || (post ? itemSnapshotFrom(post) : {});
      pending.push({
        id: postId,
        status: record.status || "AWAITING_ADMIN",
        postStatus: post?.status || "MISSING",
        title: snapshot.title || "",
        description: snapshot.description || "",
        category: snapshot.category || "",
        postType: snapshot.postType || "",
        cityName: snapshot.cityName || "",
        photoCount: Number(snapshot.photoCount || 0),
        ownerId: record.ownerId || "",
        ownerName: owner?.fullName || "",
        ownerEmail: owner?.email || "",
        finderId: record.finderId || "",
        finderName: finder?.fullName || "",
        finderEmail: finder?.email || "",
        ownerConfirmed: Boolean(record.confirmations?.[record.ownerId]),
        finderConfirmed: Boolean(record.confirmations?.[record.finderId]),
        chatId: record.chatId || "",
        dispute: record.dispute || "",
        updatedAt: toMillis(record.updatedAt)
      });
    }
    pending.sort((left, right) => right.updatedAt - left.updatedAt);

    return json({ ok: true, items, pending });
  } catch (error) {
    cleanError(error, "Admin returned-item records");
    return apiError("Could not load returned items.");
  }
});

register("GET", "/api/admin/returned-items/:id/photos/:index", "admin", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Photo not found.", 404);
    const record = await readDocument(db, `returns/${params.id}`);
    const post = record ? await readDocument(db, `lost_found_posts/${params.id}`) : null;
    if (!record || record.status !== "VERIFIED" || !post) return apiError("Photo not found.", 404);
    return await postPhotoResponse(db, post, params.id, params.index, "private, no-store");
  } catch (error) {
    cleanError(error, "Admin returned item photo");
    return apiError("Could not load this photo.");
  }
});

register("GET", "/api/admin/posts/:id/photos/:index", "admin", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Photo not found.", 404);
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post) return apiError("Photo not found.", 404);
    return await postPhotoResponse(db, post, params.id, params.index, "private, no-store");
  } catch (error) {
    cleanError(error, "Admin post photo");
    return apiError("Could not load this photo.");
  }
});

// One-time/idempotent migration for returns verified BEFORE this feature existed: their posts are
// still APPROVED (public). This closes them out exactly like a new verification does.
register("POST", "/api/admin/returns/reconcile", "admin", async ({ admin, db }) => {
  try {
    const documents = await db.queryCollection("returns", { filters: [fieldFilter("status", "VERIFIED")], limit: 500 });
    const summary = { checked: documents.length, closed: 0, alreadyReturned: 0, missingPost: 0 };
    for (const document of documents) {
      const postId = uidFromDocument(document);
      const outcome = await db.runTransaction(async tx => {
        const [postSnapshot, returnSnapshot] = await Promise.all([
          tx.getDocument(`lost_found_posts/${postId}`), tx.getDocument(`returns/${postId}`)
        ]);
        if (!postSnapshot) return "missing";
        const post = postSnapshot.fields;
        const record = returnSnapshot.fields;
        const now = FirestoreTimestamp.now();
        if (!record.itemSnapshot) tx.update(`returns/${postId}`, { itemSnapshot: itemSnapshotFrom(post) });
        if (!canMarkReturned(post)) return "already";
        tx.update(`lost_found_posts/${postId}`, {
          status: "RETURNED", statusBeforeReturn: post.status,
          returnedAt: record.verifiedAt || now, returnVerifiedBy: record.verifiedBy || admin.uid, updatedAt: now
        });
        return "closed";
      });
      if (outcome === "closed") summary.closed++;
      else if (outcome === "already") summary.alreadyReturned++;
      else summary.missingPost++;
    }
    await writeLog(db, admin, "RETURNS_RECONCILED", "return", "all", JSON.stringify(summary));
    return json({ ok: true, ...summary });
  } catch (error) {
    cleanError(error, "Returned item reconcile");
    return apiError("Could not reconcile returned items.");
  }
});

// ---------------------------------------------------------------------------
// Member workspace: conversations, read/delivered state, blocking
// ---------------------------------------------------------------------------
async function buildChatSummaries(db, uid, limit = 30) {
  const chats = await db.queryCollection("chats", {
    filters: [fieldFilter("participantIds", uid, "ARRAY_CONTAINS")], limit
  });
  const summaries = [];
  for (const document of chats) {
    const chat = document.fields;
    const chatId = uidFromDocument(document);
    const otherUid = (chat.participantIds || []).find(id => id !== uid) || "";
    const [card, blockedByMe] = await Promise.all([
      readDocument(db, `profile_cards/${otherUid}`),
      db.getDocument(`user_blocks/${uid}__${otherUid}`)
    ]);
    let partnerCity = card?.cityName || "";
    let partnerPhotoPath = card?.photoPath || "";
    if ((!partnerCity || !partnerPhotoPath) && otherUid) {
      const otherProfile = await readDocument(db, `users/${otherUid}`).catch(() => null);
      if (otherProfile) {
        if (!partnerCity) partnerCity = otherProfile.detectedLocation?.city || otherProfile.cityName || "";
        if (!partnerPhotoPath) partnerPhotoPath = otherProfile.profilePhotoPath || "";
      }
      if (!partnerPhotoPath) {
        const photoDoc = await readDocument(db, `${PROFILE_PHOTO_COLLECTION}/${otherUid}`).catch(() => null);
        if (photoDoc?.dataBase64) partnerPhotoPath = `profile-photos/${otherUid}/avatar.jpg`;
      }
      if (partnerCity || partnerPhotoPath) {
        await db.setDocument(`profile_cards/${otherUid}`, {
          uid: otherUid,
          displayName: card?.displayName || otherProfile?.fullName || "Wapas Mila member",
          ...(partnerCity ? { cityName: partnerCity } : {}),
          ...(partnerPhotoPath ? { photoPath: partnerPhotoPath } : {}),
          updatedAt: FirestoreFieldValue.serverTimestamp()
        }, { merge: true }).catch(() => {});
      }
    }
    summaries.push({
      chatId, postId: chat.postId || "", postTitle: chat.postTitle || "Lost & Found conversation",
      status: chat.status || "OPEN", otherUid,
      displayName: card?.displayName || "Wapas Mila member", photoPath: partnerPhotoPath,
      cityName: partnerCity,
      unread: unreadCount(chat, uid), blockedByMe: Boolean(blockedByMe),
      lastMessagePreview: chat.lastMessagePreview || "Conversation started",
      lastMessageAt: toMillis(chat.lastMessageAt) || toMillis(chat.updatedAt) || toMillis(chat.createdAt)
    });
  }
  return summaries.sort((left, right) => right.lastMessageAt - left.lastMessageAt);
}

async function recordChatReceipts(db, chatId, uid, { read }) {
  await db.runTransaction(async tx => {
    const snapshot = await tx.getDocument(`chats/${chatId}`);
    if (!snapshot || !snapshot.fields.participantIds?.includes(uid)) return;
    const chat = snapshot.fields;
    const now = FirestoreTimestamp.now();
    const update = { lastDeliveredAt: { ...(chat.lastDeliveredAt || {}), [uid]: now } };
    if (read) {
      update.lastReadAt = { ...(chat.lastReadAt || {}), [uid]: now };
      update.unread = { ...(chat.unread || {}), [uid]: 0 };
    }
    tx.update(`chats/${chatId}`, update);
  });
}

register("GET", "/api/me/chats", "member", async ({ member, db }) => {
  try {
    const conversations = await buildChatSummaries(db, member.uid);
    // Listing the conversations means this member's app has received any waiting messages.
    for (const conversation of conversations.filter(item => item.unread > 0)) {
      try {
        await recordChatReceipts(db, conversation.chatId, member.uid, { read: false });
      } catch (error) {
        cleanError(error, "Delivery receipt");
      }
    }
    return json({ ok: true, conversations });
  } catch (error) {
    cleanError(error, "Member conversation list");
    return apiError("Could not load your conversations.");
  }
});

register("POST", "/api/chats/:chatId/read", "member", async ({ params, member, db }) => {
  try {
    const chat = await readDocument(db, `chats/${params.chatId}`);
    if (!chat || !chat.participantIds?.includes(member.uid)) {
      return apiError("You are not a participant in this chat.", 403);
    }
    await recordChatReceipts(db, params.chatId, member.uid, { read: true });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Chat read receipt");
    return apiError("Could not update this conversation.");
  }
});

register("POST", "/api/chats/:chatId/block", "member", async ({ params, body, member, db }) => {
  try {
    const chat = await readDocument(db, `chats/${params.chatId}`);
    if (!chat || !chat.participantIds?.includes(member.uid)) {
      return apiError("You are not a participant in this chat.", 403);
    }
    const otherUid = chat.participantIds.find(id => id !== member.uid);
    if (!otherUid) return apiError("Nobody to block in this conversation.", 400);
    const path = `user_blocks/${member.uid}__${otherUid}`;
    if (body.blocked === false) {
      await db.deleteDocument(path);
      return json({ ok: true, blocked: false });
    }
    await db.setDocument(path, {
      blockerId: member.uid, blockedId: otherUid, chatId: params.chatId, createdAt: FirestoreTimestamp.now()
    });
    return json({ ok: true, blocked: true });
  } catch (error) {
    cleanError(error, "Chat block");
    return apiError("Could not update the block setting.");
  }
});

// ---------------------------------------------------------------------------
// Member workspace: dashboard + rewards (all numbers come from stored records)
// ---------------------------------------------------------------------------
register("GET", "/api/me/dashboard", "member", async ({ member, db }) => {
  try {
    const uid = member.uid;
    const now = FirestoreTimestamp.now();
    const galleryPromise = db.queryCollection("lost_found_posts", {
      filters: [fieldFilter("status", "APPROVED"), fieldFilter("expiryDate", now, "GREATER_THAN")],
      orderBy: [{ field: "expiryDate", direction: "desc" }, { field: "createdAt", direction: "desc" }],
      limit: 12
    }).catch(async error => {
      cleanError(error, "Member dashboard gallery primary");
      return db.queryCollection("lost_found_posts", {
        filters: [fieldFilter("status", "APPROVED")],
        limit: 24
      });
    });
    const [postsRes, notifRes, returnsRes, chatsRes, galleryRes] = await Promise.allSettled([
      db.queryCollection("lost_found_posts", { filters: [fieldFilter("ownerId", uid)], limit: 100 }),
      db.queryCollection("notifications", {
        filters: [fieldFilter("uid", uid)], orderBy: [{ field: "createdAt", direction: "desc" }], limit: 10
      }),
      verifiedReturnsFor(db, uid),
      buildChatSummaries(db, uid),
      galleryPromise
    ]);
    if (postsRes.status === "rejected") cleanError(postsRes.reason, "Member dashboard ownPosts");
    if (notifRes.status === "rejected") cleanError(notifRes.reason, "Member dashboard notifications");
    if (returnsRes.status === "rejected") cleanError(returnsRes.reason, "Member dashboard returns");
    if (chatsRes.status === "rejected") cleanError(chatsRes.reason, "Member dashboard chats");
    if (galleryRes.status === "rejected") cleanError(galleryRes.reason, "Member dashboard gallery fallback");
    const posts = postsRes.status === "fulfilled" && Array.isArray(postsRes.value) ? postsRes.value : [];
    const notifications = notifRes.status === "fulfilled" && Array.isArray(notifRes.value) ? notifRes.value : [];
    const returns = returnsRes.status === "fulfilled" && Array.isArray(returnsRes.value) ? returnsRes.value : [];
    const conversations = chatsRes.status === "fulfilled" && Array.isArray(chatsRes.value) ? chatsRes.value : [];
    const gallery = galleryRes.status === "fulfilled" && Array.isArray(galleryRes.value) ? galleryRes.value : [];
    const ownPosts = posts.map(document => ({ id: uidFromDocument(document), ...document.fields }));
    const activePosts = ownPosts.filter(post => post.status === "PENDING" || isPublicPost(post)).length;
    const totalLostPosts = ownPosts.filter(post => (post.postType === "LOST" || post.postType === "STOLEN") && post.status !== "REMOVED").length;
    const totalFoundPosts = ownPosts.filter(post => post.postType === "FOUND" && post.status !== "REMOVED").length;
    const pendingPosts = ownPosts.filter(post => post.status === "PENDING").length;
    const profile = member.profile || {};
    const activity = [
      ...notifications.map(document => ({
        type: "NOTIFICATION", title: document.fields.title || "Update", detail: document.fields.message || "",
        at: toMillis(document.fields.createdAt)
      })),
      ...ownPosts.map(post => ({
        type: "POST", title: `${post.postType === "FOUND" ? "Found" : post.postType === "STOLEN" ? "Stolen" : "Lost"} report: ${post.title || "Untitled"}`,
        detail: `Status ${post.status}`, at: toMillis(post.updatedAt) || toMillis(post.createdAt),
        href: post.status === "APPROVED" ? `post.html?id=${encodeURIComponent(post.id)}` : ""
      })),
      ...returns.map(document => ({
        type: "RETURN", title: `Return verified: ${document.fields.itemSnapshot?.title || "item"}`,
        detail: "Recorded in your return history", at: toMillis(document.fields.verifiedAt)
      }))
    ].sort((left, right) => right.at - left.at).slice(0, 10);
    return json({
      ok: true,
      profile: {
        fullName: profile.fullName || "", cityName: profile.cityName || "", district: profile.district || "", province: profile.province || "",
        country: profile.country || "Pakistan", cityId: profile.cityId || "",
        mobile: profile.mobile || "", provider: profile.provider || "",
        publicAlias: profile.publicAlias || "",
        warningCount: Number(profile.warningCount || 0),
        detectedLocation: profile.detectedLocation || null,
        status: profile.status, email: member.email, photoPath: profile.profilePhotoPath || "",
        memberSince: toMillis(profile.createdAt), approvedAt: toMillis(profile.statusUpdatedAt)
      },
      stats: {
        activePosts,
        totalLostPosts,
        totalFoundPosts,
        pendingRequests: pendingPosts,
        unreadMessages: conversations.reduce((sum, conversation) => sum + conversation.unread, 0),
        returnedItems: returns.length,
        stars: Number(profile.monthlyStars || 0),
        rewardsEarned: Number(profile.monthlyStars || 0),
        verifiedReturns: Number(profile.verifiedReturns || 0)
      },
      activity,
      conversations: conversations.slice(0, 4),
      gallery: gallery
        .filter(document => isPublicPost(document.fields))
        .map(document => publicPost(uidFromDocument(document), document.fields))
        .sort((left, right) => toMillis(right.publishedAt) - toMillis(left.publishedAt))
        .map(post => ({
          id: post.id, postType: post.postType, title: post.title, cityName: post.cityName,
          category: post.category, photoCount: post.photoCount, publishedAt: post.publishedAt,
          photoUrl: post.photoCount > 0 ? `/api/public/posts/${encodeURIComponent(post.id)}/photos/0` : ""
        }))
    });
  } catch (error) {
    cleanError(error, "Member dashboard");
    return apiError("Could not load your dashboard.");
  }
});

register("GET", "/api/me/rewards", "member", async ({ member, db }) => {
  try {
    const [prizes, history] = await Promise.all([
      db.queryCollection("approved_rewards", { filters: [fieldFilter("uid", member.uid)], limit: 100 }),
      db.queryCollection("reward_history", { filters: [fieldFilter("uid", member.uid)], limit: 200 })
    ]);
    const summary = heroSummary({
      monthlyStars: member.profile.monthlyStars,
      verifiedReturns: member.profile.verifiedReturns,
      approvedPrizeCount: prizes.length
    });
    return json({
      ok: true,
      ...summary,
      reputationScore: Number(member.profile.reputationScore ?? 100),
      prizes: prizes.map(document => ({
        id: uidFromDocument(document), month: document.fields.month || "",
        stars: Number(document.fields.stars || 0), approvedAt: toMillis(document.fields.approvedAt)
      })).sort((left, right) => right.approvedAt - left.approvedAt),
      history: history.map(document => ({
        id: uidFromDocument(document), stars: Number(document.fields.stars || 0), month: document.fields.month || "",
        postId: document.fields.postId || "", at: toMillis(document.fields.createdAt)
      })).sort((left, right) => right.at - left.at)
    });
  } catch (error) {
    cleanError(error, "Member rewards");
    return apiError("Could not load your rewards.");
  }
});

// =====================================================================================
// Public homepage showcase (real DB summaries, zero PII) + Member/Account/Admin parity
// =====================================================================================
register("GET", "/api/home/showcase", "public", async ({ db }) => {
  try {
    const now = FirestoreTimestamp.now();
    const [posts, returns, allCityDocs, settingsDoc] = await Promise.all([
      db.queryCollection("lost_found_posts", {
        filters: [fieldFilter("status", "APPROVED"), fieldFilter("expiryDate", now, "GREATER_THAN")],
        orderBy: [{ field: "expiryDate", direction: "desc" }, { field: "createdAt", direction: "desc" }],
        limit: 24
      }),
      db.queryCollection("returns", { filters: [fieldFilter("status", "VERIFIED")], limit: 12 }),
      db.queryCollection("cities", { limit: 500 }).catch(() => []),
      db.getDocument("website_settings/public").catch(() => null)
    ]);
    const publicSettings = settingsDoc?.fields || { allPakistanEnabled: true, countries: { [COUNTRY]: true } };
    const mergedCities = mergeAllPakistanCities(
      (allCityDocs || []).map(doc => ({
        id: uidFromDocument(doc),
        name: doc.fields.name || "",
        province: doc.fields.province || "",
        country: doc.fields.country || COUNTRY,
        kind: doc.fields.kind || "City",
        enabled: Boolean(doc.fields.enabled)
      })),
      publicSettings
    ).filter(c => c.enabled);
    const recentItems = posts
      .filter(document => isPublicPost(document.fields))
      .slice(0, 8)
      .map(document => {
        const d = document.fields;
        return {
          id: uidFromDocument(document),
          postType: d.postType || "LOST",
          title: d.title || "Item",
          category: d.category || "Other",
          cityName: d.cityName || "",
          district: d.district || "",
          province: d.province || "",
          approximateLocation: d.approximateLocation || "",
          eventDate: d.eventDate || "",
          publishedAt: toMillis(d.publishedAt) || toMillis(d.createdAt)
        };
      });
    const returnStories = returns
      .filter(document => document.fields?.status === "VERIFIED")
      .map(document => {
        const r = document.fields;
        const snap = r.itemSnapshot || {};
        return {
          id: uidFromDocument(document),
          status: "VERIFIED",
          verified: true,
          title: snap.title || "Returned item",
          postType: snap.postType || "FOUND",
          category: snap.category || "Item",
          cityName: snap.cityName || "",
          returnedAt: toMillis(r.verifiedAt)
        };
      })
      .sort((a, b) => b.returnedAt - a.returnedAt)
      .slice(0, 6);
    return json({
      ok: true,
      recentItems,
      returnStories,
      allPakistanEnabled: isAllPakistanEnabled(publicSettings),
      cities: mergedCities.map(({ id, name, province, country, kind }) => ({ id, name, province, country, kind })),
      stats: {
        activePosts: recentItems.length,
        verifiedReturns: returns.length,
        enabledCities: mergedCities.length
      }
    });
  } catch (error) {
    cleanError(error, "Public home showcase");
    return json({ ok: true, recentItems: [], returnStories: [], cities: [], stats: { activePosts: 0, verifiedReturns: 0, enabledCities: 0 } });
  }
});

register("GET", "/api/public/signup-bootstrap", "public", async ({ db }) => {
  try {
    const [citiesSnap, settingsDoc] = await Promise.all([
      db.queryCollection("cities", { limit: 500 }).catch(() => []),
      db.getDocument("website_settings/public").catch(() => null)
    ]);
    const rawCities = (citiesSnap || []).map(doc => ({
      id: uidFromDocument(doc),
      name: doc.fields.name || "",
      province: doc.fields.province || "",
      country: doc.fields.country || COUNTRY,
      kind: doc.fields.kind || "City",
      enabled: Boolean(doc.fields.enabled)
    }));
    const rawSettings = settingsDoc?.fields || { registrationOpen: true, countries: { [COUNTRY]: true } };
    const allPakistanEnabled = isAllPakistanEnabled(rawSettings);
    const settings = { ...rawSettings, allPakistanEnabled };
    const cities = mergeAllPakistanCities(rawCities, settings);
    return json({ ok: true, allPakistanEnabled, provinces: PROVINCES, districts: DISTRICT_DATA, cities, settings });
  } catch (error) {
    cleanError(error, "Public signup bootstrap");
    const settings = { registrationOpen: true, allPakistanEnabled: true, countries: { [COUNTRY]: true } };
    return json({ ok: true, allPakistanEnabled: true, provinces: PROVINCES, districts: DISTRICT_DATA, cities: mergeAllPakistanCities([], settings), settings });
  }
});

register("POST", "/api/public/check-registration", "public", async ({ request, body, db }) => {
  try {
    let callerUid = "";
    const tok = getBearer(request);
    if (tok) {
      try { callerUid = (await db.verifyIdToken(tok))?.uid || ""; } catch { /* treat as anonymous */ }
    }
    const rawEmail = String(body.email || "").trim().toLowerCase();
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail);
    const digits = String(body.mobile || "").replace(/[\s\-()]/g, "");
    const m = digits.match(/^(?:\+92|92|0)?(3\d{9})$/);
    const mobile = m ? "92" + m[1] : null;

    let emailAvailable = true;
    let mobileAvailable = true;

    const checks = [];
    if (emailValid) {
      checks.push(Promise.all([
        db.queryCollection("users", { filters: [fieldFilter("email", rawEmail)], limit: 5 }).catch(() => []),
        typeof db.getUserByEmail === "function" ? db.getUserByEmail(rawEmail).catch(() => null) : Promise.resolve(null)
      ]).then(([usersByEmail, authUser]) => {
        const profileExistsForOther = usersByEmail.some(doc => uidFromDocument(doc) !== callerUid);
        const authExistsForOther = Boolean(authUser && authUser.uid !== callerUid);
        if (profileExistsForOther || authExistsForOther) emailAvailable = false;
      }));
    }
    if (mobile) {
      checks.push(Promise.all([
        db.getDocument(`phones/${mobile}`).catch(() => null),
        db.queryCollection("users", { filters: [fieldFilter("mobile", mobile)], limit: 5 }).catch(() => [])
      ]).then(([phoneDoc, usersByMobile]) => {
        const phoneTaken = Boolean(phoneDoc && phoneDoc.fields?.uid !== callerUid);
        const userHasMobile = usersByMobile.some(doc => uidFromDocument(doc) !== callerUid);
        if (phoneTaken || userHasMobile) mobileAvailable = false;
      }));
    }
    if (checks.length) await Promise.all(checks);

    return json({ ok: true, emailAvailable, mobileAvailable, serverChecked: true });
  } catch (error) {
    cleanError(error, "Public registration availability check");
    return json({ ok: true, emailAvailable: true, mobileAvailable: true, serverChecked: false });
  }
});

register("POST", "/api/account/review-requests/:id/followup", "account", async ({ params, account, body, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Review request not found.", 404);
    const message = text(body.message, 5, REVIEW_LIMITS.maxMessageLength);
    if (!message) return apiError(`Write a clear message between 5 and ${REVIEW_LIMITS.maxMessageLength} characters.`, 400);
    if (suspiciousContent(message) || contentViolation(message)) {
      return apiError("Please keep your follow-up polite without links or contact details.", 400);
    }
    const path = `${REVIEW_COLLECTION}/${params.id}`;
    const outcome = await db.runTransaction(async tx => {
      const snap = await tx.getDocument(path);
      if (!snap || snap.fields.uid !== account.uid) return { statusCode: 404 };
      const reqDoc = snap.fields;
      if (!REVIEW_OPEN_STATUSES.includes(reqDoc.status)) {
        return { statusCode: 409, error: "This review request has already been resolved." };
      }
      const replies = Array.isArray(reqDoc.replies) ? reqDoc.replies : [];
      const memberFollowups = replies.filter(r => r?.from === "MEMBER").length;
      if (memberFollowups >= 3) {
        return { statusCode: 429, error: "You have already added the maximum follow-ups for this request." };
      }
      const now = FirestoreTimestamp.now();
      tx.update(path, {
        updatedAt: now,
        replies: [...replies, { from: "MEMBER", message, status: reqDoc.status, at: now }]
      });
      return { statusCode: 200 };
    });
    if (outcome.statusCode !== 200) return apiError(outcome.error || "Review request not found.", outcome.statusCode);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Review request followup");
    return apiError("Could not send follow-up message.");
  }
});

register("POST", "/api/account/profile", "account", async ({ account, body, db }) => {
  try {
    const fullName = text(body.fullName, 3, 80);
    const publicAlias = text(body.publicAlias, 0, 50);
    if (!fullName) return apiError("Full name must be 3-80 characters.", 400);
    if (publicAlias === null) return apiError("Display alias must be 50 characters or fewer.", 400);
    const updates = { fullName, updatedAt: FirestoreFieldValue.serverTimestamp() };
    if (body.publicAlias !== undefined) updates.publicAlias = publicAlias;
    const expectedPhotoPath = `profile-photos/${account.uid}/avatar.jpg`;
    const photoPath = body.photoPath === expectedPhotoPath ? expectedPhotoPath : undefined;
    if (photoPath) updates.profilePhotoPath = photoPath;
    let updatedCityName = "";
    const rawCityName = text(body.cityName, 0, 80);
    const rawDistrict = text(body.district, 0, 80);
    const rawProvince = text(body.province, 0, 80);
    const rawCountry = text(body.country, 0, 60) || COUNTRY;
    if (rawDistrict === null) return apiError("District must be 80 characters or fewer.", 400);
    if (rawCityName || rawProvince || body.cityId) {
      const publicSettings = await readDocument(db, "website_settings/public").catch(() => null);
      const allPakistan = isAllPakistanEnabled(publicSettings);
      const targetId = body.cityId && POST_ID.test(body.cityId)
        ? body.cityId
        : (rawCityName && rawProvince ? cityId(rawCountry, rawProvince, rawCityName) : "");
      const cityDoc = targetId ? await readDocument(db, `cities/${targetId}`).catch(() => null) : null;
      if (cityDoc && cityDoc.enabled === false) {
        return apiError("Selected city is currently disabled by Admin.", 400);
      }
      if (cityDoc && cityDoc.enabled === true && !rawCityName) {
        updates.cityId = targetId;
        updates.cityName = cityDoc.name;
        updates.province = cityDoc.province;
        updates.country = cityDoc.country || COUNTRY;
        if (body.district !== undefined) updates.district = rawDistrict;
        updatedCityName = cityDoc.name || "";
      } else {
        const cleanCity = text(rawCityName || cityDoc?.name || "", 2, 80);
        const cleanProv = text(rawProvince || cityDoc?.province || "", 2, 80);
        if (!cleanCity || !cleanProv) {
          return apiError("Enter both your city and province (2-80 characters).", 400);
        }
        const locCheck = [cleanCity, rawDistrict, cleanProv].join(" ");
        if (contentViolation(locCheck) || suspiciousContent(locCheck)) {
          return apiError("Enter a valid city, district and province without links or contact details.", 400);
        }
        const finalId = cityId(rawCountry, cleanProv, cleanCity);
        const finalDoc = finalId === targetId ? cityDoc : await readDocument(db, `cities/${finalId}`).catch(() => null);
        if (finalDoc && finalDoc.enabled === false) {
          return apiError("Selected city is currently disabled by Admin.", 400);
        }
        if ((!finalDoc || finalDoc.enabled !== true) && !(allPakistan && rawCountry === COUNTRY)) {
          return apiError("Selected city is not currently available.", 400);
        }
        updates.cityId = finalId;
        updates.cityName = cleanCity;
        updates.province = cleanProv;
        updates.country = rawCountry;
        if (body.district !== undefined) updates.district = rawDistrict;
        updatedCityName = cleanCity;
      }
    } else if (body.district !== undefined) {
      if (rawDistrict && (contentViolation(rawDistrict) || suspiciousContent(rawDistrict))) {
        return apiError("Enter a valid district without links or contact details.", 400);
      }
      updates.district = rawDistrict;
    }
    await db.updateDocument(`users/${account.uid}`, updates);
    const cardCity = updatedCityName || account.profile?.detectedLocation?.city || account.profile?.cityName || "";
    await db.setDocument(`profile_cards/${account.uid}`, {
      uid: account.uid,
      displayName: fullName,
      ...(cardCity ? { cityName: cardCity } : {}),
      ...(photoPath ? { photoPath } : {}),
      updatedAt: FirestoreFieldValue.serverTimestamp()
    }, { merge: true });
    return json({
      ok: true,
      fullName,
      ...(updates.cityId ? { cityId: updates.cityId, cityName: updates.cityName, province: updates.province, country: updates.country } : {}),
      ...(updates.district !== undefined ? { district: updates.district } : {}),
      ...(photoPath ? { photoPath } : {})
    });
  } catch (error) {
    cleanError(error, "Profile update");
    return apiError("Could not update your profile.");
  }
});

register("POST", "/api/account/register", "auth", async ({ request, authUser, body, db, env }) => {
  try {
    const uid = authUser.uid;
    const email = String(authUser.email || "").trim().toLowerCase();
    const isQuickCommerce = body?.signupMode === "quick_commerce";
    const signupPortal = ["shop", "bazaar", "earn"].includes(String(body?.signupPortal || "").toLowerCase())
      ? String(body.signupPortal).toLowerCase()
      : "bazaar";
    const fullName = text(body?.fullName, isQuickCommerce ? 2 : 3, 80);
    const digits = String(body?.mobile || "").replace(/[\s\-()]/g, "");
    const m = digits.match(/^(?:\+92|92|0)?(3\d{9})$/);
    const mobile = m ? "92" + m[1] : null;
    const rawCityId = text(body?.cityId, 0, 120) || "";
    const rawCityName = text(body?.cityName, 0, 80) || "";
    const rawDistrict = text(body?.district, 0, 80);
    const rawProvince = text(body?.province, 0, 80) || "";
    const rawCountry = text(body?.country, 0, 60) || COUNTRY;
    const provider = body?.provider === "google" ? "google" : "password";
    const expectedPhotoPath = `profile-photos/${uid}/avatar.jpg`;
    const photoPath = body?.photoPath === expectedPhotoPath ? expectedPhotoPath : "";

    if (!fullName) return apiError(isQuickCommerce ? "Full name must be 2-80 characters." : "Full name must be 3-80 characters.", 400);
    if (!email) return apiError("A valid email address is required.", 400);
    if (!mobile) return apiError("Enter a valid Pakistani mobile number, e.g. 0300 1234567.", 400);
    if (rawDistrict === null) return apiError("District must be 80 characters or fewer.", 400);
    if (!isQuickCommerce && !photoPath) return apiError("A valid profile photo is required.", 400);

    const publicSettings = await readDocument(db, "website_settings/public");
    if (publicSettings) {
      if (publicSettings.registrationOpen === false) {
        return apiError("New registrations are temporarily closed by the Admin.", 403);
      }
      if (publicSettings.countries && publicSettings.countries[rawCountry] === false) {
        return apiError(`Registration is not currently open in ${rawCountry}.`, 403);
      }
    } else {
      await db.setDocument("website_settings/public", {
        siteName: "Wapas Mila",
        registrationOpen: true,
        allPakistanEnabled: true,
        countries: { [COUNTRY]: true },
        announcement: "",
        updatedAt: FirestoreFieldValue.serverTimestamp()
      }, { merge: true }).catch(() => {});
    }

    const allPakistan = isAllPakistanEnabled(publicSettings);
    const lookupId = rawCityId && POST_ID.test(rawCityId)
      ? rawCityId
      : (rawCityName && rawProvince ? cityId(rawCountry, rawProvince, rawCityName) : "");
    const existingCityDoc = lookupId ? await readDocument(db, `cities/${lookupId}`).catch(() => null) : null;

    let finalCityId = "";
    let finalCityName = "";
    let finalProvince = "";
    let finalCountry = rawCountry;

    if (isQuickCommerce && !rawCityId && !rawCityName) {
      finalCountry = COUNTRY;
      finalProvince = "";
      finalCityName = "";
      finalCityId = "";
    } else if (existingCityDoc && existingCityDoc.enabled === false) {
      return apiError("The selected city or university is currently disabled by Admin.", 400);
    } else if (existingCityDoc && existingCityDoc.enabled === true) {
      finalCityId = lookupId;
      finalCityName = String(existingCityDoc.name || rawCityName).trim();
      finalProvince = String(existingCityDoc.province || rawProvince).trim();
      finalCountry = String(existingCityDoc.country || rawCountry).trim() || COUNTRY;
    } else if (allPakistan && rawCountry === COUNTRY) {
      const cleanCity = text(rawCityName, 2, 80);
      const cleanProv = text(rawProvince, 2, 80);
      if (!cleanCity || !cleanProv) {
        return apiError("Please enter your city and select your province.", 400);
      }
      const locCheck = [cleanCity, rawDistrict, cleanProv].join(" ");
      if (contentViolation(locCheck) || suspiciousContent(locCheck)) {
        return apiError("Please enter a valid city, district and province without links or contact details.", 400);
      }
      finalCityId = cityId(COUNTRY, cleanProv, cleanCity);
      const checkByComputed = finalCityId === lookupId ? existingCityDoc : await readDocument(db, `cities/${finalCityId}`).catch(() => null);
      if (checkByComputed && checkByComputed.enabled === false) {
        return apiError("The selected city is currently disabled by Admin.", 400);
      }
      finalCityName = cleanCity;
      finalProvince = cleanProv;
      finalCountry = COUNTRY;
    } else {
      return apiError("The selected city or university is not currently available.", 400);
    }

    if (rawDistrict && (contentViolation(rawDistrict) || suspiciousContent(rawDistrict))) {
      return apiError("Please enter a valid district without links or contact details.", 400);
    }

    const existingUser = await readDocument(db, `users/${uid}`);
    if (existingUser) {
      return json({ ok: true, alreadyExists: true, profile: existingUser });
    }
    const existingPhone = await readDocument(db, `phones/${mobile}`);
    if (existingPhone && existingPhone.uid !== uid) {
      return apiError("This mobile number is already registered to another Wapas Mila account. Please use a different number.", 409);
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
      createdAt: FirestoreFieldValue.serverTimestamp(),
      ...(autoApproveUsers ? {
        statusUpdatedAt: FirestoreFieldValue.serverTimestamp(),
        statusUpdatedBy: "AUTO_APPROVE",
        autoApproved: true,
        warningCount: 0
      } : {})
    };

    await db.setDocument(`phones/${mobile}`, { uid, createdAt: FirestoreFieldValue.serverTimestamp() });
    await db.setDocument(`users/${uid}`, userDoc);
    await db.setDocument(`profile_cards/${uid}`, {
      uid,
      displayName: fullName,
      ...(autoApproveUsers && userDoc.cityName ? { cityName: userDoc.cityName } : {}),
      ...(photoPath ? { photoPath } : {}),
      createdAt: FirestoreFieldValue.serverTimestamp()
    });
    if (autoApproveUsers) {
      await Promise.allSettled([
        afterApproval(db, db.env, uid, userDoc, resolveSiteUrlWorker(env, request)),
        writeLog(db, { uid, email }, "USER_AUTO_APPROVED", "user", uid, `${fullName} <${email}>: auto-approved`)
      ]);
    }

    return json({ ok: true, profile: { ...userDoc, createdAt: Date.now() } }, 201);
  } catch (error) {
    cleanError(error, "Account registration");
    return apiError("Could not save your account details. Please try again.");
  }
});

register("POST", "/api/location/verify", "public", async ({ request, body, db }) => {
  try {
    const rawLat = body?.latitude;
    const rawLng = body?.longitude;
    const lat = rawLat !== undefined && rawLat !== null && rawLat !== "" ? Number(rawLat) : null;
    const lng = rawLng !== undefined && rawLng !== null && rawLng !== "" ? Number(rawLng) : null;
    const hasCoords = lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng)
      && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
    const accuracy = Number.isFinite(Number(body?.accuracy)) ? Math.round(Number(body.accuracy)) : null;
    const timezone = text(body?.timezone, 0, 80) || "";
    const permissionState = text(body?.permissionState, 0, 30) || "";
    const headersObj = {};
    for (const [k, v] of request.headers.entries()) headersObj[k.toLowerCase()] = v;
    const clientIp = String(headersObj["cf-connecting-ip"] || headersObj["x-forwarded-for"] || "").split(",")[0].trim();

    const vpn = evaluateVpnSignals({
      cf: request.cf || null,
      headers: headersObj,
      ip: clientIp,
      latitude: hasCoords ? lat : null,
      longitude: hasCoords ? lng : null,
      timezone
    });

    let location = null;
    if (hasCoords) {
      const fallback = findNearestPakistanCity(lat, lng);
      let city = "";
      let district = "";
      let area = "";
      let province = "";
      let country = "";
      let source = "gps_nearest";
      let hasExactAddrCity = false;
      try {
        const nomUrl = new URL("https://nominatim.openstreetmap.org/reverse");
        nomUrl.searchParams.set("format", "jsonv2");
        nomUrl.searchParams.set("lat", lat.toFixed(5));
        nomUrl.searchParams.set("lon", lng.toFixed(5));
        nomUrl.searchParams.set("zoom", "14");
        nomUrl.searchParams.set("addressdetails", "1");
        nomUrl.searchParams.set("accept-language", "en");
        const controller = new AbortController();
        const nomTimeoutMs = fallback && fallback.distanceKm <= 25 ? 900 : 1800;
        const timer = setTimeout(() => controller.abort(), nomTimeoutMs);
        try {
          const geoRes = await fetch(nomUrl.href, {
            headers: {
              "User-Agent": "WapasMila/1.0 (+https://wapas-mila.com)",
              Accept: "application/json",
              "Accept-Language": "en"
            },
            signal: controller.signal
          });
          if (geoRes.ok) {
            const geoJson = await geoRes.json();
            const addr = geoJson?.address || {};
            hasExactAddrCity = Boolean(addr.city);
            city = text(addr.city || addr.town || addr.municipality || addr.state_district || addr.county || "", 0, 80) || "";
            if (!/^[A-Za-z0-9\s.'-]+$/.test(city)) city = "";
            city = city.replace(/\s+(?:District|Tehsil)$/i, "").trim();
            district = text(addr.state_district || addr.county || "", 0, 80) || "";
            if (!/^[A-Za-z0-9\s.'-]+$/.test(district)) district = "";
            district = district.replace(/\s+(?:District|Tehsil|Division)$/i, "").trim();
            area = text(addr.suburb || addr.neighbourhood || addr.quarter || addr.road || "", 0, 100) || "";
            province = text(addr.state || addr.region || "", 0, 80) || "";
            country = text(addr.country || "", 0, 80) || "";
            if (city || country) source = "gps_geocoded";
          }
        } finally {
          clearTimeout(timer);
        }
      } catch { /* fallback to local PK matcher */ }

      if (fallback) {
        if (!city || (fallback.distanceKm <= 25 && (!hasExactAddrCity || city.toLowerCase().includes(fallback.city.toLowerCase())))) {
          city = fallback.city;
        }
        province = province || fallback.province;
        country = country || fallback.country;
      }
      location = {
        city: city || (vpn.cfCountry === "PK" ? "Pakistan" : ""),
        district,
        area,
        province,
        country: country || (vpn.cfCountry === "PK" ? "Pakistan" : ""),
        accuracy,
        detectedAt: Date.now(),
        source
      };
    }

    const token = getBearer(request);
    if (token) {
      try {
        const decoded = await db.verifyIdToken(token, { checkRevoked: false });
        if (decoded?.uid) {
          const userUpdate = { vpnDetected: vpn.vpnDetected, updatedAt: FirestoreFieldValue.serverTimestamp() };
          if (location) userUpdate.detectedLocation = location;
          await db.updateDocument(`users/${decoded.uid}`, userUpdate).catch(() => {});
          if (location?.city) {
            await db.setDocument(`profile_cards/${decoded.uid}`, {
              uid: decoded.uid,
              cityName: location.city,
              updatedAt: FirestoreFieldValue.serverTimestamp()
            }, { merge: true }).catch(() => {});
          }
        }
      } catch { /* ignore expired or missing session */ }
    }

    return json({
      ok: true,
      vpnDetected: vpn.vpnDetected,
      vpnReason: vpn.vpnReason,
      reasons: vpn.reasons,
      cfCountry: vpn.cfCountry,
      location,
      permissionRequired: permissionState === "denied" || (!hasCoords && permissionState !== "granted")
    });
  } catch (error) {
    cleanError(error, "Location verification");
    return apiError("Could not verify your live location.");
  }
});

register("PUT", "/api/posts/:id", "member", async ({ params, body, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const path = `lost_found_posts/${params.id}`;
    const existing = await readDocument(db, path);
    if (!existing || existing.ownerId !== member.uid) return apiError("Post not found.", 404);
    if (isReturnedPost(existing)) return apiError("Returned items cannot be edited.", 409);
    const title = text(body.title, 5, 100);
    const description = text(body.description, 10, 1500);
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const cityName = text(body.cityName, 2, 80);
    const district = text(body.district, 0, 80) || "";
    const province = text(body.province, 2, 80);
    const approximateLocation = text(body.approximateLocation, 3, 160);
    const brand = text(body.brand, 0, 60) || "";
    const color = text(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "");
    if (!title || !description || !category || !cityName || !province || !approximateLocation
        || !POST_TYPES.includes(body.postType)
        || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate))
        || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return apiError("Complete all required post fields with valid values.", 400);
    }
    const publicText = [title, description, brand, color, cityName, district, province, approximateLocation].join(" ");
    if (contentViolation(publicText) || suspiciousContent(publicText)) {
      return apiError("Private contact details or suspicious content are not allowed in public posts.", 400);
    }
    await db.updateDocument(path, {
      postType: body.postType, title, description, category, brand, color,
      cityName, district, province, approximateLocation, eventDate, updatedAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Member post edit");
    return apiError("Could not update your post.");
  }
});

register("DELETE", "/api/posts/:id", "member", async ({ params, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const path = `lost_found_posts/${params.id}`;
    const existing = await readDocument(db, path);
    if (!existing || existing.ownerId !== member.uid) return apiError("Post not found.", 404);
    if (isReturnedPost(existing)) return apiError("Verified returned items stay in private history.", 409);
    await db.updateDocument(path, {
      status: "REMOVED",
      removedByOwner: true,
      updatedAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Member post delete");
    return apiError("Could not remove your post.");
  }
});

register("POST", "/api/posts/:id/close", "member", async ({ params, body, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const path = `lost_found_posts/${params.id}`;
    const existing = await readDocument(db, path);
    if (!existing || existing.ownerId !== member.uid) return apiError("Post not found.", 404);
    if (isReturnedPost(existing)) return apiError("This post is already marked returned.", 409);
    await db.updateDocument(path, {
      status: "REMOVED",
      removedByOwner: true,
      closedReason: text(body?.reason, 0, 120) || "OWNER_CLOSED",
      updatedAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Member post close");
    return apiError("Could not close your post.");
  }
});

register("GET", "/api/admin/members", "admin", async ({ url, db }) => {
  try {
    const status = url.searchParams.get("status");
    const docs = await db.queryCollection("users", {
      ...(["PENDING", "APPROVED", "REJECTED", "BLOCKED"].includes(status) ? { filters: [fieldFilter("status", status)] } : {}),
      limit: 300
    });
    const members = docs.map(d => {
      const u = d.fields;
      return {
        uid: uidFromDocument(d),
        fullName: u.fullName || "",
        email: u.email || "",
        mobile: u.mobile || "",
        cityName: u.cityName || "",
        province: u.province || "",
        country: u.country || "Pakistan",
        status: u.status || "PENDING",
        role: u.role || "user",
        provider: u.provider || "",
        profilePhotoPath: u.profilePhotoPath || "",
        verifiedReturns: Number(u.verifiedReturns || 0),
        monthlyStars: Number(u.monthlyStars || 0),
        warningCount: Number(u.warningCount || 0),
        reputationScore: Number(u.reputationScore ?? 100),
        rejectionReason: u.rejectionReason || "",
        blockReason: u.blockReason || "",
        detectedLocation: u.detectedLocation || null,
        infoRequested: u.infoRequested === true,
        infoRequestedReason: u.infoRequestedReason || "",
        createdAt: toMillis(u.createdAt),
        statusUpdatedAt: toMillis(u.statusUpdatedAt)
      };
    }).sort((a, b) => b.createdAt - a.createdAt);
    return json({ ok: true, members });
  } catch (error) {
    cleanError(error, "Admin member list");
    return apiError("Could not load members.");
  }
});

register("GET", "/api/admin/members/:uid", "admin", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.uid)) return apiError("Member not found.", 404);
    const user = await readDocument(db, `users/${params.uid}`);
    if (!user) return apiError("Member not found.", 404);
    const [posts, warnings, reviews] = await Promise.all([
      db.queryCollection("lost_found_posts", { filters: [fieldFilter("ownerId", params.uid)], limit: 50 }),
      db.queryCollection("warnings", { filters: [fieldFilter("uid", params.uid)], limit: 20 }),
      db.queryCollection(REVIEW_COLLECTION, { filters: [fieldFilter("uid", params.uid)], limit: 10 })
    ]);
    return json({
      ok: true,
      member: {
        uid: params.uid,
        fullName: user.fullName || "",
        email: user.email || "",
        mobile: user.mobile || "",
        cityName: user.cityName || "",
        province: user.province || "",
        country: user.country || "",
        status: user.status || "",
        role: user.role || "user",
        provider: user.provider || "",
        profilePhotoPath: user.profilePhotoPath || "",
        verifiedReturns: Number(user.verifiedReturns || 0),
        monthlyStars: Number(user.monthlyStars || 0),
        warningCount: Number(user.warningCount || 0),
        reputationScore: Number(user.reputationScore ?? 100),
        rejectionReason: user.rejectionReason || "",
        blockReason: user.blockReason || "",
        detectedLocation: user.detectedLocation || null,
        infoRequested: user.infoRequested === true,
        infoRequestedReason: user.infoRequestedReason || "",
        createdAt: toMillis(user.createdAt),
        statusUpdatedAt: toMillis(user.statusUpdatedAt)
      },
      posts: posts.map(p => ({ id: uidFromDocument(p), title: p.fields.title, postType: p.fields.postType, status: p.fields.status, cityName: p.fields.cityName, createdAt: toMillis(p.fields.createdAt) })),
      warnings: warnings.map(w => ({ id: uidFromDocument(w), type: w.fields.type, text: w.fields.text, createdAt: toMillis(w.fields.createdAt) })),
      reviews: reviews.map(r => memberReviewView(uidFromDocument(r), r.fields))
    });
  } catch (error) {
    cleanError(error, "Admin member detail");
    return apiError("Could not load member details.");
  }
});

register("POST", "/api/admin/notifications", "admin", async ({ body, admin, db }) => {
  try {
    const title = text(body.title, 3, 100);
    const message = text(body.message, 5, 500);
    const uid = text(body.uid, 0, 128) || "";
    if (!title || !message) return apiError("Title and message are required.", 400);
    const now = FirestoreTimestamp.now();
    if (uid) {
      await db.addDocument("notifications", { uid, type: "ADMIN_NOTICE", title, message, read: false, createdAt: now });
      await writeLog(db, admin, "ADMIN_NOTIFICATION_SENT", "user", uid, title);
      return json({ ok: true, sent: 1 });
    }
    const targetStatus = ["APPROVED", "PENDING"].includes(body.targetStatus) ? body.targetStatus : "APPROVED";
    const users = await db.queryCollection("users", { filters: [fieldFilter("status", targetStatus)], limit: 200 });
    await Promise.all(users.map(u => db.addDocument("notifications", {
      uid: uidFromDocument(u), type: "ADMIN_BROADCAST", title, message, read: false, createdAt: now
    })));
    await writeLog(db, admin, "ADMIN_BROADCAST_SENT", "users", targetStatus, `${title} (${users.length})`);
    return json({ ok: true, sent: users.length });
  } catch (error) {
    cleanError(error, "Admin notification");
    return apiError("Could not send notification.");
  }
});

const CONTACT_COLLECTION = "contact_messages";
const DEFAULT_CONTACT_EMAIL = "salmanghania32@gmail.com";
const escapeHtmlText = value => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

register("POST", "/api/contact", "auth", async ({ authUser, body, db, env }) => {
  try {
    const subject = text(body.subject, 3, 120);
    const message = text(body.message, 10, 2000);
    const category = text(body.category, 2, 60) || "General Inquiry";
    if (!subject || !message) {
      return apiError("Please enter a subject (3+ chars) and message (10+ chars).", 400);
    }
    const recipientEmail = String(env.OWNER_EMAIL || "").trim() || DEFAULT_CONTACT_EMAIL;
    const now = FirestoreTimestamp.now();
    const record = {
      uid: authUser.uid,
      senderName: String(authUser.displayName || "").slice(0, 100),
      senderEmail: String(authUser.email || "").slice(0, 254),
      accountStatus: String(authUser.profile?.status || "USER").slice(0, 30),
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
    const id = await db.addDocument(CONTACT_COLLECTION, record);
    let emailSent = false;
    if (resolveEmailApiKey(env).apiKey && resolveEmailFrom(env)) {
      const outcome = await sendEmail(db, env, {
        idempotencyKey: `contact_${id}`,
        to: recipientEmail,
        replyTo: record.senderEmail || undefined,
        subject: `[Wapas Mila Contact] ${subject}`,
        text: `From: ${record.senderName} (${record.senderEmail})\nStatus: ${record.accountStatus}\nTopic: ${category}\n\n${message}`,
        html: `<p><strong>From:</strong> ${escapeHtmlText(record.senderName)} (${escapeHtmlText(record.senderEmail)})</p>` +
          `<p><strong>Account Status:</strong> ${escapeHtmlText(record.accountStatus)}<br><strong>Topic:</strong> ${escapeHtmlText(category)}</p>` +
          `<p>${escapeHtmlText(message).replace(/\n/g, "<br>")}</p>`
      });
      emailSent = outcome.ok === true;
      await db.updateDocument(`${CONTACT_COLLECTION}/${id}`, {
        emailStatus: emailSent ? "SENT" : "FAILED",
        updatedAt: FirestoreTimestamp.now()
      }).catch(() => {});
    }
    return json({ ok: true, id, emailSent, recipientEmail }, 201);
  } catch (error) {
    cleanError(error, "Contact Us submission");
    return apiError("Could not submit your message.");
  }
});

register("POST", "/api/public/contact", "public", async ({ body, db, env }) => {
  try {
    const senderName = text(body.name, 2, 100);
    const rawEmail = String(body.email || "").trim().toLowerCase();
    const senderEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail) && rawEmail.length <= 254 ? rawEmail : "";
    const subject = text(body.subject, 3, 120);
    const message = text(body.message, 10, 2000);
    const category = text(body.category, 2, 60) || "General Inquiry";
    if (!senderName || !senderEmail) {
      return apiError("Please enter your name (2+ chars) and a valid email address.", 400);
    }
    if (!subject || !message) {
      return apiError("Please enter a subject (3+ chars) and message (10+ chars).", 400);
    }
    const recipientEmail = String(env.OWNER_EMAIL || "").trim() || DEFAULT_CONTACT_EMAIL;
    const now = FirestoreTimestamp.now();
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
    const id = await db.addDocument(CONTACT_COLLECTION, record);
    let emailSent = false;
    if (resolveEmailApiKey(env).apiKey && resolveEmailFrom(env)) {
      const outcome = await sendEmail(db, env, {
        idempotencyKey: `contact_${id}`,
        to: recipientEmail,
        replyTo: senderEmail,
        subject: `[Wapas Mila Guest Contact] ${subject}`,
        text: `From: ${senderName} (${senderEmail})\nStatus: GUEST\nTopic: ${category}\n\n${message}`,
        html: `<p><strong>From:</strong> ${escapeHtmlText(senderName)} (${escapeHtmlText(senderEmail)})</p>` +
          `<p><strong>Account Status:</strong> GUEST<br><strong>Topic:</strong> ${escapeHtmlText(category)}</p>` +
          `<p>${escapeHtmlText(message).replace(/\n/g, "<br>")}</p>`
      });
      emailSent = outcome.ok === true;
      await db.updateDocument(`${CONTACT_COLLECTION}/${id}`, {
        emailStatus: emailSent ? "SENT" : "FAILED",
        updatedAt: FirestoreTimestamp.now()
      }).catch(() => {});
    }
    return json({ ok: true, id, emailSent, recipientEmail }, 201);
  } catch (error) {
    cleanError(error, "Guest Contact Us submission");
    return apiError("Could not submit your message.");
  }
});

register("GET", "/api/me/contact-messages", "auth", async ({ authUser, db }) => {
  try {
    const docs = await db.queryCollection(CONTACT_COLLECTION, {
      where: [["uid", "==", authUser.uid]],
      limit: 50
    });
    const messages = docs
      .map(d => ({
        id: uidFromDocument(d),
        category: d.fields.category || "General Inquiry",
        subject: d.fields.subject || "",
        message: d.fields.message || "",
        status: d.fields.status || "NEW",
        adminReply: d.fields.adminReply || "",
        createdAt: toMillis(d.fields.createdAt),
        repliedAt: toMillis(d.fields.repliedAt)
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 25);
    return json({ ok: true, messages });
  } catch (error) {
    cleanError(error, "Member contact messages");
    return apiError("Could not load your support messages.");
  }
});

const PROFILE_PHOTO_COLLECTION = "profile_photos";
const MAX_PROFILE_PHOTO_BYTES = 145 * 1024;

function decodeProfilePhotoBase64(base64) {
  const clean = String(base64 || "").replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) return null;
  try {
    const binary = atob(clean);
    return { clean, bytes: Uint8Array.from(binary, ch => ch.charCodeAt(0)) };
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
  if (decoded.bytes.length < 16 || decoded.bytes.length > MAX_PROFILE_PHOTO_BYTES) {
    return { error: "Compressed profile photo must be 145 KB or smaller." };
  }
  if (!validImageSignature(decoded.bytes, "image/jpeg")) {
    return { error: "Profile photo must be a valid JPEG image." };
  }
  return decoded;
}

register("POST", "/api/account/profile-photo", "auth", async ({ authUser, body, db }) => {
  try {
    const parsed = parseProfilePhotoPayload(body);
    if (parsed.error) return apiError(parsed.error, 400);
    const photoPath = `profile-photos/${authUser.uid}/avatar.jpg`;
    await db.setDocument(`${PROFILE_PHOTO_COLLECTION}/${authUser.uid}`, {
      uid: authUser.uid,
      contentType: "image/jpeg",
      dataBase64: parsed.clean,
      size: parsed.bytes.length,
      updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    try {
      const userDoc = await readDocument(db, `users/${authUser.uid}`);
      if (userDoc) {
        await db.setDocument(`users/${authUser.uid}`, { profilePhotoPath: photoPath, updatedAt: FirestoreFieldValue.serverTimestamp() }, { merge: true });
        await db.setDocument(`profile_cards/${authUser.uid}`, { photoPath, updatedAt: FirestoreFieldValue.serverTimestamp() }, { merge: true });
      }
    } catch { /* best-effort user profile sync */ }
    return json({
      ok: true,
      photoPath,
      storage: "firestore"
    });
  } catch (error) {
    cleanError(error, "Profile photo fallback upload");
    return apiError("Could not upload your profile photo.");
  }
});

register("DELETE", "/api/account/profile-photo", "auth", async ({ authUser, db }) => {
  try {
    await db.deleteDocument(`${PROFILE_PHOTO_COLLECTION}/${authUser.uid}`).catch(() => {});
    try {
      const userDoc = await readDocument(db, `users/${authUser.uid}`);
      if (userDoc) {
        await db.setDocument(`users/${authUser.uid}`, { profilePhotoPath: FirestoreFieldValue.delete(), updatedAt: FirestoreFieldValue.serverTimestamp() }, { merge: true });
        await db.setDocument(`profile_cards/${authUser.uid}`, { photoPath: FirestoreFieldValue.delete(), updatedAt: FirestoreFieldValue.serverTimestamp() }, { merge: true });
      }
    } catch { /* best-effort user profile sync */ }
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Profile photo fallback delete");
    return apiError("Could not delete your profile photo.");
  }
});

function detectProfilePhotoContentType(bytes, declaredType = "") {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16 || bytes.length > 512 * 1024) return "";
  const candidates = ["image/jpeg", "image/png", "image/webp"];
  const normalizedDeclared = String(declaredType || "").split(";")[0].trim().toLowerCase();
  if (candidates.includes(normalizedDeclared) && validImageSignature(bytes, normalizedDeclared)) {
    return normalizedDeclared;
  }
  return candidates.find(type => validImageSignature(bytes, type)) || "";
}

register("GET", "/api/profile-photos/:uid", "auth", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.uid)) return apiError("Profile photo not found.", 404);
    const photoDoc = await readDocument(db, `${PROFILE_PHOTO_COLLECTION}/${params.uid}`).catch(() => null);
    if (photoDoc?.dataBase64) {
      const decoded = decodeProfilePhotoBase64(photoDoc.dataBase64);
      if (decoded && validImageSignature(decoded.bytes, "image/jpeg")) {
        return new Response(decoded.bytes, {
          headers: {
            "Content-Type": "image/jpeg",
            "Cache-Control": "private, no-cache",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }
    }
    try {
      const stored = await db.readStorageObject(`profile-photos/${params.uid}/avatar.jpg`);
      const contentType = detectProfilePhotoContentType(stored?.bytes, stored?.contentType);
      if (contentType) {
        return new Response(stored.bytes, {
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "private, no-cache",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }
    } catch {
      // Storage object may not exist or storage bucket may be unavailable; fall through to 404.
    }
    return apiError("Profile photo not found.", 404);
  } catch (error) {
    cleanError(error, "Profile photo fallback read");
    return apiError("Could not load profile photo.");
  }
});

register("GET", "/api/admin/contact-messages", "admin", async ({ db }) => {
  try {
    const docs = await db.queryCollection(CONTACT_COLLECTION, {
      orderBy: [{ field: "createdAt", direction: "desc" }],
      limit: 100
    });
    return json({
      ok: true,
      messages: docs.map(d => ({
        id: uidFromDocument(d),
        uid: d.fields.uid || "",
        senderName: d.fields.senderName || "",
        senderEmail: d.fields.senderEmail || "",
        accountStatus: d.fields.accountStatus || "USER",
        category: d.fields.category || "General",
        subject: d.fields.subject || "",
        message: d.fields.message || "",
        recipientEmail: d.fields.recipientEmail || DEFAULT_CONTACT_EMAIL,
        status: d.fields.status || "NEW",
        emailStatus: d.fields.emailStatus || "ADMIN_DASHBOARD_ONLY",
        adminReply: d.fields.adminReply || "",
        createdAt: toMillis(d.fields.createdAt),
        repliedAt: toMillis(d.fields.repliedAt)
      }))
    });
  } catch (error) {
    cleanError(error, "Admin contact messages");
    return apiError("Could not load contact messages.");
  }
});

register("POST", "/api/admin/contact-messages/:id/reply", "admin", async ({ params, body, admin, db, env }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Invalid message id.", 400);
    const reply = text(body.reply, 3, 1000);
    const status = body.status === "RESOLVED" ? "RESOLVED" : "REPLIED";
    if (!reply) return apiError("Please write a reply message.", 400);
    const msg = await readDocument(db, `${CONTACT_COLLECTION}/${params.id}`);
    if (!msg) return apiError("Message not found.", 404);
    const now = FirestoreTimestamp.now();
    await db.updateDocument(`${CONTACT_COLLECTION}/${params.id}`, {
      adminReply: reply, status, repliedBy: admin.uid, repliedAt: now, updatedAt: now
    });
    if (msg.uid) {
      await db.addDocument("notifications", {
        uid: msg.uid, type: "CONTACT_REPLY", title: `Reply from Salman Ghani: ${msg.subject || "Support"}`,
        message: reply, read: false, createdAt: now
      });
    }
    if (msg.senderEmail && resolveEmailApiKey(env).apiKey && resolveEmailFrom(env)) {
      sendEmail(db, env, {
        idempotencyKey: `contact_reply_${params.id}_${Date.now()}`,
        to: msg.senderEmail,
        subject: `Re: ${msg.subject || "Wapas Mila Support"}`,
        text: `Salman Ghani (Wapas Mila Admin) replied to your message:\n\n${reply}`,
        html: `<p>Salman Ghani (Wapas Mila Admin) replied to your message:</p><p>${escapeHtmlText(reply).replace(/\n/g, "<br>")}</p>`
      }).catch(() => {});
    }
    await writeLog(db, admin, "CONTACT_MESSAGE_REPLIED", "contact_message", params.id, `${status}: ${msg.senderEmail || msg.uid}`);
    return json({ ok: true, status });
  } catch (error) {
    cleanError(error, "Admin contact reply");
    return apiError("Could not save reply.");
  }
});

const COMMUNITY_COLLECTION = "community_messages";

register("GET", "/api/community/messages", "auth", async ({ authUser, db }) => {
  try {
    const docs = await db.queryCollection(COMMUNITY_COLLECTION, {
      orderBy: [{ field: "createdAt", direction: "desc" }],
      limit: 200
    });
    const visible = docs
      .filter(d => String(d.fields?.status || "VISIBLE") !== "HIDDEN")
      .map(d => sanitizeCommunityPostForMember(uidFromDocument(d), d.fields, authUser.uid, toMillis))
      .sort((a, b) => b.createdAt - a.createdAt);
    const repliedCount = visible.filter(m => Boolean(m.adminReply)).length;
    return json({
      ok: true,
      categories: COMMUNITY_CATEGORIES,
      messages: visible.slice(0, 120),
      stats: { totalVisible: visible.length, repliedCount }
    });
  } catch (error) {
    cleanError(error, "Community messages load");
    return apiError("Could not load community messages.");
  }
});

register("POST", "/api/community/messages", "auth", async ({ authUser, body, db }) => {
  try {
    if (authUser.profile?.status === "BLOCKED") {
      return apiError("Blocked accounts cannot post to Community Feedback.", 403);
    }
    const message = text(body.message, 5, 1200);
    if (!message) {
      return apiError("Please write your feedback between 5 and 1200 characters.", 400);
    }
    if (contentViolation(message)) {
      return apiError("For your privacy, do not include phone numbers, email addresses, CNIC numbers, or personal contact info.", 400);
    }
    if (suspiciousContent(message)) {
      return apiError("External links, abusive language, or payment requests are not allowed in Community Feedback.", 400);
    }
    const category = normalizeCommunityCategory(body.category);
    const rawRating = Number(body.rating);
    const rating = Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5 ? rawRating : null;
    const authorDisplayName = formatCommunityAuthorName(authUser.profile, authUser.displayName);
    const authorCity = String(authUser.profile?.cityName || "Pakistan").replace(/\s+/g, " ").trim().slice(0, 60) || "Pakistan";
    const accountStatus = String(authUser.profile?.status || "PENDING").slice(0, 30);
    const now = FirestoreTimestamp.now();
    const record = {
      uid: authUser.uid,
      authorFullName: String(authUser.displayName || "").slice(0, 100),
      authorEmail: String(authUser.email || "").slice(0, 254),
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
    const id = await db.addDocument(COMMUNITY_COLLECTION, record);
    const item = sanitizeCommunityPostForMember(id, record, authUser.uid, toMillis);
    return json({ ok: true, id, item }, 201);
  } catch (error) {
    cleanError(error, "Community feedback post");
    return apiError("Could not publish your feedback.");
  }
});

register("DELETE", "/api/community/messages/:id", "auth", async ({ params, authUser, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Invalid feedback id.", 400);
    const msg = await readDocument(db, `${COMMUNITY_COLLECTION}/${params.id}`);
    if (!msg) return apiError("Feedback message not found.", 404);
    if (msg.uid !== authUser.uid) {
      return apiError("You can only delete your own community feedback.", 403);
    }
    await db.deleteDocument(`${COMMUNITY_COLLECTION}/${params.id}`);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Community feedback delete");
    return apiError("Could not delete your feedback.");
  }
});

register("GET", "/api/admin/community-messages", "admin", async ({ db }) => {
  try {
    const docs = await db.queryCollection(COMMUNITY_COLLECTION, {
      orderBy: [{ field: "createdAt", direction: "desc" }],
      limit: 200
    });
    return json({
      ok: true,
      categories: COMMUNITY_CATEGORIES,
      messages: docs.map(d => ({
        id: uidFromDocument(d),
        uid: d.fields.uid || "",
        authorFullName: d.fields.authorFullName || "",
        authorEmail: d.fields.authorEmail || "",
        authorDisplayName: d.fields.authorDisplayName || formatCommunityAuthorName(null, d.fields.authorFullName),
        authorCity: d.fields.authorCity || "Pakistan",
        accountStatus: d.fields.accountStatus || "PENDING",
        category: normalizeCommunityCategory(d.fields.category),
        rating: Number.isInteger(Number(d.fields.rating)) ? Number(d.fields.rating) : null,
        message: d.fields.message || "",
        status: d.fields.status || "VISIBLE",
        adminReply: d.fields.adminReply || "",
        createdAt: toMillis(d.fields.createdAt),
        repliedAt: toMillis(d.fields.repliedAt)
      }))
    });
  } catch (error) {
    cleanError(error, "Admin community messages");
    return apiError("Could not load community feedback.");
  }
});

register("POST", "/api/admin/community-messages/:id/reply", "admin", async ({ params, body, admin, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Invalid feedback id.", 400);
    const msg = await readDocument(db, `${COMMUNITY_COLLECTION}/${params.id}`);
    if (!msg) return apiError("Feedback message not found.", 404);
    const action = String(body.action || "REPLY").toUpperCase();
    const now = FirestoreTimestamp.now();

    if (action === "DELETE") {
      await db.deleteDocument(`${COMMUNITY_COLLECTION}/${params.id}`);
      await writeLog(db, admin, "COMMUNITY_MESSAGE_DELETED", "community_message", params.id, `${msg.authorEmail || msg.uid}`);
      return json({ ok: true, deleted: true });
    }

    if (action === "HIDE" || action === "SHOW") {
      const nextStatus = action === "HIDE" ? "HIDDEN" : (msg.adminReply ? "REPLIED" : "VISIBLE");
      await db.updateDocument(`${COMMUNITY_COLLECTION}/${params.id}`, { status: nextStatus, updatedAt: now });
      await writeLog(db, admin, `COMMUNITY_MESSAGE_${action}`, "community_message", params.id, `${nextStatus}: ${msg.authorEmail || msg.uid}`);
      return json({ ok: true, status: nextStatus });
    }

    const reply = text(body.reply, 3, 1000);
    if (!reply) return apiError("Please write a reply message (3+ characters).", 400);
    await db.updateDocument(`${COMMUNITY_COLLECTION}/${params.id}`, {
      adminReply: reply,
      status: "REPLIED",
      repliedBy: admin.uid,
      repliedAt: now,
      updatedAt: now
    });
    if (msg.uid) {
      await db.addDocument("notifications", {
        uid: msg.uid,
        type: "COMMUNITY_REPLY",
        title: "Admin replied to your Community feedback",
        message: reply,
        read: false,
        createdAt: now
      }).catch(() => {});
    }
    await writeLog(db, admin, "COMMUNITY_MESSAGE_REPLIED", "community_message", params.id, `REPLIED: ${msg.authorEmail || msg.uid}`);
    return json({ ok: true, status: "REPLIED", adminReply: reply });
  } catch (error) {
    cleanError(error, "Admin community reply");
    return apiError("Could not update community feedback.");
  }
});

register("POST", "/api/account/review-request", "account", async ({ account, body, db }) => {
  try {
    if (account.profile.status !== "PENDING") {
      return apiError("Only pending accounts can request an approval review.", 403);
    }
    const reason = text(body.reason, 10, 1000);
    if (!reason) return apiError("Please explain why your account should be reviewed.", 400);
    const existing = await db.queryCollection("pending_review_requests", {
      filters: [fieldFilter("uid", account.uid), fieldFilter("status", "OPEN")], limit: 1
    });
    if (existing.length) return apiError("You already have a review request waiting for Admin.", 409);
    const id = await db.addDocument("pending_review_requests", {
      uid: account.uid,
      name: String(account.profile.fullName || "").slice(0, 100),
      email: String(account.email || "").slice(0, 254),
      reason,
      status: "OPEN",
      createdAt: FirestoreFieldValue.serverTimestamp(),
      updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    return json({ ok: true, id, status: "OPEN" }, 201);
  } catch (error) {
    cleanError(error, "Pending account review request");
    return apiError("Could not submit your review request.");
  }
});

register("GET", "/api/account/review-request", "account", async ({ account, db }) => {
  try {
    const docs = await db.queryCollection("pending_review_requests", {
      filters: [fieldFilter("uid", account.uid)],
      orderBy: [{ field: "createdAt", direction: "desc" }],
      limit: 5
    });
    return json({ ok: true, requests: docs.map(d => ({ id: uidFromDocument(d), ...d.fields })) });
  } catch (error) {
    cleanError(error, "Pending account review lookup");
    return apiError("Could not load your review requests.");
  }
});

register("GET", "/api/admin/pending-review-requests", "admin", async ({ db }) => {
  try {
    const docs = await db.queryCollection("pending_review_requests", {
      orderBy: [{ field: "createdAt", direction: "desc" }],
      limit: 200
    });
    return json({ ok: true, requests: docs.map(d => ({ id: uidFromDocument(d), ...d.fields })) });
  } catch (error) {
    cleanError(error, "Admin pending review requests");
    return apiError("Could not load pending review requests.");
  }
});

register("POST", "/api/admin/pending-review-requests/:id/reply", "admin", async ({ params, body, admin, db }) => {
  try {
    const reply = text(body.reply, 2, 1000);
    if (!reply) return apiError("Write a reply before sending.", 400);
    const path = `pending_review_requests/${params.id}`;
    const existing = await readDocument(db, path);
    if (!existing) return apiError("Review request not found.", 404);
    if (existing.status !== "OPEN") return apiError("This request has already been answered.", 409);
    await db.updateDocument(path, {
      status: "ANSWERED", adminReply: reply, repliedBy: admin.uid,
      repliedAt: FirestoreFieldValue.serverTimestamp(), updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    await createNotificationOnce(db, {
      uid: existing.uid, type: "ACCOUNT_REVIEW_REPLY", title: "Admin replied to your approval review",
      message: reply.slice(0, 300), read: false, createdAt: FirestoreTimestamp.now()
    }, `review_${params.id}`);
    await writeLog(db, admin, "PENDING_REVIEW_REPLIED", "user", existing.uid, params.id);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin review request reply");
    return apiError("Could not send the reply.");
  }
});

register("POST", "/api/ai/assist", "public", async ({ body, db }) => {
  const query = text(body?.query, 4, 600);
  const requestedType = POST_TYPES.includes(body?.postType) ? body.postType : "";
  if (!query) {
    return apiError("Describe the lost, found, or stolen item in at least 4 characters.", 400);
  }

  try {
    const parsed = analyzeLostFoundQuery(query, requestedType);
    const normalizedType = POST_TYPES.includes(parsed.postType) ? parsed.postType : "LOST";
    const normalizedCategory = CATEGORIES.includes(parsed.category) ? parsed.category : "Other";
    const searchCity = String(parsed.city || "").trim();
    const searchColor = String(parsed.color || "").trim();

    let matches = [];
    try {
      const targetTypes = normalizedType === "FOUND" ? ["LOST", "STOLEN"] : ["FOUND"];
      const candidateSets = await Promise.all(targetTypes.map(type =>
        db.queryCollection("lost_found_posts", {
          filters: [
            fieldFilter("status", "APPROVED"),
            fieldFilter("postType", type)
          ],
          limit: 40
        })
      ));
      const candidates = candidateSets.flat();
      const pseudoPost = {
        postType: normalizedType,
        category: normalizedCategory,
        title: String(parsed.suggestedTitle || query),
        description: parsed.sanitizedQuery || query,
        brand: String(parsed.brand || ""),
        color: searchColor,
        cityName: searchCity
      };
      matches = candidates
        .map(document => ({ id: uidFromDocument(document), data: document.fields }))
        .filter(item => isPublicPost(item.data))
        .map(item => ({ ...item, score: scoreMatch(pseudoPost, item.data) }))
        .filter(item => item.score >= 30)
        .sort((left, right) => right.score - left.score)
        .slice(0, 3)
        .map(item => ({
          id: item.id,
          postType: item.data.postType,
          title: item.data.title,
          category: item.data.category,
          cityName: item.data.cityName,
          publishedAt: toMillis(item.data.publishedAt || item.data.createdAt)
        }));
    } catch {
      matches = [];
    }

    return json({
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
    cleanError(error, "Smart assistant");
    return apiError("Could not analyze item details right now.");
  }
});

register("GET", "/api/public/welcome-photos", "public", async () => {
  try {
    const payload = await fetchDailyOnlineWelcomePhotos();
    return json(payload, 200, { "Cache-Control": "public, max-age=1800, stale-while-revalidate=3600" });
  } catch {
    const fallback = await fetchDailyOnlineWelcomePhotos({ fetchImpl: null });
    return json(fallback, 200, { "Cache-Control": "public, max-age=300" });
  }
});

registerMarketplaceRoutes({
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
});

const adapterCache = new WeakMap();

function getAdapter(env) {
  let adapter = adapterCache.get(env);
  if (!adapter) {
    adapter = new FirebaseRestAdapter(env);
    adapterCache.set(env, adapter);
  }
  return adapter;
}

function responseHeaders(response, origin, allowedOrigins) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("Content-Security-Policy", [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' https://www.gstatic.com https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://*.googleusercontent.com https://firebasestorage.googleapis.com https://www.bing.com https://picsum.photos https://fastly.picsum.photos",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebaseapp.com https://firebasestorage.googleapis.com",
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
    "worker-src 'self'",
    "manifest-src 'self'"
  ].join("; "));
  if (origin && allowedOrigins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.append("Vary", "Origin");
  }
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return headers;
}

function optionsResponse(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowedOrigins = String(env.CORS_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin, Access-Control-Request-Headers"
  });
  const requestedHeaders = request.headers.get("access-control-request-headers");
  if (requestedHeaders) headers.set("Access-Control-Allow-Headers", requestedHeaders);
  if (allowedOrigins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  return new Response(null, { status: 204, headers });
}

function applyHeaders(response, request, env) {
  const origin = request.headers.get("origin") || "";
  const allowedOrigins = String(env.CORS_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
  const headers = responseHeaders(response, origin, allowedOrigins);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export async function handleRequest(request, env = {}, options = {}) {
  const url = new URL(request.url);
  if (url.pathname === "/api/health") {
    if (request.method !== "GET") return applyHeaders(apiError("Method not allowed.", 405), request, env);
    const hasOwner = Boolean(String(env.OWNER_EMAIL || "").trim());
    const hasPair = Boolean(env.ADMIN_ID_CARD_HASH && env.ADMIN_FAV_THING_HASH);
    const hasCode = Boolean(env.ADMIN_CODE_HASH);
    const hasService = Boolean(env.FIREBASE_SERVICE_ACCOUNT_JSON || env.FIREBASE_CLIENT_EMAIL || env.FIRESTORE_EMULATOR_HOST);
    const emailFromValue = resolveEmailFrom(env);
    const emailFromConfigured = Boolean(emailFromValue);
    const emailKeyInfo = resolveEmailApiKey(env);
    const emailConfigured = Boolean(emailKeyInfo.apiKey && emailFromConfigured);
    return applyHeaders(json({
      ok: true,
      provinces: PROVINCES.length,
      runtime: "cloudflare-workers",
      adminConfigured: hasService,
      ownerEmailConfigured: hasOwner,
      adminPairConfigured: hasPair,
      adminPasscodeConfigured: hasCode,
      adminCodeConfigured: hasPair || hasCode,
      adminUnlockReady: hasOwner && hasService,
      emailConfigured,
      emailFromConfigured,
      emailProviderSource: emailKeyInfo.source,
      emailKeyHints: emailConfigured ? [] : listSeenEmailEnvKeys(env),
      publicSiteUrl: resolveSiteUrlWorker(env, request),
      migratedRoutes: apiRoutes.map(route => `${route.method} ${route.path}`).concat("GET /api/health")
    }), request, env);
  }
  if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) {
    return applyHeaders(apiError("Not found.", 404), request, env);
  }
  if (request.method === "OPTIONS") {
    return applyHeaders(optionsResponse(request, env), request, env);
  }
  let parsed = { body: {} };
  if (request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    const isMediaUpload = (
      (request.method === "POST" || request.method === "PUT")
      && (
        url.pathname === "/api/shops"
        || url.pathname.startsWith("/api/shops/")
        || url.pathname.startsWith("/api/products/")
        || url.pathname === "/api/deals"
        || url.pathname === "/api/payments/verify-and-submit"
      )
    );
    parsed = await parseBody(request, isMediaUpload ? MAX_UPLOAD_BODY_BYTES : MAX_BODY_BYTES);
    if (parsed.error) return applyHeaders(parsed.error, request, env);
  }
  const db = options.adapter || getAdapter(env);
  if (options.rateLimit !== false) {
    const primaryLimit = await rateLimit(request, db, env, 300, 60 * 1000, "api");
    if (primaryLimit) return applyHeaders(primaryLimit, request, env);

    if (url.pathname === "/api/admin/unlock") {
      const unlockLimit = await rateLimit(request, db, env, 10, 15 * 60 * 1000, "admin-unlock");
      if (unlockLimit) return applyHeaders(unlockLimit, request, env);
    }
    if (url.pathname === "/api/public/check-registration") {
      const checkLimit = await rateLimit(request, db, env, 25, 15 * 60 * 1000, "check-registration");
      if (checkLimit) return applyHeaders(checkLimit, request, env);
    }
    if (url.pathname === "/api/public/contact") {
      const contactLimit = await rateLimit(request, db, env, 10, 15 * 60 * 1000, "public-contact");
      if (contactLimit) return applyHeaders(contactLimit, request, env);
    }
    if (url.pathname === "/api/community/messages" && request.method === "POST") {
      const communityLimit = await rateLimit(request, db, env, 12, 15 * 60 * 1000, "community-post");
      if (communityLimit) return applyHeaders(communityLimit, request, env);
    }
  }

  const candidates = apiRoutes
    .filter(route => route.method === request.method)
    .map(route => ({ route, params: routeParams(url.pathname, route.path) }))
    .filter(match => match.params)
    .sort((left, right) => {
      const staticCount = route => route.path.split("/").filter(segment => !segment.startsWith(":")).length;
      return staticCount(right.route) - staticCount(left.route);
    });
  const match = candidates[0];
  if (!match) return applyHeaders(apiError("Not found.", 404), request, env);
  const context = {
    request,
    url,
    body: parsed.body && typeof parsed.body === "object" ? parsed.body : {},
    params: match.params,
    db,
    env
  };
  if (match.route.access === "member") {
    const result = await verifyMember(request, db);
    if (result.response) return applyHeaders(result.response, request, env);
    context.member = result.member;
  } else if (match.route.access === "account") {
    const result = await verifyAccount(request, db);
    if (result.response) return applyHeaders(result.response, request, env);
    context.account = result.account;
  } else if (match.route.access === "auth") {
    const result = await verifySignedIn(request, db);
    if (result.response) return applyHeaders(result.response, request, env);
    context.authUser = result.authUser;
  } else if (match.route.access === "admin") {
    const result = await verifyAdmin(request, db, env);
    if (result.response) return applyHeaders(result.response, request, env);
    context.admin = result.admin;
  }
  try {
    const response = await match.route.handler(context);
    return applyHeaders(response, request, env);
  } catch (error) {
    cleanError(error, `${request.method} ${url.pathname}`);
    return applyHeaders(apiError("Server error."), request, env);
  }
}

export const apiRouteInventory = Object.freeze(apiRoutes.map(route => ({
  method: route.method,
  path: route.path,
  access: route.access
})));

