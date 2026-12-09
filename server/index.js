// WAPAS MILA - secure server (Phase 1)
// * Serves the website from /public (so "npm start" is all you need locally)
// * Verifies the private admin access code (server-side only)
// * Performs every admin action (approve/reject/block/unblock, cities, settings)
//   with the Firebase Admin SDK and writes the Admin Activity Log.
import "dotenv/config";
import express from "express";
import cors from "cors";
import nodemailer from "nodemailer";
import { createHash, createHmac, randomUUID } from "node:crypto";
import path from "path";
import { fileURLToPath } from "url";
import { adminAuth, adminDb, adminMessaging, adminStorage, FieldValue, Timestamp } from "./firebaseAdmin.js";
import { verifyCode } from "./codeHash.js";
import { cityId, PROVINCES } from "../public/cities.js";
import { isPubliclyVisiblePost, matchesSavedSearch, ownsNotification, resolveReturnParties, scoreMatch } from "./domain.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const requiredEnvironment = [
  "OWNER_EMAIL",
  "OWNER_NAME",
  "ADMIN_CODE_HASH",
  "ADMIN_SESSION_MINUTES",
  "RATE_LIMIT_HMAC_KEY"
];
const missingEnvironment = requiredEnvironment.filter(name => !String(process.env[name] || "").trim());
if (missingEnvironment.length) {
  throw new Error(`Missing required environment variables: ${missingEnvironment.join(", ")}`);
}

const sessionMinutes = Number(process.env.ADMIN_SESSION_MINUTES);
if (!Number.isFinite(sessionMinutes) || sessionMinutes < 5) {
  throw new Error("ADMIN_SESSION_MINUTES must be a number of at least 5.");
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.OWNER_EMAIL.trim())) {
  throw new Error("OWNER_EMAIL must be a valid email address.");
}
if (!/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/i.test(process.env.ADMIN_CODE_HASH)) {
  throw new Error("ADMIN_CODE_HASH must be a valid scrypt hash. Run npm run hash-code and configure it privately.");
}
if (process.env.RATE_LIMIT_HMAC_KEY.length < 32) {
  throw new Error("RATE_LIMIT_HMAC_KEY must contain at least 32 characters.");
}

const SESSION_MS = sessionMinutes * 60 * 1000;
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
const RATE_LIMIT_HMAC_KEY = String(process.env.RATE_LIMIT_HMAC_KEY || "");
const EMAIL_FROM = String(process.env.EMAIL_FROM || "");
const PUBLIC_SITE_URL = String(process.env.PUBLIC_SITE_URL || "").replace(/\/+$/, "");
const emailAlertsEnabled = !!(process.env.EMAIL_SMTP_URL && EMAIL_FROM && PUBLIC_SITE_URL);
const mailTransport = emailAlertsEnabled ? nodemailer.createTransport(process.env.EMAIL_SMTP_URL) : null;

if (!emailAlertsEnabled) console.warn("INFO: Optional email alerts are disabled until EMAIL_SMTP_URL, EMAIL_FROM and PUBLIC_SITE_URL are configured.");
if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);

