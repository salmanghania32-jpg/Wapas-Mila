import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const $ = s => document.querySelector(s);
let currentUser = null;
let shopsCache = [];
let selectedShopId = "";
let productsCache = [];
let ordersCache = [];
let dealsCache = [];
let dealProofDataUrl = "";
let sadaPayCopyNumber = "03017088369";
let shopCoverDataUrl = "";
let shopRemoveCover = false;
let prodImgDataUrl = "";
let prodRemoveImg = false;

const ORDER_STATUSES = ["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "CANCELLED"];

function fmtPkr(n) {
  return `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
}

function payLabel(method) {
  if (method === "ONLINE_EASYPAISA") return "Easypaisa";
  if (method === "ONLINE_JAZZCASH") return "JazzCash";
  if (method === "ONLINE_BANK") return "Bank / SadaPay";
  return "Cash on Delivery";
}

function waBuyerHref(phone, text) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) digits = `92${digits.slice(1)}`;
  else if (!digits.startsWith("92") && digits.length === 10) digits = `92${digits}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text || "")}`;
}

function telHref(phone) {
  const digits = String(phone || "").replace(/[^\d+]/g, "");
  return digits ? `tel:${digits}` : "";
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

function showMsg(text, kind = "success") {
  const el = $("#smMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "info" ? "alert-info" : "alert-success"}`;
  el.textContent = text;
}

function confirmModal(title, text, okText = "Delete") {
  return new Promise(resolve => {
    const dlg = $("#smConfirmDialog");
    if (!dlg) { resolve(false); return; }
    $("#smConfirmTitle").textContent = title;
    $("#smConfirmText").textContent = text;
    $("#smConfirmOk").textContent = okText;
    const cleanup = res => {
      dlg.close();
      $("#smConfirmOk").onclick = null;
      $("#smConfirmCancel").onclick = null;
      resolve(res);
    };
    $("#smConfirmOk").onclick = () => cleanup(true);
    $("#smConfirmCancel").onclick = () => cleanup(false);
    dlg.showModal();
  });
}

