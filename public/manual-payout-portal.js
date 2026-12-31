// Role-specific Manual Payout Wallets & Ledger for partners.html.
// Renders strictly inside #resellerWorkspaceBox (Reseller Dashboard) and
// #partnerWorkspaceBox (Partner Dashboard) — never outside dashboards.
import { auth, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  MANUAL_PAYOUT_ACCOUNT,
  ONBOARDING_FEE_PKR,
  PARTNER_ONBOARDING_COMMISSION_PKR,
  MIN_PARTNER_PAYOUT_PKR,
  MIN_RESELLER_PAYOUT_PKR
} from "./manual-payout-ledger-logic.js";

const fmtPkr = n => `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString("en-PK")}`;
const fmtTime = ms => (ms ? new Date(ms).toLocaleString() : "-");

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function statusBadge(st) {
  const key = String(st || "").toLowerCase();
  const map = {
    requested: ["Requested", "is-pend"],
    paid: ["Paid", "is-ok"],
    rejected: ["Rejected", "is-bad"],
    pending_approval: ["Pending", "is-pend"],
    approved_unpaid: ["Credited", "is-ok"],
    pending_delivery: ["Pending Delivery", "is-pend"],
    delivered_hold: ["48h Hold", "is-hold"],
    settled: ["Settled", "is-ok"],
    cancelled: ["Cancelled", "is-bad"]
  };
  const [label, cls] = map[key] || [key || "Pending", "is-pend"];
  return el("span", { class: `mp-status ${cls}`, text: label });
}

let currentUser = null;
let ledgerData = null;
let shopsList = [];
let productsByShop = new Map();

async function apiReq(path, method = "GET", body) {
  const headers = { "Content-Type": "application/json" };
  if (currentUser) {
    headers.Authorization = `Bearer ${await currentUser.getIdToken()}`;
  }
  const r = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

function showInlineMsg(box, text, isErr = false) {
  if (!box) return;
  box.hidden = !text;
  box.className = `mp-msg ${isErr ? "is-err" : "is-ok"}`;
  box.textContent = text || "";
}

async function copyAccountNumber(btn) {
  try {
    await navigator.clipboard.writeText(MANUAL_PAYOUT_ACCOUNT.number);
    const prev = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = prev; }, 1600);
  } catch {
    btn.textContent = MANUAL_PAYOUT_ACCOUNT.displayNumber;
  }
}

async function loadPublicCatalog() {
  try {
    const [shopsData, prodsData] = await Promise.all([
      fetch(`${API_BASE}/api/public/shops`).then(r => r.json()).catch(() => ({})),
      fetch(`${API_BASE}/api/public/products`).then(r => r.json()).catch(() => ({}))
    ]);
    shopsList = Array.isArray(shopsData.shops) ? shopsData.shops : [];
    productsByShop = new Map();
    for (const p of Array.isArray(prodsData.products) ? prodsData.products : []) {
      const sid = String(p.shopId || "");
      if (!sid) continue;
      if (!productsByShop.has(sid)) productsByShop.set(sid, []);
      productsByShop.get(sid).push(p);
    }
  } catch {
    shopsList = [];
    productsByShop = new Map();
  }
}

function ensureSlot(id, parent, anchor, className, insertBefore = false) {
  if (!parent) return null;
  let slot = document.getElementById(id);
  if (slot) return slot;
  slot = el("section", { id, class: className });
  if (anchor && anchor.parentElement === parent) {
    parent.insertBefore(slot, insertBefore ? anchor : anchor.nextSibling);
  } else {
    parent.append(slot);
  }
  return slot;
}

