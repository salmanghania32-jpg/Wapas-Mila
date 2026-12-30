import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDeliveryLocation,
  mapsPinUrl,
  mapsDirectionsUrl,
  formatLocationAccuracy,
  formatLocationCoords,
  requestBrowserLocation
} from "../public/order-location-logic.js";

test("normalizeDeliveryLocation validates and rounds valid coordinates", () => {
  const loc = normalizeDeliveryLocation({ lat: 30.82912345, lng: 72.07891234, accuracy: 12.6 });
  assert.deepEqual(loc, { lat: 30.829123, lng: 72.078912, accuracy: 13 });
});

test("normalizeDeliveryLocation accepts numeric strings and null accuracy", () => {
  const loc = normalizeDeliveryLocation({ lat: "30.82", lng: "72.07", accuracy: null });
  assert.deepEqual(loc, { lat: 30.82, lng: 72.07, accuracy: null });
});

test("normalizeDeliveryLocation rejects missing, blank, NaN, out-of-range, and bad types", () => {
  assert.equal(normalizeDeliveryLocation(null), null);
  assert.equal(normalizeDeliveryLocation(undefined), null);
  assert.equal(normalizeDeliveryLocation([]), null);
  assert.equal(normalizeDeliveryLocation({ lat: "", lng: "" }), null);
  assert.equal(normalizeDeliveryLocation({ lat: null, lng: null }), null);
  assert.equal(normalizeDeliveryLocation({ lat: NaN, lng: 72 }), null);
  assert.equal(normalizeDeliveryLocation({ lat: 91, lng: 72 }), null);
  assert.equal(normalizeDeliveryLocation({ lat: -91, lng: 72 }), null);
  assert.equal(normalizeDeliveryLocation({ lat: 30, lng: 181 }), null);
  assert.equal(normalizeDeliveryLocation({ lat: 30, lng: -181 }), null);
  assert.equal(normalizeDeliveryLocation({ lat: true, lng: false }), null);
});

test("normalizeDeliveryLocation drops invalid accuracy without rejecting coordinates", () => {
  assert.deepEqual(normalizeDeliveryLocation({ lat: 30.82, lng: 72.07, accuracy: -5 }), {
    lat: 30.82,
    lng: 72.07,
    accuracy: null
  });
  assert.deepEqual(normalizeDeliveryLocation({ lat: 30.82, lng: 72.07, accuracy: 999999 }), {
    lat: 30.82,
    lng: 72.07,
    accuracy: null
  });
});

test("Google Maps pin/directions URLs and formatters handle valid and invalid inputs", () => {
  const loc = { lat: 30.8291, lng: 72.0789, accuracy: 18 };
  assert.equal(mapsPinUrl(loc), "https://www.google.com/maps?q=30.8291,72.0789");
  assert.equal(mapsDirectionsUrl(loc), "https://www.google.com/maps/dir/?api=1&destination=30.8291,72.0789");
  assert.equal(formatLocationCoords(loc), "30.829100, 72.078900");
  assert.equal(formatLocationAccuracy(loc), "±18 m (exact GPS)");
  assert.equal(formatLocationAccuracy({ lat: 30.82, lng: 72.07, accuracy: 120 }), "±120 m (approx)");
  assert.equal(formatLocationAccuracy({ lat: 30.82, lng: 72.07, accuracy: 900 }), "±900 m (area level)");
  assert.equal(mapsPinUrl(null), "");
  assert.equal(mapsDirectionsUrl({ lat: 999, lng: 0 }), "");
});

test("requestBrowserLocation retries with low accuracy when high accuracy times out (laptop fallback)", async () => {
  const calls = [];
  const fakeNav = {
    geolocation: {
      getCurrentPosition(success, error, opts) {
        calls.push(opts);
        if (opts.enableHighAccuracy) {
          error({ code: 3 });
        } else {
          success({ coords: { latitude: 30.8291, longitude: 72.0789, accuracy: 85 } });
        }
      }
    }
  };
  const loc = await requestBrowserLocation(fakeNav);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].enableHighAccuracy, true);
  assert.equal(calls[1].enableHighAccuracy, false);
  assert.deepEqual(loc, { lat: 30.8291, lng: 72.0789, accuracy: 85 });
});

test("requestBrowserLocation does not retry when permission is denied", async () => {
  let calls = 0;
  const fakeNav = {
    geolocation: {
      getCurrentPosition(_success, error) {
        calls += 1;
        error({ code: 1 });
      }
    }
  };
  await assert.rejects(
    () => requestBrowserLocation(fakeNav),
    err => err.code === 1 && /permission/i.test(err.message)
  );
  assert.equal(calls, 1);
});

test("requestBrowserLocation reports unsupported browsers cleanly", async () => {
  await assert.rejects(
    () => requestBrowserLocation({}),
    err => err.code === "UNSUPPORTED"
  );
});
