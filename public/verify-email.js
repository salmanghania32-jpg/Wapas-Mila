import { auth, configured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import * as A from "./auth.js";
import "./pwa.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const mode = params.get("mode") || "";
const oobCode = params.get("oobCode") || "";
const returnedVerified = params.get("verified") === "1";

let currentUser = null;
let currentProfile = null;
let pollTimer = null;
let cooldownTimer = null;
let redirecting = false;
let handledActionCode = false;

if (!configured) {
  const banner = $("#configBanner");
  if (banner) {
    banner.hidden = false;
    banner.textContent = "Firebase configuration is missing.";
  }
}

function showPanel(id) {
  ["#verifyLoading", "#verifyWaiting", "#verifySuccess", "#verifyError"].forEach(sel => {
    const el = $(sel);
    if (el) el.hidden = sel !== id;
  });
}

function showMsg(text, type = "info") {
  const box = $("#verifyMsg");
  if (!box) return;
  box.hidden = !text;
  box.className = `alert alert-${type}`;
  box.textContent = text || "";
}

function stopTimers() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
}

function resolveDestination(profile) {
  if (profile?.status === "APPROVED") {
    let wantWelcome = false;
    try {
      wantWelcome = localStorage.getItem("wm_first_welcome_pending") === "1";
      if (wantWelcome) sessionStorage.setItem("wm_just_joined", "1");
    } catch { /* ignore storage errors */ }
    return wantWelcome ? "workspace.html?welcome=1" : "workspace.html";
  }
  return "pending.html";
}

async function finishVerifiedRedirect(user) {
  if (redirecting) return;
  redirecting = true;
  stopTimers();

  let profile = currentProfile;
  if (user && !profile) {
    profile = await A.getProfile(user.uid, { force: true }).catch(() => null);
    currentProfile = profile;
  }

  try {
    await user?.getIdToken(true);
  } catch { /* proceed with verified navigation */ }

  const isPending = profile?.status === "PENDING" || profile?.status === "BLOCKED";
  const dest = user ? resolveDestination(profile) : "login.html?verified=1";

  showPanel("#verifySuccess");
  if ($("#verifySuccessTitle")) {
    $("#verifySuccessTitle").textContent = "Email Verified Successfully!";
  }
  if ($("#verifySuccessLead")) {
    $("#verifySuccessLead").textContent = !user
      ? "Your email is verified! Log in to open your Wapas Mila Workspace."
      : isPending
        ? "Opening your Account Status page automatically..."
        : "Opening your Wapas Mila Workspace automatically...";
  }
  if ($("#verifySuccessBtn")) {
    $("#verifySuccessBtn").href = dest;
    $("#verifySuccessBtn").textContent = !user
      ? "Log In & Open Workspace"
      : isPending
        ? "Continue to Account Status"
        : "Open User Workspace";
  }
  if ($("#verifySuccessActions")) $("#verifySuccessActions").hidden = false;

  setTimeout(() => {
    location.replace(dest);
  }, user ? 750 : 1200);
}

function startResendCooldown(seconds = 30) {
  const btn = $("#resendBtn");
  if (!btn) return;
  if (cooldownTimer) clearInterval(cooldownTimer);
  let left = Math.max(0, Math.floor(seconds));
  if (left <= 0) {
    btn.disabled = false;
    btn.textContent = "Resend Verification Link";
    return;
  }
  btn.disabled = true;
  btn.textContent = `Resend Link (${left}s)`;
  cooldownTimer = setInterval(() => {
    left--;
    if (left <= 0) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
      btn.disabled = false;
      btn.textContent = "Resend Verification Link";
    } else {
      btn.textContent = `Resend Link (${left}s)`;
    }
  }, 1000);
}

function paintWaitingView(user, profile) {
  const email = user?.email || profile?.email || "";
  const inbox = A.getEmailInboxInfo(email);
  const isApproved = profile?.status === "APPROVED";

  if ($("#verifyEmailText")) $("#verifyEmailText").textContent = email || "your email";
  if ($("#verifyStepBadge")) {
    $("#verifyStepBadge").textContent = isApproved
      ? "One-Click Verification"
      : "Step 1 of 2 · Verify Email";
  }
  if ($("#verifyHeading")) {
    $("#verifyHeading").textContent = inbox.provider === "gmail"
      ? "Open Gmail & Verify Your Account"
      : "Verify Your Email to Continue";
  }
  if ($("#verifyLead")) {
    $("#verifyLead").textContent = isApproved
      ? "We sent a verification link to your email. Click it once and your User Workspace will open automatically."
      : "We sent a verification link to your email. Click it once so we can move your account straight to Admin approval.";
  }
  if ($("#vStepOpenTitle")) {
    $("#vStepOpenTitle").textContent = isApproved ? "Auto-Open Workspace" : "Admin Review Queue";
  }
  if ($("#vStepOpenSub")) {
    $("#vStepOpenSub").textContent = isApproved ? "Instant redirect" : "Unlocks Workspace";
  }

  const inboxBtn = $("#openInboxBtn");
  const inboxLabel = $("#openInboxLabel");
  const spamBtn = $("#openSpamBtn");
  if (inboxBtn && inboxLabel) {
    if (inbox.inboxUrl) {
      inboxBtn.href = inbox.inboxUrl;
      inboxBtn.hidden = false;
      inboxLabel.textContent = inbox.label;
    } else {
      inboxBtn.hidden = true;
    }
  }
  if (spamBtn) {
    if (inbox.spamUrl) {
      spamBtn.href = inbox.spamUrl;
      spamBtn.textContent = inbox.spamLabel || "Check Spam Folder";
      spamBtn.hidden = false;
    } else {
      spamBtn.hidden = true;
    }
  }

  if ($("#logoutBtn")) $("#logoutBtn").hidden = !user;

  let justSent = "";
  let sentAt = 0;
  try {
    justSent = sessionStorage.getItem("wm_verify_email_just_sent") || "";
    sentAt = Number(sessionStorage.getItem("wm_verify_email_sent_at") || 0);
  } catch { /* ignore storage errors */ }

  if (justSent === "0") {
    showMsg("Click 'Resend Verification Link' below to send your verification email right now.", "warn");
    startResendCooldown(0);
  } else if (sentAt && Date.now() - sentAt < 30000) {
    const remaining = Math.ceil((30000 - (Date.now() - sentAt)) / 1000);
    showMsg("Verification email sent! Click the button above to open your inbox.", "success");
    startResendCooldown(remaining);
  } else {
    showMsg("");
    startResendCooldown(0);
  }

  showPanel("#verifyWaiting");
}

