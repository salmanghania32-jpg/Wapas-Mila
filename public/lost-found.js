import { auth, API_BASE, configured, getFirebaseStorage } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { ref, uploadBytes } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { getProfile, canAccess, withTimeout, logout } from "./auth.js?v=3";
import { PROVINCES, getAllPakistanCities, getAllPakistanDistricts } from "./cities.js?v=2";
import { initLocationVpnGuard, triggerOneClickLocation, startLocationPermissionWatcher, formatDetectedLocation } from "./location-guard.js";
import "./pwa.js";
import "./i18n.js";
import { histogramSimilarity } from "./photo-similarity.js";
import { coarseCoordinates, distanceKm } from "./geo.js";
import { generateItemVisualFile } from "./item-visual-generator.js";
import { createShareBar, buildPostShareData } from "./share-post.js?v=1";
import {
  LF_CATEGORY_TILES,
  getPostTypeMeta,
  formatRelativeTimeUr,
  getMemberWorkspaceState,
  getFirstPhotoUrl
} from "./lost-found-logic.js";

const $ = s => document.querySelector(s);
let currentUser = null, profile = null, profileLoadError = false, posts = [], nearbyPosition = null, photoResults = null;
let postCoordinates = null;
let previewObjectUrls = [];
let uploadedPhotoFiles = [];
let generatedPhotoFiles = [];

function combinedPostFiles() {
  return [...uploadedPhotoFiles, ...generatedPhotoFiles].slice(0, 5);
}

function renderPostPhotoPreview() {
  previewObjectUrls.forEach(url => URL.revokeObjectURL(url));
  previewObjectUrls = [];
  const box = $("#postPhotoPreview");
  const clearBtn = $("#postPhotosClear");
  const hint = $("#postPhotoHint");
  const entries = [
    ...uploadedPhotoFiles.map((file, idx) => ({ file, kind: "uploaded", idx })),
    ...generatedPhotoFiles.map((file, idx) => ({ file, kind: "generated", idx }))
  ].slice(0, 5);

  if (!entries.length) {
    if (box) {
      box.replaceChildren();
      box.hidden = true;
    }
    if (clearBtn) clearBtn.hidden = true;
    if (hint) hint.textContent = "Adding clear photos helps match items faster — optional, or generate a free visual from your description.";
    return;
  }

  if (box) {
    box.replaceChildren();
    entries.forEach(entry => {
      const wrap = document.createElement("div");
      wrap.className = "lf-photo-item";

      const url = URL.createObjectURL(entry.file);
      previewObjectUrls.push(url);
      const img = document.createElement("img");
      img.className = "lf-photo-thumb";
      img.alt = entry.file.name || "Selected photo preview";
      img.src = url;
      wrap.append(img);

      if (entry.kind === "generated") {
        const tag = document.createElement("span");
        tag.className = "lf-photo-tag";
        tag.textContent = "Generated";
        wrap.append(tag);
      }

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "lf-photo-remove";
      rm.setAttribute("aria-label", "Remove photo");
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        if (entry.kind === "generated") {
          generatedPhotoFiles.splice(entry.idx, 1);
        } else {
          uploadedPhotoFiles.splice(entry.idx, 1);
          if (!uploadedPhotoFiles.length && $("#postPhotos")) $("#postPhotos").value = "";
        }
        renderPostPhotoPreview();
      });
      wrap.append(rm);
      box.append(wrap);
    });
    box.hidden = false;
  }
  if (clearBtn) clearBtn.hidden = false;
  if (hint) {
    hint.textContent = `${entries.length} photo(s) ready (${generatedPhotoFiles.length} generated, ${uploadedPhotoFiles.length} uploaded) — up to 5 max.`;
  }
}

function clearPostPhotoPreview() {
  uploadedPhotoFiles = [];
  generatedPhotoFiles = [];
  renderPostPhotoPreview();
}

