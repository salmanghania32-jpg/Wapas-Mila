import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  formatRs,
  safeWhatsappHref,
  safeTelHref
} from "./admin-report-logic.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let currentUser = null;
let currentPeriod = "week";
let searchQuery = "";
let reportData = null;
let composeHandler = null;
let confirmHandler = null;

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

function showNotice(text, kind = "ok") {
  const el = $("#arNotice");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `ar-notice is-${kind}`;
  el.textContent = text;
  clearTimeout(showNotice._t);
  showNotice._t = setTimeout(() => { el.hidden = true; }, 4500);
}

function starsLabel(n) {
  const k = Math.min(5, Math.max(0, Math.round(Number(n) || 0)));
  return "★".repeat(k) + "☆".repeat(5 - k);
}

function fmtDate(ms) {
  const n = Number(ms) || 0;
  if (!n) return "Abhi";
  try {
    return new Date(n).toLocaleDateString("en-PK", { day: "numeric", month: "short" });
  } catch {
    return "";
  }
}

function initials(name) {
  const parts = String(name || "WM").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "WM";
}

async function adminApi(path, method = "GET", body) {
  if (!currentUser) throw new Error("Pehle Admin login karein.");
  const token = await currentUser.getIdToken();
  const res = await fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function openCompose({ title, subtitle, placeholder, submitLabel, onSubmit }) {
  $("#arCompTitle").textContent = title || "Paigham Bhejo";
  $("#arCompSub").textContent = subtitle || "";
  const ta = $("#arCompText");
  ta.value = "";
  ta.placeholder = placeholder || "Apna paigham yahan likhein...";
  $("#arCompSubmit").textContent = submitLabel || "Bhejo";
  const errEl = $("#arCompErr");
  errEl.hidden = true;
  errEl.textContent = "";
  composeHandler = onSubmit;
  $("#arComposeDlg").showModal();
  setTimeout(() => ta.focus(), 60);
}

function openConfirm({ title, message, yesLabel, onConfirm }) {
  $("#arConfTitle").textContent = title || "Confirm Delete";
  $("#arConfText").textContent = message || "Kya aap waqai isay hatana chahte hain?";
  $("#arConfYesBtn").textContent = yesLabel || "Haan, Hatao";
  confirmHandler = onConfirm;
  $("#arConfirmDlg").showModal();
}

$("#arCompForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!composeHandler) return;
  const val = $("#arCompText").value.trim();
  const errEl = $("#arCompErr");
  if (val.length < 2) {
    errEl.hidden = false;
    errEl.textContent = "Kam az kam 2 haroof likhein.";
    return;
  }
  const btn = $("#arCompSubmit");
  btn.disabled = true;
  try {
    await composeHandler(val);
    $("#arComposeDlg").close();
  } catch (err) {
    errEl.hidden = false;
    errEl.textContent = err.message || "Masla aaya, dobara koshish karein.";
  } finally {
    btn.disabled = false;
  }
});

$("#arConfYesBtn")?.addEventListener("click", async () => {
  if (!confirmHandler) return;
  const btn = $("#arConfYesBtn");
  btn.disabled = true;
  try {
    await confirmHandler();
    $("#arConfirmDlg").close();
  } catch (err) {
    showNotice(err.message || "Delete nahi ho saka.", "error");
  } finally {
    btn.disabled = false;
  }
});

$$("[data-close-dlg]").forEach(btn => {
  btn.addEventListener("click", () => {
    const dlg = document.getElementById(btn.dataset.closeDlg);
    if (dlg) dlg.close();
  });
});

function matchesSearch(...fields) {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  return fields.some(f => String(f || "").toLowerCase().includes(q));
}

function makeActionBtn(label, cls, onclick) {
  return h("button", { type: "button", class: `ar-act-btn ${cls}`, text: label, onclick });
}

function makeWaLink(phone, text, label = "WhatsApp", cls = "is-wa") {
  const href = safeWhatsappHref(phone, text);
  if (!href) return null;
  return h("a", { class: `ar-act-btn ${cls}`, href, target: "_blank", rel: "noopener", text: label });
}

function makeTelLink(phone, label = "Call Karo") {
  const href = safeTelHref(phone);
  if (!href) return null;
  return h("a", { class: "ar-act-btn is-red", href, text: label });
}

