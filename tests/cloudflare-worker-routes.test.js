import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { apiRouteInventory, handleRequest } from "../cloudflare-workers/app.js";
import { FirestoreTimestamp } from "../cloudflare-workers/firebase-rest.js";

const now = Date.now();
const future = FirestoreTimestamp.fromMillis(now + 7 * 24 * 60 * 60 * 1000);
const owner = { uid: "admin-1", email: "owner@example.test", email_verified: true, superAdmin: true, unlockUntil: now + 60_000 };
const member = { uid: "member-1", email: "member@example.test", email_verified: true };

function document(path, fields) {
  return {
    name: `projects/demo-wapas-mila/databases/(default)/documents/${path}`,
    fields
  };
}

class MemoryAdapter {
  constructor(env) {
    this.env = env;
    this.projectId = "demo-wapas-mila";
    this.writes = [];
  }

  async verifyIdToken(token) {
    if (token === "Bearer admin-token" || token === "admin-token") return owner;
    if (token === "Bearer member-token" || token === "member-token") return member;
    throw new Error("invalid token");
  }

  async getDocument(path) {
    if (path === "website_settings/owner") return document(path, { uid: "admin-1" });
    if (path === "website_settings/public") return document(path, { registrationOpen: true });
    if (path === "users/member-1") {
      return document(path, {
        status: "APPROVED", email: member.email, warningCount: 0,
        monthlyStars: 12, reputationScore: 100
      });
    }
    if (path === "users/admin-1") return document(path, { status: "APPROVED", monthlyStars: 12 });
    if (path === "users/user-2") return document(path, { status: "PENDING", fullName: "Pending User", email: "pending@example.test" });
    if (path === "users/other-1" || path === "users/recipient-1") {
      return document(path, { status: "APPROVED", monthlyStars: 12, reputationScore: 100 });
    }
    if (path.startsWith("lost_found_posts/")) {
      const id = path.split("/").pop();
      const status = id === "pending-post" || id === "post-1" ? "PENDING" : "APPROVED";
      return document(path, {
        postType: "FOUND", status, ownerId: id === "chat-post" ? "other-1" : "member-1",
        title: "Blue wallet found", description: "Found near the public park.",
        category: "Wallet", brand: "", color: "Blue", cityName: "Lahore",
        province: "Punjab", country: "Pakistan", approximateLocation: "Near the public park",
        eventDate: new Date().toISOString().slice(0, 10), expiryDate: future,
        publishedAt: FirestoreTimestamp.now(), photoCount: 1
      });
    }
    if (path.startsWith("chats/") && !path.includes("/messages")) {
      return document(path, {
        chatId: path.split("/").pop(), postId: "published-post",
        participantIds: ["member-1", "other-1"], status: "OPEN", postTitle: "Blue wallet found"
      });
    }
    if (path === "saved_searches/saved-search") return document(path, { uid: "member-1", query: "wallet" });
    if (path === "notifications/notification-1") return document(path, { uid: "member-1", read: false });
    if (path.startsWith("push_tokens/")) return document(path, { uid: "member-1", token: "p".repeat(120) });
    if (path === "appeals/appeal-1") return document(path, { uid: "member-1", status: "PENDING" });
    if (path === "returns/published-post") {
      return document(path, {
        status: "AWAITING_ADMIN", finderId: "member-1", ownerId: "other-1",
        participantIds: ["member-1", "other-1"],
        confirmations: { "member-1": FirestoreTimestamp.now(), "other-1": FirestoreTimestamp.now() }
      });
    }
    if (path === "returns/returned-post") return document(path, { status: "VERIFIED" });
    if (path === "pending_attachments/attachment-1") {
      return document(path, {
        chatId: "member-1_other-1_published-post",
        path: "chat-private/member-1_other-1_published-post/member-1/file.pdf",
        contentType: "application/pdf"
      });
    }
    if (path.startsWith("cities/")) return document(path, { name: "Lahore", enabled: false });
    if (path.startsWith("heroes/")) return document(path, {});
    return null;
  }

  async getUser(uid) {
    return { uid, email: `${uid}@example.test`, emailVerified: true, disabled: false };
  }