function notice(msg, type = "info") {
  const el = $("#lfMsg"); el.hidden = false; el.className = "alert alert-" + type; el.textContent = msg;
}
function featureNotice(message, type = "info") {
  const el = $("#searchFeatureMessage");
  el.hidden = false;
  el.className = "alert alert-" + type;
  el.textContent = message;
}
async function api(path, method = "GET", body, _retried = false) {
  const headers = { "Content-Type": "application/json" };
  if (currentUser) headers.Authorization = "Bearer " + await currentUser.getIdToken(_retried);
  const r = await withTimeout(
    fetch(API_BASE + "/api" + path, {
      method, headers,
      body: body ? JSON.stringify(body) : undefined
    }),
    15000,
    "Request timed out. Check your connection and try again."
  );
  if (r.status === 403 && currentUser && !_retried && typeof currentUser.getIdToken === "function") {
    return api(path, method, body, true);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Request failed");
  return data;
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
    for (const mime of ["image/webp", "image/jpeg"]) {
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

const CATEGORY_SVGS = {
  cnic: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="3" y="8" width="30" height="20" rx="4" fill="#0F766E"/><circle cx="11.5" cy="16.5" r="3.2" fill="#ECFDF5"/><path d="M6.8 23.5c.8-2.8 2.5-4.1 4.7-4.1s3.9 1.3 4.7 4.1" fill="#ECFDF5"/><rect x="19" y="13.5" width="10.5" height="2.4" rx="1.2" fill="#FDE68A"/><rect x="19" y="18" width="8.2" height="2.2" rx="1.1" fill="#A7F3D0"/><rect x="19" y="22.3" width="6.2" height="2" rx="1" fill="#D1FAE5"/></svg>',
  mobile: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="9.5" y="3.5" width="17" height="29" rx="3.5" fill="#14532D"/><rect x="11.8" y="6.8" width="12.4" height="20.2" rx="1.5" fill="#F0FDF4"/><rect x="15.2" y="4.9" width="5.6" height="1.1" rx=".55" fill="#86EFAC"/><circle cx="18" cy="29.5" r="1.4" fill="#F6DA8A"/><path d="M14.5 14.5h7M14.5 18h4.8" stroke="#15803D" stroke-width="1.8" stroke-linecap="round"/></svg>',
  wallet: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="5" y="9" width="26" height="19" rx="4" fill="#7C3F19"/><path d="M6.5 9.5 23 5.5c1.5-.4 3 .6 3.3 2.1L27 9.5H6.5Z" fill="#B45309"/><rect x="21.5" y="15.2" width="10.5" height="6.8" rx="2.5" fill="#9A4E1F" stroke="#F6DA8A" stroke-width="1.2"/><circle cx="25.2" cy="18.6" r="1.5" fill="#FDE68A"/></svg>',
  docs: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><path d="M9 5h12.5L27 10.5V30a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" fill="#2563EB"/><path d="M21.5 5v5.5H27L21.5 5Z" fill="#93C5FD"/><rect x="11" y="14" width="12" height="2.1" rx="1" fill="#EFF6FF"/><rect x="11" y="18.3" width="10" height="2.1" rx="1" fill="#DBEAFE"/><circle cx="21.5" cy="24.8" r="3.4" fill="#FBBF24"/><path d="m20 27.6-.8 3.2 2.3-1.2 2.3 1.2-.8-3.2" fill="#D97706"/></svg>',
  livestock: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><ellipse cx="17.5" cy="21" rx="8.5" ry="5.8" fill="#F5EDE0" stroke="#9A6B3A" stroke-width="1.4"/><circle cx="25.5" cy="14.5" r="4.2" fill="#F5EDE0" stroke="#9A6B3A" stroke-width="1.4"/><path d="M24 10.8c-.5-2.3-1.9-3.6-3.2-3.4M27 10.6c.9-2 2.2-2.9 3.3-2.5" stroke="#784E24" stroke-width="1.8" stroke-linecap="round"/><path d="M12.5 26.2V30M16 26.5V30M20 26.2V30M23 25.5V30" stroke="#784E24" stroke-width="2" stroke-linecap="round"/><circle cx="26.8" cy="14" r=".9" fill="#3B2314"/><path d="M9.5 18.8c-1.8-1.2-2.6-2.8-2.2-4" stroke="#9A6B3A" stroke-width="1.8" stroke-linecap="round"/></svg>',
  cash: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="3" y="9" width="30" height="18" rx="3.5" fill="#16A34A"/><rect x="6" y="12" width="24" height="12" rx="2" fill="#4ADE80" stroke="#14532D" stroke-width="1.2"/><text x="18" y="21.5" text-anchor="middle" fill="#0D3D23" font-family="Plus Jakarta Sans, DM Sans, sans-serif" font-size="9.5" font-weight="800">Rs.</text></svg>',
  keys: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><circle cx="12.5" cy="18" r="6.5" fill="#EAB308" stroke="#92400E" stroke-width="1.4"/><circle cx="12.5" cy="18" r="2.4" fill="#FEF9C3"/><path d="M19 18h11.5v3.5h-2.5v2.3h-2.8v-2.3H19" fill="#EAB308" stroke="#92400E" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  vehicle: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><path d="M7 22h22l-2.2-6.5A2.5 2.5 0 0 0 24.4 14H11.6a2.5 2.5 0 0 0-2.4 1.5L7 22Z" fill="#0EA5E9"/><rect x="5" y="21" width="26" height="5.5" rx="2.5" fill="#0369A1"/><circle cx="11.5" cy="27" r="3" fill="#1E293B" stroke="#E2E8F0" stroke-width="1.2"/><circle cx="24.5" cy="27" r="3" fill="#1E293B" stroke="#E2E8F0" stroke-width="1.2"/></svg>',
  bag: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><path d="M13 11V9a5 5 0 0 1 10 0v2" stroke="#7C2D12" stroke-width="2.2" stroke-linecap="round"/><rect x="7" y="11" width="22" height="19" rx="4" fill="#C2410C"/><rect x="14.5" y="18" width="7" height="4.5" rx="1.2" fill="#FDE68A"/></svg>',
  watch: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="14" y="4" width="8" height="28" rx="2.5" fill="#475569"/><circle cx="18" cy="18" r="8" fill="#F8FAFC" stroke="#1E293B" stroke-width="2"/><path d="M18 13.5V18l3 2" stroke="#15803D" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  jewellery: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><path d="M11 10h14l4 6-11 12L7 16l4-6Z" fill="#FBBF24" stroke="#92400E" stroke-width="1.4" stroke-linejoin="round"/><path d="M7 16h22M11 10l3.5 6 3.5-6 3.5 6 3.5-6" stroke="#FEF3C7" stroke-width="1.1"/></svg>',
  laptop: '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="7" y="9" width="22" height="15" rx="2.2" fill="#1E293B"/><rect x="9.5" y="11.5" width="17" height="10" rx="1" fill="#34D399"/><path d="M4 26h28l-2 3H6l-2-3Z" fill="#64748B"/></svg>'
};

function categoryIconKey(categoryName) {
  const c = String(categoryName || "").toLowerCase();
  if (c.includes("id card") || c.includes("cnic")) return "cnic";
  if (c.includes("mobile") || c.includes("phone")) return "mobile";
  if (c.includes("wallet")) return "wallet";
  if (c.includes("doc")) return "docs";
  if (c.includes("animal") || c.includes("livestock") || c.includes("pet")) return "livestock";
  if (c.includes("key")) return "keys";
  if (c.includes("vehicle") || c.includes("bike") || c.includes("car")) return "vehicle";
  if (c.includes("bag")) return "bag";
  if (c.includes("watch")) return "watch";
  if (c.includes("jewel")) return "jewellery";
  if (c.includes("laptop") || c.includes("elect")) return "laptop";
  return "cash";
}

function renderCategoryTiles() {
  const strip = $("#lfCategoryStrip");
  if (!strip) return;
  const activeCat = $("#lfCategory")?.value || "";
  strip.replaceChildren();
  LF_CATEGORY_TILES.forEach(tile => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lf-cat-tile" + (activeCat === tile.id ? " is-active" : "");
    btn.setAttribute("role", "listitem");
    btn.setAttribute("aria-pressed", String(activeCat === tile.id));
    btn.dataset.category = tile.id;

    const ico = document.createElement("span");
    ico.className = "lf-cat-ico";
    ico.innerHTML = CATEGORY_SVGS[tile.iconKey] || CATEGORY_SVGS.cash;

    const lbl = document.createElement("span");
    lbl.className = "lf-cat-lbl";
    lbl.textContent = tile.label;

    btn.append(ico, lbl);
    btn.addEventListener("click", () => {
      const sel = $("#lfCategory");
      if (!sel) return;
      sel.value = sel.value === tile.id ? "" : tile.id;
      renderCategoryTiles();
      renderPosts();
    });
    strip.append(btn);
  });
}

function buildDesktopNav(user, state) {
  const nav = $("#navLinks");
  if (!nav) return;
  const buildNavLink = (href, label, current = false) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = label;
    if (current) a.setAttribute("aria-current", "page");
    return a;
  };
  nav.replaceChildren(
    buildNavLink("lost-found.html", "Lost & Found", true),
    buildNavLink("heroes.html", "Hero Wall"),
    buildNavLink("community.html", "Community"),
    buildNavLink("about.html", "About"),
    buildNavLink("contact.html", "Contact"),
    buildNavLink("index.html?welcome=1", "Portal Badlo")
  );
  if (!user) {
    const nextUrl = encodeURIComponent("lost-found.html" + location.search);
    const loginLink = buildNavLink("login.html?next=" + nextUrl, "Log In");
    loginLink.className = "btn btn-ghost btn-sm";
    const signupLink = buildNavLink("signup.html?next=" + encodeURIComponent("workspace.html"), "Sign Up Free →");
    signupLink.className = "btn btn-primary btn-sm";
    nav.append(loginLink, signupLink);
    return;
  }
  if (state === "approved") {
    nav.append(
      buildNavLink("workspace.html", "User Workspace"),
      buildNavLink("chat.html", "Chat")
    );
  } else if (state === "error") {
    nav.append(buildNavLink("workspace.html", "User Workspace"));
  } else {
    const statusHref = state === "unverified" ? "verify-email.html" : "pending.html";
    const statusLabel = state === "unverified" ? "Verify Email" : "Pending Status";
    nav.append(buildNavLink(statusHref, statusLabel));
  }
  const outBtn = document.createElement("button");
  outBtn.type = "button";
  outBtn.className = "btn btn-outline btn-sm";
  outBtn.textContent = "Logout";
  outBtn.addEventListener("click", async () => { await logout(); location.href = "index.html?welcome=1"; });
  nav.append(outBtn);
}

function updateMemberChrome(user, state) {
  const titleEl = $("#lfMemberTitle");
  const subEl = $("#lfMemberSub");
  const actsEl = $("#lfMemberActions");
  const bell = $("#lfHeaderBellBtn");

  if (bell) {
    bell.href = state === "approved"
      ? "workspace.html#notifications"
      : state === "unverified"
        ? "verify-email.html"
        : user
          ? "pending.html"
          : "login.html?next=" + encodeURIComponent("workspace.html");
  }
  if (!titleEl || !subEl || !actsEl) return;

  const mkLink = (href, label, cls) => {
    const a = document.createElement("a");
    a.href = href;
    a.className = `lf-m-btn ${cls}`;
    a.textContent = label;
    return a;
  };

  if (state === "approved") {
    const firstName = String(profile?.fullName || user?.displayName || "").trim().split(/\s+/)[0];
    titleEl.textContent = firstName ? `Khush Aamdeed, ${firstName}` : "Aap ka Account Approved Hai";
    subEl.textContent = "User Workspace mein aap ki posts, claims, notifications aur live chat tayyar hain.";
    actsEl.replaceChildren(
      mkLink("chat.html", "Live Chat", "is-outline"),
      mkLink("workspace.html", "User Workspace →", "is-solid")
    );
  } else if (state === "error") {
    titleEl.textContent = "Account Verify Nahi Ho Saka";
    subEl.textContent = "Network ya server error ki wajah se status check nahi hua. Dobara koshish karein ya seedha User Workspace kholein.";
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "lf-m-btn is-outline";
    retryBtn.textContent = "Retry";
    retryBtn.addEventListener("click", () => location.reload());
    actsEl.replaceChildren(
      retryBtn,
      mkLink("workspace.html", "Open Workspace →", "is-solid")
    );
  } else if (state === "pending" || state === "blocked" || state === "rejected" || state === "incomplete") {
    titleEl.textContent = state === "blocked"
      ? "Account Blocked Hai"
      : state === "rejected"
        ? "Account Approve Nahi Hua"
        : "Approval Pending Hai — Intezar Karein";
    subEl.textContent = "User Workspace, chat aur posting sirf Admin approval ke baad khultay hain.";
    actsEl.replaceChildren(
      mkLink("pending.html", "Status Dekho →", "is-solid")
    );
  } else if (state === "unverified") {
    titleEl.textContent = "Email Verify Karein";
    subEl.textContent = "User Workspace aur chat kholne ke liye apna email address confirm karein.";
    actsEl.replaceChildren(
      mkLink("verify-email.html", "Verify Email →", "is-solid")
    );
  } else {
    titleEl.textContent = "Free Account Banao — Chat & Post Unlock";
    subEl.textContent = "Account approve hone par User Workspace, live chat aur safe handover khul jata hai.";
    actsEl.replaceChildren(
      mkLink("login.html?next=" + encodeURIComponent("workspace.html"), "Log In", "is-outline"),
      mkLink("signup.html?next=" + encodeURIComponent("workspace.html"), "Sign Up Free", "is-solid")
    );
  }
}

function handleCreateAction(targetType) {
  const state = getMemberWorkspaceState(currentUser, profile, { loadError: profileLoadError });
  if (state === "approved") {
    const card = $("#submitPostCard");
    if (card) {
      card.hidden = false;
      if ($("#postType")) $("#postType").value = targetType;
      card.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => $("#postTitle")?.focus(), 250);
    }
    return;
  }
  if (state === "error") {
    notice("Account verify nahi ho saka. Please refresh karke dobara koshish karein.", "error");
    return;
  }
  if (state === "unverified") {
    location.href = "verify-email.html";
    return;
  }
  if (state === "pending" || state === "blocked" || state === "rejected" || state === "incomplete") {
    location.href = "pending.html";
    return;
  }
  const nextUrl = `lost-found.html?create=1&type=${encodeURIComponent(targetType)}`;
  location.href = "login.html?next=" + encodeURIComponent(nextUrl);
}

