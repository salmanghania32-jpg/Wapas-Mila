// Page controllers for: index, signup, login, profile
import { auth, configured } from "./firebase-config.js";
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
const ADMIN_EMAIL = "salmanghania32@gmail.com";
const WHATSAPP_SUPPORT_DIGITS = "923017088369";
const WHATSAPP_SUPPORT_DISPLAY = "+923017088369";
let currentAuthUser = null;
let currentAuthProfile = null;
let currentIsAdmin = false;

function updateWhatsAppWidget(user, profile) {
  const wrap = $("#whatsappSupportWrap");
  const btn = $("#whatsappDirectBtn");
  const label = $("#whatsappDirectLabel");
  if (!wrap || !btn) return;
  if (!user) {
    wrap.hidden = true;
    btn.removeAttribute("href");
    if (label) label.textContent = "WhatsApp Direct Message";
    return;
  }
  const who = profile?.fullName || user.displayName || user.email || "Member";
  const text = `Assalam-o-Alaikum Salman Ghani, I am ${who} (${user.email || ""}) contacting you from Wapas Mila.`;
  btn.href = `https://wa.me/${WHATSAPP_SUPPORT_DIGITS}?text=${encodeURIComponent(text)}`;
  if (label) label.textContent = `WhatsApp Direct (${WHATSAPP_SUPPORT_DISPLAY})`;
  wrap.hidden = false;
}

function updateHomeAuthViews(user, profile, isAdm) {
  const sideLogin = $("#sideLoginLink");
  const sideSignup = $("#sideSignupLink");
  const sideLogout = $("#sideLogoutBtn");
  const guestHero = $("#heroGuestActions");
  const memberHero = $("#heroMemberStatus");
  const contactGate = $("#contactGuestGate");
  const contactForm = $("#contactForm");

  if (!user) {
    if (sideLogin) { sideLogin.href = "login.html"; sideLogin.querySelector("span").textContent = "Login"; }
    if (sideSignup) { sideSignup.hidden = false; sideSignup.href = "signup.html"; sideSignup.querySelector("span").textContent = "Create Account"; }
    if (sideLogout) sideLogout.hidden = true;
    if (guestHero) guestHero.hidden = false;
    if (memberHero) { memberHero.hidden = true; memberHero.replaceChildren(); }
    if (contactGate) contactGate.hidden = false;
    if (contactForm) contactForm.hidden = true;
    updateWhatsAppWidget(null, null);
    return;
  }

  if (sideLogout) sideLogout.hidden = false;
  if (guestHero) guestHero.hidden = true;
  if (contactGate) contactGate.hidden = true;
  if (contactForm) contactForm.hidden = false;
  updateWhatsAppWidget(user, profile);

  let title = "Signed in";
  let subtitle = user.email || "";
  let badgeClass = "badge-PENDING";
  let badgeLabel = "VERIFYING";
  let primaryHref = "pending.html";
  let primaryLabel = "Open Approval Status";

  if (isAdm) {
    title = "Administrator Account";
    subtitle = `${user.email || ADMIN_EMAIL} · Admin Control Panel`;
    badgeClass = "badge-APPROVED";
    badgeLabel = "ADMIN";
    primaryHref = "admin-portal";
    primaryLabel = "Open Operations Portal";
    if (sideLogin) { sideLogin.href = "admin-portal"; sideLogin.querySelector("span").textContent = "Operations Portal"; }
    if (sideSignup) sideSignup.hidden = true;
  } else if (!profile) {
    title = "Complete Your Registration";
    subtitle = "Finish your profile details so Admin can review your account.";
    badgeClass = "badge-PENDING";
    badgeLabel = "INCOMPLETE";
    primaryHref = "signup.html?complete=1";
    primaryLabel = "Complete Profile";
    if (sideLogin) { sideLogin.href = "signup.html?complete=1"; sideLogin.querySelector("span").textContent = "Complete Profile"; }
    if (sideSignup) sideSignup.hidden = true;
  } else if (profile.status === "APPROVED" && user.emailVerified) {
    title = `Welcome back, ${profile.fullName || "Member"}`;
    subtitle = `${profile.cityName || "Pakistan"} · Approved & Verified`;
    badgeClass = "badge-APPROVED";
    badgeLabel = "APPROVED";
    primaryHref = "workspace.html";
    primaryLabel = "Open Member Workspace";
    if (sideLogin) { sideLogin.href = "workspace.html"; sideLogin.querySelector("span").textContent = "Member Workspace"; }
    if (sideSignup) { sideSignup.hidden = false; sideSignup.href = "workspace.html#account"; sideSignup.querySelector("span").textContent = "My Account"; }
  } else if (profile.status === "APPROVED") {
    title = `Verify Your Email, ${profile.fullName || "Member"}`;
    subtitle = "Your account is approved. Confirm your email address to unlock Member Workspace.";
    badgeClass = "badge-PENDING";
    badgeLabel = "VERIFY EMAIL";
    primaryHref = "profile.html";
    primaryLabel = "Verify Email & Continue";
    if (sideLogin) { sideLogin.href = "profile.html"; sideLogin.querySelector("span").textContent = "Verify Email"; }
    if (sideSignup) sideSignup.hidden = true;
  } else if (profile.status === "REJECTED" || profile.status === "BLOCKED") {
    title = `Account ${profile.status}`;
    subtitle = profile.rejectionReason || A.STATUS_MESSAGES[profile.status] || "Contact Admin for assistance.";
    badgeClass = `badge-${profile.status}`;
    badgeLabel = profile.status;
    primaryHref = "#contact";
    primaryLabel = "Contact Salman Ghani";
    if (sideLogin) { sideLogin.href = "#contact"; sideLogin.querySelector("span").textContent = "Contact Admin"; }
    if (sideSignup) sideSignup.hidden = true;
  } else {
    title = `Welcome, ${profile.fullName || "Member"}`;
    subtitle = "Account Status: Pending Admin Approval. Check live progress or submit a review request.";
    badgeClass = "badge-PENDING";
    badgeLabel = "PENDING APPROVAL";
    primaryHref = "pending.html";
    primaryLabel = "Open Approval Status";
    if (sideLogin) { sideLogin.href = "pending.html"; sideLogin.querySelector("span").textContent = "Approval Status"; }
    if (sideSignup) sideSignup.hidden = true;
  }

  if (memberHero) {
    memberHero.hidden = false;
    memberHero.replaceChildren();
    const info = document.createElement("div");
    const badge = document.createElement("span");
    badge.className = `badge ${badgeClass}`;
    badge.textContent = badgeLabel;
    const strong = document.createElement("strong");
    strong.style.marginTop = "6px";
    strong.textContent = title;
    const small = document.createElement("small");
    small.textContent = subtitle;
    info.append(badge, strong, small);

    const actions = document.createElement("div");
    actions.className = "hero-member-actions";
    const go = document.createElement("a");
    go.className = "btn btn-sm";
    go.href = primaryHref;
    go.textContent = primaryLabel;
    const out = document.createElement("button");
    out.type = "button";
    out.className = "btn btn-outline btn-sm";
    out.textContent = "Logout";
    out.addEventListener("click", async () => { await A.logout(); location.href = "index.html"; });
    actions.append(go, out);
    memberHero.append(info, actions);
  }
}

