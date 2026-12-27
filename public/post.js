import { auth, db, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getProfile, canAccess } from "./auth.js";
import { initLocationVpnGuard } from "./location-guard.js";
import { createShareBar } from "./share-post.js?v=1";
import "./pwa.js";
import "./i18n.js";

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const postId = params.get("id");
const focusMatches = params.get("tab") === "matches" || location.hash === "#matches";
let currentUser = null;
let profile = null;
let loadedPost = null;

function notice(message, type = "info") {
  const box = $("#postMessage");
  if (!box) return;
  if (!message) {
    box.hidden = true;
    return;
  }
  box.className = "alert alert-" + type;
  box.textContent = message;
  box.hidden = false;
}

async function api(path, method = "GET", body) {
  const headers = { "Content-Type": "application/json" };
  if (currentUser) headers.Authorization = "Bearer " + await currentUser.getIdToken();
  const response = await fetch(API_BASE + "/api" + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function text(id, value) {
  const el = $("#" + id);
  if (el) el.textContent = value || "Not provided";
}

function renderStatusBadge(statusRaw) {
  const badge = $("#postStatusBadge");
  if (!badge) return;
  const st = String(statusRaw || "APPROVED").toUpperCase();
  if (st === "RETURNED") {
    badge.className = "badge badge-APPROVED";
    badge.textContent = "RETURNED";
  } else if (st === "PENDING") {
    badge.className = "badge badge-PENDING";
    badge.textContent = "PENDING APPROVAL";
  } else if (st === "REJECTED") {
    badge.className = "badge badge-REJECTED";
    badge.textContent = "REJECTED";
  } else {
    badge.className = "badge badge-APPROVED";
    badge.textContent = "LIVE";
  }
}

async function startChatForPost(targetPostId, triggerBtn = null) {
  if (!currentUser) {
    location.href = "login.html?next=" + encodeURIComponent("post.html?id=" + encodeURIComponent(targetPostId));
    return;
  }
  if (!canAccess(currentUser, profile)) {
    return notice("Your account needs email verification and approval to start a chat.", "warn");
  }
  const prevLabel = triggerBtn?.textContent || "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Opening chat...";
  }
  try {
    const result = await api("/chats", "POST", { postId: targetPostId });
    location.href = "chat.html?chat=" + encodeURIComponent(result.chatId);
  } catch (error) {
    notice(error.message || "Could not start chat.", "error");
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevLabel;
    }
  }
}

