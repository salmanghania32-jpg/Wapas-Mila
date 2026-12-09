// Admin panel logic. The browser NEVER sees the access code check: it only sends the typed code
// to the secure server, which verifies it and (on success) sets a time-limited admin claim.
// All changes go through the server; Firestore rules only allow admin READS here.
import { auth, db, API_BASE, configured } from "./firebase-config.js";
import {
  onAuthStateChanged, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, getCountFromServer, query, where, orderBy, limit
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { PROVINCES, COUNTRY } from "./cities.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
const views = { signin: $("#viewSignin"), code: $("#viewCode"), dash: $("#viewDash") };
const showView = n => Object.entries(views).forEach(([k, v]) => (v.hidden = k !== n));
let currentUser = null, lockTimer = null, cities = [], editingCityId = null;
let overviewExportRows = [];

function renderPagination(containerId, page, total, onChange) {
  const box = $("#" + containerId);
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
function notice(el, msg, type = "info") { el.className = "alert alert-" + type; el.textContent = msg; el.hidden = false; }
function toast(msg, err = false) {
  const t = h("div", { class: "toast" + (err ? " err" : "") }, msg);
  document.body.append(t); setTimeout(() => t.remove(), 3500);
}
const fmtDate = ts => (ts?.toDate ? ts.toDate().toLocaleString() : "-");
const badge = s => h("span", { class: "badge badge-" + s }, s);

async function api(path, method = "GET", body) {
  const token = await currentUser.getIdToken();
  const r = await fetch(`${API_BASE}/api/admin${path}`, {
    method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

function adminError(e) {
  const map = {
    "auth/invalid-credential": "Wrong email or password.", "auth/wrong-password": "Wrong email or password.",
    "auth/user-not-found": "Wrong email or password.", "auth/too-many-requests": "Too many attempts. Wait a few minutes."
  };
  return map[e?.code] || e?.message || "Something went wrong.";
}

// ---------- sign-in ----------
$("#adminLoginForm").addEventListener("submit", async e => {
  e.preventDefault();
  try { await signInWithEmailAndPassword(auth, $("#aEmail").value.trim(), $("#aPass").value); }
  catch (err) { notice($("#msgSignin"), adminError(err), "error"); }
});
$("#codeSignOut").addEventListener("click", () => signOut(auth));
$("#lockBtn").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async user => {
  currentUser = user;
  clearTimeout(lockTimer);
  if (!user) return showView("signin");
  const res = await user.getIdTokenResult();
  const unlocked = res.claims.superAdmin === true && Number(res.claims.unlockUntil) > Date.now();
  if (unlocked) return enterDashboard(Number(res.claims.unlockUntil));
  $("#codeWho").textContent = user.email;
  showView("code");
});

// ---------- access code ----------
$("#codeForm").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#codeBtn"); btn.disabled = true;
  try {
    const out = await api("/unlock", "POST", { code: $("#accessCode").value });
    $("#accessCode").value = "";
    await currentUser.getIdToken(true);               // pick up the new admin claim
    enterDashboard(out.unlockUntil);
  } catch (err) { notice($("#msgCode"), err.message, "error"); }
  finally { btn.disabled = false; }
});

// ---------- dashboard ----------
function enterDashboard(unlockUntil) {
  showView("dash");
  $("#dashWho").textContent = currentUser.email;
  clearTimeout(lockTimer);
  lockTimer = setTimeout(() => { toast("Admin session expired. Please unlock again.", true); signOut(auth); }, Math.max(1000, unlockUntil - Date.now()));
  refreshAll();
}
async function refreshAll() {
  await Promise.all([loadStats(), loadPending(), loadUsers(), loadPosts(), loadExpired(), loadSafety(), loadAdminHeroes(), loadCities(), loadSettings(), loadLogs()].map(p => p.catch(e => toast(e.message, true))));
}

document.querySelectorAll(".sidebar .tab[data-tab]").forEach(btn => btn.addEventListener("click", () => {
  document.querySelectorAll(".sidebar .tab").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  document.querySelectorAll(".admin-main > section").forEach(s => (s.hidden = s.id !== "tab-" + btn.dataset.tab));
}));

async function count(q) { return (await getCountFromServer(q)).data().count; }
async function loadStats() {
  const users = collection(db, "users");
  const posts = collection(db, "lost_found_posts");
  const returns = collection(db, "returns");
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const [total, approved, pending, rejected, blocked, activeCities, activePosts, verifiedReturns, openReports, cityPosts, recentReturns] = await Promise.all([
    count(users),
    count(query(users, where("status", "==", "APPROVED"))),
    count(query(users, where("status", "==", "PENDING"))),
    count(query(users, where("status", "==", "REJECTED"))),
    count(query(users, where("status", "==", "BLOCKED"))),
    count(query(collection(db, "cities"), where("enabled", "==", true))),
    count(query(posts, where("status", "==", "APPROVED"))),
    count(query(returns, where("status", "==", "VERIFIED"))),
    count(query(collection(db, "reports"), where("status", "==", "OPEN"))),
    getDocs(query(posts, where("status", "==", "APPROVED"), orderBy("createdAt", "desc"), limit(500))),
    count(query(returns, where("status", "==", "VERIFIED"), where("verifiedAt", ">=", new Date(thirtyDaysAgo))))
  ]);
  const box = $("#stats"); box.innerHTML = "";
  const monthlyActivity = recentReturns;
  const stats = [
    ["Total Users", total], ["Approved Users", approved], ["Pending Users", pending],
    ["Active Posts", activePosts], ["Verified Returns", verifiedReturns],
    ["Open Reports", openReports], ["Verified Returns (30d)", monthlyActivity],
    ["Rejected Users", rejected], ["Blocked Users", blocked], ["Active Cities", activeCities]
  ];
  overviewExportRows = stats;
  stats
    .forEach(([l, n]) => box.append(h("div", { class: "stat" }, h("b", {}, String(n)), h("span", {}, l))));
  const byCity = new Map();
  cityPosts.docs.forEach(document => {
    const city = document.data().cityName || "Unspecified";
    byCity.set(city, (byCity.get(city) || 0) + 1);
  });
  const cityBox = $("#cityAnalytics");
  cityBox.replaceChildren();
  const maximum = Math.max(1, ...byCity.values());
  [...byCity.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([city, value]) => {
    const row = h("div", { class: "city-analytics-row" },
      h("span", {}, city),
      h("span", { class: "city-analytics-track" }, h("span", { style: `width:${Math.round(value / maximum * 100)}%` })),
      h("strong", {}, String(value)));
    cityBox.append(row);
  });
  if (!byCity.size) cityBox.append(h("p", { class: "empty" }, "No active approved posts yet."));
  cityBox.append(h("p", { class: "hint" }, "City distribution uses up to the latest 500 approved posts."));
}

$("#overviewReload").addEventListener("click", () => loadStats().catch(e => toast(e.message, true)));
$("#exportOverview").addEventListener("click", () => {
  if (!overviewExportRows.length) return toast("Refresh the overview before exporting.", true);
  downloadCsv("wapas-mila-overview.csv", [["Metric", "Count"], ...overviewExportRows]);
});

// ---------- users ----------
async function userAction(u, action) {
  const label = { approve: "Approve", reject: "Reject", block: "Block", unblock: "Unblock" }[action];
  if (!confirm(`${label} ${u.fullName} (${u.email})?`)) return;
  try {
    const result = await api(`/users/${u.uid}/${action}`, "POST");
    const emailNote = action === "approve" ? (result.approvalEmail === "sent" ? " Approval email sent." : result.approvalEmail === "skipped" ? " Approval email skipped (SMTP/email verification not configured)." : result.approvalEmail === "unavailable-worker" ? " Worker runtime cannot send SMTP mail; use the Render API runtime with SMTP configured." : "") : "";
    toast(`${label}d: ${u.fullName}.${emailNote}`);
    await Promise.all([loadStats(), loadPending(), loadUsers(), loadLogs()]);
  }
  catch (e) { toast(e.message, true); }
}
function actionButtons(u) {
  if (u.role === "super_admin") return h("span", { class: "hint" }, "Super Admin");
  const b = (action, text, cls) => h("button", { class: "btn btn-sm " + cls, type: "button", onclick: () => userAction(u, action) }, text);
  const out = [];
  if (u.status === "PENDING") out.push(b("approve", "Approve", ""), b("reject", "Reject", "btn-warn"), b("block", "Block", "btn-danger"));
  if (u.status === "APPROVED") out.push(b("block", "Block", "btn-danger"));
  if (u.status === "REJECTED") out.push(b("approve", "Approve", ""), b("block", "Block", "btn-danger"));
  if (u.status === "BLOCKED") out.push(b("unblock", "Unblock", ""));
  return h("div", { class: "acts" }, out);
}
function detailsRow(u, cols) {
  const rows = [["Full name", u.fullName], ["Email", u.email], ["Mobile", u.mobile ? "+" + u.mobile : "-"],
    ["Country", u.country], ["Province", u.province], ["City", u.cityName], ["Sign-up method", u.provider],
    ["Registered", fmtDate(u.createdAt)], ["User ID", u.uid]];
  const dl = h("dl", { class: "details" });
  rows.forEach(([k, v]) => dl.append(h("dt", {}, k), h("dd", {}, v)));
  return h("tr", { class: "detail-row" }, h("td", { colspan: String(cols) }, dl));
}
function userRow(u, tbody, cols, withStatus) {
  const tr = h("tr", {});
  let det = null;
  const viewBtn = h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => {
    if (det) { det.remove(); det = null; } else { det = detailsRow(u, cols); tr.after(det); }
  } }, "View");
  tr.append(h("td", {}, u.fullName), h("td", {}, u.email), h("td", {}, `${u.cityName || "-"}`));
  if (withStatus) tr.append(h("td", {}, badge(u.status)));
  else tr.append(h("td", {}, fmtDate(u.createdAt).split(",")[0]));
  const acts = actionButtons(u);
  tr.append(h("td", {}, h("div", { class: "acts" }, viewBtn, acts)));
  tbody.append(tr);
}
async function loadPending() {
  const snap = await getDocs(query(collection(db, "users"), where("status", "==", "PENDING"), orderBy("createdAt", "desc"), limit(100)));
  const body = $("#pendingBody"); body.innerHTML = "";
  if (snap.empty) return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No pending users.")));
  snap.docs.forEach(d => userRow(d.data(), body, 5, false));
}
let allUsers = [];
let usersPage = 0;
async function loadUsers() {
  const f = $("#userFilter").value;
  const base = collection(db, "users");
  const q = f ? query(base, where("status", "==", f), orderBy("createdAt", "desc"), limit(200))
              : query(base, orderBy("createdAt", "desc"), limit(200));
  allUsers = (await getDocs(q)).docs.map(d => d.data());
  usersPage = 0;
  renderUsers();
}
function renderUsers() {
  const term = $("#userSearch").value.trim().toLowerCase();
  const body = $("#usersBody"); body.innerHTML = "";
  const list = allUsers.filter(u => !term || [u.fullName, u.email, u.mobile].some(v => String(v || "").toLowerCase().includes(term)));
  if (!list.length) {
    $("#usersPagination").replaceChildren();
    return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No users found.")));
  }
  const pageItems = list.slice(usersPage * 25, (usersPage + 1) * 25);
  pageItems.forEach(u => userRow(u, body, 5, true));
  renderPagination("usersPagination", usersPage, list.length, page => {
    usersPage = page;
    renderUsers();
  });
}
$("#userFilter").addEventListener("change", () => loadUsers().catch(e => toast(e.message, true)));
$("#userSearch").addEventListener("input", () => { usersPage = 0; renderUsers(); });
$("#usersReload").addEventListener("click", () => loadUsers().catch(e => toast(e.message, true)));

