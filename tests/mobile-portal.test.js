import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

test("unified top horizontal navbar, photo-free home page, and separate pages are wired cleanly", () => {
  const html = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  const aboutHtml = fs.readFileSync(path.join(ROOT, "public/about.html"), "utf8");
  const contactHtml = fs.readFileSync(path.join(ROOT, "public/contact.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "public/style.css"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");

  assert.match(html, /<header class="nav wm-topnav">/);
  assert.doesNotMatch(html, /id="homeSidebar"/);
  assert.doesNotMatch(html, /id="heroWelcomeImg"/);
  assert.doesNotMatch(html, /id="recent-items"/);
  assert.doesNotMatch(html, /id="explore-pages"/);
  assert.doesNotMatch(html, /id="return-stories"/);
  assert.doesNotMatch(html, /assets\/photos\//);
  assert.doesNotMatch(html, /welcome-apply\.js/);
  assert.match(html, /class="section wm-home-deals-band wm-top-deals-section"/);
  assert.match(html, /class="wm-join-card"/);
  assert.match(html, /class="wm-cta-gold"/);
  assert.match(html, /class="wm-cta-outline"/);
  assert.match(html, /href="about\.html"[\s\S]*href="contact\.html"[\s\S]*href="lost-found\.html"[\s\S]*href="shops\.html"[\s\S]*href="shop-manager\.html"/);

  assert.match(aboutHtml, /<header class="nav wm-topnav">/);
  assert.match(aboutHtml, /href="contact\.html"/);
  assert.match(aboutHtml, /id="safety"/);
  assert.match(aboutHtml, /id="about-faq"/);

  assert.match(contactHtml, /data-page="contact"/);
  assert.match(contactHtml, /id="contactForm"/);
  assert.match(contactHtml, /id="whatsappSupportWrap"/);
  assert.match(contactHtml, /salmanghania32@gmail\.com/);

  assert.match(css, /\.nav\.wm-topnav/);
  assert.match(css, /\.wm-contact-banner/);

  assert.match(appJs, /async function initContact\(\)/);
  assert.match(appJs, /hideMedia:\s*true/);
  assert.match(appJs, /contact:\s*initContact/);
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
