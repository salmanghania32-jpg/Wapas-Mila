import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequest } from "../cloudflare-pages/functions/api/[[path]].js";

test("Pages proxy forwards API path, query, method, body, and authorization", async () => {
  const originalFetch = globalThis.fetch;
  let forwarded;
  globalThis.fetch = async request => {
    forwarded = request;
    return new Response("created", { status: 201 });
  };

  try {
    const request = new Request("https://site.pages.dev/api/posts?city=1", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json"
      },
      body: JSON.stringify({ title: "Test post" })
    });
    const response = await onRequest({
      request,
      env: { RENDER_API_ORIGIN: "https://api.onrender.com" }
    });

    assert.equal(response.status, 201);
    assert.equal(forwarded.url, "https://api.onrender.com/api/posts?city=1");
    assert.equal(forwarded.method, "POST");
    assert.equal(forwarded.headers.get("authorization"), "Bearer test-token");
    assert.deepEqual(await forwarded.json(), { title: "Test post" });
    assert.equal(await response.text(), "created");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Pages proxy rejects a missing or non-HTTPS Render origin", async () => {
  const request = new Request("https://site.pages.dev/api/health");
  const missing = await onRequest({ request, env: {} });
  const insecure = await onRequest({
    request,
    env: { RENDER_API_ORIGIN: "http://api.onrender.com" }
  });

  assert.equal(missing.status, 503);
  assert.equal(insecure.status, 500);

  for (const RENDER_API_ORIGIN of [
    "https://user:password@api.onrender.com",
    "https://api.onrender.com/base",
    "https://api.onrender.com?query=value",
    "https://api.onrender.com#fragment"
  ]) {
    const invalid = await onRequest({ request, env: { RENDER_API_ORIGIN } });
    assert.equal(invalid.status, 500);
  }
});

test("Pages proxy accepts the Cloudflare Worker origin variable", async () => {
  const originalFetch = globalThis.fetch;
  let destination;
  globalThis.fetch = async request => {
    destination = request.url;
    return new Response("worker", { status: 200 });
  };

  try {
    const response = await onRequest({
      request: new Request("https://site.pages.dev/api/health"),
      env: { WORKER_API_ORIGIN: "https://wapas-mila-api.workers.dev" }
    });

    assert.equal(response.status, 200);
    assert.equal(destination, "https://wapas-mila-api.workers.dev/api/health");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
