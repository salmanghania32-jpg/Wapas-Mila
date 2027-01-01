import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  filterAndSortProducts,
  buildSearchSuggestions,
  computeActiveFilterCount,
  getDiscountPct
} from "./bazaar-filter.js";
import {
  normalizeDeliveryLocation,
  mapsPinUrl,
  formatLocationAccuracy,
  formatLocationCoords,
  requestBrowserLocation,
  requestExactGpsLocation,
  MAX_EXACT_GPS_ACCURACY_METERS
} from "./order-location-logic.js";
import {
  extractSelectableVariantGroups,
  extractSpecDisplayRows,
  buildCompactSpecBadgeText,
  formatVariantSummary,
  getProductGalleryUrls
} from "./product-specs-logic.js";
import {
  normalizeShopLocation,
  extractAvailableCities,
  enrichShopWithDistance,
  enrichProductWithDistance,
  sortShopsByNearest,
  buildNearbyStatusText
} from "./nearby-logic.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let myResellerCode = "";
let currentUser = null;
let checkoutProduct = null;
let checkoutDeliveryLocation = null;
let checkoutSelectedOptions = {};
let checkoutActivePhotoIdx = 0;
let allProductsCache = [];
let allShopsCache = [];
let allDealsCache = [];
let dealsTimerHandle = null;
let showAllProds = false;
let showAllShops = false;
let productsRenderLimit = 12;

const BUYER_LOC_STORAGE_KEY = "wm_buyer_loc_v1";
const BUYER_CITY_STORAGE_KEY = "wm_buyer_city_v1";
let buyerLocation = null;
let buyerLocSource = "gps";
let buyerCityHint = "";
let buyerLocLoading = false;
let buyerLocProgressMsg = "";
let buyerShowCityPick = false;
try {
  const saved = JSON.parse(localStorage.getItem(BUYER_LOC_STORAGE_KEY) || "null");
  const norm = normalizeShopLocation(saved);
  const isRealExactGps = Boolean(
    saved?.source === "gps" &&
    norm &&
    norm.accuracy !== null &&
    norm.accuracy <= MAX_EXACT_GPS_ACCURACY_METERS
  );
  if (isRealExactGps) {
    buyerLocation = norm;
    buyerLocSource = "gps";
  } else if (saved) {
    // Purge legacy IP-based "auto" (e.g., Faisalabad instead of Shorkot) or coarse readings.
    localStorage.removeItem(BUYER_LOC_STORAGE_KEY);
    if (saved.source === "auto") {
      localStorage.removeItem(BUYER_CITY_STORAGE_KEY);
    }
  }
} catch { /* ignore */ }
try {
  const savedCity = String(localStorage.getItem(BUYER_CITY_STORAGE_KEY) || "").trim().slice(0, 60);
  if (!buyerLocation && savedCity) {
    buyerCityHint = savedCity;
    buyerLocSource = "city";
  }
} catch { /* ignore */ }

const FREE_DELIVERY_THRESHOLD = 3000;
const STANDARD_DELIVERY_FEE = 150;

const filterState = {
  search: "",
  city: "",
  category: "",
  sort: "best",
  minPrice: "",
  maxPrice: "",
  minRating: 0,
  onlyDiscount: false,
  onlyInStock: true,
  onlyOpen: false,
  onlyFreeDel: false
};

// Track reseller referral click (?ref=) once per session
const urlRef = (new URLSearchParams(location.search).get("ref") || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 20);
if (urlRef) {
  try {
    sessionStorage.setItem("wm_ref_code", urlRef);
    const clickKey = `wm_ref_clicked_${urlRef}`;
    if (!sessionStorage.getItem(clickKey)) {
      sessionStorage.setItem(clickKey, "1");
      fetch("/api/public/reseller-click", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: urlRef })
      }).catch(() => {});
    }
  } catch { /* ignore */ }
}

const activeRefCode = () => {
  if (myResellerCode) return myResellerCode;
  try { return sessionStorage.getItem("wm_ref_code") || ""; } catch { return ""; }
};

function payLabel(method) {
  if (method === "ONLINE_EASYPAISA") return "Easypaisa (Online)";
  if (method === "ONLINE_JAZZCASH") return "JazzCash (Online)";
  if (method === "ONLINE_BANK") return "Bank / SadaPay";
  return "Cash on Delivery (COD)";
}

const fmtRs = n => `Rs ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
const fmtPkr = n => `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;

function getShopDeliveryCfg(obj = {}) {
  const feeRaw = obj.shopDeliveryFee !== undefined ? obj.shopDeliveryFee : obj.deliveryFee;
  const minRaw = obj.shopFreeDeliveryMin !== undefined ? obj.shopFreeDeliveryMin : obj.freeDeliveryMin;
  const fee = feeRaw === undefined || feeRaw === null || feeRaw === "" ? STANDARD_DELIVERY_FEE : Math.max(0, Math.round(Number(feeRaw) || 0));
  const freeMin = minRaw === undefined || minRaw === null || minRaw === "" ? FREE_DELIVERY_THRESHOLD : Math.max(0, Math.round(Number(minRaw) || 0));
  return { fee, freeMin };
}

function computeDelivery(subtotal, obj = {}) {
  const { fee, freeMin } = getShopDeliveryCfg(obj);
  if (fee === 0) return 0;
  if (freeMin > 0 && subtotal >= freeMin) return 0;
  return fee;
}

function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function safeHref(url) {
  const str = String(url || "").trim();
  if (/^https?:\/\//i.test(str) || str.startsWith("/")) return str;
  return "";
}

function waOrderHref(phone, text) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) digits = `92${digits.slice(1)}`;
  else if (!digits.startsWith("92") && digits.length === 10) digits = `92${digits}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

function showMsg(text, kind = "info") {
  const el = $("#mktAlert");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "success" ? "alert-success" : "alert-info"}`;
  el.textContent = text;
}

function starText(avg) {
  const n = Math.round(Math.max(0, Math.min(5, Number(avg) || 0)));
  return "★".repeat(n) + "☆".repeat(5 - n);
}

function makeSvgIcon(paths, viewBox = "0 0 24 24", size = 16) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  for (const def of paths) {
    const el = document.createElementNS(NS, def.tag || "path");
    for (const [k, v] of Object.entries(def)) {
      if (k === "tag") continue;
      el.setAttribute(k, String(v));
    }
    svg.appendChild(el);
  }
  return svg;
}

const makeShareSvg = () => makeSvgIcon([
  { tag: "circle", cx: "18", cy: "5", r: "2.6", fill: "none", stroke: "currentColor", "stroke-width": "2" },
  { tag: "circle", cx: "6", cy: "12", r: "2.6", fill: "none", stroke: "currentColor", "stroke-width": "2" },
  { tag: "circle", cx: "18", cy: "19", r: "2.6", fill: "none", stroke: "currentColor", "stroke-width": "2" },
  { tag: "path", d: "m8.4 13.4 7.2 4.2M15.6 6.4 8.4 10.6", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }
], "0 0 24 24", 14);