async function fetchProfileSafe(uid) {
  try {
    const profile = await A.getProfile(uid);
    return { profile, error: null };
  } catch (error) {
    return { profile: null, error };
  }
}

function buildNav(user) {
  const nav = $("#navLinks");
  if (nav) {
    nav.innerHTML = "";
    const link = (text, href, cls) => { const a = document.createElement("a"); a.textContent = text; a.href = href; if (cls) a.className = cls; nav.appendChild(a); };
    link("Home", "index.html");
    link("About", "about.html");
    link("Lost & Found", "lost-found.html");
    link("Heroes", "heroes.html");
    if (user) {
      const dashLink = document.createElement("a");
      dashLink.textContent = "My Account";
      dashLink.href = "profile.html";
      nav.appendChild(dashLink);
      const b = document.createElement("button");
      b.className = "btn btn-outline btn-sm"; b.textContent = "Logout";
      b.onclick = async () => { await A.logout(); location.href = "index.html"; };
      nav.appendChild(b);
    } else {
      link("Login", "login.html", "btn btn-outline btn-sm");
      link("Sign up", "signup.html", "btn btn-primary btn-sm");
    }
  }
  if (!user) {
    currentAuthProfile = null;
    currentIsAdmin = false;
    if (page === "home") updateHomeAuthViews(null, null, false);
    return;
  }
  Promise.all([fetchProfileSafe(user.uid), user.getIdTokenResult().catch(() => ({ claims: {} }))]).then(([{ profile: p, error }, tok]) => {
    const claims = tok?.claims || {};
    const isAdm = (p && ADMIN_ROLES.has(String(p.role || "").toLowerCase()))
      || claims.superAdmin === true || claims.admin === true
      || (user.emailVerified && String(user.email || "").toLowerCase() === ADMIN_EMAIL);
    currentAuthProfile = p;
    currentIsAdmin = isAdm;
    if (error && !isAdm) {
      if (page === "home") updateHomeAuthViews(user, null, false);
      return;
    }
    if (nav) {
      const dashLink = nav.querySelector('a[href="profile.html"]');
      if (dashLink) {
        if (isAdm) {
          dashLink.textContent = "Operations";
          dashLink.href = "admin-portal";
        } else if (p && p.status === "APPROVED" && user.emailVerified) {
          dashLink.textContent = "Member Workspace";
          dashLink.href = "workspace.html";
          const acc = document.createElement("a"); acc.textContent = "My Account"; acc.href = "workspace.html#account";
          nav.insertBefore(acc, nav.querySelector(".btn") || null);
        } else if (p && p.status === "PENDING") {
          dashLink.textContent = "Approval Status";
          dashLink.href = "pending.html";
        }
      }
    }
    if (page === "home") updateHomeAuthViews(user, p, isAdm);
  }).catch(() => {});
}
let resolveAuthReady;
let initialAuthResolved = false;
const authReady = new Promise(resolve => { resolveAuthReady = resolve; });
onAuthStateChanged(auth, user => {
  currentAuthUser = user;
  buildNav(user);
  if (!initialAuthResolved) {
    initialAuthResolved = true;
    resolveAuthReady(user);
  }
});