async function openHistory(type, id, name) {
  const dlg = $("#arHistoryDlg");
  $("#arHistTitle").textContent = name || "History";
  $("#arHistSub").textContent = type === "shop" ? "Dukaan ki poori history" : type === "reseller" ? "Reseller ki poori history" : "Partner ki poori history";
  const body = $("#arHistBody");
  body.replaceChildren(h("p", { class: "ar-muted", text: "History load ho rahi hai..." }));
  dlg.showModal();
  try {
    const data = await adminApi(`/api/admin/report/history?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`);
    const ent = data.entity || {};
    const sections = [];

    sections.push(
      h("div", { class: "ar-hist-summary" },
        h("div", {}, h("strong", { text: ent.name || name }), h("span", { text: `${ent.city || "—"} ${ent.code ? "• Code: " + ent.code : ""}` })),
        h("span", { class: `ar-status-pill ${ent.payoutHold ? "is-red" : "is-green"}`, text: ent.payoutHold ? "Paisa Ruka Hai" : (ent.status || "ACTIVE") })
      )
    );

    if (Array.isArray(data.linkedShops) && data.linkedShops.length) {
      sections.push(
        h("div", { class: "ar-hist-sec" },
          h("h4", { text: `Layi Hui Dukaanen (${data.linkedShops.length})` }),
          ...data.linkedShops.map(s => h("div", { class: "ar-hist-row" },
            h("strong", { text: s.name }),
            h("span", { text: `${s.city || ""} • ${s.status || ""}` })
          ))
        )
      );
    }

    if (Array.isArray(data.orders) && data.orders.length) {
      const delivered = data.orders.filter(o => String(o.status).toUpperCase() === "DELIVERED").length;
      const returned = data.orders.filter(o => String(o.status).toUpperCase() === "RETURNED").length;
      sections.push(
        h("div", { class: "ar-hist-sec" },
          h("h4", { text: `Orders (${data.orders.length}) • Deliver: ${delivered} • Wapas: ${returned}` }),
          ...data.orders.slice(0, 18).map(o => h("div", { class: "ar-hist-row" },
            h("div", {}, h("strong", { text: `${o.orderCode || "Order"} — ${o.productTitle || o.shopName || ""}` }), h("small", { text: `${fmtDate(o.createdAt)} • ${o.buyerName || ""}` })),
            h("div", { class: "ar-hist-right" }, h("span", { text: formatRs(o.totalAmount || o.subtotal || 0) }), h("small", { class: `st-${String(o.status || "").toLowerCase()}`, text: o.status || "" }))
          ))
        )
      );
    } else {
      sections.push(h("p", { class: "ar-muted", text: "Abhi koi order history nahi hai." }));
    }

    if (Array.isArray(data.commissions) && data.commissions.length) {
      sections.push(
        h("div", { class: "ar-hist-sec" },
          h("h4", { text: `Kamai History (${data.commissions.length})` }),
          ...data.commissions.slice(0, 15).map(c => h("div", { class: "ar-hist-row" },
            h("div", {}, h("strong", { text: c.description || c.kind || "Commission" }), h("small", { text: fmtDate(c.createdAt) })),
            h("div", { class: "ar-hist-right" }, h("span", { text: formatRs(c.amount || 0) }), h("small", { text: c.status || "" }))
          ))
        )
      );
    }

    if (Array.isArray(data.reviews) && data.reviews.length) {
      sections.push(
        h("div", { class: "ar-hist-sec" },
          h("h4", { text: `Grahak Reviews (${data.reviews.length})` }),
          ...data.reviews.slice(0, 12).map(r => h("div", { class: "ar-hist-row" },
            h("div", {}, h("strong", { text: `${r.reviewerName || "Buyer"} (${starsLabel(r.stars)})` }), h("small", { text: r.comment || "" })),
            h("small", { text: fmtDate(r.createdAt) })
          ))
        )
      );
    }

    if (Array.isArray(data.warnings) && data.warnings.length) {
      sections.push(
        h("div", { class: "ar-hist-sec is-warn" },
          h("h4", { text: `Warnings (${data.warnings.length})` }),
          ...data.warnings.map(w => h("div", { class: "ar-hist-row" },
            h("strong", { text: w.message || "Warning" }),
            h("small", { text: fmtDate(w.createdAt) })
          ))
        )
      );
    }

    if (Array.isArray(data.messages) && data.messages.length) {
      sections.push(
        h("div", { class: "ar-hist-sec" },
          h("h4", { text: `Admin Paigham (${data.messages.length})` }),
          ...data.messages.slice(0, 10).map(m => h("div", { class: "ar-hist-row" },
            h("div", {}, h("strong", { text: m.title || "Paigham" }), h("small", { text: m.message || "" })),
            h("small", { text: fmtDate(m.createdAt) })
          ))
        )
      );
    }

    body.replaceChildren(...sections);
  } catch (err) {
    body.replaceChildren(h("p", { class: "ar-dlg-err", text: err.message || "History load nahi ho saki." }));
  }
}

