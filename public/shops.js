import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const $ = s => document.querySelector(s);
let activeView = "shops";
let myResellerCode = "";
let currentUser = null;
let checkoutProduct = null;
const FREE_DELIVERY_THRESHOLD = 3000;
const STANDARD_DELIVERY_FEE = 150;

function payLabel(method) {
  if (method === "ONLINE_EASYPAISA") return "Easypaisa (Online)";
  if (method === "ONLINE_JAZZCASH") return "JazzCash (Online)";
  if (method === "ONLINE_BANK") return "Bank / SadaPay (Online)";
  return "Cash on Delivery (COD)";
}

function fmtPkr(n) {
  return `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
}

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

function shopDeliveryLabel(obj = {}) {
  const { fee, freeMin } = getShopDeliveryCfg(obj);
  if (fee === 0) return "Free delivery";
  if (freeMin > 0) return `Delivery ${fmtPkr(fee)} · Free on ${fmtPkr(freeMin)}+`;
  return `Delivery ${fmtPkr(fee)}`;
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
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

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

function activeRefCode() {
  if (myResellerCode) return myResellerCode;
  try { return sessionStorage.getItem("wm_ref_code") || ""; } catch { return ""; }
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

function renderShopCard(shop) {
  const cover = safeHref(shop.coverUrl)
    ? h("img", { src: shop.coverUrl, alt: shop.name, loading: "lazy" })
    : h("div", { class: "wm-shop-ph-icon" }, shop.name.slice(0, 1).toUpperCase());

  const logoBadge = safeHref(shop.logoUrl)
    ? h("img", { class: "wm-shop-logo-badge", src: shop.logoUrl, alt: `${shop.name} logo`, loading: "lazy" })
    : null;

  const metaParts = [shop.category, shop.city];
  if (shop.area) metaParts.push(shop.area);

  const metaLine = [
    shop.verified ? "Verified" : "Pending",
    shop.planTier === "PRO" ? "Pro Store" : null,
    shop.isHandoverPoint ? "Safe Handover Point" : null
  ].filter(Boolean).join(" · ");

  const ratingPill = (Number(shop.ratingCount) || 0) > 0
    ? h("span", { class: "wm-shop-rating-pill", text: `★ ${Number(shop.ratingAvg || 0).toFixed(1)} (${shop.ratingCount})` })
    : null;

  return h("article", { class: `wm-shop-card${shop.featured ? " is-featured" : ""}` },
    h("div", { class: "wm-shop-cover" }, cover, logoBadge),
    h("div", { class: "wm-shop-body" },
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap" },
        h("p", { class: "wm-shop-meta-quiet", text: metaLine }),
        ratingPill
      ),
      h("h3", { text: shop.name }),
      h("p", { class: "wm-shop-sub", text: metaParts.join(" · ") }),
      shop.description ? h("p", { class: "wm-shop-desc", text: shop.description.slice(0, 110) }) : null,
      h("div", { class: "wm-shop-foot" },
        h("span", { class: "wm-shop-count", text: `${shop.productCount || 0} products · ${shopDeliveryLabel(shop)}` }),
        h("button", { class: "btn btn-sm", type: "button", onclick: () => openShopModal(shop.id) }, "View Store")
      )
    )
  );
}

function makeSvgIcon(paths, viewBox = "0 0 24 24", size = 18) {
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

function makeShareSvg() {
  return makeSvgIcon([
    { tag: "circle", cx: "18", cy: "5", r: "2.6", fill: "none", stroke: "currentColor", "stroke-width": "2" },
    { tag: "circle", cx: "6", cy: "12", r: "2.6", fill: "none", stroke: "currentColor", "stroke-width": "2" },
    { tag: "circle", cx: "18", cy: "19", r: "2.6", fill: "none", stroke: "currentColor", "stroke-width": "2" },
    { tag: "path", d: "m8.4 13.4 7.2 4.2M15.6 6.4 8.4 10.6", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }
  ], "0 0 24 24", 15);
}

function makeWhatsAppSvg() {
  return makeSvgIcon([
    {
      d: "M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2zm5.82 14.01c-.24.68-1.42 1.3-1.95 1.38-.5.07-1.13.11-1.82-.11-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.18-4.93-4.37-.14-.19-1.18-1.57-1.18-3 0-1.43.75-2.13 1.02-2.42.27-.29.59-.36.79-.36h.57c.18 0 .43-.07.67.51.24.59.84 2.04.91 2.19.07.14.12.31.02.5-.1.19-.14.31-.29.48-.14.17-.3.38-.43.51-.14.14-.29.3-.13.59.17.29.75 1.24 1.61 2 1.11.99 2.04 1.3 2.33 1.44.29.14.46.12.63-.07.17-.19.72-.84.91-1.13.19-.29.39-.24.65-.14.27.1 1.69.8 1.98.94.29.14.48.22.55.34.07.12.07.7-.17 1.38z",
      fill: "currentColor"
    }
  ], "0 0 24 24", 18);
}

function renderProductCard(prod, _compact = false) {
  const imgNode = safeHref(prod.imageUrl)
    ? h("img", { src: prod.imageUrl, alt: prod.title, loading: "lazy", decoding: "async" })
    : h("div", { class: "wm-shop-ph-icon" }, (prod.category || "P").slice(0, 1).toUpperCase());

  const ref = activeRefCode();
  const msgText = `Assalam-o-Alaikum ${prod.shopName}, I want to order "${prod.title}" (Rs. ${prod.price}) seen on Wapas Mila.${ref ? ` [Ref: ${ref}]` : ""}`;
  const orderLink = waOrderHref(prod.shopWhatsapp, msgText);

  const copyShare = async ev => {
    ev.stopPropagation();
    const shareUrl = `${location.origin}/shops.html?shop=${encodeURIComponent(prod.shopId)}&product=${encodeURIComponent(prod.id)}${ref ? `&ref=${encodeURIComponent(ref)}` : ""}`;
    const txt = `${prod.title} — ${fmtPkr(prod.price)}\n${prod.shopName} (${prod.shopCity})\nOrder via Wapas Mila: ${shareUrl}`;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(txt);
        ok = true;
      }
    } catch { /* fallback */ }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch { ok = false; }
    }
    if (ok) showMsg("Product share link copied! Paste it on WhatsApp or Facebook.", "success");
    else showMsg("Copy failed. Please copy the link from your browser address bar.", "error");
  };

  const discountPct = prod.originalPrice > prod.price
    ? Math.round(((prod.originalPrice - prod.price) / prod.originalPrice) * 100)
    : 0;
  const outOfStock = prod.stockStatus === "OUT_OF_STOCK";
  const shopLocation = [prod.shopName, prod.shopCity].filter(Boolean).join(" · ");

  return h("article", { class: `wm-product-card${outOfStock ? " is-out" : ""}` },
    h("div", { class: "wm-product-thumb" },
      imgNode,
      discountPct >= 3 ? h("span", { class: "wm-prod-off-badge", text: `-${discountPct}%` }) : null,
      outOfStock ? h("span", { class: "wm-prod-stock-badge", text: "Out of stock" }) : null,
      h("button", {
        class: "wm-prod-share-fab",
        type: "button",
        "aria-label": `Share ${prod.title}`,
        title: "Share product",
        onclick: copyShare
      }, makeShareSvg())
    ),
    h("div", { class: "wm-product-body" },
      h("h3", { class: "wm-prod-title", text: prod.title }),
      shopLocation ? h("p", { class: "wm-prod-shop", text: shopLocation }) : null,
      h("div", { class: "wm-product-price-row" },
        h("strong", { text: fmtPkr(prod.price) }),
        prod.originalPrice > prod.price ? h("span", { class: "wm-price-old", text: fmtPkr(prod.originalPrice) }) : null
      ),
      h("div", { class: "wm-prod-card-actions" },
        !outOfStock
          ? h("button", { class: "btn btn-sm wm-btn-buy", type: "button", onclick: () => openCheckout(prod) }, "Buy Now")
          : h("span", { class: "wm-prod-unavail", text: "Unavailable" }),
        orderLink
          ? h("a", {
            class: "wm-prod-wa-btn",
            href: orderLink,
            target: "_blank",
            rel: "noopener noreferrer",
            "aria-label": `Order ${prod.title} on WhatsApp`,
            title: "Order on WhatsApp"
          }, makeWhatsAppSvg())
          : null
      )
    )
  );
}

function buildShopReviewsSection(shopId) {
  const wrap = h("section", { class: "wm-review-form-box" });
  const listWrap = h("div", { class: "wm-review-list", style: "margin-top:12px" }, h("p", { class: "hint", text: "Loading customer reviews..." }));
  const summaryLine = h("strong", { text: "Customer Ratings & Reviews" });
  const statusEl = h("p", { class: "hint", style: "margin:6px 0 0" });

  let selectedStars = 5;
  const starButtons = [1, 2, 3, 4, 5].map(n =>
    h("button", {
      type: "button",
      class: `wm-star-btn${n <= selectedStars ? " is-on" : ""}`,
      "aria-label": `${n} star${n === 1 ? "" : "s"}`,
      onclick: () => {
        selectedStars = n;
        starButtons.forEach((b, i) => b.classList.toggle("is-on", i < selectedStars));
      }
    }, "★")
  );
  const commentInput = h("textarea", {
    rows: "2",
    maxlength: "500",
    placeholder: "Share your experience with this shop (optional)...",
    style: "width:100%;padding:9px 11px;border-radius:10px;border:1px solid #CFDED4;font-size:.86rem;margin-bottom:8px"
  });
  const submitBtn = h("button", { type: "button", class: "btn btn-sm" }, "Submit Rating");

  const loadReviews = async () => {
    try {
      const res = await fetch(`/api/public/shops/${encodeURIComponent(shopId)}/reviews`);
      const data = await res.json();
      const total = Number(data.totalReviews) || 0;
      const avg = Number(data.avgRating) || 0;
      summaryLine.textContent = total
        ? `Customer Ratings: ★ ${avg.toFixed(1)} / 5 (${total} review${total === 1 ? "" : "s"})`
        : "Customer Ratings & Reviews (Be the first to rate!)";
      const reviews = Array.isArray(data.reviews) ? data.reviews : [];
      if (!reviews.length) {
        listWrap.replaceChildren(h("p", { class: "hint", text: "No reviews yet." }));
        return;
      }
      listWrap.replaceChildren(...reviews.slice(0, 8).map(r =>
        h("article", { class: "wm-review-card" },
          h("div", { class: "wm-review-head" },
            h("strong", { text: r.reviewerName || "Buyer" }),
            h("span", { class: "wm-review-stars", text: starText(r.stars) })
          ),
          r.comment ? h("p", { text: r.comment }) : null
        )
      ));
    } catch {
      listWrap.replaceChildren(h("p", { class: "hint", text: "Reviews unavailable right now." }));
    }
  };

  submitBtn.addEventListener("click", async () => {
    if (!currentUser) {
      statusEl.textContent = "Please login first to rate this shop.";
      return;
    }
    submitBtn.disabled = true;
    statusEl.textContent = "Saving rating...";
    try {
      const token = await currentUser.getIdToken();
      const res = await fetch(`/api/shops/${encodeURIComponent(shopId)}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ stars: selectedStars, comment: commentInput.value.trim() })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not submit review.");
      commentInput.value = "";
      statusEl.textContent = `Thank you! Your ${selectedStars}-star rating was saved.`;
      loadReviews();
    } catch (err) {
      statusEl.textContent = err.message || "Could not save rating.";
    } finally {
      submitBtn.disabled = false;
    }
  });

  wrap.append(
    summaryLine,
    h("div", { style: "margin-top:8px" },
      h("div", { class: "wm-star-picker" }, ...starButtons),
      commentInput,
      submitBtn,
      statusEl
    ),
    listWrap
  );
  loadReviews();
  return wrap;
}