async function apiAuth(path, method = "GET", body) {
  if (!currentUser) throw new Error("Please log in first.");
  const token = await currentUser.getIdToken();
  const res = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function compressImage(file, maxSide = 1200, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      reject(new Error("Only JPG, PNG, or WebP images are allowed."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

function safeSrc(url) {
  const s = String(url || "").trim();
  return (/^https?:\/\//i.test(s) || s.startsWith("/")) ? s : "";
}

function fillShopForm(shop) {
  const isNew = !shop;
  shopCoverDataUrl = "";
  shopRemoveCover = false;
  if ($("#smShopCoverInput")) $("#smShopCoverInput").value = "";
  $("#smShopFormTitle").textContent = isNew ? "Create Your Free Online Shop" : `Edit Shop: ${shop.name}`;
  $("#smShopStatusLine").textContent = isNew
    ? "Fill details below. New shops go live on Shops Portal once approved by Admin."
    : `Status: ${shop.status || "PENDING_ADMIN"} · Plan: ${shop.planTier || "FREE"} · ${shop.productCount || 0} products${shop.adminNote ? ` · Note: ${shop.adminNote}` : ""}`;
  $("#smShopSaveBtn").textContent = isNew ? "Create Shop" : "Save Shop Changes";
  $("#smDeleteShopBtn").hidden = isNew;
  $("#smViewLiveBtn").hidden = isNew;
  $("#smShopCopyLinkBtn").hidden = isNew;
  if (!isNew) $("#smViewLiveBtn").href = `shops.html?shop=${encodeURIComponent(shop.id)}`;
  $("#smShopRefWrap").hidden = !isNew;
  let pendingShopName = "";
  if (isNew) {
    try { pendingShopName = localStorage.getItem("wm_pending_shop_name") || ""; } catch { /* ignore */ }
  }
  $("#smShopName").value = shop?.name || pendingShopName || "";
  $("#smShopCategory").value = shop?.category || "Mobile & Electronics";
  $("#smShopCity").value = shop?.city || "";
  $("#smShopArea").value = shop?.area || "";
  $("#smShopWhatsapp").value = shop?.whatsapp || "";
  $("#smShopTiming").value = shop?.timing || "9:00 AM – 9:00 PM";
  $("#smShopDesc").value = shop?.description || "";
  $("#smShopHandover").checked = Boolean(shop?.isHandoverPoint);
  $("#smShopReferral").value = "";
  $("#smShopDeliveryFee").value = shop?.deliveryFee !== undefined && shop?.deliveryFee !== null ? String(shop.deliveryFee) : "150";
  $("#smShopFreeDeliveryMin").value = shop?.freeDeliveryMin !== undefined && shop?.freeDeliveryMin !== null ? String(shop.freeDeliveryMin) : "3000";
  $("#smShopEasypaisaNum").value = shop?.easypaisaNumber || "";
  $("#smShopEasypaisaTitle").value = shop?.easypaisaTitle || "";
  $("#smShopJazzcashNum").value = shop?.jazzcashNumber || "";
  $("#smShopJazzcashTitle").value = shop?.jazzcashTitle || "";
  $("#smShopBankName").value = shop?.bankName || "";
  $("#smShopBankTitle").value = shop?.bankAccountTitle || "";
  $("#smShopBankNumber").value = shop?.bankAccountNumber || "";

  const prev = $("#smShopCoverPreview");
  const rem = $("#smShopCoverRemoveBtn");
  const src = safeSrc(shop?.coverUrl);
  if (src) {
    prev.src = src; prev.hidden = false; rem.hidden = false;
    $("#smShopCoverStatus").textContent = "Current cover saved. Upload new to replace.";
  } else {
    prev.hidden = true; prev.removeAttribute("src"); rem.hidden = true;
    $("#smShopCoverStatus").textContent = "Optional JPG, PNG or WebP (auto-compressed).";
  }

  $("#smProductsCard").hidden = isNew;
  if ($("#smOrdersSection")) $("#smOrdersSection").hidden = isNew;
  if ($("#smDealsSection")) $("#smDealsSection").hidden = isNew;
  if (!isNew) {
    $("#smProdSectionTitle").textContent = `Products — ${shop.name}`;
    if ($("#smOrdersSectionTitle")) $("#smOrdersSectionTitle").textContent = `Customer Orders — ${shop.name}`;
    renderMyDeals();
  }
}

function resetProdForm() {
  prodImgDataUrl = "";
  prodRemoveImg = false;
  $("#smProdEditId").value = "";
  $("#smProdFormHeading").textContent = "Add New Product";
  $("#smProdSaveBtn").textContent = "Save Product";
  $("#smProdTitle").value = "";
  const active = shopsCache.find(s => s.id === selectedShopId);
  $("#smProdCategory").value = active?.category || "Mobile & Electronics";
  $("#smProdPrice").value = "";
  $("#smProdOrigPrice").value = "";
  $("#smProdStock").value = "IN_STOCK";
  $("#smProdBonus").value = "";
  $("#smProdDesc").value = "";
  if ($("#smProdImgInput")) $("#smProdImgInput").value = "";
  $("#smProdImgPreview").hidden = true;
  $("#smProdImgPreview").removeAttribute("src");
  $("#smProdImgRemoveBtn").hidden = true;
  $("#smProdImgStatus").textContent = "Optional JPG, PNG or WebP (auto-compressed).";
}

function openProdEdit(prod) {
  prodImgDataUrl = "";
  prodRemoveImg = false;
  $("#smProdForm").hidden = false;
  $("#smProdEditId").value = prod.id;
  $("#smProdFormHeading").textContent = `Edit Product: ${prod.title}`;
  $("#smProdSaveBtn").textContent = "Update Product";
  $("#smProdTitle").value = prod.title || "";
  $("#smProdCategory").value = prod.category || "Other";
  $("#smProdPrice").value = prod.price || "";
  $("#smProdOrigPrice").value = prod.originalPrice > 0 ? prod.originalPrice : "";
  $("#smProdStock").value = prod.stockStatus === "OUT_OF_STOCK" ? "OUT_OF_STOCK" : "IN_STOCK";
  $("#smProdBonus").value = prod.resellerBonus > 0 ? prod.resellerBonus : "";
  $("#smProdDesc").value = prod.description || "";
  if ($("#smProdImgInput")) $("#smProdImgInput").value = "";
  const prev = $("#smProdImgPreview");
  const rem = $("#smProdImgRemoveBtn");
  const src = safeSrc(prod.imageUrl);
  if (src) {
    prev.src = src; prev.hidden = false; rem.hidden = false;
    $("#smProdImgStatus").textContent = "Current photo saved. Upload new to replace.";
  } else {
    prev.hidden = true; prev.removeAttribute("src"); rem.hidden = true;
    $("#smProdImgStatus").textContent = "Optional JPG, PNG or WebP (auto-compressed).";
  }
  $("#smProdForm").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderShopTabs() {
  const wrap = $("#smShopSelector");
  if (!wrap) return;
  wrap.replaceChildren(...shopsCache.map(shop =>
    h("button", {
      type: "button",
      class: `wm-sm-tab-btn${shop.id === selectedShopId ? " is-active" : ""}`,
      onclick: () => {
        selectedShopId = shop.id;
        renderShopTabs();
        fillShopForm(shop);
        $("#smProdForm").hidden = true;
        resetProdForm();
        loadProducts(shop.id);
        loadOrders(shop.id);
      }
    }, h("span", { text: shop.name }), h("small", { text: ` · ${shop.productCount || 0}` }))
  ));
}

function renderProducts() {
  const grid = $("#smProdGrid");
  if (!grid) return;
  syncDealProductOptions();
  const active = shopsCache.find(s => s.id === selectedShopId);
  const cap = active?.planTier === "PRO" ? 100 : 20;
  $("#smProdCountLabel").textContent = `${productsCache.length} / ${cap} products (${active?.planTier || "FREE"} plan)`;
  if (!productsCache.length) {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty" }, "No products yet. Click \"+ Add Product\" above to add your first item."));
    return;
  }
  grid.replaceChildren(...productsCache.map(prod => {
    const src = safeSrc(prod.imageUrl);
    const thumb = src
      ? h("img", { src, alt: prod.title || "Product", loading: "lazy" })
      : h("div", { class: "wm-shop-ph-icon" }, String(prod.category || "P").slice(0, 1).toUpperCase());
    return h("article", { class: "wm-product-card" },
      h("div", { class: "wm-product-thumb" }, thumb),
      h("div", { class: "wm-product-body" },
        h("p", { class: "wm-shop-meta-quiet", text: `${prod.category || "Other"} · ${prod.stockStatus === "OUT_OF_STOCK" ? "Out of stock" : "In stock"}` }),
        h("h3", { text: prod.title }),
        h("div", { class: "wm-product-price-row" },
          h("strong", { text: `Rs. ${Number(prod.price || 0).toLocaleString()}` }),
          prod.originalPrice > prod.price ? h("span", { class: "wm-price-old", text: `Rs. ${Number(prod.originalPrice).toLocaleString()}` }) : null
        ),
        prod.resellerBonus > 0 ? h("p", { class: "wm-reseller-note", text: `Reseller bonus: Rs. ${prod.resellerBonus}` }) : null,
        prod.description ? h("p", { class: "wm-shop-desc", text: prod.description.slice(0, 90) }) : null,
        h("div", { class: "wm-product-actions" },
          h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => openProdEdit(prod) }, "Edit"),
          h("button", {
            type: "button",
            class: "btn btn-danger btn-sm",
            onclick: async e => {
              const ok = await confirmModal("Delete Product", `Delete "${prod.title}" permanently from your shop?`, "Delete");
              if (!ok) return;
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                await apiAuth(`/api/products/${encodeURIComponent(prod.id)}`, "DELETE");
                productsCache = productsCache.filter(p => p.id !== prod.id);
                const s = shopsCache.find(x => x.id === selectedShopId);
                if (s) s.productCount = productsCache.length;
                renderShopTabs();
                renderProducts();
                showMsg("Product deleted.");
              } catch (err) {
                showMsg(err.message, "error");
                btn.disabled = false;
              }
            }
          }, "Delete")
        )
      )
    );
  }));
}

async function loadProducts(shopId) {
  const grid = $("#smProdGrid");
  if (!grid) return;
  grid.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Loading products..."));
  try {
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(shopId)}/products`);
    productsCache = Array.isArray(data.products) ? data.products : [];
    renderProducts();
  } catch (err) {
    productsCache = [];
    grid.replaceChildren();
    showMsg(err.message, "error");
  }
}

function renderOrders() {
  const list = $("#smOrdersList");
  if (!list) return;
  const countEl = $("#smOrdersCountLabel");
  if (countEl) {
    const pending = ordersCache.filter(o => o.status === "PENDING").length;
    countEl.textContent = ordersCache.length
      ? `${ordersCache.length} total order${ordersCache.length === 1 ? "" : "s"}${pending ? ` · ${pending} pending` : ""}`
      : "Cash on Delivery and online orders placed for this shop.";
  }
  if (!ordersCache.length) {
    list.replaceChildren(h("p", { class: "wm-mkt-empty" }, "No customer orders yet. Share your store link on WhatsApp to receive direct orders."));
    return;
  }
  list.replaceChildren(...ordersCache.map(order => {
    const selectEl = h("select", { class: "wm-order-status-select", "aria-label": `Status for ${order.orderCode}` },
      ...ORDER_STATUSES.map(st => h("option", { value: st, selected: order.status === st }, st))
    );
    const saveBtn = h("button", {
      type: "button",
      class: "btn btn-sm",
      onclick: async () => {
        saveBtn.disabled = true;
        try {
          const data = await apiAuth(`/api/orders/${encodeURIComponent(order.id)}/status`, "POST", { status: selectEl.value });
          const idx = ordersCache.findIndex(o => o.id === order.id);
          if (idx >= 0 && data.order) ordersCache[idx] = { ...ordersCache[idx], ...data.order };
          renderOrders();
          showMsg(`Order ${order.orderCode} updated to ${selectEl.value}.`);
        } catch (err) {
          showMsg(err.message, "error");
          saveBtn.disabled = false;
        }
      }
    }, "Update");
    const waText = `Assalam-o-Alaikum ${order.buyerName}! Regarding your Wapas Mila Order ${order.orderCode} (${order.productTitle} x${order.quantity}, ${fmtPkr(order.totalAmount)}).`;
    const waUrl = waBuyerHref(order.buyerPhone, waText);
    const callUrl = telHref(order.buyerPhone);
    const fullAddr = [order.address, order.area, order.city].filter(Boolean).join(", ");
    return h("article", { class: "wm-order-card" },
      h("div", { class: "wm-order-head" },
        h("strong", { text: `${order.orderCode} · ${order.productTitle} × ${order.quantity}` }),
        h("span", { class: "wm-shop-meta-quiet", text: `${order.status || "PENDING"} · ${fmtPkr(order.totalAmount)}` })
      ),
      h("p", { class: "wm-shop-sub", text: `Payment: ${payLabel(order.paymentMethod)}${order.paymentRef ? ` · TID/Ref: ${order.paymentRef}` : ""}${order.paymentStatus ? ` (${order.paymentStatus})` : ""}` }),
      h("p", { class: "wm-shop-desc", text: `Buyer: ${order.buyerName} (${order.buyerPhone})` }),
      h("p", { class: "wm-shop-desc", text: `Address: ${fullAddr}${order.landmark ? ` · Near: ${order.landmark}` : ""}` }),
      order.orderNote ? h("p", { class: "wm-shop-meta-quiet", text: `Note: ${order.orderNote}` }) : null,
      h("div", { class: "wm-order-actions" },
        selectEl,
        saveBtn,
        waUrl ? h("a", { class: "btn btn-whatsapp btn-sm", href: waUrl, target: "_blank", rel: "noopener noreferrer" }, "WhatsApp Buyer") : null,
        callUrl ? h("a", { class: "btn btn-outline btn-sm", href: callUrl }, "Call") : null
      )
    );
  }));
}

async function loadOrders(shopId) {
  const list = $("#smOrdersList");
  if (!list) return;
  list.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Loading customer orders..."));
  try {
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(shopId)}/orders`);
    ordersCache = Array.isArray(data.orders) ? data.orders : [];
    renderOrders();
  } catch (err) {
    ordersCache = [];
    list.replaceChildren(h("p", { class: "alert alert-error" }, err.message || "Could not load orders."));
  }
}