async function runEntityAction(type, id, action, message) {
  await adminApi("/api/admin/entity-action", "POST", { type, id, action, message });
  const labels = { MESSAGE: "Paigham bhej diya gaya.", WARN: "Warning bhej di gayi.", DELETE: "Record hata diya gaya.", HOLD: "Paisa rok diya gaya.", RELEASE: "Paisa chalu kar diya gaya." };
  showNotice(labels[action] || "Ho gaya.");
  await loadReport();
}

function renderTopShopHero(shop) {
  const wrap = $("#arTopShopHero");
  if (!wrap) return;
  if (!shop) { wrap.hidden = true; return; }
  wrap.hidden = false;
  wrap.replaceChildren(
    h("div", { class: "ar-trophy-badge" },
      h("span", { class: "ar-trophy-cup", "aria-hidden": "true", text: "🏆" }),
      h("span", { class: "ar-gold-pill", text: "👑 Top Dukaan" })
    ),
    h("button", {
      type: "button",
      class: "ar-hero-shop-main",
      onclick: () => openHistory("shop", shop.id, shop.name)
    },
      h("div", { class: "ar-hero-shop-title" },
        h("strong", { text: shop.name }),
        h("span", { class: "ar-star-pill", text: `★ ${Number(shop.avgRating || 0).toFixed(1)}` })
      ),
      h("p", { class: "ar-loc-line", text: `📍 ${shop.city || "Shorkot"}` }),
      h("div", { class: "ar-hero-metrics" },
        h("div", {}, h("strong", { text: String(shop.deliveredOrders || 0) }), h("span", { text: "Deliver Order" })),
        h("div", {}, h("strong", { text: formatRs(shop.sale || 0) }), h("span", { text: "Kul Sale" })),
        h("div", {}, h("strong", { text: `${Number(shop.avgRating || 0).toFixed(1)} Star` }), h("span", { text: `${shop.reviewCount || 0} reviews` })),
        h("div", {}, h("strong", { text: String(shop.returnedCount || 0) }), h("span", { text: "Wapas Hue" }))
      )
    )
  );
}

function renderWeakestShop(shop) {
  const box = $("#arWeakShopBox");
  if (!box) return;
  if (!shop) { box.hidden = true; return; }
  box.hidden = false;
  box.replaceChildren(
    h("div", { class: "ar-weak-head" },
      h("span", { class: "ar-weak-tag", text: "⚠ Sab Se Kamzor Dukaan" }),
      h("small", { text: "Phone kar ke madad / follow-up karein" })
    ),
    h("button", {
      type: "button",
      class: "ar-weak-name-btn",
      onclick: () => openHistory("shop", shop.id, shop.name)
    },
      h("strong", { text: shop.name }),
      h("span", { text: `📍 ${shop.city || "Shorkot"} • Deliver: ${shop.deliveredOrders} • Wapas: ${shop.returnedCount} • Star: ${Number(shop.avgRating || 0).toFixed(1)}` })
    ),
    h("div", { class: "ar-row-actions" },
      makeTelLink(shop.whatsapp, "Call Karo"),
      makeWaLink(shop.whatsapp, `Assalam-o-Alaikum ${shop.name}, Wapas Mila Admin team baat kar rahi hai. Aap ki dukaan ki performance behtar karne ke liye rabta kiya hai.`, "WhatsApp Karo"),
      makeActionBtn("Warning", "is-warn", () => openCompose({
        title: `Warning — ${shop.name}`,
        subtitle: "Dukaan malik ko warning notification jayegi",
        placeholder: "Warning ki wajah likhein...",
        submitLabel: "Warning Bhejo",
        onSubmit: msg => runEntityAction("shop", shop.id, "WARN", msg)
      }))
    )
  );
}

