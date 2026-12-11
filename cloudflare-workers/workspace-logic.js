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

// ---------------------------------------------------------------------------
// Chat & attachment moderation (phone numbers, contact phrases, external links)
// ---------------------------------------------------------------------------
const URDU_ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
const OWN_DOMAIN_RE = /^(?:www\.)?(?:wapas[-.]?mila\.(?:com|pk|workers\.dev|pages\.dev))$/i;

export function normalizeModerationDigits(rawValue) {
  return String(rawValue || "")
    .toLowerCase()
    .replace(/[٠-٩۰-۹]/g, ch => {
      const idx = URDU_ARABIC_DIGITS.indexOf(ch);
      return idx >= 0 ? String(idx % 10) : ch;
    })
    .replace(/[^a-z0-9]/g, "")
    .replace(/zero|o/g, "0")
    .replace(/one/g, "1")
    .replace(/two/g, "2")
    .replace(/three/g, "3")
    .replace(/four/g, "4")
    .replace(/five/g, "5")
    .replace(/six/g, "6")
    .replace(/seven/g, "7")
    .replace(/eight/g, "8")
    .replace(/nine/g, "9");
}

function normalizePhoneDigitsRaw(rawValue) {
  return String(rawValue || "")
    .toLowerCase()
    .replace(/[٠-٩۰-۹]/g, ch => {
      const idx = URDU_ARABIC_DIGITS.indexOf(ch);
      return idx >= 0 ? String(idx % 10) : ch;
    })
    .replace(/[^a-z0-9]/g, "")
    .replace(/zero/g, "0")
    .replace(/one/g, "1")
    .replace(/two/g, "2")
    .replace(/three/g, "3")
    .replace(/four/g, "4")
    .replace(/five/g, "5")
    .replace(/six/g, "6")
    .replace(/seven/g, "7")
    .replace(/eight/g, "8")
    .replace(/nine/g, "9");
}

export function detectProhibitedShare(rawValue) {
  const value = String(rawValue || "");
  if (!value.trim()) return { blocked: false, reasons: [] };
  const reasons = [];

  const strictPhoneNorm = normalizePhoneDigitsRaw(value);
  const spacedDigitMatches = value.match(/(?:\+|00)?(?:[٠-٩۰-۹\d][\s.\-_()/]*){10,16}/g) || [];
  const hasIntlOrLongNumber = spacedDigitMatches.some(chunk => {
    const digits = chunk.replace(/[^0-9٠-٩۰-۹]/g, "");
    return digits.length >= 10 && !/^(?:19|20)\d{6}$/.test(digits);
  });

  if (/(?:\+?92|0)?3\d{9}|(?:0092)?3\d{9}/.test(strictPhoneNorm) || hasIntlOrLongNumber) {
    reasons.push("phone number");
  }
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(value)) {
    reasons.push("email address");
  }
  if (/\b(whatsapp|telegram|whats\s*app|telegramm|signal|viber|snapchat|instagram|imo)\b/i.test(value)) {
    reasons.push("external messaging platform");
  }
  if (/\b(call me|contact me|message me|text me|dm me|phone number|my number|number do|mobile no|cell no|rabta kar)\b/i.test(value)) {
    reasons.push("contact-sharing request");
  }

  const urlMatches = value.match(/\b(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"']+/gi) || [];
  const hasExternalUrl = urlMatches.some(rawUrl => {
    if (/^ftp:\/\//i.test(rawUrl)) return true;
    try {
      const normalized = /^www\./i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
      const parsed = new URL(normalized);
      return !OWN_DOMAIN_RE.test(parsed.hostname);
    } catch {
      return true;
    }
  });
  const hasShortenerOrSocial = /\b(?:wa\.me|t\.me|bit\.ly|tinyurl\.com|goo\.gl|rb\.gy|is\.gd|shorturl\.at|linktr\.ee|t\.co|discord\.gg|youtu\.be|fb\.com|instagram\.com|facebook\.com|tiktok\.com|youtube\.com)\b/i.test(value);
  const domainMatches = value.match(/\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|pk|net|org|io|co|me|ly|app|xyz|info|biz|site|online|club|top|link|pro|tv|cc|dev|uk|us|ae))\b/gi) || [];
  const hasExternalDomain = domainMatches.some(domain => !OWN_DOMAIN_RE.test(domain));
  if (hasExternalUrl || hasShortenerOrSocial || hasExternalDomain) {
    reasons.push("external link");
  }

  return {
    blocked: reasons.length > 0,
    reasons: [...new Set(reasons)]
  };
}

