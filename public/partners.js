import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { normalizePkPhone, isValidOtpCode, validateSimplePartnerForm } from "./partner-security-logic.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let currentUser = null;
let currentCode = "";
let currentPartnerCode = "";
let currentReseller = null;
let currentPartner = null;
let workspaceData = null;
let partnerWorkspaceData = null;
let editingReseller = false;
let editingPartner = false;
let showAllOrders = false;
let showAllPartnerShops = false;
let earningsHidden = false;
const MIN_WITHDRAW = 500;
const PARTNER_REF_KEY = "wm_partner_ref_code";

// Capture partner invite code (?pref=CODE or ?ref=CODE) for automatic team linking
try {
  const sp = new URLSearchParams(location.search);
  const incomingRef = (sp.get("pref") || sp.get("ref") || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
  if (incomingRef) localStorage.setItem(PARTNER_REF_KEY, incomingRef);
} catch { /* ignore */ }

function getSavedPartnerRef() {
  try { return (localStorage.getItem(PARTNER_REF_KEY) || "").trim(); } catch { return ""; }
}

function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function safeSrc(url) {
  if (!url) return "";
  const s = String(url).trim();
  if (s.startsWith("/")) return s;
  try {
    const u = new URL(s, location.origin);
    return (u.protocol === "https:" || u.protocol === "http:") ? u.href : "";
  } catch { return ""; }
}

const fmtRs = n => `Rs ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
const fmtPkr = n => `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
const fmtDate = ms => (ms ? new Date(ms).toLocaleDateString("en-PK", { day: "numeric", month: "short", year: "numeric" }) : "—");

function fmtRelativeUrdu(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const timeStr = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  const startOfDay = dt => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return `Aaj, ${timeStr}`;
  if (diffDays === 1) return `Kal, ${timeStr}`;
  return `${d.toLocaleDateString("en-PK", { day: "numeric", month: "short" })}, ${timeStr}`;
}

function toWaPhone(num) {
  const digits = String(num || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("92")) return digits;
  if (digits.startsWith("0")) return `92${digits.slice(1)}`;
  return `92${digits}`;
}

function waDirectHref(num, text) {
  const ph = toWaPhone(num);
  return ph ? `https://wa.me/${ph}?text=${encodeURIComponent(String(text || ""))}` : `https://wa.me/?text=${encodeURIComponent(String(text || ""))}`;
}

const waShareHref = text => `https://wa.me/?text=${encodeURIComponent(String(text || ""))}`;

function firstName(str, fallback = "Dost") {
  const clean = String(str || "").trim();
  return clean ? clean.split(/\s+/)[0].slice(0, 22) : fallback;
}

function showMsg(text, kind = "info") {
  const el = $("#partnerMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "success" ? "alert-success" : "alert-info"}`;
  el.textContent = text;
}

function showInlineMsg(selector, text, kind = "info") {
  const el = $(selector);
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "success" ? "alert-success" : "alert-info"}`;
  el.textContent = text;
}

function syncCopyFallback(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = String(text || "");
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function flashCopiedBtn(btn) {
  if (!btn || btn.dataset.copyBusy === "1") return;
  const orig = btn.textContent;
  btn.dataset.copyBusy = "1";
  btn.textContent = "Copied ✓";
  setTimeout(() => {
    btn.textContent = orig;
    btn.dataset.copyBusy = "";
  }, 1800);
}

async function copyText(text, successMsg, btn = null) {
  const val = String(text || "");
  if (!val) return;
  let copied = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(val);
      copied = true;
    }
  } catch { /* fallback below */ }
  if (!copied) copied = syncCopyFallback(val);
  if (copied) {
    flashCopiedBtn(btn);
    showMsg(successMsg, "success");
  } else {
    showMsg("Copy failed automatically — please copy manually: " + val, "info");
  }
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

function setAvatar(el, name) {
  if (!el) return;
  const photo = safeSrc(currentUser?.photoURL);
  if (photo) {
    el.replaceChildren(h("img", { src: photo, alt: name || "Profile", referrerpolicy: "no-referrer" }));
  } else {
    const init = String(name || "U").trim().slice(0, 1).toUpperCase() || "U";
    el.replaceChildren(h("span", { text: init }));
  }
}

function updateDashboardBodyClass() {
  const activeRes = $("#reseller") && !$("#reseller").hidden;
  const activePart = $("#partner") && !$("#partner").hidden;
  const resApproved = Boolean(currentReseller && (currentReseller.status === "APPROVED" || currentReseller.status === "ACTIVE") && !editingReseller);
  const partApproved = Boolean(currentPartner && currentPartner.status === "APPROVED" && !editingPartner);
  document.body.classList.toggle("is-reseller-dashboard", activeRes && resApproved);
  document.body.classList.toggle("is-partner-dashboard", activePart && partApproved);
}

// ---------- Top Workspace Tabs ----------
function switchWsTab(tab, updateHash = true) {
  const target = tab === "partner" ? "partner" : "reseller";
  $$(".wm-ws-tab").forEach(btn => {
    const active = btn.dataset.wsTab === target;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  if ($("#reseller")) $("#reseller").hidden = target !== "reseller";
  if ($("#partner")) $("#partner").hidden = target !== "partner";
  if (updateHash && location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }
  updateDashboardBodyClass();
}

$$(".wm-ws-tab").forEach(btn => btn.addEventListener("click", () => switchWsTab(btn.dataset.wsTab)));
$$("[data-open-ws]").forEach(el => el.addEventListener("click", e => {
  e.preventDefault();
  const target = el.dataset.openWs;
  switchWsTab(target);
  document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
}));

function syncTabFromHash() {
  const hash = (location.hash || "").toLowerCase();
  if (hash === "#partner" || hash === "#apply") switchWsTab("partner", false);
  else switchWsTab("reseller", false);
}
window.addEventListener("hashchange", syncTabFromHash);
syncTabFromHash();

// ---------- Reseller Workspace Inner Tabs ----------
function switchRwSubtab(name) {
  $$(".wm-rw-subtab").forEach(b => b.classList.toggle("is-active", b.dataset.rwTab === name));
  if ($("#rwTabCatalog")) $("#rwTabCatalog").hidden = name !== "catalog";
  if ($("#rwTabLinks")) $("#rwTabLinks").hidden = name !== "links";
  if ($("#rwTabWithdrawals")) $("#rwTabWithdrawals").hidden = name !== "withdrawals";
  if ($("#rwTabShops")) $("#rwTabShops").hidden = name !== "shops";
}
$$(".wm-rw-subtab").forEach(b => b.addEventListener("click", () => switchRwSubtab(b.dataset.rwTab)));

// ---------- Public Approved Partners Directory ----------
async function loadPublicPartners() {
  const grid = $("#approvedPartnersGrid");
  if (!grid) return;
  try {
    const res = await fetch("/api/public/partners");
    const data = await res.json();
    const list = Array.isArray(data.partners) ? data.partners : [];
    grid.replaceChildren(...(list.length
      ? list.map(p => h("article", { class: "wm-partner-dir-card" },
        h("p", { class: "wm-shop-meta-quiet", text: p.role === "CITY_PARTNER" ? "Verified City Partner" : "Verified Safe Handover Point" }),
        h("h3", { text: p.shopName || p.name }),
        h("p", { class: "wm-shop-sub", text: [p.name !== p.shopName ? p.name : "", p.area, p.city].filter(Boolean).join(" · ") }),
        p.operatingHours ? h("p", { class: "hint", text: `Hours: ${p.operatingHours}` }) : null
      ))
      : [h("p", { class: "wm-mkt-empty" }, "Approved Safe Handover Points and City Partners will appear here.")]));
  } catch {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Could not load partners right now."));
  }
}

// ---------- Helpers ----------
function detailBox(label, val) {
  return h("div", { class: "wm-ws-detail-box" },
    h("small", { text: label }),
    h("strong", { text: val || "—" })
  );
}

function statusChipClass(status) {
  if (status === "APPROVED" || status === "PAID") return "is-approved";
  if (status === "REJECTED" || status === "CANCELLED" || status === "RETURNED") return "is-rejected";
  return "is-pending";
}

function orderBadgeInfo(status) {
  if (status === "APPROVED" || status === "PAID") return { cls: "is-paid", text: "✓ Paid" };
  if (status === "RETURNED" || status === "CANCELLED" || status === "REJECTED") return { cls: "is-wapsi", text: "Wapsi" };
  return { cls: "is-pending", text: "Pending" };
}

// ---------- RESELLER DASHBOARD ----------
function syncWalletToggle(inputId, value) {
  const input = document.getElementById(inputId);
  const nextVal = String(value || "EASYPAISA").toUpperCase() === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA";
  if (input) input.value = nextVal;
  $$(`[data-wallet-target="${inputId}"]`).forEach(btn => {
    const active = btn.dataset.walletValue === nextVal;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

$$("[data-wallet-target]").forEach(btn => {
  btn.addEventListener("click", () => syncWalletToggle(btn.dataset.walletTarget, btn.dataset.walletValue));
});

function createOtpController(prefix, phoneSel, sendBtnSel, wrapSel, codeSel, verifyBtnSel, badgeSel, previewSel, previewCodeSel, waLinkSel, hintSel, errSel) {
  const state = { phone: "", verified: false, verifyToken: "", cooldownTimer: null, cooldownLeft: 0 };

  const setErr = msg => {
    const el = $(errSel);
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || "";
  };

  const reset = () => {
    state.phone = "";
    state.verified = false;
    state.verifyToken = "";
    if ($(wrapSel)) $(wrapSel).hidden = true;
    if ($(badgeSel)) $(badgeSel).hidden = true;
    if ($(previewSel)) $(previewSel).hidden = true;
    if ($(codeSel)) $(codeSel).value = "";
    setErr("");
  };

  const markVerified = (phone, token = "") => {
    state.phone = normalizePkPhone(phone);
    state.verified = true;
    state.verifyToken = token;
    if ($(wrapSel)) $(wrapSel).hidden = true;
    if ($(badgeSel)) $(badgeSel).hidden = false;
    if ($(sendBtnSel)) $(sendBtnSel).textContent = "Confirm ✓";
    setErr("");
  };

  const startCooldown = sec => {
    const btn = $(sendBtnSel);
    if (!btn) return;
    if (state.cooldownTimer) clearInterval(state.cooldownTimer);
    state.cooldownLeft = Math.max(0, sec);
    const tick = () => {
      if (state.verified) { clearInterval(state.cooldownTimer); btn.disabled = false; return; }
      if (state.cooldownLeft <= 0) {
        clearInterval(state.cooldownTimer);
        btn.disabled = false;
        btn.textContent = "Dobara Bhejo";
        return;
      }
      btn.disabled = true;
      btn.textContent = `${state.cooldownLeft}s`;
      state.cooldownLeft -= 1;
    };
    tick();
    state.cooldownTimer = setInterval(tick, 1000);
  };

  $(phoneSel)?.addEventListener("input", () => {
    const typed = normalizePkPhone($(phoneSel)?.value);
    if (state.verified && typed !== state.phone) {
      reset();
      if ($(sendBtnSel)) { $(sendBtnSel).disabled = false; $(sendBtnSel).textContent = "Code Bhejo"; }
    }
  });

  $(sendBtnSel)?.addEventListener("click", async () => {
    if (!currentUser) {
      location.href = `login.html?next=partners.html${prefix === "part" ? "#partner" : ""}`;
      return;
    }
    setErr("");
    const phone = normalizePkPhone($(phoneSel)?.value);
    if (!phone) {
      setErr("Pehle sahi WhatsApp number likhein (e.g. 03001234567).");
      if ($(wrapSel)) $(wrapSel).hidden = false;
      $(phoneSel)?.focus();
      return;
    }
    const btn = $(sendBtnSel);
    btn.disabled = true;
    btn.textContent = "...";
    try {
      const data = await apiAuth("/api/partners/otp/send", "POST", { phone });
      state.phone = phone;
      state.verified = false;
      state.verifyToken = "";
      if ($(badgeSel)) $(badgeSel).hidden = true;
      if ($(wrapSel)) $(wrapSel).hidden = false;
      if ($(codeSel)) { $(codeSel).value = ""; $(codeSel).focus(); }
      if (data.mode === "PREVIEW" && data.previewCode) {
        if ($(hintSel)) $(hintSel).textContent = "Neeche diya 6 hindson ka code likh kar Confirm dabayein.";
        if ($(previewSel)) $(previewSel).hidden = false;
        if ($(previewCodeSel)) $(previewCodeSel).textContent = data.previewCode;
        if ($(waLinkSel) && data.whatsappHref) $(waLinkSel).href = data.whatsappHref;
      } else {
        if ($(hintSel)) $(hintSel).textContent = "WhatsApp par bheja hua 6 hindson ka code likhein.";
        if ($(previewSel)) $(previewSel).hidden = true;
      }
      startCooldown(60);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Code Bhejo";
      if ($(wrapSel)) $(wrapSel).hidden = false;
      setErr(err.message);
    }
  });

  $(verifyBtnSel)?.addEventListener("click", async () => {
    setErr("");
    const phone = normalizePkPhone($(phoneSel)?.value);
    const code = ($(codeSel)?.value || "").trim();
    if (!phone) { setErr("Sahi WhatsApp number likhein."); return; }
    if (!isValidOtpCode(code)) { setErr("6 hindson ka sahi code likhein."); $(codeSel)?.focus(); return; }
    const vBtn = $(verifyBtnSel);
    vBtn.disabled = true;
    vBtn.textContent = "...";
    try {
      const data = await apiAuth("/api/partners/otp/verify", "POST", { phone, code });
      markVerified(phone, data.verifyToken || "");
    } catch (err) {
      setErr(err.message);
    } finally {
      vBtn.disabled = false;
      vBtn.textContent = "Confirm";
    }
  });

  return { state, reset, markVerified };
}

const resOtp = createOtpController(
  "res", "#resPhone", "#resSendOtpBtn", "#resOtpWrap", "#resOtpCode",
  "#resVerifyOtpBtn", "#resOtpVerifiedBadge", "#resOtpPreview",
  "#resOtpPreviewCode", "#resOtpWaLink", "#resOtpHint", "#resOtpErr"
);

const partOtp = createOtpController(
  "part", "#partWhatsapp", "#partSendOtpBtn", "#partOtpWrap", "#partOtpCode",
  "#partVerifyOtpBtn", "#partOtpVerifiedBadge", "#partOtpPreview",
  "#partOtpPreviewCode", "#partOtpWaLink", "#partOtpHint", "#partOtpErr"
);

function prefillResellerForm(r) {
  if (!r) return;
  if ($("#resFullName")) $("#resFullName").value = r.displayName || currentUser?.displayName || "";
  if ($("#resPhone")) $("#resPhone").value = r.phone || "";
  if ($("#resCity")) $("#resCity").value = r.city || "";
  syncWalletToggle("resPayoutMethod", r.payoutMethod);
  if ($("#resPayoutTitle")) $("#resPayoutTitle").value = r.payoutTitle || r.displayName || "";
  if ($("#resPayoutNumber")) $("#resPayoutNumber").value = r.payoutNumber || "";
  if (r.whatsappVerified && r.phone) resOtp.markVerified(r.phone, "");
  else resOtp.reset();
}

function prefillPartnerForm(p) {
  if (!p) return;
  if ($("#partName")) $("#partName").value = p.name || currentUser?.displayName || "";
  if ($("#partWhatsapp")) $("#partWhatsapp").value = p.whatsapp || "";
  if ($("#partCity")) $("#partCity").value = p.city || "";
  syncWalletToggle("partPayoutMethod", p.payoutMethod);
  if ($("#partPayoutNumber")) $("#partPayoutNumber").value = p.payoutNumber || p.whatsapp || "";
  if ($("#partPayoutTitle")) $("#partPayoutTitle").value = p.payoutTitle || p.name || "";
  if (p.whatsappVerified && p.whatsapp) partOtp.markVerified(p.whatsapp, "");
  else partOtp.reset();
}

function renderResellerGate(r) {
  const statusCard = $("#resellerStatusCard");
  const applyCard = $("#resellerApplyCard");
  const wsBox = $("#resellerWorkspaceBox");
  if (!statusCard || !applyCard || !wsBox) return;

  if (!r) {
    statusCard.hidden = true;
    wsBox.hidden = true;
    applyCard.hidden = false;
    if ($("#resellerApplyHeading")) $("#resellerApplyHeading").textContent = "Reseller Ke Liye Apply Karein";
    if ($("#resellerSubmitBtn")) $("#resellerSubmitBtn").textContent = "Reseller Apply Karo →";
    if ($("#cancelResellerEditBtn")) $("#cancelResellerEditBtn").hidden = true;
    if (currentUser) {
      if ($("#resFullName") && !$("#resFullName").value) $("#resFullName").value = currentUser.displayName || "";
      if ($("#resPayoutTitle") && !$("#resPayoutTitle").value) $("#resPayoutTitle").value = currentUser.displayName || "";
    }
    updateDashboardBodyClass();
    return;
  }

  const status = r.status === "ACTIVE" ? "APPROVED" : (r.status || "PENDING_ADMIN");
  if ($("#rdHoldAlert")) $("#rdHoldAlert").hidden = !r.payoutHold;
  if ($("#resellerPayoutHoldBanner")) $("#resellerPayoutHoldBanner").hidden = !r.payoutHold;
  if (status === "APPROVED" && !editingReseller) {
    statusCard.hidden = true;
    applyCard.hidden = true;
    wsBox.hidden = false;
    updateDashboardBodyClass();
    return;
  }

  wsBox.hidden = true;
  if (editingReseller) {
    statusCard.hidden = true;
    applyCard.hidden = false;
    prefillResellerForm(r);
    if ($("#resellerApplyHeading")) $("#resellerApplyHeading").textContent = "Reseller Detail Badlo";
    if ($("#resellerSubmitBtn")) $("#resellerSubmitBtn").textContent = "Save Karo →";
    if ($("#cancelResellerEditBtn")) $("#cancelResellerEditBtn").hidden = false;
    updateDashboardBodyClass();
    return;
  }

  applyCard.hidden = true;
  statusCard.hidden = false;
  const banner = $("#resellerStatusBanner");
  const chip = $("#resellerStatusChip");
  const title = $("#resellerStatusTitle");
  const desc = $("#resellerStatusDesc");

  banner.className = "wm-ws-status-banner " + (status === "REJECTED" || status === "SUSPENDED" ? "is-rejected" : "is-pending");
  chip.className = "wm-ws-status-chip " + (status === "REJECTED" || status === "SUSPENDED" ? "is-rejected" : "is-pending");

  if (status === "REJECTED") {
    chip.textContent = "Dobara Check Zaroori";
    title.textContent = "Aapki request abhi approve nahi hui";
    desc.textContent = r.adminNote
      ? `Admin note: ${r.adminNote}. Detail sahi kar ke dobara bhejein.`
      : "Apna naam, WhatsApp aur Easypaisa/JazzCash number dobara check kar ke bhejein.";
  } else if (status === "SUSPENDED") {
    chip.textContent = "Ruka Hua Hai";
    title.textContent = "Aapka Reseller account waqti tor par ruka hua hai";
    desc.textContent = r.adminNote ? `Admin note: ${r.adminNote}` : "Madad ke liye Wapas Mila se rabta karein.";
  } else {
    chip.textContent = r.payoutHold ? "Wallet Check Jaari Hai" : "Admin Check Jaari Hai";
    title.textContent = r.payoutHold ? "Wallet number badalne ki wajah se dobara check" : "Aapki Reseller request Admin ke paas hai";
    desc.textContent = "Admin approve karega to aapka Reseller Dashboard khud khul jayega.";
  }

  $("#resellerSubmittedGrid").replaceChildren(
    detailBox("Pura Naam", r.displayName),
    detailBox("WhatsApp", r.phone),
    detailBox("Shehar", r.city),
    detailBox("Method", r.payoutMethod),
    detailBox("Account Naam", r.payoutTitle),
    detailBox("Wallet #", r.payoutNumber),
    detailBox("Code", r.code)
  );
  updateDashboardBodyClass();
}

function renderResellerAmounts() {
  if (!workspaceData) return;
  const w = workspaceData.wallet || {};
  const mask = "Rs ••••";
  if ($("#rdTodayEarned")) $("#rdTodayEarned").textContent = earningsHidden ? mask : fmtRs(w.todayEarnings);
  if ($("#rdMonthEarned")) $("#rdMonthEarned").textContent = earningsHidden ? mask : fmtRs(w.monthEarnings);
  if ($("#rdPendingEarned")) $("#rdPendingEarned").textContent = earningsHidden ? mask : fmtRs(w.pendingCommission);
  if ($("#rdPaidEarned")) $("#rdPaidEarned").textContent = earningsHidden ? mask : fmtRs(w.paidEarnings ?? w.totalEarned);
  const eyeBtn = $("#rdEyeToggle");
  if (eyeBtn) eyeBtn.setAttribute("aria-pressed", earningsHidden ? "true" : "false");
}

function buildProductShareUrl(prod, price) {
  return `${location.origin}/shops.html?shop=${encodeURIComponent(prod.shopId)}&product=${encodeURIComponent(prod.id)}&ref=${encodeURIComponent(currentCode)}&rp=${encodeURIComponent(price)}`;
}

function buildProductWaMessage(prod, price) {
  const orig = Number(prod.originalPrice) || 0;
  const priceLine = orig > price ? `Rate: ${fmtRs(price)} (Pehle ${fmtRs(orig)})` : `Rate: ${fmtRs(price)}`;
  return `${prod.title}\n${priceLine}\nDukaan: ${prod.shopName} (${prod.shopCity})\nOrder karein (COD / Easypaisa / JazzCash):\n${buildProductShareUrl(prod, price)}\nReferral Code: ${currentCode}`;
}

function renderBestsellers() {
  const grid = $("#rdBestsellersGrid");
  if (!grid || !workspaceData) return;
  const products = Array.isArray(workspaceData.products) ? workspaceData.products : [];
  const top = products.slice(0, 4);
  if (!top.length) {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi approved products nahi hain. Jald naye products aa jayenge." }));
    return;
  }
  grid.replaceChildren(...top.map((prod, idx) => {
    const imgUrl = safeSrc(prod.imageUrl);
    const price = prod.savedLink ? prod.savedLink.customPrice : prod.basePrice;
    const orig = Number(prod.originalPrice) || 0;
    const earn = Math.max(0, Number(prod.estimatedCommission) || 0) + Math.max(0, price - Number(prod.basePrice || 0));
    const waHref = waShareHref(buildProductWaMessage(prod, price));
    return h("article", { class: `rd-bs-card${idx === 0 ? " is-top" : ""}` },
      h("div", { class: "rd-bs-media" },
        idx === 0 ? h("span", { class: "rd-bs-badge", text: "#1 BEST SELLER" }) : null,
        imgUrl
          ? h("img", { src: imgUrl, alt: prod.title, loading: "lazy" })
          : h("div", { class: "wm-shop-ph-icon", text: (prod.category || "P").slice(0, 1).toUpperCase() })
      ),
      h("div", { class: "rd-bs-body" },
        h("h4", { text: prod.title }),
        h("p", { class: "rd-bs-meta", text: [prod.category, prod.shopCity].filter(Boolean).join(" • ") }),
        h("div", { class: "rd-bs-prices" },
          h("strong", { text: fmtRs(price) }),
          orig > price ? h("del", { text: fmtRs(orig) }) : null
        ),
        h("div", { class: "rd-bs-earn", text: `Tumhari Kamai ${fmtRs(earn)}` }),
        h("a", {
          class: `rd-bs-share${idx === 0 ? " is-solid" : ""}`,
          href: waHref,
          target: "_blank",
          rel: "noopener noreferrer"
        }, "Share Karo")
      )
    );
  }));
}

function renderResellerOrders() {
  const listEl = $("#rdOrdersList");
  const seeAllBtn = $("#rdSeeAllOrdersBtn");
  if (!listEl || !workspaceData) return;
  const all = Array.isArray(workspaceData.commissions) ? workspaceData.commissions : [];
  if (seeAllBtn) {
    seeAllBtn.hidden = all.length <= 4;
    seeAllBtn.textContent = showAllOrders ? "Kam Dekho ›" : "Sab Dekho ›";
  }
  const items = showAllOrders ? all : all.slice(0, 4);
  if (!items.length) {
    listEl.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi koi order nahi aaya. Apna link share karke kamai shuru karein." }));
    return;
  }
  listEl.replaceChildren(...items.map(c => {
    const imgUrl = safeSrc(c.productImageUrl);
    const badge = orderBadgeInfo(c.status);
    const title = c.productTitle || c.description || c.shopName || "Referral Order";
    const subParts = [];
    if (c.orderCode) subParts.push(`#${c.orderCode}`);
    else if (c.kind === "PRO_UPGRADE") subParts.push("Pro Shop Bonus");
    subParts.push(fmtRelativeUrdu(c.createdAt));
    return h("div", { class: "rd-order-row" },
      h("div", { class: "rd-order-thumb" },
        imgUrl
          ? h("img", { src: imgUrl, alt: title, loading: "lazy" })
          : h("span", { text: (title || "P").slice(0, 1).toUpperCase() })
      ),
      h("div", { class: "rd-order-copy" },
        h("strong", { text: title }),
        h("span", { text: subParts.join(" • ") })
      ),
      h("div", { class: "rd-order-right" },
        h("strong", { class: badge.cls === "is-wapsi" ? "is-cut" : "", text: badge.cls === "is-wapsi" ? `-${fmtRs(c.amount)}` : fmtRs(c.amount) }),
        h("span", { class: `rd-status-pill ${badge.cls}`, text: badge.text })
      )
    );
  }));
}

