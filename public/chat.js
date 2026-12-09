import { auth, db, API_BASE, configured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc, collection, query, where, onSnapshot, getDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getProfile, canAccess } from "./auth.js";
import { readProfilePhoto } from "./profile-photos.js";
import "./pwa.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
let currentUser = null, profile = null, activeChat = null;
let chatsUnsubscribe = null, threadUnsubscribe = null, messagesUnsubscribe = null;
let profilePhotoUrl = null, profileLoadToken = 0;

function notice(msg, type = "info") {
  const el = $("#chatMsg"); el.hidden = false; el.className = "alert alert-" + type; el.textContent = msg;
}

async function api(path, method = "POST", body) {
  if (!currentUser) throw new Error("Please sign in first.");
  const token = await currentUser.getIdToken();
  const response = await fetch(API_BASE + "/api" + path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

onAuthStateChanged(auth, async user => {
  chatsUnsubscribe?.();
  messagesUnsubscribe?.();
  threadUnsubscribe?.();
  chatsUnsubscribe = messagesUnsubscribe = threadUnsubscribe = null;
  activeChat = null;
  profileLoadToken++;
  if (profilePhotoUrl) URL.revokeObjectURL(profilePhotoUrl);
  profilePhotoUrl = null;
  $("#chatPartner").hidden = true;
  currentUser = user;
  profile = null;

  const nav = $("#navLinks");
  nav.innerHTML = '<a href="index.html">Home</a><a href="about.html">About</a><a href="lost-found.html">Lost &amp; Found</a><a href="heroes.html">Heroes</a>';
  if (!user) {
    nav.insertAdjacentHTML("beforeend", '<a class="btn btn-outline btn-sm" href="login.html">Login</a>');
    $("#chatList").textContent = "Sign in to see your conversations.";
    if (configured) notice("Sign in with an approved account to use private chat.", "warn");
    else notice("Firebase is not configured yet.", "warn");
    return;
  }

  nav.insertAdjacentHTML("beforeend", '<a href="profile.html">My Account</a>');
  try {
    profile = await getProfile(user.uid);
  } catch (error) {
    notice("Could not load your account. Please refresh and try again.", "error");
    return;
  }

  if (!canAccess(user, profile)) {
    $("#chatList").textContent = "Only approved and verified accounts can use private chat.";
    notice("Only approved and verified users can chat.", "warn");
    return;
  }

  const restrictionUntil = profile.accountRestrictedUntil?.toMillis?.() || 0;
  $("#appealRestriction").hidden = restrictionUntil <= Date.now();

  chatsUnsubscribe = onSnapshot(
    query(collection(db, "chats"), where("participantIds", "array-contains", user.uid)),
    snapshot => renderChats(snapshot.docs.map(chatDoc => ({ id: chatDoc.id, ...chatDoc.data() }))),
    () => {
      $("#chatList").textContent = "Could not load conversations. Check your account and Firestore rules.";
      notice("Chat list could not be loaded.", "error");
    }
  );

  const requestedChat = new URLSearchParams(location.search).get("chat");
  if (requestedChat) openChat(requestedChat);
});

function renderChats(chats) {
  chats.sort((a, b) => (b.lastMessageAt?.toMillis?.() || b.updatedAt?.toMillis?.() || 0)
    - (a.lastMessageAt?.toMillis?.() || a.updatedAt?.toMillis?.() || 0));
  const list = $("#chatList");
  list.replaceChildren();
  if (!chats.length) {
    list.textContent = "No conversations yet. Open an approved Lost & Found post and choose Private chat.";
    return;
  }

  chats.forEach(chat => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-list-item" + (chat.id === activeChat ? " active" : "");
    const title = document.createElement("strong");
    title.textContent = chat.postTitle || "Lost & Found conversation";
    const preview = document.createElement("span");
    preview.textContent = chat.lastMessagePreview || "Conversation started";
    const status = document.createElement("small");
    status.textContent = chat.status === "OPEN" ? "Open" : "Under review";
    button.append(title, preview, status);
    button.addEventListener("click", () => openChat(chat.id, chat));
    list.append(button);
  });
}

async function openChat(chatId, knownChat = null) {
  if (!currentUser || !canAccess(currentUser, profile)) {
    notice("An approved and verified account is required.", "warn");
    return;
  }
  try {
    const chatSnapshot = knownChat ? null : await getDoc(doc(db, "chats", chatId));
    const chat = knownChat || (chatSnapshot?.exists() ? chatSnapshot.data() : null);
    if (!chat || !chat.participantIds?.includes(currentUser.uid)) {
      throw new Error("This conversation is unavailable or you do not have access.");
    }

    activeChat = chatId;
    $("#chatThread").hidden = false;
    $("#chatTitle").textContent = chat.postTitle || "Lost & Found conversation";
    $("#chatSubtitle").textContent = chat.status === "OPEN" ? "Private conversation" : "This conversation is under review.";
      void loadChatPartner(chat);
    $("#confirmReturn").hidden = chat.status !== "OPEN";
    $("#messages").replaceChildren();
    $("#attachmentList").replaceChildren();
    messagesUnsubscribe?.();
    threadUnsubscribe?.();

    let attachmentVersion = null;
    threadUnsubscribe = onSnapshot(doc(db, "chats", chatId), snapshot => {
      if (!snapshot.exists()) {
        notice("This conversation is no longer available.", "error");
        return;
      }
      const current = snapshot.data();
      if (!current.participantIds?.includes(currentUser.uid)) {
        notice("Chat access denied.", "error");
        return;
      }
      $("#chatSubtitle").textContent = current.status === "OPEN" ? "Private conversation" : "This conversation is under review.";
      $("#confirmReturn").hidden = current.status !== "OPEN";
      const nextVersion = current.attachmentsUpdatedAt?.toMillis?.() || 0;
      if (attachmentVersion !== nextVersion) {
        attachmentVersion = nextVersion;
        loadApprovedAttachments(chatId);
      }
    }, () => notice("Could not access this conversation.", "error"));

    messagesUnsubscribe = onSnapshot(
      query(collection(db, "chats", chatId, "messages"), where("status", "in", ["SENT", "PENDING_REVIEW"])),
      snapshot => {
        const messages = snapshot.docs
          .map(messageDoc => ({ id: messageDoc.id, ...messageDoc.data() }))
          .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));
        const box = $("#messages");
        box.replaceChildren();
        messages.forEach(message => {
          const item = document.createElement("div");
          item.className = "message" + (message.senderId === currentUser.uid ? " mine" : "");
          item.textContent = message.status === "PENDING_REVIEW"
            ? "Message held for Admin review."
            : (message.text || "");
          box.append(item);
        });
        box.scrollTop = box.scrollHeight;
      },
      () => notice("Could not load messages. Check that you are a participant.", "error")
    );
    history.replaceState(null, "", "chat.html?chat=" + encodeURIComponent(chatId));
  } catch (error) {
    notice(error.message || "Could not open this conversation.", "error");
  }
}

