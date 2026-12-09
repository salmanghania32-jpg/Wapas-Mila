// Page controllers for: index, signup, login, profile
import { auth, configured, API_BASE } from "./firebase-config.js";
import { firebaseAuthDiagnostic } from "./auth-diagnostics.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import * as A from "./auth.js";
import { COUNTRY, PROVINCES } from "./cities.js";
import "./pwa.js";
import "./i18n.js";

const page = document.body.dataset.page;
const $ = (s, r = document) => r.querySelector(s);

// ---------- small UI helpers ----------
function notice(el, msg, type = "info") { if (!el) return; el.className = "alert alert-" + type; el.textContent = msg; el.hidden = false; }
function busy(btn, on, text) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = text || "Please wait..."; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}
function option(value, text, disabled = false) {
  const o = document.createElement("option"); o.value = value; o.textContent = text; o.disabled = disabled; return o;
}

// ---------- config warning + navigation ----------
if (!configured) {
  const b = $("#configBanner");
  if (b) { b.hidden = false; b.textContent = "Firebase is not configured yet. Open public/firebase-config.js and paste your Firebase settings (README step 6)."; }
}
function buildNav(user) {
  const nav = $("#navLinks"); if (!nav) return;
  nav.innerHTML = "";
  const link = (text, href, cls) => { const a = document.createElement("a"); a.textContent = text; a.href = href; if (cls) a.className = cls; nav.appendChild(a); };
  link("Home", "index.html");
  link("About", "about.html");
  link("Lost & Found", "lost-found.html");
  link("Heroes", "heroes.html");
  if (user) {
    link("My Account", "profile.html");
    A.getProfile(user.uid).then(p => {
      if (p && ADMIN_ROLES.has(String(p.role || "").toLowerCase()) && !nav.querySelector('a[href="admin.html"]')) {
        const a = document.createElement("a"); a.textContent = "Admin Panel"; a.href = "admin.html";
        const first = nav.querySelector(".btn"); nav.insertBefore(a, first || null);
      }
    }).catch(() => {});
    const b = document.createElement("button");
    b.className = "btn btn-outline btn-sm"; b.textContent = "Logout";
    b.onclick = async () => { await A.logout(); location.href = "index.html"; };
    nav.appendChild(b);
  } else {
    link("Login", "login.html", "btn btn-outline btn-sm");
    link("Sign up", "signup.html", "btn btn-primary btn-sm");
  }
}
let resolveAuthReady;
let initialAuthResolved = false;
const authReady = new Promise(resolve => { resolveAuthReady = resolve; });
onAuthStateChanged(auth, user => {
  buildNav(user);
  if (!initialAuthResolved) {
    initialAuthResolved = true;
    resolveAuthReady(user);
  }
});

// ---------- shared login flow ----------
const ADMIN_ROLES = new Set(["admin", "super_admin", "superadmin", "owner"]);
async function isAdminAccount(user, profile) {
  if (profile && ADMIN_ROLES.has(String(profile.role || "").toLowerCase())) return true;
  try {
    const token = await user.getIdTokenResult();
    if (token.claims.superAdmin === true || token.claims.admin === true) return true;
  } catch { /* fall through */ }
  // Owner/admin accounts are created in Firebase Auth directly and have no member profile.
  // A password account without a profile is sent to the Admin Panel, which still asks for
  // the private access code and checks everything on the server.
  const viaPassword = user.providerData?.some(p => p.providerId === "password");
  return !profile && viaPassword;
}
async function afterLogin(user, msgEl) {
  const profile = await A.getProfile(user.uid);
  if (await isAdminAccount(user, profile)) {
    notice(msgEl, "Admin account detected. Opening the Admin Panel...", "info");
    setTimeout(() => (location.href = "admin.html"), 500);
    return;
  }
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  if (profile.status === "BLOCKED" || profile.status === "REJECTED") {
    notice(msgEl, A.STATUS_MESSAGES[profile.status], "error");
    await A.logout();
    return;
  }
  if (profile.status === "PENDING") notice(msgEl, A.STATUS_MESSAGES.PENDING, "warn");
  setTimeout(() => (location.href = "profile.html"), profile.status === "PENDING" ? 1600 : 0);
}
async function googleLogin(msgEl, btn) {
  try { busy(btn, true); const u = await A.loginWithGoogle(); await afterLogin(u, msgEl); }
  catch (e) {
    console.error("[Wapas Mila] Google sign-in failed", firebaseAuthDiagnostic(e));
    notice(msgEl, A.friendlyError(e), "error");
  }
  finally { busy(btn, false); }
}