app.disable("x-powered-by");
app.use(express.json({ limit: "200kb" }));
const origins = (process.env.CORS_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
if (origins.length) app.use("/api", cors({ origin: origins }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Content-Security-Policy", [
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
  next();
});
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.get("/api/health", (req, res) => res.json({ ok: true, provinces: PROVINCES.length }));

function rateLimit(maxRequests, windowMs, scope) {
  return async (req, res, next) => {
    if (RATE_LIMIT_HMAC_KEY.length < 32) {
      return res.status(503).json({ error: "API rate limiting is not configured on this server." });
    }
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const resetAt = windowStart + windowMs;
    const identity = req.ip || req.socket.remoteAddress || "unknown";
    const id = createHmac("sha256", RATE_LIMIT_HMAC_KEY)
      .update(`${scope}|${identity}|${windowStart}`)
      .digest("hex");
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
      console.error("Shared API rate limiter failed:", error.message);
      return res.status(503).json({ error: "API rate limiting is temporarily unavailable." });
    }
  };
}
app.use("/api", rateLimit(300, 60 * 1000, "api"));
app.use("/api/admin/unlock", rateLimit(10, 15 * 60 * 1000, "admin-unlock"));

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
    let d = await adminAuth.verifyIdToken(bearer(req), true);
    const owner = await getOwner();
    let ok = owner && d.uid === owner.uid && d.email_verified === true &&
      d.superAdmin === true && Number(d.unlockUntil) > Date.now();
    if (!ok && owner && d.uid === owner.uid && d.email_verified === true && d.superAdmin === true
        && owner.uid === d.uid && owner.email?.toLowerCase() === String(d.email || "").toLowerCase()) {
      // Password resets and claim refreshes issue a new token without the admin claims;
      // re-read the session from the database instead of locking the owner out.
      const claimed = await adminAuth.getUser(d.uid);
      const session = claimed.customClaims || {};
      if (session.superAdmin === true && Number(session.unlockUntil) > Date.now()) {
        d = { ...d, superAdmin: true, unlockUntil: session.unlockUntil };
        ok = true;
      }
    }
    if (!ok) return res.status(403).json({ error: "Admin access required. Please unlock the admin panel again." });
    req.admin = { uid: d.uid, email: d.email, unlockUntil: Number(d.unlockUntil) };
    next();
  } catch {
    res.status(401).json({ error: "Your login has expired. Please sign in again." });
  }
}

const cleanText = (v, min, max) => {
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
    const owner = await getOwner();
    if (!owner) return res.status(403).json({ error: "Admin is not set up yet. Run: npm run setup-admin" });

    const isOwner = decoded.uid === owner.uid && decoded.email_verified === true &&
      String(decoded.email || "").toLowerCase() === OWNER_EMAIL;
    // Same answer for "not owner" and "wrong code" so nothing is revealed.
    if (!isOwner || !verifyCode(req.body?.code, process.env.ADMIN_CODE_HASH)) {
      noteFailure(key);
      if (isOwner) await writeLog({ uid: decoded.uid, email: decoded.email }, "ADMIN_UNLOCK_FAILED", "admin", decoded.uid, "Wrong access code");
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
  approve: { from: ["PENDING", "REJECTED"], to: "APPROVED", log: "USER_APPROVED" },
  reject:  { from: ["PENDING"], to: "REJECTED", log: "USER_REJECTED" },
  block:   { from: ["PENDING", "APPROVED", "REJECTED"], to: "BLOCKED", log: "USER_BLOCKED" },
  unblock: { from: ["BLOCKED"], to: null, log: "USER_UNBLOCKED" }
};

app.post("/api/admin/users/:uid/:action", requireAdmin, async (req, res) => {
  try {
    const t = TRANSITIONS[req.params.action];
    if (!t) return res.status(400).json({ error: "Unknown action." });
    const owner = await getOwner();
    if (req.params.uid === owner.uid) return res.status(400).json({ error: "The Super Admin account cannot be changed." });

    const ref = adminDb.doc("users/" + req.params.uid);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "User not found." });
    const u = snap.data();
    if (u.role === "super_admin") return res.status(403).json({ error: "The Super Admin account cannot be changed." });
    if (!t.from.includes(u.status)) return res.status(409).json({ error: `Cannot ${req.params.action} a user who is ${u.status}.` });

    const update = { status: t.to, statusUpdatedAt: FieldValue.serverTimestamp(), statusUpdatedBy: req.admin.uid };
    if (req.params.action === "block") update.statusBeforeBlock = u.status;
    if (req.params.action === "unblock") {
      update.status = u.statusBeforeBlock === "APPROVED" ? "APPROVED" : "PENDING";
      update.statusBeforeBlock = FieldValue.delete();
    }
    await ref.update(update);
    if (req.params.action === "block") await adminAuth.revokeRefreshTokens(req.params.uid);
    const approvalEmail = req.params.action === "approve" ? await sendApprovalEmail(req.params.uid) : undefined;
    await writeLog(req.admin, t.log, "user", req.params.uid, `${u.fullName} <${u.email}>: ${u.status} -> ${update.status}; approval email: ${approvalEmail || "not-applicable"}`);
    res.json({ ok: true, status: update.status, approvalEmail });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not update the user." });
  }
});