const makeCartSvg = () => makeSvgIcon([
  { tag: "circle", cx: "9", cy: "20", r: "1.5", fill: "currentColor" },
  { tag: "circle", cx: "18", cy: "20", r: "1.5", fill: "currentColor" },
  { tag: "path", d: "M2 3h3l2.4 11.2a2 2 0 0 0 2 1.6h8.7a2 2 0 0 0 2-1.5L22 7H6", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" }
], "0 0 24 24", 15);

const makeWaSvg = () => makeSvgIcon([
  {
    d: "M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2zm5.82 14.01c-.24.68-1.42 1.3-1.95 1.38-.5.07-1.13.11-1.82-.11-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.18-4.93-4.37-.14-.19-1.18-1.57-1.18-3 0-1.43.75-2.13 1.02-2.42.27-.29.59-.36.79-.36h.57c.18 0 .43-.07.67.51.24.59.84 2.04.91 2.19.07.14.12.31.02.5-.1.19-.14.31-.29.48-.14.17-.3.38-.43.51-.14.14-.29.3-.13.59.17.29.75 1.24 1.61 2 1.11.99 2.04 1.3 2.33 1.44.29.14.46.12.63-.07.17-.19.72-.84.91-1.13.19-.29.39-.24.65-.14.27.1 1.69.8 1.98.94.29.14.48.22.55.34.07.12.07.7-.17 1.38z",
    fill: "currentColor"
  }
], "0 0 24 24", 16);

// ---------- Live Deals Countdown ----------
function formatClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function updateDealsTimer() {
  const wrap = $("#bzDealsTimerWrap");
  if (!wrap) return;
  if (!allDealsCache.length) {
    wrap.hidden = true;
    return;
  }
  const now = Date.now();
  const soonest = Math.min(...allDealsCache.map(d => (d._expiresMs || (now + (Number(d.remainingMs) || 0))) - now));
  if (soonest <= 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const hrsLeft = Math.floor(soonest / 3600000);
  const daysLeft = Math.floor(hrsLeft / 24);
  if ($("#bzDealsTimerLabel")) {
    $("#bzDealsTimerLabel").textContent = daysLeft >= 1 ? `${daysLeft} din` : `${Math.max(1, hrsLeft)} ghantay`;
  }
  if ($("#bzDealsClock")) {
    $("#bzDealsClock").textContent = formatClock(Math.min(soonest, 99 * 3600 * 1000));
  }
}

function renderDealCard(deal) {
  const imgNode = safeHref(deal.imageUrl)
    ? h("img", { src: deal.imageUrl, alt: deal.productTitle || deal.headline, loading: "lazy", referrerpolicy: "no-referrer" })
    : h("div", { class: "bz-ph-ico" }, String(deal.productTitle || "D").slice(0, 1).toUpperCase());

  const checkoutProd = {
    id: deal.productId,
    title: deal.productTitle,
    category: deal.category,
    price: deal.dealPrice,
    originalPrice: deal.originalPrice,
    imageUrl: deal.imageUrl,
    shopId: deal.shopId,
    shopName: deal.shopName,
    shopCity: deal.shopCity,
    shopWhatsapp: deal.shopWhatsapp,
    shopDeliveryFee: deal.deliveryFee,
    shopFreeDeliveryMin: deal.freeDeliveryMin,
    shopEasypaisaNumber: deal.shopEasypaisaNumber,
    shopEasypaisaTitle: deal.shopEasypaisaTitle,
    shopJazzcashNumber: deal.shopJazzcashNumber,
    shopJazzcashTitle: deal.shopJazzcashTitle,
    shopBankName: deal.shopBankName,
    shopBankAccountTitle: deal.shopBankAccountTitle,
    shopBankAccountNumber: deal.shopBankAccountNumber
  };

  return h("article", {
    class: "bz-deal-card",
    role: "button",
    tabindex: "0",
    "aria-label": `${deal.productTitle} ${fmtRs(deal.dealPrice)}`,
    onclick: () => openCheckout(checkoutProd),
    onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCheckout(checkoutProd); } }
  },
  h("div", { class: "bz-deal-top" },
    h("div", { class: "bz-deal-thumb" },
      imgNode,
      h("span", { class: "bz-off-pill", text: `${deal.discountPct}% OFF` })
    ),
    h("div", { class: "bz-deal-prices" },
      h("s", { text: fmtRs(deal.originalPrice) }),
      h("strong", { text: fmtRs(deal.dealPrice) })
    )
  ),
  h("div", { class: "bz-deal-foot" },
    h("div", { class: "bz-deal-meta" },
      h("h3", { text: deal.productTitle }),
      h("span", { text: [deal.shopName, deal.shopCity].filter(Boolean).join(" • ") + (deal.shopVerified !== false ? " ✓" : "") })
    ),
    h("span", { class: "bz-deal-go", "aria-hidden": "true" }, "›")
  ));
}

async function loadDeals() {
  const grid = $("#mktDealsGrid");
  if (!grid) return;
  const city = filterState.city || "";
  const qs = city ? `?city=${encodeURIComponent(city)}` : "";
  try {
    const res = await fetch(`/api/public/deals${qs}`);
    const data = await res.json();
    const now = Date.now();
    const deals = (Array.isArray(data.deals) ? data.deals : [])
      .filter(d => d && d.imageUrl && (Number(d.discountPct) || 0) >= 10)
      .slice(0, 6)
      .map(d => ({ ...d, _expiresMs: d.expiresAt ? Number(d.expiresAt) : (now + (Number(d.remainingMs) || 0)) }));
    allDealsCache = deals;
    if (dealsTimerHandle) clearInterval(dealsTimerHandle);
    if (!deals.length) {
      updateDealsTimer();
      grid.className = "bz-deals-grid is-empty";
      grid.replaceChildren(
        h("a", { class: "bz-deal-empty-cta", href: "shop-manager.html#smDealsSection" },
          h("div", {},
            h("strong", { text: "Yahan Apni Deal Lagao — Haftay Ke Sirf 500" }),
            h("span", { text: "1 Din Rs 200 • 7 Din Rs 500 · Admin approve hone par live" })
          ),
          h("b", { text: "Deal Lagao ›" })
        )
      );
      return;
    }
    grid.className = "bz-deals-grid";
    grid.replaceChildren(...deals.map(renderDealCard));
    updateDealsTimer();
    dealsTimerHandle = setInterval(updateDealsTimer, 1000);
  } catch {
    allDealsCache = [];
    updateDealsTimer();
    grid.className = "bz-deals-grid is-empty";
    grid.replaceChildren(
      h("a", { class: "bz-deal-empty-cta", href: "shop-manager.html#smDealsSection" },
        h("div", {},
          h("strong", { text: "Yahan Apni Deal Lagao — Haftay Ke Sirf 500" }),
          h("span", { text: "Deals abhi load nahi ho sakin — baad me check karein" })
        ),
        h("b", { text: "Deal Lagao ›" })
      )
    );
  }
}

// ---------- Product Cards (NO delivery line, NO reseller margin) ----------
function renderProductCard(prod) {
  const imgNode = safeHref(prod.imageUrl)
    ? h("img", { src: prod.imageUrl, alt: prod.title, loading: "lazy", decoding: "async" })
    : h("div", { class: "bz-ph-ico" }, String(prod.title || "P").slice(0, 1).toUpperCase());

  const ref = activeRefCode();
  const msgText = `Assalam-o-Alaikum ${prod.shopName}, mujhe "${prod.title}" (${fmtRs(prod.price)}) order karna hai — Wapas Mila Bazaar.${ref ? ` [Ref: ${ref}]` : ""}`;
  const orderLink = waOrderHref(prod.shopWhatsapp, msgText);
  const disc = getDiscountPct(prod);
  const outOfStock = prod.stockStatus === "OUT_OF_STOCK";
  const gallery = getProductGalleryUrls(prod);
  const specLine = buildCompactSpecBadgeText(prod.specs, prod.category, prod.title);
  const openCardCheckout = () => { if (!outOfStock) openCheckout(prod); };

  const copyShare = async ev => {
    ev.stopPropagation();
    const shareUrl = `${location.origin}/shops.html?shop=${encodeURIComponent(prod.shopId)}&product=${encodeURIComponent(prod.id)}${ref ? `&ref=${encodeURIComponent(ref)}` : ""}`;
    const txt = `${prod.title} — ${fmtRs(prod.price)}\n${prod.shopName} (${prod.shopCity})\n${shareUrl}`;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(txt); ok = true; }
    } catch { /* fallback */ }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = txt; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.top = "-9999px";
        document.body.appendChild(ta); ta.select(); ok = document.execCommand("copy"); document.body.removeChild(ta);
      } catch { ok = false; }
    }
    showMsg(ok ? "Link copy ho gaya! WhatsApp par share kar dein." : "Link copy nahi ho saka.", ok ? "success" : "error");
  };

  return h("article", { class: `bz-prod-card${outOfStock ? " is-out" : ""}` },
    h("div", { class: `bz-prod-media${!outOfStock ? " is-clickable" : ""}`, onclick: openCardCheckout },
      imgNode,
      disc >= 5 ? h("span", { class: "bz-prod-off", text: `-${disc}%` }) : null,
      gallery.length > 1 ? h("span", { class: "bz-photo-cnt", text: `📷 ${gallery.length}` }) : null,
      outOfStock ? h("span", { class: "bz-prod-out", text: "Stock Khatam" }) : null,
      h("button", {
        type: "button",
        class: "bz-share-fab",
        "aria-label": `Share ${prod.title}`,
        title: "Share",
        onclick: copyShare
      }, makeShareSvg())
    ),
    h("div", { class: "bz-prod-body" },
      h("h3", { class: `bz-prod-title${!outOfStock ? " is-clickable" : ""}`, text: prod.title, onclick: openCardCheckout }),
      specLine ? h("p", { class: "bz-prod-specs", text: specLine }) : null,
      h("p", { class: "bz-prod-shop", text: prod.shopName || "Verified Dukaan" }),
      h("div", { class: "bz-prod-loc-row" },
        h("span", { class: "bz-prod-city", text: `${prod.shopCity || "Pakistan"}${prod.shopVerified !== false ? " ✓" : ""}` }),
        prod.distanceLabel
          ? h("span", {
              class: `bz-near-badge${prod.isNearby ? "" : " is-far"}`,
              text: prod.isNearby ? `Nazdeek · ${prod.distanceLabel}` : prod.distanceLabel
            })
          : (prod.isCityMatch ? h("span", { class: "bz-near-badge is-city", text: "Aap Ka Shehar" }) : null)
      ),
      h("div", { class: "bz-prod-price" },
        h("strong", { text: fmtRs(prod.price) }),
        prod.originalPrice > prod.price ? h("s", { text: fmtRs(prod.originalPrice) }) : null
      ),
      h("div", { class: "bz-prod-actions" },
        !outOfStock
          ? h("button", { type: "button", class: "bz-order-btn", onclick: () => openCheckout(prod) }, makeCartSvg(), "Order Karo")
          : h("span", { class: "bz-out-lbl", text: "Available nahi" }),
        orderLink
          ? h("a", { class: "bz-wa-btn", href: orderLink, target: "_blank", rel: "noopener noreferrer", "aria-label": `WhatsApp ${prod.title}` }, makeWaSvg(), h("span", { text: "WhatsApp" }))
          : null
      )
    )
  );
}

