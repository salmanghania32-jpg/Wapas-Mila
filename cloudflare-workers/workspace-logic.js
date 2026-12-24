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
  if (delivery.status === "HANDLED_MANUALLY") return { attempt: false, reason: "HANDLED_MANUALLY" };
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
const OWN_DOMAIN_RE = /^(?:www\.)?(?:wapas[-.]?mila\.(?:store|com|pk|workers\.dev|pages\.dev))$/i;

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

// ---------------------------------------------------------------------------
// Free Built-in Lost & Found Smart Assistant (Zero API Keys / Zero External AI)
// ---------------------------------------------------------------------------
const ASSIST_CATEGORY_RULES = [
  {
    category: "Mobile",
    re: /\b(phone|mobile|smartphone|iphone|samsung|android|xiaomi|redmi|poco|oppo|vivo|infinix|tecno|realme|oneplus|pixel|huawei|nokia|cellphone|sim)\b|موبائل|فون/i
  },
  {
    category: "Wallet",
    re: /\b(wallet|batua|batwa|purse|cardholder|card\s*holder|bifold|money\s*clip)\b|بٹوہ|پرس/i
  },
  {
    category: "ID Card",
    re: /\b(id\s*card|cnic|shanakhti|student\s*card|university\s*card|employee\s*card|driving\s*licen[cs]e|metro\s*card|atm\s*card|debit\s*card|credit\s*card)\b|شناختی\s*کارڈ/i
  },
  {
    category: "Keys",
    re: /\b(key|keys|chabi|chaabi|chabiyan|keyring|keychain|fob|remote\s*key|bike\s*key|car\s*key|ghar\s*ki\s*chabi)\b|چابی/i
  },
  {
    category: "Bag",
    re: /\b(bag|backpack|school\s*bag|laptop\s*bag|handbag|tote|duffel|luggage|suitcase|pouch|basta|satchel|rucksack)\b|بیگ|بستہ/i
  },
  {
    category: "Laptop",
    re: /\b(laptop|macbook|notebook\s*pc|chromebook|thinkpad|ultrabook|tablet|ipad|charger)\b|لیپ\s*ٹاپ/i
  },
  {
    category: "Watch",
    re: /\b(watch|ghari|wristwatch|wrist\s*watch|smartwatch|smart\s*watch|apple\s*watch|casio|rolex|tissot)\b|گھڑی/i
  },
  {
    category: "Jewellery",
    re: /\b(ring|angoothi|necklace|haar|bracelet|bangle|choori|earring|jhumka|gold\s*chain|locket|jewellery|jewelry|jewel)\b|انگوٹھی|زیور/i
  },
  {
    category: "Documents",
    re: /\b(document|documents|kagaz|kaghaz|kaghazat|passport|file|folder|degree|certificate|transcript|diploma|envelope|checkbook|chequebook|registry)\b|کاغذات|پاسپورٹ/i
  },
  {
    category: "Pets",
    re: /\b(cat|kitten|billi|dog|puppy|kutta|parrot|tota|bird|pet|rabbit|khargosh|persian\s*cat)\b|بلی|طوطا/i
  },
  {
    category: "Animals & Livestock",
    re: /\b(cow|gaaye|gaye|buffalo|bhains|goat|bakri|bakra|sheep|bher|horse|ghora|donkey|gadha|camel|oont|bull|bail|calf|bachra|hen|murghi|rooster|cattle|livestock|janwar|maweshi|animal)\b|گائے|بھینس|بکری|بھیڑ|گھوڑا|جانور/i
  },
  {
    category: "Vehicles",
    re: /\b(bike|motorcycle|motorbike|cd\s*70|honda\s*125|car|gari|gaari|rickshaw|chingchi|van|truck|tractor|cycle|bicycle|scooter|scooty|loader|suzuki|corolla|civic|mehran|alto|cultus)\b|موٹر\s*سائیکل|گاڑی|رکشہ|ٹریکٹر|سائیکل/i
  },
  {
    category: "Machinery & Tools",
    re: /\b(machinery|machine|generator|gen\s*set|motor|water\s*pump|pump|tube\s*well|tubewell|drill|welding|cutter|thresher|harvester|plough|inverter|ups|solar\s*panel|compressor|engine|tools|tool\s*box|spanner|saw)\b|مشین|جنریٹر|موٹر|پمپ|سولر/i
  },
  {
    category: "Electronics",
    re: /\b(tv|led|lcd|fridge|refrigerator|freezer|ac|air\s*conditioner|washing\s*machine|camera|dslr|speaker|woofer|power\s*bank|earbuds|airpods|headphones|router|battery|electronics|oven|microwave|fan)\b|کیمرہ|فریج|بیٹری/i
  },
  {
    category: "Stolen / Theft",
    re: /\b(stolen|theft|chori|snatched|chheen|loot|robbery|burglary|daketi|chor)\b|چوری|چھین/i
  },
  {
    category: "Clothing & Shoes",
    re: /\b(clothes|kapre|kapray|shirt|shalwar|kameez|jacket|coat|sweater|hoodie|shoes|jootay|juta|sandals|chappal|scarf|dupatta|shawl|cap|glasses|sunglasses|ainak)\b|کپڑے|جوتے|عینک/i
  },
  {
    category: "Home & Furniture",
    re: /\b(furniture|chair|table|sofa|bed|charpai|cupboard|almari|cylinder|gas\s*cylinder|utensils|bartan|carpet|qaleen|mattress|cooler|heater|iron|istri)\b|فرنیچر|سلنڈر/i
  }
];