function ensureDashboardSlots() {
  const rdBox = document.getElementById("resellerWorkspaceBox");
  const pdBox = document.getElementById("partnerWorkspaceBox");
  return {
    rdSummary: rdBox ? ensureSlot("rdManualWalletSummary", rdBox, rdBox.querySelector(".rd-hero-card"), "mpd-slot mpd-summary-slot", false) : null,
    rdPanel: rdBox ? ensureSlot("rdManualLedgerPanel", rdBox, document.getElementById("rdToolsSection"), "mpd-slot mpd-panel-slot", true) : null,
    pdSummary: pdBox ? ensureSlot("pdManualWalletSummary", pdBox, pdBox.querySelector(".pd-hero-card"), "mpd-slot mpd-summary-slot", false) : null,
    pdPanel: pdBox ? ensureSlot("pdManualLedgerPanel", pdBox, pdBox.querySelector(".pd-settings-acc"), "mpd-slot mpd-panel-slot", true) : null
  };
}

function clearDashboardSlots() {
  ["rdManualWalletSummary", "rdManualLedgerPanel", "pdManualWalletSummary", "pdManualLedgerPanel"].forEach(id => {
    const node = document.getElementById(id);
    if (node) node.replaceChildren();
  });
}

function buildWalletSummaryCard({ title, roleLabel, wallet, minPayout, targetPanelId, focusInputId }) {
  const pending = Math.max(0, Number(wallet?.pending_pkr) || 0);
  const available = Math.max(0, Number(wallet?.available_pkr) || 0);
  const totalPaid = Math.max(0, Number(wallet?.total_paid_pkr) || 0);
  const ready = available >= minPayout;
  const pct = Math.max(0, Math.min(100, Math.round((available / Math.max(1, minPayout)) * 100)));
  const remaining = Math.max(0, minPayout - available);

  const jumpBtn = el("button", {
    type: "button",
    class: `mpd-jump-btn ${ready ? "is-ready" : ""}`,
    onclick: () => {
      const panel = document.getElementById(targetPanelId);
      if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
      const inp = document.getElementById(focusInputId);
      if (inp) setTimeout(() => inp.focus({ preventScroll: true }), 260);
    }
  }, ready ? "Withdraw Now" : "Open Payouts");

  return el("article", { class: `mpd-wallet-card ${ready ? "is-ready" : ""}`, "aria-label": title },
    el("div", { class: "mpd-wallet-head" },
      el("div", { class: "mpd-wallet-title-wrap" },
        el("h3", { text: title }),
        el("span", { class: "mpd-wallet-meta", text: `${roleLabel} · Min ${fmtPkr(minPayout)}` })
      ),
      el("span", { class: `mpd-state-text ${ready ? "is-ok" : "is-pend"}`, text: ready ? "Ready to withdraw" : `${fmtPkr(remaining)} left` })
    ),
    el("div", { class: "mpd-stats-grid" },
      el("div", { class: "mpd-stat" },
        el("span", { class: "mpd-stat-label", text: "Pending (48h)" }),
        el("strong", { class: "mpd-stat-val", text: fmtPkr(pending) })
      ),
      el("div", { class: "mpd-stat is-avail" },
        el("span", { class: "mpd-stat-label", text: "Available" }),
        el("strong", { class: "mpd-stat-val", text: fmtPkr(available) })
      ),
      el("div", { class: "mpd-stat" },
        el("span", { class: "mpd-stat-label", text: "Total Paid" }),
        el("strong", { class: "mpd-stat-val", text: fmtPkr(totalPaid) })
      )
    ),
    el("div", { class: "mpd-progress-row" },
      el("div", { class: "mpd-progress-col" },
        el("div", { class: "mpd-progress-track", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(minPayout), "aria-valuenow": String(Math.min(available, minPayout)) },
          el("span", { class: "mpd-progress-fill", style: `width:${pct}%` })
        ),
        el("span", { class: "mpd-progress-meta", text: `${fmtPkr(available)} / ${fmtPkr(minPayout)} minimum` })
      ),
      jumpBtn
    )
  );
}