// ---------- Verified Dukaanen Rows ----------
function renderShopRow(shop) {
  const thumbNode = safeHref(shop.coverUrl || shop.logoUrl)
    ? h("img", { src: shop.coverUrl || shop.logoUrl, alt: shop.name, loading: "lazy" })
    : h("div", { class: "bz-ph-ico" }, String(shop.name || "D").slice(0, 1).toUpperCase());

  const revCnt = Number(shop.ratingCount) || 0;
  const ratingText = revCnt > 0 ? `★ ${Number(shop.ratingAvg || 0).toFixed(1)} (${revCnt} reviews)` : "Nayi Dukaan";
  const isOpen = shop.isOpen !== false;

  return h("button", {
    type: "button",
    class: "bz-shop-row",
    onclick: () => openShopModal(shop.id)
  },
  h("div", { class: "bz-shop-thumb" }, thumbNode),
  h("div", { class: "bz-shop-info" },
    h("div", { class: "bz-shop-name-line" },
      h("strong", { text: shop.name }),
      shop.verified !== false ? h("span", { class: "bz-vtick", "aria-label": "Verified", text: "✓" }) : null
    ),
    h("div", { class: "bz-shop-rating-row" },
      h("span", { class: "bz-shop-rating", text: ratingText }),
      shop.distanceLabel
        ? h("span", {
            class: `bz-near-badge${shop.isNearby ? "" : " is-far"}`,
            text: shop.isNearby ? `Nazdeek · ${shop.distanceLabel}` : shop.distanceLabel
          })
        : (shop.isCityMatch ? h("span", { class: "bz-near-badge is-city", text: "Aap Ka Shehar" }) : null)
    ),
    h("div", { class: "bz-shop-status-line" },
      h("span", { class: `bz-open-pill${isOpen ? "" : " is-closed"}`, text: isOpen ? "● Dukaan Khuli hai" : "● Dukaan Band hai" }),
      shop.timing ? h("small", { text: shop.timing }) : null
    )
  ),
  h("span", { class: "bz-shop-chev", "aria-hidden": "true" }, "›"));
}

// ---------- Active Filter Chips + Render ----------
function syncActiveChips() {
  const box = $("#bzActiveChips");
  const badge = $("#bzFilterCount");
  const count = computeActiveFilterCount(filterState);
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = String(count);
  }
  if (!box) return;
  const chips = [];
  const addChip = (label, onRemove) => {
    chips.push(h("button", { type: "button", class: "bz-active-chip", onclick: onRemove }, `${label} ×`));
  };
  if (filterState.sort !== "best") {
    const labels = { nearest: "Kareeb Shop", price_asc: "Kam Rate", price_desc: "Bara Rate", bestseller: "Zyada Sale", discount: "Zyada % OFF", rating: "Best Rating", newest: "Naye" };
    addChip(labels[filterState.sort] || filterState.sort, () => { filterState.sort = "best"; applyAndRender(); });
  }
  if (filterState.category) {
    addChip(filterState.category === "__SHOES__" ? "Jootay" : filterState.category, () => { filterState.category = ""; applyAndRender(); });
  }
  if (filterState.minPrice || filterState.maxPrice) {
    addChip(`Rs ${filterState.minPrice || 0} – ${filterState.maxPrice || "∞"}`, () => { filterState.minPrice = ""; filterState.maxPrice = ""; applyAndRender(); });
  }
  if (filterState.minRating > 0) {
    addChip(`${filterState.minRating}★+`, () => { filterState.minRating = 0; applyAndRender(); });
  }
  if (filterState.onlyDiscount) addChip("% OFF", () => { filterState.onlyDiscount = false; applyAndRender(); });
  if (filterState.onlyOpen) addChip("Khuli Dukaan", () => { filterState.onlyOpen = false; applyAndRender(); });
  if (filterState.onlyFreeDel) addChip("Free Delivery", () => { filterState.onlyFreeDel = false; applyAndRender(); });

  if (!chips.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  chips.push(h("button", { type: "button", class: "bz-clear-all-chip", onclick: resetAllFilters }, "Sab Hatao"));
  box.hidden = false;
  box.replaceChildren(...chips);
}

function syncFilterControlsUI() {
  // Sort pills (top strip + modal)
  $$("[data-sort]").forEach(b => b.classList.toggle("is-active", b.dataset.sort === filterState.sort));
  $$("[data-fd-sort]").forEach(b => b.classList.toggle("is-active", b.dataset.fdSort === filterState.sort));
  // Category round buttons
  $$("[data-cat-key]").forEach(b => b.classList.toggle("is-active", (b.dataset.catVal || "") === filterState.category));
  // Selects & inputs
  if ($("#mktCategorySelect")) $("#mktCategorySelect").value = filterState.category;
  if ($("#mktCityInput")) $("#mktCityInput").value = filterState.city;
  if ($("#bzCitySelect")) {
    const sel = $("#bzCitySelect");
    const match = [...sel.options].some(o => o.value.toLowerCase() === (filterState.city || "").toLowerCase());
    if (match) sel.value = [...sel.options].find(o => o.value.toLowerCase() === (filterState.city || "").toLowerCase()).value;
    else sel.value = "";
  }
  if ($("#bzMinPrice")) $("#bzMinPrice").value = filterState.minPrice;
  if ($("#bzMaxPrice")) $("#bzMaxPrice").value = filterState.maxPrice;
  if ($("#bzOnlyDiscount")) $("#bzOnlyDiscount").checked = filterState.onlyDiscount;
  if ($("#bzOnlyInStock")) $("#bzOnlyInStock").checked = filterState.onlyInStock;
  if ($("#bzOnlyOpen")) $("#bzOnlyOpen").checked = filterState.onlyOpen;
  if ($("#bzOnlyFreeDel")) $("#bzOnlyFreeDel").checked = filterState.onlyFreeDel;
  $$("[data-min-rating]").forEach(b => b.classList.toggle("is-active", Number(b.dataset.minRating) === filterState.minRating));
  $$("#bzFdPricePresets [data-pmin]").forEach(b => {
    b.classList.toggle("is-active", (b.dataset.pmin || "") === String(filterState.minPrice || "") && (b.dataset.pmax || "") === String(filterState.maxPrice || ""));
  });
  if ($("#bzSearchClearBtn")) $("#bzSearchClearBtn").hidden = !filterState.search;
}

function renderNearbyCityChips() {
  const chipsBox = $("#bzNearbyCityChips");
  if (!chipsBox) return;
  const cities = extractAvailableCities(allShopsCache, 8);
  if (!cities.length) {
    chipsBox.hidden = true;
    chipsBox.replaceChildren();
    return;
  }
  chipsBox.hidden = false;
  chipsBox.replaceChildren(
    ...cities.map(cityName =>
      h("button", {
        type: "button",
        class: `bz-nb-city-chip${buyerCityHint.toLowerCase() === cityName.toLowerCase() ? " is-active" : ""}`,
        onclick: () => selectBuyerCity(cityName)
      }, cityName)
    )
  );
}

function selectBuyerCity(cityName) {
  const clean = String(cityName || "").trim().slice(0, 60);
  if (!clean) return;
  buyerCityHint = clean;
  buyerLocation = null;
  buyerLocSource = "city";
  buyerShowCityPick = false;
  try {
    localStorage.removeItem(BUYER_LOC_STORAGE_KEY);
    localStorage.setItem(BUYER_CITY_STORAGE_KEY, clean);
  } catch { /* ignore */ }
  filterState.city = "";
  filterState.sort = "nearest";
  syncNearbyBannerUI();
  applyAndRender();
}

function syncNearbyBannerUI() {
  const banner = $("#bzNearbyBanner");
  const title = $("#bzNearbyTitle");
  const desc = $("#bzNearbyDesc");
  const enableBtn = $("#bzNearbyEnableBtn");
  const retryBtn = $("#bzNearbyRetryBtn");
  const offBtn = $("#bzNearbyOffBtn");
  const chipsBox = $("#bzNearbyCityChips");
  if (!banner) return;

  banner.classList.remove("is-active", "is-loading", "is-error", "is-city-pick");
  if (chipsBox) chipsBox.hidden = true;

  if (buyerLocLoading) {
    banner.classList.add("is-loading");
    if (title) title.textContent = "Exact GPS Lock Ho Raha Hai...";
    if (desc) desc.textContent = buyerLocProgressMsg || "Sirf exact mobile GPS liya ja raha hai — galat/area location ignore hoti hai.";
    if (enableBtn) { enableBtn.hidden = false; enableBtn.disabled = true; enableBtn.textContent = "GPS Lock..."; }
    if (retryBtn) retryBtn.hidden = true;
    if (offBtn) offBtn.hidden = true;
    return;
  }

  if (enableBtn) { enableBtn.disabled = false; enableBtn.textContent = "Exact GPS On Karo"; }

  if (buyerLocation && buyerLocSource === "gps") {
    banner.classList.add("is-active");
    const accBadge = buyerLocation.accuracy !== null ? ` (±${buyerLocation.accuracy} m)` : "";
    if (title) title.textContent = `✓ Exact GPS On${accBadge}`;
    if (desc) desc.textContent = buildNearbyStatusText(buyerLocation, allShopsCache, undefined, { source: "gps" });
    if (enableBtn) enableBtn.hidden = true;
    if (retryBtn) { retryBtn.hidden = false; retryBtn.textContent = "Dobara Check"; }
    if (offBtn) offBtn.hidden = false;
    return;
  }

  if (buyerCityHint) {
    banner.classList.add("is-active");
    if (title) title.textContent = `✓ Kareeb Shop Upar Hain — ${buyerCityHint}`;
    if (desc) desc.textContent = buildNearbyStatusText(null, allShopsCache, undefined, { buyerCity: buyerCityHint, source: "city" });
    if (enableBtn) enableBtn.hidden = true;
    if (retryBtn) { retryBtn.hidden = false; retryBtn.textContent = "Exact GPS"; }
    if (offBtn) offBtn.hidden = false;
    return;
  }

  if (buyerShowCityPick) {
    banner.classList.add("is-city-pick");
    if (title) title.textContent = "Exact GPS Abhi Nahi Mila";
    if (desc) desc.textContent = "Galat shehar bachane ke liye auto-IP band hai. Upar mobile Location ON kar ke Exact GPS dabayein, ya apna shehar 1 tap me chunein.";
    if (enableBtn) enableBtn.hidden = true;
    if (retryBtn) { retryBtn.hidden = false; retryBtn.textContent = "Exact GPS"; }
    if (offBtn) offBtn.hidden = true;
    renderNearbyCityChips();
    return;
  }

  if (title) title.textContent = "Location On Karo — Kareeb Shop Dekho";
  if (desc) desc.textContent = buildNearbyStatusText(null, allShopsCache);
  if (enableBtn) enableBtn.hidden = false;
  if (retryBtn) retryBtn.hidden = true;
  if (offBtn) offBtn.hidden = true;
}

