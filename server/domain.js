const STOP_WORDS = new Set([
  "a", "an", "and", "are", "for", "from", "in", "is", "it", "of", "on",
  "the", "to", "was", "with", "my", "i", "lost", "found", "item"
]);

function tokens(value) {
  return new Set(String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(word => word.length > 1 && !STOP_WORDS.has(word)));
}

function overlapScore(left, right) {
  const a = tokens(left), b = tokens(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / new Set([...a, ...b]).size;
}

function sameText(left, right) {
  return String(left || "").trim().toLowerCase() !== ""
    && String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();
}

function dateDistanceDays(left, right) {
  const a = Date.parse(String(left || ""));
  const b = Date.parse(String(right || ""));
  return Number.isFinite(a) && Number.isFinite(b)
    ? Math.abs(a - b) / 86400000
    : null;
}

export function scoreMatch(left, right) {
  if (!left || !right || left.postType === right.postType) return 0;
  const isOpposite = (left.postType === "FOUND") !== (right.postType === "FOUND");
  if (!isOpposite) return 0;

  let score = 0;
  if (sameText(left.category, right.category)) score += 22;
  if (sameText(left.cityName, right.cityName)) score += 18;
  if (sameText(left.province, right.province)) score += 8;
  if (sameText(left.color, right.color)) score += 12;

  score += Math.round(overlapScore(left.title, right.title) * 18);
  score += Math.round(overlapScore(left.description, right.description) * 10);
  score += Math.round(overlapScore(left.approximateLocation, right.approximateLocation) * 10);

  const days = dateDistanceDays(left.eventDate, right.eventDate);
  if (days !== null) {
    if (days <= 1) score += 10;
    else if (days <= 3) score += 7;
    else if (days <= 7) score += 4;
  }
  return Math.min(100, score);
}

export function resolveReturnParties(postId, post, chat, callerUid) {
  if (!post || !chat || !["FOUND", "LOST", "STOLEN"].includes(post.postType)
      || !Array.isArray(chat.participantIds) || chat.postId !== postId || chat.status !== "OPEN") return null;
  const ids = [...new Set(chat.participantIds)];
  if (ids.length !== 2 || !ids.includes(callerUid) || !ids.includes(post.ownerId)) return null;

  const otherId = ids.find(uid => uid !== post.ownerId);
  if (!otherId) return null;

  return post.postType === "FOUND"
    ? { ownerId: otherId, finderId: post.ownerId, participantIds: ids }
    : { ownerId: post.ownerId, finderId: otherId, participantIds: ids };
}

/**
 * Returns whether a post may be exposed through public listings and search.
 * A verified return is authoritative even while the original post remains
 * APPROVED in lost_found_posts. `now` is injectable to keep the rule testable.
 */
export function isPubliclyVisiblePost(post, returnRecord, now = Date.now()) {
  if (!post || post.status !== "APPROVED") return false;

  const expiry = post.expiryDate;
  const expiryMillis = typeof expiry?.toMillis === "function"
    ? expiry.toMillis()
    : expiry instanceof Date
      ? expiry.getTime()
      : typeof expiry === "number"
        ? expiry
        : NaN;

  return Number.isFinite(expiryMillis)
    && expiryMillis > now
    && returnRecord?.status !== "VERIFIED";
}

export function ownsNotification(notification, uid) {
  return !!notification && !!uid && notification.uid === uid;
}

export function matchesSavedSearch(search, post) {
  if (!search || !post) return false;
  if (search.postType && search.postType !== post.postType) return false;
  if (search.category && !sameText(search.category, post.category)) return false;
  if (search.cityName && !sameText(search.cityName, post.cityName)) return false;

  const query = String(search.query || "").trim();
  return !query || overlapScore(query, `${post.title || ""} ${post.description || ""} ${post.color || ""}`) > 0;
}
