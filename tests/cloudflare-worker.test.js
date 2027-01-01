import assert from "node:assert/strict";
import { test } from "node:test";
import { apiRouteInventory, handleRequest } from "../cloudflare-workers/app.js";
import { FirebaseRestAdapter } from "../cloudflare-workers/firebase-rest.js";
import worker from "../cloudflare-workers/index.js";

test("Worker serves the root page from the static index asset", async () => {
  let requestedPath = "";
  const response = await worker.fetch(
    new Request("https://worker.local/"),
    {
      ASSETS: {
        async fetch(request) {
          requestedPath = new URL(request.url).pathname;
          return new Response("<!doctype html><title>Wapas Mila</title>", {
            headers: { "content-type": "text/html; charset=utf-8" }
          });
        }
      }
    }
  );
  assert.equal(requestedPath, "/index.html");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Wapas Mila/);
});

test("Worker app exposes health and the complete server API route inventory", async () => {
  const response = await handleRequest(new Request("https://worker.local/api/health"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.runtime, "cloudflare-workers");
  assert.equal(body.provinces, 7);
  assert.equal(body.migratedRoutes.length, 177);
  assert.equal(apiRouteInventory.length, 176);
  assert.equal(body.migratedRoutes.length, apiRouteInventory.length + 1);
  assert.ok(body.migratedRoutes.includes("POST /api/posts/:id/photos/:index"));
  assert.ok(body.migratedRoutes.includes("DELETE /api/admin/posts/:id"));
  assert.ok(body.migratedRoutes.includes("GET /api/admin/settings"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/cities/all-pakistan"));
  assert.ok(body.migratedRoutes.includes("GET /api/public/welcome-photos"));
  assert.ok(body.migratedRoutes.includes("POST /api/account/register"));
  assert.ok(body.migratedRoutes.includes("POST /api/account/profile-photo"));
  assert.ok(body.migratedRoutes.includes("DELETE /api/account/profile-photo"));
  assert.ok(body.migratedRoutes.includes("GET /api/profile-photos/:uid"));
  assert.ok(body.migratedRoutes.includes("POST /api/public/check-registration"));
  assert.ok(body.migratedRoutes.includes("POST /api/ai/assist"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/unlock"));
  assert.ok(body.migratedRoutes.includes("POST /api/contact"));
  assert.ok(body.migratedRoutes.includes("POST /api/public/contact"));
  assert.ok(body.migratedRoutes.includes("GET /api/me/contact-messages"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/email-deliveries/retry-all"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/email-deliveries/:id/mark-handled"));
  assert.ok(body.migratedRoutes.includes("GET /api/community/messages"));
  assert.ok(body.migratedRoutes.includes("POST /api/community/messages"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/community-messages/:id/reply"));
  assert.ok(body.migratedRoutes.includes("POST /api/chats/:chatId/messages"));
  assert.ok(body.migratedRoutes.includes("POST /api/attachments/:id/scan"));
  assert.ok(body.migratedRoutes.includes("POST /api/location/verify"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/reports/:id/:action"));
  assert.ok(body.migratedRoutes.includes("POST /api/shops"));
  assert.ok(body.migratedRoutes.includes("GET /api/my/shops"));
  assert.ok(body.migratedRoutes.includes("POST /api/resellers/join"));
  assert.ok(body.migratedRoutes.includes("GET /api/reseller/workspace"));
  assert.ok(body.migratedRoutes.includes("POST /api/partners/apply"));
  assert.ok(body.migratedRoutes.includes("POST /api/deals"));
  assert.ok(body.migratedRoutes.includes("POST /api/orders"));
  assert.ok(body.migratedRoutes.includes("GET /api/public/earn-highlights"));
  assert.ok(body.migratedRoutes.includes("POST /api/payments/verify-and-submit"));
  assert.ok(body.migratedRoutes.includes("GET /api/admin/payment-requests"));
  assert.ok(body.migratedRoutes.includes("GET /api/my/notifications"));
  assert.ok(body.migratedRoutes.includes("POST /api/my/notifications/read-all"));
});

test("Worker app returns JSON 404 for unknown API routes", async () => {
  const response = await handleRequest(
    new Request("https://worker.local/api/not-a-route"),
    {},
    { rateLimit: false }
  );
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Not found." });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("Worker app keeps protected routes behind Firebase authentication", async () => {
  const adapter = {
    async verifyIdToken() {
      throw new Error("invalid token");
    }
  };
  const response = await handleRequest(
    new Request("https://worker.local/api/saved-searches"),
    {},
    { adapter, rateLimit: false }
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Please sign in again." });
});

test("Worker app returns security headers on API responses", async () => {
  const response = await handleRequest(new Request("https://worker.local/api/health"));
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("Worker serves private admin portal at /wm-ops-7x9k and blocks public admin paths", async () => {
  let fetchedAssetPath = "";
  const assetsEnv = {
    ASSETS: {
      async fetch(request) {
        fetchedAssetPath = new URL(request.url).pathname;
        return new Response("<!doctype html><title>Private Operations Gate</title>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      }
    }
  };

  const adminRes = await worker.fetch(new Request("https://wapas-mila.salmanghania32.workers.dev/wm-ops-7x9k"), assetsEnv);
  assert.equal(adminRes.status, 200);
  assert.equal(fetchedAssetPath, "/wm-ops-7x9k.html");
  assert.equal(adminRes.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(adminRes.headers.get("cache-control"), "no-store");

  const slashRes = await worker.fetch(new Request("https://wapas-mila.salmanghania32.workers.dev/wm-ops-7x9k/"), assetsEnv);
  assert.equal(slashRes.status, 302);
  assert.equal(slashRes.headers.get("location"), "https://wapas-mila.salmanghania32.workers.dev/wm-ops-7x9k");

  for (const blocked of ["/admin.html", "/admin", "/admin/", "/admin-portal", "/staff-portal", "/wm-ops-7x9k.html"]) {
    const blockedRes = await worker.fetch(new Request(`https://wapas-mila.salmanghania32.workers.dev${blocked}`), assetsEnv);
    assert.equal(blockedRes.status, 404, `Expected 404 for ${blocked}`);
  }

  for (const scriptPath of ["/admin.js", "/admin-boot.js", "/admin-extras.js"]) {
    const scriptRes = await worker.fetch(new Request(`https://wapas-mila.salmanghania32.workers.dev${scriptPath}`), assetsEnv);
    assert.equal(scriptRes.status, 200, `Expected 200 for ${scriptPath}`);
    assert.equal(fetchedAssetPath, scriptPath);
  }
});

test("Worker falls back to ephemeral in-memory rate limiting when RATE_LIMIT_HMAC_KEY is missing and reports clear unlock setup status", async () => {
  const healthRes = await handleRequest(new Request("https://worker.local/api/health"), {
    OWNER_EMAIL: "salmanghania32@gmail.com"
  });
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.adminConfigured, false);
  assert.equal(health.ownerEmailConfigured, true);
  assert.equal(health.adminUnlockReady, false);

  const notFoundApi = await handleRequest(new Request("https://worker.local/api/nonexistent-route"), {});
  assert.equal(notFoundApi.status, 404);

  const unlockRes = await handleRequest(new Request("https://worker.local/api/admin/unlock", {
    method: "POST",
    headers: { authorization: "Bearer fake-token", "content-type": "application/json" },
    body: JSON.stringify({ idCard: "1234567890123", favoriteThing: "coffee" })
  }), { OWNER_EMAIL: "salmanghania32@gmail.com" });
  assert.equal(unlockRes.status, 503);
  const unlockBody = await unlockRes.json();
  assert.match(unlockBody.error, /FIREBASE_SERVICE_ACCOUNT_JSON/);
});

test("FirebaseRestAdapter invokes fetch without binding `this` to the adapter (Cloudflare Workers compatibility)", async () => {
  const strictFetch = function () {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Illegal invocation");
    }
    return Promise.resolve(new Response(JSON.stringify({ keys: [] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    }));
  };
  const adapter = new FirebaseRestAdapter({ FIREBASE_PROJECT_ID: "wapas-mila" }, strictFetch);
  const fakeHeader = Buffer.from(JSON.stringify({ alg: "RS256", kid: "missing-kid" })).toString("base64url");
  const fakePayload = Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url");
  await assert.rejects(
    () => adapter.verifyIdToken(`${fakeHeader}.${fakePayload}.sig`, { checkRevoked: false }),
    err => err.message === "Firebase ID token signing key was not found."
  );
});

test("Worker /api/notification-capabilities and /api/health reflect EMAIL_API_KEY and EMAIL_FROM", async () => {
  const unconfiguredCap = await handleRequest(new Request("https://worker.local/api/notification-capabilities"), {});
  assert.equal(unconfiguredCap.status, 200);
  assert.equal((await unconfiguredCap.json()).emailAlerts, false);

  const configuredEnv = {
    FIREBASE_PROJECT_ID: "wapas-mila",
    EMAIL_API_KEY: "re_test_placeholder_key",
    EMAIL_FROM: "Wapas Mila <noreply@wapasmila.store>",
    PUBLIC_SITE_URL: "https://wapasmila.store"
  };
  const configuredCap = await handleRequest(new Request("https://worker.local/api/notification-capabilities"), configuredEnv);
  assert.equal(configuredCap.status, 200);
  assert.deepEqual(await configuredCap.json(), { ok: true, emailAlerts: true, pushAlerts: true });

  const healthRes = await handleRequest(new Request("https://worker.local/api/health"), configuredEnv);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.emailConfigured, true);
  assert.equal(health.emailFromConfigured, true);
  assert.equal(health.emailProviderSource, "EMAIL_API_KEY");
  assert.equal(health.publicSiteUrl, "https://wapasmila.store");

  const aliasEnv = {
    FIREBASE_PROJECT_ID: "wapas-mila",
    RESEND_API_KEY: "Bearer re_alias_placeholder",
    EMAIL_FROM: "Wapas Mila <noreply@wapasmila.store>",
    PUBLIC_SITE_URL: "https://wapasmila.store"
  };
  const aliasHealth = await (await handleRequest(new Request("https://worker.local/api/health"), aliasEnv)).json();
  assert.equal(aliasHealth.emailConfigured, true);
  assert.equal(aliasHealth.emailProviderSource, "RESEND_API_KEY");
});