const ASSIST_BRANDS = [
  "Samsung", "Apple", "iPhone", "Xiaomi", "Redmi", "Poco", "Oppo", "Vivo", "Infinix", "Tecno",
  "Realme", "OnePlus", "Huawei", "Nokia", "Google Pixel", "Motorola",
  "Honda", "Toyota", "Suzuki", "Yamaha", "Kia", "Hyundai",
  "Dell", "HP", "Lenovo", "Asus", "Acer", "MacBook",
  "Casio", "Seiko", "Tissot", "Rolex", "Rado", "Citizen", "Fossil",
  "Jafferjees", "Camel Mountain", "Samsonite", "American Tourister"
];

const ASSIST_COLORS = [
  ["Black", /\b(black|kala|kale|kaala|kali|siyaah|charcoal|matte\s*black)\b|کالا|سیاہ/i],
  ["Brown", /\b(brown|bhura|bhoora|bhuri|tan|camel|coffee|chocolate)\b|بھورا/i],
  ["Blue", /\b(blue|navy|neela|neeli|sky\s*blue|cobalt|denim)\b|نیلا/i],
  ["Red", /\b(red|laal|lal|maroon|crimson|burgundy|surkh)\b|لال|سرخ/i],
  ["Green", /\b(green|sabz|hara|hari|emerald|olive|mint)\b|سبز|ہرا/i],
  ["Silver", /\b(silver|grey|gray|slati|metallic|titanium|chrome)\b|چاندی/i],
  ["Gold", /\b(gold|golden|sunehri|sona|brass|champagne)\b|سنہری/i],
  ["White", /\b(white|safed|off-white|cream|ivory|pearl)\b|سفید/i],
  ["Pink", /\b(pink|gulabi|rose)\b|گلابی/i],
  ["Purple", /\b(purple|jamni|violet|lavender)\b|جامنی/i],
  ["Orange", /\b(orange|narangi|amber)\b|نارنجی/i],
  ["Yellow", /\b(yellow|peela|peeli|zard|mustard)\b|پیلا/i]
];