async function openShopModal(shopId) {
  const dlg = $("#shopDetailDialog");
  const body = $("#shopDlgBody");
  if (!dlg || !body) return;
  body.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Loading store details..."));
  $("#shopDlgTitle").textContent = "Loading...";
  $("#shopDlgMeta").textContent = "Verified Shop";
  dlg.showModal();
  try {
    const res = await fetch(`/api/public/shops/${encodeURIComponent(shopId)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not load store.");
    const shop = data.shop;
    const products = Array.isArray(data.products) ? data.products : [];
    $("#shopDlgTitle").textContent = shop.name;
    $("#shopDlgMeta").textContent = [
      shop.category,
      shop.city,
      shop.area,
      (Number(shop.ratingCount) || 0) > 0 ? `★ ${Number(shop.ratingAvg || 0).toFixed(1)} (${shop.ratingCount})` : null,
      shop.planTier === "PRO" ? "Pro Store" : null,
      shop.isHandoverPoint ? "Safe Handover Point" : null
    ].filter(Boolean).join(" · ");
    const waHref = waOrderHref(shop.whatsapp, `Assalam-o-Alaikum ${shop.name}, I found your store on Wapas Mila!`);
    const logoNode = safeHref(shop.logoUrl)
      ? h("img", { src: shop.logoUrl, alt: `${shop.name} logo`, style: "width:60px;height:60px;border-radius:12px;object-fit:contain;object-position:center;padding:3px;border:1px solid #D1E2D7;background:#fff;flex:0 0 60px" })
      : null;
    body.replaceChildren(
      h("div", { class: "wm-shop-dlg-summary" },
        h("div", { style: "display:flex;align-items:center;gap:12px" },
          logoNode,
          h("div", {},
            shop.description ? h("p", { text: shop.description }) : null,
            h("p", { class: "wm-shop-sub", text: `Timing: ${shop.timing || "9:00 AM – 9:00 PM"} · ${shopDeliveryLabel(shop)}` })
          )
        ),
        waHref ? h("a", { class: "btn btn-whatsapp btn-sm", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "Chat on WhatsApp") : null
      ),
      h("h3", { class: "wm-shop-dlg-subtitle", text: `Products (${products.length})` }),
      products.length
        ? h("div", { class: "wm-products-grid" }, ...products.map(p => renderProductCard(p, true)))
        : h("p", { class: "wm-mkt-empty" }, "This shop has not added products yet. Contact on WhatsApp to ask about available items."),
      buildShopReviewsSection(shop.id)
    );
  } catch (err) {
    body.replaceChildren(h("p", { class: "alert alert-error" }, err.message || "Could not open store."));
  }
}

function formatRemaining(ms) {
  const num = Math.max(0, Number(ms) || 0);
  const totalMins = Math.floor(num / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  if (days >= 1) return `${days}d ${hours}h left`;
  if (hours >= 1) return `${hours}h left`;
  return `${Math.max(1, totalMins)}m left`;
}

function renderDealCard(deal) {
  const imgNode = safeHref(deal.imageUrl)
    ? h("img", { src: deal.imageUrl, alt: deal.productTitle || deal.headline, loading: "lazy", referrerpolicy: "no-referrer" })
    : h("div", { class: "wm-shop-ph-icon" }, String(deal.category || "D").slice(0, 1).toUpperCase());

  const planLabel = deal.planId === "DEAL_7D" ? "Weekly Sale" : "Today’s Deal";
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

  const waHref = waOrderHref(
    deal.shopWhatsapp,
    `Assalam-o-Alaikum ${deal.shopName}, I saw your ${planLabel} on Wapas Mila: "${deal.productTitle}" at ${fmtPkr(deal.dealPrice)} (${deal.discountPct}% off).`
  );

  return h("article", { class: "wm-deal-card" },
    h("div", { class: "wm-deal-thumb" }, imgNode),
    h("div", { class: "wm-deal-body" },
      h("p", { class: "wm-deal-meta", text: [planLabel, formatRemaining(deal.remainingMs), deal.shopVerified ? "Verified Shop" : null].filter(Boolean).join(" · ") }),
      h("h3", { text: deal.productTitle }),
      deal.headline ? h("p", { class: "wm-deal-headline", text: deal.headline }) : null,
      h("p", { class: "wm-shop-sub", text: `${deal.shopName} · ${deal.shopCity}` }),
      h("div", { class: "wm-deal-price-row" },
        h("strong", { text: fmtPkr(deal.dealPrice) }),
        h("span", { class: "wm-price-old", text: fmtPkr(deal.originalPrice) }),
        h("span", { class: "wm-deal-off", text: `${deal.discountPct}% OFF` })
      ),
      h("div", { class: "wm-deal-actions" },
        h("button", { class: "btn btn-sm wm-btn-buy", type: "button", onclick: () => openCheckout(checkoutProd) }, "Grab Deal"),
        waHref ? h("a", { class: "btn btn-sm btn-whatsapp", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "WhatsApp") : null
      )
    )
  );
}

async function loadDeals() {
  const grid = $("#mktDealsGrid");
  if (!grid) return;
  const city = $("#mktCityInput")?.value.trim() || "";
  const qs = city ? `?city=${encodeURIComponent(city)}` : "";
  try {
    const res = await fetch(`/api/public/deals${qs}`);
    const data = await res.json();
    const deals = (Array.isArray(data.deals) ? data.deals : [])
      .filter(d => d && d.imageUrl && (Number(d.discountPct) || 0) >= 10)
      .slice(0, 6);
    if (!deals.length) {
      grid.style.display = "block";
      grid.replaceChildren(
        h("div", { class: "wm-deal-empty-banner" },
          h("div", { class: "wm-deal-empty-text" },
            h("strong", { text: "Yahan Apni Deal Lagao, Haftay Ke Sirf 500" }),
            h("span", { text: "1 Din Rs. 200 · 7 Din Rs. 500 — Admin approval ke baad live." })
          ),
          h("a", { class: "btn btn-sm", href: "shop-manager.html#smDealsSection" }, "Aaj Ki Deal Lagao")
        )
      );
      return;
    }
    grid.style.display = "";
    grid.replaceChildren(...deals.map(renderDealCard));
  } catch {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Could not load today’s deals right now." }));
  }
}

async function loadMarketplace() {
  const city = $("#mktCityInput")?.value.trim() || "";
  const category = $("#mktCategorySelect")?.value || "";
  const search = $("#mktSearchInput")?.value.trim() || "";
  const qs = new URLSearchParams();
  if (city) qs.set("city", city);
  if (category) qs.set("category", category);
  if (search) qs.set("search", search);
  loadDeals();

  try {
    const [shopsRes, prodsRes] = await Promise.all([
      fetch(`/api/public/shops?${qs.toString()}`).then(r => r.json()),
      fetch(`/api/public/products?${qs.toString()}`).then(r => r.json())
    ]);
    const shops = Array.isArray(shopsRes.shops) ? shopsRes.shops : [];
    const products = Array.isArray(prodsRes.products) ? prodsRes.products : [];

    const catSel = $("#mktCategorySelect");
    if (catSel && catSel.options.length <= 1 && Array.isArray(shopsRes.categories)) {
      shopsRes.categories.forEach(c => catSel.append(h("option", { value: c, text: c })));
    }
    if ($("#mktShopCount")) $("#mktShopCount").textContent = String(shops.length);
    if ($("#mktProdCount")) $("#mktProdCount").textContent = String(products.length);

    const shopsGrid = $("#mktShopsGrid");
    if (shopsGrid) {
      shopsGrid.replaceChildren(...(shops.length
        ? shops.map(renderShopCard)
        : [h("div", { class: "wm-mkt-empty-card" },
          h("h3", { text: "No shops listed here yet" }),
          h("p", { text: "Be the first shopkeeper from your city to open a free verified online store on Wapas Mila!" }),
          h("a", { class: "btn btn-sm", href: "shop-manager.html" }, "Open My Free Shop")
        )]));
    }
    const prodsGrid = $("#mktProductsGrid");
    if (prodsGrid) {
      prodsGrid.replaceChildren(...(products.length
        ? products.map(p => renderProductCard(p, false))
        : [h("div", { class: "wm-mkt-empty-card" },
          h("h3", { text: "No products found" }),
          h("p", { text: "Try clearing the filters or add products in My Shop Manager." })
        )]));
    }
  } catch {
    showMsg("Could not load shops right now. Please refresh.", "error");
  }
}

document.querySelectorAll(".wm-mkt-tab").forEach(btn => {
  btn.addEventListener("click", () => {
    activeView = btn.dataset.view || "shops";
    document.querySelectorAll(".wm-mkt-tab").forEach(b => {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    $("#mktShopsSection").hidden = activeView !== "shops";
    $("#mktProductsSection").hidden = activeView !== "products";
    const subBrand = $("#portalSubBrand");
    if (subBrand) subBrand.textContent = "Buy Anything";
  });
});

$("#jumpToProductsBtn")?.addEventListener("click", e => {
  e.preventDefault();
  document.querySelector('.wm-mkt-tab[data-view="products"]')?.click();
  $("#mktProductsSection")?.scrollIntoView({ behavior: "smooth" });
});

$("#mktFilterForm")?.addEventListener("submit", e => {
  e.preventDefault();
  loadMarketplace();
});
$("#shopDlgClose")?.addEventListener("click", () => $("#shopDetailDialog")?.close());
$("#shopDetailDialog")?.addEventListener("click", e => {
  if (e.target === $("#shopDetailDialog")) $("#shopDetailDialog").close();
});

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
    if (fee === 0) {
      hint.textContent = "This shop offers FREE delivery on all orders!";
    } else if (freeMin > 0 && subtotal >= freeMin) {
      hint.textContent = `You unlocked FREE delivery from ${checkoutProduct.shopName}!`;
    } else if (freeMin > 0) {
      hint.textContent = `Add ${fmtPkr(freeMin - subtotal)} more for FREE delivery from this shop.`;
    } else {
      hint.textContent = `Seller delivery charge: ${fmtPkr(fee)}.`;
    }
  }
}

function getSellerAccountForMethod(prod, method) {
  if (!prod) return null;
  if (method === "ONLINE_EASYPAISA" && prod.shopEasypaisaNumber) {
    return { provider: "Easypaisa", title: prod.shopEasypaisaTitle || prod.shopName, number: prod.shopEasypaisaNumber };
  }
  if (method === "ONLINE_JAZZCASH" && prod.shopJazzcashNumber) {
    return { provider: "JazzCash", title: prod.shopJazzcashTitle || prod.shopName, number: prod.shopJazzcashNumber };
  }
  if (method === "ONLINE_BANK" && prod.shopBankAccountNumber) {
    return { provider: prod.shopBankName || "Bank / SadaPay", title: prod.shopBankAccountTitle || prod.shopName, number: prod.shopBankAccountNumber };
  }
  return null;
}

function syncPaymentMethodUI() {
  const selected = document.querySelector('input[name="chkPayment"]:checked')?.value || "COD";
  document.querySelectorAll(".wm-pay-card").forEach(card => {
    const inp = card.querySelector("input");
    card.classList.toggle("is-active", Boolean(inp && inp.checked));
  });
  const onlineBox = $("#chkOnlineBox");
  const acctCard = $("#chkPayAccountCard");
  const instr = $("#chkOnlineInstr");
  if (onlineBox) onlineBox.hidden = selected === "COD";
  if (selected === "COD" || !checkoutProduct) {
    if (acctCard) acctCard.hidden = true;
    return;
  }
  const label = selected === "ONLINE_EASYPAISA" ? "Easypaisa" : selected === "ONLINE_JAZZCASH" ? "JazzCash" : "Bank / SadaPay";
  const acct = getSellerAccountForMethod(checkoutProduct, selected);
  if (acctCard) {
    if (acct) {
      acctCard.hidden = false;
      const copyBtn = h("button", {
        type: "button",
        class: "btn btn-outline btn-sm wm-copy-btn",
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(acct.number);
            copyBtn.textContent = "Copied!";
            setTimeout(() => { copyBtn.textContent = "Copy"; }, 1800);
          } catch {
            showChkMsg(`Account number: ${acct.number}`, "info");
          }
        }
      }, "Copy");
      acctCard.replaceChildren(
        h("div", { class: "wm-pay-acct-row" }, h("span", { text: "Method" }), h("strong", { text: acct.provider })),
        h("div", { class: "wm-pay-acct-row" }, h("span", { text: "Account Name" }), h("strong", { text: acct.title })),
        h("div", { class: "wm-pay-acct-row is-num" },
          h("span", { text: "Account # / IBAN" }),
          h("div", { class: "wm-pay-acct-copy" }, h("strong", { text: acct.number }), copyBtn)
        )
      );
      if (instr) instr.textContent = `Send the total payable amount to ${acct.title} above via ${acct.provider}, then enter your Transaction ID (TID) below for faster confirmation.`;
    } else {
      acctCard.hidden = true;
      const num = checkoutProduct.shopWhatsapp || "seller WhatsApp number";
      if (instr) instr.textContent = `This shop hasn't listed a separate ${label} account yet. Please confirm their ${label} details on WhatsApp (${num}) before sending payment, then paste your TID below.`;
    }
  }
}

