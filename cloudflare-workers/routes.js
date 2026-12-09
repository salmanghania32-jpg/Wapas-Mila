import scryptModule from "scrypt-js";
import { cityId, PROVINCES } from "../public/cities.js";
import {
  isPubliclyVisiblePost,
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
    .replace(/[٠-٩۰-۹]/g, digit => String("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹".indexOf(digit) % 10))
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

async function isPublicPost(db, postId, post, now = Date.now()) {
  if (!post || post.status !== "APPROVED" || toMillis(post.expiryDate) <= now) return false;
  const returnRecord = await readDocument(db, `returns/${postId}`);
  return isPubliclyVisiblePost(post, returnRecord, now);
}

async function filterPublicPosts(db, documents, now = Date.now()) {
  const candidates = documents.map(document => ({
    id: uidFromDocument(document),
    data: document.fields
  }));
  const visibility = await Promise.all(candidates.map(candidate =>
    isPublicPost(db, candidate.id, candidate.data, now)
  ));
  return candidates.filter((candidate, index) => visibility[index]);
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
  const visibleCandidates = await filterPublicPosts(db, candidates);
  return visibleCandidates
    .filter(candidate => candidate.data.ownerId !== post.ownerId)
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

register("POST", "/api/admin/users/:uid/:action", "admin", async ({ params, admin, db }) => {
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
    const approvalEmail = params.action === "approve" ? "unavailable-worker" : undefined;
    await writeLog(db, admin, transition.log, "user", params.uid, `${user.fullName} <${user.email}>: ${user.status} -> ${update.status}; approval email: ${approvalEmail || "not-applicable"}`);
    return json({ ok: true, status: update.status, approvalEmail });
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
    if (!post || !(await isPublicPost(db, params.id, post))) return apiError("Post not found.", 404);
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

register("GET", "/api/public/posts/:id", "public", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.id)) return apiError("Post not found.", 404);
    const data = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!data || !(await isPublicPost(db, params.id, data))) return apiError("Post not found.", 404);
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

register("GET", "/api/public/posts", "public", async ({ db }) => {
  try {
    const documents = await db.queryCollection("lost_found_posts", {
      filters: [
        fieldFilter("status", "APPROVED"),
        fieldFilter("expiryDate", FirestoreTimestamp.now(), "GREATER_THAN")
      ],
      orderBy: [{ field: "expiryDate", direction: "desc" }, { field: "createdAt", direction: "desc" }],
      limit: 100
    });
    const visiblePosts = await filterPublicPosts(db, documents);
    return json({
      ok: true,
      posts: visiblePosts.map(document => publicPost(document.id, document.data))
        .sort((left, right) => toMillis(right.publishedAt) - toMillis(left.publishedAt))
    });
  } catch (error) {
    cleanError(error, "Public post listing");
    return apiError("Could not load approved posts.");
  }
});

register("GET", "/api/public/posts/:id/photos/:index", "public", async ({ params, db }) => {
  try {
    if (!POST_ID.test(params.id) || !/^\d$/.test(params.index)) return apiError("Photo not found.", 404);
    const post = await readDocument(db, `lost_found_posts/${params.id}`);
    if (!post || !(await isPublicPost(db, params.id, post))) return apiError("Photo not found.", 404);
    const index = Number(params.index);
    if (index >= Math.min(5, Number(post.photoCount) || 0)) return apiError("Photo not found.", 404);
    const files = await db.listStorageFiles(`lost-found/${post.ownerId}/${params.id}/`);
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
        "Cache-Control": "private, max-age=60",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff"
      }
    });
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
    if (!post || post.ownerId !== member.uid || !(await isPublicPost(db, params.id, post))) return apiError("Post not found.", 404);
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
    await db.updateDocument(chatPath, {
      lastMessageAt: now,
      updatedAt: now,
      lastMessagePreview: suspicious ? "Message held for Admin review" : message.slice(0, 120)
    });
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

register("POST", "/api/account/review-request", "auth", async ({ request, body, db }) => {
  let decoded;
  try { decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true }); }
  catch { return apiError("Please sign in again.", 401); }
  try {
    const profile = await readDocument(db, `users/${decoded.uid}`);
    if (!profile || profile.status !== "PENDING") return apiError("Only pending accounts can request an approval review.", 403);
    const reason = text(body.reason, 10, 1000);
    if (!reason) return apiError("Please explain why your account should be reviewed.", 400);
    const existing = await db.queryCollection("pending_review_requests", {
      filters: [fieldFilter("uid", decoded.uid), fieldFilter("status", "OPEN")], limit: 1
    });
    if (existing.length) return apiError("You already have a review request waiting for Admin.", 409);
    const id = await db.addDocument("pending_review_requests", {
      uid: decoded.uid, name: String(profile.fullName || "").slice(0, 100),
      email: String(decoded.email || "").slice(0, 254), reason, status: "OPEN",
      createdAt: FirestoreTimestamp.now(), updatedAt: FirestoreTimestamp.now()
    });
    return json({ ok: true, id, status: "OPEN" }, 201);
  } catch (error) {
    cleanError(error, "Pending account review request");
    return apiError("Could not submit your review request.");
  }
});