// =====================================================================
// HOME
// =====================================================================
async function initHome() {
  const box = $("#cityList");
  try {
    const cities = (await A.loadCities()).filter(c => c.enabled);
    box.innerHTML = "";
    if (!cities.length) { box.textContent = "No city is open yet. Please check back soon."; }
    cities.forEach(c => { const s = document.createElement("span"); s.className = "chip"; s.textContent = `${c.name}, ${c.country}`; box.appendChild(s); });
  } catch {
    box.textContent = configured ? "Could not load cities. Check Firestore rules and seed step (README)." : "Waiting for Firebase setup.";
  }
  $("#googleBtn")?.addEventListener("click", () => googleLogin($("#msg"), $("#googleBtn")));
  $("#homeSearchForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const user = await authReady;
    const profile = user ? await A.getProfile(user.uid).catch(() => null) : null;
    if (!A.canAccess(user, profile)) {
      notice($("#msg"), "Please log in with an approved, email-verified account to search posts.", "warn");
      location.href = "login.html";
      return;
    }
    const term = $("#homeSearch")?.value.trim() || "";
    location.href = "lost-found.html" + (term ? "?search=" + encodeURIComponent(term) : "");
  });
}

// =====================================================================
// SIGNUP (also used for "complete your profile" after Google login)
// =====================================================================
async function initSignup() {
  const form = $("#signupForm"), msg = $("#msg"), submit = $("#submitBtn");
  const completing = new URLSearchParams(location.search).get("complete") === "1";
  const countrySel = $("#country"), provSel = $("#province"), citySel = $("#city");
  let cities = [], settings = null, user = null;
  let bootstrapVerified = false, bootstrapError = null;
  const cachedBootstrap = A.getSignupBootstrapCache();
  if (cachedBootstrap) {
    cities = cachedBootstrap.cities;
    settings = cachedBootstrap.settings;
  }

  if (completing) {
    user = await authReady;
    if (!user) { location.href = "login.html"; return; }
    if (await A.getProfile(user.uid)) { location.href = "profile.html"; return; }
    document.querySelectorAll(".pw-only").forEach(e => e.remove());
    $("#pageTitle").textContent = "Complete your profile";
    $("#pageSub").textContent = "Signed in with Google. Please add the remaining details to finish registration.";
    $("#email").value = user.email || ""; $("#email").readOnly = true;
    $("#fullName").value = user.displayName || "";
    $("#googleBlock").remove();
    submit.textContent = "Finish registration";
  } else {
    $("#googleBtn").addEventListener("click", () => googleLogin(msg, $("#googleBtn")));
  }

  function fillCities(preferredCity = citySel.value) {
    const available = cities.filter(c => c.country === countrySel.value && c.province === provSel.value)
      .sort((a, b) => a.name.localeCompare(b.name));
    citySel.replaceChildren(option("", "Select city"));
    available.forEach(c => citySel.appendChild(option(c.id, c.enabled ? c.name : `${c.name} (not available yet)`, !c.enabled)));
    if (available.some(c => c.enabled && c.id === preferredCity)) citySel.value = preferredCity;
  }
  function fillProvinces(preferredProvince = provSel.value, preferredCity = citySel.value) {
    const inCountry = cities.filter(c => c.country === countrySel.value);
    const provinces = [...new Set(inCountry.map(c => c.province))];
    const list = provinces.length ? provinces : (countrySel.value === COUNTRY ? PROVINCES : []);
    provSel.replaceChildren(option("", "Select province"));
    list.forEach(p => provSel.appendChild(option(p, p)));
    if (list.includes(preferredProvince)) provSel.value = preferredProvince;
    fillCities(preferredCity);
  }
  function applyBootstrap(data) {
    const selection = { country: countrySel.value, province: provSel.value, city: citySel.value };
    cities = data.cities;
    settings = data.settings;
    const openCountries = Object.entries(settings?.countries || { [COUNTRY]: true })
      .filter(([, enabled]) => enabled).map(([name]) => name);
    const countries = openCountries.length ? openCountries : [COUNTRY];
    countrySel.replaceChildren(...countries.map(country => option(country, country)));
    countrySel.value = countries.includes(selection.country) ? selection.country : countries[0];
    fillProvinces(selection.province, selection.city);
    submit.disabled = settings?.registrationOpen === false;
    if (submit.disabled) notice(msg, "New registrations are temporarily closed by the Admin.", "warn");
  }

  countrySel.addEventListener("change", fillProvinces);
  provSel.addEventListener("change", fillCities);
  if (cachedBootstrap) applyBootstrap(cachedBootstrap);
  else {
    countrySel.replaceChildren(option(COUNTRY, COUNTRY));
    fillProvinces();
  }
  const bootstrapPromise = A.refreshSignupBootstrap().then(data => {
    applyBootstrap(data);
    bootstrapVerified = true;
  }).catch(error => {
    bootstrapError = error;
    if (!cachedBootstrap) {
      notice(msg, "Could not load the city list. Check your Firebase setup (README steps 6-10).", "error");
    }
  });

  const photoInput = $("#profilePhoto"), photoPreview = $("#profilePhotoPreview");
  let previewUrl = null;
  photoInput.addEventListener("change", () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    photoPreview.hidden = true;
    const file = photoInput.files[0];
    if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)
      || file.size > 10 * 1024 * 1024) return;
    previewUrl = URL.createObjectURL(file);
    photoPreview.src = previewUrl;
    photoPreview.hidden = false;
  });
  window.addEventListener("pagehide", () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, { once: true });

  const pw = $("#password"), bar = $("#meterBar"), pwHint = $("#pwHint");
  pw?.addEventListener("input", () => {
    const s = A.passwordScore(pw.value);
    bar.style.width = (s / 5 * 100) + "%";
    bar.style.background = s <= 2 ? "#c62828" : s <= 3 ? "#ef6c00" : "#2E7D32";
    const issues = A.passwordIssues(pw.value);
    pwHint.textContent = issues.length ? "Needs: " + issues.join(", ") : "Strong password";
  });

  form.addEventListener("submit", async e => {
    e.preventDefault();
    msg.hidden = true;
    if (!bootstrapVerified && !bootstrapError) {
      busy(submit, true, "Checking registration...");
      await bootstrapPromise;
      busy(submit, false);
    }
    if (bootstrapError) {
      return notice(msg, "Could not verify the current city list and registration status. Please refresh and try again.", "error");
    }
    if (settings?.registrationOpen === false) {
      submit.disabled = true;
      return notice(msg, "New registrations are temporarily closed by the Admin.", "warn");
    }
    const fullName = $("#fullName").value.replace(/\s+/g, " ").trim();
    const email = $("#email").value.trim();
    const mobile = A.normalizePkMobile($("#mobile").value);
    const cityId = citySel.value;
    const city = cities.find(c => c.id === cityId);
    const photoFile = photoInput.files[0];
    const errors = [];
    if (fullName.length < 3) errors.push("Enter your full name.");
    if (!A.isEmail(email)) errors.push("Enter a valid email address.");
    if (!mobile) errors.push("Enter a valid Pakistani mobile number, e.g. 0300 1234567.");
    if (!provSel.value) errors.push("Select your province.");
    if (!city) errors.push("Select your city.");
    else if (!city.enabled) errors.push("This city is not available yet. Please choose an available city.");
    if (!photoFile) errors.push("Choose a profile photo.");
    else if (!["image/jpeg", "image/png", "image/webp"].includes(photoFile.type)) errors.push("Choose a JPG, PNG or WebP profile photo.");
    else if (photoFile.size > 10 * 1024 * 1024) errors.push("The profile photo must be 10 MB or smaller.");
    if (!completing) {
      const issues = A.passwordIssues(pw.value);
      if (issues.length) errors.push("Password needs: " + issues.join(", ") + ".");
      if (pw.value !== $("#confirm").value) errors.push("Passwords do not match.");
    }
    if (errors.length) return notice(msg, errors.join(" "), "error");

    const data = { fullName, mobile, country: countrySel.value, province: provSel.value, cityId, cityName: city.name };
    try {
      busy(submit, true, "Creating account...");
      if (completing) {
        const photoPath = await A.uploadProfilePhoto(user, photoFile);
        try {
          await A.createProfile(user, data, user.providerData[0]?.providerId === "google.com" ? "google" : "password", photoPath);
        } catch (error) {
          await A.deleteProfilePhoto(user.uid).catch(() => {
            console.warn("[Wapas Mila] Could not clean up an incomplete profile photo upload.");
          });
          throw error;
        }
        location.href = "profile.html";
      } else {
        await A.registerWithEmail({ email, password: pw.value, photoFile, ...data });
        notice(msg, "Account created! We sent a verification link to your email (check Spam too). " + A.STATUS_MESSAGES.PENDING, "success");
        form.querySelectorAll("input,select,button").forEach(x => (x.disabled = true));
        setTimeout(() => (location.href = "profile.html"), 3500);
      }
    } catch (err) {
      notice(msg, A.friendlyError(err), "error");
      busy(submit, false);
    }
  });
}

