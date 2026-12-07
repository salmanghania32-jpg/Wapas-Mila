import test from "node:test";
import assert from "node:assert/strict";
import { coarseCoordinates, distanceKm } from "../public/geo.js";

test("coarse coordinates round to one decimal and reject invalid points", () => {
  assert.deepEqual(coarseCoordinates({ latitude: 31.234, longitude: 72.456 }), {
    latitude: 31.2, longitude: 72.5
  });
  assert.equal(coarseCoordinates({ latitude: 91, longitude: 0 }), null);
});

test("nearby distance is symmetric and handles absent coordinates", () => {
  const first = { latitude: 31.5, longitude: 74.3 };
  const second = { latitude: 31.6, longitude: 74.3 };
  assert.ok(distanceKm(first, second) > 10 && distanceKm(first, second) < 12);
  assert.equal(distanceKm(first, second), distanceKm(second, first));
  assert.equal(distanceKm(first, null), null);
  assert.ok(Number.isFinite(distanceKm(
    { latitude: 0, longitude: 0 },
    { latitude: 0, longitude: 180 }
  )));
});
