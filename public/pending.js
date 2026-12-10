// Pending-approval workspace controller. Shows account verification status, registration details,
// 4-step progress tracker, review requests + follow-ups, admin replies, and account notifications.
import { auth, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import * as A from "./auth.js";
import "./pwa.js";

const $ = selector => document.querySelector(selector);
let currentUser = null;

function say(message, type = "info") {
  const box = $("#msg");
  box.hidden = !message;
  box.className = `alert alert-${type}`;
  box.textContent = message || "";
}

async function api(path, method = "GET", body) {
  const token = await currentUser.getIdToken();
  const response = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || "Request failed"), { data, status: response.status });
  return data;
}

const dateText = ms => ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "-";
const STATUS_TEXT = { OPEN: "Waiting for Admin", IN_REVIEW: "Being reviewed", RESOLVED: "Resolved" };
const OPEN_STATUSES = new Set(["OPEN", "IN_REVIEW"]);

function updateProgress(account) {
  const stepEmail = $("#stepEmail");
  const stepAdmin = $("#stepAdmin");
  const stepDone = $("#stepDone");
  stepEmail.className = `pending-step ${currentUser.emailVerified ? "done" : "active"}`;
  if (account.status === "REJECTED" || account.status === "BLOCKED") {
    stepAdmin.className = "pending-step bad";
    stepAdmin.querySelector("small").textContent = account.status === "REJECTED" ? "Not approved" : "Suspended";
    stepDone.className = "pending-step";
  } else if (account.infoRequested) {
    stepAdmin.className = "pending-step warn";
    stepAdmin.querySelector("small").textContent = "Additional info requested";
    stepDone.className = "pending-step";
  } else {
    stepAdmin.className = "pending-step active";
    stepAdmin.querySelector("small").textContent = currentUser.emailVerified ? "In Admin review queue" : "Verify email first";
    stepDone.className = "pending-step";
  }
}

function renderNotifications(notifications = []) {
  const list = $("#pendingNotifList");
  const badge = $("#notifUnreadBadge");
  list.replaceChildren();
  const unread = notifications.filter(n => !n.read).length;
  badge.hidden = unread === 0;
  badge.textContent = `${unread} unread`;
  if (!notifications.length) {
    const empty = document.createElement("li");
    empty.className = "pending-notif-empty";
    empty.textContent = "No notifications yet. Admin replies and approval updates will appear here.";
    list.append(empty);
    return;
  }
  for (const n of notifications) {
    const li = document.createElement("li");
    li.className = `pending-notif-item${n.read ? "" : " unread"}`;
    const copy = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = n.title || "Account Notification";
    const p = document.createElement("p");
    p.textContent = n.message || "";
    const meta = document.createElement("small");
    meta.textContent = dateText(n.createdAt);
    copy.append(strong, p, meta);
    li.append(copy);
    if (!n.read && n.id) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-outline btn-sm";
      btn.textContent = "Mark read";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await api(`/notifications/${encodeURIComponent(n.id)}/read`, "POST");
          await load();
        } catch (err) {
          say(err.message, "error");
          btn.disabled = false;
        }
      });
      li.append(btn);
    }
    list.append(li);
  }
}

function renderRequests(requests) {
  const list = $("#requestList");
  list.replaceChildren();
  $("#requestHistory").hidden = !requests.length;
  for (const request of requests) {
    const item = document.createElement("li");
    const head = document.createElement("strong");
    head.textContent = `${STATUS_TEXT[request.status] || request.status} · Submitted ${dateText(request.createdAt)}`;
    item.append(head);
    if (request.message) {
      const mine = document.createElement("p");
      mine.textContent = `You wrote: ${request.message}`;
      item.append(mine);
    }
    for (const reply of request.replies || []) {
      const answer = document.createElement("p");
      const isMember = reply.from === "MEMBER";
      answer.className = isMember ? "pending-followup-msg" : "pending-reply";
      answer.textContent = `${isMember ? "Your follow-up" : "Admin team"} (${dateText(reply.at)}): ${reply.message}`;
      item.append(answer);
    }
    const memberFollowups = (request.replies || []).filter(r => r.from === "MEMBER").length;
    if (OPEN_STATUSES.has(request.status) && memberFollowups < 3) {
      const form = document.createElement("form");
      form.className = "pending-followup-form";
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 500;
      input.placeholder = "Add a polite follow-up note (no links or phone numbers)...";
      const sendBtn = document.createElement("button");
      sendBtn.type = "submit";
      sendBtn.className = "btn btn-outline btn-sm";
      sendBtn.textContent = "Send Follow-up";
      form.append(input, sendBtn);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const message = input.value.trim();
        if (message.length < 5) {
          say("Write at least 5 characters for your follow-up note.", "warn");
          return;
        }
        sendBtn.disabled = true;
        try {
          await api(`/account/review-requests/${encodeURIComponent(request.id)}/followup`, "POST", { message });
          say("Your follow-up was added to the review thread.", "success");
          await load();
        } catch (err) {
          say(err.message, "error");
          sendBtn.disabled = false;
        }
      });
      item.append(form);
    }
    list.append(item);
  }
}