// =====================================================================
// LOGIN
// =====================================================================
function initLogin() {
  const form = $("#loginForm"), msg = $("#msg"), btn = $("#submitBtn");
  const q = new URLSearchParams(location.search);
  if (q.get("blocked")) notice(msg, A.STATUS_MESSAGES.BLOCKED, "error");
  if (q.get("logout")) notice(msg, "You have been logged out.", "info");
  if (q.get("admin") === "1") {
    const kicker = document.querySelector(".auth-kicker"), title = document.querySelector(".auth-card-heading h2");
    if (kicker) kicker.textContent = "ADMINISTRATOR";
    if (title) title.textContent = "Admin sign in";
  }

  form.addEventListener("submit", async e => {
    e.preventDefault(); msg.hidden = true;
    const email = $("#email").value.trim(), password = $("#password").value;
    if (!A.isEmail(email) || !password) return notice(msg, "Enter your email and password.", "error");
    try { busy(btn, true, "Logging in..."); const u = await A.loginWithEmail(email, password); await afterLogin(u, msg); }
    catch (err) { notice(msg, A.friendlyError(err), "error"); }
    finally { busy(btn, false); }
  });
  $("#googleBtn").addEventListener("click", () => googleLogin(msg, $("#googleBtn")));

  const forgot = $("#forgotBox");
  $("#forgotLink").addEventListener("click", () => { forgot.hidden = !forgot.hidden; $("#resetEmail").value = $("#email").value; });
  $("#resetBtn").addEventListener("click", async () => {
    const email = $("#resetEmail").value.trim();
    if (!A.isEmail(email)) return notice(msg, "Enter the email you registered with.", "error");
    try { await A.resetPassword(email); } catch { /* same message either way */ }
    notice(msg, "If this email is registered, a password-reset link has been sent. Check your inbox and Spam folder.", "success");
  });
}