// ---------- Lost & Found moderation ----------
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
  save.disabled = true;
  try {
    await api(`/posts/${encodeURIComponent(editingPostId)}/edit`, "POST", body);
    $("#postEditDialog").close();
    toast("Post updated.");
    await Promise.all([loadPosts(), loadExpired(), loadLogs()]);
  } catch (error) {
    notice($("#postEditMessage"), error.message, "error");
  } finally {
    save.disabled = false;
  }
});

async function postAction(id, action) {
  if (!confirm(`${action[0].toUpperCase() + action.slice(1)} this post?`)) return;
  try {
    const result = await api(`/posts/${id}/${action}`, "POST");
    toast(result.notificationWarning || "Post action completed");
    await Promise.all([loadPosts(), loadExpired(), loadLogs()]);
  }
  catch (e) { toast(e.message, true); }
}
async function extendPost(id) {
  const days = Number(prompt("Extend by how many days?", "14"));
  if (!days) return;
  try { await api(`/posts/${id}/extend`, "POST", { days }); toast("Expiry extended"); await Promise.all([loadPosts(), loadExpired(), loadLogs()]); }
  catch (e) { toast(e.message, true); }
}
let adminPosts = [];
let postsPage = 0;
$("#exportPosts").addEventListener("click", () => {
  const term = $("#postSearch").value.trim().toLowerCase();
  const visible = adminPosts.filter(post => !term
    || [post.title, post.category, post.cityName].some(value => String(value || "").toLowerCase().includes(term)));
  if (!visible.length) return toast("There are no filtered posts to export.", true);
  downloadCsv("wapas-mila-posts.csv", [
    ["Title", "Type", "Category", "City", "Status", "Event Date", "Created"],
    ...visible.map(post => [
      post.title, post.postType, post.category, post.cityName, post.status, post.eventDate, fmtDate(post.createdAt)
    ])
  ]);
});
async function loadPosts() {
  const filter = $("#postFilter").value;
  const base = collection(db, "lost_found_posts");
  const q = filter ? query(base, where("status", "==", filter), orderBy("createdAt", "desc"), limit(200))
                   : query(base, orderBy("createdAt", "desc"), limit(200));
  const snap = await getDocs(q);
  adminPosts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  postsPage = 0;
  renderPosts();
}
function renderPosts() {
  const term = $("#postSearch").value.trim().toLowerCase();
  const list = adminPosts.filter(post => !term
    || [post.title, post.category, post.cityName].some(value => String(value || "").toLowerCase().includes(term)));
  const body = $("#postsBody"); body.innerHTML = "";
  if (!list.length) {
    $("#postsPagination").replaceChildren();
    return body.append(h("tr", {}, h("td", { colspan: "6", class: "empty" }, "No posts found.")));
  }
  list.slice(postsPage * 25, (postsPage + 1) * 25).forEach(p => {
    const id = p.id;
    const act = (action, text, cls = "") => h("button", { class: "btn btn-sm " + cls, type: "button", onclick: () => postAction(id, action) }, text);
    const acts = h("div", { class: "acts" },
      h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => openPostEditor(p) }, "Edit"));
    if (p.status === "PENDING") acts.append(act("approve", "Approve"), act("reject", "Reject", "btn-warn"));
    if (p.status === "APPROVED") acts.append(act("remove", "Remove", "btn-danger"), h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => extendPost(id) }, "Extend"));
    if (p.status === "REMOVED" || p.status === "EXPIRED" || p.status === "REJECTED") acts.append(act("restore", "Restore"));
    body.append(h("tr", {}, h("td", {}, p.title), h("td", {}, p.postType), h("td", {}, p.category),
      h("td", {}, p.cityName), h("td", {}, badge(p.status)), h("td", {}, acts)));
  });
  renderPagination("postsPagination", postsPage, list.length, page => {
    postsPage = page;
    renderPosts();
  });
}
$("#postFilter").addEventListener("change", () => loadPosts().catch(e => toast(e.message, true)));
$("#postSearch").addEventListener("input", () => { postsPage = 0; renderPosts(); });
$("#postsReload").addEventListener("click", () => loadPosts().catch(e => toast(e.message, true)));

