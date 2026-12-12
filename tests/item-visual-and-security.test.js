import assert from "node:assert/strict";
import { test } from "node:test";
import { handleRequest } from "../cloudflare-workers/app.js";
import {
  detectVisualColors,
  inferVisualCategory,
  parseVisualScript,
  redactSensitiveText
} from "../public/item-visual-generator.js";

test("item visual generator redacts Pakistani phones, CNICs, emails and URLs", () => {
  const dirty = "Lost black Samsung phone near Liberty. Call 0300-1234567 or +92 321 9876543, CNIC 35202-1234567-1, email test@example.com or https://evil.test/phish";
  const cleaned = redactSensitiveText(dirty);
  assert.doesNotMatch(cleaned, /0300|92\s*321|35202|test@example|evil\.test/);
  assert.match(cleaned, /\[phone hidden\]/);
  assert.match(cleaned, /\[ID hidden\]/);
  assert.match(cleaned, /\[email hidden\]/);
  assert.match(cleaned, /\[link hidden\]/);
});

test("item visual generator infers categories and Roman Urdu / English colors accurately", () => {
  assert.equal(inferVisualCategory("Kala chamray ka wallet jisme metro card tha"), "Wallet");
  assert.equal(inferVisualCategory("Honda car ki remote chabi aur keychain"), "Keys");
  assert.equal(inferVisualCategory("iPhone 14 Pro with blue cover"), "Mobile");
  assert.equal(inferVisualCategory("Unknown item", "Laptop"), "Laptop");

  const colors = detectVisualColors("Kala aur sunehri leather cover");
  assert.equal(colors.primary.name, "Black");
  assert.equal(colors.secondary.name, "Brown");

  const parsed = parseVisualScript({
    script: "Neela Samsung mobile 03001234567 near Gulberg",
    postType: "FOUND",
    cityName: "Lahore"
  });
  assert.equal(parsed.postType, "FOUND");
  assert.equal(parsed.category, "Mobile");
  assert.equal(parsed.brand, "Samsung");
  assert.equal(parsed.primaryColor.name, "Blue");
  assert.doesNotMatch(parsed.notes, /03001234567/);
  assert.match(parsed.locationLabel, /Lahore/);
});

test("security hardening blocks path traversal segments and NoSQL operator objects", async () => {
  const env = {};
  const adapter = {
    async verifyIdToken() {
      return { uid: "member-1", email: "member@example.test", email_verified: true };
    },
    async getDocument(path) {
      if (path === "users/member-1") {
        return {
          name: `projects/demo/databases/(default)/documents/${path}`,
          fields: { status: "APPROVED", email: "member@example.test" }
        };
      }
      return null;
    }
  };

  // 1) Encoded traversal / slash in :id parameter must be rejected at router level
  const traversalRes = await handleRequest(
    new Request("https://worker.test/api/public/posts/..%2Fusers%2Fadmin"),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(traversalRes.status, 404);

  // 2) Object/NoSQL operator payload in text field must fail validation instead of coercing to "[object Object]"
  const objectInjectionRes = await handleRequest(
    new Request("https://worker.test/api/public/contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: { $gt: "" },
        email: "guest@example.test",
        subject: { $ne: null },
        message: "Valid contact message payload."
      })
    }),
    env,
    { adapter, rateLimit: false }
  );
  assert.equal(objectInjectionRes.status, 400);
});

test("free Smart Assistant analyzes Roman Urdu & English queries without GEMINI_API_KEY and redacts PII", async () => {
  const { analyzeLostFoundQuery } = await import("../cloudflare-workers/workspace-logic.js");
  const romanUrdu = analyzeLostFoundQuery(
    "Mera kala Samsung phone UET Lahore mein gir gaya hai call 03001234567 CNIC 35202-1234567-1"
  );
  assert.equal(romanUrdu.postType, "LOST");
  assert.equal(romanUrdu.category, "Mobile");
  assert.equal(romanUrdu.brand, "Samsung");
  assert.equal(romanUrdu.color, "Black");
  assert.equal(romanUrdu.city, "Lahore");
  assert.equal(romanUrdu.verificationQuestions.length, 3);
  assert.doesNotMatch(romanUrdu.suggestedTitle, /03001234567|35202/);
  assert.doesNotMatch(romanUrdu.sanitizedQuery, /03001234567|35202/);

  const res = await handleRequest(
    new Request("https://worker.test/api/ai/assist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "Found a brown leather Jafferjees wallet near Clifton Karachi"
      })
    }),
    {},
    {
      adapter: {
        async queryCollection() { return []; }
      },
      rateLimit: false
    }
  );
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.freeEngine, true);
  assert.equal(payload.assist.postType, "FOUND");
  assert.equal(payload.assist.category, "Wallet");
  assert.equal(payload.assist.brand, "Jafferjees");
  assert.equal(payload.assist.color, "Brown");
  assert.equal(payload.assist.city, "Karachi");
});
