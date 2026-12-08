import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { test } from "node:test";
import {
  FirebaseRestAdapter,
  FirestoreFieldValue,
  FirestoreTimestamp,
  firebaseScopes
} from "../cloudflare-workers/firebase-rest.js";

const projectId = "demo-wapas-mila";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" }
});
const publicJwk = {
  ...createPublicKey(privateKey).export({ format: "jwk" }),
  alg: "RS256",
  kid: "test-kid",
  use: "sig"
};

function b64url(value) {
  return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
}

function makeJwt(claims, key = privateKey) {
  const head = b64url({ alg: "RS256", typ: "JWT", kid: "test-kid" });
  const body = b64url(claims);
  const signingInput = `${head}.${body}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), key).toString("base64url");
  return `${signingInput}.${signature}`;
}

function serviceAccount() {
  return JSON.stringify({
    type: "service_account",
    project_id: projectId,
    client_email: "worker-test@demo-wapas-mila.iam.gserviceaccount.com",
    private_key: privateKey,
    token_uri: "https://oauth2.googleapis.com/token"
  });
}

function baseEnv(overrides = {}) {
  return {
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccount(),
    ...overrides
  };
}

function createOAuthFetch(routes = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    calls.push({ url: url.href, init });
    if (url.href === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(init.body);
      const assertion = form.get("assertion");
      const [header, claims, signature] = assertion.split(".");
      const payload = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
      assert.equal(payload.iss, "worker-test@demo-wapas-mila.iam.gserviceaccount.com");
      assert.equal(payload.aud, "https://oauth2.googleapis.com/token");
      assert.ok(payload.scope);
      assert.equal(verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature, "base64url")
      ), true);
      return Response.json({ access_token: "mock-google-access-token", expires_in: 3600 });
    }
    if (url.href === "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com") {
      return Response.json({ keys: [publicJwk] }, {
        headers: { "cache-control": "public, max-age=3600" }
      });
    }
    const route = routes[`${init.method || "GET"} ${url.href}`];
    if (!route) throw new Error(`Unexpected mocked request: ${init.method || "GET"} ${url.href}`);
    return typeof route === "function" ? route(init) : Response.json(route);
  };
  return { fetchImpl, calls };
}

test("service-account OAuth assertion is signed, scoped, and cached", async () => {
  const { fetchImpl, calls } = createOAuthFetch();
  const adapter = new FirebaseRestAdapter(baseEnv(), fetchImpl);

  const first = await adapter.getServiceAccessToken(firebaseScopes.datastore);
  const second = await adapter.getServiceAccessToken(firebaseScopes.datastore);

  assert.equal(first, "mock-google-access-token");
  assert.equal(second, first);
  assert.equal(calls.filter(call => call.url === "https://oauth2.googleapis.com/token").length, 1);
});

test("service-account errors do not include credential contents", async () => {
  const secretText = "do-not-print-this-private-key";
  const adapter = new FirebaseRestAdapter({
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_SERVICE_ACCOUNT_JSON: secretText
  });

  await assert.rejects(
    adapter.getServiceAccessToken(firebaseScopes.datastore),
    error => !error.message.includes(secretText) && /valid JSON/.test(error.message)
  );
});

test("Firebase ID tokens require the correct signature, issuer, audience, and expiry", async () => {
  const { fetchImpl } = createOAuthFetch();
  const adapter = new FirebaseRestAdapter(baseEnv(), fetchImpl, () => 1_800_000_000_000);
  const now = 1_800_000_000;
  const valid = makeJwt({
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: "member-1",
    iat: now,
    exp: now + 3600,
    auth_time: now,
    email: "member@example.test",
    email_verified: true
  });

  const decoded = await adapter.verifyIdToken(valid, { checkRevoked: false });
  assert.equal(decoded.uid, "member-1");
  assert.equal(decoded.email_verified, true);

  const wrongAudience = makeJwt({
    aud: "another-project",
    iss: `https://securetoken.google.com/${projectId}`,
    sub: "member-1",
    iat: now,
    exp: now + 3600,
    auth_time: now
  });
  await assert.rejects(adapter.verifyIdToken(wrongAudience, { checkRevoked: false }), /invalid or expired/);
  await assert.rejects(adapter.verifyIdToken(`${valid.slice(0, -2)}xx`, { checkRevoked: false }));
});

test("Auth Emulator tokens are accepted only through the loopback emulator lookup", async () => {
  const now = 1_800_000_000;
  const claims = {
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: "emulator-user",
    iat: now,
    exp: now + 3600,
    auth_time: now,
    email_verified: true
  };
  const token = `${b64url({ alg: "none", typ: "JWT" })}.${b64url(claims)}.`;
  let lookupCount = 0;
  const adapter = new FirebaseRestAdapter({
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099"
  }, async (url, init) => {
    lookupCount++;
    assert.equal(url, "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:lookup?key=fake-api-key");
    assert.equal(JSON.parse(init.body).idToken, token);
    return Response.json({ users: [{ localId: "emulator-user", validSince: String(now - 1) }] });
  }, () => now * 1000);

  const decoded = await adapter.verifyIdToken(token);
  assert.equal(decoded.uid, "emulator-user");
  assert.equal(lookupCount, 1);
});

