import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDeliveryLocation,
  mapsPinUrl,
  mapsDirectionsUrl,
  formatLocationAccuracy,
  formatLocationCoords,
  requestBrowserLocation,
  requestExactGpsLocation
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

test("requestExactGpsLocation picks lowest-accuracy watchPosition fix and uses enableHighAccuracy + maximumAge 0", async () => {
  let receivedOpts = null;
  let clearedId = null;
  const progress = [];
  const fakeNav = {
    geolocation: {
      watchPosition(onSuccess, _onError, opts) {
        receivedOpts = opts;
        setTimeout(() => onSuccess({ coords: { latitude: 31.45, longitude: 73.13, accuracy: 420 } }), 5);
        setTimeout(() => onSuccess({ coords: { latitude: 30.8291, longitude: 72.0789, accuracy: 22 } }), 15);
        return 77;
      },
      clearWatch(id) {
        clearedId = id;
      }
    }
  };
  const loc = await requestExactGpsLocation(fakeNav, {
    maxWaitMs: 1200,
    targetAccuracyMeters: 80,
    onProgress: p => progress.push(p.accuracy)
  });
  assert.equal(receivedOpts.enableHighAccuracy, true);
  assert.equal(receivedOpts.maximumAge, 0);
  assert.equal(clearedId, 77);
  assert.deepEqual(progress, [420, 22]);
  assert.deepEqual(loc, { lat: 30.8291, lng: 72.0789, accuracy: 22 });
});

test("requestExactGpsLocation rejects coarse cell-tower/ISP readings (>500m) with LOW_ACCURACY", async () => {
  let clearedId = null;
  const fakeNav = {
    geolocation: {
      watchPosition(onSuccess) {
        setTimeout(() => onSuccess({ coords: { latitude: 31.4504, longitude: 73.135, accuracy: 15000 } }), 5);
        return 91;
      },
      clearWatch(id) {
        clearedId = id;
      }
    }
  };
  await assert.rejects(
    () => requestExactGpsLocation(fakeNav, { maxWaitMs: 1000, maxAccuracyMeters: 500 }),
    err => err.code === "LOW_ACCURACY" && /exact gps/i.test(err.message)
  );
  assert.equal(clearedId, 91);
});

test("requestExactGpsLocation rejects permission denied immediately and clears watch", async () => {
  let clearedId = null;
  const fakeNav = {
    geolocation: {
      watchPosition(_onSuccess, onError) {
        setTimeout(() => onError({ code: 1 }), 5);
        return 55;
      },
      clearWatch(id) {
        clearedId = id;
      }
    }
  };
  await assert.rejects(
    () => requestExactGpsLocation(fakeNav, { maxWaitMs: 2000 }),
    err => err.code === 1 && /permission/i.test(err.message)
  );
  assert.equal(clearedId, 55);
});

test("requestExactGpsLocation enforces accuracy limit in getCurrentPosition fallback", async () => {
  const calls = [];
  const coarseNav = {
    geolocation: {
      getCurrentPosition(onSuccess, _onError, opts) {
        calls.push(opts);
        onSuccess({ coords: { latitude: 31.45, longitude: 73.13, accuracy: 4500 } });
      }
    }
  };
  await assert.rejects(
    () => requestExactGpsLocation(coarseNav, { maxAccuracyMeters: 500 }),
    err => err.code === "LOW_ACCURACY"
  );
  assert.equal(calls[0].enableHighAccuracy, true);
  assert.equal(calls[0].maximumAge, 0);

  const exactNav = {
    geolocation: {
      getCurrentPosition(onSuccess) {
        onSuccess({ coords: { latitude: 30.8291, longitude: 72.0789, accuracy: 18 } });
      }
    }
  };
  const loc = await requestExactGpsLocation(exactNav, { maxAccuracyMeters: 500 });
  assert.deepEqual(loc, { lat: 30.8291, lng: 72.0789, accuracy: 18 });
});