$("#lfActionLostBtn")?.addEventListener("click", () => handleCreateAction("LOST"));
$("#lfActionFoundBtn")?.addEventListener("click", () => handleCreateAction("FOUND"));

$("#lfFilterToggleBtn")?.addEventListener("click", () => {
  const drawer = $("#lfAdvancedFilters");
  const btn = $("#lfFilterToggleBtn");
  if (!drawer || !btn) return;
  const open = drawer.hidden;
  drawer.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  btn.classList.toggle("is-open", open);
});

$("#lfHeroSearchInput")?.addEventListener("input", () => {
  const v = $("#lfHeroSearchInput").value;
  if ($("#lfSearch") && $("#lfSearch").value !== v) $("#lfSearch").value = v;
  renderPosts();
});
$("#lfSearch")?.addEventListener("input", () => {
  const v = $("#lfSearch").value;
  if ($("#lfHeroSearchInput") && $("#lfHeroSearchInput").value !== v) $("#lfHeroSearchInput").value = v;
});

$("#lfCatSeeAllBtn")?.addEventListener("click", () => {
  if ($("#lfCategory")) $("#lfCategory").value = "";
  renderCategoryTiles();
  renderPosts();
  $("#lfFeedSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

$("#lfPostSeeAllBtn")?.addEventListener("click", () => {
  ["lfType", "lfCategory", "lfCity", "lfDate", "lfSearch", "lfHeroSearchInput"].forEach(id => {
    const el = $("#" + id);
    if (el) el.value = "";
  });
  nearbyPosition = null;
  photoResults = null;
  if ($("#clearNearby")) $("#clearNearby").hidden = true;
  if ($("#clearPhotoSearch")) $("#clearPhotoSearch").hidden = true;
  renderCategoryTiles();
  renderPosts();
  $("#lfFeedSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

renderCategoryTiles();

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (!user) {
    profile = null;
    profileLoadError = false;
    buildDesktopNav(null, "guest");
    updateMemberChrome(null, "guest");
    $("#submitPostCard").hidden = true;
    const params = new URLSearchParams(location.search);
    if (params.get("create") === "1") {
      const nextCreate = "lost-found.html" + location.search;
      location.href = "login.html?next=" + encodeURIComponent(nextCreate);
      return;
    }
    if ($("#createCallout")) $("#createCallout").hidden = true;
    await loadPosts();
    return;
  }
  profileLoadError = false;
  if (!user.emailVerified && typeof user.reload === "function") {
    try {
      await withTimeout(user.reload(), 6000, "");
      if (user.emailVerified && typeof user.getIdToken === "function") {
        await withTimeout(user.getIdToken(true), 6000, "").catch(() => {});
      }
    } catch { /* keep current verification state */ }
  }
  try {
    profile = await getProfile(user.uid);
  } catch {
    profile = null;
    profileLoadError = true;
    notice("Could not verify your account. Refresh and try again.", "error");
  }
  initLocationVpnGuard({ requireLocation: false, allowDismiss: true }).catch(() => {});
  const state = getMemberWorkspaceState(user, profile, { loadError: profileLoadError });
  const allowed = canAccess(user, profile) && state === "approved";
  buildDesktopNav(user, state);
  updateMemberChrome(user, state);
  $("#submitPostCard").hidden = !allowed;
  if ($("#createCallout")) $("#createCallout").hidden = true;
  const params = new URLSearchParams(location.search);
  const applyAutoLocation = res => {
    const statusEl = $("#oneClickPostLocStatus");
    if (res?.coords) {
      postCoordinates = coarseCoordinates(res.coords);
      if ($("#postLocationConsent")) $("#postLocationConsent").checked = true;
      if ($("#tagPostLocation")) $("#tagPostLocation").disabled = false;
      if ($("#postLocationStatus")) $("#postLocationStatus").textContent = "Live GPS active — coarse area added (about 11 km precision).";
    }
    if (res?.location) {
      if ($("#postProvince") && res.location.province) $("#postProvince").value = res.location.province;
      if ($("#postDistrict") && res.location.district) $("#postDistrict").value = res.location.district;
      if ($("#postCity") && res.location.city) $("#postCity").value = res.location.city;
      if ($("#postApprox") && !$("#postApprox").value && res.location.area) $("#postApprox").value = res.location.area;
      populateLfLocationLists($("#postProvince")?.value || "");
      if (statusEl) statusEl.textContent = `Auto-filled: ${formatDetectedLocation(res.location)}`;
    } else if (res?.geoError === "denied") {
      if (statusEl) statusEl.textContent = "Browser mein Location block hai — Allow karte hi auto-fill ho jayegi (refresh nahi karna parega).";
    } else if (res?.geoError) {
      if (statusEl) statusEl.textContent = "Tap 'Turn ON Location & Auto-Fill' to enable GPS or type your city & district manually.";
    }
  };
  const populateLfLocationLists = (province = "") => {
    const provList = $("#lfProvinceList");
    if (provList && !provList.children.length) {
      provList.replaceChildren(...PROVINCES.map(p => new Option(p, p)));
    }
    const cleanProv = PROVINCES.find(p => p.toLowerCase() === String(province || "").trim().toLowerCase()) || "";
    const distList = $("#lfDistrictList");
    if (distList) distList.replaceChildren(...getAllPakistanDistricts(cleanProv).map(d => new Option(d, d)));
    const cityList = $("#lfCityList");
    if (cityList) cityList.replaceChildren(...getAllPakistanCities(cleanProv).map(c => new Option(c, c)));
  };
  $("#postProvince")?.addEventListener("input", () => populateLfLocationLists($("#postProvince").value));
  if (allowed) {
    if ($("#postDate") && !$("#postDate").value) {
      $("#postDate").value = new Date().toISOString().slice(0, 10);
    }
    if ($("#postProvince") && !$("#postProvince").value && profile?.province) {
      $("#postProvince").value = profile.province;
    }
    if ($("#postDistrict") && !$("#postDistrict").value && profile?.district) {
      $("#postDistrict").value = profile.district;
    }
    if ($("#postCity") && !$("#postCity").value && profile?.cityName) {
      $("#postCity").value = profile.cityName;
    }
    populateLfLocationLists($("#postProvince")?.value || "");
    const requestedCategory = params.get("category");
    if (requestedCategory && $("#postCategory")?.querySelector(`option[value="${CSS.escape(requestedCategory)}"]`)) {
      $("#postCategory").value = requestedCategory;
    }
    if (params.get("search") && $("#postTitle") && !$("#postTitle").value) {
      $("#postTitle").value = params.get("search").slice(0, 100);
    }
    startLocationPermissionWatcher(() => {
      if (!$("#submitPostCard").hidden) {
        triggerOneClickLocation({
          requireLocation: false,
          showPromptOnError: false,
          allowDismiss: true,
          onUpdate: applyAutoLocation
        }).catch(() => {});
      }
    });
  }
  if (params.get("create") === "1") {
    if (allowed) {
      const reqType = params.get("type");
      $("#postType").value = reqType === "FOUND" ? "FOUND" : reqType === "STOLEN" ? "STOLEN" : "LOST";
      $("#submitPostCard").scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => $("#postTitle")?.focus(), 250);
      // Automatically ask browser for location right when user enters Create Post flow
      triggerOneClickLocation({
        requireLocation: false,
        showPromptOnError: false,
        allowDismiss: true,
        onUpdate: applyAutoLocation
      }).catch(() => {});
    } else {
      $("#createCallout").hidden = false;
      $("#createCallout").scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
  await loadPosts();
});

async function loadPosts() {
  try {
    const result = await api("/public/posts");
    posts = Array.isArray(result.posts) ? result.posts : [];
    const citySelect = $("#lfCity");
    const selectedCity = citySelect.value || new URLSearchParams(location.search).get("city") || "";
    citySelect.replaceChildren(new Option("All cities", ""));
    [...new Set(posts.map(post => post.cityName).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
      .forEach(city => citySelect.add(new Option(city, city)));
    citySelect.value = selectedCity;
    renderPosts();
  } catch {
    notice("Could not load posts right now. Please refresh.", "error");
  }
}

function renderPosts() {
  const type = $("#lfType").value, category = $("#lfCategory").value, city = $("#lfCity").value;
  const term = $("#lfSearch").value.trim().toLowerCase(), date = $("#lfDate").value;
  let list = posts.filter(p =>
    (!type || p.postType === type) &&
    (!category || p.category === category) &&
    (!city || p.cityName === city) &&
    (!term || [p.title, p.description, p.brand, p.color, p.cityName].some(v => String(v || "").toLowerCase().includes(term))) &&
    (!date || p.eventDate === date));
  if (nearbyPosition) {
    const radius = Number($("#nearbyRadius").value);
    list = list.map(post => ({ post, distance: distanceKm(nearbyPosition, post.approxCoordinates) }))
      .filter(item => item.distance !== null && item.distance <= radius)
      .sort((a, b) => a.distance - b.distance);
  }
  if (photoResults) {
    const scores = new Map(photoResults.map(item => [item.post.id, item.score]));
    list = (nearbyPosition ? list.map(item => item.post) : list)
      .filter(post => scores.has(post.id))
      .sort((a, b) => scores.get(b.id) - scores.get(a.id));
  }
  if (!nearbyPosition && !photoResults) {
    const sortMode = $("#lfSort")?.value || "newest";
    const postTs = p => Date.parse(p.publishedAt || p.createdAt || 0) || (p.publishedAt?.toMillis?.() || p.createdAt?.toMillis?.() || 0);
    const myCity = (profile?.cityName || "").toLowerCase();
    list.sort((a, b) => {
      if (sortMode === "city" && myCity) {
        const aHit = (a.cityName || "").toLowerCase() === myCity ? 1 : 0;
        const bHit = (b.cityName || "").toLowerCase() === myCity ? 1 : 0;
        if (aHit !== bHit) return bHit - aHit;
      }
      return sortMode === "oldest" ? postTs(a) - postTs(b) : postTs(b) - postTs(a);
    });
  }
  const box = $("#postList");
  const feedSub = $("#lfFeedSub");
  box.replaceChildren();
  if (!list.length) {
    if (feedSub) feedSub.textContent = "Is filter mein abhi koi approved post nahi mili";
    const emptyWrap = document.createElement("div");
    emptyWrap.className = "lf-empty-state";
    const emptyTitle = document.createElement("strong");
    emptyTitle.textContent = "Koi approved post nahi mili";
    const emptyMsg = document.createElement("p");
    emptyMsg.textContent = "Filter badal kar dekhein ya nayi lost/found post lagayein.";
    emptyWrap.append(emptyTitle, emptyMsg);
    box.append(emptyWrap);
    return;
  }
  if (feedSub) feedSub.textContent = `${list.length} taza approved post${list.length === 1 ? "" : "s"} — amanat ki talash`;

  list.forEach((item, idx) => {
    const p = nearbyPosition && !photoResults ? item.post : item;
    const distance = nearbyPosition ? distanceKm(nearbyPosition, p.approxCoordinates) : null;
    const typeMeta = getPostTypeMeta(p.postType);
    const memberCanAct = canAccess(currentUser, profile);
    const photoUrl = getFirstPhotoUrl(p, API_BASE);

    const card = document.createElement("article");
    card.className = "lf-post-card" + (idx === 0 ? " is-featured" : "");

    const media = document.createElement("a");
    media.className = "lf-post-media";
    media.href = `post.html?id=${encodeURIComponent(p.id)}`;
    media.setAttribute("aria-label", p.title || "Post details dekho");

    const buildPlaceholder = () => {
      const ph = document.createElement("div");
      ph.className = "lf-post-ph";
      ph.innerHTML = CATEGORY_SVGS[categoryIconKey(p.category)] || CATEGORY_SVGS.cash;
      return ph;
    };

    if (photoUrl) {
      const img = document.createElement("img");
      img.src = photoUrl;
      img.alt = p.title || "Lost or found item";
      img.loading = idx < 3 ? "eager" : "lazy";
      img.addEventListener("error", () => {
        img.replaceWith(buildPlaceholder());
      }, { once: true });
      media.append(img);
    } else {
      media.append(buildPlaceholder());
    }

    const badge = document.createElement("span");
    badge.className = `lf-type-badge ${typeMeta.badgeClass}`;
    badge.textContent = typeMeta.label;
    media.append(badge);

    const body = document.createElement("div");
    body.className = "lf-post-body";

    const heading = document.createElement("h3");
    const headingLink = document.createElement("a");
    headingLink.href = `post.html?id=${encodeURIComponent(p.id)}`;
    headingLink.textContent = p.title || "Untitled item";
    heading.append(headingLink);

    const metaRow = document.createElement("div");
    metaRow.className = "lf-post-meta";
    const cityLabel = [p.cityName, p.district && String(p.district).toLowerCase() !== String(p.cityName || "").toLowerCase() ? p.district : ""].filter(Boolean).join(", ") || "Pakistan";
    const timeLabel = formatRelativeTimeUr(p.publishedAt || p.createdAt);
    const locSpan = document.createElement("span");
    locSpan.className = "lf-meta-loc";
    locSpan.textContent = distance !== null ? `${cityLabel} (~${Math.round(distance)} km)` : cityLabel;
    const dotSpan = document.createElement("span");
    dotSpan.textContent = "·";
    const timeSpan = document.createElement("span");
    timeSpan.textContent = timeLabel;
    metaRow.append(locSpan, dotSpan, timeSpan);

    const desc = document.createElement("p");
    desc.className = "lf-post-desc";
    desc.textContent = p.description || "";

    const matchedScore = photoResults?.find(result => result.post.id === p.id)?.score;
    const chipRow = document.createElement("div");
    chipRow.className = "lf-post-chips";
    const catChip = document.createElement("span");
    catChip.className = "lf-cat-chip";
    catChip.textContent = p.category || "Item";
    chipRow.append(catChip);
    if (matchedScore !== undefined) {
      const scoreChip = document.createElement("span");
      scoreChip.className = "lf-cat-chip is-match";
      scoreChip.textContent = `${Math.round(matchedScore * 100)}% Match`;
      chipRow.append(scoreChip);
    }

    const acts = document.createElement("div");
    acts.className = "lf-post-acts";

    const utilBtns = document.createElement("div");
    utilBtns.className = "lf-post-utils";

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "lf-icon-btn";
    shareBtn.setAttribute("aria-label", `Share ${p.title || "post"}`);
    shareBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/></svg>';
    shareBtn.addEventListener("click", () => openLfShareDialog({ ...p, status: p.status || "APPROVED" }));
    utilBtns.append(shareBtn);

    if (memberCanAct) {
      const reportBtn = document.createElement("button");
      reportBtn.type = "button";
      reportBtn.className = "lf-icon-btn is-report";
      reportBtn.setAttribute("aria-label", `Report ${p.title || "post"}`);
      reportBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>';
      reportBtn.addEventListener("click", async () => {
        const reason = await askReportReason();
        if (!reason) return;
        try { await api("/posts/" + encodeURIComponent(p.id) + "/report", "POST", { reason }); notice("Report submitted.", "success"); }
        catch (e) { notice(e.message, "error"); }
      });
      utilBtns.append(reportBtn);
    }

    const chatBtn = document.createElement("button");
    chatBtn.type = "button";
    chatBtn.className = "lf-rabta-btn";
    chatBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span>Rabta Karo</span>';
    chatBtn.addEventListener("click", async () => {
      if (!currentUser) {
        location.href = "login.html?next=" + encodeURIComponent(`post.html?id=${p.id}`);
        return;
      }
      if (!memberCanAct) {
        const st = getMemberWorkspaceState(currentUser, profile);
        if (st === "unverified") location.href = "verify-email.html";
        else location.href = "pending.html";
        return;
      }
      try {
        const out = await api("/chats", "POST", { postId: p.id });
        location.href = "chat.html?chat=" + encodeURIComponent(out.chatId);
      } catch (e) { notice(e.message, "error"); }
    });

    acts.append(utilBtns, chatBtn);
    body.append(heading, metaRow, desc, chipRow, acts);
    card.append(media, body);
    box.append(card);
  });
}

function openLfShareDialog(post) {
  const dlg = $("#lfShareDialog");
  if (!dlg) return;
  const data = buildPostShareData(post);
  if ($("#lfSharePreview")) $("#lfSharePreview").textContent = data.message;
  if ($("#lfShareBar")) {
    $("#lfShareBar").replaceChildren(createShareBar(post, {
      onCopy: ok => { if (ok) notice("Message & Wapas Mila link copied!", "success"); }
    }));
  }
  if ($("#lfShareClose")) $("#lfShareClose").onclick = () => dlg.close();
  dlg.showModal();
}

function showInlinePostShare(post) {
  const box = $("#lfPostShareBox");
  if (!box) return;
  const data = buildPostShareData(post);
  if ($("#lfPostSharePreview")) $("#lfPostSharePreview").textContent = data.message;
  if ($("#lfPostShareHint")) {
    $("#lfPostShareHint").textContent = data.isLive
      ? "Your post is live! Share it in WhatsApp & Facebook groups with one tap."
      : "While Admin reviews your post, share this ready-made message with https://wapasmila.store in your groups.";
  }
  if ($("#lfPostShareBar")) {
    $("#lfPostShareBar").replaceChildren(createShareBar(post, {
      onCopy: ok => { if (ok) notice("Message & Wapas Mila link copied! Paste it in any group.", "success"); }
    }));
  }
  box.hidden = false;
}

function askReportReason() {
  return new Promise(resolve => {
    const dlg = $("#lfReportDialog");
    if (!dlg) { resolve(null); return; }
    const input = $("#lfReportReason");
    const msgBox = $("#lfReportMsg");
    const form = $("#lfReportForm");
    const cancelBtn = $("#lfReportCancel");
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

function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("This browser does not support location search."));
    navigator.geolocation.getCurrentPosition(
      position => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      error => reject(new Error(error.code === error.PERMISSION_DENIED
        ? "Location permission was denied. Allow it in your browser to use nearby search."
        : "Could not read your location. Try again or check your device settings.")),
      { enableHighAccuracy: false, maximumAge: 300000, timeout: 10000 }
    );
  });
}

$("#nearbySearch").addEventListener("click", async () => {
  const button = $("#nearbySearch");
  button.disabled = true;
  try {
    nearbyPosition = await getCurrentPosition();
    $("#clearNearby").hidden = false;
    photoResults = null;
    featureNotice("Nearby results use coarse post locations only. Your current GPS position stays in this browser.", "success");
    renderPosts();
  } catch (error) {
    featureNotice(error.message, "error");
  } finally {
    button.disabled = false;
  }
});
$("#clearNearby").addEventListener("click", () => {
  nearbyPosition = null;
  $("#clearNearby").hidden = true;
  renderPosts();
});
$("#nearbyRadius").addEventListener("change", renderPosts);

function imageHistogram(source, crossOrigin = false) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (crossOrigin) image.crossOrigin = "anonymous";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 40;
        canvas.height = 40;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("Image processing is unavailable.");
        context.drawImage(image, 0, 0, 40, 40);
        const pixels = context.getImageData(0, 0, 40, 40).data;
        const histogram = Array(64).fill(0);
        let visible = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index + 3] < 128) continue;
          const bin = (pixels[index] >> 6) * 16 + (pixels[index + 1] >> 6) * 4 + (pixels[index + 2] >> 6);
          histogram[bin]++;
          visible++;
        }
        resolve(visible ? histogram.map(value => value / visible) : histogram);
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(new Error("Could not read one of the selected images."));
    image.src = source;
  });
}

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_PHOTO_DIMENSION = 1600;

