// Advanced All-in-One Member Workspace. All numbers come from the Worker API / Firestore;
// every restriction (approval, ownership, returned-item privacy) is enforced server-side.
import { auth, db, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc, collection, query, where, orderBy, limit, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import * as A from "./auth.js";
import { readProfilePhoto } from "./profile-photos.js";
import { messageReceipt, toMs } from "./chat-receipts.js";
import "./pwa.js";
import "./i18n.js";

const $ = selector => document.querySelector(selector);
const SECTIONS = {
  dashboard: ["Dashboard", "M3 12 12 3l9 9M5 10v10h5v-6h4v6h5V10"],
  explore: ["Explore Items", "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM21 21l-4.5-4.5"],
  lost: ["Find Lost Items", "M12 9v4M12 17h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"],
  found: ["Report Found Items", "M20 6 9 17l-5-5"],
  posts: ["My Posts", "M4 4h16v16H4zM8 9h8M8 13h8M8 17h5"],
  messages: ["Messages", "M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12Z"],
  notifications: ["Notifications", "M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0"],
  rewards: ["Rewards & Achievements", "m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z"],
  returned: ["Returned Items History", "M9 12l2 2 4-4M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"],
  account: ["My Account", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1.03 1.51 1H21a2 2 0 0 1 0 4h-.09c-.72-.03-1.25.4-1.51 1Z"],
  profile: ["My Profile", "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0"],
  help: ["Help & Support", "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5M12 18h.01"]
};
const BROWSE = { explore: "", lost: "LOST", found: "FOUND" };

let user = null, profile = null, dash = null, currentSection = "";
let postsCache = null, activeChat = null, conversations = [];
let chatUnsubs = [], notifUnsub = null, listTimer = null, chatDoc = null;
const photoUrls = new Map();

// ---------- helpers ----------
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter(child => child != null));
  return node;
}
const dateText = ms => ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "-";
const dayText = ms => ms ? new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" }) : "-";
const empty = text => el("div", { class: "ws-empty", text });

function flash(message, type = "info") {
  const box = $("#flash");
  box.hidden = !message;
  box.className = `ws-msg ${type === "error" ? "error" : ""}`;
  box.textContent = message || "";
}

async function api(path, method = "GET", body) {
  const token = await user.getIdToken();
  const response = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || "Request failed"), { status: response.status });
  }
  return response;
}
const apiJson = async (...args) => (await api(...args)).json();

// Photos behind authorization cannot use <img src>, so fetch them with the token as a blob.
async function authorizedImage(path, key) {
  if (photoUrls.has(key)) return photoUrls.get(key);
  const blob = await (await api(path)).blob();
  const url = URL.createObjectURL(blob);
  photoUrls.set(key, url);
  return url;
}

function avatar(node, name, photoPath) {
  node.textContent = (name || "?").trim().charAt(0).toUpperCase();
  if (!photoPath) return;
  const key = `avatar:${photoPath}`;
  const apply = url => { node.textContent = ""; node.append(el("img", { src: url, alt: "", style: "width:100%;height:100%;object-fit:cover" })); };
  if (photoUrls.has(key)) { apply(photoUrls.get(key)); return; }
  readProfilePhoto(photoPath).then(blob => {
    const url = URL.createObjectURL(blob);
    photoUrls.set(key, url);
    apply(url);
  }).catch(() => {});
}

function stat(value, label, href) {
  return el(href ? "a" : "div", { class: "ws-card ws-stat", ...(href ? { href, style: "text-decoration:none;color:inherit" } : {}) },
    el("b", { text: String(value ?? 0) }), el("span", { text: label }));
}

