// Signature Wapas Mila Notification Bell, Web Audio Chime & Approval Celebration Banner
// Works across My Shop, Reseller, Partner, Bazaar, Home, Lost & Found, and Workspace pages.
import { auth, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  classifyNotification,
  filterNotifications,
  findNewApprovalCelebrations,
  formatBadgeCount,
  formatRelativeTime
} from "./bell-logic.js?v=1";

const SOUND_KEY = "wm_bell_sound_v1";
const SEEN_PREFIX = "wm_bell_seen_v1_";
const POLL_MS = 35_000;

const ICONS = {
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10.3 20a1.94 1.94 0 0 0 3.4 0"/></svg>',
  shop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9 4.5 4h15L21 9"/><path d="M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9"/><path d="M9 20v-6h6v6"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/></svg>',
  reseller: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 2.4 7.4h7.6l-6.1 4.4 2.3 7.4-6.2-4.5-6.2 4.5 2.3-7.4L2 9.4h7.6z"/></svg>',
  partner: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>',
  deal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
  coin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M14.5 9a3 3 0 0 0-5 0c0 2.5 5 1.5 5 4a3 3 0 0 1-5 0"/><path d="M12 6.5v11"/></svg>',
  bag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
  soundOn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>'
};

const state = {
  user: null,
  items: [],
  activeTab: "all",
  open: false,
  loading: false,
  pollTimer: null,
  audioCtx: null,
  soundEnabled: true,
  toastQueue: [],
  showingToast: false,
  toastTimer: null,
  initializedForUid: ""
};

try {
  const saved = localStorage.getItem(SOUND_KEY);
  if (saved === "0") state.soundEnabled = false;
} catch { /* ignore */ }

function apiUrl(path) {
  const base = String(API_BASE || "").replace(/\/$/, "");
  return `${base}/api${path}`;
}

function escapeText(str) {
  return String(str || "");
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "html") node.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function getSeenSet(uid) {
  if (!uid) return new Set();
  try {
    const raw = localStorage.getItem(SEEN_PREFIX + uid);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function saveSeenSet(uid, set) {
  if (!uid) return;
  try {
    const trimmed = [...set].slice(-120);
    localStorage.setItem(SEEN_PREFIX + uid, JSON.stringify(trimmed));
  } catch { /* ignore */ }
}

// ---------- Signature Wapas Mila Crystal Bell Chime (Web Audio API) ----------
function ensureAudioCtx() {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!state.audioCtx) {
    try { state.audioCtx = new Ctx(); } catch { return null; }
  }
  if (state.audioCtx.state === "suspended") {
    state.audioCtx.resume().catch(() => {});
  }
  return state.audioCtx;
}

export function playApprovalChime({ celebratory = true, force = false } = {}) {
  if (!force && !state.soundEnabled) return false;
  const ctx = ensureAudioCtx();
  if (!ctx) return false;
  try {
    const now = ctx.currentTime + 0.01;
    // Warm, joyful crystal bell arpeggio: C6 -> E6 -> G6 -> C7 (gentle, boutique chime)
    const notes = celebratory
      ? [
          { freq: 523.25, at: 0.0, dur: 0.55, vol: 0.11 },   // C5 warm base
          { freq: 659.25, at: 0.10, dur: 0.58, vol: 0.10 },  // E5
          { freq: 783.99, at: 0.20, dur: 0.65, vol: 0.11 },  // G5
          { freq: 1046.5, at: 0.31, dur: 1.05, vol: 0.13 },  // C6 crystal peak
          { freq: 2093.0, at: 0.31, dur: 0.72, vol: 0.035 }  // delicate shimmer harmonic
        ]
      : [
          { freq: 783.99, at: 0.0, dur: 0.32, vol: 0.08 },
          { freq: 1046.5, at: 0.11, dur: 0.45, vol: 0.09 }
        ];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq, now + n.at);

      gain.gain.setValueAtTime(0.0001, now + n.at);
      gain.gain.exponentialRampToValueAtTime(n.vol, now + n.at + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.at + n.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.at);
      osc.stop(now + n.at + n.dur + 0.04);
    }
    return true;
  } catch {
    return false;
  }
}