const ASSIST_EXTRA_CITIES = [
  "Faisalabad", "Rawalpindi", "Multan", "Gujranwala", "Sialkot", "Bahawalpur", "Sargodha",
  "Sheikhupura", "Jhang", "Gujrat", "Kasur", "Rahim Yar Khan", "Sahiwal", "Okara",
  "Wah Cantonment", "Dera Ghazi Khan", "Chiniot", "Jhelum", "Attock", "Mianwali", "Chakwal",
  "Hyderabad", "Sukkur", "Larkana", "Nawabshah", "Mirpur Khas", "Peshawar", "Mardan",
  "Abbottabad", "Kohat", "Swabi", "Mansehra", "Quetta", "Gwadar", "Turbat",
  "Muzaffarabad", "Mirpur", "Gilgit", "Skardu", "Hunza", "Murree", "Taxila", "Shorkot"
];

const ASSIST_CITY_ALIASES = [
  ["Lahore", /\b(lahore|lhr|gulberg|model\s*town|johar\s*town|liberty|kalma\s*chowk|uet|lums|punjab\s*university|dha\s*lahore|wapda\s*town|anarkali|data\s*darbar)\b|لاہور/i],
  ["Karachi", /\b(karachi|khi|clifton|gulshan-e-iqbal|gulistan-e-johar|korangi|malir|nazimabad|tariq\s*road|defence\s*karachi|saddar\s*karachi|ku\s*campus)\b|کراچی/i],
  ["Islamabad", /\b(islamabad|isb|f-6|f-7|f-8|f-9|f-10|f-11|g-9|g-10|g-11|i-8|i-10|blue\s*area|centaurus|nust|comsats|fast\s*islamabad|qau)\b|اسلام\s*آباد/i],
  ["Rawalpindi", /\b(rawalpindi|pindi|rwp|saddar\s*pindi|chaklala|bahria\s*town\s*pindi|satellite\s*town)\b|راولپنڈی/i],
  ["Faisalabad", /\b(faisalabad|fsd|lyallpur|d\s*ground|clock\s*tower\s*faisalabad)\b|فیصل\s*آباد/i],
  ["Peshawar", /\b(peshawar|psh|hayatabad|university\s*town\s*peshawar)\b|پشاور/i],
  ["Multan", /\b(multan|bzu|cantt\s*multan)\b|ملتان/i],
  ["Quetta", /\b(quetta|qta|sariab|jinnah\s*road\s*quetta)\b|کوئٹہ/i]
];