async function loadExpired() {
  const snap = await getDocs(query(collection(db, "expired_posts"), orderBy("expiredTimestamp", "desc"), limit(200)));
  const body = $("#expiredBody"); body.innerHTML = "";
  if (snap.empty) return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No expired post history.")));
  snap.docs.forEach(d => {
    const p = d.data();
    body.append(h("tr", {},
      h("td", {}, p.title), h("td", {}, p.city), h("td", {}, fmtDate(p.expiryDate)),
      h("td", {}, fmtDate(p.expiredTimestamp)),
      h("td", {}, h("div", { class: "acts" },
        h("button", { class: "btn btn-sm", type: "button", onclick: () => extendPost(p.postId) }, "Extend"),
        h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => postAction(p.postId, "restore") }, "Restore")))));
  });
}

// ---------- reports, appeals and heroes ----------
async function loadSafety() {
  const attachments = await getDocs(query(collection(db, "pending_attachments"), orderBy("createdAt", "desc"), limit(200)));
  const attachmentsBody = $("#attachmentsBody"); attachmentsBody.innerHTML = "";
  if (attachments.empty) attachmentsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No pending attachments.")));
  attachments.docs.forEach(d => {
    const a = d.data();
    if (a.status !== "PENDING") return;
    const act = async action => {
      try { await api(`/attachments/${d.id}/${action}`, "POST"); toast("Attachment reviewed"); loadSafety(); }
      catch (e) { toast(e.message, true); }
    };
    attachmentsBody.append(h("tr", {},
      h("td", {}, a.chatId), h("td", {}, a.uploaderId), h("td", {}, a.scanStatus || "RULES_FALLBACK"),
      h("td", {}, badge(a.status)),
      h("td", {}, h("div", { class: "acts" },
        h("button", { class: "btn btn-sm", type: "button", onclick: () => act("approve") }, "Approve"),
        h("button", { class: "btn btn-sm btn-danger", type: "button", onclick: () => act("reject") }, "Reject")))));
  });
  const reports = await getDocs(query(collection(db, "reports"), where("status", "==", "OPEN"), orderBy("createdAt", "desc"), limit(200)));
  const reportsBody = $("#reportsBody"); reportsBody.innerHTML = "";
  if (reports.empty) reportsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No open reports.")));
  reports.docs.forEach(d => {
    const r = d.data();
    const review = r.targetType === "chat"
      ? h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => reviewChat(r.targetId) }, "Review chat")
      : h("span", { class: "hint" }, "-");
    reportsBody.append(h("tr", {},
      h("td", {}, r.targetType), h("td", {}, r.targetId), h("td", {}, r.reason), h("td", {}, fmtDate(r.createdAt)), h("td", {}, review)));
  });

  const reviewBody = $("#pendingReviewRequestsBody");
  reviewBody.replaceChildren();
  try {
    const reviewResult = await api("/pending-review-requests");
    const requests = reviewResult.requests || [];
    if (!requests.length) reviewBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No account review requests.")));
    requests.forEach(request => {
      const replyButton = request.status === "OPEN"
        ? h("button", { class: "btn btn-sm", type: "button", onclick: async () => {
            const reply = prompt(`Reply to ${request.name || request.email || request.uid}:`);
            if (!reply || !reply.trim()) return;
            try { await api(`/pending-review-requests/${encodeURIComponent(request.id)}/reply`, "POST", { reply: reply.trim() }); toast("Reply sent to member."); await loadSafety(); }
            catch (error) { toast(error.message, true); }
          } }, "Reply")
        : h("span", { class: "hint" }, request.adminReply || "Answered");
      reviewBody.append(h("tr", {}, h("td", {}, request.name || request.uid), h("td", {}, request.email || "-"),
        h("td", {}, request.reason || "-"), h("td", {}, badge(request.status || "OPEN")), h("td", {}, replyButton)));
    });
  } catch (error) {
    reviewBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, error.message || "Could not load review requests.")));
  }

  const appeals = await getDocs(query(collection(db, "appeals"), orderBy("createdAt", "desc"), limit(200)));
  const appealsBody = $("#appealsBody"); appealsBody.innerHTML = "";
  if (appeals.empty) appealsBody.append(h("tr", {}, h("td", { colspan: "4", class: "empty" }, "No appeals.")));
  appeals.docs.forEach(d => {
    const a = d.data();
    const act = async action => {
      if (!confirm(`Mark this appeal ${action}ed?`)) return;
      try { await api(`/appeals/${d.id}/${action}`, "POST"); toast("Appeal reviewed"); await Promise.all([loadSafety(), loadLogs()]); }
      catch (e) { toast(e.message, true); }
    };
    appealsBody.append(h("tr", {}, h("td", {}, a.uid), h("td", {}, a.reason), h("td", {}, badge(a.status)),
      h("td", {}, h("div", { class: "acts" },
        h("button", { class: "btn btn-sm", type: "button", onclick: () => act("approve") }, "Approve"),
        h("button", { class: "btn btn-sm btn-warn", type: "button", onclick: () => act("reject") }, "Reject")))));
  });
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
  const returnsBody = $("#adminReturnsBody");
  if (returnsBody) {
    returnsBody.replaceChildren();
    try {
      const verified = await getDocs(query(collection(db, "returns"), where("status", "==", "VERIFIED"), orderBy("verifiedAt", "desc"), limit(200)));
      if (verified.empty) returnsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No verified return records yet.")));
      verified.docs.forEach(document => {
        const record = document.data();
        returnsBody.append(h("tr", {}, h("td", {}, record.postTitle || record.title || document.id),
          h("td", {}, record.ownerId || "-"), h("td", {}, record.finderId || "-"),
          h("td", {}, fmtDate(record.verifiedAt)), h("td", {}, badge(record.status || "VERIFIED"))));
      });
    } catch (error) { returnsBody.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, error.message || "Could not load return history."))); }
  }
  const snap = await getDocs(query(collection(db, "heroes"), orderBy("verifiedReturns", "desc"), limit(200)));
  const body = $("#adminHeroesBody"); body.innerHTML = "";
  if (snap.empty) return body.append(h("tr", {}, h("td", { colspan: "4", class: "empty" }, "No verified Heroes yet.")));
  snap.docs.forEach(d => { const hero = d.data(); body.append(h("tr", {},
    h("td", {}, hero.displayName || hero.uid), h("td", {}, hero.verifiedReturns || 0),
    h("td", {}, hero.monthlyStars || 0), h("td", {}, hero.reputationScore || 100))); });
}
$("#approveReward").addEventListener("click", async () => {
  const uid = $("#heroUid").value.trim();
  if (!uid) return toast("Enter a user UID.", true);
  try { await api(`/rewards/${uid}/approve`, "POST"); toast("Monthly reward approved"); loadLogs(); }
  catch (e) { toast(e.message, true); }
});