  async queryCollection(collectionPath) {
    if (collectionPath === "lost_found_posts") return [];
    if (collectionPath === "pending_attachments") return [];
    return [];
  }

  async runTransaction(work) {
    const tx = {
      getDocument: path => this.getDocument(path),
      set: (path, fields, options) => this.writes.push(["set", path, fields, options]),
      create: (path, fields) => this.writes.push(["create", path, fields]),
      update: (path, fields) => this.writes.push(["update", path, fields]),
      delete: path => this.writes.push(["delete", path])
    };
    return work(tx);
  }

  async createDocument(path, fields) {
    this.writes.push(["create", path, fields]);
  }

  async setDocument(path, fields, options) {
    this.writes.push(["set", path, fields, options]);
  }

  async updateDocument(path, fields) {
    this.writes.push(["update", path, fields]);
  }

  async deleteDocument(path) {
    this.writes.push(["delete", path]);
  }

  async addDocument(collection, fields) {
    this.writes.push(["add", collection, fields]);
    return "created-document";
  }

  async setCustomUserClaims(uid, claims) {
    this.writes.push(["claims", uid, claims]);
  }

  async revokeRefreshTokens(uid) {
    this.writes.push(["revoke", uid]);
  }

  async createStorageSignedUrl(path, options) {
    this.writes.push(["signed-url", path, options]);
    return `https://storage.example/${encodeURIComponent(path)}`;
  }

  async listStorageFiles(prefix) {
    if (prefix.includes("published-post")) return [{ name: `${prefix}0.jpg` }];
    return [];
  }

  async getStorageMetadata(path) {
    return { name: path, contentType: "image/jpeg", size: 4 };
  }

  async readStorageObject() {
    return { contentType: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x00]) };
  }

  async deleteStorageObject() {
    return true;
  }

  async getServiceAccessToken() {
    return "test-access-token";
  }
}

const routeBodies = {
  "/api/admin/unlock": { code: "incorrect-code" },
  "/api/admin/cities": { name: "Sample City", province: "Punjab", country: "Pakistan" },
  "/api/admin/cities/:id": { name: "Sample City", province: "Punjab", country: "Pakistan" },
  "/api/admin/cities/:id/toggle": { enabled: true },
  "/api/admin/settings": { registrationOpen: true, maintenanceMode: false },
  "/api/posts": {
    title: "Lost blue wallet",
    description: "A wallet was lost near the public park.",
    category: "Wallet",
    cityName: "Lahore",
    province: "Punjab",
    approximateLocation: "Near the public park",
    eventDate: new Date().toISOString().slice(0, 10),
    postType: "LOST"
  },
  "/api/posts/:id/report": { reason: "This appears to be a duplicate post." },
  "/api/posts/:id/upload-url": { contentType: "image/jpeg", index: 0 },
  "/api/saved-searches": { query: "wallet", emailAlerts: false },
  "/api/push-tokens/status": { token: "p".repeat(120) },
  "/api/push-tokens": { token: "p".repeat(120) },
  "/api/chats/:chatId/messages": { text: "Hello, I can help verify this item." },
  "/api/chats": { postId: "chat-post" },
  "/api/chats/:chatId/report": { reason: "This conversation needs review." },
  "/api/appeals": { reason: "Please review the restriction on my account." },
  "/api/attachments/upload-url": { chatId: "member-1_other-1_published-post", contentType: "application/pdf", size: 1024 },
  "/api/returns/:postId/confirm": { chatId: "member-1_other-1_published-post" },
  "/api/admin/posts/:id/edit": {
    title: "Found blue wallet",
    description: "Found near the public park.",
    category: "Wallet",
    cityName: "Lahore",
    province: "Punjab",
    approximateLocation: "Near the public park",
    eventDate: new Date().toISOString().slice(0, 10),
    postType: "FOUND"
  },
  "/api/admin/posts/:id/extend": { days: 30 },
  "/api/admin/returns/:postId/dispute": { reason: "Please investigate this return." },
  "/api/admin/users/:uid/reputation-penalty": { points: 2, reason: "Repeated policy violations." }
};

