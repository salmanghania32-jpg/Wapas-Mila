import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { processProductPhoto, detectProductDetails } from "./ai-photo.js";
import {
  getPaymentProviderMeta,
  isOtherQuickCategory,
  getCategoryDisplayLabel,
  addPaymentAccount,
  removePaymentAccount,
  hydratePaymentAccountsFromShop,
  serializePaymentAccountsToLegacyFields,
  validateQuickCreateFields,
  isShopApproved,
  SHOP_LOCKED_ERROR
} from "./shop-form-logic.js";
import {
  normalizeDeliveryLocation,
  mapsPinUrl,
  mapsDirectionsUrl,
  formatLocationAccuracy,
  formatLocationCoords,
  requestExactGpsLocation
} from "./order-location-logic.js";
import {
  MANUAL_PAYOUT_ACCOUNT,
  resolveResellerToggleState
} from "./manual-payout-ledger-logic.js";
import {
  PRO_PLANS,
  getEffectivePlanState,
  canAddNewProduct,
  formatPlanExpiryShort
} from "./pro-plan-logic.js";
import {
  renderShopQrPosterCanvas,
  buildShopStoreUrl,
  slugifyShopFileName,
  canvasToPngBlob,
  downloadPosterCanvasPng
} from "./shop-qr-poster.js";
import {
  detectCategoryFromTitle,
  getSpecSchemaForCategory,
  parseVariantOptions,
  appendPresetChip,
  normalizeSpecsObject,
  buildCompactSpecBadgeText,
  getProductGalleryUrls
} from "./product-specs-logic.js";

const $ = s => document.querySelector(s);
let currentUser = null;
let shopsCache = [];
let selectedShopId = "";
let activeDashTab = "overview";
let productsCache = [];
let ordersCache = [];
let orderStatusFilter = "ALL";
let commissionDueCache = null;
let prepaidWalletCache = null;
let analyticsCache = null;
let chartMode = "orders";
let dealsCache = [];
let dealProofDataUrl = "";
let sadaPayCopyNumber = "03017088369";

let shopCoverDataUrl = "";
let shopRemoveCover = false;
let shopPinnedLocation = null;

let prodImgDataUrl = "";
let prodRemoveImg = false;
let prodExtraImgs = [
  { mediaId: "", url: "", dataUrl: "" },
  { mediaId: "", url: "", dataUrl: "" }
];
let prodSpecsValues = {};
let prodCategoryManuallySet = false;
let prodLastSchemaKey = "";

// 1-minute shop form multi-account payment & quick logo state
let shopPayAccounts = [];
let activePayProvider = "EASYPAISA";
let editingPayAccountId = "";
let payDrawerOpen = false;
let quickLogoDataUrl = "";

// Meri Dukaan fast AI photo state
const aiPhotoState = {
  origDataUrl: "",
  cleanDataUrl: "",
  pick: "clean",
  lastAutoTitle: "",
  busy: false
};
let mdExtraPhotos = ["", ""];
let mdSpecsValues = {};
let mdCategoryManuallySet = false;
let mdLastSchemaKey = "";
let camStream = null;
let camFacing = "environment";
let newestPendingOrderId = "";

// Interactive Logo Fit & Crop Studio state
const logoState = {
  img: null,
  fit: "contain",
  zoom: 1,
  panX: 0,
  panY: 0,
  bg: "#FFFFFF",
  dirty: false,
  remove: false
};
let logoDragging = false;
let logoDragStart = { x: 0, y: 0, panX: 0, panY: 0 };

const ORDER_STATUSES = ["PENDING", "CONFIRMED", "SHIPPED", "DELIVERED", "RETURNED", "CANCELLED"];