test("revoked and disabled accounts fail Admin-style ID-token verification", async () => {
  const now = 1_800_000_000;
  const valid = makeJwt({
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: "member-1",
    iat: now,
    exp: now + 3600,
    auth_time: now
  });
  const accountUrl = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:lookup`;
  const { fetchImpl } = createOAuthFetch({
    [`POST ${accountUrl}`]: {
      users: [{ localId: "member-1", validSince: String(now + 1), disabled: false }]
    }
  });
  const adapter = new FirebaseRestAdapter(baseEnv(), fetchImpl, () => now * 1000);

  await assert.rejects(adapter.verifyIdToken(valid), /revoked or the account is disabled/);
});

test("Auth Admin REST preserves custom-claim replacement and token-revocation operations", async () => {
  const accountUrl = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:update`;
  const updateBodies = [];
  const { fetchImpl } = createOAuthFetch({
    [`POST ${accountUrl}`]: init => {
      updateBodies.push(JSON.parse(init.body));
      return Response.json({ localId: "owner-1" });
    }
  });
  const now = 1_800_000_123_000;
  const adapter = new FirebaseRestAdapter(baseEnv(), fetchImpl, () => now);

  await adapter.setCustomUserClaims("owner-1", { superAdmin: true, unlockUntil: now + 60_000 });
  await adapter.revokeRefreshTokens("owner-1");

  assert.deepEqual(updateBodies, [
    {
      localId: "owner-1",
      customAttributes: JSON.stringify({ superAdmin: true, unlockUntil: now + 60_000 })
    },
    { localId: "owner-1", validSince: "1800000123" }
  ]);
});

test("Firestore REST encodes timestamps and honors user-token authorization", async () => {
  let observed;
  const fetchImpl = async (input, init) => {
    observed = { url: new URL(input), init };
    return Response.json({
      name: `projects/${projectId}/databases/(default)/documents/cities/test`,
      fields: {
        enabled: { booleanValue: true },
        createdAt: { timestampValue: "2026-01-02T03:04:05.123456789Z" }
      },
      createTime: "2026-01-02T03:04:05.123456789Z"
    });
  };
  const adapter = new FirebaseRestAdapter({
    FIREBASE_PROJECT_ID: projectId,
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080"
  }, fetchImpl);

  const document = await adapter.getDocument("cities/test", { idToken: "emulator-id-token" });
  assert.equal(observed.url.href, `http://127.0.0.1:8080/v1/projects/${projectId}/databases/(default)/documents/cities/test`);
  assert.equal(observed.init.headers.authorization, "Bearer emulator-id-token");
  assert.equal(document.fields.enabled, true);
  assert.ok(document.fields.createdAt instanceof FirestoreTimestamp);
  assert.equal(document.fields.createdAt.seconds, 1767323045);
  assert.equal(document.fields.createdAt.nanoseconds, 123456789);
});

test("Firestore transactions encode transforms and retry aborted commits", async () => {
  let attempts = 0;
  const committedWrites = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname.endsWith(":beginTransaction")) {
      attempts++;
      return Response.json({ transaction: `tx-${attempts}` });
    }
    if (url.pathname.endsWith("/users/member-1")) {
      return Response.json({
        name: `projects/${projectId}/databases/(default)/documents/users/member-1`,
        fields: { status: { stringValue: "PENDING" } }
      });
    }
    if (url.pathname.endsWith(":commit")) {
      const body = JSON.parse(init.body);
      committedWrites.push(body);
      if (attempts === 1) {
        return Response.json({ error: { status: "ABORTED" } }, { status: 409 });
      }
      return Response.json({ writeResults: [{}] });
    }
    if (url.pathname.endsWith(":rollback")) return new Response(null, { status: 200 });
    throw new Error(`Unexpected Firestore request: ${url.href}`);
  };
  const adapter = new FirebaseRestAdapter({
    FIREBASE_PROJECT_ID: projectId,
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080"
  }, fetchImpl);

  const result = await adapter.runTransaction(async tx => {
    const user = await tx.getDocument("users/member-1");
    tx.update("users/member-1", {
      status: "APPROVED",
      statusUpdatedAt: FirestoreFieldValue.serverTimestamp(),
      statusBeforeBlock: FirestoreFieldValue.delete()
    });
    return user.fields.status;
  });

  assert.equal(result, "PENDING");
  assert.equal(attempts, 2);
  assert.equal(committedWrites.length, 2);
  const write = committedWrites[1].writes[0];
  assert.deepEqual(write.update.fields.status, { stringValue: "APPROVED" });
  assert.deepEqual(write.updateMask.fieldPaths, ["status", "statusUpdatedAt", "statusBeforeBlock"]);
  assert.deepEqual(write.updateTransforms, [{
    fieldPath: "statusUpdatedAt",
    setToServerValue: "REQUEST_TIME"
  }]);
  assert.equal(write.currentDocument.exists, true);
});

test("emulator host settings reject non-loopback hosts", () => {
  assert.throws(
    () => new FirebaseRestAdapter({
      FIREBASE_PROJECT_ID: projectId,
      FIRESTORE_EMULATOR_HOST: "example.com:8080"
    }),
    /loopback emulator host/
  );
});
