// Pending-approval page. Shows only the member's own account status and review requests.
// Every restriction is enforced by the Worker API; this page is just the friendly front end.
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

function renderRequests(requests) {
  const list = $("#requestList");
  list.replaceChildren();
  $("#requestHistory").hidden = !requests.length;
  for (const request of requests) {
    const item = document.createElement("li");
    const head = document.createElement("strong");
    head.textContent = `${STATUS_TEXT[request.status] || request.status} - sent ${dateText(request.createdAt)}`;
    item.append(head);
    if (request.message) {
      const mine = document.createElement("p");
      mine.textContent = `You wrote: ${request.message}`;
      item.append(mine);
    }
    for (const reply of request.replies) {
      const answer = document.createElement("p");
      answer.className = "pending-reply";
      answer.textContent = `Admin team (${dateText(reply.at)}): ${reply.message}`;
      item.append(answer);
    }
    list.append(item);
  }
}

async function load() {
  const profile = await A.getProfile(currentUser.uid);
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  if (profile.status === "BLOCKED" || profile.status === "REJECTED") {
    await A.logout();
    location.href = `login.html?${profile.status === "BLOCKED" ? "blocked=1" : ""}`;
    return;
  }
  if (profile.status === "APPROVED") {
    location.href = currentUser.emailVerified ? "workspace.html" : "profile.html";
    return;
  }
  const data = await api("/account/status");
  $("#loading").hidden = true;
  $("#pendingBox").hidden = false;
  $("#factDate").textContent = dateText(data.account.submittedAt);
  $("#factEmail").textContent = data.account.email;
  $("#verifyNote").hidden = currentUser.emailVerified;
  renderRequests(data.review.requests);
  const button = $("#reviewBtn");
  button.disabled = !data.review.canRequest;
  button.title = data.review.canRequest ? "" : data.review.reason;
  if (!data.review.canRequest && data.review.reason) say(data.review.reason, "info");
  $("#reviewMessage").maxLength = data.review.maxMessageLength;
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

$("#logoutBtn").addEventListener("click", async () => { await A.logout(); location.href = "login.html"; });

onAuthStateChanged(auth, async user => {
  if (!user) { location.href = "login.html"; return; }
  currentUser = user;
  try { await load(); }
  catch { $("#loading").textContent = "Could not load your account. Please refresh the page."; }
});
