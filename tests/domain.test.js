import test from "node:test";
import assert from "node:assert/strict";
import { isPubliclyVisiblePost, matchesSavedSearch, ownsNotification, resolveReturnParties, scoreMatch } from "../server/domain.js";

test("return participants are derived from the post and open chat, not a client finder id", () => {
  const post = { ownerId: "finder-account", postType: "FOUND" };
  const chat = { postId: "post-1", status: "OPEN", participantIds: ["finder-account", "claimant-account"] };

  assert.deepEqual(
    resolveReturnParties("post-1", post, chat, "claimant-account"),
    { ownerId: "claimant-account", finderId: "finder-account", participantIds: ["finder-account", "claimant-account"] }
  );
  assert.equal(resolveReturnParties("post-1", post, chat, "outsider"), null);
  assert.equal(resolveReturnParties("other-post", post, chat, "claimant-account"), null);
  assert.equal(resolveReturnParties("post-1", post, { ...chat, participantIds: "finder-account" }, "claimant-account"), null);
  assert.equal(resolveReturnParties("post-1", { ...post, postType: "UNKNOWN" }, chat, "claimant-account"), null);
});

test("return party resolution handles a lost-item post", () => {
  const post = { ownerId: "item-owner", postType: "LOST" };
  const chat = { postId: "post-2", status: "OPEN", participantIds: ["item-owner", "finder-account"] };

  assert.deepEqual(
    resolveReturnParties("post-2", post, chat, "item-owner"),
    { ownerId: "item-owner", finderId: "finder-account", participantIds: ["item-owner", "finder-account"] }
  );
  assert.equal(resolveReturnParties("post-2", post, { ...chat, status: "CLOSED" }, "item-owner"), null);
});

test("notification ownership is exact and matching ranks plausible opposite-type posts", () => {
  assert.equal(ownsNotification({ uid: "u1" }, "u1"), true);
  assert.equal(ownsNotification({ uid: "u1" }, "u2"), false);

  const lost = {
    postType: "LOST", category: "Wallet", cityName: "Shorkot", province: "Punjab",
    color: "Brown", title: "Brown leather wallet", description: "Wallet with cards",
    eventDate: "2026-12-01", approximateLocation: "Main market"
  };
  const found = { ...lost, postType: "FOUND", title: "Leather wallet found" };
  assert.ok(scoreMatch(lost, found) >= 38);
  assert.equal(scoreMatch(lost, { ...found, postType: "LOST" }), 0);
  const stolen = { ...lost, postType: "STOLEN", category: "Vehicles", title: "Black Honda bike stolen" };
  assert.ok(scoreMatch(stolen, { ...found, category: "Vehicles", title: "Black Honda bike found" }) >= 60);
  assert.equal(scoreMatch(lost, stolen), 0);
  assert.deepEqual(resolveReturnParties("post-s", { ownerId: "victim", postType: "STOLEN" }, { postId: "post-s", status: "OPEN", participantIds: ["victim", "finder"] }, "victim"), {
    ownerId: "victim",
    finderId: "finder",
    participantIds: ["victim", "finder"]
  });
  assert.equal(matchesSavedSearch({ postType: "FOUND", category: "Wallet", cityName: "Shorkot" }, found), true);
});


test("public visibility excludes verified returns while preserving the original post record", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const post = { status: "APPROVED", expiryDate: new Date("2026-12-20T00:00:00Z") };
  assert.equal(isPubliclyVisiblePost(post, null, now), true);
  assert.equal(isPubliclyVisiblePost(post, { status: "AWAITING_ADMIN" }, now), true);
  assert.equal(isPubliclyVisiblePost(post, { status: "VERIFIED" }, now), false);
  assert.equal(isPubliclyVisiblePost({ ...post, status: "PENDING" }, null, now), false);
  assert.equal(isPubliclyVisiblePost({ ...post, expiryDate: new Date("2026-12-01T00:00:00Z") }, null, now), false);
  assert.equal(isPubliclyVisiblePost({ ...post, expiryDate: null }, null, now), false);
});