function saveExactBuyerGps(norm, { switchSort = false } = {}) {
  buyerLocation = norm;
  buyerLocSource = "gps";
  buyerCityHint = "";
  buyerShowCityPick = false;
  try {
    localStorage.setItem(BUYER_LOC_STORAGE_KEY, JSON.stringify({ ...norm, source: "gps", city: "" }));
    localStorage.removeItem(BUYER_CITY_STORAGE_KEY);
  } catch { /* ignore */ }
  filterState.city = "";
  if (switchSort || filterState.sort === "best") filterState.sort = "nearest";
  loadDeals();
}

async function trySilentBrowserGps() {
  try {
    const loc = await requestExactGpsLocation(navigator);
    const norm = normalizeShopLocation(loc);
    if (!norm) return false;
    saveExactBuyerGps(norm);
    syncNearbyBannerUI();
    applyAndRender();
    return true;
  } catch {
    return false;
  }
}

async function watchGeoPermissionChanges() {
  try {
    if (!navigator.permissions?.query) return;
    const status = await navigator.permissions.query({ name: "geolocation" });
    const handleGranted = () => {
      if (status.state === "granted" && (!buyerLocation || buyerLocSource !== "gps")) {
        trySilentBrowserGps();
      }
    };
    handleGranted();
    if (typeof status.addEventListener === "function") {
      status.addEventListener("change", handleGranted);
    } else {
      status.onchange = handleGranted;
    }
  } catch { /* ignore unsupported permissions API */ }
}

async function enableBuyerLocation({ switchSort = true, silent = false } = {}) {
  if (buyerLocLoading) return;
  if (!silent) {
    buyerLocLoading = true;
    buyerLocProgressMsg = "";
    buyerShowCityPick = false;
    syncNearbyBannerUI();
  }
  try {
    const loc = await requestExactGpsLocation(navigator, {
      onProgress: (p) => {
        if (silent || !p || p.accuracy === null) return;
        buyerLocProgressMsg = p.accuracy > MAX_EXACT_GPS_ACCURACY_METERS
          ? `Signal kamzor hai (±${p.accuracy} m) — exact GPS ka intezar...`
          : `Exact GPS lock ho raha hai (±${p.accuracy} m)...`;
        syncNearbyBannerUI();
      }
    });
    const norm = normalizeShopLocation(loc);
    if (norm) {
      saveExactBuyerGps(norm, { switchSort });
      return;
    }
    if (!silent) buyerShowCityPick = true;
  } catch {
    // Never fall back to IP-based location (avoids wrong cities like Faisalabad for Shorkot).
    if (!silent) {
      buyerShowCityPick = true;
    }
  } finally {
    buyerLocLoading = false;
    buyerLocProgressMsg = "";
    syncNearbyBannerUI();
    applyAndRender();
  }
}

function disableBuyerLocation() {
  buyerLocation = null;
  buyerCityHint = "";
  buyerLocSource = "gps";
  buyerLocLoading = false;
  buyerLocProgressMsg = "";
  buyerShowCityPick = false;
  try {
    localStorage.removeItem(BUYER_LOC_STORAGE_KEY);
    localStorage.removeItem(BUYER_CITY_STORAGE_KEY);
  } catch { /* ignore */ }
  if (filterState.sort === "nearest") filterState.sort = "best";
  syncNearbyBannerUI();
  applyAndRender();
}

function buildShopMap() {
  const shopMap = new Map();
  for (const s of allShopsCache) {
    if (s && s.id) shopMap.set(s.id, s);
  }
  return shopMap;
}

function getFilteredProducts() {
  const shopMap = buildShopMap();
  const enrichedProds = allProductsCache.map(p => enrichProductWithDistance(p, buyerLocation, shopMap, undefined, buyerCityHint));
  return filterAndSortProducts(enrichedProds, allShopsCache, filterState);
}

function applyAndRender() {
  syncFilterControlsUI();
  syncActiveChips();

  const filteredProds = getFilteredProducts();
  const prodsGrid = $("#mktProductsGrid");
  const noteEl = $("#bzResultNote");
  const hasFilter = Boolean(filterState.search || computeActiveFilterCount(filterState) > 0);
  if (noteEl) {
    if (hasFilter && filteredProds.length) {
      noteEl.hidden = false;
      noteEl.textContent = `(${filteredProds.length} mile)`;
    } else {
      noteEl.hidden = true;
    }
  }
  if (prodsGrid) {
    if (!filteredProds.length) {
      prodsGrid.replaceChildren(
        h("div", { class: "bz-empty-card" },
          h("strong", { text: "Koi product nahi mila" }),
          h("p", { text: "Filter kam karein ya doosra lafz likh kar search karein." }),
          h("button", { type: "button", class: "btn btn-sm", onclick: resetAllFilters }, "Sab Product Dikhao")
        )
      );
    } else {
      const visible = showAllProds ? filteredProds : filteredProds.slice(0, productsRenderLimit);
      prodsGrid.replaceChildren(...visible.map(renderProductCard));
    }
  }

  // Filter Verified Dukaanen by city / open / rating / search
  const shopsGrid = $("#mktShopsGrid");
  if (shopsGrid) {
    const cityLow = (filterState.city || "").toLowerCase();
    const qLow = (filterState.search || "").toLowerCase();
    const matchingShops = allShopsCache.filter(s => {
      if (cityLow && !String(s.city || "").toLowerCase().includes(cityLow)) return false;
      if (filterState.onlyOpen && s.isOpen === false) return false;
      if (filterState.minRating > 0 && (Number(s.ratingAvg) || 0) < filterState.minRating) return false;
      if (qLow && !`${s.name} ${s.category} ${s.city} ${s.area}`.toLowerCase().includes(qLow)) return false;
      return true;
    });
    const enrichedShops = matchingShops.map(s => enrichShopWithDistance(s, buyerLocation, undefined, buyerCityHint));
    const orderedShops = (buyerLocation || buyerCityHint || filterState.sort === "nearest")
      ? sortShopsByNearest(enrichedShops, buyerLocation, undefined, buyerCityHint)
      : enrichedShops;
    const list = showAllShops ? orderedShops : orderedShops.slice(0, 12);
    if (!list.length) {
      shopsGrid.replaceChildren(
        h("div", { class: "bz-empty-card" },
          h("strong", { text: "Is filter me koi dukaan nahi mili" }),
          h("p", { text: "Apni free online dukaan kholne ke liye My Shop dabayein." }),
          h("a", { class: "btn btn-sm", href: "shop-manager.html" }, "My Shop Kholo")
        )
      );
    } else {
      shopsGrid.replaceChildren(...list.map(renderShopRow));
    }
  }

  // Update Filter Modal live count button
  const applyBtn = $("#bzFilterApplyBtn");
  if (applyBtn) {
    applyBtn.textContent = filteredProds.length ? `${filteredProds.length} Product Dekho` : "Result Dekho";
  }
}

function resetAllFilters() {
  filterState.search = "";
  filterState.category = "";
  filterState.sort = "best";
  filterState.minPrice = "";
  filterState.maxPrice = "";
  filterState.minRating = 0;
  filterState.onlyDiscount = false;
  filterState.onlyInStock = true;
  filterState.onlyOpen = false;
  filterState.onlyFreeDel = false;
  if ($("#mktSearchInput")) $("#mktSearchInput").value = "";
  applyAndRender();
}

async function loadMarketplace() {
  loadDeals();
  try {
    const [shopsRes, prodsRes] = await Promise.all([
      fetch("/api/public/shops").then(r => r.json()),
      fetch("/api/public/products").then(r => r.json())
    ]);
    allShopsCache = Array.isArray(shopsRes.shops) ? shopsRes.shops : [];
    allProductsCache = Array.isArray(prodsRes.products) ? prodsRes.products : [];

    // Keep ALL shops & products visible by default (no hidden city filter).
    // If buyer previously enabled location or city, automatically rank nearest shops first.
    if ((buyerLocation || buyerCityHint) && filterState.sort === "best" && !new URLSearchParams(location.search).get("sort")) {
      filterState.sort = "nearest";
    }
    syncNearbyBannerUI();
    applyAndRender();

    // Auto-detect granted exact browser GPS & listen for permission changes (no wrong IP guessing!)
    watchGeoPermissionChanges();
  } catch {
    showMsg("Bazaar load nahi ho saka. Dobara refresh karein.", "error");
  }
}

