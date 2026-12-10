// Pure business rules for the member workspace (no I/O, no Firestore, no fetch).
// Kept separate from routes.js so every rule can be unit-tested directly.

const DAY_MS = 24 * 60 * 60 * 1000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

// ---------------------------------------------------------------------------
// Account review requests (pending members -> Admin)
// ---------------------------------------------------------------------------
export const REVIEW_LIMITS = Object.freeze({
  cooldownMs: DAY_MS,        // at most one request per 24 hours
  maxPerAccount: 5,          // lifetime cap per account, to stop spam
  maxMessageLength: 500
});

export const REVIEW_OPEN_STATUSES = Object.freeze(["OPEN", "IN_REVIEW"]);
export const REVIEW_ADMIN_STATUSES = Object.freeze(["IN_REVIEW", "RESOLVED"]);

// `state` is the per-account counter document: { openRequestId, lastRequestAtMs, total }.
export function evaluateReviewEligibility({ status, state = {}, now = Date.now() }) {
  if (status !== "PENDING") {
    return { allowed: false, code: "NOT_PENDING", httpStatus: 409,
      message: "Review requests are only available while your account is pending approval." };
  }
  if (state.openRequestId) {
    return { allowed: false, code: "ALREADY_OPEN", httpStatus: 409,
      message: "You already have a review request waiting for the Admin team." };
  }
  if (Number(state.total || 0) >= REVIEW_LIMITS.maxPerAccount) {
    return { allowed: false, code: "LIMIT_REACHED", httpStatus: 429,
      message: "You have reached the maximum number of review requests for this account." };
  }
  const last = Number(state.lastRequestAtMs || 0);
  if (last && now - last < REVIEW_LIMITS.cooldownMs) {
    const nextAllowedAt = last + REVIEW_LIMITS.cooldownMs;
    return { allowed: false, code: "COOLDOWN", httpStatus: 429, nextAllowedAt,
      retryAfterSeconds: Math.max(1, Math.ceil((nextAllowedAt - now) / 1000)),
      message: "You can send another review request after 24 hours from your last one." };
  }
  return { allowed: true, code: "OK" };
}

// ---------------------------------------------------------------------------
// Approval email
// ---------------------------------------------------------------------------
export const EMAIL_MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 12 * 60 * 60_000];

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[character]));
}

// One delivery document per user and kind: this id is what prevents duplicate approval emails.
export function emailDeliveryId(kind, uid) {
  if (!/^[a-z_]{1,32}$/.test(String(kind)) || !SAFE_ID.test(String(uid))) {
    throw new Error("Invalid email delivery identity.");
  }
  return `${kind}_${uid}`;
}

export function approvalEmail({ name, loginUrl }) {
  const safeName = String(name || "Member").replace(/\s+/g, " ").trim().slice(0, 80) || "Member";
  const subject = "Your Wapas Mila account has been approved";
  const text = [
    `Hello ${safeName},`,
    "",
    "Good news - your Wapas Mila account has been approved by our Admin team.",
    "Your full member dashboard is now available: you can report lost or found items,",
    "message other members privately, and track your rewards.",
    "",
    `Log in here: ${loginUrl}`,
    "",
    "Thank you for helping reunite people with the things that matter.",
    "- The Wapas Mila team"
  ].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f3f9f4;font-family:Segoe UI,Arial,sans-serif;color:#17261b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dbe7dd;border-radius:14px;overflow:hidden">
<tr><td style="background:#2E7D32;color:#ffffff;padding:20px 28px;font-size:20px;font-weight:700">Wapas Mila</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 12px;font-size:22px;color:#1B5E20">Your account is approved</h1>
<p style="margin:0 0 12px">Hello ${escapeHtml(safeName)},</p>
<p style="margin:0 0 12px">Good news &mdash; your Wapas Mila account has been approved by our Admin team. Your full member dashboard is now available: report lost or found items, message other members privately, and track your rewards.</p>
<p style="margin:24px 0"><a href="${escapeHtml(loginUrl)}" style="background:#2E7D32;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:600;display:inline-block">Log in to Wapas Mila</a></p>
<p style="margin:0;color:#566a5a;font-size:13px">If the button does not work, copy this link into your browser:<br>${escapeHtml(loginUrl)}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}

export function retryDelayMs(attempts) {
  const index = Math.min(Math.max(Number(attempts) || 1, 1), RETRY_DELAYS_MS.length) - 1;
  return RETRY_DELAYS_MS[index];
}