function renderShopsSection(data) {
  const listEl = $("#arShopsList");
  const shops = (data.shops || []).filter(s => matchesSearch(s.name, s.city, s.category));
  renderTopShopHero(data.bestShop);
  renderWeakestShop(data.weakestShop);

  if (!shops.length) {
    listEl.replaceChildren(h("p", { class: "ar-empty", text: "Koi dukaan nahi mili." }));
    return;
  }

  listEl.replaceChildren(...shops.map((s, idx) =>
    h("article", { class: `ar-item-card${idx === 0 && !searchQuery ? " is-top-rank" : ""}` },
      h("div", { class: "ar-item-top" },
        h("div", { class: "ar-rank-num", text: idx === 0 && !searchQuery ? "🏆" : `#${idx + 1}` }),
        h("button", {
          type: "button",
          class: "ar-item-title-btn",
          onclick: () => openHistory("shop", s.id, s.name)
        },
          h("div", { class: "ar-title-line" },
            h("strong", { text: s.name }),
            idx === 0 && !searchQuery ? h("span", { class: "ar-gold-pill sm", text: "Top Dukaan" }) : null,
            s.status !== "APPROVED" ? h("span", { class: "ar-status-pill is-warn", text: s.status }) : null
          ),
          h("span", { class: "ar-item-sub", text: `📍 ${s.city || "Shorkot"} • ★ ${Number(s.avgRating || 0).toFixed(1)} (${s.reviewCount || 0}) • Wapas: ${s.returnedCount || 0}` })
        ),
        h("div", { class: "ar-item-kpi" },
          h("strong", { text: formatRs(s.sale || 0) }),
          h("span", { text: `${s.deliveredOrders || 0} Deliver` })
        )
      ),
      h("div", { class: "ar-row-actions" },
        makeActionBtn("Msg Bhejo", "is-green", () => openCompose({
          title: `Msg — ${s.name}`,
          subtitle: "Dukaan malik ko seedha paigham jayega",
          submitLabel: "Msg Bhejo",
          onSubmit: msg => runEntityAction("shop", s.id, "MESSAGE", msg)
        })),
        makeActionBtn("Warning", "is-warn", () => openCompose({
          title: `Warning — ${s.name}`,
          subtitle: "Warning history mein bhi save hogi",
          submitLabel: "Warning Bhejo",
          onSubmit: msg => runEntityAction("shop", s.id, "WARN", msg)
        })),
        makeWaLink(s.whatsapp, `Assalam-o-Alaikum ${s.name}, Wapas Mila Admin baat kar raha hai.`, "WhatsApp"),
        makeActionBtn("Delete", "is-red-outline", () => openConfirm({
          title: "Dukaan Delete Karein?",
          message: `Kya aap "${s.name}" ko hamesha ke liye hatana chahte hain?`,
          yesLabel: "Haan, Delete",
          onConfirm: () => runEntityAction("shop", s.id, "DELETE")
        }))
      )
    )
  ));
}

function renderResellersSection(data) {
  const listEl = $("#arResellersList");
  const list = (data.resellers || []).filter(r => matchesSearch(r.name, r.city, r.code));
  if (!list.length) {
    listEl.replaceChildren(h("p", { class: "ar-empty", text: "Abhi koi reseller nahi mila." }));
    return;
  }
  listEl.replaceChildren(...list.map((r, idx) =>
    h("article", { class: `ar-item-card${idx === 0 && !searchQuery ? " is-top-rank" : ""}` },
      h("div", { class: "ar-item-top" },
        h("div", { class: `ar-ava${idx === 0 ? " is-gold" : ""}`, text: initials(r.name) }),
        h("button", {
          type: "button",
          class: "ar-item-title-btn",
          onclick: () => openHistory("reseller", r.id, r.name)
        },
          h("div", { class: "ar-title-line" },
            h("strong", { text: r.name }),
            idx === 0 && !searchQuery ? h("span", { class: "ar-chip-green sm", text: "#1 Reseller" }) : null,
            r.payoutHold ? h("span", { class: "ar-status-pill is-red", text: "Paisa Ruka" }) : null
          ),
          h("span", { class: "ar-item-sub", text: `📍 ${r.city || "Shorkot"} • Kul Order: ${r.totalOrders} • Deliver: ${r.deliveredOrders}` })
        )
      ),
      h("div", { class: "ar-money-split" },
        h("span", { class: "ar-pay-pill is-pending", text: `Pending: ${formatRs(r.pendingAmount)}` }),
        h("span", { class: "ar-pay-pill is-paid", text: `Paid: ${formatRs(r.paidAmount)}` })
      ),
      h("div", { class: "ar-row-actions" },
        makeActionBtn(r.payoutHold ? "Paisa Chalu" : "Rok Do", r.payoutHold ? "is-green" : "is-red-outline", () =>
          runEntityAction("reseller", r.id, r.payoutHold ? "RELEASE" : "HOLD")
        ),
        makeActionBtn("Msg", "is-green", () => openCompose({
          title: `Msg — ${r.name}`, subtitle: "Reseller ko notification jayegi", submitLabel: "Msg Bhejo",
          onSubmit: msg => runEntityAction("reseller", r.id, "MESSAGE", msg)
        })),
        makeActionBtn("Warn", "is-warn", () => openCompose({
          title: `Warning — ${r.name}`, subtitle: "Reseller warning record hogi", submitLabel: "Warning Bhejo",
          onSubmit: msg => runEntityAction("reseller", r.id, "WARN", msg)
        })),
        makeWaLink(r.whatsapp, `Assalam-o-Alaikum ${r.name}, Wapas Mila Admin baat kar raha hai.`, "WhatsApp"),
        makeActionBtn("Delete", "is-red-outline", () => openConfirm({
          title: "Reseller Delete Karein?", message: `Kya aap "${r.name}" ko hatana chahte hain?`, yesLabel: "Haan, Delete",
          onConfirm: () => runEntityAction("reseller", r.id, "DELETE")
        }))
      )
    )
  ));
}

