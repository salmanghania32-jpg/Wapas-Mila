import { auth, API_BASE } from "./firebase-config.js";
import {
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const SUPPORT_EMAIL = "salmanghania32@gmail.com";
const TOPICS = [
  "General Inquiry",
  "Account Approval",
  "Lost or Found Help",
  "Return Verification",
  "Safety or Report"
];

const STATUS_LABELS = {
  NEW: "Waiting for Admin",
  REPLIED: "Admin Replied",
  RESOLVED: "Resolved"
};

let currentUser = auth.currentUser || null;
let dialogEl = null;
let myMessagesCache = [];

onAuthStateChanged(auth, user => {
  currentUser = user || null;
  if (dialogEl?.open) {
    syncAuthStateInModal();
    if (currentUser) loadMyMessages();
  }
});

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function formatDate(ms) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return "";
  }
}

function setBanner(box, text, type = "info") {
  if (!box) return;
  if (!text) {
    box.hidden = true;
    box.textContent = "";
    box.className = "alert";
    return;
  }
  box.hidden = false;
  box.className = `alert alert-${type}`;
  box.textContent = text;
}

function ensureDialog() {
  if (dialogEl) return dialogEl;
  const existing = document.getElementById("wmSupportDialog");
  if (existing) {
    dialogEl = existing;
    return dialogEl;
  }

  const dlg = el("dialog", {
    id: "wmSupportDialog",
    class: "wm-support-dialog",
    "aria-labelledby": "wmSupportTitle"
  });

  const closeBtn = el("button", {
    type: "button",
    class: "wm-support-close",
    "aria-label": "Close message window",
    onclick: () => dlg.close()
  }, "×");

  const header = el("div", { class: "wm-support-head" },
    el("div", {},
      el("span", { class: "wm-support-kicker", text: "DIRECT SUPPORT · ADMIN INBOX" }),
      el("h2", { id: "wmSupportTitle", text: "Message Salman Ghani" }),
      el("p", {
        class: "wm-support-sub",
        text: "Send a message directly on Wapas Mila. It arrives in the Admin Dashboard immediately and Salman Ghani can reply right back to you."
      })
    ),
    closeBtn
  );

  const authBar = el("div", { id: "wmSupportAuthBar", class: "wm-support-auth-bar" });
  const msgAlert = el("div", { id: "wmSupportMsg", class: "alert", hidden: true, role: "status" });

  const guestFields = el("div", { id: "wmSupportGuestFields", class: "wm-support-grid-2" },
    el("div", { class: "field" },
      el("label", { for: "wmSupportName", text: "Your Full Name" }),
      el("input", { id: "wmSupportName", type: "text", minlength: "2", maxlength: "100", placeholder: "e.g. Ayesha Khan", autocomplete: "name" })
    ),
    el("div", { class: "field" },
      el("label", { for: "wmSupportEmail", text: "Your Email / Gmail" }),
      el("input", { id: "wmSupportEmail", type: "email", maxlength: "254", placeholder: "you@gmail.com", autocomplete: "email" })
    )
  );

  const topicSelect = el("select", { id: "wmSupportTopic" },
    ...TOPICS.map(t => el("option", { value: t, text: t }))
  );

  const subjectInput = el("input", {
    id: "wmSupportSubject",
    type: "text",
    minlength: "3",
    maxlength: "120",
    required: true,
    placeholder: "Brief summary of your question or issue"
  });

  const bodyTextarea = el("textarea", {
    id: "wmSupportBody",
    rows: "4",
    minlength: "10",
    maxlength: "2000",
    required: true,
    placeholder: "Write your message clearly for Salman Ghani..."
  });

  const submitBtn = el("button", {
    id: "wmSupportSubmitBtn",
    type: "submit",
    class: "btn wm-support-submit"
  }, "Send to Admin Dashboard");

  const form = el("form", { id: "wmSupportForm", class: "wm-support-form", novalidate: true },
    guestFields,
    el("div", { class: "wm-support-grid-2" },
      el("div", { class: "field" },
        el("label", { for: "wmSupportTopic", text: "Topic" }),
        topicSelect
      ),
      el("div", { class: "field" },
        el("label", { for: "wmSupportSubject", text: "Subject" }),
        subjectInput
      )
    ),
    el("div", { class: "field" },
      el("label", { for: "wmSupportBody", text: "Message" }),
      bodyTextarea
    ),
    msgAlert,
    el("div", { class: "wm-support-actions" },
      submitBtn,
      el("button", { type: "button", class: "btn btn-outline", onclick: () => dlg.close() }, "Close")
    )
  );

  const historySection = el("section", { id: "wmSupportHistory", class: "wm-support-history", hidden: true },
    el("div", { class: "wm-support-history-head" },
      el("h3", { text: "Your Messages & Admin Replies" }),
      el("button", {
        type: "button",
        class: "btn btn-outline btn-sm",
        id: "wmSupportRefreshHistoryBtn",
        onclick: () => loadMyMessages(true)
      }, "Refresh")
    ),
    el("div", { id: "wmSupportHistoryList", class: "wm-support-thread-list" })
  );

  const footer = el("div", { class: "wm-support-foot" },
    el("span", {}, `Direct inbox: ${SUPPORT_EMAIL}`),
    el("a", {
      href: `mailto:${SUPPORT_EMAIL}`,
      "data-external-mailto": "1"
    }, "Prefer external email app?")
  );

  form.addEventListener("submit", handleSupportSubmit);

  dlg.addEventListener("click", event => {
    if (event.target === dlg) dlg.close();
  });

  dlg.append(header, authBar, form, historySection, footer);
  document.body.appendChild(dlg);
  dialogEl = dlg;
  return dlg;
}