// Decides whether a delivery document may be sent right now.
// A SENT delivery is NEVER re-sent, even when an Admin forces a retry.
export function shouldAttempt(delivery, now = Date.now(), { force = false } = {}) {
  if (!delivery) return { attempt: false, reason: "MISSING" };
  if (delivery.status === "SENT") return { attempt: false, reason: "ALREADY_SENT" };
  if (delivery.status === "SENDING" && Number(delivery.leaseUntilMs || 0) > now) {
    return { attempt: false, reason: "IN_PROGRESS" };
  }
  if (!force) {
    if (delivery.status === "FAILED_PERMANENT") return { attempt: false, reason: "PERMANENT_FAILURE" };
    if (Number(delivery.attempts || 0) >= EMAIL_MAX_ATTEMPTS) return { attempt: false, reason: "MAX_ATTEMPTS" };
    if (Number(delivery.nextRetryAtMs || 0) > now) return { attempt: false, reason: "NOT_DUE" };
  }
  return { attempt: true, reason: "OK" };
}

// Provider errors are reduced to a short code; response bodies are never stored.
export function classifyEmailHttpFailure(httpStatus) {
  const status = Number(httpStatus);
  const retryable = status === 408 || status === 425 || status === 429 || status >= 500;
  return { ok: false, code: `HTTP_${status || 0}`, retryable };
}

// ---------------------------------------------------------------------------
// Returned items
// ---------------------------------------------------------------------------
const SNAPSHOT_FIELDS = [
  "postType", "title", "description", "category", "brand", "color",
  "cityName", "province", "country", "approximateLocation", "eventDate", "photoCount"
];

// Immutable copy of the public-facing item fields, stored on the return record so the history
// survives later edits or retention clean-up of the post document.
export function itemSnapshotFrom(post) {
  const snapshot = {};
  for (const field of SNAPSHOT_FIELDS) {
    if (post?.[field] !== undefined && post[field] !== null) snapshot[field] = post[field];
  }
  snapshot.postOwnerId = post?.ownerId || "";
  snapshot.photoCount = Math.min(5, Math.max(0, Number(post?.photoCount) || 0));
  return snapshot;
}

export function isReturnedPost(post) {
  return post?.status === "RETURNED" || Boolean(post?.returnedAt);
}

// A post may be closed out as RETURNED when a return is verified unless it already was.
// (Confirmation already required it to be APPROVED/EXPIRED; it may have been removed since.)
export function canMarkReturned(post) {
  return Boolean(post) && !isReturnedPost(post);
}

// Privacy-aware view for a member looking at their own history. Only the counterpart's
// display name is shown - never their e-mail, phone, exact location or private clues.
export function buildMemberReturnedItem({ postId, record, post, viewerUid, counterpartName, toMillis }) {
  const item = { ...(record?.itemSnapshot || {}) };
  if (!Object.keys(item).length && post) Object.assign(item, itemSnapshotFrom(post));
  const role = record?.ownerId === viewerUid ? "OWNER" : "FINDER";
  return {
    id: postId,
    badge: "Returned",
    status: "RETURNED",
    role,
    postType: item.postType || "",
    title: item.title || "Returned item",
    description: item.description || "",
    category: item.category || "",
    brand: item.brand || "",
    color: item.color || "",
    cityName: item.cityName || "",
    province: item.province || "",
    approximateLocation: item.approximateLocation || "",
    eventDate: item.eventDate || "",
    photoCount: Math.min(5, Math.max(0, Number(item.photoCount) || 0)),
    returnedAt: toMillis(record?.verifiedAt) || toMillis(post?.returnedAt) || 0,
    counterpartName: counterpartName || "Wapas Mila member",
    certificateId: role === "FINDER" ? postId : ""
  };
}

// ---------------------------------------------------------------------------
// Rewards
// ---------------------------------------------------------------------------
// Existing rule (see POST /api/admin/rewards/:uid/approve): 10 monthly Hero stars unlock the
// monthly reward. The Hero badge follows that same threshold, and is kept once a prize was approved.
export const HERO_STAR_THRESHOLD = 10;

export function heroSummary({ monthlyStars = 0, verifiedReturns = 0, approvedPrizeCount = 0 }) {
  const stars = Math.max(0, Number(monthlyStars) || 0);
  return {
    monthlyStars: stars,
    verifiedReturns: Math.max(0, Number(verifiedReturns) || 0),
    heroBadge: stars >= HERO_STAR_THRESHOLD || approvedPrizeCount > 0,
    starsToNextReward: Math.max(0, HERO_STAR_THRESHOLD - stars),
    prizeCount: approvedPrizeCount
  };
}