function renderPartnersSection(data) {
  const listEl = $("#arPartnersList");
  const list = (data.partners || []).filter(p => matchesSearch(p.name, p.city, p.partnerCode));
  if (!list.length) {
    listEl.replaceChildren(h("p", { class: "ar-empty", text: "Abhi koi partner nahi mila." }));
    return;
  }
  listEl.replaceChildren(...list.map((p, idx) =>
    h("article", { class: `ar-item-card${idx === 0 && !searchQuery ? " is-top-rank" : ""}` },
      h("div", { class: "ar-item-top" },
        h("div", { class: `ar-ava${idx === 0 ? " is-gold" : " is-emerald"}`, text: initials(p.name) }),
        h("button", {
          type: "button",
          class: "ar-item-title-btn",
          onclick: () => openHistory("partner", p.id, p.name)
        },
          h("div", { class: "ar-title-line" },
            h("strong", { text: p.name }),
            idx === 0 && !searchQuery ? h("span", { class: "ar-gold-pill sm", text: "Top Partner" }) : null,
            p.payoutHold ? h("span", { class: "ar-status-pill is-red", text: "Paisa Ruka" }) : null
          ),
          h("span", { class: "ar-item-sub", text: `📍 ${p.city || "Shorkot"} • Dukaanen Layi: ${p.shopsCount} • Unke Deliver Order: ${p.shopDeliveredOrders}` })
        )
      ),
      h("div", { class: "ar-money-split" },
        h("span", { class: "ar-pay-pill is-pending", text: `Pending: ${formatRs(p.pendingAmount)}` }),
        h("span", { class: "ar-pay-pill is-paid", text: `Paid: ${formatRs(p.paidAmount)}` })
      ),
      h("div", { class: "ar-row-actions" },
        makeActionBtn(p.payoutHold ? "Paisa Chalu" : "Rok Do", p.payoutHold ? "is-green" : "is-red-outline", () =>
          runEntityAction("partner", p.id, p.payoutHold ? "RELEASE" : "HOLD")
        ),
        makeActionBtn("Msg", "is-green", () => openCompose({
          title: `Msg — ${p.name}`, subtitle: "Partner ko notification jayegi", submitLabel: "Msg Bhejo",
          onSubmit: msg => runEntityAction("partner", p.id, "MESSAGE", msg)
        })),
        makeActionBtn("Warn", "is-warn", () => openCompose({
          title: `Warning — ${p.name}`, subtitle: "Partner warning record hogi", submitLabel: "Warning Bhejo",
          onSubmit: msg => runEntityAction("partner", p.id, "WARN", msg)
        })),
        makeWaLink(p.whatsapp, `Assalam-o-Alaikum ${p.name}, Wapas Mila Admin baat kar raha hai.`, "WhatsApp"),
        makeActionBtn("Delete", "is-red-outline", () => openConfirm({
          title: "Partner Delete Karein?", message: `Kya aap "${p.name}" ko hatana chahte hain?`, yesLabel: "Haan, Delete",
          onConfirm: () => runEntityAction("partner", p.id, "DELETE")
        }))
      )
    )
  ));
}

