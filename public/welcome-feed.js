// Daily free online welcome photography feed for Wapas Mila (Home, Login, Signup).
// Works in Node (Express), Cloudflare Workers, and tests with zero API keys and safe fallbacks.

export const FALLBACK_WELCOME_PHOTOS = Object.freeze([
  {
    src: "assets/welcome/scene-1.webp",
    src640: "assets/welcome/scene-1-640.webp",
    fallbackSrc: "assets/welcome/scene-1.webp",
    fallbackSrc640: "assets/welcome/scene-1-640.webp",
    alt: "Two smiling community members in a sunlit Lahore park returning a leather satchel and keys",
    title: "Find, Buy & Grow Together",
    subtitle: "Lost & Found returns, COD local shopping & verified partner stores",
    source: "local-fallback"
  },
  {
    src: "assets/welcome/scene-buy-shop.jpg",
    src640: "assets/welcome/scene-buy-shop.jpg",
    fallbackSrc: "assets/welcome/scene-buy-shop.jpg",
    fallbackSrc640: "assets/welcome/scene-buy-shop.jpg",
    alt: "A smiling Pakistani customer receiving a Cash on Delivery parcel and green shopping bag from a local shopkeeper",
    title: "Shop Local with Cash on Delivery",
    subtitle: "Order from verified shops with COD, Easypaisa, JazzCash & bank transfer",
    source: "local-fallback"
  },
  {
    src: "assets/welcome/scene-shops-partners.jpg",
    src640: "assets/welcome/scene-shops-partners.jpg",
    fallbackSrc: "assets/welcome/scene-shops-partners.jpg",
    fallbackSrc640: "assets/welcome/scene-shops-partners.jpg",
    alt: "A proud Pakistani shopkeeper inside a bright boutique store confirming an online order on a smartphone",
    title: "Grow Your Shop & Partner Network",
    subtitle: "Free online store, reseller earnings & direct customer orders",
    source: "local-fallback"
  },
  {
    src: "assets/welcome/scene-2.webp",
    src640: "assets/welcome/scene-2-640.webp",
    fallbackSrc: "assets/welcome/scene-2.webp",
    fallbackSrc640: "assets/welcome/scene-2-640.webp",
    alt: "A smartphone, leather wallet, wristwatch, brass keys with a green leather fob, and morning chai on stone",
    title: "Safe & honest recoveries",
    subtitle: "Wallets, phones, watches and keys reunited daily",
    source: "local-fallback"
  },
  {
    src: "assets/welcome/scene-3.webp",
    src640: "assets/welcome/scene-3-640.webp",
    fallbackSrc: "assets/welcome/scene-3.webp",
    fallbackSrc640: "assets/welcome/scene-3-640.webp",
    alt: "A smiling student in a sunny Islamabad campus courtyard returning a forgotten backpack and notebook",
    title: "Campus & neighbourhood trust",
    subtitle: "Students, buyers and local shops helping each other daily",
    source: "local-fallback"
  },
  {
    src: "assets/welcome/scene-4.webp",
    src640: "assets/welcome/scene-4-640.webp",
    fallbackSrc: "assets/welcome/scene-4.webp",
    fallbackSrc640: "assets/welcome/scene-4-640.webp",
    alt: "A helpful cafe owner in Karachi presenting a safely kept wallet and keys across a wooden counter",
    title: "Honest hands everywhere",
    subtitle: "Local cafes and partner shops serving as trusted community hubs",
    source: "local-fallback"
  },
  {
    src: "assets/welcome/scene-5.webp",
    src640: "assets/welcome/scene-5-640.webp",
    fallbackSrc: "assets/welcome/scene-5.webp",
    fallbackSrc640: "assets/welcome/scene-5-640.webp",
    alt: "A joyful homeowner at a sunlit doorway receiving back a lost set of house keys with a green tag",
    title: "Back where it belongs",
    subtitle: "Lost & Found returns, trusted shopping & community growth",
    source: "local-fallback"
  }
]);