function formatDealRemaining(ms) {
  const n = Math.max(0, Number(ms) || 0);
  if (!n) return "Expired";
  const totalMin = Math.floor(n / 60000);
  const days = Math.floor(totalMin / 1440);
  const hrs = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}d ${hrs}h left`;
  if (hrs > 0) return `${hrs}h ${mins}m left`;
  return `${Math.max(1, mins)}m left`;
}

function getSelectedDealProduct() {
  const id = $("#smDealProduct")?.value || "";
  return productsCache.find(p => p.id === id) || null;
}

function getProductBasePrice(prod) {
  if (!prod) return 0;
  return Math.max(Math.round(Number(prod.originalPrice) || 0), Math.round(Number(prod.price) || 0));
}

function syncDealProductOptions() {
  const sel = $("#smDealProduct");
  if (!sel) return;
  const prev = sel.value;
  if (!productsCache.length) {
    sel.replaceChildren(h("option", { value: "" }, "— Add a product first —"));
    updateDealDiscountHint();
    return;
  }
  sel.replaceChildren(
    h("option", { value: "" }, "— Select a product —"),
    ...productsCache.map(p => {
      const base = getProductBasePrice(p);
      return h("option", { value: p.id, selected: p.id === prev }, `${p.title} (${fmtPkr(base)})`);
    })
  );
  updateDealDiscountHint();
}

function updateDealDiscountHint() {
  const hint = $("#smDealDiscountHint");
  if (!hint) return;
  const prod = getSelectedDealProduct();
  const base = getProductBasePrice(prod);
  const sale = Math.round(Number($("#smDealPrice")?.value) || 0);
  if (!prod) {
    hint.textContent = "Discount must be between 5% and 90% below original price.";
    return;
  }
  if (!sale) {
    hint.textContent = `Original price: ${fmtPkr(base)}. Enter a lower sale price (5%–90% off).`;
    return;
  }
  if (sale >= base || sale < 1) {
    hint.textContent = `Sale price must be between Rs. 1 and ${fmtPkr(base - 1)}.`;
    return;
  }
  const pct = Math.round(((base - sale) / base) * 100);
  hint.textContent = `${pct}% OFF · Original ${fmtPkr(base)} → Sale ${fmtPkr(sale)}${pct < 5 || pct > 90 ? " (allowed range: 5%–90%)" : ""}`;
}

function renderMyDeals() {
  const list = $("#smDealsList");
  if (!list) return;
  const shopDeals = dealsCache.filter(d => !selectedShopId || d.shopId === selectedShopId);
  if (!shopDeals.length) {
    list.replaceChildren(h("p", { class: "hint" }, "No promotions submitted for this shop yet."));
    return;
  }
  list.replaceChildren(...shopDeals.map(deal => {
    const statusText = deal.active
      ? `LIVE · ${formatDealRemaining(deal.remainingMs)}`
      : deal.status === "APPROVED"
        ? "ENDED"
        : deal.status === "REJECTED"
          ? "REJECTED"
          : deal.status === "ENDED"
            ? "ENDED"
            : "PENDING ADMIN";
    const meta = [
      deal.planId === "DEAL_7D" ? "7 Days · Rs. 1,500" : "24 Hours · Rs. 300",
      `${fmtPkr(deal.dealPrice)} (was ${fmtPkr(deal.originalPrice)}, ${deal.discountPct}% off)`,
      `TID: ${deal.paymentRef || "—"}`
    ].join(" · ");
    return h("article", { class: "wm-deal-item" },
      h("div", {},
        h("strong", { text: deal.productTitle || deal.headline || "Deal Promotion" }),
        h("small", { text: meta }),
        deal.adminNote ? h("small", { text: `Admin note: ${deal.adminNote}` }) : null
      ),
      h("span", { class: "wm-shop-meta-quiet", text: statusText })
    );
  }));
}

async function loadMyDeals() {
  const list = $("#smDealsList");
  if (!list) return;
  try {
    const data = await apiAuth("/api/my/deals");
    dealsCache = Array.isArray(data.deals) ? data.deals : [];
    if (data.paymentDetails?.number) sadaPayCopyNumber = String(data.paymentDetails.number);
    if (data.paymentDetails?.displayNumber && $("#smDealPayAccount")) {
      $("#smDealPayAccount").textContent = `${data.paymentDetails.method || "SadaPay"} · ${data.paymentDetails.displayNumber} — ${data.paymentDetails.accountName || "Salman Ghani"}`;
    }
    renderMyDeals();
  } catch {
    dealsCache = [];
    list.replaceChildren(h("p", { class: "hint" }, "Could not load deal history right now."));
  }
}

async function loadMyShops() {
  try {
    const data = await apiAuth("/api/my/shops");
    shopsCache = Array.isArray(data.shops) ? data.shops : [];
    if (!shopsCache.find(s => s.id === selectedShopId)) selectedShopId = shopsCache[0]?.id || "";
    renderShopTabs();
    const active = shopsCache.find(s => s.id === selectedShopId) || null;
    fillShopForm(active);
    if (active) {
      await Promise.all([loadProducts(active.id), loadOrders(active.id), loadMyDeals()]);
    }
  } catch (err) {
    showMsg(err.message, "error");
  }
}

$("#smNewShopBtn")?.addEventListener("click", () => {
  if (!currentUser) { location.href = "login.html?next=shop-manager.html"; return; }
  selectedShopId = "";
  productsCache = [];
  ordersCache = [];
  renderShopTabs();
  fillShopForm(null);
  $("#smProdForm").hidden = true;
  showMsg("");
});

$("#smShopCoverInput")?.addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    shopCoverDataUrl = await compressImage(file, 1280, 0.82);
    shopRemoveCover = false;
    $("#smShopCoverPreview").src = shopCoverDataUrl;
    $("#smShopCoverPreview").hidden = false;
    $("#smShopCoverRemoveBtn").hidden = false;
    $("#smShopCoverStatus").textContent = "Ready to upload on save.";
  } catch (err) { showMsg(err.message, "error"); }
});

$("#smShopCoverRemoveBtn")?.addEventListener("click", () => {
  shopCoverDataUrl = "";
  shopRemoveCover = true;
  $("#smShopCoverInput").value = "";
  $("#smShopCoverPreview").hidden = true;
  $("#smShopCoverPreview").removeAttribute("src");
  $("#smShopCoverRemoveBtn").hidden = true;
  $("#smShopCoverStatus").textContent = "Cover photo will be removed on save.";
});

$("#smShopCopyLinkBtn")?.addEventListener("click", async () => {
  if (!selectedShopId) return;
  const url = `${location.origin}/shops.html?shop=${encodeURIComponent(selectedShopId)}`;
  try {
    await navigator.clipboard.writeText(url);
    showMsg("Store link copied! Share it on WhatsApp & Facebook.");
  } catch { showMsg(url, "info"); }
});

$("#smShopForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#smShopSaveBtn");
  btn.disabled = true;
  const payload = {
    name: $("#smShopName").value.trim(),
    category: $("#smShopCategory").value,
    city: $("#smShopCity").value.trim(),
    area: $("#smShopArea").value.trim(),
    whatsapp: $("#smShopWhatsapp").value.trim(),
    timing: $("#smShopTiming").value.trim(),
    description: $("#smShopDesc").value.trim(),
    isHandoverPoint: $("#smShopHandover").checked,
    referralCode: $("#smShopReferral").value.trim(),
    deliveryFee: $("#smShopDeliveryFee").value === "" ? 150 : Math.max(0, Math.round(Number($("#smShopDeliveryFee").value) || 0)),
    freeDeliveryMin: $("#smShopFreeDeliveryMin").value === "" ? 3000 : Math.max(0, Math.round(Number($("#smShopFreeDeliveryMin").value) || 0)),
    easypaisaNumber: $("#smShopEasypaisaNum").value.trim(),
    easypaisaTitle: $("#smShopEasypaisaTitle").value.trim(),
    jazzcashNumber: $("#smShopJazzcashNum").value.trim(),
    jazzcashTitle: $("#smShopJazzcashTitle").value.trim(),
    bankName: $("#smShopBankName").value.trim(),
    bankAccountTitle: $("#smShopBankTitle").value.trim(),
    bankAccountNumber: $("#smShopBankNumber").value.trim(),
    ...(shopCoverDataUrl ? { coverImageDataUrl: shopCoverDataUrl } : {}),
    ...(shopRemoveCover ? { removeCover: true } : {})
  };
  try {
    if (selectedShopId) {
      const data = await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}`, "PUT", payload);
      const idx = shopsCache.findIndex(s => s.id === selectedShopId);
      if (idx >= 0) shopsCache[idx] = data.shop;
      fillShopForm(data.shop);
      renderShopTabs();
      showMsg("Shop details updated!");
    } else {
      const data = await apiAuth("/api/shops", "POST", payload);
      shopsCache.unshift(data.shop);
      selectedShopId = data.shop.id;
      renderShopTabs();
      fillShopForm(data.shop);
      productsCache = [];
      ordersCache = [];
      renderProducts();
      renderOrders();
      showMsg("Shop created! Add products below. It will go live once Admin approves it.");
    }
  } catch (err) {
    showMsg(err.message, "error");
  } finally { btn.disabled = false; }
});