function buildDepositAccountStrip() {
  const copyBtn = el("button", {
    type: "button",
    class: "mpd-copy-btn",
    onclick: () => copyAccountNumber(copyBtn)
  }, "Copy Number");

  return el("div", { class: "mpd-account-strip" },
    el("div", { class: "mpd-account-info" },
      el("span", { class: "mpd-account-kicker", text: "Official SadaPay Deposit Account" }),
      el("strong", { class: "mp-mono mpd-account-num", text: MANUAL_PAYOUT_ACCOUNT.displayNumber }),
      el("span", { class: "mpd-account-name", text: `SadaPay · ${MANUAL_PAYOUT_ACCOUNT.accountName}` })
    ),
    copyBtn
  );
}

function buildPayoutForm({ role, wallet, minPayout, idPrefix }) {
  const available = Math.max(0, Number(wallet?.available_pkr) || 0);
  const msg = el("div", { class: "mp-msg", hidden: true, role: "status" });
  const amountId = `${idPrefix}Amount`;
  const methodId = `${idPrefix}Method`;
  const numberId = `${idPrefix}Number`;

  const methodSel = el("select", { id: methodId },
    el("option", { value: "JazzCash", selected: wallet?.payout_method !== "Easypaisa", text: "JazzCash" }),
    el("option", { value: "Easypaisa", selected: wallet?.payout_method === "Easypaisa", text: "Easypaisa" })
  );
  const numberInp = el("input", {
    id: numberId,
    type: "tel",
    inputmode: "tel",
    maxlength: "15",
    placeholder: "03001234567",
    value: wallet?.payout_number || "",
    required: true
  });
  const amountInp = el("input", {
    id: amountId,
    type: "number",
    min: String(minPayout),
    step: "1",
    inputmode: "numeric",
    placeholder: String(minPayout),
    required: true
  });
  const btn = el("button", { type: "submit", class: "btn btn-sm mpd-submit-btn" }, "Request Payout");

  return el("form", {
    class: "mpd-card",
    onsubmit: async e => {
      e.preventDefault();
      btn.disabled = true;
      showInlineMsg(msg, "");
      try {
        await apiReq("/api/ledger/payout-requests", "POST", {
          role,
          amount_pkr: Number(amountInp.value),
          payout_method: methodSel.value,
          payout_number: numberInp.value.trim()
        });
        showInlineMsg(msg, "Payout request sent. Admin will transfer manually and record the paid TID.");
        amountInp.value = "";
        await refreshAll();
      } catch (err) {
        showInlineMsg(msg, err.message || "Could not submit payout request.", true);
      } finally {
        btn.disabled = false;
      }
    }
  },
    el("div", { class: "mpd-card-head" },
      el("div", {},
        el("h4", { text: "Request Manual Payout" }),
        el("p", { class: "mpd-card-sub", text: `Available: ${fmtPkr(available)} · Min withdrawal: ${fmtPkr(minPayout)}` })
      )
    ),
    el("div", { class: "mpd-form-grid" },
      el("div", { class: "mpd-field" },
        el("label", { for: amountId, text: "Amount (PKR)" }),
        amountInp
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: methodId, text: "Payout Method" }),
        methodSel
      ),
      el("div", { class: "mpd-field mpd-field-full" },
        el("label", { for: numberId, text: "JazzCash / Easypaisa Number" }),
        numberInp
      )
    ),
    el("div", { class: "mpd-card-foot" },
      el("span", { class: "mpd-helper-text", text: "Admin sends payment manually and adds your paid TID." }),
      btn
    ),
    msg
  );
}