register("GET", "/api/account/review-request", "auth", async ({ request, db }) => {
  let decoded;
  try { decoded = await db.verifyIdToken(getBearer(request), { checkRevoked: true }); }
  catch { return apiError("Please sign in again.", 401); }
  try {
    const records = await db.queryCollection("pending_review_requests", {
      filters: [fieldFilter("uid", decoded.uid)],
      orderBy: [{ field: "createdAt", direction: "desc" }], limit: 5
    });
    return json({ ok: true, requests: records.map(document => ({ id: uidFromDocument(document), ...document.fields })) });
  } catch (error) {
    cleanError(error, "Pending account review lookup");
    return apiError("Could not load your review requests.");
  }
});

register("GET", "/api/admin/pending-review-requests", "admin", async ({ db }) => {
  try {
    const records = await db.queryCollection("pending_review_requests", {
      orderBy: [{ field: "createdAt", direction: "desc" }], limit: 200
    });
    return json({ ok: true, requests: records.map(document => ({ id: uidFromDocument(document), ...document.fields })) });
  } catch (error) {
    cleanError(error, "Admin review request list");
    return apiError("Could not load pending review requests.");
  }
});

register("POST", "/api/admin/pending-review-requests/:id/reply", "admin", async ({ params, body, admin, db }) => {
  try {
    const reply = text(body.reply, 2, 1000);
    if (!reply) return apiError("Write a reply before sending.", 400);
    const path = `pending_review_requests/${params.id}`;
    const request = await readDocument(db, path);
    if (!request) return apiError("Review request not found.", 404);
    if (request.status !== "OPEN") return apiError("This request has already been answered.", 409);
    const now = FirestoreTimestamp.now();
    await db.updateDocument(path, { status: "ANSWERED", adminReply: reply, repliedBy: admin.uid, repliedAt: now, updatedAt: now });
    const notificationId = `review_${params.id}`;
    await db.setDocument(`notifications/${notificationId}`, {
      uid: request.uid, type: "ACCOUNT_REVIEW_REPLY", title: "Admin replied to your approval review",
      message: reply.slice(0, 300), read: false, createdAt: now
    });
    await writeLog(db, admin, "PENDING_REVIEW_REPLIED", "user", request.uid, params.id);
    return json({ ok: true });
  } catch (error) {
    cleanError(error, "Admin review request reply");
    return apiError("Could not send the reply.");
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
    if (!await readDocument(db, path)) return apiError("Post not found.", 404);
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
      const [returnSnapshot, finderSnapshot, heroSnapshot, rewardSnapshot, certificateSnapshot] = await Promise.all([
        tx.getDocument(returnPath),
        tx.getDocument(userPath),
        tx.getDocument(`heroes/${finderId}`),
        tx.getDocument(`reward_history/${params.postId}`),
        tx.getDocument(`certificates/${params.postId}`)
      ]);
      if (!returnSnapshot) return { statusCode: 404 };
      const current = returnSnapshot.fields;
      if (current.status === "VERIFIED") return { alreadyVerified: true };
      if (current.status !== "AWAITING_ADMIN" || current.finderId !== finderId
          || current.ownerId !== initial.ownerId
          || !current.participantIds?.every(uid => current.confirmations?.[uid])) return { statusCode: 409 };
      if (rewardSnapshot || certificateSnapshot) return { statusCode: 409 };
      if (!finderSnapshot || finderSnapshot.fields.status !== "APPROVED") return { statusCode: 409 };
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
      tx.update(returnPath, { status: "VERIFIED", verifiedBy: admin.uid, verifiedAt: now });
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