function fmtPkr(n) {
  return `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
}

function fmtShortRs(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v >= 100000) return `${(v / 100000).toFixed(1)}L`;
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
  return String(v);
}

function payLabel(method) {
  if (method === "ONLINE_EASYPAISA") return "Easypaisa";
  if (method === "ONLINE_JAZZCASH") return "JazzCash";
  if (method === "ONLINE_BANK") return "Bank / SadaPay";
  return "Cash on Delivery";
}

function starString(avg) {
  const filled = Math.round(Math.max(0, Math.min(5, Number(avg) || 0)));
  return "★".repeat(filled) + "☆".repeat(5 - filled);
}

function waBuyerHref(phone, text) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0092")) digits = digits.slice(2);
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

function showMsg(text, kind = "success", scroll = false) {
  const el = $("#smMsg");
  if (!el) return;
  if (!text) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "info" ? "alert-info" : "alert-success"}`;
  el.textContent = text;
  if (scroll) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function showFormMsg(text, kind = "error") {
  const el = $("#smShopFormMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert wm-sm-inline-msg ${kind === "error" ? "alert-error" : kind === "info" ? "alert-info" : "alert-success"}`;
  el.textContent = text;
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status}). Please try again.`);
    err.status = res.status;
    err.code = data.code || "";
    throw err;
  }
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
  return (/^https?:\/\//i.test(s) || s.startsWith("/") || s.startsWith("data:image/")) ? s : "";
}

// ---------- Logo Fit & Crop Studio ----------
function drawLogoCanvas() {
  const canvas = $("#smLogoCanvas");
  if (!canvas || !logoState.img) return;
  const ctx = canvas.getContext("2d");
  const size = 512;
  ctx.save();
  ctx.fillStyle = logoState.bg || "#FFFFFF";
  ctx.fillRect(0, 0, size, size);

  const iw = logoState.img.naturalWidth || logoState.img.width || 1;
  const ih = logoState.img.naturalHeight || logoState.img.height || 1;
  const baseScale = logoState.fit === "cover"
    ? Math.max(size / iw, size / ih)
    : Math.min((size * 0.9) / iw, (size * 0.9) / ih);
  const drawW = iw * baseScale * logoState.zoom;
  const drawH = ih * baseScale * logoState.zoom;
  const dx = (size - drawW) / 2 + (logoState.panX / 100) * (size * 0.45);
  const dy = (size - drawH) / 2 + (logoState.panY / 100) * (size * 0.45);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(logoState.img, dx, dy, drawW, drawH);
  ctx.restore();

  const roundPrev = $("#smLogoRoundPreview");
  if (roundPrev) {
    roundPrev.src = canvas.toDataURL("image/jpeg", 0.72);
  }
}

function exportLogoDataUrl() {
  const canvas = $("#smLogoCanvas");
  if (!canvas || !logoState.img || !logoState.dirty) return "";
  drawLogoCanvas();
  return canvas.toDataURL("image/jpeg", 0.9);
}

function syncLogoControlsUI() {
  const z = $("#smLogoZoom"), px = $("#smLogoPanX"), py = $("#smLogoPanY");
  if (z) z.value = String(logoState.zoom);
  if (px) px.value = String(Math.round(logoState.panX));
  if (py) py.value = String(Math.round(logoState.panY));
  if ($("#smLogoZoomVal")) $("#smLogoZoomVal").textContent = `${Math.round(logoState.zoom * 100)}%`;
  if ($("#smLogoPanXVal")) $("#smLogoPanXVal").textContent = String(Math.round(logoState.panX));
  if ($("#smLogoPanYVal")) $("#smLogoPanYVal").textContent = String(Math.round(logoState.panY));
  document.querySelectorAll("[data-logo-fit]").forEach(btn => {
    btn.classList.toggle("is-active", btn.getAttribute("data-logo-fit") === logoState.fit);
  });
  document.querySelectorAll("[data-logo-bg]").forEach(btn => {
    btn.classList.toggle("is-active", btn.getAttribute("data-logo-bg") === logoState.bg);
  });
}

function resetLogoStudio(existingUrl = "") {
  logoState.img = null;
  logoState.fit = "contain";
  logoState.zoom = 1;
  logoState.panX = 0;
  logoState.panY = 0;
  logoState.bg = "#FFFFFF";
  logoState.dirty = false;
  logoState.remove = false;
  if ($("#smShopLogoInput")) $("#smShopLogoInput").value = "";
  if ($("#smLogoEditorBody")) $("#smLogoEditorBody").hidden = true;
  if ($("#smLogoResetBtn")) $("#smLogoResetBtn").hidden = true;

  const existingWrap = $("#smExistingLogoWrap");
  const existingImg = $("#smExistingLogoImg");
  const removeBtn = $("#smLogoRemoveBtn");
  const src = safeSrc(existingUrl);
  if (src) {
    if (existingImg) existingImg.src = src;
    if (existingWrap) existingWrap.hidden = false;
    if (removeBtn) removeBtn.hidden = false;
    if ($("#smLogoStatus")) $("#smLogoStatus").textContent = "Logo saved. Upload a new file anytime to replace or re-fit.";
  } else {
    if (existingImg) existingImg.removeAttribute("src");
    if (existingWrap) existingWrap.hidden = true;
    if (removeBtn) removeBtn.hidden = true;
    if ($("#smLogoStatus")) $("#smLogoStatus").textContent = "Upload any logo and zoom, drag, or choose Full Fit so nothing gets cut off.";
  }
  syncLogoControlsUI();
}

function bindLogoStudioEvents() {
  $("#smShopLogoInput")?.addEventListener("change", e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      showFormMsg("Only JPG, PNG, or WebP logo files are allowed.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        logoState.img = img;
        logoState.fit = "contain";
        logoState.zoom = 1;
        logoState.panX = 0;
        logoState.panY = 0;
        logoState.dirty = true;
        logoState.remove = false;
        if ($("#smExistingLogoWrap")) $("#smExistingLogoWrap").hidden = true;
        if ($("#smLogoEditorBody")) $("#smLogoEditorBody").hidden = false;
        if ($("#smLogoResetBtn")) $("#smLogoResetBtn").hidden = false;
        if ($("#smLogoRemoveBtn")) $("#smLogoRemoveBtn").hidden = false;
        if ($("#smLogoStatus")) $("#smLogoStatus").textContent = "Drag logo or adjust Zoom / Full Fit. Ready to save!";
        syncLogoControlsUI();
        drawLogoCanvas();
      };
      img.onerror = () => showFormMsg("Could not load that logo image. Please try another file.");
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });

  document.querySelectorAll("[data-logo-fit]").forEach(btn => {
    btn.addEventListener("click", () => {
      logoState.fit = btn.getAttribute("data-logo-fit") || "contain";
      logoState.zoom = 1;
      logoState.panX = 0;
      logoState.panY = 0;
      if (logoState.img) logoState.dirty = true;
      syncLogoControlsUI();
      drawLogoCanvas();
    });
  });

  document.querySelectorAll("[data-logo-bg]").forEach(btn => {
    btn.addEventListener("click", () => {
      logoState.bg = btn.getAttribute("data-logo-bg") || "#FFFFFF";
      if (logoState.img) logoState.dirty = true;
      syncLogoControlsUI();
      drawLogoCanvas();
    });
  });

  $("#smLogoZoom")?.addEventListener("input", e => {
    logoState.zoom = Number(e.target.value) || 1;
    if (logoState.img) logoState.dirty = true;
    syncLogoControlsUI();
    drawLogoCanvas();
  });
  $("#smLogoPanX")?.addEventListener("input", e => {
    logoState.panX = Number(e.target.value) || 0;
    if (logoState.img) logoState.dirty = true;
    syncLogoControlsUI();
    drawLogoCanvas();
  });
  $("#smLogoPanY")?.addEventListener("input", e => {
    logoState.panY = Number(e.target.value) || 0;
    if (logoState.img) logoState.dirty = true;
    syncLogoControlsUI();
    drawLogoCanvas();
  });

  $("#smLogoResetBtn")?.addEventListener("click", () => {
    logoState.fit = "contain";
    logoState.zoom = 1;
    logoState.panX = 0;
    logoState.panY = 0;
    if (logoState.img) logoState.dirty = true;
    syncLogoControlsUI();
    drawLogoCanvas();
  });

  $("#smLogoRemoveBtn")?.addEventListener("click", () => {
    resetLogoStudio("");
    logoState.remove = true;
    if ($("#smLogoStatus")) $("#smLogoStatus").textContent = "Logo will be removed when you save.";
  });

  const canvas = $("#smLogoCanvas");
  if (canvas) {
    canvas.addEventListener("pointerdown", e => {
      if (!logoState.img) return;
      logoDragging = true;
      logoDragStart = { x: e.clientX, y: e.clientY, panX: logoState.panX, panY: logoState.panY };
      canvas.setPointerCapture?.(e.pointerId);
    });
    canvas.addEventListener("pointermove", e => {
      if (!logoDragging || !logoState.img) return;
      const dx = (e.clientX - logoDragStart.x) * 1.1;
      const dy = (e.clientY - logoDragStart.y) * 1.1;
      logoState.panX = Math.max(-100, Math.min(100, logoDragStart.panX + dx));
      logoState.panY = Math.max(-100, Math.min(100, logoDragStart.panY + dy));
      logoState.dirty = true;
      syncLogoControlsUI();
      drawLogoCanvas();
    });
    const stopDrag = () => { logoDragging = false; };
    canvas.addEventListener("pointerup", stopDrag);
    canvas.addEventListener("pointercancel", stopDrag);
  }
}

// ---------- Multi-Account Payment Number UI ----------
function setPayErr(msg = "") {
  const el = $("#scPayErr");
  if (!el) return;
  if (!msg) { el.hidden = true; el.textContent = ""; return; }
  el.hidden = false;
  el.textContent = msg;
}

function selectPayProvider(providerId) {
  const meta = getPaymentProviderMeta(providerId);
  activePayProvider = meta.id;
  document.querySelectorAll("[data-sc-prov]").forEach(btn => {
    const active = btn.getAttribute("data-sc-prov") === meta.id;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  const bankWrap = $("#scPayBankWrap");
  if (bankWrap) bankWrap.hidden = !meta.needsBank;
  const numInput = $("#scPayNumber");
  if (numInput) {
    numInput.placeholder = meta.placeholder;
    numInput.setAttribute("inputmode", meta.needsBank ? "text" : "tel");
  }
  setPayErr("");
}

function setPayDrawerOpen(open) {
  payDrawerOpen = Boolean(open);
  const toggle = $("#scPayDrawerToggle");
  const body = $("#scPayDrawerBody");
  const drawer = $("#scPayDrawer");
  if (drawer) drawer.classList.toggle("is-open", payDrawerOpen);
  if (toggle) toggle.setAttribute("aria-expanded", String(payDrawerOpen));
  if (body) body.hidden = !payDrawerOpen;
}

function renderPaymentAccountsList() {
  const listEl = $("#scPayList");
  const emptyEl = $("#scPayEmpty");
  const countEl = $("#scPayCount");
  const badgeEl = $("#scPayDrawerBadge");
  const titleEl = $("#scPayDrawerTitle");
  const count = shopPayAccounts.length;
  if (countEl) {
    countEl.hidden = count === 0;
    countEl.textContent = `${count} added`;
  }
  if (badgeEl) {
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle("has-items", count > 0);
  }
  if (titleEl) {
    titleEl.textContent = count > 0
      ? `Mere Payment Accounts (${count})`
      : "Payment Account List";
  }
  if (emptyEl) emptyEl.hidden = count > 0;
  if (!listEl) return;
  if (!count) {
    listEl.replaceChildren();
    return;
  }
  const seenProvider = new Set();
  listEl.replaceChildren(...shopPayAccounts.map(acc => {
    const meta = getPaymentProviderMeta(acc.provider);
    const providerLabel = acc.provider === "BANK" && acc.bankName ? acc.bankName : meta.label;
    const isPrimary = !seenProvider.has(meta.id);
    seenProvider.add(meta.id);
    return h("div", { class: `sc-pay-item${editingPayAccountId === acc.id ? " is-editing" : ""}`, "data-pay-item": acc.id },
      h("span", { class: `sc-pay-badge is-${meta.id.toLowerCase()}`, text: meta.short, "aria-hidden": "true" }),
      h("div", { class: "sc-pay-item-info" },
        h("div", { class: "sc-pay-item-top" },
          h("strong", { text: acc.number }),
          isPrimary ? h("span", { class: "sc-pay-primary", text: "Primary" }) : null
        ),
        h("small", { text: acc.title ? `${providerLabel} · ${acc.title}` : providerLabel })
      ),
      h("div", { class: "sc-pay-item-actions" },
        h("button", {
          type: "button",
          class: "sc-pay-edit",
          "aria-label": `${providerLabel} ${acc.number} badlo`,
          title: "Edit",
          onclick: () => {
            editingPayAccountId = acc.id;
            selectPayProvider(acc.provider);
            if ($("#scPayNumber")) $("#scPayNumber").value = acc.number || "";
            if ($("#scPayTitle")) $("#scPayTitle").value = acc.title || "";
            if ($("#scPayBankName")) $("#scPayBankName").value = acc.bankName || "";
            if ($("#scPayAddBtn")) $("#scPayAddBtn").textContent = "Update";
            renderPaymentAccountsList();
            $("#scPayNumber")?.focus();
          }
        }, "✎"),
        h("button", {
          type: "button",
          class: "sc-pay-del",
          "aria-label": `${providerLabel} ${acc.number} hatao`,
          title: "Remove",
          onclick: () => {
            if (editingPayAccountId === acc.id) {
              editingPayAccountId = "";
              if ($("#scPayAddBtn")) $("#scPayAddBtn").textContent = "+ Add";
            }
            shopPayAccounts = removePaymentAccount(shopPayAccounts, acc.id);
            renderPaymentAccountsList();
          }
        }, "×")
      )
    );
  }));
}

function tryAddCurrentPaymentDraft({ silentIfEmpty = false } = {}) {
  const numEl = $("#scPayNumber");
  const titleEl = $("#scPayTitle");
  const bankEl = $("#scPayBankName");
  const rawNum = numEl?.value.trim() || "";
  if (!rawNum) {
    if (!silentIfEmpty) {
      setPayErr(`${getPaymentProviderMeta(activePayProvider).label} number likho.`);
      numEl?.focus();
    }
    return { added: false, ok: silentIfEmpty };
  }
  const res = addPaymentAccount(shopPayAccounts, {
    ...(editingPayAccountId ? { id: editingPayAccountId } : {}),
    provider: activePayProvider,
    number: rawNum,
    title: titleEl?.value.trim() || "",
    bankName: bankEl?.value.trim() || ""
  });
  if (!res.ok) {
    setPayErr(res.error);
    return { added: false, ok: false };
  }
  shopPayAccounts = res.accounts;
  editingPayAccountId = "";
  if ($("#scPayAddBtn")) $("#scPayAddBtn").textContent = "+ Add";
  if (numEl) numEl.value = "";
  if (titleEl) titleEl.value = "";
  if (bankEl) bankEl.value = "";
  setPayErr("");
  setPayDrawerOpen(true);
  renderPaymentAccountsList();
  return { added: true, ok: true };
}

function syncQuickLogoPreview(url = "") {
  const img = $("#scQuickLogoImg");
  const ph = $("#scQuickLogoPlaceholder");
  const rm = $("#scQuickLogoRemoveBtn");
  const lbl = $("#scQuickLogoBtnLabel");
  const src = safeSrc(url);
  if (src) {
    if (img) { img.src = src; img.hidden = false; }
    if (ph) ph.hidden = true;
    if (rm) rm.hidden = false;
    if (lbl) lbl.textContent = "Logo Badlo ✓";
  } else {
    if (img) { img.removeAttribute("src"); img.hidden = true; }
    if (ph) ph.hidden = false;
    if (rm) rm.hidden = true;
    if (lbl) lbl.textContent = "Logo Lagao";
  }
}

function buildSquareLogoDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      reject(new Error("Sirf JPG, PNG ya WebP logo photo lagayein."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Photo parhi nahi ja saki."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Yeh image file theek nahi hai."));
      img.onload = () => {
        const size = 512;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, size, size);
        const iw = img.naturalWidth || img.width || 1;
        const ih = img.naturalHeight || img.height || 1;
        const ratio = Math.max(iw / ih, ih / iw);
        // Near-square photos fill the circle crisply; wide/tall logos stay fully visible
        const scale = ratio <= 1.35
          ? Math.max(size / iw, size / ih)
          : Math.min((size * 0.88) / iw, (size * 0.88) / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

function syncLiveShopPreview() {
  const nameVal = $("#smShopName")?.value.trim() || "";
  const cityVal = $("#smShopCity")?.value.trim() || "";
  const areaVal = $("#smShopArea")?.value.trim() || "";
  const catVal = $("#smShopCategory")?.value || "Grocery & General";
  const customVal = $("#smShopCustomCategory")?.value.trim() || "";
  if ($("#scLiveShopName")) $("#scLiveShopName").textContent = nameVal || "Aapki Dukaan";
  if ($("#scLiveShopCat")) $("#scLiveShopCat").textContent = getCategoryDisplayLabel(catVal, customVal);
  if ($("#scLiveShopCity")) {
    $("#scLiveShopCity").textContent = cityVal
      ? (areaVal ? `${areaVal}, ${cityVal}` : cityVal)
      : "Shehar likho";
  }
}

function syncOtherCategoryChips(catValue) {
  document.querySelectorAll("[data-sc-other-val]").forEach(chip => {
    chip.classList.toggle("is-active", chip.getAttribute("data-sc-other-val") === catValue);
  });
}

function syncCategoryPills(categoryValue) {
  const val = String(categoryValue || "Grocery & General");
  const isOther = isOtherQuickCategory(val);
  document.querySelectorAll("[data-sc-cat]").forEach(btn => {
    const btnCat = btn.getAttribute("data-sc-cat") || "";
    const isHit = btnCat === "Other" ? isOther : btnCat === val;
    btn.classList.toggle("is-active", isHit);
    btn.setAttribute("aria-pressed", String(isHit));
  });
  const otherWrap = $("#scOtherCatWrap");
  if (otherWrap) otherWrap.hidden = !isOther;
  syncOtherCategoryChips(val);
  syncLiveShopPreview();
}

function syncQuickCheckmarks() {
  const v = validateQuickCreateFields({
    name: $("#smShopName")?.value || "",
    city: $("#smShopCity")?.value || "",
    whatsapp: $("#smShopWhatsapp")?.value || ""
  });
  $("#scCheckName")?.classList.toggle("is-ok", v.nameOk);
  $("#scCheckCity")?.classList.toggle("is-ok", v.cityOk);
  $("#scCheckWa")?.classList.toggle("is-ok", v.waOk);
  syncLiveShopPreview();
}

function bindPaymentAccountChips() {
  document.querySelectorAll("[data-sc-prov]").forEach(btn => {
    btn.addEventListener("click", () => {
      selectPayProvider(btn.getAttribute("data-sc-prov") || "EASYPAISA");
    });
  });
  $("#scPayAddBtn")?.addEventListener("click", () => {
    tryAddCurrentPaymentDraft({ silentIfEmpty: false });
  });
  $("#scPayDrawerToggle")?.addEventListener("click", () => {
    setPayDrawerOpen(!payDrawerOpen);
  });
  $("#scPayNumber")?.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      tryAddCurrentPaymentDraft({ silentIfEmpty: false });
    }
  });
  $("#scPayTitle")?.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      tryAddCurrentPaymentDraft({ silentIfEmpty: false });
    }
  });

  // Category pills (Kiryana, Mobile, Kapray, Khana, Other)
  document.querySelectorAll("[data-sc-cat]").forEach(btn => {
    btn.addEventListener("click", () => {
      const cat = btn.getAttribute("data-sc-cat") || "Grocery & General";
      if ($("#smShopCategory")) $("#smShopCategory").value = cat;
      syncCategoryPills(cat);
      if (cat === "Other") {
        setTimeout(() => $("#smShopCustomCategory")?.focus(), 40);
      } else if ($("#smShopCustomCategory")) {
        $("#smShopCustomCategory").value = "";
        syncLiveShopPreview();
      }
    });
  });
  document.querySelectorAll("[data-sc-other-val]").forEach(chip => {
    chip.addEventListener("click", () => {
      const val = chip.getAttribute("data-sc-other-val") || "Other";
      if ($("#smShopCategory")) $("#smShopCategory").value = val;
      if ($("#smShopCustomCategory")) $("#smShopCustomCategory").value = chip.textContent || "";
      syncCategoryPills(val);
    });
  });
  $("#smShopCustomCategory")?.addEventListener("input", () => {
    const customTxt = $("#smShopCustomCategory")?.value.trim() || "";
    if (customTxt && $("#smShopCategory")) {
      $("#smShopCategory").value = "Other";
      syncOtherCategoryChips("");
    }
    syncLiveShopPreview();
  });
  $("#smShopCategory")?.addEventListener("change", e => {
    syncCategoryPills(e.target.value);
  });

  // Quick Logo Photo Uploader right inside the Shop form
  $("#scQuickLogoInput")?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await buildSquareLogoDataUrl(file);
      quickLogoDataUrl = dataUrl;
      logoState.remove = false;
      logoState.dirty = false;
      syncQuickLogoPreview(dataUrl);
      showFormMsg("");
    } catch (err) {
      showFormMsg(err.message || "Logo photo upload nahi ho saki.");
    }
  });
  $("#scQuickLogoRemoveBtn")?.addEventListener("click", () => {
    quickLogoDataUrl = "";
    if ($("#scQuickLogoInput")) $("#scQuickLogoInput").value = "";
    syncQuickLogoPreview("");
    const active = selectedShopId ? shopsCache.find(s => s.id === selectedShopId) : null;
    if (active?.logoUrl) {
      logoState.remove = true;
      logoState.dirty = false;
    }
  });

  ["#smShopName", "#smShopCity", "#smShopArea", "#smShopWhatsapp"].forEach(sel => {
    $(sel)?.addEventListener("input", syncQuickCheckmarks);
  });
  selectPayProvider("EASYPAISA");
  setPayDrawerOpen(false);
  renderPaymentAccountsList();
  syncLiveShopPreview();
}

// ---------- Dashboard Tab Navigation ----------
function syncShopBottomNavCounts(prodCount, orderCount) {
  const pEl = $("#smBnavProdCount");
  const oEl = $("#smBnavOrderCount");
  const p = Math.max(0, Number(prodCount) || 0);
  const pending = ordersCache.filter(o => String(o?.status || "").toUpperCase() === "PENDING").length;
  const o = pending > 0 ? pending : Math.max(0, Number(orderCount) || 0);
  if (pEl) {
    pEl.textContent = p > 99 ? "99+" : String(p);
    pEl.hidden = p <= 0;
  }
  if (oEl) {
    oEl.textContent = o > 99 ? "99+" : String(o);
    oEl.hidden = o <= 0;
    oEl.classList.toggle("is-alert", pending > 0);
  }
}

function getActiveShop() {
  return selectedShopId ? (shopsCache.find(s => s.id === selectedShopId) || null) : null;
}

function isSelectedShopLocked() {
  const active = getActiveShop();
  return Boolean(active && !isShopApproved(active));
}

function guardApprovedAction(showAlert = true) {
  if (!isSelectedShopLocked()) return true;
  if (showAlert) showMsg(SHOP_LOCKED_ERROR, "error", true);
  return false;
}

function renderApprovalLock(shop) {
  const card = $("#smPendingApprovalLock");
  const locked = Boolean(shop && !isShopApproved(shop));
  document.body.classList.toggle("is-shop-locked", locked);
  if (!card) return;
  card.hidden = !locked;
  if (!locked) return;

  const st = String(shop.status || "PENDING_ADMIN").toUpperCase();
  const isRejected = st === "REJECTED";
  const ring = $("#smLockIconRing");
  const pill = $("#smLockStatusPill");
  const title = $("#smLockTitle");
  const meta = $("#smLockShopMeta");
  const msg = $("#smLockMsg");
  const note = $("#smLockNote");
  const step2Text = $("#smLockStep2Text");

  if (ring) ring.classList.toggle("is-rejected", isRejected);
  if (pill) {
    pill.textContent = isRejected ? "REJECTED / ROK DI GAYI" : "PENDING APPROVAL";
    pill.classList.toggle("is-rejected", isRejected);
  }
  if (title) {
    title.textContent = isRejected ? "Dukaan Approve Nahi Hui" : "Admin Approval Ka Intezar Hai";
  }
  if (meta) {
    meta.textContent = `${shop.name || "Meri Dukaan"} · ${shop.city || "Pakistan"}${shop.area ? ` (${shop.area})` : ""}`;
  }
  if (msg) {
    msg.textContent = isRejected
      ? "Aap ki dukaan ki darkhwast abhi approve nahi hui. Jab tak Admin review karke approve na kare, dashboard lock rahega aur koi activity nahi ho sakti."
      : "Aap ki dukaan ki darkhwast Admin ko mil gayi hai. Security aur quality check ke baad jab Admin approve karega, tab aap ka mukammal dashboard khul jayega — is se pehle koi activity nahi ho sakti.";
  }
  const rejectReason = String(shop.rejectionReason || shop.adminNote || "").trim();
  if (note) {
    note.hidden = !rejectReason;
    note.textContent = rejectReason ? `Admin Note: ${rejectReason}` : "";
  }
  if (step2Text) {
    step2Text.textContent = isRejected
      ? "Admin review / approval ka intezar hai (Contact ya Feedback se rabta karein)"
      : "Admin aap ki dukaan check aur approve kar raha hai";
  }
}

function setDashTab(tab) {
  const active = getActiveShop();
  const hasShop = Boolean(active);
  const locked = Boolean(active && !isShopApproved(active));
  activeDashTab = hasShop ? tab : "settings";
  const isCreateMode = !hasShop;

  renderApprovalLock(active);
  document.body.classList.toggle("is-shop-create", isCreateMode);
  document.body.classList.toggle("is-shop-dash-active", Boolean(hasShop && !locked));
  document.body.classList.toggle("is-meri-dukaan", Boolean(hasShop && !locked && activeDashTab === "overview"));
  if ($("#smShopBottomBar")) $("#smShopBottomBar").hidden = !hasShop || locked;

  if (locked) {
    if ($("#smStoreHeader")) $("#smStoreHeader").hidden = true;
    if ($("#smSubNav")) $("#smSubNav").hidden = true;
    if ($("#smOverviewSection")) $("#smOverviewSection").hidden = true;
    if ($("#smProductsCard")) $("#smProductsCard").hidden = true;
    if ($("#smOrdersSection")) $("#smOrdersSection").hidden = true;
    if ($("#smRatingsSection")) $("#smRatingsSection").hidden = true;
    if ($("#smDealsSection")) $("#smDealsSection").hidden = true;
    if ($("#smSettingsSection")) $("#smSettingsSection").hidden = true;
    if ($("#smShopSelector")) $("#smShopSelector").hidden = shopsCache.length <= 1;
    return;
  }

  document.querySelectorAll("[data-sm-tab]").forEach(btn => {
    btn.classList.toggle("is-active", btn.getAttribute("data-sm-tab") === activeDashTab);
  });
  if ($("#smOverviewSection")) $("#smOverviewSection").hidden = !(hasShop && activeDashTab === "overview");
  if ($("#smProductsCard")) $("#smProductsCard").hidden = !(hasShop && activeDashTab === "products");
  if ($("#smOrdersSection")) $("#smOrdersSection").hidden = !(hasShop && activeDashTab === "orders");
  if ($("#smRatingsSection")) $("#smRatingsSection").hidden = !(hasShop && activeDashTab === "ratings");
  if ($("#smDealsSection")) $("#smDealsSection").hidden = !(hasShop && activeDashTab === "deals");
  if ($("#smSettingsSection")) $("#smSettingsSection").hidden = !(activeDashTab === "settings" || !hasShop);
  if ($("#scCreateHead")) $("#scCreateHead").hidden = !isCreateMode;
  if ($("#smEditHead")) $("#smEditHead").hidden = isCreateMode;
  if ($("#scEditOnlyFields")) $("#scEditOnlyFields").hidden = isCreateMode;
  if ($("#scSoftTip")) $("#scSoftTip").hidden = !isCreateMode;
  if ($("#scBenefits")) $("#scBenefits").hidden = !isCreateMode;
  if ($("#smShopRefWrap")) $("#smShopRefWrap").hidden = !isCreateMode;
  if ($("#smShopSelector")) $("#smShopSelector").hidden = isCreateMode || shopsCache.length <= 1;
}

function renderShopGiftBanner(shop) {
  const mount = $("#smGiftBannerMount");
  if (!mount) return;
  const st = String(shop?.status || "").toUpperCase();
  if (!shop || st !== "APPROVED") {
    mount.replaceChildren();
    return;
  }
  const key = `wm_gift_shop_${shop.id}`;
  try {
    if (localStorage.getItem(key) === "1") {
      mount.replaceChildren();
      return;
    }
  } catch { /* ignore */ }
  const giftSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  giftSvg.setAttribute("viewBox", "0 0 24 24");
  giftSvg.setAttribute("fill", "none");
  giftSvg.setAttribute("stroke", "currentColor");
  giftSvg.setAttribute("stroke-width", "2");
  giftSvg.setAttribute("stroke-linecap", "round");
  giftSvg.setAttribute("stroke-linejoin", "round");
  giftSvg.innerHTML = '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/>';
  const perks = ["Rs. 0 Commission", "Direct COD & Online Orders", "Live Analytics Dashboard", "Today’s Deal Promotion"];
  mount.replaceChildren(
    h("div", { class: "wm-gift-banner", role: "status" },
      h("div", { class: "wm-gift-main" },
        h("div", { class: "wm-gift-icon", "aria-hidden": "true" }, giftSvg),
        h("div", { class: "wm-gift-copy" },
          h("span", { class: "wm-gift-kicker", text: "Congratulations · Shop Approved Gift" }),
          h("h3", { text: `Mubarak ho! "${shop.name}" ab Wapas Mila par LIVE hai` }),
          h("p", { text: "Aapka verified seller badge aur free zero-commission online store unlock ho chuka hai. Ab products add karein, direct orders receive karein aur weekly analytics track karein." }),
          h("div", { class: "wm-gift-perks" }, ...perks.map(p => h("span", { class: "wm-gift-perk", text: p })))
        )
      ),
      h("button", { type: "button", class: "wm-gift-close", onclick: () => {
        try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
        mount.replaceChildren();
      } }, "Got it ✓")
    )
  );
}

function renderStoreHeader(shop) {
  const head = $("#smStoreHeader");
  const nav = $("#smSubNav");
  if (!shop || !isShopApproved(shop)) {
    if (head) head.hidden = true;
    if (nav) nav.hidden = true;
    renderShopGiftBanner(null);
    return;
  }
  if (head) head.hidden = false;
  if (nav) nav.hidden = false;

  const coverBar = $("#smHeaderCoverBar");
  const coverImg = $("#smHeaderCoverImg");
  const coverSrc = safeSrc(shop.coverUrl);
  if (coverBar && coverImg && head) {
    if (coverSrc) {
      coverImg.src = coverSrc;
      coverBar.hidden = false;
      head.classList.add("has-cover");
    } else {
      coverBar.hidden = true;
      coverImg.removeAttribute("src");
      head.classList.remove("has-cover");
    }
  }

  const avatar = $("#smHeaderAvatar");
  if (avatar) {
    const logoSrc = safeSrc(shop.logoUrl);
    avatar.classList.toggle("has-logo", Boolean(logoSrc));
    avatar.replaceChildren(
      logoSrc
        ? h("img", { src: logoSrc, alt: `${shop.name} logo` })
        : document.createTextNode(String(shop.name || "S").slice(0, 1).toUpperCase())
    );
  }
  if ($("#smHeaderShopName")) $("#smHeaderShopName").textContent = shop.name;
  const chip = $("#smHeaderStatusChip");
  if (chip) {
    const st = String(shop.status || "PENDING_ADMIN").toUpperCase();
    chip.textContent = st === "APPROVED" ? "LIVE & VERIFIED" : st === "REJECTED" ? "NEEDS UPDATE" : "PENDING APPROVAL";
    chip.className = `wm-sm-status-chip${st === "APPROVED" ? "" : st === "REJECTED" ? " is-rejected" : " is-pending"}`;
  }
  const avg = analyticsCache?.ratings?.avgRating ?? shop.ratingAvg ?? 0;
  const revCount = analyticsCache?.ratings?.totalReviews ?? shop.ratingCount ?? 0;
  if ($("#smHeaderRating")) $("#smHeaderRating").textContent = `★ ${Number(avg).toFixed(1)} (${revCount})`;
  if ($("#smNavRatingCount")) $("#smNavRatingCount").textContent = Number(avg).toFixed(1);
  const prodCnt = productsCache.length || shop.productCount || 0;
  const orderCnt = ordersCache.length || analyticsCache?.summary?.totalOrders || 0;
  if ($("#smNavProdCount")) $("#smNavProdCount").textContent = String(prodCnt);
  if ($("#smNavOrderCount")) $("#smNavOrderCount").textContent = String(orderCnt);
  syncShopBottomNavCounts(prodCnt, orderCnt);
  if ($("#smHeaderShopMeta")) {
    $("#smHeaderShopMeta").textContent = `${shop.city}${shop.area ? ` (${shop.area})` : ""} · ${shop.category} · ${shop.planTier || "FREE"} plan`;
  }
  if ($("#smViewLiveBtn")) $("#smViewLiveBtn").href = `shops.html?shop=${encodeURIComponent(shop.id)}`;
  renderShopGiftBanner(shop);
}

// ---------- Analytics & Ratings Rendering ----------
function renderWeeklyChart() {
  const wrap = $("#smWeeklyChart");
  if (!wrap) return;
  const days = analyticsCache?.weekly?.days || [];
  if (!days.length) {
    wrap.replaceChildren(h("p", { class: "hint" }, "No orders in the past 7 days yet."));
    return;
  }
  const metric = chartMode === "revenue" ? "revenue" : "orders";
  if ($("#smChartSubtitle")) {
    $("#smChartSubtitle").textContent = metric === "revenue"
      ? "Daily sales revenue (PKR) across the past 7 days (PKT)"
      : "Daily orders count across the past 7 days (PKT)";
  }
  const maxVal = Math.max(1, ...days.map(d => Number(d[metric]) || 0));
  wrap.replaceChildren(...days.map((d, idx) => {
    const val = Number(d[metric]) || 0;
    const pct = val === 0 ? 3 : Math.max(10, Math.round((val / maxVal) * 100));
    const displayVal = metric === "revenue" ? (val ? fmtShortRs(val) : "0") : String(val);
    return h("div", { class: `wm-bar-col${idx === days.length - 1 ? " is-today" : ""}`, title: `${d.label} (${d.dateKey}): ${d.orders} orders · ${fmtPkr(d.revenue)}` },
      h("span", { class: "wm-bar-val", text: displayVal }),
      h("div", { class: "wm-bar-track" },
        h("div", { class: "wm-bar-fill", style: `height:${pct}%` })
      ),
      h("span", { class: "wm-bar-label", text: d.label })
    );
  }));
}

function renderAnalyticsDashboard() {
  const a = analyticsCache || {
    today: { orders: 0, revenue: 0 },
    weekly: { orders: 0, revenue: 0, days: [] },
    summary: { totalOrders: 0, totalRevenue: 0, pendingOrders: 0, confirmedOrders: 0, shippedOrders: 0, deliveredOrders: 0, cancelledOrders: 0, totalProducts: productsCache.length, inStockProducts: productsCache.filter(p => p.stockStatus !== "OUT_OF_STOCK").length, outOfStockProducts: productsCache.filter(p => p.stockStatus === "OUT_OF_STOCK").length },
    ratings: { avgRating: 0, totalReviews: 0, distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }, recentReviews: [] }
  };

  if ($("#kpiTodayOrders")) $("#kpiTodayOrders").textContent = String(a.today.orders || 0);
  if ($("#kpiTodayRevenue")) $("#kpiTodayRevenue").textContent = `${fmtPkr(a.today.revenue)} today`;
  if ($("#kpiWeekOrders")) $("#kpiWeekOrders").textContent = String(a.weekly.orders || 0);
  if ($("#kpiWeekRevenue")) $("#kpiWeekRevenue").textContent = `${fmtPkr(a.weekly.revenue)} sales`;
  if ($("#kpiPendingOrders")) $("#kpiPendingOrders").textContent = String(a.summary.pendingOrders || 0);
  if ($("#kpiDeliveredOrders")) $("#kpiDeliveredOrders").textContent = String(a.summary.deliveredOrders || 0);
  if ($("#kpiTotalRevenue")) $("#kpiTotalRevenue").textContent = `${fmtPkr(a.summary.totalRevenue)} total sales`;
  if ($("#kpiTotalProducts")) $("#kpiTotalProducts").textContent = String(a.summary.totalProducts ?? productsCache.length);
  if ($("#kpiStockSplit")) $("#kpiStockSplit").textContent = `${a.summary.inStockProducts || 0} in stock · ${a.summary.outOfStockProducts || 0} out`;
  if ($("#kpiAvgRating")) $("#kpiAvgRating").textContent = a.ratings.totalReviews ? `${Number(a.ratings.avgRating).toFixed(1)} ★` : "New";
  if ($("#kpiReviewCount")) $("#kpiReviewCount").textContent = `${a.ratings.totalReviews || 0} customer review${a.ratings.totalReviews === 1 ? "" : "s"}`;

  renderWeeklyChart();

  const pipe = $("#smPipelineList");
  if ($("#smPipelineTotal")) $("#smPipelineTotal").textContent = `${a.summary.totalOrders || 0} total orders received`;
  if (pipe) {
    const rows = [
      ["Pending Confirmation", a.summary.pendingOrders || 0],
      ["Confirmed", a.summary.confirmedOrders || 0],
      ["Shipped / On Way", a.summary.shippedOrders || 0],
      ["Delivered", a.summary.deliveredOrders || 0],
      ["Cancelled", a.summary.cancelledOrders || 0]
    ];
    pipe.replaceChildren(...rows.map(([label, count]) =>
      h("div", { class: "wm-pipeline-row" },
        h("span", { text: label }),
        h("strong", { text: String(count) })
      )
    ));
  }

  // Recent Orders Preview
  const rec = $("#smRecentOrdersList");
  if (rec) {
    const latest = ordersCache.slice(0, 3);
    if (!latest.length) {
      rec.replaceChildren(h("p", { class: "hint" }, "No orders yet. Share your store link on WhatsApp to start receiving direct orders."));
    } else {
      rec.replaceChildren(...latest.map(order =>
        h("article", { class: "wm-order-card" },
          h("div", { class: "wm-order-head" },
            h("strong", { text: `${order.orderCode} · ${order.productTitle} × ${order.quantity}` }),
            h("span", { class: "wm-shop-meta-quiet", text: `${order.status || "PENDING"} · ${fmtPkr(order.totalAmount)}` })
          ),
          h("p", { class: "wm-shop-desc", text: `${order.buyerName} (${order.city}) · ${payLabel(order.paymentMethod)}` })
        )
      ));
    }
  }

  // Ratings Dashboard
  const avg = Number(a.ratings.avgRating) || 0;
  const totalRev = Number(a.ratings.totalReviews) || 0;
  if ($("#smRatingBig")) $("#smRatingBig").textContent = avg.toFixed(1);
  if ($("#smRatingStars")) $("#smRatingStars").textContent = starString(avg);
  if ($("#smRatingTotalLabel")) $("#smRatingTotalLabel").textContent = `${totalRev} review${totalRev === 1 ? "" : "s"}`;

  const bars = $("#smRatingBars");
  if (bars) {
    const dist = a.ratings.distribution || {};
    bars.replaceChildren(...[5, 4, 3, 2, 1].map(star => {
      const count = Number(dist[star]) || 0;
      const pct = totalRev > 0 ? Math.round((count / totalRev) * 100) : 0;
      return h("div", { class: "wm-rating-bar-row" },
        h("span", { text: `${star} ★` }),
        h("div", { class: "wm-rtrack" }, h("div", { class: "wm-rfill", style: `width:${pct}%` })),
        h("span", { text: String(count), style: "text-align:right;font-variant-numeric:tabular-nums" })
      );
    }));
  }

  const revList = $("#smReviewsList");
  if (revList) {
    const reviews = a.ratings.recentReviews || [];
    if (!reviews.length) {
      revList.replaceChildren(h("p", { class: "wm-mkt-empty" }, "No customer reviews yet. Once your shop is live, buyers can rate your store from Buy & Shop."));
    } else {
      revList.replaceChildren(...reviews.map(r =>
        h("article", { class: "wm-review-card" },
          h("div", { class: "wm-review-head" },
            h("strong", { text: r.reviewerName || "Verified Buyer" }),
            h("span", { class: "wm-review-stars", text: starString(r.stars) })
          ),
          r.comment ? h("p", { text: r.comment }) : h("p", { class: "hint", text: "Rated without written comment." })
        )
      ));
    }
  }

  const activeShop = shopsCache.find(s => s.id === selectedShopId);
  if (activeShop) renderStoreHeader(activeShop);
  renderMeriDukaanDashboard();
}

// ---------- Meri Dukaan Photo-Matched Dashboard ----------
function fmtRsSpace(n) {
  return `Rs ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
}