// ---------- 3) cities ----------
function readCityBody(body) {
  const name = cleanText(body.name, 2, 60);
  const province = cleanText(body.province, 2, 60);
  const country = cleanText(body.country, 2, 60);
  return { name, province, country };
}

app.post("/api/admin/cities", requireAdmin, async (req, res) => {
  try {
    const { name, province, country } = readCityBody(req.body || {});
    if (!name || !province || !country) return res.status(400).json({ error: "Name, province and country are required (2-60 characters)." });
    const id = cityId(country, province, name);
    const ref = adminDb.doc("cities/" + id);
    if ((await ref.get()).exists) return res.status(409).json({ error: "This city already exists." });
    await ref.set({ name, province, country, enabled: false, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    await writeLog(req.admin, "CITY_ADDED", "city", id, `${name}, ${province}, ${country}`);
    res.json({ ok: true, id });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not add the city." }); }
});

app.put("/api/admin/cities/:id", requireAdmin, async (req, res) => {
  try {
    const { name, province, country } = readCityBody(req.body || {});
    if (!name || !province || !country) return res.status(400).json({ error: "Name, province and country are required." });
    const ref = adminDb.doc("cities/" + req.params.id);
    if (!(await ref.get()).exists) return res.status(404).json({ error: "City not found." });
    await ref.update({ name, province, country, updatedAt: FieldValue.serverTimestamp() });
    await writeLog(req.admin, "CITY_EDITED", "city", req.params.id, `${name}, ${province}, ${country}`);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not edit the city." }); }
});

app.post("/api/admin/cities/:id/toggle", requireAdmin, async (req, res) => {
  try {
    const enabled = req.body?.enabled === true;
    const ref = adminDb.doc("cities/" + req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "City not found." });
    await ref.update({ enabled, updatedAt: FieldValue.serverTimestamp() });
    await writeLog(req.admin, enabled ? "CITY_ENABLED" : "CITY_DISABLED", "city", req.params.id, snap.data().name);
    res.json({ ok: true, enabled });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not change the city." }); }
});

// ---------- 4) website settings (registration switch, country availability, notice) ----------
app.put("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const update = { updatedAt: FieldValue.serverTimestamp() };
    if (typeof b.registrationOpen === "boolean") update.registrationOpen = b.registrationOpen;
    if (typeof b.maintenanceMode === "boolean") update.maintenanceMode = b.maintenanceMode;
    if (b.announcement !== undefined) update.announcement = String(b.announcement).slice(0, 200);
    if (b.countries && typeof b.countries === "object") {
      const countries = {};
      for (const [k, v] of Object.entries(b.countries)) {
        const name = cleanText(k, 2, 60);
        if (name && typeof v === "boolean") countries[name] = v;
      }
      update.countries = countries;
    }
    await adminDb.doc("website_settings/public").set(update, { merge: true });
    await writeLog(req.admin, "SETTINGS_CHANGED", "settings", "public", JSON.stringify({ registrationOpen: update.registrationOpen, countries: update.countries }).slice(0, 280));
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
    const decoded = await adminAuth.verifyIdToken(bearer(req), true);
    const snap = await adminDb.doc("users/" + decoded.uid).get();
    const profile = snap.exists ? snap.data() : null;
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

const CATEGORIES = ["Mobile","Wallet","ID Card","Keys","Bag","Laptop","Watch","Jewellery","Documents","Pets","Other"];
const POST_STATUSES = new Set(["PENDING","APPROVED","REJECTED","REMOVED","EXPIRED"]);
const postIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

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

function publicPost(postId, data) {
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
  const oppositeType = post.postType === "LOST" ? "FOUND" : "LOST";
  const snapshot = await adminDb.collection("lost_found_posts")
    .where("status", "==", "APPROVED")
    .where("postType", "==", oppositeType)
    .limit(200)
    .get();
  const visibleDocuments = await filterPublicPosts(snapshot.docs);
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
  if (!mailTransport || !emailAlertsEnabled) return;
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
    const itemUrl = new URL(`/post.html?id=${encodeURIComponent(post.id)}`, PUBLIC_SITE_URL).href;
    await mailTransport.sendMail({
      from: EMAIL_FROM,
      to: account.email,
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

const APPROVAL_EMAIL_TEXT = [
  "Good news! Your Wapas Mila account has been approved.",
  "You can now sign in and use your member workspace to report lost or found items, chat securely and follow return updates.",
  "Open your account: PROFILE_URL",
  "",
  "Thank you for helping make Wapas Mila a trusted community."
].join("\n");

async function sendApprovalEmail(uid, { retry = false } = {}) {
  const deliveryRef = adminDb.doc("approval_email_deliveries/" + uid);
  const now = Timestamp.now();
  if (!mailTransport || !emailAlertsEnabled) {
    await deliveryRef.set({ status: "skipped", reason: "SMTP_NOT_CONFIGURED", updatedAt: now }, { merge: true });
    return "skipped";
  }
  const existing = retry ? (await deliveryRef.get()).data() : null;
  if (existing?.status === "sent") return "sent";
  if (existing?.status === "sending" && now.toMillis() - (existing.updatedAt?.toMillis?.() || 0) < 15 * 60 * 1000) {
    return "sending";
  }
  try {
    const account = await adminAuth.getUser(uid);
    if (!account.email || !account.emailVerified) {
      await deliveryRef.set({ status: "skipped", reason: "EMAIL_NOT_VERIFIED", updatedAt: now }, { merge: true });
      return "skipped";
    }
    await deliveryRef.set({
      status: "sending", updatedAt: now,
      attempts: FieldValue.increment(1),
      lastAttemptAt: now,
      ...(existing?.status === "failed" ? { lastError: existing.lastError || "" } : {})
    }, { merge: true });
    const profileUrl = new URL("/profile.html", PUBLIC_SITE_URL).href;
    await mailTransport.sendMail({
      from: EMAIL_FROM,
      to: account.email,
      subject: "Your Wapas Mila account is approved",
      text: APPROVAL_EMAIL_TEXT.replace("PROFILE_URL", profileUrl)
    });
    await deliveryRef.set({ status: "sent", updatedAt: Timestamp.now(), deliveredAt: Timestamp.now(), lastError: FieldValue.delete() }, { merge: true });
    return "sent";
  } catch (error) {
    await deliveryRef.set({
      status: "failed", updatedAt: Timestamp.now(),
      lastError: String(error?.message || "delivery failed").slice(0, 200)
    }, { merge: true });
    console.error("Approval email delivery failed.");
    return "failed";
  }
}

app.get("/api/admin/approval-email-deliveries", requireAdmin, async (req, res) => {
  try {
    const snapshot = await adminDb.collection("approval_email_deliveries")
      .orderBy("updatedAt", "desc").limit(200).get();
    res.json({ ok: true, deliveries: snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) });
  } catch (error) {
    console.error("Approval email delivery list failed:", error.message);
    res.status(500).json({ error: "Could not load approval email deliveries." });
  }
});

app.post("/api/admin/approval-email-deliveries/:uid/retry", requireAdmin, async (req, res) => {
  try {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(req.params.uid)) return res.status(404).json({ error: "Delivery record not found." });
    const status = await sendApprovalEmail(req.params.uid, { retry: true });
    await writeLog(req.admin, "APPROVAL_EMAIL_RETRY", "user", req.params.uid, `Result: ${status}`);
    res.json({ ok: true, status });
  } catch (error) {
    console.error("Approval email retry failed:", error.message);
    res.status(500).json({ error: "Could not retry the approval email." });
  }
});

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
  const normalized = String(text || "").toLowerCase()
    .replace(/[٠-٩۰-۹]/g, digit => String("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹".indexOf(digit) % 10))
    .replace(/[^a-z0-9]/g, "")
    .replace(/zero/g,"0").replace(/one/g,"1").replace(/two/g,"2").replace(/three/g,"3")
    .replace(/four/g,"4").replace(/five/g,"5").replace(/six/g,"6").replace(/seven/g,"7")
    .replace(/eight/g,"8").replace(/nine/g,"9");
  const hasEmail = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text);
  const hasPhone = /(?:\+?92|0)?3\d{9}|(?:0092)?3\d{9}/.test(normalized);
  const hasPlatform = /\b(whatsapp|telegram|whats app|telegramm|snapchat|instagram)\b/i.test(text);
  const hasExternal = /\b(call me|contact me|message me|text me|dm me|phone number|my number)\b/i.test(text);
  return hasEmail || hasPhone || hasPlatform || hasExternal;
}

function suspiciousContent(text) {
  const s = String(text || "").toLowerCase();
  const threats = /\b(kill|hurt|attack|murder|bomb|threat)\b/.test(s);
  const harassment = /\b(stupid|idiot|harass|abuse|bitch|bastard)\b/.test(s);
  const scam = /\b(advance fee|pay.*fee|urgent payment|gift card|crypto|western union|cod.*payment)\b/.test(s);
  const unsafeUrl = /\b(https?:\/\/|bit\.ly|tinyurl|t\.me|wa\.me)\b/.test(s);
  return threats || harassment || scam || unsafeUrl;
}

// ---------- posts ----------
app.post("/api/posts", requireApproved, async (req, res) => {
  try {
    const b = req.body || {};
    const title = cleanText(b.title, 5, 100);
    const description = cleanText(b.description, 10, 1500);
    const category = CATEGORIES.includes(b.category) ? b.category : null;
    const city = cleanText(b.cityName, 2, 60);
    const province = cleanText(b.province, 2, 60);
    const approximateLocation = cleanText(b.approximateLocation, 3, 160);
    const brand = cleanText(b.brand, 0, 60) || "";
    const color = cleanText(b.color, 0, 40) || "";
    const eventDate = String(b.eventDate || "").slice(0, 10);
    const publicText = [title, description, brand, color, city, province, approximateLocation].join(" ");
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
    if (!["LOST", "FOUND"].includes(b.postType) || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate)) || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return res.status(400).json({ error: "Choose a valid post type and event date." });
    }
    if (contactViolation(publicText) || suspiciousContent(publicText)) {
      return res.status(400).json({ error: "Private contact details or suspicious content are not allowed in public posts." });
    }
    const now = Timestamp.now();
    const ref = adminDb.collection("lost_found_posts").doc();
    const publicPost = {
      postType: b.postType,
      status: "PENDING",
      title, description, category,
      brand, color,
      cityName: city, province, country: "Pakistan",
      approximateLocation,
      ...(approxCoordinates ? { approxCoordinates } : {}),
      eventDate,
      ownerId: req.member.uid,
      createdAt: now, updatedAt: now,
      photoCount
    };
    await ref.set(publicPost);
    await adminDb.doc("lost_found_private/" + ref.id).set({
      ownerId: req.member.uid,
      exactLocation: cleanText(b.exactLocation, 0, 240) || "",
      privateClues: cleanText(b.privateClues, 0, 500) || "",
      adminNotes: "",
      createdAt: now
    });
    res.status(201).json({ ok: true, id: ref.id, status: "PENDING" });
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
    const snap = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!snap.exists || snap.data().ownerId !== req.member.uid || snap.data().status !== "PENDING") {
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

app.get("/api/public/posts/:id", async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Post not found." });
    const snap = await adminDb.doc("lost_found_posts/" + req.params.id).get();
    if (!snap.exists || !(await isPublicPost(snap.id, snap.data()))) return res.status(404).json({ error: "Post not found." });
    const post = publicPost(snap.id, snap.data());
    post.photos = [];
    if (post.photoCount > 0) {
      const prefix = `lost-found/${snap.data().ownerId}/${snap.id}/`;
      const [files] = await adminStorage.bucket().getFiles({ prefix });
      post.photos = files
        .filter(file => {
          const match = /^(0|1|2|3|4)\.(jpg|png|webp)$/i.exec(path.basename(file.name));
          return match && Number(match[1]) < post.photoCount;
        })
        .sort((a, b) => Number.parseInt(path.basename(a.name), 10) - Number.parseInt(path.basename(b.name), 10))
        .map(file => `/api/public/posts/${encodeURIComponent(snap.id)}/photos/${Number.parseInt(path.basename(file.name), 10)}`);
    }
    res.json({ ok: true, post });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load this post." });
  }
});

app.get("/api/public/posts", async (req, res) => {
  try {
    const snapshot = await adminDb.collection("lost_found_posts")
      .where("status", "==", "APPROVED")
      .where("expiryDate", ">", Timestamp.now())
      .orderBy("expiryDate", "desc")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();
    const visibleDocuments = await filterPublicPosts(snapshot.docs);
    res.json({
      ok: true,
      posts: visibleDocuments.map(document => publicPost(document.id, document.data()))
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
    const index = Number(req.params.index);
    if (index >= Math.min(5, Number(postSnap.data().photoCount) || 0)) {
      return res.status(404).json({ error: "Photo not found." });
    }
    const [files] = await adminStorage.bucket().getFiles({
      prefix: `lost-found/${postSnap.data().ownerId}/${postSnap.id}/`
    });
    const file = files.find(item => /^(0|1|2|3|4)\.(jpg|png|webp)$/i.test(path.basename(item.name))
      && Number.parseInt(path.basename(item.name), 10) === index);
    if (!file) return res.status(404).json({ error: "Photo not found." });
    const [metadata] = await file.getMetadata();
    if (!["image/jpeg", "image/png", "image/webp"].includes(metadata.contentType)
        || Number(metadata.size) > 5 * 1024 * 1024) {
      return res.status(415).json({ error: "This photo cannot be displayed." });
    }
    if (!await hasValidImageSignature(file, metadata.contentType)) {
      return res.status(415).json({ error: "This photo cannot be displayed." });
    }
    res.setHeader("Content-Type", metadata.contentType);
    res.setHeader("Cache-Control", "private, max-age=60");
    res.setHeader("Content-Disposition", "inline");
    await new Promise((resolve, reject) => {
      const stream = file.createReadStream();
      stream.on("error", reject);
      res.on("finish", resolve);
      stream.pipe(res);
    });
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
      cityName: cleanText(body.cityName, 0, 60) || "",
      category: CATEGORIES.includes(body.category) ? body.category : "",
      postType: ["LOST", "FOUND"].includes(body.postType) ? body.postType : "",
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

// ---------- private chat and moderation ----------
app.post("/api/chats/:chatId/messages", requireApproved, async (req, res) => {
  try {
    const text = cleanText(req.body?.text, 1, 2000);
    if (!text) return res.status(400).json({ error: "Message cannot be empty." });
    const chatRef = adminDb.doc("chats/" + req.params.chatId);
    const chatSnap = await chatRef.get();
    if (!chatSnap.exists) return res.status(404).json({ error: "Chat not found." });
    const chat = chatSnap.data();
    if (!chat.participantIds?.includes(req.member.uid)) return res.status(403).json({ error: "You are not a participant in this chat." });
    if (chat.status !== "OPEN") return res.status(403).json({ error: "This chat is closed or under review." });
    if (contactViolation(text)) {
      await adminDb.collection("warnings").add({
        uid: req.member.uid, chatId: req.params.chatId, type: "CONTACT_SHARING",
        text: text.slice(0, 300), level: 0, createdAt: Timestamp.now()
      });
      const userRef = adminDb.doc("users/" + req.member.uid);
      const userSnap = await userRef.get();
      const warnings = Number(userSnap.data()?.warningCount || 0) + 1;
      const updates = { warningCount: warnings, updatedAt: Timestamp.now() };
      if (warnings >= 3) updates.accountRestrictedUntil = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
      await userRef.update(updates);
      await adminDb.collection("admin_logs").add({
        action: "CHAT_VIOLATION", targetType: "user", targetId: req.member.uid,
        details: `Contact-sharing violation; warning count ${warnings}`, actorUid: "SYSTEM", createdAt: Timestamp.now()
      });
      return res.status(400).json({ error: "Prohibited message blocked. Warning " + warnings + (warnings >= 3 ? " - account restricted." : ".") });
    }
    const suspicious = suspiciousContent(text);
    await chatRef.collection("messages").add({
      senderId: req.member.uid, text: suspicious ? "[Message held for Admin review]" : text,
      suspicious, status: suspicious ? "PENDING_REVIEW" : "SENT",
      createdAt: Timestamp.now()
    });
    const now = Timestamp.now();
    await chatRef.update({
      lastMessageAt: now, updatedAt: now,
      lastMessagePreview: suspicious ? "Message held for Admin review" : text.slice(0, 120)
    });
    res.json({ ok: true, suspicious });
  } catch (e) { console.error(e); res.status(500).json({ error: "Could not send the message." }); }
});

app.post("/api/chats", requireApproved, async (req, res) => {
  try {
    const postId = cleanText(req.body?.postId, 5, 100);
    const requestedUid = cleanText(req.body?.otherUid, 0, 100);
    if (!postId) return res.status(400).json({ error: "A post is required." });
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
    if (!profileSnap.exists || profileSnap.data().status !== "APPROVED" || decoded.email_verified !== true) {
      return res.status(403).json({ error: "A verified approved account is required to submit an appeal." });
    }
    const reason = cleanText(req.body?.reason, 10, 1000);
    if (!reason) return res.status(400).json({ error: "Add a clear explanation for the appeal." });
    const existing = await adminDb.collection("appeals").where("uid", "==", decoded.uid).limit(10).get();
    if (existing.docs.some(doc => doc.data().status === "PENDING")) {
      return res.status(409).json({ error: "You already have an appeal awaiting Admin review." });
    }
    await adminDb.collection("appeals").add({
      uid: decoded.uid, reason, status: "PENDING", createdAt: Timestamp.now()
    });
    res.json({ ok: true });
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
    if (!chatId || !["application/pdf","image/jpeg","image/png","image/webp"].includes(contentType)) {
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
    await adminDb.collection("pending_attachments").add({
      chatId, uploaderId: req.member.uid, path: file.name, contentType,
      declaredSize: size, status: "PENDING", suspicious: true, createdAt: Timestamp.now()
    });
    const now = Timestamp.now();
    await chat.ref.update({ attachmentsUpdatedAt: now, lastMessageAt: now, updatedAt: now, lastMessagePreview: "A file was submitted for Admin review" });
    res.json({ ok: true, uploadUrl: url, status: "PENDING" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not create a secure attachment upload." });
  }
});

app.get("/api/chats/:chatId/attachments", requireApproved, async (req, res) => {
  try {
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
    if (!chatId || !postIdPattern.test(req.params.postId)) {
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

app.post("/api/notifications/:id/read", requireApproved, async (req, res) => {
  try {
    if (!postIdPattern.test(req.params.id)) return res.status(404).json({ error: "Notification not found." });
    const ref = adminDb.doc("notifications/" + req.params.id);
    const result = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || !ownsNotification(snapshot.data(), req.member.uid)) return false;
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
    const cityName = cleanText(body.cityName, 2, 60);
    const province = cleanText(body.province, 2, 60);
    const approximateLocation = cleanText(body.approximateLocation, 3, 160);
    const brand = cleanText(body.brand, 0, 60) || "";
    const color = cleanText(body.color, 0, 40) || "";
    const eventDate = String(body.eventDate || "");
    if (!title || !description || !category || !cityName || !province || !approximateLocation
        || !["LOST", "FOUND"].includes(body.postType)
        || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)
        || !Number.isFinite(Date.parse(eventDate))
        || new Date(eventDate).toISOString().slice(0, 10) !== eventDate) {
      return res.status(400).json({ error: "Complete all required public post fields with valid values." });
    }
    if (contactViolation([title, description, brand, color, cityName, province, approximateLocation].join(" "))
        || suspiciousContent([title, description, brand, color, cityName, province, approximateLocation].join(" "))) {
      return res.status(400).json({ error: "Private contact details or suspicious content are not allowed in public posts." });
    }
    const ref = adminDb.doc("lost_found_posts/" + req.params.id);
    const snapshot = await ref.get();
    if (!snapshot.exists) return res.status(404).json({ error: "Post not found." });
    await ref.update({
      postType: body.postType, title, description, category, brand, color,
      cityName, province, approximateLocation, eventDate, updatedAt: Timestamp.now()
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

    await writeLog(req.admin, "POST_" + action.toUpperCase(), "lost_found_post", req.params.id, result.post.title);
    let notificationWarning = "";
    if (result.status === "APPROVED") {
      try {
        const statusId = "post_" + deterministicId(req.params.id + "|APPROVED|" + result.now.toMillis());
        await createNotificationOnce(statusId, {
          uid: result.post.ownerId, type: "POST_APPROVED", postId: req.params.id,
          title: "Post approved", message: `${result.post.title} is now visible for 14 days.`,
          read: false, createdAt: result.now
        });
        await notifyPostMatches(req.params.id, {
          ...result.post, status: "APPROVED", publishedAt: result.now,
          expiryDate: Timestamp.fromMillis(result.now.toMillis() + 14 * 24 * 60 * 60 * 1000)
        });
      } catch (e) {
        console.error(e);
        notificationWarning = "Post status was saved, but some notifications could not be created.";
      }
    }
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

app.post("/api/admin/appeals/:id/:action", requireAdmin, async (req, res) => {
  if (!["approve","reject"].includes(req.params.action)) return res.status(400).json({ error: "Unknown appeal action." });
  const ref = adminDb.doc("appeals/" + req.params.id);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: "Appeal not found." });
  const appeal = snap.data();
  if (req.params.action === "approve") {
    await adminDb.doc("users/" + appeal.uid).update({ warningCount: 0, accountRestrictedUntil: FieldValue.delete(), updatedAt: Timestamp.now() });
  }
  await ref.update({ status: req.params.action === "approve" ? "APPROVED" : "REJECTED", reviewedBy: req.admin.uid, reviewedAt: Timestamp.now() });
  await writeLog(req.admin, "APPEAL_" + req.params.action.toUpperCase(), "user", appeal.uid, req.params.id);
  res.json({ ok: true });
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
    const monthKey = new Date().toISOString().slice(0, 7);
    const outcome = await adminDb.runTransaction(async transaction => {
      const [returnSnapshot, finderSnapshot, heroSnapshot, rewardSnapshot, certificateSnapshot] = await Promise.all([
        transaction.get(ref), transaction.get(finderRef), transaction.get(heroRef),
        transaction.get(rewardRef), transaction.get(certificateRef)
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
      transaction.update(ref, { status: "VERIFIED", verifiedBy: req.admin.uid, verifiedAt: now });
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
  await adminDb.doc("returns/" + req.params.postId).set({
    status: "DISPUTED", dispute: cleanText(req.body?.reason, 5, 1000) || "Admin investigation",
    escalatedBy: req.admin.uid, updatedAt: Timestamp.now()
  }, { merge: true });
  await writeLog(req.admin, "RETURN_DISPUTED", "return", req.params.postId, req.body?.reason || "");
  res.json({ ok: true });
});

app.post("/api/admin/users/:uid/reputation-penalty", requireAdmin, async (req, res) => {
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
    if (!req.params.uid || req.params.uid.includes("/")) return res.status(400).json({ error: "Invalid user ID." });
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
  if (!["approve","reject"].includes(req.params.action)) return res.status(400).json({ error: "Unknown attachment action." });
  const ref = adminDb.doc("pending_attachments/" + req.params.id);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: "Attachment not found." });
  const attachment = snap.data();
  const now = Timestamp.now();
  await ref.update({
    status: req.params.action === "approve" ? "APPROVED" : "REJECTED",
    reviewedBy: req.admin.uid,
    reviewedAt: now
  });
  const chatRef = adminDb.doc("chats/" + attachment.chatId);
  const chat = await chatRef.get();
  if (chat.exists) {
    await chatRef.update({
      attachmentsUpdatedAt: now,
      updatedAt: now,
      lastMessageAt: now,
      lastMessagePreview: req.params.action === "approve" ? "An attachment was approved" : "An attachment was rejected"
    });
    await Promise.all((chat.data().participantIds || []).map(uid => adminDb.collection("notifications").add({
      uid,
      title: req.params.action === "approve" ? "Chat attachment approved" : "Chat attachment rejected",
      message: req.params.action === "approve" ? "An attachment in your conversation is now available." : "An attachment in your conversation was rejected.",
      read: false,
      createdAt: now
    })));
  }
  if (req.params.action === "reject") await adminStorage.bucket().file(attachment.path).delete({ ignoreNotFound: true });
  await writeLog(req.admin, "ATTACHMENT_" + req.params.action.toUpperCase(), "attachment", req.params.id, attachment.chatId || "");
  res.json({ ok: true });
});

app.get("/api/admin/chats/:chatId", requireAdmin, async (req, res) => {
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

// ---------- website files ----------
app.use(express.static(path.join(__dirname, "..", "public")));

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`\nWapas Mila is running:  http://localhost:${PORT}`);
    console.log(`Admin panel:            http://localhost:${PORT}/admin.html\n`);
  });
}

export default app;