function syncAuthStateInModal() {
  if (!dialogEl) return;
  const authBar = dialogEl.querySelector("#wmSupportAuthBar");
  const guestFields = dialogEl.querySelector("#wmSupportGuestFields");
  const nameInput = dialogEl.querySelector("#wmSupportName");
  const emailInput = dialogEl.querySelector("#wmSupportEmail");
  const historySection = dialogEl.querySelector("#wmSupportHistory");

  if (currentUser) {
    guestFields.hidden = true;
    nameInput.required = false;
    emailInput.required = false;
    historySection.hidden = false;

    const identity = [currentUser.displayName, currentUser.email].filter(Boolean).join(" · ") || "Signed-in Member";
    authBar.className = "wm-support-auth-bar is-member";
    authBar.replaceChildren(
      el("div", { class: "wm-support-auth-copy" },
        el("strong", { text: `Signed in as ${identity}` }),
        el("small", { text: "Admin replies appear directly below and in your Wapas Mila notifications." })
      )
    );
  } else {
    guestFields.hidden = false;
    nameInput.required = true;
    emailInput.required = true;
    historySection.hidden = true;

    const googleBtn = el("button", {
      type: "button",
      class: "btn btn-google btn-sm",
      onclick: async () => {
        const msgEl = dialogEl.querySelector("#wmSupportMsg");
        setBanner(msgEl, "");
        googleBtn.disabled = true;
        googleBtn.textContent = "Connecting...";
        try {
          const provider = new GoogleAuthProvider();
          provider.setCustomParameters({ prompt: "select_account" });
          await signInWithPopup(auth, provider);
          syncAuthStateInModal();
          await loadMyMessages();
        } catch (err) {
          setBanner(msgEl, err?.message || "Could not sign in with Google. You can still send your message below as a guest.", "warn");
        } finally {
          googleBtn.disabled = false;
          googleBtn.textContent = "Continue with Google";
        }
      }
    }, "Continue with Google");

    authBar.className = "wm-support-auth-bar";
    authBar.replaceChildren(
      el("div", { class: "wm-support-auth-copy" },
        el("strong", { text: "Sending as Guest (no account needed)" }),
        el("small", { text: "Enter your name & email below, or sign in to track replies inside your account." })
      ),
      el("div", { class: "wm-support-auth-btns" },
        googleBtn,
        el("a", { class: "btn btn-outline btn-sm", href: "login.html" }, "Log in")
      )
    );
  }
}

export function renderSupportThreadList(container, messages = []) {
  if (!container) return;
  container.replaceChildren();
  if (!messages.length) {
    container.append(
      el("p", {
        class: "wm-support-empty",
        text: "No messages sent yet. When you send a message above, it will appear here along with Salman Ghani's reply."
      })
    );
    return;
  }

  for (const m of messages) {
    const statusKey = m.status || "NEW";
    const statusLabel = STATUS_LABELS[statusKey] || statusKey;
    const badgeClass = statusKey === "RESOLVED"
      ? "badge badge-APPROVED"
      : statusKey === "REPLIED"
        ? "badge badge-APPROVED"
        : "badge badge-PENDING";

    const card = el("article", { class: "wm-support-thread-card" },
      el("div", { class: "wm-support-thread-top" },
        el("div", {},
          el("strong", { text: m.subject || "Support Message" }),
          el("small", { text: `${m.category || "General"} · ${formatDate(m.createdAt)}` })
        ),
        el("span", { class: badgeClass, text: statusLabel })
      ),
      el("p", { class: "wm-support-thread-body", text: m.message || "" })
    );

    if (m.adminReply) {
      card.append(
        el("div", { class: "wm-support-admin-reply" },
          el("div", { class: "wm-support-admin-reply-head" },
            el("strong", { text: "Reply from Salman Ghani (Admin)" }),
            m.repliedAt ? el("small", { text: formatDate(m.repliedAt) }) : null
          ),
          el("p", { text: m.adminReply })
        )
      );
    }

    container.append(card);
  }
}