function buildPartnerClaimForm(partnerWallet) {
  const msg = el("div", { class: "mp-msg", hidden: true, role: "status" });
  const shopField = shopsList.length
    ? el("select", { id: "mpPdClShop", required: true },
        el("option", { value: "", text: "Select shop" }),
        ...shopsList.map(s => el("option", { value: s.id, text: `${s.name || s.id}${s.city ? ` (${s.city})` : ""}` }))
      )
    : el("input", { id: "mpPdClShop", type: "text", placeholder: "Enter shop ID", required: true });

  const methodSel = el("select", { id: "mpPdClMethod" },
    el("option", { value: "SadaPay", text: "SadaPay" }),
    el("option", { value: "JazzCash", text: "JazzCash" }),
    el("option", { value: "Easypaisa", text: "Easypaisa" }),
    el("option", { value: "Bank", text: "Bank Transfer" })
  );
  const tidInp = el("input", { id: "mpPdClTid", type: "text", maxlength: "60", placeholder: "e.g. SP12345678", required: true });
  const payoutInp = el("input", {
    id: "mpPdClPayoutNum",
    type: "tel",
    inputmode: "tel",
    maxlength: "15",
    placeholder: "03001234567",
    value: partnerWallet?.payout_number || ""
  });
  const btn = el("button", { type: "submit", class: "btn btn-sm mpd-submit-btn" }, `Submit Rs. ${ONBOARDING_FEE_PKR} Claim`);

  return el("form", {
    class: "mpd-card",
    onsubmit: async e => {
      e.preventDefault();
      btn.disabled = true;
      showInlineMsg(msg, "");
      try {
        await apiReq("/api/ledger/onboarding-claims", "POST", {
          shop_id: shopField.value.trim(),
          fee_paid_pkr: ONBOARDING_FEE_PKR,
          payment_method: methodSel.value,
          payment_tid: tidInp.value.trim(),
          partner_payout_number: payoutInp.value.trim()
        });
        showInlineMsg(msg, `Onboarding claim submitted. Admin approval credits +${fmtPkr(PARTNER_ONBOARDING_COMMISSION_PKR)} to your Partner wallet.`);
        tidInp.value = "";
        await refreshAll();
      } catch (err) {
        showInlineMsg(msg, err.message || "Could not submit onboarding claim.", true);
      } finally {
        btn.disabled = false;
      }
    }
  },
    el("div", { class: "mpd-card-head" },
      el("div", {},
        el("h4", { text: `Onboarding Claim (Rs. ${ONBOARDING_FEE_PKR} → Rs. ${PARTNER_ONBOARDING_COMMISSION_PKR})` }),
        el("p", { class: "mpd-card-sub", text: `Send Rs. ${ONBOARDING_FEE_PKR} to SadaPay ${MANUAL_PAYOUT_ACCOUNT.displayNumber} (${MANUAL_PAYOUT_ACCOUNT.accountName}) and submit the unique TID.` })
      )
    ),
    el("div", { class: "mpd-form-grid" },
      el("div", { class: "mpd-field mpd-field-full" },
        el("label", { for: "mpPdClShop", text: "Shop" }),
        shopField
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpPdClMethod", text: "Payment Method" }),
        methodSel
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpPdClTid", text: "Unique Payment TID" }),
        tidInp
      ),
      el("div", { class: "mpd-field mpd-field-full" },
        el("label", { for: "mpPdClPayoutNum", text: "Your JazzCash / Easypaisa Number" }),
        payoutInp
      )
    ),
    el("div", { class: "mpd-card-foot" },
      el("span", { class: "mpd-helper-text", text: "Duplicate TIDs are blocked automatically." }),
      btn
    ),
    msg
  );
}

