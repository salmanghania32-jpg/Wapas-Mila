// Advanced All-in-One Member Workspace. All numbers come from the Worker API / Firestore;
// every restriction (approval, ownership, returned-item privacy) is enforced server-side.
import { auth, db, API_BASE, getFirebaseStorage } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  doc, collection, query, where, orderBy, limit, onSnapshot, getDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { ref as storageRef, uploadBytes } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import * as A from "./auth.js?v=3";
import {
  COUNTRY,
  PROVINCES,
  cityId as makeCityId,
  getAllPakistanCities,
  getAllPakistanDistricts
} from "./cities.js?v=2";
import { readProfilePhoto, precompressProfilePhoto } from "./profile-photos.js?v=2";
import { messageReceipt, toMs } from "./chat-receipts.js";
import { initLocationVpnGuard, refreshLocationVerification, triggerOneClickLocation, startLocationPermissionWatcher, formatDetectedLocation, getCachedLocation } from "./location-guard.js";
import { renderSupportThreadList } from "./support-composer.js";
import { mountCommunityBoard } from "./community-board.js";
import { createShareBar, buildPostShareData } from "./share-post.js?v=1";
import "./pwa.js";
import "./i18n.js";

const $ = selector => document.querySelector(selector);
const isPreview = new URLSearchParams(location.search).get("preview") === "1";
const initialUrlParams = new URLSearchParams(location.search);
let isNewWelcome = false;
try {
  isNewWelcome = initialUrlParams.get("welcome") === "1" || sessionStorage.getItem("wm_just_joined") === "1";
} catch {
  isNewWelcome = initialUrlParams.get("welcome") === "1";
}

function getSafeStored(storage, key) {
  try { return storage.getItem(key) || ""; } catch { return ""; }
}
function setSafeStored(storage, key, val) {
  try {
    if (val === null) storage.removeItem(key);
    else storage.setItem(key, String(val));
  } catch { /* ignore */ }
}

const openingState = {
  dismissed: false,
  autoTimer: 0,
  readyToEnter: false
};

function setOpeningGreetingName(fullName) {
  const first = String(fullName || "").trim().split(/\s+/)[0];
  const greetingEl = $("#wsOpenGreeting");
  if (greetingEl) {
    greetingEl.textContent = first
      ? `Assalam-o-Alaikum, ${first} · خوش آمدید`
      : "Assalam-o-Alaikum · خوش آمدید";
  }
  if (first && isNewWelcome) {
    const titleEl = $("#wsOpenTitle");
    if (titleEl) titleEl.textContent = `Khush Amdeed, ${first}!`;
  }
}

function setOpeningStep(stepNum, statusText = "") {
  const steps = document.querySelectorAll("#wsOpenSteps .ws-open-step");
  steps.forEach(item => {
    const n = Number(item.dataset.openStep || 0);
    item.classList.toggle("is-done", n < stepNum);
    item.classList.toggle("is-active", n === stepNum);
  });
  const bar = $("#wsOpenProgress");
  if (bar) {
    const scale = stepNum >= 3 ? 1 : stepNum === 2 ? 0.68 : 0.34;
    bar.style.transform = `scaleX(${scale})`;
  }
  if (statusText && $("#wsOpenStatusText")) {
    $("#wsOpenStatusText").textContent = statusText;
  }
}

function revealWorkspaceNow() {
  if (openingState.dismissed) return;
  openingState.dismissed = true;
  window.clearTimeout(openingState.autoTimer);
  const curtain = $("#loading");
  const wsEl = $("#ws");
  if (wsEl) wsEl.hidden = false;
  if (!curtain) return;
  curtain.classList.add("is-leaving");
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  window.setTimeout(() => { curtain.hidden = true; }, reduced ? 10 : 250);
  if (initialUrlParams.get("welcome") === "1") {
    try {
      const nextUrl = new URL(location.href);
      nextUrl.searchParams.delete("welcome");
      history.replaceState(null, "", nextUrl.pathname + nextUrl.search + nextUrl.hash);
    } catch { /* ignore */ }
  }
}

const WS_LOGO_CYCLE_KEY = "wm_ws_intro_cycle_v2";
const WS_LOGO_SKIPS = 5;
let showWorkspaceLogoCurtain = isNewWelcome;

function consumeWorkspaceLogoCycle() {
  if (isNewWelcome) {
    setSafeStored(localStorage, WS_LOGO_CYCLE_KEY, WS_LOGO_SKIPS);
    setSafeStored(sessionStorage, WS_LOGO_CYCLE_KEY, WS_LOGO_SKIPS);
    return true;
  }
  return false;
}

function completeOpeningCurtain() {
  setOpeningStep(3, isNewWelcome ? "Your workspace is ready — Dil se Khush Amdeed!" : "Workspace ready");
  const steps = document.querySelectorAll("#wsOpenSteps .ws-open-step");
  steps.forEach(item => {
    item.classList.remove("is-active");
    item.classList.add("is-done");
  });
  openingState.readyToEnter = true;
  if (!showWorkspaceLogoCurtain) {
    revealWorkspaceNow();
    return;
  }
  const enterBtn = $("#wsOpenEnterBtn");
  const skipBtn = $("#wsOpenSkipBtn");
  if (enterBtn) enterBtn.hidden = false;
  if (skipBtn) skipBtn.hidden = false;
  setSafeStored(sessionStorage, "wm_just_joined", null);
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  openingState.autoTimer = window.setTimeout(revealWorkspaceNow, reduced ? 300 : 950);
}

function showOpeningError(message) {
  window.clearTimeout(openingState.autoTimer);
  const curtain = $("#loading");
  if (curtain) { curtain.hidden = false; curtain.classList.remove("is-leaving"); }
  if ($("#wsOpenKicker")) $("#wsOpenKicker").textContent = "Workspace Access Notice";
  if ($("#wsOpenTitle")) $("#wsOpenTitle").textContent = "Could Not Open Workspace";
  if ($("#wsOpenSub")) $("#wsOpenSub").textContent = message || "Please refresh the page or sign in again.";
  if ($("#wsOpenStatusText")) $("#wsOpenStatusText").textContent = message || "Something went wrong.";
  if ($("#wsOpenSteps")) $("#wsOpenSteps").hidden = true;
  if ($("#wsOpenEnterBtn")) $("#wsOpenEnterBtn").hidden = true;
  if ($("#wsOpenSkipBtn")) $("#wsOpenSkipBtn").hidden = true;
  if ($("#wsOpenErrorActions")) $("#wsOpenErrorActions").hidden = false;
}

(() => {
  showWorkspaceLogoCurtain = consumeWorkspaceLogoCycle();
  const crestImg = $("#wsOpenCrestImg");
  const crestFallback = $("#wsOpenCrestFallback");
  if (crestImg) {
    const showFallback = () => {
      crestImg.hidden = true;
      if (crestFallback) crestFallback.hidden = false;
    };
    crestImg.addEventListener("error", showFallback, { once: true });
    if (crestImg.complete && crestImg.naturalWidth === 0) showFallback();
  }
  if (showWorkspaceLogoCurtain) {
    $("#loading")?.classList.remove("is-compact");
  }
  if (isNewWelcome) {
    if ($("#wsOpenKicker")) $("#wsOpenKicker").textContent = "Account Ready · Dil Se Khush Amdeed";
    if ($("#wsOpenTitle")) $("#wsOpenTitle").textContent = "Khush Amdeed to Wapas Mila!";
    if ($("#wsOpenSub")) {
      $("#wsOpenSub").textContent = "Aap Wapas Mila ka hissa ban gaye hain — 100% free, bina kisi munafay ke, sirf logon ki madad aur amanat wapas dilane ke liye.";
    }
    setSafeStored(localStorage, "wm_first_welcome_pending", "1");
  }
  setOpeningGreetingName(getSafeStored(localStorage, "wm_user_first_name"));
  setOpeningStep(1, "Verifying your account...");
  $("#wsOpenEnterBtn")?.addEventListener("click", revealWorkspaceNow);
  $("#wsOpenSkipBtn")?.addEventListener("click", revealWorkspaceNow);
  $("#wsOpenRetryBtn")?.addEventListener("click", () => location.reload());
})();