// Unlock audio silently on first user gesture so live approval chimes play smoothly.
document.addEventListener("pointerdown", () => {
  if (state.soundEnabled && state.audioCtx && state.audioCtx.state === "suspended") {
    state.audioCtx.resume().catch(() => {});
  }
}, { passive: true });

// ---------- DOM Elements ----------
let bellWrap = null;
let bellBtn = null;
let bellBadge = null;
let panel = null;
let backdrop = null;
let listEl = null;
let soundBtn = null;
let toastHost = null;

function isWorkspacePage() {
  return document.body?.dataset?.page === "workspace" || Boolean(document.getElementById("bellBtn"));
}

function buildBellUI() {
  if (bellWrap || isWorkspacePage()) return;
  const header = document.querySelector("header.nav");
  if (!header) return;
  const actions = header.querySelector(".nav-actions");
  if (!actions) return;

  bellWrap = el("div", { class: "wm-bell-wrap", id: "wmBellWrap" });
  bellBtn = el("button", {
    type: "button",
    id: "wmBellBtn",
    class: "wm-bell-btn",
    "aria-label": "Notifications",
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
    "aria-controls": "wmBellPanel",
    title: "Notifications & Approvals",
    html: `<span class="wm-bell-halo" aria-hidden="true"></span><span class="wm-bell-glyph">${ICONS.bell}</span>`
  });
  bellBadge = el("span", { class: "wm-bell-badge", id: "wmBellBadge", hidden: true });
  bellBtn.append(bellBadge);
  bellWrap.append(bellBtn);

  // Place cleanly inside .nav-actions right before Login/Logout buttons so header stays compact.
  const firstMoved = actions.querySelector("[data-moved]");
  if (firstMoved) actions.insertBefore(bellWrap, firstMoved);
  else actions.append(bellWrap);

  bellBtn.addEventListener("click", () => togglePanel(!state.open));

  backdrop = el("div", { class: "wm-bell-backdrop", id: "wmBellBackdrop", hidden: true });
  backdrop.addEventListener("click", () => togglePanel(false));

  soundBtn = el("button", {
    type: "button",
    class: "wm-bell-icon-btn",
    id: "wmBellSoundBtn",
    title: "Toggle chime sound",
    "aria-label": "Toggle notification chime sound",
    onclick: () => toggleSound()
  });
  syncSoundBtn();

  const headerBar = el("div", { class: "wm-bell-head" },
    el("div", { class: "wm-bell-head-title" },
      el("span", { class: "wm-bell-head-dot", html: ICONS.bell }),
      el("div", {},
        el("strong", { text: "Wapas Mila Bell" }),
        el("small", { id: "wmBellSub", text: "Approvals, orders & earnings" })
      )
    ),
    el("div", { class: "wm-bell-head-actions" },
      soundBtn,
      el("button", {
        type: "button",
        class: "wm-bell-text-btn",
        id: "wmBellTestBtn",
        title: "Preview bell chime",
        text: "Test",
        onclick: () => {
          triggerBellRing();
          playApprovalChime({ celebratory: true, force: true });
        }
      }),
      el("button", {
        type: "button",
        class: "wm-bell-close-btn",
        "aria-label": "Close notifications",
        text: "×",
        onclick: () => togglePanel(false)
      })
    )
  );

  const tabs = el("div", { class: "wm-bell-tabs", role: "tablist", "aria-label": "Notification filters" },
    ["all", "approvals", "earnings"].map(key => el("button", {
      type: "button",
      role: "tab",
      class: `wm-bell-tab${key === "all" ? " is-active" : ""}`,
      "data-bell-tab": key,
      "aria-selected": key === "all" ? "true" : "false",
      text: key === "all" ? "All" : key === "approvals" ? "Approvals" : "Orders & Pay",
      onclick: () => {
        state.activeTab = key;
        panel.querySelectorAll("[data-bell-tab]").forEach(btn => {
          const active = btn.dataset.bellTab === key;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-selected", String(active));
        });
        renderList();
      }
    }))
  );

  listEl = el("div", { class: "wm-bell-list", id: "wmBellList" });

  const footer = el("div", { class: "wm-bell-foot" },
    el("button", {
      type: "button",
      class: "wm-bell-foot-btn",
      id: "wmBellMarkAllBtn",
      text: "Mark all read",
      onclick: () => markAllRead()
    }),
    el("a", {
      class: "wm-bell-foot-link",
      href: "shop-manager.html",
      text: "My Shop"
    }),
    el("a", {
      class: "wm-bell-foot-link",
      href: "partners.html#reseller",
      text: "Reseller"
    }),
    el("a", {
      class: "wm-bell-foot-link",
      href: "partners.html#partner",
      text: "Partner"
    })
  );

  panel = el("div", {
    class: "wm-bell-panel",
    id: "wmBellPanel",
    role: "dialog",
    "aria-label": "Notifications",
    hidden: true
  }, headerBar, tabs, listEl, footer);

  document.body.append(backdrop, panel);

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && state.open) togglePanel(false);
  });
}