async function checkVerificationStatus({ manual = false } = {}) {
  if (!currentUser || redirecting) return;
  const checkBtn = $("#checkNowBtn");
  if (manual && checkBtn) {
    checkBtn.disabled = true;
    checkBtn.textContent = "Checking...";
  }
  try {
    await currentUser.reload();
    if (currentUser.emailVerified) {
      await finishVerifiedRedirect(currentUser);
      return;
    }
    if (manual) {
      showMsg("Not verified yet. Open your inbox, click the verification link, and return here.", "warn");
    }
  } catch {
    if (manual) {
      showMsg("Could not check status right now. Please try again in a moment.", "error");
    }
  } finally {
    if (manual && checkBtn && !redirecting) {
      checkBtn.disabled = false;
      checkBtn.textContent = "I Verified — Check Now";
    }
  }
}

function startLivePolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (document.hidden || redirecting || !currentUser) return;
    checkVerificationStatus({ manual: false });
  }, 3000);
}

async function handleActionCodeIfPresent(user) {
  if (mode !== "verifyEmail" || !oobCode || handledActionCode) return false;
  handledActionCode = true;
  showPanel("#verifyLoading");
  try {
    await A.applyEmailVerificationCode(oobCode);
    if (user) {
      await user.reload().catch(() => {});
    }
    await finishVerifiedRedirect(user || auth.currentUser);
    return true;
  } catch (err) {
    showPanel("#verifyError");
    if ($("#verifyErrorText")) {
      $("#verifyErrorText").textContent = err?.code === "auth/expired-action-code"
        ? "This verification link has expired. Click below to send a fresh link to your inbox."
        : "This verification link is invalid or was already used. If you already verified, log in below.";
    }
    return true;
  }
}

$("#checkNowBtn")?.addEventListener("click", () => {
  checkVerificationStatus({ manual: true });
});

$("#resendBtn")?.addEventListener("click", async () => {
  if (!currentUser) return;
  const btn = $("#resendBtn");
  btn.disabled = true;
  btn.textContent = "Sending...";
  try {
    await A.resendVerification(currentUser);
    showMsg("Fresh verification link sent! Open your inbox and click the newest email.", "success");
    startResendCooldown(30);
  } catch (err) {
    showMsg(A.friendlyError(err), "error");
    startResendCooldown(err?.code === "auth/too-many-requests" ? 60 : 5);
  }
});

$("#errorRetryBtn")?.addEventListener("click", async () => {
  if (!currentUser) {
    location.href = "login.html";
    return;
  }
  const btn = $("#errorRetryBtn");
  btn.disabled = true;
  btn.textContent = "Sending...";
  try {
    await A.resendVerification(currentUser);
    paintWaitingView(currentUser, currentProfile);
    startLivePolling();
    showMsg("Fresh verification link sent! Click 'Open Gmail Inbox' above.", "success");
  } catch (err) {
    showMsg(A.friendlyError(err), "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Request New Verification Link";
  }
});

$("#logoutBtn")?.addEventListener("click", async () => {
  stopTimers();
  await A.logout().catch(() => {});
  location.href = "login.html";
});

window.addEventListener("focus", () => {
  if (!redirecting && currentUser && !currentUser.emailVerified) {
    checkVerificationStatus({ manual: false });
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !redirecting && currentUser && !currentUser.emailVerified) {
    checkVerificationStatus({ manual: false });
  }
});

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if ($("#logoutBtn")) $("#logoutBtn").hidden = !user;

  if (mode === "verifyEmail" && oobCode) {
    await handleActionCodeIfPresent(user);
    return;
  }

  if (!user) {
    if (returnedVerified) {
      await finishVerifiedRedirect(null);
      return;
    }
    location.replace("login.html");
    return;
  }

  try {
    await user.reload().catch(() => {});
    currentProfile = await A.getProfile(user.uid).catch(() => null);
  } catch {
    currentProfile = null;
  }

  if (!currentProfile) {
    location.replace("signup.html?complete=1");
    return;
  }

  if (user.emailVerified) {
    await finishVerifiedRedirect(user);
    return;
  }

  paintWaitingView(user, currentProfile);
  startLivePolling();
});
