// Admin panel logic. The browser NEVER sees the access code check: it only sends the typed code
// to the secure server, which verifies it and (on success) sets a time-limited admin claim.
// All changes go through the server; Firestore rules only allow admin READS here.
import { auth, db, API_BASE, configured } from "./firebase-config.js";
import { createAdminExtras } from "./admin-extras.js?v=17";
import { createAdminOverview } from "./admin-overview.js?v=4";
import { createAdminPayoutQueue } from "./admin-payout-queue.js?v=1";
import {
  onAuthStateChanged, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect, getRedirectResult,
  GoogleAuthProvider, sendPasswordResetEmail, sendEmailVerification, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, getCountFromServer, query, where, orderBy, limit
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { PROVINCES, COUNTRY, CITY_DATA, cityId, isAllPakistanEnabled } from "./cities.js?v=2";
import { uploadProfilePhoto, readProfilePhoto, deleteProfilePhoto } from "./profile-photos.js?v=2";
import "./i18n.js";

const $ = s => document.querySelector(s);
const views = { boot: $("#viewBoot"), signin: $("#viewSignin"), code: $("#viewCode"), dash: $("#viewDash") };
const showView = n => {
  globalThis.__WM_ADMIN_READY = true;
  Object.entries(views).forEach(([k, v]) => { if (v) v.hidden = k !== n; });
};
let currentUser = null, lockTimer = null, cities = [], editingCityId = null;
let allPakistanSetting = true;
let serverAdminMode = "pair";
let overviewExportRows = [];
let currentUnlockUntil = 0;
const photoUrlCache = new Map();

function initialsFor(name, email) {
  const src = String(name || email || "WM").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : src.slice(0, 2)).toUpperCase();
}

async function resolveStoredPhotoUrl(cacheKey, loader) {
  if (photoUrlCache.has(cacheKey)) return photoUrlCache.get(cacheKey);
  const promise = Promise.resolve().then(loader)
    .then(blob => (blob ? URL.createObjectURL(blob) : null))
    .catch(() => null)
    .then(url => {
      if (!url) photoUrlCache.delete(cacheKey);
      return url;
    });
  photoUrlCache.set(cacheKey, promise);
  return promise;
}

