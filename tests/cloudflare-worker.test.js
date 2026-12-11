import assert from "node:assert/strict";
import { test } from "node:test";
import { apiRouteInventory, handleRequest } from "../cloudflare-workers/app.js";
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
  assert.equal(body.migratedRoutes.length, 75);
  assert.equal(apiRouteInventory.length, 74);
  assert.ok(body.migratedRoutes.includes("POST /api/ai/assist"));
  assert.ok(body.migratedRoutes.includes("POST /api/admin/unlock"));
  assert.ok(body.migratedRoutes.includes("POST /api/contact"));
  assert.ok(body.migratedRoutes.includes("POST /api/chats/:chatId/messages"));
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