function renderReviewsSection(data) {
  const grid = $("#arReviewsGrid");
  const all = (data.reviews || []).filter(r => matchesSearch(r.reviewerName, r.reviewerCity, r.shopName, r.comment));
  $("#arReviewCount").textContent = `${all.length} Reviews`;
  if (!all.length) {
    grid.replaceChildren(h("p", { class: "ar-empty", text: "Abhi koi grahak review nahi aaya." }));
    return;
  }
  grid.replaceChildren(...all.map(r => {
    const isLow = r.stars < 3;
    return h("article", { class: `ar-review-card${isLow ? " is-low" : " is-good"}` },
      h("div", { class: "ar-rev-head" },
        h("div", { class: `ar-ava sm${isLow ? " is-red" : ""}`, text: (r.reviewerName || "G")[0].toUpperCase() }),
        h("div", { class: "ar-rev-meta" },
          h("strong", { text: r.reviewerName || "Grahak" }),
          h("small", { text: `${r.reviewerCity || "Pakistan"} • ${r.shopName || "Dukaan"} • ${fmtDate(r.createdAt)}` })
        ),
        h("span", { class: `ar-rev-stars${isLow ? " is-red" : ""}`, text: starsLabel(r.stars) })
      ),
      h("p", { class: "ar-rev-comment", text: r.comment ? `"${r.comment}"` : "(Sirf star rating di)" }),
      r.adminReply ? h("p", { class: "ar-admin-reply", text: `Admin Jawab: ${r.adminReply}` }) : null,
      h("div", { class: "ar-row-actions" },
        makeActionBtn("Jawab Do", isLow ? "is-red" : "is-green", () => openCompose({
          title: `Jawab — ${r.reviewerName || "Grahak"}`,
          subtitle: `${r.shopName || "Dukaan"} ke ${r.stars}-star review ka jawab`,
          placeholder: "Maazrat / shukriya ka paigham likhein...",
          submitLabel: "Jawab Bhejo",
          onSubmit: async reply => {
            await adminApi(`/api/admin/reviews/${encodeURIComponent(r.id)}/action`, "POST", { action: "REPLY", reply });
            showNotice("Review ka jawab save ho gaya.");
            await loadReport();
          }
        })),
        makeWaLink(r.reviewerPhone, `Assalam-o-Alaikum ${r.reviewerName || ""}, Wapas Mila Admin ki taraf se aap ke review (${r.shopName || ""}) ke baray mein rabta kar rahe hain.`, "WhatsApp Karo"),
        makeActionBtn("Hatao", "is-red-outline", () => openConfirm({
          title: "Review Hatao?",
          message: "Gali wala ya jhoota review hamesha ke liye delete ho jayega aur dukaan ki rating dobara calculate hogi.",
          yesLabel: "Haan, Hatao",
          onConfirm: async () => {
            await adminApi(`/api/admin/reviews/${encodeURIComponent(r.id)}/action`, "POST", { action: "DELETE" });
            showNotice("Review hata diya gaya aur asal rating update ho gayi.");
            await loadReport();
          }
        }))
      )
    );
  }));
}

