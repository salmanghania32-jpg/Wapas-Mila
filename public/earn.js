import { auth, API_BASE, configured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import "./i18n.js";

const $ = sel => document.querySelector(sel);

const DEFAULT_SADAPAY = {
  method: "SadaPay",
  number: "03017088369",
  displayNumber: "0301 7088369",
  accountName: "Salman Ghani"
};

const DEFAULT_PLANS = [
  {
    id: "URGENT_24H",
    name: "Urgent Boost Post (24 Hours)",
    price: 150,
    kind: "URGENT",
    badge: "Most Popular",
    summary: "Pin your Lost, Found or Stolen post at the top of the public feed for 24 hours so nearby people see it first."
  },
  {
    id: "URGENT_72H",
    name: "Urgent Boost Post (72 Hours)",
    price: 300,
    kind: "URGENT",
    badge: "Best Reach",
    summary: "Keep your urgent post highlighted for 3 full days with priority city visibility."
  },
  {
    id: "SHOP_SPONSOR",
    name: "Local Shop Sponsor / Safe Handover Point",
    price: 2000,
    kind: "SPONSOR",
    badge: "Monthly",
    summary: "Feature your shop, mobile center, pharmacy or cafe as an Official Wapas Mila Safe Handover Point in your city."
  },
  {
    id: "QR_TAG",
    name: "QR Safety Tag Sticker (Pre-Order)",
    price: 150,
    kind: "QR_TAG",
    badge: "Pre-Order",
    summary: "Order a waterproof QR sticker for bikes, wallets, keys or bags so honest finders can contact you safely."
  }
];

let currentUser = null;
let paymentDetails = DEFAULT_SADAPAY;
let plans = DEFAULT_PLANS;
let selectedDataUrl = "";
let previewObjectUrl = "";

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k === "hidden") el.hidden = Boolean(v);
    else el.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function showStatus(message, kind = "info") {
  const box = $("#paymentStatusMsg");
  if (!box) return;
  box.className = `wm-earn-status is-${kind}`;
  box.textContent = message;
  box.hidden = false;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function clearStatus() {
  const box = $("#paymentStatusMsg");
  if (!box) return;
  box.hidden = true;
  box.textContent = "";
}

function formatWhen(ms) {
  if (!ms) return "-";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "-";
  }
}

