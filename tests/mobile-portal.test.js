import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

test("mobile compact sign-in box and left menu view switcher are wired cleanly", () => {
  const html = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "public/style.css"), "utf8");
  const js = fs.readFileSync(path.join(ROOT, "public/site.js"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");

  assert.match(html, /id="mobilePortalSection"/);
  assert.match(html, /id="mobileGoogleBtn"/);
  assert.match(html, /id="mobilePortalGuest"[\s\S]*href="login\.html"[\s\S]*href="signup\.html"/);
  assert.match(html, /id="homeSidebar"[\s\S]*data-mobile-nav="home"[\s\S]*data-mobile-nav="about"[\s\S]*data-mobile-nav="contact"/);

  assert.match(css, /@media\(min-width:861px\)[\s\S]*\.mobile-portal-view/);
  assert.match(css, /@media\(max-width:860px\)[\s\S]*data-mobile-view="portal"/);
  assert.match(css, /data-mobile-view="about"/);
  assert.match(css, /data-mobile-view="contact"/);

  assert.ok(js.includes('window.matchMedia("(max-width: 860px)")'));
  assert.match(js, /function syncSidebarActive/);
  assert.match(js, /mobileCrawler/);
  assert.match(css, /data-mobile-crawler/);

  assert.match(appJs, /#mobileGoogleBtn/);
  assert.match(appJs, /#mobilePortalMember/);
});

test("SEO, favicon, Bing verification and AI crawler discovery files exist", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "public/favicon.ico")));
  assert.ok(fs.existsSync(path.join(ROOT, "public/assets/icon-48.png")));
  assert.ok(fs.existsSync(path.join(ROOT, "public/assets/icon-96.png")));
  assert.ok(fs.existsSync(path.join(ROOT, "public/assets/icon-144.png")));

  const bingXml = fs.readFileSync(path.join(ROOT, "public/BingSiteAuth.xml"), "utf8");
  assert.match(bingXml, /<user>D78EA54E6933D47AF89A283043577920<\/user>/);

  const robots = fs.readFileSync(path.join(ROOT, "public/robots.txt"), "utf8");
  assert.match(robots, /OAI-SearchBot/);
  assert.match(robots, /ClaudeBot/);
  assert.match(robots, /Google-Extended/);

  const llms = fs.readFileSync(path.join(ROOT, "public/llms.txt"), "utf8");
  assert.match(llms, /# Wapas Mila/);
});

test("admin queries fall back gracefully on missing index errors and firestore.indexes.json includes reports", () => {
  const idx = JSON.parse(fs.readFileSync(path.join(ROOT, "firestore.indexes.json"), "utf8"));
  const hasReportsIdx = idx.indexes.some(entry =>
    entry.collectionGroup === "reports"
    && entry.fields.some(f => f.fieldPath === "status")
    && entry.fields.some(f => f.fieldPath === "createdAt" && f.order === "DESCENDING")
  );
  assert.ok(hasReportsIdx);

  const adminJs = fs.readFileSync(path.join(ROOT, "public/admin.js"), "utf8");
  assert.match(adminJs, /function isIndexError/);
  assert.match(adminJs, /async function safeWhereOrderedDocs/);
  assert.match(adminJs, /safeWhereOrderedDocs\(collection\(db, "reports"\)/);
});