function getPktDateKey(ms = Date.now()) {
  const pkt = new Date(ms + 5 * 3600 * 1000);
  return `${pkt.getUTCFullYear()}-${String(pkt.getUTCMonth() + 1).padStart(2, "0")}-${String(pkt.getUTCDate()).padStart(2, "0")}`;
}

function computeSalesMetrics() {
  const todayKey = getPktDateKey(Date.now());
  const yestKey = getPktDateKey(Date.now() - 24 * 3600 * 1000);
  const monthPrefix = todayKey.slice(0, 7);
  let todaySales = 0;
  let yestSales = 0;
  let todayOrders = 0;
  let monthSales = 0;

  for (const o of ordersCache) {
    const st = String(o.status || "PENDING").toUpperCase();
    if (st === "CANCELLED" || st === "RETURNED") continue;
    const amt = Number(o.totalAmount) || 0;
    const key = getPktDateKey(Number(o.createdAt) || Date.now());
    if (key === todayKey) {
      todaySales += amt;
      todayOrders += 1;
    } else if (key === yestKey) {
      yestSales += amt;
    }
    if (key.startsWith(monthPrefix)) monthSales += amt;
  }

  if (analyticsCache?.today) {
    const aRev = Number(analyticsCache.today.revenue) || 0;
    const aOrd = Number(analyticsCache.today.orders) || 0;
    if (aRev > todaySales) todaySales = aRev;
    if (aOrd > todayOrders) todayOrders = aOrd;
  }
  if (analyticsCache?.summary) {
    const totRev = Number(analyticsCache.summary.totalRevenue) || 0;
    if (monthSales === 0 && totRev > 0) monthSales = totRev;
  }

  let deltaPct = 0;
  let deltaUp = true;
  if (yestSales > 0) {
    deltaPct = Math.round(((todaySales - yestSales) / yestSales) * 100);
    deltaUp = deltaPct >= 0;
  } else if (todaySales > 0) {
    deltaPct = 100;
    deltaUp = true;
  }
  return { todaySales, todayOrders, monthSales, deltaPct, deltaUp };
}

function setMdProgress(pct, label, show = true) {
  const wrap = $("#mdProgressWrap");
  if (!wrap) return;
  wrap.hidden = !show;
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if ($("#mdProgressFill")) $("#mdProgressFill").style.width = `${clamped}%`;
  if ($("#mdProgressPct")) $("#mdProgressPct").textContent = `${clamped}%`;
  if (label && $("#mdProgressLabel")) $("#mdProgressLabel").textContent = label;
}

function setMdQuickMsg(text, kind = "success") {
  const el = $("#mdQuickMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "info" ? "alert-info" : "alert-success"}`;
  el.textContent = text;
}

function setAiPhotoSelection(pick) {
  aiPhotoState.pick = pick === "original" ? "original" : "clean";
  $("#mdPickOrigBtn")?.classList.toggle("is-selected", aiPhotoState.pick === "original");
  $("#mdPickCleanBtn")?.classList.toggle("is-selected", aiPhotoState.pick === "clean");
  syncMdPhotoSlotsUI();
}

function syncMdOpenState(isOpen) {
  const toggle = $("#mdOpenToggle");
  const label = $("#mdOpenLabel");
  const trackText = toggle?.parentElement?.querySelector(".md-toggle-track b");
  if (toggle) toggle.checked = Boolean(isOpen);
  if (label) {
    label.replaceChildren(
      h("i", { "aria-hidden": "true" }),
      document.createTextNode(isOpen ? " Dukaan Khuli hai" : " Dukaan Band hai")
    );
    label.classList.toggle("is-closed", !isOpen);
  }
  if (trackText) trackText.textContent = isOpen ? "ON" : "OFF";
}

function openQuickEditDialog(prod) {
  const dlg = $("#smQuickEditDialog");
  if (!dlg || !prod) return;
  $("#mdEditProdId").value = prod.id;
  $("#mdEditProdName").textContent = prod.title || "Product";
  $("#mdEditPrice").value = String(Math.max(1, Math.round(Number(prod.price) || 0)));
  $("#mdEditStock").value = String(prod.stockCount !== undefined && prod.stockCount !== null ? Math.max(0, Math.round(Number(prod.stockCount) || 0)) : (prod.stockStatus === "OUT_OF_STOCK" ? 0 : 10));
  dlg.showModal();
  $("#mdEditPrice").focus();
}

function renderMeriDukaanDashboard() {
  const shop = shopsCache.find(s => s.id === selectedShopId);
  if (!shop) return;

  const logoWrap = $("#mdShopLogo");
  if (logoWrap) {
    const logoSrc = safeSrc(shop.logoUrl);
    if (logoSrc) {
      logoWrap.replaceChildren(h("img", { src: logoSrc, alt: `${shop.name} logo` }));
      logoWrap.classList.add("has-img");
    } else {
      logoWrap.textContent = "🏪";
      logoWrap.classList.remove("has-img");
    }
  }
  if ($("#mdShopName")) $("#mdShopName").textContent = shop.name || "Meri Dukaan";
  if ($("#mdShopCity")) $("#mdShopCity").textContent = `📍 ${shop.city || "Pakistan"}`;
  syncMdOpenState(shop.isOpen !== false);

  const m = computeSalesMetrics();
  if ($("#mdTodaySales")) $("#mdTodaySales").textContent = fmtRsSpace(m.todaySales);
  const deltaEl = $("#mdSalesDelta");
  if (deltaEl) {
    deltaEl.textContent = `${m.deltaUp ? "▲" : "▼"} ${Math.abs(m.deltaPct)}%`;
    deltaEl.classList.toggle("is-down", !m.deltaUp);
  }
  if ($("#mdTodayOrders")) $("#mdTodayOrders").textContent = String(m.todayOrders);
  if ($("#mdMonthSales")) $("#mdMonthSales").textContent = fmtRsSpace(m.monthSales);

  // Set default category once if user hasn't picked a photo or changed it manually
  const catSel = $("#mdProdCategory");
  if (catSel && !aiPhotoState.origDataUrl && !mdCategoryManuallySet && !$("#mdProdTitle")?.value.trim() && shop.category) {
    const hasOpt = [...catSel.options].some(o => o.value === shop.category);
    if (hasOpt) catSel.value = shop.category;
  }
  syncMdPhotoSlotsUI();
  renderMdSpecsIfChanged();

  // Mere Product list (compact photo-matched rows)
  const list = $("#mdProdsList");
  if (list) {
    const visible = productsCache.slice(0, 6);
    if (!visible.length) {
      list.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Abhi koi product nahi hai. Upar se Photo Kheecho ya Gallery Se Lo."));
    } else {
      list.replaceChildren(...visible.map(prod => {
        const src = safeSrc(prod.imageUrl);
        const galleryCount = getProductGalleryUrls(prod).length;
        const specLine = buildCompactSpecBadgeText(prod.specs, prod.category, prod.title);
        const stockNum = prod.stockCount !== undefined && prod.stockCount !== null
          ? Math.max(0, Math.round(Number(prod.stockCount) || 0))
          : (prod.stockStatus === "OUT_OF_STOCK" ? 0 : 1);
        const stockLabel = prod.stockStatus === "OUT_OF_STOCK" || stockNum === 0
          ? "Stock 0"
          : (prod.stockCount !== undefined && prod.stockCount !== null ? `Stock ${stockNum}` : "In Stock");
        const metaParts = [`Rate ${fmtRsSpace(prod.price)}`, stockLabel];
        if (galleryCount > 1) metaParts.push(`${galleryCount} photos`);
        if (specLine) metaParts.push(specLine);
        return h("div", { class: "md-prod-row" },
          h("div", { class: "md-prod-thumb" },
            src
              ? h("img", { src, alt: prod.title || "Product", loading: "lazy" })
              : h("span", { text: String(prod.title || "P").slice(0, 1).toUpperCase() })
          ),
          h("div", { class: "md-prod-copy" },
            h("strong", { text: prod.title || "Product" }),
            h("span", { text: metaParts.join(" • ") })
          ),
          h("button", {
            type: "button",
            class: "md-rate-btn",
            onclick: () => openQuickEditDialog(prod)
          }, "✎ Rate Badlo")
        );
      }));
    }
  }

  // Naya Order Aaya Hai card (newest PENDING order)
  const orderCard = $("#mdNewOrderCard");
  if (orderCard) {
    const pending = ordersCache.find(o => String(o.status || "PENDING").toUpperCase() === "PENDING");
    if (!pending) {
      orderCard.hidden = true;
      newestPendingOrderId = "";
    } else {
      newestPendingOrderId = pending.id;
      orderCard.hidden = false;
      const qty = Math.max(1, Number(pending.quantity) || 1);
      if ($("#mdNewOrderSummary")) {
        $("#mdNewOrderSummary").textContent = `${pending.productTitle || "Product"} × ${qty}${pending.buyerName ? ` · ${pending.buyerName}` : ""}`;
      }
      if ($("#mdNewOrderMeta")) {
        $("#mdNewOrderMeta").textContent = `${fmtRsSpace(pending.totalAmount)}${pending.city ? ` • ${pending.city}` : ""}`;
      }
    }
  }
}

async function handleAiPhotoFile(fileOrBlob, fileName = "") {
  if (!fileOrBlob || aiPhotoState.busy) return;
  aiPhotoState.busy = true;
  setMdQuickMsg("");
  setMdProgress(10, "Photo choti ho rahi hai...", true);
  try {
    const result = await processProductPhoto(fileOrBlob, {
      maxSide: 920,
      onProgress: (pct, msg) => setMdProgress(pct, msg, true)
    });
    aiPhotoState.origDataUrl = result.originalDataUrl;
    aiPhotoState.cleanDataUrl = result.cleanedDataUrl;
    if ($("#mdOrigPreview")) $("#mdOrigPreview").src = result.originalDataUrl;
    if ($("#mdCleanPreview")) $("#mdCleanPreview").src = result.cleanedDataUrl;
    if ($("#mdCompareWrap")) $("#mdCompareWrap").hidden = false;
    setAiPhotoSelection("clean");
    setMdProgress(82, "AI packet se naam parh raha hai...", true);

    const activeShop = shopsCache.find(s => s.id === selectedShopId);
    const details = await detectProductDetails(
      result.cleanedDataUrl,
      fileName || fileOrBlob.name || "",
      activeShop?.category || "Grocery & General"
    );

    const titleInput = $("#mdProdTitle");
    if (titleInput && details.title && (!titleInput.value.trim() || titleInput.value.trim() === aiPhotoState.lastAutoTitle)) {
      titleInput.value = details.title;
      aiPhotoState.lastAutoTitle = details.title;
    }
    const catSel = $("#mdProdCategory");
    if (catSel && details.category) {
      const hasOpt = [...catSel.options].some(o => o.value === details.category);
      if (hasOpt) catSel.value = details.category;
    }
    mdCategoryManuallySet = false;
    autoSyncSpecsForForm("md", true);
    if ($("#mdOcrHint")) {
      $("#mdOcrHint").textContent = details.ocrMatched
        ? "(packet parh liya — zaroorat ho to badal lo)"
        : "(galat ho to badal lo)";
    }
    setMdProgress(100, "Photo tayyar hai! Ab sirf Rate aur Stock likho.", true);
    setTimeout(() => {
      if (!aiPhotoState.busy) setMdProgress(0, "", false);
    }, 1800);
    $("#mdProdPrice")?.focus();
  } catch (err) {
    setMdProgress(0, "", false);
    setMdQuickMsg(err.message || "Photo saaf nahi ho saki. Dobara try karein.", "error");
  } finally {
    aiPhotoState.busy = false;
  }
}

async function stopCameraStream() {
  if (camStream) {
    for (const track of camStream.getTracks()) {
      try { track.stop(); } catch { /* ignore */ }
    }
    camStream = null;
  }
  const vid = $("#mdCamVideo");
  if (vid) vid.srcObject = null;
}

async function startCameraStream() {
  const errEl = $("#mdCamError");
  const vid = $("#mdCamVideo");
  await stopCameraStream();
  if (errEl) errEl.hidden = true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    if (errEl) {
      errEl.textContent = "Is browser me live camera nahi mila. Neeche Gallery button se photo lo.";
      errEl.hidden = false;
    }
    return;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: camFacing }, width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false
    });
    if (vid) {
      vid.srcObject = camStream;
      await vid.play().catch(() => {});
    }
  } catch {
    if (errEl) {
      errEl.textContent = "Camera ki ijazat band hai. Browser settings me Allow karein ya Gallery se photo lo.";
      errEl.hidden = false;
    }
  }
}