const ASSIST_QUESTIONS = {
  Wallet: {
    en: [
      "What bank, student, or metro cards (with initials/type only) are inside the wallet?",
      "Is there a specific cash note denomination, receipt, or photo inside?",
      "Approximately where and at what time was it last seen?"
    ],
    roman_ur: [
      "Wallet ke andar kaun sa bank card, student card ya metro card (bina pin/number ke) maujood hai?",
      "Andar koi khaas raseed, photo ya note kis qism ka tha?",
      "Yeh taqreeban kis waqt aur kis jagah ke qareeb gira ya mila tha?"
    ],
    ur: [
      "بٹوے کے اندر کون سا بینک، اسٹوڈنٹ یا میٹرو کارڈ موجود ہے؟",
      "کیا اندر کوئی خاص رسید، تصویر یا مخصوص چیز موجود تھی؟",
      "یہ آخری بار کس وقت اور کس مقام کے قریب دیکھا گیا تھا؟"
    ]
  },
  Mobile: {
    en: [
      "What is the lockscreen wallpaper or protective phone case colour/design?",
      "Are there any scratches, cracks, or stickers on the screen or back?",
      "Can you confirm the carrier/SIM slot setup or last 4 digits of IMEI in private chat?"
    ],
    roman_ur: [
      "Phone ke lockscreen wallpaper ya cover/case ka rang aur design kya hai?",
      "Screen ya back par koi scratch, crack ya sticker ki nishani hai?",
      "Kya aap private chat mein SIM network ya IMEI ke aakhri 4 hindse confirm kar sakte hain?"
    ],
    ur: [
      "موبائل کی لاک اسکرین وال پیپر یا کور کا رنگ اور ڈیزائن کیا ہے؟",
      "کیا اسکرین یا پچھلی طرف کوئی خراش، شگاف یا اسٹیکر ہے؟",
      "کیا آپ نجی چیٹ میں سم نیٹ ورک یا IMEI کے آخری 4 ہندسے بتا سکتے ہیں؟"
    ]
  },
  Keys: {
    en: [
      "How many keys are on the ring and what shapes/sizes are they?",
      "What does the keychain, fob, or tag look like?",
      "Which exact area or gate were you near at the time?"
    ],
    roman_ur: [
      "Chabi ke guchay mein kul kitni chabiyan hain aur unka size kaisa hai?",
      "Keychain ya tag ka rang aur design kaisa hai?",
      "Yeh kis gate, parking ya gali ke qareeb giri ya mili thin?"
    ],
    ur: [
      "چابیوں کے گچھے میں کل کتنی چابیاں ہیں؟",
      "کی چین یا ٹیگ کا رنگ اور شکل کیسی ہے؟",
      "یہ کس گیٹ، پارکنگ یا علاقے کے قریب ملی یا گم ہوئیں؟"
    ]
  },
  Documents: {
    en: [
      "What full name or institute name is printed on the documents (share privately in chat only)?",
      "What folder, envelope, or sleeve colour holds the papers?",
      "Roughly how many pages or certificates are included?"
    ],
    roman_ur: [
      "Documents par kaun sa naam ya idaray ka naam likha hai (sirf private chat mein batayein)?",
      "Kaghazat kis rang ki file, envelope ya folder mein hain?",
      "Is file mein taqreeban kitne documents ya certificates hain?"
    ],
    ur: [
      "دستاویزات پر کون سا نام یا ادارے کا نام درج ہے (صرف نجی چیٹ میں بتائیں)؟",
      "کاغذات کس رنگ کی فائل یا لفافے میں ہیں؟",
      "اس میں تقریباً کتنے کاغذات یا سرٹیفکیٹ شامل ہیں؟"
    ]
  },
  "ID Card": {
    en: [
      "What name and institute/office appears on the card (share privately only, never full CNIC publicly)?",
      "Is the card inside a lanyard, badge holder, or sleeve?",
      "Which area or transit stop was it lost or found near?"
    ],
    roman_ur: [
      "Card par naam aur idaray ka naam kya hai (sirf private chat mein share karein)?",
      "Kya card kisi lanyard, holder ya pouch ke andar tha?",
      "Yeh kis stop, gate ya ilaqay ke qareeb gira ya mila tha?"
    ],
    ur: [
      "کارڈ پر کون سا نام اور ادارہ درج ہے (صرف نجی چیٹ میں بتائیں)؟",
      "کیا کارڈ کسی ہولڈر یا پٹی کے ساتھ تھا؟",
      "یہ کس اسٹاپ یا علاقے کے قریب ملا یا گم ہوا؟"
    ]
  },
  Bag: {
    en: [
      "What items or notebooks are inside the main or front pockets?",
      "Are there any zippers broken, patches, badges, or keychains attached?",
      "What brand or interior lining colour does the bag have?"
    ],
    roman_ur: [
      "Bag ke main ya front pocket mein kaun si cheezein ya kitabein maujood hain?",
      "Kya bag par koi khaas badge, sticker, broken zip ya keychain laga hai?",
      "Bag ka brand ya andar ke kapray ka rang kya hai?"
    ],
    ur: [
      "بیگ کی بڑی یا سامنے والی جیب میں کون سی چیزیں یا کتابیں ہیں؟",
      "کیا بیگ پر کوئی خاص بیج، اسٹیکر یا ٹوٹی ہوئی زپ کی نشانی ہے؟",
      "بیگ کا برانڈ یا اندرونی استر کا رنگ کیا ہے؟"
    ]
  },
  Laptop: {
    en: [
      "What is the exact model, screen size, and sticker/scratch mark on the lid?",
      "Did it have a charger, mouse, sleeve, or bag with it?",
      "Can you confirm the desktop/login username privately in chat?"
    ],
    roman_ur: [
      "Laptop ka model, size aur dhakkan par koi sticker ya scratch hai?",
      "Kya iske saath charger, mouse ya sleeve/bag bhi tha?",
      "Kya aap private chat mein login username ya serial hint confirm kar sakte hain?"
    ],
    ur: [
      "لیپ ٹاپ کا ماڈل، سائز اور اوپر کوئی اسٹیکر یا خراش کی نشانی کیا ہے؟",
      "کیا اس کے ساتھ چارجر، ماؤس یا بیگ بھی تھا؟",
      "کیا آپ نجی چیٹ میں لاگ اِن نام کی تصدیق کر سکتے ہیں؟"
    ]
  },
  Default: {
    en: [
      "What unique mark, engraving, scratch, or accessory helps identify this item?",
      "Roughly what date and time was it lost or found?",
      "Are there any hidden items or details only the true owner would know?"
    ],
    roman_ur: [
      "Is cheez par kaun si khaas nishani, scratch ya alag pehchan hai?",
      "Yeh taqreeban kis tareekh aur waqt gumi ya mili thi?",
      "Kya koi aisi andarooni tafseel hai jo sirf asal malik ko maloom ho?"
    ],
    ur: [
      "اس چیز پر کون سی خاص نشانی یا پہچان موجود ہے؟",
      "یہ تقریباً کس تاریخ اور وقت گم ہوئی یا ملی تھی؟",
      "کیا کوئی ایسی اندرونی تفصیل ہے جو صرف اصل مالک جانتا ہو؟"
    ]
  }
};

