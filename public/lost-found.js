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

const $ = s => document.querySelector(s);
let currentUser = null, profile = null, posts = [], nearbyPosition = null, photoResults = null;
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
async function api(path, method = "GET", body) {
  const headers = { "Content-Type": "application/json" };
  if (currentUser) headers.Authorization = "Bearer " + await currentUser.getIdToken();
  const r = await withTimeout(
    fetch(API_BASE + "/api" + path, {
      method, headers,
      body: body ? JSON.stringify(body) : undefined
    }),
    15000,
    "Request timed out. Check your connection and try again."
  );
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

onAuthStateChanged(auth, async user => {
  currentUser = user;
  const nav = $("#navLinks");
  const buildNavLink = (href, label, current = false) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = label;
    if (current) a.setAttribute("aria-current", "page");
    return a;
  };
  nav.replaceChildren(
    buildNavLink("index.html", "Home"),
    buildNavLink("about.html", "About"),
    buildNavLink("lost-found.html", "Lost & Found", true),
    buildNavLink("heroes.html", "Heroes"),
    buildNavLink("community.html", "Community")
  );
  if (!user) {
    location.href = "login.html?next=" + encodeURIComponent("lost-found.html" + location.search);
    return;
  }
  const outBtn = document.createElement("button");
  outBtn.type = "button";
  outBtn.className = "btn btn-outline btn-sm";
  outBtn.textContent = "Logout";
  outBtn.addEventListener("click", async () => { await logout(); location.href = "index.html"; });
  nav.append(outBtn);
  try {
    profile = await getProfile(user.uid);
  } catch {
    profile = null;
    notice("Could not verify your account. Refresh and try again.", "error");
  }
  if (profile?.status === "PENDING" || profile?.status === "BLOCKED") {
    location.replace("pending.html");
    return;
  }
  initLocationVpnGuard({ requireLocation: false, allowDismiss: true }).catch(() => {});
  const allowed = canAccess(user, profile);
  if (allowed) {
    const insertBefore = nav.querySelector(":scope > .btn") || nav.querySelector(":scope > .nav-extras");
    const wsLink = buildNavLink("workspace.html", "User Workspace");
    const chatLink = buildNavLink("chat.html", "Chat");
    if (insertBefore) {
      nav.insertBefore(wsLink, insertBefore);
      nav.insertBefore(chatLink, insertBefore);
    } else {
      nav.append(wsLink, chatLink);
    }
  }
  $("#submitPostCard").hidden = !allowed;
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
  if (!configured) return notice("Firebase is not configured yet.", "warn");
  if (!canAccess(currentUser, profile)) {
    const box = $("#postList");
    const isPending = profile?.status === "PENDING";
    if (box) {
      const gate = document.createElement("section");
      gate.className = "search-auth-gate";

      const mark = document.createElement("span");
      mark.className = "gate-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = isPending ? "⏳" : "🔒";

      const heading = document.createElement("h2");
      heading.textContent = isPending ? "Account Pending Approval" : "Approved Member Access Required";

      const copy = document.createElement("p");
      copy.textContent = isPending
        ? "Your account is currently awaiting Admin approval. Check your approval status or request an Admin review."
        : "Lost & Found browsing is available to approved, email-verified members.";

      const actions = document.createElement("div");
      actions.className = "gate-actions";
      if (isPending) {
        const a = document.createElement("a");
        a.className = "btn";
        a.href = "pending.html";
        a.textContent = "Open Approval Status";
        actions.append(a);
      } else {
        const a1 = document.createElement("a");
        a1.className = "btn";
        a1.href = "profile.html";
        a1.textContent = "Check Account Status";
        const a2 = document.createElement("a");
        a2.className = "btn btn-outline";
        a2.href = "login.html";
        a2.textContent = "Log in";
        actions.append(a1, a2);
      }
      gate.append(mark, heading, copy, actions);
      box.replaceChildren(gate);
    }
    return;
  }
  try {
    const result = await api("/public/posts");
    posts = result.posts;
    const citySelect = $("#lfCity");
    const selectedCity = citySelect.value || new URLSearchParams(location.search).get("city") || "";
    citySelect.replaceChildren(new Option("All cities", ""));
    [...new Set(posts.map(post => post.cityName).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
      .forEach(city => citySelect.add(new Option(city, city)));
    citySelect.value = selectedCity;
    renderPosts();
  } catch (e) {
    notice("Could not load posts. Check Firestore rules and indexes.", "error");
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
  box.replaceChildren();
  if (!list.length) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "empty";
    emptyMsg.textContent = "No approved posts found.";
    box.append(emptyMsg);
    return;
  }
  list.forEach(item => {
    const p = nearbyPosition && !photoResults ? item.post : item;
    const distance = nearbyPosition ? distanceKm(nearbyPosition, p.approxCoordinates) : null;
    const card = document.createElement("article"); card.className = "post-card";
    const memberCanAct = canAccess(currentUser, profile);

    const typeBadge = document.createElement("div");
    const normType = p.postType === "FOUND" ? "FOUND" : p.postType === "STOLEN" ? "STOLEN" : "LOST";
    typeBadge.className = `post-type is-${normType.toLowerCase()}`;
    typeBadge.textContent = normType === "STOLEN" ? "STOLEN / THEFT" : normType;

    const heading = document.createElement("h3");
    heading.textContent = p.title || "";

    const desc = document.createElement("p");
    desc.textContent = p.description || "";

    const matchedScore = photoResults?.find(result => result.post.id === p.id)?.score;
    const meta = document.createElement("small");
    const distPart = p.district && String(p.district).toLowerCase() !== String(p.cityName || "").toLowerCase()
      ? `Dist. ${p.district}`
      : "";
    const locLine = [p.cityName, distPart, p.province].filter(Boolean).join(", ");
    meta.textContent = [
      `${p.category} · ${locLine} · ${p.approximateLocation}`,
      distance !== null ? `~${Math.round(distance)} km away` : "",
      matchedScore !== undefined ? `${Math.round(matchedScore * 100)}% visual colour similarity` : ""
    ].filter(Boolean).join(" · ");

    const acts = document.createElement("div");
    acts.className = "acts";
    const detailsLink = document.createElement("a");
    detailsLink.className = "btn btn-sm btn-outline details";
    detailsLink.href = `post.html?id=${encodeURIComponent(p.id)}`;
    detailsLink.textContent = "Details";
    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "btn btn-sm btn-outline";
    shareBtn.textContent = "Share";
    shareBtn.addEventListener("click", () => openLfShareDialog({ ...p, status: p.status || "APPROVED" }));
    acts.append(detailsLink, shareBtn);

    if (memberCanAct) {
      const reportBtn = document.createElement("button");
      reportBtn.type = "button";
      reportBtn.className = "btn btn-sm btn-outline report";
      reportBtn.textContent = "Report";
      reportBtn.addEventListener("click", async () => {
        const reason = await askReportReason();
        if (!reason) return;
        try { await api("/posts/" + encodeURIComponent(p.id) + "/report", "POST", { reason }); notice("Report submitted.", "success"); }
        catch (e) { notice(e.message, "error"); }
      });

      const chatBtn = document.createElement("button");
      chatBtn.type = "button";
      chatBtn.className = "btn btn-sm chat";
      chatBtn.textContent = "Chat with owner";
      chatBtn.addEventListener("click", async () => {
        try {
          const out = await api("/chats", "POST", { postId: p.id });
          location.href = "chat.html?chat=" + encodeURIComponent(out.chatId);
        } catch (e) { notice(e.message, "error"); }
      });
      acts.append(reportBtn, chatBtn);
    }

    card.append(typeBadge, heading, desc, meta, acts);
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

let postCoordinates = null;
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
if (initialFilters.has("search")) $("#lfSearch").value = initialFilters.get("search").slice(0, 80);
["lfType","lfCategory","lfCity","lfSort","lfSearch","lfDate"].forEach(id => $("#" + id)?.addEventListener(id === "lfSearch" ? "input" : "change", renderPosts));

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