// ---------- shared login flow ----------
const ADMIN_ROLES = new Set(["admin", "super_admin", "superadmin", "owner"]);
async function isAdminAccount(user, profile) {
  if (!user) return false;
  if (profile && ADMIN_ROLES.has(String(profile.role || "").toLowerCase())) return true;
  if (user.emailVerified && String(user.email || "").toLowerCase() === ADMIN_EMAIL) return true;
  try {
    const token = await user.getIdTokenResult();
    if (token.claims.superAdmin === true || token.claims.admin === true) return true;
  } catch { /* fall through */ }
  return false;
}
function safeNextTarget(raw) {
  if (!raw) return "";
  try {
    const u = new URL(raw, location.origin);
    if (u.origin !== location.origin) return "";
    const p = u.pathname.replace(/^\/+/, "");
    if (/^(lost-found|workspace|pending|heroes|post|chat|profile|certificate)\.html$/.test(p)) {
      return p + u.search + u.hash;
    }
  } catch { /* ignore */ }
  return "";
}
async function afterLogin(user, msgEl) {
  const { profile, error } = await fetchProfileSafe(user.uid);
  if (String(user.email || "").toLowerCase() === ADMIN_EMAIL || await isAdminAccount(user, profile)) {
    location.href = "admin-portal";
    return;
  }
  if (error) {
    notice(msgEl, A.friendlyError(error), "error");
    return;
  }
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  if (profile.status === "BLOCKED" || profile.status === "REJECTED") {
    const detail = profile.rejectionReason ? ` Reason: ${profile.rejectionReason}` : "";
    notice(msgEl, `${A.STATUS_MESSAGES[profile.status]}${detail}`, "error");
    await A.logout();
    return;
  }
  if (profile.status === "PENDING") { location.href = "pending.html"; return; }
  const nextTarget = safeNextTarget(new URLSearchParams(location.search).get("next"));
  if (profile.status === "APPROVED" && user.emailVerified) {
    location.href = nextTarget || "workspace.html";
    return;
  }
  location.href = "profile.html";
}
let authBusy = false;
async function googleLogin(msgEl, btn) {
  if (authBusy) return;
  authBusy = true;
  try {
    busy(btn, true, "Connecting to Google...");
    const u = await A.loginWithGoogle();
    if (!u) return;
    await afterLogin(u, msgEl);
  }
  catch (e) {
    console.error("[Wapas Mila] Google sign-in failed", firebaseAuthDiagnostic(e));
    notice(msgEl, A.friendlyError(e), "error");
  }
  finally { authBusy = false; busy(btn, false); }
}

