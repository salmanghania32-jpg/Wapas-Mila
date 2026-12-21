import { auth, db, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc, collection, query, where, onSnapshot, getDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getProfile, canAccess, logout } from "./auth.js";
import { readProfilePhoto } from "./profile-photos.js?v=2";
import { messageReceipt, toMs, unreadCount } from "./chat-receipts.js";
import { initLocationVpnGuard } from "./location-guard.js";
import "./pwa.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
let currentUser = null, profile = null, activeChat = null, latestChatDoc = null;
let activeChatBlocked = false;
let chatsUnsubscribe = null, threadUnsubscribe = null, messagesUnsubscribe = null;
let profilePhotoUrl = null, profileLoadToken = 0;

function notice(msg, type = "info") {
  const el = $("#chatMsg");
  if (!el) return;
  el.hidden = !msg;
  el.className = "alert alert-" + type;
  el.textContent = msg || "";
}

function fmtShortTime(ms) {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function fmtDateTime(ms) {
  if (!ms) return "";
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function chatConfirm({ title = "Confirm Action", text, okText = "Confirm", danger = false }) {
  return new Promise(resolve => {
    const dlg = $("#chatConfirmDialog");
    if (!dlg) { resolve(false); return; }
    $("#chatConfirmTitle").textContent = title;
    $("#chatConfirmText").textContent = text;
    const okBtn = $("#chatConfirmOk");
    const cancelBtn = $("#chatConfirmCancel");
    okBtn.textContent = okText;
    okBtn.className = "btn btn-sm " + (danger ? "btn-danger" : "");
    const cleanup = () => {
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      dlg.removeEventListener("cancel", onCancel);
    };
    const onOk = () => { cleanup(); dlg.close(); resolve(true); };
    const onCancel = () => { cleanup(); dlg.close(); resolve(false); };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    dlg.addEventListener("cancel", onCancel);
    dlg.showModal();
  });
}

function chatPrompt({ title = "Provide Details", hint = "", minLength = 5, submitText = "Submit" }) {
  return new Promise(resolve => {
    const dlg = $("#chatPromptDialog");
    if (!dlg) { resolve(null); return; }
    $("#chatPromptTitle").textContent = title;
    $("#chatPromptHint").textContent = hint;
    const input = $("#chatPromptInput");
    input.value = "";
    input.minLength = minLength;
    $("#chatPromptSubmit").textContent = submitText;
    const form = $("#chatPromptForm");
    const cancelBtn = $("#chatPromptCancel");
    const cleanup = () => {
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      dlg.removeEventListener("cancel", onCancel);
    };
    const onCancel = () => { cleanup(); dlg.close(); resolve(null); };
    const onSubmit = ev => {
      ev.preventDefault();
      const val = input.value.trim();
      if (val.length < minLength) {
        notice(`Please enter at least ${minLength} characters.`, "error");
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

async function api(path, method = "POST", body) {
  if (!currentUser) throw new Error("Please sign in first.");
  const token = await currentUser.getIdToken();
  const response = await fetch(API_BASE + "/api" + path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || "Request failed"), { data, status: response.status });
  return data;
}

onAuthStateChanged(auth, async user => {
  chatsUnsubscribe?.();
  messagesUnsubscribe?.();
  threadUnsubscribe?.();
  chatsUnsubscribe = messagesUnsubscribe = threadUnsubscribe = null;
  activeChat = null;
  latestChatDoc = null;
  profileLoadToken++;
  if (profilePhotoUrl) URL.revokeObjectURL(profilePhotoUrl);
  profilePhotoUrl = null;
  $("#chatPartner").hidden = true;
  currentUser = user;
  profile = null;

  const nav = $("#navLinks");
  const buildNavLink = (href, label) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = label;
    return a;
  };
  nav.replaceChildren(
    buildNavLink("index.html", "Home"),
    buildNavLink("about.html", "About"),
    buildNavLink("lost-found.html", "Lost & Found"),
    buildNavLink("heroes.html", "Heroes"),
    buildNavLink("community.html", "Community")
  );
  if (!user) {
    location.href = "login.html?next=" + encodeURIComponent("chat.html" + location.search);
    return;
  }

  const outBtn = document.createElement("button");
  outBtn.className = "btn btn-outline btn-sm";
  outBtn.id = "logoutBtn";
  outBtn.type = "button";
  outBtn.textContent = "Logout";
  outBtn.addEventListener("click", async () => {
    await logout();
    location.href = "index.html";
  });
  nav.append(outBtn);
  try {
    profile = await getProfile(user.uid);
  } catch {
    notice("Could not load your account. Please refresh and try again.", "error");
    return;
  }

  if (profile?.status === "PENDING" || profile?.status === "BLOCKED") {
    location.replace("pending.html");
    return;
  }
  initLocationVpnGuard({ requireLocation: false, allowDismiss: true }).catch(() => {});

  if (!canAccess(user, profile)) {
    $("#chatList").textContent = "Only approved and verified accounts can use private chat.";
    notice("Only approved and verified users can chat.", "warn");
    return;
  }
  const wsLink = buildNavLink("workspace.html", "User Workspace");
  const insertBefore = nav.querySelector(":scope > .btn") || nav.querySelector(":scope > .nav-extras");
  if (insertBefore) nav.insertBefore(wsLink, insertBefore);
  else nav.append(wsLink);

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

let allChatsCache = [];
function renderChats(chats = allChatsCache) {
  allChatsCache = [...chats].sort((a, b) => (toMs(b.lastMessageAt) || toMs(b.updatedAt)) - (toMs(a.lastMessageAt) || toMs(a.updatedAt)));
  const term = ($("#chatFilterInput")?.value || "").trim().toLowerCase();
  const visible = term
    ? allChatsCache.filter(c => [c.postTitle, c.lastMessagePreview].some(v => String(v || "").toLowerCase().includes(term)))
    : allChatsCache;
  const list = $("#chatList");
  list.replaceChildren();
  if (!visible.length) {
    list.textContent = term
      ? "No matching conversations."
      : "No conversations yet. Open an approved Lost & Found post and choose Private chat.";
    return;
  }

  visible.forEach(chat => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-list-item" + (chat.id === activeChat ? " active" : "");

    const top = document.createElement("div");
    top.className = "chat-list-row-top";
    const title = document.createElement("strong");
    title.textContent = chat.postTitle || "Lost & Found conversation";
    top.append(title);

    const unread = unreadCount(chat, currentUser.uid);
    if (unread > 0) {
      const pill = document.createElement("span");
      pill.className = "chat-unread-pill";
      pill.textContent = unread > 99 ? "99+" : String(unread);
      top.append(pill);
    }

    const preview = document.createElement("span");
    preview.textContent = chat.lastMessagePreview || "Conversation started";

    const foot = document.createElement("div");
    foot.className = "chat-list-row-foot";
    const status = document.createElement("small");
    status.textContent = chat.status === "OPEN" ? "Open" : "Under review";
    const when = document.createElement("small");
    when.textContent = fmtShortTime(toMs(chat.lastMessageAt) || toMs(chat.updatedAt));
    foot.append(status, when);

    button.append(top, preview, foot);
    button.addEventListener("click", () => openChat(chat.id, chat));
    list.append(button);
  });
}
$("#chatFilterInput")?.addEventListener("input", () => renderChats());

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
    latestChatDoc = chat;
    activeChatBlocked = false;
    $("#chatLayout").dataset.open = "true";
    const emptyState = $("#chatEmptyState");
    if (emptyState) emptyState.hidden = true;
    $("#chatThread").hidden = false;
    $("#chatTitle").textContent = chat.postTitle || "Lost & Found conversation";
    $("#chatSubtitle").textContent = chat.status === "OPEN" ? "Private moderated conversation" : "This conversation is under review.";
    const viewPostBtn = $("#viewPostBtn");
    if (viewPostBtn) {
      if (chat.postId) {
        viewPostBtn.href = `post.html?id=${encodeURIComponent(chat.postId)}`;
        viewPostBtn.hidden = false;
      } else {
        viewPostBtn.hidden = true;
      }
    }
    void loadChatPartner(chat);
    void syncBlockState(chatId);
    $("#confirmReturn").hidden = chat.status !== "OPEN";
    $("#messages").replaceChildren();
    $("#attachmentList").replaceChildren();
    messagesUnsubscribe?.();
    threadUnsubscribe?.();

    let attachmentVersion = null;
    let cachedMessages = [];
    let optimisticMessages = [];
    let lastReadCallMs = 0;
    let readTimer = null;
    const createReceiptTick = state => {
      if (!state) return null;
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const addPath = d => { const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); svg.append(p); };
      let cls = "wm-tick", label = "";
      if (state === "SENDING") {
        cls += " is-sending"; label = "Sending";
        const c = document.createElementNS(ns, "circle");
        c.setAttribute("cx", "12"); c.setAttribute("cy", "12"); c.setAttribute("r", "9");
        svg.append(c); addPath("M12 7v5l3 2");
      } else if (state === "READ") {
        cls += " is-read"; label = "Seen";
        addPath("M1.5 12.5l4.2 4.2L14 8.5"); addPath("M8.5 12.5l4.2 4.2L22 7.5");
      } else if (state === "DELIVERED") {
        cls += " is-delivered"; label = "Delivered";
        addPath("M1.5 12.5l4.2 4.2L14 8.5"); addPath("M8.5 12.5l4.2 4.2L22 7.5");
      } else {
        cls += " is-sent"; label = "Sent";
        addPath("M4.5 12.5l5 5L19.5 7.5");
      }
      const span = document.createElement("span");
      span.className = cls; span.title = label; span.setAttribute("aria-label", label);
      const txt = document.createElement("span"); txt.textContent = label;
      span.append(svg, txt);
      return span;
    };
    const paintMessages = () => {
      const box = $("#messages");
      const pendingOpt = optimisticMessages.filter(m => !cachedMessages.some(s => s.senderId === currentUser.uid && s.text === m.text && toMs(s.createdAt) >= m.createdAt - 5000));
      const allMsgs = [...cachedMessages, ...pendingOpt].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
      box.replaceChildren();
      allMsgs.forEach(message => {
        const mine = message.senderId === currentUser.uid;
        const isSending = Boolean(message._sending);
        const item = document.createElement("div");
        item.className = "message" + (mine ? " mine" : "") + (isSending ? " is-sending" : "");

        const body = document.createElement("span");
        body.textContent = message.status === "PENDING_REVIEW"
          ? "Message held for Admin review."
          : (message.text || "");

        const meta = document.createElement("small");
        meta.className = "message-meta";
        const timeText = document.createElement("span");
        timeText.textContent = isSending ? "Just now" : fmtDateTime(toMs(message.createdAt));
        meta.append(timeText);
        const receipt = mine ? (isSending ? "SENDING" : (latestChatDoc ? messageReceipt(message, currentUser.uid, latestChatDoc) : "SENT")) : null;
        const tickEl = createReceiptTick(receipt);
        if (tickEl) meta.append(tickEl);

        item.append(body, meta);
        box.append(item);
      });
      box.scrollTop = box.scrollHeight;
    };
    window.__wmChatOptimistic = {
      push: msg => { optimisticMessages.push(msg); paintMessages(); },
      drop: tempId => { optimisticMessages = optimisticMessages.filter(m => m.id !== tempId); paintMessages(); }
    };

    const markRead = (force = false) => {
      if (document.visibilityState === "hidden") return;
      const nowMs = Date.now();
      if (!force && nowMs - lastReadCallMs < 900) {
        if (!readTimer) readTimer = setTimeout(() => { readTimer = null; markRead(true); }, 950);
        return;
      }
      lastReadCallMs = nowMs;
      api("/chats/" + encodeURIComponent(chatId) + "/read", "POST", {}).catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && activeChat === chatId) markRead(true);
    };
    document.removeEventListener("visibilitychange", window.__wmChatVisibleHandler);
    window.removeEventListener("focus", window.__wmChatVisibleHandler);
    window.__wmChatVisibleHandler = onVisible;
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    threadUnsubscribe = onSnapshot(doc(db, "chats", chatId), snapshot => {
      if (!snapshot.exists()) {
        notice("This conversation is no longer available.", "error");
        return;
      }
      const current = snapshot.data();
      latestChatDoc = current;
      if (!current.participantIds?.includes(currentUser.uid)) {
        notice("Chat access denied.", "error");
        return;
      }
      $("#chatSubtitle").textContent = current.status === "OPEN" ? "Direct private chat with post creator" : "This conversation is under review.";
      $("#confirmReturn").hidden = current.status !== "OPEN";
      paintMessages();
      const nextVersion = current.attachmentsUpdatedAt?.toMillis?.() || 0;
      if (attachmentVersion !== nextVersion) {
        attachmentVersion = nextVersion;
        loadApprovedAttachments(chatId);
      }
    }, () => notice("Could not access this conversation.", "error"));

    messagesUnsubscribe = onSnapshot(
      query(collection(db, "chats", chatId, "messages"), where("status", "in", ["SENT", "PENDING_REVIEW"])),
      snapshot => {
        cachedMessages = snapshot.docs
          .map(messageDoc => ({ id: messageDoc.id, ...messageDoc.data() }))
          .sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
        paintMessages();
        if (cachedMessages.some(message => message.senderId !== currentUser.uid)) markRead();
      },
      () => notice("Could not load messages. Check that you are a participant.", "error")
    );
    markRead(true);
    history.replaceState(null, "", "chat.html?chat=" + encodeURIComponent(chatId));
  } catch (error) {
    notice(error.message || "Could not open this conversation.", "error");
  }
}

async function syncBlockState(chatId) {
  const btn = $("#blockUserBtn");
  if (!btn) return;
  try {
    const res = await api("/me/chats", "GET");
    const found = (res.conversations || []).find(c => c.chatId === chatId);
    activeChatBlocked = Boolean(found?.blockedByMe);
    btn.textContent = activeChatBlocked ? "Unblock" : "Block";
  } catch {
    btn.textContent = "Block";
  }
}

async function loadChatPartner(chat) {
  const token = ++profileLoadToken;
  const partnerUid = chat.participantIds.find(uid => uid !== currentUser.uid);
  const container = $("#chatPartner");
  const image = $("#chatPartnerPhoto");
  const name = $("#chatPartnerName");
  const cityBadge = $("#chatPartnerCity");
  if (!partnerUid) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  image.hidden = true;
  name.textContent = "Wapas Mila member";
  if (cityBadge) { cityBadge.hidden = true; cityBadge.textContent = ""; }
  if (profilePhotoUrl) URL.revokeObjectURL(profilePhotoUrl);
  profilePhotoUrl = null;
  try {
    const [snapshot, summaryRes] = await Promise.all([
      getDoc(doc(db, "profile_cards", partnerUid)).catch(() => null),
      api("/me/chats", "GET").catch(() => null)
    ]);
    if (token !== profileLoadToken) return;
    const card = snapshot?.exists() ? snapshot.data() : {};
    const convSummary = (summaryRes?.conversations || []).find(c => c.chatId === activeChat);
    name.textContent = card.displayName || convSummary?.displayName || "Wapas Mila member";
    const cityOnly = String(card.cityName || convSummary?.cityName || "").trim();
    if (cityBadge && cityOnly) {
      cityBadge.textContent = `📍 ${cityOnly}`;
      cityBadge.hidden = false;
    }
    const photoPath = card.photoPath || convSummary?.photoPath || `profile-photos/${partnerUid}/avatar.jpg`;
    if (!photoPath) return;
    const blob = await readProfilePhoto(photoPath);
    if (token !== profileLoadToken) return;
    profilePhotoUrl = URL.createObjectURL(blob);
    image.referrerPolicy = "no-referrer";
    image.onerror = () => { image.hidden = true; };
    image.src = profilePhotoUrl;
    image.alt = `${name.textContent}'s profile photo`;
    image.hidden = false;
  } catch (error) {
    if (token === profileLoadToken) {
      console.warn("[Wapas Mila] Chat participant profile could not be loaded.", error?.code || "unknown");
    }
  }
}

function isSafeAttachmentUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  if (rawUrl.startsWith("/api/")) return true;
  try {
    const parsed = new URL(rawUrl, location.origin);
    return parsed.protocol === "https:" || (parsed.protocol === "http:" && parsed.hostname === "localhost");
  } catch {
    return false;
  }
}

async function loadApprovedAttachments(chatId) {
  try {
    const result = await api("/chats/" + encodeURIComponent(chatId) + "/attachments", "GET");
    const box = $("#attachmentList");
    box.replaceChildren();
    const list = Array.isArray(result.attachments) ? result.attachments : [];
    box.hidden = !list.length;
    list.forEach(file => {
      if (!isSafeAttachmentUrl(file?.downloadUrl)) return;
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

$("#chatMobileBack")?.addEventListener("click", () => {
  $("#chatLayout").dataset.open = "false";
});

$("#chatQuickReplies")?.addEventListener("click", event => {
  const chip = event.target.closest("[data-quick]");
  if (!chip) return;
  $("#chatText").value = chip.dataset.quick || "";
  $("#chatText").focus();
});

$("#chatForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!activeChat) return notice("Choose a conversation first.", "warn");
  const text = $("#chatText").value.trim();
  if (!text) return;
  const send = event.currentTarget.querySelector('button[type="submit"]');
  send.disabled = true;
  const tempId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  $("#chatText").value = "";
  window.__wmChatOptimistic?.push({
    id: tempId,
    senderId: currentUser.uid,
    text,
    status: "SENT",
    createdAt: Date.now(),
    _sending: true
  });
  try {
    const result = await api("/chats/" + encodeURIComponent(activeChat) + "/messages", "POST", { text });
    window.__wmChatOptimistic?.drop(tempId);
    $("#appealRestriction").hidden = !result.restricted;
    $("#chatText").focus();
  } catch (error) {
    window.__wmChatOptimistic?.drop(tempId);
    if (!$("#chatText").value) $("#chatText").value = text;
    notice(error.message, "error");
    if (error.data?.blocked) {
      setTimeout(() => location.replace("pending.html"), 1400);
    } else if (error.data?.restricted || /account restricted|appeal/i.test(error.message)) {
      $("#appealRestriction").hidden = false;
    }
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
    notice("Uploading & scanning attachment for phone numbers and outside links...", "info");
    const result = await api("/attachments/upload-url", "POST", {
      chatId: activeChat, contentType: file.type, size: file.size
    });
    const upload = await fetch(result.uploadUrl, {
      method: "PUT", headers: { "Content-Type": file.type }, body: file
    });
    if (!upload.ok) throw new Error("Attachment upload failed.");
    await api(`/attachments/${encodeURIComponent(result.id)}/scan`, "POST", {});
    notice("File passed automatic check and will be shared once reviewed by Admin.", "success");
  } catch (error) {
    notice(error.message || "Attachment upload failed.", "error");
    if (error.data?.blocked) {
      setTimeout(() => location.replace("pending.html"), 1400);
    } else if (error.data?.restricted) {
      $("#appealRestriction").hidden = false;
    }
  } finally {
    event.target.value = "";
  }
});

$("#blockUserBtn")?.addEventListener("click", async () => {
  if (!activeChat) return;
  const block = !activeChatBlocked;
  if (block && !(await chatConfirm({
    title: "Block Member",
    text: "Block this member? Neither of you will be able to message the other until unblocked.",
    okText: "Block Member",
    danger: true
  }))) return;
  try {
    await api("/chats/" + encodeURIComponent(activeChat) + "/block", "POST", { blocked: block });
    activeChatBlocked = block;
    $("#blockUserBtn").textContent = block ? "Unblock" : "Block";
    notice(block ? "Member blocked. You can unblock at any time." : "Member unblocked.", "info");
  } catch (error) {
    notice(error.message || "Could not update block status.", "error");
  }
});

$("#reportChat").addEventListener("click", async () => {
  if (!activeChat) return;
  const reason = await chatPrompt({
    title: "Report Conversation",
    hint: "Explain why you are reporting this conversation (5+ characters).",
    minLength: 5,
    submitText: "Submit Report"
  });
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
  if (!(await chatConfirm({
    title: "Confirm Safe Return",
    text: "Confirm that the item has been safely returned? The other participant must also confirm before Admin verification.",
    okText: "Confirm Return"
  }))) return;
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
  const reason = await chatPrompt({
    title: "Appeal Restriction",
    hint: "Explain why you are appealing this account restriction (5+ characters).",
    minLength: 5,
    submitText: "Submit Appeal"
  });
  if (!reason) return;
  try {
    await api("/appeals", "POST", { reason });
    notice("Appeal submitted for Admin review.", "success");
    $("#appealRestriction").disabled = true;
  } catch (error) {
    notice(error.message || "Could not submit the appeal.", "error");
  }
});
