import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeFirstName,
  sanitizeCity,
  escapeCnicAndPhone,
  formatRelativeDays,
  formatReturnItemLabel,
  normalizeHeroRecord,
  filterAndSortHeroes,
  buildPodium
} from "../public/hero-wall-logic.js";

test("sanitizeFirstName strips surname, email, mobile number, and CNIC", () => {
  assert.equal(sanitizeFirstName("Ahmed Ali Khan"), "Ahmed");
  assert.equal(sanitizeFirstName("Usman 03001234567"), "Usman");
  assert.equal(sanitizeFirstName("33202-1234567-1"), "Hero");
  assert.equal(sanitizeFirstName("fatima.pk@gmail.com"), "Hero");
  assert.equal(sanitizeFirstName("Wapas Mila Hero"), "Hero");
  assert.equal(sanitizeFirstName("  raza  "), "Raza");
});

test("escapeCnicAndPhone scrubs CNIC and Pakistani phone numbers from titles", () => {
  const scrubbed = escapeCnicAndPhone("CNIC 33202-1234567-1 call 0300-1234567");
  assert.equal(scrubbed.includes("33202"), false);
  assert.equal(scrubbed.includes("0300"), false);
  assert.equal(sanitizeCity("shorkot 03001234567"), "Shorkot");
});

test("formatRelativeDays formats Roman Urdu dates cleanly", () => {
  const now = 1_800_000_000_000;
  assert.equal(formatRelativeDays(now - 3600_000, now), "Aaj");
  assert.equal(formatRelativeDays(now - 1 * 86400_000, now), "1 din pehle");
  assert.equal(formatRelativeDays(now - 3 * 86400_000, now), "3 din pehle");
  assert.equal(formatRelativeDays(now - 7 * 86400_000, now), "1 hafta pehle");
});

test("formatReturnItemLabel returns safe Roman Urdu labels", () => {
  const cnic = formatReturnItemLabel("CNIC 33202-9876543-1", "ID Card");
  assert.equal(cnic.title, "CNIC");
  assert.equal(cnic.sub, "CNIC wapas kiya");
  const phone = formatReturnItemLabel("Samsung Galaxy A54", "Mobile");
  assert.equal(phone.title, "Mobile Phone");
  assert.equal(phone.sub, "Mobile wapas kiya");
});

test("filterAndSortHeroes ranks monthly and all-time podium correctly", () => {
  const mk = "2026-12";
  const heroes = [
    normalizeHeroRecord({ uid: "u2", displayName: "Raza Khan", city: "Shorkot", verifiedReturns: 3, monthlyReturns: 3, thanksCount: 10 }, mk),
    normalizeHeroRecord({ uid: "u1", displayName: "Ahmed Ali", city: "Shorkot", verifiedReturns: 5, monthlyReturns: 5, thanksCount: 48 }, mk),
    normalizeHeroRecord({ uid: "u3", displayName: "Fatima Noor", city: "Shorkot", verifiedReturns: 2, monthlyReturns: 2, thanksCount: 5 }, mk),
    normalizeHeroRecord({ uid: "u4", displayName: "Bilal Shah", city: "Lahore", verifiedReturns: 9, monthlyReturns: 0, thanksCount: 12 }, mk),
    normalizeHeroRecord({ uid: "u5", displayName: "Pending Guy", city: "Shorkot", verifiedReturns: 0, monthlyReturns: 0 }, mk)
  ];

  const monthly = filterAndSortHeroes(heroes, { tab: "month", city: "Shorkot" });
  const podium = buildPodium(monthly);
  assert.equal(podium.first.firstName, "Ahmed");
  assert.equal(podium.second.firstName, "Raza");
  assert.equal(podium.third.firstName, "Fatima");

  const allTime = filterAndSortHeroes(heroes, { tab: "all", city: "" });
  assert.equal(allTime[0].firstName, "Bilal");
  assert.equal(allTime.length, 4);
});