function ensureToastHost() {
  if (!toastHost) {
    toastHost = el("div", {
      class: "wm-celebrate-host",
      id: "wmCelebrateHost",
      "aria-live": "polite",
      "aria-atomic": "true"
    });
    document.body.append(toastHost);
  }
  return toastHost;
}

function syncSoundBtn() {
  if (!soundBtn) return;
  soundBtn.innerHTML = state.soundEnabled ? ICONS.soundOn : ICONS.soundOff;
  soundBtn.classList.toggle("is-muted", !state.soundEnabled);
  soundBtn.setAttribute("aria-pressed", String(state.soundEnabled));
  soundBtn.title = state.soundEnabled ? "Bell chime ON (click to mute)" : "Bell chime muted (click to turn on)";
}

function toggleSound() {
  state.soundEnabled = !state.soundEnabled;
  try { localStorage.setItem(SOUND_KEY, state.soundEnabled ? "1" : "0"); } catch { /* ignore */ }
  syncSoundBtn();
  if (state.soundEnabled) playApprovalChime({ celebratory: false, force: true });
}

function togglePanel(open) {
  if (!panel || !bellBtn) return;
  state.open = Boolean(open);
  panel.hidden = !state.open;
  if (backdrop) backdrop.hidden = !state.open;
  bellBtn.setAttribute("aria-expanded", String(state.open));
  document.body.classList.toggle("wm-bell-open", state.open);
  if (state.open) {
    renderList();
    requestAnimationFrame(() => {
      panel.classList.add("is-open");
      backdrop?.classList.add("is-open");
    });
  } else {
    panel.classList.remove("is-open");
    backdrop?.classList.remove("is-open");
  }
}

export function triggerBellRing() {
  const targets = [bellBtn, document.getElementById("bellBtn")].filter(Boolean);
  targets.forEach(btn => {
    btn.classList.remove("is-ringing");
    void btn.offsetWidth;
    btn.classList.add("is-ringing");
    setTimeout(() => btn.classList.remove("is-ringing"), 1400);
  });
}