// =====================================================================
// HOME
// =====================================================================
function renderShowcaseCards(container, items, { emptyText, isReturn = false }) {
  if (!container) return;
  container.replaceChildren();
  if (!Array.isArray(items) || !items.length) {
    const empty = document.createElement("div");
    empty.className = "showcase-empty";
    empty.textContent = emptyText;
    container.appendChild(empty);
    return;
  }
  const sorted = [...items].sort((a, b) => {
    const aTs = isReturn ? (a.verifiedAt || 0) : (a.publishedAt || 0);
    const bTs = isReturn ? (b.verifiedAt || 0) : (b.publishedAt || 0);
    return bTs - aTs;
  });
  sorted.forEach(item => {
    const card = document.createElement("article");
    card.className = "showcase-card";
    const top = document.createElement("div");
    top.className = "showcase-card-top";
    const badge = document.createElement("span");
    badge.className = `showcase-badge ${isReturn ? "returned" : String(item.postType || "").toLowerCase()}`;
    badge.textContent = isReturn ? "RETURNED VERIFIED" : (item.postType === "FOUND" ? "FOUND" : "LOST");
    const cat = document.createElement("span");
    cat.className = "showcase-cat";
    cat.textContent = item.category || "Item";
    top.append(badge, cat);

    const h3 = document.createElement("h3");
    h3.textContent = item.title || "Lost & Found Item";
    const desc = document.createElement("p");
    desc.textContent = isReturn
      ? `Reunited in ${item.cityName || "Pakistan"}${item.province ? ", " + item.province : ""}.`
      : (item.description || item.approximateLocation || "Community listing");
    const meta = document.createElement("div");
    meta.className = "showcase-meta";
    const loc = document.createElement("span");
    loc.textContent = [item.cityName, item.province].filter(Boolean).join(", ") || "Pakistan";
    const when = document.createElement("span");
    const ts = isReturn ? item.verifiedAt : item.publishedAt;
    when.textContent = ts ? new Date(ts).toLocaleDateString() : (item.eventDate || "");
    meta.append(loc, when);

    card.append(top, h3, desc, meta);
    if (!isReturn && item.id) {
      const link = document.createElement("a");
      link.className = "showcase-link";
      link.href = `post.html?id=${encodeURIComponent(item.id)}`;
      link.dataset.requiresAuth = "1";
      link.textContent = "View item details →";
      card.appendChild(link);
    }
    container.appendChild(card);
  });
}