function openCheckout(prod) {
  checkoutProduct = prod;
  const dlg = $("#checkoutDialog");
  if (!dlg) return;
  showChkMsg("");
  $("#chkKicker").textContent = "Secure Checkout";
  $("#chkTitle").textContent = "Complete Your Order";
  $("#chkForm").hidden = false;
  $("#chkSuccess").hidden = true;
  $("#chkAuthBanner").hidden = Boolean(currentUser);
  $("#chkPlaceOrderBtn").disabled = false;
  $("#chkPlaceOrderBtn").textContent = currentUser ? "Place Order" : "Login to Place Order";

  const thumb = $("#chkProdThumb");
  if (thumb) {
    thumb.replaceChildren(safeHref(prod.imageUrl)
      ? h("img", { src: prod.imageUrl, alt: prod.title })
      : h("div", { class: "wm-shop-ph-icon" }, (prod.category || "P").slice(0, 1).toUpperCase()));
  }
  $("#chkProdTitle").textContent = prod.title;
  $("#chkShopMeta").textContent = `${prod.shopName} · ${prod.shopCity}`;
  $("#chkUnitPrice").textContent = `${fmtPkr(prod.price)} each`;
  $("#chkQty").value = "1";
  if (currentUser && !$("#chkName").value.trim() && currentUser.displayName) {
    $("#chkName").value = currentUser.displayName;
  }
  updateCheckoutTotals();
  syncPaymentMethodUI();
  dlg.showModal();
}

