import assert from "node:assert/strict";
import { test } from "node:test";
import { handleRequest } from "../cloudflare-workers/app.js";

test("Worker app exposes the migrated health endpoint", async () => {
  const response = await handleRequest(new Request("https://worker.local/api/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    runtime: "cloudflare-workers",
    migratedRoutes: ["/api/health"]
  });
});

test("Worker app does not imply unmigrated API routes are available", async () => {
  const response = await handleRequest(new Request("https://worker.local/api/admin/cities"));
  assert.equal(response.status, 501);
  assert.deepEqual(await response.json(), {
    error: "This API route has not been migrated to Workers yet."
  });
});
