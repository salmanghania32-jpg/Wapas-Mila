import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeShopLocation,
  calculateDistanceKm,
  isNearbyDistance,
  formatDistanceBadge,
  extractAvailableCities,
  sortShopsByNearest,
  sortProductsByNearest,
  buildNearbyStatusText
} from "../public/nearby-logic.js";

test("normalizeShopLocation validates bounds and rounds to 6 decimals", () => {
  assert.equal(normalizeShopLocation(null), null);
  assert.equal(normalizeShopLocation({ lat: 99, lng: 72 }), null);
  assert.equal(normalizeShopLocation({ lat: 30.8282, lng: 200 }), null);
  assert.deepEqual(
    normalizeShopLocation({ lat: 30.82823456, lng: 72.07891234, accuracy: 24.6 }),
    { lat: 30.828235, lng: 72.078912, accuracy: 25 }
  );
});

test("calculateDistanceKm computes accurate Haversine distance", () => {
  const shorkot = { lat: 30.8282, lng: 72.0789 };
  const nearbyShop = { lat: 30.8350, lng: 72.0850 }; // ~1 km away
  const jhang = { lat: 31.2780, lng: 72.3317 }; // ~55 km away

  const dNear = calculateDistanceKm(shorkot, nearbyShop);
  assert.ok(dNear >= 0.7 && dNear <= 1.3, `Expected ~1km, got ${dNear}`);
  assert.equal(isNearbyDistance(dNear), true);

  const dFar = calculateDistanceKm(shorkot, jhang);
  assert.ok(dFar >= 45 && dFar <= 65, `Expected ~55km, got ${dFar}`);
  assert.equal(isNearbyDistance(dFar), false);
});

test("formatDistanceBadge produces crisp Roman Urdu / km labels", () => {
  assert.equal(formatDistanceBadge(null), "");
  assert.equal(formatDistanceBadge(0.08), "Bilkul paas");
  assert.equal(formatDistanceBadge(1.0), "1 km");
  assert.equal(formatDistanceBadge(2.4), "2.4 km");
  assert.equal(formatDistanceBadge(18.7), "19 km");
});

test("sortShopsByNearest keeps ALL shops visible with closest pinned shops first", () => {
  const buyer = { lat: 30.8282, lng: 72.0789 };
  const shops = [
    { id: "unpinned", name: "Purani Dukaan", city: "Shorkot", isOpen: true, ratingAvg: 4.9 },
    { id: "far", name: "Lahore Mart", city: "Lahore", shopLocation: { lat: 31.5204, lng: 74.3587 }, isOpen: true },
    { id: "near", name: "Ahmed Kiryana", city: "Shorkot", shopLocation: { lat: 30.8320, lng: 72.0810 }, isOpen: true }
  ];
  const sorted = sortShopsByNearest(shops, buyer);
  assert.equal(sorted.length, 3);
  assert.deepEqual(sorted.map(s => s.id), ["near", "far", "unpinned"]);
  assert.equal(sorted[0].isNearby, true);
  assert.equal(sorted[1].isNearby, false);
  assert.equal(sorted[2].distanceLabel, "");
});

test("sortProductsByNearest sorts using product or parent shop location and hides nothing", () => {
  const buyer = { lat: 30.8282, lng: 72.0789 };
  const shops = [
    { id: "s_near", shopLocation: { lat: 30.8300, lng: 72.0800 } },
    { id: "s_far", shopLocation: { lat: 31.2780, lng: 72.3317 } }
  ];
  const prods = [
    { id: "p_unpinned", shopId: "s_other", title: "Sugar" },
    { id: "p_far", shopId: "s_far", title: "Shoes" },
    { id: "p_near", shopId: "s_near", title: "Flour" }
  ];
  const sorted = sortProductsByNearest(prods, buyer, shops);
  assert.equal(sorted.length, 3);
  assert.deepEqual(sorted.map(p => p.id), ["p_near", "p_far", "p_unpinned"]);
  assert.equal(sorted[0].isNearby, true);
});

test("extractAvailableCities and buyerCity sorting rank matching city first while keeping all shops", () => {
  const shops = [
    { id: "lhr", city: "Lahore", isOpen: true, ratingAvg: 4.9 },
    { id: "sh1", city: "Shorkot", isOpen: true, ratingAvg: 4.5 },
    { id: "sh2", city: "shorkot", isOpen: true, ratingAvg: 4.2 },
    { id: "jh", city: "Jhang", isOpen: true, ratingAvg: 4.8 }
  ];
  assert.deepEqual(extractAvailableCities(shops), ["Shorkot", "Jhang", "Lahore"]);
  const sorted = sortShopsByNearest(shops, null, 10, "Shorkot");
  assert.equal(sorted.length, 4);
  assert.equal(sorted[0].isCityMatch, true);
  assert.equal(sorted[1].isCityMatch, true);
  assert.equal(sorted[2].isCityMatch, false);
  assert.equal(sorted[3].isCityMatch, false);
});

test("buildNearbyStatusText gives accurate Roman Urdu summary for exact GPS and city modes", () => {
  assert.match(buildNearbyStatusText(null, []), /baqi sab/i);
  const buyer = { lat: 30.8282, lng: 72.0789, accuracy: 18 };
  const shops = [{ id: "s1", city: "Shorkot", shopLocation: { lat: 30.8300, lng: 72.0800 } }];
  assert.match(buildNearbyStatusText(buyer, shops), /1 nazdeeki dukaan/i);
  assert.match(buildNearbyStatusText(buyer, shops, 10, { source: "gps" }), /±18 m/);
  assert.match(buildNearbyStatusText(null, [{ id: "s2", city: "Shorkot" }], 10, { buyerCity: "Shorkot" }), /Shorkot ki 1 dukaan/i);
  assert.match(buildNearbyStatusText(buyer, [{ id: "s2" }]), /GPS pin nahi/i);
});