function renderCatalog() {
  const grid = $("#rwCatalogGrid");
  if (!grid || !workspaceData) return;
  const products = Array.isArray(workspaceData.products) ? workspaceData.products : [];
  const catSelect = $("#rwProdCategory");
  if (catSelect && catSelect.options.length <= 1) {
    const cats = [...new Set(products.map(p => p.category).filter(Boolean))].sort();
    cats.forEach(c => catSelect.append(h("option", { value: c, text: c })));
  }

  const q = ($("#rwProdSearch")?.value || "").trim().toLowerCase();
  const cat = catSelect?.value || "";
  const filtered = products.filter(p => {
    if (cat && p.category !== cat) return false;
    if (q) {
      const hay = `${p.title} ${p.shopName} ${p.shopCity} ${p.category}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty", text: products.length ? "No products match your search." : "No live approved products available right now." }));
    return;
  }

  grid.replaceChildren(...filtered.map(prod => {
    const saved = prod.savedLink;
    const defaultCustom = saved ? saved.customPrice : prod.basePrice;
    const priceInput = h("input", {
      type: "number",
      min: String(prod.basePrice),
      max: String(prod.basePrice * 3),
      step: "1",
      value: String(defaultCustom),
      "aria-label": `Your selling price for ${prod.title}`
    });
    const profitLine = h("span", { class: "wm-aff-profit" });
    const updateProfit = () => {
      const val = Math.round(Number(priceInput.value) || prod.basePrice);
      const extraMargin = Math.max(0, val - prod.basePrice);
      profitLine.textContent = `Auto Kamai: ${fmtRs(prod.estimatedCommission)} · Extra Margin: ${fmtRs(extraMargin)} · Total: ${fmtRs(prod.estimatedCommission + extraMargin)}`;
    };
    updateProfit();
    priceInput.addEventListener("input", updateProfit);

    const saveBtn = h("button", { type: "button", class: "btn btn-sm" }, saved ? "Update Link" : "Save My Link");
    saveBtn.addEventListener("click", async () => {
      const customPrice = Math.round(Number(priceInput.value) || prod.basePrice);
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        await apiAuth("/api/reseller/links", "POST", { productId: prod.id, customPrice });
        showMsg(`Link saved for "${prod.title}" at ${fmtRs(customPrice)}!`, "success");
        await loadResellerWorkspace();
      } catch (err) {
        showMsg(err.message, "error");
        saveBtn.disabled = false;
        saveBtn.textContent = saved ? "Update Link" : "Save My Link";
      }
    });

    const copyLinkBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Copy Link");
    copyLinkBtn.addEventListener("click", () => {
      const price = Math.max(prod.basePrice, Math.round(Number(priceInput.value) || prod.basePrice));
      copyText(buildProductShareUrl(prod, price), "Referral product link copied!", copyLinkBtn);
    });

    const waBtn = h("a", {
      class: "btn btn-whatsapp btn-sm",
      href: waShareHref(buildProductWaMessage(prod, defaultCustom)),
      target: "_blank",
      rel: "noopener noreferrer"
    }, "WhatsApp");
    priceInput.addEventListener("input", () => {
      const price = Math.max(prod.basePrice, Math.round(Number(priceInput.value) || prod.basePrice));
      waBtn.setAttribute("href", waShareHref(buildProductWaMessage(prod, price)));
    });

    const imgUrl = safeSrc(prod.imageUrl);
    return h("article", { class: `wm-aff-card${saved ? " is-saved" : ""}` },
      h("div", { class: "wm-aff-media" },
        imgUrl ? h("img", { src: imgUrl, alt: prod.title, loading: "lazy" }) : h("div", { class: "wm-shop-ph-icon", text: (prod.category || "P").slice(0, 1).toUpperCase() }),
        h("span", { class: "wm-aff-comm-badge", text: `+${fmtRs(prod.estimatedCommission)} Kamai` })
      ),
      h("div", { class: "wm-aff-body" },
        h("p", { class: "wm-aff-meta", text: `${prod.shopName} · ${prod.shopCity} · ${prod.category}` }),
        h("h3", { text: prod.title }),
        h("div", { class: "wm-aff-price-row" },
          h("span", { class: "hint", text: "Shop Rate" }),
          h("strong", { text: fmtRs(prod.basePrice) })
        ),
        h("div", { class: "wm-aff-margin-box" },
          h("label", { text: "Apna Selling Rate (Rs):" }),
          h("div", { class: "wm-aff-margin-row" },
            priceInput,
            saved ? h("span", { class: "wm-ws-status-chip is-approved", text: "Saved" }) : null
          ),
          profitLine
        ),
        h("div", { class: "wm-aff-actions" }, saveBtn, waBtn, copyLinkBtn)
      )
    );
  }));
}

function renderSavedLinks() {
  const wrap = $("#rwLinksWrap");
  if (!wrap || !workspaceData) return;
  const links = Array.isArray(workspaceData.links) ? workspaceData.links : [];
  if ($("#rwLinksCount")) $("#rwLinksCount").textContent = String(links.length);
  if (!links.length) {
    wrap.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi koi link save nahi hai. Full Catalog se apna selling rate set kar ke Save karein." }));
    return;
  }
  const rows = links.map(lnk => {
    const shareUrl = `${location.origin}${lnk.sharePath || `/shops.html?shop=${encodeURIComponent(lnk.shopId)}&product=${encodeURIComponent(lnk.productId)}&ref=${encodeURIComponent(currentCode)}`}`;
    const waText = `${lnk.productTitle}\nRate: ${fmtRs(lnk.customPrice)}\nDukaan: ${lnk.shopName} (${lnk.shopCity})\nOrder karein:\n${shareUrl}\nReferral Code: ${currentCode}`;
    const copyRowBtn = h("button", { type: "button", class: "btn btn-sm" }, "Copy");
    copyRowBtn.addEventListener("click", () => copyText(shareUrl, "Link copied!", copyRowBtn));
    const removeBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Remove");
    removeBtn.addEventListener("click", async () => {
      removeBtn.disabled = true;
      try {
        await apiAuth(`/api/reseller/links/${encodeURIComponent(lnk.id)}`, "DELETE");
        await loadResellerWorkspace();
      } catch (err) {
        showMsg(err.message, "error");
        removeBtn.disabled = false;
      }
    });
    return h("tr", {},
      h("td", {}, h("strong", { text: lnk.productTitle }), h("div", { class: "hint", text: `${lnk.shopName} · ${lnk.shopCity}` })),
      h("td", { text: fmtRs(lnk.basePrice) }),
      h("td", {}, h("strong", { text: fmtRs(lnk.customPrice) })),
      h("td", { text: fmtRs(lnk.margin) }),
      h("td", { text: `${lnk.ordersCount || 0} orders` }),
      h("td", {},
        h("div", { style: "display:flex;gap:6px;flex-wrap:wrap" },
          h("a", { class: "btn btn-whatsapp btn-sm", href: waShareHref(waText), target: "_blank", rel: "noopener noreferrer" }, "WhatsApp"),
          copyRowBtn,
          removeBtn
        )
      )
    );
  });
  wrap.replaceChildren(h("div", { class: "wm-ledger-wrap" },
    h("table", { class: "wm-ledger-table" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Product" }),
        h("th", { text: "Shop Rate" }),
        h("th", { text: "My Rate" }),
        h("th", { text: "Margin" }),
        h("th", { text: "Orders" }),
        h("th", { text: "Actions" })
      )),
      h("tbody", {}, ...rows)
    )
  ));
}

function renderWithdrawalsTable(wrapId, list) {
  const wrap = $(wrapId);
  if (!wrap) return;
  if (!Array.isArray(list) || !list.length) {
    wrap.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi koi withdrawal request nahi hai. Kam se kam Rs 500 hone par Paisa Nikalo dabayein." }));
    return;
  }
  wrap.replaceChildren(h("div", { class: "wm-ledger-wrap" },
    h("table", { class: "wm-ledger-table" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Date" }),
        h("th", { text: "Rakham" }),
        h("th", { text: "Account" }),
        h("th", { text: "Status" }),
        h("th", { text: "Ref" })
      )),
      h("tbody", {}, ...list.map(w => h("tr", {},
        h("td", { text: fmtDate(w.createdAt) }),
        h("td", {}, h("strong", { text: fmtRs(w.amount) })),
        h("td", { text: `${w.payoutMethod || ""} · ${w.payoutNumber || ""}` }),
        h("td", {}, h("span", { class: `wm-ws-status-chip ${statusChipClass(w.status)}`, text: w.status })),
        h("td", { text: [w.txRef ? `Ref: ${w.txRef}` : "", w.adminNote || ""].filter(Boolean).join(" · ") || "—" })
      )))
    )
  ));
}

function renderReferredShops() {
  const wrap = $("#rwShopsWrap");
  if (!wrap || !workspaceData) return;
  const shops = Array.isArray(workspaceData.referredShops) ? workspaceData.referredShops : [];
  if (!shops.length) {
    wrap.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi koi dukaan refer nahi hui. Upar Dukaan Invite Link share karein." }));
    return;
  }
  wrap.replaceChildren(h("div", { class: "wm-ledger-wrap" },
    h("table", { class: "wm-ledger-table" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Dukaan" }),
        h("th", { text: "Shehar" }),
        h("th", { text: "Plan" }),
        h("th", { text: "Status" })
      )),
      h("tbody", {}, ...shops.map(s => h("tr", {},
        h("td", {}, h("strong", { text: s.name })),
        h("td", { text: s.city || "—" }),
        h("td", { text: s.planTier || "FREE" }),
        h("td", {}, h("span", { class: `wm-ws-status-chip ${statusChipClass(s.status)}`, text: s.status }))
      )))
    )
  ));
}

async function loadResellerWorkspace() {
  if (!currentUser) return;
  try {
    const data = await apiAuth("/api/reseller/workspace");
    if (!data.approved) {
      if (currentReseller) renderResellerGate({ ...currentReseller, status: data.status, adminNote: data.adminNote });
      return;
    }
    workspaceData = data;
    currentReseller = data.reseller;
    currentCode = data.reseller.code;
    const w = data.wallet || {};
    const lvl = data.level || { number: 1, name: "Bronze Reseller", nextName: "Silver", nextBonusPct: 10, progressPct: 0, ordersRemaining: 5 };
    const avail = Number(w.availableBalance) || 0;
    const reserved = Number(w.reservedWithdrawals) || 0;
    const minW = Number(w.minWithdraw) || MIN_WITHDRAW;

    const rName = firstName(data.reseller.displayName, "Reseller");
    if ($("#rdGreeting")) $("#rdGreeting").textContent = `Salaam ${rName}, 👋`;
    setAvatar($("#rdAvatar"), data.reseller.displayName);

    const lvlShort = String(lvl.name || "Bronze").replace(/\s*Reseller$/i, "");
    if ($("#rdLevelName")) $("#rdLevelName").textContent = lvl.name || "Bronze Reseller";
    if ($("#rdLevelNum")) $("#rdLevelNum").textContent = `Level ${lvl.number || 1}`;
    if ($("#rdTierShort")) $("#rdTierShort").textContent = lvlShort;
    const badgeEl = $("#rdLevelBadge");
    if (badgeEl) {
      const slug = lvlShort.toLowerCase();
      badgeEl.className = `rd-level-badge is-${["bronze", "silver", "gold", "platinum"].includes(slug) ? slug : "bronze"}`;
    }

    const delta = Number(w.todayVsYesterdayPct) || 0;
    if ($("#rdDeltaPill")) $("#rdDeltaPill").textContent = `${delta >= 0 ? "↗" : "↘"} ${delta >= 0 ? "+" : ""}${delta}% kal se`;
    renderResellerAmounts();

    // Agla Level progress
    if (lvl.nextName) {
      if ($("#rdNextLevelTitle")) $("#rdNextLevelTitle").textContent = `Agla Level ${lvl.nextName}`;
      if ($("#rdNextLevelPct")) $("#rdNextLevelPct").textContent = `${lvl.progressPct}%`;
      if ($("#rdNextLevelFill")) $("#rdNextLevelFill").style.width = `${lvl.progressPct}%`;
      if ($("#rdNextLevelTrack")) $("#rdNextLevelTrack").setAttribute("aria-valuenow", String(lvl.progressPct));
      if ($("#rdNextLevelSub")) $("#rdNextLevelSub").textContent = `Sirf ${lvl.ordersRemaining} order aur, kamai ${lvl.nextBonusPct}% zyada milegi.`;
    } else {
      if ($("#rdNextLevelTitle")) $("#rdNextLevelTitle").textContent = "Top Level Achieved!";
      if ($("#rdNextLevelPct")) $("#rdNextLevelPct").textContent = "100%";
      if ($("#rdNextLevelFill")) $("#rdNextLevelFill").style.width = "100%";
      if ($("#rdNextLevelSub")) $("#rdNextLevelSub").textContent = "Aap Platinum Reseller hain — sab se zyada kamai active hai!";
    }

    // Referral code & links
    if ($("#myRefCodeText")) $("#myRefCodeText").textContent = currentCode;
    if ($("#rdCodeInline")) $("#rdCodeInline").textContent = currentCode;
    const uniqueRefUrl = `${location.origin}${data.reseller.referralLinkPath || `/shops.html?ref=${encodeURIComponent(currentCode)}`}`;
    const shopInviteUrl = `${location.origin}${data.reseller.shopInvitePath || `/shop-manager.html?ref=${encodeURIComponent(currentCode)}`}`;
    if ($("#rwShopInviteInput")) $("#rwShopInviteInput").value = shopInviteUrl;
    if ($("#rwWaShareLinkBtn")) {
      const waText = `Assalam-o-Alaikum! Wapas Mila Bazaar se verified products order karein (COD / Easypaisa / JazzCash):\n${uniqueRefUrl}\nReferral Code: ${currentCode}`;
      $("#rwWaShareLinkBtn").href = waShareHref(waText);
    }

    // KPI tiles: Click, Order, Wapsi
    if ($("#rdClicksCount")) $("#rdClicksCount").textContent = String(w.clicks || 0);
    if ($("#rdOrdersCount")) $("#rdOrdersCount").textContent = String(w.totalOrdersGenerated || 0);
    if ($("#rdWapsiCount")) $("#rdWapsiCount").textContent = String(w.returnedOrders || 0);

    // Withdraw modal prep
    if ($("#kpiAvailable")) $("#kpiAvailable").textContent = fmtPkr(avail);
    const pct = Math.min(100, Math.round((avail / minW) * 100));
    if ($("#withdrawProgressFill")) $("#withdrawProgressFill").style.width = `${pct}%`;
    if ($("#withdrawProgressText")) $("#withdrawProgressText").textContent = `${fmtRs(avail)} / ${fmtRs(minW)} ready (${pct}%)`;
    if ($("#withdrawReservedText")) $("#withdrawReservedText").textContent = reserved > 0 ? `${fmtRs(reserved)} pending` : "";
    if ($("#rwPayTitle")) $("#rwPayTitle").textContent = data.reseller.payoutTitle || data.reseller.displayName || "—";
    if ($("#rwPayNumber")) $("#rwPayNumber").textContent = data.reseller.payoutNumber || "—";
    const savedMethod = data.reseller.payoutMethod === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA";
    const rRadio = document.querySelector(`input[name="rdPayMethod"][value="${savedMethod}"]`);
    if (rRadio) rRadio.checked = true;

    const canWithdraw = avail >= minW;
    if ($("#rwWithdrawBtn")) $("#rwWithdrawBtn").disabled = !canWithdraw;
    if ($("#rwWithdrawAmount")) {
      $("#rwWithdrawAmount").max = String(Math.max(minW, avail));
      $("#rwWithdrawAmount").value = canWithdraw ? String(avail) : "";
    }
    if ($("#rwWithdrawHint")) {
      $("#rwWithdrawHint").textContent = canWithdraw
        ? `${fmtRs(minW)} se ${fmtRs(avail)} tak Easypaisa / JazzCash me mangwayein.`
        : `Paisa nikalnay ke liye ${fmtRs(minW - avail)} aur kamayein.`;
    }

    renderBestsellers();
    renderResellerOrders();
    renderCatalog();
    renderSavedLinks();
    renderWithdrawalsTable("#rwWithdrawalsWrap", data.withdrawals);
    renderReferredShops();
    renderResellerGate(data.reseller);
  } catch (err) {
    showMsg(err.message, "error");
  }
}

// ---------- PARTNER DASHBOARD ----------
function renderPartnerGate(p) {
  const pendingCard = $("#partnerPendingCard");
  const applyCard = $("#partnerApplyCard");
  const wsBox = $("#partnerWorkspaceBox");
  if (!pendingCard || !applyCard || !wsBox) return;

  if (!p) {
    pendingCard.hidden = true;
    wsBox.hidden = true;
    applyCard.hidden = false;
    if (currentUser && $("#partName") && !$("#partName").value) {
      $("#partName").value = currentUser.displayName || "";
    }
    if (currentUser && $("#partPayoutTitle") && !$("#partPayoutTitle").value) {
      $("#partPayoutTitle").value = currentUser.displayName || "";
    }
    updateDashboardBodyClass();
    return;
  }

  if ($("#pdHoldAlert")) $("#pdHoldAlert").hidden = !p.payoutHold;
  if ($("#partnerPayoutHoldBanner")) $("#partnerPayoutHoldBanner").hidden = !p.payoutHold;
  if (p.status === "APPROVED" && !editingPartner) {
    pendingCard.hidden = true;
    applyCard.hidden = true;
    wsBox.hidden = false;
    updateDashboardBodyClass();
    return;
  }

  wsBox.hidden = true;
  if (editingPartner) {
    pendingCard.hidden = true;
    applyCard.hidden = false;
    prefillPartnerForm(p);
    updateDashboardBodyClass();
    return;
  }

  applyCard.hidden = true;
  pendingCard.hidden = false;
  const rejected = p.status === "REJECTED";
  $("#partnerStatusBanner").className = `wm-ws-status-banner ${rejected ? "is-rejected" : "is-pending"}`;
  $("#partnerStatusChip").className = `wm-ws-status-chip ${rejected ? "is-rejected" : "is-pending"}`;
  $("#partnerStatusChip").textContent = rejected ? "Dobara Check Zaroori" : (p.payoutHold ? "Wallet Check Jaari Hai" : "Admin Check Jaari Hai");
  $("#partnerStatusTitle").textContent = rejected ? "Partner request dobara check karein" : "Aapki Partner request Admin ke paas hai";
  $("#partnerStatusDesc").textContent = rejected
    ? (p.adminNote ? `Admin note: ${p.adminNote}` : "Detail sahi kar ke dobara bhejein.")
    : "Admin approval ke baad aapka Partner Dashboard khud khul jayega.";
  $("#editPartnerAppBtn").hidden = !rejected;
  $("#partnerSubmittedGrid").replaceChildren(
    detailBox("Pura Naam", p.name),
    detailBox("Shehar", p.city),
    detailBox("WhatsApp", p.whatsapp),
    detailBox("Method", p.payoutMethod || "EASYPAISA"),
    detailBox("Account Naam", p.payoutTitle || p.name),
    detailBox("Wallet #", p.payoutNumber || p.whatsapp)
  );
  updateDashboardBodyClass();
}

function renderPartnerShops() {
  const wrap = $("#pdShopsList");
  const toggleBtn = $("#pdToggleAllShopsBtn");
  if (!wrap || !partnerWorkspaceData) return;
  const shops = Array.isArray(partnerWorkspaceData.shops) ? partnerWorkspaceData.shops : [];
  if ($("#pdShopsCount")) $("#pdShopsCount").textContent = String(shops.length);
  if (toggleBtn) {
    toggleBtn.hidden = shops.length <= 4;
    toggleBtn.textContent = showAllPartnerShops ? "Kam Dekho ›" : "Sab Dekho ›";
  }
  const items = showAllPartnerShops ? shops : shops.slice(0, 4);
  if (!items.length) {
    wrap.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi koi dukaan add nahi hui. Upar Nayi Dukaan Add Karo dabayein." }));
    return;
  }
  wrap.replaceChildren(...items.map(s => {
    let badgeText = "Free Shop";
    let badgeCls = "is-free";
    let icoCls = "is-paid";
    if (s.state === "DEAL_ACTIVE") {
      badgeText = "● Deal Chal Rahi";
      badgeCls = "is-deal";
      icoCls = "is-deal";
    } else if (s.state === "EXPIRED") {
      badgeText = "● Mahina Khatam";
      badgeCls = "is-expired";
      icoCls = "is-expired";
    } else if (s.state === "EXPIRING_SOON") {
      badgeText = `● ${Math.max(1, s.daysLeft || 1)} Din Bache`;
      badgeCls = "is-expired";
      icoCls = "is-expired";
    } else if (s.state === "PAID") {
      badgeText = "✓ Mahina Paid";
      badgeCls = "is-paid";
      icoCls = "is-paid";
    }
    const waText = (s.state === "EXPIRED" || s.state === "EXPIRING_SOON")
      ? `Assalam-o-Alaikum ${s.name}! Aapki Wapas Mila dukaan ka mahina ${s.state === "EXPIRED" ? "khatam ho gaya hai" : `${Math.max(1, s.daysLeft || 1)} din me khatam hone wala hai`}. Renew karane ke liye rabta karein.`
      : `Assalam-o-Alaikum ${s.name}! Wapas Mila Partner se rabta.`;
    return h("div", { class: "pd-shop-row" },
      h("div", { class: `pd-shop-ico ${icoCls}`, "aria-hidden": "true", text: "🏪" }),
      h("div", { class: "pd-shop-copy" },
        h("strong", { text: s.name }),
        h("span", { text: [s.city, badgeText.replace(/^[●✓]\s*/, "")].filter(Boolean).join(" • ") })
      ),
      h("span", { class: `pd-shop-badge ${badgeCls}`, text: badgeText }),
      h("a", {
        class: "pd-wa-circle",
        href: waDirectHref(s.whatsapp, waText),
        target: "_blank",
        rel: "noopener noreferrer",
        "aria-label": `${s.name} WhatsApp`
      }, "WA")
    );
  }));
}

function renderPartnerTeam() {
  const wrap = $("#pdTeamList");
  if (!wrap || !partnerWorkspaceData) return;
  const team = Array.isArray(partnerWorkspaceData.team) ? partnerWorkspaceData.team : [];
  if ($("#pdTeamCount")) $("#pdTeamCount").textContent = `${team.length} Member${team.length === 1 ? "" : "s"}`;
  if (!team.length) {
    wrap.replaceChildren(h("p", { class: "wm-mkt-empty", text: "Abhi koi reseller team me nahi. Reseller Banao button se invite bhejein." }));
    return;
  }
  wrap.replaceChildren(...team.map(m => h("div", { class: "pd-team-row" },
    h("div", { class: "pd-team-avatar", "aria-hidden": "true", text: firstName(m.displayName, "R").slice(0, 1).toUpperCase() }),
    h("div", { class: "pd-team-copy" },
      h("strong", { text: m.displayName }),
      h("span", { text: `Reseller • ${m.city || "Pakistan"}` })
    ),
    h("div", { class: "pd-share-chip" },
      h("small", { text: "Mera Hissa" }),
      h("strong", { text: fmtRs(m.partnerShareEarned) })
    )
  )));
}

async function loadPartnerWorkspace() {
  if (!currentUser) return;
  try {
    const data = await apiAuth("/api/partner/workspace");
    if (!data.approved) return;
    partnerWorkspaceData = data;
    currentPartner = data.partner;
    currentPartnerCode = data.partner.partnerCode || "";
    const p = data.partner;
    const w = data.wallet || {};
    const lvl = data.level || { number: 1, name: "Bronze Partner", shortName: "Bronze", nextName: "Silver", progressPct: 0, shopsRemaining: 3 };

    const pName = firstName(p.name || p.shopName, "Partner");
    if ($("#pdGreeting")) $("#pdGreeting").textContent = `Salaam ${pName} 👋`;
    setAvatar($("#pdAvatar"), p.name || p.shopName);
    if ($("#pdAreaBadge")) $("#pdAreaBadge").textContent = `📍 ${p.city || "Pakistan"} Area Partner`;
    if ($("#pdLevelText")) $("#pdLevelText").textContent = `${lvl.name} Level ${lvl.number}`;
    if ($("#pdLevelPill")) $("#pdLevelPill").textContent = `★ Level ${lvl.number}`;
    if ($("#pdLevelIcon")) $("#pdLevelIcon").textContent = lvl.number >= 4 ? "💎" : "🏆";
    if ($("#pdLevelBadge")) {
      $("#pdLevelBadge").className = `pd-level-badge ${lvl.number >= 4 ? "is-diamond" : "is-gold"}`;
    }

    if ($("#pdTodayEarned")) $("#pdTodayEarned").textContent = fmtRs(w.todayEarnings);
    if ($("#pdMonthEarned")) $("#pdMonthEarned").textContent = fmtRs(w.monthEarnings);
    if ($("#pdPendingEarned")) $("#pdPendingEarned").textContent = fmtRs(w.pendingEarnings);
    if ($("#pdPaidEarned")) $("#pdPaidEarned").textContent = fmtRs(w.paidEarnings);

    // Yellow Aaj Ka Kaam card (3-day expiry warning)
    const exp = Array.isArray(data.expiringShops) ? data.expiringShops : [];
    const taskCard = $("#pdTaskCard");
    const taskText = $("#pdTaskText");
    const taskWa = $("#pdTaskWaBtn");
    if (exp.length) {
      if (taskCard) taskCard.classList.add("has-alert");
      if (taskText) {
        taskText.textContent = exp.length === 1
          ? `${exp[0].name} ka mahina khatam honay wala hai`
          : `${exp.length} dukaanon ka mahina khatam honay wala hai`;
      }
      if (taskWa) {
        const firstShop = exp[0];
        const msg = `Assalam-o-Alaikum ${firstShop.name}! Aapki Wapas Mila dukaan ka mahina ${firstShop.state === "EXPIRED" ? "khatam ho gaya hai" : `${Math.max(1, firstShop.daysLeft || 1)} din me khatam hone wala hai`}. Renew karane ke liye rabta karein.`;
        taskWa.href = waDirectHref(firstShop.whatsapp, msg);
        taskWa.hidden = false;
      }
    } else {
      if (taskCard) taskCard.classList.remove("has-alert");
      if (taskText) taskText.textContent = "Sab dukaanen safe hain — 3 din me koi expiry nahi.";
      if (taskWa) taskWa.hidden = true;
    }

    // Agla Level progress
    if (lvl.nextName) {
      if ($("#pdNextLevelTitle")) $("#pdNextLevelTitle").textContent = `Agla Level ${lvl.nextName}`;
      if ($("#pdNextLevelPct")) $("#pdNextLevelPct").textContent = `${lvl.progressPct}%`;
      if ($("#pdNextLevelFill")) $("#pdNextLevelFill").style.width = `${lvl.progressPct}%`;
      if ($("#pdNextLevelTrack")) $("#pdNextLevelTrack").setAttribute("aria-valuenow", String(lvl.progressPct));
      if ($("#pdNextLevelRemain")) $("#pdNextLevelRemain").textContent = `Sirf ${lvl.shopsRemaining} dukaanen aur`;
      if ($("#pdNextLevelGoal")) $("#pdNextLevelGoal").textContent = `${lvl.nextName} bannay ke liye`;
    } else {
      if ($("#pdNextLevelTitle")) $("#pdNextLevelTitle").textContent = "Diamond Partner Complete!";
      if ($("#pdNextLevelPct")) $("#pdNextLevelPct").textContent = "100%";
      if ($("#pdNextLevelFill")) $("#pdNextLevelFill").style.width = "100%";
      if ($("#pdNextLevelRemain")) $("#pdNextLevelRemain").textContent = "Top level unlocked";
      if ($("#pdNextLevelGoal")) $("#pdNextLevelGoal").textContent = "Shabash!";
    }

    // Kamai Kahan Se Aayi
    const sAmt = Number(w.fromShops) || 0;
    const dAmt = Number(w.fromDeals) || 0;
    const tAmt = Number(w.fromTeam) || 0;
    const maxSrc = Math.max(1, sAmt + dAmt + tAmt);
    if ($("#pdFromShops")) $("#pdFromShops").textContent = fmtRs(sAmt);
    if ($("#pdFromDeals")) $("#pdFromDeals").textContent = fmtRs(dAmt);
    if ($("#pdFromTeam")) $("#pdFromTeam").textContent = fmtRs(tAmt);
    if ($("#pdBarShops")) $("#pdBarShops").style.width = `${Math.round((sAmt / maxSrc) * 100)}%`;
    if ($("#pdBarDeals")) $("#pdBarDeals").style.width = `${Math.round((dAmt / maxSrc) * 100)}%`;
    if ($("#pdBarTeam")) $("#pdBarTeam").style.width = `${Math.round((tAmt / maxSrc) * 100)}%`;

    // 2 Big Action Buttons
    const shopInviteUrl = `${location.origin}${p.shopInvitePath || `/shop-manager.html?ref=${encodeURIComponent(currentPartnerCode)}`}`;
    const resellerInviteUrl = `${location.origin}${p.resellerInvitePath || `/partners.html?pref=${encodeURIComponent(currentPartnerCode)}#reseller`}`;
    if ($("#pdAddShopBtn")) $("#pdAddShopBtn").href = shopInviteUrl;
    if ($("#pdAddResellerBtn")) {
      const inviteWa = `Assalam-o-Alaikum! Wapas Mila par Reseller ban kar mahana achi kamai karein (zero investment).\nMera Partner Code: ${currentPartnerCode}\nApply karein: ${resellerInviteUrl}`;
      $("#pdAddResellerBtn").href = waShareHref(inviteWa);
      $("#pdAddResellerBtn").target = "_blank";
      $("#pdAddResellerBtn").rel = "noopener noreferrer";
    }

    // Mera Link
    const pRefUrl = `${location.origin}${p.referralLinkPath || `/shops.html?ref=${encodeURIComponent(currentPartnerCode)}`}`;
    if ($("#pwPartnerCodeText")) $("#pwPartnerCodeText").textContent = currentPartnerCode || "PARTNER";
    if ($("#pwRefLinkInput")) $("#pwRefLinkInput").value = pRefUrl;
    if ($("#pwDirLinkInput")) $("#pwDirLinkInput").value = shopInviteUrl;
    if ($("#pwWaShareBtn")) {
      const waText = `Assalam-o-Alaikum! Main Wapas Mila ka Verified ${p.city || ""} Area Partner hoon.\nApni dukaan online karein ya verified shopping karein:\n${pRefUrl}\nPartner Code: ${currentPartnerCode}`;
      $("#pwWaShareBtn").href = waShareHref(waText);
    }

    // Settings inputs
    if ($("#pwPayoutMethod")) $("#pwPayoutMethod").value = p.payoutMethod === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA";
    if ($("#pwPayoutNumber")) $("#pwPayoutNumber").value = p.payoutNumber || p.whatsapp || "";
    if ($("#pwHours")) $("#pwHours").value = p.operatingHours || "9:00 AM – 9:00 PM";
    if ($("#pwAddress")) $("#pwAddress").value = p.address || "";
    if ($("#pwNote")) $("#pwNote").value = p.message || "";

    // Withdraw modal
    const avail = Number(w.availableBalance) || 0;
    const reserved = Number(w.reservedWithdrawals) || 0;
    const minW = Number(w.minWithdraw) || MIN_WITHDRAW;
    const pct = Math.min(100, Math.round((avail / minW) * 100));
    if ($("#pdAvailableBalance")) $("#pdAvailableBalance").textContent = fmtPkr(avail);
    if ($("#pdWithdrawFill")) $("#pdWithdrawFill").style.width = `${pct}%`;
    if ($("#pdWithdrawProgressText")) $("#pdWithdrawProgressText").textContent = `${fmtRs(avail)} / ${fmtRs(minW)} ready (${pct}%)`;
    if ($("#pdWithdrawReservedText")) $("#pdWithdrawReservedText").textContent = reserved > 0 ? `${fmtRs(reserved)} pending` : "";
    if ($("#pdWithdrawNumber")) $("#pdWithdrawNumber").value = p.payoutNumber || p.whatsapp || "";
    const pMethod = p.payoutMethod === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA";
    const pRadio = document.querySelector(`input[name="pdPayMethod"][value="${pMethod}"]`);
    if (pRadio) pRadio.checked = true;
    const canW = avail >= minW;
    if ($("#pdWithdrawBtn")) $("#pdWithdrawBtn").disabled = !canW;
    if ($("#pdWithdrawAmount")) {
      $("#pdWithdrawAmount").max = String(Math.max(minW, avail));
      $("#pdWithdrawAmount").value = canW ? String(avail) : "";
    }
    if ($("#pdWithdrawHint")) {
      $("#pdWithdrawHint").textContent = canW
        ? `${fmtRs(minW)} se ${fmtRs(avail)} tak Easypaisa / JazzCash me mangwayein.`
        : `Paisa nikalnay ke liye ${fmtRs(minW - avail)} aur kamayein.`;
    }

    renderPartnerShops();
    renderPartnerTeam();
    renderWithdrawalsTable("#pdWithdrawalsWrap", data.withdrawals);
    renderPartnerGate(p);
  } catch (err) {
    showMsg(err.message, "error");
  }
}

// ---------- Initial Status Loader ----------
async function loadMyPartnerStatus() {
  if (!currentUser) return;
  try {
    const data = await apiAuth("/api/my/partner-status");
    currentReseller = data.reseller || null;
    currentPartner = data.partner || null;
    if (currentReseller?.code) currentCode = currentReseller.code;
    if (currentPartner?.partnerCode) currentPartnerCode = currentPartner.partnerCode;
    renderResellerGate(currentReseller);
    renderPartnerGate(currentPartner);
    const tasks = [];
    if (currentReseller && (currentReseller.status === "APPROVED" || currentReseller.status === "ACTIVE")) {
      tasks.push(loadResellerWorkspace());
    }
    if (currentPartner && currentPartner.status === "APPROVED") {
      tasks.push(loadPartnerWorkspace());
    }
    await Promise.all(tasks);
  } catch (err) {
    showMsg(err.message, "error");
  }
}

// ---------- Event Listeners ----------
$("#editResellerAppBtn")?.addEventListener("click", () => { editingReseller = true; renderResellerGate(currentReseller); });
$("#cancelResellerEditBtn")?.addEventListener("click", () => { editingReseller = false; renderResellerGate(currentReseller); });
$("#editPartnerAppBtn")?.addEventListener("click", () => { editingPartner = true; renderPartnerGate(currentPartner); });

$("#rwProdSearch")?.addEventListener("input", renderCatalog);
$("#rwProdCategory")?.addEventListener("change", renderCatalog);
$("#rwRefreshBtn")?.addEventListener("click", () => loadResellerWorkspace());
$("#rdRefreshTopBtn")?.addEventListener("click", () => loadResellerWorkspace());
$("#pdRefreshTopBtn")?.addEventListener("click", () => loadPartnerWorkspace());

$("#rdEyeToggle")?.addEventListener("click", () => {
  earningsHidden = !earningsHidden;
  renderResellerAmounts();
});

$("#rdLevelJumpBtn")?.addEventListener("click", () => {
  $("#rdLevelCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
});

$("#rdSeeAllProdsBtn")?.addEventListener("click", () => {
  switchRwSubtab("catalog");
  $("#rdToolsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

$("#rdSeeAllOrdersBtn")?.addEventListener("click", () => {
  showAllOrders = !showAllOrders;
  renderResellerOrders();
});

$("#pdToggleAllShopsBtn")?.addEventListener("click", () => {
  showAllPartnerShops = !showAllPartnerShops;
  renderPartnerShops();
});

$("#rdOpenWithdrawBtn")?.addEventListener("click", () => {
  const dlg = $("#rdWithdrawDialog");
  showInlineMsg("#rwWithdrawMsg", "");
  if (dlg?.showModal) dlg.showModal();
  else if (dlg) dlg.open = true;
});
$("#rdCloseWithdrawBtn")?.addEventListener("click", () => $("#rdWithdrawDialog")?.close());

$("#pdOpenWithdrawBtn")?.addEventListener("click", () => {
  const dlg = $("#pdWithdrawDialog");
  showInlineMsg("#pdWithdrawMsg", "");
  if (dlg?.showModal) dlg.showModal();
  else if (dlg) dlg.open = true;
});
$("#pdCloseWithdrawBtn")?.addEventListener("click", () => $("#pdWithdrawDialog")?.close());

$("#copyRefCodeBtn")?.addEventListener("click", e => {
  if (currentCode) copyText(currentCode, `Referral code ${currentCode} copied!`, e.currentTarget);
});
$("#rwCopyUniqueLinkBtn")?.addEventListener("click", e => {
  if (!currentCode) return;
  const url = `${location.origin}${workspaceData?.reseller?.referralLinkPath || `/shops.html?ref=${encodeURIComponent(currentCode)}`}`;
  copyText(url, "Referral link copied!", e.currentTarget);
});
$("#rwCopyShopInviteBtn")?.addEventListener("click", e => {
  const val = $("#rwShopInviteInput")?.value;
  if (val) copyText(val, "Shop invite link copied!", e.currentTarget);
});

$("#pwCopyRefLinkBtn")?.addEventListener("click", e => {
  const val = $("#pwRefLinkInput")?.value;
  if (val) copyText(val, "Partner link copied!", e.currentTarget);
});

$("#resellerApplyForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  showInlineMsg("#resellerFormMsg", "");
  if (!currentUser) {
    location.href = "login.html?next=partners.html";
    return;
  }
  const fullName = $("#resFullName").value.trim();
  const phone = $("#resPhone").value.trim();
  const city = $("#resCity").value.trim();
  const payoutMethod = $("#resPayoutMethod").value === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA";
  const payoutTitle = $("#resPayoutTitle").value.trim();
  const payoutNumber = $("#resPayoutNumber").value.trim();
  const valErr = validateSimplePartnerForm({
    fullName, phone, city, payoutMethod, payoutNumber, payoutTitle,
    otpVerified: resOtp.state.verified && resOtp.state.phone === normalizePkPhone(phone)
  });
  if (valErr) {
    showInlineMsg("#resellerFormMsg", valErr, "error");
    return;
  }

  const btn = $("#resellerSubmitBtn");
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Bhej rahe hain...";
  try {
    const data = await apiAuth("/api/resellers/join", "POST", {
      fullName, phone, city,
      payoutMethod, payoutTitle, payoutNumber,
      whatsappVerifyToken: resOtp.state.verifyToken,
      partnerCode: getSavedPartnerRef()
    });
    editingReseller = false;
    currentReseller = data.reseller;
    currentCode = data.reseller.code;
    const okText = data.reseller.status === "APPROVED"
      ? "Reseller detail update ho gayi!"
      : `Request bhej di gayi (Code: ${data.reseller.code})! Admin approve karega to dashboard khul jayega.`;
    showMsg(okText, "success");
    showInlineMsg("#resellerFormMsg", okText, "success");
    await loadMyPartnerStatus();
  } catch (err) {
    showMsg(err.message, "error");
    showInlineMsg("#resellerFormMsg", err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

$("#rwWithdrawForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#rwWithdrawBtn");
  const amount = Math.round(Number($("#rwWithdrawAmount").value) || 0);
  const method = document.querySelector('input[name="rdPayMethod"]:checked')?.value || "EASYPAISA";
  if (amount < MIN_WITHDRAW) {
    showInlineMsg("#rwWithdrawMsg", `Kam se kam withdrawal ${fmtRs(MIN_WITHDRAW)} hai.`, "error");
    return;
  }
  btn.disabled = true;
  showInlineMsg("#rwWithdrawMsg", "");
  try {
    await apiAuth("/api/reseller/withdrawals", "POST", { amount, payoutMethod: method });
    showInlineMsg("#rwWithdrawMsg", `${fmtRs(amount)} ki request (${method}) bhej di gayi hai!`, "success");
    await loadResellerWorkspace();
  } catch (err) {
    showInlineMsg("#rwWithdrawMsg", err.message, "error");
    btn.disabled = false;
  }
});

$("#pdWithdrawForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#pdWithdrawBtn");
  const amount = Math.round(Number($("#pdWithdrawAmount").value) || 0);
  const method = document.querySelector('input[name="pdPayMethod"]:checked')?.value || "EASYPAISA";
  const payoutNumber = $("#pdWithdrawNumber")?.value.trim() || "";
  if (amount < MIN_WITHDRAW) {
    showInlineMsg("#pdWithdrawMsg", `Kam se kam withdrawal ${fmtRs(MIN_WITHDRAW)} hai.`, "error");
    return;
  }
  btn.disabled = true;
  showInlineMsg("#pdWithdrawMsg", "");
  try {
    await apiAuth("/api/partner/withdrawals", "POST", { amount, payoutMethod: method, payoutNumber });
    showInlineMsg("#pdWithdrawMsg", `${fmtRs(amount)} ki request (${method}) bhej di gayi hai!`, "success");
    await loadPartnerWorkspace();
  } catch (err) {
    showInlineMsg("#pdWithdrawMsg", err.message, "error");
    btn.disabled = false;
  }
});

$("#partnerForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  showInlineMsg("#partnerFormMsg", "");
  if (!currentUser) {
    location.href = "login.html?next=partners.html#partner";
    return;
  }
  const name = $("#partName").value.trim();
  const city = $("#partCity").value.trim();
  const whatsapp = $("#partWhatsapp").value.trim();
  const payoutMethod = $("#partPayoutMethod")?.value === "JAZZCASH" ? "JAZZCASH" : "EASYPAISA";
  const payoutNumber = ($("#partPayoutNumber")?.value || "").trim();
  const payoutTitle = ($("#partPayoutTitle")?.value || "").trim();
  const valErr = validateSimplePartnerForm({
    fullName: name, phone: whatsapp, city, payoutMethod, payoutNumber, payoutTitle,
    otpVerified: partOtp.state.verified && partOtp.state.phone === normalizePkPhone(whatsapp)
  });
  if (valErr) {
    showInlineMsg("#partnerFormMsg", valErr, "error");
    return;
  }

  const btn = $("#partnerSubmitBtn");
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Bhej rahe hain...";
  try {
    const data = await apiAuth("/api/partners/apply", "POST", {
      role: "CITY_PARTNER",
      name,
      city,
      whatsapp,
      payoutMethod,
      payoutNumber,
      payoutTitle,
      whatsappVerifyToken: partOtp.state.verifyToken
    });
    editingPartner = false;
    const pCode = data.partner?.partnerCode ? ` (Code: ${data.partner.partnerCode})` : "";
    const okText = `Partner request bhej di gayi${pCode}! Admin approve karega to dashboard khul jayega.`;
    showMsg(okText, "success");
    showInlineMsg("#partnerFormMsg", okText, "success");
    $("#partnerForm").reset();
    syncWalletToggle("partPayoutMethod", "EASYPAISA");
    partOtp.reset();
    await loadMyPartnerStatus();
  } catch (err) {
    showMsg(err.message, "error");
    showInlineMsg("#partnerFormMsg", err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

$("#pwUpdateForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#pwSaveBtn");
  btn.disabled = true;
  showInlineMsg("#pwSaveMsg", "");
  try {
    const data = await apiAuth("/api/partner/workspace", "PUT", {
      operatingHours: $("#pwHours").value.trim(),
      address: $("#pwAddress").value.trim(),
      message: $("#pwNote").value.trim(),
      payoutMethod: $("#pwPayoutMethod")?.value || "EASYPAISA",
      payoutNumber: $("#pwPayoutNumber")?.value.trim() || ""
    });
    currentPartner = data.partner;
    if (data.walletChanged) {
      showInlineMsg("#pwSaveMsg", "Wallet number badalne par account dobara Admin check ke liye bhej diya gaya hai.", "info");
      await loadMyPartnerStatus();
    } else {
      showInlineMsg("#pwSaveMsg", "Setting save ho gayi!", "success");
    }
  } catch (err) {
    showInlineMsg("#pwSaveMsg", err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

onAuthStateChanged(auth, user => {
  currentUser = user;
  if ($("#partnerAuthNotice")) $("#partnerAuthNotice").hidden = Boolean(user);
  const loginLink = $("#partnersLoginLink");
  if (loginLink) {
    loginLink.textContent = user ? "My Account" : "Login";
    loginLink.href = user ? "profile.html" : "login.html?next=partners.html";
  }
  if (user) {
    loadMyPartnerStatus();
  } else {
    currentReseller = null;
    currentPartner = null;
    renderResellerGate(null);
    renderPartnerGate(null);
  }
});