async function optimizePhotoForUpload(file) {
  if (typeof createImageBitmap !== "function") return { file, optimized: false };

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { file, optimized: false };
  }

  try {
    const largestDimension = Math.max(bitmap.width, bitmap.height);
    if (largestDimension <= MAX_PHOTO_DIMENSION && file.size <= 300 * 1024) {
      return { file, optimized: false };
    }

    const scale = Math.min(1, MAX_PHOTO_DIMENSION / largestDimension);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return { file, optimized: false };
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.84));
    if (!blob || blob.type !== "image/webp" || blob.size >= file.size) {
      return { file, optimized: false };
    }

    const name = file.name.replace(/\.[^.]+$/, "") + ".webp";
    return {
      file: new File([blob], name, { type: "image/webp", lastModified: file.lastModified }),
      optimized: true
    };
  } finally {
    bitmap.close?.();
  }
}

$("#photoSearch").addEventListener("click", async () => {
  const file = $("#photoSearchFile").files[0];
  if (!file) return featureNotice("Choose a JPG, PNG or WebP image first.", "warn");
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
    return featureNotice("Choose a JPG, PNG or WebP image up to 5 MB.", "error");
  }
  const button = $("#photoSearch");
  button.disabled = true;
  photoResults = null;
  try {
    const localUrl = URL.createObjectURL(file);
    let queryHistogram;
    try { queryHistogram = await imageHistogram(localUrl); }
    finally { URL.revokeObjectURL(localUrl); }
    const category = $("#lfCategory").value;
    const city = $("#lfCity").value;
    const candidates = posts.filter(post => post.photoCount > 0
      && (!category || post.category === category)
      && (!city || post.cityName === city)).slice(0, 30);
    const matched = [];
    let failedComparisons = 0;
    for (let start = 0; start < candidates.length; start += 5) {
      const batch = candidates.slice(start, start + 5);
      const results = await Promise.allSettled(batch.map(async post => {
        const detail = await api("/public/posts/" + encodeURIComponent(post.id));
        const descriptors = await Promise.all((detail.post.photos || []).slice(0, 3).map(src =>
          imageHistogram(API_BASE + src, new URL(API_BASE + src, location.href).origin !== location.origin)));
        const score = Math.max(0, ...descriptors.map(histogram => histogramSimilarity(queryHistogram, histogram)));
        return { post, score };
      }));
      results.forEach(result => {
        if (result.status === "fulfilled") matched.push(result.value);
        else failedComparisons++;
      });
    }
    photoResults = matched.sort((a, b) => b.score - a.score).slice(0, 15);
    $("#clearPhotoSearch").hidden = false;
    const message = matched.length
      ? "Photo search compares coarse colour histograms in your browser; it is experimental, not object recognition."
      : failedComparisons
        ? "Could not read listing photos for comparison. Check image access and try again."
        : "No public listing photos were available to compare.";
    featureNotice(message, failedComparisons && !matched.length ? "error" : matched.length ? "info" : "warn");
    renderPosts();
  } catch (error) {
    featureNotice(error.message || "Could not compare photos. Check that the server permits image access.", "error");
  } finally {
    button.disabled = false;
  }
});
$("#clearPhotoSearch").addEventListener("click", () => {
  photoResults = null;
  $("#clearPhotoSearch").hidden = true;
  $("#photoSearchFile").value = "";
  renderPosts();
});

