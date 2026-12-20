import { auth, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getProfile, canAccess } from "./auth.js";
import { initLocationVpnGuard } from "./location-guard.js";
import { createShareBar } from "./share-post.js?v=1";
import "./pwa.js";
import "./i18n.js";

const $ = selector => document.querySelector(selector);
const postId = new URLSearchParams(location.search).get("id");
let currentUser = null;
let profile = null;

function notice(message, type = "info") {
  const box = $("#postMessage");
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
  $("#" + id).textContent = value || "Not provided";
}

async function loadPost() {
  if (!postId) return notice("This item link is incomplete.", "error");
  try {
    const result = await api("/public/posts/" + encodeURIComponent(postId));
    const post = result.post;
    $("#postDetails").hidden = false;
    text("postType", post.postType);
    text("postTitle", post.title);
    text("postDescription", post.description);
    text("postCategory", post.category);
    text("postColor", post.color);
    text("postBrand", post.brand);
    text("postCity", `${post.cityName}, ${post.province}, ${post.country}`);
    text("postArea", post.approximateLocation);
    text("postDate", post.eventDate);
    document.title = `${post.postType}: ${post.title} - Wapas Mila`;
    document.querySelector('meta[name="description"]').content =
      `${post.postType} ${post.category} in ${post.cityName}. View this public Wapas Mila item report.`;

    const photos = $("#postPhotos");
    photos.replaceChildren();
    (Array.isArray(post.photos) ? post.photos : []).forEach((src, index) => {
      const image = document.createElement("img");
      image.src = API_BASE + src;
      image.alt = `${post.postType.toLowerCase()} ${post.category.toLowerCase()} photo ${index + 1}`;
      image.loading = "lazy";
      image.decoding = "async";
      photos.append(image);
    });

    const shareWrap = $("#postShareWrap");
    const shareBarHost = $("#postShareBar");
    if (shareWrap && shareBarHost) {
      shareBarHost.replaceChildren(createShareBar({ ...post, status: post.status || "APPROVED", id: post.id || postId }, {
        onCopy: ok => {
          if (ok) notice("Message & Wapas Mila link copied! Paste it in any WhatsApp or Facebook group.", "success");
        }
      }));
      shareWrap.hidden = false;
    }
    $("#startChat").hidden = !canAccess(currentUser, profile);
    $("#reportPost").hidden = !canAccess(currentUser, profile);
  } catch (error) {
    notice(error.message || "Could not load this item.", "error");
  }
}

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (!user) {
    location.href = "login.html?next=" + encodeURIComponent("post.html" + location.search);
    return;
  }
  try {
    profile = await getProfile(user.uid);
  } catch {
    profile = null;
    notice("Could not verify your account. Refresh and try again before starting a chat.", "error");
    return;
  }
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  if (profile.status === "PENDING" || profile.status === "BLOCKED") { location.replace("pending.html"); return; }
  if (!canAccess(user, profile)) { location.href = "profile.html"; return; }
  initLocationVpnGuard({ requireLocation: false, allowDismiss: true }).catch(() => {});
  $("#startChat").hidden = false;
  $("#reportPost").hidden = false;
  loadPost();
});

$("#startChat").addEventListener("click", async () => {
  if (!canAccess(currentUser, profile)) return notice("Sign in with an approved account to start a chat.", "warn");
  try {
    const result = await api("/chats", "POST", { postId });
    location.href = "chat.html?chat=" + encodeURIComponent(result.chatId);
  } catch (error) {
    notice(error.message, "error");
  }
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

$("#reportPost").addEventListener("click", async () => {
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