function postJsonWithUploadProgress(path, payload, token, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.min(96, Math.round((e.loaded / e.total) * 100)));
      }
    };
    xhr.onload = () => {
      let data = {};
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch { data = {}; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else {
        const err = new Error(data.error || `Upload failed (${xhr.status}).`);
        err.status = xhr.status;
        err.code = data.code || "";
        reject(err);
      }
    };
    xhr.onerror = () => reject(new Error("Internet error — dobara try karein."));
    xhr.send(JSON.stringify(payload));
  });
}

async function handleMdOrderDecision(nextStatus) {
  if (!newestPendingOrderId) return;
  const acceptBtn = $("#mdAcceptOrderBtn");
  const rejectBtn = $("#mdRejectOrderBtn");
  if (acceptBtn) acceptBtn.disabled = true;
  if (rejectBtn) rejectBtn.disabled = true;
  try {
    const data = await apiAuth(`/api/orders/${encodeURIComponent(newestPendingOrderId)}/status`, "POST", { status: nextStatus });
    const idx = ordersCache.findIndex(o => o.id === newestPendingOrderId);
    if (idx >= 0 && data.order) ordersCache[idx] = { ...ordersCache[idx], ...data.order };
    renderOrders();
    renderMeriDukaanDashboard();
    loadAnalytics(selectedShopId);
    showMsg(nextStatus === "CONFIRMED" ? "Order qabool ho gaya ✓" : "Order mana kar diya gaya.", "success");
  } catch (err) {
    showMsg(err.message || "Order update nahi ho saka.", "error", true);
  } finally {
    if (acceptBtn) acceptBtn.disabled = false;
    if (rejectBtn) rejectBtn.disabled = false;
  }
}

async function loadAnalytics(shopId) {
  if (!shopId) return;
  try {
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(shopId)}/analytics`);
    analyticsCache = data;
    renderAnalyticsDashboard();
  } catch {
    renderAnalyticsDashboard();
  }
}

// ---------- Form Fill & Reset ----------
function fillShopForm(shop) {
  const isNew = !shop;
  shopCoverDataUrl = "";
  shopRemoveCover = false;
  showFormMsg("");
  setPayErr("");
  if ($("#smShopCoverInput")) $("#smShopCoverInput").value = "";
  if ($("#smShopFormTitle")) $("#smShopFormTitle").textContent = isNew ? "Dukaan Banao" : `Dukaan ki Setting: ${shop.name}`;
  if ($("#smShopStatusLine")) {
    $("#smShopStatusLine").textContent = isNew
      ? "Sirf 4 cheezen bharo aur dukaan tayyar."
      : `${shop.status === "APPROVED" ? "Live & Verified" : "Pending Admin"} · ${shop.planTier || "FREE"} plan · Logo, timing, delivery aur payment numbers yahan badlo.`;
  }
  const saveLbl = $("#smShopSaveLabel");
  if (saveLbl) saveLbl.textContent = isNew ? "Dukaan Banao" : "Setting Save Karo";
  else if ($("#smShopSaveBtn")) $("#smShopSaveBtn").textContent = isNew ? "Dukaan Banao" : "Setting Save Karo";
  if ($("#smDeleteShopBtn")) $("#smDeleteShopBtn").hidden = isNew;
  if ($("#smShopCopyLinkBtn")) $("#smShopCopyLinkBtn").hidden = isNew;
  if ($("#smShopRefWrap")) $("#smShopRefWrap").hidden = !isNew;

  let pendingShopName = "";
  if (isNew) {
    try { pendingShopName = localStorage.getItem("wm_pending_shop_name") || ""; } catch { /* ignore */ }
  }
  if ($("#smShopName")) $("#smShopName").value = shop?.name || pendingShopName || "";
  const catVal = shop?.category || "Grocery & General";
  if ($("#smShopCategory")) $("#smShopCategory").value = catVal;
  if ($("#smShopCustomCategory")) $("#smShopCustomCategory").value = shop?.customCategory || "";
  syncCategoryPills(catVal);
  if ($("#smShopCity")) $("#smShopCity").value = shop?.city || "";
  if ($("#smShopArea")) $("#smShopArea").value = shop?.area || "";
  shopPinnedLocation = normalizeDeliveryLocation(shop?.shopLocation || null);
  syncShopPinUI(shopPinnedLocation ? "ready" : "idle");
  if ($("#smShopWhatsapp")) $("#smShopWhatsapp").value = shop?.whatsapp || "";
  if ($("#smShopTiming")) $("#smShopTiming").value = shop?.timing || "9:00 AM – 9:00 PM";
  if ($("#smShopDesc")) $("#smShopDesc").value = shop?.description || "";
  if ($("#smShopReferral")) $("#smShopReferral").value = "";
  if ($("#smShopDeliveryFee")) $("#smShopDeliveryFee").value = shop?.deliveryFee !== undefined && shop?.deliveryFee !== null ? String(shop.deliveryFee) : "150";
  if ($("#smShopFreeDeliveryMin")) $("#smShopFreeDeliveryMin").value = shop?.freeDeliveryMin !== undefined && shop?.freeDeliveryMin !== null ? String(shop.freeDeliveryMin) : "3000";

  editingPayAccountId = "";
  if ($("#scPayAddBtn")) $("#scPayAddBtn").textContent = "+ Add";
  shopPayAccounts = hydratePaymentAccountsFromShop(shop || {});
  if ($("#scPayNumber")) $("#scPayNumber").value = "";
  if ($("#scPayTitle")) $("#scPayTitle").value = "";
  if ($("#scPayBankName")) $("#scPayBankName").value = "";
  selectPayProvider("EASYPAISA");
  setPayDrawerOpen(shopPayAccounts.length > 0);
  renderPaymentAccountsList();

  quickLogoDataUrl = "";
  if ($("#scQuickLogoInput")) $("#scQuickLogoInput").value = "";
  syncQuickLogoPreview(shop?.logoUrl || "");
  syncQuickCheckmarks();

  // Logo Studio reset
  resetLogoStudio(shop?.logoUrl || "");

  // Cover preview
  const prev = $("#smShopCoverPreview");
  const rem = $("#smShopCoverRemoveBtn");
  const src = safeSrc(shop?.coverUrl);
  if (src) {
    prev.src = src; prev.hidden = false; rem.hidden = false;
    $("#smShopCoverStatus").textContent = "Current cover saved. Upload new to replace.";
  } else {
    prev.hidden = true; prev.removeAttribute("src"); rem.hidden = true;
    $("#smShopCoverStatus").textContent = "Wide banner shown on your store card in Buy & Shop (auto-compressed).";
  }

  renderStoreHeader(shop);
  if (!isNew) {
    $("#smProdSectionTitle").textContent = `Products — ${shop.name}`;
    if ($("#smOrdersSectionTitle")) $("#smOrdersSectionTitle").textContent = `Customer Orders — ${shop.name}`;
    renderMyDeals();
    renderMeriDukaanDashboard();
  }
}

function renderDynamicSpecsForm(container, category, title, valuesObj, prefix) {
  if (!container) return "";
  const schema = getSpecSchemaForCategory(category, title);
  const schemaKey = `${category}::${schema.heading}`;
  const fieldNodes = schema.fields.map(field => {
    const inpId = `${prefix}Spec_${field.key}`;
    const curVal = String(valuesObj[field.key] ?? "");
    let control;
    if (field.type === "select") {
      control = h("select", {
        id: inpId,
        onchange: e => { valuesObj[field.key] = e.target.value; }
      }, ...(field.options || []).map(opt =>
        h("option", { value: opt, selected: curVal === opt }, opt || "Chunein...")
      ));
    } else {
      control = h("input", {
        id: inpId,
        type: "text",
        maxlength: "120",
        value: curVal,
        placeholder: field.placeholder || "",
        oninput: e => {
          valuesObj[field.key] = e.target.value;
          const wrap = container.querySelector(`[data-spec-presets="${field.key}"]`);
          if (wrap) {
            const activeSet = new Set(parseVariantOptions(e.target.value).map(v => v.toLowerCase()));
            wrap.querySelectorAll("button").forEach(btn => {
              btn.classList.toggle("is-active", activeSet.has((btn.dataset.chip || "").toLowerCase()));
            });
          }
        }
      });
    }

    let presetsWrap = null;
    if (Array.isArray(field.presets) && field.presets.length) {
      const activeSet = new Set(parseVariantOptions(curVal).map(v => v.toLowerCase()));
      presetsWrap = h("div", { class: "wm-spec-presets", "data-spec-presets": field.key },
        ...field.presets.map(chip =>
          h("button", {
            type: "button",
            class: `wm-spec-preset${activeSet.has(chip.toLowerCase()) ? " is-active" : ""}`,
            "data-chip": chip,
            onclick: () => {
              const nextVal = appendPresetChip(valuesObj[field.key] || "", chip);
              valuesObj[field.key] = nextVal;
              control.value = nextVal;
              const nextSet = new Set(parseVariantOptions(nextVal).map(v => v.toLowerCase()));
              presetsWrap.querySelectorAll("button").forEach(btn => {
                btn.classList.toggle("is-active", nextSet.has((btn.dataset.chip || "").toLowerCase()));
              });
            }
          }, chip)
        )
      );
    }

    return h("div", { class: `wm-spec-field${presetsWrap ? " is-wide" : ""}` },
      h("label", { for: inpId, text: field.label }),
      control,
      presetsWrap
    );
  });

  container.replaceChildren(
    h("div", { class: "wm-specs-head" },
      h("strong", { text: schema.heading }),
      h("span", { class: "wm-specs-cat-pill", text: category || "Other" })
    ),
    h("p", { class: "wm-specs-hint", text: schema.hint || "" }),
    h("div", { class: "wm-specs-grid" }, ...fieldNodes)
  );
  return schemaKey;
}

function autoSyncSpecsForForm(which, force = false) {
  const isMd = which === "md";
  const titleEl = $(isMd ? "#mdProdTitle" : "#smProdTitle");
  const catEl = $(isMd ? "#mdProdCategory" : "#smProdCategory");
  const boxEl = $(isMd ? "#mdSpecsBox" : "#smSpecsBox");
  if (!catEl || !boxEl) return;

  const title = String(titleEl?.value || "").trim();
  const activeShop = shopsCache.find(s => s.id === selectedShopId);
  const manual = isMd ? mdCategoryManuallySet : prodCategoryManuallySet;
  if (!manual && title.length >= 2) {
    const detected = detectCategoryFromTitle(title, catEl.value || activeShop?.category || "Other");
    if (detected && [...catEl.options].some(o => o.value === detected) && catEl.value !== detected) {
      catEl.value = detected;
    }
  }
  const cat = catEl.value || "Other";
  const schema = getSpecSchemaForCategory(cat, title);
  const nextKey = `${cat}::${schema.heading}`;
  const prevKey = isMd ? mdLastSchemaKey : prodLastSchemaKey;
  if (!force && nextKey === prevKey && boxEl.childElementCount > 0) return;

  const valuesObj = isMd ? mdSpecsValues : prodSpecsValues;
  const renderedKey = renderDynamicSpecsForm(boxEl, cat, title, valuesObj, isMd ? "md" : "sm");
  if (isMd) mdLastSchemaKey = renderedKey;
  else prodLastSchemaKey = renderedKey;
}

function renderMdSpecsIfChanged() {
  autoSyncSpecsForForm("md", false);
}

function syncMdPhotoSlotsUI() {
  const chosenImg = aiPhotoState.pick === "original" ? aiPhotoState.origDataUrl : aiPhotoState.cleanDataUrl;
  const s1Thumb = $("#mdSlot1Thumb");
  const s1Empty = $("#mdSlot1Empty");
  const s1Card = $("#mdSlot1Card");
  if (s1Thumb && s1Empty) {
    if (chosenImg) {
      s1Thumb.src = chosenImg;
      s1Thumb.hidden = false;
      s1Empty.hidden = true;
      s1Card?.classList.add("has-photo");
    } else {
      s1Thumb.hidden = true;
      s1Thumb.removeAttribute("src");
      s1Empty.hidden = false;
      s1Card?.classList.remove("has-photo");
    }
  }
  [0, 1].forEach(idx => {
    const slotNum = idx + 2;
    const dataUrl = mdExtraPhotos[idx] || "";
    const thumb = $(`#mdSlot${slotNum}Thumb`);
    const pick = $(`#mdSlot${slotNum}Pick`);
    const rem = $(`#mdSlot${slotNum}RemoveBtn`);
    const card = $(`#mdSlot${slotNum}Card`);
    if (!thumb || !pick || !rem) return;
    if (dataUrl) {
      thumb.src = dataUrl;
      thumb.hidden = false;
      pick.hidden = true;
      rem.hidden = false;
      card?.classList.add("has-photo");
    } else {
      thumb.hidden = true;
      thumb.removeAttribute("src");
      pick.hidden = false;
      rem.hidden = true;
      card?.classList.remove("has-photo");
    }
  });
}

function syncSmExtraPhotoSlotsUI() {
  const s1Prev = $("#smProdImgPreview");
  const s1Pick = $("#smSlot1Pick");
  const s1Card = $("#smSlot1Card");
  if (s1Prev && s1Pick) {
    const hasS1 = !s1Prev.hidden && Boolean(s1Prev.getAttribute("src"));
    s1Pick.hidden = hasS1;
    s1Card?.classList.toggle("has-photo", hasS1);
  }
  [0, 1].forEach(idx => {
    const slotNum = idx + 2;
    const slot = prodExtraImgs[idx] || { mediaId: "", url: "", dataUrl: "" };
    const src = slot.dataUrl || safeSrc(slot.url);
    const thumb = $(`#smProdImg${slotNum}Preview`);
    const pick = $(`#smSlot${slotNum}Pick`);
    const rem = $(`#smProdImg${slotNum}RemoveBtn`);
    const card = $(`#smSlot${slotNum}Card`);
    if (!thumb || !pick || !rem) return;
    if (src) {
      thumb.src = src;
      thumb.hidden = false;
      pick.hidden = true;
      rem.hidden = false;
      card?.classList.add("has-photo");
    } else {
      thumb.hidden = true;
      thumb.removeAttribute("src");
      pick.hidden = false;
      rem.hidden = true;
      card?.classList.remove("has-photo");
    }
  });
}

function resetProdForm() {
  prodImgDataUrl = "";
  prodRemoveImg = false;
  prodExtraImgs = [
    { mediaId: "", url: "", dataUrl: "" },
    { mediaId: "", url: "", dataUrl: "" }
  ];
  prodSpecsValues = {};
  prodCategoryManuallySet = false;
  prodLastSchemaKey = "";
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
  if ($("#smProdImg2Input")) $("#smProdImg2Input").value = "";
  if ($("#smProdImg3Input")) $("#smProdImg3Input").value = "";
  $("#smProdImgPreview").hidden = true;
  $("#smProdImgPreview").removeAttribute("src");
  $("#smProdImgRemoveBtn").hidden = true;
  $("#smProdImgStatus").textContent = "Photo 1 lazmi hai. Photo 2 aur 3 optional (JPG/PNG/WebP).";
  syncSmExtraPhotoSlotsUI();
  autoSyncSpecsForForm("sm", true);
}