function renderAvatarEl(el, { uid, path, name, email, photoURL } = {}) {
  if (!el) return;
  const initialText = initialsFor(name, email);
  el.replaceChildren(document.createTextNode(initialText));
  const mountImg = (src, allowFallback) => {
    const img = h("img", { src, alt: `${name || "User"} photo`, referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => {
      if (allowFallback && photoURL && img.src !== photoURL) {
        img.src = photoURL;
      } else {
        el.replaceChildren(document.createTextNode(initialText));
      }
    });
    el.replaceChildren(img);
  };
  const storagePath = path || (uid ? `profile-photos/${uid}/avatar.jpg` : "");
  if (storagePath) {
    resolveStoredPhotoUrl("avatar:" + storagePath, () => readProfilePhoto(storagePath)).then(url => {
      if (url) {
        mountImg(url, true);
      } else if (photoURL) {
        mountImg(photoURL, false);
      }
    });
  } else if (photoURL) {
    mountImg(photoURL, false);
  }
}

async function refreshAdminAvatars(overrideUrl = "") {
  if (!currentUser) return;
  let adminDoc = null;
  try { adminDoc = (await getDoc(doc(db, "users", currentUser.uid))).data() || null; } catch { /* ignore */ }
  const displayName = adminDoc?.fullName || currentUser.displayName || "Salman Ghani";
  const firstName = String(displayName).trim().split(/\s+/)[0] || "Admin";
  const path = adminDoc?.profilePhotoPath || adminDoc?.photoPath || `profile-photos/${currentUser.uid}/avatar.jpg`;
  if ($("#adminTopName")) $("#adminTopName").textContent = displayName;
  if ($("#adminSideName")) $("#adminSideName").textContent = displayName;
  if ($("#adminGreetingTitle")) $("#adminGreetingTitle").textContent = `Assalam-o-Alaikum, ${firstName} 👋`;
  if ($("#adminTopEmail")) $("#adminTopEmail").textContent = currentUser.email || ADMIN_OWNER_EMAIL;
  if (overrideUrl) {
    const imgCache = Promise.resolve(overrideUrl);
    photoUrlCache.set("avatar:" + path, imgCache);
    photoUrlCache.set(`avatar:profile-photos/${currentUser.uid}/avatar.jpg`, imgCache);
  }
  const info = { uid: currentUser.uid, path, name: displayName, email: currentUser.email, photoURL: overrideUrl || currentUser.photoURL };
  renderAvatarEl($("#adminTopAvatar"), info);
  renderAvatarEl($("#adminSideAvatar"), info);
  renderAvatarEl($("#adminAccountAvatar"), info);
}

function renderPagination(containerId, page, total, onChange) {
  const box = $("#" + containerId);
  if (!box) return;
  box.replaceChildren();
  if (!total) return;
  const pageSize = 25;
  const pageCount = Math.ceil(total / pageSize);
  const status = h("span", { class: "hint" }, `Page ${page + 1} of ${pageCount} · ${total} records`);
  const previous = h("button", {
    class: "btn btn-outline btn-sm", type: "button", onclick: () => onChange(page - 1)
  }, "Previous");
  previous.disabled = page <= 0;
  const next = h("button", {
    class: "btn btn-outline btn-sm", type: "button", onclick: () => onChange(page + 1)
  }, "Next");
  next.disabled = page >= pageCount - 1;
  box.append(previous, status, next);
}

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k === "onclick") e.onclick = v; else e.setAttribute(k, v);
  }
  kids.flat().forEach(c => e.append(c instanceof Node ? c : document.createTextNode(c ?? "")));
  return e;
}
function downloadCsv(filename, rows) {
  const csv = rows.map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = h("a", { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function notice(el, msg, type = "info") { if (!el) return; el.className = "alert alert-" + type; el.textContent = msg; el.hidden = false; }
function toast(msg, err = false) {
  const t = h("div", { class: "toast" + (err ? " err" : "") }, msg);
  document.body.append(t); setTimeout(() => t.remove(), 3500);
}
const fmtDate = ts => {
  if (!ts) return "-";
  if (typeof ts === "number") return new Date(ts).toLocaleString();
  return ts.toDate ? ts.toDate().toLocaleString() : "-";
};
const badge = s => h("span", { class: "badge badge-" + (s || "PENDING") }, s || "UNKNOWN");

function setAdminBtnBusy(btn, busyText) {
  if (!btn) return () => {};
  const prevText = btn.textContent;
  const prevDisabled = btn.disabled;
  btn.disabled = true;
  if (busyText) btn.textContent = busyText;
  return () => {
    btn.disabled = prevDisabled;
    btn.textContent = prevText;
  };
}

async function api(path, method = "GET", body, _retried = false) {
  if (!currentUser) throw new Error("Please sign in first.");
  const token = await currentUser.getIdToken(_retried);
  const r = await fetch(`${API_BASE}/api/admin${path}`, {
    method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 401 && !_retried) {
    return api(path, method, body, true);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

const extras = createAdminExtras({
  api, h, toast, apiBase: API_BASE,
  getToken: () => currentUser.getIdToken(),
  renderAvatarEl,
  onUserDecision: (u, action, btn) => userAction(u, action, btn),
  confirmAction: opts => adminConfirm(opts),
  askReason: opts => askReason(opts),
  onReturnedChange: () => scheduleBackgroundRefresh([() => loadStats(), () => loadPosts(), () => loadAdminHeroes(), () => loadLogs(), () => adminOverview.load()]),
  onMarketplaceChange: () => scheduleBackgroundRefresh([() => loadLogs(), () => adminOverview.load(), () => payoutQueue.load?.()])
});

const adminOverview = createAdminOverview({
  api,
  h,
  toast,
  apiBase: API_BASE,
  getToken: () => currentUser.getIdToken(),
  renderAvatarEl,
  openTab: name => openAdminTab(name),
  confirmAction: opts => adminConfirm(opts),
  askReason: opts => askReason(opts),
  getLostData: () => ({
    posts: typeof adminPosts !== "undefined" ? adminPosts : [],
    pendingMembersCount: typeof pendingUsers !== "undefined" ? pendingUsers.length : 0,
    returnedItems: []
  }),
  onAfterAction: () => scheduleBackgroundRefresh([() => loadPending(), () => loadPosts(), () => loadStats(), () => extras.loadShops?.(), () => extras.loadPartners?.(), () => extras.loadPayments?.(), () => payoutQueue.load?.()])
});

const payoutQueue = createAdminPayoutQueue({ api, h, toast });

function adminError(e) {
  const host = typeof location !== "undefined" ? location.hostname : "this domain";
  const map = {
    "auth/invalid-credential": "Wrong email or password. If your account uses Google Sign-In or doesn't have a password yet, click 'Verify with Google Workspace' above or click 'Reset credentials' to set a password.",
    "auth/wrong-password": "Wrong password. Try 'Reset credentials' or 'Verify with Google Workspace' above.",
    "auth/user-not-found": "No Firebase account found for this email yet. Create/sign in on Signup or use Google Sign-In first.",
    "auth/too-many-requests": "Too many attempts. Wait a few minutes before retrying.",
    "auth/popup-closed-by-user": "Google sign-in window was closed before completing.",
    "auth/cancelled-popup-request": "Google sign-in request was cancelled.",
    "auth/popup-blocked": "Browser blocked the pop-up. Allow pop-ups for this site or sign in with credentials below.",
    "auth/internal-error": "Google sign-in could not complete in this window. Allow pop-ups or use credentials below.",
    "auth/network-request-failed": "Network connection failed while contacting Firebase Auth. Please retry.",
    "auth/unauthorized-domain": `Domain "${host}" is not authorized in Firebase Auth. Authorize "${host}" in Firebase Console > Authentication > Settings > Authorized domains, or sign in with Email & Password.`,
    "auth/user-disabled": "This administrator account has been disabled."
  };
  return map[e?.code] || e?.message || "Authentication failed.";
}

// ---------- sign-in & strict admin identity check ----------
const ADMIN_OWNER_EMAIL = "salmanghania32@gmail.com";

getRedirectResult(auth).catch(() => null);

$("#adminPassToggle")?.addEventListener("click", () => {
  const input = $("#aPass");
  const btn = $("#adminPassToggle");
  if (!input || !btn) return;
  const reveal = input.type === "password";
  input.type = reveal ? "text" : "password";
  btn.textContent = reveal ? "Hide" : "Show";
  btn.setAttribute("aria-label", reveal ? "Hide password" : "Show password");
});

function bindRevealToggle(inputId, toggleId, showLabel, hideLabel) {
  $(toggleId)?.addEventListener("click", () => {
    const input = $(inputId);
    const btn = $(toggleId);
    if (!input || !btn) return;
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    btn.textContent = reveal ? "Hide" : "Show";
    btn.setAttribute("aria-label", reveal ? hideLabel : showLabel);
  });
}
bindRevealToggle("#adminIdCard", "#adminIdCardToggle", "Show ID card number", "Hide ID card number");
bindRevealToggle("#adminFavThing", "#adminFavThingToggle", "Show favourite thing", "Hide favourite thing");
bindRevealToggle("#adminAccessCode", "#adminCodeToggle", "Show access code", "Hide access code");

function formatCnic(raw) {
  const digits = String(raw || "").replace(/\D+/g, "").slice(0, 13);
  if (digits.length <= 5) return digits;
  if (digits.length <= 12) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
}

$("#adminIdCard")?.addEventListener("input", e => {
  const el = e.target;
  const raw = el.value;
  const pos = el.selectionStart ?? raw.length;
  const digitsBefore = raw.slice(0, pos).replace(/\D+/g, "").length;
  const formatted = formatCnic(raw);
  if (formatted !== raw) {
    el.value = formatted;
    let nextPos = 0;
    let seen = 0;
    while (nextPos < formatted.length && seen < digitsBefore) {
      if (/\d/.test(formatted[nextPos])) seen += 1;
      nextPos += 1;
    }
    el.setSelectionRange(nextPos, nextPos);
  }
});

$("#adminForgotLink")?.addEventListener("click", () => {
  const box = $("#adminForgotBox");
  if (!box) return;
  box.hidden = !box.hidden;
  if ($("#adminResetEmail")) $("#adminResetEmail").value = $("#aEmail")?.value.trim() || "";
});

$("#adminResetBtn")?.addEventListener("click", async () => {
  const email = $("#adminResetEmail")?.value.trim() || "";
  const btn = $("#adminResetBtn");
  if (!email) return notice($("#msgSignin"), "Enter your operator email address.", "error");
  btn.disabled = true;
  try { await sendPasswordResetEmail(auth, email); } catch { /* generic message */ }
  finally { btn.disabled = false; }
  notice($("#msgSignin"), "If this operator email is registered, a password reset link has been sent.", "success");
});

$("#adminLoginForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("#msgSignin").hidden = true;
  const btn = $("#aLoginBtn");
  const email = $("#aEmail").value.trim();
  const pass = $("#aPass").value;
  if (!email || !pass) return notice($("#msgSignin"), "Enter your operator email and password.", "error");
  btn.disabled = true; btn.textContent = "Opening Admin Dashboard...";
  try {
    const cred = await signInWithEmailAndPassword(auth, email, pass);
    if (cred?.user) {
      if (!cred.user.emailVerified) await cred.user.reload().catch(() => {});
      await runAdminAuthState(cred.user);
    }
  }
  catch (err) { notice($("#msgSignin"), adminError(err), "error"); }
  finally { btn.disabled = false; btn.innerHTML = 'Sign in to Admin Dashboard <span aria-hidden="true">→</span>'; }
});

$("#adminGoogleBtn")?.addEventListener("click", async () => {
  const btn = $("#adminGoogleBtn");
  $("#msgSignin").hidden = true;
  btn.disabled = true;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    const cred = await signInWithPopup(auth, provider);
    if (cred?.user) await runAdminAuthState(cred.user);
  } catch (err) {
    const inIframe = (() => { try { return window.self !== window.top; } catch { return true; } })();
    if (!inIframe && (err?.code === "auth/popup-blocked" || err?.code === "auth/operation-not-supported-in-this-environment")) {
      await signInWithRedirect(auth, provider).catch(e2 => notice($("#msgSignin"), adminError(e2), "error"));
      return;
    }
    notice($("#msgSignin"), adminError(err), "error");
  } finally {
    btn.disabled = false;
  }
});

$("#codeSignOut").addEventListener("click", () => signOut(auth));
$("#lockBtn").addEventListener("click", () => signOut(auth));
$("#notAdminSignOut")?.addEventListener("click", () => signOut(auth));
$("#adminAccLogoutBtn")?.addEventListener("click", () => signOut(auth));
$("#adminSettingsLockBtn")?.addEventListener("click", () => signOut(auth));

let serverHealthPromise = null;
function fetchServerAdminHealth(force = false) {
  if (!serverHealthPromise || force) {
    serverHealthPromise = fetch(`${API_BASE}/api/health`, { cache: "no-store" })
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return serverHealthPromise;
}
async function renderAdminServerHealth(force = false) {
  const runtimeEl = $("#adminServerRuntimeSummary");
  const emailEl = $("#adminServerEmailSummary");
  if (!runtimeEl && !emailEl) return;
  const health = await fetchServerAdminHealth(force);
  if (!health) {
    if (runtimeEl) runtimeEl.textContent = "Could not reach /api/health";
    if (emailEl) emailEl.textContent = "Unavailable";
    return;
  }
  if (runtimeEl) {
    runtimeEl.textContent = `${health.runtime || "node"} · Firebase Admin: ${health.adminConfigured ? "Ready" : "Missing FIREBASE_SERVICE_ACCOUNT_JSON"} · Owner: ${health.ownerEmailConfigured ? "Bound" : "Missing OWNER_EMAIL"}`;
  }
  if (emailEl) {
    emailEl.textContent = health.emailConfigured
      ? `Active (${health.emailProviderSource || "configured"}${health.emailFromConfigured ? ", sender set" : ", missing EMAIL_FROM"})`
      : "Not configured on live runtime (set EMAIL_API_KEY Secret on wapas-mila Worker)";
  }
}
$("#adminHealthRefreshBtn")?.addEventListener("click", async () => {
  const btn = $("#adminHealthRefreshBtn");
  const restore = setAdminBtnBusy(btn, "Checking...");
  try {
    await renderAdminServerHealth(true);
    toast("Server health checked.");
  } finally {
    restore();
  }
});
fetchServerAdminHealth();

async function checkServerAdminStatus() {
  const note = $("#adminServerNote");
  const pairWrap = $("#adminPairWrap");
  const codeWrap = $("#adminSingleCodeWrap");
  if (note) note.hidden = true;
  try {
    const h = await fetchServerAdminHealth();
    if (!h) return;
    if (!h.adminPairConfigured && h.adminPasscodeConfigured) {
      serverAdminMode = "code";
      if (pairWrap) pairWrap.hidden = true;
      if (codeWrap) codeWrap.hidden = false;
    } else {
      serverAdminMode = "pair";
      if (pairWrap) pairWrap.hidden = false;
      if (codeWrap) codeWrap.hidden = true;
    }
    if (h.adminUnlockReady === false && note) {
      const missing = [];
      if (h.adminConfigured === false) missing.push("FIREBASE_SERVICE_ACCOUNT_JSON");
      if (!h.ownerEmailConfigured) missing.push("OWNER_EMAIL");
      const where = h.runtime === "cloudflare-workers"
        ? "Cloudflare Dashboard -> Workers & Pages -> wapas-mila -> Settings -> Variables and Secrets"
        : "your hosting environment variables / .env";
      note.textContent = missing.length
        ? `Server setup incomplete: add ${missing.join(", ")} in ${where} before unlocking.`
        : "Admin panel unlock is not configured on this server yet.";
      note.hidden = false;
    }
  } catch { /* ignore transient health check errors */ }
}

$("#adminResendVerifyBtn")?.addEventListener("click", async () => {
  const user = auth.currentUser;
  if (!user) return;
  const btn = $("#adminResendVerifyBtn");
  btn.disabled = true;
  try {
    await sendEmailVerification(user);
    notice($("#msgSignin"), `Verification email sent to ${user.email}. Check Inbox & Spam, click the link, then click "I've verified — Check again".`, "success");
  } catch (err) {
    notice($("#msgSignin"), adminError(err), "error");
  } finally {
    btn.disabled = false;
  }
});

$("#adminRefreshVerifyBtn")?.addEventListener("click", async () => {
  const user = auth.currentUser;
  if (!user) return;
  const btn = $("#adminRefreshVerifyBtn");
  btn.disabled = true;
  try {
    await user.reload();
    await user.getIdToken(true);
    await runAdminAuthState(auth.currentUser);
  } catch (err) {
    notice($("#msgSignin"), adminError(err), "error");
  } finally {
    btn.disabled = false;
  }
});

let adminAuthSeq = 0;
let activeAdminAuthRun = null;

function runAdminAuthState(user) {
  const uid = user?.uid || "";
  if (activeAdminAuthRun && uid && activeAdminAuthRun.uid === uid) {
    return activeAdminAuthRun.promise;
  }
  const seq = ++adminAuthSeq;
  const promise = handleAdminAuthState(user, seq).finally(() => {
    if (activeAdminAuthRun?.seq === seq) activeAdminAuthRun = null;
  });
  activeAdminAuthRun = { seq, uid, promise };
  return promise;
}

async function handleAdminAuthState(user, seq = ++adminAuthSeq) {
  try {
    currentUser = user;
    clearTimeout(lockTimer);
    if ($("#adminVerifyActions")) $("#adminVerifyActions").hidden = true;
    $("#notAdminActions").hidden = true;
    $("#msgSignin").hidden = true;
    $("#msgCode").hidden = true;
    if (!user) return showView("signin");
    if (!user.emailVerified) {
      await user.reload().catch(() => {});
      if (seq !== adminAuthSeq) return;
    }
    const res = await user.getIdTokenResult();
    if (seq !== adminAuthSeq) return;
    const isClaimedAdmin = res.claims.superAdmin === true || res.claims.admin === true;
    const emailLower = String(user.email || "").toLowerCase();
    const isOwnerEmail = user.emailVerified && emailLower === ADMIN_OWNER_EMAIL;
    if (emailLower === ADMIN_OWNER_EMAIL && !user.emailVerified && !isClaimedAdmin) {
      notice($("#msgSignin"), "Please verify your email address first (check Inbox & Spam), or send a verification link below, then click \"I've verified — Check again\".", "warn");
      if ($("#adminVerifyActions")) $("#adminVerifyActions").hidden = false;
      $("#notAdminActions").hidden = false;
      return showView("signin");
    }
    let profileRole = "";
    if (!isClaimedAdmin && !isOwnerEmail) {
      try { profileRole = String((await getDoc(doc(db, "users", user.uid))).data()?.role || "").toLowerCase(); } catch { /* ignore */ }
      if (seq !== adminAuthSeq) return;
    }
    const hasAdminRole = isClaimedAdmin || isOwnerEmail || ["super_admin", "superadmin", "admin", "owner"].includes(profileRole);
    if (!hasAdminRole) {
      notice($("#msgSignin"), `Access denied: ${user.email || "this account"} does not have operations clearance. Sign in with the authorized owner account or switch accounts below.`, "error");
      $("#notAdminActions").hidden = false;
      return showView("signin");
    }
    const unlocked = res.claims.superAdmin === true && Number(res.claims.unlockUntil) > Date.now();
    if (unlocked) return enterDashboard(Number(res.claims.unlockUntil));
    showView("boot");
    if ($("#adminBootStatus")) $("#adminBootStatus").textContent = "Opening Admin Dashboard...";
    const out = await api("/unlock", "POST", { direct: true });
    if (seq !== adminAuthSeq) return;
    await user.getIdToken(true);
    if (seq !== adminAuthSeq) return;
    return enterDashboard(out.unlockUntil);
  } catch (err) {
    if (seq !== adminAuthSeq) return;
    notice($("#msgSignin"), adminError(err), "error");
    if (currentUser && $("#notAdminActions")) $("#notAdminActions").hidden = false;
    showView("signin");
  }
}

onAuthStateChanged(auth, user => { runAdminAuthState(user); }, err => {
  notice($("#msgSignin"), adminError(err), "error");
  showView("signin");
});

// ---------- security verification ----------
$("#codeForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("#msgCode").hidden = true;
  const payload = serverAdminMode === "code"
    ? { code: $("#adminAccessCode")?.value || "" }
    : {
        idCard: $("#adminIdCard")?.value.trim() || "",
        favoriteThing: $("#adminFavThing")?.value.trim() || ""
      };
  if (serverAdminMode === "code" && !payload.code) {
    return notice($("#msgCode"), "Enter your private access code.", "error");
  }
  if (serverAdminMode === "pair" && (!payload.idCard || !payload.favoriteThing)) {
    return notice($("#msgCode"), "Enter both your ID card number and favourite thing.", "error");
  }
  const btn = $("#codeBtn"); btn.disabled = true; btn.textContent = "Verifying...";
  try {
    const out = await api("/unlock", "POST", payload);
    if ($("#adminIdCard")) $("#adminIdCard").value = "";
    if ($("#adminFavThing")) $("#adminFavThing").value = "";
    if ($("#adminAccessCode")) $("#adminAccessCode").value = "";
    await currentUser.getIdToken(true);
    enterDashboard(out.unlockUntil);
  } catch (err) { notice($("#msgCode"), err.message, "error"); }
  finally { btn.disabled = false; btn.textContent = "Unlock Operations Console"; }
});

// ---------- dashboard shell + sidebar ----------
const adminSidebar = $("#adminSidebar");
const adminScrim = $("#adminScrim");
function closeAdminMenu() {
  adminSidebar?.classList.remove("open");
  if (adminScrim) adminScrim.hidden = true;
}
$("#adminMenuBtn")?.addEventListener("click", () => {
  const open = adminSidebar?.classList.toggle("open");
  if (adminScrim) adminScrim.hidden = !open;
});
adminScrim?.addEventListener("click", closeAdminMenu);

const SETTINGS_SUB_TABS = new Map([
  ["contact-messages", "Contact Messages"],
  ["community-messages", "Community Feedback"],
  ["reviews", "Review Requests"],
  ["notifications", "Notifications"],
  ["emails", "Email Management"],
  ["moderation", "Messages & Moderation"],
  ["cities", "Cities & Universities"],
  ["rewards", "Rewards Management"],
  ["website", "Website Management"],
  ["logs", "Audit Logs"],
  ["admin-settings", "Admin Security & Health"],
  ["admin-account", "My Admin Account"]
]);

function syncSettingsTabBadge() {
  const target = $("#settingsTabBadge");
  if (!target) return;
  const sum = ["#contactTabBadge", "#communityTabBadge", "#emailTabBadge"].reduce((acc, sel) => {
    const el = $(sel);
    if (!el || el.hidden) return acc;
    const n = Number.parseInt(el.textContent || "0", 10);
    return acc + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);
  target.hidden = sum === 0;
  target.textContent = String(sum);
}

const settingsBadgeObserver = typeof MutationObserver !== "undefined"
  ? new MutationObserver(syncSettingsTabBadge)
  : null;
if (settingsBadgeObserver) {
  ["#contactTabBadge", "#communityTabBadge", "#emailTabBadge"].forEach(sel => {
    const el = $(sel);
    if (el) settingsBadgeObserver.observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
  });
}

function openAdminTab(tabName, sourceBtn = null, scrollTargetId = "") {
  const section = document.getElementById("tab-" + tabName);
  if (!section) return;
  const isSettingsSub = SETTINGS_SUB_TABS.has(tabName);
  const sidebarKey = isSettingsSub ? "settings-hub" : tabName;
  const btn = (sourceBtn && sourceBtn.matches?.(".sidebar .tab"))
    ? sourceBtn
    : document.querySelector(`.sidebar .tab[data-tab="${sidebarKey}"]`);
  document.querySelectorAll(".sidebar .tab").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  document.querySelectorAll(".admin-main > section").forEach(s => { s.hidden = s !== section; });
  const backBar = $("#adminSettingsBackBar");
  if (backBar) backBar.hidden = !isSettingsSub;
  if (isSettingsSub && $("#adminSettingsBreadcrumb")) {
    $("#adminSettingsBreadcrumb").textContent = `Settings / ${SETTINGS_SUB_TABS.get(tabName)}`;
  }
  const titleText = isSettingsSub
    ? SETTINGS_SUB_TABS.get(tabName)
    : (btn?.querySelector(".admin-tab-label")?.textContent || btn?.textContent || "Overview");
  if ($("#adminMobileTitle")) $("#adminMobileTitle").textContent = titleText.replace(/^\d+\.\s*/, "");
  const chooser = document.getElementById("adminModeChooser");
  if (chooser) chooser.hidden = true;
  if (tabName === "shops" || tabName === "partners" || tabName === "payments" || tabName === "payout-queue") {
    if (typeof activeAdminMode !== "undefined" && activeAdminMode !== "shops") setAdminMode("shops", false);
  } else if (["overview", "users", "approvals", "lost", "found", "returned", "reports"].includes(tabName)) {
    if (typeof activeAdminMode !== "undefined" && activeAdminMode !== "lf") setAdminMode("lf", false);
  }
  closeAdminMenu();
  if (scrollTargetId) {
    setTimeout(() => {
      document.getElementById(scrollTargetId)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  } else {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

$("#adminBackToSettingsBtn")?.addEventListener("click", () => openAdminTab("settings-hub"));

document.querySelectorAll(".sidebar .tab[data-tab]").forEach(btn => btn.addEventListener("click", () => {
  openAdminTab(btn.dataset.tab, btn, btn.dataset.scrollTarget || "");
}));
document.querySelectorAll("[data-jump-tab]").forEach(btn => btn.addEventListener("click", () => {
  openAdminTab(btn.dataset.jumpTab, btn, btn.dataset.scrollTarget || "");
}));

let activeAdminMode = "lf";

function showAdminModeChooser() {
  const chooser = document.getElementById("adminModeChooser");
  document.querySelectorAll(".admin-main > section").forEach(s => { s.hidden = s !== chooser; });
  if (chooser) chooser.hidden = false;
  const backBar = $("#adminSettingsBackBar");
  if (backBar) backBar.hidden = true;
  if ($("#adminMobileTitle")) $("#adminMobileTitle").textContent = "Choose Dashboard";
  document.querySelectorAll(".sidebar .tab").forEach(b => b.classList.remove("active"));
  closeAdminMenu();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function setAdminMode(mode, openDefaultTab = true) {
  activeAdminMode = mode === "shops" ? "shops" : "lf";
  document.body.dataset.adminMode = activeAdminMode;
  document.querySelectorAll("[data-set-admin-mode]").forEach(btn => {
    btn.classList.toggle("is-active", btn.getAttribute("data-set-admin-mode") === activeAdminMode);
  });
  document.querySelectorAll("#adminSidebar [data-admin-mode]").forEach(el => {
    el.hidden = el.getAttribute("data-admin-mode") !== activeAdminMode;
  });
  if (openDefaultTab) {
    openAdminTab(activeAdminMode === "shops" ? "shops" : "overview");
  }
}

document.querySelectorAll("[data-set-admin-mode]").forEach(btn => {
  btn.addEventListener("click", () => setAdminMode(btn.getAttribute("data-set-admin-mode"), true));
});
$("#adminSwitchHubBtn")?.addEventListener("click", showAdminModeChooser);

function enterDashboard(unlockUntil) {
  currentUnlockUntil = unlockUntil;
  showView("dash");
  $("#dashWho").textContent = currentUser.email;
  $("#adminAccEmail").textContent = currentUser.email || "-";
  $("#adminAccUid").textContent = currentUser.uid || "-";
  $("#adminAccExpiry").textContent = unlockUntil ? new Date(unlockUntil).toLocaleString() : "-";
  if ($("#adminTodayLabel")) {
    $("#adminTodayLabel").textContent = new Date().toLocaleDateString("en-PK", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  refreshAdminAvatars();
  clearTimeout(lockTimer);
  lockTimer = setTimeout(() => { toast("Admin session expired. Please unlock again.", true); signOut(auth); }, Math.max(1000, unlockUntil - Date.now()));
  setAdminMode("lf", false);
  openAdminTab("overview");
  refreshAll();
}

let bgRefreshTimer = null;
function scheduleBackgroundRefresh(tasks) {
  clearTimeout(bgRefreshTimer);
  bgRefreshTimer = setTimeout(() => {
    Promise.allSettled(tasks.map(fn => Promise.resolve().then(fn))).catch(() => {});
  }, 50);
}

async function refreshAll() {
  const safe = p => Promise.resolve(p).catch(e => toast(e.message, true));
  const contactReq = api("/contact-messages").catch(() => ({ messages: [] }));
  const reviewReq = api("/review-requests").catch(() => ({ requests: [] }));
  const communityReq = api("/community-messages").catch(() => ({ messages: [] }));
  await Promise.all([
    safe(loadStats({ contactReq, reviewReq, communityReq })),
    safe(renderAdminServerHealth()),
    safe(loadPending()),
    extras.loadContactMessages ? safe(contactReq.then(d => extras.loadContactMessages(d))) : Promise.resolve(),
    extras.loadCommunityMessages ? safe(communityReq.then(d => extras.loadCommunityMessages(d))) : Promise.resolve(),
    extras.loadReviews ? safe(reviewReq.then(d => extras.loadReviews(d))) : Promise.resolve(),
    safe(loadUsers()),
    safe(loadPosts()),
    safe(loadExpired()),
    safe(loadSafety()),
    safe(loadAdminHeroes()),
    safe(loadCities()),
    safe(loadSettings()),
    safe(loadLogs()),
    extras.loadReturned ? safe(extras.loadReturned()) : Promise.resolve(),
    extras.loadEmails ? safe(extras.loadEmails()) : Promise.resolve(),
    extras.loadWarnings ? safe(extras.loadWarnings()) : Promise.resolve(),
    extras.loadPayments ? safe(extras.loadPayments()) : Promise.resolve(),
    extras.loadShops ? safe(extras.loadShops()) : Promise.resolve(),
    extras.loadPartners ? safe(extras.loadPartners()) : Promise.resolve(),
    safe(payoutQueue.load()),
    safe(adminOverview.load())
  ]);
}

// ---------- overview stats & visual charts ----------
function renderBarChart(container, rows, emptyText) {
  if (!container) return;
  container.replaceChildren();
  if (!rows.length) { container.append(h("p", { class: "empty" }, emptyText)); return; }
  const max = Math.max(1, ...rows.map(r => r[1]));
  rows.forEach(([label, count, color]) => {
    const fill = h("span", { style: `width:${Math.round((count / max) * 100)}%;${color ? `background:${color}` : ""}` });
    container.append(h("div", { class: "city-analytics-row" },
      h("span", {}, label),
      h("span", { class: "city-analytics-track" }, fill),
      h("strong", {}, String(count))));
  });
}

async function safeCount(q) {
  try { return (await getCountFromServer(q)).data().count; } catch { return 0; }
}
async function safeCountOrNull(q) {
  try { return (await getCountFromServer(q)).data().count; } catch { return null; }
}
const tsMillis = v => !v ? 0 : typeof v === "number" ? v : v.toMillis ? v.toMillis() : v.toDate ? v.toDate().getTime() : 0;
function isIndexError(err) {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return code === "failed-precondition" || msg.includes("requires an index");
}
async function safeWhereOrderedDocs(colRef, field, value, orderField, limitCount) {
  try {
    const snap = await getDocs(query(colRef, where(field, "==", value), orderBy(orderField, "desc"), limit(limitCount)));
    return snap.docs;
  } catch (err) {
    if (!isIndexError(err)) throw err;
    const fallback = await getDocs(query(colRef, where(field, "==", value), limit(limitCount)));
    return [...fallback.docs].sort((a, b) => tsMillis(b.data()?.[orderField]) - tsMillis(a.data()?.[orderField]));
  }
}

function renderDailyStrategy({ todayUsers, todayPosts, todayReturns, todayMessages, pendingUsers, pendingPosts, openReports, openMessages, openReviews, openCommunity = 0, recentReturns, sevenDayDocs }) {
  const pulse = $("#dailyPulseStats");
  if (pulse) {
    pulse.replaceChildren(
      h("div", { class: "daily-pulse-card" }, h("b", {}, String(todayUsers)), h("span", {}, "Today's Signups"), h("small", {}, "Registered since midnight")),
      h("div", { class: "daily-pulse-card" }, h("b", {}, String(todayPosts)), h("span", {}, "Today's Reports"), h("small", {}, "New Lost & Found posts")),
      h("div", { class: "daily-pulse-card" }, h("b", {}, String(todayReturns)), h("span", {}, "Today's Returns"), h("small", {}, "Verified owner handovers")),
      h("div", { class: "daily-pulse-card" }, h("b", {}, String(todayMessages)), h("span", {}, "Today's Inquiries"), h("small", {}, "Contact, community & reviews"))
    );
  }

  const totalActionItems = pendingUsers + pendingPosts + openReports + openMessages + openReviews + openCommunity;
  if ($("#dailyHealthBadge")) {
    $("#dailyHealthBadge").textContent = totalActionItems > 0 ? `${totalActionItems} Action Item(s) Today` : "All Queues Clear Today";
    $("#dailyHealthBadge").className = "badge " + (totalActionItems > 0 ? "badge-PENDING" : "badge-APPROVED");
  }

  const list = $("#dailyStrategyList");
  if (list) {
    const plan = [
      {
        title: `Morning Member Verification (${pendingUsers} pending)`,
        desc: pendingUsers ? "Review pending registration details and approve verified accounts promptly." : "All member registrations are reviewed.",
        tab: "approvals", btn: "Open Approvals", high: pendingUsers > 0
      },
      {
        title: `Item Photos & Post Moderation (${pendingPosts} pending)`,
        desc: pendingPosts ? "Inspect item photos and descriptions before publishing to the live board." : "No pending item posts waiting right now.",
        tab: "lost", btn: "Inspect Items", high: pendingPosts > 0
      },
      {
        title: `Safety Reports & Moderation (${openReports} open)`,
        desc: openReports ? "Investigate flagged posts/chats and apply warnings where needed." : "No open safety reports.",
        tab: "reports", btn: "Check Reports", high: openReports > 0
      },
      {
        title: `Direct Support & Contact Inbox (${openMessages + openReviews} waiting)`,
        desc: (openMessages + openReviews) ? "Reply to member review requests and Contact Us messages for Salman Ghani." : "All member messages and reviews are answered.",
        tab: "contact-messages", btn: "Open Inbox", high: (openMessages + openReviews) > 0
      },
      {
        title: `Member Community Feedback (${openCommunity} awaiting reply)`,
        desc: openCommunity ? "Read member website suggestions and publish official Admin replies." : "All visible community feedback has been replied to.",
        tab: "community-messages", btn: "Open Community", high: openCommunity > 0
      },
      {
        title: `Monthly Returns & Community Heroes (${recentReturns} returns in 30d)`,
        desc: "Verify completed handovers and celebrate members reaching 10+ monthly stars.",
        tab: "returned", btn: "View Returns", high: false
      }
    ];
    list.replaceChildren(...plan.map(item => h("div", { class: "strategy-item" + (item.high ? " priority-high" : "") },
      h("div", {}, h("strong", {}, item.title), h("small", {}, item.desc)),
      h("button", { class: "btn btn-sm " + (item.high ? "" : "btn-outline"), type: "button", onclick: () => openAdminTab(item.tab) }, item.btn)
    )));
  }

  const dayBuckets = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const label = i === 0 ? "Today" : i === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
    dayBuckets.push({ key, label, count: 0 });
  }
  const bucketMap = new Map(dayBuckets.map(b => [b.key, b]));
  sevenDayDocs.forEach(ms => {
    if (!ms) return;
    const key = new Date(ms).toISOString().slice(0, 10);
    const bucket = bucketMap.get(key);
    if (bucket) bucket.count += 1;
  });
  renderBarChart($("#dailyTrendChart"), dayBuckets.map(b => [b.label, b.count, "#2E7D32"]), "No recent 7-day activity yet.");
}

async function count(q) { return (await getCountFromServer(q)).data().count; }
async function loadStats(prefetched = {}) {
  const users = collection(db, "users");
  const posts = collection(db, "lost_found_posts");
  const returns = collection(db, "returns");
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const [
    total, approved, pending, rejected, blocked, activeCities, activePosts, lostActiveRaw, foundActiveRaw,
    verifiedReturns, openReports, cityPostDocs, recentReturns,
    pendingPostsCount, todayUsers, todayPosts, todayReturns, recentPostsSnap, contactRes, reviewRes, communityRes
  ] = await Promise.all([
    safeCount(users),
    safeCount(query(users, where("status", "==", "APPROVED"))),
    safeCount(query(users, where("status", "==", "PENDING"))),
    safeCount(query(users, where("status", "==", "REJECTED"))),
    safeCount(query(users, where("status", "==", "BLOCKED"))),
    safeCount(query(collection(db, "cities"), where("enabled", "==", true))),
    safeCount(query(posts, where("status", "==", "APPROVED"))),
    safeCountOrNull(query(posts, where("status", "==", "APPROVED"), where("postType", "==", "LOST"))),
    safeCountOrNull(query(posts, where("status", "==", "APPROVED"), where("postType", "==", "FOUND"))),
    safeCount(query(returns, where("status", "==", "VERIFIED"))),
    safeCount(query(collection(db, "reports"), where("status", "==", "OPEN"))),
    safeWhereOrderedDocs(posts, "status", "APPROVED", "createdAt", 500).catch(() => []),
    safeCount(query(returns, where("status", "==", "VERIFIED"), where("verifiedAt", ">=", new Date(thirtyDaysAgo)))),
    safeCount(query(posts, where("status", "==", "PENDING"))),
    safeCount(query(users, where("createdAt", ">=", startOfToday))),
    safeCount(query(posts, where("createdAt", ">=", startOfToday))),
    safeCount(query(returns, where("status", "==", "VERIFIED"), where("verifiedAt", ">=", startOfToday))),
    getDocs(query(posts, where("createdAt", ">=", sevenDaysAgo), orderBy("createdAt", "desc"), limit(250))).catch(() => ({ docs: [] })),
    prefetched.contactReq || api("/contact-messages").catch(() => ({ messages: [] })),
    prefetched.reviewReq || api("/review-requests").catch(() => ({ requests: [] })),
    prefetched.communityReq || api("/community-messages").catch(() => ({ messages: [] }))
  ]);

  const lostActive = lostActiveRaw ?? cityPostDocs.filter(d => d.data().postType === "LOST").length;
  const foundActive = foundActiveRaw ?? cityPostDocs.filter(d => d.data().postType === "FOUND").length;

  const contactMessages = contactRes?.messages || [];
  const reviewRequests = reviewRes?.requests || [];
  const communityMessages = communityRes?.messages || [];
  const todayStartMs = startOfToday.getTime();
  const todayMessages = contactMessages.filter(m => Number(m.createdAt) >= todayStartMs).length
    + reviewRequests.filter(r => Number(r.createdAt) >= todayStartMs).length
    + communityMessages.filter(c => Number(c.createdAt) >= todayStartMs).length;
  const openMessages = contactMessages.filter(m => m.status !== "RESOLVED").length;
  const openReviews = reviewRequests.filter(r => r.status !== "RESOLVED").length;
  const openCommunity = communityMessages.filter(c => (c.status || "VISIBLE") === "VISIBLE" && !c.adminReply).length;

  renderDailyStrategy({
    todayUsers,
    todayPosts,
    todayReturns,
    todayMessages,
    pendingUsers: pending,
    pendingPosts: pendingPostsCount,
    openReports,
    openMessages,
    openReviews,
    openCommunity,
    recentReturns,
    sevenDayDocs: recentPostsSnap.docs.map(d => tsMillis(d.data().createdAt))
  });

  const box = $("#stats"); box.innerHTML = "";
  const stats = [
    ["Total Users", total], ["Approved Users", approved], ["Pending Users", pending],
    ["Active Posts", activePosts], ["Verified Returns", verifiedReturns],
    ["Open Reports", openReports], ["Returns (30d)", recentReturns],
    ["Rejected Users", rejected], ["Blocked Users", blocked], ["Active Cities", activeCities]
  ];
  overviewExportRows = stats;
  stats.forEach(([l, n]) => box.append(h("div", { class: "stat" }, h("b", {}, String(n)), h("span", {}, l))));

  const byCity = new Map();
  cityPostDocs.forEach(document => {
    const city = document.data().cityName || "Unspecified";
    byCity.set(city, (byCity.get(city) || 0) + 1);
  });
  renderBarChart($("#cityAnalytics"), [...byCity.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), "No active approved posts yet.");
  renderBarChart($("#postTypeChart"), [
    ["Lost Items (Active)", lostActive, "#c62828"],
    ["Found Items (Active)", foundActive, "#2E7D32"],
    ["Verified Returns", verifiedReturns, "#1B5E20"]
  ], "No posts yet.");
  renderBarChart($("#userStatusChart"), [
    ["Approved", approved, "#2E7D32"],
    ["Pending", pending, "#ef6c00"],
    ["Rejected", rejected, "#c62828"],
    ["Suspended", blocked, "#333333"]
  ], "No users yet.");
}

$("#overviewReload").addEventListener("click", () => refreshAll());
$("#exportOverview").addEventListener("click", () => {
  if (!overviewExportRows.length) return toast("Refresh the overview before exporting.", true);
  downloadCsv("wapas-mila-overview.csv", [["Metric", "Count"], ...overviewExportRows]);
});

// ---------- reason & confirm dialog helpers ----------
function adminConfirm({ title = "Confirm Action", text, okText = "Confirm", danger = false }) {
  return new Promise(resolve => {
    const dialog = $("#adminConfirmDialog");
    $("#adminConfirmTitle").textContent = title;
    $("#adminConfirmText").textContent = text;
    const okBtn = $("#adminConfirmOk");
    const cancelBtn = $("#adminConfirmCancel");
    okBtn.textContent = okText;
    okBtn.className = "btn btn-sm " + (danger ? "btn-danger" : "");
    const cleanup = () => {
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      dialog.removeEventListener("cancel", onCancel);
    };
    const onOk = () => { cleanup(); dialog.close(); resolve(true); };
    const onCancel = () => { cleanup(); dialog.close(); resolve(false); };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    dialog.addEventListener("cancel", onCancel);
    dialog.showModal();
  });
}

function askReason({ title, hint, required = false, defaultValue = "", submitText = "Confirm", danger = false }) {
  return new Promise(resolve => {
    const dialog = $("#reasonDialog");
    $("#reasonDialogTitle").textContent = title;
    $("#reasonDialogHint").textContent = hint;
    const input = $("#reasonDialogInput");
    input.value = defaultValue;
    input.required = required;
    const sub = $("#reasonDialogSubmit");
    sub.textContent = submitText;
    sub.className = "btn btn-sm " + (danger ? "btn-danger" : "");
    const cleanup = () => {
      $("#reasonDialogCancel").removeEventListener("click", onCancel);
      $("#reasonDialogForm").removeEventListener("submit", onSubmit);
      dialog.removeEventListener("cancel", onCancel);
    };
    const onCancel = () => { cleanup(); dialog.close(); resolve(null); };
    const onSubmit = ev => {
      ev.preventDefault();
      const val = input.value.trim();
      if (required && val.length < 1) { toast("Please enter a value.", true); return; }
      cleanup();
      dialog.close();
      resolve(val);
    };
    $("#reasonDialogCancel").addEventListener("click", onCancel);
    $("#reasonDialogForm").addEventListener("submit", onSubmit);
    dialog.addEventListener("cancel", onCancel);
    dialog.showModal();
    input.focus();
  });
}

// ---------- users + member profile drawer ----------
async function openMemberProfile(uid) {
  try {
    const res = await api(`/members/${encodeURIComponent(uid)}`);
    const m = res.member;
    $("#mdTitle").textContent = `${m.fullName || "Member"} (${m.status})`;
    const body = $("#mdBody");
    body.replaceChildren();
    const profileAvatar = h("div", { class: "admin-avatar admin-avatar-lg", style: "margin-bottom:12px" });
    renderAvatarEl(profileAvatar, { uid: m.uid || uid, path: m.profilePhotoPath || m.photoPath, name: m.fullName, email: m.email });
    body.append(profileAvatar);
    const dl = h("dl", { class: "details" });
    [
      ["Full name", m.fullName || "-"],
      ["Email", m.email || "-"],
      ["Mobile", m.mobile ? "+" + m.mobile : "-"],
      ["Location", [m.cityName, m.province, m.country].filter(Boolean).join(", ") || "-"],
      ["Live detected location", m.detectedLocation ? ([m.detectedLocation.area, m.detectedLocation.city, m.detectedLocation.province, m.detectedLocation.country].filter(Boolean).join(", ") || "Detected") : "Not detected yet"],
      ...(m.vpnDetected ? [["VPN flag", "Yes (VPN/Proxy detected on last check)"]] : []),
      ["Sign-in method", m.provider || "-"],
      ["Status", m.status],
      ["Verified returns", String(m.verifiedReturns || 0)],
      ["Monthly stars", String(m.monthlyStars || 0)],
      ["Warnings", `${m.warningCount || 0} / 3`],
      ["Reputation", String(m.reputationScore ?? 100)],
      ["Registered", fmtDate(m.createdAt)],
      ...(m.blockReason ? [["Block reason", m.blockReason]] : []),
      ...(m.rejectionReason ? [["Rejection reason", m.rejectionReason]] : []),
      ...(m.infoRequested ? [["Info requested", m.infoRequestedReason || "Yes"]] : [])
    ].forEach(([k, v]) => dl.append(h("dt", {}, k), h("dd", {}, v)));
    body.append(dl);

    body.append(h("h4", { style: "margin:14px 0 6px" }, `Posts (${res.posts.length})`));
    if (!res.posts.length) body.append(h("p", { class: "hint" }, "No posts submitted."));
    else body.append(h("ul", { style: "margin:0;padding-left:18px" }, res.posts.slice(0, 10).map(p =>
      h("li", {}, `${p.postType}: ${p.title} (${p.status})`))));

    body.append(h("h4", { style: "margin:14px 0 6px" }, `Warnings (${res.warnings.length})`));
    if (!res.warnings.length) body.append(h("p", { class: "hint" }, "No moderation warnings."));
    else body.append(h("ul", { style: "margin:0;padding-left:18px" }, res.warnings.map(w =>
      h("li", {}, `${w.type}: ${w.text}`))));

    $("#memberDetailDialog").showModal();
  } catch (e) { toast(e.message, true); }
}
$("#mdClose")?.addEventListener("click", () => $("#memberDetailDialog").close());

let pendingUsers = [];
function renderPendingTables() {
  const badgeEl = $("#approvalsTabBadge");
  if (badgeEl) {
    badgeEl.hidden = pendingUsers.length === 0;
    badgeEl.textContent = String(pendingUsers.length);
  }
  const renderInto = body => {
    if (!body) return;
    body.innerHTML = "";
    if (!pendingUsers.length) return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No pending users.")));
    pendingUsers.forEach(u => userRow(u, body, false));
  };
  renderInto($("#pendingBody"));
  renderInto($("#approvalsBody"));
}

async function userAction(u, action, btn = null) {
  let body = null;
  if (action === "reject") {
    const reason = await askReason({
      title: `Reject ${u.fullName || u.email}`,
      hint: "Enter a clear reason for rejecting this application (shown to the applicant).",
      required: false, submitText: "Reject Account", danger: true
    });
    if (reason === null) return;
    if (reason) body = { reason };
  } else if (action === "request-info") {
    const reason = await askReason({
      title: `Request Additional Info from ${u.fullName || u.email}`,
      hint: "Explain what details or clarification the user should submit.",
      required: true, submitText: "Send Info Request"
    });
    if (reason === null) return;
    body = { reason };
  } else if (action === "block") {
    const reason = await askReason({
      title: `Suspend ${u.fullName || u.email}`,
      hint: "Optional suspension reason stored in the account record.",
      required: false, submitText: "Suspend Account", danger: true
    });
    if (reason === null) return;
    if (reason) body = { reason };
  } else {
    const label = { approve: "Approve", unblock: "Unblock" }[action] || action;
    if (!(await adminConfirm({ title: `${label} Member`, text: `${label} ${u.fullName} (${u.email})?`, okText: label }))) return;
  }

  const busyMap = { approve: "Approving...", reject: "Rejecting...", block: "Suspending...", unblock: "Unblocking...", "request-info": "Sending..." };
  const restoreBtn = setAdminBtnBusy(btn, busyMap[action] || "Working...");
  try {
    const out = await api(`/users/${u.uid}/${action}`, "POST", body || undefined);
    const nextStatus = out.status || { approve: "APPROVED", reject: "REJECTED", block: "BLOCKED", unblock: "APPROVED", "request-info": "PENDING" }[action] || u.status;
    u.status = nextStatus;
    if (action === "request-info") u.infoRequested = true;
    if (action === "approve" || action === "unblock") {
      u.infoRequested = false;
      u.blockReason = "";
      u.warningCount = 0;
    }
    if (action === "block" && body?.reason) u.blockReason = body.reason;

    const targetInAll = allUsers.find(item => item.uid === u.uid);
    if (targetInAll) Object.assign(targetInAll, { status: u.status, infoRequested: u.infoRequested, blockReason: u.blockReason, warningCount: u.warningCount });
    pendingUsers = nextStatus === "PENDING"
      ? pendingUsers.map(item => (item.uid === u.uid ? { ...item, ...u } : item))
      : pendingUsers.filter(item => item.uid !== u.uid);
    renderPendingTables();
    renderUsers();

    const mail = action === "approve" && out.email ? ` (approval e-mail: ${out.email.status})` : "";
    const msgMap = {
      approve: `Approved: ${u.fullName}${mail}`,
      reject: `Rejected: ${u.fullName}`,
      block: `Suspended: ${u.fullName}`,
      unblock: `Unblocked: ${u.fullName}`,
      "request-info": `Additional info requested from ${u.fullName}`
    };
    toast(msgMap[action] || "Updated.");
    scheduleBackgroundRefresh([
      () => loadStats(),
      () => loadLogs(),
      () => (extras.loadReviews ? extras.loadReviews() : null),
      () => (action === "approve" && extras.loadEmails ? extras.loadEmails() : null)
    ]);
  } catch (e) {
    toast(e.message, true);
  } finally {
    restoreBtn();
  }
}

function actionButtons(u) {
  if (u.role === "super_admin") return h("span", { class: "hint" }, "Super Admin");
  const b = (action, text, cls) => {
    const btn = h("button", { class: "btn btn-sm " + cls, type: "button" }, text);
    btn.onclick = () => userAction(u, action, btn);
    return btn;
  };
  const out = [];
  if (u.status === "PENDING") {
    out.push(b("approve", "Approve", ""), b("request-info", "Req. Info", "btn-outline"), b("reject", "Reject", "btn-warn"), b("block", "Suspend", "btn-danger"));
  }
  if (u.status === "APPROVED") out.push(b("block", "Suspend", "btn-danger"));
  if (u.status === "REJECTED") out.push(b("approve", "Approve", ""), b("block", "Suspend", "btn-danger"));
  if (u.status === "BLOCKED") out.push(b("unblock", "Approve & Unblock", ""));
  return h("div", { class: "acts" }, out);
}

function userRow(u, tbody, withStatus) {
  const tr = h("tr", {});
  const viewBtn = h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => openMemberProfile(u.uid) }, "Profile");
  const avatarEl = h("div", { class: "admin-avatar admin-avatar-sm" });
  renderAvatarEl(avatarEl, { uid: u.uid, path: u.profilePhotoPath || u.photoPath, name: u.fullName, email: u.email });
  const warnText = Number(u.warningCount) > 0 ? `Warnings: ${u.warningCount}/3${u.blockReason ? ` — ${u.blockReason}` : ""}` : (u.blockReason || "");
  const nameWrap = h("div", { class: "admin-member-cell" },
    avatarEl,
    h("div", {}, h("strong", {}, u.fullName || "-"),
      u.infoRequested ? h("div", { class: "hint", style: "color:#b26a00" }, "Info requested") : null,
      warnText ? h("div", { class: "hint", style: u.status === "BLOCKED" ? "color:#b3261e" : "" }, warnText) : null));
  const nameCell = h("td", {}, nameWrap);
  tr.append(nameCell, h("td", {}, u.email), h("td", {}, `${u.cityName || "-"}`));
  if (withStatus) tr.append(h("td", {}, badge(u.status)));
  else tr.append(h("td", {}, fmtDate(u.createdAt).split(",")[0]));
  tr.append(h("td", {}, h("div", { class: "acts" }, viewBtn, actionButtons(u))));
  tbody.append(tr);
}

async function loadPending() {
  try {
    const docList = await safeWhereOrderedDocs(collection(db, "users"), "status", "PENDING", "createdAt", 100);
    pendingUsers = docList.map(d => ({ uid: d.id, ...d.data() }));
    renderPendingTables();
    adminOverview.refreshWithLostData();
  } catch (err) {
    [$("#pendingBody"), $("#approvalsBody")].forEach(body => {
      if (body) body.replaceChildren(h("tr", {}, h("td", { colspan: "5", class: "empty" }, `Could not load pending users: ${err.message}`)));
    });
    throw err;
  }
}

let allUsers = [];
let usersPage = 0;
async function loadUsers() {
  const f = $("#userFilter").value;
  const qs = f ? `?status=${encodeURIComponent(f)}` : "";
  try {
    const res = await api(`/members${qs}`);
    allUsers = res.members || [];
  } catch {
    const base = collection(db, "users");
    const userDocs = f
      ? await safeWhereOrderedDocs(base, "status", f, "createdAt", 200)
      : (await getDocs(query(base, orderBy("createdAt", "desc"), limit(200)))).docs;
    allUsers = userDocs.map(d => ({ uid: d.id, ...d.data() }));
  }
  const citySel = $("#userCityFilter");
  if (citySel) {
    const prev = citySel.value;
    const uniqueCities = [...new Set(allUsers.map(u => u.cityName).filter(Boolean))].sort();
    citySel.replaceChildren(h("option", { value: "", textContent: "" }, "All cities"), ...uniqueCities.map(c => h("option", { value: c }, c)));
    if (uniqueCities.includes(prev)) citySel.value = prev;
  }
  usersPage = 0;
  renderUsers();
}

function renderUsers() {
  const term = $("#userSearch").value.trim().toLowerCase();
  const cityFilter = $("#userCityFilter")?.value || "";
  const body = $("#usersBody"); body.innerHTML = "";
  const list = allUsers.filter(u =>
    (!cityFilter || u.cityName === cityFilter)
    && (!term || [u.fullName, u.email, u.mobile].some(v => String(v || "").toLowerCase().includes(term))));
  if (!list.length) {
    $("#usersPagination").replaceChildren();
    return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No users found.")));
  }
  const pageItems = list.slice(usersPage * 25, (usersPage + 1) * 25);
  pageItems.forEach(u => userRow(u, body, true));
  renderPagination("usersPagination", usersPage, list.length, page => {
    usersPage = page;
    renderUsers();
  });
}
$("#userFilter").addEventListener("change", () => loadUsers().catch(e => toast(e.message, true)));
$("#userCityFilter")?.addEventListener("change", () => { usersPage = 0; renderUsers(); });
$("#userSearch").addEventListener("input", () => { usersPage = 0; renderUsers(); });
$("#usersReload").addEventListener("click", () => loadUsers().catch(e => toast(e.message, true)));

// ---------- Lost & Found moderation (Lost Items & Found Items tabs + shared logic) ----------
let editingPostId = null;
function openPostEditor(post) {
  editingPostId = post.id;
  const fields = {
    editPostType: post.postType, editPostCategory: post.category,
    editPostTitle: post.title, editPostDescription: post.description,
    editPostBrand: post.brand, editPostColor: post.color,
    editPostCity: post.cityName, editPostProvince: post.province,
    editPostArea: post.approximateLocation, editPostDate: post.eventDate
  };
  Object.entries(fields).forEach(([id, value]) => { $("#" + id).value = value || ""; });
  $("#postEditMessage").hidden = true;
  $("#postEditDialog").showModal();
}

$("#cancelPostEdit").addEventListener("click", () => $("#postEditDialog").close());
$("#postEditForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!editingPostId) return;
  const body = {
    postType: $("#editPostType").value,
    category: $("#editPostCategory").value,
    title: $("#editPostTitle").value,
    description: $("#editPostDescription").value,
    brand: $("#editPostBrand").value,
    color: $("#editPostColor").value,
    cityName: $("#editPostCity").value,
    province: $("#editPostProvince").value,
    approximateLocation: $("#editPostArea").value,
    eventDate: $("#editPostDate").value
  };
  const save = $("#savePostEdit");
  const restoreSave = setAdminBtnBusy(save, "Saving...");
  try {
    await api(`/posts/${encodeURIComponent(editingPostId)}/edit`, "POST", body);
    const target = adminPosts.find(p => p.id === editingPostId);
    if (target) Object.assign(target, body);
    renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch"));
    renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch"));
    $("#postEditDialog").close();
    toast("Post updated.");
    scheduleBackgroundRefresh([() => loadExpired(), () => loadLogs()]);
  } catch (error) {
    notice($("#postEditMessage"), error.message, "error");
  } finally {
    restoreSave();
  }
});

async function postAction(id, action, btn = null) {
  const label = action[0].toUpperCase() + action.slice(1);
  if (!(await adminConfirm({ title: `${label} Post`, text: `${label} this post?`, okText: label, danger: action === "remove" || action === "reject" }))) return;
  const restoreBtn = setAdminBtnBusy(btn, "Working...");
  try {
    const result = await api(`/posts/${id}/${action}`, "POST");
    const nextStatus = result.status || { approve: "APPROVED", reject: "REJECTED", remove: "REMOVED", restore: "APPROVED" }[action];
    const target = adminPosts.find(p => p.id === id);
    if (target && nextStatus) target.status = nextStatus;
    renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch"));
    renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch"));
    toast(result.notificationWarning || "Post action completed");
    scheduleBackgroundRefresh([() => loadExpired(), () => loadStats(), () => loadPosts(), () => loadLogs()]);
  }
  catch (e) { toast(e.message, true); }
  finally { restoreBtn(); }
}
async function extendPost(id, btn = null) {
  const raw = await askReason({
    title: "Extend Listing Expiry",
    hint: "Enter the number of days to extend this post (1 to 90).",
    required: true,
    defaultValue: "14",
    submitText: "Extend"
  });
  const days = Number(raw);
  if (!days || days < 1) return;
  const restoreBtn = setAdminBtnBusy(btn, "Extending...");
  try {
    await api(`/posts/${id}/extend`, "POST", { days });
    const target = adminPosts.find(p => p.id === id);
    if (target) target.status = "APPROVED";
    renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch"));
    renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch"));
    toast("Expiry extended");
    scheduleBackgroundRefresh([() => loadExpired(), () => loadPosts(), () => loadStats(), () => loadLogs()]);
  }
  catch (e) { toast(e.message, true); }
  finally { restoreBtn(); }
}

async function deletePost(post, btn = null, rowEl = null) {
  const id = post?.id || post?.postId;
  if (!id) return;
  const label = post.title ? `"${post.title}"` : "this post";
  const ok = await adminConfirm({
    title: "Delete Post Permanently?",
    text: `Permanently delete ${label} and its uploaded photos? This cannot be undone.`,
    okText: "Delete Permanently",
    danger: true
  });
  if (!ok) return;
  const restoreBtn = setAdminBtnBusy(btn, "Deleting...");
  try {
    await api(`/posts/${encodeURIComponent(id)}`, "DELETE");
    adminPosts = adminPosts.filter(p => p.id !== id);
    if (rowEl?.remove) {
      const parent = rowEl.parentElement;
      rowEl.remove();
      if (parent && !parent.children.length) {
        parent.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No expired post history.")));
      }
    }
    renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch"));
    renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch"));
    toast("Post permanently deleted.");
    scheduleBackgroundRefresh([() => loadExpired(), () => loadStats(), () => loadLogs()]);
  } catch (e) {
    toast(e.message, true);
    restoreBtn();
  }
}

let adminPosts = [];
async function loadPosts() {
  try {
    const snap = await getDocs(query(collection(db, "lost_found_posts"), orderBy("createdAt", "desc"), limit(300)));
    adminPosts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch"));
    renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch"));
    adminOverview.refreshWithLostData();
  } catch (err) {
    [$("#lostBody"), $("#foundBody")].forEach(body => {
      if (body) body.replaceChildren(h("tr", {}, h("td", { colspan: "7", class: "empty" }, `Could not load posts: ${err.message}`)));
    });
    throw err;
  }
}

function buildPostThumb(p) {
  if (!(Number(p.photoCount) > 0)) return h("div", { class: "admin-item-thumb-empty" }, "No photo");
  const box = h("div", { class: "admin-item-thumb-empty" }, "Loading...");
  resolveStoredPhotoUrl("post:" + p.id, async () => {
    const token = await currentUser.getIdToken();
    const res = await fetch(`${API_BASE}/api/admin/posts/${encodeURIComponent(p.id)}/photos/0`, {
      headers: { Authorization: "Bearer " + token }
    });
    return res.ok ? await res.blob() : null;
  }).then(url => {
    if (url) box.replaceWith(h("img", { class: "admin-item-thumb", src: url, alt: `${p.title || "Item"} photo` }));
    else box.textContent = "Unavailable";
  });
  return box;
}

function renderTypedPosts(type, body, filterEl, searchEl) {
  if (!body) return;
  const statusFilter = filterEl?.value || "";
  const term = (searchEl?.value || "").trim().toLowerCase();
  const matchesType = p => (type === "LOST" ? (p.postType === "LOST" || p.postType === "STOLEN") : p.postType === type);
  const list = adminPosts.filter(p =>
    matchesType(p)
    && (!statusFilter || p.status === statusFilter)
    && (!term || [p.title, p.category, p.cityName].some(v => String(v || "").toLowerCase().includes(term))));
  body.innerHTML = "";
  if (!list.length) return body.append(h("tr", {}, h("td", { colspan: "7", class: "empty" }, `No ${type.toLowerCase()} posts found.`)));
  list.forEach(p => {
    const id = p.id;
    const act = (action, text, cls = "") => {
      const btn = h("button", { class: "btn btn-sm " + cls, type: "button" }, text);
      btn.onclick = () => postAction(id, action, btn);
      return btn;
    };
    const acts = h("div", { class: "acts" });
    if (p.status !== "RETURNED") acts.append(h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => openPostEditor(p) }, "Edit"));
    if (p.status === "PENDING") acts.append(act("approve", "Approve"), act("reject", "Reject", "btn-warn"));
    if (p.status === "APPROVED") {
      const extBtn = h("button", { class: "btn btn-sm btn-outline", type: "button" }, "Extend");
      extBtn.onclick = () => extendPost(id, extBtn);
      acts.append(act("remove", "Remove", "btn-warn"), extBtn);
    }
    if (p.status === "REMOVED" || p.status === "EXPIRED" || p.status === "REJECTED") acts.append(act("restore", "Restore"));
    if (p.status !== "RETURNED") {
      const delBtn = h("button", { class: "btn btn-sm btn-danger", type: "button" }, "Delete");
      delBtn.onclick = () => deletePost(p, delBtn);
      acts.append(delBtn);
    }
    body.append(h("tr", {}, h("td", {}, buildPostThumb(p)), h("td", {}, p.title), h("td", {}, p.postType), h("td", {}, p.category),
      h("td", {}, p.cityName), h("td", {}, badge(p.status)), h("td", {}, acts)));
  });
}

$("#lostFilter")?.addEventListener("change", () => renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch")));
$("#lostSearch")?.addEventListener("input", () => renderTypedPosts("LOST", $("#lostBody"), $("#lostFilter"), $("#lostSearch")));
$("#lostReload")?.addEventListener("click", () => loadPosts().catch(e => toast(e.message, true)));
$("#foundFilter")?.addEventListener("change", () => renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch")));
$("#foundSearch")?.addEventListener("input", () => renderTypedPosts("FOUND", $("#foundBody"), $("#foundFilter"), $("#foundSearch")));
$("#foundReload")?.addEventListener("click", () => loadPosts().catch(e => toast(e.message, true)));

function exportFilteredPosts(type = "") {
  const visible = type
    ? adminPosts.filter(p => (type === "LOST" ? (p.postType === "LOST" || p.postType === "STOLEN") : p.postType === type))
    : adminPosts;
  if (!visible.length) return toast("There are no posts to export.", true);
  downloadCsv(`wapas-mila-${(type || "all").toLowerCase()}-posts.csv`, [
    ["Title", "Type", "Category", "City", "Status", "Event Date", "Created"],
    ...visible.map(post => [
      post.title, post.postType, post.category, post.cityName, post.status, post.eventDate, fmtDate(post.createdAt)
    ])
  ]);
}
$("#exportPosts")?.addEventListener("click", () => exportFilteredPosts(""));
$("#exportLostBtn")?.addEventListener("click", () => exportFilteredPosts("LOST"));
$("#exportFoundBtn")?.addEventListener("click", () => exportFilteredPosts("FOUND"));

async function loadExpired() {
  const snap = await getDocs(query(collection(db, "expired_posts"), orderBy("expiredTimestamp", "desc"), limit(200)));
  const body = $("#expiredBody"); body.innerHTML = "";
  if (snap.empty) return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No expired post history.")));
  snap.docs.forEach(d => {
    const p = d.data();
    const row = h("tr", {});
    const extBtn = h("button", { class: "btn btn-sm", type: "button" }, "Extend");
    extBtn.onclick = () => extendPost(p.postId, extBtn);
    const resBtn = h("button", { class: "btn btn-sm btn-outline", type: "button" }, "Restore");
    resBtn.onclick = () => postAction(p.postId, "restore", resBtn);
    const delBtn = h("button", { class: "btn btn-sm btn-danger", type: "button" }, "Delete");
    delBtn.onclick = () => deletePost({ id: p.postId, title: p.title }, delBtn, row);
    row.append(
      h("td", {}, p.title), h("td", {}, p.city), h("td", {}, fmtDate(p.expiryDate)),
      h("td", {}, fmtDate(p.expiredTimestamp)),
      h("td", {}, h("div", { class: "acts" }, extBtn, resBtn, delBtn)));
    body.append(row);
  });
}

// ---------- reports, appeals and heroes ----------
function updateReportsBadge() {
  const badgeEl = $("#reportsTabBadge");
  if (!badgeEl) return;
  const body = $("#reportsBody");
  const openRows = body ? [...body.querySelectorAll("tr")].filter(tr => !tr.querySelector("td.empty")).length : 0;
  badgeEl.hidden = openRows === 0;
  badgeEl.textContent = String(openRows);
}

function inspectReportTarget(r) {
  if (r.targetType === "chat") return reviewChat(r.targetId);
  if (r.targetType === "user") return openMemberProfile(r.targetId);
  const post = adminPosts.find(p => p.id === r.targetId);
  if (post) {
    const tab = post.postType === "FOUND" ? "found" : "lost";
    openAdminTab(tab);
    const searchEl = tab === "found" ? $("#foundSearch") : $("#lostSearch");
    const filterEl = tab === "found" ? $("#foundFilter") : $("#lostFilter");
    if (filterEl) filterEl.value = "";
    if (searchEl) searchEl.value = post.title || "";
    renderTypedPosts(post.postType || "LOST", tab === "found" ? $("#foundBody") : $("#lostBody"), filterEl, searchEl);
  } else {
    toast(`Post ${r.targetId} was not found in the current listing cache.`, true);
  }
}

async function loadSafety() {
  const attachmentsBody = $("#attachmentsBody");
  try {
    const attachments = await getDocs(query(collection(db, "pending_attachments"), orderBy("createdAt", "desc"), limit(200)));
    attachmentsBody.innerHTML = "";
    const pendingAttachments = attachments.docs.filter(d => d.data().status === "PENDING");
    if (!pendingAttachments.length) attachmentsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No pending attachments.")));
    pendingAttachments.forEach(d => {
      const a = d.data();
      const row = h("tr", {});
      const act = async (action, btn) => {
        const restoreBtn = setAdminBtnBusy(btn, "Working...");
        try {
          await api(`/attachments/${d.id}/${action}`, "POST");
          row.remove();
          if (!attachmentsBody.children.length) {
            attachmentsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No pending attachments.")));
          }
          toast("Attachment reviewed");
          scheduleBackgroundRefresh([() => loadLogs()]);
        }
        catch (e) { toast(e.message, true); restoreBtn(); }
      };
      const chatBtn = h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => reviewChat(a.chatId) }, "View chat");
      const appBtn = h("button", { class: "btn btn-sm", type: "button" }, "Approve");
      const rejBtn = h("button", { class: "btn btn-sm btn-danger", type: "button" }, "Reject");
      appBtn.onclick = () => act("approve", appBtn);
      rejBtn.onclick = () => act("reject", rejBtn);
      row.append(
        h("td", {}, a.chatId),
        h("td", {}, a.uploaderId),
        h("td", {}, badge(a.scanStatus || "RULES_FALLBACK"), a.scanReason ? h("div", { class: "hint" }, a.scanReason) : null),
        h("td", {}, badge(a.status)),
        h("td", {}, h("div", { class: "acts" }, chatBtn, appBtn, rejBtn)));
      attachmentsBody.append(row);
    });
  } catch (err) {
    if (attachmentsBody) attachmentsBody.replaceChildren(h("tr", {}, h("td", { colspan: "5", class: "empty" }, `Could not load attachments: ${err.message}`)));
  }

  const reportsBody = $("#reportsBody");
  try {
    const reportDocs = await safeWhereOrderedDocs(collection(db, "reports"), "status", "OPEN", "createdAt", 200);
    reportsBody.innerHTML = "";
    if (!reportDocs.length) reportsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No open reports.")));
    reportDocs.forEach(d => {
      const r = d.data();
      const row = h("tr", {});
      const matchedPost = r.targetType === "post" ? adminPosts.find(p => p.id === r.targetId) : null;
      const matchedUser = r.targetType === "user" ? allUsers.find(u => u.uid === r.targetId) : null;
      const targetLabel = matchedPost ? `${matchedPost.title} (${r.targetId})` : matchedUser ? `${matchedUser.fullName} (${r.targetId})` : r.targetId;
      const inspectLabel = r.targetType === "chat" ? "Review chat" : r.targetType === "user" ? "Profile" : "View post";
      const inspectBtn = h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => inspectReportTarget(r) }, inspectLabel);

      const handleReport = async (action, btn) => {
        const verb = action === "resolve" ? "Resolve" : "Dismiss";
        if (!(await adminConfirm({ title: `${verb} Report`, text: `${verb} this ${r.targetType || ""} report for ${targetLabel}?`, okText: verb, danger: action === "dismiss" }))) return;
        const restoreBtn = setAdminBtnBusy(btn, "Saving...");
        try {
          await api(`/reports/${encodeURIComponent(d.id)}/${action}`, "POST");
          row.remove();
          if (!reportsBody.children.length) {
            reportsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No open reports.")));
          }
          updateReportsBadge();
          toast(action === "resolve" ? "Report marked resolved." : "Report dismissed.");
          scheduleBackgroundRefresh([() => loadStats(), () => loadLogs()]);
        } catch (e) {
          toast(e.message, true);
          restoreBtn();
        }
      };

      const resolveBtn = h("button", { class: "btn btn-sm", type: "button" }, "Resolve");
      resolveBtn.onclick = () => handleReport("resolve", resolveBtn);
      const dismissBtn = h("button", { class: "btn btn-sm btn-warn", type: "button" }, "Dismiss");
      dismissBtn.onclick = () => handleReport("dismiss", dismissBtn);

      row.append(
        h("td", {}, badge(String(r.targetType || "post").toUpperCase())),
        h("td", {}, targetLabel),
        h("td", {}, r.reason),
        h("td", {}, fmtDate(r.createdAt)),
        h("td", {}, h("div", { class: "acts" }, inspectBtn, resolveBtn, dismissBtn))
      );
      reportsBody.append(row);
    });
    updateReportsBadge();
  } catch (err) {
    if (reportsBody) reportsBody.replaceChildren(h("tr", {}, h("td", { colspan: "5", class: "empty" }, `Could not load reports: ${err.message}`)));
  }

  const appealsBody = $("#appealsBody");
  try {
    const appeals = await getDocs(query(collection(db, "appeals"), orderBy("createdAt", "desc"), limit(200)));
    appealsBody.innerHTML = "";
    if (appeals.empty) appealsBody.append(h("tr", {}, h("td", { colspan: "4", class: "empty" }, "No appeals.")));
    appeals.docs.forEach(d => {
      const a = d.data();
      const matchedUser = allUsers.find(u => u.uid === a.uid);
      const displayUser = a.fullName || matchedUser?.fullName || a.uid;
      const displayEmail = a.email || matchedUser?.email || "";
      const statusTd = h("td", {}, badge(a.status));
      const actionTd = h("td", {});
      const act = async (action, btn) => {
        if (!(await adminConfirm({ title: "Review Appeal", text: `${action === "approve" ? "Approve appeal and restore account access" : "Reject appeal"} for ${displayUser}?`, okText: action === "approve" ? "Approve & Unblock" : "Reject", danger: action === "reject" }))) return;
        const restoreBtn = setAdminBtnBusy(btn, "Working...");
        try {
          await api(`/appeals/${d.id}/${action}`, "POST");
          const nextStatus = action === "approve" ? "APPROVED" : "REJECTED";
          statusTd.replaceChildren(badge(nextStatus));
          actionTd.replaceChildren(h("span", { class: "hint" }, "Reviewed"));
          if (action === "approve" && matchedUser) {
            matchedUser.status = "APPROVED";
            matchedUser.warningCount = 0;
            matchedUser.blockReason = "";
            renderUsers();
          }
          toast(action === "approve" ? "Appeal approved & member account restored." : "Appeal rejected.");
          scheduleBackgroundRefresh([() => loadStats(), () => loadPending(), () => loadUsers(), () => loadLogs()]);
        }
        catch (e) { toast(e.message, true); restoreBtn(); }
      };
      const isPending = (a.status || "PENDING") === "PENDING";
      if (isPending) {
        const appBtn = h("button", { class: "btn btn-sm", type: "button" }, "Approve & Unblock");
        const rejBtn = h("button", { class: "btn btn-sm btn-warn", type: "button" }, "Reject");
        appBtn.onclick = () => act("approve", appBtn);
        rejBtn.onclick = () => act("reject", rejBtn);
        actionTd.append(h("div", { class: "acts" }, appBtn, rejBtn));
      } else {
        actionTd.append(h("span", { class: "hint" }, "Reviewed"));
      }
      appealsBody.append(h("tr", {},
        h("td", {}, h("strong", {}, displayUser), displayEmail ? h("div", { class: "hint" }, displayEmail) : null),
        h("td", {}, h("div", {}, a.reason || "-"), a.blockReason ? h("div", { class: "hint", style: "color:#b3261e" }, `Block reason: ${a.blockReason}`) : null),
        statusTd,
        actionTd));
    });
  } catch (err) {
    if (appealsBody) appealsBody.replaceChildren(h("tr", {}, h("td", { colspan: "4", class: "empty" }, `Could not load appeals: ${err.message}`)));
  }
}

async function reviewChat(chatId) {
  try {
    const result = await api(`/chats/${encodeURIComponent(chatId)}`);
    $("#chatReviewTitle").textContent = result.chat.postTitle || "Private chat review";
    const box = $("#chatReviewMessages"); box.innerHTML = "";
    if (!result.messages.length) box.append(h("p", { class: "empty" }, "This chat has no messages."));
    result.messages.forEach(message => {
      box.append(h("article", { class: "chat-review-message" },
        h("small", {}, `${message.senderId} · ${fmtDate(message.createdAt)} · ${message.status || "UNKNOWN"}`),
        h("p", {}, message.text || "[No message text]")));
    });
    $("#chatReviewDialog").showModal();
  } catch (e) { toast(e.message, true); }
}
$("#chatReviewClose").addEventListener("click", () => $("#chatReviewDialog").close());

async function loadAdminHeroes() {
  const snap = await getDocs(query(collection(db, "heroes"), orderBy("verifiedReturns", "desc"), limit(200)));
  const body = $("#adminHeroesBody"); body.innerHTML = "";
  if (snap.empty) return body.append(h("tr", {}, h("td", { colspan: "4", class: "empty" }, "No verified Heroes yet.")));
  snap.docs.forEach(d => {
    const hero = d.data();
    body.append(h("tr", {},
      h("td", {}, hero.displayName || hero.uid), h("td", {}, hero.verifiedReturns || 0),
      h("td", {}, hero.monthlyStars || 0), h("td", {}, hero.reputationScore || 100)));
  });
}
$("#approveReward").addEventListener("click", async () => {
  const uid = $("#heroUid").value.trim();
  if (!uid) return toast("Enter a user UID.", true);
  const btn = $("#approveReward");
  const restoreBtn = setAdminBtnBusy(btn, "Approving...");
  try {
    await api(`/rewards/${uid}/approve`, "POST");
    toast("Monthly reward approved");
    scheduleBackgroundRefresh([() => loadLogs()]);
  }
  catch (e) { toast(e.message, true); }
  finally { restoreBtn(); }
});

// ---------- notifications broadcaster ----------
$("#notifTargetMode")?.addEventListener("change", () => {
  $("#notifUidWrap").hidden = $("#notifTargetMode").value !== "UID";
});
$("#adminNotifForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const mode = $("#notifTargetMode").value;
  const uid = mode === "UID" ? $("#notifUid").value.trim() : "";
  if (mode === "UID" && !uid) return toast("Enter a member UID.", true);
  const btn = $("#notifSendBtn"); btn.disabled = true;
  try {
    const out = await api("/notifications", "POST", {
      title: $("#notifTitle").value.trim(),
      message: $("#notifMessage").value.trim(),
      ...(mode === "UID" ? { uid } : { targetStatus: mode })
    });
    toast(`Notification delivered to ${out.sent || 1} member(s).`);
    $("#notifTitle").value = "";
    $("#notifMessage").value = "";
    loadLogs();
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; }
});

// ---------- cities & universities ----------
async function loadCities() {
  cities = (await getDocs(collection(db, "cities"))).docs.map(d => ({ id: d.id, ...d.data() }));
  const sel = $("#cityProvince"), prev = sel.value;
  const provinces = [...new Set([...PROVINCES, "Universities", ...cities.map(c => c.province)].filter(Boolean))];
  sel.innerHTML = ""; sel.append(h("option", { value: "" }, "All provinces / groups"));
  provinces.forEach(p => sel.append(h("option", { value: p }, p)));
  sel.value = prev;
  const dl = $("#provList"); dl.innerHTML = ""; provinces.forEach(p => dl.append(h("option", { value: p })));
  renderCities();
}
function renderCities() {
  syncAllPakistanUI();
  const kind = $("#cityKind")?.value || "";
  const prov = $("#cityProvince").value, term = $("#citySearch").value.trim().toLowerCase(), st = $("#cityState").value;
  const body = $("#citiesBody"); body.innerHTML = "";
  const list = cities
    .filter(c => (!kind || (c.kind || "City") === kind)
      && (!prov || c.province === prov)
      && (!term || [c.name, c.province, c.kind].some(v => String(v || "").toLowerCase().includes(term)))
      && (!st || (st === "on") === !!c.enabled))
    .sort((a, b) => (b.enabled - a.enabled) || (a.province || "").localeCompare(b.province || "") || (a.name || "").localeCompare(b.name || ""));
  if (!list.length) return body.append(h("tr", {}, h("td", { colspan: "6", class: "empty" }, "No cities or universities added yet. Click '+ Add City / University' to add and enable your first location.")));
  list.forEach(c => {
    const toggleBtn = h("button", { class: "btn btn-sm " + (c.enabled ? "btn-warn" : ""), type: "button" }, c.enabled ? "Disable" : "Enable");
    toggleBtn.onclick = () => toggleCity(c, toggleBtn);
    body.append(h("tr", {},
      h("td", {}, c.name),
      h("td", {}, badge(c.kind || "City")),
      h("td", {}, c.province),
      h("td", {}, c.country),
      h("td", {}, badge(c.enabled ? "ENABLED" : "DISABLED")),
      h("td", {}, h("div", { class: "acts" },
        toggleBtn,
        h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => openCityDialog(c) }, "Edit")))));
  });
}
["#cityKind", "#cityProvince", "#cityState"].forEach(s => $(s)?.addEventListener("change", renderCities));
$("#citySearch").addEventListener("input", renderCities);

async function toggleCity(c, btn = null) {
  const action = c.enabled ? "Disable" : "Enable";
  if (!(await adminConfirm({ title: `${action} Location`, text: `${action} ${c.name}?`, okText: action, danger: c.enabled }))) return;
  const restoreBtn = setAdminBtnBusy(btn, "Saving...");
  try {
    await api(`/cities/${c.id}/toggle`, "POST", { enabled: !c.enabled });
    c.enabled = !c.enabled;
    renderCities();
    toast(`${c.name} ${c.enabled ? "enabled" : "disabled"}`);
    scheduleBackgroundRefresh([() => loadStats(), () => loadLogs()]);
  }
  catch (e) { toast(e.message, true); }
  finally { restoreBtn(); }
}
const dlg = $("#cityDialog");
function openCityDialog(c) {
  editingCityId = c ? c.id : null;
  $("#cityDialogTitle").textContent = c ? "Edit City or University" : "Add City or University";
  if ($("#cKind")) $("#cKind").value = c?.kind || "City";
  $("#cName").value = c?.name || ""; $("#cProvince").value = c?.province || $("#cityProvince").value || "";
  $("#cCountry").value = c?.country || COUNTRY;
  if ($("#cEnabled")) $("#cEnabled").checked = c ? Boolean(c.enabled) : true;
  if ($("#cityQuickPresets")) $("#cityQuickPresets").hidden = Boolean(c);
  $("#cityDialogMsg").hidden = true;
  dlg.showModal();
}
document.querySelectorAll("[data-city-preset]").forEach(btn => {
  btn.addEventListener("click", () => {
    const [name, kind, province] = (btn.dataset.cityPreset || "").split("|");
    if ($("#cName") && name) $("#cName").value = name;
    if ($("#cKind") && kind) $("#cKind").value = kind;
    if ($("#cProvince") && province) $("#cProvince").value = province;
    if ($("#cCountry")) $("#cCountry").value = COUNTRY;
  });
});
$("#addCityBtn").addEventListener("click", () => openCityDialog(null));
$("#cCancel").addEventListener("click", () => dlg.close());
$("#cSave").addEventListener("click", async () => {
  const body = {
    name: $("#cName").value,
    province: $("#cProvince").value,
    country: $("#cCountry").value,
    kind: $("#cKind")?.value || "City",
    enabled: $("#cEnabled") ? $("#cEnabled").checked : false
  };
  const saveBtn = $("#cSave");
  const restoreBtn = setAdminBtnBusy(saveBtn, "Saving...");
  try {
    if (editingCityId) {
      await api(`/cities/${editingCityId}`, "PUT", body);
      const existing = cities.find(c => c.id === editingCityId);
      if (existing) Object.assign(existing, body);
      renderCities();
    } else {
      const created = await api("/cities", "POST", body);
      if (created?.id) cities.push({ id: created.id, ...body });
      renderCities();
    }
    dlg.close();
    toast("Location saved");
    scheduleBackgroundRefresh([() => loadCities(), () => loadStats(), () => loadLogs()]);
  } catch (e) { notice($("#cityDialogMsg"), e.message, "error"); }
  finally { restoreBtn(); }
});

const OFFICIAL_PAKISTAN_IDS = (() => {
  const ids = new Set();
  for (const [province, list] of Object.entries(CITY_DATA)) {
    for (const name of list) ids.add(cityId(COUNTRY, province, name));
  }
  return ids;
})();

function syncAllPakistanUI() {
  const totalOfficial = OFFICIAL_PAKISTAN_IDS.size;
  const explicitlyDisabled = cities.filter(c => OFFICIAL_PAKISTAN_IDS.has(c.id) && c.enabled === false).length;
  const enabledOfficial = allPakistanSetting
    ? Math.max(0, totalOfficial - explicitlyDisabled)
    : cities.filter(c => OFFICIAL_PAKISTAN_IDS.has(c.id) && c.enabled).length;
  const customEnabled = cities.filter(c => !OFFICIAL_PAKISTAN_IDS.has(c.id) && c.enabled).length;
  const allOn = allPakistanSetting;
  for (const id of ["#allPakistanSwitch", "#setAllPakistanSwitch"]) {
    const sw = $(id);
    if (sw) sw.checked = allOn;
  }
  for (const id of ["#allPakistanBadge", "#setAllPakistanBadge"]) {
    const badgeEl = $(id);
    if (badgeEl) {
      badgeEl.textContent = allOn ? "ON" : (enabledOfficial > 0 ? `${enabledOfficial}/${totalOfficial}` : "OFF");
      badgeEl.classList.toggle("is-on", allOn);
    }
  }
  const summary = $("#allPakistanSummary");
  if (summary) {
    summary.textContent = allOn
      ? `All Pakistan AUTO ON — users anywhere in Pakistan can enter any City & District${explicitlyDisabled ? ` · ${explicitlyDisabled} city override${explicitlyDisabled === 1 ? "" : "s"} disabled` : ""}${customEnabled ? ` · ${customEnabled} custom location${customEnabled === 1 ? "" : "s"} active` : ""}. Switch OFF anytime to restrict manually.`
      : `Manual mode (${enabledOfficial} / ${totalOfficial} built-in cities ON across ${PROVINCES.length} provinces${customEnabled ? ` · ${customEnabled} custom location${customEnabled === 1 ? "" : "s"} active` : ""}). Only enabled locations can register.`;
  }
}

["#allPakistanSwitch", "#setAllPakistanSwitch"].forEach(sel => {
  $(sel)?.addEventListener("change", async () => {
    const el = $(sel);
    const nextState = el.checked;
    if (!nextState) {
      const ok = await adminConfirm({
        title: "Disable All Pakistan Access?",
        text: `Turn OFF All Pakistan auto-open mode and disable all ${OFFICIAL_PAKISTAN_IDS.size} standard Pakistani cities? Only manually enabled locations will be allowed.`,
        okText: "Disable All Pakistan",
        danger: true
      });
      if (!ok) {
        syncAllPakistanUI();
        return;
      }
    }
    const other = sel === "#allPakistanSwitch" ? $("#setAllPakistanSwitch") : $("#allPakistanSwitch");
    el.disabled = true;
    if (other) other.disabled = true;
    try {
      const res = await api("/cities/all-pakistan", "POST", { enabled: nextState });
      allPakistanSetting = nextState;
      cities.forEach(c => {
        if (OFFICIAL_PAKISTAN_IDS.has(c.id)) c.enabled = nextState;
      });
      renderCities();
      toast(nextState
        ? `All Pakistan turned ON — users can enter any city & district (${res.count || OFFICIAL_PAKISTAN_IDS.size} built-in cities synced)`
        : "All Pakistan turned OFF — manual city control active");
      scheduleBackgroundRefresh([() => loadCities(), () => loadSettings(), () => loadStats(), () => loadLogs()]);
    } catch (e) {
      syncAllPakistanUI();
      toast(e.message, true);
    } finally {
      el.disabled = false;
      if (other) other.disabled = false;
    }
  });
});

// ---------- settings ----------
let countryMap = {};
const AUTO_USERS_SELECTORS = ["#setAutoApproveUsers", "#ovAutoApproveUsers", "#topAutoApproveUsers"];
const AUTO_POSTS_SELECTORS = ["#setAutoApprovePosts", "#ovAutoApprovePosts"];
const AUTO_SHOPS_SELECTORS = ["#setAutoApproveShops", "#ovAutoApproveShops", "#topAutoApproveShops", "#shopsAutoApproveToggle"];
let lastAutoApproveState = { users: false, posts: false, shops: false };
function setAutoApproveGroup(selectors, on) {
  for (const sel of selectors) {
    const el = $(sel);
    if (el) el.checked = Boolean(on);
  }
}
function setAutoApproveUI(usersOn, postsOn, shopsOn = false) {
  lastAutoApproveState = { users: Boolean(usersOn), posts: Boolean(postsOn), shops: Boolean(shopsOn) };
  setAutoApproveGroup(AUTO_USERS_SELECTORS, lastAutoApproveState.users);
  setAutoApproveGroup(AUTO_POSTS_SELECTORS, lastAutoApproveState.posts);
  setAutoApproveGroup(AUTO_SHOPS_SELECTORS, lastAutoApproveState.shops);
  syncAutoApproveBadges();
}
function syncAutoApproveBadges() {
  const usersOn = lastAutoApproveState.users;
  const postsOn = lastAutoApproveState.posts;
  const shopsOn = lastAutoApproveState.shops;
  for (const id of ["#autoUsersStateBadge", "#ovAutoUsersStateBadge", "#topAutoUsersStateBadge"]) {
    const b = $(id);
    if (b) {
      b.textContent = usersOn ? "ON" : "OFF";
      b.classList.toggle("is-on", usersOn);
    }
  }
  for (const id of ["#autoPostsStateBadge", "#ovAutoPostsStateBadge"]) {
    const b = $(id);
    if (b) {
      b.textContent = postsOn ? "ON" : "OFF";
      b.classList.toggle("is-on", postsOn);
    }
  }
  for (const id of ["#autoShopsStateBadge", "#ovAutoShopsStateBadge", "#topAutoShopsStateBadge", "#shopsAutoStateBadge"]) {
    const b = $(id);
    if (b) {
      b.textContent = shopsOn ? "ON" : "OFF";
      b.classList.toggle("is-on", shopsOn);
    }
  }
  const bothBtn = $("#btnAutoApproveBoth");
  if (bothBtn) {
    const bothOn = usersOn && shopsOn;
    bothBtn.textContent = bothOn ? "Auto-Approve Both: ON" : "Auto-Approve Both: OFF";
    bothBtn.classList.toggle("is-on", bothOn);
    bothBtn.setAttribute("aria-pressed", String(bothOn));
  }
}
function collectWebsiteSettingsPayload() {
  return {
    registrationOpen: $("#setReg").checked,
    maintenanceMode: $("#setMaintenance").checked,
    autoApproveUsers: lastAutoApproveState.users,
    autoApprovePosts: lastAutoApproveState.posts,
    autoApproveShops: lastAutoApproveState.shops,
    allPakistanEnabled: allPakistanSetting,
    countries: countryMap,
    announcement: $("#setNote").value
  };
}
async function persistWebsiteSettings(successToast = "Settings saved") {
  await api("/settings", "PUT", collectWebsiteSettingsPayload());
  syncAutoApproveBadges();
  syncAllPakistanUI();
  toast(successToast);
  scheduleBackgroundRefresh([() => loadLogs()]);
}
async function loadSettings() {
  let s = null;
  try {
    const res = await api("/settings");
    if (res?.settings) s = res.settings;
  } catch { /* fallback to direct Firestore document below */ }
  if (!s) {
    s = (await getDoc(doc(db, "website_settings", "public"))).data() || {};
  }
  $("#setReg").checked = s.registrationOpen !== false;
  $("#setMaintenance").checked = s.maintenanceMode === true;
  allPakistanSetting = isAllPakistanEnabled(s);
  setAutoApproveUI(s.autoApproveUsers === true, s.autoApprovePosts === true, s.autoApproveShops === true);
  $("#setNote").value = s.announcement || "";
  countryMap = { ...(s.countries || { [COUNTRY]: true }) };
  renderCountries();
  syncAllPakistanUI();
}
function renderCountries() {
  const box = $("#countryList"); box.innerHTML = "";
  Object.entries(countryMap).forEach(([name, on]) => {
    const cb = h("input", { type: "checkbox", id: "c_" + name }); cb.checked = on;
    cb.addEventListener("change", () => (countryMap[name] = cb.checked));
    box.append(h("div", { class: "toggle-row" }, cb, h("label", { for: "c_" + name }, name + " available")));
  });
}
$("#addCountry").addEventListener("click", () => {
  const n = $("#newCountry").value.trim();
  if (n.length < 2) return;
  countryMap[n] = false; $("#newCountry").value = ""; renderCountries();
});
[
  { kind: "users", selectors: AUTO_USERS_SELECTORS, label: "Account auto-approve" },
  { kind: "posts", selectors: AUTO_POSTS_SELECTORS, label: "Post auto-approve" },
  { kind: "shops", selectors: AUTO_SHOPS_SELECTORS, label: "Shop auto-approve (Live)" }
].forEach(({ kind, selectors, label }) => {
  selectors.forEach(sel => {
    $(sel)?.addEventListener("change", async () => {
      const el = $(sel);
      const nextState = el.checked;
      const prevState = lastAutoApproveState[kind];
      lastAutoApproveState = { ...lastAutoApproveState, [kind]: nextState };
      setAutoApproveGroup(selectors, nextState);
      syncAutoApproveBadges();
      selectors.forEach(s => { const node = $(s); if (node) node.disabled = true; });
      try {
        await persistWebsiteSettings(`${label} turned ${nextState ? "ON" : "OFF"}`);
      } catch (e) {
        lastAutoApproveState = { ...lastAutoApproveState, [kind]: prevState };
        setAutoApproveGroup(selectors, prevState);
        syncAutoApproveBadges();
        toast(e.message, true);
      } finally {
        selectors.forEach(s => { const node = $(s); if (node) node.disabled = false; });
      }
    });
  });
});
$("#btnAutoApproveBoth")?.addEventListener("click", async () => {
  const btn = $("#btnAutoApproveBoth");
  const nextState = !(lastAutoApproveState.users && lastAutoApproveState.shops);
  const prevUsers = lastAutoApproveState.users;
  const prevShops = lastAutoApproveState.shops;
  const allTargets = [...AUTO_USERS_SELECTORS, ...AUTO_SHOPS_SELECTORS];
  lastAutoApproveState = { ...lastAutoApproveState, users: nextState, shops: nextState };
  setAutoApproveGroup(AUTO_USERS_SELECTORS, nextState);
  setAutoApproveGroup(AUTO_SHOPS_SELECTORS, nextState);
  syncAutoApproveBadges();
  btn.disabled = true;
  allTargets.forEach(s => { const node = $(s); if (node) node.disabled = true; });
  try {
    await persistWebsiteSettings(
      nextState
        ? "Account & Shop auto-approve turned ON (new shops go live immediately)"
        : "Account & Shop auto-approve turned OFF (manual review mode)"
    );
  } catch (e) {
    lastAutoApproveState = { ...lastAutoApproveState, users: prevUsers, shops: prevShops };
    setAutoApproveGroup(AUTO_USERS_SELECTORS, prevUsers);
    setAutoApproveGroup(AUTO_SHOPS_SELECTORS, prevShops);
    syncAutoApproveBadges();
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    allTargets.forEach(s => { const node = $(s); if (node) node.disabled = false; });
  }
});
$("#saveSettings").addEventListener("click", async () => {
  const btn = $("#saveSettings");
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    await persistWebsiteSettings("Settings saved");
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

// ---------- my admin account ----------
let pendingAdminPhotoUrl = "";
$("#adminPhotoInput")?.addEventListener("change", () => {
  const file = $("#adminPhotoInput")?.files?.[0];
  const saveBtn = $("#adminPhotoSaveBtn");
  const nameHint = $("#adminPhotoSelectedName");
  if (pendingAdminPhotoUrl) {
    URL.revokeObjectURL(pendingAdminPhotoUrl);
    pendingAdminPhotoUrl = "";
  }
  if (!file) {
    if (saveBtn) saveBtn.disabled = true;
    if (nameHint) nameHint.textContent = "";
    return;
  }
  pendingAdminPhotoUrl = URL.createObjectURL(file);
  if ($("#adminAccountAvatar")) {
    $("#adminAccountAvatar").replaceChildren(h("img", { src: pendingAdminPhotoUrl, alt: "Selected administrator photo preview" }));
  }
  if (saveBtn) saveBtn.disabled = false;
  if (nameHint) nameHint.textContent = `Selected: ${file.name} — click Upload Photo to save.`;
});

$("#adminPhotoSaveBtn")?.addEventListener("click", async () => {
  const file = $("#adminPhotoInput")?.files?.[0];
  if (!currentUser) return toast("Sign in first.", true);
  if (!file) return toast("Select a JPG, PNG, or WebP photo first.", true);
  const btn = $("#adminPhotoSaveBtn");
  btn.disabled = true; btn.textContent = "Uploading...";
  try {
    const path = await uploadProfilePhoto(currentUser, file);
    const savedPreview = URL.createObjectURL(file);
    photoUrlCache.delete("avatar:" + path);
    photoUrlCache.delete(`avatar:profile-photos/${currentUser.uid}/avatar.jpg`);
    $("#adminPhotoInput").value = "";
    if ($("#adminPhotoSelectedName")) $("#adminPhotoSelectedName").textContent = "Profile photo active.";
    await refreshAdminAvatars(savedPreview);
    toast("Administrator photo updated.");
  } catch (e) {
    toast(e.message || "Could not upload photo.", true);
    btn.disabled = false;
  } finally {
    btn.textContent = "Upload Photo";
  }
});

$("#adminPhotoDeleteBtn")?.addEventListener("click", async () => {
  if (!currentUser) return;
  const btn = $("#adminPhotoDeleteBtn");
  btn.disabled = true;
  try {
    await deleteProfilePhoto(currentUser.uid);
    photoUrlCache.delete(`avatar:profile-photos/${currentUser.uid}/avatar.jpg`);
    if ($("#adminPhotoInput")) $("#adminPhotoInput").value = "";
    if ($("#adminPhotoSelectedName")) $("#adminPhotoSelectedName").textContent = "";
    if ($("#adminPhotoSaveBtn")) $("#adminPhotoSaveBtn").disabled = true;
    await refreshAdminAvatars();
    toast("Administrator photo removed.");
  } catch (e) { toast(e.message || "No uploaded photo found to remove.", true); }
  finally { btn.disabled = false; }
});

$("#adminResetPwBtn")?.addEventListener("click", async () => {
  if (!currentUser?.email) return;
  try {
    await sendPasswordResetEmail(auth, currentUser.email);
    toast("Password reset link sent to your email.");
  } catch (e) { toast(e.message, true); }
});

// ---------- activity log ----------
async function loadLogs() {
  const snap = await getDocs(query(collection(db, "admin_logs"), orderBy("createdAt", "desc"), limit(50)));
  const body = $("#logsBody"); body.innerHTML = "";
  if (snap.empty) return body.append(h("tr", {}, h("td", { colspan: "4", class: "empty" }, "No activity yet.")));
  snap.docs.forEach(d => { const l = d.data();
    body.append(h("tr", {}, h("td", {}, fmtDate(l.createdAt)), h("td", {}, l.action), h("td", {}, `${l.targetType}: ${l.targetId}`), h("td", {}, l.details || ""))); });
}

if (!configured) { showView("signin"); notice($("#msgSignin"), "Firebase is not configured yet. Edit public/firebase-config.js (README step 6).", "warn"); }
