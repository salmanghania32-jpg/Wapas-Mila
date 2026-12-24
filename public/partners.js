import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const $ = s => document.querySelector(s);
let currentUser = null;
let currentCode = "";

function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else node.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function showMsg(text, kind = "info") {
  const el = $("#partnerMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "success" ? "alert-success" : "alert-info"}`;
  el.textContent = text;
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

async function loadPublicPartners() {
  const grid = $("#approvedPartnersGrid");
  if (!grid) return;
  try {
    const res = await fetch("/api/public/partners");
    const data = await res.json();
    const list = Array.isArray(data.partners) ? data.partners : [];
    grid.replaceChildren(...(list.length
      ? list.map(p => h("article", { class: "wm-partner-dir-card" },
        h("p", { class: "wm-shop-meta-quiet", text: p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point" }),
        h("h3", { text: p.shopName || p.name }),
        h("p", { class: "wm-shop-sub", text: [p.name !== p.shopName ? p.name : "", p.area, p.city].filter(Boolean).join(" · ") })
      ))
      : [h("p", { class: "wm-mkt-empty" }, "Approved Safe Handover Points and City Partners will appear here.")]));
  } catch {
    grid.replaceChildren(h("p", { class: "wm-mkt-empty" }, "Could not load partners right now."));
  }
}

async function loadMyPartnerStatus() {
  if (!currentUser) return;
  try {
    const data = await apiAuth("/api/my/partner-status");
    if (data.reseller) {
      currentCode = data.reseller.code;
      $("#resellerActiveBox").hidden = false;
      $("#myRefCodeText").textContent = currentCode;
      $("#resellerCity").value = data.reseller.city || "";
      $("#resellerPayout").value = data.reseller.payoutNumber || "";
      $("#resellerSubmitBtn").textContent = "Update Payout Details";
      $("#refShopsCount").textContent = String((data.referredShops || []).length);
      $("#refApprovedBal").textContent = `Rs. ${Number(data.approvedBalance || 0).toLocaleString()}`;
      $("#refPaidTotal").textContent = `Rs. ${Number(data.paidTotal || 0).toLocaleString()}`;
      const pitchEl = $("#refPitchText");
      if (pitchEl) {
        const shopUrl = `${location.origin}/shops.html?ref=${encodeURIComponent(currentCode)}`;
        pitchEl.textContent = `Assalam-o-Alaikum! Apni dukaan ko Wapas Mila Shops par bilkul FREE online karein (zero commission, direct WhatsApp orders).\nSignup par mera Referral Code zaroor lagayein: ${currentCode}\nLink: ${shopUrl}`;
      }
      const listWrap = $("#refListWrap");
      if (listWrap) {
        const shops = Array.isArray(data.referredShops) ? data.referredShops : [];
        listWrap.replaceChildren(...(shops.length
          ? [h("p", { class: "wm-shop-meta-quiet", text: "Referred Shops:" }),
            ...shops.map(s => h("div", { class: "wm-ref-item" },
              h("strong", { text: s.name }),
              h("span", { text: `${s.city} · ${s.planTier} · ${s.status}` })
            ))]
          : [h("p", { class: "hint", text: "Share your code with local shops! When they add your code while creating their store and upgrade to Pro, Rs. 150 bonus is credited." })]));
      }
    }
    if (data.partner) {
      const box = $("#partnerStatusBox");
      box.hidden = false;
      box.replaceChildren(
        h("strong", { text: `Application Status: ${data.partner.status}` }),
        h("p", { class: "hint", text: `${data.partner.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Point"} · ${data.partner.city}${data.partner.adminNote ? ` · ${data.partner.adminNote}` : ""}` })
      );
    }
  } catch { /* ignore */ }
}

$("#copyRefCodeBtn")?.addEventListener("click", async () => {
  if (!currentCode) return;
  try {
    await navigator.clipboard.writeText(currentCode);
    showMsg(`Referral code ${currentCode} copied!`, "success");
  } catch { showMsg(`Your code: ${currentCode}`, "info"); }
});

$("#copyRefLinkBtn")?.addEventListener("click", async () => {
  if (!currentCode) return;
  const link = `${location.origin}/shops.html?ref=${encodeURIComponent(currentCode)}`;
  try {
    await navigator.clipboard.writeText(link);
    showMsg("Referral shop link copied! Share it on WhatsApp & Facebook.", "success");
  } catch { showMsg(link, "info"); }
});

$("#copyRefPitchBtn")?.addEventListener("click", async () => {
  const text = $("#refPitchText")?.textContent?.trim() || "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showMsg("WhatsApp message copied! Send it directly to local shopkeepers.", "success");
  } catch { showMsg("Could not copy automatically. Please select and copy the text.", "info"); }
});

$("#resellerForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!currentUser) { location.href = "login.html?next=partners.html"; return; }
  const btn = $("#resellerSubmitBtn");
  btn.disabled = true;
  try {
    const data = await apiAuth("/api/resellers/join", "POST", {
      city: $("#resellerCity").value.trim(),
      payoutNumber: $("#resellerPayout").value.trim()
    });
    showMsg(`Reseller account active! Your referral code is ${data.reseller.code}.`, "success");
    await loadMyPartnerStatus();
  } catch (err) {
    showMsg(err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

$("#partnerForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if (!currentUser) { location.href = "login.html?next=partners.html"; return; }
  const btn = $("#partnerSubmitBtn");
  btn.disabled = true;
  try {
    await apiAuth("/api/partners/apply", "POST", {
      role: $("#partRole").value,
      name: $("#partName").value.trim(),
      shopName: $("#partShopName").value.trim(),
      city: $("#partCity").value.trim(),
      area: $("#partArea").value.trim(),
      whatsapp: $("#partWhatsapp").value.trim(),
      message: $("#partMessage").value.trim()
    });
    showMsg("Partner application submitted! Admin will review it shortly.", "success");
    $("#partnerForm").reset();
    await loadMyPartnerStatus();
  } catch (err) {
    showMsg(err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

onAuthStateChanged(auth, user => {
  currentUser = user;
  $("#partnerAuthNotice").hidden = Boolean(user);
  if (user) {
    if ($("#partName") && !$("#partName").value) $("#partName").value = user.displayName || "";
    loadMyPartnerStatus();
  }
});

loadPublicPartners();