function openProdEdit(prod) {
  setDashTab("products");
  prodImgDataUrl = "";
  prodRemoveImg = false;
  const savedExtras = Array.isArray(prod.extraImages) ? prod.extraImages : [];
  prodExtraImgs = [0, 1].map(i => {
    const ex = savedExtras[i];
    if (!ex) return { mediaId: "", url: "", dataUrl: "" };
    return {
      mediaId: String(ex.mediaId || ""),
      url: String(ex.url || ""),
      dataUrl: ""
    };
  });
  prodSpecsValues = { ...normalizeSpecsObject(prod.specs || {}) };
  prodCategoryManuallySet = true;
  prodLastSchemaKey = "";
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
  if ($("#smProdImg2Input")) $("#smProdImg2Input").value = "";
  if ($("#smProdImg3Input")) $("#smProdImg3Input").value = "";
  const prev = $("#smProdImgPreview");
  const rem = $("#smProdImgRemoveBtn");
  const src = safeSrc(prod.imageUrl);
  if (src) {
    prev.src = src; prev.hidden = false; rem.hidden = false;
    $("#smProdImgStatus").textContent = "Photo 1 saved hai. Badalne ya extra photos add karne ke liye click karo.";
  } else {
    prev.hidden = true; prev.removeAttribute("src"); rem.hidden = true;
    $("#smProdImgStatus").textContent = "Photo 1 lazmi hai. Photo 2 aur 3 optional (JPG/PNG/WebP).";
  }
  syncSmExtraPhotoSlotsUI();
  autoSyncSpecsForForm("sm", true);
  $("#smProdForm").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderShopTabs() {
  const wrap = $("#smShopSelector");
  if (!wrap) return;
  wrap.replaceChildren(...shopsCache.map(shop =>
    h("button", {
      type: "button",
      class: `wm-sm-tab-btn${shop.id === selectedShopId ? " is-active" : ""}`,
      onclick: async () => {
        selectedShopId = shop.id;
        orderStatusFilter = "ALL";
        renderShopTabs();
        fillShopForm(shop);
        setDashTab("overview");
        $("#smProdForm").hidden = true;
        resetProdForm();
        if (isShopApproved(shop)) {
          await Promise.all([loadProducts(shop.id), loadOrders(shop.id), loadAnalytics(shop.id)]);
        } else {
          productsCache = [];
          ordersCache = [];
          analyticsCache = null;
        }
      }
    }, h("span", { text: shop.name }), h("small", { text: ` · ${shop.productCount || 0}` }))
  ));
}

function renderProducts() {
  const grid = $("#smProdGrid");
  if (!grid) return;
  syncDealProductOptions();
  const active = shopsCache.find(s => s.id === selectedShopId);
  const plan = getEffectivePlanState(active);
  const cap = plan.maxProducts;
  const planLabel = plan.isProActive
    ? (plan.daysLeft ? `PRO · ${plan.daysLeft} din baqi` : "PRO plan")
    : (plan.isExpired ? "PRO Khatam · FREE" : "FREE plan");
  $("#smProdCountLabel").textContent = `${productsCache.length} / ${cap} products (${planLabel})`;
  renderProPlanBar(active, plan);
  if ($("#smNavProdCount")) $("#smNavProdCount").textContent = String(productsCache.length);
  syncShopBottomNavCounts(productsCache.length, ordersCache.length);
  renderMeriDukaanDashboard();

  const q = String($("#smProdSearchInput")?.value || "").trim().toLowerCase();
  const visible = q
    ? productsCache.filter(p => `${p.title} ${p.category} ${p.description}`.toLowerCase().includes(q))
    : productsCache;

  if (!visible.length) {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty" }, q ? "No matching products found." : "No products yet. Click \"+ Add Product\" above to add your first item."));
    return;
  }

  grid.replaceChildren(...visible.map(prod => {
    const src = safeSrc(prod.imageUrl);
    const galleryCount = getProductGalleryUrls(prod).length;
    const specLine = buildCompactSpecBadgeText(prod.specs, prod.category, prod.title);
    const thumb = src
      ? h("img", { src, alt: prod.title || "Product", loading: "lazy" })
      : h("div", { class: "wm-shop-ph-icon" }, String(prod.category || "P").slice(0, 1).toUpperCase());
    const isOut = prod.stockStatus === "OUT_OF_STOCK";
    return h("article", { class: "wm-product-card" },
      h("div", { class: "wm-product-thumb" },
        thumb,
        galleryCount > 1 ? h("span", { class: "bz-photo-cnt", text: `📷 ${galleryCount}` }) : null
      ),
      h("div", { class: "wm-product-body" },
        h("p", { class: "wm-shop-meta-quiet", text: `${prod.category || "Other"} · ${isOut ? "Out of stock" : "In stock"}` }),
        h("h3", { text: prod.title }),
        specLine ? h("p", { class: "bz-prod-specs", text: specLine }) : null,
        h("div", { class: "wm-product-price-row" },
          h("strong", { text: fmtPkr(prod.price) }),
          prod.originalPrice > prod.price ? h("span", { class: "wm-price-old", text: fmtPkr(prod.originalPrice) }) : null
        ),
        prod.resellerBonus > 0 ? h("p", { class: "wm-reseller-note", text: `Reseller bonus: Rs. ${prod.resellerBonus}` }) : null,
        prod.description ? h("p", { class: "wm-shop-desc", text: prod.description.slice(0, 90) }) : null,
        h("div", { class: "wm-product-actions" },
          h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => openProdEdit(prod) }, "Edit"),
          h("button", {
            type: "button",
            class: "btn btn-outline btn-sm",
            onclick: async e => {
              const btn = e.currentTarget;
              btn.disabled = true;
              const nextStock = isOut ? "IN_STOCK" : "OUT_OF_STOCK";
              const keepIds = Array.isArray(prod.extraImages)
                ? prod.extraImages.map(x => x.mediaId).filter(Boolean)
                : (Array.isArray(prod.extraImageMediaIds) ? prod.extraImageMediaIds : []);
              try {
                const data = await apiAuth(`/api/products/${encodeURIComponent(prod.id)}`, "PUT", {
                  title: prod.title,
                  category: prod.category,
                  price: prod.price,
                  originalPrice: prod.originalPrice || 0,
                  stockStatus: nextStock,
                  resellerBonus: prod.resellerBonus || 0,
                  description: prod.description || "",
                  specs: normalizeSpecsObject(prod.specs || {}),
                  keepExtraImageMediaIds: keepIds
                });
                const idx = productsCache.findIndex(p => p.id === prod.id);
                if (idx >= 0 && data.product) productsCache[idx] = data.product;
                renderProducts();
                loadAnalytics(selectedShopId);
                showMsg(`${prod.title} marked as ${nextStock === "IN_STOCK" ? "In Stock" : "Out of Stock"}.`);
              } catch (err) {
                showMsg(err.message, "error", true);
                btn.disabled = false;
              }
            }
          }, isOut ? "Mark In Stock" : "Mark Out"),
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
                loadAnalytics(selectedShopId);
                showMsg("Product deleted.");
              } catch (err) {
                showMsg(err.message, "error", true);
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
  if ($("#smNavOrderCount")) $("#smNavOrderCount").textContent = String(ordersCache.length);
  syncShopBottomNavCounts(productsCache.length, ordersCache.length);
  const countEl = $("#smOrdersCountLabel");
  if (countEl) {
    const pending = ordersCache.filter(o => o.status === "PENDING").length;
    countEl.textContent = ordersCache.length
      ? `${ordersCache.length} total order${ordersCache.length === 1 ? "" : "s"}${pending ? ` · ${pending} pending` : ""}`
      : "Cash on Delivery and online orders placed for this shop.";
  }

  document.querySelectorAll("[data-order-filter]").forEach(btn => {
    btn.classList.toggle("is-active", btn.getAttribute("data-order-filter") === orderStatusFilter);
  });

  const filtered = orderStatusFilter === "ALL"
    ? ordersCache
    : ordersCache.filter(o => String(o.status || "PENDING").toUpperCase() === orderStatusFilter);

  if (!filtered.length) {
    list.replaceChildren(h("p", { class: "wm-mkt-empty" }, orderStatusFilter === "ALL" ? "No customer orders yet. Share your store link on WhatsApp to receive direct orders." : `No ${orderStatusFilter.toLowerCase()} orders right now.`));
    return;
  }

  list.replaceChildren(...filtered.map(order => {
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
          loadAnalytics(selectedShopId);
          if (selectEl.value === "DELIVERED" || selectEl.value === "CANCELLED" || selectEl.value === "RETURNED") {
            loadCommissionDue(selectedShopId);
          }
          showMsg(`Order ${order.orderCode} updated to ${selectEl.value}.`);
        } catch (err) {
          showMsg(err.message, "error", true);
          saveBtn.disabled = false;
        }
      }
    }, "Update");
    const varLine = String(order.variantSummary || "").trim();
    const waText = `Assalam-o-Alaikum ${order.buyerName}! Regarding your Wapas Mila Order ${order.orderCode} (${order.productTitle}${varLine ? ` [${varLine}]` : ""} x${order.quantity}, ${fmtPkr(order.totalAmount)}).`;
    const waUrl = waBuyerHref(order.buyerPhone, waText);
    const callUrl = telHref(order.buyerPhone);
    const fullAddr = [order.address, order.area, order.city].filter(Boolean).join(", ");
    const loc = normalizeDeliveryLocation(order.deliveryLocation);
    const mapPinHref = loc ? mapsPinUrl(loc) : "";
    const directionsHref = loc ? mapsDirectionsUrl(loc) : "";
    const accText = loc ? formatLocationAccuracy(loc) : "";
    const coordsText = loc ? formatLocationCoords(loc) : "";
    return h("article", { class: "wm-order-card" },
      h("div", { class: "wm-order-head" },
        h("strong", { text: `${order.orderCode} · ${order.productTitle} × ${order.quantity}` }),
        h("span", { class: "wm-shop-meta-quiet", text: `${order.status || "PENDING"} · ${fmtPkr(order.totalAmount)}` })
      ),
      varLine ? h("p", { class: "wm-order-variant-line", text: `Chune hue options: ${varLine}` }) : null,
      h("p", { class: "wm-shop-sub", text: `Payment: ${payLabel(order.paymentMethod)}${order.paymentRef ? ` · TID/Ref: ${order.paymentRef}` : ""}${order.paymentStatus ? ` (${order.paymentStatus})` : ""}` }),
      h("p", { class: "wm-shop-desc", text: `Buyer: ${order.buyerName} (${order.buyerPhone})` }),
      h("p", { class: "wm-shop-desc", text: `Address: ${fullAddr}${order.landmark ? ` · Near: ${order.landmark}` : ""}` }),
      loc ? h("p", { class: "wm-order-loc-row" },
        h("span", { class: "wm-order-loc-badge", text: "Map Pin" }),
        h("span", { class: "wm-order-loc-meta", text: `${coordsText}${accText ? ` · ${accText}` : ""}` })
      ) : null,
      order.orderNote ? h("p", { class: "wm-shop-meta-quiet", text: `Note: ${order.orderNote}` }) : null,
      h("div", { class: "wm-order-actions" },
        selectEl,
        saveBtn,
        mapPinHref ? h("a", { class: "btn btn-outline btn-sm wm-order-map-btn", href: mapPinHref, target: "_blank", rel: "noopener noreferrer" }, "Open on Map") : null,
        directionsHref ? h("a", { class: "btn btn-outline btn-sm wm-order-map-btn", href: directionsHref, target: "_blank", rel: "noopener noreferrer" }, "Directions") : null,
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
  loadCommissionDue(shopId);
  loadPrepaidWallet(shopId);
  try {
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(shopId)}/orders`);
    ordersCache = Array.isArray(data.orders) ? data.orders : [];
    renderOrders();
    renderAnalyticsDashboard();
  } catch (err) {
    ordersCache = [];
    list.replaceChildren(h("p", { class: "alert alert-error" }, err.message || "Could not load orders."));
  }
}

function renderCommissionDue() {
  const card = $("#smCommissionDueCard");
  if (!card) return;
  const data = commissionDueCache;
  if (!data || !data.summary) {
    card.hidden = true;
    return;
  }
  const sum = data.summary;
  const settlements = Array.isArray(data.settlements) ? data.settlements : [];
  const pay = data.paymentDetails || {};
  const payNum = String(pay.number || "03017088369");
  const payDisp = String(pay.displayNumber || "0301 7088369");
  const payName = String(pay.accountName || "Salman Ghani");
  if (payNum) sadaPayCopyNumber = payNum;

  card.hidden = false;
  card.classList.toggle("has-due", sum.remainingDue > 0);
  if ($("#smCommTotalDue")) $("#smCommTotalDue").textContent = fmtPkr(sum.totalCommissionDue);
  if ($("#smCommSettled")) $("#smCommSettled").textContent = fmtPkr(sum.settledAmount);
  if ($("#smCommPendingVer")) $("#smCommPendingVer").textContent = fmtPkr(sum.pendingVerificationAmount);
  if ($("#smCommRemaining")) $("#smCommRemaining").textContent = fmtPkr(sum.remainingDue);
  if ($("#smCommPayAccount")) $("#smCommPayAccount").textContent = `SadaPay · ${payDisp} — ${payName}`;

  const sub = $("#smCommDueSub");
  if (sub) {
    if (sum.remainingDue > 0) {
      sub.textContent = `${sum.billableOrderCount} delivered reseller order${sum.billableOrderCount === 1 ? "" : "s"} par ${fmtPkr(sum.remainingDue)} Wapas Mila ke SadaPay par bhej kar TID submit karein.`;
    } else if (sum.pendingVerificationAmount > 0) {
      sub.textContent = `${fmtPkr(sum.pendingVerificationAmount)} ka TID Admin verification ke intezar mein hai.`;
    } else if (sum.totalCommissionDue > 0) {
      sub.textContent = "Shabash! Sab reseller commission payments verified aur clear hain.";
    } else {
      sub.textContent = "Abhi koi reseller commission due nahi hai. Jab reseller link se COD order delivered hoga to hisaab yahan show hoga.";
    }
  }

  const payWrap = $("#smCommPayWrap");
  if (payWrap) {
    payWrap.hidden = sum.remainingDue <= 0;
    const amtInput = $("#smCommAmount");
    if (amtInput && sum.remainingDue > 0) {
      amtInput.max = String(sum.remainingDue);
      if (!amtInput.value) amtInput.value = String(sum.remainingDue);
    }
  }

  const histWrap = $("#smCommHistoryWrap");
  if (histWrap) {
    if (!settlements.length) {
      histWrap.hidden = true;
      histWrap.replaceChildren();
    } else {
      histWrap.hidden = false;
      histWrap.replaceChildren(
        h("div", { class: "wm-comm-hist-title" }, "Payment History (TID)"),
        ...settlements.slice(0, 6).map(s => {
          const stLabel = s.status === "APPROVED" ? "Verified ✓" : s.status === "REJECTED" ? "Rejected" : "Pending Check";
          const stCls = s.status === "APPROVED" ? "is-ok" : s.status === "REJECTED" ? "is-bad" : "is-pend";
          return h("div", { class: "wm-comm-hist-row" },
            h("div", {},
              h("strong", { text: `${fmtPkr(s.amount)} · ${s.paymentMethod}` }),
              h("small", { text: `TID: ${s.tid}${s.adminNote ? ` · ${s.adminNote}` : ""}` })
            ),
            h("span", { class: `wm-comm-st ${stCls}`, text: stLabel })
          );
        })
      );
    }
  }
}

async function loadCommissionDue(shopId) {
  if (!shopId) { commissionDueCache = null; renderCommissionDue(); return; }
  try {
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(shopId)}/commission-due`);
    if (selectedShopId !== shopId) return;
    commissionDueCache = data;
    renderCommissionDue();
  } catch {
    // Keep orders UI working smoothly if due summary fails transiently
  }
}

function renderPrepaidWallet() {
  const card = $("#smPrepaidWalletCard");
  if (!card) return;
  const data = prepaidWalletCache;
  if (!data || !data.wallet) {
    card.hidden = true;
    return;
  }
  const w = data.wallet;
  const acct = data.manualAccount || {};
  const topups = Array.isArray(data.topups) ? data.topups : [];
  const claims = Array.isArray(data.onboardingClaims) ? data.onboardingClaims : [];
  const rOrders = Array.isArray(data.resellerOrders) ? data.resellerOrders : [];
  const toggleState = resolveResellerToggleState({ wallet: w, topups });

  // Sync top-level Allow Resellers unlock card in My Shop Overview
  const resCard = $("#smResellerUnlockCard");
  if (resCard) {
    resCard.hidden = false;
    const badge = $("#smResBadge");
    if (badge) {
      badge.textContent = toggleState.badgeText;
      badge.className = `pq-status ${toggleState.badgeTone}`;
    }
    if ($("#smResHelperText")) $("#smResHelperText").textContent = toggleState.helperText;
    if ($("#smResPrepaid")) $("#smResPrepaid").textContent = fmtPkr(toggleState.prepaid);
    if ($("#smResReserved")) $("#smResReserved").textContent = fmtPkr(toggleState.reserved);
    if ($("#smResSpendable")) $("#smResSpendable").textContent = fmtPkr(toggleState.spendable);

    const sw = $("#smAllowResellersSwitch");
    const swWrap = $("#smResSwitchWrap");
    const swLbl = $("#smResSwitchLabel");
    if (sw) {
      sw.checked = toggleState.isOn;
      sw.disabled = !toggleState.canToggle;
    }
    if (swWrap) swWrap.setAttribute("aria-disabled", toggleState.canToggle ? "false" : "true");
    if (swLbl) {
      swLbl.textContent = !toggleState.canToggle
        ? (toggleState.state === "pending_approval" ? "Pending" : "Locked")
        : (toggleState.isOn ? "ON" : "OFF");
    }

    const actionBtn = $("#smAllowResellersBtn");
    if (actionBtn) {
      actionBtn.textContent = toggleState.buttonText;
      actionBtn.disabled = toggleState.buttonDisabled;
      actionBtn.dataset.resAction = toggleState.buttonAction;
      actionBtn.className = `sm-res-btn ${
        toggleState.isOn ? "is-on" : toggleState.buttonDisabled ? "is-pending" : toggleState.locked ? "is-unlock" : "is-off"
      }`;
    }
  }

  // Sync deposit account info in modal
  if ($("#smDepAccountNum")) $("#smDepAccountNum").textContent = acct.displayNumber || "0301 7088369";
  if ($("#smDepAccountName")) $("#smDepAccountName").textContent = `SadaPay · ${acct.accountName || "Salman Ghani"}`;

  card.hidden = false;
  if ($("#smPrepaidBalance")) $("#smPrepaidBalance").textContent = fmtPkr(w.prepaid_balance_pkr);
  if ($("#smPrepaidReserved")) $("#smPrepaidReserved").textContent = fmtPkr(w.reserved_pkr);
  if ($("#smPrepaidSpendable")) $("#smPrepaidSpendable").textContent = fmtPkr(w.spendable_pkr);
  if ($("#smPrepaidPayAccount")) {
    $("#smPrepaidPayAccount").textContent = `SadaPay · ${acct.displayNumber || "0301 7088369"} — ${acct.accountName || "Salman Ghani"}`;
  }
  const pill = $("#smPrepaidStatusPill");
  if (pill) {
    pill.textContent = toggleState.badgeText;
    pill.className = `pq-status ${toggleState.badgeTone}`;
  }
  const sub = $("#smPrepaidSub");
  if (sub) {
    sub.textContent = toggleState.helperText;
  }
  const topupSubmit = $("#smTopupSubmitBtn");
  if (topupSubmit) {
    topupSubmit.disabled = !toggleState.canSubmitDeposit;
    topupSubmit.textContent = toggleState.canSubmitDeposit ? "Submit Top-up TID" : "Waiting for Admin Approval";
  }

  const histWrap = $("#smPrepaidHistoryWrap");
  if (histWrap) {
    const entries = [];
    for (const t of topups.slice(0, 4)) {
      const cls = t.status === "approved" ? "is-ok" : t.status === "rejected" ? "is-bad" : "is-pend";
      const lbl = t.status === "approved" ? "Approved" : t.status === "rejected" ? "Rejected" : "Pending";
      entries.push(h("div", { class: "wm-comm-hist-row" },
        h("div", {},
          h("strong", { text: `Top-up: ${fmtPkr(t.amount_pkr)} · ${t.payment_method}` }),
          h("small", { text: `TID: ${t.payment_tid}` })
        ),
        h("span", { class: `wm-comm-st ${cls}`, text: lbl })
      ));
    }
    for (const c of claims.slice(0, 3)) {
      const cls = c.status === "approved_unpaid" || c.status === "paid" ? "is-ok" : c.status === "rejected" ? "is-bad" : "is-pend";
      const lbl = c.status === "approved_unpaid" || c.status === "paid" ? "Approved" : c.status === "rejected" ? "Rejected" : "Pending";
      entries.push(h("div", { class: "wm-comm-hist-row" },
        h("div", {},
          h("strong", { text: `Onboarding Fee: ${fmtPkr(c.fee_paid_pkr)} · ${c.payment_method}` }),
          h("small", { text: `TID: ${c.payment_tid}${c.partner_name ? ` · Partner: ${c.partner_name}` : ""}` })
        ),
        h("span", { class: `wm-comm-st ${cls}`, text: lbl })
      ));
    }
    for (const ro of rOrders.slice(0, 4)) {
      const cls = ro.status === "settled" ? "is-ok" : ro.status === "cancelled" ? "is-bad" : "is-pend";
      entries.push(h("div", { class: "wm-comm-hist-row" },
        h("div", {},
          h("strong", { text: `Reseller COD ${ro.order_id}: ${ro.product_title || "Product"} (Margin ${fmtPkr(ro.margin_pkr)})` }),
          h("small", { text: `Base ${fmtPkr(ro.base_price_pkr)} · Collect ${fmtPkr(ro.resell_price_pkr)} COD` })
        ),
        h("span", { class: `wm-comm-st ${cls}`, text: ro.status.replace(/_/g, " ") })
      ));
    }
    if (!entries.length) {
      histWrap.hidden = true;
      histWrap.replaceChildren();
    } else {
      histWrap.hidden = false;
      histWrap.replaceChildren(
        h("div", { class: "wm-comm-hist-title" }, "Recent Wallet, Onboarding & Reseller COD Activity"),
        ...entries
      );
    }
  }
}

async function loadPrepaidWallet(shopId) {
  if (!shopId) { prepaidWalletCache = null; renderPrepaidWallet(); return; }
  try {
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(shopId)}/commission-wallet`);
    if (selectedShopId !== shopId) return;
    prepaidWalletCache = data;
    renderPrepaidWallet();
  } catch {
    // Keep orders UI working smoothly if wallet load fails transiently
  }
}

// ---------- Deals ----------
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
    sel.replaceChildren(h("option", { value: "" }, "— Pehle product add karein —"));
    updateDealDiscountHint();
    return;
  }
  sel.replaceChildren(
    h("option", { value: "" }, "— Product chunein —"),
    ...productsCache.map(p => {
      const base = getProductBasePrice(p);
      const noPhoto = !p.imageUrl ? " · No photo" : "";
      return h("option", { value: p.id, selected: p.id === prev }, `${p.title} (${fmtPkr(base)}${noPhoto})`);
    })
  );
  syncDealOrigPriceFromProduct();
  updateDealDiscountHint();
}

function syncDealOrigPriceFromProduct() {
  const origInput = $("#smDealOrigPrice");
  const prod = getSelectedDealProduct();
  if (!origInput) return;
  const base = getProductBasePrice(prod);
  if (prod && base > 0) origInput.value = String(base);
}

function updateDealDiscountHint() {
  const hint = $("#smDealDiscountHint");
  if (!hint) return;
  const prod = getSelectedDealProduct();
  const base = Math.round(Number($("#smDealOrigPrice")?.value) || 0) || getProductBasePrice(prod);
  const sale = Math.round(Number($("#smDealPrice")?.value) || 0);
  if (!prod) {
    hint.textContent = "Kam se kam 10% discount lazmi hai (10%–90%).";
    return;
  }
  if (!prod.imageUrl) {
    hint.textContent = "Is product par asal photo nahi hai. Pehle Products tab mein photo lagayein.";
    return;
  }
  if (!base || base < 1) {
    hint.textContent = "Purana Rate darj karein.";
    return;
  }
  if (!sale) {
    hint.textContent = `Purana Rate: ${fmtPkr(base)}. Kam se kam 10% kam Naya Rate likhein (max ${fmtPkr(Math.floor(base * 0.9))}).`;
    return;
  }
  if (sale >= base || sale < 1) {
    hint.textContent = `Naya Rate Rs. 1 aur ${fmtPkr(base - 1)} ke darmiyan hona chahiye.`;
    return;
  }
  const pct = Math.round(((base - sale) / base) * 100);
  hint.textContent = `${pct}% OFF · ${fmtPkr(base)} → ${fmtPkr(sale)}${pct < 10 || pct > 90 ? " (kam se kam 10% aur zyada se zyada 90% hona chahiye)" : " ✓"}`;
}

function renderMyDeals() {
  const list = $("#smDealsList");
  if (!list) return;
  const shopDeals = dealsCache.filter(d => !selectedShopId || d.shopId === selectedShopId);
  if (!shopDeals.length) {
    list.replaceChildren(h("p", { class: "hint" }, "Abhi is shop ki koi deal nahi lagi."));
    return;
  }
  list.replaceChildren(...shopDeals.map(deal => {
    const statusText = deal.active
      ? `LIVE · ${formatDealRemaining(deal.remainingMs)}`
      : deal.status === "APPROVED"
        ? "EXPIRED"
        : deal.status === "REJECTED"
          ? "REJECTED"
          : deal.status === "ENDED"
            ? "ENDED"
            : "PENDING ADMIN";
    const meta = [
      deal.planId === "DEAL_7D" ? "7 Din · Rs. 500" : "1 Din · Rs. 200",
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
      $("#smDealPayAccount").textContent = `Easypaisa / JazzCash / ${data.paymentDetails.method || "SadaPay"} · ${data.paymentDetails.displayNumber} — ${data.paymentDetails.accountName || "Salman Ghani"}`;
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
      if (isShopApproved(active)) {
        setDashTab(location.hash === "#smDealsSection" ? "deals" : "overview");
        await Promise.all([loadProducts(active.id), loadOrders(active.id), loadMyDeals(), loadAnalytics(active.id)]);
      } else {
        productsCache = [];
        ordersCache = [];
        analyticsCache = null;
        setDashTab("overview");
      }
    } else {
      setDashTab("settings");
    }
  } catch (err) {
    showMsg(err.message, "error", true);
  }
}

// ---------- Wire Events ----------
bindLogoStudioEvents();
bindPaymentAccountChips();

document.querySelectorAll("[data-sm-tab]").forEach(btn => {
  btn.addEventListener("click", () => {
    setDashTab(btn.getAttribute("data-sm-tab") || "overview");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
});

$("#smBnavAddBtn")?.addEventListener("click", () => {
  if (!selectedShopId) return;
  setDashTab("overview");
  const aiCard = $("#mdAiCard");
  if (aiCard) {
    aiCard.scrollIntoView({ behavior: "smooth", block: "center" });
    aiCard.classList.remove("is-bnav-pulse");
    void aiCard.offsetWidth;
    aiCard.classList.add("is-bnav-pulse");
  }
});

document.querySelectorAll("[data-chart-mode]").forEach(btn => {
  btn.addEventListener("click", () => {
    chartMode = btn.getAttribute("data-chart-mode") || "orders";
    document.querySelectorAll("[data-chart-mode]").forEach(b => b.classList.toggle("is-active", b === btn));
    renderWeeklyChart();
  });
});

document.querySelectorAll("[data-order-filter]").forEach(btn => {
  btn.addEventListener("click", () => {
    orderStatusFilter = btn.getAttribute("data-order-filter") || "ALL";
    renderOrders();
  });
});

$("#smQuickAddProdBtn")?.addEventListener("click", () => {
  if (!ensureCanAddProductOrPrompt()) return;
  setDashTab("products");
  resetProdForm();
  $("#smProdForm").hidden = false;
  $("#smProdTitle").focus();
});

$("#smQuickDealBtn")?.addEventListener("click", () => {
  setDashTab("deals");
  $("#smDealsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
  syncDealOrigPriceFromProduct();
  updateDealDiscountHint();
});

$("#smGoOrdersBtn")?.addEventListener("click", () => setDashTab("orders"));
$("#smGoProductsBtn")?.addEventListener("click", () => setDashTab("products"));
$("#smRefreshAnalyticsBtn")?.addEventListener("click", () => { if (selectedShopId) loadAnalytics(selectedShopId); });
$("#smRatingsRefreshBtn")?.addEventListener("click", () => { if (selectedShopId) loadAnalytics(selectedShopId); });
$("#smCommDueRefreshBtn")?.addEventListener("click", () => { if (selectedShopId) loadCommissionDue(selectedShopId); });
$("#smCommCopyPayBtn")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(sadaPayCopyNumber);
    showMsg(`SadaPay number copied: ${sadaPayCopyNumber}`);
  } catch {
    showMsg(`Number: ${sadaPayCopyNumber}`);
  }
});
$("#smCommSettleForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId) return;
  const btn = $("#smCommSubmitBtn");
  const msg = $("#smCommFormMsg");
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = "TID submit ho raha hai...";
  try {
    const payload = {
      amount: Math.floor(Number($("#smCommAmount")?.value) || 0),
      paymentMethod: $("#smCommMethod")?.value || "SADAPAY",
      tid: ($("#smCommTid")?.value || "").trim(),
      note: ($("#smCommNote")?.value || "").trim()
    };
    const data = await apiAuth(`/api/my/shops/${encodeURIComponent(selectedShopId)}/commission-settlements`, "POST", payload);
    commissionDueCache = {
      ...(commissionDueCache || {}),
      summary: data.summary,
      settlements: [data.settlement, ...(Array.isArray(commissionDueCache?.settlements) ? commissionDueCache.settlements : [])]
    };
    if ($("#smCommTid")) $("#smCommTid").value = "";
    if ($("#smCommNote")) $("#smCommNote").value = "";
    if ($("#smCommAmount")) $("#smCommAmount").value = data.summary?.remainingDue ? String(data.summary.remainingDue) : "";
    renderCommissionDue();
    if (msg) msg.textContent = "TID submit ho gaya! Admin check kar ke confirm karega.";
    showMsg("Commission payment TID Admin verification ke liye bhej diya gaya hai.");
  } catch (err) {
    if (msg) msg.textContent = err.message || "TID submit nahi ho saka.";
    showMsg(err.message || "Could not submit payment TID.", "error", true);
  } finally {
    if (btn) btn.disabled = false;
  }
});
$("#smProdSearchInput")?.addEventListener("input", renderProducts);

$("#smNewShopBtn")?.addEventListener("click", () => {
  if (!currentUser) { location.href = "login.html?next=shop-manager.html"; return; }
  selectedShopId = "";
  productsCache = [];
  ordersCache = [];
  analyticsCache = null;
  renderShopTabs();
  fillShopForm(null);
  setDashTab("settings");
  $("#smProdForm").hidden = true;
  showMsg("");
  $("#smSettingsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
  } catch (err) { showFormMsg(err.message, "error"); }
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

async function copyCurrentStoreLink() {
  if (!selectedShopId) return;
  const url = `${location.origin}/shops.html?shop=${encodeURIComponent(selectedShopId)}`;
  try {
    await navigator.clipboard.writeText(url);
    showMsg("Store link copied! Share it on WhatsApp & Facebook.", "success", true);
  } catch { showMsg(url, "info", true); }
}

$("#smShopCopyLinkBtn")?.addEventListener("click", copyCurrentStoreLink);
$("#smHeaderCopyLinkBtn")?.addEventListener("click", copyCurrentStoreLink);

$("#smLockRefreshBtn")?.addEventListener("click", async () => {
  const btn = $("#smLockRefreshBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Check ho raha hai..."; }
  try {
    await loadMyShops();
    const active = getActiveShop();
    if (active && isShopApproved(active)) {
      showMsg("Mubarak ho! Aap ki dukaan approve ho gayi hai. Dashboard khul gaya ✓", "success", true);
    } else {
      showMsg("Abhi bhi Admin approval ka intezar hai. Thori der baad dobara check karein.", "info", true);
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Status Dobara Check Karein"; }
  }
});

function syncShopPinUI(mode = "idle", message = "") {
  const picker = $("#smShopLocPicker");
  const btn = $("#smShopPinBtn");
  const btnTxt = $("#smShopPinBtnText");
  const mapLink = $("#smShopPinMapLink");
  const clearBtn = $("#smShopPinClearBtn");
  const status = $("#smShopPinStatus");
  if (!picker || !btn || !status) return;
  picker.classList.remove("is-ready", "is-loading", "is-error");
  if (mode === "loading") {
    picker.classList.add("is-loading");
    btn.disabled = true;
    if (btnTxt) btnTxt.textContent = "Exact GPS mil raha...";
    if (mapLink) mapLink.hidden = true;
    if (clearBtn) clearBtn.hidden = true;
    status.textContent = message || "Exact mobile GPS lock ho raha hai (galat/area location ignore hoti hai)...";
    return;
  }
  btn.disabled = false;
  const loc = normalizeDeliveryLocation(shopPinnedLocation);
  if (mode === "ready" && loc) {
    picker.classList.add("is-ready");
    if (btnTxt) btnTxt.textContent = "Dobara Pin Lagao";
    if (mapLink) { mapLink.href = mapsPinUrl(loc); mapLink.hidden = false; }
    if (clearBtn) clearBtn.hidden = false;
    const acc = formatLocationAccuracy(loc);
    status.textContent = `✓ Dukaan ki pin save hai: ${formatLocationCoords(loc)}${acc ? ` · ${acc}` : ""}`;
    return;
  }
  if (btnTxt) btnTxt.textContent = "Meri Dukaan Ki Pin Lagao";
  if (mapLink) mapLink.hidden = true;
  if (clearBtn) clearBtn.hidden = true;
  if (mode === "error") {
    picker.classList.add("is-error");
    status.textContent = message || "Location nahi mil saki. GPS/browser permission on karein aur dobara try karein.";
  } else {
    status.textContent = message || "Optional: dukaan ki GPS pin lagayein taake qareeb walay buyers ko aap ki dukaan sab se upar dikhe.";
  }
}

$("#smShopPinBtn")?.addEventListener("click", async () => {
  syncShopPinUI("loading");
  try {
    const loc = await requestExactGpsLocation(navigator, {
      onProgress: (p) => {
        if (p && p.accuracy !== null) {
          const hint = p.accuracy > 500
            ? `Abhi signal kamzor hai (±${p.accuracy} m) — exact GPS ka intezar...`
            : `Exact GPS lock ho raha hai (±${p.accuracy} m)...`;
          syncShopPinUI("loading", hint);
        }
      }
    });
    shopPinnedLocation = loc;
    syncShopPinUI("ready");
  } catch (err) {
    syncShopPinUI("error", err?.message || "Exact GPS nahi mil saka. Upar mobile Location ON kar ke dobara pin lagayein.");
  }
});

$("#smShopPinClearBtn")?.addEventListener("click", () => {
  shopPinnedLocation = null;
  syncShopPinUI("idle");
});

$("#smShopForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (selectedShopId && !guardApprovedAction(true)) return;
  showFormMsg("");
  const name = $("#smShopName").value.trim();
  const city = $("#smShopCity").value.trim();
  const whatsapp = $("#smShopWhatsapp").value.trim();
  if (name.length < 2) { showFormMsg("Dukaan ka naam likho (kam se kam 2 harf)."); $("#smShopName").focus(); return; }
  if (city.length < 2) { showFormMsg("Shehar ka naam likho."); $("#smShopCity").focus(); return; }
  if (whatsapp.replace(/\D/g, "").length < 10) { showFormMsg("Sahi WhatsApp number likho (e.g. 0300 1234567)."); $("#smShopWhatsapp").focus(); return; }

  // If the user typed a payment number without tapping "+ Add", include it automatically
  if ($("#scPayNumber")?.value.trim()) {
    const draftRes = tryAddCurrentPaymentDraft({ silentIfEmpty: true });
    if (!draftRes.ok) { $("#scPayNumber")?.focus(); return; }
  }

  const btn = $("#smShopSaveBtn");
  const saveLbl = $("#smShopSaveLabel");
  const origLabel = saveLbl ? saveLbl.textContent : btn.textContent;
  btn.disabled = true;
  if (saveLbl) saveLbl.textContent = selectedShopId ? "Save ho raha hai..." : "Dukaan ban rahi hai...";
  else btn.textContent = selectedShopId ? "Save ho raha hai..." : "Dukaan ban rahi hai...";

  const activeExisting = selectedShopId ? shopsCache.find(s => s.id === selectedShopId) : null;
  const exportedLogo = exportLogoDataUrl() || quickLogoDataUrl;
  const payPayload = serializePaymentAccountsToLegacyFields(shopPayAccounts);
  const selectedCategory = $("#smShopCategory")?.value || "Grocery & General";
  const customCategory = selectedCategory === "Other" ? ($("#smShopCustomCategory")?.value.trim() || "") : "";
  const payload = {
    name,
    category: selectedCategory,
    customCategory,
    city,
    area: $("#smShopArea")?.value.trim() || "",
    shopLocation: normalizeDeliveryLocation(shopPinnedLocation),
    whatsapp,
    timing: $("#smShopTiming")?.value.trim() || "9:00 AM – 9:00 PM",
    description: $("#smShopDesc")?.value.trim() || "",
    isHandoverPoint: Boolean(activeExisting?.isHandoverPoint),
    referralCode: $("#smShopReferral")?.value.trim() || "",
    deliveryFee: $("#smShopDeliveryFee")?.value === "" || !$("#smShopDeliveryFee") ? 150 : Math.max(0, Math.round(Number($("#smShopDeliveryFee").value) || 0)),
    freeDeliveryMin: $("#smShopFreeDeliveryMin")?.value === "" || !$("#smShopFreeDeliveryMin") ? 3000 : Math.max(0, Math.round(Number($("#smShopFreeDeliveryMin").value) || 0)),
    ...payPayload,
    ...(shopCoverDataUrl ? { coverImageDataUrl: shopCoverDataUrl } : {}),
    ...(shopRemoveCover ? { removeCover: true } : {}),
    ...(exportedLogo ? { logoImageDataUrl: exportedLogo } : {}),
    ...(logoState.remove ? { removeLogo: true } : {})
  };
  try {
    if (selectedShopId) {
      const data = await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}`, "PUT", payload);
      const idx = shopsCache.findIndex(s => s.id === selectedShopId);
      if (idx >= 0) shopsCache[idx] = data.shop;
      fillShopForm(data.shop);
      renderShopTabs();
      showFormMsg("Dukaan ki setting save ho gayi ✓", "success");
      showMsg("Dukaan ki details update ho gayin!", "success", true);
    } else {
      const data = await apiAuth("/api/shops", "POST", payload);
      try { localStorage.removeItem("wm_pending_shop_name"); } catch { /* ignore */ }
      shopsCache.unshift(data.shop);
      selectedShopId = data.shop.id;
      productsCache = [];
      ordersCache = [];
      analyticsCache = null;
      renderShopTabs();
      fillShopForm(data.shop);
      renderProducts();
      renderOrders();
      renderAnalyticsDashboard();
      setDashTab("overview");
      if (isShopApproved(data.shop)) {
        showMsg("Mubarak ho! Dukaan ban gayi — ab Photo Kheecho dabao aur pehla product lagao.", "success");
        const aiCard = $("#mdAiCard");
        if (aiCard) {
          aiCard.scrollIntoView({ behavior: "smooth", block: "start" });
          aiCard.classList.add("is-pulse-focus");
          setTimeout(() => aiCard.classList.remove("is-pulse-focus"), 2200);
        }
        setTimeout(() => $("#mdOpenCameraBtn")?.focus({ preventScroll: true }), 260);
        await Promise.all([loadAnalytics(data.shop.id), loadMyDeals()]);
      } else {
        showMsg("Shukriya! Dukaan ki darkhwast Admin ko bhej di gayi hai. Approval ke baad dashboard khulega.", "success");
        $("#smPendingApprovalLock")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  } catch (err) {
    showFormMsg(err.message || "Dukaan save nahi ho saki. Dobara try karein.", "error");
    showMsg(err.message || "Dukaan save nahi ho saki.", "error");
  } finally {
    btn.disabled = false;
    if (saveLbl) saveLbl.textContent = origLabel;
    else btn.textContent = origLabel;
  }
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
      setDashTab("overview");
      await Promise.all([loadProducts(selectedShopId), loadOrders(selectedShopId), loadAnalytics(selectedShopId)]);
    } else {
      ordersCache = [];
      productsCache = [];
      analyticsCache = null;
      fillShopForm(null);
      setDashTab("settings");
    }
    showMsg("Shop deleted.", "success", true);
  } catch (err) { showMsg(err.message, "error", true); }
  finally { btn.disabled = false; }
});