function updateBadge(unreadCount) {
  const text = formatBadgeCount(unreadCount);
  if (bellBadge) {
    bellBadge.hidden = !unreadCount;
    bellBadge.textContent = text;
  }
  if (bellBtn) {
    bellBtn.classList.toggle("has-unread", unreadCount > 0);
    bellBtn.setAttribute("aria-label", unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications");
  }
  const sub = document.getElementById("wmBellSub");
  if (sub) {
    sub.textContent = unreadCount > 0
      ? `${unreadCount} unread update${unreadCount === 1 ? "" : "s"}`
      : "All caught up";
  }
  const markAllBtn = document.getElementById("wmBellMarkAllBtn");
  if (markAllBtn) {
    markAllBtn.disabled = unreadCount === 0;
  }
}

function renderList() {
  if (!listEl) return;
  const filtered = filterNotifications(state.items, state.activeTab);
  if (!filtered.length) {
    listEl.replaceChildren(
      el("div", { class: "wm-bell-empty" },
        el("span", { class: "wm-bell-empty-ico", html: ICONS.bell }),
        el("strong", { text: state.activeTab === "approvals" ? "No approval alerts yet" : state.activeTab === "earnings" ? "No orders or earnings yet" : "You're all caught up!" }),
        el("p", { text: "When Admin approves your Shop, Reseller, or Partner account, our bell will ring right here." })
      )
    );
    return;
  }

  listEl.replaceChildren(...filtered.map(item => {
    const meta = classifyNotification(item);
    const card = el("article", {
      class: `wm-bell-item is-${meta.accent}${item.read ? " is-read" : " is-unread"}`,
      "data-notif-id": item.id || ""
    },
      el("div", { class: `wm-bell-item-ico is-${meta.accent}`, html: ICONS[meta.icon] || ICONS.bell }),
      el("div", { class: "wm-bell-item-body" },
        el("div", { class: "wm-bell-item-top" },
          el("span", { class: `wm-bell-pill is-${meta.accent}`, text: meta.badge }),
          el("span", { class: "wm-bell-time", text: formatRelativeTime(item.createdAt) })
        ),
        el("h4", { class: "wm-bell-item-title", text: escapeText(item.title) }),
        el("p", { class: "wm-bell-item-msg", text: escapeText(item.message) }),
        el("div", { class: "wm-bell-item-actions" },
          el("a", {
            class: `wm-bell-cta is-${meta.accent}`,
            href: meta.ctaHref,
            text: `${meta.ctaLabel} →`,
            onclick: () => {
              if (!item.read && item.id) markIdsRead([item.id]);
              togglePanel(false);
            }
          }),
          !item.read && item.id
            ? el("button", {
                type: "button",
                class: "wm-bell-read-btn",
                text: "Mark read",
                onclick: e => {
                  e.stopPropagation();
                  markIdsRead([item.id]);
                }
              })
            : null
        )
      ),
      !item.read ? el("span", { class: "wm-bell-unread-dot", "aria-hidden": "true" }) : null
    );
    return card;
  }));
}

// ---------- Celebratory Approval Banner + Sparkles ----------
function buildSparkles() {
  const wrap = el("div", { class: "wm-sparkles", "aria-hidden": "true" });
  const colors = ["#15803D", "#22C55E", "#F59E0B", "#FACC15", "#0EA5E9", "#FFFFFF"];
  for (let i = 0; i < 14; i++) {
    const dot = el("span", { class: "wm-sparkle" });
    dot.style.setProperty("--sx", `${(Math.random() * 110 - 55).toFixed(0)}px`);
    dot.style.setProperty("--sy", `${(-28 - Math.random() * 52).toFixed(0)}px`);
    dot.style.setProperty("--sr", `${(Math.random() * 240 - 120).toFixed(0)}deg`);
    dot.style.setProperty("--sd", `${(i * 0.03).toFixed(2)}s`);
    dot.style.background = colors[i % colors.length];
    wrap.append(dot);
  }
  return wrap;
}

export function showApprovalCelebration(item, metaOverride = null) {
  if (!item) return;
  const meta = metaOverride || classifyNotification(item);
  state.toastQueue.push({ item, meta });
  if (!state.showingToast) pumpCelebrationQueue();
}

function pumpCelebrationQueue() {
  if (!state.toastQueue.length) {
    state.showingToast = false;
    return;
  }
  state.showingToast = true;
  const { item, meta } = state.toastQueue.shift();
  const host = ensureToastHost();
  clearTimeout(state.toastTimer);

  const dismiss = () => {
    clearTimeout(state.toastTimer);
    card.classList.remove("is-visible");
    setTimeout(() => {
      card.remove();
      pumpCelebrationQueue();
    }, 280);
  };

  const card = el("div", {
    class: `wm-celebrate-card is-${meta.accent}`,
    role: "status"
  },
    buildSparkles(),
    el("div", { class: "wm-celebrate-ico", html: ICONS[meta.icon] || ICONS.check }),
    el("div", { class: "wm-celebrate-body" },
      el("span", { class: "wm-celebrate-kicker", text: `🔔 ${meta.badge}` }),
      el("strong", { class: "wm-celebrate-title", text: meta.celebrationTitle }),
      el("p", { class: "wm-celebrate-msg", text: escapeText(item.message || item.title) }),
      el("div", { class: "wm-celebrate-actions" },
        el("a", {
          class: "wm-celebrate-cta",
          href: meta.ctaHref,
          text: `${meta.ctaLabel} →`,
          onclick: () => {
            if (item.id && !item.read) markIdsRead([item.id]);
            dismiss();
          }
        }),
        el("button", {
          type: "button",
          class: "wm-celebrate-dismiss",
          text: "Later",
          onclick: dismiss
        })
      )
    ),
    el("button", {
      type: "button",
      class: "wm-celebrate-x",
      "aria-label": "Dismiss notification",
      text: "×",
      onclick: dismiss
    })
  );

  host.replaceChildren(card);
  triggerBellRing();
  playApprovalChime({ celebratory: true });

  requestAnimationFrame(() => card.classList.add("is-visible"));
  state.toastTimer = setTimeout(dismiss, 9500);
}

// ---------- Data Fetching & Read Sync ----------
async function authedFetch(path, method = "GET", body = null) {
  if (!state.user) return null;
  const token = await state.user.getIdToken();
  const res = await fetch(apiUrl(path), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function processIncomingNotifications(items, { uid = "", allowCelebrate = true } = {}) {
  const normalized = (Array.isArray(items) ? items : []).map(n => ({
    ...n,
    createdAt: typeof n.createdAt === "number"
      ? n.createdAt
      : (n.createdAt?.toMillis ? n.createdAt.toMillis() : Number(n.createdAt) || 0)
  }));
  state.items = normalized;
  const unread = normalized.filter(n => !n.read).length;
  updateBadge(unread);
  if (state.open) renderList();

  if (allowCelebrate && uid) {
    const seen = getSeenSet(uid);
    const celebrations = findNewApprovalCelebrations(normalized, seen, { maxItems: 2, unreadOnly: true });
    if (celebrations.length) {
      celebrations.forEach(({ item }) => seen.add(item.id));
      saveSeenSet(uid, seen);
      celebrations.forEach(({ item, meta }) => showApprovalCelebration(item, meta));
    }
  }
}

async function fetchNotifications() {
  if (!state.user || state.loading) return;
  state.loading = true;
  try {
    const data = await authedFetch("/my/notifications");
    if (data?.ok && Array.isArray(data.notifications)) {
      processIncomingNotifications(data.notifications, { uid: state.user.uid, allowCelebrate: true });
    }
  } catch {
    // Soft fail while offline or unconfigured
  } finally {
    state.loading = false;
  }
}

async function markIdsRead(ids) {
  if (!ids?.length || !state.user) return;
  const idSet = new Set(ids);
  state.items = state.items.map(n => (idSet.has(n.id) ? { ...n, read: true } : n));
  updateBadge(state.items.filter(n => !n.read).length);
  if (state.open) renderList();
  try {
    await authedFetch("/my/notifications/read-all", "POST", { ids });
  } catch { /* soft fail */ }
}

async function markAllRead() {
  const unreadIds = state.items.filter(n => !n.read && n.id).map(n => n.id);
  if (!unreadIds.length || !state.user) return;
  state.items = state.items.map(n => ({ ...n, read: true }));
  updateBadge(0);
  if (state.open) renderList();
  try {
    await authedFetch("/my/notifications/read-all", "POST", {});
  } catch { /* soft fail */ }
}

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(() => {
    if (!document.hidden && state.user) fetchNotifications();
  }, POLL_MS);
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function handleAuthUser(user) {
  state.user = user || null;
  if (!user) {
    stopPolling();
    state.items = [];
    updateBadge(0);
    if (bellWrap) bellWrap.hidden = true;
    return;
  }
  buildBellUI();
  if (bellWrap) bellWrap.hidden = false;
  if (state.initializedForUid !== user.uid) {
    state.initializedForUid = user.uid;
    if (!isWorkspacePage()) fetchNotifications();
    startPolling();
  }
}

// Public bridge for workspace.js & manual testing/preview
const api = {
  refresh: () => fetchNotifications(),
  ring: () => triggerBellRing(),
  chime: (opts = {}) => playApprovalChime({ celebratory: true, ...opts }),
  open: () => togglePanel(true),
  close: () => togglePanel(false),
  celebrate: item => showApprovalCelebration(item),
  handleSnapshot: (items, uid) => {
    processIncomingNotifications(items, { uid: uid || state.user?.uid || "", allowCelebrate: true });
  }
};
window.wmBell = api;

window.addEventListener("wm-bell-refresh", () => fetchNotifications());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.user && !isWorkspacePage()) fetchNotifications();
});

// Watch auth cleanly (skip private admin portal pages)
const isAdminPage = location.pathname.startsWith("/wm-ops-7x9k") || location.pathname.includes("private-admin");
if (!isAdminPage) {
  onAuthStateChanged(auth, handleAuthUser);
}
