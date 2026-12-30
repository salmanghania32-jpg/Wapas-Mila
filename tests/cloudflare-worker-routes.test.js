import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { apiRouteInventory, handleRequest } from "../cloudflare-workers/app.js";
import { FirebaseRestError, FirestoreTimestamp } from "../cloudflare-workers/firebase-rest.js";
import { hashCode } from "../server/codeHash.js";

const now = Date.now();
const future = FirestoreTimestamp.fromMillis(now + 7 * 24 * 60 * 60 * 1000);
const owner = { uid: "admin-1", email: "owner@example.test", email_verified: true, superAdmin: true, unlockUntil: now + 60_000 };
const member = { uid: "member-1", email: "member@example.test", email_verified: true };
const SAMPLE_JPEG_BASE64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
  0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00
]).toString("base64");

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
    if (path === "account_review_requests/review-1") {
      return document(path, { uid: "user-2", status: "OPEN", replies: [], message: "Please review.", email: "pending@example.test" });
    }
    if (path === "account_review_requests/review-2") {
      return document(path, { uid: "member-1", status: "OPEN", replies: [], message: "Followup check.", email: "member@example.test" });
    }
    if (path === "pending_review_requests/pending-review-1") {
      return document(path, { uid: "user-2", status: "OPEN", reason: "Please check my account.", email: "pending@example.test" });
    }
    if (path === "email_deliveries/approval_user-2") {
      return document(path, { kind: "APPROVAL", uid: "user-2", to: "pending@example.test", recipientName: "Pending User", status: "FAILED", attempts: 1 });
    }
    if (path === "returns/returned-post") {
      return document(path, {
        status: "VERIFIED", ownerId: "other-1", finderId: "member-1", verifiedAt: FirestoreTimestamp.now(),
        itemSnapshot: { title: "Blue wallet found", postType: "FOUND", cityName: "Lahore", photoCount: 1 }
      });
    }
    if (path.startsWith("heroes/")) {
      return document(path, { uid: path.split("/").pop(), displayName: "Ahmed", verifiedReturns: 2, monthlyStars: 2 });
    }
    if (path.startsWith("profile_cards/")) return document(path, { displayName: "Sample Member", photoPath: "profile-photos/x/avatar.jpg" });
    if (path.startsWith("profile_photos/")) {
      return document(path, { uid: path.split("/").pop(), contentType: "image/jpeg", dataBase64: SAMPLE_JPEG_BASE64 });
    }
    if (path === "pending_attachments/attachment-1") {
      return document(path, {
        chatId: "member-1_other-1_published-post",
        uploaderId: "member-1",
        status: "PENDING",
        path: "chat-private/member-1_other-1_published-post/member-1/file.pdf",
        contentType: "application/pdf"
      });
    }
    if (path === "contact_messages/msg-1") {
      return document(path, { uid: "member-1", senderEmail: "member@example.test", subject: "Help needed", message: "Please assist with account.", status: "NEW" });
    }
    if (path === "community_messages/comm-1") {
      return document(path, {
        uid: "member-1",
        authorDisplayName: "Member U.",
        authorFullName: "Member User",
        authorEmail: "member@example.test",
        authorCity: "Lahore",
        accountStatus: "APPROVED",
        category: "Suggested Changes",
        rating: 5,
        message: "Website feedback test message.",
        status: "VISIBLE",
        adminReply: ""
      });
    }
    if (path === "reports/report-1") return document(path, { targetType: "post", targetId: "published-post", status: "OPEN", reason: "Duplicate listing" });
    if (path.startsWith("cities/")) return document(path, { name: "Lahore", enabled: false });
    if (path.startsWith("heroes/")) return document(path, {});
    if (path === "shops/shop-1") {
      return document(path, {
        ownerUid: "member-1",
        ownerName: "Member One",
        ownerEmail: member.email,
        name: "Lahore Mobile Hub",
        city: "Lahore",
        category: "Mobile & Electronics",
        whatsapp: "923001234567",
        address: "Hall Road, Lahore",
        status: "APPROVED",
        deliveryFee: 150,
        freeDeliveryMin: 3000,
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "shop_products/prod-1") {
      return document(path, {
        shopId: "shop-1",
        ownerUid: "member-1",
        title: "USB-C Fast Charger",
        category: "Mobile & Electronics",
        price: 1200,
        originalPrice: 1500,
        stockStatus: "IN_STOCK",
        imageMediaId: "media-1",
        resellerBonus: 100
      });
    }
    if (path === "shop_media/media-1") {
      return document(path, {
        mimeType: "image/jpeg",
        base64: SAMPLE_JPEG_BASE64
      });
    }
    if (path === "resellers/member-1" || path === "resellers/user-2") {
      const uid = path.split("/").pop();
      return document(path, {
        uid,
        displayName: "Ali Reseller",
        email: `${uid}@example.test`,
        phone: "923001234567",
        city: "Lahore",
        payoutMethod: "EASYPAISA",
        payoutTitle: "Ali Reseller",
        payoutNumber: "923001234567",
        code: uid === "member-1" ? "WM-ALI01" : "WM-USR02",
        status: uid === "member-1" ? "APPROVED" : "PENDING_ADMIN",
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "reseller_links/link-1") {
      return document(path, {
        resellerUid: "member-1",
        resellerCode: "WM-ALI01",
        productId: "prod-1",
        shopId: "shop-1",
        basePrice: 1200,
        customPrice: 1400,
        margin: 200
      });
    }
    if (path === "reseller_withdrawals/wdr-1") {
      return document(path, {
        resellerUid: "member-1",
        resellerName: "Ali Reseller",
        amount: 1000,
        status: "PENDING_ADMIN"
      });
    }
    if (path === "partners/prt-1") {
      return document(path, {
        uid: "member-1",
        role: "SAFE_HANDOVER",
        name: "Safe Point Owner",
        shopName: "City Pharmacy",
        city: "Lahore",
        whatsapp: "923001234567",
        partnerCode: "WM-P101",
        status: "APPROVED",
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "referral_commissions/com-1") {
      return document(path, {
        resellerUid: "member-1",
        amount: 200,
        status: "APPROVED"
      });
    }
    if (path === "featured_deals/deal-1") {
      return document(path, {
        ownerUid: "member-1",
        shopId: "shop-1",
        shopName: "Lahore Mobile Hub",
        productId: "prod-1",
        productTitle: "USB-C Fast Charger",
        planId: "DEAL_24H",
        planName: "Aaj Ki Deal (1 Din)",
        durationHours: 24,
        feeAmount: 200,
        originalPrice: 1500,
        dealPrice: 1000,
        productImageMediaId: "media-1",
        tidNormalized: "TID12345",
        hasProof: true,
        status: "PENDING_ADMIN",
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "shop_orders/ord-1") {
      return document(path, {
        orderCode: "WM-ABC123",
        shopId: "shop-1",
        shopOwnerUid: "member-1",
        buyerUid: "other-1",
        productId: "prod-1",
        productTitle: "USB-C Fast Charger",
        status: "PENDING",
        paymentMethod: "COD",
        totalAmount: 1350,
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "user_feedback/fb-1") {
      return document(path, {
        kind: "SUGGESTION",
        name: "Ali Khan",
        city: "Shorkot",
        phone: "03001234567",
        message: "App bohat achi hai!",
        status: "OPEN",
        adminReply: "",
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "shop_reviews/rev-1") {
      return document(path, {
        shopId: "shop-1",
        shopName: "Test Shop",
        reviewerUid: "other-1",
        reviewerName: "Fatima",
        reviewerCity: "Shorkot",
        stars: 2,
        comment: "Delivery late thi",
        adminReply: "",
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "payment_requests/pay-1") {
      return document(path, {
        uid: "member-1",
        planId: "URGENT_24H",
        planName: "Urgent Boost Post (24 Hours)",
        planKind: "URGENT",
        durationHours: 24,
        amount: 150,
        expectedAmount: 150,
        tid: "SADA12345",
        status: "PENDING_ADMIN",
        createdAt: FirestoreTimestamp.now()
      });
    }
    if (path === "payment_screenshots/pay-1" || path === "payment_screenshots/deal-1") {
      return document(path, {
        uid: "member-1",
        mimeType: "image/jpeg",
        base64: SAMPLE_JPEG_BASE64
      });
    }
    return null;
  }

  async getUser(uid) {
    return { uid, email: `${uid}@example.test`, emailVerified: true, disabled: false };
  }

  async queryCollection(collectionPath) {
    if (collectionPath === "lost_found_posts") return [];
    if (collectionPath === "pending_attachments") return [];
    if (collectionPath === "partners") {
      return [document("partners/prt-1", {
        uid: "member-1",
        role: "SAFE_HANDOVER",
        name: "Safe Point Owner",
        shopName: "City Pharmacy",
        city: "Lahore",
        whatsapp: "923001234567",
        partnerCode: "WM-P101",
        status: "APPROVED",
        createdAt: FirestoreTimestamp.now()
      })];
    }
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
    if (prefix.includes("published-post") || prefix.includes("returned-post")) return [{ name: `${prefix}0.jpg` }];
    return [];
  }

  async getStorageMetadata(path) {
    return { name: path, contentType: "image/jpeg", size: 4 };
  }

  async readStorageObject() {
    return {
      contentType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\n(" + "Safe receipt details for Lost and Found return verification. ".repeat(4) + ")")
    };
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
  "/api/admin/cities/all-pakistan": { enabled: true },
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
  "/api/attachments/:id/scan": {},
  "/api/location/verify": {},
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
  "/api/account/profile": { fullName: "Updated Member", displayName: "Updated Member", cityId: "lahore" },
  "/api/account/profile-photo": { dataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}` },
  "/api/account/review-request": { reason: "Please review my pending account details." },
  "/api/account/review-requests": { message: "Please review my account when you can." },
  "/api/account/review-requests/:id/followup": { message: "Following up with additional details." },
  "/api/admin/pending-review-requests/:id/reply": { reply: "We are checking your registration details." },
  "/api/admin/review-requests/:id/reply": { status: "IN_REVIEW", message: "We are reviewing your account." },
  "/api/admin/notifications": { title: "System update", message: "Please review your workspace notifications.", targetStatus: "APPROVED" },
  "/api/posts/:id": {
    title: "Found blue wallet",
    description: "Found near the public park.",
    category: "Wallet",
    cityName: "Lahore",
    province: "Punjab",
    approximateLocation: "Near the public park",
    eventDate: new Date().toISOString().slice(0, 10),
    postType: "FOUND"
  },
  "/api/chats/:chatId/block": { blocked: true },
  "/api/admin/returns/:postId/dispute": { reason: "Please investigate this return." },
  "/api/admin/users/:uid/reputation-penalty": { points: 2, reason: "Repeated policy violations." },
  "/api/contact": { category: "General Inquiry", subject: "Need help with item", message: "Please check my inquiry regarding a found wallet." },
  "/api/public/contact": { name: "Guest Visitor", email: "guest@example.test", category: "General Inquiry", subject: "Need account help", message: "I clicked the support email and need help signing in." },
  "/api/admin/contact-messages/:id/reply": { status: "RESOLVED", reply: "We have reviewed your message and updated your account." },
  "/api/community/messages": { category: "Suggested Changes", rating: 5, message: "The workspace layout is very easy to use!" },
  "/api/admin/community-messages/:id/reply": { action: "REPLY", reply: "Thank you for your helpful feedback!" },
  "/api/public/check-registration": { email: "check@example.test", mobile: "03001234567" },
  "/api/account/register": { fullName: "Test Member", mobile: "03001234567", cityId: "pakistan-punjab-lahore", photoPath: "profile-photos/member-1/avatar.jpg", provider: "password" },
  "/api/shops": {
    name: "Test Mobile Shop",
    city: "Lahore",
    category: "Mobile & Electronics",
    whatsapp: "03001234567",
    address: "Hall Road, Lahore",
    description: "Accessories and chargers."
  },
  "/api/shops/:shopId": {
    name: "Test Mobile Shop Updated",
    city: "Lahore",
    category: "Mobile & Electronics",
    whatsapp: "03001234567",
    address: "Hall Road, Lahore"
  },
  "/api/shops/:shopId/products": {
    title: "Fast Charger 25W",
    price: 1200,
    category: "Mobile & Electronics",
    stockStatus: "IN_STOCK"
  },
  "/api/products/:productId": {
    title: "Fast Charger 25W Pro",
    price: 1350,
    category: "Mobile & Electronics",
    stockStatus: "IN_STOCK"
  },
  "/api/resellers/join": {
    fullName: "Ali Reseller",
    phone: "03001234567",
    city: "Lahore",
    payoutMethod: "EASYPAISA",
    payoutTitle: "Ali Reseller",
    payoutNumber: "03001234567"
  },
  "/api/reseller/links": { productId: "prod-1", customPrice: 1400 },
  "/api/reseller/withdrawals": { amount: 1000 },
  "/api/partners/apply": {
    role: "CITY_PARTNER",
    name: "City Partner Owner",
    city: "Lahore",
    whatsapp: "03001234567",
    payoutMethod: "EASYPAISA",
    payoutTitle: "City Partner Owner",
    payoutNumber: "03001234567"
  },
  "/api/partner/workspace": { operatingHours: "10:00 AM - 8:00 PM" },
  "/api/deals": {
    shopId: "shop-1",
    productId: "prod-1",
    planId: "DEAL_24H",
    originalPrice: 1500,
    dealPrice: 1000,
    paymentMethod: "EASYPAISA",
    paymentRef: "EASY998877"
  },
  "/api/orders": {
    productId: "prod-1",
    quantity: 1,
    buyerName: "Buyer Test",
    buyerPhone: "03007654321",
    city: "Lahore",
    address: "Model Town Block A House 12",
    paymentMethod: "COD"
  },
  "/api/orders/:orderId/status": { status: "CONFIRMED" },
  "/api/shops/:shopId/reviews": { stars: 5, comment: "Fast delivery and original product!" },
  "/api/feedback": { kind: "SUGGESTION", name: "Ali Khan", city: "Shorkot", message: "App bohat achi hai, shukriya!", pageSource: "home" },
  "/api/admin/feedback/:id/action": { action: "REPLY", reply: "Shukriya aap ki rai ka!" },
  "/api/admin/entity-action": { type: "shop", id: "shop-1", action: "MESSAGE", message: "Assalam o Alaikum" },
  "/api/admin/reviews/:reviewId/action": { action: "REPLY", reply: "Shukriya aap ke review ka!" },
  "/api/admin/hero-wall/publish-champions": { monthKey: "2026-11" },
  "/api/payments/verify-and-submit": {
    planId: "URGENT_24H",
    amount: 150,
    tid: "SADA99887",
    city: "Lahore",
    postId: "published-post",
    screenshotDataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}`
  }
};

function samplePath(route) {
  return route.path.replace(/:([A-Za-z]+)/g, (_match, name) => {
    if (name === "uid") return "user-2";
    if (name === "chatId") return "member-1_other-1_published-post";
    if (name === "postId") return "published-post";
    if (name === "shopId") return "shop-1";
    if (name === "productId") return "prod-1";
    if (name === "mediaId") return "media-1";
    if (name === "linkId") return "link-1";
    if (name === "dealId") return "deal-1";
    if (name === "orderId") return "ord-1";
    if (name === "reviewId") return "rev-1";
    if (name === "index") return "0";
    if (name === "action") {
      if (route.path.includes("/admin/posts/")) return "remove";
      if (route.path.includes("/admin/reports/")) return "resolve";
      return "approve";
    }
    if (name === "id") {
      if (route.path.startsWith("/api/public/posts/") || route.path.startsWith("/api/admin/posts/")) return "published-post";
      if (route.path.startsWith("/api/posts/")) return route.path.endsWith("upload-url") ? "pending-post" : "published-post";
      if (route.path.startsWith("/api/saved-searches")) return "saved-search";
      if (route.path.startsWith("/api/notifications")) return "notification-1";
      if (route.path.startsWith("/api/admin/attachments") || route.path.startsWith("/api/attachments/")) return "attachment-1";
      if (route.path.startsWith("/api/admin/appeals")) return "appeal-1";
      if (route.path.startsWith("/api/admin/reports")) return "report-1";
      if (route.path.startsWith("/api/admin/review-requests")) return "review-1";
      if (route.path.startsWith("/api/account/review-requests")) return "review-2";
      if (route.path.startsWith("/api/admin/pending-review-requests")) return "pending-review-1";
      if (route.path.startsWith("/api/admin/contact-messages")) return "msg-1";
      if (route.path.startsWith("/api/community/messages") || route.path.startsWith("/api/admin/community-messages")) return "comm-1";
      if (route.path.startsWith("/api/admin/email-deliveries")) return "approval_user-2";
      if (route.path.startsWith("/api/admin/withdrawals")) return "wdr-1";
      if (route.path.startsWith("/api/admin/partners")) return "prt-1";
      if (route.path.startsWith("/api/admin/commissions")) return "com-1";
      if (route.path.startsWith("/api/admin/payment-requests")) return "pay-1";
      if (route.path.startsWith("/api/admin/feedback")) return "fb-1";
      if (route.path.includes("/returned-items/")) return "returned-post";
      return "post-1";
    }
    return "sample";
  });
}

test("every registered Express API route dispatches to a Worker handler", async () => {
  const expressSource = await readFile(new URL("../server/index.js", import.meta.url), "utf8");
  const expressRoutes = Array.from(expressSource.matchAll(/app\.(get|post|put|patch|delete)\("([^"]+)"/g))
    .map(match => `${match[1].toUpperCase()} ${match[2]}`)
    .filter(route => route !== "GET /api/health")
    .sort();
  const workerRoutes = apiRouteInventory
    .map(route => `${route.method} ${route.path}`)
    .sort();
  const missing = expressRoutes.filter(route => !workerRoutes.includes(route));
  assert.deepEqual(missing, [], "Every Express route must still exist on the Worker");
  const workerOnly = workerRoutes.filter(route => !expressRoutes.includes(route));
  assert.deepEqual(workerOnly, [], "Worker and Express API routes must stay in 100% parity");
  assert.equal(apiRouteInventory.length, 161);
  for (const route of apiRouteInventory) {
    const env = {
      OWNER_EMAIL: "owner@example.test",
      ADMIN_SESSION_MINUTES: "60",
      ADMIN_CODE_HASH: "invalid-hash"
    };
    const adapter = new MemoryAdapter(env);
    const body = routeBodies[route.path] || {};
    const headers = {};
    if (route.access === "member" || route.access === "auth" || route.access === "account") headers.authorization = "Bearer member-token";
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

test("home showcase exposes sanitized public feed without PII and member routes support editing and profile updates", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const adapter = new MemoryAdapter(env);
  const showcaseRes = await handleRequest(new Request("https://worker.test/api/home/showcase"), env, { adapter, rateLimit: false });
  assert.equal(showcaseRes.status, 200);
  const showcaseBody = await showcaseRes.json();
  assert.ok(Array.isArray(showcaseBody.recentItems));
  assert.ok(Array.isArray(showcaseBody.returnStories));

  const editRes = await handleRequest(
    new Request("https://worker.test/api/posts/published-post", {
      method: "PUT",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify(routeBodies["/api/posts/:id"])
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(editRes.status, 200);

  const infoRes = await handleRequest(
    new Request("https://worker.test/api/admin/users/user-2/request-info", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ reason: "Please confirm your city and phone number." })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(infoRes.status, 200);

  const contactAnonRes = await handleRequest(
    new Request("https://worker.test/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(routeBodies["/api/contact"])
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(contactAnonRes.status, 401);

  const contactRes = await handleRequest(
    new Request("https://worker.test/api/contact", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify(routeBodies["/api/contact"])
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(contactRes.status, 201);
  const contactData = await contactRes.json();
  assert.equal(contactData.recipientEmail, "owner@example.test");

  const guestContactRes = await handleRequest(
    new Request("https://worker.test/api/public/contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(routeBodies["/api/public/contact"])
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(guestContactRes.status, 201);

  const myContactRes = await handleRequest(
    new Request("https://worker.test/api/me/contact-messages", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(myContactRes.status, 200);
  const myContactData = await myContactRes.json();
  assert.ok(Array.isArray(myContactData.messages));
});

test("admin unlock validates hashed ID card number and favourite thing pair", async () => {
  const env = {
    OWNER_EMAIL: "owner@example.test",
    ADMIN_SESSION_MINUTES: "60",
    ADMIN_ID_CARD_HASH: hashCode("123456789012"),
    ADMIN_FAV_THING_HASH: hashCode("coffee")
  };
  const adapter = new MemoryAdapter(env);
  adapter.verifyIdToken = async () => ({ uid: "admin-1", email: "owner@example.test", email_verified: true });
  adapter.documents = new Map([
    ["website_settings/owner", document("website_settings/owner", { uid: "admin-1", email: "owner@example.test" })]
  ]);
  adapter.setCustomUserClaims = async () => {};

  const badRes = await handleRequest(
    new Request("https://worker.test/api/admin/unlock", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ idCard: "123456789012", favoriteThing: "tea" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(badRes.status, 403);

  const okRes = await handleRequest(
    new Request("https://worker.test/api/admin/unlock", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ idCard: "1234-5678901-2", favoriteThing: "Coffee" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
});

test("admin unlock supports direct single-step owner sign-in without Step 2 hashes and rejects non-owners", async () => {
  const env = {
    OWNER_EMAIL: "owner@example.test",
    ADMIN_SESSION_MINUTES: "60"
  };
  const adapter = new MemoryAdapter(env);
  adapter.documents = new Map([
    ["website_settings/owner", document("website_settings/owner", { uid: "admin-1", email: "owner@example.test" })]
  ]);
  adapter.setCustomUserClaims = async () => {};

  adapter.verifyIdToken = async () => ({ uid: "member-1", email: "member@example.test", email_verified: true });
  const nonOwnerRes = await handleRequest(
    new Request("https://worker.test/api/admin/unlock", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ direct: true })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(nonOwnerRes.status, 403);

  adapter.verifyIdToken = async () => ({ uid: "admin-1", email: "owner@example.test", email_verified: true });
  const ownerRes = await handleRequest(
    new Request("https://worker.test/api/admin/unlock", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ direct: true })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(ownerRes.status, 200);
  const ownerBody = await ownerRes.json();
  assert.equal(ownerBody.ok, true);
  assert.ok(ownerBody.unlockUntil > Date.now());

  const bootstrapEnv = { ...env };
  const bootstrapAdapter = new MemoryAdapter(bootstrapEnv);
  bootstrapAdapter.getDocument = async path => (path === "website_settings/owner" ? null : MemoryAdapter.prototype.getDocument.call(bootstrapAdapter, path));
  bootstrapAdapter.verifyIdToken = async () => ({ uid: "admin-1", email: "owner@example.test", email_verified: true });
  const bootstrapRes = await handleRequest(
    new Request("https://worker.test/api/admin/unlock", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ direct: true })
    }),
    bootstrapEnv,
    { adapter: bootstrapAdapter, rateLimit: false }
  );
  assert.equal(bootstrapRes.status, 200);
  assert.ok(bootstrapAdapter.writes.some(w => w[0] === "set" && w[1] === "website_settings/owner"));

  const brokenCredEnv = { ...env };
  const brokenCredAdapter = new MemoryAdapter(brokenCredEnv);
  brokenCredAdapter.verifyIdToken = async () => {
    throw new FirebaseRestError("OAuth token exchange", 400, "invalid_grant");
  };
  const brokenRes = await handleRequest(
    new Request("https://worker.test/api/admin/unlock", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ direct: true })
    }),
    brokenCredEnv,
    { adapter: brokenCredAdapter, rateLimit: false }
  );
  assert.equal(brokenRes.status, 503);
  const brokenBody = await brokenRes.json();
  assert.match(brokenBody.error, /invalid_grant/);
});

test("registration availability check blocks duplicate Gmail or Pakistani mobile without leaking PII", async () => {
  const env = {};
  const adapter = new MemoryAdapter(env);
  adapter.getUserByEmail = async email => (email === "member@example.test" ? { uid: "member-1", email } : null);
  const baseGetDoc = adapter.getDocument.bind(adapter);
  adapter.getDocument = async path => {
    if (path === "phones/923001112233") return document(path, { uid: "other-1" });
    return baseGetDoc(path);
  };

  const freeRes = await handleRequest(
    new Request("https://worker.test/api/public/check-registration", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fresh.user@example.test", mobile: "0311 9998877" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(freeRes.status, 200);
  assert.deepEqual(await freeRes.json(), {
    ok: true,
    emailAvailable: true,
    mobileAvailable: true,
    serverChecked: true
  });

  const dupRes = await handleRequest(
    new Request("https://worker.test/api/public/check-registration", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "MEMBER@EXAMPLE.TEST", mobile: "+92 300 1112233" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(dupRes.status, 200);
  assert.deepEqual(await dupRes.json(), {
    ok: true,
    emailAvailable: false,
    mobileAvailable: false,
    serverChecked: true
  });

  const selfRes = await handleRequest(
    new Request("https://worker.test/api/public/check-registration", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ email: "member@example.test", mobile: "0300-1112233" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(selfRes.status, 200);
  assert.deepEqual(await selfRes.json(), {
    ok: true,
    emailAvailable: true,
    mobileAvailable: false,
    serverChecked: true
  });
});

test("profile photo fallback stores, serves, and deletes validated JPEG avatars for signed-in users without Firebase Storage", async () => {
  const env = {};
  const adapter = new MemoryAdapter(env);
  const storedPhotos = new Map();
  const baseGetDoc = adapter.getDocument.bind(adapter);
  adapter.verifyIdToken = async token => {
    if (token === "pending-token") return { uid: "new-user-1", email: "new@example.test", email_verified: false };
    if (token === "member-token") return member;
    throw new Error("invalid token");
  };
  adapter.setDocument = async (path, fields) => {
    adapter.writes.push(["set", path, fields]);
    if (path.startsWith("profile_photos/")) storedPhotos.set(path, document(path, fields));
  };
  adapter.deleteDocument = async path => {
    adapter.writes.push(["delete", path]);
    storedPhotos.delete(path);
  };
  adapter.getDocument = async path => {
    if (path.startsWith("profile_photos/")) return storedPhotos.get(path) || null;
    return baseGetDoc(path);
  };

  const anonRes = await handleRequest(
    new Request("https://worker.test/api/account/profile-photo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}` })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(anonRes.status, 401);

  const badMimeRes = await handleRequest(
    new Request("https://worker.test/api/account/profile-photo", {
      method: "POST",
      headers: { authorization: "Bearer pending-token", "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${SAMPLE_JPEG_BASE64}` })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(badMimeRes.status, 400);

  const nonJpegMagic = Buffer.from("PNG_NOT_REALLY_JPEG_123456").toString("base64");
  const badMagicRes = await handleRequest(
    new Request("https://worker.test/api/account/profile-photo", {
      method: "POST",
      headers: { authorization: "Bearer pending-token", "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/jpeg;base64,${nonJpegMagic}` })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(badMagicRes.status, 400);

  const uploadRes = await handleRequest(
    new Request("https://worker.test/api/account/profile-photo", {
      method: "POST",
      headers: { authorization: "Bearer pending-token", "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}` })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(uploadRes.status, 200);
  assert.deepEqual(await uploadRes.json(), {
    ok: true,
    photoPath: "profile-photos/new-user-1/avatar.jpg",
    storage: "firestore"
  });

  const readRes = await handleRequest(
    new Request("https://worker.test/api/profile-photos/new-user-1", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(readRes.status, 200);
  assert.equal(readRes.headers.get("content-type"), "image/jpeg");
  const bytes = new Uint8Array(await readRes.arrayBuffer());
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  assert.equal(bytes[2], 0xff);

  // Member photo upload also syncs users/{uid}.profilePhotoPath and profile_cards/{uid}.photoPath when user exists
  const memberUploadRes = await handleRequest(
    new Request("https://worker.test/api/account/profile-photo", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}` })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(memberUploadRes.status, 200);
  assert.ok(
    adapter.writes.some(w => w[0] === "set" && w[1] === "users/member-1" && w[2]?.profilePhotoPath === "profile-photos/member-1/avatar.jpg"),
    "POST /api/account/profile-photo should sync users/{uid}.profilePhotoPath when user record exists"
  );

  const delRes = await handleRequest(
    new Request("https://worker.test/api/account/profile-photo", {
      method: "DELETE",
      headers: { authorization: "Bearer pending-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(delRes.status, 200);

  const missingAfterDel = await handleRequest(
    new Request("https://worker.test/api/profile-photos/new-user-1", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(missingAfterDel.status, 404);
});

test("admin auto-approve settings control user registration and post publishing while keeping safety filters active", async () => {
  const env = {};
  const adapter = new MemoryAdapter(env);
  const settingsState = {
    registrationOpen: true,
    maintenanceMode: false,
    autoApproveUsers: false,
    autoApprovePosts: false,
    countries: { Pakistan: true },
    announcement: ""
  };
  const createdPosts = new Map();
  const baseGetDoc = adapter.getDocument.bind(adapter);
  adapter.verifyIdToken = async token => {
    if (token === "Bearer admin-token" || token === "admin-token") return owner;
    if (token === "Bearer member-token" || token === "member-token") return member;
    if (token === "Bearer signup-token" || token === "signup-token") {
      return { uid: "fresh-user-1", email: "fresh@example.test", email_verified: true };
    }
    throw new Error("invalid token");
  };
  adapter.getDocument = async path => {
    if (path === "website_settings/public") return document(path, settingsState);
    if (path === "users/fresh-user-1") return null;
    if (path === "phones/923001234567" || path === "phones/923009876543") return null;
    if (path === "cities/lahore") return document(path, { name: "Lahore", province: "Punjab", country: "Pakistan", enabled: true });
    if (createdPosts.has(path)) return document(path, createdPosts.get(path));
    return baseGetDoc(path);
  };
  adapter.setDocument = async (path, fields, options) => {
    adapter.writes.push(["set", path, fields, options]);
    if (path === "website_settings/public") {
      Object.assign(settingsState, fields);
    }
    if (path.startsWith("lost_found_posts/")) {
      createdPosts.set(path, fields);
    }
  };
  adapter.addDocument = async (col, fields) => {
    adapter.writes.push(["add", col, fields]);
    if (col === "lost_found_posts") {
      const id = `auto-post-${createdPosts.size + 1}`;
      createdPosts.set(`lost_found_posts/${id}`, fields);
      return id;
    }
    return "created-document";
  };

  // Non-admin cannot change auto-approve toggles
  const nonAdminSettings = await handleRequest(
    new Request("https://worker.test/api/admin/settings", {
      method: "PUT",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ autoApproveUsers: true, autoApprovePosts: true })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(nonAdminSettings.status, 403);

  // Admin switches both auto-approve toggles ON
  const enableRes = await handleRequest(
    new Request("https://worker.test/api/admin/settings", {
      method: "PUT",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({
        registrationOpen: true,
        maintenanceMode: false,
        autoApproveUsers: true,
        autoApprovePosts: true,
        countries: { Pakistan: true },
        announcement: ""
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(enableRes.status, 200);
  assert.equal(settingsState.autoApproveUsers, true);
  assert.equal(settingsState.autoApprovePosts, true);

  // Admin can read current live settings via GET /api/admin/settings, while non-admins get 403
  const memberGetSettingsRes = await handleRequest(
    new Request("https://worker.test/api/admin/settings", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(memberGetSettingsRes.status, 403);

  const adminGetSettingsRes = await handleRequest(
    new Request("https://worker.test/api/admin/settings", {
      headers: { authorization: "Bearer admin-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(adminGetSettingsRes.status, 200);
  const adminSettingsBody = await adminGetSettingsRes.json();
  assert.equal(adminSettingsBody.ok, true);
  assert.equal(adminSettingsBody.settings?.autoApproveUsers, true);
  assert.equal(adminSettingsBody.settings?.autoApprovePosts, true);

  // User signup auto-approves immediately when autoApproveUsers is ON
  const autoUserRes = await handleRequest(
    new Request("https://worker.test/api/account/register", {
      method: "POST",
      headers: { authorization: "Bearer signup-token", "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Ayesha Khan",
        mobile: "03001234567",
        cityId: "lahore",
        provider: "password",
        photoPath: "profile-photos/fresh-user-1/avatar.jpg"
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(autoUserRes.status, 201);
  const autoUserBody = await autoUserRes.json();
  assert.equal(autoUserBody.profile?.status, "APPROVED");
  assert.equal(autoUserBody.profile?.autoApproved, true);

  // Post creation auto-approves when autoApprovePosts is ON & allows photo upload
  const autoPostRes = await handleRequest(
    new Request("https://worker.test/api/posts", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({
        postType: "FOUND",
        category: "Wallet",
        title: "Found black leather wallet",
        description: "Found near Liberty Market gate.",
        cityName: "Lahore",
        province: "Punjab",
        approximateLocation: "Liberty Market Lahore",
        eventDate: new Date().toISOString().slice(0, 10),
        photoCount: 1
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(autoPostRes.status, 201);
  const autoPostBody = await autoPostRes.json();
  assert.equal(autoPostBody.status, "APPROVED");

  const uploadUrlRes = await handleRequest(
    new Request(`https://worker.test/api/posts/${autoPostBody.id}/upload-url`, {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", index: 0 })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(uploadUrlRes.status, 200);

  // Safety filter STILL blocks phone numbers / external links even when autoApprovePosts is ON
  const unsafePostRes = await handleRequest(
    new Request("https://worker.test/api/posts", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({
        postType: "LOST",
        category: "Phone",
        title: "Lost phone call 03001234567",
        description: "Contact me on WhatsApp 03001234567 immediately.",
        cityName: "Lahore",
        province: "Punjab",
        approximateLocation: "Model Town Lahore",
        eventDate: new Date().toISOString().slice(0, 10)
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(unsafePostRes.status, 400);

  // Admin switches both auto-approve toggles OFF -> reverts to manual PENDING flow
  const disableRes = await handleRequest(
    new Request("https://worker.test/api/admin/settings", {
      method: "PUT",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({
        registrationOpen: true,
        maintenanceMode: false,
        autoApproveUsers: false,
        autoApprovePosts: false
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(disableRes.status, 200);
  assert.equal(settingsState.autoApproveUsers, false);
  assert.equal(settingsState.autoApprovePosts, false);

  const manualUserRes = await handleRequest(
    new Request("https://worker.test/api/account/register", {
      method: "POST",
      headers: { authorization: "Bearer signup-token", "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Bilal Ahmed",
        mobile: "03009876543",
        cityId: "lahore",
        provider: "password",
        photoPath: "profile-photos/fresh-user-1/avatar.jpg"
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(manualUserRes.status, 201);
  assert.equal((await manualUserRes.json()).profile?.status, "PENDING");

  const manualPostRes = await handleRequest(
    new Request("https://worker.test/api/posts", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({
        postType: "LOST",
        category: "Keys",
        title: "Lost Honda bike keys",
        description: "Lost near Gulberg main boulevard.",
        cityName: "Lahore",
        province: "Punjab",
        approximateLocation: "Gulberg Lahore",
        eventDate: new Date().toISOString().slice(0, 10)
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(manualPostRes.status, 201);
  assert.equal((await manualPostRes.json()).status, "PENDING");
});

test("admin report resolve/dismiss and pending return verification listing work cleanly", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const adapter = new MemoryAdapter(env);
  adapter.queryCollection = async (collectionPath, options) => {
    if (collectionPath === "returns") {
      const status = options?.filters?.[0]?.value;
      if (status === "AWAITING_ADMIN") {
        return [document("returns/published-post", {
          status: "AWAITING_ADMIN",
          ownerId: "other-1",
          finderId: "member-1",
          confirmations: { "other-1": FirestoreTimestamp.now(), "member-1": FirestoreTimestamp.now() },
          updatedAt: FirestoreTimestamp.now()
        })];
      }
      if (status === "VERIFIED") {
        return [document("returns/returned-post", {
          status: "VERIFIED",
          ownerId: "other-1",
          finderId: "member-1",
          verifiedAt: FirestoreTimestamp.now(),
          itemSnapshot: { title: "Blue wallet found", postType: "FOUND", cityName: "Lahore", photoCount: 1 }
        })];
      }
    }
    return [];
  };

  const nonAdminReportRes = await handleRequest(
    new Request("https://worker.test/api/admin/reports/report-1/resolve", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({})
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(nonAdminReportRes.status, 403);

  const resolveRes = await handleRequest(
    new Request("https://worker.test/api/admin/reports/report-1/resolve", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ note: "Duplicate removed." })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(resolveRes.status, 200);
  const resolveBody = await resolveRes.json();
  assert.equal(resolveBody.status, "RESOLVED");

  const returnsRes = await handleRequest(
    new Request("https://worker.test/api/admin/returned-items", {
      headers: { authorization: "Bearer admin-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(returnsRes.status, 200);
  const returnsBody = await returnsRes.json();
  assert.equal(returnsBody.items.length, 1);
  assert.equal(returnsBody.pending.length, 1);
  assert.equal(returnsBody.pending[0].status, "AWAITING_ADMIN");
  assert.equal(returnsBody.pending[0].ownerConfirmed, true);
  assert.equal(returnsBody.pending[0].finderConfirmed, true);
});

test("GET /api/profile-photos/:uid falls back to Firebase Storage when Firestore photo doc is missing and admin member endpoints expose profilePhotoPath", async () => {
  const env = {};
  const adapter = new MemoryAdapter(env);
  const originalGet = adapter.getDocument.bind(adapter);
  const originalReadStorage = adapter.readStorageObject.bind(adapter);
  const storagePhotos = new Map();
  const sampleJpegBytes = Uint8Array.from(Buffer.from(SAMPLE_JPEG_BASE64, "base64"));

  storagePhotos.set("profile-photos/storage-only-user/avatar.jpg", {
    contentType: "image/jpeg",
    bytes: sampleJpegBytes
  });

  adapter.getDocument = async path => {
    if (path === "profile_photos/storage-only-user" || path === "profile_photos/no-photo-user") {
      return null;
    }
    return originalGet(path);
  };
  adapter.readStorageObject = async path => {
    if (storagePhotos.has(path)) return storagePhotos.get(path);
    if (path.startsWith("profile-photos/")) {
      throw Object.assign(new Error("Not found"), { status: 404 });
    }
    return originalReadStorage(path);
  };

  // Fallback serves valid JPEG from Storage with no-cache header
  const fallbackRes = await handleRequest(
    new Request("https://worker.test/api/profile-photos/storage-only-user", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(fallbackRes.status, 200);
  assert.equal(fallbackRes.headers.get("content-type"), "image/jpeg");
  assert.equal(fallbackRes.headers.get("cache-control"), "private, no-cache");
  assert.equal(fallbackRes.headers.get("x-content-type-options"), "nosniff");
  const fallbackBytes = new Uint8Array(await fallbackRes.arrayBuffer());
  assert.equal(fallbackBytes[0], 0xff);
  assert.equal(fallbackBytes[1], 0xd8);
  assert.equal(fallbackBytes[2], 0xff);

  // Neither Firestore nor Storage has a photo -> 404
  const absentRes = await handleRequest(
    new Request("https://worker.test/api/profile-photos/no-photo-user", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(absentRes.status, 404);

  // Admin member detail includes profilePhotoPath field
  const detailRes = await handleRequest(
    new Request("https://worker.test/api/admin/members/member-1", {
      headers: { authorization: "Bearer admin-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.equal(Object.hasOwn(detailBody.member, "profilePhotoPath"), true);
});

test("inline post photos upload to Firestore, serve without Storage, and reject invalid payloads", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const adapter = new MemoryAdapter(env);
  const store = new Map();
  const origGet = adapter.getDocument.bind(adapter);
  const origSet = adapter.setDocument.bind(adapter);
  adapter.verifyIdToken = async token => {
    if (token === "Bearer owner-token" || token === "owner-token") return { uid: "member-1", email: "member@example.test", email_verified: true };
    if (token === "Bearer other-token" || token === "other-token") return { uid: "other-1", email: "other@example.test", email_verified: true };
    throw new Error("Invalid token");
  };
  adapter.getDocument = async path => {
    if (store.has(path)) return document(path, store.get(path));
    return origGet(path);
  };
  adapter.setDocument = async (path, fields) => {
    store.set(path, fields);
    return origSet(path, fields);
  };
  // Simulate unprovisioned/broken Firebase Storage bucket (storage/unknown)
  adapter.listStorageFiles = async () => { throw new Error("storage/unknown"); };

  store.set("lost_found_posts/post-inline-1", {
    ownerId: "member-1",
    postType: "LOST",
    category: "Other",
    title: "Red Helmet",
    description: "Lost near Tehsil Chowk",
    cityName: "Shorkot",
    province: "Punjab",
    approximateLocation: "Tehsil Chowk",
    eventDate: "2026-12-20",
    photoCount: 1,
    status: "APPROVED",
    expiryDate: future,
    publishedAt: FirestoreTimestamp.now(),
    createdAt: FirestoreTimestamp.now()
  });

  const jpegBytes = Uint8Array.from(Buffer.from(SAMPLE_JPEG_BASE64, "base64"));
  const validDataUrl = `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}`;

  // Reject wrong owner
  const wrongOwnerRes = await handleRequest(
    new Request("https://worker.test/api/posts/post-inline-1/photos/0", {
      method: "POST",
      headers: { authorization: "Bearer other-token", "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", dataUrl: validDataUrl })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(wrongOwnerRes.status, 404);

  // Reject spoofed signature
  const spoofedRes = await handleRequest(
    new Request("https://worker.test/api/posts/post-inline-1/photos/0", {
      method: "POST",
      headers: { authorization: "Bearer owner-token", "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", dataUrl: "data:image/jpeg;base64,bm90LWEtanBlZy1pbWFnZS1hdC1hbGw=" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(spoofedRes.status, 400);

  // Upload succeeds into Firestore
  const uploadRes = await handleRequest(
    new Request("https://worker.test/api/posts/post-inline-1/photos/0", {
      method: "POST",
      headers: { authorization: "Bearer owner-token", "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", dataUrl: validDataUrl })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(uploadRes.status, 200);
  const uploadBody = await uploadRes.json();
  assert.equal(uploadBody.ok, true);
  assert.equal(uploadBody.storage, "firestore");

  // Public post detail works without login and returns photo URL even though Storage throws
  const detailRes = await handleRequest(
    new Request("https://worker.test/api/public/posts/post-inline-1"),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(detailRes.status, 200);
  const postDetail = await detailRes.json();
  assert.equal(postDetail.post.isOwner, false);
  assert.deepEqual(postDetail.post.photos, ["/api/public/posts/post-inline-1/photos/0"]);

  // Public photo endpoint serves the JPEG directly from Firestore with nosniff
  const serveRes = await handleRequest(
    new Request("https://worker.test/api/public/posts/post-inline-1/photos/0"),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(serveRes.status, 200);
  assert.equal(serveRes.headers.get("content-type"), "image/jpeg");
  assert.equal(serveRes.headers.get("x-content-type-options"), "nosniff");
  const servedBytes = new Uint8Array(await serveRes.arrayBuffer());
  assert.deepEqual(Array.from(servedBytes), Array.from(jpegBytes));
});

test("Worker supports Shop creation, Reseller join/approval unique referral link, Partner apply/approval unique code, and rejects anonymous calls", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const store = new Map();
  const base = new MemoryAdapter(env);
  const adapter = {
    async verifyIdToken(token) { return base.verifyIdToken(token); },
    async getUser(uid) { return base.getUser(uid); },
    async getDocument(path) {
      if (store.has(path)) return document(path, store.get(path));
      return base.getDocument(path);
    },
    async queryCollection(col, opts = {}) {
      const filters = opts.filters || [];
      const out = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(`${col}/`)) continue;
        const ok = filters.every(f => {
          const field = f?.field ?? f?.fieldFilter?.field?.fieldPath;
          const expected = f?.value !== undefined
            ? f.value
            : (f?.fieldFilter?.value?.stringValue ?? f?.fieldFilter?.value?.booleanValue ?? f?.fieldFilter?.value?.integerValue);
          return !field || v[field] === expected;
        });
        if (ok) out.push(document(k, v));
      }
      return out;
    },
    async setDocument(path, fields) {
      store.set(path, { ...fields });
    },
    async updateDocument(path, fields) {
      const prev = store.get(path) || (await base.getDocument(path))?.fields || {};
      store.set(path, { ...prev, ...fields });
    },
    async deleteDocument(path) { store.delete(path); },
    async addDocument(col, fields) {
      const id = `doc_${store.size + 1}`;
      store.set(`${col}/${id}`, { ...fields });
      return id;
    },
    async runTransaction(work) { return base.runTransaction(work); }
  };

  // Unauthenticated callers must get 401
  for (const [path, payload] of [
    ["/api/shops", routeBodies["/api/shops"]],
    ["/api/resellers/join", routeBodies["/api/resellers/join"]],
    ["/api/partners/apply", routeBodies["/api/partners/apply"]]
  ]) {
    const anonRes = await handleRequest(
      new Request(`https://worker.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      }),
      env,
      { adapter, rateLimit: false }
    );
    assert.equal(anonRes.status, 401, `Expected 401 for anonymous POST ${path}`);
  }

  // Create Shop with JPEG logo data URL (no external OTP API required)
  const createShopRes = await handleRequest(
    new Request("https://worker.test/api/shops", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({
        ...routeBodies["/api/shops"],
        logoImageDataUrl: `data:image/jpeg;base64,${SAMPLE_JPEG_BASE64}`
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(createShopRes.status, 201);
  const shopData = await createShopRes.json();
  assert.equal(shopData.ok, true);
  assert.equal(shopData.shop.name, "Test Mobile Shop");
  assert.equal(shopData.shop.status, "PENDING_ADMIN");
  assert.ok(shopData.shop.logoUrl.startsWith("/api/public/media/"));

  // List own shops
  const myShopsRes = await handleRequest(
    new Request("https://worker.test/api/my/shops", {
      headers: { authorization: "Bearer member-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(myShopsRes.status, 200);
  const myShopsData = await myShopsRes.json();
  assert.equal(myShopsData.shops.length, 1);
  assert.equal(myShopsData.shops[0].id, shopData.shop.id);

  // Reseller join (new user) without OTP API -> PENDING_ADMIN with unique WM-* code
  store.set("users/member-1", { status: "APPROVED", email: member.email });
  adapter.verifyIdToken = async token => {
    if (token === "Bearer admin-token" || token === "admin-token") return owner;
    if (token === "Bearer member-token" || token === "member-token") return member;
    if (token === "Bearer new-token" || token === "new-token") return { uid: "new-user-1", email: "new@example.test", email_verified: true };
    throw new Error("invalid token");
  };
  const joinRes = await handleRequest(
    new Request("https://worker.test/api/resellers/join", {
      method: "POST",
      headers: { authorization: "Bearer new-token", "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Bilal Ahmed",
        phone: "03121234567",
        city: "Karachi",
        payoutMethod: "EASYPAISA",
        payoutTitle: "Bilal Ahmed",
        payoutNumber: "03121234567"
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(joinRes.status, 201);
  const joinBody = await joinRes.json();
  assert.equal(joinBody.ok, true);
  assert.equal(joinBody.reseller.status, "PENDING_ADMIN");
  assert.match(joinBody.reseller.code, /^WM-[A-Z0-9-]+$/);

  // Admin approves reseller -> workspace returns referral link with unique code
  const approveRes = await handleRequest(
    new Request("https://worker.test/api/admin/resellers/new-user-1/approve", {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ note: "Verified" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(approveRes.status, 200);
  const wsRes = await handleRequest(
    new Request("https://worker.test/api/reseller/workspace", {
      headers: { authorization: "Bearer new-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(wsRes.status, 200);
  const wsBody = await wsRes.json();
  assert.equal(wsBody.approved, true);
  assert.ok(wsBody.reseller.referralLinkPath.includes(`ref=${wsBody.reseller.code}`));

  // Partner apply without OTP API -> PENDING_ADMIN with unique WM-P* code -> Admin approve
  const applyRes = await handleRequest(
    new Request("https://worker.test/api/partners/apply", {
      method: "POST",
      headers: { authorization: "Bearer new-token", "content-type": "application/json" },
      body: JSON.stringify({
        role: "CITY_PARTNER",
        name: "Usman Khan",
        city: "Islamabad",
        whatsapp: "03451234567",
        payoutMethod: "JAZZCASH",
        payoutTitle: "Usman Khan",
        payoutNumber: "03451234567"
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(applyRes.status, 201);
  const applyBody = await applyRes.json();
  assert.equal(applyBody.ok, true);
  assert.equal(applyBody.partner.status, "PENDING_ADMIN");
  assert.match(applyBody.partner.partnerCode, /^WM-P/);

  // Another user trying to reuse new-user-1's payout wallet must be rejected (409)
  const dupWalletRes = await handleRequest(
    new Request("https://worker.test/api/resellers/join", {
      method: "POST",
      headers: { authorization: "Bearer member-token", "content-type": "application/json" },
      body: JSON.stringify({
        fullName: "Duplicate Test",
        phone: "03017654321",
        city: "Lahore",
        payoutMethod: "EASYPAISA",
        payoutTitle: "Duplicate Test",
        payoutNumber: "03121234567"
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(dupWalletRes.status, 409);

  const partnerApproveRes = await handleRequest(
    new Request(`https://worker.test/api/admin/partners/${applyBody.partner.id}/approve`, {
      method: "POST",
      headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
      body: JSON.stringify({ note: "Welcome" })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(partnerApproveRes.status, 200);
  const partnerApproveBody = await partnerApproveRes.json();
  assert.equal(partnerApproveBody.ok, true);
  assert.equal(partnerApproveBody.status, "APPROVED");

  // Bell notifications endpoint returns Reseller + Partner approval alerts to new-user-1
  const bellRes = await handleRequest(
    new Request("https://worker.test/api/my/notifications", {
      headers: { authorization: "Bearer new-token" }
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(bellRes.status, 200);
  const bellBody = await bellRes.json();
  assert.equal(bellBody.ok, true);
  assert.ok(bellBody.unreadCount >= 2);
  assert.ok(bellBody.notifications.some(n => n.type === "RESELLER_STATUS"));
  assert.ok(bellBody.notifications.some(n => n.type === "PARTNER_STATUS"));

  // Anonymous call to bell API must be rejected
  const anonBell = await handleRequest(new Request("https://worker.test/api/my/notifications"), env, { adapter, rateLimit: false });
  assert.equal(anonBell.status, 401);

  // Mark all read clears unread count
  const readAllRes = await handleRequest(
    new Request("https://worker.test/api/my/notifications/read-all", {
      method: "POST",
      headers: { authorization: "Bearer new-token", "content-type": "application/json" },
      body: JSON.stringify({})
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(readAllRes.status, 200);
  const bellAfter = await (await handleRequest(
    new Request("https://worker.test/api/my/notifications", {
      headers: { authorization: "Bearer new-token" }
    }),
    env,
    { adapter, rateLimit: false }
  )).json();
  assert.equal(bellAfter.unreadCount, 0);
});

test("Worker enforces delivered-order reviews, handles feedback & admin report, and publishes privacy-safe monthly champions", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const store = new Map();
  const adapter = new MemoryAdapter(env);
  const origGet = adapter.getDocument.bind(adapter);
  const origSet = adapter.setDocument.bind(adapter);
  const origUpdate = adapter.updateDocument.bind(adapter);
  const origDelete = adapter.deleteDocument.bind(adapter);
  const origQuery = adapter.queryCollection.bind(adapter);

  adapter.getDocument = async path => store.has(path) ? document(path, store.get(path)) : origGet(path);
  adapter.setDocument = async (path, data, opts) => {
    const prev = opts?.merge ? (store.get(path) || {}) : {};
    store.set(path, { ...prev, ...data });
    return origSet(path, data, opts);
  };
  adapter.updateDocument = async (path, patch) => {
    store.set(path, { ...(store.get(path) || {}), ...patch });
    return origUpdate(path, patch);
  };
  adapter.deleteDocument = async path => {
    store.delete(path);
    return origDelete(path);
  };
  adapter.queryCollection = async (col, opts) => {
    const matches = [];
    for (const [k, v] of store.entries()) {
      if (!k.startsWith(`${col}/`)) continue;
      const ok = (opts?.filters || []).every(f => {
        const key = f?.fieldFilter?.field?.fieldPath || f?.field;
        const val = f?.fieldFilter?.value?.stringValue ?? f?.value;
        return !key || v[key] === val;
      });
      if (ok) matches.push(document(k, v));
    }
    if (matches.length) return matches;
    return origQuery(col, opts);
  };

  // 1) Feedback submission (public) -> admin list
  const fbRes = await handleRequest(new Request("https://worker.test/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "SHOP_COMPLAINT", name: "Hassan", city: "Jhang", phone: "03001112233", shopName: "Test Shop", message: "Order late mila hai" })
  }), env, { adapter, rateLimit: false });
  assert.equal(fbRes.status, 201);
  const fbBody = await fbRes.json();
  assert.equal(fbBody.ok, true);

  const fbList = await handleRequest(new Request("https://worker.test/api/admin/feedback", {
    headers: { authorization: "Bearer admin-token" }
  }), env, { adapter, rateLimit: false });
  assert.equal(fbList.status, 200);
  const fbListBody = await fbList.json();
  assert.ok(fbListBody.feedback.some(x => x.id === fbBody.id));

  // 2) Delivered-order review gate: blocked when buyer has NO delivered order
  store.set("shops/shop-1", {
    ownerUid: "owner-shop-1",
    name: "Ahmed Kiryana",
    city: "Shorkot",
    status: "APPROVED",
    whatsapp: "03009998877"
  });
  const blockedRev = await handleRequest(new Request("https://worker.test/api/shops/shop-1/reviews", {
    method: "POST",
    headers: { authorization: "Bearer member-token", "content-type": "application/json" },
    body: JSON.stringify({ stars: 5, comment: "Great!" })
  }), env, { adapter, rateLimit: false });
  assert.equal(blockedRev.status, 403);

  store.set("shop_orders/ord-deliv-1", {
    orderCode: "WM-DEL1",
    shopId: "shop-1",
    buyerUid: "member-1",
    buyerName: "Fatima",
    buyerPhone: "03005556677",
    city: "Shorkot",
    status: "DELIVERED",
    totalAmount: 2400,
    createdAt: FirestoreTimestamp.now(),
    deliveredAt: FirestoreTimestamp.now()
  });

  const allowedRev = await handleRequest(new Request("https://worker.test/api/shops/shop-1/reviews", {
    method: "POST",
    headers: { authorization: "Bearer member-token", "content-type": "application/json" },
    body: JSON.stringify({ stars: 4, comment: "Cheeni time par mil gayi" })
  }), env, { adapter, rateLimit: false });
  assert.equal(allowedRev.status, 201);

  const pubRev = await handleRequest(new Request("https://worker.test/api/public/shops/shop-1/reviews"), env, { adapter, rateLimit: false });
  const pubRevBody = await pubRev.json();
  assert.equal(pubRevBody.ok, true);
  assert.equal(pubRevBody.reviews.some(r => "reviewerPhone" in r), false);

  // 3) Admin report returns rankings + 7-day chart + KPIs
  const repRes = await handleRequest(new Request("https://worker.test/api/admin/report?period=week", {
    headers: { authorization: "Bearer admin-token" }
  }), env, { adapter, rateLimit: false });
  assert.equal(repRes.status, 200);
  const rep = await repRes.json();
  assert.equal(rep.ok, true);
  assert.equal(rep.weeklyBars.bars.length, 7);
  assert.equal(rep.bestShop.id, "shop-1");

  // 4) Publish monthly champions and verify Hero Wall exposes zero PII
  const nowMk = new Date().toISOString().slice(0, 7);
  const pubChampRes = await handleRequest(new Request("https://worker.test/api/admin/hero-wall/publish-champions", {
    method: "POST",
    headers: { authorization: "Bearer admin-token", "content-type": "application/json" },
    body: JSON.stringify({ monthKey: nowMk })
  }), env, { adapter, rateLimit: false });
  assert.equal(pubChampRes.status, 200);
  const pubChamp = await pubChampRes.json();
  assert.equal(pubChamp.monthlyChampions.bestShop.name, "Ahmed Kiryana");
  assert.equal("whatsapp" in pubChamp.monthlyChampions.bestShop, false);

  const heroWallRes = await handleRequest(new Request("https://worker.test/api/public/hero-wall"), env, { adapter, rateLimit: false });
  const heroWall = await heroWallRes.json();
  assert.equal(heroWall.ok, true);
  assert.equal(heroWall.monthlyChampions?.bestShop?.name, "Ahmed Kiryana");
});

test("Worker locks all mutating shop dashboard actions with 403 until shop is APPROVED", async () => {
  const env = { OWNER_EMAIL: "owner@example.test", ADMIN_SESSION_MINUTES: "60" };
  const store = new Map();
  const adapter = new MemoryAdapter(env);
  const origGet = adapter.getDocument.bind(adapter);
  adapter.getDocument = async path => store.has(path) ? document(path, store.get(path)) : origGet(path);

  store.set("shops/shop-pending-1", {
    ownerUid: "member-1",
    name: "Nayi Dukaan",
    city: "Shorkot",
    whatsapp: "03001234567",
    category: "Grocery & General",
    status: "PENDING_ADMIN",
    isOpen: true,
    productCount: 0,
    createdAt: FirestoreTimestamp.now()
  });
  store.set("shop_products/prd-pending-1", {
    shopId: "shop-pending-1",
    ownerUid: "member-1",
    title: "Cheeni 1kg",
    price: 150,
    category: "Grocery & General",
    stockStatus: "IN_STOCK",
    stockCount: 10
  });
  store.set("shop_orders/ord-pending-1", {
    shopId: "shop-pending-1",
    shopOwnerUid: "member-1",
    status: "PENDING",
    orderCode: "WM-LOCK1"
  });

  const checks = [
    ["PUT", "/api/shops/shop-pending-1", { name: "Nayi Dukaan 2", city: "Shorkot", whatsapp: "03001234567" }],
    ["PATCH", "/api/shops/shop-pending-1/open", { isOpen: false }],
    ["POST", "/api/shops/shop-pending-1/products", { title: "Atta 10kg", price: 1200 }],
    ["PUT", "/api/products/prd-pending-1", { title: "Cheeni 2kg", price: 300 }],
    ["DELETE", "/api/products/prd-pending-1", null],
    ["POST", "/api/deals", { shopId: "shop-pending-1", productId: "prd-pending-1", planId: "DEAL_24H", dealPrice: 120, originalPrice: 150, paymentRef: "TXN99988" }],
    ["POST", "/api/orders/ord-pending-1/status", { status: "CONFIRMED" }]
  ];

  for (const [method, urlPath, body] of checks) {
    const res = await handleRequest(new Request(`https://worker.test${urlPath}`, {
      method,
      headers: { authorization: "Bearer member-token", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    }), env, { adapter, rateLimit: false });
    assert.equal(res.status, 403, `${method} ${urlPath} should be locked with 403 when shop is PENDING_ADMIN`);
    const data = await res.json();
    assert.match(String(data.error || ""), /Admin approval/i);
  }
});