async function initHome() {
  const box = $("#cityList");
  const recentGrid = $("#recentItemsGrid");
  const storiesGrid = $("#returnStoriesGrid");
  const statsWrap = $("#homeShowcaseStats");

  const renderCities = cities => {
    if (!box) return;
    box.replaceChildren();
    if (!cities.length) {
      box.textContent = "No city is open yet. Please check back soon.";
      return;
    }
    cities.forEach(c => {
      const s = document.createElement("span");
      s.className = "chip";
      s.textContent = `${c.name}, ${c.country || "Pakistan"}`;
      box.appendChild(s);
    });
  };

  let showcase = null;
  try {
    const r = await fetch("/api/home/showcase");
    if (r.ok) showcase = await r.json();
  } catch { /* fall back below */ }

  if (showcase) {
    if (Array.isArray(showcase.cities) && showcase.cities.length) {
      renderCities(showcase.cities);
    } else if (showcase.unconfigured) {
      if (box) box.textContent = "Cities load automatically once Firebase server credentials are configured.";
    } else {
      renderCities([]);
    }
    if (!showcase.unconfigured && showcase.stats && statsWrap) {
      $("#statActivePosts").textContent = String(showcase.stats.activePosts ?? 0);
      $("#statVerifiedReturns").textContent = String(showcase.stats.verifiedReturns ?? 0);
      $("#statEnabledCities").textContent = String(showcase.stats.enabledCities ?? 0);
      statsWrap.hidden = false;
    }
    renderShowcaseCards(recentGrid, showcase.recentItems || [], {
      emptyText: "No public posts published yet. Sign in with an approved account to report a lost or found item."
    });
    renderShowcaseCards(storiesGrid, showcase.returnStories || [], {
      emptyText: "Verified return stories will appear here automatically once items are confirmed returned.",
      isReturn: true
    });
  } else {
    try {
      const cities = (await A.loadCities()).filter(c => c.enabled);
      renderCities(cities);
    } catch {
      if (box) box.textContent = configured ? "Could not load cities right now. Please try again shortly." : "Waiting for Firebase setup.";
    }
    renderShowcaseCards(recentGrid, [], { emptyText: "No recent items to display right now. Approved members can search inside the Lost & Found board." });
    renderShowcaseCards(storiesGrid, [], { emptyText: "Verified return stories will appear here automatically once confirmed by Admin.", isReturn: true });
  }

  $("#googleBtn")?.addEventListener("click", () => googleLogin($("#msg"), $("#googleBtn")));
  $("#heroGoogleBtn")?.addEventListener("click", () => googleLogin($("#msg"), $("#heroGoogleBtn")));
  $("#contactGoogleBtn")?.addEventListener("click", () => googleLogin($("#contactFormMsg") || $("#msg"), $("#contactGoogleBtn")));
  $("#sideLogoutBtn")?.addEventListener("click", async () => { await A.logout(); location.href = "index.html"; });

  document.addEventListener("click", async event => {
    const gated = event.target.closest("[data-requires-auth]");
    if (!gated) return;
    const href = gated.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    const user = currentAuthUser ?? await authReady;
    if (!user) {
      location.href = `login.html?next=${encodeURIComponent(href)}`;
      return;
    }
    let profile = currentAuthProfile;
    if (!profile) {
      const res = await fetchProfileSafe(user.uid);
      if (res.error && !currentIsAdmin) {
        notice($("#msg"), A.friendlyError(res.error), "error");
        return;
      }
      profile = res.profile;
    }
    if (currentIsAdmin || await isAdminAccount(user, profile)) {
      location.href = href;
      return;
    }
    if (!profile) { location.href = "signup.html?complete=1"; return; }
    if (profile.status === "PENDING") { location.href = "pending.html"; return; }
    if (profile.status === "REJECTED" || profile.status === "BLOCKED") {
      notice($("#msg"), profile.rejectionReason ? `${A.STATUS_MESSAGES[profile.status]} (${profile.rejectionReason})` : A.STATUS_MESSAGES[profile.status], "error");
      return;
    }
    if (!user.emailVerified) { location.href = "profile.html"; return; }
    location.href = href;
  });

  $("#contactForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const formMsg = $("#contactFormMsg");
    const submitBtn = $("#contactSubmitBtn");
    const user = currentAuthUser ?? await authReady;
    if (!user) { location.href = "login.html#contact"; return; }
    const category = $("#contactCategory")?.value || "General Inquiry";
    const subject = $("#contactSubject")?.value.trim() || "";
    const message = $("#contactMessage")?.value.trim() || "";
    if (subject.length < 3 || message.length < 10) {
      return notice(formMsg, "Please enter a clear subject (3+ characters) and message (10+ characters).", "error");
    }
    busy(submitBtn, true, "Sending...");
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ category, subject, message })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not send message.");
      $("#contactForm").reset();
      notice(formMsg, "Your message has been sent to Salman Ghani. We will get back to you soon.", "success");
    } catch (err) {
      notice(formMsg, err.message || "Could not send your message.", "error");
    } finally {
      busy(submitBtn, false);
    }
  });

  $("#homeSearchForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const user = await authReady;
    if (!user) {
      location.href = "login.html?next=" + encodeURIComponent("lost-found.html");
      return;
    }
    const profile = await A.getProfile(user.uid).catch(() => null);
    if (profile?.status === "PENDING") { location.href = "pending.html"; return; }
    if (!A.canAccess(user, profile)) {
      notice($("#msg"), "Please log in with an approved, email-verified account to search posts.", "warn");
      location.href = "login.html";
      return;
    }
    const term = $("#homeSearch")?.value.trim() || "";
    const type = $("#homeSearchType")?.value || "";
    const params = new URLSearchParams();
    if (term) params.set("search", term);
    if (type) params.set("type", type);
    const qs = params.toString();
    location.href = "lost-found.html" + (qs ? "?" + qs : "");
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

  await A.consumeGoogleRedirect();

  if (completing) {
    user = await authReady;
    if (!user) { location.href = "login.html"; return; }
    const { profile: existingProfile, error } = await fetchProfileSafe(user.uid);
    if (error) {
      notice(msg, A.friendlyError(error), "error");
      return;
    }
    if (existingProfile) { await afterLogin(user, msg); return; }
    document.querySelectorAll(".pw-only").forEach(e => e.remove());
    $("#pageTitle").textContent = "Complete your profile";
    $("#pageSub").textContent = "Signed in with Google. Please add the remaining details to finish registration.";
    $("#email").value = user.email || ""; $("#email").readOnly = true;
    $("#fullName").value = user.displayName || "";
    $("#googleBlock").remove();
    submit.textContent = "Finish registration";
  } else {
    $("#googleBtn")?.addEventListener("click", () => googleLogin(msg, $("#googleBtn")));
    authReady.then(async signedIn => {
      if (!signedIn) return;
      const { profile: existingProfile, error } = await fetchProfileSafe(signedIn.uid);
      if (error) {
        notice(msg, A.friendlyError(error), "error");
        return;
      }
      if (!existingProfile && !(await isAdminAccount(signedIn, null))) {
        location.href = "signup.html?complete=1";
      } else if (existingProfile) {
        await afterLogin(signedIn, msg);
      }
    });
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

  countrySel.addEventListener("change", () => fillProvinces());
  provSel.addEventListener("change", () => fillCities());
  if (cachedBootstrap) applyBootstrap(cachedBootstrap);
  else {
    countrySel.replaceChildren(option(COUNTRY, COUNTRY));
    fillProvinces();
  }
  const bootstrapPromise = A.refreshSignupBootstrap().then(data => {
    applyBootstrap(data);
    bootstrapVerified = true;
    bootstrapError = null;
  }).catch(error => {
    bootstrapError = error;
    if (!cachedBootstrap) {
      notice(msg, A.friendlyError(error), "error");
    }
  });

  const photoInput = $("#profilePhoto"), photoPreview = $("#profilePhotoPreview"), photoPlaceholder = $("#signupAvatarPlaceholder");
  let previewUrl = null;
  photoInput.addEventListener("change", () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    photoPreview.hidden = true;
    if (photoPlaceholder) photoPlaceholder.hidden = false;
    const file = photoInput.files[0];
    if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)
      || file.size > 10 * 1024 * 1024) return;
    previewUrl = URL.createObjectURL(file);
    photoPreview.src = previewUrl;
    photoPreview.hidden = false;
    if (photoPlaceholder) photoPlaceholder.hidden = true;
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
        location.href = "pending.html";
      } else {
        await A.registerWithEmail({ email, password: pw.value, photoFile, ...data });
        notice(msg, "Account created! We sent a verification link to your email (check Spam too). Redirecting to approval status...", "success");
        const statusLink = document.createElement("a");
        statusLink.href = "pending.html";
        statusLink.textContent = " Open Approval Status →";
        statusLink.style.fontWeight = "700";
        msg.appendChild(statusLink);
        form.querySelectorAll("input,select,button").forEach(x => (x.disabled = true));
        setTimeout(() => (location.href = "pending.html"), 1800);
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
async function initLogin() {
  const form = $("#loginForm"), msg = $("#msg"), btn = $("#submitBtn");
  const q = new URLSearchParams(location.search);
  if (q.get("blocked")) notice(msg, A.STATUS_MESSAGES.BLOCKED, "error");
  if (q.get("logout")) notice(msg, "You have been logged out.", "info");

  await A.consumeGoogleRedirect();

  form.addEventListener("submit", async e => {
    e.preventDefault(); msg.hidden = true;
    if (authBusy) return;
    const email = $("#email").value.trim(), password = $("#password").value;
    if (!A.isEmail(email) || !password) return notice(msg, "Enter a valid email address and password.", "error");
    authBusy = true;
    try { busy(btn, true, "Logging in..."); const u = await A.loginWithEmail(email, password); await afterLogin(u, msg); }
    catch (err) { notice(msg, A.friendlyError(err), "error"); }
    finally { authBusy = false; busy(btn, false); }
  });
  $("#googleBtn").addEventListener("click", () => googleLogin(msg, $("#googleBtn")));

  authReady.then(async signedIn => {
    if (!signedIn || q.get("blocked") || q.get("logout")) return;
    const { profile: p, error } = await fetchProfileSafe(signedIn.uid);
    if (String(signedIn.email || "").toLowerCase() === ADMIN_EMAIL || await isAdminAccount(signedIn, p)) {
      location.href = "admin-portal";
      return;
    }
    if (error) {
      notice(msg, A.friendlyError(error), "error");
      return;
    }
    if (!p) {
      location.href = "signup.html?complete=1";
    } else if (p.status === "PENDING") {
      location.href = "pending.html";
    } else if (p.status === "APPROVED" && signedIn.emailVerified) {
      const nextTarget = safeNextTarget(q.get("next"));
      location.href = nextTarget || "workspace.html";
    } else {
      location.href = "profile.html";
    }
  });

  const forgot = $("#forgotBox");
  $("#forgotLink").addEventListener("click", () => { forgot.hidden = !forgot.hidden; $("#resetEmail").value = $("#email").value; });
  $("#resetBtn").addEventListener("click", async () => {
    const email = $("#resetEmail").value.trim(), resetBtn = $("#resetBtn");
    if (!A.isEmail(email)) return notice(msg, "Enter the email you registered with.", "error");
    busy(resetBtn, true, "Sending...");
    try { await A.resetPassword(email); } catch { /* same message either way */ }
    finally { busy(resetBtn, false); }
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
  const { profile, error } = await fetchProfileSafe(user.uid);
  if (error) {
    $("#loading").hidden = true;
    notice(msg, A.friendlyError(error), "error");
    return;
  }
  if (!profile) { location.href = "signup.html?complete=1"; return; }
  if (profile.status === "BLOCKED") { await A.logout(); location.href = "login.html?blocked=1"; return; }
  if (profile.status === "PENDING") { location.href = "pending.html"; return; }

  $("#loading").hidden = true; box.hidden = false;
  $("#pName").textContent = profile.fullName;
  const badge = $("#pStatus"); badge.textContent = profile.status; badge.className = "badge badge-" + profile.status;
  const type = { APPROVED: "success", PENDING: "warn", REJECTED: "error" }[profile.status] || "info";
  notice(msg, A.STATUS_MESSAGES[profile.status] || "", type);

  const pAvatarImg = $("#pAvatarImg"), pAvatarInitial = $("#pAvatarInitial");
  const pPhotoInput = $("#pPhotoInput"), pPhotoBtnText = $("#pPhotoBtnText"), pPhotoHint = $("#pPhotoHint");
  if (pAvatarInitial) pAvatarInitial.textContent = (profile.fullName || "?").trim().charAt(0).toUpperCase();
  const loadMemberPhoto = async path => {
    if (!path || !pAvatarImg) return;
    try {
      const { readProfilePhoto } = await import("./profile-photos.js");
      const blob = await readProfilePhoto(path);
      pAvatarImg.src = URL.createObjectURL(blob);
      pAvatarImg.hidden = false;
      if (pAvatarInitial) pAvatarInitial.hidden = true;
    } catch { /* fallback to initial */ }
  };
  if (profile.profilePhotoPath) {
    loadMemberPhoto(profile.profilePhotoPath);
  } else {
    if (pPhotoBtnText) pPhotoBtnText.textContent = "Upload Required Photo";
    if (pPhotoHint) pPhotoHint.textContent = "Profile photo missing — please upload a photo to complete your profile.";
  }
  pPhotoInput?.addEventListener("change", async ev => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      if (pPhotoBtnText) pPhotoBtnText.textContent = "Uploading...";
      const photoPath = await A.uploadProfilePhoto(user, file);
      const token = await user.getIdToken();
      await fetch("/api/account/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ fullName: profile.fullName, photoPath })
      });
      profile.profilePhotoPath = photoPath;
      if (pAvatarImg) {
        pAvatarImg.src = URL.createObjectURL(file);
        pAvatarImg.hidden = false;
        if (pAvatarInitial) pAvatarInitial.hidden = true;
      }
      if (pPhotoHint) pPhotoHint.textContent = "Profile photo updated.";
      notice(msg, "Profile photo updated successfully.", "success");
    } catch (err) {
      notice(msg, A.friendlyError(err), "error");
    } finally {
      if (pPhotoBtnText) pPhotoBtnText.textContent = "Update Profile Photo";
      ev.target.value = "";
    }
  });

  const fields = {
    dEmail: user.email, dMobile: A.formatMobile(profile.mobile) || "-",
    dCity: `${profile.cityName}, ${profile.province}, ${profile.country}`,
    dEmailVerified: user.emailVerified ? "Verified" : "Not verified yet",
    dJoined: profile.createdAt?.toDate ? profile.createdAt.toDate().toLocaleDateString() : "-"
  };
  for (const [id, v] of Object.entries(fields)) $("#" + id).textContent = v;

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