function sanitizeAssistText(raw) {
  let out = String(raw || "").replace(/\s+/g, " ").trim();
  if (!out) return "";
  out = out.replace(/https?:\/\/\S+|www\.\S+/gi, "[link hidden]");
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email hidden]");
  out = out.replace(/\b\d{5}[-\s]?\d{7}[-\s]?\d\b/g, "[CNIC hidden]");
  out = out.replace(/(?:\+?92|0092|0)?[\s.-]*3\d{2}[\s.-]*\d{3}[\s.-]*\d{4}\b/g, "[phone hidden]");
  out = out.replace(/\b\d{9,15}\b/g, "[number hidden]");
  return out.replace(/\s+/g, " ").trim();
}

function detectAssistLanguage(text) {
  if (/[\u0600-\u06FF]/.test(text)) return "ur";
  if (/\b(mera|meri|mere|gaya|gayi|kho|gir|mila|mili|mil|hai|hain|mein|par|pe|ke|ki|ka|aur|wala|wali|cheez|reh|raha|rahi|pass|saath|chabi|batua|basta|kagaz|kaghaz)\b/i.test(text)) {
    return "roman_ur";
  }
  return "en";
}

function detectAssistCity(text) {
  for (const [city, re] of ASSIST_CITY_ALIASES) {
    if (re.test(text)) return city;
  }
  for (const [city] of PK_CITY_CENTERS) {
    if (new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) {
      return city;
    }
  }
  for (const city of ASSIST_EXTRA_CITIES) {
    if (new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) {
      return city;
    }
  }
  return "";
}