function samplePath(route) {
  return route.path.replace(/:([A-Za-z]+)/g, (_match, name) => {
    if (name === "uid") return "user-2";
    if (name === "chatId") return "member-1_other-1_published-post";
    if (name === "postId") return "published-post";
    if (name === "index") return "0";
    if (name === "action") {
      if (route.path.includes("/admin/posts/")) return "remove";
      return "approve";
    }
    if (name === "id") {
      if (route.path.startsWith("/api/public/posts/")) return "published-post";
      if (route.path.startsWith("/api/posts/")) return route.path.endsWith("upload-url") ? "pending-post" : "published-post";
      if (route.path.startsWith("/api/saved-searches")) return "saved-search";
      if (route.path.startsWith("/api/notifications")) return "notification-1";
      if (route.path.startsWith("/api/admin/attachments")) return "attachment-1";
      if (route.path.startsWith("/api/admin/appeals")) return "appeal-1";
      return "post-1";
    }
    return "sample";
  });
}

test("every registered Express API route dispatches to a Worker handler", async () => {
  const expressSource = await readFile(new URL("../server/index.js", import.meta.url), "utf8");
  const expressRoutes = Array.from(expressSource.matchAll(/app\.(get|post|put|delete)\("([^"]+)"/g))
    .map(match => `${match[1].toUpperCase()} ${match[2]}`)
    .filter(route => route !== "GET /api/health")
    .sort();
  const workerRoutes = apiRouteInventory
    .map(route => `${route.method} ${route.path}`)
    .sort();
  assert.deepEqual(workerRoutes, expressRoutes, "Worker route inventory must match Express exactly");
  assert.equal(apiRouteInventory.length, 42);
  for (const route of apiRouteInventory) {
    const env = {
      OWNER_EMAIL: "owner@example.test",
      ADMIN_SESSION_MINUTES: "60",
      ADMIN_CODE_HASH: "invalid-hash"
    };
    const adapter = new MemoryAdapter(env);
    const body = routeBodies[route.path] || {};
    const headers = {};
    if (route.access === "member" || route.access === "auth") headers.authorization = "Bearer member-token";
    if (route.access === "admin") headers.authorization = "Bearer admin-token";
    if (route.method !== "GET") headers["content-type"] = "application/json";
    const request = new Request(`https://worker.test${samplePath(route)}`, {
      method: route.method,
      headers,
      ...(route.method === "GET" ? {} : { body: JSON.stringify(body) })
    });
    const response = await handleRequest(request, env, { adapter, rateLimit: false });
    assert.ok(
      response.status < 500 && response.status !== 404,
      `${route.method} ${route.path} returned ${response.status}: ${await response.clone().text()}`
    );
    assert.notEqual(response.status, 501);
  }
});

test("admin access requires the owner identity, verified email and active claim", async () => {
  const env = {};
  const adapter = new MemoryAdapter(env);
  adapter.verifyIdToken = async () => ({ uid: "member-1", email_verified: true, superAdmin: true, unlockUntil: now + 10_000 });
  const response = await handleRequest(
    new Request("https://worker.test/api/admin/cities", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ name: "Sample City", province: "Punjab", country: "Pakistan" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(response.status, 403);
});

test("member APIs reject requests outside approved and verified accounts", async () => {
  const env = {};
  const adapter = new MemoryAdapter(env);
  adapter.verifyIdToken = async () => ({ uid: "member-1", email_verified: false });
  const response = await handleRequest(
    new Request("https://worker.test/api/saved-searches"),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(response.status, 403);
});


test("Cloudflare public item detail and photo routes hide verified returned posts", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60", ADMIN_CODE_HASH: "invalid-hash" };
  const adapter = new MemoryAdapter(env);
  const detail = await handleRequest(new Request("https://worker.local/api/public/posts/returned-post"), env, { adapter, rateLimit: false });
  assert.equal(detail.status, 404);
  const photo = await handleRequest(new Request("https://worker.local/api/public/posts/returned-post/photos/0"), env, { adapter, rateLimit: false });
  assert.equal(photo.status, 404);
});