function showAccountStatus(profile, account = {}) {
  const rejected = profile.status === "REJECTED";
  const label = rejected ? "Registration not approved" : "Account suspended";
  const badge = $("#statusBadge");
  badge.textContent = label;
  badge.className = "pending-badge bad";
  $("#pendingHeading").textContent = rejected ? "Your Registration Was Not Approved" : "Your Account Is Suspended";
  $("#pendingLead").textContent = rejected
    ? "Your registration was not approved by Wapas Mila Administration."
    : "Your account is currently suspended and member features are unavailable.";
  $("#factStatus").textContent = label;
  $("#factName").textContent = account.fullName || profile.fullName || "-";
  $("#factEmail").textContent = account.email || currentUser.email || profile.email || "-";
  $("#factMobile").textContent = account.mobile || profile.mobile || "-";
  $("#factCity").textContent = [account.cityName || profile.cityName, account.province || profile.province].filter(Boolean).join(", ") || "-";
  $("#factProvider").textContent = (account.provider || profile.provider) === "google" ? "Google Account" : "Email & Password";
  $("#factDate").textContent = dateText(account.submittedAt || profile.createdAt?.toMillis?.() || 0);

  const reason = account.rejectionReason || profile.rejectionReason || account.blockReason || profile.blockReason;
  const noticeBox = $("#adminNoticeBox");
  if (reason) {
    noticeBox.hidden = false;
    $("#adminNoticeTitle").textContent = rejected ? "Reason for Decision" : "Suspension Details";
    $("#adminNoticeText").textContent = reason;
  } else {
    noticeBox.hidden = true;
  }

  updateProgress({ status: profile.status });
  $("#verifyNote").hidden = true;
  $("#reviewBtn").hidden = true;
  $("#reviewForm").hidden = true;
  $("#requestHistory").hidden = true;
  const actions = document.querySelector(".pending-actions");
  if (actions && !$("#supportLink")) {
    const support = document.createElement("a");
    support.id = "supportLink";
    support.className = "btn btn-outline";
    support.href = "about.html";
    support.textContent = "Help & Support";
    actions.insertBefore(support, $("#logoutBtn"));
  }
  $("#loading").hidden = true;
  $("#pendingBox").hidden = false;
  say(rejected
    ? "Your registration was not approved. Please review the details above."
    : "Your account is suspended. Please contact support if you believe this is a mistake.", "error");
}