const SECTIONS = {
  dashboard: ["Workspace Home", "M3 12 12 3l9 9M5 10v10h5v-6h4v6h5V10"],
  allposts: ["All Website Posts", "M4 5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5ZM13 5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V5ZM4 14a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5ZM13 14a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5Z"],
  ai: ["Smart Assistant", "M12 2l2.2 6.8H21l-5.5 4 2.1 6.8L12 15.6 6.4 19.6l2.1-6.8L3 8.8h6.8Z"],
  explore: ["Explore Items", "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM21 21l-4.5-4.5"],
  lost: ["Lost Items", "M12 9v4M12 17h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"],
  found: ["Found Items", "M20 6 9 17l-5-5"],
  stolen: ["Stolen Alerts", "M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3Zm0 7v4m0 4h.01"],
  posts: ["My Posts", "M4 4h16v16H4zM8 9h8M8 13h8M8 17h5"],
  community: ["Community", "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"],
  messages: ["Messages", "M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12Z"],
  notifications: ["Notifications", "M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0"],
  rewards: ["Rewards & Heroes", "m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z"],
  returned: ["Returned History", "M9 12l2 2 4-4M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"],
  account: ["Workspace Settings", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1.03 1.51 1H21a2 2 0 0 1 0 4h-.09c-.72-.03-1.25.4-1.51 1Z"],
  profile: ["My Profile", "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0"],
  help: ["Help & Support", "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5M12 18h.01"]
};
const PRIMARY_NAV = ["dashboard", "allposts", "ai", "messages", "posts", "rewards"];
const SETTINGS_NAV = ["account", "profile", "notifications", "returned", "community", "help"];
const SETTINGS_LABELS = {
  account: "Profile & Preferences"
};
const BROWSE = { explore: "", lost: "LOST", found: "FOUND", stolen: "STOLEN" };

let user = null, profile = null, dash = null, currentSection = "";
let postsCache = null, postsLoadPromise = null, activeChat = null, conversations = [], exploreTypeFilter = "", pendingChatToOpen = null;
let dashFeedType = "", dashFeedLimit = 12, allPostsView = "split";
let dashOnlyMyCity = false, apOnlyMyCity = false;
let chatUnsubs = [], notifUnsub = null, listTimer = null, chatDoc = null;
const photoUrls = new Map();
const photoPromises = new Map();

const previewData = {
  profile: {
    fullName: "Ayesha Khan",
    publicAlias: "Ayesha K.",
    email: "ayesha.khan@example.com",
    mobile: "923009876543",
    cityId: "pakistan-punjab-lahore",
    cityName: "Lahore",
    province: "Punjab",
    country: "Pakistan",
    provider: "google",
    photoPath: "assets/avatars/ayesha.jpg",
    approvedAt: Date.now() - 1000 * 60 * 60 * 24 * 18,
    memberSince: Date.now() - 1000 * 60 * 60 * 24 * 20
  },
  publicPosts: [
    {
      id: "pv-post-1", postType: "FOUND", status: "APPROVED", title: "Brown Leather Wallet near Liberty Market",
      category: "Wallet", brand: "Jafferjees", color: "Brown", cityName: "Lahore", province: "Punjab",
      approximateLocation: "Liberty Roundabout, Gulberg III",
      description: "Found a brown leather wallet with bank cards inside. Message privately with cardholder name and color details to verify.",
      photoUrl: "assets/photos/hero-wallet-640.webp", createdAt: Date.now() - 1000 * 60 * 90
    },
    {
      id: "pv-post-2", postType: "LOST", status: "APPROVED", title: "Toyota Car Keys with Green Leather Tag",
      category: "Keys", brand: "Toyota", color: "Silver / Green", cityName: "Lahore", province: "Punjab",
      approximateLocation: "Model Town Park Gate 2",
      description: "Lost my key set with a green leather fob after an evening walk. Reward of gratitude only — please message in-app.",
      photoUrl: "assets/photos/lost-keys-640.webp", createdAt: Date.now() - 1000 * 60 * 240
    },
    {
      id: "pv-post-3", postType: "FOUND", status: "APPROVED", title: "Black Smartphone on Park Bench",
      category: "Mobile", brand: "Samsung", color: "Black", cityName: "Islamabad", province: "Islamabad Capital Territory",
      approximateLocation: "F-9 Park Jogging Track",
      description: "Found an unlocked-screen Android phone on a bench. Kept safely; confirm lockscreen wallpaper to claim.",
      photoUrl: "assets/photos/found-smartphone-640.webp", createdAt: Date.now() - 1000 * 60 * 420
    },
    {
      id: "pv-post-4", postType: "LOST", status: "APPROVED", title: "Dark Green Student Backpack & Notebooks",
      category: "Bag", brand: "Camel Mountain", color: "Dark Green", cityName: "Karachi", province: "Sindh",
      approximateLocation: "University Road Bus Stop",
      description: "Left my backpack containing semester notes and an empty pouch. Please help return it safely.",
      photoUrl: "assets/photos/personal-bag-640.webp", createdAt: Date.now() - 1000 * 60 * 780
    },
    {
      id: "pv-post-5", postType: "STOLEN", status: "APPROVED", title: "Black Honda CD 125 Stolen near Cantt Bazar",
      category: "Vehicles", brand: "Honda", color: "Black", cityName: "Lahore", province: "Punjab",
      approximateLocation: "Cantt Main Market Parking",
      description: "Stolen motorcycle with slight scratch on the tank side. If spotted, please message privately without sharing personal phone numbers.",
      photoUrl: "", createdAt: Date.now() - 1000 * 60 * 55
    }
  ],
  myPosts: [
    {
      id: "pv-my-1", postType: "LOST", status: "APPROVED", title: "Toyota Car Keys with Green Leather Tag",
      category: "Keys", brand: "Toyota", color: "Silver / Green", cityName: "Lahore", province: "Punjab",
      approximateLocation: "Model Town Park Gate 2", eventDate: new Date().toISOString().slice(0, 10),
      description: "Lost my key set with a green leather fob after an evening walk.",
      photoUrl: "assets/photos/lost-keys-640.webp", createdAt: Date.now() - 1000 * 60 * 240
    },
    {
      id: "pv-my-2", postType: "FOUND", status: "PENDING", title: "Blue Student ID & Metro Card Holder",
      category: "Documents", brand: "Unbranded", color: "Blue", cityName: "Lahore", province: "Punjab",
      approximateLocation: "Kalma Chowk Metro Station", eventDate: new Date().toISOString().slice(0, 10),
      description: "Found near the ticket counter; awaiting Admin moderation approval.",
      exactLocation: "Inside left zip pocket has metro slip #44",
      photoCount: 1,
      createdAt: Date.now() - 1000 * 60 * 45
    },
    {
      id: "pv-my-3", postType: "FOUND", status: "RETURNED", title: "Black Leather Cardholder & License",
      category: "Wallet", brand: "Jafferjees", color: "Black", cityName: "Lahore", province: "Punjab",
      approximateLocation: "Liberty Market Gate 3", eventDate: new Date().toISOString().slice(0, 10),
      description: "Handed over safely to the verified owner at Liberty Market main entrance.",
      returnedAt: Date.now() - 1000 * 60 * 60 * 24 * 3,
      createdAt: Date.now() - 1000 * 60 * 60 * 24 * 6
    }
  ],
  conversations: [
    {
      chatId: "pv-chat-1", postId: "pv-post-1", postTitle: "Brown Leather Wallet near Liberty Market",
      displayName: "Bilal Ahmed", cityName: "Lahore", photoPath: "assets/avatars/bilal.jpg", status: "OPEN", blockedByMe: false, unread: 1,
      lastMessageAt: Date.now() - 1000 * 60 * 12,
      lastMessagePreview: "Yes, the wallet also has a green metro receipt inside!"
    },
    {
      chatId: "pv-chat-2", postId: "pv-post-2", postTitle: "Toyota Car Keys with Green Leather Tag",
      displayName: "Sanaullah Khan", cityName: "Lahore", photoPath: "assets/avatars/sanaullah.jpg", status: "OPEN", blockedByMe: false, unread: 0,
      lastMessageAt: Date.now() - 1000 * 60 * 180,
      lastMessagePreview: "Can we meet near Model Town Gate 2 at 4 PM?"
    }
  ],
  messagesByChat: {
    "pv-chat-1": [
      { id: "m1", senderId: "preview-member", text: "Assalam-o-Alaikum, I saw your found wallet post near Liberty Market.", status: "SENT", createdAt: Date.now() - 1000 * 60 * 25 },
      { id: "m2", senderId: "pv-other-1", text: "Wa-Alaikum-Assalam! Could you confirm one detail from inside the wallet?", status: "SENT", createdAt: Date.now() - 1000 * 60 * 18 },
      { id: "m3", senderId: "pv-other-1", text: "Yes, the wallet also has a green metro receipt inside!", status: "SENT", createdAt: Date.now() - 1000 * 60 * 12 }
    ],
    "pv-chat-2": [
      { id: "m4", senderId: "pv-other-2", text: "Assalam-o-Alaikum, I found keys matching your Toyota tag description.", status: "SENT", createdAt: Date.now() - 1000 * 60 * 210 },
      { id: "m5", senderId: "preview-member", text: "Thank you so much! It has a small brass keyring too.", status: "SENT", createdAt: Date.now() - 1000 * 60 * 195 },
      { id: "m6", senderId: "pv-other-2", text: "Can we meet near Model Town Gate 2 at 4 PM?", status: "SENT", createdAt: Date.now() - 1000 * 60 * 180 }
    ]
  },
  notifications: [
    { id: "pv-n1", title: "New private chat message", message: "Bilal Ahmed replied about Brown Leather Wallet near Liberty Market.", read: false, createdAt: Date.now() - 1000 * 60 * 12 },
    { id: "pv-n2", title: "Possible match found", message: "A newly approved Found Keys post in Lahore matches your Lost report.", read: false, createdAt: Date.now() - 1000 * 60 * 110 },
    { id: "pv-n3", title: "+1 Hero Star awarded", message: "Admin verified your safe return for Samsung Charger Pouch.", read: true, createdAt: Date.now() - 1000 * 60 * 60 * 36 }
  ],
  returnedItems: [
    {
      id: "pv-ret-1", postType: "FOUND", title: "Black Leather Cardholder & Driving License",
      category: "Wallet", cityName: "Lahore", returnedAt: Date.now() - 1000 * 60 * 60 * 24 * 6,
      role: "FINDER", counterpartName: "Hamza Raza",
      description: "Handed over safely at Liberty Market main entrance after verifying license details."
    }
  ],
  rewards: {
    monthlyStars: 6, verifiedReturns: 6, heroBadge: false, starsToNextReward: 4,
    prizes: [{ month: "Last Month", stars: 10, approvedAt: Date.now() - 1000 * 60 * 60 * 24 * 32 }],
    history: [
      { stars: 1, at: Date.now() - 1000 * 60 * 60 * 24 * 2 },
      { stars: 1, at: Date.now() - 1000 * 60 * 60 * 24 * 6 },
      { stars: 1, at: Date.now() - 1000 * 60 * 60 * 24 * 11 }
    ]
  },
  communityMessages: [
    {
      id: "pv-comm-1",
      authorName: "Bilal A.",
      authorCity: "Lahore",
      authorBadge: "Verified Member",
      category: "Suggested Changes",
      rating: 5,
      message: "Separate Lost and Found columns in All Website Posts made finding matching reports super fast. Adding quick filter chips for top cities would make it even better.",
      status: "REPLIED",
      adminReply: "Great idea Bilal! We are adding quick city shortcuts in the next workspace polish release.",
      repliedByLabel: "Wapas Mila Admin",
      createdAt: Date.now() - 1000 * 60 * 60 * 6,
      repliedAt: Date.now() - 1000 * 60 * 60 * 3,
      isMine: false
    },
    {
      id: "pv-comm-2",
      authorName: "Ayesha K.",
      authorCity: "Lahore",
      authorBadge: "Verified Member",
      category: "Website Experience",
      rating: 5,
      message: "Privacy controls feel reassuring—no phone numbers are exposed and chats work smoothly on mobile.",
      status: "VISIBLE",
      adminReply: "",
      repliedByLabel: "",
      createdAt: Date.now() - 1000 * 60 * 60 * 18,
      repliedAt: 0,
      isMine: true
    }
  ]
};
let wsCommunityController = null;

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
const shortTimeText = ms => ms ? new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "";
function relativeTimeText(raw) {
  const ms = typeof raw === "number" ? raw : (Date.parse(raw || "") || toMs(raw));
  if (!ms) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return dayText(ms);
}
const empty = text => el("div", { class: "ws-empty", text });

function flash(message, type = "info") {
  const box = $("#flash");
  box.hidden = !message;
  box.className = `ws-msg ${type === "error" ? "error" : ""}`;
  box.textContent = message || "";
}

function wsConfirm({ title = "Confirm Action", text, okText = "Confirm", danger = false }) {
  return new Promise(resolve => {
    const dlg = $("#wsConfirmDialog");
    if (!dlg) { resolve(false); return; }
    $("#wsConfirmTitle").textContent = title;
    $("#wsConfirmText").textContent = text;
    const okBtn = $("#wsConfirmOk");
    const cancelBtn = $("#wsConfirmCancel");
    okBtn.textContent = okText;
    okBtn.className = `wbtn small ${danger ? "danger" : ""}`.trim();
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

function wsPrompt({ title = "Provide Details", hint = "", minLength = 5, submitText = "Submit" }) {
  return new Promise(resolve => {
    const dlg = $("#wsPromptDialog");
    if (!dlg) { resolve(null); return; }
    $("#wsPromptTitle").textContent = title;
    $("#wsPromptHint").textContent = hint;
    const input = $("#wsPromptInput");
    input.value = "";
    input.minLength = minLength;
    $("#wsPromptSubmit").textContent = submitText;
    const form = $("#wsPromptForm");
    const cancelBtn = $("#wsPromptCancel");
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
        flash(`Please enter at least ${minLength} characters.`, "error");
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

function isSafeImageUrl(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  const trimmed = url.trim();
  if (trimmed.startsWith("profile-photos/")) return false;
  if (trimmed.startsWith("assets/") || trimmed.startsWith("/api/") || trimmed.startsWith("blob:") || trimmed.startsWith("data:image/")) return true;
  if (/^https:\/\//i.test(trimmed)) return true;
  return false;
}

async function startChatFromPost(post, btn = null) {
  if (!post?.id) return;
  if (post.isOwner) {
    const dlg = $("#wsItemDetailDialog");
    if (dlg?.open) dlg.close();
    location.hash = "#posts";
    flash("This is your own post — manage it under My Posts.");
    return;
  }
  const dlg = $("#wsItemDetailDialog");
  if (isPreview) {
    let target = previewData.conversations.find(c => c.postId === post.id);
    if (!target) {
      const chatId = `pv-chat-${post.id}`;
      target = {
        chatId,
        postId: post.id,
        postTitle: post.title || "Item Post",
        displayName: post.postType === "FOUND" ? "Community Finder" : "Item Owner",
        cityName: post.cityName || "Pakistan",
        photoPath: "",
        status: "OPEN",
        blockedByMe: false,
        unread: 0,
        lastMessageAt: Date.now(),
        lastMessagePreview: "New conversation started"
      };
      previewData.conversations.unshift(target);
      previewData.messagesByChat[chatId] = [
        {
          id: `m-init-${Date.now()}`,
          senderId: "pv-other-host",
          text: `Assalam-o-Alaikum! You opened chat for "${post.title}". Send a message below to verify details.`,
          status: "SENT",
          createdAt: Date.now()
        }
      ];
    }
    if (dlg?.open) dlg.close();
    pendingChatToOpen = target;
    location.hash = "#messages";
    return;
  }

  const prevText = btn?.textContent || "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Opening...";
  }
  try {
    const res = await apiJson("/chats", "POST", { postId: post.id });
    const chatId = res.chatId;
    if (dlg?.open) dlg.close();
    location.href = `chat.html?chat=${encodeURIComponent(chatId)}`;
    return;
  } catch (error) {
    flash(error.message || "Could not start private chat.", "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText || "Message";
    }
  }
}

function openChatForOwnPost(post, btn) {
  const dlg = $("#wsItemDetailDialog");
  const list = isPreview ? (previewData.conversations || []) : (Array.isArray(conversations) ? conversations : []);
  const matched = list.find(c => c.postId === post?.id);
  if (dlg?.open) dlg.close();
  if (matched) {
    if (!isPreview) {
      location.href = `chat.html?chat=${encodeURIComponent(matched.chatId)}`;
      return;
    }
    pendingChatToOpen = matched;
    location.hash = "#messages";
    return;
  }
  const st = String(post?.status || "").toUpperCase();
  if (st === "PENDING") {
    flash("Your post is waiting for Admin approval. Opening Support so you can message Admin if needed.");
    location.hash = "#support";
    return;
  }
  if (!isPreview) {
    location.href = "chat.html";
    return;
  }
  location.hash = "#messages";
  flash(btn ? "Opening your Chat Inbox for messages about this post." : "Chat Inbox opened.");
}

function openItemDetailModal(item, opts = {}) {
  if (!item) return;
  const dlg = $("#wsItemDetailDialog");
  if (!dlg) return;
  const isOwner = Boolean(item.isOwner || opts.isOwner);
  const statusUpper = String(item.status || (opts.isReturned ? "RETURNED" : "APPROVED")).toUpperCase();
  const isReturned = statusUpper === "RETURNED" || item.closedReason === "RETURNED_BY_OWNER" || opts.isReturned;
  const isPending = statusUpper === "PENDING";
  const img = $("#wsItemDlgImg");
  if (img) {
    const canTryPublicPhoto = !isPending && !isReturned && item.photoCount > 0 && item.id;
    const photoSrc = item.photoUrl || opts.resolvedPhotoUrl || (canTryPublicPhoto ? `${API_BASE}/api/public/posts/${encodeURIComponent(item.id)}/photos/0` : "");
    if (photoSrc && isSafeImageUrl(photoSrc)) {
      img.src = photoSrc;
      img.hidden = false;
      img.onerror = () => { img.hidden = true; img.removeAttribute("src"); };
    } else if (isReturned && item.photoCount > 0 && item.id && !isPreview) {
      img.removeAttribute("src");
      img.hidden = true;
      authorizedImage(`/me/returned-items/${encodeURIComponent(item.id)}/photos/0`, `ret:${item.id}`)
        .then(url => {
          if (dlg.open) {
            img.src = url;
            img.hidden = false;
          }
        }).catch(() => {});
    } else {
      img.removeAttribute("src");
      img.hidden = true;
    }
  }
  const typeTag = $("#wsItemDlgType");
  if (typeTag) {
    typeTag.textContent = item.postType || "LOST";
    typeTag.className = `ws-tag ${item.postType || "LOST"}`;
  }
  const statusTag = $("#wsItemDlgStatus");
  if (statusTag) {
    if (isOwner || isPending || isReturned) {
      statusTag.hidden = false;
      const statusLabel = isReturned ? "RETURNED" : statusUpper === "APPROVED" ? "LIVE" : statusUpper;
      statusTag.textContent = statusLabel;
      statusTag.className = `ws-tag ${isReturned ? "RETURNED" : statusUpper === "APPROVED" ? "LIVE" : statusUpper}`;
    } else {
      statusTag.hidden = true;
    }
  }
  const when = relativeTimeText(item.returnedAt || item.publishedAt || item.createdAt);
  if ($("#wsItemDlgMeta")) {
    $("#wsItemDlgMeta").textContent = [item.category, item.cityName, item.approximateLocation, when].filter(Boolean).join(" · ");
  }
  if ($("#wsItemDlgTitle")) $("#wsItemDlgTitle").textContent = item.title || "Item Details";
  const trackerEl = $("#wsItemDlgTracker");
  if (trackerEl) {
    if (isOwner || isPending || isReturned) {
      trackerEl.replaceChildren(buildPostStatusTracker({ ...item, status: isReturned ? "RETURNED" : statusUpper }));
      trackerEl.hidden = false;
    } else {
      trackerEl.replaceChildren();
      trackerEl.hidden = true;
    }
  }
  const specsEl = $("#wsItemDlgSpecs");
  if (specsEl) {
    const specs = [
      item.cityName ? `City: ${item.cityName}` : "",
      item.province ? `Province: ${item.province}` : "",
      item.approximateLocation ? `Area: ${item.approximateLocation}` : "",
      item.brand ? `Brand: ${item.brand}` : "",
      item.color ? `Colour: ${item.color}` : "",
      item.eventDate ? `Date: ${item.eventDate}` : "",
      item.returnedAt ? `Returned: ${dayText(item.returnedAt)}` : "",
      item.counterpartName ? `${item.role === "OWNER" ? "Returned by" : "Returned to"}: ${item.counterpartName}` : ""
    ].filter(Boolean);
    specsEl.replaceChildren(...specs.map(s => el("span", { class: "ws-dlg-spec", text: s })));
    specsEl.hidden = !specs.length;
  }
  if ($("#wsItemDlgDesc")) {
    $("#wsItemDlgDesc").textContent = item.description || (isPending ? "Submitted and waiting for Admin approval." : "Verified community post.");
  }
  const privateEl = $("#wsItemDlgPrivate");
  if (privateEl) {
    const privateText = isOwner ? String(item.exactLocation || item.privateClues || "").trim() : "";
    if (privateText) {
      privateEl.replaceChildren(
        el("strong", { text: "Private Verification Clues (Only You & Admin)" }),
        el("span", { text: privateText })
      );
      privateEl.hidden = false;
    } else {
      privateEl.replaceChildren();
      privateEl.hidden = true;
    }
  }
  const ownerActs = $("#wsItemDlgOwnerActs");
  if (ownerActs) {
    if (isOwner && statusUpper !== "REMOVED" && !isReturned && !opts.isReturned) {
      ownerActs.replaceChildren(
        el("button", {
          class: "wbtn ghost small",
          type: "button",
          text: "Edit Post",
          onclick: () => { dlg.close(); openEditPostDialog(item); }
        }),
        el("button", {
          class: "wbtn small",
          type: "button",
          text: "Mark Returned",
          onclick: async () => {
            if (!(await wsConfirm({
              title: "Mark Item Returned",
              text: "Kya yeh cheez wapas mil gayi hai? Confirm karne par yeh public list se band ho jayegi.",
              okText: "Yes, Returned"
            }))) return;
            try {
              await apiJson(`/posts/${encodeURIComponent(item.id)}/close`, "POST", { reason: "RETURNED_BY_OWNER" });
              dlg.close();
              flash("Alhamdulillah! Post marked as returned.");
              postsCache = null;
              await loadDashboard();
              renderPosts();
            } catch (err) { flash(err.message, "error"); }
          }
        }),
        el("button", {
          class: "wbtn danger small",
          type: "button",
          text: "Delete",
          onclick: async () => {
            if (!(await wsConfirm({
              title: "Delete Listing",
              text: "Remove this post permanently from public listings?",
              okText: "Delete Post",
              danger: true
            }))) return;
            try {
              await apiJson(`/posts/${encodeURIComponent(item.id)}`, "DELETE");
              dlg.close();
              flash("Post removed.");
              postsCache = null;
              await loadDashboard();
              renderPosts();
            } catch (err) { flash(err.message, "error"); }
          }
        })
      );
      ownerActs.hidden = false;
    } else if (isReturned && item.certificateId) {
      ownerActs.replaceChildren(
        el("a", {
          class: "wbtn small",
          href: `certificate.html?id=${encodeURIComponent(item.certificateId)}`,
          text: "View Certificate"
        })
      );
      ownerActs.hidden = false;
    } else {
      ownerActs.replaceChildren();
      ownerActs.hidden = true;
    }
  }
  const fullLink = $("#wsItemDlgFullLink");
  if (fullLink) {
    const canOpenPostPage = !isPreview && Boolean(item.id) && (statusUpper === "APPROVED" || isOwner);
    if (canOpenPostPage) {
      const targetUrl = `post.html?id=${encodeURIComponent(item.id)}`;
      fullLink.href = targetUrl;
      fullLink.textContent = statusUpper === "APPROVED" ? "Full Page & Matches" : "Full Page";
      fullLink.onclick = ev => {
        ev.preventDefault();
        dlg.close();
        location.href = targetUrl;
      };
      fullLink.hidden = false;
    } else if (isPreview) {
      fullLink.href = "#explore";
      fullLink.textContent = "Full Page & Matches";
      fullLink.onclick = ev => {
        ev.preventDefault();
        dlg.close();
        flash("Full post & matches page opens live when signed in with your account.");
      };
      fullLink.hidden = false;
    } else {
      fullLink.onclick = null;
      fullLink.hidden = true;
    }
  }
  const dlgShare = $("#wsItemDlgShare");
  if (dlgShare) {
    dlgShare.replaceChildren(createShareBar({ ...item, status: statusUpper }, {
      compact: true,
      onCopy: ok => { if (ok) flash("Ready-made message & Wapas Mila link copied!"); }
    }));
  }
  const chatBtn = $("#wsItemDlgChat");
  if (chatBtn) {
    if (isOwner) {
      const list = isPreview ? (previewData.conversations || []) : (Array.isArray(conversations) ? conversations : []);
      const hasChat = list.some(c => c.postId === item.id);
      chatBtn.textContent = hasChat ? "Open Messages" : (isPending ? "Message Admin" : "Messages");
      chatBtn.onclick = () => openChatForOwnPost(item, chatBtn);
    } else {
      chatBtn.textContent = item.postType === "FOUND" ? "Message Finder" : item.postType === "STOLEN" ? "Report Sighting" : "Message Owner";
      chatBtn.onclick = () => startChatFromPost(item, chatBtn);
    }
  }
  $("#wsItemDlgClose").onclick = () => dlg.close();
  dlg.showModal();
}
const openPreviewItemModal = openItemDetailModal;

function openSharePostDialog(post, { justCreated = false } = {}) {
  const dlg = $("#wsSharePostDialog");
  if (!dlg) return;
  const data = buildPostShareData(post);
  if ($("#wsSharePostBadge")) {
    $("#wsSharePostBadge").textContent = justCreated
      ? (data.isLive ? "Post Live!" : "Post Submitted!")
      : "Share Post";
  }
  if ($("#wsSharePostTitle")) {
    $("#wsSharePostTitle").textContent = justCreated
      ? "Share Your Post on WhatsApp & Facebook"
      : "Share on WhatsApp & Facebook";
  }
  if ($("#wsSharePostHint")) {
    $("#wsSharePostHint").textContent = data.isLive
      ? "Your post is live! Tap WhatsApp or Facebook below to share it with your Wapas Mila link in one click."
      : "Your post is waiting for Admin approval. Share this ready-made message with https://wapasmila.store in your WhatsApp & Facebook groups right now!";
  }
  if ($("#wsSharePostPreview")) $("#wsSharePostPreview").textContent = data.message;
  if ($("#wsSharePostLinkText")) $("#wsSharePostLinkText").textContent = data.postUrl;
  if ($("#wsSharePostBar")) {
    $("#wsSharePostBar").replaceChildren(createShareBar(post, {
      onCopy: ok => { if (ok) flash("Message & Wapas Mila link copied! Paste it in any group."); }
    }));
  }
  if ($("#wsSharePostClose")) $("#wsSharePostClose").onclick = () => dlg.close();
  dlg.showModal();
}

function previewApiResponse(path, method, body) {
  if (path === "/me/dashboard") {
    const unreadMessages = previewData.conversations.reduce((s, c) => s + (c.unread || 0), 0);
    return {
      profile: previewData.profile,
      stats: {
        totalLostPosts: previewData.publicPosts.filter(p => p.postType === "LOST").length,
        totalFoundPosts: previewData.publicPosts.filter(p => p.postType === "FOUND").length,
        totalStolenPosts: previewData.publicPosts.filter(p => p.postType === "STOLEN").length,
        activePosts: previewData.myPosts.filter(p => p.status === "APPROVED").length,
        returnedItems: previewData.returnedItems.length,
        pendingRequests: previewData.myPosts.filter(p => p.status === "PENDING").length,
        unreadMessages,
        rewardsEarned: previewData.rewards.monthlyStars,
        stars: previewData.rewards.monthlyStars
      },
      activity: [
        { title: "Bilal Ahmed sent a reply", detail: "Brown Leather Wallet near Liberty Market", at: Date.now() - 1000 * 60 * 12, href: "#messages" },
        { title: "New smart match detected in Lahore", detail: "Toyota Car Keys · Model Town", at: Date.now() - 1000 * 60 * 110, href: "#explore" },
        { title: "Submitted Found post for review", detail: "Blue Student ID & Metro Card Holder", at: Date.now() - 1000 * 60 * 45, href: "#posts" }
      ],
      gallery: previewData.publicPosts,
      conversations: previewData.conversations
    };
  }
  if (path === "/public/posts") return { posts: previewData.publicPosts };
  if (path === "/me/chats") return { conversations: previewData.conversations };
  if (path === "/me/returned-items") return { items: previewData.returnedItems };
  if (path === "/me/rewards") return previewData.rewards;
  if (path.endsWith("/attachments")) return { attachments: [] };
  const readMatch = /^\/chats\/([^/]+)\/read$/.exec(path);
  if (readMatch && method === "POST") {
    const c = previewData.conversations.find(item => item.chatId === decodeURIComponent(readMatch[1]));
    if (c) c.unread = 0;
    return { ok: true };
  }
  const msgMatch = /^\/chats\/([^/]+)\/messages$/.exec(path);
  if (msgMatch && method === "POST") {
    const chatId = decodeURIComponent(msgMatch[1]);
    const list = previewData.messagesByChat[chatId] || (previewData.messagesByChat[chatId] = []);
    const text = String(body?.text || "").trim();
    list.push({ id: "m-" + Date.now(), senderId: user.uid, text, status: "SENT", createdAt: Date.now() });
    const c = previewData.conversations.find(item => item.chatId === chatId);
    if (c) { c.lastMessagePreview = text; c.lastMessageAt = Date.now(); }
    return { ok: true };
  }
  const blockMatch = /^\/chats\/([^/]+)\/block$/.exec(path);
  if (blockMatch && method === "POST") {
    const c = previewData.conversations.find(item => item.chatId === decodeURIComponent(blockMatch[1]));
    if (c) c.blockedByMe = Boolean(body?.blocked);
    return { ok: true };
  }
  if (path === "/posts" && method === "POST") {
    const newPost = {
      id: "pv-my-" + Date.now(),
      status: "PENDING",
      createdAt: Date.now(),
      ...body
    };
    previewData.myPosts.unshift(newPost);
    return { ok: true, id: newPost.id, status: "PENDING" };
  }
  const postEditMatch = /^\/posts\/([^/]+)$/.exec(path);
  if (postEditMatch && method === "PUT") {
    const id = decodeURIComponent(postEditMatch[1]);
    if (id === "__new__") {
      previewData.myPosts.unshift({
        id: "pv-my-" + Date.now(),
        status: "PENDING",
        createdAt: Date.now(),
        ...body
      });
    } else {
      const target = previewData.myPosts.find(p => p.id === id);
      if (target) Object.assign(target, body);
    }
    return { ok: true };
  }
  if (postEditMatch && method === "DELETE") {
    const id = decodeURIComponent(postEditMatch[1]);
    previewData.myPosts = previewData.myPosts.filter(p => p.id !== id);
    return { ok: true };
  }
  const closeMatch = /^\/posts\/([^/]+)\/close$/.exec(path);
  if (closeMatch && method === "POST") {
    const target = previewData.myPosts.find(p => p.id === decodeURIComponent(closeMatch[1]));
    if (target) target.status = "CLOSED";
    return { ok: true };
  }
  const notifReadMatch = /^\/notifications\/([^/]+)\/read$/.exec(path);
  if (notifReadMatch && method === "POST") {
    const n = previewData.notifications.find(item => item.id === decodeURIComponent(notifReadMatch[1]));
    if (n) n.read = true;
    return { ok: true };
  }
  if (path === "/account/profile" && method === "POST") {
    previewData.profile.fullName = body.fullName || previewData.profile.fullName;
    previewData.profile.publicAlias = body.publicAlias || "";
    return { ok: true };
  }
  return { ok: true };
}

async function api(path, method = "GET", body, _retried = false) {
  if (isPreview) {
    const payload = previewApiResponse(path, method, body);
    return { ok: true, json: async () => payload, blob: async () => new Blob() };
  }
  const token = await user.getIdToken(_retried);
  const response = await A.withTimeout(
    fetch(`${API_BASE}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined
    }),
    15000,
    "Server took too long to respond. Please try again."
  );
  if (response.status === 403 && !_retried && typeof user.getIdToken === "function") {
    return api(path, method, body, true);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || "Request failed"), { status: response.status, data });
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

function resolveCachedProfilePhoto(photoPath) {
  const key = `avatar:${photoPath}`;
  if (photoUrls.has(key)) return Promise.resolve(photoUrls.get(key));
  if (photoPromises.has(key)) return photoPromises.get(key);
  const req = readProfilePhoto(photoPath).then(blob => {
    const url = URL.createObjectURL(blob);
    photoUrls.set(key, url);
    return url;
  }).finally(() => {
    photoPromises.delete(key);
  });
  photoPromises.set(key, req);
  return req;
}

function avatar(node, name, photoPath, fallbackUrl = "") {
  if (!node) return;
  const initial = (name || "?").trim().charAt(0).toUpperCase();
  node.textContent = initial;
  const apply = url => {
    const img = el("img", { src: url, alt: `${name || "Member"} photo`, referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => {
      if (fallbackUrl && img.src !== fallbackUrl && isSafeImageUrl(fallbackUrl)) {
        img.src = fallbackUrl;
      } else {
        node.textContent = initial;
      }
    });
    node.textContent = "";
    node.append(img);
  };
  if (photoPath && isSafeImageUrl(photoPath)) {
    apply(photoPath);
    return;
  }
  if (!photoPath) {
    if (fallbackUrl && isSafeImageUrl(fallbackUrl)) apply(fallbackUrl);
    return;
  }
  resolveCachedProfilePhoto(photoPath).then(apply).catch(() => {
    if (fallbackUrl && isSafeImageUrl(fallbackUrl)) apply(fallbackUrl);
  });
}

function getEffectivePhotoPath(explicitPath) {
  if (explicitPath) return explicitPath;
  return !isPreview && user?.uid ? `profile-photos/${user.uid}/avatar.jpg` : "";
}

function syncProfileChrome() {
  if (!dash?.profile) return;
  const p = dash.profile;
  const effectivePath = getEffectivePhotoPath(p.photoPath);
  const googleFallback = !isPreview ? (user?.photoURL || "") : "";
  avatar($("#topAvatar"), p.fullName, effectivePath, googleFallback);
  avatar($("#sideUserAvatar"), p.fullName, effectivePath, googleFallback);
  if ($("#topUserName")) $("#topUserName").textContent = (p.publicAlias || p.fullName || "Member").split(" ")[0];
  if ($("#topUserCity")) $("#topUserCity").textContent = p.cityName || "Verified";
  if ($("#sideUserName")) $("#sideUserName").textContent = p.fullName || "Member";
  if ($("#sideUserCity")) $("#sideUserCity").textContent = [p.cityName, "Verified"].filter(Boolean).join(" · ");
  if ($("#sideUserCard")) $("#sideUserCard").hidden = false;
  if ($("#missingPhotoAlert")) {
    $("#missingPhotoAlert").hidden = Boolean(p.photoPath || isSafeImageUrl(googleFallback));
  }
  if (!p.photoPath && effectivePath) {
    resolveCachedProfilePhoto(effectivePath).then(() => {
      p.photoPath = effectivePath;
      if (profile) profile.profilePhotoPath = effectivePath;
      if ($("#missingPhotoAlert")) $("#missingPhotoAlert").hidden = true;
      if ($("#accPhotoNote")) $("#accPhotoNote").textContent = "Mandatory profile photo active and visible to signed-in members.";
      if (currentSection === "profile") renderProfile();
    }).catch(() => {});
  }
}

async function handleMemberPhotoUpload(file, labelNode) {
  if (!file) return;
  const prevLabel = labelNode?.textContent || "Change Profile Photo";
  if (labelNode) labelNode.textContent = "Uploading...";
  try {
    if (isPreview) {
      const localUrl = URL.createObjectURL(file);
      previewData.profile.photoPath = localUrl;
      dash.profile.photoPath = localUrl;
      syncProfileChrome();
      if ($("#dashAvatar")) avatar($("#dashAvatar"), dash.profile.fullName, localUrl);
      if ($("#accAvatar")) avatar($("#accAvatar"), dash.profile.fullName, localUrl);
      if (currentSection === "profile") renderProfile();
      flash("Profile photo updated in preview.");
      return;
    }
    const photoPath = await A.uploadProfilePhoto(user, file);
    await apiJson("/account/profile", "POST", {
      fullName: dash.profile.fullName,
      publicAlias: dash.profile.publicAlias || "",
      photoPath
    }).catch(() => {});
    const previewBlob = await precompressProfilePhoto(file).catch(() => file);
    const localUrl = URL.createObjectURL(previewBlob || file);
    const defaultPath = `profile-photos/${user.uid}/avatar.jpg`;
    for (const cacheKey of [`avatar:${photoPath}`, `avatar:${defaultPath}`]) {
      photoPromises.delete(cacheKey);
      const oldUrl = photoUrls.get(cacheKey);
      if (oldUrl && oldUrl.startsWith("blob:") && oldUrl !== localUrl) {
        URL.revokeObjectURL(oldUrl);
      }
      photoUrls.set(cacheKey, localUrl);
    }
    dash.profile.photoPath = photoPath;
    if (profile) profile.profilePhotoPath = photoPath;
    syncProfileChrome();
    if ($("#dashAvatar")) avatar($("#dashAvatar"), dash.profile.fullName, localUrl);
    if ($("#accAvatar")) avatar($("#accAvatar"), dash.profile.fullName, localUrl);
    if ($("#topAvatar")) avatar($("#topAvatar"), dash.profile.fullName, localUrl);
    if ($("#sideUserAvatar")) avatar($("#sideUserAvatar"), dash.profile.fullName, localUrl);
    if ($("#missingPhotoAlert")) $("#missingPhotoAlert").hidden = true;
    if ($("#accPhotoNote")) $("#accPhotoNote").textContent = "Mandatory profile photo active and visible to signed-in members.";
    if (currentSection === "profile") renderProfile();
    flash("Profile photo updated successfully.");
  } catch (err) {
    flash(A.friendlyError ? A.friendlyError(err) : err.message, "error");
  } finally {
    if (labelNode) labelNode.textContent = prevLabel;
  }
}

function stat(value, label, href) {
  return el(href ? "a" : "div", { class: "ws-card ws-stat", ...(href ? { href, style: "text-decoration:none;color:inherit" } : {}) },
    el("b", { text: String(value ?? 0) }), el("span", { text: label }));
}

function itemCard(item, { href, imageNode, tags = [], footerNode = null } = {}) {
  const phLabel = item.postType === "FOUND" ? "Found" : item.postType === "STOLEN" ? "Stolen" : "Lost";
  const media = imageNode || el("div", { class: `ph${item.postType === "STOLEN" ? " is-stolen" : ""}`, text: phLabel });
  const when = relativeTimeText(item.publishedAt || item.createdAt);
  return el(href ? "a" : "div", { class: "ws-item", ...(href ? { href } : {}) }, media,
    el("div", { class: "ws-item-body" },
      el("div", { class: "ws-item-meta-line" },
        el("div", {}, ...tags.map(tag => el("span", { class: `ws-tag ${tag}`, text: tag, style: "margin-right:6px" }))),
        when ? el("span", { class: "ws-item-time", text: when }) : null),
      el("b", { text: item.title || "Untitled" }),
      el("small", { text: [item.category, item.cityName].filter(Boolean).join(" · ") }),
      footerNode));
}

function publicImage(item) {
  return item.photoCount > 0 || item.photoUrl
    ? el("img", { src: item.photoUrl || `${API_BASE}/api/public/posts/${encodeURIComponent(item.id)}/photos/0`, alt: "", loading: "lazy" })
    : null;
}

function buildMemberPostCard(post) {
  const msgLabel = post.postType === "FOUND"
    ? "Message Finder"
    : post.postType === "STOLEN"
      ? "Report Sighting"
      : "Message Owner";
  const actionBtn = post.isOwner
    ? el("a", {
      class: "wbtn ghost small ws-item-msg-btn",
      href: "#posts",
      text: "Manage Post",
      onclick: ev => ev.stopPropagation()
    })
    : el("button", {
      class: `wbtn small ws-item-msg-btn${post.postType === "STOLEN" ? " stolen" : ""}`,
      type: "button",
      text: msgLabel,
      onclick: ev => {
        ev.stopPropagation();
        startChatFromPost(post, ev.currentTarget);
      }
    });
  const shareBtn = el("button", {
    class: "wbtn ghost small ws-item-share-btn",
    type: "button",
    "aria-label": `Share ${post.title || "post"} on WhatsApp or Facebook`,
    title: "Share on WhatsApp / Facebook",
    onclick: ev => {
      ev.stopPropagation();
      openSharePostDialog(post);
    }
  }, navSvg("M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"), el("span", { text: "Share" }));
  const areaHint = post.approximateLocation ? el("small", { text: post.approximateLocation }) : null;
  const foot = el("div", { class: "ws-item-card-foot" }, actionBtn, shareBtn);
  const card = itemCard(post, {
    imageNode: publicImage(post),
    tags: [post.postType],
    footerNode: el("div", { style: "display:flex;flex-direction:column;gap:4px;margin-top:auto" }, areaHint, foot)
  });
  card.classList.add("ws-item-interactive");
  card.setAttribute("tabindex", "0");
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `${post.postType}: ${post.title || "Item"} — click to inspect or message`);
  card.addEventListener("click", () => openItemDetailModal(post));
  card.addEventListener("keydown", ev => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openItemDetailModal(post);
    }
  });
  return card;
}

// ---------- navigation ----------
function navSvg(pathData) {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", pathData);
  icon.append(shape);
  return icon;
}

function setSettingsNavOpen(open) {
  const btn = $("#settingsToggleBtn");
  const sub = $("#settingsSubNav");
  if (!btn || !sub) return;
  const next = Boolean(open);
  sub.hidden = !next;
  btn.setAttribute("aria-expanded", String(next));
  btn.classList.toggle("is-open", next);
}

function buildNav() {
  const nav = $("#nav");
  nav.replaceChildren();
  nav.append(el("span", { class: "ws-nav-label", text: "Workspace" }));
  for (const key of PRIMARY_NAV) {
    const entry = SECTIONS[key];
    if (!entry) continue;
    const [label, path] = entry;
    const link = el("a", { href: `#${key}`, "data-key": key }, navSvg(path), el("span", { text: label }));
    if (key === "messages") link.append(el("span", { class: "ws-pill", id: "pill-messages", hidden: true, text: "0" }));
    else if (key === "allposts") link.append(el("span", { class: "ws-pill ws-pill-soft", id: "pill-allposts", hidden: true, text: "0" }));
    nav.append(link);
  }

  nav.append(el("span", { class: "ws-nav-label", text: "Preferences" }));
  const chevron = navSvg("m6 9 6 6 6-6");
  chevron.classList.add("ws-settings-chevron");
  const settingsBtn = el("button", {
    class: "ws-settings-toggle",
    id: "settingsToggleBtn",
    type: "button",
    "aria-expanded": "false",
    "aria-controls": "settingsSubNav",
    onclick: () => {
      const sub = $("#settingsSubNav");
      setSettingsNavOpen(sub ? sub.hidden : true);
    }
  },
    navSvg(SECTIONS.account[1]),
    el("span", { text: "Settings" }),
    el("span", { class: "ws-pill", id: "pill-settings", hidden: true, text: "0" }),
    chevron);

  const subWrap = el("div", { class: "ws-settings-sub", id: "settingsSubNav", hidden: true });
  for (const key of SETTINGS_NAV) {
    const entry = SECTIONS[key];
    if (!entry) continue;
    const [defaultLabel, path] = entry;
    const label = SETTINGS_LABELS[key] || defaultLabel;
    const link = el("a", { href: `#${key}`, "data-key": key }, navSvg(path), el("span", { text: label }));
    if (key === "notifications") {
      link.append(el("span", { class: "ws-pill", id: "pill-notifications", hidden: true, text: "0" }));
    }
    subWrap.append(link);
  }

  nav.append(el("div", { class: "ws-nav-settings" }, settingsBtn, subWrap));

  const out = el("button", { class: "ws-logout", type: "button", onclick: async () => {
    if (isPreview) { location.href = "index.html"; return; }
    await A.logout(); location.href = "login.html";
  } },
    navSvg("M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"),
    el("span", { text: isPreview ? "Exit Preview" : "Logout" }));
  nav.append(out);
}

function setPill(id, count) {
  const value = count > 99 ? "99+" : String(count);
  const pill = $(`#${id}`);
  if (pill) {
    pill.hidden = !count;
    pill.textContent = value;
  }
  if (id === "pill-messages") {
    const mob = $("#mob-pill-messages");
    if (mob) {
      mob.hidden = !count;
      mob.textContent = value;
    }
  }
  if (id === "pill-notifications") {
    const settingsPill = $("#pill-settings");
    if (settingsPill) {
      settingsPill.hidden = !count;
      settingsPill.textContent = value;
    }
    const hubCount = $("#hubNotifCount");
    if (hubCount) {
      hubCount.hidden = !count;
      hubCount.textContent = value;
    }
  }
}

function route() {
  const key = (location.hash || "#dashboard").slice(1);
  if (key === "shop") { location.replace("shop-manager.html"); return; }
  show(SECTIONS[key] ? key : "dashboard");
}

function show(key) {
  currentSection = key;
  const domKey = key === "ai" ? "dashboard" : (BROWSE[key] !== undefined ? "explore" : key);
  document.querySelectorAll(".ws-section").forEach(section => { section.hidden = section.id !== `sec-${domKey}`; });
  const navActiveKey = (key === "explore" || key === "lost" || key === "found" || key === "stolen") ? "allposts" : key;
  const inSettings = SETTINGS_NAV.includes(navActiveKey);
  document.querySelectorAll("#nav a").forEach(link => {
    if (link.dataset.key === navActiveKey) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  $("#settingsToggleBtn")?.classList.toggle("has-active", inSettings);
  if (inSettings) setSettingsNavOpen(true);
  document.querySelectorAll("#wsMobileNav a").forEach(link => {
    const targetKey = link.dataset.key;
    const isMatch = targetKey === key
      || (targetKey === "dashboard" && key === "ai")
      || (targetKey === "allposts" && (key === "explore" || key === "lost" || key === "found" || key === "stolen"))
      || (targetKey === "account" && inSettings);
    if (isMatch) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
  });
  $("#ws").classList.remove("open");
  $("#wsTopBar")?.classList.remove("is-search-open");
  $("#wsMobSearchBtn")?.setAttribute("aria-expanded", "false");
  if ($("#wsTopSectionLabel")) {
    $("#wsTopSectionLabel").textContent = key === "dashboard" ? "User Workspace" : SECTIONS[key][0];
  }
  flash("");
  document.title = key === "dashboard"
    ? "User Workspace - Wapas Mila"
    : `${SECTIONS[key][0]} · User Workspace - Wapas Mila`;
  if (key === "dashboard" || key === "ai") {
    renderDashboard();
    if (key === "ai") {
      requestAnimationFrame(() => {
        $("#wsAiCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
        $("#wsAiInput")?.focus({ preventScroll: true });
      });
    }
  }
  else if (key === "allposts") renderAllPosts();
  else if (key in BROWSE) renderBrowse(key);
  else if (key === "messages") renderMessages();
  else if (key === "posts") renderPosts();
  else if (key === "returned") renderReturned($("#returnedHistoryGrid"));
  else if (key === "notifications") renderNotifications();
  else if (key === "rewards") renderRewards();
  else if (key === "account") renderAccount();
  else if (key === "profile") renderProfile();
  else if (key === "community") renderCommunitySection();
  else if (key === "help") loadWorkspaceContactMessages();
}

function renderCommunitySection() {
  const mountEl = $("#wsCommunityMount");
  if (!mountEl) return;
  if (wsCommunityController) {
    wsCommunityController.reload();
    return;
  }
  const previewStore = {
    get messages() { return previewData.communityMessages; },
    set messages(next) { previewData.communityMessages = next; }
  };
  wsCommunityController = mountCommunityBoard({
    container: mountEl,
    user,
    profile: { ...(profile || {}), ...(dash?.profile || {}), status: "APPROVED" },
    previewMode: isPreview,
    previewStore,
    apiFetch: (path, method = "GET", body) => apiJson(path, method, body)
  });
}

// ---------- dashboard ----------
async function loadDashboard() {
  const payload = await apiJson("/me/dashboard");
  dash = {
    ...(payload || {}),
    profile: payload?.profile || {},
    stats: payload?.stats || {},
    activity: Array.isArray(payload?.activity) ? payload.activity : [],
    conversations: Array.isArray(payload?.conversations) ? payload.conversations : [],
    gallery: Array.isArray(payload?.gallery) ? payload.gallery : []
  };
  setPill("pill-messages", Number(dash.stats.unreadMessages || 0));
  conversations = dash.conversations;
}

function renderDashboard() {
  const fullName = String(dash?.profile?.fullName || user?.displayName || "Member");
  const name = fullName.split(" ")[0] || "member";
  setSafeStored(localStorage, "wm_user_first_name", fullName);
  const showFirstGuide = !isPreview && (isNewWelcome || getSafeStored(localStorage, "wm_first_welcome_pending") === "1");
  $("#welcome").textContent = showFirstGuide
    ? `Dil Se Khush Amdeed, ${name}!`
    : `Assalam-o-Alaikum, ${name}`;
  $("#approvalLine").textContent = showFirstGuide
    ? `Verified · ${dash.profile.cityName || "Pakistan"} · 100% Free — Purely to Help People`
    : `${dash.profile.cityName || "Pakistan"} · Verified Member${dash.profile.approvedAt ? ` since ${dayText(dash.profile.approvedAt)}` : ""}`;
  const firstCard = $("#wsFirstWelcomeCard");
  if (firstCard) {
    firstCard.hidden = !showFirstGuide;
  }
  const giftMount = $("#wsApprovedGiftMount");
  if (giftMount && !isPreview && user?.uid && (dash.profile.status === "APPROVED" || dash.profile.approvedAt)) {
    const giftKey = `wm_gift_acct_${user.uid}`;
    if (getSafeStored(localStorage, giftKey) !== "1") {
      const wrap = document.createElement("div");
      wrap.className = "wm-gift-banner";
      wrap.setAttribute("role", "status");
      wrap.innerHTML = `<div class="wm-gift-main"><div class="wm-gift-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg></div><div class="wm-gift-copy"><span class="wm-gift-kicker">Congratulations · Account Approved</span><h3></h3><p>Aapka Wapas Mila account verify aur approve ho chuka hai. Ab aap bilkul FREE Lost &amp; Found post kar saktay hain, Buy Anything se order karein, apni Free Shop kholein, ya Reseller apply karein.</p><div class="wm-gift-perks"><span class="wm-gift-perk">Free Lost &amp; Found</span><span class="wm-gift-perk">Buy Anything COD</span><span class="wm-gift-perk">Rs. 0 Commission Shop</span><span class="wm-gift-perk">Reseller Access</span></div></div></div>`;
      wrap.querySelector("h3").textContent = `Mubarak ho, ${name}! Khush Amdeed to Wapas Mila`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wm-gift-close";
      btn.textContent = "Got it ✓";
      btn.addEventListener("click", () => {
        setSafeStored(localStorage, giftKey, "1");
        giftMount.replaceChildren();
      });
      wrap.append(btn);
      giftMount.replaceChildren(wrap);
    } else {
      giftMount.replaceChildren();
    }
  }
  if ($("#dashAvatar")) {
    avatar($("#dashAvatar"), fullName, getEffectivePhotoPath(dash.profile.photoPath), !isPreview ? (user?.photoURL || "") : "");
  }

  const stars = Number(dash.stats.stars ?? dash.stats.rewardsEarned ?? 0);
  const pct = Math.min(100, Math.round((stars / 10) * 100));
  if ($("#heroProgressTitle")) {
    $("#heroProgressTitle").textContent = stars >= 10
      ? `Hero Milestone Reached! (${stars} stars this month)`
      : `Community Helper Progress: ${stars} / 10 stars this month`;
  }
  if ($("#heroProgressSub")) {
    $("#heroProgressSub").textContent = stars >= 10
      ? "Congratulations! You have qualified for this month's Hero recognition."
      : `${10 - stars} more verified return(s) this month to unlock a Hero reward.`;
  }
  if ($("#heroProgressFill")) $("#heroProgressFill").style.width = `${pct}%`;
  if ($("#heroProgressBarWrap")) $("#heroProgressBarWrap").setAttribute("aria-valuenow", String(Math.min(10, stars)));

  const stolenCount = Array.isArray(postsCache)
    ? postsCache.filter(p => p.postType === "STOLEN").length
    : Number(dash.stats.totalStolenPosts ?? 0);
  const stats = $("#stats");
  stats.replaceChildren(
    stat(dash.stats.totalLostPosts ?? 0, "Lost Posts", "#lost"),
    stat(dash.stats.totalFoundPosts ?? 0, "Found Posts", "#found"),
    stat(stolenCount, "Stolen Alerts", "#stolen"),
    stat(dash.stats.activePosts ?? 0, "My Active Posts", "#posts")
  );
  syncMyCityButtons();
  const activity = $("#activity");
  const actList = Array.isArray(dash.activity) ? dash.activity : [];
  activity.replaceChildren(...(actList.length ? actList.map(entry =>
    el("li", {}, el("div", {}, entry.href ? el("a", { href: entry.href, text: entry.title }) : el("b", { text: entry.title }),
      el("small", { text: `${entry.detail ? entry.detail + " · " : ""}${dateText(entry.at)}` })))) : [el("li", {}, empty("No activity yet."))]));
  const gallery = $("#gallery");
  const galList = Array.isArray(dash.gallery) ? dash.gallery : [];
  if (gallery) {
    gallery.replaceChildren(...(galList.length ? galList.map(item => buildMemberPostCard(item)) : [empty("No approved items right now.")]));
  }
  const preview = $("#chatPreview");
  const convList = Array.isArray(dash.conversations) ? dash.conversations : [];
  preview.replaceChildren(...(convList.length ? convList.map(chat => {
    const face = el("span", { class: "ws-avatar" });
    avatar(face, chat.displayName, chat.photoPath || (chat.otherUid && !isPreview ? `profile-photos/${chat.otherUid}/avatar.jpg` : ""));
    return el("li", { style: "cursor:pointer", onclick: () => { pendingChatToOpen = chat; location.hash = "#messages"; } },
      face,
      el("div", { style: "min-width:0;flex:1" }, el("b", { text: chat.displayName }),
        el("small", { text: `${chat.postTitle ? chat.postTitle + " · " : ""}${chat.lastMessagePreview}` })),
      chat.unread ? el("span", { class: "ws-pill", text: String(chat.unread) }) : null);
  }) : [el("li", {}, empty("No conversations yet."))]));

  setPill("pill-allposts", Array.isArray(postsCache)
    ? postsCache.length
    : Number(dash.stats.totalLostPosts || 0) + Number(dash.stats.totalFoundPosts || 0) + Number(dash.stats.totalStolenPosts || 0));
  loadSmartMatches();
  loadDashboardFeed();
}

async function ensurePublicPosts(force = false) {
  if (!force && Array.isArray(postsCache)) return postsCache;
  if (!force && postsLoadPromise) return postsLoadPromise;
  postsLoadPromise = apiJson("/public/posts")
    .then(data => {
      postsCache = Array.isArray(data?.posts) ? data.posts : [];
      setPill("pill-allposts", postsCache.length);
      const stolenCardNum = document.querySelector('#stats a[href="#stolen"] b');
      if (stolenCardNum) stolenCardNum.textContent = String(postsCache.filter(p => p.postType === "STOLEN").length);
      syncBrowseFilterOptions();
      syncDashFeedFilterOptions();
      syncAllPostsFilterOptions();
      return postsCache;
    })
    .finally(() => {
      postsLoadPromise = null;
    });
  return postsLoadPromise;
}

function syncBrowseFilterOptions() {
  if (!Array.isArray(postsCache)) return;
  const pendingCategory = $("#browseCategory")?.dataset.pending || "";
  const categories = [...new Set([...postsCache.map(post => post.category).filter(Boolean), ...(pendingCategory ? [pendingCategory] : [])])].sort();
  const cities = [...new Set(postsCache.map(post => post.cityName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const prevCity = $("#cityFilter")?.value || "";
  const prevCat = $("#browseCategory")?.value || "";
  if ($("#cityFilter")) {
    $("#cityFilter").replaceChildren(el("option", { value: "", text: "All cities" }), ...cities.map(c => el("option", { value: c, text: c })));
    if (prevCity && cities.includes(prevCity)) $("#cityFilter").value = prevCity;
  }
  if ($("#browseCategory")) {
    $("#browseCategory").replaceChildren(el("option", { value: "", text: "All categories" }), ...categories.map(c => el("option", { value: c, text: c })));
    if (pendingCategory) {
      $("#browseCategory").value = pendingCategory;
      delete $("#browseCategory").dataset.pending;
    } else if (prevCat && categories.includes(prevCat)) {
      $("#browseCategory").value = prevCat;
    }
  }
}

function syncDashFeedFilterOptions() {
  if (!Array.isArray(postsCache)) return;
  const categories = [...new Set(postsCache.map(post => post.category).filter(Boolean))].sort();
  const cities = [...new Set(postsCache.map(post => post.cityName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const citySel = $("#dashFeedCity");
  const catSel = $("#dashFeedCategory");
  if (citySel) {
    const prev = citySel.value || "";
    citySel.replaceChildren(el("option", { value: "", text: "All cities" }), ...cities.map(c => el("option", { value: c, text: c })));
    if (prev && cities.includes(prev)) citySel.value = prev;
  }
  if (catSel) {
    const prev = catSel.value || "";
    catSel.replaceChildren(el("option", { value: "", text: "All categories" }), ...categories.map(c => el("option", { value: c, text: c })));
    if (prev && categories.includes(prev)) catSel.value = prev;
  }
}

function syncAllPostsFilterOptions() {
  if (!Array.isArray(postsCache)) return;
  const categories = [...new Set(postsCache.map(post => post.category).filter(Boolean))].sort();
  const cities = [...new Set(postsCache.map(post => post.cityName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const citySel = $("#apCity");
  const catSel = $("#apCategory");
  if (citySel) {
    const prev = citySel.value || "";
    citySel.replaceChildren(el("option", { value: "", text: "All cities" }), ...cities.map(c => el("option", { value: c, text: c })));
    if (prev && cities.includes(prev)) citySel.value = prev;
  }
  if (catSel) {
    const prev = catSel.value || "";
    catSel.replaceChildren(el("option", { value: "", text: "All categories" }), ...categories.map(c => el("option", { value: c, text: c })));
    if (prev && categories.includes(prev)) catSel.value = prev;
  }
}

function getMemberCityName() {
  return String(dash?.profile?.cityName || dash?.profile?.detectedLocation?.city || profile?.cityName || "").trim();
}

function syncMyCityButtons() {
  const myCity = getMemberCityName();
  const labelText = myCity ? `Sirf ${myCity}` : "Sirf Mera Shehar";
  const dashBtn = $("#dashMyCityBtn");
  const apBtn = $("#apMyCityBtn");
  if (dashBtn) {
    dashBtn.setAttribute("aria-pressed", String(dashOnlyMyCity));
    dashBtn.classList.toggle("is-active", dashOnlyMyCity);
    if ($("#dashMyCityLabel")) $("#dashMyCityLabel").textContent = labelText;
    dashBtn.hidden = !myCity;
  }
  if (apBtn) {
    apBtn.setAttribute("aria-pressed", String(apOnlyMyCity));
    apBtn.classList.toggle("is-active", apOnlyMyCity);
    if ($("#apMyCityLabel")) $("#apMyCityLabel").textContent = labelText;
    apBtn.hidden = !myCity;
  }
}

async function renderAllPosts(force = false) {
  const lostGrid = $("#apLostGrid");
  const foundGrid = $("#apFoundGrid");
  const stolenGrid = $("#apStolenGrid");
  const singleGrid = $("#apSingleGrid");
  const splitWrap = $("#apSplitWrap");
  const singleWrap = $("#apSingleWrap");
  const tabsWrap = $("#apViewTabs");
  if (!lostGrid || !foundGrid || !singleGrid) return;

  syncMyCityButtons();
  if (tabsWrap) {
    tabsWrap.querySelectorAll("button[data-ap-view]").forEach(btn => {
      btn.setAttribute("aria-pressed", String((btn.dataset.apView || "split") === allPostsView));
    });
  }

  if (!postsCache || force) {
    if (allPostsView === "split") {
      lostGrid.replaceChildren(empty("Loading Lost posts..."));
      foundGrid.replaceChildren(empty("Loading Found posts..."));
      if (stolenGrid) stolenGrid.replaceChildren(empty("Loading Stolen alerts..."));
    } else {
      singleGrid.replaceChildren(empty("Loading all website posts..."));
    }
    try {
      await ensurePublicPosts(force);
    } catch (error) {
      const errNode = empty(error.message || "Could not load website posts.");
      lostGrid.replaceChildren(errNode);
      foundGrid.replaceChildren(errNode.cloneNode(true));
      if (stolenGrid) stolenGrid.replaceChildren(errNode.cloneNode(true));
      singleGrid.replaceChildren(errNode.cloneNode(true));
      return;
    }
  } else {
    syncAllPostsFilterOptions();
  }

  const needle = ($("#apSearch")?.value || "").trim().toLowerCase();
  const city = $("#apCity")?.value || "";
  const category = $("#apCategory")?.value || "";
  const sortMode = $("#apSort")?.value || "newest";
  const myCity = getMemberCityName().toLowerCase();
  const postTs = p => Date.parse(p.publishedAt || p.createdAt || "") || toMs(p.publishedAt) || toMs(p.createdAt);

  const filtered = postsCache
    .filter(post => {
      const postCity = String(post.cityName || "").trim().toLowerCase();
      const cityHit = !apOnlyMyCity || !myCity || postCity.includes(myCity) || myCity.includes(postCity);
      return cityHit
        && (!city || post.cityName === city)
        && (!category || post.category === category)
        && (!needle || [post.title, post.description, post.color, post.category, post.cityName, post.brand, post.approximateLocation]
          .join(" ").toLowerCase().includes(needle));
    })
    .sort((a, b) => {
      if (sortMode === "city" && myCity) {
        const aHit = (a.cityName || "").toLowerCase() === myCity ? 1 : 0;
        const bHit = (b.cityName || "").toLowerCase() === myCity ? 1 : 0;
        if (aHit !== bHit) return bHit - aHit;
      }
      return sortMode === "oldest" ? postTs(a) - postTs(b) : postTs(b) - postTs(a);
    });

  const lostRows = filtered.filter(p => p.postType === "LOST");
  const foundRows = filtered.filter(p => p.postType === "FOUND");
  const stolenRows = filtered.filter(p => p.postType === "STOLEN");

  if ($("#apTotalCount")) $("#apTotalCount").textContent = String(filtered.length);
  if ($("#apLostKpi")) $("#apLostKpi").textContent = String(lostRows.length);
  if ($("#apFoundKpi")) $("#apFoundKpi").textContent = String(foundRows.length);
  if ($("#apStolenKpi")) $("#apStolenKpi").textContent = String(stolenRows.length);
  if ($("#apLostCount")) $("#apLostCount").textContent = `${lostRows.length} item${lostRows.length === 1 ? "" : "s"}`;
  if ($("#apFoundCount")) $("#apFoundCount").textContent = `${foundRows.length} item${foundRows.length === 1 ? "" : "s"}`;
  if ($("#apStolenCount")) $("#apStolenCount").textContent = `${stolenRows.length} alert${stolenRows.length === 1 ? "" : "s"}`;

  if (allPostsView === "split") {
    if (splitWrap) splitWrap.hidden = false;
    if (singleWrap) singleWrap.hidden = true;
    lostGrid.replaceChildren(...(lostRows.length ? lostRows.map(buildMemberPostCard) : [empty("No matching Lost posts right now.")]));
    foundGrid.replaceChildren(...(foundRows.length ? foundRows.map(buildMemberPostCard) : [empty("No matching Found posts right now.")]));
    if (stolenGrid) {
      stolenGrid.replaceChildren(...(stolenRows.length ? stolenRows.map(buildMemberPostCard) : [empty("No matching Stolen alerts right now.")]));
    }
  } else {
    if (splitWrap) splitWrap.hidden = true;
    if (singleWrap) singleWrap.hidden = false;
    const shown = allPostsView === "LOST"
      ? lostRows
      : allPostsView === "FOUND"
        ? foundRows
        : allPostsView === "STOLEN"
          ? stolenRows
          : filtered;
    singleGrid.replaceChildren(...(shown.length ? shown.map(buildMemberPostCard) : [empty("No matching posts found. Try clearing filters.")]));
  }
}

function renderDashboardFeed() {
  const grid = $("#dashFeedGrid");
  const countEl = $("#dashFeedCount");
  const foot = $("#dashFeedFoot");
  const moreBtn = $("#dashFeedMoreBtn");
  if (!grid || !Array.isArray(postsCache)) return;

  syncMyCityButtons();
  const pillsWrap = $("#dashFeedTypePills");
  if (pillsWrap) {
    pillsWrap.querySelectorAll("button[data-feed-type]").forEach(btn => {
      btn.setAttribute("aria-pressed", String((btn.dataset.feedType || "") === dashFeedType));
    });
  }

  const needle = ($("#dashFeedSearch")?.value || "").trim().toLowerCase();
  const city = $("#dashFeedCity")?.value || "";
  const category = $("#dashFeedCategory")?.value || "";
  const myCity = getMemberCityName().toLowerCase();
  const postTs = p => Date.parse(p.publishedAt || p.createdAt || "") || toMs(p.publishedAt) || toMs(p.createdAt);

  const rows = postsCache
    .filter(post => {
      const postCity = String(post.cityName || "").trim().toLowerCase();
      const myCityHit = !dashOnlyMyCity || !myCity || postCity.includes(myCity) || myCity.includes(postCity);
      return myCityHit
        && (!dashFeedType || post.postType === dashFeedType)
        && (!city || post.cityName === city)
        && (!category || post.category === category)
        && (!needle || [post.title, post.description, post.color, post.category, post.cityName, post.brand, post.approximateLocation]
          .join(" ").toLowerCase().includes(needle));
    })
    .sort((a, b) => postTs(b) - postTs(a));

  if (countEl) countEl.textContent = `${rows.length} post${rows.length === 1 ? "" : "s"}`;

  const visible = rows.slice(0, dashFeedLimit);
  grid.replaceChildren(...(visible.length ? visible.map(buildMemberPostCard) : [empty(dashOnlyMyCity ? `No matching posts in ${getMemberCityName()} yet. Tap "${getMemberCityName()}" again to view all cities.` : "No matching platform posts found.")]));

  if (foot && moreBtn) {
    const remaining = rows.length - visible.length;
    foot.hidden = remaining <= 0;
    if (remaining > 0) {
      moreBtn.textContent = `Show More (${remaining} more)`;
    }
  }
}

async function loadDashboardFeed(force = false) {
  const grid = $("#dashFeedGrid");
  const refreshBtn = $("#dashFeedRefreshBtn");
  if (!grid) return;
  if (!postsCache || force) {
    if (!postsCache) grid.replaceChildren(empty("Loading all platform posts..."));
    if (refreshBtn) refreshBtn.disabled = true;
    try {
      await ensurePublicPosts(force);
    } catch (error) {
      grid.replaceChildren(empty(error.message || "Could not load platform posts."));
      if ($("#dashFeedCount")) $("#dashFeedCount").textContent = "0 posts";
      if (refreshBtn) refreshBtn.disabled = false;
      return;
    }
    if (refreshBtn) refreshBtn.disabled = false;
  } else {
    syncDashFeedFilterOptions();
  }
  renderDashboardFeed();
}

function localAnalyzeQuery(rawQuery, requestedType = "") {
  let clean = String(rawQuery || "").replace(/\s+/g, " ").trim().slice(0, 600);
  clean = clean.replace(/https?:\/\/\S+|www\.\S+/gi, "[link hidden]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email hidden]")
    .replace(/\b\d{5}[-\s]?\d{7}[-\s]?\d\b/g, "[CNIC hidden]")
    .replace(/(?:\+?92|0092|0)?[\s.-]*3\d{2}[\s.-]*\d{3}[\s.-]*\d{4}\b/g, "[phone hidden]")
    .replace(/\b\d{9,15}\b/g, "[number hidden]");
  const explicit = ["LOST", "FOUND", "STOLEN"].includes(requestedType) ? requestedType : "";
  const foundHits = /\b(found|picked\s*up|mila|mili|mil\s*gaya|mil\s*gayi|uthaya)\b|ملا|ملی/i.test(clean);
  const stolenHits = /\b(stolen|theft|chori|snatched|chheen|loot|robbery|daketi|chor)\b|چوری|چھین/i.test(clean);
  const lostHits = /\b(lost|missing|misplaced|dropped|kho|gir|gum|bhool|reh\s*gaya|reh\s*gayi)\b|گم|کھو/i.test(clean);
  const postType = explicit || (stolenHits && !foundHits ? "STOLEN" : foundHits && !lostHits ? "FOUND" : "LOST");
  const isUrdu = /[\u0600-\u06FF]/.test(clean);
  const isRomanUr = !isUrdu && /\b(mera|meri|gaya|gayi|kho|gir|mila|mili|chori|hai|mein|par|ke|ki|ka|aur)\b/i.test(clean);
  const catRules = [
    ["Mobile", /\b(phone|mobile|smartphone|iphone|samsung|android|xiaomi|redmi|oppo|vivo|infinix|tecno|realme|nokia)\b|موبائل|فون/i],
    ["Wallet", /\b(wallet|batua|batwa|purse|cardholder)\b|بٹوہ|پرس/i],
    ["ID Card", /\b(id\s*card|cnic|shanakhti|student\s*card|driving\s*licen[cs]e|metro\s*card|atm\s*card)\b/i],
    ["Keys", /\b(key|keys|chabi|chaabi|chabiyan|keyring|keychain)\b|چابی/i],
    ["Bag", /\b(bag|backpack|handbag|luggage|suitcase|pouch|basta)\b|بیگ|بستہ/i],
    ["Laptop", /\b(laptop|macbook|chromebook|thinkpad|tablet|ipad|charger)\b|لیپ\s*ٹاپ/i],
    ["Watch", /\b(watch|ghari|smartwatch|casio|rolex)\b|گھڑی/i],
    ["Jewellery", /\b(ring|angoothi|necklace|bracelet|bangle|jewellery|jewelry)\b/i],
    ["Documents", /\b(document|documents|kagaz|kaghaz|passport|file|degree|certificate)\b|کاغذات|پاسپورٹ/i],
    ["Pets", /\b(cat|kitten|billi|dog|puppy|kutta|parrot|tota|pet)\b/i],
    ["Animals & Livestock", /\b(cow|gaaye|gaye|buffalo|bhains|goat|bakri|bakra|sheep|bher|horse|ghora|camel|oont|bull|calf|livestock|janwar|animal)\b|گائے|بھینس|بکری|جانور/i],
    ["Vehicles", /\b(bike|motorcycle|motorbike|car|gari|gaari|rickshaw|van|truck|tractor|cycle|bicycle|scooter|loader)\b|موٹر\s*سائیکل|گاڑی|ٹریکٹر/i],
    ["Machinery & Tools", /\b(machinery|machine|generator|motor|water\s*pump|pump|tubewell|drill|welding|thresher|inverter|ups|solar|compressor|engine|tools)\b|مشین|جنریٹر|موٹر/i],
    ["Electronics", /\b(tv|led|fridge|freezer|ac|camera|speaker|power\s*bank|earbuds|router|battery|electronics|fan)\b/i],
    ["Stolen / Theft", /\b(stolen|theft|chori|snatched|chheen|loot|robbery|daketi)\b|چوری/i],
    ["Clothing & Shoes", /\b(clothes|kapre|kapray|shirt|jacket|shoes|jootay|scarf|shawl|glasses|ainak)\b/i],
    ["Home & Furniture", /\b(furniture|chair|table|sofa|bed|cylinder|bartan|carpet|cooler|heater)\b/i]
  ];
  const category = (catRules.find(([, re]) => re.test(clean)) || ["Other"])[0];
  const brands = ["Samsung", "Apple", "iPhone", "Xiaomi", "Redmi", "Oppo", "Vivo", "Infinix", "Tecno", "Honda", "Toyota", "Suzuki", "Dell", "HP", "Lenovo", "Casio", "Jafferjees"];
  const brand = brands.find(b => new RegExp(`\\b${b}\\b`, "i").test(clean)) || "";
  const colors = [
    ["Black", /\b(black|kala|kali)\b/i], ["Brown", /\b(brown|bhura|leather)\b/i], ["Blue", /\b(blue|navy|neela|neeli)\b/i],
    ["Red", /\b(red|laal|lal|maroon)\b/i], ["Green", /\b(green|sabz|hara|hari)\b/i], ["Silver", /\b(silver|grey|gray|slati)\b/i],
    ["Gold", /\b(gold|golden|sunehri)\b/i], ["White", /\b(white|safed)\b/i]
  ];
  const color = (colors.find(([, re]) => re.test(clean)) || [""])[0];
  const cities = [
    ["Shorkot", /\b(shorkot|shorkot\s*cantt)\b/i],
    ["Lahore", /\b(lahore|lhr|gulberg|model\s*town|liberty|uet|lums|johar\s*town)\b/i],
    ["Karachi", /\b(karachi|khi|clifton|gulshan|korangi|nazimabad|tariq\s*road)\b/i],
    ["Islamabad", /\b(islamabad|isb|f-6|f-7|f-8|f-9|g-9|nust|fast|comsats|blue\s*area)\b/i],
    ["Rawalpindi", /\b(rawalpindi|pindi|rwp)\b/i],
    ["Faisalabad", /\b(faisalabad|fsd)\b/i],
    ["Multan", /\b(multan)\b/i],
    ["Peshawar", /\b(peshawar)\b/i],
    ["Quetta", /\b(quetta)\b/i],
    ["Sialkot", /\b(sialkot)\b/i],
    ["Gujranwala", /\b(gujranwala)\b/i]
  ];
  const city = (cities.find(([, re]) => re.test(clean)) || [""])[0];
  const suggestedTitle = `${[postType === "FOUND" ? "Found" : postType === "STOLEN" ? "Stolen" : "Lost", color, brand, category === "Other" ? "Item" : category].filter(Boolean).join(" ")}${city ? ` in ${city}` : ""}`.slice(0, 96);
  const replySummary = isUrdu
    ? `آپ کی تفصیل سے ${category}${city ? ` (${city})` : ""} کی پوسٹ کا ڈرافٹ تیار ہے — نیچے دیے گئے بٹن سے پوسٹ جمع کریں۔`
    : isRomanUr
      ? `Aap ki tafseel se ${category}${city ? ` (${city})` : ""} ki ${postType} post ka draft tayyar hai. Neeche button se post publish karein aur matches check karein.`
      : `Drafted a privacy-safe ${postType} report for your ${category.toLowerCase()}${city ? ` in ${city}` : ""}. Use the buttons below to publish or search matches.`;
  const safetyAdvice = isUrdu
    ? "فون نمبر یا شناختی کارڈ نمبر شیئر نہ کریں اور محفوظ عوامی مقام پر ملیں۔"
    : isRomanUr
      ? "Phone number, CNIC ya advance paise bilkul share na karein — hamesha safe public jagah par handover karein."
      : "Never share phone numbers, CNIC details, or advance fees. Meet in a busy public place during daytime.";
  const verificationQuestions = [
    "What unique mark, sticker, or damage is on the item?",
    "What specific item or card/detail was inside or attached?",
    "Roughly what time and exact spot was it last seen?"
  ];
  return {
    assist: { postType, category, suggestedTitle, brand, color, city, replySummary, verificationQuestions, safetyAdvice },
    matches: (isPreview ? previewData.publicPosts : [])
      .filter(p => p.postType === (postType === "LOST" ? "FOUND" : "LOST"))
      .filter(p => !category || category === "Other" || p.category === category || (city && p.cityName === city))
      .slice(0, 3)
  };
}

let wsAiWired = false;
function initWorkspaceAiAssistant() {
  if (wsAiWired) return;
  const form = $("#wsAiAssistForm");
  const input = $("#wsAiInput");
  const btn = $("#wsAiSubmitBtn");
  const clearBtn = $("#wsAiClearBtn");
  const msgBox = $("#wsAiMsg");
  const resultBox = $("#wsAiResult");
  if (!form || !input || !btn || !resultBox) return;
  wsAiWired = true;

  let chosenType = "";
  const segBtns = [...form.querySelectorAll("[data-ws-ai-type]")];
  segBtns.forEach(sb => {
    sb.addEventListener("click", () => {
      chosenType = sb.dataset.wsAiType || "";
      segBtns.forEach(x => {
        const active = x === sb;
        x.classList.toggle("active", active);
        x.setAttribute("aria-pressed", active ? "true" : "false");
      });
    });
  });

  const syncClearVisibility = () => {
    if (clearBtn) clearBtn.hidden = !input.value.trim() && resultBox.hidden;
  };
  input.addEventListener("input", syncClearVisibility);
  clearBtn?.addEventListener("click", () => {
    input.value = "";
    resultBox.hidden = true;
    resultBox.replaceChildren();
    if (msgBox) { msgBox.hidden = true; msgBox.textContent = ""; }
    syncClearVisibility();
    input.focus();
  });

  form.querySelectorAll("[data-ws-ai-example]").forEach(exBtn => {
    exBtn.addEventListener("click", () => {
      const sample = exBtn.dataset.wsAiExample || "";
      if (sample) {
        input.value = sample;
        syncClearVisibility();
        input.focus();
      }
    });
  });

  const showAiMsg = (text, err = false) => {
    if (!msgBox) return;
    msgBox.hidden = !text;
    msgBox.className = `ws-msg${err ? " error" : ""}`;
    msgBox.textContent = text || "";
  };

  const renderAiOutput = (assist, matches, originalQuery) => {
    resultBox.replaceChildren();
    const pType = assist.postType === "FOUND" ? "FOUND" : assist.postType === "STOLEN" ? "STOLEN" : "LOST";
    const typeLabel = pType === "FOUND" ? "FOUND ITEM" : pType === "STOLEN" ? "STOLEN / THEFT ALERT" : "LOST ITEM";
    const dirLabel = pType === "FOUND" ? "Found Item" : pType === "STOLEN" ? "Stolen Alert" : "Lost Item";
    const badge = el("span", {
      class: `ws-tag ${pType}`,
      text: typeLabel
    });
    const title = el("h3", { text: assist.suggestedTitle || "Item Recovery Summary" });
    const metaText = [assist.category, assist.city, assist.brand, assist.color].filter(Boolean).join(" · ");
    const top = el("div", { class: "ws-ai-result-top" },
      el("div", {}, badge, title),
      metaText ? el("span", { class: "ws-ai-meta", text: metaText }) : null);

    const extractedItems = [
      ["Direction", dirLabel],
      ["Category", assist.category || "Other"],
      assist.city ? ["Location", assist.city] : null,
      assist.brand ? ["Brand", assist.brand] : null,
      assist.color ? ["Color", assist.color] : null
    ].filter(Boolean);
    const extractedRow = el("div", { class: "ws-ai-extracted" },
      ...extractedItems.map(([k, v]) =>
        el("span", { class: "ws-ai-field-pill" },
          el("small", { text: k }),
          el("strong", { text: v }))));

    const summary = el("p", { class: "ws-ai-summary", text: assist.replySummary || "" });

    const qList = el("ol", { class: "ws-ai-q-list" },
      ...(assist.verificationQuestions || []).map(q => el("li", { text: q })));
    const qBox = el("div", { class: "ws-ai-subbox" },
      el("h4", { text: "Ownership Verification Questions" }),
      qList);

    const sBox = el("div", { class: "ws-ai-subbox" },
      el("h4", { text: "Safe Handover Tip" }),
      el("p", { text: assist.safetyAdvice || "" }));

    if (Array.isArray(matches) && matches.length) {
      const matchWrap = el("div", { class: "ws-ai-matches" });
      matches.forEach(m => {
        const href = isPreview ? "#explore" : `post.html?id=${encodeURIComponent(m.id)}`;
        const link = el("a", {
          class: "ws-ai-match-link",
          href,
          onclick: isPreview ? ev => {
            ev.preventDefault();
            const found = previewData.publicPosts.find(p => p.id === m.id) || previewData.publicPosts[0];
            openPreviewItemModal(found);
          } : null
        }, el("span", { text: `${m.title || "Matching Post"} (${m.cityName || "Pakistan"})` }), el("span", { text: "Inspect →" }));
        matchWrap.append(link);
      });
      sBox.append(el("h4", { text: "Matching Community Posts", style: "margin-top:8px" }), matchWrap);
    }

    const createFromAiBtn = el("button", {
      class: `wbtn${pType === "STOLEN" ? " stolen" : ""}`,
      type: "button",
      text: `Create ${dirLabel} Post with Smart Draft →`,
      onclick: () => {
        openEditPostDialog({
          id: "__new__",
          postType: pType,
          category: assist.category || (pType === "STOLEN" ? "Stolen / Theft" : "Other"),
          title: assist.suggestedTitle || "",
          brand: assist.brand || "",
          color: assist.color || "",
          cityName: assist.city || dash?.profile?.cityName || profile?.cityName || "",
          province: dash?.profile?.province || profile?.province || "",
          approximateLocation: assist.city || "",
          description: originalQuery
        });
      }
    });

    const targetType = pType === "FOUND" ? "LOST" : "FOUND";
    const checkBoardBtn = el("button", {
      class: "wbtn ghost",
      type: "button",
      text: `Search ${targetType === "FOUND" ? "Found" : "Lost"} Matches in Workspace`,
      onclick: () => {
        exploreTypeFilter = targetType;
        if ($("#browseQuery")) $("#browseQuery").value = [assist.brand, assist.color].filter(Boolean).join(" ") || "";
        if ($("#browseCategory") && assist.category) {
          $("#browseCategory").dataset.pending = assist.category;
          $("#browseCategory").value = assist.category;
        }
        location.hash = targetType === "FOUND" ? "#found" : "#lost";
      }
    });

    const actions = el("div", { class: "ws-ai-result-actions" }, createFromAiBtn, checkBoardBtn);
    resultBox.append(top, extractedRow, summary, el("div", { class: "ws-ai-grid" }, qBox, sBox), actions);
    resultBox.hidden = false;
    syncClearVisibility();
  };

  form.addEventListener("submit", async ev => {
    ev.preventDefault();
    showAiMsg("");
    const queryText = input.value.replace(/\s+/g, " ").trim();
    if (queryText.length < 4) {
      showAiMsg("Please describe the item in at least 4 characters.", true);
      return;
    }
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Analyzing...";
    try {
      if (isPreview) {
        const local = localAnalyzeQuery(queryText, chosenType);
        renderAiOutput(local.assist, local.matches || [], queryText);
        return;
      }
      const response = await A.withTimeout(
        fetch(`${API_BASE}/api/ai/assist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: queryText, postType: chosenType })
        }),
        12000,
        "Smart Assistant timed out."
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.assist) {
        const fallback = localAnalyzeQuery(queryText, chosenType);
        renderAiOutput(fallback.assist, [], queryText);
        return;
      }
      renderAiOutput(data.assist, data.matches || [], queryText);
    } catch {
      const fallback = localAnalyzeQuery(queryText, chosenType);
      renderAiOutput(fallback.assist, [], queryText);
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
      syncClearVisibility();
    }
  });
}

let smartMatchesLoaded = false;
async function loadSmartMatches() {
  const list = $("#smartMatchesList");
  if (!list || smartMatchesLoaded) return;
  smartMatchesLoaded = true;
  if (isPreview) {
    const sample = previewData.publicPosts[0];
    const sample2 = previewData.publicPosts[2];
    list.replaceChildren(
      el("li", {},
        el("div", { style: "flex:1;min-width:0" },
          el("a", { href: "#explore", text: sample.title, style: "font-weight:700;color:var(--gd);text-decoration:none", onclick: e => { e.preventDefault(); openPreviewItemModal(sample); } }),
          el("small", { text: `FOUND · ${sample.cityName} · High colour & area match` })),
        el("button", { class: "wbtn ghost small", type: "button", text: "Inspect", onclick: () => openPreviewItemModal(sample) })),
      el("li", {},
        el("div", { style: "flex:1;min-width:0" },
          el("a", { href: "#explore", text: sample2.title, style: "font-weight:700;color:var(--gd);text-decoration:none", onclick: e => { e.preventDefault(); openPreviewItemModal(sample2); } }),
          el("small", { text: `FOUND · ${sample2.cityName} · Recent Electronics match` })),
        el("button", { class: "wbtn ghost small", type: "button", text: "Inspect", onclick: () => openPreviewItemModal(sample2) }))
    );
    return;
  }
  list.replaceChildren(el("li", {}, empty("Scanning active posts for possible matches...")));
  const stop = onSnapshot(query(collection(db, "lost_found_posts"), where("ownerId", "==", user.uid)), async snapshot => {
    stop();
    const active = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(p => p.status === "APPROVED")
      .slice(0, 3);
    if (!active.length) {
      list.replaceChildren(el("li", {}, empty("Post a Lost or Found item to see automatic community match suggestions here.")));
      return;
    }
    const foundMatches = [];
    for (const post of active) {
      try {
        const res = await apiJson(`/posts/${encodeURIComponent(post.id)}/matches`);
        (res.matches || []).slice(0, 2).forEach(m => foundMatches.push({ source: post, match: m }));
      } catch { /* ignore individual failures */ }
    }
    if (!foundMatches.length) {
      list.replaceChildren(el("li", {}, empty("No close matches detected right now. Check Explore Items or set a Saved Search Alert.")));
      return;
    }
    list.replaceChildren(...foundMatches.slice(0, 5).map(({ source, match }) =>
      el("li", {},
        el("div", { style: "flex:1;min-width:0" },
          el("a", { href: `post.html?id=${encodeURIComponent(match.id)}`, text: match.title || "Matching item", style: "font-weight:700;color:var(--gd);text-decoration:none" }),
          el("small", { text: `${match.postType} · ${match.cityName || ""} · Matches your "${source.title}"` })),
        el("a", { class: "wbtn ghost small", href: `post.html?id=${encodeURIComponent(match.id)}`, text: "Inspect" }))));
  }, () => {
    list.replaceChildren(el("li", {}, empty("Could not check matches right now.")));
  });
}

// ---------- explore / lost / found ----------
async function renderBrowse(key) {
  $("#browseTitle").textContent = SECTIONS[key][0];
  $("#browseSub").textContent = key === "explore"
    ? "Approved Lost & Found reports from community members."
    : key === "lost"
      ? "Browse approved lost item reports or report something you lost."
      : "Browse approved found item reports or report an item you found.";
  const pillsWrap = $("#browseTypePills");
  if (pillsWrap) {
    pillsWrap.hidden = key !== "explore";
    pillsWrap.querySelectorAll("button[data-browse-type]").forEach(btn => {
      btn.setAttribute("aria-pressed", String(btn.dataset.browseType === exploreTypeFilter));
    });
  }
  const grid = $("#browseGrid");
  if (!postsCache) {
    grid.replaceChildren(empty("Loading items..."));
    try { await ensurePublicPosts(false); }
    catch (error) { grid.replaceChildren(empty(error.message)); return; }
  } else {
    syncBrowseFilterOptions();
  }
  const needle = $("#browseQuery").value.trim().toLowerCase();
  const category = $("#browseCategory").value, city = $("#cityFilter").value;
  const sortMode = $("#browseSort")?.value || "newest";
  const activeType = BROWSE[key] || exploreTypeFilter;
  const postTs = p => Date.parse(p.publishedAt || p.createdAt || "") || toMs(p.publishedAt) || toMs(p.createdAt);
  const myCity = (dash?.profile?.cityName || profile?.cityName || "").toLowerCase();
  const rows = postsCache.filter(post =>
    (!activeType || post.postType === activeType) && (!category || post.category === category)
    && (!city || post.cityName === city)
    && (!needle || [post.title, post.color, post.category, post.cityName, post.brand, post.approximateLocation].join(" ").toLowerCase().includes(needle)))
    .sort((a, b) => {
      if (sortMode === "city" && myCity) {
        const aHit = (a.cityName || "").toLowerCase() === myCity ? 1 : 0;
        const bHit = (b.cityName || "").toLowerCase() === myCity ? 1 : 0;
        if (aHit !== bHit) return bHit - aHit;
      }
      return sortMode === "oldest" ? postTs(a) - postTs(b) : postTs(b) - postTs(a);
    });
  grid.replaceChildren(...(rows.length ? rows.map(buildMemberPostCard) : [empty("No matching items found. Try clearing filters.")]));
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
  const filter = ($("#chatSearchInput")?.value || "").trim().toLowerCase();
  const ordered = [...conversations].sort((a, b) => toMs(b.lastMessageAt) - toMs(a.lastMessageAt));
  const shown = filter
    ? ordered.filter(c => [c.displayName, c.postTitle, c.lastMessagePreview].some(v => String(v || "").toLowerCase().includes(filter)))
    : ordered;
  list.replaceChildren(...(shown.length ? shown.map(chat => {
    const face = el("span", { class: "ws-avatar" });
    avatar(face, chat.displayName, chat.photoPath || (chat.otherUid && !isPreview ? `profile-photos/${chat.otherUid}/avatar.jpg` : ""));
    return el("button", { class: "chat-row", type: "button", "aria-current": activeChat?.chatId === chat.chatId ? "true" : null,
      onclick: () => openChat(chat) }, face,
      el("span", { class: "t" },
        el("span", { class: "chat-row-top" },
          el("b", { text: chat.displayName }),
          el("small", { text: relativeTimeText(chat.lastMessageAt) || shortTimeText(chat.lastMessageAt) })),
        el("small", { text: chat.postTitle }),
        el("small", { text: chat.lastMessagePreview })),
      chat.unread ? el("span", { class: "ws-pill", text: String(chat.unread) }) : null);
  }) : [empty(filter ? "No matching conversations." : "No conversations yet. Open an approved item and choose Private chat.")]));
}

async function renderMessages() {
  drawConversationList();
  await refreshConversations();
  if (pendingChatToOpen) {
    const target = conversations.find(c => c.chatId === pendingChatToOpen.chatId) || pendingChatToOpen;
    pendingChatToOpen = null;
    openChat(target);
    return;
  }
  const wanted = new URLSearchParams(location.search).get("chat");
  if (wanted && !activeChat) { const match = conversations.find(chat => chat.chatId === wanted); if (match) openChat(match); }
}

async function loadWsAttachments(chatId) {
  const box = $("#wsAttachmentList");
  if (!box) return;
  try {
    const res = await apiJson(`/chats/${encodeURIComponent(chatId)}/attachments`);
    const items = res.attachments || [];
    if (!items.length) { box.hidden = true; box.replaceChildren(); return; }
    box.hidden = false;
    box.replaceChildren(...items.map(file =>
      el("a", {
        class: "chat-att-link",
        href: file.downloadUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        text: file.fileName || "Approved attachment"
      })));
  } catch {
    box.hidden = true;
  }
}

function createReceiptTick(state, { withLabel = true } = {}) {
  if (!state) return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const addPath = d => {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.append(p);
  };
  let cls = "wm-tick";
  let label = "";
  if (state === "SENDING") {
    cls += " is-sending";
    label = "Sending";
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", "12"); c.setAttribute("cy", "12"); c.setAttribute("r", "9");
    svg.append(c);
    addPath("M12 7v5l3 2");
  } else if (state === "READ") {
    cls += " is-read";
    label = "Seen";
    addPath("M1.5 12.5l4.2 4.2L14 8.5");
    addPath("M8.5 12.5l4.2 4.2L22 7.5");
  } else if (state === "DELIVERED") {
    cls += " is-delivered";
    label = "Delivered";
    addPath("M1.5 12.5l4.2 4.2L14 8.5");
    addPath("M8.5 12.5l4.2 4.2L22 7.5");
  } else {
    cls += " is-sent";
    label = "Sent";
    addPath("M4.5 12.5l5 5L19.5 7.5");
  }
  const wrap = el("span", { class: cls, title: label, "aria-label": label }, svg);
  if (withLabel) wrap.append(el("span", { text: label }));
  return wrap;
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
  const subEl = $("#chatSub");
  if (subEl) {
    subEl.replaceChildren(
      el("span", { text: chat.postTitle || "Item conversation" }),
      " ",
      el("span", { class: "chat-direct-pill" },
        navSvg("M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"),
        el("span", { text: "Direct to Post Creator" }))
    );
  }
  const cityBadge = $("#chatCityBadge");
  if (cityBadge) {
    const cityOnly = String(chat.cityName || "").trim();
    if (cityOnly) {
      cityBadge.textContent = `📍 ${cityOnly}`;
      cityBadge.hidden = false;
    } else {
      cityBadge.textContent = "";
      cityBadge.hidden = true;
      if (!isPreview && chat.otherUid) {
        getDoc(doc(db, "profile_cards", chat.otherUid)).then(snap => {
          if (activeChat?.chatId !== chat.chatId || !snap.exists()) return;
          const cardCity = String(snap.data()?.cityName || "").trim();
          if (cardCity) {
            cityBadge.textContent = `📍 ${cardCity}`;
            cityBadge.hidden = false;
          }
        }).catch(() => {});
      }
    }
  }
  const fullChatLink = $("#chatFullPageLink");
  if (fullChatLink) {
    if (!isPreview && chat.chatId) {
      fullChatLink.href = `chat.html?chat=${encodeURIComponent(chat.chatId)}`;
      fullChatLink.hidden = false;
    } else {
      fullChatLink.hidden = true;
    }
  }
  const itemLink = $("#chatPostLink");
  if (itemLink) {
    if (chat.postId) {
      itemLink.href = isPreview ? "#explore" : `post.html?id=${encodeURIComponent(chat.postId)}`;
      itemLink.hidden = false;
      itemLink.onclick = isPreview ? ev => {
        ev.preventDefault();
        const found = previewData.publicPosts.find(p => p.id === chat.postId) || previewData.publicPosts[0];
        openPreviewItemModal(found);
      } : null;
    } else itemLink.hidden = true;
  }
  const returnBtn = $("#confirmReturnBtn");
  if (returnBtn) returnBtn.hidden = chat.status !== "OPEN";
  avatar($("#chatAvatar"), chat.displayName, chat.photoPath || (chat.otherUid && !isPreview ? `profile-photos/${chat.otherUid}/avatar.jpg` : ""));
  $("#blockBtn").textContent = chat.blockedByMe ? "Unblock" : "Block";
  drawConversationList();
  let latestMessages = [];
  let optimisticMessages = [];
  let attachmentVersion = null;
  let lastReadCallMs = 0;
  let readTimer = null;
  const paint = () => {
    const holder = $("#chatMsgs");
    const serverTexts = new Set(latestMessages.filter(m => m.senderId === user.uid).map(m => `${m.text}`));
    const pendingOpt = optimisticMessages.filter(m => !serverTexts.has(`${m.text}`) || (Date.now() - m.createdAt < 1800 && !latestMessages.some(s => s.senderId === user.uid && s.text === m.text && toMs(s.createdAt) >= m.createdAt - 5000)));
    const combined = [...latestMessages, ...pendingOpt].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
    holder.replaceChildren(...combined.map(message => {
      const mine = message.senderId === user.uid;
      const isSending = Boolean(message._sending);
      const receipt = mine ? (isSending ? "SENDING" : (chatDoc ? messageReceipt(message, user.uid, chatDoc) : "SENT")) : null;
      const isPending = message.status === "PENDING_REVIEW";
      const timeLabel = isSending ? "Just now" : (shortTimeText(toMs(message.createdAt)) || dateText(toMs(message.createdAt)));
      const meta = el("small", {}, el("span", { text: timeLabel }), receipt ? createReceiptTick(receipt) : null);
      return el("div", { class: `bubble${mine ? " me" : ""}${isPending ? " bubble-pending" : ""}${isSending ? " is-sending" : ""}` },
        isPending ? "This message is waiting for Admin review." : (message.text || ""),
        meta);
    }));
    holder.scrollTop = holder.scrollHeight;
    const note = $("#chatNote");
    const closed = chatDoc && chatDoc.status !== "OPEN";
    if (returnBtn) returnBtn.hidden = Boolean(closed);
    note.hidden = !(closed || activeChat.blockedByMe);
    note.textContent = activeChat.blockedByMe ? "You blocked this member. Unblock to message again." : "This conversation is under review or closed.";
    $("#chatInput").disabled = $("#chatSend").disabled = Boolean(closed || activeChat.blockedByMe);
  };
  activeChat._pushOptimistic = msg => {
    optimisticMessages.push(msg);
    paint();
  };
  activeChat._dropOptimistic = tempId => {
    optimisticMessages = optimisticMessages.filter(m => m.id !== tempId);
    paint();
  };
  const markRead = (force = false) => {
    if (document.visibilityState === "hidden") return;
    const nowMs = Date.now();
    if (!force && nowMs - lastReadCallMs < 900) {
      if (!readTimer) {
        readTimer = setTimeout(() => { readTimer = null; markRead(true); }, 950);
      }
      return;
    }
    lastReadCallMs = nowMs;
    api(`/chats/${encodeURIComponent(chat.chatId)}/read`, "POST", {}).then(refreshConversations).catch(() => {});
  };
  const onVisible = () => {
    if (document.visibilityState === "visible" && activeChat?.chatId === chat.chatId) {
      markRead(true);
    }
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  chatUnsubs.push(() => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
    if (readTimer) clearTimeout(readTimer);
  });
  if (isPreview) {
    chatDoc = {
      status: chat.status || "OPEN",
      participantIds: ["preview-member", "pv-other"],
      lastReadAt: { "pv-other": Date.now() },
      lastDeliveredAt: { "pv-other": Date.now() }
    };
    const renderPreviewThread = () => {
      latestMessages = [...(previewData.messagesByChat[chat.chatId] || [])].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
      paint();
    };
    activeChat._refreshPreview = renderPreviewThread;
    renderPreviewThread();
    markRead();
    return;
  }
  chatUnsubs.push(onSnapshot(doc(db, "chats", chat.chatId), snapshot => {
    chatDoc = snapshot.data() || null;
    paint();
    const ver = chatDoc?.attachmentsUpdatedAt?.toMillis?.() || 0;
    if (attachmentVersion !== ver) {
      attachmentVersion = ver;
      loadWsAttachments(chat.chatId);
    }
  }, () => flash("Could not load this conversation.", "error")));
  chatUnsubs.push(onSnapshot(query(collection(db, "chats", chat.chatId, "messages"), where("status", "in", ["SENT", "PENDING_REVIEW"])),
    snapshot => {
      latestMessages = snapshot.docs.map(item => ({ id: item.id, ...item.data() })).sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
      paint();
      if (latestMessages.some(message => message.senderId !== user.uid)) markRead();
    }, () => flash("Could not load messages.", "error")));
  markRead();
}

$("#chatSearchInput")?.addEventListener("input", drawConversationList);
$("#wsQuickReplies")?.addEventListener("click", event => {
  const btn = event.target.closest("[data-quick]");
  if (!btn || $("#chatInput").disabled) return;
  $("#chatInput").value = btn.dataset.quick || "";
  $("#chatInput").focus();
});

$("#wsChatAttachment")?.addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!activeChat) { flash("Select a conversation first.", "error"); event.target.value = ""; return; }
  if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    flash("Only PDF, JPG, PNG and WebP attachments are allowed.", "error"); event.target.value = ""; return;
  }
  if (file.size > 10 * 1024 * 1024) {
    flash("Attachments must be 10 MB or smaller.", "error"); event.target.value = ""; return;
  }
  try {
    flash("Uploading & scanning attachment for phone numbers and outside links...");
    const result = await apiJson("/attachments/upload-url", "POST", {
      chatId: activeChat.chatId, contentType: file.type, size: file.size
    });
    const up = await fetch(result.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
    if (!up.ok) throw new Error("Attachment upload failed.");
    await apiJson(`/attachments/${encodeURIComponent(result.id)}/scan`, "POST", {});
    flash("Attachment passed automatic safety scan and is pending Admin approval.");
  } catch (error) {
    flash(error.message || "Could not upload attachment.", "error");
    if (error.data?.blocked) {
      setTimeout(() => location.replace("pending.html"), 1400);
    }
  } finally {
    event.target.value = "";
  }
});

$("#confirmReturnBtn")?.addEventListener("click", async () => {
  if (!activeChat) return;
  const postId = chatDoc?.postId || activeChat.postId;
  if (!postId) return flash("Item link is missing for this conversation.", "error");
  if (!(await wsConfirm({
    title: "Confirm Safe Return",
    text: "Confirm that this item has been safely returned? Both participants must confirm before Admin verification.",
    okText: "Confirm Return"
  }))) return;
  try {
    const res = await apiJson(`/returns/${encodeURIComponent(postId)}/confirm`, "POST", { chatId: activeChat.chatId });
    flash(res.status === "AWAITING_ADMIN"
      ? "Both participants confirmed! Admin will verify and award the Hero star."
      : "Your return confirmation is saved. Waiting for the other participant.");
  } catch (error) {
    flash(error.message || "Could not confirm return.", "error");
  }
});

$("#chatForm").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("#chatInput"), text = input.value.trim();
  if (!text || !activeChat) return;
  const currentThread = activeChat;
  const tempId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  input.value = "";
  flash("");
  if (!isPreview) {
    currentThread._pushOptimistic?.({
      id: tempId,
      senderId: user.uid,
      text,
      status: "SENT",
      createdAt: Date.now(),
      _sending: true
    });
  }
  $("#chatSend").disabled = true;
  try {
    await api(`/chats/${encodeURIComponent(currentThread.chatId)}/messages`, "POST", { text });
    if (isPreview) {
      currentThread._refreshPreview?.();
      refreshConversations();
      setTimeout(() => {
        if (chatDoc && activeChat?.chatId === currentThread.chatId) {
          chatDoc.lastDeliveredAt = { ...(chatDoc.lastDeliveredAt || {}), "pv-other": Date.now() };
          currentThread._refreshPreview?.();
        }
      }, 450);
      const msgsEl = $("#chatMsgs");
      const typing = el("div", { class: "chat-typing", text: `${currentThread.displayName} is typing...` });
      msgsEl?.append(typing);
      msgsEl.scrollTop = msgsEl.scrollHeight;
      setTimeout(() => {
        typing.remove();
        if (activeChat?.chatId !== currentThread.chatId) return;
        if (chatDoc) chatDoc.lastReadAt = { ...(chatDoc.lastReadAt || {}), "pv-other": Date.now() };
        const reply = "Shukriya! Let's coordinate the handover at a safe, busy daytime spot inside Liberty/Model Town.";
        previewData.messagesByChat[currentThread.chatId]?.push({
          id: "m-reply-" + Date.now(), senderId: "pv-other-reply", text: reply, status: "SENT", createdAt: Date.now()
        });
        currentThread.lastMessagePreview = reply;
        currentThread.lastMessageAt = Date.now();
        currentThread._refreshPreview?.();
        refreshConversations();
      }, 900);
    } else {
      currentThread._dropOptimistic?.(tempId);
    }
  } catch (error) {
    if (!isPreview) {
      currentThread._dropOptimistic?.(tempId);
      if (!input.value) input.value = text;
    }
    flash(error.message, "error");
    if (error.data?.blocked) {
      setTimeout(() => location.replace("pending.html"), 1400);
    }
  } finally {
    $("#chatSend").disabled = false;
    input.focus();
  }
});
$("#chatBack").addEventListener("click", () => { $("#chat").dataset.open = "false"; });
$("#blockBtn").addEventListener("click", async () => {
  if (!activeChat) return;
  const block = !activeChat.blockedByMe;
  if (block && !(await wsConfirm({
    title: "Block Member",
    text: "Block this member? Neither of you will be able to message each other until unblocked.",
    okText: "Block Member",
    danger: true
  }))) return;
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
  const reason = await wsPrompt({
    title: "Report Conversation",
    hint: "Tell the Admin moderation team what is wrong with this conversation (5+ characters).",
    minLength: 5,
    submitText: "Submit Report"
  });
  if (!reason) return;
  try {
    await api(`/chats/${encodeURIComponent(activeChat.chatId)}/report`, "POST", { reason });
    flash("Thank you. The Admin team will review your report.");
  } catch (error) { flash(error.message, "error"); }
});

// ---------- my posts + edit/close/delete + returned history ----------
let postsView = "active";
let myPostsStatusFilter = "ALL";
let lastMyPostsList = [];
function setPostsView(view) {
  postsView = view;
  $("#tabActive").setAttribute("aria-pressed", String(view === "active"));
  $("#tabReturned").setAttribute("aria-pressed", String(view === "returned"));
  $("#postsGrid").hidden = view !== "active";
  if ($("#myPostsStatusBar")) $("#myPostsStatusBar").hidden = view !== "active";
  $("#returnedGrid").hidden = view !== "returned";
  if (view === "returned") renderReturned($("#returnedGrid"));
}
$("#tabActive").addEventListener("click", () => setPostsView("active"));
$("#tabReturned").addEventListener("click", () => setPostsView("returned"));
document.querySelectorAll("[data-mp-status]").forEach(btn => {
  btn.addEventListener("click", () => {
    myPostsStatusFilter = btn.dataset.mpStatus || "ALL";
    document.querySelectorAll("[data-mp-status]").forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
    drawMyPostsGrid(lastMyPostsList);
  });
});

let selectedPostPhotos = [];

async function optimizePostPhoto(file) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Only JPG, PNG and WebP item photos are allowed.");
  }
  if (typeof createImageBitmap !== "function") {
    if (file.size >= 5 * 1024 * 1024) throw new Error("Each photo must be smaller than 5 MB.");
    return file;
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    if (file.size >= 5 * 1024 * 1024) throw new Error("Each photo must be smaller than 5 MB.");
    return file;
  }
  try {
    const maxDim = 1600;
    const largest = Math.max(bitmap.width, bitmap.height);
    if (largest <= maxDim && file.size <= 300 * 1024) return file;
    const scale = Math.min(1, maxDim / Math.max(1, largest));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.84));
    if (!blob || blob.type !== "image/webp" || blob.size >= file.size) {
      if (file.size >= 5 * 1024 * 1024) throw new Error("Each photo must be smaller than 5 MB.");
      return file;
    }
    if (blob.size >= 5 * 1024 * 1024) throw new Error("Each photo must be smaller than 5 MB.");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".webp", { type: "image/webp", lastModified: file.lastModified });
  } finally {
    bitmap.close?.();
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read selected photo."));
    reader.readAsDataURL(file);
  });
}

async function compressPhotoForFirestore(file, maxBytes = 175 * 1024) {
  const allowed = ["image/jpeg", "image/png", "image/webp"];
  if (allowed.includes(file.type) && file.size >= 16 && file.size <= maxBytes) {
    const dataUrl = await fileToDataUrl(file);
    return { blob: file, contentType: file.type, dataUrl };
  }
  let source = null;
  let width = 0;
  let height = 0;
  let cleanup = () => {};
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      source = bitmap;
      width = bitmap.width;
      height = bitmap.height;
      cleanup = () => bitmap.close?.();
    } catch { /* fallback to Image element */ }
  }
  if (!source) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const elImg = new Image();
        elImg.onload = () => resolve(elImg);
        elImg.onerror = () => reject(new Error("Could not decode photo."));
        elImg.src = url;
      });
      source = img;
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      cleanup = () => URL.revokeObjectURL(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }
  try {
    const largest = Math.max(1, width, height);
    const maxDims = [1024, 800, 640, 480, 384];
    const qualities = [0.82, 0.72, 0.6, 0.48, 0.36];
    const mimeCandidates = ["image/webp", "image/jpeg"];
    for (const mime of mimeCandidates) {
      for (let d = 0; d < maxDims.length; d++) {
        const scale = Math.min(1, maxDims[d] / largest);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) break;
        if (mime === "image/jpeg") {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        for (const q of qualities) {
          const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, q));
          if (blob && blob.type === mime && blob.size >= 16 && blob.size <= maxBytes) {
            const dataUrl = await fileToDataUrl(blob);
            return { blob, contentType: mime, dataUrl };
          }
        }
      }
    }
    throw new Error("Photo is too large even after compression. Try a smaller photo.");
  } finally {
    cleanup();
  }
}

function renderSelectedPostPhotos() {
  const grid = $("#epPhotoPreview");
  const status = $("#epPhotoStatus");
  const clearBtn = $("#epPhotosClear");
  if (!grid || !status) return;
  grid.querySelectorAll("img[data-obj-url]").forEach(img => URL.revokeObjectURL(img.dataset.objUrl));
  if (!selectedPostPhotos.length) {
    grid.hidden = true;
    grid.replaceChildren();
    if (clearBtn) clearBtn.hidden = true;
    status.textContent = "Optional — adding a clear photo helps verify matches faster, or submit without one.";
    return;
  }
  grid.hidden = false;
  if (clearBtn) clearBtn.hidden = false;
  status.textContent = `${selectedPostPhotos.length} photo${selectedPostPhotos.length > 1 ? "s" : ""} selected (optional).`;
  grid.replaceChildren(...selectedPostPhotos.map(file => {
    const url = URL.createObjectURL(file);
    return el("img", { class: "ws-post-photo-thumb", src: url, alt: file.name || "Item photo preview", "data-obj-url": url });
  }));
}

$("#epPhotos")?.addEventListener("change", () => {
  if ($("#epError")) { $("#epError").hidden = true; $("#epError").textContent = ""; }
  const picked = [...($("#epPhotos").files || [])].slice(0, 5);
  const invalid = picked.find(f => !["image/jpeg", "image/png", "image/webp"].includes(f.type));
  if (invalid) {
    if ($("#epError")) { $("#epError").hidden = false; $("#epError").textContent = "Only JPG, PNG, or WebP item photos are supported."; }
    $("#epPhotos").value = "";
    return;
  }
  selectedPostPhotos = picked;
  renderSelectedPostPhotos();
});

$("#epPhotosClear")?.addEventListener("click", () => {
  selectedPostPhotos = [];
  if ($("#epPhotos")) $("#epPhotos").value = "";
  if ($("#epError")) { $("#epError").hidden = true; $("#epError").textContent = ""; }
  renderSelectedPostPhotos();
});

function postTypeHeading(type) {
  return type === "FOUND" ? "Found Item" : type === "STOLEN" ? "Stolen / Theft Alert" : "Lost Item";
}

function populateWsLocationLists(province = "", districtListId = "epDistrictList", cityListId = "epCityList") {
  const provList = $("#pkProvinceList");
  if (provList && !provList.children.length) {
    provList.replaceChildren(...PROVINCES.map(p => el("option", { value: p })));
  }
  const cleanProv = PROVINCES.find(p => p.toLowerCase() === String(province || "").trim().toLowerCase()) || "";
  const distList = document.getElementById(districtListId);
  if (distList) {
    distList.replaceChildren(...getAllPakistanDistricts(cleanProv).map(d => el("option", { value: d })));
  }
  const cityList = document.getElementById(cityListId);
  if (cityList) {
    cityList.replaceChildren(...getAllPakistanCities(cleanProv).map(c => el("option", { value: c })));
  }
}

function applyWsPostLocation(res) {
  const statusEl = $("#wsOneClickLocStatus");
  if (res?.location) {
    if ($("#epProvince") && res.location.province) $("#epProvince").value = res.location.province;
    if ($("#epDistrict") && res.location.district) $("#epDistrict").value = res.location.district;
    if ($("#epCity") && res.location.city) $("#epCity").value = res.location.city;
    if ($("#epArea") && !$("#epArea").value && res.location.area) $("#epArea").value = res.location.area;
    populateWsLocationLists($("#epProvince")?.value || "", "epDistrictList", "epCityList");
    if (statusEl) statusEl.textContent = `Auto-filled: ${formatDetectedLocation(res.location)}`;
    if (dash?.profile) {
      dash.profile.detectedLocation = res.location;
      if ($("#accDetectedLocation")) $("#accDetectedLocation").value = formatDetectedLocation(res.location);
    }
  } else if (res?.geoError === "denied") {
    if (statusEl) statusEl.textContent = "Browser mein Location block hai — Allow karte hi auto-fill ho jayegi.";
  } else if (res?.geoError) {
    if (statusEl) statusEl.textContent = "Tap 'Turn ON Location & Auto-Fill' to enable GPS or type city & district manually.";
  }
}

$("#wsOneClickLocBtn")?.addEventListener("click", () => {
  const btn = $("#wsOneClickLocBtn");
  const label = btn.querySelector("span");
  btn.disabled = true;
  if (label) label.textContent = "Turning ON GPS...";
  triggerOneClickLocation({
    requireLocation: false,
    allowDismiss: true,
    showPromptOnError: true,
    onUpdate: applyWsPostLocation
  }).finally(() => {
    btn.disabled = false;
    if (label) label.textContent = "Turn ON Location & Auto-Fill (1-Click)";
  });
});

function openEditPostDialog(post) {
  const isNew = post.id === "__new__";
  if ($("#epError")) { $("#epError").hidden = true; $("#epError").textContent = ""; }
  if ($("#editPostTitle")) {
    $("#editPostTitle").textContent = isNew
      ? `Report ${postTypeHeading(post.postType)}${isPreview ? " (Preview)" : ""}`
      : "Edit Post";
  }
  if ($("#epSaveBtn")) {
    $("#epSaveBtn").textContent = isNew
      ? (isPreview ? "Submit Preview Post" : "Submit for Approval")
      : "Save Changes";
  }
  if ($("#epNewExtras")) $("#epNewExtras").hidden = !isNew;
  if ($("#wsPostLocStrip")) $("#wsPostLocStrip").hidden = !isNew;
  selectedPostPhotos = [];
  if ($("#epPhotos")) $("#epPhotos").value = "";
  if ($("#epExact")) $("#epExact").value = "";
  renderSelectedPostPhotos();
  $("#epId").value = post.id;
  $("#epType").value = post.postType || "LOST";
  $("#epCategory").value = post.category || "Other";
  $("#epTitle").value = post.title || "";
  $("#epDate").value = post.eventDate || new Date().toISOString().slice(0, 10);
  $("#epBrand").value = post.brand || "";
  $("#epColor").value = post.color || "";
  $("#epCity").value = post.cityName || (isNew ? (dash?.profile?.cityName || profile?.cityName || "") : "");
  if ($("#epDistrict")) $("#epDistrict").value = post.district || (isNew ? (dash?.profile?.district || profile?.district || "") : "");
  $("#epProvince").value = post.province || (isNew ? (dash?.profile?.province || profile?.province || "") : "");
  populateWsLocationLists($("#epProvince").value, "epDistrictList", "epCityList");
  $("#epArea").value = post.approximateLocation || "";
  $("#epDesc").value = post.description || "";
  $("#editPostDialog").showModal();
  if (isNew && !isPreview) {
    startLocationPermissionWatcher(() => {
      if ($("#editPostDialog")?.open && $("#epId")?.value === "__new__") {
        triggerOneClickLocation({
          requireLocation: false,
          allowDismiss: true,
          showPromptOnError: false,
          onUpdate: applyWsPostLocation
        }).catch(() => {});
      }
    });
    triggerOneClickLocation({
      requireLocation: false,
      allowDismiss: true,
      showPromptOnError: false,
      onUpdate: applyWsPostLocation
    }).catch(() => {});
  }
}

$("#epType")?.addEventListener("change", () => {
  if ($("#epId")?.value === "__new__" && $("#editPostTitle")) {
    $("#editPostTitle").textContent = `Report ${postTypeHeading($("#epType").value)}${isPreview ? " (Preview)" : ""}`;
  }
});

$("#epCancelBtn")?.addEventListener("click", () => $("#editPostDialog").close());
$("#editPostForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const id = $("#epId").value;
  const isNew = id === "__new__";
  const saveBtn = $("#epSaveBtn");
  const prevLabel = saveBtn.textContent;
  saveBtn.disabled = true;
  try {
    const payload = {
      postType: $("#epType").value,
      category: $("#epCategory").value,
      title: $("#epTitle").value.trim(),
      eventDate: $("#epDate").value,
      brand: $("#epBrand").value.trim(),
      color: $("#epColor").value.trim(),
      cityName: $("#epCity").value.trim(),
      district: ($("#epDistrict")?.value || "").trim(),
      province: $("#epProvince").value.trim(),
      approximateLocation: $("#epArea").value.trim(),
      description: $("#epDesc").value.trim()
    };

    if (isNew) {
      let files = [];
      if (selectedPostPhotos.length) {
        saveBtn.textContent = `Optimizing ${selectedPostPhotos.length} photo(s)...`;
        files = await Promise.all(selectedPostPhotos.map(rawFile => optimizePostPhoto(rawFile)));
      }
      const exactText = $("#epExact")?.value.trim() || "";
      saveBtn.textContent = files.length ? "Saving & uploading photos..." : "Submitting post...";

      let shareableCreated = null;
      if (isPreview) {
        const previewPhotoUrl = files[0] ? await fileToDataUrl(files[0]) : "";
        const previewCreated = await apiJson("/posts", "POST", {
          ...payload,
          exactLocation: exactText,
          privateClues: exactText,
          photoCount: files.length,
          ...(previewPhotoUrl ? { photoUrl: previewPhotoUrl } : {})
        });
        shareableCreated = {
          id: previewCreated?.id || "",
          status: previewCreated?.status || "PENDING",
          ...payload
        };
        $("#editPostDialog").close();
        flash(files.length
          ? `Post created with ${files.length} photo(s) in preview!`
          : "Post created without photos in preview!");
      } else {
        const created = await A.withTimeout(
          apiJson("/posts", "POST", {
            ...payload,
            exactLocation: exactText,
            privateClues: exactText,
            photoCount: files.length
          }),
          15000,
          "Submitting your post took too long. Please check your connection and try again."
        );
        let uploadedPhotos = 0;
        if (files.length) {
          saveBtn.textContent = `Uploading ${files.length} photo(s)...`;
          await Promise.all(files.map(async (file, i) => {
            let uploaded = false;
            try {
              const compressed = await compressPhotoForFirestore(file);
              await A.withTimeout(
                apiJson(`/posts/${encodeURIComponent(created.id)}/photos/${i}`, "POST", {
                  contentType: compressed.contentType,
                  dataUrl: compressed.dataUrl
                }),
                20000,
                "Photo upload timed out."
              );
              uploaded = true;
            } catch { /* try signed URL / Storage fallback below */ }
            if (!uploaded) {
              try {
                const signed = await A.withTimeout(
                  apiJson(`/posts/${encodeURIComponent(created.id)}/upload-url`, "POST", {
                    contentType: file.type,
                    index: i
                  }),
                  10000,
                  ""
                );
                const putRes = await A.withTimeout(
                  fetch(signed.uploadUrl, {
                    method: "PUT",
                    headers: { "Content-Type": file.type },
                    body: file
                  }),
                  15000,
                  ""
                );
                if (putRes.ok) uploaded = true;
              } catch { /* try Firebase Storage SDK below */ }
            }
            if (!uploaded) {
              try {
                const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
                const storage = await A.withTimeout(getFirebaseStorage(), 6000, "Photo storage connection timed out.");
                await A.withTimeout(
                  uploadBytes(
                    storageRef(storage, `lost-found/${user.uid}/${created.id}/${i}.${ext}`),
                    file,
                    { contentType: file.type }
                  ),
                  16000,
                  "Photo upload timed out."
                );
                uploaded = true;
              } catch { /* keep the saved post instead of blocking or duplicating */ }
            }
            if (uploaded) uploadedPhotos++;
          }));
        }
        shareableCreated = {
          id: created?.id || "",
          status: created?.status || "PENDING",
          ...payload
        };
        $("#editPostDialog").close();
        const isAutoApproved = created?.status === "APPROVED";
        const photoNote = files.length
          ? (uploadedPhotos === files.length
            ? ` with ${uploadedPhotos} photo(s)`
            : uploadedPhotos > 0
              ? ` (${uploadedPhotos}/${files.length} photos saved)`
              : " (saved without photo — you can add a clearer photo later)")
          : "";
        if (isAutoApproved) {
          flash(`Post published live across Wapas Mila${photoNote}!`);
        } else {
          flash(`Post submitted${photoNote} and waiting for Admin approval.`);
        }
      }
      postsCache = null;
      await loadDashboard();
      loadDashboardFeed(true);
      if (currentSection !== "posts") location.hash = "#posts";
      else renderPosts();
      if (shareableCreated) {
        openSharePostDialog(shareableCreated, { justCreated: true });
      }
      return;
    }

    await apiJson(`/posts/${encodeURIComponent(id)}`, "PUT", payload);
    $("#editPostDialog").close();
    flash("Post updated.");
    postsCache = null;
    await loadDashboard();
    renderPosts();
  } catch (error) {
    if ($("#epError")) { $("#epError").hidden = false; $("#epError").textContent = error.message || "Could not save post."; }
    flash(error.message, "error");
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = prevLabel;
  }
});

function buildPostStatusTracker(post) {
  const status = String(post.status || "PENDING").toUpperCase();
  const isReturned = status === "RETURNED" || post.closedReason === "RETURNED_BY_OWNER";
  const isClosed = status === "REMOVED" || status === "CLOSED" || status === "EXPIRED" || status === "REJECTED";
  if (isClosed && !isReturned) {
    return el("div", { class: "ws-status-track is-closed" },
      el("span", { class: "ws-st-label", text: status === "REJECTED" ? "Needs changes / Rejected" : status === "EXPIRED" ? "Listing Expired" : "Closed by you" }));
  }
  const step1 = "is-done";
  const step2 = status === "APPROVED" || isReturned ? "is-done" : "is-active";
  const step3 = isReturned ? "is-done" : "";
  return el("div", { class: "ws-status-track", "aria-label": "Post status progress" },
    el("span", { class: `ws-st-step ${step1}` }, el("i"), el("span", { text: "Pending" })),
    el("span", { class: `ws-st-step ${step2}` }, el("i"), el("span", { text: "Live" })),
    el("span", { class: `ws-st-step ${step3}` }, el("i"), el("span", { text: "Returned" })));
}

function buildMyPostBoxCard(post, { isReturnedHistory = false } = {}) {
  const statusUpper = String(post.status || (isReturnedHistory ? "RETURNED" : "PENDING")).toUpperCase();
  const isReturned = isReturnedHistory || statusUpper === "RETURNED" || post.closedReason === "RETURNED_BY_OWNER";
  const isPending = !isReturned && statusUpper === "PENDING";
  const isStolen = post.postType === "STOLEN";
  const statusLabel = isReturned ? "RETURNED" : statusUpper === "APPROVED" ? "LIVE" : statusUpper;
  const thumbCls = `ws-mp-thumb${isReturned ? " is-returned" : isPending ? " is-pending" : isStolen ? " is-stolen" : ""}`;
  const thumbText = isReturned ? "Returned" : isPending ? "Pending" : isStolen ? "Stolen" : (post.postType === "FOUND" ? "Found" : "Lost");
  const thumb = el("div", { class: thumbCls });
  let resolvedPhotoUrl = "";
  const canLoadPublic = (!isPending && !isReturned) || (isPreview && post.photoUrl);
  if (canLoadPublic && (post.photoUrl || Number(post.photoCount) > 0)) {
    const src = post.photoUrl || `${API_BASE}/api/public/posts/${encodeURIComponent(post.id)}/photos/0`;
    resolvedPhotoUrl = src;
    const imgEl = el("img", { src, alt: post.title || "Item photo", loading: "lazy" });
    imgEl.onerror = () => { imgEl.remove(); if (!thumb.textContent) thumb.textContent = thumbText; };
    thumb.append(imgEl);
  } else if (isReturnedHistory && Number(post.photoCount) > 0 && !isPreview) {
    thumb.textContent = thumbText;
    authorizedImage(`/me/returned-items/${encodeURIComponent(post.id)}/photos/0`, `ret:${post.id}`)
      .then(url => {
        resolvedPhotoUrl = url;
        thumb.replaceChildren(el("img", { src: url, alt: post.title || "Returned item" }));
      }).catch(() => {});
  } else {
    thumb.textContent = thumbText;
  }
  if (Number(post.photoCount) > 0) {
    thumb.append(el("span", { class: "ws-mp-thumb-count", text: `📷 ${Math.min(5, Number(post.photoCount))}` }));
  }

  const when = relativeTimeText(post.returnedAt || post.publishedAt || post.createdAt);
  const metaParts = [post.category, post.cityName, post.approximateLocation].filter(Boolean);
  const statusNote = isReturned && post.counterpartName
    ? el("div", { class: "ws-mp-note is-returned", text: `${post.role === "OWNER" ? "Returned by" : "Returned to"} ${post.counterpartName}` })
    : isPending
      ? el("div", { class: "ws-mp-note", text: "Waiting for Admin approval" })
      : null;

  const list = isPreview ? (previewData.conversations || []) : (Array.isArray(conversations) ? conversations : []);
  const unreadForPost = list.filter(c => c.postId === post.id).reduce((s, c) => s + Number(c.unread || 0), 0);
  const hasChatForPost = list.some(c => c.postId === post.id);
  const msgLabel = unreadForPost > 0 ? `Message (${unreadForPost})` : (hasChatForPost ? "Messages" : (isPending ? "Msg Admin" : "Message"));

  const openDetails = () => openItemDetailModal({ ...post, isOwner: !isReturnedHistory, status: isReturned ? "RETURNED" : statusUpper }, {
    isOwner: !isReturnedHistory,
    isReturned: isReturnedHistory || isReturned,
    resolvedPhotoUrl
  });

  const foot = el("div", { class: "ws-mp-foot" },
    (!isPreview && !isReturned && statusUpper === "APPROVED" && post.id)
      ? el("a", {
        class: "wbtn ghost small",
        href: `post.html?id=${encodeURIComponent(post.id)}#matches`,
        onclick: ev => ev.stopPropagation()
      }, navSvg("M12 8h.01M11 12h1v4h1M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20Z"), el("span", { text: "Matches" }))
      : el("button", {
        class: "wbtn ghost small",
        type: "button",
        onclick: ev => { ev.stopPropagation(); openDetails(); }
      }, navSvg("M12 8h.01M11 12h1v4h1M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20Z"), el("span", { text: "Details" })),
    el("button", {
      class: "wbtn small",
      type: "button",
      onclick: ev => { ev.stopPropagation(); openChatForOwnPost(post, ev.currentTarget); }
    }, navSvg("M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"), el("span", { text: msgLabel })),
    el("button", {
      class: "wbtn ghost small",
      type: "button",
      "aria-label": `Share ${post.title || "post"}`,
      onclick: ev => { ev.stopPropagation(); openSharePostDialog({ ...post, status: isReturned ? "RETURNED" : statusUpper }); }
    }, navSvg("M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"), el("span", { text: "Share" }))
  );

  const box = el("article", {
    class: `ws-mypost-box${isPending ? " is-pending" : isReturned ? " is-returned" : ""}`,
    tabindex: "0",
    role: "button",
    "aria-label": `${post.title || "Post"} — ${statusLabel}. Tap for full details.`
  },
    el("div", { class: "ws-mp-top" },
      thumb,
      el("div", { class: "ws-mp-info" },
        el("div", { class: "ws-mp-badges" },
          el("span", { class: `ws-tag ${post.postType || "LOST"}`, text: post.postType || "LOST" }),
          el("span", { class: `ws-tag ${isReturned ? "RETURNED" : statusUpper === "APPROVED" ? "LIVE" : statusUpper}`, text: statusLabel }),
          when ? el("span", { class: "ws-mp-time", text: when }) : null
        ),
        el("h3", { class: "ws-mp-title", text: post.title || "Untitled" }),
        metaParts.length ? el("div", { class: "ws-mp-meta", text: metaParts.join(" · ") }) : null
      )
    ),
    buildPostStatusTracker({ ...post, status: isReturned ? "RETURNED" : statusUpper }),
    statusNote,
    foot
  );
  box.addEventListener("click", openDetails);
  box.addEventListener("keydown", ev => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openDetails();
    }
  });
  return box;
}

function drawMyPostsGrid(posts) {
  const grid = $("#postsGrid");
  if (!grid) return;
  const all = Array.isArray(posts) ? posts : [];
  const isRet = p => String(p.status || "").toUpperCase() === "RETURNED" || p.closedReason === "RETURNED_BY_OWNER";
  const countPending = all.filter(p => !isRet(p) && String(p.status || "").toUpperCase() === "PENDING").length;
  const countLive = all.filter(p => !isRet(p) && String(p.status || "").toUpperCase() === "APPROVED").length;
  const countReturned = all.filter(isRet).length;
  if ($("#mpCountAll")) $("#mpCountAll").textContent = String(all.length);
  if ($("#mpCountPending")) $("#mpCountPending").textContent = String(countPending);
  if ($("#mpCountLive")) $("#mpCountLive").textContent = String(countLive);
  if ($("#mpCountReturned")) $("#mpCountReturned").textContent = String(countReturned);

  const filtered = all.filter(p => {
    if (myPostsStatusFilter === "ALL") return true;
    if (myPostsStatusFilter === "RETURNED") return isRet(p);
    return !isRet(p) && String(p.status || "").toUpperCase() === myPostsStatusFilter;
  });

  if (!filtered.length) {
    const emptyMsg = all.length
      ? `No ${myPostsStatusFilter.toLowerCase()} posts yet. Tap "All" to see all your posts.`
      : "You have no posts yet. Tap + Report Lost, Found or Stolen Alert above to post.";
    grid.replaceChildren(empty(emptyMsg));
    return;
  }
  grid.replaceChildren(...filtered.map(post => buildMyPostBoxCard(post)));
}

function renderPosts() {
  setPostsView(postsView);
  const grid = $("#postsGrid");
  if (isPreview) {
    lastMyPostsList = [...previewData.myPosts].sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    drawMyPostsGrid(lastMyPostsList);
    return;
  }
  grid.replaceChildren(empty("Loading your posts..."));
  const stop = onSnapshot(query(collection(db, "lost_found_posts"), where("ownerId", "==", user.uid)), snapshot => {
    lastMyPostsList = snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    drawMyPostsGrid(lastMyPostsList);
    stop();
  }, () => grid.replaceChildren(empty("Could not load your posts.")));
}

async function renderReturned(targetGrid = $("#returnedGrid")) {
  targetGrid.replaceChildren(empty("Loading your returned items..."));
  try {
    const { items } = await apiJson("/me/returned-items");
    targetGrid.replaceChildren(...(items.length
      ? items.map(item => buildMyPostBoxCard({ ...item, status: "RETURNED" }, { isReturnedHistory: true }))
      : [empty("No returned items yet. Verified returns will appear here, privately.")]));
  } catch (error) { targetGrid.replaceChildren(empty(error.message)); }
}

// ---------- notifications ----------
function updateNotifUI(items) {
  const unread = items.filter(item => !item.read).length;
  $("#bellCount").hidden = !unread;
  $("#bellCount").textContent = String(unread);
  setPill("pill-notifications", unread);
  renderNotificationList(items);
}

function startNotifications() {
  if (isPreview) {
    updateNotifUI(previewData.notifications);
    return;
  }
  notifUnsub?.();
  notifUnsub = onSnapshot(query(collection(db, "notifications"), where("uid", "==", user.uid), orderBy("createdAt", "desc"), limit(50)),
    snapshot => {
      const items = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
      updateNotifUI(items);
      try { window.wmBell?.handleSnapshot?.(items, user.uid); } catch { /* ignore */ }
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
const markRead = async id => {
  try {
    await api(`/notifications/${encodeURIComponent(id)}/read`, "POST", {});
    if (isPreview) updateNotifUI(previewData.notifications);
  } catch (error) {
    flash(error.message, "error");
  }
};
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

// ---------- workspace settings ----------
let citiesLoaded = false;
async function renderAccount() {
  const info = dash.profile;
  const effectivePath = getEffectivePhotoPath(info.photoPath);
  const googleFallback = !isPreview ? (user?.photoURL || "") : "";
  if ($("#accAvatar")) avatar($("#accAvatar"), info.fullName, effectivePath, googleFallback);
  if ($("#accPhotoNote")) {
    $("#accPhotoNote").textContent = info.photoPath
      ? "Mandatory profile photo active and visible to signed-in members."
      : "Upload a clear profile photo for community trust.";
  }
  $("#accFullName").value = info.fullName || "";
  $("#accAlias").value = info.publicAlias || "";
  $("#accEmail").value = info.email || user.email || "";
  $("#accMobile").value = info.mobile || profile.mobile || "-";
  $("#accStatus").value = `Approved & Verified`;
  $("#accProvider").value = (info.provider || profile.provider) === "google" ? "Google" : "Email & Password";
  $("#accJoined").value = dayText(info.memberSince);
  if ($("#accDetectedLocation")) {
    $("#accDetectedLocation").value = formatDetectedLocation(info.detectedLocation || getCachedLocation());
  }
  const accProvince = $("#accProvince"), accDistrict = $("#accDistrict"), accCity = $("#accCity");
  if (accProvince) accProvince.value = info.province || profile?.province || "";
  if (accDistrict) accDistrict.value = info.district || profile?.district || "";
  if (accCity) accCity.value = info.cityName || profile?.cityName || "";
  populateWsLocationLists(accProvince?.value || "", "accDistrictList", "accCityList");
  citiesLoaded = true;
}

$("#epProvince")?.addEventListener("input", () => {
  populateWsLocationLists($("#epProvince").value, "epDistrictList", "epCityList");
});
$("#accProvince")?.addEventListener("input", () => {
  populateWsLocationLists($("#accProvince").value, "accDistrictList", "accCityList");
});

$("#accPhotoInput")?.addEventListener("change", async ev => {
  await handleMemberPhotoUpload(ev.target.files?.[0], $("#accPhotoBtnLabel"));
  ev.target.value = "";
});
$("#dashPhotoInput")?.addEventListener("change", async ev => {
  await handleMemberPhotoUpload(ev.target.files?.[0], null);
  ev.target.value = "";
});

$("#accountForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const btn = $("#accSaveBtn");
  btn.disabled = true;
  try {
    const cityName = ($("#accCity")?.value || "").trim();
    const district = ($("#accDistrict")?.value || "").trim();
    const province = ($("#accProvince")?.value || "").trim();
    await apiJson("/account/profile", "POST", {
      fullName: $("#accFullName").value.trim(),
      publicAlias: $("#accAlias").value.trim(),
      country: COUNTRY,
      province,
      district,
      cityName,
      ...(cityName && province ? { cityId: makeCityId(COUNTRY, province, cityName) } : {})
    });
    await loadDashboard();
    syncProfileChrome();
    flash("Workspace settings updated.");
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

$("#accRefreshLocBtn")?.addEventListener("click", async () => {
  const btn = $("#accRefreshLocBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Detecting..."; }
  try {
    const res = await refreshLocationVerification({ requireLocation: true });
    if (res?.location) {
      if (dash?.profile) dash.profile.detectedLocation = res.location;
      if ($("#accDetectedLocation")) $("#accDetectedLocation").value = formatDetectedLocation(res.location);
      flash(`Live location updated: ${formatDetectedLocation(res.location)}`);
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Refresh Live Location"; }
  }
});

// ---------- profile ----------
function renderProfile() {
  const info = dash.profile;
  const effectivePath = getEffectivePhotoPath(info.photoPath);
  const googleFallback = !isPreview ? (user?.photoURL || "") : "";
  const face = el("span", { class: "ws-avatar", style: "width:80px;height:80px;font-size:1.7rem" });
  avatar(face, info.fullName, effectivePath, googleFallback);
  const photoInput = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp", hidden: true });
  const photoBtnLabel = el("span", { text: info.photoPath ? "Change Photo" : "Upload Required Photo" });
  photoInput.addEventListener("change", async ev => {
    await handleMemberPhotoUpload(ev.target.files?.[0], photoBtnLabel);
    ev.target.value = "";
  });
  const photoBar = el("div", { class: "ws-account-photo-panel", style: "margin-bottom:14px" },
    face,
    el("div", { style: "flex:1;min-width:200px" },
      el("strong", { text: info.fullName || "Member", style: "display:block;font-size:1.08rem;color:var(--deep)" }),
      el("small", { text: info.photoPath ? "Mandatory profile photo active" : "Profile photo missing — please upload", style: "display:block;color:var(--mute);margin-top:2px" }),
      el("label", { class: "wbtn ghost small", style: "cursor:pointer;margin-top:10px" }, photoBtnLabel, photoInput)));
  const refreshLocBtn = el("button", {
    class: "wbtn ghost small",
    type: "button",
    text: "Refresh Location",
    onclick: async () => {
      refreshLocBtn.disabled = true;
      refreshLocBtn.textContent = "Detecting...";
      try {
        const res = await refreshLocationVerification({ requireLocation: true });
        if (res?.location) {
          dash.profile.detectedLocation = res.location;
          renderProfile();
          flash(`Live location updated: ${formatDetectedLocation(res.location)}`);
        }
      } finally {
        refreshLocBtn.disabled = false;
        refreshLocBtn.textContent = "Refresh Location";
      }
    }
  });
  const row = (label, value, extraNode = null) => el("li", {},
    el("div", { style: "flex:1" }, el("small", { text: label }), el("b", { text: value || "-" })),
    extraNode);
  $("#profileCard").replaceChildren(photoBar, el("ul", { class: "ws-list" },
    row("Name", info.fullName),
    row("Display Alias", info.publicAlias || "Uses first name"),
    row("Email", info.email),
    row("Mobile", info.mobile || profile.mobile || "-"),
    row("Registered Location", [info.cityName, info.province, info.country].filter(Boolean).join(", ")),
    row("Live Detected Location", formatDetectedLocation(info.detectedLocation || getCachedLocation()), refreshLocBtn),
    row("Account status", "Approved"),
    row("Member since", dayText(info.memberSince))));
}

// ---------- shell wiring ----------
$("#menuBtn").addEventListener("click", () => $("#ws").classList.toggle("open"));
$("#scrim").addEventListener("click", () => $("#ws").classList.remove("open"));
$("#wsMobSearchBtn")?.addEventListener("click", () => {
  const bar = $("#wsTopBar");
  const btn = $("#wsMobSearchBtn");
  if (!bar) return;
  const opened = bar.classList.toggle("is-search-open");
  btn?.setAttribute("aria-expanded", String(opened));
  if (opened) {
    requestAnimationFrame(() => $("#globalSearch")?.focus());
  }
});
$("#searchForm").addEventListener("submit", event => {
  event.preventDefault();
  const q = $("#globalSearch").value;
  $("#wsTopBar")?.classList.remove("is-search-open");
  $("#wsMobSearchBtn")?.setAttribute("aria-expanded", "false");
  if (currentSection in BROWSE) {
    $("#browseQuery").value = q;
    renderBrowse(currentSection);
  } else {
    if ($("#apSearch")) $("#apSearch").value = q;
    if (location.hash === "#allposts") renderAllPosts(false);
    else location.hash = "#allposts";
  }
});
for (const id of ["browseQuery", "browseCategory", "cityFilter", "browseSort"]) {
  $(`#${id}`)?.addEventListener("input", () => { if (currentSection in BROWSE) renderBrowse(currentSection); });
}
$("#browseTypePills")?.addEventListener("click", event => {
  const btn = event.target.closest("button[data-browse-type]");
  if (!btn) return;
  exploreTypeFilter = btn.dataset.browseType || "";
  renderBrowse("explore");
});
$("#browseResetBtn")?.addEventListener("click", () => {
  exploreTypeFilter = "";
  $("#browseQuery").value = "";
  $("#browseCategory").value = "";
  $("#cityFilter").value = "";
  if ($("#browseSort")) $("#browseSort").value = "newest";
  renderBrowse(currentSection in BROWSE ? currentSection : "explore");
});
$("#dashFeedTypePills")?.addEventListener("click", event => {
  const btn = event.target.closest("button[data-feed-type]");
  if (!btn) return;
  dashFeedType = btn.dataset.feedType || "";
  dashFeedLimit = 12;
  renderDashboardFeed();
});
for (const id of ["dashFeedSearch", "dashFeedCity", "dashFeedCategory"]) {
  $(`#${id}`)?.addEventListener("input", () => {
    dashFeedLimit = 12;
    renderDashboardFeed();
  });
}
$("#dashMyCityBtn")?.addEventListener("click", () => {
  dashOnlyMyCity = !dashOnlyMyCity;
  dashFeedLimit = 12;
  renderDashboardFeed();
});
$("#dashFeedRefreshBtn")?.addEventListener("click", () => {
  dashFeedLimit = 12;
  loadDashboardFeed(true);
});
$("#dashFeedMoreBtn")?.addEventListener("click", () => {
  dashFeedLimit += 12;
  renderDashboardFeed();
});
$("#apViewTabs")?.addEventListener("click", event => {
  const btn = event.target.closest("button[data-ap-view]");
  if (!btn) return;
  allPostsView = btn.dataset.apView || "split";
  renderAllPosts(false);
});
$("#apMyCityBtn")?.addEventListener("click", () => {
  apOnlyMyCity = !apOnlyMyCity;
  renderAllPosts(false);
});
for (const id of ["apSearch", "apCity", "apCategory", "apSort"]) {
  $(`#${id}`)?.addEventListener("input", () => {
    if (currentSection === "allposts") renderAllPosts(false);
  });
}
$("#apRefreshBtn")?.addEventListener("click", () => renderAllPosts(true));
$("#apResetBtn")?.addEventListener("click", () => {
  allPostsView = "split";
  apOnlyMyCity = false;
  if ($("#apSearch")) $("#apSearch").value = "";
  if ($("#apCity")) $("#apCity").value = "";
  if ($("#apCategory")) $("#apCategory").value = "";
  if ($("#apSort")) $("#apSort").value = "newest";
  renderAllPosts(false);
});
window.addEventListener("hashchange", () => { stopChat(); activeChat = null; $("#chatBox").style.display = "none"; $("#chatEmpty").hidden = false; route(); });

async function loadWorkspaceContactMessages() {
  const wrap = $("#wsMyContactMessages");
  if (!wrap || isPreview || !user) return;
  try {
    const data = await apiJson("/me/contact-messages");
    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (!messages.length) {
      wrap.hidden = true;
      wrap.replaceChildren();
      return;
    }
    wrap.hidden = false;
    const head = el("div", { class: "wm-support-history-head" },
      el("h3", { text: "My Messages & Admin Replies" }),
      el("button", { class: "wbtn ghost small", type: "button", text: "Refresh", onclick: () => loadWorkspaceContactMessages() }));
    const list = el("div", { class: "wm-support-thread-list" });
    renderSupportThreadList(list, messages);
    wrap.replaceChildren(head, list);
  } catch { /* silent fallback */ }
}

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
    flash("Your message has been sent to Salman Ghani's Admin Dashboard. Replies will appear below.");
    loadWorkspaceContactMessages();
  } catch (error) {
    flash(error.message || "Could not send message.", "error");
  } finally {
    btn.disabled = false;
  }
});

window.addEventListener("wm:support-sent", () => {
  if (!isPreview && currentSection === "help") loadWorkspaceContactMessages();
});

async function start() {
  setOpeningStep(1, "Verifying your approved profile...");
  if (!isPreview && user && !user.emailVerified && typeof user.reload === "function") {
    try {
      await A.withTimeout(user.reload(), 6000, "");
      if (user.emailVerified && typeof user.getIdToken === "function") {
        await A.withTimeout(user.getIdToken(true), 6000, "").catch(() => {});
      }
    } catch { /* keep current auth state if reload fails */ }
  }
  const canPrefetchDash = isPreview || Boolean(user?.emailVerified);
  let prefetchError = null;
  const dashPrefetch = canPrefetchDash
    ? loadDashboard().catch(err => { prefetchError = err; return null; })
    : null;
  let stored = isPreview
    ? { status: "APPROVED", ...previewData.profile }
    : A.peekProfileHint(user.uid);
  // Never trust a stale non-APPROVED cache hint without checking the live server first.
  if (!isPreview && (!stored || stored.status !== "APPROVED")) {
    const fresh = await A.getProfile(user.uid, { force: true }).catch(() => null);
    if (fresh) stored = fresh;
  }
  if (!stored && dashPrefetch) {
    await dashPrefetch;
    if (dash?.profile) {
      stored = {
        uid: user.uid,
        status: dash.profile.status || "APPROVED",
        fullName: dash.profile.fullName || user.displayName || "Member",
        email: dash.profile.email || user.email || "",
        cityName: dash.profile.cityName || "",
        province: dash.profile.province || "",
        profilePhotoPath: dash.profile.photoPath || `profile-photos/${user.uid}/avatar.jpg`
      };
    } else {
      stored = await A.getProfile(user.uid, { force: true }).catch(() => null);
    }
  }
  if (!stored) {
    if (prefetchError) throw prefetchError;
    const avail = user.email
      ? await A.checkRegistrationAvailability({ email: user.email }).catch(() => null)
      : null;
    if (avail && avail.emailAvailable === true) {
      location.href = "signup.html?complete=1";
      return;
    }
    throw new Error("Could not verify your account profile right now. Please refresh the page.");
  }
  if (stored.status === "PENDING" || stored.status === "BLOCKED") { location.replace("pending.html"); return; }
  if (stored.status !== "APPROVED") { await A.logout(); location.href = "login.html?next=" + encodeURIComponent("workspace.html" + location.search + location.hash); return; }
  if (!user.emailVerified) { location.replace("verify-email.html"); return; }
  profile = stored;
  setSafeStored(localStorage, "wm_user_first_name", stored.fullName || "");
  setOpeningGreetingName(stored.fullName || "");
  setOpeningStep(2, "Syncing your city feed, chats & matches...");
  if (dashPrefetch) {
    await dashPrefetch;
    if (!dash) {
      if (prefetchError) {
        if (!isPreview && prefetchError.status === 403) {
          const liveProfile = await A.getProfile(user.uid, { force: true }).catch(() => null);
          if (liveProfile?.status === "PENDING" || liveProfile?.status === "BLOCKED") {
            location.replace("pending.html");
            return;
          }
          if (liveProfile && liveProfile.status !== "APPROVED") {
            await A.logout();
            location.href = "login.html";
            return;
          }
        }
        throw prefetchError;
      }
      await loadDashboard();
    }
  } else {
    await loadDashboard();
  }
  buildNav();
  syncProfileChrome();
  const waWrap = $("#wsWhatsappWrap");
  const waBtn = $("#wsWhatsappBtn");
  if (waWrap && waBtn) {
    const text = `Assalam-o-Alaikum Salman Ghani, I am ${dash.profile.fullName || "Member"} (${user.email || ""}) from Wapas Mila.`;
    waBtn.href = `https://wa.me/923017088369?text=${encodeURIComponent(text)}`;
    waBtn.textContent = "WhatsApp Direct (+923017088369)";
    waWrap.hidden = false;
  }
  if (!isPreview) {
    initLocationVpnGuard({
      requireLocation: false,
      allowDismiss: true,
      onUpdate: res => {
        if (res?.location && dash?.profile) {
          dash.profile.detectedLocation = res.location;
          if ($("#accDetectedLocation")) $("#accDetectedLocation").value = formatDetectedLocation(res.location);
          if (currentSection === "profile") renderProfile();
        }
      }
    }).catch(() => {});
  }
  try {
    startNotifications();
  } catch { /* non-critical live listener */ }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => initWorkspaceAiAssistant());
  } else {
    initWorkspaceAiAssistant();
  }
  $("#wsFirstWelcomeDismiss")?.addEventListener("click", () => {
    setSafeStored(localStorage, "wm_first_welcome_pending", null);
    setSafeStored(sessionStorage, "wm_just_joined", null);
    isNewWelcome = false;
    if ($("#wsFirstWelcomeCard")) $("#wsFirstWelcomeCard").hidden = true;
    renderDashboard();
  });
  $("#wsFirstStepAi")?.addEventListener("click", e => {
    e.preventDefault();
    $("#wsAiCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
    $("#wsAiInput")?.focus({ preventScroll: true });
  });
  const openQuickCreate = (rawType = "LOST") => {
    const clean = String(rawType || "LOST").toUpperCase();
    const type = clean === "FOUND" ? "FOUND" : clean === "STOLEN" ? "STOLEN" : "LOST";
    openEditPostDialog({
      id: "__new__",
      postType: type,
      category: type === "STOLEN" ? "Stolen / Theft" : "Other",
      title: "",
      cityName: getMemberCityName(),
      province: dash?.profile?.province || profile?.province || "",
      approximateLocation: "",
      description: ""
    });
  };
  document.querySelectorAll("[data-quick-create]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.preventDefault();
      openQuickCreate(btn.dataset.quickCreate || "LOST");
    });
  });
  document.querySelectorAll('a[href^="lost-found.html?create=1"]').forEach(link => {
    link.addEventListener("click", e => {
      e.preventDefault();
      openQuickCreate(new URL(link.href, location.origin).searchParams.get("type") || "LOST");
    });
  });
  if (isPreview) {
    if ($("#wsPreviewBar")) $("#wsPreviewBar").hidden = false;
    document.querySelectorAll('a[href="community.html"]').forEach(link => {
      link.href = "community.html?preview=1";
    });
    document.querySelectorAll('a[href="profile.html#alerts"]').forEach(link => {
      link.addEventListener("click", e => { e.preventDefault(); location.hash = "#notifications"; });
    });
  }
  const urlParams = new URLSearchParams(location.search);
  if (urlParams.get("create") === "1") {
    const rawType = String(urlParams.get("type") || "LOST").toUpperCase();
    const type = rawType === "FOUND" ? "FOUND" : rawType === "STOLEN" ? "STOLEN" : "LOST";
    openEditPostDialog({
      id: "__new__",
      postType: type,
      category: urlParams.get("category") || (type === "STOLEN" ? "Stolen / Theft" : "Other"),
      title: urlParams.get("search") || "",
      cityName: getMemberCityName(),
      province: dash?.profile?.province || profile?.province || "",
      approximateLocation: "",
      description: ""
    });
  }
  route();
  completeOpeningCurtain();
  if (!isPreview) {
    listTimer = setInterval(() => { if (!document.hidden) refreshConversations(); }, 20000);
  }
}

if (isPreview) {
  user = {
    uid: "preview-member",
    email: previewData.profile.email,
    emailVerified: true,
    getIdToken: async () => ""
  };
  start().catch(() => { showOpeningError("Could not load workspace preview."); });
} else {
  onAuthStateChanged(auth, async signedIn => {
    const returnTarget = "workspace.html" + location.search + location.hash;
    if (!signedIn) {
      location.href = `login.html?next=${encodeURIComponent(returnTarget)}`;
      return;
    }
    user = signedIn;
    try { await start(); }
    catch (error) {
      if (error?.status === 401) {
        location.href = `login.html?next=${encodeURIComponent(returnTarget)}`;
        return;
      }
      const msg = error?.status === 403
        ? "Your account is not approved for the member workspace yet. Please check your approval status or verify your email."
        : (error?.message && !/request failed/i.test(error.message)
          ? `Could not open your workspace: ${error.message}`
          : "Could not open your workspace right now. Please tap Refresh Page.");
      showOpeningError(msg);
    }
  });
}