$("#smAddProdToggleBtn")?.addEventListener("click", () => {
  if (!ensureCanAddProductOrPrompt()) return;
  resetProdForm();
  $("#smProdForm").hidden = false;
  $("#smProdTitle").focus();
});
$("#smProdCancelBtn")?.addEventListener("click", () => {
  resetProdForm();
  $("#smProdForm").hidden = true;
});

$("#smProdTitle")?.addEventListener("input", () => autoSyncSpecsForForm("sm", false));
$("#smProdCategory")?.addEventListener("change", () => {
  prodCategoryManuallySet = true;
  autoSyncSpecsForForm("sm", true);
});
$("#mdProdTitle")?.addEventListener("input", () => autoSyncSpecsForForm("md", false));
$("#mdProdCategory")?.addEventListener("change", () => {
  mdCategoryManuallySet = true;
  autoSyncSpecsForForm("md", true);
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
    $("#smProdImgStatus").textContent = "Photo 1 (Lazmi) tayyar hai.";
    syncSmExtraPhotoSlotsUI();
  } catch (err) { showMsg(err.message, "error", true); }
});

$("#smProdImgRemoveBtn")?.addEventListener("click", () => {
  prodImgDataUrl = "";
  prodRemoveImg = true;
  $("#smProdImgInput").value = "";
  $("#smProdImgPreview").hidden = true;
  $("#smProdImgPreview").removeAttribute("src");
  $("#smProdImgRemoveBtn").hidden = true;
  $("#smProdImgStatus").textContent = "Photo 1 hatai gayi — save se pehle nayi Photo 1 lagao.";
  syncSmExtraPhotoSlotsUI();
});