$("#chkCloseBtn")?.addEventListener("click", () => $("#checkoutDialog")?.close());
$("#checkoutDialog")?.addEventListener("click", e => {
  if (e.target === $("#checkoutDialog")) $("#checkoutDialog").close();
});
$("#chkQtyMinus")?.addEventListener("click", () => {
  const el = $("#chkQty");
  el.value = String(Math.max(1, (Number(el.value) || 1) - 1));
  updateCheckoutTotals();
});
$("#chkQtyPlus")?.addEventListener("click", () => {
  const el = $("#chkQty");
  el.value = String(Math.min(20, (Number(el.value) || 1) + 1));
  updateCheckoutTotals();
});
$("#chkQty")?.addEventListener("input", updateCheckoutTotals);
document.querySelectorAll('input[name="chkPayment"]').forEach(r => r.addEventListener("change", syncPaymentMethodUI));

$("#chkForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!checkoutProduct) return;
  if (!currentUser) {
    const nextUrl = `shops.html?shop=${encodeURIComponent(checkoutProduct.shopId || "")}&product=${encodeURIComponent(checkoutProduct.id || "")}`;
    location.href = `login.html?next=${encodeURIComponent(nextUrl)}`;
    return;
  }
  const btn = $("#chkPlaceOrderBtn");
  btn.disabled = true;
  btn.textContent = "Placing Order...";
  showChkMsg("");
  try {
    const token = await currentUser.getIdToken();
    const payload = {
      productId: checkoutProduct.id,
      quantity: Math.floor(Number($("#chkQty").value) || 1),
      buyerName: $("#chkName").value.trim(),
      buyerPhone: $("#chkPhone").value.trim(),
      city: $("#chkCity").value.trim(),
      area: $("#chkArea").value.trim(),
      address: $("#chkAddress").value.trim(),
      landmark: $("#chkLandmark").value.trim(),
      orderNote: $("#chkNote").value.trim(),
      paymentMethod: document.querySelector('input[name="chkPayment"]:checked')?.value || "COD",
      paymentRef: $("#chkPayRef").value.trim(),
      referralCode: activeRefCode()
    };
    const res = await fetch("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not place order.");
    const ord = data.order;
    const waText = `Assalam-o-Alaikum ${ord.shopName}!\nNew Order on Wapas Mila\nOrder ID: ${ord.orderCode}\nItem: ${ord.productTitle} x${ord.quantity}\nTotal: ${fmtPkr(ord.totalAmount)} (${payLabel(ord.paymentMethod)})\n${ord.paymentRef ? `TID/Ref: ${ord.paymentRef}\n` : ""}Name: ${ord.buyerName}\nPhone: ${ord.buyerPhone}\nAddress: ${ord.address}${ord.area ? `, ${ord.area}` : ""}, ${ord.city}${ord.landmark ? ` (Near: ${ord.landmark})` : ""}${ord.orderNote ? `\nNote: ${ord.orderNote}` : ""}`;
    const waHref = waOrderHref(ord.shopWhatsapp, waText);

    $("#chkKicker").textContent = "Order Placed Successfully";
    $("#chkTitle").textContent = `Order ${ord.orderCode}`;
    $("#chkForm").hidden = true;
    const box = $("#chkSuccess");
    box.hidden = false;
    box.replaceChildren(
      h("div", { class: "wm-chk-ok-icon", "aria-hidden": "true" }, "✓"),
      h("h3", { text: `Shukriya, ${ord.buyerName}!` }),
      h("p", { class: "wm-shop-sub", text: `Your order has been sent to ${ord.shopName}. Keep your Order ID for delivery updates.` }),
      h("div", { class: "wm-chk-receipt" },
        h("div", {}, h("span", { text: "Order ID" }), h("strong", { text: ord.orderCode })),
        h("div", {}, h("span", { text: "Item" }), h("strong", { text: `${ord.productTitle} × ${ord.quantity}` })),
        h("div", {}, h("span", { text: "Payment" }), h("strong", { text: `${payLabel(ord.paymentMethod)}${ord.paymentRef ? ` (${ord.paymentRef})` : ""}` })),
        h("div", {}, h("span", { text: "Delivery To" }), h("strong", { text: `${ord.address}, ${ord.city}` })),
        h("div", { class: "is-grand" }, h("span", { text: "Total Payable" }), h("strong", { text: fmtPkr(ord.totalAmount) }))
      ),
      h("div", { class: "wm-chk-success-actions" },
        waHref ? h("a", { class: "btn btn-whatsapp btn-sm", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "Send Order on WhatsApp") : null,
        h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => navigator.clipboard?.writeText(ord.orderCode).then(() => showChkMsg(`Order ID ${ord.orderCode} copied!`, "success")) }, "Copy Order ID"),
        h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => { $("#checkoutDialog").close(); openMyOrders(); } }, "View My Orders"),
        h("button", { type: "button", class: "btn btn-sm", onclick: () => $("#checkoutDialog").close() }, "Continue Shopping")
      )
    );
  } catch (err) {
    showChkMsg(err.message || "Could not place order.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Place Order";
  }
});

