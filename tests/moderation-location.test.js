import assert from "node:assert/strict";
import { deflateSync, inflateSync } from "node:zlib";
import { test } from "node:test";
import { handleRequest } from "../cloudflare-workers/app.js";
import { FirestoreFieldValue, FirestoreTimestamp } from "../cloudflare-workers/firebase-rest.js";
import {
  detectProhibitedShare,
  evaluateVpnSignals,
  extractPdfInspectableText,
  findNearestPakistanCity
} from "../cloudflare-workers/workspace-logic.js";

function doc(path, fields) {
  return {
    name: `projects/demo-wapas-mila/databases/(default)/documents/${path}`,
    fields: { ...fields }
  };
}

class StatefulWorkerAdapter {
  constructor() {
    this.projectId = "demo-wapas-mila";
    this.docs = new Map();
    this.storage = new Map();
    this.deletedPaths = [];
    this.autoId = 0;

    this.docs.set("website_settings/owner", doc("website_settings/owner", { uid: "admin-1" }));
    this.docs.set("users/admin-1", doc("users/admin-1", { status: "APPROVED", fullName: "Admin User" }));
    this.docs.set("users/member-1", doc("users/member-1", {
      status: "APPROVED",
      fullName: "Bilal Ahmed",
      email: "bilal@example.test",
      cityName: "Lahore",
      province: "Punjab",
      country: "Pakistan",
      warningCount: 0,
      reputationScore: 100
    }));
    this.docs.set("users/partner-1", doc("users/partner-1", {
      status: "APPROVED",
      fullName: "Ayesha Khan",
      cityName: "Lahore",
      province: "Punjab",
      country: "Pakistan",
      detectedLocation: { city: "Lahore", area: "Gulberg III", province: "Punjab", country: "Pakistan" }
    }));
    this.docs.set("profile_cards/partner-1", doc("profile_cards/partner-1", {
      displayName: "Ayesha K.",
      photoPath: "profile-photos/partner-1/avatar.jpg"
    }));
    this.docs.set("chats/chat-1", doc("chats/chat-1", {
      chatId: "chat-1",
      postId: "post-1",
      postTitle: "Brown Leather Wallet",
      participantIds: ["member-1", "partner-1"],
      status: "OPEN",
      unreadCounts: { "member-1": 0, "partner-1": 0 }
    }));
  }

  async verifyIdToken(token) {
    if (token === "Bearer admin-token" || token === "admin-token") {
      return { uid: "admin-1", email: "owner@example.test", email_verified: true, superAdmin: true, unlockUntil: Date.now() + 60_000 };
    }
    if (token === "Bearer member-token" || token === "member-token") {
      return { uid: "member-1", email: "bilal@example.test", email_verified: true };
    }
    throw new Error("unauthorized");
  }

  async getDocument(path) {
    const entry = this.docs.get(path);
    return entry ? doc(path, { ...entry.fields }) : null;
  }

  async setDocument(path, fields, options = {}) {
    const clean = {};
    for (const [k, v] of Object.entries(fields || {})) {
      if (v === FirestoreFieldValue.delete()) continue;
      clean[k] = v === FirestoreFieldValue.serverTimestamp() ? FirestoreTimestamp.now() : v;
    }
    if (options.merge && this.docs.has(path)) {
      const prev = this.docs.get(path).fields;
      this.docs.set(path, doc(path, { ...prev, ...clean }));
    } else {
      this.docs.set(path, doc(path, clean));
    }
  }

  async createDocument(path, fields) {
    const clean = {};
    for (const [k, v] of Object.entries(fields || {})) {
      if (v === FirestoreFieldValue.delete()) continue;
      clean[k] = v === FirestoreFieldValue.serverTimestamp() ? FirestoreTimestamp.now() : v;
    }
    this.docs.set(path, doc(path, clean));
  }

  async updateDocument(path, fields) {
    const prev = this.docs.get(path)?.fields || {};
    const next = { ...prev };
    for (const [k, v] of Object.entries(fields || {})) {
      if (v === FirestoreFieldValue.delete() || (v && typeof v === "object" && v.__op === "delete")) {
        delete next[k];
      } else if (v === FirestoreFieldValue.serverTimestamp()) {
        next[k] = FirestoreTimestamp.now();
      } else if (v && typeof v === "object" && v.__op === "increment") {
        next[k] = Number(next[k] || 0) + Number(v.value || 0);
      } else {
        next[k] = v;
      }
    }
    this.docs.set(path, doc(path, next));
  }

