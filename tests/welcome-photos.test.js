import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import {
  FALLBACK_WELCOME_PHOTOS,
  clearWelcomeFeedCache,
  fetchDailyOnlineWelcomePhotos,
  isFriendlyScene,
  stripCopyrightCredit
} from "../public/welcome-feed.js";

function sampleBingArchive(offset = 0) {
  return {
    images: Array.from({ length: 8 }, (_, idx) => {
      const id = idx + offset;
      return {
        startdate: `202612${String(15 - idx).padStart(2, "0")}`,
        title: `Scenic Valley ${id}`,
        copyright: `Golden morning sunlight over valley ${id} (© Nature Photographer/Getty Images)`,
        urlbase: `/th?id=OHR.ValleyScene${id}_EN-US10000${id}`
      };
    })
  };
}

function samplePicsumList() {
  return Array.from({ length: 12 }, (_, idx) => ({
    id: String(100 + idx),
    author: `Creator ${idx}`,
    width: 2400,
    height: 1600
  }));
}

test("stripCopyrightCredit and isFriendlyScene sanitize captions and filter gloomy topics", () => {
  assert.equal(
    stripCopyrightCredit("Himalayan peaks at sunrise (© Travel Photo/Getty Images)"),
    "Himalayan peaks at sunrise"
  );
  assert.equal(isFriendlyScene("A day of infamy", "War memorial flag"), false);
  assert.equal(isFriendlyScene("Golden sunrise", "Sunlit green valley"), true);
});

test("fetchDailyOnlineWelcomePhotos returns 5 distinct attractive online scenes that rotate daily", async () => {
  clearWelcomeFeedCache();
  const mockFetch = async url => {
    if (url.includes("bing.com/HPImageArchive")) {
      const idxOffset = url.includes("idx=7") ? 10 : 0;
      const body = sampleBingArchive(idxOffset);
      if (idxOffset === 0) {
        body.images[2] = {
          title: "War memorial",
          copyright: "Memorial battle site",
          urlbase: "/th?id=OHR.BlockedTopic_EN-US999"
        };
      }
      return new Response(JSON.stringify(body), { status: 200 });
    }
    if (url.includes("picsum.photos/v2/list")) {
      return new Response(JSON.stringify(samplePicsumList()), { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  };

  const dayOne = await fetchDailyOnlineWelcomePhotos({
    fetchImpl: mockFetch,
    date: new Date("2026-12-15T10:00:00Z"),
    bypassCache: true
  });
  const dayTwo = await fetchDailyOnlineWelcomePhotos({
    fetchImpl: mockFetch,
    date: new Date("2026-12-16T10:00:00Z"),
    bypassCache: true
  });

  assert.equal(dayOne.ok, true);
  assert.equal(dayOne.source, "online-daily");
  assert.equal(dayOne.onlineCount, 5);
  assert.equal(dayOne.photos.length, 5);
  assert.equal(new Set(dayOne.photos.map(p => p.src)).size, 5);
  assert.ok(dayOne.photos.every(p => p.src.startsWith("https://")));
  assert.ok(dayOne.photos.every(p => p.fallbackSrc.startsWith("assets/welcome/scene-")));
  assert.ok(!dayOne.photos.some(p => /BlockedTopic|memorial/i.test(p.src + p.title)));
  assert.notDeepEqual(
    dayOne.photos.map(p => p.src),
    dayTwo.photos.map(p => p.src),
    "Different UTC days must select fresh showcase scenes"
  );
});

test("fetchDailyOnlineWelcomePhotos falls back gracefully when offline or upstream errors", async () => {
  clearWelcomeFeedCache();
  const offline = await fetchDailyOnlineWelcomePhotos({
    fetchImpl: async () => { throw new Error("network down"); },
    date: new Date("2026-12-17T08:00:00Z"),
    bypassCache: true
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.source, "local-fallback");
  assert.equal(offline.photos.length, 5);
  assert.deepEqual(
    offline.photos.map(p => p.src),
    FALLBACK_WELCOME_PHOTOS.slice(0, 5).map(p => p.src)
  );
});

test("welcome-init.js loads cached daily scenes safely and supports markBroken fallback", async () => {
  const source = await readFile(new URL("../public/welcome-init.js", import.meta.url), "utf8");
  const storage = new Map();
  const todayKey = new Date().toISOString().slice(0, 10);
  storage.set("wm_daily_welcome_v2", JSON.stringify({
    dateKey: todayKey,
    source: "online-daily",
    photos: [
      { src: "https://www.bing.com/th?id=OHR.One_EN-US1_1366x768.jpg", src640: "https://www.bing.com/th?id=OHR.One_EN-US1_800x480.jpg", title: "One", subtitle: "First scene", source: "bing-daily" },
      { src: "https://picsum.photos/id/12/960/640.webp", src640: "https://picsum.photos/id/12/640/427.webp", title: "Two", subtitle: "Second scene", source: "picsum-daily" },
      { src: "https://www.bing.com/th?id=OHR.Three_EN-US3_1366x768.jpg", src640: "https://www.bing.com/th?id=OHR.Three_EN-US3_800x480.jpg", title: "Three", subtitle: "Third scene", source: "bing-daily" },
      { src: "https://picsum.photos/id/15/960/640.webp", src640: "https://picsum.photos/id/15/640/427.webp", title: "Four", subtitle: "Fourth scene", source: "picsum-daily" },
      { src: "https://www.bing.com/th?id=OHR.Five_EN-US5_1366x768.jpg", src640: "https://www.bing.com/th?id=OHR.Five_EN-US5_800x480.jpg", title: "Five", subtitle: "Fifth scene", source: "bing-daily" }
    ]
  }));

  const ctx = {
    globalThis: {},
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v)
    }
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(source, ctx);

  assert.equal(ctx.WM_WELCOME.getSource(), "online-daily");
  assert.equal(ctx.WM_WELCOME.getDailyIndex(), 0);
  assert.match(ctx.WM_WELCOME.srcsetFor(ctx.WM_WELCOME.photos[0]), /800w.*1366w/);
  assert.match(ctx.WM_WELCOME.srcsetFor(ctx.WM_WELCOME.photos[1]), /640w.*960w/);

  const downgraded = ctx.WM_WELCOME.markBroken(0);
  assert.equal(downgraded.src, "assets/welcome/scene-1.webp");
  assert.equal(ctx.WM_WELCOME.photos[0].source, "local-fallback");
});
