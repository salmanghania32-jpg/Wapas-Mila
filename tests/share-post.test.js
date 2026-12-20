import test from "node:test";
import assert from "node:assert/strict";
import { buildPostShareData, PUBLIC_SITE_URL } from "../public/share-post.js";

test("buildPostShareData builds safe WhatsApp & Facebook share links for live APPROVED posts", () => {
  const data = buildPostShareData({
    id: "post-123",
    status: "APPROVED",
    postType: "LOST",
    title: "Black Leather Wallet",
    category: "Wallet",
    cityName: "Shorkot",
    approximateLocation: "Sadar Bazaar",
    exactLocation: "House 42 Secret Street",
    privateClues: "CNIC inside",
    mobile: "03001234567"
  });

  assert.equal(data.isLive, true);
  assert.equal(data.postUrl, `${PUBLIC_SITE_URL}/post.html?id=post-123`);
  assert.match(data.message, /LOST on Wapas Mila: Black Leather Wallet/);
  assert.match(data.message, /Sadar Bazaar, Shorkot/);
  assert.match(data.message, /https:\/\/wapasmila\.store\/post\.html\?id=post-123/);
  assert.match(data.message, /https:\/\/wapasmila\.store/);
  assert.doesNotMatch(data.message, /House 42|CNIC inside|03001234567/);
  assert.ok(data.whatsappUrl.startsWith("https://wa.me/?text="));
  assert.ok(data.facebookUrl.startsWith("https://www.facebook.com/sharer/sharer.php?u="));
});

test("buildPostShareData uses homepage URL for pending posts so shared links never break", () => {
  const data = buildPostShareData({
    id: "pending-99",
    status: "PENDING",
    postType: "FOUND",
    title: "Silver Keys",
    cityName: "Shorkot"
  });

  assert.equal(data.isLive, false);
  assert.equal(data.postUrl, `${PUBLIC_SITE_URL}/`);
  assert.match(data.message, /FOUND on Wapas Mila: Silver Keys/);
  assert.doesNotMatch(data.message, /post\.html\?id=pending-99/);
  assert.match(data.message, /https:\/\/wapasmila\.store/);
});