  async deleteDocument(path) {
    this.docs.delete(path);
  }

  async addDocument(collectionPath, fields) {
    const id = `doc-${++this.autoId}`;
    this.docs.set(`${collectionPath}/${id}`, doc(`${collectionPath}/${id}`, {
      ...fields,
      createdAt: fields.createdAt || FirestoreTimestamp.now()
    }));
    return id;
  }

  async queryCollection(collectionPath, { where = [] } = {}) {
    const prefix = `${collectionPath}/`;
    const matches = [];
    for (const [path, entry] of this.docs.entries()) {
      if (!path.startsWith(prefix)) continue;
      if (path.slice(prefix.length).includes("/")) continue;
      let ok = true;
      for (const [field, op, val] of where) {
        const cur = entry.fields[field];
        if (op === "==" && cur !== val) ok = false;
        if (op === "array-contains" && (!Array.isArray(cur) || !cur.includes(val))) ok = false;
      }
      if (ok) matches.push(doc(path, { ...entry.fields }));
    }
    return matches;
  }

  async runTransaction(work) {
    const tx = {
      getDocument: path => this.getDocument(path),
      set: (path, fields, options) => this.setDocument(path, fields, options),
      create: (path, fields) => this.createDocument(path, fields),
      update: (path, fields) => this.updateDocument(path, fields),
      delete: path => this.deleteDocument(path)
    };
    return work(tx);
  }

  async readStorageObject(path) {
    return this.storage.get(path) || null;
  }

  async deleteStorageObject(path) {
    this.deletedPaths.push(path);
    this.storage.delete(path);
    return true;
  }

  async getStorageMetadata(path) {
    const obj = this.storage.get(path);
    return obj ? { name: path, contentType: obj.contentType, size: obj.bytes.length } : null;
  }

  async createStorageSignedUrl(path) {
    return `https://storage.example/${encodeURIComponent(path)}`;
  }

  async getUser(uid) {
    const d = this.docs.get(`users/${uid}`)?.fields || {};
    return { uid, email: d.email || `${uid}@example.test`, emailVerified: true };
  }

  async revokeRefreshTokens() {}
}

test("detectProhibitedShare blocks phone numbers and external links while keeping safe messages allowed", () => {
  assert.equal(detectProhibitedShare("Call me on 0300-1234567 right now").blocked, true);
  assert.equal(detectProhibitedShare("Reach +92 301 7088369").blocked, true);
  assert.equal(detectProhibitedShare("Mera number ۰۳۰۰۱۲۳۴۵۶۷ hai").blocked, true);
  assert.equal(detectProhibitedShare("Zero spacing test 0 3 0 0 1 2 3 4 5 6 7").blocked, true);
  assert.equal(detectProhibitedShare("Message on wa.me/923001234567").blocked, true);
  assert.equal(detectProhibitedShare("Visit https://evil-phish.example.com/claim").blocked, true);
  assert.equal(detectProhibitedShare("Open www.outside-site.net").blocked, true);

  assert.equal(detectProhibitedShare("Assalam-o-Alaikum, brown leather wallet Liberty Market mein mila hai.").blocked, false);
  assert.equal(detectProhibitedShare("Please check https://wapas-mila.com/post.html?id=abc123").blocked, false);
});