[0, 1].forEach(idx => {
  const slotNum = idx + 2;
  $(`#smProdImg${slotNum}Input`)?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await compressImage(file, 1080, 0.82);
      prodExtraImgs[idx] = { mediaId: "", url: "", dataUrl };
      syncSmExtraPhotoSlotsUI();
    } catch (err) { showMsg(err.message, "error", true); }
  });
  $(`#smProdImg${slotNum}RemoveBtn`)?.addEventListener("click", () => {
    prodExtraImgs[idx] = { mediaId: "", url: "", dataUrl: "" };
    syncSmExtraPhotoSlotsUI();
  });

  $(`#mdExtraImg${idx + 1}Input`)?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      mdExtraPhotos[idx] = await compressImage(file, 1080, 0.82);
      syncMdPhotoSlotsUI();
    } catch (err) { setMdQuickMsg(err.message || "Photo upload nahi ho saki.", "error"); }
  });
  $(`#mdSlot${slotNum}RemoveBtn`)?.addEventListener("click", () => {
    mdExtraPhotos[idx] = "";
    syncMdPhotoSlotsUI();
  });
});

$("#smProdForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId || !guardApprovedAction(true)) return;
  const editId = $("#smProdEditId").value.trim();
  if (!editId && !ensureCanAddProductOrPrompt()) return;
  const hasExistingPhoto1 = Boolean(editId && !prodRemoveImg && !$("#smProdImgPreview").hidden && $("#smProdImgPreview").getAttribute("src"));
  if (!prodImgDataUrl && !hasExistingPhoto1) {
    showMsg("Photo 1 (Lazmi) upload karna zaroori hai. Photo 2 aur 3 optional hain.", "error", true);
    $("#smProdPhotoGrid")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const btn = $("#smProdSaveBtn");
  btn.disabled = true;
  const keepExtraImageMediaIds = prodExtraImgs.map(x => x.mediaId).filter(Boolean);
  const extraImageDataUrls = prodExtraImgs.map(x => x.dataUrl).filter(Boolean);
  const payload = {
    title: $("#smProdTitle").value.trim(),
    category: $("#smProdCategory").value,
    price: Number($("#smProdPrice").value || 0),
    originalPrice: Number($("#smProdOrigPrice").value || 0),
    stockStatus: $("#smProdStock").value,
    resellerBonus: Number($("#smProdBonus").value || 0),
    description: $("#smProdDesc").value.trim(),
    specs: normalizeSpecsObject(prodSpecsValues),
    ...(prodImgDataUrl ? { imageDataUrl: prodImgDataUrl } : {}),
    ...(prodRemoveImg ? { removeImage: true } : {}),
    ...(extraImageDataUrls.length ? { extraImageDataUrls } : {}),
    ...(editId ? { keepExtraImageMediaIds } : {})
  };
  try {
    if (editId) {
      const data = await apiAuth(`/api/products/${encodeURIComponent(editId)}`, "PUT", payload);
      const idx = productsCache.findIndex(p => p.id === editId);
      if (idx >= 0) productsCache[idx] = data.product;
      showMsg("Product updated!", "success", true);
    } else {
      const data = await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}/products`, "POST", payload);
      productsCache.unshift(data.product);
      const s = shopsCache.find(x => x.id === selectedShopId);
      if (s) s.productCount = productsCache.length;
      renderShopTabs();
      showMsg("Product added to your shop!", "success", true);
    }
    resetProdForm();
    $("#smProdForm").hidden = true;
    renderProducts();
    loadAnalytics(selectedShopId);
  } catch (err) {
    if (err?.status === 402 || err?.code === "PRO_REQUIRED" || err?.code === "PRO_EXPIRED") {
      openProPlanDialog(err.message);
    } else {
      showMsg(err.message, "error", true);
    }
  } finally { btn.disabled = false; }
});

$("#smOrdersRefreshBtn")?.addEventListener("click", () => {
  if (selectedShopId) {
    loadOrders(selectedShopId);
    loadAnalytics(selectedShopId);
  }
});

$("#smDealsRefreshBtn")?.addEventListener("click", () => {
  if (currentUser) loadMyDeals();
});

$("#smCopySadaPayBtn")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(sadaPayCopyNumber);
    showMsg(`Admin payment number ${sadaPayCopyNumber} copied!`, "success", true);
  } catch {
    showMsg(`Send fee to Easypaisa / JazzCash / SadaPay: ${sadaPayCopyNumber}`, "info", true);
  }
});

document.querySelectorAll(".wm-deal-plan-card input[name='smDealPlan']").forEach(radio => {
  radio.addEventListener("change", () => {
    document.querySelectorAll(".wm-deal-plan-card").forEach(card => {
      card.classList.toggle("is-active", card.getAttribute("data-deal-plan") === radio.value && radio.checked);
    });
  });
});

$("#smDealProduct")?.addEventListener("change", () => {
  syncDealOrigPriceFromProduct();
  updateDealDiscountHint();
});
$("#smDealOrigPrice")?.addEventListener("input", updateDealDiscountHint);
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
  } catch (err) { showMsg(err.message, "error", true); }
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
  if (!selectedShopId || !guardApprovedAction(true)) return;
  const productId = $("#smDealProduct").value;
  if (!productId) { showMsg("Pehle product add aur select karein.", "error", true); return; }
  const prod = getSelectedDealProduct();
  if (!prod || !prod.imageUrl) {
    showMsg("Is product par asal photo lazmi hai. Pehle product mein photo lagayein.", "error", true);
    return;
  }
  const originalPrice = Math.round(Number($("#smDealOrigPrice")?.value) || 0) || getProductBasePrice(prod);
  const dealPrice = Math.round(Number($("#smDealPrice").value) || 0);
  if (originalPrice < 1 || dealPrice < 1 || dealPrice >= originalPrice) {
    showMsg("Naya rate, Purana Rate se kam aur Rs. 0 se bara hona chahiye.", "error", true);
    return;
  }
  const pct = Math.round(((originalPrice - dealPrice) / originalPrice) * 100);
  if (pct < 10 || pct > 90) {
    showMsg("Deal ka naya rate kam se kam 10% (aur zyada se zyada 90%) kam hona chahiye.", "error", true);
    return;
  }
  const planRadio = document.querySelector("input[name='smDealPlan']:checked");
  const planId = planRadio ? planRadio.value : "DEAL_24H";
  const btn = $("#smDealSubmitBtn");
  btn.disabled = true;
  try {
    await apiAuth("/api/deals", "POST", {
      shopId: selectedShopId,
      productId,
      planId,
      originalPrice,
      dealPrice,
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
    $("#smDealProofStatus").textContent = "JPG, PNG or WebP — sirf Admin privately check karega.";
    document.querySelectorAll(".wm-deal-plan-card").forEach(card => {
      card.classList.toggle("is-active", card.getAttribute("data-deal-plan") === "DEAL_24H");
    });
    updateDealDiscountHint();
    await loadMyDeals();
    showMsg("Deal submit ho gayi! Admin approval ke baad Aaj Ki Deals mein home page par live ho jayegi.", "success", true);
  } catch (err) {
    showMsg(err.message, "error", true);
  } finally {
    btn.disabled = false;
  }
});

function captureShopReferralCode() {
  try {
    const params = new URLSearchParams(location.search);
    const refParam = (params.get("ref") || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
    if (refParam) sessionStorage.setItem("wm_pending_ref_code", refParam);
    const saved = refParam || sessionStorage.getItem("wm_pending_ref_code") || "";
    const input = $("#smShopReferral");
    if (input && saved && !input.value.trim()) input.value = saved;
  } catch { /* ignore storage errors */ }
}

  captureShopReferralCode();

// ---------- Meri Dukaan AI Dashboard Event Wiring ----------
$("#mdOpenToggle")?.addEventListener("change", async e => {
  if (!selectedShopId || !guardApprovedAction(true)) { e.target.checked = !e.target.checked; return; }
  const wantOpen = Boolean(e.target.checked);
  syncMdOpenState(wantOpen);
  try {
    const data = await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}/open`, "PATCH", { isOpen: wantOpen });
    const s = shopsCache.find(x => x.id === selectedShopId);
    if (s) s.isOpen = data.shop ? data.shop.isOpen !== false : wantOpen;
    syncMdOpenState(s ? s.isOpen !== false : wantOpen);
    showMsg(wantOpen ? "Dukaan ab KHULI hai ✓" : "Dukaan ab BAND mark hai.", "success");
  } catch (err) {
    syncMdOpenState(!wantOpen);
    showMsg(err.message || "Switch update nahi ho saka.", "error", true);
  }
});

$("#mdOpenCameraBtn")?.addEventListener("click", async () => {
  const dlg = $("#smCameraDialog");
  if (!dlg) return;
  dlg.showModal();
  await startCameraStream();
});

$("#mdCloseCamBtn")?.addEventListener("click", async () => {
  await stopCameraStream();
  $("#smCameraDialog")?.close();
});

$("#smCameraDialog")?.addEventListener("close", () => {
  stopCameraStream();
});

$("#mdFlipCamBtn")?.addEventListener("click", async () => {
  camFacing = camFacing === "environment" ? "user" : "environment";
  await startCameraStream();
});

$("#mdCaptureBtn")?.addEventListener("click", async () => {
  const vid = $("#mdCamVideo");
  if (!vid || !vid.videoWidth) {
    setMdQuickMsg("Camera tayyar nahi — Gallery se photo le lo.", "error");
    return;
  }
  const c = document.createElement("canvas");
  c.width = vid.videoWidth;
  c.height = vid.videoHeight;
  c.getContext("2d").drawImage(vid, 0, 0, c.width, c.height);
  c.toBlob(async blob => {
    await stopCameraStream();
    $("#smCameraDialog")?.close();
    if (blob) await handleAiPhotoFile(blob, "camera-photo.jpg");
  }, "image/jpeg", 0.88);
});

$("#mdCamFallbackInput")?.addEventListener("change", async e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  await stopCameraStream();
  $("#smCameraDialog")?.close();
  await handleAiPhotoFile(file, file.name);
});

$("#mdGalleryInput")?.addEventListener("change", async e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  await handleAiPhotoFile(file, file.name);
});

$("#mdPickOrigBtn")?.addEventListener("click", () => setAiPhotoSelection("original"));
$("#mdPickCleanBtn")?.addEventListener("click", () => setAiPhotoSelection("clean"));

$("#mdQuickProdForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId || !currentUser || !guardApprovedAction(true)) return;
  if (!ensureCanAddProductOrPrompt()) return;
  setMdQuickMsg("");
  const title = $("#mdProdTitle").value.trim();
  const category = $("#mdProdCategory").value || "Grocery & General";
  const price = Math.round(Number($("#mdProdPrice").value) || 0);
  const stockRaw = $("#mdProdStock").value;
  const stockCount = stockRaw === "" ? 10 : Math.max(0, Math.round(Number(stockRaw) || 0));

  if (title.length < 2) { setMdQuickMsg("Product ka naam likho.", "error"); $("#mdProdTitle").focus(); return; }
  if (price < 1) { setMdQuickMsg("Sahi rate (Rs) likho.", "error"); $("#mdProdPrice").focus(); return; }

  const chosenImg = aiPhotoState.pick === "original" ? aiPhotoState.origDataUrl : aiPhotoState.cleanDataUrl;
  if (!chosenImg) {
    setMdQuickMsg("Photo 1 (Lazmi) pehle lo — upar Photo Kheecho ya Gallery Se Lo dabao.", "error");
    $("#mdPhoto3Wrap")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  const btn = $("#mdLiveSubmitBtn");
  const oldLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Live ho raha hai...";
  setMdProgress(6, "Upload shuru ho raha hai...", true);

  const extraImageDataUrls = mdExtraPhotos.filter(Boolean);
  const payload = {
    title,
    category,
    price,
    stockCount,
    stockStatus: stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK",
    specs: normalizeSpecsObject(mdSpecsValues),
    imageDataUrl: chosenImg,
    ...(extraImageDataUrls.length ? { extraImageDataUrls } : {}),
    ...(aiPhotoState.origDataUrl ? { originalImageDataUrl: aiPhotoState.origDataUrl } : {})
  };

  try {
    const token = await currentUser.getIdToken();
    const data = await postJsonWithUploadProgress(
      `/api/shops/${encodeURIComponent(selectedShopId)}/products`,
      payload,
      token,
      pct => setMdProgress(pct, `Upload ho raha hai... ${pct}%`, true)
    );
    setMdProgress(100, "Product bazaar me LIVE ho gaya! ✓", true);
    if (data.product) productsCache.unshift(data.product);
    const s = shopsCache.find(x => x.id === selectedShopId);
    if (s) s.productCount = productsCache.length;

    // Reset quick form for next product
    $("#mdQuickProdForm").reset();
    $("#mdProdStock").value = "10";
    aiPhotoState.origDataUrl = "";
    aiPhotoState.cleanDataUrl = "";
    aiPhotoState.lastAutoTitle = "";
    mdExtraPhotos = ["", ""];
    mdSpecsValues = {};
    mdCategoryManuallySet = false;
    mdLastSchemaKey = "";
    syncMdPhotoSlotsUI();
    autoSyncSpecsForForm("md", true);
    if ($("#mdCompareWrap")) $("#mdCompareWrap").hidden = true;
    renderShopTabs();
    renderProducts();
    loadAnalytics(selectedShopId);
    setMdQuickMsg(`"${title}" (${fmtRsSpace(price)}) bazaar me LIVE ho gaya!`, "success");
    setTimeout(() => setMdProgress(0, "", false), 2200);
  } catch (err) {
    setMdProgress(0, "", false);
    if (err?.status === 402 || err?.code === "PRO_REQUIRED" || err?.code === "PRO_EXPIRED") {
      openProPlanDialog(err.message);
    }
    setMdQuickMsg(err.message || "Product upload nahi ho saka.", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = oldLabel;
  }
});

$("#mdCloseEditBtn")?.addEventListener("click", () => $("#smQuickEditDialog")?.close());
$("#mdQuickEditForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!guardApprovedAction(true)) return;
  const id = $("#mdEditProdId").value.trim();
  const prod = productsCache.find(p => p.id === id);
  if (!prod) return;
  const price = Math.round(Number($("#mdEditPrice").value) || 0);
  const stockCount = Math.max(0, Math.round(Number($("#mdEditStock").value) || 0));
  if (price < 1) return;
  const btn = $("#mdEditSaveBtn");
  btn.disabled = true;
  try {
    const data = await apiAuth(`/api/products/${encodeURIComponent(id)}`, "PUT", {
      title: prod.title,
      category: prod.category,
      price,
      originalPrice: prod.originalPrice || 0,
      stockCount,
      stockStatus: stockCount === 0 ? "OUT_OF_STOCK" : "IN_STOCK",
      resellerBonus: prod.resellerBonus || 0,
      description: prod.description || ""
    });
    const idx = productsCache.findIndex(p => p.id === id);
    if (idx >= 0 && data.product) productsCache[idx] = data.product;
    $("#smQuickEditDialog")?.close();
    renderProducts();
    loadAnalytics(selectedShopId);
    showMsg(`${prod.title} update ho gaya (${fmtRsSpace(price)} · Stock ${stockCount}).`, "success");
  } catch (err) {
    showMsg(err.message || "Rate update nahi ho saka.", "error", true);
  } finally {
    btn.disabled = false;
  }
});