$("#smDeleteShopBtn")?.addEventListener("click", async () => {
  if (!selectedShopId) return;
  const active = shopsCache.find(s => s.id === selectedShopId);
  const ok = await confirmModal("Delete Shop", `Delete "${active?.name || "this shop"}" and all its products permanently?`, "Delete Shop");
  if (!ok) return;
  const btn = $("#smDeleteShopBtn");
  btn.disabled = true;
  try {
    await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}`, "DELETE");
    shopsCache = shopsCache.filter(s => s.id !== selectedShopId);
    selectedShopId = shopsCache[0]?.id || "";
    renderShopTabs();
    if (selectedShopId) {
      fillShopForm(shopsCache[0]);
      await Promise.all([loadProducts(selectedShopId), loadOrders(selectedShopId)]);
    } else {
      ordersCache = [];
      fillShopForm(null);
    }
    showMsg("Shop deleted.");
  } catch (err) { showMsg(err.message, "error"); }
  finally { btn.disabled = false; }
});

$("#smAddProdToggleBtn")?.addEventListener("click", () => {
  resetProdForm();
  $("#smProdForm").hidden = false;
  $("#smProdTitle").focus();
});
$("#smProdCancelBtn")?.addEventListener("click", () => {
  resetProdForm();
  $("#smProdForm").hidden = true;
});

$("#smProdImgInput")?.addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    prodImgDataUrl = await compressImage(file, 1080, 0.82);
    prodRemoveImg = false;
    $("#smProdImgPreview").src = prodImgDataUrl;
    $("#smProdImgPreview").hidden = false;
    $("#smProdImgRemoveBtn").hidden = false;
    $("#smProdImgStatus").textContent = "Ready to upload on save.";
  } catch (err) { showMsg(err.message, "error"); }
});

$("#smProdImgRemoveBtn")?.addEventListener("click", () => {
  prodImgDataUrl = "";
  prodRemoveImg = true;
  $("#smProdImgInput").value = "";
  $("#smProdImgPreview").hidden = true;
  $("#smProdImgPreview").removeAttribute("src");
  $("#smProdImgRemoveBtn").hidden = true;
  $("#smProdImgStatus").textContent = "Photo will be removed on save.";
});

$("#smProdForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId) return;
  const btn = $("#smProdSaveBtn");
  btn.disabled = true;
  const editId = $("#smProdEditId").value.trim();
  const payload = {
    title: $("#smProdTitle").value.trim(),
    category: $("#smProdCategory").value,
    price: Number($("#smProdPrice").value || 0),
    originalPrice: Number($("#smProdOrigPrice").value || 0),
    stockStatus: $("#smProdStock").value,
    resellerBonus: Number($("#smProdBonus").value || 0),
    description: $("#smProdDesc").value.trim(),
    ...(prodImgDataUrl ? { imageDataUrl: prodImgDataUrl } : {}),
    ...(prodRemoveImg ? { removeImage: true } : {})
  };
  try {
    if (editId) {
      const data = await apiAuth(`/api/products/${encodeURIComponent(editId)}`, "PUT", payload);
      const idx = productsCache.findIndex(p => p.id === editId);
      if (idx >= 0) productsCache[idx] = data.product;
      showMsg("Product updated!");
    } else {
      const data = await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}/products`, "POST", payload);
      productsCache.unshift(data.product);
      const s = shopsCache.find(x => x.id === selectedShopId);
      if (s) s.productCount = productsCache.length;
      renderShopTabs();
      showMsg("Product added to your shop!");
    }
    resetProdForm();
    $("#smProdForm").hidden = true;
    renderProducts();
  } catch (err) {
    showMsg(err.message, "error");
  } finally { btn.disabled = false; }
});