function buildResellerOrderForm() {
  const activeIds = new Set(Array.isArray(ledgerData?.activeResellerShopIds) ? ledgerData.activeResellerShopIds : []);
  const eligibleShops = shopsList.filter(s => activeIds.has(s.id));
  const msg = el("div", { class: "mp-msg", hidden: true, role: "status" });
  const shopSel = el("select", { id: "mpRdRoShop", required: true },
    el("option", { value: "", text: eligibleShops.length ? "Select shop" : "No reseller-enabled shops yet" }),
    ...eligibleShops.map(s => el("option", { value: s.id, text: `${s.name || s.id}${s.city ? ` (${s.city})` : ""}` }))
  );
  const prodSel = el("select", { id: "mpRdRoProd", required: true },
    el("option", { value: "", text: "Select shop first" })
  );
  const resellInp = el("input", { id: "mpRdRoResell", type: "number", min: "1", step: "1", inputmode: "numeric", placeholder: "Higher than base price", required: true });
  const marginNote = el("p", { class: "mpd-margin-note", text: "Select a product and enter your resell price to preview your margin." });
  const buyerNameInp = el("input", { id: "mpRdRoBuyerName", type: "text", maxlength: "80", placeholder: "Customer full name", required: true });
  const buyerPhoneInp = el("input", { id: "mpRdRoBuyerPhone", type: "tel", inputmode: "tel", maxlength: "15", placeholder: "03001234567", required: true });
  const buyerAddrInp = el("input", { id: "mpRdRoBuyerAddr", type: "text", maxlength: "260", placeholder: "House, street, area & city", required: true });
  const btn = el("button", { type: "submit", class: "btn btn-sm mpd-submit-btn" }, "Place COD Order");

  const updateMargin = () => {
    const prods = productsByShop.get(shopSel.value) || [];
    const prod = prods.find(p => p.id === prodSel.value);
    const base = prod ? Math.round(Number(prod.price) || 0) : 0;
    const resell = Math.round(Number(resellInp.value) || 0);
    if (!base) {
      marginNote.className = "mpd-margin-note";
      marginNote.textContent = "Select a product and enter your resell price to preview your margin.";
      return;
    }
    const margin = resell - base;
    if (resell > base) {
      marginNote.className = "mpd-margin-note is-ok";
      marginNote.textContent = `Base ${fmtPkr(base)} · Resell COD ${fmtPkr(resell)} · Margin ${fmtPkr(margin)} (held from shop prepaid wallet)`;
    } else {
      marginNote.className = "mpd-margin-note is-warn";
      marginNote.textContent = `Base price is ${fmtPkr(base)}. Enter a resell price higher than ${fmtPkr(base)}.`;
    }
  };

  shopSel.addEventListener("change", () => {
    const prods = productsByShop.get(shopSel.value) || [];
    prodSel.replaceChildren(
      el("option", { value: "", text: prods.length ? "Select product" : "No products listed" }),
      ...prods.map(p => el("option", { value: p.id, text: `${p.title || p.id} — Base ${fmtPkr(p.price)}` }))
    );
    updateMargin();
  });
  prodSel.addEventListener("change", updateMargin);
  resellInp.addEventListener("input", updateMargin);

  return el("form", {
    class: "mpd-card",
    onsubmit: async e => {
      e.preventDefault();
      btn.disabled = true;
      showInlineMsg(msg, "");
      try {
        const res = await apiReq("/api/ledger/reseller-orders", "POST", {
          shop_id: shopSel.value,
          product_id: prodSel.value,
          resell_price_pkr: Number(resellInp.value),
          buyer_name: buyerNameInp.value.trim(),
          buyer_phone: buyerPhoneInp.value.trim(),
          buyer_address: buyerAddrInp.value.trim()
        });
        showInlineMsg(msg, `Order ${res.resellerOrder?.order_id || ""} placed! Margin of ${fmtPkr(res.resellerOrder?.margin_pkr)} added to Pending.`);
        resellInp.value = "";
        buyerNameInp.value = "";
        buyerPhoneInp.value = "";
        buyerAddrInp.value = "";
        updateMargin();
        await refreshAll();
      } catch (err) {
        showInlineMsg(msg, err.message || "Could not place reseller COD order.", true);
      } finally {
        btn.disabled = false;
      }
    }
  },
    el("div", { class: "mpd-card-head" },
      el("div", {},
        el("h4", { text: "Place Reseller COD Order" }),
        el("p", { class: "mpd-card-sub", text: "Shop collects full COD cash. Your margin is held from the shop prepaid wallet and clears after the 48-hour delivery check." })
      )
    ),
    el("div", { class: "mpd-form-grid" },
      el("div", { class: "mpd-field" },
        el("label", { for: "mpRdRoShop", text: "Shop" }),
        shopSel
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpRdRoProd", text: "Product" }),
        prodSel
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpRdRoResell", text: "Resell COD Price (PKR)" }),
        resellInp
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpRdRoBuyerPhone", text: "Customer Phone" }),
        buyerPhoneInp
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpRdRoBuyerName", text: "Customer Name" }),
        buyerNameInp
      ),
      el("div", { class: "mpd-field" },
        el("label", { for: "mpRdRoBuyerAddr", text: "Delivery Address" }),
        buyerAddrInp
      )
    ),
    marginNote,
    el("div", { class: "mpd-card-foot" },
      el("span", { class: "mpd-helper-text", text: "Shops need at least Rs. 200 prepaid balance for reseller orders." }),
      btn
    ),
    msg
  );
}