export function extractAsciiAndPdfStrings(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) return "";
  let latin = "";
  const limit = Math.min(bytes.length, 4 * 1024 * 1024);
  for (let i = 0; i < limit; i++) {
    const b = bytes[i];
    latin += (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)) ? String.fromCharCode(b) : " ";
  }
  const chunks = [];
  // Explicit PDF URI links
  const uriRegex = /\/URI\s*\(([^)]{1,600})\)/gi;
  let m;
  while ((m = uriRegex.exec(latin)) !== null) {
    chunks.push(m[1].replace(/\\([()\\])/g, "$1"));
  }
  // Literal text inside PDF parentheses (...)
  const parenRegex = /\(([^()]{2,500})\)/g;
  while ((m = parenRegex.exec(latin)) !== null) {
    const cleaned = m[1].replace(/\\([()\\nrt])/g, (_, esc) => ({ n: "\n", r: "\r", t: "\t" }[esc] || esc));
    if (/[a-zA-Z0-9@.://]/.test(cleaned)) chunks.push(cleaned);
  }
  // Contiguous printable runs (catches uncompressed text, EXIF strings, or URLs)
  const printableRuns = latin.match(/[A-Za-z0-9@._:/+\-?=&% ]{5,}/g) || [];
  for (const run of printableRuns) chunks.push(run);
  return chunks.join("\n").slice(0, 250000);
}

export async function extractPdfInspectableText(bytes, inflateFn = null) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 5) return "";
  const collected = [extractAsciiAndPdfStrings(bytes)];
  if (typeof inflateFn === "function") {
    let raw = "";
    const scanLen = Math.min(bytes.length, 4 * 1024 * 1024);
    for (let i = 0; i < scanLen; i++) raw += String.fromCharCode(bytes[i]);
    const streamRe = /stream(?:\r\n|\n|\r)/g;
    let match;
    let streamCount = 0;
    while ((match = streamRe.exec(raw)) !== null && streamCount < 24) {
      const start = match.index + match[0].length;
      const end = raw.indexOf("endstream", start);
      if (end === -1 || end - start < 4 || end - start > 1024 * 1024) continue;
      let trimmedEnd = end;
      if (trimmedEnd > start && bytes[trimmedEnd - 1] === 10) trimmedEnd--;
      if (trimmedEnd > start && bytes[trimmedEnd - 1] === 13) trimmedEnd--;
      const slice = bytes.slice(start, trimmedEnd);
      if (slice.length > 2 && slice[0] === 0x78) { // standard zlib header
        streamCount++;
        try {
          const inflated = await inflateFn(slice);
          if (inflated && inflated.length) {
            collected.push(extractAsciiAndPdfStrings(inflated));
          }
        } catch {
          // Ignore non-deflate or corrupt PDF stream
        }
      }
    }
  }
  return collected.join("\n").slice(0, 350000);
}

// ---------------------------------------------------------------------------
// Pakistan city fallback matcher & VPN / proxy signal evaluator
// ---------------------------------------------------------------------------
const PK_CITY_CENTERS = [
  ["Lahore", "Punjab", 31.5204, 74.3587],
  ["Karachi", "Sindh", 24.8607, 67.0011],
  ["Islamabad", "Islamabad Capital Territory", 33.6844, 73.0479],
  ["Rawalpindi", "Punjab", 33.5651, 73.0169],
  ["Faisalabad", "Punjab", 31.4504, 73.1350],
  ["Multan", "Punjab", 30.1575, 71.5249],
  ["Peshawar", "Khyber Pakhtunkhwa", 34.0151, 71.5249],
  ["Quetta", "Balochistan", 30.1798, 66.9750],
  ["Sialkot", "Punjab", 32.4945, 74.5229],
  ["Gujranwala", "Punjab", 32.1877, 74.1945],
  ["Bahawalpur", "Punjab", 29.3544, 71.6911],
  ["Sargodha", "Punjab", 32.0740, 72.6861],
  ["Hyderabad", "Sindh", 25.3960, 68.3578],
  ["Sukkur", "Sindh", 27.7131, 68.8492],
  ["Abbottabad", "Khyber Pakhtunkhwa", 34.1688, 73.2215],
  ["Mardan", "Khyber Pakhtunkhwa", 34.1986, 72.0404],
  ["Mingora", "Khyber Pakhtunkhwa", 34.7717, 72.3602],
  ["Muzaffarabad", "Azad Jammu & Kashmir", 34.3700, 73.4711],
  ["Mirpur", "Azad Jammu & Kashmir", 33.1484, 73.7518],
  ["Gilgit", "Gilgit-Baltistan", 35.9208, 74.3144],
  ["Skardu", "Gilgit-Baltistan", 35.2971, 75.6333],
  ["Shorkot", "Punjab", 30.8278, 72.0772],
  ["Jhang", "Punjab", 31.2681, 72.3181],
  ["Okara", "Punjab", 30.8138, 73.4534],
  ["Sahiwal", "Punjab", 30.6682, 73.1114],
  ["Dera Ghazi Khan", "Punjab", 30.0489, 70.6455],
  ["Rahim Yar Khan", "Punjab", 28.4212, 70.2989],
  ["Gujrat", "Punjab", 32.5731, 74.0750],
  ["Kasur", "Punjab", 31.1179, 74.4408],
  ["Sheikhupura", "Punjab", 31.7167, 73.9850],
  ["Jhelum", "Punjab", 32.9425, 73.7257],
  ["Chakwal", "Punjab", 32.9328, 72.8630],
  ["Attock", "Punjab", 33.7660, 72.3609],
  ["Vehari", "Punjab", 30.0452, 72.3489],
  ["Mianwali", "Punjab", 32.5839, 71.5370],
  ["Larkana", "Sindh", 27.5570, 68.2028],
  ["Nawabshah", "Sindh", 26.2442, 68.4100],
  ["Gwadar", "Balochistan", 25.1264, 62.3225],
  ["Kohat", "Khyber Pakhtunkhwa", 33.5889, 71.4429],
  ["Dera Ismail Khan", "Khyber Pakhtunkhwa", 31.8326, 70.9024],
  ["Wah Cantonment", "Punjab", 33.7715, 72.7511]
];