// ---------- cities ----------
async function loadCities() {
  cities = (await getDocs(collection(db, "cities"))).docs.map(d => ({ id: d.id, ...d.data() }));
  const sel = $("#cityProvince"), prev = sel.value;
  const provinces = [...new Set([...PROVINCES, ...cities.map(c => c.province)])];
  sel.innerHTML = ""; sel.append(h("option", { value: "" }, "All provinces"));
  provinces.forEach(p => sel.append(h("option", { value: p }, p)));
  sel.value = prev;
  const dl = $("#provList"); dl.innerHTML = ""; provinces.forEach(p => dl.append(h("option", { value: p })));
  renderCities();
}
function renderCities() {
  const prov = $("#cityProvince").value, term = $("#citySearch").value.trim().toLowerCase(), st = $("#cityState").value;
  const body = $("#citiesBody"); body.innerHTML = "";
  const list = cities
    .filter(c => (!prov || c.province === prov) && (!term || c.name.toLowerCase().includes(term)) &&
      (!st || (st === "on") === !!c.enabled))
    .sort((a, b) => (b.enabled - a.enabled) || a.province.localeCompare(b.province) || a.name.localeCompare(b.name));
  if (!list.length) return body.append(h("tr", {}, h("td", { colspan: "5", class: "empty" }, "No cities found. (First time? Run: npm run seed)")));
  list.forEach(c => body.append(h("tr", {},
    h("td", {}, c.name), h("td", {}, c.province), h("td", {}, c.country),
    h("td", {}, badge(c.enabled ? "ENABLED" : "DISABLED")),
    h("td", {}, h("div", { class: "acts" },
      h("button", { class: "btn btn-sm " + (c.enabled ? "btn-warn" : ""), type: "button", onclick: () => toggleCity(c) }, c.enabled ? "Disable" : "Enable"),
      h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => openCityDialog(c) }, "Edit"))))));
}
["#cityProvince", "#cityState"].forEach(s => $(s).addEventListener("change", renderCities));
$("#citySearch").addEventListener("input", renderCities);

