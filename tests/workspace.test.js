import assert from "node:assert/strict";
import { test } from "node:test";
import { handleRequest, runEmailRetrySweep } from "../cloudflare-workers/app.js";
import {
  FirebaseRestError, FirestoreFieldValue, FirestoreTimestamp
} from "../cloudflare-workers/firebase-rest.js";
import {
  approvalEmail, emailDeliveryId, evaluateReviewEligibility, heroSummary,
  itemSnapshotFrom, REVIEW_LIMITS, shouldAttempt
} from "../cloudflare-workers/workspace-logic.js";
import { messageReceipt, totalUnread, unreadCount } from "../public/chat-receipts.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------------------
// A small stateful Firestore fake. Transactions use optimistic concurrency (version checks +
// retry), like the real service, so races between concurrent requests are exercised for real.
// ---------------------------------------------------------------------------
function clone(value) {
  if (value instanceof FirestoreTimestamp) return value;
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
  return value;
}
const ms = value => (value instanceof FirestoreTimestamp ? value.toMillis() : typeof value === "number" ? value : 0);

class FakeFirebase {
  constructor(env) {
    this.env = env;
    this.projectId = "demo-wapas-mila";
    this.docs = new Map();
    this.versions = new Map();
    this.tokens = new Map();
    this.files = new Map();
    this.fetchCalls = [];
    this.emailBehaviour = () => ({ status: 200, body: { id: "provider-msg-1" } });
    this.fetch = async (url, init) => {
      this.fetchCalls.push({ url: String(url), init });
      const behaviour = this.emailBehaviour(this.fetchCalls.length);
      return new Response(JSON.stringify(behaviour.body || {}), { status: behaviour.status });
    };
  }

  seed(path, fields) { this.#write(path, fields); return this; }
  get(path) { return this.docs.get(path); }
  list(collection) {
    return [...this.docs.entries()].filter(([path]) => this.#inCollection(path, collection));
  }
  #inCollection(path, collection) {
    return path.startsWith(`${collection}/`) && path.slice(collection.length + 1).indexOf("/") === -1;
  }
  #resolve(fields, base = {}) {
    const next = { ...base };
    for (const [key, value] of Object.entries(fields)) {
      if (value === FirestoreFieldValue.delete()) delete next[key];
      else if (value === FirestoreFieldValue.serverTimestamp()) next[key] = FirestoreTimestamp.now();
      else next[key] = clone(value);
    }
    return next;
  }
  #write(path, fields) {
    this.docs.set(path, fields);
    this.versions.set(path, (this.versions.get(path) || 0) + 1);
  }
  #doc(path) {
    return this.docs.has(path) ? { name: `projects/demo/databases/(default)/documents/${path}`, fields: clone(this.docs.get(path)) } : null;
  }

  async verifyIdToken(token) {
    const claims = this.tokens.get(token);
    if (!claims) throw new Error("invalid token");
    return claims;
  }
  async getUser(uid) { return { uid, emailVerified: true, disabled: false }; }
  async setCustomUserClaims() {}
  async revokeRefreshTokens() {}
  async getServiceAccessToken() { return "service-token"; }

  async getDocument(path) { return this.#doc(path); }
  async setDocument(path, fields, { merge = false } = {}) {
    this.#write(path, this.#resolve(fields, merge ? this.docs.get(path) || {} : {}));
  }
  async createDocument(path, fields) {
    if (this.docs.has(path)) throw new FirebaseRestError("create", 409, "ALREADY_EXISTS");
    this.#write(path, this.#resolve(fields));
  }
  async updateDocument(path, fields) {
    if (!this.docs.has(path)) throw new FirebaseRestError("update", 404, "NOT_FOUND");
    this.#write(path, this.#resolve(fields, this.docs.get(path)));
  }
  async deleteDocument(path) { this.docs.delete(path); this.versions.set(path, (this.versions.get(path) || 0) + 1); }
  async addDocument(collection, fields, { id = crypto.randomUUID() } = {}) {
    this.#write(`${collection}/${id}`, this.#resolve(fields));
    return id;
  }

  async queryCollection(collectionPath, { filters = [], orderBy = [], limit } = {}) {
    let rows = this.list(collectionPath).map(([path]) => this.#doc(path));
    for (const filter of filters) {
      rows = rows.filter(row => {
        const actual = row.fields[filter.field];
        if (filter.op === "GREATER_THAN") return ms(actual) > ms(filter.value);
        if (filter.op === "ARRAY_CONTAINS") return Array.isArray(actual) && actual.includes(filter.value);
        return actual === filter.value;
      });
    }
    for (const order of [...orderBy].reverse()) {
      rows.sort((a, b) => (ms(a.fields[order.field]) - ms(b.fields[order.field])) * (order.direction === "desc" ? -1 : 1));
    }
    return Number.isInteger(limit) ? rows.slice(0, limit) : rows;
  }

  async runTransaction(work, { maxAttempts = 5 } = {}) {
    for (let attempt = 1; ; attempt++) {
      const reads = new Map();
      const writes = [];
      const tx = {
        getDocument: async path => {
          reads.set(path, this.versions.get(path) || 0);
          return this.#doc(path);
        },
        set: (path, fields, options) => writes.push(["set", path, fields, options]),
        create: (path, fields) => writes.push(["create", path, fields]),
        update: (path, fields) => writes.push(["update", path, fields]),
        delete: path => writes.push(["delete", path])
      };
      const result = await work(tx);
      const conflict = [...reads].some(([path, version]) => (this.versions.get(path) || 0) !== version);
      if (conflict) {
        if (attempt >= maxAttempts) throw new FirebaseRestError("transaction", 409, "ABORTED");
        continue;
      }
      for (const [kind, path, fields, options] of writes) {
        if (kind === "create") {
          if (this.docs.has(path)) throw new FirebaseRestError("create", 409, "ALREADY_EXISTS");
          this.#write(path, this.#resolve(fields));
        } else if (kind === "set") {
          this.#write(path, this.#resolve(fields, options?.merge ? this.docs.get(path) || {} : {}));
        } else if (kind === "update") {
          if (!this.docs.has(path)) throw new FirebaseRestError("update", 404, "NOT_FOUND");
          this.#write(path, this.#resolve(fields, this.docs.get(path)));
        } else {
          this.docs.delete(path);
          this.versions.set(path, (this.versions.get(path) || 0) + 1);
        }
      }
      return result;
    }
  }

  async listStorageFiles(prefix) {
    return [...this.files.keys()].filter(name => name.startsWith(prefix)).map(name => ({ name }));
  }
  async getStorageMetadata(path) { return { name: path, contentType: "image/jpeg", size: 4 }; }
  async readStorageObject(path) {
    return { contentType: "image/jpeg", bytes: this.files.get(path) };
  }
  async createStorageSignedUrl() { return "https://storage.example/upload"; }
}

const now = Date.now();
const future = FirestoreTimestamp.fromMillis(now + 7 * DAY);

function buildWorld({ emailConfigured = true } = {}) {
  const env = {
    OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60",
    PUBLIC_SITE_URL: "https://wapasmila.test",
    ...(emailConfigured ? { EMAIL_API_KEY: "test-api-key", EMAIL_FROM: "Wapas Mila <no-reply@wapasmila.test>" } : {})
  };
  const db = new FakeFirebase(env);
  db.tokens.set("admin-token", { uid: "admin-1", email: "owner@example.test", email_verified: true, superAdmin: true, unlockUntil: now + HOUR });
  for (const [token, uid] of [["owner", "u-owner"], ["finder", "u-finder"], ["stranger", "u-stranger"], ["pending", "u-pending"]]) {
    db.tokens.set(`${token}-token`, { uid, email: `${uid}@example.test`, email_verified: true });
  }
  db.seed("website_settings/owner", { uid: "admin-1" });
  db.seed("website_settings/public", { registrationOpen: true });
  const user = (name, status, extra = {}) => ({
    fullName: name, email: `${name.toLowerCase().replace(/\W+/g, "")}@gmail.test`, status, cityName: "Lahore",
    province: "Punjab", warningCount: 0, monthlyStars: 0, verifiedReturns: 0, reputationScore: 100,
    createdAt: FirestoreTimestamp.fromMillis(now - 3 * DAY), ...extra
  });
  db.seed("users/u-owner", user("Olivia Owner", "APPROVED"));
  db.seed("users/u-finder", user("Felix Finder", "APPROVED"));
  db.seed("users/u-stranger", user("Sam Stranger", "APPROVED"));
  db.seed("users/u-pending", user("Pat <b>Pending</b>", "PENDING", { email: "pat.pending@gmail.test" }));
  db.seed("profile_cards/u-owner", { displayName: "Olivia Owner", photoPath: "profile-photos/u-owner/avatar.jpg" });
  db.seed("profile_cards/u-finder", { displayName: "Felix Finder", photoPath: "profile-photos/u-finder/avatar.jpg" });
  return { env, db };
}

async function call(world, method, path, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}-token`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await handleRequest(
    new Request(`https://worker.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    world.env, { adapter: world.db, rateLimit: false }
  );
  const type = response.headers.get("content-type") || "";
  return { status: response.status, body: type.includes("json") ? await response.json() : null, response };
}

