import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let currentUser = null;
let currentCode = "";
let currentReseller = null;
let currentPartner = null;
let workspaceData = null;
let editingReseller = false;
let editingPartner = false;
const MIN_WITHDRAW = 1000;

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

const fmtPkr = n => `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString()}`;
const fmtDate = ms => (ms ? new Date(ms).toLocaleDateString("en-PK", { day: "numeric", month: "short", year: "numeric" }) : "—");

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
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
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

const waShareHref = text => `https://wa.me/?text=${encodeURIComponent(String(text || ""))}`;

function renderGiftBanner({ mountId, storageKey, kicker, title, message, perks }) {
  const mount = $(mountId);
  if (!mount) return;
  try {
    if (localStorage.getItem(storageKey) === "1") {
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
  const closeBtn = h("button", { type: "button", class: "wm-gift-close", onclick: () => {
    try { localStorage.setItem(storageKey, "1"); } catch { /* ignore */ }
    mount.replaceChildren();
  } }, "Got it ✓");
  mount.replaceChildren(
    h("div", { class: "wm-gift-banner", role: "status" },
      h("div", { class: "wm-gift-main" },
        h("div", { class: "wm-gift-icon", "aria-hidden": "true" }, giftSvg),
        h("div", { class: "wm-gift-copy" },
          h("span", { class: "wm-gift-kicker", text: kicker }),
          h("h3", { text: title }),
          h("p", { text: message }),
          perks?.length ? h("div", { class: "wm-gift-perks" }, ...perks.map(p => h("span", { class: "wm-gift-perk", text: p }))) : null
        )
      ),
      closeBtn
    )
  );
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

// ---------- Top Workspace Tabs ----------
function switchWsTab(tab, updateHash = true) {
  const target = tab === "partner" ? "partner" : "reseller";
  $$(".wm-ws-tab").forEach(btn => {
    const active = btn.dataset.wsTab === target;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  $("#reseller").hidden = target !== "reseller";
  $("#partner").hidden = target !== "partner";
  if (updateHash && location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }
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
  $("#rwTabCatalog").hidden = name !== "catalog";
  $("#rwTabLinks").hidden = name !== "links";
  $("#rwTabCommissions").hidden = name !== "commissions";
  $("#rwTabWithdrawals").hidden = name !== "withdrawals";
  $("#rwTabShops").hidden = name !== "shops";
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

// ---------- Reseller Rendering ----------
function detailBox(label, val) {
  return h("div", { class: "wm-ws-detail-box" },
    h("small", { text: label }),
    h("strong", { text: val || "—" })
  );
}

function prefillResellerForm(r) {
  if (!r) return;
  $("#resFullName").value = r.displayName || currentUser?.displayName || "";
  $("#resPhone").value = r.phone || "";
  $("#resCity").value = r.city || "";
  $("#resArea").value = r.area || "";
  $("#resPayoutMethod").value = r.payoutMethod || "EASYPAISA";
  $("#resPayoutTitle").value = r.payoutTitle || r.displayName || "";
  $("#resPayoutNumber").value = r.payoutNumber || "";
  $("#resChannel").value = r.promotionChannel || "WhatsApp Groups & Status";
  $("#resNote").value = r.note || "";
}

function renderResellerGate(r) {
  const statusCard = $("#resellerStatusCard");
  const applyCard = $("#resellerApplyCard");
  const wsBox = $("#resellerWorkspaceBox");

  if (!r) {
    statusCard.hidden = true;
    wsBox.hidden = true;
    applyCard.hidden = false;
    $("#resellerApplyHeading").textContent = "Apply for Reseller Workspace";
    $("#resellerSubmitBtn").textContent = "Submit Reseller Application";
    $("#cancelResellerEditBtn").hidden = true;
    if (currentUser) {
      if (!$("#resFullName").value) $("#resFullName").value = currentUser.displayName || "";
      if (!$("#resPayoutTitle").value) $("#resPayoutTitle").value = currentUser.displayName || "";
    }
    return;
  }

  const status = r.status === "ACTIVE" ? "APPROVED" : (r.status || "PENDING_ADMIN");
  if (status === "APPROVED" && !editingReseller) {
    statusCard.hidden = true;
    applyCard.hidden = true;
    wsBox.hidden = false;
    return;
  }

  wsBox.hidden = true;
  if (editingReseller) {
    statusCard.hidden = true;
    applyCard.hidden = false;
    prefillResellerForm(r);
    $("#resellerApplyHeading").textContent = "Update Reseller Details";
    $("#resellerSubmitBtn").textContent = "Save & Submit for Review";
    $("#cancelResellerEditBtn").hidden = false;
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
    chip.textContent = "Needs Update / Rejected";
    title.textContent = "Your reseller application could not be approved yet";
    desc.textContent = r.adminNote
      ? `Admin note: ${r.adminNote}. Update your details below and resubmit for review.`
      : "Please double-check your name, phone, and payout wallet details, then resubmit.";
  } else if (status === "SUSPENDED") {
    chip.textContent = "Suspended";
    title.textContent = "Your reseller workspace is temporarily paused";
    desc.textContent = r.adminNote ? `Admin note: ${r.adminNote}` : "Contact Wapas Mila support for assistance.";
  } else {
    chip.textContent = "Pending Admin Approval";
    title.textContent = "Your reseller application is under Admin review";
    desc.textContent = "Once Admin verifies your details and payout wallet, your full Reseller Workspace (approved product catalog, custom pricing links, automatic commissions & Rs. 1,000 minimum withdrawals) will unlock automatically here.";
  }

  $("#resellerSubmittedGrid").replaceChildren(
    detailBox("Full Name", r.displayName),
    detailBox("Phone / WhatsApp", r.phone),
    detailBox("City / Area", [r.area, r.city].filter(Boolean).join(", ")),
    detailBox("Payout Method", r.payoutMethod),
    detailBox("Account Title", r.payoutTitle),
    detailBox("Payout Account #", r.payoutNumber),
    detailBox("Promotion Channel", r.promotionChannel),
    detailBox("Assigned Code", r.code)
  );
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
      profitLine.textContent = `Auto Commission: ${fmtPkr(prod.estimatedCommission)} · Extra Price Margin: ${fmtPkr(extraMargin)} · Total Est: ${fmtPkr(prod.estimatedCommission + extraMargin)}`;
    };
    updateProfit();
    priceInput.addEventListener("input", updateProfit);

    const buildShareUrl = price => `${location.origin}/shops.html?shop=${encodeURIComponent(prod.shopId)}&product=${encodeURIComponent(prod.id)}&ref=${encodeURIComponent(currentCode)}&rp=${encodeURIComponent(price)}`;
    const buildAdPost = price => `${prod.title}\nPrice: ${fmtPkr(price)}\nStore: ${prod.shopName} (${prod.shopCity})\nOrder safely (COD / Online): ${buildShareUrl(price)}`;

    const saveBtn = h("button", { type: "button", class: "btn btn-sm" }, saved ? "Update Link" : "Save My Link");
    saveBtn.addEventListener("click", async () => {
      const customPrice = Math.round(Number(priceInput.value) || prod.basePrice);
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        await apiAuth("/api/reseller/links", "POST", { productId: prod.id, customPrice });
        showMsg(`Link saved for "${prod.title}" at ${fmtPkr(customPrice)}!`, "success");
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
      copyText(buildShareUrl(price), "Trackable referral product link copied!", copyLinkBtn);
    });

    const waBtn = h("a", {
      class: "btn btn-whatsapp btn-sm",
      href: waShareHref(buildAdPost(defaultCustom)),
      target: "_blank",
      rel: "noopener noreferrer"
    }, "WhatsApp");
    priceInput.addEventListener("input", () => {
      const price = Math.max(prod.basePrice, Math.round(Number(priceInput.value) || prod.basePrice));
      waBtn.setAttribute("href", waShareHref(buildAdPost(price)));
    });

    const imgUrl = safeSrc(prod.imageUrl);
    return h("article", { class: `wm-aff-card${saved ? " is-saved" : ""}` },
      h("div", { class: "wm-aff-media" },
        imgUrl ? h("img", { src: imgUrl, alt: prod.title, loading: "lazy" }) : h("div", { class: "wm-shop-ph-icon", text: (prod.category || "P").slice(0, 1).toUpperCase() }),
        h("span", { class: "wm-aff-comm-badge", text: `+${fmtPkr(prod.estimatedCommission)} Auto Comm.` })
      ),
      h("div", { class: "wm-aff-body" },
        h("p", { class: "wm-aff-meta", text: `${prod.shopName} · ${prod.shopCity} · ${prod.category}` }),
        h("h3", { text: prod.title }),
        h("div", { class: "wm-aff-price-row" },
          h("span", { class: "hint", text: "Shop Base Price" }),
          h("strong", { text: fmtPkr(prod.basePrice) })
        ),
        h("div", { class: "wm-aff-margin-box" },
          h("label", { text: "Set Your Selling Price (PKR):" }),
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
  $("#rwLinksCount").textContent = String(links.length);
  if (!links.length) {
    wrap.replaceChildren(h("div", { class: "wm-ws-gate-card" },
      h("p", { class: "wm-mkt-empty", text: "You haven't saved any product links yet. Open Live Products Catalog, set your selling price, and click Save My Link." })
    ));
    return;
  }
  const rows = links.map(lnk => {
    const shareUrl = `${location.origin}${lnk.sharePath || `/shops.html?shop=${encodeURIComponent(lnk.shopId)}&product=${encodeURIComponent(lnk.productId)}&ref=${encodeURIComponent(currentCode)}`}`;
    const waText = `${lnk.productTitle}\nPrice: ${fmtPkr(lnk.customPrice)}\nStore: ${lnk.shopName} (${lnk.shopCity})\nOrder safely (COD / Online): ${shareUrl}`;
    const copyRowBtn = h("button", { type: "button", class: "btn btn-sm" }, "Copy Link");
    copyRowBtn.addEventListener("click", () => copyText(shareUrl, "Product referral link copied!", copyRowBtn));
    const removeBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Remove");
    removeBtn.addEventListener("click", async () => {
      removeBtn.disabled = true;
      try {
        await apiAuth(`/api/reseller/links/${encodeURIComponent(lnk.id)}`, "DELETE");
        showMsg("Saved link removed.", "success");
        await loadResellerWorkspace();
      } catch (err) {
        showMsg(err.message, "error");
        removeBtn.disabled = false;
      }
    });
    return h("tr", {},
      h("td", {}, h("strong", { text: lnk.productTitle }), h("div", { class: "hint", text: `${lnk.shopName} · ${lnk.shopCity}` })),
      h("td", { text: fmtPkr(lnk.basePrice) }),
      h("td", {}, h("strong", { text: fmtPkr(lnk.customPrice) })),
      h("td", { text: fmtPkr(lnk.margin) }),
      h("td", { text: `${lnk.ordersCount || 0} orders (${fmtPkr(lnk.totalSales || 0)})` }),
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
        h("th", { text: "Product & Store" }),
        h("th", { text: "Shop Price" }),
        h("th", { text: "My Price" }),
        h("th", { text: "Extra Margin" }),
        h("th", { text: "Performance" }),
        h("th", { text: "Actions" })
      )),
      h("tbody", {}, ...rows)
    )
  ));
}

function statusChipClass(status) {
  if (status === "APPROVED" || status === "PAID") return "is-approved";
  if (status === "REJECTED" || status === "CANCELLED") return "is-rejected";
  return "is-pending";
}

function renderCommissions() {
  const wrap = $("#rwCommissionsWrap");
  if (!wrap || !workspaceData) return;
  const list = Array.isArray(workspaceData.commissions) ? workspaceData.commissions : [];
  if (!list.length) {
    wrap.replaceChildren(h("div", { class: "wm-ws-gate-card" },
      h("p", { class: "wm-mkt-empty", text: "No commissions yet. When a buyer orders through your referral link or a referred shop upgrades to Pro, your earnings appear here automatically." })
    ));
    return;
  }
  wrap.replaceChildren(h("div", { class: "wm-ledger-wrap" },
    h("table", { class: "wm-ledger-table" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Date" }),
        h("th", { text: "Type" }),
        h("th", { text: "Details" }),
        h("th", { text: "Amount" }),
        h("th", { text: "Status" })
      )),
      h("tbody", {}, ...list.map(c => h("tr", {},
        h("td", { text: fmtDate(c.createdAt) }),
        h("td", { text: c.kind === "ORDER_REFERRAL" ? "Product Order" : "Pro Shop Bonus" }),
        h("td", { text: c.description || c.orderCode || c.shopName || "Referral bonus" }),
        h("td", {}, h("strong", { text: fmtPkr(c.amount) })),
        h("td", {}, h("span", { class: `wm-ws-status-chip ${statusChipClass(c.status)}`, text: c.status }))
      )))
    )
  ));
}

function renderWithdrawals() {
  const wrap = $("#rwWithdrawalsWrap");
  if (!wrap || !workspaceData) return;
  const list = Array.isArray(workspaceData.withdrawals) ? workspaceData.withdrawals : [];
  if (!list.length) {
    wrap.replaceChildren(h("div", { class: "wm-ws-gate-card" },
      h("p", { class: "wm-mkt-empty", text: "No withdrawal requests yet. Once your Available Balance reaches Rs. 1,000, request a payout anytime from the panel above." })
    ));
    return;
  }
  wrap.replaceChildren(h("div", { class: "wm-ledger-wrap" },
    h("table", { class: "wm-ledger-table" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Date" }),
        h("th", { text: "Amount" }),
        h("th", { text: "Payout Account" }),
        h("th", { text: "Status" }),
        h("th", { text: "TX Ref / Note" })
      )),
      h("tbody", {}, ...list.map(w => h("tr", {},
        h("td", { text: fmtDate(w.createdAt) }),
        h("td", {}, h("strong", { text: fmtPkr(w.amount) })),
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
    wrap.replaceChildren(h("div", { class: "wm-ws-gate-card" },
      h("p", { class: "wm-mkt-empty", text: "No referred shops yet. Share your referral code with local shopkeepers to earn Rs. 150 per Pro upgrade." })
    ));
    return;
  }
  wrap.replaceChildren(h("div", { class: "wm-ledger-wrap" },
    h("table", { class: "wm-ledger-table" },
      h("thead", {}, h("tr", {},
        h("th", { text: "Shop Name" }),
        h("th", { text: "City" }),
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
    const avail = Number(w.availableBalance) || 0;
    const reserved = Number(w.reservedWithdrawals) || 0;
    const minW = Number(w.minWithdraw) || MIN_WITHDRAW;

    $("#rwWelcomeTitle").textContent = `Welcome, ${data.reseller.displayName || "Reseller"}`;
    $("#rwWalletLine").textContent = `${data.reseller.city || ""} · Payout: ${data.reseller.payoutMethod || "EASYPAISA"} (${data.reseller.payoutNumber || ""})`;
    $("#myRefCodeText").textContent = currentCode;
    const waStoreBtn = $("#waShareStoreBtn");
    if (waStoreBtn && currentCode) {
      const storeUrl = `${location.origin}/shops.html?ref=${encodeURIComponent(currentCode)}`;
      waStoreBtn.href = waShareHref(`Assalam-o-Alaikum! Wapas Mila par verified shops se online order karein ya apni dukaan FREE online karein.\nReferral Code: ${currentCode}\nLink: ${storeUrl}`);
    }
    renderGiftBanner({
      mountId: "#resellerGiftBannerMount",
      storageKey: `wm_gift_reseller_${currentUser.uid}`,
      kicker: "Congratulations · Welcome Gift Unlocked",
      title: `Mubarak ho, ${data.reseller.displayName || "Reseller"}! Aapka Reseller Workspace Approve ho gaya`,
      message: "Aap ko Wapas Mila ka official verified reseller badge aur full earning workspace unlock ho chuka hai. Ab aap apni selling price set kar ke products share karein aur automatic commissions kamayein.",
      perks: ["Verified Reseller Badge", "Custom Selling Price Links", "1-Tap WhatsApp Share", "Rs. 1,000 Min. Withdrawal"]
    });

    const uniqueRefUrl = `${location.origin}${data.reseller.referralLinkPath || `/shops.html?ref=${encodeURIComponent(currentCode)}`}`;
    const shopInviteUrl = `${location.origin}${data.reseller.shopInvitePath || `/shop-manager.html?ref=${encodeURIComponent(currentCode)}`}`;
    if ($("#rwRefLinkInput")) $("#rwRefLinkInput").value = uniqueRefUrl;
    if ($("#rwShopInviteInput")) $("#rwShopInviteInput").value = shopInviteUrl;
    if ($("#rwWaShareLinkBtn")) {
      const waText = `Assalam-o-Alaikum! Wapas Mila Buy Anything se verified products order karein (COD / Easypaisa / JazzCash):\n${uniqueRefUrl}\nReferral Code: ${currentCode}`;
      $("#rwWaShareLinkBtn").href = `https://wa.me/?text=${encodeURIComponent(waText)}`;
    }

    $("#kpiAvailable").textContent = fmtPkr(avail);
    $("#kpiPending").textContent = fmtPkr(w.pendingCommission);
    $("#kpiEarned").textContent = fmtPkr(w.totalEarned);
    $("#kpiWithdrawn").textContent = fmtPkr(w.totalWithdrawn);
    $("#kpiShared").textContent = String(w.totalProductsShared || 0);
    $("#kpiOrders").textContent = String(w.totalOrdersGenerated || 0);

    const pct = Math.min(100, Math.round((avail / minW) * 100));
    $("#withdrawProgressFill").style.width = `${pct}%`;
    $("#withdrawProgressText").textContent = `${fmtPkr(avail)} / ${fmtPkr(minW)} ready to withdraw (${pct}%)`;
    $("#withdrawReservedText").textContent = reserved > 0 ? `${fmtPkr(reserved)} pending payout` : "";

    $("#rwPayMethod").textContent = data.reseller.payoutMethod || "—";
    $("#rwPayTitle").textContent = data.reseller.payoutTitle || data.reseller.displayName || "—";
    $("#rwPayNumber").textContent = data.reseller.payoutNumber || "—";

    const canWithdraw = avail >= minW;
    $("#rwWithdrawBtn").disabled = !canWithdraw;
    $("#rwWithdrawAmount").max = String(Math.max(minW, avail));
    $("#rwWithdrawAmount").value = canWithdraw ? String(avail) : "";
    $("#rwWithdrawHint").textContent = canWithdraw
      ? `You can withdraw between ${fmtPkr(minW)} and ${fmtPkr(avail)} to your locked account.`
      : `Earn ${fmtPkr(minW - avail)} more in Available Balance to unlock payout requests.`;

    renderCatalog();
    renderSavedLinks();
    renderCommissions();
    renderWithdrawals();
    renderReferredShops();
    renderResellerGate(data.reseller);
  } catch (err) {
    showMsg(err.message, "error");
  }
}

// ---------- Partner Rendering ----------
function renderPartnerGate(p) {
  const pendingCard = $("#partnerPendingCard");
  const applyCard = $("#partnerApplyCard");
  const wsBox = $("#partnerWorkspaceBox");

  if (!p) {
    pendingCard.hidden = true;
    wsBox.hidden = true;
    applyCard.hidden = false;
    if (currentUser && $("#partName") && !$("#partName").value) {
      $("#partName").value = currentUser.displayName || "";
    }
    return;
  }

  if (p.status === "APPROVED") {
    pendingCard.hidden = true;
    applyCard.hidden = true;
    wsBox.hidden = false;
    $("#pwTitle").textContent = p.shopName || p.name || "Partner Workspace";
    $("#pwSubtitle").textContent = `${p.city}${p.area ? ` · ${p.area}` : ""} · Listed live in the Wapas Mila Approved Partners Directory`;
    $("#pwRoleBadge").textContent = p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point";
    const pCode = p.partnerCode || "";
    const pRefUrl = pCode ? `${location.origin}${p.referralLinkPath || `/shops.html?ref=${encodeURIComponent(pCode)}`}` : `${location.origin}/partners.html`;
    const pInviteUrl = pCode ? `${location.origin}${p.shopInvitePath || `/shop-manager.html?ref=${encodeURIComponent(pCode)}`}` : `${location.origin}${p.directoryLinkPath || `/partners.html`}`;
    if ($("#pwPartnerCodeText")) $("#pwPartnerCodeText").textContent = pCode || "ACTIVE";
    if ($("#pwRefLinkInput")) $("#pwRefLinkInput").value = pRefUrl;
    if ($("#pwDirLinkInput")) $("#pwDirLinkInput").value = pInviteUrl;
    if ($("#pwWaShareBtn")) {
      const waText = `Assalam-o-Alaikum! Main Wapas Mila ka Verified ${p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point"} hoon (${p.city}).\nApni shop FREE online karein ya verified shopping karein:\n${pRefUrl}\nPartner Code: ${pCode}`;
      $("#pwWaShareBtn").href = `https://wa.me/?text=${encodeURIComponent(waText)}`;
    }
    $("#pwHours").value = p.operatingHours || "9:00 AM – 9:00 PM";
    $("#pwAddress").value = p.address || "";
    $("#pwNote").value = p.message || "";
    $("#pwProfileMeta").replaceChildren(
      detailBox("Partner Code", pCode || "Active"),
      detailBox("Full Name", p.name),
      detailBox("WhatsApp", p.whatsapp),
      detailBox("City", p.city),
      detailBox("Area / Bazaar", p.area || "—")
    );
    return;
  }

  wsBox.hidden = true;
  if (editingPartner) {
    pendingCard.hidden = true;
    applyCard.hidden = false;
    return;
  }

  applyCard.hidden = true;
  pendingCard.hidden = false;
  const rejected = p.status === "REJECTED";
  $("#partnerStatusBanner").className = `wm-ws-status-banner ${rejected ? "is-rejected" : "is-pending"}`;
  $("#partnerStatusChip").className = `wm-ws-status-chip ${rejected ? "is-rejected" : "is-pending"}`;
  $("#partnerStatusChip").textContent = rejected ? "Needs Update / Rejected" : "Pending Admin Approval";
  $("#partnerStatusTitle").textContent = rejected ? "Partner application needs revision" : "Your partner application is under review";
  $("#partnerStatusDesc").textContent = rejected
    ? (p.adminNote ? `Admin note: ${p.adminNote}` : "Please check your details and resubmit your application.")
    : "Admin is verifying your shop/office details and WhatsApp number. Your verified Partner Workspace unlocks once approved.";
  $("#editPartnerAppBtn").hidden = !rejected;
  $("#partnerSubmittedGrid").replaceChildren(
    detailBox("Role", p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point"),
    detailBox("Name", p.name),
    detailBox("Shop / Office", p.shopName || "—"),
    detailBox("City / Area", [p.area, p.city].filter(Boolean).join(", ")),
    detailBox("WhatsApp", p.whatsapp),
    detailBox("Hours", p.operatingHours || "9:00 AM – 9:00 PM")
  );
}

// ---------- Initial Status Loader ----------
async function loadMyPartnerStatus() {
  if (!currentUser) return;
  try {
    const data = await apiAuth("/api/my/partner-status");
    currentReseller = data.reseller || null;
    currentPartner = data.partner || null;
    if (currentReseller?.code) currentCode = currentReseller.code;
    renderResellerGate(currentReseller);
    renderPartnerGate(currentPartner);
    if (currentReseller && currentReseller.status === "APPROVED") {
      await loadResellerWorkspace();
    }
  } catch (err) {
    showMsg(err.message, "error");
  }
}

// ---------- Event Listeners ----------
$("#editResellerAppBtn")?.addEventListener("click", () => {
  editingReseller = true;
  renderResellerGate(currentReseller);
});
$("#cancelResellerEditBtn")?.addEventListener("click", () => {
  editingReseller = false;
  renderResellerGate(currentReseller);
});
$("#editPartnerAppBtn")?.addEventListener("click", () => {
  editingPartner = true;
  renderPartnerGate(currentPartner);
});

$("#rwProdSearch")?.addEventListener("input", renderCatalog);
$("#rwProdCategory")?.addEventListener("change", renderCatalog);
$("#rwRefreshBtn")?.addEventListener("click", () => loadResellerWorkspace());

$("#copyRefCodeBtn")?.addEventListener("click", e => {
  if (currentCode) copyText(currentCode, `Referral code ${currentCode} copied!`, e.currentTarget);
});
$("#copyRefLinkBtn")?.addEventListener("click", e => {
  if (currentCode) copyText(`${location.origin}/shops.html?ref=${encodeURIComponent(currentCode)}`, "Referral store link copied!", e.currentTarget);
});
$("#copyRefPitchBtn")?.addEventListener("click", e => {
  if (!currentCode) return;
  const shopUrl = `${location.origin}/shops.html?ref=${encodeURIComponent(currentCode)}`;
  const pitch = `Assalam-o-Alaikum! Wapas Mila par verified shops se online order karein ya apni dukaan FREE online karein (zero commission).\nReferral Code: ${currentCode}\nLink: ${shopUrl}`;
  copyText(pitch, "WhatsApp pitch copied!", e.currentTarget);
});

$("#rwCopyUniqueLinkBtn")?.addEventListener("click", () => {
  const val = $("#rwRefLinkInput")?.value;
  if (val) copyText(val, "Unique referral link copied!");
});
$("#rwCopyShopInviteBtn")?.addEventListener("click", () => {
  const val = $("#rwShopInviteInput")?.value;
  if (val) copyText(val, "Shop invite referral link copied!");
});
$("#pwCopyCodeBtn")?.addEventListener("click", () => {
  const val = currentPartner?.partnerCode || $("#pwPartnerCodeText")?.textContent || "";
  if (val) copyText(val, `Partner code ${val} copied!`);
});
$("#pwCopyRefLinkBtn")?.addEventListener("click", () => {
  const val = $("#pwRefLinkInput")?.value;
  if (val) copyText(val, "Unique partner referral link copied!");
});
$("#pwCopyDirLinkBtn")?.addEventListener("click", () => {
  const val = $("#pwDirLinkInput")?.value;
  if (val) copyText(val, "Partner shop-invite link copied!");
});

$("#resellerApplyForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  showInlineMsg("#resellerFormMsg", "");
  if (!currentUser) {
    showInlineMsg("#resellerFormMsg", "Please log in first to submit your reseller application.", "error");
    location.href = "login.html?next=partners.html";
    return;
  }
  const fullName = $("#resFullName").value.trim();
  const phone = $("#resPhone").value.trim();
  const city = $("#resCity").value.trim();
  const payoutMethod = $("#resPayoutMethod").value;
  const payoutTitle = $("#resPayoutTitle").value.trim();
  const payoutNumber = $("#resPayoutNumber").value.trim();
  if (fullName.length < 2) { showInlineMsg("#resellerFormMsg", "Please enter your Full Name.", "error"); $("#resFullName").focus(); return; }
  if (phone.replace(/\D/g, "").length < 10) { showInlineMsg("#resellerFormMsg", "Please enter a valid Pakistani WhatsApp / phone number (e.g. 03001234567).", "error"); $("#resPhone").focus(); return; }
  if (city.length < 2) { showInlineMsg("#resellerFormMsg", "Please enter your City name.", "error"); $("#resCity").focus(); return; }
  if (payoutTitle.length < 2) { showInlineMsg("#resellerFormMsg", "Please enter your Payout Account Title.", "error"); $("#resPayoutTitle").focus(); return; }
  if (payoutNumber.length < 6) { showInlineMsg("#resellerFormMsg", "Please enter a valid Payout Account Number or IBAN.", "error"); $("#resPayoutNumber").focus(); return; }

  const btn = $("#resellerSubmitBtn");
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Submitting...";
  try {
    const data = await apiAuth("/api/resellers/join", "POST", {
      fullName,
      phone,
      city,
      area: $("#resArea").value.trim(),
      payoutMethod,
      payoutTitle,
      payoutNumber,
      promotionChannel: $("#resChannel").value,
      note: $("#resNote").value.trim()
    });
    editingReseller = false;
    currentReseller = data.reseller;
    currentCode = data.reseller.code;
    const okText = data.reseller.status === "APPROVED"
      ? "Reseller details updated!"
      : `Reseller application submitted (Code: ${data.reseller.code})! Admin approval ke baad aapka unique link aur Reseller Workspace unlock ho jayega.`;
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
  if (amount < MIN_WITHDRAW) {
    showInlineMsg("#rwWithdrawMsg", `Minimum withdrawal is ${fmtPkr(MIN_WITHDRAW)}.`, "error");
    return;
  }
  btn.disabled = true;
  showInlineMsg("#rwWithdrawMsg", "");
  try {
    await apiAuth("/api/reseller/withdrawals", "POST", { amount });
    showInlineMsg("#rwWithdrawMsg", `Withdrawal request for ${fmtPkr(amount)} submitted! Admin will transfer to your locked payout account and attach TX reference.`, "success");
    await loadResellerWorkspace();
  } catch (err) {
    showInlineMsg("#rwWithdrawMsg", err.message, "error");
    btn.disabled = false;
  }
});

$("#partnerForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  showInlineMsg("#partnerFormMsg", "");
  if (!currentUser) {
    showInlineMsg("#partnerFormMsg", "Please log in first to submit your partner application.", "error");
    location.href = "login.html?next=partners.html#partner";
    return;
  }
  const name = $("#partName").value.trim();
  const city = $("#partCity").value.trim();
  const whatsapp = $("#partWhatsapp").value.trim();
  if (name.length < 2) { showInlineMsg("#partnerFormMsg", "Please enter your Full Name.", "error"); $("#partName").focus(); return; }
  if (city.length < 2) { showInlineMsg("#partnerFormMsg", "Please enter your City name.", "error"); $("#partCity").focus(); return; }
  if (whatsapp.replace(/\D/g, "").length < 10) { showInlineMsg("#partnerFormMsg", "Please enter a valid Pakistani WhatsApp number (e.g. 03001234567).", "error"); $("#partWhatsapp").focus(); return; }

  const btn = $("#partnerSubmitBtn");
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Submitting...";
  try {
    const data = await apiAuth("/api/partners/apply", "POST", {
      role: $("#partRole").value,
      name,
      shopName: $("#partShopName").value.trim(),
      city,
      area: $("#partArea").value.trim(),
      whatsapp,
      operatingHours: $("#partHours").value.trim(),
      address: $("#partAddress").value.trim(),
      message: $("#partMessage").value.trim()
    });
    editingPartner = false;
    const pCode = data.partner?.partnerCode ? ` (Code: ${data.partner.partnerCode})` : "";
    const okText = `Partner application submitted${pCode}! Admin approval ke baad aapka unique link aur Partner Workspace unlock ho jayega.`;
    showMsg(okText, "success");
    showInlineMsg("#partnerFormMsg", okText, "success");
    $("#partnerForm").reset();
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
      message: $("#pwNote").value.trim()
    });
    currentPartner = data.partner;
    showInlineMsg("#pwSaveMsg", "Partner directory profile updated!", "success");
    loadPublicPartners();
  } catch (err) {
    showInlineMsg("#pwSaveMsg", err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

onAuthStateChanged(auth, user => {
  currentUser = user;
  $("#partnerAuthNotice").hidden = Boolean(user);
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

loadPublicPartners();