function buildHistoryCard(title, rows, emptyText) {
  return el("div", { class: "mpd-card mpd-history-card" },
    el("div", { class: "mpd-card-head" },
      el("h4", { text: title }),
      el("span", { class: "mpd-count", text: `${rows.length}` })
    ),
    rows.length
      ? el("div", { class: "mp-rows" }, ...rows)
      : el("p", { class: "mpd-empty", text: emptyText })
  );
}

function renderResellerDashboard(slots) {
  if (!slots.rdSummary || !slots.rdPanel || !ledgerData) return;
  const rw = ledgerData.resellerWallet || {};
  const allReqs = Array.isArray(ledgerData.payoutRequests) ? ledgerData.payoutRequests : [];
  const resellerReqs = allReqs.filter(r => String(r.role || "").toLowerCase() === "reseller");
  const orders = Array.isArray(ledgerData.resellerOrders) ? ledgerData.resellerOrders : [];

  slots.rdSummary.replaceChildren(
    buildWalletSummaryCard({
      title: "Reseller Wallet",
      roleLabel: "Manual Payout Ledger",
      wallet: rw,
      minPayout: MIN_RESELLER_PAYOUT_PKR,
      targetPanelId: "rdManualLedgerPanel",
      focusInputId: "mpRdPoAmount"
    })
  );

  const reqRows = resellerReqs.slice(0, 8).map(r =>
    el("div", { class: "mp-row" },
      el("div", { class: "mpd-row-copy" },
        el("strong", { class: "mp-mono", text: fmtPkr(r.amount_pkr) }),
        el("small", { text: `${r.payout_method} ${r.payout_number}${r.paid_tid ? ` · TID: ${r.paid_tid}` : ""} · ${fmtTime(r.requested_at)}` })
      ),
      statusBadge(r.status)
    )
  );

  const orderRows = orders.slice(0, 10).map(o =>
    el("div", { class: "mp-row" },
      el("div", { class: "mpd-row-copy" },
        el("strong", { text: `${o.product_title || o.product_id} · Margin ${fmtPkr(o.margin_pkr)}` }),
        el("small", { text: `${o.order_id} · ${o.shop_name || o.shop_id} · Base ${fmtPkr(o.base_price_pkr)} → COD ${fmtPkr(o.resell_price_pkr)}${o.status === "delivered_hold" && o.settle_after ? ` · Clears ${fmtTime(o.settle_after)}` : ""}` })
      ),
      statusBadge(o.status)
    )
  );

  slots.rdPanel.replaceChildren(
    el("div", { class: "mpd-section-head" },
      el("h3", { text: "Manual Payout & Reseller COD" }),
      el("span", { class: "mpd-section-meta", text: `Settled manually via JazzCash or Easypaisa · Min ${fmtPkr(MIN_RESELLER_PAYOUT_PKR)}` })
    ),
    buildPayoutForm({ role: "reseller", wallet: rw, minPayout: MIN_RESELLER_PAYOUT_PKR, idPrefix: "mpRdPo" }),
    buildResellerOrderForm(),
    buildHistoryCard("Payout Requests", reqRows, "No reseller payout requests yet."),
    buildHistoryCard("Reseller COD Orders", orderRows, "No reseller COD orders placed yet.")
  );
}