function seedReturnableItem(db, { postId = "post-ret", status = "APPROVED" } = {}) {
  db.seed(`lost_found_posts/${postId}`, {
    postType: "FOUND", status, title: "Brown leather wallet", description: "Found near the central park gate.",
    category: "Wallet", brand: "", color: "Brown", cityName: "Lahore", province: "Punjab", country: "Pakistan",
    approximateLocation: "Central park gate", eventDate: "2026-12-01", ownerId: "u-finder", photoCount: 1,
    createdAt: FirestoreTimestamp.fromMillis(now - 2 * DAY), publishedAt: FirestoreTimestamp.fromMillis(now - 2 * DAY),
    expiryDate: future
  });
  db.seed(`lost_found_private/${postId}`, { ownerId: "u-finder", exactLocation: "Gate 3", privateClues: "Initials R.K." });
  db.seed(`chats/chat-${postId}`, {
    chatId: `chat-${postId}`, postId, postTitle: "Brown leather wallet", participantIds: ["u-owner", "u-finder"], status: "OPEN",
    createdAt: FirestoreTimestamp.now()
  });
  const confirmed = FirestoreTimestamp.now();
  db.seed(`returns/${postId}`, {
    postId, chatId: `chat-${postId}`, ownerId: "u-owner", finderId: "u-finder", participantIds: ["u-owner", "u-finder"],
    confirmations: { "u-owner": confirmed, "u-finder": confirmed }, status: "AWAITING_ADMIN", updatedAt: confirmed
  });
  db.files.set(`lost-found/u-finder/${postId}/0.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
}

// ===========================================================================
// 1. Pure logic
// ===========================================================================
test("review eligibility: pending only, one open request, 24h cooldown, lifetime cap", () => {
  assert.equal(evaluateReviewEligibility({ status: "PENDING", state: {}, now }).allowed, true);
  assert.equal(evaluateReviewEligibility({ status: "APPROVED", state: {}, now }).code, "NOT_PENDING");
  assert.equal(evaluateReviewEligibility({ status: "REJECTED", state: {}, now }).code, "NOT_PENDING");
  assert.equal(evaluateReviewEligibility({ status: "PENDING", state: { openRequestId: "r1" }, now }).code, "ALREADY_OPEN");
  const cooldown = evaluateReviewEligibility({ status: "PENDING", state: { lastRequestAtMs: now - HOUR, total: 1 }, now });
  assert.equal(cooldown.code, "COOLDOWN");
  assert.equal(cooldown.nextAllowedAt, now - HOUR + REVIEW_LIMITS.cooldownMs);
  assert.equal(evaluateReviewEligibility({ status: "PENDING", state: { lastRequestAtMs: now - 25 * HOUR, total: 1 }, now }).allowed, true);
  assert.equal(evaluateReviewEligibility({ status: "PENDING", state: { lastRequestAtMs: now - 30 * DAY, total: REVIEW_LIMITS.maxPerAccount }, now }).code, "LIMIT_REACHED");
});

test("approval e-mail escapes the member's name and includes the login link", () => {
  const mail = approvalEmail({ name: "Pat <script>alert(1)</script>", loginUrl: "https://wapasmila.test/login.html" });
  assert.match(mail.subject, /approved/i);
  assert.ok(mail.html.includes("&lt;script&gt;"));
  assert.ok(!mail.html.includes("<script>"));
  assert.ok(mail.html.includes("https://wapasmila.test/login.html"));
  assert.ok(mail.text.includes("https://wapasmila.test/login.html"));
  assert.ok(mail.text.includes("Hello Pat"));
  assert.throws(() => emailDeliveryId("approval", "bad/uid"));
  assert.equal(emailDeliveryId("approval", "abc_123"), "approval_abc_123");
});

test("a SENT delivery can never be attempted again, even when forced", () => {
  assert.equal(shouldAttempt({ status: "SENT" }, now, { force: true }).attempt, false);
  assert.equal(shouldAttempt({ status: "SENDING", leaseUntilMs: now + 1000 }, now, { force: true }).attempt, false);
  assert.equal(shouldAttempt({ status: "FAILED", attempts: 1, nextRetryAtMs: now + 1000 }, now).attempt, false);
  assert.equal(shouldAttempt({ status: "FAILED", attempts: 1, nextRetryAtMs: now + 1000 }, now, { force: true }).attempt, true);
  assert.equal(shouldAttempt({ status: "FAILED_PERMANENT", attempts: 1 }, now).attempt, false);
  assert.equal(shouldAttempt({ status: "FAILED", attempts: 5, nextRetryAtMs: 0 }, now).attempt, false);
  assert.equal(shouldAttempt({ status: "SENDING", leaseUntilMs: now - 1 }, now).attempt, true);
});

test("receipts move SENT -> DELIVERED -> READ and unread counts are safe", () => {
  const chat = { participantIds: ["a", "b"], lastDeliveredAt: {}, lastReadAt: {}, unread: { b: 2 } };
  const message = { senderId: "a", createdAt: FirestoreTimestamp.fromMillis(1000) };
  assert.equal(messageReceipt(message, "a", chat), "SENT");
  chat.lastDeliveredAt.b = FirestoreTimestamp.fromMillis(1500);
  assert.equal(messageReceipt(message, "a", chat), "DELIVERED");
  chat.lastReadAt.b = FirestoreTimestamp.fromMillis(2000);
  assert.equal(messageReceipt(message, "a", chat), "READ");
  assert.equal(messageReceipt(message, "b", chat), null, "receipts only apply to the sender's own messages");
  assert.equal(unreadCount(chat, "b"), 2);
  assert.equal(unreadCount(chat, "a"), 0);
  assert.equal(totalUnread([chat, { unread: { b: 3 } }], "b"), 5);
});

test("hero badge follows the existing ten-star rule and survives an approved prize", () => {
  assert.equal(heroSummary({ monthlyStars: 9 }).heroBadge, false);
  assert.equal(heroSummary({ monthlyStars: 9 }).starsToNextReward, 1);
  assert.equal(heroSummary({ monthlyStars: 10 }).heroBadge, true);
  assert.equal(heroSummary({ monthlyStars: 0, approvedPrizeCount: 1 }).heroBadge, true);
});

// ===========================================================================
// 2. Pending members: restricted access
// ===========================================================================
test("pending members and anonymous visitors are blocked server-side from every member feature", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  const memberRoutes = [
    ["GET", "/api/me/dashboard"],
    ["GET", "/api/me/chats"], ["GET", "/api/me/rewards"], ["GET", "/api/me/returned-items"],
    ["GET", "/api/saved-searches"], ["POST", "/api/chats", { postId: "post-ret" }],
    ["POST", "/api/chats/chat-post-ret/messages", { text: "hello" }], ["POST", "/api/chats/chat-post-ret/read", {}],
    ["POST", "/api/chats/chat-post-ret/block", {}]
  ];
  for (const [method, path, body] of memberRoutes) {
    const pending = await call(world, method, path, "pending", body);
    assert.equal(pending.status, 403, `pending user must be refused on ${method} ${path} (got ${pending.status})`);
    const anonymous = await call(world, method, path, null, body);
    assert.equal(anonymous.status, 401, `anonymous must be refused on ${method} ${path} (got ${anonymous.status})`);
  }
  const publicListing = await call(world, "GET", "/api/public/posts", null);
  assert.equal(publicListing.status, 200);
  assert.equal(publicListing.body.posts[0].ownerId, undefined, "public listing must not expose ownerId");
  assert.equal(publicListing.body.posts[0].ownerEmail, undefined, "public listing must not expose ownerEmail");
  assert.equal(world.db.get("chats/chat-post-ret").unread, undefined, "a refused request must change nothing");
});

test("approved members can use the privacy-safe item listing", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  const listing = await call(world, "GET", "/api/public/posts", "stranger");
  assert.equal(listing.status, 200);
  assert.deepEqual(listing.body.posts.map(post => post.id), ["post-ret"]);
  const detail = await call(world, "GET", "/api/public/posts/post-ret", "stranger");
  assert.equal(detail.status, 200);
});

// ===========================================================================
// 3. Request account review
// ===========================================================================
test("pending member can request a review; limits stop spam; Admin replies and member is notified", async () => {
  const world = buildWorld();

  const status = await call(world, "GET", "/api/account/status", "pending");
  assert.equal(status.status, 200);
  assert.equal(status.body.account.status, "PENDING");
  assert.equal(status.body.account.email, "u-pending@example.test");
  assert.equal(status.body.review.canRequest, true);
  assert.ok(status.body.account.submittedAt > 0);

  const tooLong = await call(world, "POST", "/api/account/review-requests", "pending", { message: "x".repeat(501) });
  assert.equal(tooLong.status, 400);
  const link = await call(world, "POST", "/api/account/review-requests", "pending", { message: "see https://spam.example now" });
  assert.equal(link.status, 400);
  assert.equal(world.db.list("account_review_requests").length, 0);

  const created = await call(world, "POST", "/api/account/review-requests", "pending", { message: "Hello, please review my account." });
  assert.equal(created.status, 201);
  const requestId = created.body.id;
  const stored = world.db.get(`account_review_requests/${requestId}`);
  assert.equal(stored.uid, "u-pending");
  assert.equal(stored.status, "OPEN");
  assert.equal(stored.message, "Hello, please review my account.");
  assert.ok(stored.createdAt instanceof FirestoreTimestamp);

  const duplicate = await call(world, "POST", "/api/account/review-requests", "pending", {});
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "ALREADY_OPEN");

  const adminList = await call(world, "GET", "/api/admin/review-requests", "admin");
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.requests[0].id, requestId);
  assert.equal(adminList.body.requests[0].fullName, "Pat <b>Pending</b>");

  assert.equal((await call(world, "POST", `/api/admin/review-requests/${requestId}/reply`, "pending", { status: "IN_REVIEW", message: "x" })).status, 403);
  assert.equal((await call(world, "POST", `/api/admin/review-requests/${requestId}/reply`, "admin", { status: "BOGUS", message: "x" })).status, 400);
  assert.equal((await call(world, "POST", `/api/admin/review-requests/${requestId}/reply`, "admin", { status: "IN_REVIEW" })).status, 400);

  const reply = await call(world, "POST", `/api/admin/review-requests/${requestId}/reply`, "admin", { status: "IN_REVIEW", message: "We are checking your details." });
  assert.equal(reply.status, 200);
  const notification = world.db.list("notifications").map(([, doc]) => doc).find(doc => doc.type === "REVIEW_REPLY");
  assert.ok(notification, "member must be notified of the Admin reply");
  assert.equal(notification.uid, "u-pending");

  const after = await call(world, "GET", "/api/account/status", "pending");
  const view = after.body.review.requests[0];
  assert.equal(view.status, "IN_REVIEW");
  assert.equal(view.replies[0].message, "We are checking your details.");
  assert.ok(!JSON.stringify(after.body).includes("admin-1"), "Admin identity must not be exposed to members");
  assert.ok(!JSON.stringify(after.body).includes("owner@example.test"), "Admin e-mail must not be exposed to members");
  assert.equal(after.body.review.canRequest, false);

  await call(world, "POST", `/api/admin/review-requests/${requestId}/reply`, "admin", { status: "RESOLVED", message: "Thanks - please wait for the decision." });
  const cooling = await call(world, "POST", "/api/account/review-requests", "pending", {});
  assert.equal(cooling.status, 429, "a new request within 24 hours must be refused");
  assert.equal(cooling.body.code, "COOLDOWN");
  assert.ok(cooling.response.headers.get("retry-after"));

  const approvedMember = await call(world, "POST", "/api/account/review-requests", "owner", {});
  assert.equal(approvedMember.status, 409, "only pending members may send review requests");
});

test("simultaneous review submissions create exactly one request", async () => {
  const world = buildWorld();
  const results = await Promise.all([1, 2, 3].map(() => call(world, "POST", "/api/account/review-requests", "pending", { message: "Please review." })));
  assert.equal(results.filter(result => result.status === 201).length, 1);
  assert.equal(world.db.list("account_review_requests").length, 1);
});

// ===========================================================================
// 4. Approval e-mail
// ===========================================================================
test("approving a member sends exactly one approval e-mail to their registered address", async () => {
  const world = buildWorld();
  const created = await call(world, "POST", "/api/account/review-requests", "pending", { message: "please" });
  const approved = await call(world, "POST", "/api/admin/users/u-pending/approve", "admin");
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, "APPROVED");
  assert.equal(approved.body.email.status, "SENT");

  assert.equal(world.db.fetchCalls.length, 1);
  const sent = world.db.fetchCalls[0];
  assert.equal(sent.url, "https://api.resend.com/emails");
  assert.equal(sent.init.headers.authorization, "Bearer test-api-key");
  assert.equal(sent.init.headers["idempotency-key"], "approval_u-pending");
  const payload = JSON.parse(sent.init.body);
  assert.deepEqual(payload.to, ["pat.pending@gmail.test"]);
  assert.equal(payload.from, "Wapas Mila <no-reply@wapasmila.test>");
  assert.match(payload.subject, /approved/i);
  assert.ok(payload.html.includes("Pat &lt;b&gt;Pending&lt;/b&gt;"));
  assert.ok(payload.text.includes("https://wapasmila.test/login.html"));

  const delivery = world.db.get("email_deliveries/approval_u-pending");
  assert.equal(delivery.status, "SENT");
  assert.equal(delivery.attempts, 1);
  assert.equal(delivery.providerMessageId, "provider-msg-1");
  assert.ok(!JSON.stringify(delivery).includes("test-api-key"), "the API key must never be stored");

  assert.equal(world.db.get(`account_review_requests/${created.body.id}`).status, "RESOLVED", "approval closes the open review request");
  const approvedNotice = world.db.get("notifications/approved_u-pending");
  assert.equal(approvedNotice.uid, "u-pending");

  // Reject, then approve again: the member must NOT receive a second e-mail.
  await call(world, "POST", "/api/admin/users/u-pending/block", "admin");
  await call(world, "POST", "/api/admin/users/u-pending/unblock", "admin");
  world.db.seed("users/u-pending", { ...world.db.get("users/u-pending"), status: "REJECTED" });
  const again = await call(world, "POST", "/api/admin/users/u-pending/approve", "admin");
  assert.equal(again.status, 200);
  assert.equal(again.body.email.status, "SENT");
  assert.equal(again.body.email.skipped, "ALREADY_SENT");
  assert.equal(world.db.fetchCalls.length, 1, "duplicate approval e-mail must be prevented");
});

test("concurrent send attempts for one delivery send only one e-mail", async () => {
  const world = buildWorld();
  world.db.seed("users/u-pending", { ...world.db.get("users/u-pending") });
  world.db.seed("email_deliveries/approval_u-pending", {
    kind: "APPROVAL", uid: "u-pending", to: "pat.pending@gmail.test", recipientName: "Pat", status: "FAILED",
    attempts: 1, createdAt: FirestoreTimestamp.now(), updatedAt: FirestoreTimestamp.now()
  });
  const results = await Promise.all([
    call(world, "POST", "/api/admin/email-deliveries/approval_u-pending/retry", "admin"),
    call(world, "POST", "/api/admin/email-deliveries/approval_u-pending/retry", "admin")
  ]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.equal(world.db.fetchCalls.length, 1);
  const third = await call(world, "POST", "/api/admin/email-deliveries/approval_u-pending/retry", "admin");
  assert.equal(third.body.skipped, "ALREADY_SENT");
  assert.equal(world.db.fetchCalls.length, 1);
});

test("a failed e-mail never blocks the approval, is tracked, and is retried safely", async () => {
  const world = buildWorld();
  world.db.emailBehaviour = () => ({ status: 503, body: {} });
  const approved = await call(world, "POST", "/api/admin/users/u-pending/approve", "admin");
  assert.equal(approved.status, 200, "approval must succeed even when e-mail fails");
  assert.equal(world.db.get("users/u-pending").status, "APPROVED");
  assert.equal(approved.body.email.status, "FAILED");
  let delivery = world.db.get("email_deliveries/approval_u-pending");
  assert.equal(delivery.status, "FAILED");
  assert.equal(delivery.lastError, "HTTP_503");
  assert.equal(delivery.attempts, 1);
  assert.ok(ms(delivery.nextRetryAt) > Date.now(), "a retry time must be scheduled");

  const early = await runEmailRetrySweep(world.env, { adapter: world.db });
  assert.equal(early.attempted, 0, "a not-yet-due retry must be left alone");
  assert.equal(world.db.fetchCalls.length, 1);

  world.db.emailBehaviour = () => ({ status: 200, body: { id: "second" } });
  world.db.seed("email_deliveries/approval_u-pending", { ...delivery, nextRetryAt: FirestoreTimestamp.fromMillis(Date.now() - 1000) });
  const sweep = await runEmailRetrySweep(world.env, { adapter: world.db });
  assert.equal(sweep.sent, 1);
  delivery = world.db.get("email_deliveries/approval_u-pending");
  assert.equal(delivery.status, "SENT");
  assert.equal(delivery.attempts, 2);
  assert.equal(delivery.lastError, undefined);

  const noRepeat = await runEmailRetrySweep(world.env, { adapter: world.db });
  assert.equal(noRepeat.attempted, 0);
  assert.equal(world.db.fetchCalls.length, 2);
});

test("a permanent provider rejection stops retrying; missing e-mail setup is recorded and retried later", async () => {
  const rejected = buildWorld();
  rejected.db.emailBehaviour = () => ({ status: 422, body: {} });
  await call(rejected, "POST", "/api/admin/users/u-pending/approve", "admin");
  assert.equal(rejected.db.get("email_deliveries/approval_u-pending").status, "FAILED_PERMANENT");
  assert.equal((await runEmailRetrySweep(rejected.env, { adapter: rejected.db })).attempted, 0);

  const unconfigured = buildWorld({ emailConfigured: false });
  const approved = await call(unconfigured, "POST", "/api/admin/users/u-pending/approve", "admin");
  assert.equal(approved.status, 200);
  assert.equal(approved.body.email.status, "NOT_CONFIGURED");
  assert.equal(unconfigured.db.fetchCalls.length, 0, "nothing may be sent without a configured provider");
  assert.equal(unconfigured.db.get("email_deliveries/approval_u-pending").attempts, 0);
  // Operator later configures the provider; the sweep then delivers.
  Object.assign(unconfigured.env, { EMAIL_API_KEY: "k", EMAIL_FROM: "Wapas Mila <a@wapasmila.test>" });
  unconfigured.db.seed("email_deliveries/approval_u-pending", {
    ...unconfigured.db.get("email_deliveries/approval_u-pending"), nextRetryAt: FirestoreTimestamp.fromMillis(Date.now() - 1000)
  });
  assert.equal((await runEmailRetrySweep(unconfigured.env, { adapter: unconfigured.db })).sent, 1);
});

test("only the Admin can list or retry e-mail deliveries", async () => {
  const world = buildWorld();
  assert.equal((await call(world, "GET", "/api/admin/email-deliveries", "owner")).status, 403);
  assert.equal((await call(world, "POST", "/api/admin/email-deliveries/approval_u-pending/retry", "owner")).status, 403);
  assert.equal((await call(world, "POST", "/api/admin/email-deliveries/approval_u-pending/mark-handled", "owner")).status, 403);
  assert.equal((await call(world, "POST", "/api/admin/email-deliveries/retry-all", "owner")).status, 403);
  assert.equal((await call(world, "GET", "/api/admin/email-deliveries", null)).status, 401);
  await call(world, "POST", "/api/admin/users/u-pending/approve", "admin");
  const list = await call(world, "GET", "/api/admin/email-deliveries", "admin");
  assert.equal(list.body.deliveries[0].status, "SENT");
  assert.equal(list.body.deliveries[0].to, "pat.pending@gmail.test");
  assert.equal(list.body.emailConfig.configured, true);
  assert.equal(list.body.emailConfig.provider, "RESEND");

  // When email provider is not configured, admin can inspect missing config & mark pending records as handled manually
  const unconfigured = buildWorld({ emailConfigured: false });
  await call(unconfigured, "POST", "/api/admin/users/u-pending/approve", "admin");
  const unconfList = await call(unconfigured, "GET", "/api/admin/email-deliveries", "admin");
  assert.equal(unconfList.body.emailConfig.configured, false);
  assert.ok(unconfList.body.emailConfig.missing.includes("EMAIL_API_KEY"));

  const batchBlocked = await call(unconfigured, "POST", "/api/admin/email-deliveries/retry-all", "admin");
  assert.equal(batchBlocked.status, 400);

  const handled = await call(unconfigured, "POST", "/api/admin/email-deliveries/approval_u-pending/mark-handled", "admin", { notifyInApp: true });
  assert.equal(handled.status, 200);
  assert.equal(handled.body.status, "HANDLED_MANUALLY");
  assert.equal(unconfigured.db.get("email_deliveries/approval_u-pending").status, "HANDLED_MANUALLY");
  assert.equal((await runEmailRetrySweep(unconfigured.env, { adapter: unconfigured.db })).attempted, 0);
});

test("RESEND_API_KEY alias, Bearer/quote normalization, test email, and retry lastError work cleanly", async () => {
  const world = buildWorld({ emailConfigured: false });
  world.env.RESEND_API_KEY = '  "Bearer re_alias_test_key"  ';
  world.env.EMAIL_FROM = "Wapas Mila <noreply@wapasmila.store>";

  assert.equal((await call(world, "POST", "/api/admin/email-deliveries/test", "owner")).status, 403);
  const testOk = await call(world, "POST", "/api/admin/email-deliveries/test", "admin");
  assert.equal(testOk.status, 200);
  assert.equal(testOk.body.emailConfig.configured, true);
  assert.equal(testOk.body.emailConfig.providerSource, "RESEND_API_KEY");
  assert.equal(world.db.fetchCalls[0].init.headers.authorization, "Bearer re_alias_test_key");

  world.db.emailBehaviour = () => ({ status: 403, body: {} });
  await call(world, "POST", "/api/admin/users/u-pending/approve", "admin");
  const retryRes = await call(world, "POST", "/api/admin/email-deliveries/approval_u-pending/retry", "admin");
  assert.equal(retryRes.status, 200);
  assert.equal(retryRes.body.status, "FAILED_PERMANENT");
  assert.equal(retryRes.body.lastError, "HTTP_403");
});

// ===========================================================================
// 5. Returned items
// ===========================================================================
test("a verified return closes the listing, keeps the full record, and awards exactly one reward", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);

  const before = await call(world, "GET", "/api/public/posts", "stranger");
  assert.deepEqual(before.body.posts.map(post => post.id), ["post-ret"]);
  assert.equal((await call(world, "GET", "/api/public/posts/post-ret/photos/0", null)).status, 200);

  const verified = await call(world, "POST", "/api/admin/returns/post-ret/verify", "admin");
  assert.equal(verified.status, 200, JSON.stringify(verified.body));

  // --- never public again: status AND every public path
  const post = world.db.get("lost_found_posts/post-ret");
  assert.equal(post.status, "RETURNED");
  assert.ok(post.returnedAt instanceof FirestoreTimestamp);
  assert.equal(post.statusBeforeReturn, "APPROVED");
  assert.deepEqual((await call(world, "GET", "/api/public/posts", "stranger")).body.posts, []);
  assert.equal((await call(world, "GET", "/api/public/posts/post-ret", "stranger")).status, 404);
  assert.equal((await call(world, "GET", "/api/public/posts/post-ret/photos/0", null)).status, 404);
  assert.equal((await call(world, "GET", "/api/public/posts/post-ret/photos/0", "stranger")).status, 404);
  assert.equal((await call(world, "POST", "/api/chats", "stranger", { postId: "post-ret" })).status, 404, "no new chats on a returned item");
  assert.equal((await call(world, "GET", "/api/posts/post-ret/matches", "finder")).status, 404);
  const dashboard = await call(world, "GET", "/api/me/dashboard", "stranger");
  assert.deepEqual(dashboard.body.gallery, [], "returned items are not in the gallery");

  // --- but nothing was deleted
  assert.equal(post.title, "Brown leather wallet");
  assert.equal(post.description, "Found near the central park gate.");
  assert.equal(post.cityName, "Lahore");
  assert.equal(post.eventDate, "2026-12-01");
  assert.equal(post.ownerId, "u-finder");
  assert.equal(post.photoCount, 1);
  assert.ok(world.db.get("lost_found_private/post-ret"), "private data must be preserved");
  assert.ok(world.db.files.has("lost-found/u-finder/post-ret/0.jpg"), "original photo must be preserved");
  assert.ok(world.db.get("chats/chat-post-ret"), "conversation must be preserved");
  const record = world.db.get("returns/post-ret");
  assert.equal(record.status, "VERIFIED");
  assert.equal(record.itemSnapshot.title, "Brown leather wallet");
  assert.equal(record.itemSnapshot.postOwnerId, "u-finder");
  assert.equal(record.verifiedBy, "admin-1");

  // --- the original item id and the audit trail are kept
  assert.ok(world.db.list("admin_logs").some(([, log]) => log.action === "RETURN_VERIFIED" && log.targetId === "post-ret"));

  // --- reward exactly once
  const finder = world.db.get("users/u-finder");
  assert.equal(finder.verifiedReturns, 1);
  assert.equal(finder.monthlyStars, 1);
  assert.equal(world.db.list("reward_history").length, 1);
  assert.equal(world.db.list("certificates").length, 1);
  const again = await call(world, "POST", "/api/admin/returns/post-ret/verify", "admin");
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadyVerified, true);
  assert.equal(world.db.get("users/u-finder").monthlyStars, 1, "a repeat verification must not add another star");
  assert.equal(world.db.list("reward_history").length, 1);
  assert.equal(world.db.list("certificates").length, 1);
});

test("concurrent verification of the same return still awards one star", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  const results = await Promise.all([
    call(world, "POST", "/api/admin/returns/post-ret/verify", "admin"),
    call(world, "POST", "/api/admin/returns/post-ret/verify", "admin"),
    call(world, "POST", "/api/admin/returns/post-ret/verify", "admin")
  ]);
  assert.ok(results.every(result => [200, 409].includes(result.status)), results.map(result => result.status).join());
  assert.equal(world.db.get("users/u-finder").monthlyStars, 1);
  assert.equal(world.db.list("reward_history").length, 1);
});

test("an already-expired post can still be returned and is closed as RETURNED", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db, { postId: "post-old", status: "EXPIRED" });
  const verified = await call(world, "POST", "/api/admin/returns/post-old/verify", "admin");
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(world.db.get("lost_found_posts/post-old").status, "RETURNED");
  assert.equal(world.db.get("lost_found_posts/post-old").statusBeforeReturn, "EXPIRED");
});

test("returned history is private: only the two participants and Admin can see it", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  await call(world, "POST", "/api/admin/returns/post-ret/verify", "admin");

  const owner = await call(world, "GET", "/api/me/returned-items", "owner");
  assert.equal(owner.status, 200);
  assert.equal(owner.body.items.length, 1);
  const item = owner.body.items[0];
  assert.equal(item.id, "post-ret");
  assert.equal(item.badge, "Returned");
  assert.equal(item.status, "RETURNED");
  assert.equal(item.role, "OWNER");
  assert.equal(item.title, "Brown leather wallet");
  assert.equal(item.cityName, "Lahore");
  assert.equal(item.counterpartName, "Felix Finder");
  assert.ok(item.returnedAt > 0);
  const serialized = JSON.stringify(owner.body);
  for (const secret of ["gmail.test", "Gate 3", "Initials R.K.", "u-finder@example.test"]) {
    assert.ok(!serialized.includes(secret), `member history must not leak "${secret}"`);
  }

  const finder = await call(world, "GET", "/api/me/returned-items", "finder");
  assert.equal(finder.body.items[0].role, "FINDER");
  assert.equal(finder.body.items[0].counterpartName, "Olivia Owner");
  assert.equal(finder.body.items[0].certificateId, "post-ret");

  const stranger = await call(world, "GET", "/api/me/returned-items", "stranger");
  assert.deepEqual(stranger.body.items, []);
  assert.equal((await call(world, "GET", "/api/me/returned-items", "pending")).status, 403);

  assert.equal((await call(world, "GET", "/api/me/returned-items/post-ret/photos/0", "owner")).status, 200);
  assert.equal((await call(world, "GET", "/api/me/returned-items/post-ret/photos/0", "finder")).status, 200);
  assert.equal((await call(world, "GET", "/api/me/returned-items/post-ret/photos/0", "stranger")).status, 404);
  assert.equal((await call(world, "GET", "/api/me/returned-items/post-ret/photos/0", null)).status, 401);

  assert.equal((await call(world, "GET", "/api/admin/returned-items", "owner")).status, 403);
  const admin = await call(world, "GET", "/api/admin/returned-items", "admin");
  assert.equal(admin.status, 200);
  assert.equal(admin.body.items[0].id, "post-ret");
  assert.equal(admin.body.items[0].ownerName, "Olivia Owner");
  assert.equal(admin.body.items[0].finderName, "Felix Finder");
  assert.equal(admin.body.items[0].stillPublic, false);
  assert.equal(admin.body.items[0].snapshotPreserved, true);
  assert.equal((await call(world, "GET", "/api/admin/returned-items/post-ret/photos/0", "admin")).status, 200);
  assert.equal((await call(world, "GET", "/api/admin/returned-items/post-ret/photos/0", "owner")).status, 403);
});

test("a returned record cannot be edited, restored or extended back into a public listing", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  await call(world, "POST", "/api/admin/returns/post-ret/verify", "admin");
  const edit = await call(world, "POST", "/api/admin/posts/post-ret/edit", "admin", {
    title: "Changed title here", description: "Changed description text.", category: "Wallet", cityName: "Lahore",
    province: "Punjab", approximateLocation: "Somewhere nearby", eventDate: "2026-12-01", postType: "FOUND"
  });
  assert.equal(edit.status, 409);
  assert.equal((await call(world, "POST", "/api/admin/posts/post-ret/restore", "admin")).status, 409);
  assert.equal((await call(world, "POST", "/api/admin/posts/post-ret/remove", "admin")).status, 409);
  assert.equal((await call(world, "POST", "/api/admin/posts/post-ret/extend", "admin", { days: 30 })).status, 409);
  assert.equal(world.db.get("lost_found_posts/post-ret").status, "RETURNED");
  assert.equal(world.db.get("lost_found_posts/post-ret").title, "Brown leather wallet");
});

test("a post carrying returnedAt stays hidden even if its status was never migrated", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  world.db.seed("lost_found_posts/post-ret", { ...world.db.get("lost_found_posts/post-ret"), returnedAt: FirestoreTimestamp.now() });
  assert.deepEqual((await call(world, "GET", "/api/public/posts", "stranger")).body.posts, []);
  assert.equal((await call(world, "GET", "/api/public/posts/post-ret", "stranger")).status, 404);
});

test("reconcile closes legacy verified returns exactly once and keeps them private", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  world.db.seed("returns/post-ret", { ...world.db.get("returns/post-ret"), status: "VERIFIED", verifiedAt: FirestoreTimestamp.now(), verifiedBy: "admin-1" });
  assert.equal((await call(world, "GET", "/api/public/posts", "stranger")).body.posts.length, 1, "legacy data is still public before reconcile");
  assert.equal((await call(world, "POST", "/api/admin/returns/reconcile", "owner")).status, 403);
  const first = await call(world, "POST", "/api/admin/returns/reconcile", "admin");
  assert.equal(first.body.closed, 1);
  assert.equal((await call(world, "GET", "/api/public/posts", "stranger")).body.posts.length, 0);
  assert.equal(world.db.get("lost_found_posts/post-ret").status, "RETURNED");
  assert.equal(world.db.get("returns/post-ret").itemSnapshot.title, "Brown leather wallet");
  const second = await call(world, "POST", "/api/admin/returns/reconcile", "admin");
  assert.equal(second.body.closed, 0);
  assert.equal(second.body.alreadyReturned, 1);
});

// ===========================================================================
// 6. Private chat
// ===========================================================================
test("chat tracks unread counts and sent/delivered/read receipts", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  const chatId = "chat-post-ret";
  const sent = await call(world, "POST", `/api/chats/${chatId}/messages`, "owner", { text: "Hello, that wallet may be mine." });
  assert.equal(sent.status, 200);
  let chat = world.db.get(`chats/${chatId}`);
  assert.equal(unreadCount(chat, "u-finder"), 1);
  assert.equal(unreadCount(chat, "u-owner"), 0);
  assert.equal(chat.lastMessagePreview, "Hello, that wallet may be mine.");
  const message = [...world.db.list(`chats/${chatId}/messages`)].map(([, doc]) => doc)[0];
  assert.equal(messageReceipt(message, "u-owner", chat), "SENT");

  const notice = world.db.list("notifications").map(([, doc]) => doc).find(doc => doc.type === "NEW_MESSAGE");
  assert.equal(notice.uid, "u-finder");
  await call(world, "POST", `/api/chats/${chatId}/messages`, "owner", { text: "Second message." });
  assert.equal(world.db.list("notifications").filter(([, doc]) => doc.type === "NEW_MESSAGE").length, 1, "one rolling notification per chat");
  assert.equal(unreadCount(world.db.get(`chats/${chatId}`), "u-finder"), 2);

  const list = await call(world, "GET", "/api/me/chats", "finder");
  assert.equal(list.status, 200);
  const conversation = list.body.conversations[0];
  assert.equal(conversation.unread, 2);
  assert.equal(conversation.displayName, "Olivia Owner");
  assert.equal(conversation.photoPath, "profile-photos/u-owner/avatar.jpg");
  chat = world.db.get(`chats/${chatId}`);
  assert.equal(messageReceipt(message, "u-owner", chat), "DELIVERED", "listing conversations marks them delivered");
  assert.equal(unreadCount(chat, "u-finder"), 2, "delivered is not read");

  assert.equal((await call(world, "POST", `/api/chats/${chatId}/read`, "stranger", {})).status, 403);
  assert.equal((await call(world, "POST", `/api/chats/${chatId}/read`, "finder", {})).status, 200);
  chat = world.db.get(`chats/${chatId}`);
  assert.equal(messageReceipt(message, "u-owner", chat), "READ");
  assert.equal(unreadCount(chat, "u-finder"), 0);
  assert.equal((await call(world, "GET", "/api/me/dashboard", "finder")).body.stats.unreadMessages, 0);
});

test("blocking stops messages in both directions and can be undone", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  const chatId = "chat-post-ret";
  assert.equal((await call(world, "POST", `/api/chats/${chatId}/block`, "stranger", {})).status, 403);
  const blocked = await call(world, "POST", `/api/chats/${chatId}/block`, "finder", { blocked: true });
  assert.equal(blocked.body.blocked, true);
  assert.ok(world.db.get("user_blocks/u-finder__u-owner"));
  assert.equal((await call(world, "POST", `/api/chats/${chatId}/messages`, "owner", { text: "Hi" })).status, 403);
  assert.equal((await call(world, "POST", `/api/chats/${chatId}/messages`, "finder", { text: "Hi" })).status, 403);
  const summary = (await call(world, "GET", "/api/me/chats", "finder")).body.conversations[0];
  assert.equal(summary.blockedByMe, true);
  assert.equal((await call(world, "GET", "/api/me/chats", "owner")).body.conversations[0].blockedByMe, false);
  await call(world, "POST", `/api/chats/${chatId}/block`, "finder", { blocked: false });
  assert.equal((await call(world, "POST", `/api/chats/${chatId}/messages`, "owner", { text: "Hi again" })).status, 200);
  assert.equal((await call(world, "POST", `/api/chats/${chatId}/report`, "owner", { reason: "This person is being rude." })).status, 200);
  assert.equal(world.db.list("reports").length, 1);
});

test("existing three-warning moderation is preserved and repeated violations reach the Admin queue", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  const chatId = "chat-post-ret";
  for (const [index, text] of ["call me on 0300 1234567", "my whatsapp is on", "email me at x@y.com"].entries()) {
    const response = await call(world, "POST", `/api/chats/${chatId}/messages`, "owner", { text });
    assert.equal(response.status, 400);
    assert.match(response.body.error, new RegExp(`Warning ${index + 1}`));
  }
  const profile = world.db.get("users/u-owner");
  assert.equal(profile.warningCount, 3);
  assert.ok(ms(profile.accountRestrictedUntil) > Date.now());
  assert.equal(world.db.list("warnings").length, 3);
  assert.equal(world.db.list(`chats/${chatId}/messages`).length, 0, "blocked messages are never stored");
  const report = world.db.list("reports").map(([, doc]) => doc).find(doc => doc.targetType === "user");
  assert.equal(report.targetId, "u-owner");
  assert.equal(report.status, "OPEN");
  const history = await call(world, "GET", "/api/admin/warnings?uid=u-owner", "admin");
  assert.equal(history.body.warnings.length, 3);
  assert.equal(history.body.warnings[0].fullName, "Olivia Owner");
  assert.equal(history.body.warnings[0].warningCount, 3);
  assert.equal((await call(world, "GET", "/api/admin/warnings", "owner")).status, 403);
  // restricted accounts lose member access (existing behaviour)
  assert.equal((await call(world, "GET", "/api/me/dashboard", "owner")).status, 403);
});

// ===========================================================================
// 7. Dashboard + rewards use real data
// ===========================================================================
test("the dashboard and rewards report real stored numbers", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  seedReturnableItem(world.db, { postId: "post-live" });
  world.db.seed("returns/post-live", { ...world.db.get("returns/post-live"), status: "PENDING_CONFIRMATION" });
  world.db.seed("users/u-finder", { ...world.db.get("users/u-finder"), monthlyStars: 0 });
  await call(world, "POST", "/api/admin/returns/post-ret/verify", "admin");
  world.db.seed("users/u-owner", { ...world.db.get("users/u-owner"), monthlyStars: 4, verifiedReturns: 7 });
  world.db.seed("approved_rewards/r1", { uid: "u-owner", month: "2026-10", stars: 10, approvedAt: FirestoreTimestamp.now() });
  await call(world, "POST", "/api/chats/chat-post-live/messages", "finder", { text: "Is this yours?" });

  const owner = await call(world, "GET", "/api/me/dashboard", "owner");
  assert.equal(owner.status, 200);
  assert.equal(owner.body.profile.fullName, "Olivia Owner");
  assert.equal(owner.body.stats.stars, 4);
  assert.equal(owner.body.stats.verifiedReturns, 7);
  assert.equal(owner.body.stats.returnedItems, 1, "counts only verified returns");
  assert.equal(owner.body.stats.unreadMessages, 1);
  assert.equal(owner.body.stats.activePosts, 0, "owner has no posts of their own");
  assert.equal(owner.body.conversations.length, 2);
  assert.deepEqual(owner.body.gallery.map(item => item.id), ["post-live"], "gallery lists live items only");
  assert.equal(owner.body.gallery[0].photoUrl, "/api/public/posts/post-live/photos/0");
  assert.ok(owner.body.activity.some(entry => entry.type === "RETURN"));

  const finder = await call(world, "GET", "/api/me/dashboard", "finder");
  assert.equal(finder.body.stats.activePosts, 1, "the returned post is no longer an active post");
  assert.equal(finder.body.stats.returnedItems, 1);
  assert.equal(finder.body.stats.stars, 1);

  const rewards = await call(world, "GET", "/api/me/rewards", "owner");
  assert.equal(rewards.body.monthlyStars, 4);
  assert.equal(rewards.body.heroBadge, true, "an approved prize keeps the hero badge");
  assert.equal(rewards.body.starsToNextReward, 6);
  assert.equal(rewards.body.prizes.length, 1);
  const finderRewards = await call(world, "GET", "/api/me/rewards", "finder");
  assert.equal(finderRewards.body.history.length, 1);
  assert.equal(finderRewards.body.history[0].postId, "post-ret");
  assert.equal(finderRewards.body.heroBadge, false);
});

// ===========================================================================
// 8. Unauthorized access to the new Admin / account surface
// ===========================================================================
test("new Admin routes reject members and anonymous callers; account routes need a session", async () => {
  const world = buildWorld();
  seedReturnableItem(world.db);
  world.db.seed("account_review_requests/r1", { uid: "u-pending", status: "OPEN", replies: [], createdAt: FirestoreTimestamp.now() });
  const adminRoutes = [
    ["GET", "/api/admin/review-requests"], ["POST", "/api/admin/review-requests/r1/reply", { status: "RESOLVED" }],
    ["GET", "/api/admin/email-deliveries"], ["POST", "/api/admin/email-deliveries/x/retry", {}],
    ["GET", "/api/admin/returned-items"], ["GET", "/api/admin/returned-items/post-ret/photos/0"],
    ["POST", "/api/admin/returns/reconcile", {}], ["GET", "/api/admin/warnings"]
  ];
  for (const [method, path, body] of adminRoutes) {
    assert.equal((await call(world, method, path, "owner", body)).status, 403, `${method} ${path} as member`);
    assert.equal((await call(world, method, path, "pending", body)).status, 403, `${method} ${path} as pending`);
    assert.equal((await call(world, method, path, null, body)).status, 401, `${method} ${path} anonymous`);
  }
  assert.equal(world.db.get("account_review_requests/r1").status, "OPEN", "rejected calls must not change data");
  assert.equal((await call(world, "GET", "/api/account/status", null)).status, 401);
  assert.equal((await call(world, "POST", "/api/account/review-requests", null, {})).status, 401);
  world.db.tokens.set("ghost-token", { uid: "ghost", email: "g@example.test", email_verified: true });
  assert.equal((await call(world, "GET", "/api/account/status", "ghost")).status, 403, "a signed-in user without a profile has no account area");
});

// ===========================================================================
// 9. Member Community Feedback & Admin Moderation
// ===========================================================================
test("member community lets pending and approved members share feedback without leaking PII and lets Admin reply or hide", async () => {
  const world = buildWorld();

  // Signed-out visitors cannot read or post community messages
  assert.equal((await call(world, "GET", "/api/community/messages", null)).status, 401);
  assert.equal((await call(world, "POST", "/api/community/messages", null, { category: "Website Review", message: "Great community portal!" })).status, 401);

  // Blocked accounts cannot post
  world.db.seed("users/u-blocked", {
    fullName: "Blocked Member", email: "blocked@gmail.test", status: "BLOCKED", cityName: "Lahore"
  });
  world.db.tokens.set("blocked-token", { uid: "u-blocked", email: "blocked@gmail.test", email_verified: true });
  assert.equal((await call(world, "POST", "/api/community/messages", "blocked", { category: "Website Review", message: "Please unblock me here." })).status, 403);

  // Contact numbers, emails, and links are rejected to protect member privacy
  assert.equal((await call(world, "POST", "/api/community/messages", "owner", {
    category: "Suggested Changes", message: "Call me on 03001234567 about website design."
  })).status, 400);
  assert.equal((await call(world, "POST", "/api/community/messages", "owner", {
    category: "Suggested Changes", message: "Visit https://spam.example/promo for details."
  })).status, 400);

  // Pending user (right after account creation) AND Approved user can both post and read all visible messages
  const pendingPost = await call(world, "POST", "/api/community/messages", "pending", {
    category: "Suggested Changes",
    rating: 5,
    message: "Easy signup flow! Please also add Urdu labels inside workspace buttons."
  });
  assert.equal(pendingPost.status, 201, JSON.stringify(pendingPost.body));
  const pendingMsg = pendingPost.body.item;
  assert.equal(pendingMsg.uid, undefined, "member response must never expose uid");
  assert.equal(pendingMsg.authorEmail, undefined, "member response must never expose email");
  assert.equal(pendingMsg.authorFullName, undefined, "member response must never expose full legal name");
  assert.equal(pendingMsg.isMine, true);

  world.db.seed("users/u-ayesha", {
    fullName: "Ayesha Khan", email: "ayesha.private@gmail.test", status: "APPROVED", cityName: "Karachi"
  });
  world.db.tokens.set("ayesha-token", { uid: "u-ayesha", email: "ayesha.private@gmail.test", email_verified: true });
  const ayeshaPost = await call(world, "POST", "/api/community/messages", "ayesha", {
    category: "Website Review",
    rating: 4,
    message: "The dark emerald layout is very clean and easy to use on mobile."
  });
  assert.equal(ayeshaPost.status, 201);
  assert.equal(ayeshaPost.body.item.authorName, "Ayesha K.");

  // Another logged-in member (owner) sees both posts without any email/uid leaks
  const feedForOwner = await call(world, "GET", "/api/community/messages", "owner");
  assert.equal(feedForOwner.status, 200);
  assert.equal(feedForOwner.body.messages.length, 2);
  const serialized = JSON.stringify(feedForOwner.body);
  assert.ok(!serialized.includes("ayesha.private@gmail.test"));
  assert.ok(!serialized.includes("pat.pending@gmail.test"));
  assert.ok(!serialized.includes("u-ayesha"));
  assert.ok(!serialized.includes("u-pending"));
  assert.equal(feedForOwner.body.messages[0].isMine, false);

  // Non-author cannot delete someone else's feedback
  const ayeshaId = ayeshaPost.body.item.id;
  assert.equal((await call(world, "DELETE", `/api/community/messages/${ayeshaId}`, "owner")).status, 403);
  assert.equal((await call(world, "GET", "/api/admin/community-messages", "owner")).status, 403);
  assert.equal((await call(world, "POST", `/api/admin/community-messages/${ayeshaId}/reply`, "owner", { action: "REPLY", reply: "Fake admin" })).status, 403);

  // Admin sees full sender identity and can publish an official reply (which also notifies the author)
  const adminList = await call(world, "GET", "/api/admin/community-messages", "admin");
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.messages.length, 2);
  assert.ok(adminList.body.messages.some(m => m.authorEmail === "ayesha.private@gmail.test"));

  const replyRes = await call(world, "POST", `/api/admin/community-messages/${ayeshaId}/reply`, "admin", {
    action: "REPLY",
    reply: "Thank you Ayesha! We have noted your feedback for our next update."
  });
  assert.equal(replyRes.status, 200);
  assert.ok(world.db.list("notifications").some(([, n]) => n.uid === "u-ayesha" && n.type === "COMMUNITY_REPLY"));

  // Logged-in members see the official Admin reply without seeing the admin's private email
  const feedAfterReply = await call(world, "GET", "/api/community/messages", "pending");
  const repliedItem = feedAfterReply.body.messages.find(m => m.id === ayeshaId);
  assert.equal(repliedItem.adminReply, "Thank you Ayesha! We have noted your feedback for our next update.");
  assert.equal(repliedItem.repliedBy, undefined);

  // Admin can hide a message from member feed while still seeing it in Admin dashboard
  const hideRes = await call(world, "POST", `/api/admin/community-messages/${ayeshaId}/reply`, "admin", { action: "HIDE" });
  assert.equal(hideRes.status, 200);
  assert.equal((await call(world, "GET", "/api/community/messages", "owner")).body.messages.length, 1);
  assert.equal((await call(world, "GET", "/api/admin/community-messages", "admin")).body.messages.length, 2);

  // Author can delete their own message
  const pendingId = pendingMsg.id;
  assert.equal((await call(world, "DELETE", `/api/community/messages/${pendingId}`, "pending")).status, 200);
  assert.equal((await call(world, "GET", "/api/community/messages", "owner")).body.messages.length, 0);
});