async function loadChatPartner(chat) {
  const token = ++profileLoadToken;
  const partnerUid = chat.participantIds.find(uid => uid !== currentUser.uid);
  const container = $("#chatPartner");
  const image = $("#chatPartnerPhoto");
  const name = $("#chatPartnerName");
  if (!partnerUid) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  image.hidden = true;
  name.textContent = "Wapas Mila member";
  if (profilePhotoUrl) URL.revokeObjectURL(profilePhotoUrl);
  profilePhotoUrl = null;
  try {
    const snapshot = await getDoc(doc(db, "profile_cards", partnerUid));
    if (token !== profileLoadToken || !snapshot.exists()) return;
    const card = snapshot.data();
    name.textContent = card.displayName || "Wapas Mila member";
    if (!card.photoPath) return;
    const blob = await readProfilePhoto(card.photoPath);
    if (token !== profileLoadToken) return;
    profilePhotoUrl = URL.createObjectURL(blob);
    image.src = profilePhotoUrl;
    image.alt = `${name.textContent}'s profile photo`;
    image.hidden = false;
  } catch (error) {
    if (token === profileLoadToken) {
      console.warn("[Wapas Mila] Chat participant profile could not be loaded.", error?.code || "unknown");
    }
  }
}

async function loadApprovedAttachments(chatId) {
  try {
    const result = await api("/chats/" + encodeURIComponent(chatId) + "/attachments", "GET");
    const box = $("#attachmentList");
    box.replaceChildren();
    result.attachments.forEach(file => {
      const link = document.createElement("a");
      link.href = file.downloadUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.className = "attachment-link";
      link.textContent = file.fileName || "View approved attachment";
      box.append(link);
    });
  } catch (error) {
    notice(error.message || "Could not load approved attachments.", "error");
  }
}