function formatSize(bytes) {
  if (!bytes) return "0 KB";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function renderSadaPayCard() {
  const numEl = $("#sadapayNumberText");
  const nameEl = $("#sadapayNameText");
  if (numEl) numEl.textContent = paymentDetails.displayNumber || paymentDetails.number;
  if (nameEl) nameEl.textContent = paymentDetails.accountName || DEFAULT_SADAPAY.accountName;
}

function syncPlanFields() {
  const select = $("#payPlanSelect");
  const amountInput = $("#payAmountInput");
  const shopWrap = $("#payShopWrap");
  const shopInput = $("#payShopInput");
  const postWrap = $("#payPostIdWrap");
  const plan = plans.find(p => p.id === select?.value) || plans[0];
  if (!plan) return;
  if (amountInput) {
    amountInput.min = String(plan.price);
    amountInput.value = String(plan.price);
  }
  const isSponsor = plan.kind === "SPONSOR";
  if (shopWrap) shopWrap.hidden = !isSponsor;
  if (shopInput) shopInput.required = isSponsor;
  if (postWrap) postWrap.hidden = plan.kind !== "URGENT";
}

function selectPlan(planId) {
  const select = $("#payPlanSelect");
  if (select) {
    select.value = planId;
    syncPlanFields();
  }
  document.getElementById("submitPayment")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderPlans() {
  const grid = $("#earnPlanGrid");
  const select = $("#payPlanSelect");
  if (grid) {
    grid.replaceChildren(...plans.map(plan => {
      const btn = h("button", { type: "button", class: "btn btn-sm wm-earn-plan-btn" }, `Choose · Rs. ${plan.price}`);
      btn.addEventListener("click", () => selectPlan(plan.id));
      return h("article", { class: "wm-earn-plan-card" },
        h("div", { class: "wm-earn-plan-top" },
          h("span", { class: "wm-earn-plan-badge" }, plan.badge || "Plan"),
          h("strong", { class: "wm-earn-plan-price" }, `Rs. ${plan.price}`)
        ),
        h("h3", {}, plan.name),
        h("p", {}, plan.summary),
        btn
      );
    }));
  }
  if (select) {
    const prev = select.value;
    select.replaceChildren(...plans.map(plan =>
      h("option", { value: plan.id }, `${plan.name} — Rs. ${plan.price}`)
    ));
    if (prev && plans.some(p => p.id === prev)) select.value = prev;
    syncPlanFields();
  }
}

function renderHighlights(sponsors, urgentPosts) {
  const spEl = $("#earnSponsorsList");
  const upEl = $("#earnUrgentList");
  if (spEl) {
    if (!sponsors.length) {
      spEl.replaceChildren(h("p", { class: "wm-earn-empty" }, "Be the first Safe Handover Point sponsor in your city."));
    } else {
      spEl.replaceChildren(...sponsors.map(sp =>
        h("div", { class: "wm-earn-item" },
          h("div", {},
            h("strong", {}, sp.shopName || "Partner Shop"),
            h("span", { class: "wm-earn-item-sub" }, [sp.city, sp.notes].filter(Boolean).join(" · ") || "Verified Safe Handover Point")
          ),
          h("span", { class: "wm-earn-chip is-approved" }, "Official Sponsor")
        )
      ));
    }
  }
  if (upEl) {
    if (!urgentPosts.length) {
      upEl.replaceChildren(h("p", { class: "wm-earn-empty" }, "No active urgent boosted posts right now. Boost yours anytime."));
    } else {
      upEl.replaceChildren(...urgentPosts.map(item =>
        h("div", { class: "wm-earn-item" },
          h("div", {},
            h("strong", {}, item.title || "Urgent Post"),
            h("span", { class: "wm-earn-item-sub" }, [item.city, item.postId ? `Post #${item.postId}` : ""].filter(Boolean).join(" · ") || "Priority Boost")
          ),
          item.postId
            ? h("a", { class: "btn btn-outline btn-sm", href: `post.html?id=${encodeURIComponent(item.postId)}` }, "View")
            : h("span", { class: "wm-earn-chip is-urgent" }, "Urgent")
        )
      ));
    }
  }
}

async function loadPublicHighlights() {
  renderSadaPayCard();
  renderPlans();
  try {
    const res = await fetch(`${API_BASE}/api/public/earn-highlights`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      if (data.paymentDetails?.number) paymentDetails = data.paymentDetails;
      if (Array.isArray(data.plans) && data.plans.length) plans = data.plans;
      renderSadaPayCard();
      renderPlans();
      renderHighlights(Array.isArray(data.sponsors) ? data.sponsors : [], Array.isArray(data.urgentPosts) ? data.urgentPosts : []);
      return;
    }
  } catch {
    // Fallback to static SadaPay & plan definitions when offline.
  }
  renderHighlights([], []);
}

async function loadMyPayments() {
  const section = $("#myPaymentsSection");
  const list = $("#myPaymentsList");
  if (!currentUser || !section || !list) {
    if (section) section.hidden = true;
    return;
  }
  section.hidden = false;
  list.replaceChildren(h("p", { class: "wm-earn-empty" }, "Loading your payment requests..."));
  try {
    const token = await currentUser.getIdToken();
    const res = await fetch(`${API_BASE}/api/payments/my`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not load payment history.");
    const rows = Array.isArray(data.requests) ? data.requests : [];
    if (!rows.length) {
      list.replaceChildren(h("p", { class: "wm-earn-empty" }, "No payment screenshots submitted yet."));
      return;
    }
    list.replaceChildren(...rows.map(item => {
      const statusClass = item.status === "APPROVED" ? "is-approved" : item.status === "REJECTED" ? "is-rejected" : "is-pending";
      const statusLabel = item.status === "APPROVED" ? "Approved" : item.status === "REJECTED" ? "Rejected" : "Pending Admin Review";
      const checkLabel = item.aiChecked ? `AI Check: ${item.verificationVerdict}` : "Basic Check Passed";
      return h("div", { class: "wm-earn-history-row" },
        h("div", { class: "wm-earn-history-main" },
          h("strong", {}, `${item.planName || item.planId} — Rs. ${item.amount}`),
          h("span", { class: "wm-earn-item-sub" }, `TID: ${item.tid} · ${formatWhen(item.createdAt)} · ${checkLabel}`),
          item.adminNote ? h("span", { class: "wm-earn-item-note" }, `Admin note: ${item.adminNote}`) : null
        ),
        h("span", { class: `wm-earn-chip ${statusClass}` }, statusLabel)
      );
    }));
  } catch (err) {
    list.replaceChildren(h("p", { class: "wm-earn-empty" }, err.message || "Could not load history."));
  }
}

function resetFileSelection() {
  selectedDataUrl = "";
  const fileInput = $("#payScreenshotInput");
  if (fileInput) fileInput.value = "";
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = "";
  }
  const wrap = $("#payPreviewWrap");
  if (wrap) wrap.hidden = true;
}

function handleFileSelect() {
  clearStatus();
  const file = $("#payScreenshotInput")?.files?.[0];
  if (!file) {
    resetFileSelection();
    return;
  }
  const allowed = ["image/jpeg", "image/png", "image/webp"];
  if (!allowed.includes(file.type)) {
    resetFileSelection();
    showStatus("Only JPG, PNG, or WebP payment screenshots are allowed.", "error");
    return;
  }
  if (file.size < 8 * 1024) {
    resetFileSelection();
    showStatus("This file looks too small to be a real payment screenshot (minimum 8 KB).", "error");
    return;
  }
  if (file.size > 2.5 * 1024 * 1024) {
    resetFileSelection();
    showStatus("Screenshot is too large (max 2.5 MB). Please choose the original phone screenshot.", "error");
    return;
  }

  // Keep original file bytes intact so the server can inspect original EXIF/XMP/PNG AI metadata.
  const reader = new FileReader();
  reader.onload = () => {
    selectedDataUrl = String(reader.result || "");
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = URL.createObjectURL(file);
    const img = $("#payPreviewImg");
    const name = $("#payPreviewName");
    const size = $("#payPreviewSize");
    const wrap = $("#payPreviewWrap");
    if (img) img.src = previewObjectUrl;
    if (name) name.textContent = file.name || "screenshot.jpg";
    if (size) size.textContent = formatSize(file.size);
    if (wrap) wrap.hidden = false;
  };
  reader.onerror = () => {
    resetFileSelection();
    showStatus("Could not read this image file. Please try another screenshot.", "error");
  };
  reader.readAsDataURL(file);
}

$("#copySadapayBtn")?.addEventListener("click", async () => {
  const btn = $("#copySadapayBtn");
  const num = paymentDetails.number || DEFAULT_SADAPAY.number;
  try {
    await navigator.clipboard.writeText(num);
  } catch {
    const temp = document.createElement("textarea");
    temp.value = num;
    document.body.appendChild(temp);
    temp.select();
    document.execCommand("copy");
    temp.remove();
  }
  if (btn) {
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = "Copy"; }, 1800);
  }
});