$("#postLocationConsent").addEventListener("change", event => {
  $("#tagPostLocation").disabled = !event.currentTarget.checked;
  if (!event.currentTarget.checked) {
    postCoordinates = null;
    $("#postLocationStatus").textContent = "Optional. GPS is not used unless you opt in.";
  }
});
$("#tagPostLocation").addEventListener("click", async () => {
  if (!$("#postLocationConsent").checked) return;
  const button = $("#tagPostLocation");
  button.disabled = true;
  try {
    const position = await getCurrentPosition();
    postCoordinates = coarseCoordinates(position);
    $("#postLocationStatus").textContent = "Coarse event area added (about 11 km precision).";
  } catch (error) {
    $("#postLocationStatus").textContent = error.message;
  } finally {
    button.disabled = !$("#postLocationConsent").checked;
  }
});
$("#oneClickPostLocBtn")?.addEventListener("click", () => {
  const btn = $("#oneClickPostLocBtn");
  const statusEl = $("#oneClickPostLocStatus");
  const labelSpan = btn.querySelector("span");
  btn.disabled = true;
  if (labelSpan) labelSpan.textContent = "Turning ON GPS...";
  if (statusEl) statusEl.textContent = "Allow Location popup in your browser to auto-fill your area.";
  triggerOneClickLocation({
    requireLocation: false,
    allowDismiss: true,
    showPromptOnError: true,
    onUpdate: res => {
      if (res?.coords) {
        postCoordinates = coarseCoordinates(res.coords);
        if ($("#postLocationConsent")) $("#postLocationConsent").checked = true;
        if ($("#tagPostLocation")) $("#tagPostLocation").disabled = false;
        if ($("#postLocationStatus")) $("#postLocationStatus").textContent = "Coarse event area added (about 11 km precision).";
      }
      if (res?.location) {
        if ($("#postProvince") && res.location.province) $("#postProvince").value = res.location.province;
        if ($("#postDistrict") && res.location.district) $("#postDistrict").value = res.location.district;
        if ($("#postCity") && res.location.city) $("#postCity").value = res.location.city;
        if ($("#postApprox") && !$("#postApprox").value && res.location.area) $("#postApprox").value = res.location.area;
        if (statusEl) statusEl.textContent = `Detected: ${formatDetectedLocation(res.location)}`;
      } else if (res?.geoError === "denied") {
        if (statusEl) statusEl.textContent = "Location blocked — allow Location in browser settings and tap again.";
      } else if (res?.geoError) {
        if (statusEl) statusEl.textContent = "Turn ON device GPS and tap again.";
      }
    }
  }).finally(() => {
    btn.disabled = false;
    if (labelSpan) labelSpan.textContent = "Turn ON Location & Auto-Fill (1-Click)";
  });
});
const initialFilters = new URLSearchParams(location.search);
if (["LOST", "FOUND", "STOLEN"].includes(initialFilters.get("type"))) $("#lfType").value = initialFilters.get("type");
if (initialFilters.has("category") && $("#lfCategory")?.querySelector(`option[value="${CSS.escape(initialFilters.get("category"))}"]`)) {
  $("#lfCategory").value = initialFilters.get("category");
}
if (initialFilters.has("search")) {
  const s = initialFilters.get("search").slice(0, 80);
  if ($("#lfSearch")) $("#lfSearch").value = s;
  if ($("#lfHeroSearchInput")) $("#lfHeroSearchInput").value = s;
}
renderCategoryTiles();
["lfType","lfCategory","lfCity","lfSort","lfSearch","lfDate"].forEach(id => $("#" + id)?.addEventListener(id === "lfSearch" ? "input" : "change", () => {
  if (id === "lfCategory") renderCategoryTiles();
  renderPosts();
}));