$("#smOrdersRefreshBtn")?.addEventListener("click", () => {
  if (selectedShopId) loadOrders(selectedShopId);
});

$("#smDealsRefreshBtn")?.addEventListener("click", () => {
  if (currentUser) loadMyDeals();
});

$("#smCopySadaPayBtn")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(sadaPayCopyNumber);
    showMsg(`Admin SadaPay number ${sadaPayCopyNumber} copied!`);
  } catch {
    showMsg(`Send fee to SadaPay: ${sadaPayCopyNumber}`, "info");
  }
});

document.querySelectorAll(".wm-deal-plan-card input[name='smDealPlan']").forEach(radio => {
  radio.addEventListener("change", () => {
    document.querySelectorAll(".wm-deal-plan-card").forEach(card => {
      card.classList.toggle("is-active", card.getAttribute("data-deal-plan") === radio.value && radio.checked);
    });
  });
});

$("#smDealProduct")?.addEventListener("change", updateDealDiscountHint);
$("#smDealPrice")?.addEventListener("input", updateDealDiscountHint);

$("#smDealProofInput")?.addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    dealProofDataUrl = await compressImage(file, 1100, 0.8);
    $("#smDealProofPreview").src = dealProofDataUrl;
    $("#smDealProofPreview").hidden = false;
    $("#smDealProofRemoveBtn").hidden = false;
    $("#smDealProofStatus").textContent = "Proof ready to upload privately on submit.";
  } catch (err) { showMsg(err.message, "error"); }
});