async function loadMatches(post) {
  const sec = $("#postMatchesSection");
  const sub = $("#postMatchesSub");
  const list = $("#postMatchesList");
  if (!sec || !sub || !list || !post?.id) return;
  if (String(post.status || "APPROVED").toUpperCase() !== "APPROVED") {
    sec.hidden = false;
    sub.textContent = "Automatic matches appear here once this post is approved and live.";
    list.replaceChildren();
    return;
  }
  if (!post?.isOwner || !canAccess(currentUser, profile)) {
    sec.hidden = true;
    return;
  }
  sec.hidden = false;
  sub.textContent = "Scanning active community reports for matching items...";
  list.replaceChildren();
  try {
    const res = await api("/posts/" + encodeURIComponent(post.id) + "/matches");
    const matches = Array.isArray(res.matches) ? res.matches : [];
    if (!matches.length) {
      sub.textContent = "No close matches found yet. Share this post on WhatsApp or check back later.";
      return;
    }
    sub.textContent = `Found ${matches.length} possible match${matches.length === 1 ? "" : "es"} based on item details and city.`;
    list.replaceChildren(...matches.map(m => {
      const card = document.createElement("article");
      card.className = "post-match-card";

      const tagRow = document.createElement("div");
      tagRow.className = "post-badge-row";
      const typeTag = document.createElement("span");
      typeTag.className = "post-type";
      typeTag.textContent = m.postType || "ITEM";
      tagRow.append(typeTag);
      if (m.score) {
        const scoreTag = document.createElement("small");
        scoreTag.className = "post-match-score";
        scoreTag.textContent = `${Math.min(100, Math.round(Number(m.score)))}% match`;
        tagRow.append(scoreTag);
      }

      const title = document.createElement("h3");
      title.textContent = m.title || "Matching item";
      const meta = document.createElement("p");
      meta.className = "hint";
      meta.textContent = [m.category, m.cityName, m.approximateLocation].filter(Boolean).join(" · ");

      const acts = document.createElement("div");
      acts.className = "acts";
      const viewLink = document.createElement("a");
      viewLink.className = "btn btn-outline btn-sm";
      viewLink.href = "post.html?id=" + encodeURIComponent(m.id);
      viewLink.textContent = "View Item";
      acts.append(viewLink);

      if (!m.isOwner && m.ownerId !== currentUser?.uid) {
        const msgBtn = document.createElement("button");
        msgBtn.type = "button";
        msgBtn.className = "btn btn-sm";
        msgBtn.textContent = m.postType === "FOUND" ? "Message Finder" : "Message Owner";
        msgBtn.addEventListener("click", () => startChatForPost(m.id, msgBtn));
        acts.append(msgBtn);
      }

      card.append(tagRow, title, meta, acts);
      return card;
    }));
    if (focusMatches) {
      sec.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch {
    sub.textContent = "Could not load matches right now. Try refreshing or check Lost & Found.";
  }
}

async function fetchOwnerFallbackPost() {
  if (!currentUser || !postId) return null;
  try {
    const snap = await getDoc(doc(db, "lost_found_posts", postId));
    if (!snap.exists()) return null;
    const data = snap.data() || {};
    if (data.ownerId !== currentUser.uid) return null;
    return {
      id: snap.id,
      ...data,
      isOwner: true,
      photos: []
    };
  } catch {
    return null;
  }
}

async function loadPost() {
  if (!postId) {
    notice("This item link is incomplete.", "error");
    return;
  }
  notice("Loading item details...", "info");
  try {
    let post = null;
    try {
      const result = await api("/public/posts/" + encodeURIComponent(postId));
      post = result.post;
    } catch (err) {
      post = await fetchOwnerFallbackPost();
      if (!post) throw err;
    }
    loadedPost = post;
    notice("", "info");
    $("#postDetails").hidden = false;
    const statusUpper = String(post.status || "APPROVED").toUpperCase();
    const isOwner = Boolean(post.isOwner || (currentUser && post.ownerId === currentUser.uid));

    text("postType", post.postType || "LOST");
    renderStatusBadge(statusUpper);
    text("postTitle", post.title);
    text("postDescription", post.description);
    text("postCategory", post.category);
    text("postColor", post.color);
    text("postBrand", post.brand);
    const distPart = post.district && String(post.district).toLowerCase() !== String(post.cityName || "").toLowerCase()
      ? `Dist. ${post.district}`
      : "";
    const cityParts = [post.cityName, distPart, post.province, post.country].filter(Boolean).join(", ");
    text("postCity", cityParts || "Pakistan");
    text("postArea", post.approximateLocation);
    text("postDate", post.eventDate);
    document.title = `${post.postType || "Item"}: ${post.title || "Details"} - Wapas Mila`;
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) {
      metaDesc.content = `${post.postType || "Item"} ${post.category || ""} in ${post.cityName || "Pakistan"}. View this Wapas Mila item report.`;
    }

    const privateBox = $("#postPrivateBox");
    if (privateBox) {
      if (isOwner && (post.privateLocation || post.verificationNotes)) {
        const lines = [];
        if (post.privateLocation) lines.push(`Private Spot: ${post.privateLocation}`);
        if (post.verificationNotes) lines.push(`Verification Clue: ${post.verificationNotes}`);
        privateBox.textContent = `Visible only to you & Admin — ${lines.join(" · ")}`;
        privateBox.hidden = false;
      } else {
        privateBox.hidden = true;
      }
    }

    const photos = $("#postPhotos");
    photos.replaceChildren();
    (Array.isArray(post.photos) ? post.photos : []).forEach((src, index) => {
      const image = document.createElement("img");
      image.src = src.startsWith("http") ? src : (API_BASE + src);
      image.alt = `${(post.postType || "item").toLowerCase()} ${(post.category || "photo").toLowerCase()} photo ${index + 1}`;
      image.loading = "lazy";
      image.decoding = "async";
      image.onerror = () => image.remove();
      photos.append(image);
    });

    const shareWrap = $("#postShareWrap");
    const shareBarHost = $("#postShareBar");
    if (shareWrap && shareBarHost) {
      shareBarHost.replaceChildren(createShareBar({ ...post, status: statusUpper, id: post.id || postId }, {
        onCopy: ok => {
          if (ok) notice("Message & Wapas Mila link copied! Paste it in any WhatsApp or Facebook group.", "success");
        }
      }));
      shareWrap.hidden = false;
    }

    const startChatBtn = $("#startChat");
    const ownerChatsLink = $("#ownerChatsLink");
    const reportBtn = $("#reportPost");
    const approved = canAccess(currentUser, profile);
    if (isOwner) {
      if (startChatBtn) startChatBtn.hidden = true;
      if (reportBtn) reportBtn.hidden = true;
      if (ownerChatsLink) {
        ownerChatsLink.textContent = statusUpper === "PENDING" ? "Message Admin / Workspace" : "Open My Messages";
        ownerChatsLink.href = statusUpper === "PENDING" ? "workspace.html#support" : "chat.html";
        ownerChatsLink.hidden = false;
      }
    } else {
      if (ownerChatsLink) ownerChatsLink.hidden = true;
      if (startChatBtn) {
        startChatBtn.textContent = post.postType === "FOUND"
          ? "Message Finder"
          : post.postType === "STOLEN"
            ? "Report Sighting"
            : "Message Owner";
        startChatBtn.hidden = statusUpper !== "APPROVED";
      }
      if (reportBtn) reportBtn.hidden = !approved || statusUpper !== "APPROVED";
    }

    void loadMatches(post);
  } catch (error) {
    notice(error.message || "Could not load this item.", "error");
  }
}

onAuthStateChanged(auth, async user => {
  currentUser = user;
  const backLink = $("#postBackLink");
  if (!user) {
    profile = null;
    if (backLink) {
      backLink.href = "lost-found.html";
      backLink.textContent = "← Back to Lost & Found";
    }
    loadPost();
    return;
  }
  try {
    profile = await getProfile(user.uid);
  } catch {
    profile = null;
  }
  if (canAccess(user, profile)) {
    initLocationVpnGuard({ requireLocation: false, allowDismiss: true }).catch(() => {});
  } else if (backLink) {
    backLink.href = "lost-found.html";
    backLink.textContent = "← Back to Lost & Found";
  }
  loadPost();
});

$("#startChat")?.addEventListener("click", ev => {
  if (!loadedPost?.id && !postId) return;
  startChatForPost(loadedPost?.id || postId, ev.currentTarget);
});

function askReportReason() {
  return new Promise(resolve => {
    const dlg = $("#postReportDialog");
    if (!dlg) { resolve(null); return; }
    const input = $("#postReportReason");
    const msgBox = $("#postReportMsg");
    const form = $("#postReportForm");
    const cancelBtn = $("#postReportCancel");
    input.value = "";
    if (msgBox) msgBox.hidden = true;
    const cleanup = () => {
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      dlg.removeEventListener("cancel", onCancel);
    };
    const onCancel = () => { cleanup(); dlg.close(); resolve(null); };
    const onSubmit = ev => {
      ev.preventDefault();
      const val = input.value.trim();
      if (val.length < 5) {
        if (msgBox) { msgBox.className = "alert alert-error"; msgBox.textContent = "Please write at least 5 characters."; msgBox.hidden = false; }
        return;
      }
      cleanup();
      dlg.close();
      resolve(val);
    };
    form.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancel);
    dlg.addEventListener("cancel", onCancel);
    dlg.showModal();
    input.focus();
  });
}

$("#reportPost")?.addEventListener("click", async () => {
  if (!canAccess(currentUser, profile)) return notice("Sign in with an approved account to report a post.", "warn");
  const reason = await askReportReason();
  if (!reason) return;
  try {
    await api("/posts/" + encodeURIComponent(postId) + "/report", "POST", { reason });
    notice("Report submitted for Admin review.", "success");
  } catch (error) {
    notice(error.message, "error");
  }
});