async function loadMyMessages(showToastError = false) {
  if (!currentUser || !dialogEl) return;
  const listEl = dialogEl.querySelector("#wmSupportHistoryList");
  if (!listEl) return;
  if (!myMessagesCache.length) {
    listEl.replaceChildren(el("p", { class: "wm-support-empty", text: "Loading your messages..." }));
  }
  try {
    const token = await currentUser.getIdToken();
    const res = await fetch(`${API_BASE}/api/me/contact-messages`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not load your messages.");
    myMessagesCache = Array.isArray(data.messages) ? data.messages : [];
    renderSupportThreadList(listEl, myMessagesCache);
  } catch (err) {
    if (showToastError) {
      setBanner(dialogEl.querySelector("#wmSupportMsg"), err.message || "Could not refresh messages.", "error");
    } else {
      listEl.replaceChildren(el("p", { class: "wm-support-empty", text: "Could not load message history right now." }));
    }
  }
}

async function handleSupportSubmit(event) {
  event.preventDefault();
  if (!dialogEl) return;
  const msgBox = dialogEl.querySelector("#wmSupportMsg");
  const submitBtn = dialogEl.querySelector("#wmSupportSubmitBtn");
  const topic = dialogEl.querySelector("#wmSupportTopic")?.value || "General Inquiry";
  const subject = (dialogEl.querySelector("#wmSupportSubject")?.value || "").trim();
  const message = (dialogEl.querySelector("#wmSupportBody")?.value || "").trim();

  setBanner(msgBox, "");

  if (subject.length < 3) {
    setBanner(msgBox, "Please enter a clear subject (at least 3 characters).", "error");
    return;
  }
  if (message.length < 10) {
    setBanner(msgBox, "Please write a message of at least 10 characters.", "error");
    return;
  }

  let endpoint = `${API_BASE}/api/contact`;
  const headers = { "Content-Type": "application/json" };
  let payload = { category: topic, subject, message };

  if (currentUser) {
    const token = await currentUser.getIdToken();
    headers.Authorization = `Bearer ${token}`;
  } else {
    const name = (dialogEl.querySelector("#wmSupportName")?.value || "").trim();
    const email = (dialogEl.querySelector("#wmSupportEmail")?.value || "").trim();
    if (name.length < 2) {
      setBanner(msgBox, "Please enter your full name (at least 2 characters).", "error");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      setBanner(msgBox, "Please enter a valid email address so Salman Ghani can reply to you.", "error");
      return;
    }
    endpoint = `${API_BASE}/api/public/contact`;
    payload = { name, email, category: topic, subject, message };
  }

  const prevLabel = submitBtn.textContent;
  submitBtn.disabled = true;
  submitBtn.textContent = "Sending to Admin...";

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not send message.");

    dialogEl.querySelector("#wmSupportSubject").value = "";
    dialogEl.querySelector("#wmSupportBody").value = "";

    const successText = currentUser
      ? "Message delivered to Salman Ghani's Admin Dashboard! Replies will appear below and in your notifications."
      : "Message delivered to Salman Ghani's Admin Dashboard! Salman Ghani will review it and reply to your email.";
    setBanner(msgBox, successText, "success");

    if (currentUser) await loadMyMessages();
    window.dispatchEvent(new CustomEvent("wm:support-sent", { detail: { id: data.id || "" } }));
  } catch (err) {
    setBanner(msgBox, err.message || "Could not send your message. Please try again.", "error");
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = prevLabel;
  }
}

export function openSupportModal(options = {}) {
  const dlg = ensureDialog();
  const msgBox = dlg.querySelector("#wmSupportMsg");
  setBanner(msgBox, "");

  if (options.topic && TOPICS.includes(options.topic)) {
    dlg.querySelector("#wmSupportTopic").value = options.topic;
  }
  if (typeof options.subject === "string" && options.subject) {
    dlg.querySelector("#wmSupportSubject").value = options.subject;
  }
  if (typeof options.message === "string" && options.message) {
    dlg.querySelector("#wmSupportBody").value = options.message;
  }

  syncAuthStateInModal();
  if (!dlg.open) dlg.showModal();
  if (currentUser) loadMyMessages();

  requestAnimationFrame(() => {
    const target = currentUser
      ? dlg.querySelector("#wmSupportSubject")
      : (dlg.querySelector("#wmSupportName")?.value ? dlg.querySelector("#wmSupportSubject") : dlg.querySelector("#wmSupportName"));
    target?.focus();
  });
}

document.addEventListener("click", event => {
  const mailTrigger = event.target.closest(
    `a[href^="mailto:${SUPPORT_EMAIL}"]:not([data-external-mailto="1"]), [data-open-support-modal]`
  );
  if (!mailTrigger) return;
  event.preventDefault();
  const topic = mailTrigger.getAttribute("data-support-topic") || "";
  const subject = mailTrigger.getAttribute("data-support-subject") || "";
  openSupportModal({ topic, subject });
});

globalThis.WapasMilaSupport = {
  open: openSupportModal,
  renderThreadList: renderSupportThreadList
};
