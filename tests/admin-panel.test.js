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
  const sidebarMatch = html.match(/<aside class="sidebar[^"]*"[\s\S]*?<\/aside>/);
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

test("Admin dashboard buttons obey CSP, use valid endpoints/dialog options, and keep HTML mirrors synced", () => {
  const privateHtml = fs.readFileSync(path.join(ROOT, "server/private-admin.html"), "utf8");
  const publicHtml = fs.readFileSync(path.join(ROOT, "public/wm-ops-7x9k.html"), "utf8");
  assert.equal(privateHtml, publicHtml, "private-admin.html and wm-ops-7x9k.html must stay identical");
  assert.doesNotMatch(privateHtml, /\bon(click|change|submit|input|load|error)=/i, "no CSP-blocked inline event handlers");
  assert.match(privateHtml, /data-scroll-target="wmadQueueCard"/, "Approval Queue button uses CSP-safe scroll anchor");
  assert.match(privateHtml, /id="adminDealsHead"/, "Aaj Ki Deals anchor exists");

  const overviewJs = fs.readFileSync(path.join(ROOT, "public/admin-overview.js"), "utf8");
  assert.doesNotMatch(overviewJs, /\bconfirmLabel\s*:/, "overview uses submitText/okText instead of confirmLabel");
  assert.match(overviewJs, /submitText:\s*"Reject Karo"/);
  assert.match(overviewJs, /okText:\s*"Haan, Approve Karo"/);
  assert.match(overviewJs, /action === "approve" \? "mark-paid" : "reject"/, "withdrawal approval uses mark-paid endpoint");

  const extrasJs = fs.readFileSync(path.join(ROOT, "public/admin-extras.js"), "utf8");
  assert.match(extrasJs, /title:\s*"Delete Partner"/, "partner delete prompts for confirmation");
  assert.match(extrasJs, /onMarketplaceChange/, "marketplace actions refresh overview state");

  const adminJs = fs.readFileSync(path.join(ROOT, "public/admin.js"), "utf8");
  assert.match(adminJs, /r\.status === 401 && !_retried/, "admin api retries once with refreshed token on 401");
  assert.match(adminJs, /data-scroll-target|scrollTargetId/, "admin tab handler scrolls to data-scroll-target");
});

test("Admin dashboard shows payment proofs inline with zoom lightbox plus shop/partner/reseller logos and photos", () => {
  const expressCode = fs.readFileSync(path.join(ROOT, "server/index.js"), "utf8");
  const workerCode = fs.readFileSync(path.join(ROOT, "cloudflare-workers/marketplace-routes.js"), "utf8");
  for (const [label, src] of [["Express", expressCode], ["Worker", workerCode]]) {
    assert.match(src, /ownerPhotoPath/, `${label} enriches admin shops with ownerPhotoPath`);
    assert.match(src, /shopLogoUrl/, `${label} enriches admin partners/resellers/settlements with shopLogoUrl`);
    assert.match(src, /shopCoverUrl/, `${label} enriches admin partners with shopCoverUrl`);
  }

  const privateHtml = fs.readFileSync(path.join(ROOT, "server/private-admin.html"), "utf8");
  assert.match(privateHtml, /<script type="module" src="\/admin\.js\?v=36"><\/script>/, "script tag matches modulepreload version");

  const extrasJs = fs.readFileSync(path.join(ROOT, "public/admin-extras.js"), "utf8");
  assert.match(extrasJs, /function openImagePreview\(/, "extras provides zoom lightbox preview");
  assert.match(extrasJs, /function loadDealProofBlob\(/, "deals load inline payment proof screenshot");
  assert.match(extrasJs, /wmad-deal-media-grid/, "deals display product photo and payment proof side by side");
  assert.match(extrasJs, /renderShopPaymentChips/, "shops display payment account chips");
  assert.match(extrasJs, /makeAvatarNode/, "resellers, partners, withdrawals and owners show avatars");

  const overviewJs = fs.readFileSync(path.join(ROOT, "public/admin-overview.js"), "utf8");
  assert.match(overviewJs, /wmad-btn-proof/, "overview queue includes Receipt proof button for deals");
  assert.match(overviewJs, /openLightbox/, "overview queue and top shops support zoom lightbox");
  assert.match(overviewJs, /shops:\s*payload\.shops/, "overview enriches top shops with shop logos");

  const adminJs = fs.readFileSync(path.join(ROOT, "public/admin.js"), "utf8");
  assert.match(adminJs, /admin-extras\.js\?v=16/, "admin.js imports updated admin-extras");
  assert.match(adminJs, /admin-overview\.js\?v=4/, "admin.js imports updated admin-overview");
  assert.match(adminJs, /renderAvatarEl/, "admin.js passes renderAvatarEl helper to admin modules");
});