$("#postPhotos")?.addEventListener("change", () => {
  const maxUploads = Math.max(0, 5 - generatedPhotoFiles.length);
  uploadedPhotoFiles = [...($("#postPhotos")?.files || [])].slice(0, maxUploads);
  renderPostPhotoPreview();
});

$("#fillVisualScriptBtn")?.addEventListener("click", () => {
  const parts = [
    $("#postColor")?.value?.trim(),
    $("#postBrand")?.value?.trim(),
    $("#postTitle")?.value?.trim() || $("#postCategory")?.value,
    $("#postDescription")?.value?.trim(),
    $("#postApprox")?.value?.trim()
  ].filter(Boolean);
  const input = $("#visualScriptInput");
  if (!input) return;
  if (!parts.length) {
    $("#visualGenStatus").textContent = "Fill in Title, Color, or Description above first, or type a script here.";
    return;
  }
  input.value = parts.join(" — ").slice(0, 300);
  $("#visualGenStatus").textContent = "Loaded details from form. Click 'Generate Item Visual' to render.";
  input.focus();
});

$("#generateVisualBtn")?.addEventListener("click", async () => {
  const statusEl = $("#visualGenStatus");
  const btn = $("#generateVisualBtn");
  if (combinedPostFiles().length >= 5) {
    if (statusEl) statusEl.textContent = "Maximum 5 photos reached. Remove one before generating another visual.";
    return;
  }
  const script = $("#visualScriptInput")?.value?.trim() || "";
  const title = $("#postTitle")?.value?.trim() || "";
  const description = $("#postDescription")?.value?.trim() || "";
  if (!script && !title && !description) {
    if (statusEl) statusEl.textContent = "Write a short item description or fill the Title first.";
    $("#visualScriptInput")?.focus();
    return;
  }
  btn.disabled = true;
  const origText = btn.textContent;
  btn.textContent = "Generating...";
  try {
    const { file, parsed } = await generateItemVisualFile({
      script,
      title,
      description,
      postType: $("#postType")?.value,
      category: $("#postCategory")?.value,
      brand: $("#postBrand")?.value,
      color: $("#postColor")?.value,
      cityName: $("#postCity")?.value,
      approximateLocation: $("#postApprox")?.value
    });
    generatedPhotoFiles.push(file);
    renderPostPhotoPreview();
    if (statusEl) {
      statusEl.textContent = `Visual generated (${parsed.category} · ${parsed.colorLabel}) and added to upload queue.`;
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = err?.message || "Could not generate visual in this browser.";
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

$("#postPhotosClear")?.addEventListener("click", () => {
  if ($("#postPhotos")) $("#postPhotos").value = "";
  clearPostPhotoPreview();
});

$("#submitPostForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!currentUser) {
    location.href = "login.html?next=" + encodeURIComponent("lost-found.html?create=1");
    return;
  }
  if (!canAccess(currentUser, profile)) return notice("Only approved verified users can submit posts.", "warn");
  const selectedFiles = combinedPostFiles();
  const button = $("#submitPostBtn");
  const originalLabel = button.dataset.label || button.textContent;
  button.dataset.label = originalLabel;
  button.disabled = true;
  try {
    let files = [];
    let optimizedCount = 0;
    if (selectedFiles.length) {
      button.textContent = `Preparing ${selectedFiles.length} photo(s)...`;
      const preparedList = await withTimeout(
        Promise.all(selectedFiles.map(optimizePhotoForUpload)),
        15000,
        "Preparing photos timed out. Choose smaller images or try fewer photos."
      );
      for (const prepared of preparedList) {
        if (prepared.file.size >= MAX_PHOTO_BYTES) {
          throw new Error("Each photo must be smaller than 5 MB. Choose a smaller image and try again.");
        }
        files.push(prepared.file);
        if (prepared.optimized) optimizedCount++;
      }
    }

    const body = {
      postType: $("#postType").value, category: $("#postCategory").value,
      title: $("#postTitle").value, description: $("#postDescription").value,
      brand: $("#postBrand").value, color: $("#postColor").value,
      cityName: $("#postCity").value, district: $("#postDistrict")?.value || "", province: $("#postProvince").value,
      approximateLocation: $("#postApprox").value, exactLocation: $("#postExact").value,
      privateClues: $("#postExact").value, eventDate: $("#postDate").value,
      photoCount: files.length, approxCoordinates: postCoordinates
    };
    button.textContent = files.length ? "Creating post & uploading photos..." : "Submitting post...";
    const out = await api("/posts", "POST", body);

    let uploadedPhotos = 0;
    if (files.length) {
      button.textContent = `Uploading ${files.length} photo(s)...`;
      const uid = currentUser?.uid || auth.currentUser?.uid || profile?.uid || "";
      await Promise.all(files.map(async (file, i) => {
        let uploaded = false;
        try {
          const compressed = await compressPhotoForFirestore(file);
          await withTimeout(
            api("/posts/" + encodeURIComponent(out.id) + "/photos/" + i, "POST", {
              contentType: compressed.contentType,
              dataUrl: compressed.dataUrl
            }),
            20000,
            "Photo upload timed out."
          );
          uploaded = true;
        } catch { /* fall back to signed URL / Storage SDK below */ }
        if (!uploaded) {
          try {
            const signed = await api("/posts/" + encodeURIComponent(out.id) + "/upload-url", "POST", { contentType: file.type, index: i });
            const upload = await withTimeout(
              fetch(signed.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file }),
              15000,
              "Photo upload timed out."
            );
            if (upload.ok) uploaded = true;
          } catch { /* fall back to Firebase Storage SDK below */ }
        }
        if (!uploaded && uid) {
          try {
            const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
            const storage = await withTimeout(getFirebaseStorage(), 6000, "Storage connection timed out.");
            await withTimeout(
              uploadBytes(ref(storage, `lost-found/${uid}/${out.id}/${i}.${ext}`), file, { contentType: file.type }),
              15000,
              "Photo upload timed out."
            );
            uploaded = true;
          } catch { /* keep the saved post instead of blocking or duplicating */ }
        }
        if (uploaded) uploadedPhotos++;
      }));
    }

    e.target.reset();
    clearPostPhotoPreview();
    postCoordinates = null;
    if ($("#postDate")) $("#postDate").value = new Date().toISOString().slice(0, 10);
    if ($("#postCity") && profile?.cityName) $("#postCity").value = profile.cityName;
    if ($("#postDistrict") && profile?.district) $("#postDistrict").value = profile.district;
    if ($("#postProvince") && profile?.province) $("#postProvince").value = profile.province;
    $("#tagPostLocation").disabled = true;
    $("#postLocationStatus").textContent = "Optional. GPS is not used unless you opt in.";
    const isAutoApproved = out?.status === "APPROVED";
    const photoNote = files.length
      ? (uploadedPhotos === files.length
        ? ` with ${uploadedPhotos} photo(s)`
        : uploadedPhotos > 0
          ? ` (${uploadedPhotos}/${files.length} photos saved)`
          : " (saved without photo)")
      : "";
    const statusText = isAutoApproved
      ? `Post published live across Wapas Mila${photoNote}!`
      : `Post submitted${photoNote} and waiting for Admin approval.`;
    notice(
      optimizedCount && uploadedPhotos === files.length
        ? `${statusText} ${optimizedCount} photo(s) optimized automatically.`
        : statusText,
      "success"
    );
    showInlinePostShare({
      id: out?.id || "",
      status: out?.status || "PENDING",
      postType: body.postType,
      title: body.title,
      category: body.category,
      cityName: body.cityName,
      approximateLocation: body.approximateLocation
    });
    $("#lfPostShareBox")?.scrollIntoView({ behavior: "smooth", block: "center" });
    await loadPosts();
  } catch (e2) {
    notice(e2.message || "Could not submit your post.", "error");
    $("#lfMsg")?.scrollIntoView({ behavior: "smooth", block: "center" });
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
});