$("#smDealProofRemoveBtn")?.addEventListener("click", () => {
  dealProofDataUrl = "";
  $("#smDealProofInput").value = "";
  $("#smDealProofPreview").hidden = true;
  $("#smDealProofPreview").removeAttribute("src");
  $("#smDealProofRemoveBtn").hidden = true;
  $("#smDealProofStatus").textContent = "JPG, PNG or WebP — reviewed privately by Admin only.";
});

$("#smDealForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId) return;
  const shop = shopsCache.find(s => s.id === selectedShopId);
  if (shop && shop.status !== "APPROVED") {
    showMsg("Your shop must be approved by Admin before submitting a paid deal.", "error");
    return;
  }
  const productId = $("#smDealProduct").value;
  if (!productId) { showMsg("Please add and select a product first.", "error"); return; }
  const planRadio = document.querySelector("input[name='smDealPlan']:checked");
  const planId = planRadio ? planRadio.value : "DEAL_24H";
  const btn = $("#smDealSubmitBtn");
  btn.disabled = true;
  try {
    await apiAuth("/api/deals", "POST", {
      shopId: selectedShopId,
      productId,
      planId,
      dealPrice: Math.round(Number($("#smDealPrice").value) || 0),
      headline: $("#smDealHeadline").value.trim(),
      paymentMethod: $("#smDealPayMethod").value,
      paymentRef: $("#smDealTid").value.trim(),
      ...(dealProofDataUrl ? { proofDataUrl: dealProofDataUrl } : {})
    });
    $("#smDealForm").reset();
    dealProofDataUrl = "";
    $("#smDealProofPreview").hidden = true;
    $("#smDealProofPreview").removeAttribute("src");
    $("#smDealProofRemoveBtn").hidden = true;
    $("#smDealProofStatus").textContent = "JPG, PNG or WebP — reviewed privately by Admin only.";
    document.querySelectorAll(".wm-deal-plan-card").forEach(card => {
      card.classList.toggle("is-active", card.getAttribute("data-deal-plan") === "DEAL_24H");
    });
    updateDealDiscountHint();
    await loadMyDeals();
    showMsg("Deal submitted! It will appear at the top of Buy & Shop once Admin approves your payment.");
  } catch (err) {
    showMsg(err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

onAuthStateChanged(auth, user => {
  currentUser = user;
  const loginBtn = $("#smLoginBtn");
  if (loginBtn) loginBtn.hidden = Boolean(user);
  $("#smAuthNotice").hidden = Boolean(user);
  $("#smWorkspace").hidden = !user;
  if (user) loadMyShops();
});