$("#chatForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!activeChat) return notice("Choose a conversation first.", "warn");
  const text = $("#chatText").value.trim();
  if (!text) return;
  const send = event.currentTarget.querySelector('button[type="submit"]');
  send.disabled = true;
  try {
    const result = await api("/chats/" + encodeURIComponent(activeChat) + "/messages", "POST", { text });
    $("#chatText").value = "";
    $("#appealRestriction").hidden = !result.restricted;
    $("#chatText").focus();
  } catch (error) {
    notice(error.message, "error");
    if (/account restricted/i.test(error.message)) $("#appealRestriction").hidden = false;
  } finally {
    send.disabled = false;
  }
});

$("#chatAttachment").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  if (!activeChat) {
    notice("Choose a conversation before attaching a file.", "warn");
    event.target.value = "";
    return;
  }
  if (!["application/pdf","image/jpeg","image/png","image/webp"].includes(file.type)) {
    notice("Only PDF, JPG, PNG and WebP files are allowed.", "error");
    event.target.value = "";
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    notice("Attachments must be 10 MB or smaller.", "error");
    event.target.value = "";
    return;
  }
  try {
    const result = await api("/attachments/upload-url", "POST", {
      chatId: activeChat, contentType: file.type, size: file.size
    });
    const upload = await fetch(result.uploadUrl, {
      method: "PUT", headers: { "Content-Type": file.type }, body: file
    });
    if (!upload.ok) throw new Error("Attachment upload failed.");
    notice("File is private and will be shared only after Admin review.", "success");
  } catch (error) {
    notice(error.message || "Attachment upload failed.", "error");
  } finally {
    event.target.value = "";
  }
});

$("#reportChat").addEventListener("click", async () => {
  if (!activeChat) return;
  const reason = prompt("Explain why you are reporting this conversation.");
  if (!reason) return;
  try {
    await api("/chats/" + encodeURIComponent(activeChat) + "/report", "POST", { reason });
    notice("Report submitted for Admin review.", "success");
  } catch (error) {
    notice(error.message || "Could not submit the report.", "error");
  }
});

$("#confirmReturn").addEventListener("click", async () => {
  if (!activeChat || !currentUser || !canAccess(currentUser, profile)) {
    return notice("Open a conversation with an approved account first.", "warn");
  }
  if (!confirm("Confirm that the item has been safely returned? The other participant must also confirm.")) return;
  try {
    const snapshot = await getDoc(doc(db, "chats", activeChat));
    if (!snapshot.exists()) throw new Error("This conversation is unavailable.");
    const chat = snapshot.data();
    const result = await api(`/returns/${encodeURIComponent(chat.postId)}/confirm`, "POST", { chatId: activeChat });
    notice(result.status === "AWAITING_ADMIN"
      ? "Both parties confirmed. The Admin will review the return."
      : "Your confirmation was saved. Waiting for the other participant.", "success");
  } catch (error) {
    notice(error.message || "Could not confirm the return.", "error");
  }
});

$("#appealRestriction").addEventListener("click", async () => {
  const reason = prompt("Explain why you are appealing the account restriction.");
  if (!reason) return;
  try {
    await api("/appeals", "POST", { reason });
    notice("Appeal submitted for Admin review.", "success");
    $("#appealRestriction").disabled = true;
  } catch (error) {
    notice(error.message || "Could not submit the appeal.", "error");
  }
});