async function toggleCity(c) {
  if (!confirm(`${c.enabled ? "Disable" : "Enable"} ${c.name}?`)) return;
  try { await api(`/cities/${c.id}/toggle`, "POST", { enabled: !c.enabled }); toast(`${c.name} ${c.enabled ? "disabled" : "enabled"}`); await Promise.all([loadCities(), loadStats(), loadLogs()]); }
  catch (e) { toast(e.message, true); }
}
const dlg = $("#cityDialog");
function openCityDialog(c) {
  editingCityId = c ? c.id : null;
  $("#cityDialogTitle").textContent = c ? "Edit city" : "Add city";
  $("#cName").value = c?.name || ""; $("#cProvince").value = c?.province || $("#cityProvince").value || "";
  $("#cCountry").value = c?.country || COUNTRY; $("#cityDialogMsg").hidden = true;
  dlg.showModal();
}
$("#addCityBtn").addEventListener("click", () => openCityDialog(null));
$("#cCancel").addEventListener("click", () => dlg.close());
$("#cSave").addEventListener("click", async () => {
  const body = { name: $("#cName").value, province: $("#cProvince").value, country: $("#cCountry").value };
  try {
    if (editingCityId) await api(`/cities/${editingCityId}`, "PUT", body); else await api("/cities", "POST", body);
    dlg.close(); toast("City saved"); await Promise.all([loadCities(), loadLogs()]);
  } catch (e) { notice($("#cityDialogMsg"), e.message, "error"); }
});

// ---------- settings ----------
let countryMap = {};
async function loadSettings() {
  const s = (await getDoc(doc(db, "website_settings", "public"))).data() || {};
  $("#setReg").checked = s.registrationOpen !== false;
  $("#setMaintenance").checked = s.maintenanceMode === true;
  $("#setNote").value = s.announcement || "";
  countryMap = { ...(s.countries || { [COUNTRY]: true }) };
  renderCountries();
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
$("#saveSettings").addEventListener("click", async () => {
  try {
    await api("/settings", "PUT", { registrationOpen: $("#setReg").checked, maintenanceMode: $("#setMaintenance").checked, countries: countryMap, announcement: $("#setNote").value });
    toast("Settings saved"); loadLogs();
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
