import scryptModule from "scrypt-js";
import { cityId, PROVINCES } from "../public/cities.js";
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
  approvalEmail,
  buildMemberReturnedItem,
  canMarkReturned,
  classifyEmailHttpFailure,
  emailDeliveryId,
  evaluateReviewEligibility,
  heroSummary,
  itemSnapshotFrom,
  retryDelayMs,
  shouldAttempt
} from "./workspace-logic.js";
import { unreadCount } from "../public/chat-receipts.js";

const CATEGORIES = ["Mobile", "Wallet", "ID Card", "Keys", "Bag", "Laptop", "Watch", "Jewellery", "Documents", "Pets", "Other"];
const POST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_BODY_BYTES = 200 * 1024;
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

function routeParams(pathname, route) {
  const actual = pathname.split("/").filter(Boolean);
  const expected = route.split("/").filter(Boolean);
  if (actual.length !== expected.length) return null;
  const params = {};
  for (let index = 0; index < expected.length; index++) {
    if (expected[index].startsWith(":")) {
      try {
        params[expected[index].slice(1)] = decodeURIComponent(actual[index]);
      } catch {
        return null;
      }
    } else if (expected[index] !== actual[index]) {
      return null;
    }
  }
  return params;
}

function contentViolation(value) {
  const normalized = String(value || "").toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/zero/g, "0").replace(/one/g, "1").replace(/two/g, "2").replace(/three/g, "3")
    .replace(/four/g, "4").replace(/five/g, "5").replace(/six/g, "6").replace(/seven/g, "7")
    .replace(/eight/g, "8").replace(/nine/g, "9");
  return /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(value)
    || /(?:\+?92|0)?3\d{9}|(?:0092)?3\d{9}/.test(normalized)
    || /\b(whatsapp|telegram|whats app|telegramm|snapchat|instagram)\b/i.test(value)
    || /\b(call me|contact me|message me|text me|dm me|phone number|my number)\b/i.test(value);
}

function suspiciousContent(value) {
  const content = String(value || "").toLowerCase();
  return /\b(kill|hurt|attack|murder|bomb|threat)\b/.test(content)
    || /\b(stupid|idiot|harass|abuse|bitch|bastard)\b/.test(content)
    || /\b(advance fee|pay.*fee|urgent payment|gift card|crypto|western union|cod.*payment)\b/.test(content)
    || /\b(https?:\/\/|bit\.ly|tinyurl|t\.me|wa\.me)\b/.test(content);
}

