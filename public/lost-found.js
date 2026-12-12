import { auth, API_BASE, configured, getFirebaseStorage } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { ref, uploadBytes } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { getProfile, canAccess, withTimeout, logout } from "./auth.js";
import { initLocationVpnGuard } from "./location-guard.js";
import "./pwa.js";
import "./i18n.js";
import { histogramSimilarity } from "./photo-similarity.js";
import { coarseCoordinates, distanceKm } from "./geo.js";

const $ = s => document.querySelector(s);
let currentUser = null, profile = null, posts = [], nearbyPosition = null, photoResults = null;
let previewObjectUrls = [];

function clearPostPhotoPreview() {
  previewObjectUrls.forEach(url => URL.revokeObjectURL(url));
  previewObjectUrls = [];
  const box = $("#postPhotoPreview");
  const clearBtn = $("#postPhotosClear");
  const hint = $("#postPhotoHint");
  if (box) {
    box.replaceChildren();
    box.hidden = true;
  }
  if (clearBtn) clearBtn.hidden = true;
  if (hint) hint.textContent = "Adding clear photos helps match items faster — optional, you can also submit without a photo.";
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

onAuthStateChanged(auth, async user => {
  currentUser = user;
  const nav = $("#navLinks");
  nav.innerHTML = '<a href="index.html">Home</a><a href="about.html">About</a><a href="lost-found.html" aria-current="page">Lost &amp; Found</a><a href="heroes.html">Heroes</a>';
  if (!user) {
    location.href = "login.html?next=" + encodeURIComponent("lost-found.html" + location.search);
    return;
  }
  nav.insertAdjacentHTML("beforeend", '<a href="workspace.html">My Account</a><a href="chat.html">Chat</a>');
  const outBtn = document.createElement("button");
  outBtn.type = "button";
  outBtn.className = "btn btn-outline btn-sm";
  outBtn.textContent = "Logout";
  outBtn.addEventListener("click", async () => { await logout(); location.href = "index.html"; });
  nav.appendChild(outBtn);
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
  initLocationVpnGuard({ requireLocation: true }).catch(() => {});
  const allowed = canAccess(user, profile);
  $("#submitPostCard").hidden = !allowed;
  const params = new URLSearchParams(location.search);
  if (allowed) {
    if ($("#postDate") && !$("#postDate").value) {
      $("#postDate").value = new Date().toISOString().slice(0, 10);
    }
    if ($("#postCity") && !$("#postCity").value && profile?.cityName) {
      $("#postCity").value = profile.cityName;
    }
    if ($("#postProvince") && !$("#postProvince").value && profile?.province) {
      $("#postProvince").value = profile.province;
    }
    const requestedCategory = params.get("category");
    if (requestedCategory && $("#postCategory")?.querySelector(`option[value="${CSS.escape(requestedCategory)}"]`)) {
      $("#postCategory").value = requestedCategory;
    }
    if (params.get("search") && $("#postTitle") && !$("#postTitle").value) {
      $("#postTitle").value = params.get("search").slice(0, 100);
    }
  }
  if (params.get("create") === "1") {
    if (allowed) {
      $("#postType").value = params.get("type") === "FOUND" ? "FOUND" : "LOST";
      $("#submitPostCard").scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => $("#postTitle")?.focus(), 250);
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
    if (box) box.innerHTML = `<section class="search-auth-gate">
      <span class="gate-mark" aria-hidden="true">${isPending ? "⏳" : "🔒"}</span>
      <h2>${isPending ? "Account Pending Approval" : "Approved Member Access Required"}</h2>
      <p>${isPending
        ? "Your account is currently awaiting Admin approval. Check your approval status or request an Admin review."
        : "Lost & Found browsing is available to approved, email-verified members."}</p>
      <div class="gate-actions">${isPending
        ? '<a class="btn" href="pending.html">Open Approval Status</a>'
        : '<a class="btn" href="profile.html">Check Account Status</a><a class="btn btn-outline" href="login.html">Log in</a>'}</div>
    </section>`;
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
  const box = $("#postList"); box.innerHTML = "";
  if (!list.length) { box.innerHTML = '<p class="empty">No approved posts found.</p>'; return; }
  list.forEach(item => {
    const p = nearbyPosition && !photoResults ? item.post : item;
    const distance = nearbyPosition ? distanceKm(nearbyPosition, p.approxCoordinates) : null;
    const card = document.createElement("article"); card.className = "post-card";
    const memberCanAct = canAccess(currentUser, profile);
    card.innerHTML = `<div class="post-type">${p.postType}</div><h3></h3><p></p>
      <small></small><div class="acts"><a class="btn btn-sm btn-outline details" href="post.html?id=${encodeURIComponent(p.id)}">Details</a>
      ${memberCanAct ? '<button class="btn btn-sm btn-outline report">Report</button><button class="btn btn-sm chat">Chat with owner</button>' : ""}</div>`;
    card.querySelector("h3").textContent = p.title;
    card.querySelector("p").textContent = p.description;
    const matchedScore = photoResults?.find(result => result.post.id === p.id)?.score;
    card.querySelector("small").textContent = [
      `${p.category} · ${p.cityName}, ${p.province} · ${p.approximateLocation}`,
      distance !== null ? `~${Math.round(distance)} km away` : "",
      matchedScore !== undefined ? `${Math.round(matchedScore * 100)}% visual colour similarity` : ""
    ].filter(Boolean).join(" · ");
    if (memberCanAct) card.querySelector(".report").onclick = async () => {
        const reason = await askReportReason();
        if (!reason) return;
        try { await api("/posts/" + encodeURIComponent(p.id) + "/report", "POST", { reason }); notice("Report submitted.", "success"); }
        catch (e) { notice(e.message, "error"); }
      };
    card.querySelector(".chat")?.addEventListener("click", async () => {
      try {
        const out = await api("/chats", "POST", { postId: p.id });
        location.href = "chat.html?chat=" + encodeURIComponent(out.chatId);
      } catch (e) { notice(e.message, "error"); }
    });
    box.append(card);
  });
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
const initialFilters = new URLSearchParams(location.search);
if (["LOST", "FOUND"].includes(initialFilters.get("type"))) $("#lfType").value = initialFilters.get("type");
if (initialFilters.has("category") && $("#lfCategory")?.querySelector(`option[value="${CSS.escape(initialFilters.get("category"))}"]`)) {
  $("#lfCategory").value = initialFilters.get("category");
}
if (initialFilters.has("search")) $("#lfSearch").value = initialFilters.get("search").slice(0, 80);
["lfType","lfCategory","lfCity","lfSort","lfSearch","lfDate"].forEach(id => $("#" + id)?.addEventListener(id === "lfSearch" ? "input" : "change", renderPosts));

$("#postPhotos")?.addEventListener("change", () => {
  clearPostPhotoPreview();
  const files = [...($("#postPhotos")?.files || [])].slice(0, 5);
  const box = $("#postPhotoPreview");
  const clearBtn = $("#postPhotosClear");
  const hint = $("#postPhotoHint");
  if (!files.length || !box) return;
  files.forEach(file => {
    const url = URL.createObjectURL(file);
    previewObjectUrls.push(url);
    const img = document.createElement("img");
    img.className = "lf-photo-thumb";
    img.alt = file.name || "Selected photo preview";
    img.src = url;
    box.append(img);
  });
  box.hidden = false;
  if (clearBtn) clearBtn.hidden = false;
  if (hint) hint.textContent = `${files.length} photo(s) selected — ready for fast compression & upload.`;
});

$("#postPhotosClear")?.addEventListener("click", () => {
  if ($("#postPhotos")) $("#postPhotos").value = "";
  clearPostPhotoPreview();
});

$("#submitPostForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!canAccess(currentUser, profile)) return notice("Only approved verified users can submit posts.", "warn");
  const selectedFiles = [...($("#postPhotos")?.files || [])].slice(0, 5);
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
      cityName: $("#postCity").value, province: $("#postProvince").value,
      approximateLocation: $("#postApprox").value, exactLocation: $("#postExact").value,
      privateClues: $("#postExact").value, eventDate: $("#postDate").value,
      photoCount: files.length, approxCoordinates: postCoordinates
    };
    button.textContent = files.length ? "Creating post & uploading photos..." : "Submitting post...";
    const out = await api("/posts", "POST", body);

    if (files.length) {
      button.textContent = `Uploading ${files.length} photo(s)...`;
      await Promise.all(files.map(async (file, i) => {
        try {
          const signed = await api("/posts/" + out.id + "/upload-url", "POST", { contentType: file.type, index: i });
          const upload = await withTimeout(
            fetch(signed.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file }),
            15000,
            "Photo upload timed out."
          );
          if (!upload.ok) throw new Error("Signed upload rejected");
        } catch {
          const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
          const storage = await withTimeout(getFirebaseStorage(), 6000, "Storage connection timed out.");
          await withTimeout(
            uploadBytes(ref(storage, `posts/${out.id}/${i}.${ext}`), file, { contentType: file.type }),
            15000,
            "Photo upload timed out. Please try again."
          );
        }
      }));
    }

    e.target.reset();
    clearPostPhotoPreview();
    postCoordinates = null;
    if ($("#postDate")) $("#postDate").value = new Date().toISOString().slice(0, 10);
    if ($("#postCity") && profile?.cityName) $("#postCity").value = profile.cityName;
    if ($("#postProvince") && profile?.province) $("#postProvince").value = profile.province;
    $("#tagPostLocation").disabled = true;
    $("#postLocationStatus").textContent = "Optional. GPS is not used unless you opt in.";
    notice(
      optimizedCount
        ? `Post submitted and waiting for Admin approval. ${optimizedCount} photo(s) optimized automatically.`
        : "Post submitted and waiting for Admin approval.",
      "success"
    );
    $("#lfMsg")?.scrollIntoView({ behavior: "smooth", block: "center" });
    await loadPosts();
  } catch (e2) {
    notice(e2.message || "Could not submit your post.", "error");
    $("#lfMsg")?.scrollIntoView({ behavior: "smooth", block: "center" });
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
});
