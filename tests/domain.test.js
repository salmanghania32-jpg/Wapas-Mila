import test from "node:test";
import assert from "node:assert/strict";
import { matchesSavedSearch, ownsNotification, resolveReturnParties, scoreMatch } from "../server/domain.js";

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
  assert.equal(matchesSavedSearch({ postType: "FOUND", category: "Wallet", cityName: "Shorkot" }, found), true);
});