function renderFeedbackSection(data) {
  const listEl = $("#arFeedbackList");
  const all = (data.feedback || []).filter(f => matchesSearch(f.name, f.city, f.shopName, f.message));
  $("#arFeedbackCount").textContent = `${all.length} Paigham`;
  if (!all.length) {
    listEl.replaceChildren(h("p", { class: "ar-empty", text: "Abhi koi rai ya shikayat nahi aayi." }));
    return;
  }
  const kindLabel = k => k === "SHOP_COMPLAINT" ? "Dukaan Shikayat" : k === "COMPLAINT" ? "Shikayat" : "Apni Rai";
  listEl.replaceChildren(...all.map(f => {
    const isComplaint = f.kind !== "SUGGESTION";
    return h("article", { class: `ar-item-card${isComplaint && !f.adminReply ? " is-low-card" : ""}` },
      h("div", { class: "ar-item-top" },
        h("div", {},
          h("div", { class: "ar-title-line" },
            h("strong", { text: f.name }),
            h("span", { class: `ar-status-pill ${isComplaint ? "is-red" : "is-green"}`, text: kindLabel(f.kind) }),
            f.adminReply ? h("span", { class: "ar-status-pill is-green", text: "Jawab Diya" }) : null
          ),
          h("span", { class: "ar-item-sub", text: `${f.city || "Pakistan"} • ${fmtDate(f.createdAt)}${f.shopName ? " • Dukaan: " + f.shopName : ""}` })
        )
      ),
      h("p", { class: "ar-rev-comment", text: f.message }),
      f.adminReply ? h("p", { class: "ar-admin-reply", text: `Admin Jawab: ${f.adminReply}` }) : null,
      h("div", { class: "ar-row-actions" },
        makeActionBtn("Jawab Do", "is-green", () => openCompose({
          title: `Jawab — ${f.name}`,
          subtitle: kindLabel(f.kind),
          submitLabel: "Jawab Bhejo",
          onSubmit: async reply => {
            await adminApi(`/api/admin/feedback/${encodeURIComponent(f.id)}/action`, "POST", { action: "REPLY", reply });
            showNotice("Jawab bhej diya gaya.");
            await loadReport();
          }
        })),
        makeWaLink(f.phone, `Assalam-o-Alaikum ${f.name}, Wapas Mila Admin aap ki rai / shikayat ke baray mein rabta kar raha hai.`, "WhatsApp Karo"),
        f.shopId ? makeActionBtn("Dukaan Warning", "is-warn", async () => {
          await adminApi(`/api/admin/feedback/${encodeURIComponent(f.id)}/action`, "POST", { action: "WARN_SHOP" });
          showNotice("Dukaan ko warning bhej di gayi.");
          await loadReport();
        }) : null,
        makeActionBtn("Hatao", "is-red-outline", () => openConfirm({
          title: "Shikayat / Rai Hatao?",
          message: "Kya aap is paigham ko delete karna chahte hain?",
          yesLabel: "Haan, Hatao",
          onConfirm: async () => {
            await adminApi(`/api/admin/feedback/${encodeURIComponent(f.id)}/action`, "POST", { action: "DELETE" });
            showNotice("Hata diya gaya.");
            await loadReport();
          }
        }))
      )
    );
  }));
}

function renderChart(chart) {
  const wrap = $("#arChartBars");
  const totalEl = $("#arChartTotal");
  const bars = Array.isArray(chart?.bars) ? chart.bars : [];
  const total = Number(chart?.total) || 0;
  totalEl.textContent = `Kul: ${total} Order`;
  const maxVal = Math.max(1, ...bars.map(b => Number(b.count) || 0));

  wrap.replaceChildren(...bars.map((b, i) => {
    const pct = Math.max(10, Math.round(((Number(b.count) || 0) / maxVal) * 100));
    const isGold = i === 2 || i === 4 || i === 5; // alternating green & gold matching reference screenshot
    return h("div", { class: "ar-bar-col" },
      h("span", { class: "ar-bar-val", text: String(b.count || 0) }),
      h("div", { class: "ar-bar-track" },
        h("div", { class: `ar-bar-fill${isGold ? " is-gold" : ""}`, style: `height:${pct}%` })
      ),
      h("span", { class: "ar-bar-lbl", text: b.label })
    );
  }));
}

function renderChampions(champs) {
  const el = $("#arChampSummary");
  if (!champs || (!champs.bestShop && !champs.bestReseller && !champs.bestPartner)) {
    el.replaceChildren(h("p", { class: "ar-muted", text: "Abhi pichle mahine ke champion publish nahi hue. Mahina khatam honay par khud Hero Wall par lag jayenge, ya neeche button dabayein." }));
    return;
  }
  el.replaceChildren(
    h("p", { class: "ar-champ-mk", text: `Published Mahina: ${champs.monthKey}` }),
    h("div", { class: "ar-champ-pills" },
      champs.bestShop ? h("span", { class: "ar-gold-pill", text: `🏆 ${champs.bestShop.name} (${champs.bestShop.city})` }) : null,
      champs.bestReseller ? h("span", { class: "ar-chip-green", text: `🥇 ${champs.bestReseller.firstName} (${champs.bestReseller.city})` }) : null,
      champs.bestPartner ? h("span", { class: "ar-gold-pill", text: `🤝 ${champs.bestPartner.firstName} (${champs.bestPartner.city})` }) : null
    )
  );
}