function publicPost(id, data) {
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
    expiryDate: data.expiryDate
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

async function parseBody(request) {
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_BODY_BYTES) return { error: apiError("Request body is too large.", 413) };
  const raw = await request.text();
  if (utf8.encode(raw).length > MAX_BODY_BYTES) return { error: apiError("Request body is too large.", 413) };
  if (!raw) return { body: {} };
  try {
    return { body: JSON.parse(raw) };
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

async function verifyMember(request, db) {
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return { response: apiError("Please sign in again.", 401) };
  }
  let profile;
  try {
    profile = await readDocument(db, `users/${decoded.uid}`);
    if (!profile || profile.status !== "APPROVED" || decoded.email_verified !== true) {
      return { response: apiError("An approved and verified account is required.", 403) };
    }
    const settings = await readDocument(db, "website_settings/public");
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

async function rateLimit(request, db, env, maxRequests, windowMs, scope) {
  const key = String(env.RATE_LIMIT_HMAC_KEY || "");
  if (key.length < 32) return apiError("API rate limiting is not configured on this server.", 503);
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const resetAt = windowStart + windowMs;
  const identity = request.headers.get("CF-Connecting-IP") || "unknown";
  const cryptoKey = await crypto.subtle.importKey("raw", utf8.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, utf8.encode(`${scope}|${identity}|${windowStart}`));
  const id = Array.from(new Uint8Array(mac), byte => byte.toString(16).padStart(2, "0")).join("");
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
    return apiError("API rate limiting is temporarily unavailable.", 503);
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
  const oppositeType = post.postType === "LOST" ? "FOUND" : "LOST";
  const candidates = await db.queryCollection("lost_found_posts", {
    filters: [
      fieldFilter("status", "APPROVED"),
      fieldFilter("postType", oppositeType)
    ],
    limit: 200
  });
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
  let decoded;
  try {
    decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true });
  } catch {
    return apiError("Please sign in first.", 401);
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = `${decoded.uid}|${ip}`;
  const current = attempts.get(key);
  if (current && current.resetAt > Date.now() && current.count >= 5) {
    return apiError("Too many wrong attempts. Try again in 15 minutes.", 429);
  }
  try {
    const owner = await getOwner(db, env);
    if (!owner) return apiError("Admin is not set up yet. Run: npm run setup-admin", 403);
    const isOwner = decoded.uid === owner.uid && decoded.email_verified === true
      && String(decoded.email || "").toLowerCase() === String(env.OWNER_EMAIL || "").trim().toLowerCase();
    let codeMatches = false;
    try {
      codeMatches = await verifyAdminCode(body.code, env.ADMIN_CODE_HASH);
    } catch (error) {
      cleanError(error, "Admin access-code verification");
      return apiError("Server error. Check the server logs for details.", 500);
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
    const sessionMinutes = Number(env.ADMIN_SESSION_MINUTES);
    if (!Number.isFinite(sessionMinutes) || sessionMinutes < 5) {
      return apiError("Admin session configuration is invalid.", 503);
    }
    const unlockUntil = Date.now() + sessionMinutes * 60 * 1000;
    await db.setCustomUserClaims(decoded.uid, { superAdmin: true, unlockUntil });
    await writeLog(db, { uid: decoded.uid, email: decoded.email }, "ADMIN_UNLOCKED", "admin", decoded.uid, "Admin panel unlocked");
    return json({ ok: true, unlockUntil });
  } catch (error) {
    cleanError(error, "Admin unlock");
    return apiError("Server error. Check the server logs for details.");
  }
});

register("POST", "/api/admin/users/:uid/:action", "admin", async ({ params, admin, db, env }) => {
  const transitions = {
    approve: { from: ["PENDING", "REJECTED"], to: "APPROVED", log: "USER_APPROVED" },
    reject: { from: ["PENDING"], to: "REJECTED", log: "USER_REJECTED" },
    block: { from: ["PENDING", "APPROVED", "REJECTED"], to: "BLOCKED", log: "USER_BLOCKED" },
    unblock: { from: ["BLOCKED"], to: null, log: "USER_UNBLOCKED" }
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
    const update = {
      status: transition.to,
      statusUpdatedAt: FirestoreFieldValue.serverTimestamp(),
      statusUpdatedBy: admin.uid
    };
    if (params.action === "block") update.statusBeforeBlock = user.status;
    if (params.action === "unblock") {
      update.status = user.statusBeforeBlock === "APPROVED" ? "APPROVED" : "PENDING";
      update.statusBeforeBlock = FirestoreFieldValue.delete();
    }
    await db.updateDocument(path, update);
    if (params.action === "block") await db.revokeRefreshTokens(params.uid);
    await writeLog(db, admin, transition.log, "user", params.uid, `${user.fullName} <${user.email}>: ${user.status} -> ${update.status}`);
    let email = null;
    if (params.action === "approve") {
      // The approval itself is already saved; follow-up work must never turn it into an error.
      email = await afterApproval(db, env, params.uid, user);
    }
    return json({ ok: true, status: update.status, ...(email ? { email } : {}) });
  } catch (error) {
    cleanError(error, "Admin user status update");
    return apiError("Could not update the user.");
  }
});

function cityBody(body) {
  return {
    name: text(body.name, 2, 60),
    province: text(body.province, 2, 60),
    country: text(body.country, 2, 60)
  };
}

register("POST", "/api/admin/cities", "admin", async ({ body, admin, db }) => {
  try {
    const city = cityBody(body);
    if (!city.name || !city.province || !city.country) {
      return apiError("Name, province and country are required (2-60 characters).", 400);
    }
    const id = cityId(city.country, city.province, city.name);
    if (await readDocument(db, `cities/${id}`)) return apiError("This city already exists.", 409);
    await db.setDocument(`cities/${id}`, {
      ...city, enabled: false, createdAt: FirestoreFieldValue.serverTimestamp(),
      updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    await writeLog(db, admin, "CITY_ADDED", "city", id, `${city.name}, ${city.province}, ${city.country}`);
    return json({ ok: true, id });
  } catch (error) {
    cleanError(error, "City creation");
    return apiError("Could not add the city.");
  }
});

register("PUT", "/api/admin/cities/:id", "admin", async ({ params, body, admin, db }) => {
  try {
    const city = cityBody(body);
    if (!city.name || !city.province || !city.country) return apiError("Name, province and country are required.", 400);
    if (!await readDocument(db, `cities/${params.id}`)) return apiError("City not found.", 404);
    await db.updateDocument(`cities/${params.id}`, {
      ...city, updatedAt: FirestoreFieldValue.serverTimestamp()
    });
    await writeLog(db, admin, "CITY_EDITED", "city", params.id, `${city.name}, ${city.province}, ${city.country}`);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "City update");
    return apiError("Could not edit the city.");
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

register("PUT", "/api/admin/settings", "admin", async ({ body, admin, db }) => {
  try {
    const update = { updatedAt: FirestoreFieldValue.serverTimestamp() };
    if (typeof body.registrationOpen === "boolean") update.registrationOpen = body.registrationOpen;
    if (typeof body.maintenanceMode === "boolean") update.maintenanceMode = body.maintenanceMode;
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
    await writeLog(db, admin, "SETTINGS_CHANGED", "settings", "public",
      JSON.stringify({ registrationOpen: update.registrationOpen, countries: update.countries }).slice(0, 280));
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
    const city = text(body.cityName, 2, 60);
    const province = text(body.province, 2, 60);
    const approximateLocation = text(body.approximateLocation, 3, 160);
    const brand = text(body.brand, 0, 60) || "";
    const color = text(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "").slice(0, 10);
    const publicText = [title, description, brand, color, city, province, approximateLocation].join(" ");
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
    if (!["LOST", "FOUND"].includes(body.postType) || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate)) || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return apiError("Choose a valid post type and event date.", 400);
    }
    if (contentViolation(publicText) || suspiciousContent(publicText)) {
      return apiError("Private contact details or suspicious content are not allowed in public posts.", 400);
    }
    const now = FirestoreTimestamp.now();
    const id = await db.addDocument("lost_found_posts", {
      postType: body.postType, status: "PENDING", title, description, category, brand, color,
      cityName: city, province, country: "Pakistan", approximateLocation,
      ...(approxCoordinates ? { approxCoordinates } : {}),
      eventDate, ownerId: member.uid, createdAt: now, updatedAt: now, photoCount
    });
    await db.setDocument(`lost_found_private/${id}`, {
      ownerId: member.uid,
      exactLocation: text(body.exactLocation, 0, 240) || "",
      privateClues: text(body.privateClues, 0, 500) || "",
      adminNotes: "",
      createdAt: now
    });
    return json({ ok: true, id, status: "PENDING" }, 201);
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
    if (!post || post.ownerId !== member.uid || post.status !== "PENDING") return apiError("Post not found.", 404);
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

register("GET", "/api/public/posts/:id", "member", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const data = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!data || !isPublicPost(data)) return apiError("Post not found.", 404);
    const post = publicPost(params.id, data);
    post.photos = [];
    if (post.photoCount > 0) {
      const files = await db.listStorageFiles(`lost-found/${data.ownerId}/${params.id}/`);
      post.photos = await Promise.all(files
        .map(file => {
          const match = /^(0|1|2|3|4)\.(jpg|png|webp)$/i.exec(file.name.split("/").pop());
          return match && Number(match[1]) < post.photoCount ? Number(match[1]) : null;
        })
        .filter(index => index !== null)
        .sort((left, right) => left - right)
        .map(index => `/api/public/posts/${encodeURIComponent(params.id)}/photos/${index}`));
    }
    return json({ ok: true, post });
  } catch (error) {
    cleanError(error, "Public post read");
    return apiError("Could not load this post.");
  }
});

register("GET", "/api/public/posts", "member", async ({ db }) => {
  try {
    const documents = await db.queryCollection("lost_found_posts", {
      filters: [
        fieldFilter("status", "APPROVED"),
        fieldFilter("expiryDate", FirestoreTimestamp.now(), "GREATER_THAN")
      ],
      orderBy: [{ field: "expiryDate", direction: "desc" }, { field: "createdAt", direction: "desc" }],
      limit: 100
    });
    return json({
      ok: true,
      posts: documents
        .filter(document => isPublicPost(document.fields))
        .map(document => publicPost(uidFromDocument(document), document.fields))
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
  const files = await db.listStorageFiles(`lost-found/${post.ownerId}/${postId}/`);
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
    cityName: text(body.cityName, 0, 60) || "",
    category: CATEGORIES.includes(body.category) ? body.category : "",
    postType: ["LOST", "FOUND"].includes(body.postType) ? body.postType : "",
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
  return json({ ok: true, emailAlerts: false, pushAlerts: Boolean(env.FIREBASE_PROJECT_ID) });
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
    if (contentViolation(message)) {
      await db.addDocument("warnings", {
        uid: member.uid, chatId: params.chatId, type: "CONTACT_SHARING",
        text: message.slice(0, 300), level: 0, createdAt: FirestoreTimestamp.now()
      });
      const profile = await readDocument(db, `users/${member.uid}`);
      const warnings = Number(profile?.warningCount || 0) + 1;
      const updates = { warningCount: warnings, updatedAt: FirestoreTimestamp.now() };
      if (warnings >= 3) {
        updates.accountRestrictedUntil = FirestoreTimestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
      }
      await db.updateDocument(`users/${member.uid}`, updates);
      if (warnings === 3) {
        // Repeated violations are surfaced to the Admin moderation queue (Reports & Appeals).
        await db.addDocument("reports", {
          targetType: "user", targetId: member.uid, reporterId: "SYSTEM",
          reason: "Three contact-sharing warnings reached; account restricted for 30 days. Admin review needed.",
          status: "OPEN", createdAt: FirestoreTimestamp.now()
        });
      }
      await db.addDocument("admin_logs", {
        action: "CHAT_VIOLATION", targetType: "user", targetId: member.uid,
        details: `Contact-sharing violation; warning count ${warnings}`,
        actorUid: "SYSTEM", createdAt: FirestoreTimestamp.now()
      });
      return apiError(`Prohibited message blocked. Warning ${warnings}${warnings >= 3 ? " - account restricted." : "."}`, 400);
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
    if (!profile || profile.status !== "APPROVED" || decoded.email_verified !== true) {
      return apiError("A verified approved account is required to submit an appeal.", 403);
    }
    const reason = text(body.reason, 10, 1000);
    if (!reason) return apiError("Add a clear explanation for the appeal.", 400);
    const existing = await db.queryCollection("appeals", {
      filters: [fieldFilter("uid", decoded.uid)], limit: 10
    });
    if (existing.some(document => document.fields.status === "PENDING")) {
      return apiError("You already have an appeal awaiting Admin review.", 409);
    }
    await db.addDocument("appeals", {
      uid: decoded.uid, reason, status: "PENDING", createdAt: FirestoreTimestamp.now()
    });
    return json({ ok: true });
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
    await db.addDocument("pending_attachments", {
      chatId, uploaderId: member.uid, path, contentType,
      declaredSize: size, status: "PENDING", suspicious: true, createdAt: FirestoreTimestamp.now()
    });
    const now = FirestoreTimestamp.now();
    await db.updateDocument(`chats/${chatId}`, {
      attachmentsUpdatedAt: now,
      lastMessageAt: now,
      updatedAt: now,
      lastMessagePreview: "A file was submitted for Admin review"
    });
    return json({ ok: true, uploadUrl, status: "PENDING" });
  } catch (error) {
    cleanError(error, "Chat attachment upload URL");
    return apiError("Could not create a secure attachment upload.");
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

register("POST", "/api/notifications/:id/read", "member", async ({ params, member, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Notification not found.", 404);
    const updated = await db.runTransaction(async tx => {
      const snapshot = await tx.getDocument(`notifications/${params.id}`);
      if (!snapshot || !ownsNotification(snapshot.fields, member.uid)) return false;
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
    const cityName = text(body.cityName, 2, 60);
    const province = text(body.province, 2, 60);
    const approximateLocation = text(body.approximateLocation, 3, 160);
    const brand = text(body.brand, 0, 60) || "";
    const color = text(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "");
    if (!title || !description || !category || !cityName || !province || !approximateLocation
        || !["LOST", "FOUND"].includes(body.postType)
        || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate))
        || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return apiError("Complete all required public post fields with valid values.", 400);
    }
    const publicText = [title, description, brand, color, cityName, province, approximateLocation].join(" ");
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
      cityName, province, approximateLocation, eventDate, updatedAt: FirestoreTimestamp.now()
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

register("POST", "/api/admin/appeals/:id/:action", "admin", async ({ params, admin, db }) => {
  if (!["approve", "reject"].includes(params.action)) return apiError("Unknown appeal action.", 400);
  try {
    const appealPath = `appeals/${params.id}`;
    const appeal = await readDocument(db, appealPath);
    if (!appeal) return apiError("Appeal not found.", 404);
    if (params.action === "approve") {
      await db.updateDocument(`users/${appeal.uid}`, {
        warningCount: 0,
        accountRestrictedUntil: FirestoreFieldValue.delete(),
        updatedAt: FirestoreTimestamp.now()
      });
    }
    await db.updateDocument(appealPath, {
      status: params.action === "approve" ? "APPROVED" : "REJECTED",
      reviewedBy: admin.uid,
      reviewedAt: FirestoreTimestamp.now()
    });
    await writeLog(db, admin, `APPEAL_${params.action.toUpperCase()}`, "user", appeal.uid, params.id);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin appeal review");
    return apiError("Could not review this appeal.");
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
async function sendEmail(db, env, message) {
  const apiKey = String(env.EMAIL_API_KEY || "").trim();
  const from = String(env.EMAIL_FROM || "").trim();
  if (!apiKey || !from) return { ok: false, code: "NOT_CONFIGURED", retryable: true };
  const doFetch = typeof db.fetch === "function" ? db.fetch.bind(db) : globalThis.fetch.bind(globalThis);
  let response;
  try {
    response = await doFetch(String(env.EMAIL_API_URL || "https://api.resend.com/emails"), {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "idempotency-key": message.idempotencyKey
      },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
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

async function deliverEmail(db, env, deliveryId, { force = false } = {}) {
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
  const siteUrl = String(env.PUBLIC_SITE_URL || "").trim();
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
    return { status: "SENT", attempts: previousAttempts + 1 };
  }
  if (outcome.code === "NOT_CONFIGURED") {
    // Not a real attempt: nothing was sent. The sweep retries once the provider is configured.
    await db.updateDocument(path, {
      status: "NOT_CONFIGURED", lastError: "NOT_CONFIGURED", lastAttemptAt: finishedAt,
      leaseUntil: FirestoreFieldValue.delete(),
      nextRetryAt: FirestoreTimestamp.fromMillis(finishedAt.toMillis() + 15 * 60_000), updatedAt: finishedAt
    });
    return { status: "NOT_CONFIGURED", attempts: previousAttempts };
  }
  const attempts = previousAttempts + 1;
  const giveUp = !outcome.retryable || attempts >= EMAIL_MAX_ATTEMPTS;
  const status = giveUp ? "FAILED_PERMANENT" : "FAILED";
  await db.updateDocument(path, {
    status, attempts, lastError: String(outcome.code).slice(0, 40), lastAttemptAt: finishedAt,
    leaseUntil: FirestoreFieldValue.delete(),
    ...(giveUp
      ? { nextRetryAt: FirestoreFieldValue.delete() }
      : { nextRetryAt: FirestoreTimestamp.fromMillis(finishedAt.toMillis() + retryDelayMs(attempts)) }),
    updatedAt: finishedAt
  });
  return { status, attempts };
}

async function queueApprovalEmail(db, env, uid, user) {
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
  return deliverEmail(db, env, id);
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

async function afterApproval(db, env, uid, user) {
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
    const outcome = await queueApprovalEmail(db, env, uid, user);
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
    const [state, requests] = await Promise.all([
      readDocument(db, `${REVIEW_STATE}/${account.uid}`),
      db.queryCollection(REVIEW_COLLECTION, { filters: [fieldFilter("uid", account.uid)], limit: 20 })
    ]);
    const eligibility = evaluateReviewEligibility({
      status: account.profile.status,
      state: { openRequestId: state?.openRequestId, lastRequestAtMs: state?.lastRequestAtMs, total: state?.total }
    });
    const views = requests
      .map(document => memberReviewView(uidFromDocument(document), document.fields))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 5);
    return json({
      ok: true,
      account: {
        status: account.profile.status,
        fullName: account.profile.fullName || "",
        email: account.email,
        emailVerified: account.emailVerified,
        submittedAt: toMillis(account.profile.createdAt)
      },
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
register("GET", "/api/admin/email-deliveries", "admin", async ({ db }) => {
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
        lastAttemptAt: toMillis(delivery.lastAttemptAt), nextRetryAt: toMillis(delivery.nextRetryAt)
      }));
    return json({ ok: true, deliveries });
  } catch (error) {
    cleanError(error, "Admin e-mail delivery list");
    return apiError("Could not load e-mail deliveries.");
  }
});

register("POST", "/api/admin/email-deliveries/:id/retry", "admin", async ({ params, admin, db, env }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Delivery not found.", 404);
    const outcome = await deliverEmail(db, env, params.id, { force: true });
    if (outcome.skipped === "MISSING") return apiError("Delivery not found.", 404);
    await writeLog(db, admin, "EMAIL_RETRY", "email_delivery", params.id, `result ${outcome.status}`);
    return json({ ok: true, ...outcome });
  } catch (error) {
    cleanError(error, "Admin e-mail retry");
    return apiError("Could not retry this e-mail.");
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
    const documents = await db.queryCollection("returns", { filters: [fieldFilter("status", "VERIFIED")], limit: 300 });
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
    return json({ ok: true, items });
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
    summaries.push({
      chatId, postId: chat.postId || "", postTitle: chat.postTitle || "Lost & Found conversation",
      status: chat.status || "OPEN", otherUid,
      displayName: card?.displayName || "Wapas Mila member", photoPath: card?.photoPath || "",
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
    const [posts, notifications, returns, conversations, gallery] = await Promise.all([
      db.queryCollection("lost_found_posts", { filters: [fieldFilter("ownerId", uid)], limit: 100 }),
      db.queryCollection("notifications", {
        filters: [fieldFilter("uid", uid)], orderBy: [{ field: "createdAt", direction: "desc" }], limit: 10
      }),
      verifiedReturnsFor(db, uid),
      buildChatSummaries(db, uid),
      db.queryCollection("lost_found_posts", {
        filters: [fieldFilter("status", "APPROVED"), fieldFilter("expiryDate", now, "GREATER_THAN")],
        orderBy: [{ field: "expiryDate", direction: "desc" }, { field: "createdAt", direction: "desc" }],
        limit: 12
      })
    ]);
    const ownPosts = posts.map(document => ({ id: uidFromDocument(document), ...document.fields }));
    const activePosts = ownPosts.filter(post => post.status === "PENDING" || isPublicPost(post)).length;
    const profile = member.profile;
    const activity = [
      ...notifications.map(document => ({
        type: "NOTIFICATION", title: document.fields.title || "Update", detail: document.fields.message || "",
        at: toMillis(document.fields.createdAt)
      })),
      ...ownPosts.map(post => ({
        type: "POST", title: `${post.postType === "FOUND" ? "Found" : "Lost"} report: ${post.title || "Untitled"}`,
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
        fullName: profile.fullName || "", cityName: profile.cityName || "", province: profile.province || "",
        status: profile.status, email: member.email, photoPath: profile.profilePhotoPath || "",
        memberSince: toMillis(profile.createdAt), approvedAt: toMillis(profile.statusUpdatedAt)
      },
      stats: {
        activePosts,
        unreadMessages: conversations.reduce((sum, conversation) => sum + conversation.unread, 0),
        returnedItems: returns.length,
        stars: Number(profile.monthlyStars || 0),
        verifiedReturns: Number(profile.verifiedReturns || 0)
      },
      activity,
      conversations: conversations.slice(0, 4),
      gallery: gallery
        .filter(document => isPublicPost(document.fields))
        .map(document => publicPost(uidFromDocument(document), document.fields))
        .map(post => ({
          id: post.id, postType: post.postType, title: post.title, cityName: post.cityName,
          category: post.category, photoCount: post.photoCount,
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
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.googleusercontent.com https://firebasestorage.googleapis.com",
    "font-src 'self' data:",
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
    return applyHeaders(json({
      ok: true,
      provinces: PROVINCES.length,
      runtime: "cloudflare-workers",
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
    parsed = await parseBody(request);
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