test("chat moderation auto-blocks user after 3 warnings, allows appeal, and restores on admin approval", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const adapter = new StatefulWorkerAdapter();

  for (let strike = 1; strike <= 3; strike++) {
    const res = await handleRequest(
      new Request("https://worker.test/api/chats/chat-1/messages", {
        method: "POST",
        headers: { authorization: "Bearer member-token", "content-type": "application/json" },
        body: JSON.stringify({ text: "Contact me on 0300-1234567" })
      }),
      env,
      { adapter, rateLimit: false }
    );
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.violation, true);
    assert.equal(body.warningCount, strike);
    assert.equal(body.blocked, strike === 3);
  }

  const blockedUser = adapter.docs.get("users/member-1")?.fields;
  assert.equal(blockedUser.status, "BLOCKED");
  assert.equal(blockedUser.warningCount, 3);
  assert.ok(blockedUser.blockReason);

  const appealRes = await handleRequest(
    new Request("https://worker.test/api/appeals", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ reason: "Sorry, I will keep all communication safe inside Wapas Mila." })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(appealRes.status, 201);
  const { id: appealId } = await appealRes.json();
  assert.ok(appealId);

  const approveRes = await handleRequest(
    new Request(`https://worker.test/api/admin/appeals/${appealId}/approve`, {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: "{}"
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(approveRes.status, 200);
  const restored = adapter.docs.get("users/member-1")?.fields;
  assert.equal(restored.status, "APPROVED");
  assert.equal(restored.warningCount, 0);
  assert.equal(restored.blockReason, undefined);
});

test("attachment scanner inspects PDF compressed & uncompressed text, blocks numbers/links, and warns user", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const adapter = new StatefulWorkerAdapter();

  const compressedStream = deflateSync(Buffer.from("BT (Call 0300-9876543 for pickup) Tj ET"));
  const badPdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj << /Length " + compressedStream.length + " >> stream\n"),
    compressedStream,
    Buffer.from("\nendstream\nendobj\n")
  ]);
  const extractedPdfText = await extractPdfInspectableText(
    new Uint8Array(badPdf),
    async buf => new Uint8Array(inflateSync(buf))
  );
  assert.match(extractedPdfText, /0300-9876543/);

  adapter.docs.set("pending_attachments/att-bad", doc("pending_attachments/att-bad", {
    chatId: "chat-1",
    uploaderId: "member-1",
    status: "PENDING",
    contentType: "application/pdf",
    path: "chat-private/chat-1/member-1/att-bad.pdf"
  }));
  adapter.storage.set("chat-private/chat-1/member-1/att-bad.pdf", {
    contentType: "application/pdf",
    bytes: new Uint8Array(badPdf)
  });

  const badScan = await handleRequest(
    new Request("https://worker.test/api/attachments/att-bad/scan", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: "{}"
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(badScan.status, 400);
  const badBody = await badScan.json();
  assert.equal(badBody.violation, true);
  assert.equal(badBody.warningCount, 1);
  assert.ok(adapter.deletedPaths.includes("chat-private/chat-1/member-1/att-bad.pdf"));

  const safePdf = new TextEncoder().encode("%PDF-1.4\n(" + "Official campus ID lost near library hall. ".repeat(3) + ")");
  adapter.docs.set("pending_attachments/att-good", doc("pending_attachments/att-good", {
    chatId: "chat-1",
    uploaderId: "member-1",
    status: "PENDING",
    contentType: "application/pdf",
    path: "chat-private/chat-1/member-1/att-good.pdf"
  }));
  adapter.storage.set("chat-private/chat-1/member-1/att-good.pdf", {
    contentType: "application/pdf",
    bytes: safePdf
  });

  const goodScan = await handleRequest(
    new Request("https://worker.test/api/attachments/att-good/scan", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: "{}"
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(goodScan.status, 200);
  const goodBody = await goodScan.json();
  assert.equal(goodBody.ok, true);
  assert.equal(goodBody.status, "PENDING");
});

test("location/verify flags VPN ASN or country mismatch and /api/me/chats exposes city-only badge", async () => {
  const nearest = findNearestPakistanCity(31.5204, 74.3587);
  assert.equal(nearest.city, "Lahore");

  const vpnRes = evaluateVpnSignals({
    cf: { country: "DE", asOrganization: "NordVPN Cloud Servers", city: "Frankfurt" },
    latitude: 31.5204,
    longitude: 74.3587,
    timezone: "Asia/Karachi"
  });
  assert.equal(vpnRes.vpnDetected, true);

  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const adapter = new StatefulWorkerAdapter();

  const verifyRes = await handleRequest(
    new Request("https://worker.test/api/location/verify", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ latitude: 31.5204, longitude: 74.3587, accuracy: 25, timezone: "Asia/Karachi", permissionState: "granted" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(verifyRes.status, 200);
  const verifyBody = await verifyRes.json();
  assert.equal(verifyBody.vpnDetected, false);
  assert.equal(verifyBody.location.city, "Lahore");

  const chatsRes = await handleRequest(
    new Request("https://worker.test/api/me/chats", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(chatsRes.status, 200);
  const chatsBody = await chatsRes.json();
  assert.equal(chatsBody.conversations.length, 1);
  assert.equal(chatsBody.conversations[0].cityName, "Lahore");
  assert.equal(chatsBody.conversations[0].area, undefined);
});