$("#mdSeeAllProdsBtn")?.addEventListener("click", () => setDashTab("products"));
$("#mdDealBarBtn")?.addEventListener("click", () => {
  setDashTab("deals");
  $("#smDealsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
  syncDealOrigPriceFromProduct();
  updateDealDiscountHint();
});
$("#mdAcceptOrderBtn")?.addEventListener("click", () => handleMdOrderDecision("CONFIRMED"));
$("#mdRejectOrderBtn")?.addEventListener("click", () => handleMdOrderDecision("CANCELLED"));

$("#smPrepaidCopyBtn")?.addEventListener("click", async () => {
  const btn = $("#smPrepaidCopyBtn");
  try {
    await navigator.clipboard.writeText("03017088369");
    if (btn) { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy Number"; }, 1600); }
  } catch {
    if (btn) btn.textContent = "0301 7088369";
  }
});

document.querySelectorAll("[data-topup-amt]").forEach(btn => {
  btn.addEventListener("click", () => {
    const inp = $("#smTopupAmount");
    if (inp) inp.value = btn.getAttribute("data-topup-amt") || "500";
  });
});

$("#smPrepaidTopupForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId) return;
  const btn = $("#smTopupSubmitBtn");
  const msg = $("#smTopupMsg");
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = "Submitting...";
  try {
    await apiAuth(`/api/my/shops/${encodeURIComponent(selectedShopId)}/wallet-topups`, "POST", {
      amount_pkr: Number($("#smTopupAmount")?.value || 0),
      payment_method: $("#smTopupMethod")?.value || "SadaPay",
      payment_tid: ($("#smTopupTid")?.value || "").trim()
    });
    if ($("#smTopupTid")) $("#smTopupTid").value = "";
    if (msg) msg.textContent = "Submitted! Balance updates once admin approves.";
    loadPrepaidWallet(selectedShopId);
  } catch (err) {
    if (msg) msg.textContent = err.message || "Could not submit top-up.";
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("#smOnboardClaimForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId) return;
  const btn = $("#smOnboardSubmitBtn");
  const msg = $("#smOnboardMsg");
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = "Submitting...";
  try {
    await apiAuth("/api/ledger/onboarding-claims", "POST", {
      shop_id: selectedShopId,
      fee_paid_pkr: 500,
      payment_method: $("#smOnboardMethod")?.value || "SadaPay",
      payment_tid: ($("#smOnboardTid")?.value || "").trim(),
      partner_code: ($("#smOnboardPartnerCode")?.value || "").trim()
    });
    if ($("#smOnboardTid")) $("#smOnboardTid").value = "";
    if (msg) msg.textContent = "Rs. 500 claim sent for admin approval.";
    loadPrepaidWallet(selectedShopId);
  } catch (err) {
    if (msg) msg.textContent = err.message || "Could not submit claim.";
  } finally {
    if (btn) btn.disabled = false;
  }
});

function setResInlineMsg(text, isErr = false) {
  const box = $("#smResInlineMsg");
  if (!box) return;
  box.hidden = !text;
  box.textContent = text || "";
  box.className = `sm-res-msg ${isErr ? "is-err" : "is-ok"}`;
}

function openDepositModal() {
  const dlg = $("#smDepositModal");
  if (!dlg) return;
  const msg = $("#smDepMsg");
  if (msg) { msg.hidden = true; msg.textContent = ""; }
  const tid = $("#smDepTid");
  if (tid) tid.value = "";
  const amt = $("#smDepAmount");
  if (amt && (!Number(amt.value) || Number(amt.value) < 200)) amt.value = "500";
  if (typeof dlg.showModal === "function") {
    if (!dlg.open) dlg.showModal();
  } else {
    dlg.setAttribute("open", "");
  }
}

function closeDepositModal() {
  const dlg = $("#smDepositModal");
  if (!dlg) return;
  if (typeof dlg.close === "function" && dlg.open) dlg.close();
  else dlg.removeAttribute("open");
}

async function toggleShopResellerOptIn(nextEnabled) {
  if (!selectedShopId) return;
  const btn = $("#smAllowResellersBtn");
  const sw = $("#smAllowResellersSwitch");
  if (btn) btn.disabled = true;
  if (sw) sw.disabled = true;
  setResInlineMsg("");
  try {
    const res = await apiAuth(`/api/my/shops/${encodeURIComponent(selectedShopId)}/reseller-toggle`, "POST", {
      enabled: Boolean(nextEnabled)
    });
    if (prepaidWalletCache) prepaidWalletCache.wallet = res.wallet;
    else prepaidWalletCache = { wallet: res.wallet, topups: [], onboardingClaims: [], resellerOrders: [] };
    renderPrepaidWallet();
    setResInlineMsg(res.wallet?.reseller_orders_enabled
      ? "Allow Resellers is now ON. Your products are live in the Reseller catalog."
      : "Allow Resellers is now OFF. You can turn it back ON anytime without paying again.");
  } catch (err) {
    renderPrepaidWallet();
    setResInlineMsg(err.message || "Could not update Allow Resellers.", true);
  }
}

$("#smAllowResellersBtn")?.addEventListener("click", () => {
  const act = $("#smAllowResellersBtn")?.dataset?.resAction || "";
  if (act === "open_deposit") openDepositModal();
  else if (act === "toggle_off") toggleShopResellerOptIn(false);
  else if (act === "toggle_on") toggleShopResellerOptIn(true);
});

$("#smAllowResellersSwitch")?.addEventListener("change", e => {
  toggleShopResellerOptIn(Boolean(e.target.checked));
});

$("#smDepositCloseBtn")?.addEventListener("click", closeDepositModal);
$("#smDepositCancelBtn")?.addEventListener("click", closeDepositModal);

$("#smDepCopyBtn")?.addEventListener("click", async () => {
  const btn = $("#smDepCopyBtn");
  try {
    await navigator.clipboard.writeText("03017088369");
    if (btn) { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy Number"; }, 1600); }
  } catch {
    if (btn) btn.textContent = "0301 7088369";
  }
});

document.querySelectorAll("[data-dep-preset]").forEach(btn => {
  btn.addEventListener("click", () => {
    const val = btn.getAttribute("data-dep-preset") || "500";
    document.querySelectorAll("[data-dep-preset]").forEach(b => b.classList.toggle("is-active", b === btn));
    if ($("#smDepAmount")) $("#smDepAmount").value = val;
  });
});

$("#smDepositModalForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!selectedShopId) return;
  const btn = $("#smDepSubmitBtn");
  const msg = $("#smDepMsg");
  if (btn) btn.disabled = true;
  if (msg) { msg.hidden = false; msg.className = "mp-msg is-ok"; msg.textContent = "Submitting deposit TID..."; }
  try {
    await apiAuth(`/api/my/shops/${encodeURIComponent(selectedShopId)}/wallet-topups`, "POST", {
      amount_pkr: Number($("#smDepAmount")?.value || 0),
      payment_method: $("#smDepMethod")?.value || "SadaPay",
      payment_tid: ($("#smDepTid")?.value || "").trim()
    });
    if ($("#smDepTid")) $("#smDepTid").value = "";
    closeDepositModal();
    setResInlineMsg("Deposit TID submitted! Waiting for admin approval to unlock Allow Resellers.");
    await loadPrepaidWallet(selectedShopId);
  } catch (err) {
    if (msg) { msg.hidden = false; msg.className = "mp-msg is-err"; msg.textContent = err.message || "Could not submit deposit."; }
  } finally {
    if (btn) btn.disabled = false;
  }
});

window.addEventListener("focus", () => {
  if (currentUser && selectedShopId && !document.hidden) loadPrepaidWallet(selectedShopId);
});
document.addEventListener("visibilitychange", () => {
  if (currentUser && selectedShopId && !document.hidden) loadPrepaidWallet(selectedShopId);
});

onAuthStateChanged(auth, user => {
  currentUser = user;
  const loginBtn = $("#smLoginBtn");
  const newShopBtn = $("#smNewShopBtn");
  if (loginBtn) loginBtn.hidden = Boolean(user);
  if (newShopBtn) newShopBtn.hidden = !user;
  $("#smAuthNotice").hidden = Boolean(user);
  $("#smWorkspace").hidden = !user;
  if (user) {
    loadMyShops().finally(() => captureShopReferralCode());
  } else {
    if ($("#smResellerUnlockCard")) $("#smResellerUnlockCard").hidden = true;
    document.body.classList.remove("is-meri-dukaan");
    document.body.classList.add("is-shop-create");
  }
});

// ---------- PRO Plan Status Bar & Monthly/Yearly Upgrade Dialog ----------
let selectedProCycle = "MONTHLY";

function renderProPlanBar(shop, planState) {
  const bar = $("#smPlanBar");
  if (!bar) return;
  if (!shop) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.classList.remove("is-pro", "is-expired", "is-pending");

  const pending = shop.pendingProRequest;
  if (pending && pending.status === "PENDING_ADMIN") {
    bar.classList.add("is-pending");
    bar.replaceChildren(
      h("div", { class: "sm-plan-copy" },
        h("strong", { text: `⏳ PRO Request Pending — ${pending.planLabel || pending.billingCycle}` }),
        h("span", { text: `${pending.paymentMethod || "SadaPay"} TID: ${pending.tid} · Admin verify hote hi 100 products unlock honge.` })
      ),
      h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => openProPlanDialog("") }, "Details")
    );
    return;
  }

  if (planState.isProActive) {
    bar.classList.add("is-pro");
    const expStr = planState.planExpiresAtMs ? formatPlanExpiryShort(planState.planExpiresAtMs) : "";
    const meta = planState.daysLeft
      ? `${planState.daysLeft} din baqi${expStr ? ` (${expStr})` : ""} · ${productsCache.length}/100 products`
      : `Active · ${productsCache.length}/100 products`;
    bar.replaceChildren(
      h("div", { class: "sm-plan-copy" },
        h("strong", { text: "✓ PRO Plan Active" }),
        h("span", { text: meta })
      ),
      h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => openProPlanDialog("") }, "Extend Plan")
    );
    return;
  }

  if (planState.isExpired) {
    bar.classList.add("is-expired");
    const expStr = planState.planExpiresAtMs ? formatPlanExpiryShort(planState.planExpiresAtMs) : "";
    bar.replaceChildren(
      h("div", { class: "sm-plan-copy" },
        h("strong", { text: "PRO Plan Khatam Ho Gaya" }),
        h("span", { text: `${expStr ? `${expStr} ko khatam hua · ` : ""}Nayi product ke liye Rs. 500/mahina ya Rs. 5,000/saal lein.` })
      ),
      h("button", { type: "button", class: "btn btn-sm sm-plan-cta", onclick: () => openProPlanDialog("Aap ka PRO plan khatam ho gaya hai. Nayi product add karne ke liye dobara upgrade karein.") }, "Dobara PRO Lo")
    );
    return;
  }

  const nearFull = productsCache.length >= 16;
  bar.replaceChildren(
    h("div", { class: "sm-plan-copy" },
      h("strong", { text: nearFull ? `Free Limit Qareeb Hai (${productsCache.length}/20)` : `FREE Plan (${productsCache.length}/20 products)` }),
      h("span", { text: "100 products aur Verified PRO badge ke liye: Rs. 500/mahina ya Rs. 5,000/saal (2 mahine free)." })
    ),
    h("button", { type: "button", class: "btn btn-sm sm-plan-cta", onclick: () => openProPlanDialog("") }, "PRO Plan Lo")
  );
}

function selectProCycle(cycle) {
  selectedProCycle = cycle === "YEARLY" ? "YEARLY" : "MONTHLY";
  const plan = PRO_PLANS[selectedProCycle];
  const mBtn = $("#smProTierMonthly");
  const yBtn = $("#smProTierYearly");
  if (mBtn) {
    mBtn.classList.toggle("is-selected", selectedProCycle === "MONTHLY");
    mBtn.setAttribute("aria-pressed", String(selectedProCycle === "MONTHLY"));
  }
  if (yBtn) {
    yBtn.classList.toggle("is-selected", selectedProCycle === "YEARLY");
    yBtn.setAttribute("aria-pressed", String(selectedProCycle === "YEARLY"));
  }
  const amtTxt = `Rs. ${plan.pricePkr.toLocaleString("en-PK")}`;
  if ($("#smProPayAmt")) $("#smProPayAmt").textContent = amtTxt;
  if ($("#smProSubmitBtn")) $("#smProSubmitBtn").textContent = `PRO Request Bhejo (${amtTxt})`;
}

function openProPlanDialog(reasonMsg = "") {
  const dlg = $("#smProPlanDialog");
  if (!dlg) return;
  const shop = shopsCache.find(s => s.id === selectedShopId);
  const msgEl = $("#smProMsg");
  if (msgEl) { msgEl.hidden = true; msgEl.textContent = ""; }

  if ($("#smProAccNum")) $("#smProAccNum").textContent = MANUAL_PAYOUT_ACCOUNT.displayNumber;
  if ($("#smProAccName")) {
    const plan = PRO_PLANS[selectedProCycle];
    $("#smProAccName").textContent = `${MANUAL_PAYOUT_ACCOUNT.accountName} · Send Rs. ${plan.pricePkr.toLocaleString("en-PK")}`;
  }
  const notice = $("#smProNotice");
  if (notice) {
    if (shop?.pendingProRequest?.status === "PENDING_ADMIN") {
      notice.hidden = false;
      notice.textContent = `Aap ki ${shop.pendingProRequest.planLabel} request (TID: ${shop.pendingProRequest.tid}) abhi Admin approval ke intezar mein hai.`;
    } else if (reasonMsg) {
      notice.hidden = false;
      notice.textContent = reasonMsg;
    } else {
      notice.hidden = true;
      notice.textContent = "";
    }
  }
  selectProCycle(selectedProCycle);
  if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
}

function ensureCanAddProductOrPrompt() {
  const active = shopsCache.find(s => s.id === selectedShopId);
  if (!active) return true;
  const check = canAddNewProduct(active, productsCache.length);
  if (check.allowed) return true;
  openProPlanDialog(check.message);
  return false;
}

$("#smProTierMonthly")?.addEventListener("click", () => selectProCycle("MONTHLY"));
$("#smProTierYearly")?.addEventListener("click", () => selectProCycle("YEARLY"));
$("#smProCloseBtn")?.addEventListener("click", () => $("#smProPlanDialog")?.close());
$("#smProCancelBtn")?.addEventListener("click", () => $("#smProPlanDialog")?.close());
$("#smProPlanDialog")?.addEventListener("click", e => {
  if (e.target === $("#smProPlanDialog")) $("#smProPlanDialog").close();
});
$("#smProCopyAccBtn")?.addEventListener("click", async () => {
  const btn = $("#smProCopyAccBtn");
  try {
    await navigator.clipboard.writeText(MANUAL_PAYOUT_ACCOUNT.number);
    if (btn) { btn.textContent = "Copied!"; setTimeout(() => { btn.textContent = "Copy"; }, 1800); }
  } catch {
    if (btn) btn.textContent = MANUAL_PAYOUT_ACCOUNT.displayNumber;
  }
});

$("#smProPlanForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const msgEl = $("#smProMsg");
  const showProMsg = (txt, isErr = false) => {
    if (!msgEl) return;
    msgEl.hidden = false;
    msgEl.textContent = txt;
    msgEl.style.color = isErr ? "#B91C1C" : "#15803D";
  };
  if (!selectedShopId) return showProMsg("Pehle apni dukaan chunein.", true);
  const tid = ($("#smProTid")?.value || "").trim();
  if (tid.length < 5) return showProMsg("Sahi unique Payment TID likhein.", true);

  const btn = $("#smProSubmitBtn");
  if (btn) btn.disabled = true;
  try {
    const data = await apiAuth(`/api/shops/${encodeURIComponent(selectedShopId)}/pro-plan/request`, "POST", {
      billingCycle: selectedProCycle,
      paymentMethod: $("#smProMethod")?.value || "SadaPay",
      senderPhone: ($("#smProPhone")?.value || "").trim(),
      tid
    });
    const shop = shopsCache.find(s => s.id === selectedShopId);
    if (shop && data.request) {
      shop.pendingProRequest = data.request;
    }
    if ($("#smProTid")) $("#smProTid").value = "";
    renderProducts();
    showProMsg("Request bhej di gayi! Admin verify hote hi PRO Plan active ho jayega.");
    setTimeout(() => $("#smProPlanDialog")?.close(), 1400);
  } catch (err) {
    showProMsg(err.message || "Request submit nahi ho saki.", true);
  } finally {
    if (btn) btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Category-Aware Printable QR Poster & Instant Gallery Auto-Download
// ---------------------------------------------------------------------------
let lastQrStoreUrl = "";
let activeQrThemeMode = "auto";
let qrRenderSeq = 0;

function setQrMsg(txt, isErr = false) {
  const el = $("#smQrMsg");
  if (!el) return;
  if (!txt) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = txt;
  el.style.color = isErr ? "#B91C1C" : "#15803D";
}

function updateQrModeButtons(mode) {
  document.querySelectorAll("[data-qr-theme]").forEach(btn => {
    const active = btn.getAttribute("data-qr-theme") === mode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

async function renderCurrentShopQrPoster({ autoDownload = false } = {}) {
  const canvas = $("#smQrPosterCanvas");
  const shop = shopsCache.find(s => s.id === selectedShopId);
  if (!canvas || !shop) {
    setQrMsg("Pehle apni dukaan chunein.", true);
    return;
  }
  const seq = ++qrRenderSeq;
  const sourceNote = $("#smQrSourceNote");
  if (sourceNote) sourceNote.textContent = "Poster tayyar ho raha hai…";

  const result = await renderShopQrPosterCanvas(canvas, shop, {
    products: productsCache,
    themeOverride: activeQrThemeMode,
    preferShopProducts: activeQrThemeMode === "auto"
  });
  if (seq !== qrRenderSeq) return;

  lastQrStoreUrl = result.storeUrl || buildShopStoreUrl(shop.id);
  if (sourceNote) sourceNote.textContent = result.summaryText || `${result.theme?.label || "Shop"} poster ready`;

  if (autoDownload) {
    const dl = await downloadPosterCanvasPng(canvas, shop.name);
    if (dl.ok) {
      setQrMsg("✅ Poster Gallery mein auto-save ho gaya! Niche se Share ya Print bhi karein.");
    } else {
      setQrMsg("Poster tayyar hai — Save Gallery button dabayein.");
    }
  }
}

async function openShopQrPosterDialog() {
  const dlg = $("#smQrPosterDialog");
  const shop = shopsCache.find(s => s.id === selectedShopId);
  if (!dlg || !shop) return;

  activeQrThemeMode = "auto";
  updateQrModeButtons("auto");
  setQrMsg("");
  if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
  await renderCurrentShopQrPoster({ autoDownload: true });
}

$("#smOpenQrPosterBtn")?.addEventListener("click", openShopQrPosterDialog);
$("#smQrCloseBtn")?.addEventListener("click", () => $("#smQrPosterDialog")?.close());
$("#smQrPosterDialog")?.addEventListener("click", e => {
  if (e.target === $("#smQrPosterDialog")) $("#smQrPosterDialog").close();
});

document.querySelectorAll("[data-qr-theme]").forEach(btn => {
  btn.addEventListener("click", () => {
    const mode = btn.getAttribute("data-qr-theme") || "auto";
    activeQrThemeMode = mode;
    updateQrModeButtons(mode);
    setQrMsg("");
    renderCurrentShopQrPoster({ autoDownload: false });
  });
});

$("#smQrDownloadBtn")?.addEventListener("click", async () => {
  const canvas = $("#smQrPosterCanvas");
  const shop = shopsCache.find(s => s.id === selectedShopId);
  if (!canvas || !shop) return setQrMsg("Poster abhi tayyar nahi.", true);
  const dl = await downloadPosterCanvasPng(canvas, shop.name);
  if (dl.ok) {
    setQrMsg("✅ Poster Gallery / Downloads mein save ho gaya!");
  } else {
    setQrMsg("Download nahi ho saka — screenshot le kar save karein.", true);
  }
});

$("#smQrShareBtn")?.addEventListener("click", async () => {
  const canvas = $("#smQrPosterCanvas");
  const shop = shopsCache.find(s => s.id === selectedShopId);
  if (!canvas || !shop) return;
  const storeUrl = lastQrStoreUrl || buildShopStoreUrl(shop.id);
  const shareText = `${shop.name} — Ab hamari dukaan online hai! Scan karein ya link kholein: ${storeUrl}`;
  try {
    const blob = await canvasToPngBlob(canvas);
    const file = blob ? new File([blob], `${slugifyShopFileName(shop.name)}-qr-poster.png`, { type: "image/png" }) : null;
    if (navigator.share) {
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: shop.name, text: shareText, files: [file] });
        return setQrMsg("Share open ho gaya!");
      }
      await navigator.share({ title: shop.name, text: shareText, url: storeUrl });
      return setQrMsg("Link share open ho gaya!");
    }
    await navigator.clipboard.writeText(shareText);
    setQrMsg("Share text & link copy ho gaya — WhatsApp Status par paste karein.");
  } catch (err) {
    if (err?.name === "AbortError") return;
    try {
      await navigator.clipboard.writeText(shareText);
      setQrMsg("Link copy ho gaya — WhatsApp par paste karein.");
    } catch {
      setQrMsg("Share supported nahi — Save Gallery se photo bhejein.", true);
    }
  }
});

$("#smQrPrintBtn")?.addEventListener("click", () => {
  const dlg = $("#smQrPosterDialog");
  if (!dlg || !dlg.open) return;
  const cleanup = () => {
    document.body.classList.remove("is-printing-qr");
    window.removeEventListener("afterprint", cleanup);
  };
  document.body.classList.add("is-printing-qr");
  window.addEventListener("afterprint", cleanup);
  setTimeout(() => {
    window.print();
    setTimeout(cleanup, 1200);
  }, 80);
});

$("#smQrCopyBtn")?.addEventListener("click", async () => {
  const shop = shopsCache.find(s => s.id === selectedShopId);
  const url = lastQrStoreUrl || (shop ? buildShopStoreUrl(shop.id) : "");
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    setQrMsg("✅ Dukaan ka direct link copy ho gaya!");
  } catch {
    setQrMsg(url);
  }
});