async function openMyOrders() {
  const dlg = $("#myOrdersDialog");
  const body = $("#myOrdersBody");
  if (!dlg || !body) return;
  dlg.showModal();
  if (!currentUser) {
    body.replaceChildren(
      h("div", { class: "wm-mkt-empty-card" },
        h("h3", { text: "Login to see your orders" }),
        h("p", { text: "Track your Cash on Delivery and online payment orders in one place." }),
        h("a", { class: "btn btn-sm", href: "login.html?next=shops.html" }, "Login")
      )
    );
    return;
  }
  body.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Loading your orders..."));
  try {
    const token = await currentUser.getIdToken();
    const res = await fetch("/api/my/orders", { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not load orders.");
    const orders = Array.isArray(data.orders) ? data.orders : [];
    if (!orders.length) {
      body.replaceChildren(
        h("div", { class: "wm-mkt-empty-card" },
          h("h3", { text: "No orders yet" }),
          h("p", { text: "Browse products and click Buy Now to place your first COD or online order." }),
          h("button", { class: "btn btn-sm", type: "button", onclick: () => { dlg.close(); document.querySelector('.wm-mkt-tab[data-view="products"]')?.click(); } }, "Browse Products")
        )
      );
      return;
    }
    body.replaceChildren(
      h("div", { class: "wm-orders-list" }, ...orders.map(o => {
        const waHref = waOrderHref(o.shopWhatsapp, `Assalam-o-Alaikum ${o.shopName}, checking on my Wapas Mila Order ${o.orderCode} (${o.productTitle} x${o.quantity}).`);
        return h("article", { class: "wm-order-card" },
          h("div", { class: "wm-order-head" },
            h("strong", { text: `${o.orderCode} · ${o.productTitle} × ${o.quantity}` }),
            h("span", { class: "wm-shop-meta-quiet", text: o.status })
          ),
          h("p", { class: "wm-shop-sub", text: `${o.shopName} · ${payLabel(o.paymentMethod)}${o.paymentRef ? ` · TID: ${o.paymentRef}` : ""} · ${fmtPkr(o.totalAmount)}` }),
          h("p", { class: "wm-shop-desc", text: `Delivery: ${o.buyerName} (${o.buyerPhone}) — ${o.address}${o.area ? `, ${o.area}` : ""}, ${o.city}` }),
          h("div", { class: "wm-product-actions" },
            waHref ? h("a", { class: "btn btn-whatsapp btn-sm", href: waHref, target: "_blank", rel: "noopener noreferrer" }, "Chat with Shop") : null
          )
        );
      }))
    );
  } catch (err) {
    body.replaceChildren(h("p", { class: "alert alert-error" }, err.message || "Could not load orders."));
  }
}

$("#openMyOrdersBtn")?.addEventListener("click", openMyOrders);
$("#myOrdersClose")?.addEventListener("click", () => $("#myOrdersDialog")?.close());
$("#myOrdersDialog")?.addEventListener("click", e => {
  if (e.target === $("#myOrdersDialog")) $("#myOrdersDialog").close();
});

let marketplaceLoaded = false;

function initMarketplaceOnce() {
  if (marketplaceLoaded) return;
  marketplaceLoaded = true;
  loadMarketplace().then(() => {
    const qs = new URLSearchParams(location.search);
    const view = qs.get("view");
    if (view === "products") {
      document.querySelector('.wm-mkt-tab[data-view="products"]')?.click();
    }
    if (qs.get("focus") === "search") {
      setTimeout(() => $("#mktSearchInput")?.focus(), 100);
    }
    const openShopId = qs.get("shop");
    if (openShopId) openShopModal(openShopId);
  });
}

// Load public shops, products, prices, and deals immediately for everyone (no login required to browse).
initMarketplaceOnce();

onAuthStateChanged(auth, async user => {
  currentUser = user;
  const loginLink = $("#shopsLoginLink");
  const authGate = $("#shopsAuthGate");
  const authContent = $("#mktAuthContent");
  const myOrdersBtn = $("#openMyOrdersBtn");
  const jumpBtn = $("#jumpToProductsBtn");

  if (authGate) authGate.hidden = true;
  if (authContent) authContent.hidden = false;
  if (myOrdersBtn) myOrdersBtn.hidden = !user;
  if (jumpBtn) {
    jumpBtn.href = "#mktProductsSection";
    jumpBtn.textContent = "Browse All Products";
  }

  if (loginLink) {
    if (user) {
      loginLink.textContent = "My Shop";
      loginLink.href = "shop-manager.html";
    } else {
      loginLink.textContent = "Login";
      loginLink.href = "login.html?next=shops.html";
    }
  }
  if (checkoutProduct && $("#checkoutDialog")?.open) {
    $("#chkAuthBanner").hidden = Boolean(user);
    $("#chkPlaceOrderBtn").disabled = false;
    $("#chkPlaceOrderBtn").textContent = user ? "Place Order" : "Login to Place Order";
  }
  if (!user) return;
  try {
    if (new URLSearchParams(location.search).get("open") === "orders") {
      history.replaceState(null, "", "shops.html");
      openMyOrders();
    }
  } catch { /* ignore */ }

  try {
    const token = await user.getIdToken();
    const res = await fetch("/api/my/partner-status", { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) {
      const data = await res.json();
      if (data.reseller?.code) myResellerCode = data.reseller.code;
    }
  } catch { /* ignore */ }
});