export function analyzeLostFoundQuery(rawQuery, requestedType = "") {
  const cleanQuery = sanitizeAssistText(rawQuery).slice(0, 600);
  const explicitType = ["LOST", "FOUND", "STOLEN"].includes(requestedType) ? requestedType : "";
  const lang = detectAssistLanguage(cleanQuery);

  let foundScore = 0;
  let lostScore = 0;
  let stolenScore = 0;
  if (/\b(found|picked\s*up|handed\s*over|discovered|mila|mili|mil\s*gaya|mil\s*gayi|para\s*hua|parha|uthaya)\b|ملا|ملی|مل\s*گیا|مل\s*گئی/i.test(cleanQuery)) {
    foundScore += 2;
  }
  if (/\b(stolen|theft|chori|snatched|chheen|loot|robbery|daketi|chor)\b|چوری|چھین/i.test(cleanQuery)) {
    stolenScore += 3;
  }
  if (/\b(lost|missing|misplaced|dropped|forgot|left\s*my|kho|kho\s*gaya|kho\s*gayi|gir\s*gaya|gir\s*gayi|gum|bhool|reh\s*gaya|reh\s*gayi)\b|گم|کھو|گر\s*گیا|بھول/i.test(cleanQuery)) {
    lostScore += 2;
  }
  const postType = explicitType || (stolenScore > foundScore && stolenScore >= lostScore ? "STOLEN" : foundScore > lostScore ? "FOUND" : "LOST");

  let category = "Other";
  for (const rule of ASSIST_CATEGORY_RULES) {
    if (rule.re.test(cleanQuery)) {
      category = rule.category;
      break;
    }
  }

  let brand = "";
  for (const candidate of ASSIST_BRANDS) {
    if (new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(cleanQuery)) {
      brand = candidate;
      break;
    }
  }

  let color = "";
  for (const [colorName, re] of ASSIST_COLORS) {
    if (re.test(cleanQuery)) {
      color = colorName;
      break;
    }
  }

  const city = detectAssistCity(cleanQuery);

  const titleParts = [
    postType === "FOUND" ? "Found" : postType === "STOLEN" ? "Stolen" : "Lost",
    color,
    brand,
    category === "Other" ? "Item" : category
  ].filter(Boolean);
  const suggestedTitle = `${titleParts.join(" ")}${city ? ` in ${city}` : ""}`.slice(0, 96);

  const itemDesc = [color, brand, category.toLowerCase()].filter(Boolean).join(" ") || "item";
  const whereText = city ? ` (${city})` : "";
  let replySummary = "";
  let safetyAdvice = "";

  if (lang === "ur") {
    replySummary = postType === "FOUND"
      ? `آپ کی تفصیل سے ${category}${whereText} کی ملی ہوئی پوسٹ کا ڈرافٹ تیار کر لیا گیا ہے۔ نیچے دیے گئے بٹن سے پوسٹ جمع کریں اور نجی چیٹ میں اصل مالک کی تصدیق کریں۔`
      : postType === "STOLEN"
        ? `آپ کی تفصیل سے ${category}${whereText} کی چوری/ڈکیتی الرٹ پوسٹ کا ڈرافٹ تیار ہے — فوری شائع کر کے واٹس ایپ اور فیس بک گروپس میں شیئر کریں۔`
        : `آپ کی تفصیل سے ${category}${whereText} کی گمشدہ پوسٹ کا ڈرافٹ تیار کر لیا گیا ہے۔ فوری پوسٹ شائع کریں اور کمیونٹی میں ملتی جلتی رپورٹس چیک کریں۔`;
    safetyAdvice = "کبھی بھی فون نمبر، شناختی کارڈ نمبر یا پیشگی رقم شیئر نہ کریں۔ چیز کی حوالگی دن کی روشنی میں کسی محفوظ عوامی مقام پر کریں۔";
  } else if (lang === "roman_ur") {
    replySummary = postType === "FOUND"
      ? `Aap ki tafseel se ${itemDesc}${whereText} ki FOUND post ka draft tayyar hai. Neeche diye gaye button se post publish karein aur private chat mein verification questions se asal malik confirm karein.`
      : postType === "STOLEN"
        ? `Aap ki tafseel se ${itemDesc}${whereText} ki STOLEN / CHORI alert post tayyar hai. Publish kar ke WhatsApp aur Facebook groups mein zaroor share karein.`
        : `Aap ki tafseel se ${itemDesc}${whereText} ki LOST post ka draft tayyar hai. Isay post karein aur neeche community ke live matches zaroor check karein.`;
    safetyAdvice = "Public post ya chat mein phone number, CNIC ya advance paise bilkul share na karein — hamesha kisi safe public jagah par handover karein.";
  } else {
    replySummary = postType === "FOUND"
      ? `Drafted a privacy-safe FOUND report for your ${itemDesc}${whereText}. Publish it with one click and confirm true ownership privately using the questions below.`
      : postType === "STOLEN"
        ? `Drafted a privacy-safe STOLEN / THEFT alert for your ${itemDesc}${whereText}. Publish it and share across WhatsApp & Facebook groups to alert your city.`
        : `Drafted a privacy-safe LOST report for your ${itemDesc}${whereText}. Submit it to alert nearby members and check any live matches below.`;
    safetyAdvice = "Never share phone numbers, CNIC details, or advance fees. Meet in a busy, well-lit public place during daytime to verify and hand over.";
  }

  const qBank = ASSIST_QUESTIONS[category] || ASSIST_QUESTIONS.Default;
  const verificationQuestions = (qBank[lang] || qBank.en).slice(0, 3);

  return {
    postType,
    category,
    suggestedTitle,
    brand,
    color,
    city,
    replySummary,
    verificationQuestions,
    safetyAdvice,
    sanitizedQuery: cleanQuery
  };
}