const COMMUNITY_COPY_ROTATION = [
  { title: "Find, Buy & Grow Together", subtitle: "Lost & Found returns, COD local shopping & verified partner stores" },
  { title: "Shop Local with Cash on Delivery", subtitle: "Order from verified shops with COD, Easypaisa, JazzCash & bank transfer" },
  { title: "Grow Your Shop & Partner Network", subtitle: "Free online store, reseller earnings & direct customer orders" },
  { title: "Safe & honest recoveries", subtitle: "Wallets, phones, watches and keys reunited daily" },
  { title: "Campus & neighbourhood trust", subtitle: "Students, buyers and local shops helping each other daily" },
  { title: "Honest hands everywhere", subtitle: "Local cafes and partner shops serving as trusted community hubs" },
  { title: "Kindness & commerce together", subtitle: "From Shorkot to Lahore, Karachi, Islamabad and across Pakistan" }
];

const GLOOMY_TOPIC_RE = /\b(infamy|war|battle|memorial|grave|cemetery|bomb|funeral|weapon|gun|attack|disaster|tragedy|crash|wreck|ruin|memorials)\b/i;

export function formatUtcDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function utcDayNumber(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86_400_000);
}

export function stripCopyrightCredit(raw = "") {
  return String(raw || "")
    .replace(/\s*\([^)]*(?:©|\(c\)|copyright|getty|alamy|shutterstock|adobe|unsplash|reuters|ap photo|afp|minden|picture library)[^)]*\)\s*/gi, " ")
    .replace(/\s*\(©[^)]*\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isFriendlyScene(title = "", description = "") {
  const combined = `${title} ${description}`.trim();
  if (!combined) return false;
  return !GLOOMY_TOPIC_RE.test(combined);
}

function bingStem(urlbase = "") {
  const m = /OHR\.([A-Za-z0-9-]+)/.exec(String(urlbase || ""));
  return m ? m[1] : String(urlbase || "");
}

function cleanBingScene(raw, fallbackSlot) {
  const urlbase = String(raw?.urlbase || "").trim();
  if (!urlbase.startsWith("/th?id=")) return null;
  const title = String(raw?.title || "").replace(/\s+/g, " ").trim();
  const description = stripCopyrightCredit(raw?.copyright || "");
  if (!isFriendlyScene(title, description)) return null;
  const fallback = FALLBACK_WELCOME_PHOTOS[fallbackSlot % FALLBACK_WELCOME_PHOTOS.length];
  const displayTitle = title && title.length <= 64 ? title : fallback.title;
  const displaySubtitle = description && description.length >= 8
    ? description.slice(0, 110)
    : fallback.subtitle;
  return {
    stem: bingStem(urlbase),
    src: `https://www.bing.com${urlbase}_1366x768.jpg`,
    src640: `https://www.bing.com${urlbase}_800x480.jpg`,
    fallbackSrc: fallback.fallbackSrc,
    fallbackSrc640: fallback.fallbackSrc640,
    title: displayTitle,
    subtitle: displaySubtitle,
    alt: `${displayTitle} — ${displaySubtitle} (Wapas Mila daily showcase)`,
    source: "bing-daily"
  };
}

function cleanPicsumScene(raw, slotIndex, dayNum) {
  const id = String(raw?.id ?? "").trim();
  const w = Number(raw?.width) || 0;
  const h = Number(raw?.height) || 0;
  if (!/^\d+$/.test(id) || w < 1200 || h <= 0 || w <= h || w / h > 2.2) return null;
  const fallback = FALLBACK_WELCOME_PHOTOS[slotIndex % FALLBACK_WELCOME_PHOTOS.length];
  const copy = COMMUNITY_COPY_ROTATION[(dayNum + slotIndex) % COMMUNITY_COPY_ROTATION.length];
  const author = String(raw?.author || "").replace(/\s+/g, " ").trim();
  return {
    stem: `picsum-${id}`,
    src: `https://picsum.photos/id/${id}/960/640.webp`,
    src640: `https://picsum.photos/id/${id}/640/427.webp`,
    fallbackSrc: fallback.fallbackSrc,
    fallbackSrc640: fallback.fallbackSrc640,
    title: copy.title,
    subtitle: author ? `${copy.subtitle} • Photo by ${author}` : copy.subtitle,
    alt: `${copy.title} — ${copy.subtitle}${author ? `, photograph by ${author}` : ""}`,
    source: "picsum-daily"
  };
}

function pickStepped(pool, startIdx, step, usedStems) {
  if (!pool.length) return null;
  for (let offset = 0; offset < pool.length; offset++) {
    const candidate = pool[(startIdx + offset * step) % pool.length];
    if (candidate && !usedStems.has(candidate.stem)) {
      usedStems.add(candidate.stem);
      return candidate;
    }
  }
  return null;
}

const dailyFeedCache = new Map();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export function clearWelcomeFeedCache() {
  dailyFeedCache.clear();
}

async function fetchJsonSafe(fetchImpl, url, timeoutMs = 3800) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      headers: {
        "Accept": "application/json",
        "User-Agent": "WapasMila/1.0 (+https://wapasmila.store)"
      },
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!res?.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchDailyOnlineWelcomePhotos({ fetchImpl = globalThis.fetch, date = new Date(), bypassCache = false } = {}) {
  const dateKey = formatUtcDateKey(date);
  const dayNum = utcDayNumber(date);

  if (!bypassCache) {
    const cached = dailyFeedCache.get(dateKey);
    if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
      return cached.payload;
    }
  }

  let bingPool = [];
  let picsumPool = [];

  if (typeof fetchImpl === "function") {
    const picsumPage = 1 + (Math.abs(dayNum) % 12);
    const [bingRecent, bingEarlier, picsumList] = await Promise.all([
      fetchJsonSafe(fetchImpl, "https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=en-US"),
      fetchJsonSafe(fetchImpl, "https://www.bing.com/HPImageArchive.aspx?format=js&idx=7&n=8&mkt=en-US"),
      fetchJsonSafe(fetchImpl, `https://picsum.photos/v2/list?page=${picsumPage}&limit=30`)
    ]);

    const seenBingStems = new Set();
    const rawBing = [
      ...(Array.isArray(bingRecent?.images) ? bingRecent.images : []),
      ...(Array.isArray(bingEarlier?.images) ? bingEarlier.images : [])
    ];
    for (const raw of rawBing) {
      const cleaned = cleanBingScene(raw, bingPool.length);
      if (cleaned && !seenBingStems.has(cleaned.stem)) {
        seenBingStems.add(cleaned.stem);
        bingPool.push(cleaned);
      }
    }

    if (Array.isArray(picsumList)) {
      const seenPicsum = new Set();
      for (let i = 0; i < picsumList.length; i++) {
        const cleaned = cleanPicsumScene(picsumList[i], picsumPool.length, dayNum);
        if (cleaned && !seenPicsum.has(cleaned.stem)) {
          seenPicsum.add(cleaned.stem);
          picsumPool.push(cleaned);
        }
      }
    }
  }

  const usedStems = new Set();
  const selected = [];

  // Build 5 daily scenes:
  // Slot 0 -> Today's freshest Bing Hero Spotlight
  // Slots 1 & 3 -> Rotating Bing archive scenes seeded by UTC day
  // Slots 2 & 4 -> Rotating Unsplash/Picsum landscape scenes seeded by UTC day
  for (let slot = 0; slot < 5; slot++) {
    let pick = null;
    if (slot === 0) {
      pick = pickStepped(bingPool, 0, 1, usedStems)
        || pickStepped(picsumPool, Math.abs(dayNum) % Math.max(1, picsumPool.length), 1, usedStems);
    } else if (slot === 1 || slot === 3) {
      const bingStart = 1 + ((Math.abs(dayNum) * (slot + 2)) % Math.max(1, bingPool.length));
      pick = pickStepped(bingPool, bingStart, 3, usedStems)
        || pickStepped(picsumPool, Math.abs(dayNum) + slot * 4, 2, usedStems);
    } else {
      const picStart = (Math.abs(dayNum) * (slot + 3)) % Math.max(1, picsumPool.length);
      pick = pickStepped(picsumPool, picStart, 5, usedStems)
        || pickStepped(bingPool, 1 + slot, 2, usedStems);
    }

    const fallback = FALLBACK_WELCOME_PHOTOS[slot];
    if (pick) {
      const { stem: _stem, ...publicItem } = pick;
      selected.push({
        ...publicItem,
        fallbackSrc: fallback.fallbackSrc,
        fallbackSrc640: fallback.fallbackSrc640
      });
    } else {
      selected.push({ ...fallback });
    }
  }

  const onlineCount = selected.filter(item => item.source !== "local-fallback").length;
  const payload = {
    ok: true,
    dateKey,
    source: onlineCount > 0 ? "online-daily" : "local-fallback",
    onlineCount,
    photos: selected
  };

  if (onlineCount > 0) {
    if (dailyFeedCache.size > 5) dailyFeedCache.clear();
    dailyFeedCache.set(dateKey, { cachedAt: Date.now(), payload });
  }

  return payload;
}