function renderPartnerDashboard(slots) {
  if (!slots.pdSummary || !slots.pdPanel || !ledgerData) return;
  const pw = ledgerData.partnerWallet || {};
  const allReqs = Array.isArray(ledgerData.payoutRequests) ? ledgerData.payoutRequests : [];
  const partnerReqs = allReqs.filter(r => String(r.role || "").toLowerCase() === "partner");
  const claims = Array.isArray(ledgerData.onboardingClaims) ? ledgerData.onboardingClaims : [];

  slots.pdSummary.replaceChildren(
    buildWalletSummaryCard({
      title: "Partner Wallet",
      roleLabel: "Manual Payout Ledger",
      wallet: pw,
      minPayout: MIN_PARTNER_PAYOUT_PKR,
      targetPanelId: "pdManualLedgerPanel",
      focusInputId: "mpPdPoAmount"
    })
  );

  const reqRows = partnerReqs.slice(0, 8).map(r =>
    el("div", { class: "mp-row" },
      el("div", { class: "mpd-row-copy" },
        el("strong", { class: "mp-mono", text: fmtPkr(r.amount_pkr) }),
        el("small", { text: `${r.payout_method} ${r.payout_number}${r.paid_tid ? ` · TID: ${r.paid_tid}` : ""} · ${fmtTime(r.requested_at)}` })
      ),
      statusBadge(r.status)
    )
  );

  const claimRows = claims.slice(0, 8).map(c =>
    el("div", { class: "mp-row" },
      el("div", { class: "mpd-row-copy" },
        el("strong", { text: `${c.shop_name || c.shop_id} · +${fmtPkr(c.partner_commission_pkr)}` }),
        el("small", { text: `${c.payment_method} TID: ${c.payment_tid} · ${fmtTime(c.created_at)}` })
      ),
      statusBadge(c.status)
    )
  );

  slots.pdPanel.replaceChildren(
    el("div", { class: "mpd-section-head" },
      el("h3", { text: "Manual Payout & Onboarding Claims" }),
      el("span", { class: "mpd-section-meta", text: `Rs. ${ONBOARDING_FEE_PKR} claim → +Rs. ${PARTNER_ONBOARDING_COMMISSION_PKR} credit · Min payout ${fmtPkr(MIN_PARTNER_PAYOUT_PKR)}` })
    ),
    buildDepositAccountStrip(),
    buildPayoutForm({ role: "partner", wallet: pw, minPayout: MIN_PARTNER_PAYOUT_PKR, idPrefix: "mpPdPo" }),
    buildPartnerClaimForm(pw),
    buildHistoryCard("Payout Requests", reqRows, "No partner payout requests yet."),
    buildHistoryCard("Onboarding Claims", claimRows, "No onboarding claims submitted yet.")
  );
}

function renderAllDashboards() {
  const slots = ensureDashboardSlots();
  renderResellerDashboard(slots);
  renderPartnerDashboard(slots);
}

function renderLoadError(message) {
  const slots = ensureDashboardSlots();
  const makeRetryCard = () => el("div", { class: "mpd-card mpd-err-card", role: "alert" },
    el("span", { text: message || "Could not load wallet ledger." }),
    el("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => refreshAll().catch(err => renderLoadError(err.message)) }, "Retry")
  );
  if (slots.rdSummary) slots.rdSummary.replaceChildren(makeRetryCard());
  if (slots.pdSummary) slots.pdSummary.replaceChildren(makeRetryCard());
}

async function refreshAll() {
  if (!currentUser) {
    clearDashboardSlots();
    return;
  }
  const [summary] = await Promise.all([
    apiReq("/api/ledger/my-summary"),
    shopsList.length ? Promise.resolve() : loadPublicCatalog()
  ]);
  ledgerData = summary;
  renderAllDashboards();
}

onAuthStateChanged(auth, user => {
  currentUser = user;
  if (!user) {
    ledgerData = null;
    clearDashboardSlots();
    return;
  }
  refreshAll().catch(err => renderLoadError(err.message));
});