async function load() {
  const profile = await A.getProfile(currentUser.uid);
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  let data = null;
  try {
    data = await api("/account/status");
  } catch {
    data = null;
  }
  if (profile.status === "BLOCKED" || profile.status === "REJECTED") {
    showAccountStatus(profile, data?.account || {});
    renderNotifications(data?.notifications || []);
    return;
  }
  if (profile.status === "APPROVED") {
    location.href = currentUser.emailVerified ? "workspace.html" : "profile.html";
    return;
  }
  const account = data?.account || {};
  $("#loading").hidden = true;
  $("#pendingBox").hidden = false;
  $("#statusBadge").textContent = account.infoRequested ? "Additional Info Requested" : "Pending Approval";
  $("#statusBadge").className = `pending-badge${account.infoRequested ? " warn" : ""}`;
  $("#factStatus").textContent = account.infoRequested ? "Pending Approval (Info Requested)" : "Pending Approval";
  $("#factName").textContent = account.fullName || profile.fullName || "-";
  $("#factEmail").textContent = account.email || currentUser.email || "-";
  $("#factMobile").textContent = account.mobile || profile.mobile || "-";
  $("#factCity").textContent = [account.cityName || profile.cityName, account.province || profile.province].filter(Boolean).join(", ") || "-";
  $("#factProvider").textContent = (account.provider || profile.provider) === "google" ? "Google Account" : "Email & Password";
  $("#factDate").textContent = dateText(account.submittedAt || profile.createdAt?.toMillis?.() || 0);

  const adminNotice = $("#adminNoticeBox");
  if (account.infoRequested && account.infoRequestedReason) {
    adminNotice.hidden = false;
    $("#adminNoticeTitle").textContent = "Admin Requested Additional Information";
    $("#adminNoticeText").textContent = account.infoRequestedReason;
  } else {
    adminNotice.hidden = true;
  }

  updateProgress(account);
  $("#verifyNote").hidden = currentUser.emailVerified;
  renderRequests(data?.review?.requests || []);
  renderNotifications(data?.notifications || []);
  const supportBox = $("#pendingSupportBox");
  const waBtn = $("#pendingWhatsappBtn");
  if (supportBox && waBtn) {
    const text = `Assalam-o-Alaikum Salman Ghani, my account (${currentUser.email || ""}) is pending approval on Wapas Mila.`;
    waBtn.href = `https://wa.me/923017088369?text=${encodeURIComponent(text)}`;
    waBtn.textContent = "WhatsApp Direct (+923017088369)";
    waBtn.hidden = false;
    supportBox.hidden = false;
  }
  const button = $("#reviewBtn");
  const canRequest = data?.review ? data.review.canRequest : true;
  button.disabled = !canRequest;
  button.title = canRequest ? "" : (data?.review?.reason || "");
  if (data?.review && !canRequest && data.review.reason) say(data.review.reason, "info");
  $("#reviewMessage").maxLength = data?.review?.maxMessageLength || 500;
}

$("#refreshBtn").addEventListener("click", async () => {
  const button = $("#refreshBtn");
  button.disabled = true;
  try {
    await currentUser.reload();
    await currentUser.getIdToken(true);
    say("");
    await load();
    if (!location.href.includes("workspace")) say("Status refreshed. Your account is still pending approval.", "info");
  } catch {
    say("Could not refresh right now. Please try again.", "error");
  } finally {
    button.disabled = false;
  }
});

$("#reviewBtn").addEventListener("click", () => {
  $("#reviewForm").hidden = false;
  $("#reviewMessage").focus();
});
$("#reviewCancel").addEventListener("click", () => { $("#reviewForm").hidden = true; });
$("#reviewMessage").addEventListener("input", event => { $("#reviewCount").textContent = event.target.value.length; });

$("#reviewForm").addEventListener("submit", async event => {
  event.preventDefault();
  const send = $("#reviewSend");
  send.disabled = true;
  try {
    await api("/account/review-requests", "POST", { message: $("#reviewMessage").value.trim() });
    $("#reviewForm").hidden = true;
    $("#reviewMessage").value = "";
    $("#reviewCount").textContent = "0";
    await load();
    say("Your review request was sent. The Admin team will reply here and you will get a notification.", "success");
  } catch (error) {
    say(error.message, error.status === 429 || error.status === 409 ? "warn" : "error");
  } finally {
    send.disabled = false;
  }
});

$("#resendBtn").addEventListener("click", async () => {
  try { await A.resendVerification(currentUser); say("Verification email sent. Please check your inbox and Spam.", "success"); }
  catch (error) { say(A.friendlyError(error), "error"); }
});

async function handleLogout() {
  await A.logout();
  location.href = "login.html";
}
$("#logoutBtn").addEventListener("click", handleLogout);
$("#topLogoutBtn")?.addEventListener("click", handleLogout);

onAuthStateChanged(auth, async user => {
  if (!user) { location.href = "login.html"; return; }
  currentUser = user;
  try { await load(); }
  catch { $("#loading").textContent = "Could not load your account. Please refresh the page."; }
});