$("#payPlanSelect")?.addEventListener("change", syncPlanFields);
$("#payScreenshotInput")?.addEventListener("change", handleFileSelect);
$("#payClearFileBtn")?.addEventListener("click", resetFileSelection);
$("#refreshMyPaymentsBtn")?.addEventListener("click", loadMyPayments);

$("#paymentSubmitForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  if (!currentUser) {
    showStatus("Please log in first to submit your payment screenshot.", "error");
    return;
  }
  if (!selectedDataUrl) {
    showStatus("Please attach your original SadaPay screenshot first.", "error");
    return;
  }
  const btn = $("#paySubmitBtn");
  const origText = btn?.textContent || "Verify Screenshot & Send to Admin";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Checking screenshot for AI/edits...";
  }
  clearStatus();
  try {
    const token = await currentUser.getIdToken();
    const payload = {
      planId: $("#payPlanSelect")?.value || "",
      amount: Number($("#payAmountInput")?.value || 0),
      tid: ($("#payTidInput")?.value || "").trim(),
      city: ($("#payCityInput")?.value || "").trim(),
      shopName: ($("#payShopInput")?.value || "").trim(),
      postId: ($("#payPostIdInput")?.value || "").trim(),
      notes: ($("#payNotesInput")?.value || "").trim(),
      screenshotDataUrl: selectedDataUrl
    };
    const res = await fetch(`${API_BASE}/api/payments/verify-and-submit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showStatus(data.error || "Screenshot could not pass verification and was NOT sent to Admin.", "error");
      return;
    }
    showStatus(data.message || "Payment screenshot verified and sent to Admin.", "success");
    $("#paymentSubmitForm")?.reset();
    resetFileSelection();
    syncPlanFields();
    await loadMyPayments();
  } catch (err) {
    showStatus(err.message || "Network error while checking screenshot.", "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
  }
});

function syncAuthUi(user) {
  currentUser = user || null;
  const notice = $("#earnAuthNotice");
  const form = $("#paymentSubmitForm");
  const label = $("#payMemberLabel");
  if (currentUser) {
    if (notice) notice.hidden = true;
    if (form) form.hidden = false;
    if (label) label.textContent = `Signed in as ${currentUser.email || "member"}`;
    loadMyPayments();
  } else {
    if (notice) notice.hidden = false;
    if (form) form.hidden = true;
    if (label) label.textContent = "";
    const mySec = $("#myPaymentsSection");
    if (mySec) mySec.hidden = true;
  }
}

loadPublicHighlights();
if (configured && auth) {
  onAuthStateChanged(auth, syncAuthUi);
} else {
  syncAuthUi(null);
}
