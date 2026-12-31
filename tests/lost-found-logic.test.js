import test from "node:test";
import assert from "node:assert/strict";
import {
  LF_CATEGORY_TILES,
  getPostTypeMeta,
  formatRelativeTimeUr,
  getMemberWorkspaceState,
  getFirstPhotoUrl
} from "../public/lost-found-logic.js";

test("LF_CATEGORY_TILES covers screenshot categories without any Indian rupee symbol", () => {
  const labels = LF_CATEGORY_TILES.map(t => t.label);
  assert.ok(labels.includes("CNIC"));
  assert.ok(labels.includes("Mobile"));
  assert.ok(labels.includes("Wallet"));
  assert.ok(labels.includes("Documents"));
  assert.ok(labels.includes("Bakri"));
  assert.ok(labels.includes("Paisay"));
  for (const tile of LF_CATEGORY_TILES) {
    assert.doesNotMatch(tile.label, /₹/);
    assert.doesNotMatch(tile.id, /₹/);
  }
});

test("getPostTypeMeta maps LOST, FOUND, STOLEN to clear Roman Urdu badges", () => {
  assert.equal(getPostTypeMeta("LOST").label, "GUM HO GAYI");
  assert.equal(getPostTypeMeta("FOUND").label, "MILA HAI");
  assert.equal(getPostTypeMeta("STOLEN").label, "CHORI");
  assert.equal(getPostTypeMeta("unknown").badgeClass, "is-lost");
});

test("formatRelativeTimeUr formats timestamps cleanly in Roman Urdu", () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  assert.equal(formatRelativeTimeUr(now - 30_000, now), "Abhi");
  assert.equal(formatRelativeTimeUr(now - 18 * 60_000, now), "18 min pehle");
  assert.equal(formatRelativeTimeUr(now - 2 * 3600_000, now), "2 ghante pehle");
  assert.equal(formatRelativeTimeUr(now - 5 * 86400_000, now), "5 din pehle");
  assert.equal(formatRelativeTimeUr(null, now), "Abhi");
});

test("getMemberWorkspaceState enforces approval and email verification before workspace opens", () => {
  assert.equal(getMemberWorkspaceState(null, null), "guest");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: true }, null), "incomplete");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: true }, { status: "PENDING" }), "pending");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: true }, { status: "BLOCKED" }), "blocked");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: true }, { status: "REJECTED" }), "rejected");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: false }, { status: "APPROVED" }), "unverified");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: true }, { status: "APPROVED" }), "approved");
  assert.equal(getMemberWorkspaceState({ uid: "u1", emailVerified: true }, null, { loadError: true }), "error");
});

test("getFirstPhotoUrl builds safe photo URLs only when photos exist", () => {
  assert.equal(getFirstPhotoUrl({ id: "p1", photoCount: 0 }), "");
  assert.equal(getFirstPhotoUrl({ id: "p1", photoCount: 2 }), "/api/public/posts/p1/photos/0");
  assert.equal(getFirstPhotoUrl({ id: "p2", photos: ["/api/public/posts/p2/photos/0"] }), "/api/public/posts/p2/photos/0");
});
