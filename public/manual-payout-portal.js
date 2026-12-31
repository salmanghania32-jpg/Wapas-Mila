// Partner & Reseller Manual Payout Ledger Portal for partners.html.
// Preserves all existing partners.html markup and adds a clean English ledger panel
// backed by Firestore with manual deposits to SadaPay 0301 7088369 (Salman Ghani).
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

function statusPill(st) {
  const key = String(st || "").toLowerCase();
  const map = {
    requested: ["Requested", "is-pend"],
    paid: ["Paid", "is-ok"],
    rejected: ["Rejected", "is-bad"],
    pending_approval: ["Pending Approval", "is-pend"],
    approved_unpaid: ["Approved · Credited", "is-ok"],
    pending_delivery: ["Pending Delivery", "is-pend"],
    delivered_hold: ["Delivered · 48h Hold", "is-hold"],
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
let root = null;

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

function ensureMount() {
  if (root) return root;
  const main = document.querySelector("main");
  if (!main) return null;
  const disclaimer = main.querySelector(".pt-disclaimer");
  root = el("section", { id: "mpLedgerSection", class: "mp-section section-shell", "aria-label": "Manual Payout Ledger" });
  if (disclaimer) main.insertBefore(root, disclaimer);
  else main.append(root);
  return root;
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

function buildHeaderCard() {
  const copyBtn = el("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => copyAccountNumber(copyBtn) }, "Copy Number");
  return el("div", { class: "mp-head-card" },
    el("div", { class: "mp-head-copy" },
      el("span", { class: "section-kicker", text: "Manual Payout Ledger" }),
      el("h2", { text: "Payouts, Onboarding Claims & Reseller COD" }),
      el("p", {
        text: `All payouts are recorded automatically and settled manually by the Wapas Mila admin. Send onboarding fees and prepaid deposits to SadaPay ${MANUAL_PAYOUT_ACCOUNT.displayNumber} (${MANUAL_PAYOUT_ACCOUNT.accountName}).`
      })
    ),
    el("div", { class: "mp-account-box" },
      el("small", { text: "Official SadaPay Deposit Account" }),
      el("strong", { class: "mp-mono", text: MANUAL_PAYOUT_ACCOUNT.displayNumber }),
      el("span", { text: `SadaPay · ${MANUAL_PAYOUT_ACCOUNT.accountName}` }),
      copyBtn
    )
  );
}

function renderSignedOut() {
  const mount = ensureMount();
  if (!mount) return;
  mount.replaceChildren(
    buildHeaderCard(),
    el("div", { class: "mp-rules-grid" },
      el("article", { class: "mp-rule-card" },
        el("strong", { text: `Shop Onboarding: Rs. ${ONBOARDING_FEE_PKR} → Rs. ${PARTNER_ONBOARDING_COMMISSION_PKR}` }),
        el("p", { text: "Submit the Rs. 500 shop onboarding payment TID. Once approved, Rs. 150 is credited to the partner's available balance." })
      ),
      el("article", { class: "mp-rule-card" },
        el("strong", { text: "Reseller COD (Prepaid Shop Balance)" }),
        el("p", { text: "Shops hold prepaid commission balance. On self-delivery COD orders, your margin is reserved and released after the 48-hour delivery check." })
      ),
      el("article", { class: "mp-rule-card" },
        el("strong", { text: `Min Payout: Rs. ${MIN_PARTNER_PAYOUT_PKR} / Rs. ${MIN_RESELLER_PAYOUT_PKR.toLocaleString("en-PK")}` }),
        el("p", { text: "Partners can request withdrawal from Rs. 150 available balance. Resellers can request withdrawal from Rs. 1,000 available balance." })
      )
    ),
    el("div", { class: "mp-auth-bar" },
      el("span", { text: "Sign in to view your wallets, submit onboarding claims, place reseller COD orders, or request a payout." }),
      el("div", { class: "mp-auth-actions" },
        el("a", { class: "btn btn-sm", href: "login.html?next=partners.html" }, "Sign In"),
        el("a", { class: "btn btn-outline btn-sm", href: "signup.html?next=partners.html" }, "Create Account")
      )
    )
  );
}

function buildWalletCard(title, wallet, minPayout) {
  const pending = Number(wallet?.pending_pkr) || 0;
  const available = Number(wallet?.available_pkr) || 0;
  const totalPaid = Number(wallet?.total_paid_pkr) || 0;
  const ready = available >= minPayout;
  return el("article", { class: `mp-wallet-card ${ready ? "is-ready" : ""}` },
    el("div", { class: "mp-wallet-head" },
      el("h3", { text: title }),
      el("span", { class: `mp-status ${ready ? "is-ok" : "is-pend"}`, text: ready ? "Ready to Withdraw" : `Min ${fmtPkr(minPayout)}` })
    ),
    el("div", { class: "mp-wallet-stats" },
      el("div", {}, el("small", { text: "Pending (48h Hold)" }), el("strong", { text: fmtPkr(pending) })),
      el("div", {}, el("small", { text: "Available" }), el("strong", { class: "mp-avail", text: fmtPkr(available) })),
      el("div", {}, el("small", { text: "Total Paid" }), el("strong", { text: fmtPkr(totalPaid) }))
    )
  );
}

function renderSignedIn() {
  const mount = ensureMount();
  if (!mount || !ledgerData) return;

  const pw = ledgerData.partnerWallet || {};
  const rw = ledgerData.resellerWallet || {};
  const requests = Array.isArray(ledgerData.payoutRequests) ? ledgerData.payoutRequests : [];
  const claims = Array.isArray(ledgerData.onboardingClaims) ? ledgerData.onboardingClaims : [];
  const orders = Array.isArray(ledgerData.resellerOrders) ? ledgerData.resellerOrders : [];

  // 1. Payout Request Form
  const poMsg = el("div", { class: "mp-msg", hidden: true, role: "status" });
  const poRole = el("select", { id: "mpPoRole" },
    el("option", { value: "partner", text: `Partner (min Rs. ${MIN_PARTNER_PAYOUT_PKR})` }),
    el("option", { value: "reseller", text: `Reseller (min Rs. ${MIN_RESELLER_PAYOUT_PKR.toLocaleString("en-PK")})` })
  );
  const poMethod = el("select", { id: "mpPoMethod" },
    el("option", { value: "JazzCash", text: "JazzCash" }),
    el("option", { value: "Easypaisa", text: "Easypaisa" })
  );
  const poNumber = el("input", { id: "mpPoNumber", type: "tel", inputmode: "tel", maxlength: "15", placeholder: "03001234567", value: pw.payout_number || rw.payout_number || "", required: true });
  const poAmount = el("input", { id: "mpPoAmount", type: "number", min: "150", step: "1", placeholder: "150", required: true });
  const poBtn = el("button", { type: "submit", class: "btn btn-sm" }, "Request Payout");
  poRole.addEventListener("change", () => {
    const isPartner = poRole.value === "partner";
    poAmount.min = String(isPartner ? MIN_PARTNER_PAYOUT_PKR : MIN_RESELLER_PAYOUT_PKR);
    poAmount.placeholder = String(isPartner ? MIN_PARTNER_PAYOUT_PKR : MIN_RESELLER_PAYOUT_PKR);
    poNumber.value = (isPartner ? pw.payout_number : rw.payout_number) || poNumber.value;
  });
  const poForm = el("form", { class: "mp-form-card", onsubmit: async e => {
    e.preventDefault();
    poBtn.disabled = true;
    showInlineMsg(poMsg, "");
    try {
      await apiReq("/api/ledger/payout-requests", "POST", {
        role: poRole.value,
        amount_pkr: Number(poAmount.value),
        payout_method: poMethod.value,
        payout_number: poNumber.value.trim()
      });
      showInlineMsg(poMsg, "Payout request sent. Admin will transfer manually and record the paid TID.");
      poAmount.value = "";
      await refreshAll();
    } catch (err) {
      showInlineMsg(poMsg, err.message || "Could not submit payout request.", true);
    } finally {
      poBtn.disabled = false;
    }
  } },
    el("h3", { text: "Request Manual Payout" }),
    el("p", { class: "hint", text: "Funds are sent manually to your JazzCash or Easypaisa number after admin check." }),
    el("div", { class: "mp-form-grid" },
      el("div", { class: "field" }, el("label", { for: "mpPoRole", text: "Wallet" }), poRole),
      el("div", { class: "field" }, el("label", { for: "mpPoAmount", text: "Amount (PKR)" }), poAmount),
      el("div", { class: "field" }, el("label", { for: "mpPoMethod", text: "Payout Method" }), poMethod),
      el("div", { class: "field" }, el("label", { for: "mpPoNumber", text: "Account Number" }), poNumber)
    ),
    el("div", { class: "mp-form-actions" }, poBtn),
    poMsg
  );

  // 2. Partner Onboarding Claim Form (Rs. 500 -> Rs. 150)
  const clMsg = el("div", { class: "mp-msg", hidden: true, role: "status" });
  const clShop = shopsList.length
    ? el("select", { id: "mpClShop", required: true },
        el("option", { value: "", text: "Select shop..." }),
        ...shopsList.map(s => el("option", { value: s.id, text: `${s.name || s.id}${s.city ? ` (${s.city})` : ""}` }))
      )
    : el("input", { id: "mpClShop", type: "text", placeholder: "Shop ID", required: true });
  const clMethod = el("select", { id: "mpClMethod" },
    el("option", { value: "SadaPay", text: "SadaPay" }),
    el("option", { value: "JazzCash", text: "JazzCash" }),
    el("option", { value: "Easypaisa", text: "Easypaisa" }),
    el("option", { value: "Bank", text: "Bank" })
  );
  const clTid = el("input", { id: "mpClTid", type: "text", maxlength: "60", placeholder: "Unique TID (e.g. JC12345678)", required: true });
  const clPayoutNum = el("input", { id: "mpClPayoutNum", type: "tel", maxlength: "15", placeholder: "Partner JazzCash/Easypaisa #", value: pw.payout_number || "" });
  const clBtn = el("button", { type: "submit", class: "btn btn-sm" }, "Submit Rs. 500 Claim");
  const clForm = el("form", { class: "mp-form-card", onsubmit: async e => {
    e.preventDefault();
    clBtn.disabled = true;
    showInlineMsg(clMsg, "");
    try {
      await apiReq("/api/ledger/onboarding-claims", "POST", {
        shop_id: clShop.value.trim(),
        fee_paid_pkr: ONBOARDING_FEE_PKR,
        payment_method: clMethod.value,
        payment_tid: clTid.value.trim(),
        partner_payout_number: clPayoutNum.value.trim()
      });
      showInlineMsg(clMsg, "Onboarding claim submitted. Admin approval credits +Rs. 150 to your Partner wallet.");
      clTid.value = "";
      await refreshAll();
    } catch (err) {
      showInlineMsg(clMsg, err.message || "Could not submit onboarding claim.", true);
    } finally {
      clBtn.disabled = false;
    }
  } },
    el("h3", { text: "Partner Onboarding Claim (Rs. 500 → Rs. 150)" }),
    el("p", { class: "hint", text: `Send Rs. 500 to SadaPay ${MANUAL_PAYOUT_ACCOUNT.displayNumber} (${MANUAL_PAYOUT_ACCOUNT.accountName}) and enter the unique TID below.` }),
    el("div", { class: "mp-form-grid" },
      el("div", { class: "field" }, el("label", { for: "mpClShop", text: "Shop" }), clShop),
      el("div", { class: "field" }, el("label", { for: "mpClMethod", text: "Payment Method" }), clMethod),
      el("div", { class: "field" }, el("label", { for: "mpClTid", text: "Payment TID (Unique)" }), clTid),
      el("div", { class: "field" }, el("label", { for: "mpClPayoutNum", text: "Your Payout Number" }), clPayoutNum)
    ),
    el("div", { class: "mp-form-actions" }, clBtn),
    clMsg
  );

  // 3. Reseller Self-Delivery COD Order Form
  const roMsg = el("div", { class: "mp-msg", hidden: true, role: "status" });
  const roShop = el("select", { id: "mpRoShop", required: true },
    el("option", { value: "", text: "Select shop..." }),
    ...shopsList.map(s => el("option", { value: s.id, text: `${s.name || s.id}${s.city ? ` (${s.city})` : ""}` }))
  );
  const roProd = el("select", { id: "mpRoProd", required: true },
    el("option", { value: "", text: "Select shop first..." })
  );
  const roResell = el("input", { id: "mpRoResell", type: "number", min: "1", step: "1", placeholder: "Higher than base price", required: true });
  const roMarginNote = el("div", { class: "hint mp-margin-preview", text: "Select a product and enter your resell price to see your margin." });
  const roBuyerName = el("input", { id: "mpRoBuyerName", type: "text", maxlength: "80", placeholder: "Customer name", required: true });
  const roBuyerPhone = el("input", { id: "mpRoBuyerPhone", type: "tel", maxlength: "15", placeholder: "03001234567", required: true });
  const roBuyerAddr = el("input", { id: "mpRoBuyerAddr", type: "text", maxlength: "260", placeholder: "Delivery address & city", required: true });
  const roBtn = el("button", { type: "submit", class: "btn btn-sm" }, "Place Reseller COD Order");

  const updateMarginPreview = () => {
    const prods = productsByShop.get(roShop.value) || [];
    const prod = prods.find(p => p.id === roProd.value);
    const base = prod ? Math.round(Number(prod.price) || 0) : 0;
    const resell = Math.round(Number(roResell.value) || 0);
    if (!base) {
      roMarginNote.textContent = "Select a product and enter your resell price to see your margin.";
      return;
    }
    const margin = resell - base;
    if (resell > base) {
      roMarginNote.textContent = `Base: ${fmtPkr(base)} · Resell COD: ${fmtPkr(resell)} · Your Margin: ${fmtPkr(margin)} (held from shop wallet)`;
    } else {
      roMarginNote.textContent = `Base price is ${fmtPkr(base)}. Enter a resell price higher than ${fmtPkr(base)}.`;
    }
  };

  roShop.addEventListener("change", () => {
    const prods = productsByShop.get(roShop.value) || [];
    roProd.replaceChildren(
      el("option", { value: "", text: prods.length ? "Select product..." : "No products listed" }),
      ...prods.map(p => el("option", { value: p.id, text: `${p.title || p.id} — Base ${fmtPkr(p.price)}` }))
    );
    updateMarginPreview();
  });
  roProd.addEventListener("change", updateMarginPreview);
  roResell.addEventListener("input", updateMarginPreview);

  const roForm = el("form", { class: "mp-form-card mp-form-wide", onsubmit: async e => {
    e.preventDefault();
    roBtn.disabled = true;
    showInlineMsg(roMsg, "");
    try {
      const res = await apiReq("/api/ledger/reseller-orders", "POST", {
        shop_id: roShop.value,
        product_id: roProd.value,
        resell_price_pkr: Number(roResell.value),
        buyer_name: roBuyerName.value.trim(),
        buyer_phone: roBuyerPhone.value.trim(),
        buyer_address: roBuyerAddr.value.trim()
      });
      showInlineMsg(roMsg, `Order ${res.resellerOrder?.order_id || ""} placed! Margin of ${fmtPkr(res.resellerOrder?.margin_pkr)} added to your Pending balance.`);
      roResell.value = "";
      roBuyerName.value = "";
      roBuyerPhone.value = "";
      roBuyerAddr.value = "";
      updateMarginPreview();
      await refreshAll();
    } catch (err) {
      showInlineMsg(roMsg, err.message || "Could not place reseller COD order.", true);
    } finally {
      roBtn.disabled = false;
    }
  } },
    el("h3", { text: "Place Reseller COD Order (Self-Delivery)" }),
    el("p", { class: "hint", text: "The shop collects full COD cash from your customer. Your margin is reserved from the shop's prepaid balance and moves to Available after the 48-hour delivery check." }),
    el("div", { class: "mp-form-grid mp-grid-3" },
      el("div", { class: "field" }, el("label", { for: "mpRoShop", text: "Shop" }), roShop),
      el("div", { class: "field" }, el("label", { for: "mpRoProd", text: "Product" }), roProd),
      el("div", { class: "field" }, el("label", { for: "mpRoResell", text: "Resell COD Price (PKR)" }), roResell),
      el("div", { class: "field" }, el("label", { for: "mpRoBuyerName", text: "Buyer Name" }), roBuyerName),
      el("div", { class: "field" }, el("label", { for: "mpRoBuyerPhone", text: "Buyer Phone" }), roBuyerPhone),
      el("div", { class: "field" }, el("label", { for: "mpRoBuyerAddr", text: "Delivery Address" }), roBuyerAddr)
    ),
    roMarginNote,
    el("div", { class: "mp-form-actions" }, roBtn),
    roMsg
  );

  // 4. History Lists
  const historyGrid = el("div", { class: "mp-history-grid" },
    el("div", { class: "mp-list-card" },
      el("h3", { text: "Your Payout Requests" }),
      requests.length
        ? el("div", { class: "mp-rows" }, ...requests.slice(0, 10).map(r =>
            el("div", { class: "mp-row" },
              el("div", {},
                el("strong", { text: `${fmtPkr(r.amount_pkr)} · ${r.role === "partner" ? "Partner" : "Reseller"}` }),
                el("small", { text: `${r.payout_method} ${r.payout_number}${r.paid_tid ? ` · Paid TID: ${r.paid_tid}` : ""} · ${fmtTime(r.requested_at)}` })
              ),
              statusPill(r.status)
            )
          ))
        : el("p", { class: "hint", text: "No payout requests yet." })
    ),
    el("div", { class: "mp-list-card" },
      el("h3", { text: "Your Onboarding Claims" }),
      claims.length
        ? el("div", { class: "mp-rows" }, ...claims.slice(0, 10).map(c =>
            el("div", { class: "mp-row" },
              el("div", {},
                el("strong", { text: `${c.shop_name || c.shop_id} · +${fmtPkr(c.partner_commission_pkr)}` }),
                el("small", { text: `${c.payment_method} TID: ${c.payment_tid} · ${fmtTime(c.created_at)}` })
              ),
              statusPill(c.status)
            )
          ))
        : el("p", { class: "hint", text: "No onboarding claims yet." })
    ),
    el("div", { class: "mp-list-card mp-list-wide" },
      el("h3", { text: "Your Reseller COD Orders" }),
      orders.length
        ? el("div", { class: "mp-rows" }, ...orders.slice(0, 12).map(o =>
            el("div", { class: "mp-row" },
              el("div", {},
                el("strong", { text: `${o.order_id} · ${o.product_title || o.product_id} (Margin: ${fmtPkr(o.margin_pkr)})` }),
                el("small", {
                  text: `Shop: ${o.shop_name || o.shop_id} · Base ${fmtPkr(o.base_price_pkr)} → COD ${fmtPkr(o.resell_price_pkr)}${o.status === "delivered_hold" && o.settle_after ? ` · Hold until ${fmtTime(o.settle_after)}` : ""}`
                })
              ),
              statusPill(o.status)
            )
          ))
        : el("p", { class: "hint", text: "No reseller COD orders placed yet." })
    )
  );

  mount.replaceChildren(
    buildHeaderCard(),
    el("div", { class: "mp-wallets-grid" },
      buildWalletCard("Partner Wallet", pw, MIN_PARTNER_PAYOUT_PKR),
      buildWalletCard("Reseller Wallet", rw, MIN_RESELLER_PAYOUT_PKR)
    ),
    el("div", { class: "mp-forms-grid" }, poForm, clForm, roForm),
    historyGrid
  );
}

async function refreshAll() {
  if (!currentUser) {
    renderSignedOut();
    return;
  }
  const [summary] = await Promise.all([
    apiReq("/api/ledger/my-summary"),
    shopsList.length ? Promise.resolve() : loadPublicCatalog()
  ]);
  ledgerData = summary;
  renderSignedIn();
}

onAuthStateChanged(auth, user => {
  currentUser = user;
  ensureMount();
  if (!user) {
    ledgerData = null;
    renderSignedOut();
    return;
  }
  refreshAll().catch(err => {
    const mount = ensureMount();
    if (mount) {
      mount.replaceChildren(buildHeaderCard(), el("p", { class: "mp-msg is-err", text: err.message || "Could not load ledger." }));
    }
  });
});
