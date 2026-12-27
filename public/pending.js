// Pending-approval workspace controller. Shows account verification status, registration details,
// 4-step progress tracker, review requests + follow-ups, admin replies, and account notifications.
import { auth, db, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import * as A from "./auth.js";
import { initLocationVpnGuard } from "./location-guard.js";
import "./pwa.js";

const $ = selector => document.querySelector(selector);
const isPreview = new URLSearchParams(location.search).get("preview") === "1";
let currentUser = null;
let pendingDocUnsub = null;
let emailPollTimer = null;
let shiftingToAccount = false;

const previewState = {
  profile: {
    fullName: "Usman Tariq",
    email: "usman.tariq@example.com",
    mobile: "923001234567",
    cityName: "Lahore",
    province: "Punjab",
    provider: "password",
    profilePhotoPath: "assets/avatars/usman.jpg",
    status: "PENDING"
  },
  account: {
    fullName: "Usman Tariq",
    email: "usman.tariq@example.com",
    mobile: "923001234567",
    cityName: "Lahore",
    province: "Punjab",
    provider: "password",
    submittedAt: Date.now() - 1000 * 60 * 60 * 5,
    infoRequested: true,
    infoRequestedReason: "Please confirm your Lahore neighborhood or reply with a quick note so our team can approve your account."
  },
  requests: [
    {
      id: "preview-req-1",
      status: "IN_REVIEW",
      createdAt: Date.now() - 1000 * 60 * 95,
      message: "Assalam-o-Alaikum, I live in Gulberg III, Lahore and registered to return a found student bag.",
      replies: [
        { from: "ADMIN", at: Date.now() - 1000 * 60 * 40, message: "Thank you Usman! Your account is in the final verification queue today." }
      ]
    }
  ],
  notifications: [
    {
      id: "preview-notif-1",
      title: "Admin replied to your review request",
      message: "Your verification is in the final queue today. You will receive an email once approved.",
      createdAt: Date.now() - 1000 * 60 * 40,
      read: false
    },
    {
      id: "preview-notif-2",
      title: "Registration received",
      message: "Welcome to Wapas Mila! Email verification complete.",
      createdAt: Date.now() - 1000 * 60 * 60 * 5,
      read: true
    }
  ]
};

function say(message, type = "info") {
  const box = $("#msg");
  box.hidden = !message;
  box.className = `alert alert-${type}`;
  box.textContent = message || "";
}

async function api(path, method = "GET", body) {
  if (isPreview) {
    if (path === "/account/status") {
      return {
        account: previewState.account,
        review: { canRequest: previewState.requests.length < 3, maxMessageLength: 500, requests: previewState.requests },
        notifications: previewState.notifications
      };
    }
    if (path === "/account/review-requests" && method === "POST") {
      const message = String(body?.message || "").trim();
      if (message.length < 5) throw new Error("Please write at least 5 characters.");
      previewState.requests.unshift({
        id: "preview-req-" + Date.now(),
        status: "OPEN",
        createdAt: Date.now(),
        message,
        replies: []
      });
      return { ok: true };
    }
    const followMatch = /^\/account\/review-requests\/([^/]+)\/followup$/.exec(path);
    if (followMatch && method === "POST") {
      const target = previewState.requests.find(r => r.id === decodeURIComponent(followMatch[1]));
      if (target) target.replies.push({ from: "MEMBER", at: Date.now(), message: String(body?.message || "").trim() });
      return { ok: true };
    }
    const readMatch = /^\/notifications\/([^/]+)\/read$/.exec(path);
    if (readMatch && method === "POST") {
      const notif = previewState.notifications.find(n => n.id === decodeURIComponent(readMatch[1]));
      if (notif) notif.read = true;
      return { ok: true };
    }
    return { ok: true };
  }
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
  const ordered = [...notifications].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  for (const n of ordered) {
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
  const orderedRequests = [...requests].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  for (const request of orderedRequests) {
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

function renderAppeals(appeals = []) {
  const list = $("#appealHistoryList");
  const form = $("#appealForm");
  const submitBtn = $("#appealSubmitBtn");
  const appealMsg = $("#appealMsg");
  if (!list) return;
  list.replaceChildren();
  const hasPendingAppeal = appeals.some(a => a.status === "PENDING");
  if (submitBtn) submitBtn.disabled = hasPendingAppeal;
  if (form) form.hidden = hasPendingAppeal;
  if (appealMsg) {
    if (hasPendingAppeal) {
      appealMsg.hidden = false;
      appealMsg.className = "alert alert-info";
      appealMsg.textContent = "Your appeal has been submitted and is waiting for Admin review.";
    } else {
      appealMsg.hidden = true;
    }
  }
  if (!appeals.length) {
    list.hidden = true;
    return;
  }
  list.hidden = false;
  for (const a of appeals) {
    const li = document.createElement("li");
    li.className = "appeal-item";
    const top = document.createElement("strong");
    top.textContent = `Appeal Status: ${a.status || "PENDING"}`;
    const body = document.createElement("span");
    body.textContent = a.reason || "";
    const meta = document.createElement("small");
    meta.textContent = `Submitted ${dateText(a.createdAt)}${a.reviewedAt ? ` · Reviewed ${dateText(a.reviewedAt)}` : ""}`;
    li.append(top, body, meta);
    list.append(li);
  }
}

function showAccountStatus(profile, account = {}, appeals = []) {
  const rejected = profile.status === "REJECTED";
  const blocked = profile.status === "BLOCKED";
  const warnCount = Number(account.warningCount || profile.warningCount || (blocked ? 3 : 0));
  const label = rejected ? "Registration not approved" : `Account Blocked (${warnCount}/3 Warnings)`;
  const badge = $("#statusBadge");
  badge.textContent = label;
  badge.className = "pending-badge bad";
  $("#pendingHeading").textContent = rejected ? "Your Registration Was Not Approved" : "Your Account Is Blocked";
  $("#pendingLead").textContent = rejected
    ? "Your registration was not approved by Wapas Mila Administration."
    : "Your account was blocked due to moderation warnings (sharing phone numbers or outside links). You can submit an appeal below for Admin approval.";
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
    $("#adminNoticeTitle").textContent = rejected ? "Reason for Decision" : "Block Reason";
    $("#adminNoticeText").textContent = reason;
  } else {
    noticeBox.hidden = true;
  }

  updateProgress({ status: profile.status });
  $("#verifyNote").hidden = true;
  $("#reviewBtn").hidden = true;
  $("#reviewForm").hidden = true;
  $("#requestHistory").hidden = true;
  if ($("#liveSyncNote")) $("#liveSyncNote").hidden = !blocked || isPreview;
  const appealSection = $("#appealSection");
  if (appealSection) {
    appealSection.hidden = !blocked;
    if (blocked) {
      if ($("#appealWarningCount")) $("#appealWarningCount").textContent = `${warnCount}/3`;
      renderAppeals(appeals);
    }
  }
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
    : "Your account is blocked. Submit an appeal below and Admin can approve & restore your access.", "error");
}

async function handleApprovedTransition() {
  if (shiftingToAccount) return;
  shiftingToAccount = true;
  if (pendingDocUnsub) { pendingDocUnsub(); pendingDocUnsub = null; }
  if (emailPollTimer) { clearInterval(emailPollTimer); emailPollTimer = null; }
  const badge = $("#statusBadge");
  if (badge) {
    badge.textContent = "Approved — Opening User Workspace";
    badge.className = "pending-badge done";
  }
  if ($("#stepAdmin")) $("#stepAdmin").className = "pending-step done";
  if ($("#stepDone")) {
    $("#stepDone").className = "pending-step done";
    const doneSub = $("#stepDone small");
    if (doneSub) doneSub.textContent = "Unlocked! Shifting...";
  }
  if ($("#liveSyncNote")) $("#liveSyncNote").hidden = true;
  say("Account approved by Admin! Shifting you to User Workspace automatically...", "success");
  try {
    await currentUser.reload();
    await currentUser.getIdToken(true);
  } catch { /* proceed with verified flag below */ }
  try {
    const who = $("#pendingMemberName")?.textContent?.trim() || currentUser.displayName || "";
    if (who && who !== "Member") localStorage.setItem("wm_user_first_name", who);
    sessionStorage.setItem("wm_just_joined", "1");
    localStorage.setItem("wm_first_welcome_pending", "1");
  } catch { /* ignore */ }
  const target = currentUser.emailVerified ? "workspace.html?welcome=1" : "verify-email.html";
  setTimeout(() => { location.replace(target); }, 550);
}

function stopWatchers() {
  if (pendingDocUnsub) { pendingDocUnsub(); pendingDocUnsub = null; }
  if (emailPollTimer) { clearInterval(emailPollTimer); emailPollTimer = null; }
}

function watchPendingProfile(user) {
  if (isPreview || !user || pendingDocUnsub) return;
  pendingDocUnsub = onSnapshot(doc(db, "users", user.uid), snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    if (data?.status === "APPROVED") {
      handleApprovedTransition();
    } else if (data?.status === "REJECTED") {
      stopWatchers();
      load().catch(() => {});
    } else if (data?.status === "BLOCKED") {
      load().catch(() => {});
    }
  }, err => {
    const code = String(err?.code || "").toLowerCase();
    if (code === "resource-exhausted" || code === "unavailable") {
      if (pendingDocUnsub) { pendingDocUnsub(); pendingDocUnsub = null; }
    }
  });

  if (!emailPollTimer) {
    emailPollTimer = setInterval(async () => {
      if (document.hidden || !currentUser || shiftingToAccount) return;
      try {
        const wasVerified = currentUser.emailVerified;
        await currentUser.reload();
        if (!wasVerified && currentUser.emailVerified) {
          $("#verifyNote").hidden = true;
          updateProgress({ status: "PENDING" });
        }
      } catch { /* ignore background poll error */ }
    }, 10000);
  }
}

function paintPendingView(profile, data = null) {
  const account = data?.account || {};
  $("#loading").hidden = true;
  $("#pendingBox").hidden = false;
  if ($("#liveSyncNote") && !isPreview) $("#liveSyncNote").hidden = false;
  $("#statusBadge").textContent = account.infoRequested ? "Additional Info Requested" : "Pending Approval";
  $("#statusBadge").className = `pending-badge${account.infoRequested ? " warn" : ""}`;
  $("#factStatus").textContent = account.infoRequested ? "Pending Approval (Info Requested)" : "Pending Approval";
  $("#factName").textContent = account.fullName || profile.fullName || "-";
  $("#factEmail").textContent = account.email || currentUser.email || "-";
  $("#factMobile").textContent = account.mobile || profile.mobile || "-";
  $("#factCity").textContent = [account.cityName || profile.cityName, account.province || profile.province].filter(Boolean).join(", ") || "-";
  $("#factProvider").textContent = (account.provider || profile.provider) === "google" ? "Google Account" : "Email & Password";
  $("#factDate").textContent = dateText(account.submittedAt || profile.createdAt?.toMillis?.() || 0);
  renderPendingPhoto(profile);
  updateProgress(account);
  $("#verifyNote").hidden = currentUser.emailVerified;
  updatePendingInboxLink();
}

function updatePendingInboxLink() {
  const link = $("#openInboxPendingBtn");
  if (!link || !currentUser || currentUser.emailVerified) return;
  const inbox = A.getEmailInboxInfo(currentUser.email || "");
  if (inbox.inboxUrl) {
    link.href = inbox.inboxUrl;
    link.textContent = inbox.label;
    link.hidden = false;
  } else {
    link.hidden = true;
  }
}

async function load() {
  const hint = isPreview ? null : A.peekProfileHint(currentUser.uid);
  if (hint && hint.status === "PENDING") {
    paintPendingView(hint, null);
  }
  const [profile, data] = await Promise.all([
    isPreview ? Promise.resolve(previewState.profile) : A.getProfile(currentUser.uid),
    api("/account/status").catch(() => null)
  ]);
  if (!profile) { location.replace("signup.html?complete=1"); return; }
  if (profile.status === "BLOCKED" || profile.status === "REJECTED") {
    if (profile.status === "REJECTED") stopWatchers();
    showAccountStatus(profile, data?.account || {}, data?.appeals || []);
    renderNotifications(data?.notifications || []);
    return;
  }
  if ($("#appealSection")) $("#appealSection").hidden = true;
  if (profile.status === "APPROVED") {
    await handleApprovedTransition();
    return;
  }
  const account = data?.account || {};
  paintPendingView(profile, data);

  const adminNotice = $("#adminNoticeBox");
  if (account.infoRequested && account.infoRequestedReason) {
    adminNotice.hidden = false;
    $("#adminNoticeTitle").textContent = "Admin Requested Additional Information";
    $("#adminNoticeText").textContent = account.infoRequestedReason;
  } else {
    adminNotice.hidden = true;
  }

  renderPendingPhoto(profile);
  updateProgress(account);
  $("#verifyNote").hidden = currentUser.emailVerified;
  updatePendingInboxLink();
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

$("#appealForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const reason = ($("#appealReason")?.value || "").trim();
  if (reason.length < 10) {
    say("Please write at least 10 characters explaining your appeal.", "warn");
    return;
  }
  const btn = $("#appealSubmitBtn");
  if (btn) btn.disabled = true;
  try {
    await api("/appeals", "POST", { reason });
    if ($("#appealReason")) $("#appealReason").value = "";
    await load();
    say("Appeal submitted! Admin will review it and restore your account once approved.", "success");
  } catch (error) {
    say(error.message || "Could not submit appeal.", "error");
    if (btn) btn.disabled = false;
  }
});

$("#resendBtn").addEventListener("click", async () => {
  try {
    await A.resendVerification(currentUser);
    updatePendingInboxLink();
    const inbox = A.getEmailInboxInfo(currentUser?.email || "");
    const hint = inbox.inboxUrl ? ` Click "${inbox.label}" above or check Spam.` : " Please check your inbox and Spam.";
    say(`Verification email sent.${hint}`, "success");
  }
  catch (error) { say(A.friendlyError(error), "error"); }
});

async function handleLogout() {
  if (isPreview) { location.href = "index.html"; return; }
  await A.logout();
  location.href = "login.html";
}
$("#logoutBtn").addEventListener("click", handleLogout);
$("#topLogoutBtn")?.addEventListener("click", handleLogout);

let pendingPhotoUrl = null;
async function renderPendingPhoto(profile) {
  const name = profile?.fullName || "Member";
  if ($("#pendingMemberName")) $("#pendingMemberName").textContent = name;
  const img = $("#pendingAvatarImg");
  const initial = $("#pendingAvatarInitial");
  const statusEl = $("#pendingPhotoStatus");
  const btnLabel = $("#pendingPhotoBtnLabel");
  if (initial) initial.textContent = name.trim().charAt(0).toUpperCase() || "?";
  const path = profile?.profilePhotoPath || (currentUser?.uid && !isPreview ? `profile-photos/${currentUser.uid}/avatar.jpg` : "");
  const showPhotoSrc = (src, fallbackGoogleUrl = "") => {
    if (img && src) {
      img.referrerPolicy = "no-referrer";
      img.onerror = () => {
        if (fallbackGoogleUrl && img.src !== fallbackGoogleUrl) {
          img.src = fallbackGoogleUrl;
          return;
        }
        img.hidden = true;
        if (initial) initial.hidden = false;
      };
      img.src = src;
      img.hidden = false;
    }
    if (initial) initial.hidden = true;
    if (statusEl) statusEl.textContent = "Mandatory profile photo attached for Admin verification.";
    if (btnLabel) btnLabel.textContent = "Change Photo";
  };
  if (!path) {
    if (img) img.hidden = true;
    if (initial) initial.hidden = false;
    if (statusEl) statusEl.textContent = "Profile photo required — upload a clear photo for faster Admin approval.";
    if (btnLabel) btnLabel.textContent = "Upload Required Photo";
    return;
  }
  if (path.startsWith("assets/") || path.startsWith("blob:") || path.startsWith("data:")) {
    showPhotoSrc(path);
    return;
  }
  const googleFallback = currentUser?.photoURL && /^https:\/\//i.test(currentUser.photoURL) ? currentUser.photoURL : "";
  try {
    const { readProfilePhoto } = await import("./profile-photos.js?v=2");
    const blob = await readProfilePhoto(path);
    if (pendingPhotoUrl) URL.revokeObjectURL(pendingPhotoUrl);
    pendingPhotoUrl = URL.createObjectURL(blob);
    showPhotoSrc(pendingPhotoUrl, googleFallback);
  } catch {
    if (googleFallback) {
      showPhotoSrc(googleFallback);
      return;
    }
    if (!profile?.profilePhotoPath) {
      if (img) img.hidden = true;
      if (initial) initial.hidden = false;
      if (statusEl) statusEl.textContent = "Profile photo required — upload a clear photo for faster Admin approval.";
      if (btnLabel) btnLabel.textContent = "Upload Required Photo";
    }
  }
}

$("#pendingPhotoInput")?.addEventListener("change", async ev => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const btnLabel = $("#pendingPhotoBtnLabel");
  try {
    if (btnLabel) btnLabel.textContent = "Uploading...";
    if (isPreview) {
      if (pendingPhotoUrl) URL.revokeObjectURL(pendingPhotoUrl);
      pendingPhotoUrl = URL.createObjectURL(file);
      previewState.profile.profilePhotoPath = pendingPhotoUrl;
      await renderPendingPhoto(previewState.profile);
      say("Profile photo updated in preview.", "success");
      return;
    }
    const photoPath = await A.uploadProfilePhoto(currentUser, file);
    const p = await A.getProfile(currentUser.uid);
    await api("/account/profile", "POST", { fullName: p?.fullName || currentUser.displayName || "Member", photoPath }).catch(() => {});
    const { precompressProfilePhoto } = await import("./profile-photos.js?v=2");
    const previewBlob = await precompressProfilePhoto(file).catch(() => file);
    if (pendingPhotoUrl) URL.revokeObjectURL(pendingPhotoUrl);
    pendingPhotoUrl = URL.createObjectURL(previewBlob || file);
    if ($("#pendingAvatarImg")) { $("#pendingAvatarImg").src = pendingPhotoUrl; $("#pendingAvatarImg").hidden = false; }
    if ($("#pendingAvatarInitial")) $("#pendingAvatarInitial").hidden = true;
    if ($("#pendingPhotoStatus")) $("#pendingPhotoStatus").textContent = "Mandatory profile photo updated.";
    say("Profile photo uploaded successfully.", "success");
  } catch (err) {
    say(A.friendlyError(err), "error");
  } finally {
    if (btnLabel) btnLabel.textContent = "Change Photo";
    ev.target.value = "";
  }
});

if (isPreview) {
  if ($("#pendingPreviewBar")) $("#pendingPreviewBar").hidden = false;
  if ($("#topLogoutBtn")) $("#topLogoutBtn").textContent = "Exit Preview";
  if ($("#logoutBtn")) $("#logoutBtn").textContent = "Exit Preview";
  if ($("#pendingCommunityBtn")) $("#pendingCommunityBtn").href = "community.html?preview=1";
  if ($("#pendingCommunityCardBtn")) $("#pendingCommunityCardBtn").href = "community.html?preview=1";
  currentUser = {
    uid: "preview-pending",
    email: previewState.profile.email,
    emailVerified: true,
    reload: async () => {},
    getIdToken: async () => ""
  };
  load().catch(() => { $("#loading").textContent = "Could not load preview."; });
} else {
  onAuthStateChanged(auth, async user => {
    if (!user) { stopWatchers(); location.replace("login.html"); return; }
    currentUser = user;
    initLocationVpnGuard({ requireLocation: false }).catch(() => {});
    watchPendingProfile(user);
    try { await load(); }
    catch { $("#loading").textContent = "Could not load your account. Please refresh the page."; }
  });
}