// ---------- Search Type-Ahead Suggestions ----------
function renderSuggestions() {
  const box = $("#bzSuggestBox");
  if (!box) return;
  const q = ($("#mktSearchInput")?.value || "").trim();
  if (!q) { box.hidden = true; return; }
  const sugs = buildSearchSuggestions(q, allProductsCache, 6);
  if (!sugs.length) { box.hidden = true; return; }
  box.hidden = false;
  box.replaceChildren(...sugs.map(s =>
    h("button", {
      type: "button",
      class: "bz-suggest-item",
      onclick: () => {
        $("#mktSearchInput").value = s.title;
        filterState.search = s.title;
        box.hidden = true;
        applyAndRender();
        $("#mktProductsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    h("span", { text: s.title }),
    h("strong", { text: fmtRs(s.price) }))
  ));
}

// ---------- Shop Detail & Reviews Modal ----------
function buildShopReviewsSection(shopId) {
  const wrap = h("section", { class: "wm-review-form-box" });
  const listWrap = h("div", { class: "wm-review-list", style: "margin-top:12px" }, h("p", { class: "hint", text: "Reviews load ho rahe hain..." }));
  const summaryLine = h("strong", { text: "Gahakon Ki Rating" });
  const statusEl = h("p", { class: "hint", style: "margin:6px 0 0" });

  let selectedStars = 5;
  const starButtons = [1, 2, 3, 4, 5].map(n =>
    h("button", {
      type: "button",
      class: `wm-star-btn${n <= selectedStars ? " is-on" : ""}`,
      "aria-label": `${n} star`,
      onclick: () => {
        selectedStars = n;
        starButtons.forEach((b, i) => b.classList.toggle("is-on", i < selectedStars));
      }
    }, "★")
  );
  const commentInput = h("textarea", {
    rows: "2", maxlength: "500", placeholder: "Choti si baat likhein (e.g. Cheeni time par mil gayi)...",
    style: "width:100%;padding:9px 11px;border-radius:10px;border:1px solid #CFDED4;font-size:.86rem;margin-bottom:8px"
  });
  const ruleNote = h("p", {
    class: "hint",
    style: "margin:0 0 8px;font-size:.78rem",
    text: "Sirf order deliver honay ke baad aap 1 se 5 star aur review de sakte hain."
  });
  const submitBtn = h("button", { type: "button", class: "btn btn-sm" }, "Rating Bhejo");

  const loadReviews = async () => {
    try {
      const res = await fetch(`/api/public/shops/${encodeURIComponent(shopId)}/reviews`);
      const data = await res.json();
      const total = Number(data.totalReviews) || 0;
      const avg = Number(data.avgRating) || 0;
      summaryLine.textContent = total ? `Asal Rating: ★ ${avg.toFixed(1)} / 5 (${total} reviews)` : "Grahakon Ki Rating (pehle rate karein)";
      const reviews = Array.isArray(data.reviews) ? data.reviews : [];
      if (!reviews.length) { listWrap.replaceChildren(h("p", { class: "hint", text: "Abhi koi review nahi." })); return; }
      listWrap.replaceChildren(...reviews.slice(0, 8).map(r =>
        h("article", { class: "wm-review-card" },
          h("div", { class: "wm-review-head" },
            h("strong", { text: `${r.reviewerName || "Buyer"}${r.reviewerCity ? " · " + r.reviewerCity : ""}` }),
            h("span", { class: "wm-review-stars", text: starText(r.stars) })
          ),
          r.comment ? h("p", { text: r.comment }) : null,
          r.adminReply ? h("p", { class: "hint", style: "margin:4px 0 0;color:#15803D;font-weight:600", text: `Admin Jawab: ${r.adminReply}` }) : null
        )
      ));
    } catch {
      listWrap.replaceChildren(h("p", { class: "hint", text: "Reviews abhi nahi mile." }));
    }
  };

  submitBtn.addEventListener("click", async () => {
    if (!currentUser) { statusEl.textContent = "Rating ke liye pehle login karein."; return; }
    submitBtn.disabled = true;
    statusEl.textContent = "Save ho raha hai...";
    try {
      const token = await currentUser.getIdToken();
      const res = await fetch(`/api/shops/${encodeURIComponent(shopId)}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ stars: selectedStars, comment: commentInput.value.trim() })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save nahi ho saka.");
      commentInput.value = "";
      statusEl.textContent = `Shukriya! ${selectedStars}-star rating save ho gayi.`;
      loadReviews();
    } catch (err) {
      statusEl.textContent = err.message || "Error aaya.";
    } finally {
      submitBtn.disabled = false;
    }
  });

  wrap.append(summaryLine, ruleNote, h("div", { style: "margin-top:6px" }, h("div", { class: "wm-star-picker" }, ...starButtons), commentInput, submitBtn, statusEl), listWrap);
  loadReviews();
  return wrap;
}

async function openShopModal(shopId) {
  const dlg = $("#shopDetailDialog");
  const body = $("#shopDlgBody");
  if (!dlg || !body) return;
  body.replaceChildren(h("p", { class: "bz-empty-mini" }, "Dukaan load ho rahi hai..."));
  $("#shopDlgTitle").textContent = "Loading...";
  $("#shopDlgMeta").textContent = "Verified Dukaan";
  dlg.showModal();
  try {
    const res = await fetch(`/api/public/shops/${encodeURIComponent(shopId)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Dukaan nahi khul saki.");
    const shop = data.shop;
    const products = Array.isArray(data.products) ? data.products : [];
    $("#shopDlgTitle").textContent = shop.name;
    $("#shopDlgMeta").textContent = [
      shop.city, shop.area,
      (Number(shop.ratingCount) || 0) > 0 ? `★ ${Number(shop.ratingAvg || 0).toFixed(1)} (${shop.ratingCount})` : null,
      shop.isOpen !== false ? "Dukaan Khuli hai" : "Dukaan Band hai"
    ].filter(Boolean).join(" • ");
    const waHref = waOrderHref(shop.whatsapp, `Assalam-o-Alaikum ${shop.name}, aap ki dukaan Wapas Mila Bazaar par dekhi.`);
    const logoNode = safeHref(shop.logoUrl)
      ? h("img", { src: shop.logoUrl, alt: `${shop.name} logo`, style: "width:56px;height:56px;border-radius:12px;object-fit:contain;padding:3px;border:1px solid #D1E2D7;background:#fff;flex:0 0 56px" })
      : null;
    body.replaceChildren(
      h("div", { class: "wm-shop-dlg-summary" },
        h("div", { style: "display:flex;align-items:center;gap:12px" },
          logoNode,
          h("div", {},
            shop.description ? h("p", { text: shop.description }) : null,
            h("p", { class: "wm-shop-sub", text: `Timing: ${shop.timing || "9:00 AM – 9:00 PM"}` })
          )
        ),
        waHref ? h("a", { class: "btn btn-whatsapp btn-sm", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "WhatsApp Par Rabta") : null
      ),
      h("h3", { class: "wm-shop-dlg-subtitle", text: "Is Dukaan Ke Product" }),
      products.length
        ? h("div", { class: "bz-prods-grid" }, ...products.map(renderProductCard))
        : h("p", { class: "bz-empty-mini" }, "Abhi koi product add nahi hua."),
      buildShopReviewsSection(shop.id)
    );
  } catch (err) {
    body.replaceChildren(h("p", { class: "alert alert-error" }, err.message || "Dukaan nahi khuli."));
  }
}

// ---------- Checkout Modal ----------
function showChkMsg(text, kind = "error") {
  const el = $("#chkMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "success" ? "alert-success" : kind === "info" ? "alert-info" : "alert-error"}`;
  el.textContent = text;
}

function updateCheckoutTotals() {
  if (!checkoutProduct) return;
  const qtyInput = $("#chkQty");
  const qty = Math.min(20, Math.max(1, Math.floor(Number(qtyInput?.value) || 1)));
  if (qtyInput && String(qty) !== qtyInput.value) qtyInput.value = String(qty);
  const unit = Math.max(0, Math.round(Number(checkoutProduct.price) || 0));
  const subtotal = unit * qty;
  const { fee, freeMin } = getShopDeliveryCfg(checkoutProduct);
  const delivery = computeDelivery(subtotal, checkoutProduct);
  const total = subtotal + delivery;
  if ($("#chkSubtotal")) $("#chkSubtotal").textContent = fmtPkr(subtotal);
  if ($("#chkDelivery")) $("#chkDelivery").textContent = delivery === 0 ? "FREE" : fmtPkr(delivery);
  if ($("#chkTotal")) $("#chkTotal").textContent = fmtPkr(total);
  const hint = $("#chkFreeShipHint");
  if (hint) {
    if (fee === 0) hint.textContent = "Is dukaan par delivery bilkul FREE hai!";
    else if (freeMin > 0 && subtotal >= freeMin) hint.textContent = "Aap ko FREE delivery mil gayi!";
    else if (freeMin > 0) hint.textContent = `${fmtPkr(freeMin - subtotal)} aur add karein aur FREE delivery payein.`;
    else hint.textContent = `Delivery charges: ${fmtPkr(fee)}.`;
  }
}

function getSellerAccountForMethod(prod, method) {
  if (!prod) return null;
  if (method === "ONLINE_EASYPAISA" && prod.shopEasypaisaNumber) return { provider: "Easypaisa", title: prod.shopEasypaisaTitle || prod.shopName, number: prod.shopEasypaisaNumber };
  if (method === "ONLINE_JAZZCASH" && prod.shopJazzcashNumber) return { provider: "JazzCash", title: prod.shopJazzcashTitle || prod.shopName, number: prod.shopJazzcashNumber };
  if (method === "ONLINE_BANK" && prod.shopBankAccountNumber) return { provider: prod.shopBankName || "Bank / SadaPay", title: prod.shopBankAccountTitle || prod.shopName, number: prod.shopBankAccountNumber };
  return null;
}

function syncPaymentMethodUI() {
  const selected = document.querySelector('input[name="chkPayment"]:checked')?.value || "COD";
  $$(".wm-pay-card").forEach(card => {
    const inp = card.querySelector("input");
    card.classList.toggle("is-active", Boolean(inp && inp.checked));
  });
  const onlineBox = $("#chkOnlineBox");
  const acctCard = $("#chkPayAccountCard");
  const instr = $("#chkOnlineInstr");
  if (onlineBox) onlineBox.hidden = selected === "COD";
  if (selected === "COD" || !checkoutProduct) { if (acctCard) acctCard.hidden = true; return; }
  const label = selected === "ONLINE_EASYPAISA" ? "Easypaisa" : selected === "ONLINE_JAZZCASH" ? "JazzCash" : "Bank / SadaPay";
  const acct = getSellerAccountForMethod(checkoutProduct, selected);
  if (acctCard) {
    if (acct) {
      acctCard.hidden = false;
      const copyBtn = h("button", {
        type: "button", class: "btn btn-outline btn-sm wm-copy-btn",
        onclick: async () => {
          try { await navigator.clipboard.writeText(acct.number); copyBtn.textContent = "Copied!"; setTimeout(() => { copyBtn.textContent = "Copy"; }, 1800); }
          catch { showChkMsg(`Number: ${acct.number}`, "info"); }
        }
      }, "Copy");
      acctCard.replaceChildren(
        h("div", { class: "wm-pay-acct-row" }, h("span", { text: "Tareeqa" }), h("strong", { text: acct.provider })),
        h("div", { class: "wm-pay-acct-row" }, h("span", { text: "Naam" }), h("strong", { text: acct.title })),
        h("div", { class: "wm-pay-acct-row is-num" }, h("span", { text: "Number" }), h("div", { class: "wm-pay-acct-copy" }, h("strong", { text: acct.number }), copyBtn))
      );
      if (instr) instr.textContent = `Total raqam ${acct.title} (${acct.provider}) par bhej kar neeche TID likh dein.`;
    } else {
      acctCard.hidden = true;
      if (instr) instr.textContent = `Is dukaan ne ${label} number alag nahi diya. WhatsApp par confirm kar ke TID likhein.`;
    }
  }
}

function syncCheckoutSelectedSummary() {
  const el = $("#chkSelectedSummary");
  if (!el) return;
  const txt = formatVariantSummary(checkoutSelectedOptions);
  if (txt) {
    el.textContent = txt;
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
  }
}

function renderCheckoutGalleryAndSpecs(prod) {
  const specsBox = $("#chkSpecsBox");
  const galWrap = $("#chkGalleryWrap");
  const galMainImg = $("#chkGalleryMainImg");
  const galCount = $("#chkGalleryCount");
  const galThumbs = $("#chkGalleryThumbs");
  const varWrap = $("#chkVariantWrap");
  const specList = $("#chkSpecList");

  checkoutSelectedOptions = {};
  checkoutActivePhotoIdx = 0;

  const gallery = getProductGalleryUrls(prod);
  const variantGroups = extractSelectableVariantGroups(prod.specs, prod.category, prod.title);
  const variantKeys = new Set(variantGroups.map(g => g.key));
  const specRows = extractSpecDisplayRows(prod.specs, prod.category, prod.title)
    .filter(r => !variantKeys.has(r.key));

  const showGallery = gallery.length > 1;
  const showVariants = variantGroups.length > 0;
  const showSpecs = specRows.length > 0;

  if (specsBox) specsBox.hidden = !(showGallery || showVariants || showSpecs);

  if (galWrap && galMainImg && galThumbs) {
    if (showGallery) {
      galWrap.hidden = false;
      const setActive = idx => {
        checkoutActivePhotoIdx = Math.max(0, Math.min(gallery.length - 1, idx));
        const activeSrc = gallery[checkoutActivePhotoIdx];
        galMainImg.src = activeSrc;
        galMainImg.alt = `${prod.title} photo ${checkoutActivePhotoIdx + 1}`;
        if (galCount) {
          galCount.textContent = `${checkoutActivePhotoIdx + 1} / ${gallery.length}`;
          galCount.hidden = false;
        }
        const sideThumb = $("#chkProdThumb");
        if (sideThumb && safeHref(activeSrc)) {
          sideThumb.replaceChildren(h("img", { src: activeSrc, alt: prod.title }));
        }
        galThumbs.querySelectorAll("button").forEach((b, i) => {
          b.classList.toggle("is-active", i === checkoutActivePhotoIdx);
        });
      };
      galThumbs.replaceChildren(...gallery.map((url, idx) =>
        h("button", {
          type: "button",
          class: `wm-chk-thumb-btn${idx === 0 ? " is-active" : ""}`,
          "aria-label": `Photo ${idx + 1} dekho`,
          onclick: () => setActive(idx)
        }, h("img", { src: url, alt: `${prod.title} ${idx + 1}` }))
      ));
      setActive(0);
    } else {
      galWrap.hidden = true;
      galThumbs.replaceChildren();
    }
  }

  if (varWrap) {
    if (showVariants) {
      varWrap.hidden = false;
      varWrap.replaceChildren(
        h("h3", { class: "wm-chk-subhead", text: "Apna Option Chuno" }),
        ...variantGroups.map(group => {
          checkoutSelectedOptions[group.key] = group.options[0];
          const groupRow = h("div", { class: "wm-var-chips" });
          group.options.forEach((opt, i) => {
            groupRow.appendChild(h("button", {
              type: "button",
              class: `wm-var-chip${i === 0 ? " is-active" : ""}`,
              onclick: () => {
                checkoutSelectedOptions[group.key] = opt;
                groupRow.querySelectorAll("button").forEach(b => b.classList.toggle("is-active", b.textContent === opt));
                syncCheckoutSelectedSummary();
              }
            }, opt));
          });
          return h("div", { class: "wm-var-group" },
            h("span", { class: "wm-var-label", text: group.label }),
            groupRow
          );
        })
      );
    } else {
      varWrap.hidden = true;
      varWrap.replaceChildren();
    }
  }

  if (specList) {
    if (showSpecs) {
      specList.hidden = false;
      specList.replaceChildren(
        ...specRows.map(row =>
          h("span", { class: "wm-spec-pill" },
            h("small", { text: `${row.label}:` }),
            h("strong", { text: ` ${row.value}` })
          )
        )
      );
    } else {
      specList.hidden = true;
      specList.replaceChildren();
    }
  }

  syncCheckoutSelectedSummary();
}

function openCheckout(prod) {
  checkoutProduct = prod;
  const dlg = $("#checkoutDialog");
  if (!dlg) return;
  showChkMsg("");
  $("#chkKicker").textContent = "Aasaan Order";
  $("#chkTitle").textContent = "Order Mukammal Karo";
  $("#chkForm").hidden = false;
  $("#chkSuccess").hidden = true;
  $("#chkAuthBanner").hidden = Boolean(currentUser);
  $("#chkPlaceOrderBtn").disabled = false;
  $("#chkPlaceOrderBtn").textContent = currentUser ? "Order Karo" : "Login Kar Ke Order Karo";

  const thumb = $("#chkProdThumb");
  if (thumb) {
    thumb.replaceChildren(safeHref(prod.imageUrl)
      ? h("img", { src: prod.imageUrl, alt: prod.title })
      : h("div", { class: "bz-ph-ico" }, String(prod.title || "P").slice(0, 1).toUpperCase()));
  }
  $("#chkProdTitle").textContent = prod.title;
  $("#chkShopMeta").textContent = `${prod.shopName} • ${prod.shopCity}`;
  $("#chkUnitPrice").textContent = `${fmtRs(prod.price)} each`;
  $("#chkQty").value = "1";
  if (currentUser && !$("#chkName").value.trim() && currentUser.displayName) $("#chkName").value = currentUser.displayName;
  renderCheckoutGalleryAndSpecs(prod);
  syncCheckoutLocationUI(checkoutDeliveryLocation ? "ready" : "idle");
  updateCheckoutTotals();
  syncPaymentMethodUI();
  dlg.showModal();
}

function syncCheckoutLocationUI(mode = "idle", message = "") {
  const picker = $("#chkLocPicker");
  const btn = $("#chkUseLocationBtn");
  const btnTxt = $("#chkUseLocationText");
  const mapLink = $("#chkLocationMapLink");
  const clearBtn = $("#chkClearLocationBtn");
  const status = $("#chkLocationStatus");
  if (!picker || !btn || !status) return;

  picker.classList.remove("is-ready", "is-loading", "is-error");
  if (mode === "loading") {
    picker.classList.add("is-loading");
    btn.disabled = true;
    if (btnTxt) btnTxt.textContent = "Location mil rahi hai...";
    if (mapLink) mapLink.hidden = true;
    if (clearBtn) clearBtn.hidden = true;
    status.textContent = message || "Mobile GPS ya laptop location li ja rahi hai...";
    return;
  }

  btn.disabled = false;
  const loc = normalizeDeliveryLocation(checkoutDeliveryLocation);
  if (mode === "ready" && loc) {
    picker.classList.add("is-ready");
    if (btnTxt) btnTxt.textContent = "Dobara Pin Lo";
    const pinHref = mapsPinUrl(loc);
    if (mapLink) {
      mapLink.href = pinHref;
      mapLink.hidden = false;
    }
    if (clearBtn) clearBtn.hidden = false;
    const accText = formatLocationAccuracy(loc);
    status.textContent = `Location pin lag gaya: ${formatLocationCoords(loc)}${accText ? ` · ${accText}` : ""}`;
    return;
  }

  if (btnTxt) btnTxt.textContent = "Use My Location";
  if (mapLink) mapLink.hidden = true;
  if (clearBtn) clearBtn.hidden = true;
  if (mode === "error") {
    picker.classList.add("is-error");
    status.textContent = message || "Abhi location nahi mil saki. Mukammal pata likh kar order kar dein.";
  } else {
    status.textContent = message || "Optional: exact map pin bhejein taake dukaan wala seedha aap ke ghar pohonch sake.";
  }
}

async function openMyOrders() {
  const dlg = $("#myOrdersDialog");
  const body = $("#myOrdersBody");
  if (!dlg || !body) return;
  dlg.showModal();
  if (!currentUser) {
    body.replaceChildren(
      h("div", { class: "bz-empty-card" },
        h("strong", { text: "Order dekhne ke liye login karein" }),
        h("p", { text: "Apne COD aur online orders ek jagah track karein." }),
        h("a", { class: "btn btn-sm", href: "login.html?next=shops.html" }, "Login")
      )
    );
    return;
  }
  body.replaceChildren(h("p", { class: "bz-empty-mini" }, "Order load ho rahe hain..."));
  try {
    const token = await currentUser.getIdToken();
    const res = await fetch("/api/my/orders", { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Order nahi mil sakay.");
    const orders = Array.isArray(data.orders) ? data.orders : [];
    const badge = $("#bzBellBadge");
    if (badge) {
      const pending = orders.filter(o => o.status === "PENDING" || o.status === "CONFIRMED").length;
      badge.hidden = pending === 0;
      badge.textContent = String(pending);
    }
    if (!orders.length) {
      body.replaceChildren(h("div", { class: "bz-empty-card" }, h("strong", { text: "Abhi koi order nahi" }), h("p", { text: "Kisi bhi product par Order Karo dabayein." })));
      return;
    }
    body.replaceChildren(h("div", { class: "wm-orders-list" }, ...orders.map(o => {
      const pinUrl = mapsPinUrl(o.deliveryLocation);
      const varLine = String(o.variantSummary || "").trim();
      const waHref = waOrderHref(o.shopWhatsapp, `Assalam-o-Alaikum ${o.shopName}, mera Order ${o.orderCode} (${o.productTitle}${varLine ? ` [${varLine}]` : ""} x${o.quantity}) ki update chahiye.`);
      return h("article", { class: "wm-order-card" },
        h("div", { class: "wm-order-head" }, h("strong", { text: `${o.orderCode} • ${o.productTitle} × ${o.quantity}` }), h("span", { class: "wm-shop-meta-quiet", text: o.status })),
        varLine ? h("p", { class: "wm-order-variant-line", text: `Options: ${varLine}` }) : null,
        h("p", { class: "wm-shop-sub", text: `${o.shopName} • ${payLabel(o.paymentMethod)} • ${fmtRs(o.totalAmount)}` }),
        h("div", { class: "wm-order-actions" },
          waHref ? h("a", { class: "btn btn-whatsapp btn-sm", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "Dukaan Se Rabta") : null,
          pinUrl ? h("a", { class: "btn btn-outline btn-sm", href: pinUrl, target: "_blank", rel: "noopener noreferrer" }, "Open on Map") : null
        )
      );
    })));
  } catch (err) {
    body.replaceChildren(h("p", { class: "alert alert-error" }, err.message || "Error aaya."));
  }
}

// ---------- Wire All Events ----------
$("#mktSearchInput")?.addEventListener("input", () => {
  filterState.search = $("#mktSearchInput").value.trim();
  renderSuggestions();
  applyAndRender();
});
$("#bzSearchClearBtn")?.addEventListener("click", () => {
  $("#mktSearchInput").value = "";
  filterState.search = "";
  $("#bzSuggestBox").hidden = true;
  applyAndRender();
  $("#mktSearchInput").focus();
});
$("#mktFilterForm")?.addEventListener("submit", e => {
  e.preventDefault();
  filterState.search = $("#mktSearchInput").value.trim();
  $("#bzSuggestBox").hidden = true;
  applyAndRender();
  $("#mktProductsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});
document.addEventListener("click", e => {
  if (!e.target.closest("#mktFilterForm")) {
    const sb = $("#bzSuggestBox");
    if (sb) sb.hidden = true;
  }
});

// Round Category Buttons
$$("[data-cat-key]").forEach(btn => {
  btn.addEventListener("click", () => {
    filterState.category = btn.dataset.catVal || "";
    applyAndRender();
    $("#mktProductsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});

// Nearby Location Banner Events
$("#bzNearbyEnableBtn")?.addEventListener("click", () => enableBuyerLocation({ switchSort: true }));
$("#bzNearbyRetryBtn")?.addEventListener("click", () => enableBuyerLocation({ switchSort: true }));
$("#bzNearbyOffBtn")?.addEventListener("click", () => disableBuyerLocation());

// When user flips Phone Location ON from top notification shade and returns to app, auto-upgrade silently!
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && (!buyerLocation || buyerLocSource !== "gps") && !buyerLocLoading) {
    try {
      if (navigator.permissions?.query) {
        navigator.permissions.query({ name: "geolocation" }).then(st => {
          if (st.state === "granted") trySilentBrowserGps();
        }).catch(() => {});
      }
    } catch { /* ignore */ }
  }
});

// Quick Sort Strip
$$("[data-sort]").forEach(btn => {
  btn.addEventListener("click", () => {
    const sortVal = btn.dataset.sort || "best";
    if (sortVal === "nearest") {
      filterState.city = "";
      if (!buyerLocation && !buyerCityHint) {
        enableBuyerLocation({ switchSort: true });
        return;
      }
    }
    filterState.sort = sortVal;
    applyAndRender();
  });
});

// City Header Select
$("#bzCitySelect")?.addEventListener("change", e => {
  filterState.city = e.target.value || "";
  loadDeals();
  applyAndRender();
});

$("#bzJumpDealsBtn")?.addEventListener("click", () => {
  filterState.onlyDiscount = true;
  applyAndRender();
  $("#mktDealsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("#bzJumpShopsBtn")?.addEventListener("click", () => {
  $("#mktShopsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("#bzSeeAllProdsBtn")?.addEventListener("click", () => {
  showAllProds = true;
  applyAndRender();
  $("#mktProductsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("#bzOpenFilterShopsBtn")?.addEventListener("click", () => {
  showAllShops = true;
  applyAndRender();
});

// Filter Sheet Dialog
$("#bzOpenFilterBtn")?.addEventListener("click", () => {
  syncFilterControlsUI();
  $("#bzFilterDialog")?.showModal();
});
$("#bzFilterClose")?.addEventListener("click", () => $("#bzFilterDialog")?.close());
$("#bzFilterDialog")?.addEventListener("click", e => {
  if (e.target === $("#bzFilterDialog")) $("#bzFilterDialog").close();
});
$$("[data-fd-sort]").forEach(btn => {
  btn.addEventListener("click", () => {
    const sortVal = btn.dataset.fdSort || "best";
    if (sortVal === "nearest") {
      filterState.city = "";
      if (!buyerLocation && !buyerCityHint) {
        $("#bzFilterDialog")?.close();
        enableBuyerLocation({ switchSort: true });
        return;
      }
    }
    filterState.sort = sortVal;
    applyAndRender();
  });
});
$$("#bzFdPricePresets [data-pmin]").forEach(btn => {
  btn.addEventListener("click", () => {
    filterState.minPrice = btn.dataset.pmin || "";
    filterState.maxPrice = btn.dataset.pmax || "";
    applyAndRender();
  });
});
$$("[data-min-rating]").forEach(btn => {
  btn.addEventListener("click", () => { filterState.minRating = Number(btn.dataset.minRating) || 0; applyAndRender(); });
});
$("#bzMinPrice")?.addEventListener("input", () => { filterState.minPrice = $("#bzMinPrice").value.trim(); applyAndRender(); });
$("#bzMaxPrice")?.addEventListener("input", () => { filterState.maxPrice = $("#bzMaxPrice").value.trim(); applyAndRender(); });
$("#mktCategorySelect")?.addEventListener("change", () => { filterState.category = $("#mktCategorySelect").value; applyAndRender(); });
$("#mktCityInput")?.addEventListener("input", () => { filterState.city = $("#mktCityInput").value.trim(); applyAndRender(); });
$("#bzOnlyDiscount")?.addEventListener("change", () => { filterState.onlyDiscount = $("#bzOnlyDiscount").checked; applyAndRender(); });
$("#bzOnlyInStock")?.addEventListener("change", () => { filterState.onlyInStock = $("#bzOnlyInStock").checked; applyAndRender(); });
$("#bzOnlyOpen")?.addEventListener("change", () => { filterState.onlyOpen = $("#bzOnlyOpen").checked; applyAndRender(); });
$("#bzOnlyFreeDel")?.addEventListener("change", () => { filterState.onlyFreeDel = $("#bzOnlyFreeDel").checked; applyAndRender(); });
$("#bzFilterResetBtn")?.addEventListener("click", resetAllFilters);
$("#bzFilterApplyBtn")?.addEventListener("click", () => {
  loadDeals();
  applyAndRender();
  $("#bzFilterDialog")?.close();
  $("#mktProductsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

// Checkout & Order Dialog Wiring
$("#shopDlgClose")?.addEventListener("click", () => $("#shopDetailDialog")?.close());
$("#shopDetailDialog")?.addEventListener("click", e => { if (e.target === $("#shopDetailDialog")) $("#shopDetailDialog").close(); });
$("#chkCloseBtn")?.addEventListener("click", () => $("#checkoutDialog")?.close());
$("#checkoutDialog")?.addEventListener("click", e => { if (e.target === $("#checkoutDialog")) $("#checkoutDialog").close(); });
$("#chkQtyMinus")?.addEventListener("click", () => { $("#chkQty").value = String(Math.max(1, (Number($("#chkQty").value) || 1) - 1)); updateCheckoutTotals(); });
$("#chkQtyPlus")?.addEventListener("click", () => { $("#chkQty").value = String(Math.min(20, (Number($("#chkQty").value) || 1) + 1)); updateCheckoutTotals(); });
$("#chkQty")?.addEventListener("input", updateCheckoutTotals);
$$('input[name="chkPayment"]').forEach(r => r.addEventListener("change", syncPaymentMethodUI));

$("#chkUseLocationBtn")?.addEventListener("click", async () => {
  syncCheckoutLocationUI("loading");
  try {
    checkoutDeliveryLocation = await requestBrowserLocation(navigator);
    syncCheckoutLocationUI("ready");
  } catch (err) {
    checkoutDeliveryLocation = null;
    syncCheckoutLocationUI("error", err?.message || "Abhi exact location nahi mil saki.");
  }
});

$("#chkClearLocationBtn")?.addEventListener("click", () => {
  checkoutDeliveryLocation = null;
  syncCheckoutLocationUI("idle");
});

$("#chkForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!checkoutProduct) return;
  if (!currentUser) {
    location.href = `login.html?next=${encodeURIComponent(`shops.html?shop=${checkoutProduct.shopId || ""}`)}`;
    return;
  }
  const btn = $("#chkPlaceOrderBtn");
  btn.disabled = true;
  btn.textContent = "Order lag raha hai...";
  showChkMsg("");
  try {
    const token = await currentUser.getIdToken();
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        productId: checkoutProduct.id,
        quantity: Math.floor(Number($("#chkQty").value) || 1),
        buyerName: $("#chkName").value.trim(),
        buyerPhone: $("#chkPhone").value.trim(),
        city: $("#chkCity").value.trim(),
        area: $("#chkArea").value.trim(),
        address: $("#chkAddress").value.trim(),
        landmark: $("#chkLandmark").value.trim(),
        orderNote: $("#chkNote").value.trim(),
        selectedOptions: { ...checkoutSelectedOptions },
        paymentMethod: document.querySelector('input[name="chkPayment"]:checked')?.value || "COD",
        paymentRef: $("#chkPayRef").value.trim(),
        deliveryLocation: normalizeDeliveryLocation(checkoutDeliveryLocation),
        referralCode: activeRefCode()
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Order nahi lag saka.");
    const ord = data.order;
    const ordPinUrl = mapsPinUrl(ord.deliveryLocation);
    const varLine = String(ord.variantSummary || formatVariantSummary(checkoutSelectedOptions) || "").trim();
    const waText = `Assalam-o-Alaikum ${ord.shopName}!\nNaya Order — Wapas Mila Bazaar\nOrder ID: ${ord.orderCode}\nCheez: ${ord.productTitle} x${ord.quantity}${varLine ? `\nOptions: ${varLine}` : ""}\nTotal: ${fmtRs(ord.totalAmount)} (${payLabel(ord.paymentMethod)})\nNaam: ${ord.buyerName}\nPhone: ${ord.buyerPhone}\nPata: ${ord.address}, ${ord.city}${ordPinUrl ? `\nLocation Pin: ${ordPinUrl}` : ""}`;
    const waHref = waOrderHref(ord.shopWhatsapp, waText);
    checkoutDeliveryLocation = null;
    syncCheckoutLocationUI("idle");
    $("#chkKicker").textContent = "Order Ho Gaya ✓";
    $("#chkTitle").textContent = `Order ${ord.orderCode}`;
    $("#chkForm").hidden = true;
    const box = $("#chkSuccess");
    box.hidden = false;
    box.replaceChildren(
      h("div", { class: "wm-chk-ok-icon", "aria-hidden": "true" }, "✓"),
      h("h3", { text: `Shukriya ${ord.buyerName}!` }),
      h("p", { class: "wm-shop-sub", text: `Aap ka order ${ord.shopName} ko bhej diya gaya hai.` }),
      h("div", { class: "wm-chk-receipt" },
        h("div", {}, h("span", { text: "Order ID" }), h("strong", { text: ord.orderCode })),
        h("div", {}, h("span", { text: "Cheez" }), h("strong", { text: `${ord.productTitle} × ${ord.quantity}` })),
        varLine ? h("div", {}, h("span", { text: "Options" }), h("strong", { text: varLine })) : null,
        h("div", {}, h("span", { text: "Payment" }), h("strong", { text: payLabel(ord.paymentMethod) })),
        ordPinUrl ? h("div", {}, h("span", { text: "Map Pin" }), h("a", { class: "wm-chk-pin-link", href: ordPinUrl, target: "_blank", rel: "noopener noreferrer" }, "Open on Map ↗")) : null,
        h("div", { class: "is-grand" }, h("span", { text: "Kul Raqam" }), h("strong", { text: fmtRs(ord.totalAmount) }))
      ),
      h("div", { class: "wm-chk-success-actions" },
        waHref ? h("a", { class: "btn btn-whatsapp btn-sm", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "WhatsApp Par Bhejo") : null,
        ordPinUrl ? h("a", { class: "btn btn-outline btn-sm", href: ordPinUrl, target: "_blank", rel: "noopener noreferrer" }, "Map Dekho") : null,
        h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => { $("#checkoutDialog").close(); openMyOrders(); } }, "Mere Order Dekho"),
        h("button", { type: "button", class: "btn btn-sm", onclick: () => $("#checkoutDialog").close() }, "Aur Khareedo")
      )
    );
  } catch (err) {
    showChkMsg(err.message || "Order nahi lag saka.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Order Karo";
  }
});

$("#openMyOrdersBtn")?.addEventListener("click", openMyOrders);
$("#bzOrdersBellBtn")?.addEventListener("click", openMyOrders);
$("#myOrdersClose")?.addEventListener("click", () => $("#myOrdersDialog")?.close());
$("#myOrdersDialog")?.addEventListener("click", e => { if (e.target === $("#myOrdersDialog")) $("#myOrdersDialog").close(); });

// Load Bazaar immediately (no login required to browse)
const qsInit = new URLSearchParams(location.search);
if (qsInit.get("search")) {
  filterState.search = qsInit.get("search").trim();
  if ($("#mktSearchInput")) $("#mktSearchInput").value = filterState.search;
}
if (qsInit.get("sort")) filterState.sort = qsInit.get("sort");
if (qsInit.get("category")) filterState.category = qsInit.get("category");
if (qsInit.get("focus") === "search") setTimeout(() => $("#mktSearchInput")?.focus(), 120);

loadMarketplace().then(() => {
  const openShopId = qsInit.get("shop");
  if (openShopId) openShopModal(openShopId);
});

onAuthStateChanged(auth, async user => {
  currentUser = user;
  const loginLink = $("#shopsLoginLink");
  if (loginLink) {
    loginLink.hidden = Boolean(user);
  }
  if (checkoutProduct && $("#checkoutDialog")?.open) {
    $("#chkAuthBanner").hidden = Boolean(user);
    $("#chkPlaceOrderBtn").textContent = user ? "Order Karo" : "Login Kar Ke Order Karo";
  }
  if (!user) return;
  try {
    if (qsInit.get("open") === "orders") {
      history.replaceState(null, "", "shops.html");
      openMyOrders();
    }
    const token = await user.getIdToken();
    const res = await fetch("/api/my/partner-status", { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) {
      const data = await res.json();
      if (data.reseller?.code) myResellerCode = data.reseller.code;
    }
  } catch { /* ignore */ }
});
