import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { hashCode } from "../server/codeHash.js";
import { handleRequest } from "../cloudflare-workers/app.js";

const projectId = "demo-wapas-mila";
const authOrigin = "http://127.0.0.1:9099";
const firestoreOrigin = "http://127.0.0.1:8080";
const storageOrigin = "http://127.0.0.1:9199";
const bucket = `${projectId}.firebasestorage.app`;

async function requestJson(url, body, options = {}) {
  const response = await fetch(url, {
    method: options.method || "POST",
    headers: {
      "content-type": "application/json",
      ...(options.headers || {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const payload = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${options.method || "POST"} ${url} returned ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function seedDocument(path, fields) {
  const url = `${firestoreOrigin}/v1/projects/${projectId}/databases/(default)/documents/${path}`;
  await requestJson(url, { fields }, {
    method: "PATCH",
    headers: { authorization: "Bearer owner" }
  });
}

test("Worker Auth, Firestore, and Storage REST paths integrate with local Firebase emulators", {
  timeout: 60_000
}, async t => {
  try {
    await Promise.all([9099, 8080, 9199].map(port => fetch(`http://127.0.0.1:${port}/`)));
  } catch {
    t.skip("Start Firebase Auth, Firestore, and Storage emulators to run this integration test.");
    return;
  }
  const email = `worker-${randomUUID()}@example.test`;
  const password = "LocalEmulatorTest123!";
  const authKey = "fake-api-key";
  const signUp = await requestJson(
    `${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${authKey}`,
    { email, password, returnSecureToken: true }
  );
  await requestJson(
    `${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:update?key=${authKey}`,
    { localId: signUp.localId, emailVerified: true },
    { headers: { authorization: "Bearer owner" } }
  );
  const signIn = await requestJson(
    `${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${authKey}`,
    { email, password, returnSecureToken: true }
  );
  const uid = signIn.localId;

  await seedDocument(`users/${uid}`, {
    uid: { stringValue: uid },
    fullName: { stringValue: "Emulator Member" },
    email: { stringValue: email },
    status: { stringValue: "APPROVED" },
    role: { stringValue: "user" },
    warningCount: { integerValue: "0" },
    monthlyStars: { integerValue: "0" },
    reputationScore: { integerValue: "100" }
  });
  await seedDocument("website_settings/owner", {
    uid: { stringValue: uid },
    email: { stringValue: email }
  });
  await seedDocument("website_settings/public", {
    registrationOpen: { booleanValue: true },
    maintenanceMode: { booleanValue: false }
  });
  await seedDocument("notifications/emulator-read-test", {
    uid: { stringValue: uid },
    read: { booleanValue: false }
  });

  const env = {
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    FIRESTORE_EMULATOR_ADMIN: "true",
    FIREBASE_STORAGE_EMULATOR_HOST: "127.0.0.1:9199",
    FIREBASE_STORAGE_BUCKET: bucket,
    OWNER_EMAIL: email,
    ADMIN_SESSION_MINUTES: "60",
    RATE_LIMIT_HMAC_KEY: "local-emulator-only-hmac-key-0123456789",
    ADMIN_CODE_HASH: hashCode("emulator-admin-code")
  };

  const postBody = {
    title: "Lost blue wallet",
    description: "A wallet was lost near the public park.",
    category: "Wallet",
    cityName: "Lahore",
    province: "Punjab",
    approximateLocation: "Near the public park",
    eventDate: new Date().toISOString().slice(0, 10),
    postType: "LOST",
    photoCount: 1
  };
  const created = await handleRequest(new Request("https://worker.test/api/posts", {
    method: "POST",
    headers: {
      authorization: `Bearer ${signIn.idToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(postBody)
  }), env, { rateLimit: false });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = await created.json();
  const postId = createdBody.id;
  assert.equal(createdBody.status, "PENDING");
  const pendingPostResponse = await fetch(
    `${firestoreOrigin}/v1/projects/${projectId}/databases/(default)/documents/lost_found_posts/${postId}`,
    { headers: { authorization: "Bearer owner" } }
  );
  assert.equal(pendingPostResponse.status, 200);
  const pendingPost = await pendingPostResponse.json();
  assert.equal(pendingPost.fields.status.stringValue, "PENDING");

  const uploadResponse = await handleRequest(new Request(`https://worker.test/api/posts/${postId}/upload-url`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${signIn.idToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ contentType: "image/jpeg", index: 0 })
  }), env, { rateLimit: false });
  assert.equal(uploadResponse.status, 200, await uploadResponse.clone().text());
  const uploadUrl = (await uploadResponse.json()).uploadUrl;
  const upload = await fetch(uploadUrl, {
    method: "PUT",
    headers: { authorization: "Bearer owner", "content-type": "image/jpeg" },
    body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
  });
  assert.equal(upload.status, 200, await upload.text());

  const publishedAt = new Date();
  const expiryDate = new Date(publishedAt.getTime() + 14 * 24 * 60 * 60 * 1000);
  await seedDocument(`lost_found_posts/${postId}`, {
    postType: { stringValue: "LOST" },
    status: { stringValue: "APPROVED" },
    title: { stringValue: postBody.title },
    description: { stringValue: postBody.description },
    category: { stringValue: postBody.category },
    brand: { stringValue: "" },
    color: { stringValue: "" },
    cityName: { stringValue: postBody.cityName },
    province: { stringValue: postBody.province },
    country: { stringValue: "Pakistan" },
    approximateLocation: { stringValue: postBody.approximateLocation },
    eventDate: { stringValue: postBody.eventDate },
    ownerId: { stringValue: uid },
    photoCount: { integerValue: "1" },
    createdAt: { timestampValue: publishedAt.toISOString() },
    updatedAt: { timestampValue: publishedAt.toISOString() },
    publishedAt: { timestampValue: publishedAt.toISOString() },
    expiryDate: { timestampValue: expiryDate.toISOString() }
  });
  const listing = await handleRequest(new Request("https://worker.test/api/public/posts", {
    headers: { authorization: `Bearer ${signIn.idToken}` }
  }), env, { rateLimit: false });
  assert.equal(listing.status, 200, await listing.clone().text());
  const listed = (await listing.json()).posts.find(post => post.id === postId);
  assert.ok(listed);
  assert.equal("ownerId" in listed, false);

  const photoResponse = await handleRequest(
    new Request(`https://worker.test/api/public/posts/${postId}/photos/0`),
    env,
    { rateLimit: false }
  );
  assert.equal(photoResponse.status, 200);
  assert.equal(photoResponse.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Array.from(new Uint8Array(await photoResponse.arrayBuffer())), [0xff, 0xd8, 0xff, 0xd9]);

  const adminUnlock = await handleRequest(new Request("https://worker.test/api/admin/unlock", {
    method: "POST",
    headers: {
      authorization: `Bearer ${signIn.idToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ code: "emulator-admin-code" })
  }), env, { rateLimit: false });
  assert.equal(adminUnlock.status, 200, await adminUnlock.clone().text());

  const refreshed = await requestJson(
    `${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${authKey}`,
    { email, password, returnSecureToken: true }
  );
  const cityName = `Emulator ${randomUUID().slice(0, 8)}`;
  const city = await handleRequest(new Request("https://worker.test/api/admin/cities", {
    method: "POST",
    headers: {
      authorization: `Bearer ${refreshed.idToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ name: cityName, province: "Punjab", country: "Pakistan" })
  }), env, { rateLimit: false });
  assert.equal(city.status, 200, await city.clone().text());

  const storedPostResponse = await fetch(
    `${firestoreOrigin}/v1/projects/${projectId}/databases/(default)/documents/lost_found_posts/${postId}`,
    { headers: { authorization: "Bearer owner" } }
  );
  assert.equal(storedPostResponse.status, 200);
  const storedPost = await storedPostResponse.json();
  assert.equal(storedPost.fields.ownerId.stringValue, uid);
  assert.equal(storedPost.fields.status.stringValue, "APPROVED");

  const notification = await handleRequest(new Request(
    "https://worker.test/api/notifications/emulator-read-test/read",
    {
      method: "POST",
      headers: { authorization: `Bearer ${signIn.idToken}` }
    }
  ), env, { rateLimit: false });
  assert.equal(notification.status, 200, await notification.clone().text());
  const storedNotification = await fetch(
    `${firestoreOrigin}/v1/projects/${projectId}/databases/(default)/documents/notifications/emulator-read-test`,
    { headers: { authorization: "Bearer owner" } }
  ).then(response => response.json());
  assert.equal(storedNotification.fields.read.booleanValue, true);

  const rateLimited = await handleRequest(
    new Request("https://worker.test/api/notification-capabilities"),
    env
  );
  assert.equal(rateLimited.status, 200, await rateLimited.clone().text());
});
