import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Express and Cloudflare Worker both provide permanent DELETE /api/admin/posts/:id route", () => {
  const expressCode = fs.readFileSync(path.join(ROOT, "server/index.js"), "utf8");
  const workerCode = fs.readFileSync(path.join(ROOT, "cloudflare-workers/routes.js"), "utf8");

  assert.match(expressCode, /app\.delete\("\/api\/admin\/posts\/:id",\s*requireAdmin/);
  assert.match(expressCode, /POST_DELETED/);
  assert.match(expressCode, /expired_posts\//);

  assert.match(workerCode, /register\("DELETE",\s*"\/api\/admin\/posts\/:id",\s*"admin"/);
  assert.match(workerCode, /POST_DELETED/);
  assert.match(workerCode, /expired_posts\/\$\{postId\}/);
});

test("Admin panel keeps main options in sidebar and moves secondary options into Settings hub", () => {
  const html = fs.readFileSync(path.join(ROOT, "public/wm-ops-7x9k.html"), "utf8");
  const sidebarMatch = html.match(/<aside class="sidebar"[\s\S]*?<\/aside>/);
  assert.ok(sidebarMatch, "sidebar exists");
  const sidebar = sidebarMatch[0];

  const mainTabs = ["overview", "users", "approvals", "lost", "found", "returned", "reports", "settings-hub"];
  for (const tab of mainTabs) {
    assert.match(sidebar, new RegExp(`data-tab="${tab}"`), `sidebar includes ${tab}`);
  }
  const movedTabs = [
    "contact-messages", "community-messages", "reviews", "notifications",
    "emails", "moderation", "cities", "rewards", "website", "logs",
    "admin-settings", "admin-account"
  ];
  for (const tab of movedTabs) {
    assert.doesNotMatch(sidebar, new RegExp(`data-tab="${tab}"`), `${tab} removed from main sidebar`);
    assert.match(html, new RegExp(`id="tab-settings-hub"[\\s\\S]*data-jump-tab="${tab}"`), `${tab} accessible inside Settings hub`);
    assert.match(html, new RegExp(`id="tab-${tab}"`), `${tab} section preserved`);
  }

  const adminJs = fs.readFileSync(path.join(ROOT, "public/admin.js"), "utf8");
  assert.match(adminJs, /SETTINGS_SUB_TABS/);
  assert.match(adminJs, /async function deletePost\(/);
  assert.match(adminJs, /api\(`\/posts\/\$\{encodeURIComponent\(id\)\}`,\s*"DELETE"\)/);
});