// =====================================================================
// PROFILE (the protected area: only APPROVED + verified users see the member section)
// =====================================================================
async function initProfile() {
  const user = await authReady;
  if (!user) { location.href = "login.html"; return; }
  const box = $("#profileBox"), msg = $("#msg");
  const profile = await A.getProfile(user.uid);
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  if (profile.status === "BLOCKED") { await A.logout(); location.href = "login.html?blocked=1"; return; }

  $("#loading").hidden = true; box.hidden = false;
  $("#pName").textContent = profile.fullName;
  const badge = $("#pStatus"); badge.textContent = profile.status; badge.className = "badge badge-" + profile.status;
  const type = { APPROVED: "success", PENDING: "warn", REJECTED: "error" }[profile.status] || "info";
  notice(msg, A.STATUS_MESSAGES[profile.status] || "", type);

  const fields = {
    dEmail: user.email, dMobile: A.formatMobile(profile.mobile) || "-",
    dCity: `${profile.cityName}, ${profile.province}, ${profile.country}`,
    dEmailVerified: user.emailVerified ? "Verified" : "Not verified yet",
    dJoined: profile.createdAt?.toDate ? profile.createdAt.toDate().toLocaleDateString() : "-"
  };
  for (const [id, v] of Object.entries(fields)) $("#" + id).textContent = v;

  if (profile.status === "PENDING") {
    const pendingBox = $("#pendingReviewBox");
    pendingBox.hidden = false;
    const pendingMessage = $("#pendingReviewMessage");
    const loadReviewRequests = async () => {
      const token = await user.getIdToken();
      const response = await fetch(`${API_BASE}/api/account/review-request`, { headers: { Authorization: "Bearer " + token } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not load review requests.");
      const history = $("#pendingReviewHistory"); history.replaceChildren();
      (result.requests || []).forEach(request => {
        const card = document.createElement("article"); card.className = "member-card";
        const heading = document.createElement("strong"); heading.textContent = request.status === "ANSWERED" ? "Admin response" : "Review request submitted";
        const detail = document.createElement("p"); detail.textContent = request.adminReply || request.reason || "Waiting for Admin review.";
        card.append(heading, detail); history.append(card);
      });
      const hasOpen = (result.requests || []).some(request => request.status === "OPEN");
      $("#pendingReviewSubmit").disabled = hasOpen;
      if (hasOpen) notice(pendingMessage, "Your review request is waiting for Admin. You can submit another request after it has been answered.", "info");
    };
    $("#pendingReviewForm").addEventListener("submit", async event => {
      event.preventDefault();
      const button = $("#pendingReviewSubmit");
      const reason = $("#pendingReviewReason").value.trim();
      if (reason.length < 10) return notice(pendingMessage, "Please write at least 10 characters.", "error");
      busy(button, true, "Sending request...");
      try {
        const token = await user.getIdToken();
        const response = await fetch(`${API_BASE}/api/account/review-request`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify({ reason })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Could not submit your request.");
        notice(pendingMessage, "Your review request has been sent securely to the Admin team.", "success");
        $("#pendingReviewReason").value = "";
        await loadReviewRequests();
      } catch (error) { notice(pendingMessage, error.message, "error"); }
      finally { busy(button, false); }
    });
    loadReviewRequests().catch(error => notice(pendingMessage, error.message, "error"));
  }

  if (!user.emailVerified) {
    const warn = $("#verifyBox"); warn.hidden = false;
    $("#resendBtn").onclick = async () => {
      try { await A.resendVerification(user); notice($("#verifyMsg"), "Verification email sent. Check your inbox and Spam.", "success"); }
      catch (e) { notice($("#verifyMsg"), A.friendlyError(e), "error"); }
    };
    $("#refreshBtn").onclick = async () => { await user.reload(); location.reload(); };
  }

  const hasMemberAccess = A.canAccess(user, profile);
  $("#memberArea").hidden = !hasMemberAccess;
  if (hasMemberAccess) {
    try {
      const { loadMemberDashboard } = await import("./member-dashboard.js");
      loadMemberDashboard(user, profile).catch(error => {
        notice($("#memberDashboardMessage"), error.message || "Could not load your member dashboard.", "error");
      });
    } catch (error) {
      notice($("#memberDashboardMessage"), error.message || "Could not load your member dashboard.", "error");
    }
  }
}

// ---------- start ----------
({ home: initHome, signup: initSignup, login: initLogin, profile: initProfile })[page]?.();