function renderReport(data) {
  reportData = data;
  $("#arLoading").hidden = true;
  $("#arGate").hidden = true;
  $("#arContent").hidden = false;

  const k = data.kpis || {};
  $("#kpiTodayOrders").textContent = String(k.todayOrders || 0);
  $("#kpiTodaySale").textContent = formatRs(k.todaySale || 0);
  $("#kpiPendingPay").textContent = formatRs(k.pendingEarnings || 0);
  $("#kpiNewApps").textContent = String(k.newApps || 0);

  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  $("#arBellDot").hidden = !alerts.length;
  const alertsSec = $("#arAlertsSec");
  if (alerts.length) {
    alertsSec.hidden = false;
    $("#arAlertCount").textContent = `${alerts.length} Alert`;
    $("#arAlertsList").replaceChildren(...alerts.map(a =>
      h("button", {
        type: "button",
        class: "ar-alert-row",
        onclick: () => {
          const targetMap = { shops: "#secShops", resellers: "#secResellers", reviews: "#secReviews", feedback: "#secFeedback" };
          document.querySelector(targetMap[a.target] || "#secShops")?.scrollIntoView({ behavior: "smooth" });
        }
      },
        h("span", { text: a.text }),
        h("span", { "aria-hidden": "true", text: "›" })
      )
    ));
  } else {
    alertsSec.hidden = true;
  }

  renderShopsSection(data);
  renderResellersSection(data);
  renderPartnersSection(data);
  renderReviewsSection(data);
  renderFeedbackSection(data);
  renderChart(data.weeklyBars);
  renderChampions(data.monthlyChampions);

  if (data.autoPublished) {
    showNotice(`Pichle mahine (${data.previousMonthKey}) ke Champions khud Hero Wall par lag gaye!`);
  }
}

async function loadReport() {
  try {
    const data = await adminApi(`/api/admin/report?period=${encodeURIComponent(currentPeriod)}`);
    renderReport(data);
  } catch (err) {
    $("#arLoading").hidden = true;
    $("#arContent").hidden = true;
    $("#arGate").hidden = false;
    if (err.status === 401 || err.status === 403) {
      $("#arGateTitle").textContent = "Admin Access Required";
      $("#arGateMsg").textContent = "Aap ka account Admin ke taur par verify nahi hua. Baraye meharbani Admin Portal se login karein.";
    } else {
      $("#arGateTitle").textContent = "Report Load Nahi Ho Saka";
      $("#arGateMsg").textContent = err.message || "Server se rabta nahi ho saka.";
    }
  }
}

// Period tabs
$$("[data-period]").forEach(btn => {
  btn.addEventListener("click", () => {
    currentPeriod = btn.dataset.period || "week";
    $$("[data-period]").forEach(b => {
      const on = b === btn;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    if (currentUser) loadReport();
  });
});

$("#arSearchInput")?.addEventListener("input", e => {
  searchQuery = e.target.value || "";
  if (reportData) {
    renderShopsSection(reportData);
    renderResellersSection(reportData);
    renderPartnersSection(reportData);
    renderReviewsSection(reportData);
    renderFeedbackSection(reportData);
  }
});

$("#arRefreshBtn")?.addEventListener("click", () => {
  if (currentUser) {
    showNotice("Taaza report load ho raha hai...");
    loadReport();
  }
});

$("#arAlertsJumpBtn")?.addEventListener("click", () => {
  const target = $("#arAlertsSec")?.hidden ? "#secReviews" : "#arAlertsSec";
  document.querySelector(target)?.scrollIntoView({ behavior: "smooth" });
});

$("#arPublishChampBtn")?.addEventListener("click", async () => {
  const btn = $("#arPublishChampBtn");
  btn.disabled = true;
  try {
    const res = await adminApi("/api/admin/hero-wall/publish-champions", "POST", { monthKey: reportData?.monthKey });
    renderChampions(res.monthlyChampions);
    showNotice(`Mahina ${res.monthlyChampions?.monthKey || ""} ke Best Dukaan, Reseller aur Partner Hero Wall par lag gaye!`);
  } catch (err) {
    showNotice(err.message || "Hero Wall update nahi ho saka.", "error");
  } finally {
    btn.disabled = false;
  }
});

onAuthStateChanged(auth, user => {
  currentUser = user;
  if (!user) {
    $("#arLoading").hidden = true;
    $("#arContent").hidden = true;
    $("#arGate").hidden = false;
    return;
  }
  const init = (user.displayName || user.email || "A").trim()[0].toUpperCase();
  $("#arAdminInitial").textContent = init || "A";
  loadReport();
});