export const COMMUNITY_CATEGORIES = Object.freeze([
  "Suggested Changes",
  "Lost & Found",
  "Buy & Shop / Checkout",
  "Shops & Sellers",
  "Partners & Resellers",
  "Website Experience",
  "New Feature Idea",
  "Design & Ease of Use",
  "Bug / Issue"
]);

export function normalizeCommunityCategory(raw) {
  const cleaned = String(raw || "").replace(/\s+/g, " ").trim().toLowerCase();
  const match = COMMUNITY_CATEGORIES.find(cat => cat.toLowerCase() === cleaned);
  return match || "Suggested Changes";
}

export function formatCommunityAuthorName(profile, fallbackName = "") {
  const alias = String(profile?.publicAlias || "").replace(/\s+/g, " ").trim();
  if (alias && !alias.includes("@") && !/\d{4,}/.test(alias)) {
    return alias.slice(0, 32);
  }
  const raw = String(profile?.fullName || fallbackName || "").replace(/\s+/g, " ").trim();
  if (!raw || raw.includes("@") || /\d{5,}/.test(raw)) {
    return "Community Member";
  }
  const parts = raw.split(" ").filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0].slice(0, 20);
    const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
    return `${first} ${lastInitial}.`;
  }
  return parts[0].slice(0, 24);
}

export function sanitizeCommunityPostForMember(id, doc, viewerUid = "", toMsFn = v => Number(v || 0)) {
  const rawDisplay = String(doc?.authorDisplayName || "").replace(/\s+/g, " ").trim();
  const safeName = (rawDisplay && !rawDisplay.includes("@") && !/\d{5,}/.test(rawDisplay))
    ? rawDisplay.slice(0, 32)
    : formatCommunityAuthorName(null, doc?.authorFullName);
  const adminReply = String(doc?.adminReply || "").replace(/\s+/g, " ").trim().slice(0, 1000);
  const rawRating = Number(doc?.rating);
  const rating = Number.isInteger(rawRating) && rawRating >= 1 && rawRating <= 5 ? rawRating : null;
  return {
    id: String(id || ""),
    authorName: safeName,
    authorCity: String(doc?.authorCity || "Pakistan").replace(/\s+/g, " ").trim().slice(0, 60) || "Pakistan",
    authorBadge: doc?.accountStatus === "APPROVED" ? "Verified Member" : "New Member",
    category: normalizeCommunityCategory(doc?.category),
    rating,
    message: String(doc?.message || "").slice(0, 1200),
    status: doc?.status === "REPLIED" || adminReply ? "REPLIED" : "VISIBLE",
    adminReply,
    repliedByLabel: adminReply ? "Wapas Mila Admin" : "",
    createdAt: Number(toMsFn(doc?.createdAt) || 0),
    repliedAt: Number(toMsFn(doc?.repliedAt) || 0),
    isMine: Boolean(viewerUid && doc?.uid && doc.uid === viewerUid)
  };
}