function itemCard(item, { href, imageNode, tags = [], footerNode = null } = {}) {
  const media = imageNode || el("div", { class: "ph", text: item.postType === "FOUND" ? "Found" : "Lost" });
  return el(href ? "a" : "div", { class: "ws-item", ...(href ? { href } : {}) }, media,
    el("div", {}, el("div", {}, ...tags.map(tag => el("span", { class: `ws-tag ${tag}`, text: tag, style: "margin-right:6px" }))),
      el("b", { text: item.title || "Untitled" }),
      el("small", { text: [item.category, item.cityName].filter(Boolean).join(" · ") }),
      footerNode));
}

function publicImage(item) {
  return item.photoCount > 0 || item.photoUrl
    ? el("img", { src: item.photoUrl || `${API_BASE}/api/public/posts/${encodeURIComponent(item.id)}/photos/0`, alt: "", loading: "lazy" })
    : null;
}

// ---------- navigation ----------
function buildNav() {
  const nav = $("#nav");
  nav.replaceChildren();
  for (const [key, [label, path]] of Object.entries(SECTIONS)) {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
    shape.setAttribute("d", path);
    icon.append(shape);
    const link = el("a", { href: `#${key}`, "data-key": key }, icon, el("span", { text: label }));
    if (key === "messages" || key === "notifications") link.append(el("span", { class: "ws-pill", id: `pill-${key}`, hidden: true, text: "0" }));
    nav.append(link);
  }
  const out = el("button", { class: "ws-logout", type: "button", onclick: async () => { await A.logout(); location.href = "login.html"; } },
    (() => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"); s.append(p); return s; })(),
    el("span", { text: "Logout" }));
  nav.append(out);
}

function setPill(id, count) {
  const pill = $(`#${id}`);
  if (!pill) return;
  pill.hidden = !count;
  pill.textContent = count > 99 ? "99+" : String(count);
}

function route() {
  const key = (location.hash || "#dashboard").slice(1);
  show(SECTIONS[key] ? key : "dashboard");
}

function show(key) {
  currentSection = key;
  document.querySelectorAll(".ws-section").forEach(section => { section.hidden = section.id !== `sec-${BROWSE[key] !== undefined ? "explore" : key}`; });
  document.querySelectorAll("#nav a").forEach(link => { if (link.dataset.key === key) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current"); });
  $("#ws").classList.remove("open");
  flash("");
  document.title = `${SECTIONS[key][0]} - Wapas Mila`;
  if (key === "dashboard") renderDashboard();
  else if (key in BROWSE) renderBrowse(key);
  else if (key === "messages") renderMessages();
  else if (key === "posts") renderPosts();
  else if (key === "returned") renderReturned($("#returnedHistoryGrid"));
  else if (key === "notifications") renderNotifications();
  else if (key === "rewards") renderRewards();
  else if (key === "account") renderAccount();
  else if (key === "profile") renderProfile();
}

// ---------- dashboard ----------
async function loadDashboard() {
  dash = await apiJson("/me/dashboard");
  setPill("pill-messages", dash.stats.unreadMessages);
  conversations = dash.conversations;
}

function renderDashboard() {
  const name = dash.profile.fullName.split(" ")[0] || "member";
  $("#welcome").textContent = `Welcome back, ${name}`;
  $("#approvalLine").textContent = `Account status: Approved${dash.profile.approvedAt ? ` on ${dayText(dash.profile.approvedAt)}` : ""} · ${dash.profile.cityName || "your city"}`;
  const stats = $("#stats");
  stats.replaceChildren(
    stat(dash.stats.totalLostPosts ?? 0, "Total Lost Posts", "#lost"),
    stat(dash.stats.totalFoundPosts ?? 0, "Total Found Posts", "#found"),
    stat(dash.stats.activePosts ?? 0, "Active Posts", "#posts"),
    stat(dash.stats.returnedItems ?? 0, "Returned Items", "#returned"),
    stat(dash.stats.pendingRequests ?? 0, "Pending Requests", "#posts"),
    stat(dash.stats.unreadMessages ?? 0, "Unread Messages", "#messages"),
    stat(dash.stats.rewardsEarned ?? 0, "Rewards Earned", "#rewards")
  );
  const activity = $("#activity");
  activity.replaceChildren(...(dash.activity.length ? dash.activity.map(entry =>
    el("li", {}, el("div", {}, entry.href ? el("a", { href: entry.href, text: entry.title }) : el("b", { text: entry.title }),
      el("small", { text: `${entry.detail ? entry.detail + " · " : ""}${dateText(entry.at)}` })))) : [el("li", {}, empty("No activity yet."))]));
  const gallery = $("#gallery");
  gallery.replaceChildren(...(dash.gallery.length ? dash.gallery.map(item =>
    itemCard(item, { href: `post.html?id=${encodeURIComponent(item.id)}`, imageNode: publicImage(item), tags: [item.postType] }))
    : [empty("No approved items right now.")]));
  const preview = $("#chatPreview");
  preview.replaceChildren(...(dash.conversations.length ? dash.conversations.map(chat => {
    const face = el("span", { class: "ws-avatar" });
    avatar(face, chat.displayName, chat.photoPath);
    return el("li", {}, face, el("div", { style: "min-width:0;flex:1" }, el("b", { text: chat.displayName }),
      el("small", { text: chat.lastMessagePreview })),
      chat.unread ? el("span", { class: "ws-pill", text: String(chat.unread) }) : null);
  }) : [el("li", {}, empty("No conversations yet."))]));
}

// ---------- explore / lost / found ----------
async function renderBrowse(key) {
  $("#browseTitle").textContent = SECTIONS[key][0];
  $("#browseSub").textContent = key === "explore"
    ? "Approved Lost & Found reports from community members."
    : key === "lost"
      ? "Browse approved lost item reports or report something you lost."
      : "Browse approved found item reports or report an item you found.";
  const grid = $("#browseGrid");
  if (!postsCache) {
    grid.replaceChildren(empty("Loading items..."));
    try { postsCache = (await apiJson("/public/posts")).posts; }
    catch (error) { grid.replaceChildren(empty(error.message)); return; }
    const categories = [...new Set(postsCache.map(post => post.category).filter(Boolean))].sort();
    const cities = [...new Set(postsCache.map(post => post.cityName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    $("#cityFilter").replaceChildren(el("option", { value: "", text: "All cities" }), ...cities.map(c => el("option", { value: c, text: c })));
    $("#browseCategory").replaceChildren(el("option", { value: "", text: "All categories" }), ...categories.map(c => el("option", { value: c, text: c })));
  }
  const needle = $("#browseQuery").value.trim().toLowerCase();
  const category = $("#browseCategory").value, city = $("#cityFilter").value;
  const rows = postsCache.filter(post =>
    (!BROWSE[key] || post.postType === BROWSE[key]) && (!category || post.category === category)
    && (!city || post.cityName === city)
    && (!needle || [post.title, post.color, post.category, post.cityName, post.brand].join(" ").toLowerCase().includes(needle)));
  grid.replaceChildren(...(rows.length ? rows.map(post =>
    itemCard(post, { href: `post.html?id=${encodeURIComponent(post.id)}`, imageNode: publicImage(post), tags: [post.postType] }))
    : [empty("No matching items.")]));
}

// ---------- messages ----------
function stopChat() { chatUnsubs.forEach(stop => stop()); chatUnsubs = []; chatDoc = null; }

async function refreshConversations() {
  try {
    conversations = (await apiJson("/me/chats")).conversations;
    setPill("pill-messages", conversations.reduce((sum, chat) => sum + chat.unread, 0));
    if (currentSection === "messages") drawConversationList();
  } catch { /* keep the previous list */ }
}

function drawConversationList() {
  const list = $("#chatList");
  list.replaceChildren(...(conversations.length ? conversations.map(chat => {
    const face = el("span", { class: "ws-avatar" });
    avatar(face, chat.displayName, chat.photoPath);
    return el("button", { class: "chat-row", type: "button", "aria-current": activeChat?.chatId === chat.chatId ? "true" : null,
      onclick: () => openChat(chat) }, face,
      el("span", { class: "t" }, el("b", { text: chat.displayName }), el("small", { text: chat.postTitle }), el("small", { text: chat.lastMessagePreview })),
      chat.unread ? el("span", { class: "ws-pill", text: String(chat.unread) }) : null);
  }) : [empty("No conversations yet. Open an approved item and choose Private chat.")]));
}

async function renderMessages() {
  drawConversationList();
  await refreshConversations();
  const wanted = new URLSearchParams(location.search).get("chat");
  if (wanted && !activeChat) { const match = conversations.find(chat => chat.chatId === wanted); if (match) openChat(match); }
}

function openChat(chat) {
  stopChat();
  activeChat = chat;
  $("#chat").dataset.open = "true";
  $("#chatEmpty").hidden = true;
  const box = $("#chatBox");
  box.hidden = false;
  box.style.display = "flex";
  $("#chatName").textContent = chat.displayName;
  $("#chatSub").textContent = chat.postTitle;
  avatar($("#chatAvatar"), chat.displayName, chat.photoPath);
  $("#blockBtn").textContent = chat.blockedByMe ? "Unblock" : "Block";
  drawConversationList();
  let latestMessages = [];
  const paint = () => {
    const holder = $("#chatMsgs");
    holder.replaceChildren(...latestMessages.map(message => {
      const mine = message.senderId === user.uid;
      const receipt = mine && chatDoc ? messageReceipt(message, user.uid, chatDoc) : null;
      const label = { SENT: "Sent", DELIVERED: "Delivered", READ: "Read" }[receipt] || "";
      return el("div", { class: `bubble${mine ? " me" : ""}` },
        message.status === "PENDING_REVIEW" ? "This message is waiting for Admin review." : (message.text || ""),
        el("small", { text: `${dateText(toMs(message.createdAt))}${label ? " · " + label : ""}` }));
    }));
    holder.scrollTop = holder.scrollHeight;
    const note = $("#chatNote");
    const closed = chatDoc && chatDoc.status !== "OPEN";
    note.hidden = !(closed || activeChat.blockedByMe);
    note.textContent = activeChat.blockedByMe ? "You blocked this member. Unblock to message again." : "This conversation is under review.";
    $("#chatInput").disabled = $("#chatSend").disabled = Boolean(closed || activeChat.blockedByMe);
  };
  const markRead = () => api(`/chats/${encodeURIComponent(chat.chatId)}/read`, "POST", {}).then(refreshConversations).catch(() => {});
  chatUnsubs.push(onSnapshot(doc(db, "chats", chat.chatId), snapshot => { chatDoc = snapshot.data() || null; paint(); },
    () => flash("Could not load this conversation.", "error")));
  chatUnsubs.push(onSnapshot(query(collection(db, "chats", chat.chatId, "messages"), where("status", "in", ["SENT", "PENDING_REVIEW"])),
    snapshot => {
      latestMessages = snapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
      paint();
      if (latestMessages.some(message => message.senderId !== user.uid)) markRead();
    }, () => flash("Could not load messages.", "error")));
  markRead();
}

$("#chatForm").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("#chatInput"), text = input.value.trim();
  if (!text || !activeChat) return;
  $("#chatSend").disabled = true;
  try {
    await api(`/chats/${encodeURIComponent(activeChat.chatId)}/messages`, "POST", { text });
    input.value = "";
    flash("");
  } catch (error) {
    flash(error.message, "error");
  } finally {
    $("#chatSend").disabled = false;
    input.focus();
  }
});
$("#chatBack").addEventListener("click", () => { $("#chat").dataset.open = "false"; });
$("#blockBtn").addEventListener("click", async () => {
  if (!activeChat) return;
  const block = !activeChat.blockedByMe;
  if (block && !confirm("Block this member? Neither of you will be able to message the other.")) return;
  try {
    await api(`/chats/${encodeURIComponent(activeChat.chatId)}/block`, "POST", { blocked: block });
    activeChat.blockedByMe = block;
    $("#blockBtn").textContent = block ? "Unblock" : "Block";
    $("#chatNote").hidden = !block;
    $("#chatNote").textContent = "You blocked this member. Unblock to message again.";
    $("#chatInput").disabled = $("#chatSend").disabled = block;
    refreshConversations();
  } catch (error) { flash(error.message, "error"); }
});
$("#reportBtn").addEventListener("click", async () => {
  if (!activeChat) return;
  const reason = prompt("Tell the Admin team what is wrong with this conversation:");
  if (!reason || reason.trim().length < 5) return;
  try {
    await api(`/chats/${encodeURIComponent(activeChat.chatId)}/report`, "POST", { reason: reason.trim() });
    flash("Thank you. The Admin team will review your report.");
  } catch (error) { flash(error.message, "error"); }
});

// ---------- my posts + edit/close/delete + returned history ----------
let postsView = "active";
function setPostsView(view) {
  postsView = view;
  $("#tabActive").setAttribute("aria-pressed", String(view === "active"));
  $("#tabReturned").setAttribute("aria-pressed", String(view === "returned"));
  $("#postsGrid").hidden = view !== "active";
  $("#returnedGrid").hidden = view !== "returned";
  if (view === "returned") renderReturned($("#returnedGrid"));
}
$("#tabActive").addEventListener("click", () => setPostsView("active"));
$("#tabReturned").addEventListener("click", () => setPostsView("returned"));

function openEditPostDialog(post) {
  $("#epId").value = post.id;
  $("#epType").value = post.postType || "LOST";
  $("#epCategory").value = post.category || "Other";
  $("#epTitle").value = post.title || "";
  $("#epDate").value = post.eventDate || new Date().toISOString().slice(0, 10);
  $("#epBrand").value = post.brand || "";
  $("#epColor").value = post.color || "";
  $("#epCity").value = post.cityName || "";
  $("#epProvince").value = post.province || "";
  $("#epArea").value = post.approximateLocation || "";
  $("#epDesc").value = post.description || "";
  $("#editPostDialog").showModal();
}

$("#epCancelBtn")?.addEventListener("click", () => $("#editPostDialog").close());
$("#editPostForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const id = $("#epId").value;
  const saveBtn = $("#epSaveBtn");
  saveBtn.disabled = true;
  try {
    await apiJson(`/posts/${encodeURIComponent(id)}`, "PUT", {
      postType: $("#epType").value,
      category: $("#epCategory").value,
      title: $("#epTitle").value.trim(),
      eventDate: $("#epDate").value,
      brand: $("#epBrand").value.trim(),
      color: $("#epColor").value.trim(),
      cityName: $("#epCity").value.trim(),
      province: $("#epProvince").value.trim(),
      approximateLocation: $("#epArea").value.trim(),
      description: $("#epDesc").value.trim()
    });
    $("#editPostDialog").close();
    flash("Post updated.");
    postsCache = null;
    await loadDashboard();
    renderPosts();
  } catch (error) {
    flash(error.message, "error");
  } finally {
    saveBtn.disabled = false;
  }
});

function renderPosts() {
  setPostsView(postsView);
  const grid = $("#postsGrid");
  grid.replaceChildren(empty("Loading your posts..."));
  const stop = onSnapshot(query(collection(db, "lost_found_posts"), where("ownerId", "==", user.uid)), snapshot => {
    const posts = snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
      .filter(post => post.status !== "RETURNED")
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    grid.replaceChildren(...(posts.length ? posts.map(post => {
      const actions = el("div", { class: "ws-post-actions" });
      if (post.status === "APPROVED") {
        actions.append(el("a", { class: "wbtn ghost small", href: `post.html?id=${encodeURIComponent(post.id)}`, text: "View & Matches" }));
      }
      if (post.status !== "REMOVED") {
        actions.append(
          el("button", { class: "wbtn ghost small", type: "button", text: "Edit", onclick: () => openEditPostDialog(post) }),
          el("button", {
            class: "wbtn ghost small", type: "button", text: "Close",
            onclick: async () => {
              if (!confirm("Close this listing so it no longer shows publicly?")) return;
              try {
                await apiJson(`/posts/${encodeURIComponent(post.id)}/close`, "POST", { reason: "OWNER_CLOSED" });
                flash("Post closed.");
                postsCache = null;
                await loadDashboard();
                renderPosts();
              } catch (err) { flash(err.message, "error"); }
            }
          }),
          el("button", {
            class: "wbtn danger small", type: "button", text: "Delete",
            onclick: async () => {
              if (!confirm("Remove this post permanently from listings?")) return;
              try {
                await apiJson(`/posts/${encodeURIComponent(post.id)}`, "DELETE");
                flash("Post removed.");
                postsCache = null;
                await loadDashboard();
                renderPosts();
              } catch (err) { flash(err.message, "error"); }
            }
          })
        );
      }
      return itemCard(post, {
        imageNode: post.status === "APPROVED" ? publicImage(post) : null,
        tags: [post.postType, post.status],
        footerNode: actions
      });
    }) : [empty("You have no posts yet. Use the buttons above to report an item.")]));
    stop();
  }, () => grid.replaceChildren(empty("Could not load your posts.")));
}

async function renderReturned(targetGrid = $("#returnedGrid")) {
  targetGrid.replaceChildren(empty("Loading your returned items..."));
  try {
    const { items } = await apiJson("/me/returned-items");
    targetGrid.replaceChildren(...(items.length ? items.map(item => {
      const media = el("div", { class: "ph", text: "Returned" });
      if (item.photoCount > 0) {
        authorizedImage(`/me/returned-items/${encodeURIComponent(item.id)}/photos/0`, `ret:${item.id}`)
          .then(url => media.replaceWith(el("img", { src: url, alt: "" }))).catch(() => {});
      }
      const card = itemCard(item, { imageNode: media, tags: ["RETURNED", item.postType] });
      card.lastChild.append(
        el("small", { text: `Returned ${dayText(item.returnedAt)}` }),
        el("small", { text: `${item.role === "OWNER" ? "Returned to you by" : "You returned it to"} ${item.counterpartName}` }),
        item.description ? el("small", { text: item.description }) : null,
        item.certificateId ? el("a", { href: `certificate.html?id=${encodeURIComponent(item.certificateId)}`, text: "View certificate" }) : null);
      return card;
    }) : [empty("No returned items yet. Verified returns will appear here, privately.")]));
  } catch (error) { targetGrid.replaceChildren(empty(error.message)); }
}

// ---------- notifications ----------
function startNotifications() {
  notifUnsub?.();
  notifUnsub = onSnapshot(query(collection(db, "notifications"), where("uid", "==", user.uid), orderBy("createdAt", "desc"), limit(50)),
    snapshot => {
      const items = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
      const unread = items.filter(item => !item.read).length;
      $("#bellCount").hidden = !unread;
      $("#bellCount").textContent = String(unread);
      setPill("pill-notifications", unread);
      renderNotificationList(items);
    }, () => {});
}
let notificationItems = [];
function renderNotificationList(items) {
  notificationItems = items;
  const list = $("#notifList");
  list.replaceChildren(...(items.length ? items.map(item => el("li", {},
    el("div", { style: "flex:1" }, el("b", { text: `${item.read ? "" : "New · "}${item.title || "Update"}` }),
      el("small", { text: item.message || "" }), el("small", { text: dateText(toMs(item.createdAt)) })),
    item.read ? null : el("button", { class: "wbtn ghost small", type: "button", text: "Mark read", onclick: () => markRead(item.id) })))
    : [el("li", {}, empty("No notifications yet."))]));
}
const markRead = id => api(`/notifications/${encodeURIComponent(id)}/read`, "POST", {}).catch(error => flash(error.message, "error"));
const renderNotifications = () => renderNotificationList(notificationItems);
$("#readAll").addEventListener("click", async () => { for (const item of notificationItems.filter(n => !n.read)) await markRead(item.id); });
$("#bellBtn").addEventListener("click", () => { location.hash = "#notifications"; });

// ---------- rewards ----------
async function renderRewards() {
  try {
    const rewards = await apiJson("/me/rewards");
    $("#rewardStats").replaceChildren(
      stat(rewards.monthlyStars, "Stars this month"), stat(rewards.verifiedReturns, "Verified returns"),
      stat(rewards.heroBadge ? "Hero" : "Not yet", "Hero badge"), stat(rewards.starsToNextReward, "Stars to next reward"));
    $("#prizeList").replaceChildren(...(rewards.prizes.length ? rewards.prizes.map(prize =>
      el("li", {}, el("div", {}, el("b", { text: `Reward approved${prize.month ? " for " + prize.month : ""}` }), el("small", { text: `${prize.stars} stars · ${dayText(prize.approvedAt)}` }))))
      : [el("li", {}, empty("No prizes yet. Earn ten stars in a month to qualify."))]));
    $("#starList").replaceChildren(...(rewards.history.length ? rewards.history.map(entry =>
      el("li", {}, el("div", {}, el("b", { text: `+${entry.stars} star for a verified return` }), el("small", { text: dayText(entry.at) }))))
      : [el("li", {}, empty("Stars appear here after the Admin verifies a return."))]));
  } catch (error) { flash(error.message, "error"); }
}

// ---------- my account ----------
let citiesLoaded = false;
async function renderAccount() {
  const info = dash.profile;
  $("#accFullName").value = info.fullName || "";
  $("#accAlias").value = info.publicAlias || "";
  $("#accEmail").value = info.email || user.email || "";
  $("#accMobile").value = info.mobile || profile.mobile || "-";
  $("#accStatus").value = `Approved & Verified`;
  $("#accProvider").value = (info.provider || profile.provider) === "google" ? "Google" : "Email & Password";
  $("#accJoined").value = dayText(info.memberSince);
  const citySel = $("#accCity");
  if (!citiesLoaded) {
    try {
      const enabled = (await A.loadCities()).filter(c => c.enabled);
      citySel.replaceChildren(...enabled.map(c => el("option", { value: c.id, text: `${c.name}, ${c.province}` })));
      citiesLoaded = true;
    } catch {
      citySel.replaceChildren(el("option", { value: info.cityId || "", text: info.cityName || "Current city" }));
    }
  }
  if (info.cityId) citySel.value = info.cityId;
}

$("#accountForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const btn = $("#accSaveBtn");
  btn.disabled = true;
  try {
    await apiJson("/account/profile", "POST", {
      fullName: $("#accFullName").value.trim(),
      publicAlias: $("#accAlias").value.trim(),
      cityId: $("#accCity").value || undefined
    });
    await loadDashboard();
    avatar($("#topAvatar"), dash.profile.fullName, dash.profile.photoPath);
    flash("Account details updated.");
  } catch (error) {
    flash(error.message, "error");
  } finally {
    btn.disabled = false;
  }
});

$("#accResetPwBtn")?.addEventListener("click", async () => {
  if (!user?.email) return;
  try {
    await A.resetPassword(user.email);
    flash("Password reset link sent to your email.");
  } catch (error) {
    flash(A.friendlyError(error), "error");
  }
});

// ---------- profile ----------
function renderProfile() {
  const info = dash.profile;
  const face = el("span", { class: "ws-avatar", style: "width:72px;height:72px;font-size:1.6rem" });
  avatar(face, info.fullName, info.photoPath);
  const row = (label, value) => el("li", {}, el("div", {}, el("small", { text: label }), el("b", { text: value || "-" })));
  $("#profileCard").replaceChildren(face, el("ul", { class: "ws-list" },
    row("Name", info.fullName),
    row("Display Alias", info.publicAlias || "Uses first name"),
    row("Email", info.email),
    row("Mobile", info.mobile || profile.mobile || "-"),
    row("City", [info.cityName, info.province, info.country].filter(Boolean).join(", ")),
    row("Account status", "Approved"),
    row("Member since", dayText(info.memberSince))));
}

// ---------- shell wiring ----------
$("#menuBtn").addEventListener("click", () => $("#ws").classList.toggle("open"));
$("#scrim").addEventListener("click", () => $("#ws").classList.remove("open"));
$("#searchForm").addEventListener("submit", event => {
  event.preventDefault();
  $("#browseQuery").value = $("#globalSearch").value;
  if (location.hash === "#explore") renderBrowse("explore"); else location.hash = "#explore";
});
for (const id of ["browseQuery", "browseCategory", "cityFilter"]) {
  $(`#${id}`).addEventListener("input", () => { if (currentSection in BROWSE) renderBrowse(currentSection); });
}
window.addEventListener("hashchange", () => { stopChat(); activeChat = null; $("#chatBox").style.display = "none"; $("#chatEmpty").hidden = false; route(); });

$("#wsContactForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const btn = $("#wsContactBtn");
  const category = $("#wsContactCategory")?.value || "Member Support";
  const subject = $("#wsContactSubject")?.value.trim() || "";
  const message = $("#wsContactMessage")?.value.trim() || "";
  if (subject.length < 3 || message.length < 10) {
    return flash("Please enter a subject (3+ characters) and message (10+ characters).", "error");
  }
  btn.disabled = true;
  try {
    await apiJson("/contact", "POST", { category, subject, message });
    $("#wsContactForm").reset();
    flash("Your message has been sent to Salman Ghani. We will reply shortly.");
  } catch (error) {
    flash(error.message || "Could not send message.", "error");
  } finally {
    btn.disabled = false;
  }
});

async function start() {
  const stored = await A.getProfile(user.uid);
  if (!stored) { location.href = "signup.html?complete=1"; return; }
  if (stored.status === "PENDING") { location.href = "pending.html"; return; }
  if (stored.status !== "APPROVED") { await A.logout(); location.href = "login.html"; return; }
  if (!user.emailVerified) { location.href = "profile.html"; return; }
  profile = stored;
  await loadDashboard();
  buildNav();
  $("#topAvatar").textContent = "";
  avatar($("#topAvatar"), dash.profile.fullName, dash.profile.photoPath);
  const waWrap = $("#wsWhatsappWrap");
  const waBtn = $("#wsWhatsappBtn");
  if (waWrap && waBtn) {
    const text = `Assalam-o-Alaikum Salman Ghani, I am ${dash.profile.fullName || "Member"} (${user.email || ""}) from Wapas Mila.`;
    waBtn.href = `https://wa.me/923017088369?text=${encodeURIComponent(text)}`;
    waBtn.textContent = "WhatsApp Direct (+923017088369)";
    waWrap.hidden = false;
  }
  startNotifications();
  $("#loading").hidden = true;
  $("#ws").hidden = false;
  route();
  listTimer = setInterval(() => { if (!document.hidden) refreshConversations(); }, 20000);
}

onAuthStateChanged(auth, async signedIn => {
  if (!signedIn) { location.href = "login.html"; return; }
  user = signedIn;
  try { await start(); }
  catch (error) {
    $("#loading").textContent = error.status === 403
      ? "Your account is not approved for the member workspace yet."
      : "Could not open your workspace. Please refresh the page.";
  }
});