export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return null;
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(Math.min(1, Math.max(0, a))), Math.sqrt(Math.max(0, 1 - a)));
}

export function isPakistanCoordinates(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 23.4 && lat <= 37.3 && lng >= 60.8 && lng <= 77.9;
}

export function findNearestPakistanCity(lat, lng) {
  if (!isPakistanCoordinates(lat, lng)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const [city, province, cLat, cLng] of PK_CITY_CENTERS) {
    const d = haversineDistanceKm(lat, lng, cLat, cLng);
    if (d !== null && d < bestDist) {
      bestDist = d;
      best = { city, province, country: "Pakistan", distanceKm: Math.round(d) };
    }
  }
  return best;
}

const VPN_ASN_ORG_RE = /\b(mullvad|nordvpn|expressvpn|surfshark|proton|cyberghost|private internet access|windscribe|tunnelbear|hotspot\s*shield|hidemyass|vyprvpn|ipvanish|purevpn|psiphon|tor\s*exit|tor\s*project|cloudflare\s*warp|digitalocean|linode|vultr|hetzner|ovh|m247|datacamp|tzulo|quadranet|choopa|contabo|scaleway|upcloud|privax|packethub|leaseweb|frantech|buyvm|gcore)\b/i;

export function evaluateVpnSignals({ cf = null, headers = {}, ip = "", latitude = null, longitude = null, timezone = "" } = {}) {
  const cleanIp = String(ip || "").trim().toLowerCase();
  const isLoopback = !cleanIp || cleanIp === "::1" || cleanIp === "127.0.0.1" || cleanIp.startsWith("::ffff:127.") || cleanIp === "::ffff:127.0.0.1";
  const reasons = [];

  const torHeader = String(headers["x-tor"] || headers["x-anonymizer"] || "").trim();
  if (torHeader) reasons.push("Anonymizer proxy header detected.");

  const cfCountry = String(cf?.country || headers["cf-ipcountry"] || "").trim().toUpperCase();
  const asOrg = String(cf?.asOrganization || "").trim();

  if (cfCountry === "T1") reasons.push("Tor exit node network detected.");
  if (asOrg && VPN_ASN_ORG_RE.test(asOrg)) {
    reasons.push(`VPN or datacenter network detected (${asOrg}).`);
  }

  const hasCoords = Number.isFinite(latitude) && Number.isFinite(longitude);
  const inPakGps = hasCoords && isPakistanCoordinates(latitude, longitude);
  const tzLower = String(timezone || "").trim().toLowerCase();
  const isPakTz = tzLower === "asia/karachi";

  if (!isLoopback && cfCountry && cfCountry !== "XX" && cfCountry !== "T1") {
    if ((inPakGps || isPakTz) && cfCountry !== "PK") {
      reasons.push(`Network country (${cfCountry}) does not match your live Pakistan location.`);
    }
  }

  const cfLat = Number(cf?.latitude);
  const cfLng = Number(cf?.longitude);
  if (!isLoopback && hasCoords && Number.isFinite(cfLat) && Number.isFinite(cfLng) && (cfLat !== 0 || cfLng !== 0)) {
    const gap = haversineDistanceKm(latitude, longitude, cfLat, cfLng);
    if (gap !== null && gap > 1500) {
      reasons.push("IP network location differs greatly from your live device GPS location.");
    }
  }

  return {
    vpnDetected: reasons.length > 0,
    vpnReason: reasons[0] || "",
    reasons,
    cfCountry: cfCountry || ""
  };
}

