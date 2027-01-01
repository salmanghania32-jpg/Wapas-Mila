// Page controllers for: index, signup, login, profile
import { auth, configured } from "./firebase-config.js";
import { firebaseAuthDiagnostic } from "./auth-diagnostics.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import * as A from "./auth.js?v=3";
import {
  COUNTRY,
  DISTRICT_DATA,
  PROVINCES,
  cityId as makeCityId,
  isAllPakistanEnabled,
  mergeAllPakistanCities
} from "./cities.js?v=2";
import {
  WELCOME_PHOTOS,
  fallbackWelcomeScene,
  getDailyWelcomeIndex,
  getDailyWelcomePhoto,
  loadDailyWelcomePhotos,
  welcomeSrcset
} from "./welcome-photos.js";
import { initLocationVpnGuard, refreshLocationVerification, triggerOneClickLocation, formatDetectedLocation, getCachedLocation, startLocationPermissionWatcher } from "./location-guard.js";
import { renderSupportThreadList } from "./support-composer.js";
import {
  safeNextTarget,
  resolveAuthPortal,
  isCommercePortal,
  buildAuthPageHref,
  resolvePostAuthRedirect,
  getAuthPortalConfig
} from "./auth-portal-logic.js";
import "./pwa.js";
import "./i18n.js";

const page = document.body.dataset.page;
const $ = (s, r = document) => r.querySelector(s);

// ---------- small UI helpers ----------
function notice(el, msg, type = "info") { if (!el) return; el.className = "alert alert-" + type; el.textContent = msg; el.hidden = false; }
function busy(btn, on, text) {
  if (!btn) return;
  if (on) {
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = text || "Please wait...";
    btn.disabled = true;
  } else {
    if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
      delete btn.dataset.label;
    }
    btn.disabled = false;
  }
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

async function loadHomeContactMessages(user) {
  const wrap = $("#myContactMessagesWrap");
  if (!wrap || !user) return;
  try {
    const token = await user.getIdToken();
    const res = await fetch("/api/me/contact-messages", {
      headers: { Authorization: "Bearer " + token }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return;
    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (!messages.length) {
      wrap.hidden = true;
      wrap.replaceChildren();
      return;
    }
    wrap.hidden = false;
    const head = document.createElement("div");
    head.className = "wm-support-history-head";
    const h4 = document.createElement("h4");
    h4.textContent = "My Messages & Admin Replies";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn btn-outline btn-sm";
    refreshBtn.textContent = "Refresh";
    refreshBtn.addEventListener("click", () => loadHomeContactMessages(user));
    head.append(h4, refreshBtn);

    const list = document.createElement("div");
    list.className = "wm-support-thread-list";
    renderSupportThreadList(list, messages);
    wrap.replaceChildren(head, list);
  } catch { /* keep form usable */ }
}

function updateHomeAuthViews(user, profile, isAdm) {
  const sideLogin = $("#sideLoginLink");
  const sideSignup = $("#sideSignupLink");
  const sideLogout = $("#sideLogoutBtn");
  const guestHero = $("#heroGuestActions");
  const memberHero = $("#heroMemberStatus");
  const contactGate = $("#contactGuestGate");
  const contactForm = $("#contactForm");
  const mobileGuest = $("#mobilePortalGuest");
  const mobileMember = $("#mobilePortalMember");

  if (!user) {
    if (sideLogin) { sideLogin.href = "login.html"; sideLogin.querySelector("span").textContent = "Login"; }
    if (sideSignup) { sideSignup.hidden = false; sideSignup.href = "signup.html"; sideSignup.querySelector("span").textContent = "Create Account"; }
    if (sideLogout) sideLogout.hidden = true;
    if (guestHero) guestHero.hidden = false;
    if (memberHero) { memberHero.hidden = true; memberHero.replaceChildren(); }
    if (mobileGuest) mobileGuest.hidden = false;
    if (mobileMember) { mobileMember.hidden = true; mobileMember.replaceChildren(); }
    if (contactGate) contactGate.hidden = false;
    if (contactForm) contactForm.hidden = true;
    const myMsgsWrap = $("#myContactMessagesWrap");
    if (myMsgsWrap) { myMsgsWrap.hidden = true; myMsgsWrap.replaceChildren(); }
    syncHomeHubLauncher(null, null, false);
    updateWhatsAppWidget(null, null);
    return;
  }

  if (sideLogout) sideLogout.hidden = false;
  if (guestHero) guestHero.hidden = true;
  if (mobileGuest) mobileGuest.hidden = true;
  if (contactGate) contactGate.hidden = true;
  if (contactForm) contactForm.hidden = false;
  updateWhatsAppWidget(user, profile);
  loadHomeContactMessages(user);

  let title = "Signed in";
  let subtitle = user.email || "";
  let badgeClass = "badge-PENDING";
  let badgeLabel = "VERIFYING";
  let primaryHref = "pending.html";
  let primaryLabel = "Open Approval Status";

  if (isAdm && !profile) {
    title = "Signed in";
    subtitle = user.email || "";
    badgeClass = "badge-APPROVED";
    badgeLabel = "VERIFIED";
    primaryHref = "shops.html";
    primaryLabel = "Open Bazaar";
    if (sideLogin) sideLogin.hidden = true;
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
    primaryLabel = "User Workspace";
    if (sideLogin) { sideLogin.href = "workspace.html"; sideLogin.querySelector("span").textContent = "User Workspace"; }
    if (sideSignup) { sideSignup.hidden = true; }
  } else if (profile.status === "APPROVED") {
    title = `Verify Your Email, ${profile.fullName || "Member"}`;
    subtitle = "Your account is approved. Confirm your email address to unlock your account.";
    badgeClass = "badge-PENDING";
    badgeLabel = "VERIFY EMAIL";
    primaryHref = "profile.html";
    primaryLabel = "Verify Email & Continue";
    if (sideLogin) { sideLogin.href = "profile.html"; sideLogin.querySelector("span").textContent = "Verify Email"; }
    if (sideSignup) sideSignup.hidden = true;
  } else if (profile.status === "BLOCKED") {
    title = "Account Blocked — Appeal Available";
    subtitle = profile.blockReason || "Your account was blocked due to moderation warnings. Submit an appeal for Admin review.";
    badgeClass = "badge-BLOCKED";
    badgeLabel = "BLOCKED";
    primaryHref = "pending.html";
    primaryLabel = "Submit Appeal";
    if (sideLogin) { sideLogin.href = "pending.html"; sideLogin.querySelector("span").textContent = "Submit Appeal"; }
    if (sideSignup) { sideSignup.hidden = true; }
  } else if (profile.status === "REJECTED") {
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

  const renderMemberCardInto = container => {
    if (!container) return;
    container.hidden = false;
    container.replaceChildren();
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
    container.append(info, actions);
  };

  renderMemberCardInto(memberHero);
  renderMemberCardInto(mobileMember);
  syncHomeHubLauncher(user, profile, isAdm);
}

function syncHomeHubLauncher(user, profile, isAdm) {
  const launcher = $("#heroHubActions");
  const note = $("#heroHubNote");
  const isUnlocked = Boolean(user && (isAdm || (profile && profile.status === "APPROVED" && user.emailVerified)));
  if (launcher) {
    launcher.classList.add("is-unlocked");
    launcher.classList.remove("is-locked");
    launcher.querySelectorAll(".wm-hub-cta").forEach(cta => {
      const nextText = isUnlocked ? cta.dataset.ctaOpen : (cta.dataset.ctaLocked || cta.dataset.ctaOpen);
      if (nextText) cta.textContent = nextText;
    });
  }
  if (note) {
    if (!user) {
      note.textContent = "Browse items, shops & prices freely — sign in only to post, chat, order, or open your shop.";
    } else if (isUnlocked) {
      note.textContent = "Unlocked — tap any card above to open its portal menu.";
    } else if (!profile) {
      note.textContent = "Browse freely — complete your profile when you want to post, chat, or open a shop.";
    } else if (profile.status === "APPROVED" && !user.emailVerified) {
      note.textContent = "Browse freely — verify your email to post, chat, order, or open a shop.";
    } else if (profile.status === "PENDING") {
      note.textContent = "Browse freely while your account awaits approval for posting and shops.";
    } else {
      note.textContent = "Tap any card above to browse or check your account status.";
    }
  }
  if (isUnlocked) {
    const gate = $("#authGateDialog");
    if (gate && gate.open && typeof gate.close === "function") gate.close();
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
  const isAuthPage = page === "login" || page === "signup";
  if (nav) {
    nav.innerHTML = "";
    const activeMap = {
      home: "index.html",
      about: "about.html",
      contact: "contact.html",
      lostfound: "lost-found.html",
      shops: "shops.html",
      "shop-manager": "shop-manager.html",
      heroes: "heroes.html",
      community: "community.html",
      profile: "profile.html"
    };
    const link = (text, href, cls) => {
      const a = document.createElement("a");
      a.textContent = text;
      a.href = href;
      if (cls) a.className = cls;
      if (!cls && activeMap[page] === href) a.setAttribute("aria-current", "page");
      nav.appendChild(a);
    };
    if (isAuthPage) {
      const { portal, nextTarget } = getCurrentAuthPortal();
      const cfg = getAuthPortalConfig(portal, nextTarget);
      cfg.navLinks.forEach(item => link(item.label, item.href));
    } else {
      link("Home", "index.html");
      link("About", "about.html");
      link("Contact", "contact.html");
      link("Lost & Found", "lost-found.html");
      link("Bazaar", "shops.html");
      link("My Shop", "shop-manager.html");
    }
    if (user) {
      const b = document.createElement("button");
      b.className = "btn btn-outline btn-sm"; b.textContent = "Logout";
      b.onclick = async () => { await A.logout(); location.href = "index.html"; };
      nav.appendChild(b);
    } else if (!isAuthPage) {
      link("Log In", "login.html", "btn btn-ghost btn-sm");
      link("Sign Up Free →", "signup.html", "btn btn-primary btn-sm");
    }
  }
  if (!user) {
    currentAuthProfile = null;
    currentIsAdmin = false;
    A.clearSessionUserHint();
    window.WapasMilaIntro?.setName?.("");
    if (page === "home" || page === "contact") updateHomeAuthViews(null, null, false);
    return;
  }
  A.saveSessionUserHint(user);
  Promise.all([fetchProfileSafe(user.uid), user.getIdTokenResult().catch(() => ({ claims: {} }))]).then(([{ profile: p, error }, tok]) => {
    if (currentAuthUser?.uid !== user.uid) return;
    const claims = tok?.claims || {};
    const isAdm = (p && ADMIN_ROLES.has(String(p.role || "").toLowerCase()))
      || claims.superAdmin === true || claims.admin === true
      || (user.emailVerified && String(user.email || "").toLowerCase() === ADMIN_EMAIL);
    currentAuthProfile = p;
    currentIsAdmin = isAdm;
    const displayWho = p?.fullName || user.displayName || "";
    A.saveSessionUserHint(user, p);
    window.WapasMilaIntro?.setName?.(displayWho);
    if (error && !isAdm) {
      if (page === "home" || page === "contact") updateHomeAuthViews(user, null, false);
      return;
    }
    if (nav) {
      nav.querySelectorAll('[data-nav-workspace="1"]').forEach(el => el.remove());
      let linkText = "";
      let linkHref = "";
      if (p && p.status === "APPROVED" && user.emailVerified) {
        linkText = "User Workspace";
        linkHref = "workspace.html";
      } else if (p && p.status === "PENDING") {
        linkText = "Approval Status";
        linkHref = "pending.html";
      }
      if (linkText && linkHref) {
        const dashLink = document.createElement("a");
        dashLink.textContent = linkText;
        dashLink.href = linkHref;
        dashLink.dataset.navWorkspace = "1";
        if (page === "profile" && linkHref === "workspace.html") dashLink.setAttribute("aria-current", "page");
        const insertBefore = nav.querySelector(":scope > .btn") || nav.querySelector(":scope > .nav-extras");
        if (insertBefore) nav.insertBefore(dashLink, insertBefore);
        else nav.appendChild(dashLink);
      }
    }
    if (page === "home" || page === "contact") updateHomeAuthViews(user, p, isAdm);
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
function getCurrentAuthPortal() {
  const q = new URLSearchParams(location.search);
  const nextTarget = safeNextTarget(q.get("next"));
  return {
    portal: resolveAuthPortal(nextTarget, q.get("portal")),
    nextTarget
  };
}

function applyAuthPortalChrome(authPage) {
  const { portal, nextTarget } = getCurrentAuthPortal();
  const cfg = getAuthPortalConfig(portal, nextTarget);
  const mode = authPage === "signup" ? cfg.signup : cfg.login;
  document.body.dataset.authPortal = cfg.portal;
  document.title = mode.documentTitle;

  const brandLink = document.querySelector("header.nav .brand");
  if (brandLink) {
    brandLink.href = cfg.isCommerce ? cfg.backHref : "lost-found.html";
    const labelSpan = brandLink.querySelector("span:last-child");
    if (labelSpan) {
      labelSpan.textContent = cfg.brandSub === "Lost & Found" ? "Wapas Mila" : `Wapas Mila · ${cfg.brandSub}`;
    }
  }

  const navLinks = $("#navLinks");
  if (navLinks) {
    navLinks.replaceChildren(
      ...cfg.navLinks.map(item => {
        const a = document.createElement("a");
        a.href = item.href;
        a.textContent = item.label;
        return a;
      })
    );
  }

  const backLink = $(".auth-back");
  if (backLink) {
    backLink.href = cfg.backHref;
    backLink.textContent = cfg.backLabel;
  }
  if ($("#authAsideEyebrow")) $("#authAsideEyebrow").textContent = mode.asideEyebrow;
  if ($("#authAsideHeading")) $("#authAsideHeading").innerHTML = mode.asideHeadingHtml;
  if ($("#authAsideDesc")) $("#authAsideDesc").textContent = mode.asideDesc;
  if ($("#authAsideFoot")) $("#authAsideFoot").textContent = mode.asideFoot;

  const photoBox = $("#authAsidePhoto");
  const commerceCard = $("#authCommerceCard");
  if (cfg.isCommerce) {
    if (photoBox) photoBox.hidden = true;
    if (commerceCard) {
      const kicker = document.createElement("span");
      kicker.className = "auth-cc-kicker";
      kicker.textContent = cfg.showcaseKicker;
      const title = document.createElement("h3");
      title.textContent = cfg.showcaseTitle;
      const sub = document.createElement("p");
      sub.textContent = cfg.showcaseSub;
      const list = document.createElement("ul");
      list.className = "auth-cc-list";
      cfg.showcasePoints.forEach(pt => {
        const li = document.createElement("li");
        const dot = document.createElement("span");
        dot.className = "auth-cc-check";
        dot.setAttribute("aria-hidden", "true");
        dot.textContent = "✓";
        const txt = document.createElement("span");
        txt.textContent = pt;
        li.append(dot, txt);
        list.append(li);
      });
      commerceCard.replaceChildren(kicker, title, sub, list);
      commerceCard.hidden = false;
    }
  } else {
    if (photoBox) photoBox.hidden = false;
    if (commerceCard) commerceCard.hidden = true;
  }

  const tagsEl = $("#authPortalTags");
  if (tagsEl) tagsEl.hidden = cfg.isCommerce;

  if (authPage === "signup") {
    if ($("#signupKicker")) $("#signupKicker").textContent = mode.kicker;
    if ($("#pageTitle")) $("#pageTitle").textContent = mode.title;
    if ($("#pageSub")) $("#pageSub").textContent = mode.sub;
  } else {
    if ($("#loginKicker")) $("#loginKicker").textContent = mode.kicker;
    if ($("#loginTitle")) $("#loginTitle").textContent = mode.title;
    if ($("#loginSub")) $("#loginSub").textContent = mode.sub;
  }

  const stepsEl = $(authPage === "signup" ? "#signupSteps" : "#loginSteps");
  if (stepsEl && Array.isArray(mode.steps)) {
    stepsEl.replaceChildren(
      ...mode.steps.map((label, idx) => {
        const li = document.createElement("li");
        if (idx === 0) li.className = "is-active";
        const num = document.createElement("span");
        num.textContent = String(idx + 1);
        const strong = document.createElement("strong");
        strong.textContent = label;
        li.append(num, strong);
        return li;
      })
    );
  }

  const submitBtn = $("#submitBtn");
  if (submitBtn && mode.submitText) {
    const arrow = document.createElement("span");
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "→";
    submitBtn.replaceChildren(document.createTextNode(mode.submitText + " "), arrow);
    delete submitBtn.dataset.label;
  }

  const switchWrap = $("#authSwitchText");
  if (switchWrap) {
    const targetAuth = authPage === "signup" ? "login" : "signup";
    const link = document.createElement("a");
    link.id = authPage === "signup" ? "signupLoginLink" : "loginSignupLink";
    link.href = buildAuthPageHref(targetAuth, nextTarget, cfg.portal);
    link.textContent = mode.switchLabel;
    switchWrap.replaceChildren(document.createTextNode(mode.switchPrefix + " "), link);
  }

  const footerMain = document.querySelector(".site-footer .footer-main");
  if (footerMain) {
    const about = document.createElement("div");
    about.className = "footer-about";
    const fBrand = document.createElement("a");
    fBrand.className = "brand footer-brand";
    fBrand.href = cfg.isCommerce ? cfg.backHref : "lost-found.html";
    const ring = document.createElement("span");
    ring.className = "wm-logo-ring wm-logo-ring-dark";
    const img = document.createElement("img");
    img.src = "/assets/icon-96.png?v=2028";
    img.referrerPolicy = "no-referrer";
    img.alt = "";
    img.width = 38;
    img.height = 38;
    ring.append(img);
    const fName = document.createElement("span");
    fName.textContent = cfg.footerTitle;
    fBrand.append(ring, fName);
    const fDesc = document.createElement("p");
    fDesc.textContent = cfg.footerDesc;
    about.append(fBrand, fDesc);

    const makeCol = (heading, links) => {
      const col = document.createElement("div");
      col.className = "footer-col";
      const h4 = document.createElement("h4");
      h4.textContent = heading;
      col.append(h4);
      links.forEach(item => {
        const a = document.createElement("a");
        a.href = item.href;
        a.textContent = item.label;
        col.append(a);
      });
      return col;
    };

    footerMain.replaceChildren(
      about,
      makeCol(cfg.footerCol1Title, cfg.footerCol1Links),
      makeCol(cfg.footerCol2Title, cfg.footerCol2Links)
    );
  }

  const footerBottom = document.querySelector(".site-footer .footer-bottom");
  if (footerBottom) {
    const rightSpan = footerBottom.querySelector("span:last-child");
    if (rightSpan) rightSpan.textContent = cfg.footerTagline;
  }

  return { portal: cfg.portal, nextTarget, cfg, mode };
}

async function afterLogin(user, msgEl, options = {}) {
  let { profile, error } = await fetchProfileSafe(user.uid);
  if (error) {
    notice(msgEl, A.friendlyError(error), "error");
    return;
  }
  if (!profile) {
    try {
      profile = await A.getProfile(user.uid, { force: true });
    } catch {
      profile = null;
    }
  }
  const { portal, nextTarget } = getCurrentAuthPortal();
  if (!profile) {
    if (String(user.email || "").toLowerCase() === ADMIN_EMAIL || await isAdminAccount(user, null)) {
      location.replace("index.html");
      return;
    }
    const avail = user.email
      ? await A.checkRegistrationAvailability({ email: user.email }).catch(() => null)
      : null;
    if (avail && avail.emailAvailable === false) {
      // Account already exists — retry profile lookup once (triggers server relink for verified emails).
      profile = await A.getProfile(user.uid, { force: true }).catch(() => null);
      if (!profile) {
        if (isCommercePortal(portal) && nextTarget) {
          location.replace(nextTarget);
          return;
        }
        if (user.emailVerified) {
          location.replace(nextTarget || "workspace.html");
          return;
        }
        location.replace("verify-email.html");
        return;
      }
    }
    if (!profile) {
      if (!options.fromSignup) {
        if (avail && avail.emailAvailable === true) {
          notice(msgEl, "No Wapas Mila account was found for this email. Click 'Create an account' to sign up first.", "error");
          await A.logout().catch(() => {});
          return;
        }
        if (isCommercePortal(portal) && nextTarget) {
          location.replace(nextTarget);
          return;
        }
        if (user.emailVerified) {
          location.replace(nextTarget || "workspace.html");
          return;
        }
        notice(msgEl, "Could not verify your account right now. Please try logging in again.", "error");
        return;
      }
      const completeHref = isCommercePortal(portal)
        ? `signup.html?complete=1&next=${encodeURIComponent(nextTarget || (portal === "shop" ? "shop-manager.html" : portal === "bazaar" ? "shops.html" : "partners.html"))}&portal=${encodeURIComponent(portal)}`
        : "signup.html?complete=1";
      location.replace(completeHref);
      return;
    }
  }
  if (profile.status === "BLOCKED") {
    location.replace("pending.html");
    return;
  }
  if (profile.status === "REJECTED") {
    const detail = profile.rejectionReason ? ` Reason: ${profile.rejectionReason}` : "";
    notice(msgEl, `${A.STATUS_MESSAGES[profile.status]}${detail}`, "error");
    await A.logout();
    return;
  }
  try {
    const who = profile.fullName || user.displayName || "";
    if (who) localStorage.setItem("wm_user_first_name", who);
    if (options.fromSignup && !isCommercePortal(portal)) {
      sessionStorage.setItem("wm_just_joined", "1");
      localStorage.setItem("wm_first_welcome_pending", "1");
    }
  } catch { /* ignore */ }
  let wantWelcome = Boolean(options.fromSignup);
  try { wantWelcome = wantWelcome || localStorage.getItem("wm_first_welcome_pending") === "1"; } catch { /* ignore */ }
  const target = resolvePostAuthRedirect({
    nextTarget,
    status: profile.status,
    emailVerified: Boolean(user.emailVerified),
    fromSignup: Boolean(options.fromSignup),
    wantWelcome
  });
  if (target) {
    location.replace(target);
  }
}
let authBusy = false;
const SOFT_GOOGLE_AUTH_CODES = new Set([
  "auth/popup-closed-by-user",
  "auth/cancelled-popup-request"
]);
const EXPECTED_GOOGLE_AUTH_CODES = new Set([
  "auth/unauthorized-domain",
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
  "auth/network-request-failed"
]);
async function googleLogin(msgEl, btn, options = {}) {
  if (authBusy) return;
  authBusy = true;
  try {
    busy(btn, true, "Connecting to Google...");
    const u = await A.loginWithGoogle();
    if (!u) return;
    await afterLogin(u, msgEl, { fromSignup: page === "signup", ...options });
  }
  catch (e) {
    const code = e?.code || "";
    if (SOFT_GOOGLE_AUTH_CODES.has(code)) {
      notice(msgEl, A.friendlyError(e), "info");
    } else if (EXPECTED_GOOGLE_AUTH_CODES.has(code)) {
      console.warn("[Wapas Mila] Google sign-in unavailable:", code, firebaseAuthDiagnostic(e).message);
      notice(msgEl, A.friendlyError(e), "warn");
    } else {
      console.error("[Wapas Mila] Google sign-in failed", firebaseAuthDiagnostic(e));
      notice(msgEl, A.friendlyError(e), "error");
    }
    if (msgEl && !msgEl.closest("dialog")) {
      msgEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }
  }
  finally { authBusy = false; busy(btn, false); }
}

// =====================================================================
// HOME
// =====================================================================
const DEMO_RECENT_ITEMS = [
  {
    id: "demo-wallet", isDemo: true, postType: "FOUND", category: "Wallet",
    title: "Demo: Brown Leather Wallet & Cardholder",
    description: "Found near Liberty Market bench. Private chat checks owner card clues safely before daytime handover.",
    cityName: "Lahore", province: "Punjab", eventDate: "Sample Listing",
    thumb: "assets/photos/hero-wallet-640.webp",
    thumbAlt: "Sample brown leather wallet showcase photo"
  },
  {
    id: "demo-keys", isDemo: true, postType: "LOST", category: "Keys",
    title: "Demo: House & Car Keys on Green Key Tag",
    description: "Misplaced near F-9 Park walking track. Finder receives instant match alerts for matching key descriptions.",
    cityName: "Islamabad", province: "ICT", eventDate: "Sample Listing",
    thumb: "assets/photos/lost-keys-640.webp",
    thumbAlt: "Sample silver keys with green leather key tag showcase photo"
  },
  {
    id: "demo-phone", isDemo: true, postType: "FOUND", category: "Mobile",
    title: "Demo: Smartphone Found on Park Bench",
    description: "Owner verifies lockscreen wallpaper and device clues privately in-app before pickup — zero phone numbers exposed.",
    cityName: "Karachi", province: "Sindh", eventDate: "Sample Listing",
    thumb: "assets/photos/found-smartphone-640.webp",
    thumbAlt: "Sample found smartphone showcase photo"
  }
];

const DEMO_RETURN_STORIES = [
  {
    id: "demo-return-1", isDemo: true, category: "Wallet",
    title: "Demo Return: Leather Wallet Reunited in Lahore",
    description: "Owner confirmed bank card initials in private chat and safely collected the wallet at Liberty Roundabout.",
    cityName: "Lahore", province: "Punjab", eventDate: "Sample Verified Return",
    thumb: "assets/photos/returning-wallet-640.webp",
    thumbAlt: "Sample safe daytime wallet return showcase photo"
  },
  {
    id: "demo-return-2", isDemo: true, category: "Bag",
    title: "Demo Return: Student Tote & Notebooks Returned",
    description: "Returned inside campus courtyard with full Admin moderation & 1 Hero Star awarded to the helper.",
    cityName: "Islamabad", province: "ICT", eventDate: "Sample Verified Return",
    thumb: "assets/photos/community-help-640.webp",
    thumbAlt: "Sample community bag handover showcase photo"
  },
  {
    id: "demo-return-3", isDemo: true, category: "Backpack",
    title: "Demo Return: Study Backpack & Charger Recovered",
    description: "Smart city & category alerts matched the lost post within hours for a safe public handover.",
    cityName: "Karachi", province: "Sindh", eventDate: "Sample Verified Return",
    thumb: "assets/photos/personal-bag-640.webp",
    thumbAlt: "Sample returned backpack and study items showcase photo"
  }
];

function renderShowcaseCards(container, items, { emptyText, isReturn = false, demoFallback = [], hideMedia = false }) {
  if (!container) return;
  container.replaceChildren();
  const list = Array.isArray(items) && items.length ? items : demoFallback;
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "showcase-empty";
    empty.textContent = emptyText;
    container.appendChild(empty);
    return;
  }
  const sorted = [...list].sort((a, b) => {
    const aTs = isReturn ? (a.verifiedAt || 0) : (a.publishedAt || 0);
    const bTs = isReturn ? (b.verifiedAt || 0) : (b.publishedAt || 0);
    return bTs - aTs;
  });
  sorted.forEach(item => {
    const card = document.createElement("article");
    card.className = `showcase-card${item.isDemo ? " is-demo" : ""}`;

    if (item.thumb && !hideMedia) {
      const media = document.createElement("div");
      media.className = "showcase-media";
      const img = document.createElement("img");
      img.src = item.thumb;
      img.alt = item.thumbAlt || item.title || "Community showcase photo";
      img.loading = "lazy";
      img.decoding = "async";
      media.appendChild(img);
      if (item.isDemo) {
        const tag = document.createElement("span");
        tag.className = "showcase-demo-pill";
        tag.textContent = isReturn ? "Sample Story" : "Demo Example";
        media.appendChild(tag);
      }
      card.appendChild(media);
    }

    const top = document.createElement("div");
    top.className = "showcase-card-top";
    const badge = document.createElement("span");
    badge.className = `showcase-badge ${isReturn ? "returned" : String(item.postType || "").toLowerCase()}`;
    badge.textContent = isReturn
      ? (item.isDemo ? "DEMO RETURN" : "RETURNED VERIFIED")
      : (item.isDemo ? `DEMO ${item.postType || "LISTING"}` : (item.postType === "FOUND" ? "FOUND" : "LOST"));
    const cat = document.createElement("span");
    cat.className = "showcase-cat";
    cat.textContent = item.category || "Item";
    top.append(badge, cat);

    const h3 = document.createElement("h3");
    h3.textContent = item.title || "Lost & Found Item";
    const desc = document.createElement("p");
    desc.textContent = (isReturn && !item.isDemo)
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
    if (item.isDemo) {
      const link = document.createElement("a");
      link.className = "showcase-link";
      link.href = isReturn ? "heroes.html" : `lost-found.html?category=${encodeURIComponent(item.category || "")}`;
      link.textContent = isReturn ? "Explore Hero Wall →" : "Try in Lost & Found Board →";
      card.appendChild(link);
    } else if (!isReturn && item.id) {
      const link = document.createElement("a");
      link.className = "showcase-link";
      link.href = `post.html?id=${encodeURIComponent(item.id)}`;
      link.textContent = "View item details →";
      card.appendChild(link);
    }
    container.appendChild(card);
  });
}

function initDailyHeroShowcase() {
  const img = $("#heroWelcomeImg");
  const prevBtn = $("#heroPhotoPrev");
  const nextBtn = $("#heroPhotoNext");
  const dotsWrap = $("#heroPhotoDots");
  const noteTitle = $("#heroNoteTitle");
  const noteSubtitle = $("#heroNoteSubtitle");
  const labelEl = $("#heroPhotoLabel");
  const captionEl = $("#heroPhotoCaption");
  const showcaseEl = $("#heroShowcase");
  if (!img || !WELCOME_PHOTOS.length) return;

  let dailyIndex = getDailyWelcomeIndex();
  let activeIndex = dailyIndex;
  let userNavigated = false;
  let lastUtcKey = globalThis.WM_WELCOME?.getDateKey?.() || new Date().toISOString().slice(0, 10);
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const preloadedUrls = new Set();

  const warmScene = (item, idx) => {
    if (!item) return Promise.resolve();
    const preferred = window.innerWidth <= 900 ? (item.src640 || item.src) : item.src;
    if (preloadedUrls.has(preferred)) return Promise.resolve();
    return new Promise(resolve => {
      const loader = new Image();
      loader.referrerPolicy = "no-referrer";
      loader.onload = () => { preloadedUrls.add(preferred); resolve(); };
      loader.onerror = () => {
        if (item.source && item.source !== "local-fallback") {
          const fb = fallbackWelcomeScene(idx);
          if (fb) preloadedUrls.add(window.innerWidth <= 900 ? (fb.src640 || fb.src) : fb.src);
        }
        resolve();
      };
      loader.srcset = welcomeSrcset(item);
      loader.sizes = "(max-width: 900px) 94vw, 600px";
      loader.src = preferred;
    });
  };

  const renderDots = () => {
    if (!dotsWrap) return;
    dotsWrap.replaceChildren();
    WELCOME_PHOTOS.forEach((photo, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "hero-slide-dot";
      dot.setAttribute("role", "tab");
      dot.setAttribute("aria-selected", idx === activeIndex ? "true" : "false");
      dot.setAttribute("aria-label", `Scene ${idx + 1}: ${photo.title}`);
      dot.addEventListener("click", () => {
        userNavigated = true;
        showScene(idx);
      });
      dotsWrap.appendChild(dot);
    });
  };

  let swapSeq = 0;
  let swapTimer = null;
  const applyTextAndImage = (idx, item) => {
    if (!item) return;
    if (dotsWrap) {
      dotsWrap.querySelectorAll(".hero-slide-dot").forEach((dot, i) => {
        dot.setAttribute("aria-selected", i === idx ? "true" : "false");
      });
    }
    if (labelEl) {
      labelEl.textContent = idx === dailyIndex
        ? "Today’s Welcome Scene"
        : `Welcome Scene ${idx + 1} of ${WELCOME_PHOTOS.length}`;
    }
    if (noteTitle) noteTitle.textContent = item.title;
    if (noteSubtitle) noteSubtitle.textContent = item.subtitle;
    if (captionEl) captionEl.textContent = `Daily Spotlight: ${item.title} — ${item.subtitle}.`;

    const srcset = welcomeSrcset(item);
    const targetSrc = window.innerWidth <= 900 ? (item.src640 || item.src) : item.src;
    const nextKey = `${idx}|${item.src}`;
    if (img.dataset.sceneKey !== nextKey) {
      img.srcset = srcset;
      img.sizes = "(max-width: 900px) 94vw, 600px";
      img.src = targetSrc;
      img.alt = item.alt;
      img.dataset.sceneKey = nextKey;
    }
  };

  img.addEventListener("error", () => {
    const current = WELCOME_PHOTOS[activeIndex];
    if (current && current.source !== "local-fallback") {
      const fb = fallbackWelcomeScene(activeIndex);
      if (fb) applyTextAndImage(activeIndex, fb);
    }
  });

  const showScene = (idx, immediate = false) => {
    activeIndex = ((idx % WELCOME_PHOTOS.length) + WELCOME_PHOTOS.length) % WELCOME_PHOTOS.length;
    const item = WELCOME_PHOTOS[activeIndex];
    const seq = ++swapSeq;

    if (immediate || reducedMotion) {
      applyTextAndImage(activeIndex, item);
      return;
    }
    clearTimeout(swapTimer);
    warmScene(item, activeIndex).then(() => {
      if (seq !== swapSeq) return;
      const verifiedItem = WELCOME_PHOTOS[activeIndex];
      img.classList.add("is-fading");
      swapTimer = setTimeout(() => {
        if (seq !== swapSeq) return;
        applyTextAndImage(activeIndex, verifiedItem);
        requestAnimationFrame(() => img.classList.remove("is-fading"));
      }, 140);
    });
  };

  const scheduleWarmRemaining = () => {
    const run = () => {
      WELCOME_PHOTOS.forEach((item, idx) => {
        if (idx !== activeIndex) warmScene(item, idx);
      });
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1500 });
    else setTimeout(run, 350);
  };

  renderDots();
  applyTextAndImage(activeIndex, WELCOME_PHOTOS[activeIndex]);

  if (img.complete) scheduleWarmRemaining();
  else img.addEventListener("load", scheduleWarmRemaining, { once: true });

  const hydrateOnlinePhotos = (force = false) => {
    loadDailyWelcomePhotos({ force }).then(result => {
      if (!result?.updated) return;
      dailyIndex = getDailyWelcomeIndex();
      if (!userNavigated) activeIndex = dailyIndex;
      renderDots();
      showScene(activeIndex, reducedMotion);
      scheduleWarmRemaining();
    });
  };
  hydrateOnlinePhotos(false);

  const syncIfNewDay = () => {
    const nowUtcKey = new Date().toISOString().slice(0, 10);
    if (nowUtcKey !== lastUtcKey) {
      lastUtcKey = nowUtcKey;
      hydrateOnlinePhotos(true);
      return;
    }
    const nextDaily = getDailyWelcomeIndex();
    if (nextDaily !== dailyIndex) {
      dailyIndex = nextDaily;
      if (!userNavigated) showScene(dailyIndex, true);
    }
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncIfNewDay(); });

  prevBtn?.addEventListener("click", () => {
    userNavigated = true;
    showScene(activeIndex - 1);
  });
  nextBtn?.addEventListener("click", () => {
    userNavigated = true;
    showScene(activeIndex + 1);
  });

  if (!reducedMotion) {
    let paused = false;
    showcaseEl?.addEventListener("mouseenter", () => { paused = true; });
    showcaseEl?.addEventListener("mouseleave", () => { paused = false; });
    showcaseEl?.addEventListener("focusin", () => { paused = true; });
    showcaseEl?.addEventListener("focusout", () => { paused = false; });
    setInterval(() => {
      syncIfNewDay();
      if (!paused && !document.hidden) showScene(activeIndex + 1);
    }, 6500);
  }
}

function initDailyAuthPhoto() {
  const img = $("#authWelcomeImg");
  if (!img) return;
  let currentIdx = getDailyWelcomeIndex();
  const apply = () => {
    currentIdx = getDailyWelcomeIndex();
    const daily = WELCOME_PHOTOS[currentIdx] || getDailyWelcomePhoto();
    if (!daily) return;
    const titleEl = $("#authPhotoTitle");
    const subtitleEl = $("#authPhotoSubtitle");
    const key = `${currentIdx}|${daily.src}`;
    if (img.dataset.sceneKey !== key) {
      img.srcset = welcomeSrcset(daily);
      img.sizes = "(max-width: 900px) 100vw, 520px";
      img.src = window.innerWidth <= 900 ? (daily.src640 || daily.src) : daily.src;
      img.alt = daily.alt;
      img.dataset.sceneKey = key;
    }
    if (titleEl) titleEl.textContent = daily.title;
    if (subtitleEl) subtitleEl.textContent = daily.subtitle;
  };
  img.addEventListener("error", () => {
    const current = WELCOME_PHOTOS[currentIdx];
    if (current && current.source !== "local-fallback") {
      if (fallbackWelcomeScene(currentIdx)) apply();
    }
  });
  const refresh = (force = false) => {
    apply();
    loadDailyWelcomePhotos({ force }).then(result => {
      if (!result?.updated) return;
      const idx = getDailyWelcomeIndex();
      const target = WELCOME_PHOTOS[idx];
      if (!target) return;
      const loader = new Image();
      loader.referrerPolicy = "no-referrer";
      loader.onload = () => apply();
      loader.onerror = () => { fallbackWelcomeScene(idx); apply(); };
      loader.srcset = welcomeSrcset(target);
      loader.sizes = "(max-width: 900px) 100vw, 520px";
      loader.src = window.innerWidth <= 900 ? (target.src640 || target.src) : target.src;
    });
  };
  refresh(false);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(false); });
}

function initScrollReveal() {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || !("IntersectionObserver" in window)) return;
  const targets = document.querySelectorAll(".step-card, .feature-card, .item-card, .split");
  if (!targets.length) return;
  document.documentElement.classList.add("reveal-ready");
  const io = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add("is-revealed");
        io.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12, rootMargin: "0px 0px -24px 0px" });

  targets.forEach(el => {
    el.setAttribute("data-reveal", "1");
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) el.classList.add("is-revealed");
    else io.observe(el);
  });
}

async function initHome() {
  initDailyHeroShowcase();
  initScrollReveal();
  initLocationVpnGuard({ requireLocation: false }).catch(() => {});

  const HUB_MAP = {
    lf: { dialogId: "lostFoundHubDialog", title: "Lost, Found & Theft Hub", next: "lost-found.html" },
    buy: { dialogId: "buyersHubDialog", title: "Buy Anything", next: "shops.html?view=products" },
    shops: { dialogId: "shopsHubDialog", title: "Shops & Partners Hub", next: "partners.html" }
  };

  const openModalDialog = dialog => {
    if (!dialog) return;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  };

  const closeModalDialog = dialog => {
    if (!dialog) return;
    if (typeof dialog.close === "function") {
      if (dialog.open) dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  };

  const openAuthGateForHub = hub => {
    const gate = $("#authGateDialog");
    if (!gate) {
      location.href = `login.html?next=${encodeURIComponent(hub?.next || "lost-found.html")}`;
      return;
    }
    const titleEl = $("#authGateTitle");
    const subEl = $("#authGateSub");
    const msgEl = $("#authGateMsg");
    const loginLink = $("#authGateLoginLink");
    const signupLink = $("#authGateSignupLink");
    if (titleEl) titleEl.textContent = `Create an account to open ${hub?.title || "this section"}`;
    if (subEl) subEl.textContent = "Create your free Wapas Mila account or log in to unlock Bazaar, My Shop, and Lost & Found.";
    if (msgEl) { msgEl.hidden = true; msgEl.textContent = ""; }
    const nextTarget = encodeURIComponent(hub?.next || "lost-found.html");
    if (loginLink) loginLink.href = `login.html?next=${nextTarget}`;
    if (signupLink) signupLink.href = `signup.html?next=${nextTarget}`;
    openModalDialog(gate);
  };

  document.querySelectorAll(".wm-hub-dialog").forEach(dialog => {
    if (dialog.dataset.hubBound) return;
    dialog.dataset.hubBound = "1";
    dialog.querySelectorAll("[data-hub-close]").forEach(btn => {
      btn.addEventListener("click", () => closeModalDialog(dialog));
    });
    dialog.addEventListener("click", event => {
      if (event.target === dialog) closeModalDialog(dialog);
    });
  });

  $("#authGateGoogleBtn")?.addEventListener("click", () => {
    googleLogin($("#authGateMsg") || $("#msg"), $("#authGateGoogleBtn"));
  });

  document.querySelectorAll("[data-hub-open]").forEach(btn => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.hubOpen;
      const hub = HUB_MAP[key];
      if (!hub) return;
      const targetDialog = document.getElementById(hub.dialogId);
      openModalDialog(targetDialog);
    });
  });

  const box = $("#cityList");
  const recentGrid = $("#recentItemsGrid");
  const storiesGrid = $("#returnStoriesGrid");
  const statsWrap = $("#homeShowcaseStats");

  const actionsBox = $("#heroOpenForActions");
  const statCitiesCard = $("#statCitiesCard");
  const mobilePortalLocation = $("#mobilePortalLocation");
  const dirDialog = $("#locationsDirectoryDialog");
  const dirSubtitle = $("#locDirSubtitle");
  const dirSearch = $("#locDirSearch");
  const dirTabs = $("#locDirTabs");
  const dirBody = $("#locDirBody");
  const dirCloseBtn = $("#locDirCloseBtn");

  let activeLocations = [];
  let dirSelectedRegion = "ALL";

  const makeArrowSvg = () => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M5 12h14M13 6l6 6-6 6");
    svg.appendChild(p);
    return svg;
  };

  const normalizeRegionLabel = loc => {
    const prov = String(loc?.province || "").trim();
    const kind = String(loc?.kind || "City").trim();
    if (/^universities$/i.test(prov) || (!prov && /university|campus|college/i.test(kind))) {
      return "Universities & Campuses";
    }
    if (/^islamabad capital territory$/i.test(prov)) return "Islamabad";
    if (/^azad jammu/i.test(prov)) return "Azad Kashmir";
    return prov || String(loc?.country || "Pakistan").trim() || "Pakistan";
  };

  const formatSingleLineLabel = loc => {
    const kind = String(loc?.kind || "City").trim();
    const prov = String(loc?.province || "").trim();
    const country = String(loc?.country || "Pakistan").trim() || "Pakistan";
    if (kind && kind !== "City") {
      const cleanProv = /^universities$/i.test(prov) ? "" : prov;
      return cleanProv ? `${loc.name} · ${kind} (${cleanProv}), ${country}` : `${loc.name} · ${kind}, ${country}`;
    }
    return prov ? `${loc.name} · ${prov}, ${country}` : `${loc.name}, ${country}`;
  };

  const formatDirectoryItemSub = loc => {
    const kind = String(loc?.kind || "City").trim();
    const prov = String(loc?.province || "").trim();
    const country = String(loc?.country || "Pakistan").trim() || "Pakistan";
    if (kind && kind !== "City") {
      if (!prov || /^universities$/i.test(prov)) return `${kind} · ${country}`;
      return `${kind} · ${prov}`;
    }
    return prov ? `${prov} · ${country}` : country;
  };

  const groupByRegion = list => {
    const map = new Map();
    list.forEach(loc => {
      const region = normalizeRegionLabel(loc);
      if (!map.has(region)) map.set(region, []);
      map.get(region).push(loc);
    });
    return [...map.entries()]
      .map(([region, items]) => ({
        region,
        items: [...items].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
      }))
      .sort((a, b) => (b.items.length - a.items.length) || a.region.localeCompare(b.region));
  };

  const renderDirectoryBody = () => {
    if (!dirBody || !dirTabs) return;
    const allGroups = groupByRegion(activeLocations);
    const q = String(dirSearch?.value || "").trim().toLowerCase();

    if (dirSubtitle) {
      dirSubtitle.textContent = `${activeLocations.length} enabled location${activeLocations.length === 1 ? "" : "s"} across ${allGroups.length} region${allGroups.length === 1 ? "" : "s"}.`;
    }

    dirTabs.replaceChildren();
    const makeTab = (key, label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "loc-dir-tab" + (dirSelectedRegion === key ? " active" : "");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(dirSelectedRegion === key));
      btn.textContent = label;
      btn.addEventListener("click", () => {
        dirSelectedRegion = key;
        renderDirectoryBody();
      });
      return btn;
    };
    dirTabs.appendChild(makeTab("ALL", `All (${activeLocations.length})`));
    allGroups.forEach(g => dirTabs.appendChild(makeTab(g.region, `${g.region} (${g.items.length})`)));

    dirBody.replaceChildren();
    const visibleGroups = allGroups
      .filter(g => dirSelectedRegion === "ALL" || g.region === dirSelectedRegion)
      .map(g => ({
        region: g.region,
        items: !q ? g.items : g.items.filter(loc =>
          [loc.name, loc.kind, loc.province, loc.country, g.region]
            .some(v => String(v || "").toLowerCase().includes(q))
        )
      }))
      .filter(g => g.items.length > 0);

    if (!visibleGroups.length) {
      const empty = document.createElement("p");
      empty.className = "loc-dir-empty";
      empty.textContent = q
        ? `No active locations matching "${dirSearch.value.trim()}".`
        : "No active locations available yet.";
      dirBody.appendChild(empty);
      return;
    }

    visibleGroups.forEach(g => {
      const groupEl = document.createElement("section");
      groupEl.className = "loc-dir-group";

      const head = document.createElement("div");
      head.className = "loc-dir-group-head";
      const h3 = document.createElement("h3");
      h3.textContent = g.region;
      const count = document.createElement("span");
      count.textContent = `${g.items.length} ${g.items.length === 1 ? "location" : "locations"}`;
      head.append(h3, count);

      const grid = document.createElement("div");
      grid.className = "loc-dir-grid";
      g.items.forEach(loc => {
        const a = document.createElement("a");
        a.className = "loc-dir-item";
        a.href = `lost-found.html?city=${encodeURIComponent(loc.name || "")}`;

        const info = document.createElement("div");
        info.className = "loc-dir-item-info";
        const nameEl = document.createElement("strong");
        nameEl.textContent = loc.name || "Location";
        const subEl = document.createElement("small");
        subEl.textContent = formatDirectoryItemSub(loc);
        info.append(nameEl, subEl);

        const arrow = makeArrowSvg();
        arrow.setAttribute("class", "loc-dir-item-arrow");
        a.append(info, arrow);
        grid.appendChild(a);
      });

      groupEl.append(head, grid);
      dirBody.appendChild(groupEl);
    });
  };

  const openLocationsDirectory = (region = "ALL") => {
    if (!dirDialog || !activeLocations.length) return;
    dirSelectedRegion = region || "ALL";
    if (dirSearch) dirSearch.value = "";
    renderDirectoryBody();
    if (typeof dirDialog.showModal === "function") {
      if (!dirDialog.open) dirDialog.showModal();
    } else {
      dirDialog.setAttribute("open", "");
    }
    dirSearch?.focus();
  };

  if (dirDialog && !dirDialog.dataset.bound) {
    dirDialog.dataset.bound = "1";
    dirCloseBtn?.addEventListener("click", () => dirDialog.close());
    dirDialog.addEventListener("click", e => {
      if (e.target === dirDialog) dirDialog.close();
    });
    dirSearch?.addEventListener("input", renderDirectoryBody);
  }

  const appendSep = parent => {
    const sep = document.createElement("span");
    sep.className = "open-for-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "·";
    parent.appendChild(sep);
  };

  const renderCities = cities => {
    activeLocations = Array.isArray(cities) ? cities : [];
    if (!box) return;
    box.replaceChildren();
    if (actionsBox) {
      actionsBox.replaceChildren();
      actionsBox.hidden = true;
    }
    if (statCitiesCard) {
      statCitiesCard.classList.remove("is-clickable");
      statCitiesCard.removeAttribute("role");
      statCitiesCard.removeAttribute("tabindex");
      statCitiesCard.onclick = null;
      statCitiesCard.onkeydown = null;
    }

    if (!activeLocations.length) {
      if (mobilePortalLocation) mobilePortalLocation.hidden = true;
      const span = document.createElement("span");
      span.className = "open-for-empty";
      span.textContent = "Opening across Pakistan soon";
      box.appendChild(span);
      return;
    }

    if (activeLocations.length === 1) {
      const c = activeLocations[0];
      const label = formatSingleLineLabel(c);
      if (mobilePortalLocation) {
        mobilePortalLocation.textContent = `Open for: ${label}`;
        mobilePortalLocation.hidden = false;
      }
      const link = document.createElement("a");
      link.className = "open-for-link";
      link.href = `lost-found.html?city=${encodeURIComponent(c.name || "")}`;
      link.textContent = label;
      box.appendChild(link);

      if (actionsBox) {
        const browse = document.createElement("a");
        browse.className = "open-for-dir-btn";
        browse.href = `lost-found.html?city=${encodeURIComponent(c.name || "")}`;
        browse.append("Browse Posts", makeArrowSvg());
        actionsBox.appendChild(browse);
        actionsBox.hidden = false;
      }
      return;
    }

    const groups = groupByRegion(activeLocations);
    const allPkRegions = ["Punjab", "Sindh", "Khyber Pakhtunkhwa", "Balochistan", "Islamabad", "Gilgit-Baltistan", "Azad Kashmir"];
    const regionSet = new Set(groups.map(g => g.region));
    const isAllPakistan = allPkRegions.every(r => regionSet.has(r));
    const hasDistrictRollup = groups.some(g => g.items.length >= 4) || activeLocations.length >= 4;

    if (isAllPakistan) {
      const pkCityCount = groups
        .filter(g => allPkRegions.includes(g.region))
        .reduce((sum, g) => sum + g.items.length, 0);
      const uniGroup = groups.find(g => g.region === "Universities & Campuses");

      const pkBtn = document.createElement("button");
      pkBtn.type = "button";
      pkBtn.className = "open-for-region";
      pkBtn.title = `Browse all ${pkCityCount} active Pakistani cities`;
      pkBtn.append("All Pakistan ", (() => {
        const s = document.createElement("small");
        s.textContent = `(${pkCityCount} cities · 7 regions)`;
        return s;
      })());
      pkBtn.addEventListener("click", () => openLocationsDirectory("ALL"));
      box.appendChild(pkBtn);

      if (uniGroup) {
        appendSep(box);
        const uBtn = document.createElement("button");
        uBtn.type = "button";
        uBtn.className = "open-for-region";
        uBtn.append("Universities & Campuses ", (() => {
          const s = document.createElement("small");
          s.textContent = `(${uniGroup.items.length})`;
          return s;
        })());
        uBtn.addEventListener("click", () => openLocationsDirectory(uniGroup.region));
        box.appendChild(uBtn);
      }

      if (mobilePortalLocation) {
        mobilePortalLocation.textContent = `Open for: All Pakistan (${activeLocations.length} locations)`;
        mobilePortalLocation.hidden = false;
      }
    } else if (!hasDistrictRollup) {
      activeLocations.forEach((loc, idx) => {
        if (idx > 0) appendSep(box);
        const a = document.createElement("a");
        a.className = "open-for-link";
        a.href = `lost-found.html?city=${encodeURIComponent(loc.name || "")}`;
        a.textContent = loc.kind && loc.kind !== "City" ? `${loc.name} (${loc.kind})` : loc.name;
        box.appendChild(a);
      });
      if (mobilePortalLocation) {
        mobilePortalLocation.textContent = `Open for: ${activeLocations.map(c => c.name).join(" · ")}`;
        mobilePortalLocation.hidden = false;
      }
    } else {
      const visibleGroups = groups.slice(0, 4);
      const hiddenCount = groups.length - visibleGroups.length;
      visibleGroups.forEach((g, idx) => {
        if (idx > 0) appendSep(box);
        if (g.items.length === 1 && groups.length <= 3) {
          const loc = g.items[0];
          const a = document.createElement("a");
          a.className = "open-for-link";
          a.href = `lost-found.html?city=${encodeURIComponent(loc.name || "")}`;
          a.textContent = loc.kind && loc.kind !== "City" ? `${loc.name} (${loc.kind})` : loc.name;
          box.appendChild(a);
        } else {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "open-for-region";
          btn.title = `View ${g.items.length} locations in ${g.region}`;
          const nameTxt = document.createTextNode(g.region + " ");
          const countEl = document.createElement("small");
          countEl.textContent = `(${g.items.length})`;
          btn.append(nameTxt, countEl);
          btn.addEventListener("click", () => openLocationsDirectory(g.region));
          box.appendChild(btn);
        }
      });
      if (hiddenCount > 0) {
        appendSep(box);
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "open-for-region";
        moreBtn.textContent = `+${hiddenCount} more`;
        moreBtn.addEventListener("click", () => openLocationsDirectory("ALL"));
        box.appendChild(moreBtn);
      }
      if (mobilePortalLocation) {
        const topSummary = groups.slice(0, 2).map(g => `${g.region} (${g.items.length})`).join(" · ");
        mobilePortalLocation.textContent = `Open for ${activeLocations.length} locations · ${topSummary}`;
        mobilePortalLocation.hidden = false;
      }
    }

    if (actionsBox) {
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.id = "openLocationsDirBtn";
      allBtn.className = "open-for-dir-btn";
      allBtn.textContent = `All ${activeLocations.length} Locations`;
      allBtn.appendChild(makeArrowSvg());
      allBtn.addEventListener("click", () => openLocationsDirectory("ALL"));
      actionsBox.appendChild(allBtn);
      actionsBox.hidden = false;
    }

    if (statCitiesCard) {
      statCitiesCard.classList.add("is-clickable");
      statCitiesCard.setAttribute("role", "button");
      statCitiesCard.setAttribute("tabindex", "0");
      statCitiesCard.title = "View all active locations";
      statCitiesCard.onclick = () => openLocationsDirectory("ALL");
      statCitiesCard.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openLocationsDirectory("ALL");
        }
      };
    }
  };

  let showcase = null;
  try {
    const r = await A.withTimeout(fetch("/api/home/showcase"), 4500, "");
    if (r && r.ok) showcase = await r.json();
  } catch { /* fall back to direct Firestore check */ }

  let displayCities = [];
  if (showcase && Array.isArray(showcase.cities) && showcase.cities.length) {
    displayCities = showcase.cities;
  } else {
    try {
      const loaded = (await A.loadCities()).filter(c => c.enabled);
      if (loaded.length) displayCities = loaded;
    } catch { /* keep empty until Admin configures & enables locations */ }
  }
  renderCities(displayCities);

  if (statsWrap) {
    let liveShops = 0;
    try {
      const sRes = await fetch("/api/public/shops", { headers: { Accept: "application/json" } });
      if (sRes.ok) {
        const sData = await sRes.json().catch(() => null);
        const list = Array.isArray(sData?.shops) ? sData.shops : (Array.isArray(sData) ? sData : []);
        liveShops = list.length;
      }
    } catch { /* ignore if offline or unavailable */ }

    const isReal = showcase && !showcase.unconfigured && showcase.stats;
    const realReturns = isReal ? Math.max(0, Number(showcase.stats.verifiedReturns || 0)) : 0;
    const realPosts = isReal ? Math.max(0, Number(showcase.stats.activePosts || 0)) : 0;

    const returnsCard = $("#statCardReturns");
    const shopsCard = $("#statCardShops");
    const postsCard = $("#statCardPosts");

    let shownCount = 0;
    if (realReturns > 0 && returnsCard && $("#statVerifiedReturns")) {
      $("#statVerifiedReturns").textContent = String(realReturns);
      if ($("#statLabelReturns")) $("#statLabelReturns").textContent = realReturns === 1 ? "Item Returned" : "Items Returned";
      returnsCard.hidden = false;
      shownCount++;
    } else if (returnsCard) {
      returnsCard.hidden = true;
    }

    if (liveShops > 0 && shopsCard && $("#statLiveShops")) {
      $("#statLiveShops").textContent = String(liveShops);
      if ($("#statLabelShops")) $("#statLabelShops").textContent = liveShops === 1 ? "Local Shop" : "Local Shops";
      shopsCard.hidden = false;
      shownCount++;
    } else if (shopsCard) {
      shopsCard.hidden = true;
    }

    if (realPosts > 0 && postsCard && $("#statActivePosts")) {
      $("#statActivePosts").textContent = String(realPosts);
      if ($("#statLabelPosts")) $("#statLabelPosts").textContent = realPosts === 1 ? "Active Listing" : "Active Listings";
      postsCard.hidden = false;
      shownCount++;
    } else if (postsCard) {
      postsCard.hidden = true;
    }

    statsWrap.hidden = shownCount === 0;
  }

  renderShowcaseCards(recentGrid, showcase?.recentItems || [], {
    emptyText: "No public posts published yet. Sign in with an approved account to report a lost or found item.",
    demoFallback: DEMO_RECENT_ITEMS,
    hideMedia: true
  });
  renderShowcaseCards(storiesGrid, showcase?.returnStories || [], {
    emptyText: "Verified return stories will appear here automatically once items are confirmed returned.",
    isReturn: true,
    demoFallback: DEMO_RETURN_STORIES,
    hideMedia: true
  });

  // Wire mobile header location pill cleanly to locations directory dialog
  const locPill = $("#homeLocPill");
  if (locPill) {
    locPill.addEventListener("click", () => {
      if (dirDialog) {
        if (typeof renderDirectoryBody === "function") renderDirectoryBody();
        openModalDialog(dirDialog);
      } else {
        location.href = "lost-found.html";
      }
    });
    const firstCity = displayCities[0];
    const cityLabel = currentAuthProfile?.cityName || firstCity?.name || "";
    const provLabel = currentAuthProfile?.province || firstCity?.province || "";
    if (cityLabel && $("#homeLocCity")) {
      $("#homeLocCity").textContent = cityLabel;
      if ($("#homeLocSub")) $("#homeLocSub").textContent = provLabel || "Pakistan";
      if ($("#homeBannerSub")) $("#homeBannerSub").textContent = `${cityLabel} ka apna bharosa wala bazaar`;
    }
  }

  // Populate compact Hero Wall strip from admin-approved verified returns only (no demo people)
  const hwList = $("#homeHeroWallList");
  const realStories = Array.isArray(showcase?.returnStories)
    ? showcase.returnStories.filter(s => s && !s.isDemo && (s.verified === true || s.status === "VERIFIED")).slice(0, 3)
    : [];
  if (hwList && realStories.length) {
    const ns = "http://www.w3.org/2000/svg";
    hwList.replaceChildren(...realStories.map(story => {
      const item = document.createElement("a");
      item.className = "wm-mh-hw-item";
      item.href = "heroes.html";
      const avatar = document.createElement("span");
      avatar.className = "wm-mh-hw-avatar";
      const nameText = String(story.helperName || story.cityName || "WM").trim();
      const initials = nameText.split(/\s+/).map(p => p.charAt(0)).join("").slice(0, 2).toUpperCase() || "WM";
      avatar.textContent = initials;
      const crown = document.createElementNS(ns, "svg");
      crown.setAttribute("viewBox", "0 0 24 24");
      crown.setAttribute("fill", "currentColor");
      crown.setAttribute("class", "wm-mh-hw-crown");
      crown.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", "m3 7 4.5 4L12 5l4.5 6L21 7l-1.5 11h-15Z");
      crown.appendChild(path);
      avatar.appendChild(crown);
      const name = document.createElement("strong");
      name.textContent = story.helperName || story.cityName || "Verified Hero";
      const sub = document.createElement("small");
      sub.textContent = story.category ? `${story.category} wapas ki` : "Item wapas kiya";
      item.append(avatar, name, sub);
      return item;
    }));
  }

  $("#googleBtn")?.addEventListener("click", () => googleLogin($("#msg"), $("#googleBtn")));
  $("#heroGoogleBtn")?.addEventListener("click", () => googleLogin($("#msg"), $("#heroGoogleBtn")));
  $("#mobileGoogleBtn")?.addEventListener("click", () => googleLogin($("#mobilePortalMsg") || $("#msg"), $("#mobileGoogleBtn")));
  $("#contactGoogleBtn")?.addEventListener("click", () => googleLogin($("#contactFormMsg") || $("#msg"), $("#contactGoogleBtn")));
  $("#sideLogoutBtn")?.addEventListener("click", async () => { await A.logout(); location.href = "index.html"; });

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
      notice(formMsg, "Message delivered to Salman Ghani's Admin Dashboard. Replies will appear below.", "success");
      loadHomeContactMessages(user);
    } catch (err) {
      notice(formMsg, err.message || "Could not send your message.", "error");
    } finally {
      busy(submitBtn, false);
    }
  });

  window.addEventListener("wm:support-sent", () => {
    if (currentAuthUser) loadHomeContactMessages(currentAuthUser);
  });

  (async function loadHomeLiveDeals() {
    const band = $("#homeDealsBand");
    const grid = $("#homeDealsGrid");
    if (!band || !grid) return;

    const makeCard = ({ href, title, imageUrl, price, originalPrice, discountPct }) => {
      const card = document.createElement("a");
      card.className = "wm-hd-card";
      card.href = href;

      const media = document.createElement("div");
      media.className = "wm-hd-media";
      if (discountPct >= 3) {
        const badge = document.createElement("span");
        badge.className = "wm-hd-off";
        badge.textContent = `-${Math.round(discountPct)}%`;
        media.appendChild(badge);
      }
      if (imageUrl) {
        const img = document.createElement("img");
        img.src = imageUrl;
        img.alt = title;
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => {
          img.remove();
          media.classList.add("is-empty");
        }, { once: true });
        media.appendChild(img);
      } else {
        media.classList.add("is-empty");
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.8");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("aria-hidden", "true");
        const p1 = document.createElementNS(ns, "path");
        p1.setAttribute("d", "M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z");
        const p2 = document.createElementNS(ns, "path");
        p2.setAttribute("d", "M3 6h18");
        const p3 = document.createElementNS(ns, "path");
        p3.setAttribute("d", "M16 10a4 4 0 0 1-8 0");
        svg.append(p1, p2, p3);
        media.appendChild(svg);
      }

      const body = document.createElement("div");
      body.className = "wm-hd-body";
      const h3 = document.createElement("h3");
      h3.className = "wm-hd-title";
      h3.textContent = title;

      const foot = document.createElement("div");
      foot.className = "wm-hd-foot";
      const prices = document.createElement("div");
      prices.className = "wm-hd-prices";
      const now = document.createElement("strong");
      now.textContent = `Rs ${Math.round(price).toLocaleString()}`;
      prices.appendChild(now);
      if (originalPrice > price) {
        const old = document.createElement("span");
        old.className = "wm-hd-old";
        old.textContent = `Rs ${Math.round(originalPrice).toLocaleString()}`;
        prices.appendChild(old);
      }

      const addBtn = document.createElement("span");
      addBtn.className = "wm-hd-add";
      addBtn.setAttribute("aria-hidden", "true");
      addBtn.textContent = "+";

      foot.append(prices, addBtn);
      body.append(h3, foot);
      card.append(media, body);
      return card;
    };

    const renderEmptyDeals = () => {
      const card = document.createElement("div");
      card.className = "wm-deals-empty-card";
      const copy = document.createElement("div");
      copy.className = "wm-deals-empty-copy";
      const badge = document.createElement("span");
      badge.className = "wm-deals-empty-badge";
      badge.textContent = "PAID DEALS · MAX 6";
      const h3 = document.createElement("h3");
      h3.textContent = "Yahan Apni Deal Lagao, Haftay Ke Sirf 500";
      const p = document.createElement("p");
      p.textContent = "1 Din Rs. 200 · 7 Din Rs. 500 — Easypaisa / JazzCash se payment aur Admin approval ke baad aap ki deal sab se upar show hogi.";
      copy.append(badge, h3, p);
      const actions = document.createElement("div");
      actions.className = "wm-deals-empty-actions";
      const cta = document.createElement("a");
      cta.className = "btn wm-buy-cta-btn";
      cta.href = "shop-manager.html#smDealsSection";
      cta.setAttribute("data-requires-auth", "1");
      cta.textContent = "Aaj Ki Deal Lagao →";
      const browse = document.createElement("a");
      browse.className = "btn btn-outline wm-deals-ghost-btn";
      browse.href = "shops.html?view=products";
      browse.textContent = "Bazaar Dekho";
      actions.append(cta, browse);
      card.append(copy, actions);
      grid.replaceChildren(card);
    };

    let expireTimer = 0;
    const renderActiveDeals = (allDeals) => {
      const nowMs = Date.now();
      const valid = allDeals
        .filter(deal => {
          if (!deal) return false;
          const endMs = Number(deal.expiresAt) || 0;
          if (endMs && endMs <= nowMs) return false;
          const price = Number(deal.dealPrice) || 0;
          const orig = Number(deal.originalPrice) || 0;
          const off = Number(deal.discountPct) || (orig > price && orig > 0 ? Math.round(((orig - price) / orig) * 100) : 0);
          const imgUrl = String(deal.imageUrl || deal.productImageUrl || "").trim();
          return Boolean(imgUrl) && off >= 10 && price > 0 && orig > price;
        })
        .slice(0, 6);

      if (!valid.length) {
        renderEmptyDeals();
      } else {
        grid.replaceChildren(...valid.map(deal => {
          const price = Number(deal.dealPrice) || 0;
          const orig = Number(deal.originalPrice) || 0;
          const off = Number(deal.discountPct) || Math.round(((orig - price) / orig) * 100);
          return makeCard({
            href: `shops.html?shop=${encodeURIComponent(deal.shopId || "")}#mktDealsSection`,
            title: deal.productTitle || deal.headline || "Special Deal",
            imageUrl: String(deal.imageUrl || deal.productImageUrl || "").trim(),
            price,
            originalPrice: orig,
            discountPct: off
          });
        }));
        const nextExpiry = Math.min(...valid.map(d => Number(d.expiresAt) || Infinity));
        if (Number.isFinite(nextExpiry) && nextExpiry > nowMs) {
          clearTimeout(expireTimer);
          expireTimer = setTimeout(() => renderActiveDeals(allDeals), Math.min(nextExpiry - nowMs + 500, 60 * 60 * 1000));
        }
      }
      band.hidden = false;
    };

    try {
      const dealsRes = await A.withTimeout(fetch("/api/public/deals"), 4500, "").catch(() => null);
      if (dealsRes && dealsRes.ok) {
        const data = await dealsRes.json().catch(() => ({}));
        const deals = Array.isArray(data.deals) ? data.deals : [];
        renderActiveDeals(deals);
      } else {
        renderEmptyDeals();
        band.hidden = false;
      }
    } catch {
      renderEmptyDeals();
      band.hidden = false;
    }
  })();
}

// =====================================================================
// SIGNUP (also used for "complete your profile" after Google login)
// =====================================================================
async function initSignup() {
  const portalCtx = applyAuthPortalChrome("signup");
  const isQuickCommerce = Boolean(portalCtx.cfg.isCommerce);
  if (!isQuickCommerce) initDailyAuthPhoto();
  if (!isQuickCommerce) {
    setTimeout(() => initLocationVpnGuard({ requireLocation: false }).catch(() => {}), 900);
  }
  const form = $("#signupForm"), msg = $("#msg"), submit = $("#submitBtn");
  const signupCard = document.querySelector(".signup-card");
  const completing = new URLSearchParams(location.search).get("complete") === "1";

  if (isQuickCommerce) {
    signupCard?.classList.add("is-quick-commerce");
    const photoField = $("#signupPhotoField");
    const confirmField = $("#signupConfirmField");
    const locWrap = $("#signupLocationWrap");
    if (photoField) photoField.hidden = true;
    if (confirmField) confirmField.hidden = true;
    if (locWrap) locWrap.hidden = true;
    ["#profilePhoto", "#confirm", "#country", "#province", "#district", "#city"].forEach(sel => {
      const el = $(sel);
      if (el) el.removeAttribute("required");
    });
    const fullNameLabel = document.querySelector('label[for="fullName"]');
    if (fullNameLabel) fullNameLabel.innerHTML = 'Poora Naam <small>(Full name)</small>';
    const mobileLabel = document.querySelector('label[for="mobile"]');
    if (mobileLabel) mobileLabel.textContent = "Mobile Number";
    const emailLabel = document.querySelector('label[for="email"]');
    if (emailLabel) emailLabel.textContent = "Gmail / Email";
    const pwLabel = document.querySelector('label[for="password"]');
    if (pwLabel) pwLabel.textContent = "Password";
    const googleBlock = $("#googleBlock");
    if (googleBlock && form && !completing) {
      googleBlock.classList.add("google-below-form");
      const dividerEl = googleBlock.querySelector(".divider");
      const divSpan = dividerEl?.querySelector("span");
      if (divSpan) divSpan.textContent = "ya Google account se karein (optional)";
      if (dividerEl) googleBlock.prepend(dividerEl);
      form.insertAdjacentElement("afterend", googleBlock);
    }
  }

  const countrySel = $("#country"), provSel = $("#province"), cityInput = $("#city"), districtInput = $("#district");
  const cityListEl = $("#signupCityList"), districtListEl = $("#signupDistrictList");
  let cities = [], districts = DISTRICT_DATA, settings = null, user = null;
  let allPakistanEnabled = true;
  let bootstrapVerified = false, bootstrapError = null;
  let signupInFlight = false;
  const cachedBootstrap = A.getSignupBootstrapCache();
  if (cachedBootstrap) {
    cities = cachedBootstrap.cities;
    districts = cachedBootstrap.districts || DISTRICT_DATA;
    settings = cachedBootstrap.settings;
    allPakistanEnabled = isAllPakistanEnabled(settings);
  }

  const redirectPromise = A.consumeGoogleRedirect().catch(() => null);

  const emailEl = $("#email"), emailHint = $("#emailHint");
  const mobileEl = $("#mobile"), mobileHint = $("#mobileHint");

  if (completing) {
    user = await authReady;
    if (!user) { location.replace(buildAuthPageHref("login", portalCtx.nextTarget, portalCtx.portal)); return; }
    const { profile: existingProfile, error } = await fetchProfileSafe(user.uid);
    if (error) {
      notice(msg, A.friendlyError(error), "error");
      return;
    }
    if (existingProfile) { await afterLogin(user, msg, { fromSignup: false }); return; }
    document.querySelectorAll(".pw-only").forEach(e => e.remove());
    const firstStepLabel = document.querySelector(".auth-flow-steps li:first-child strong");
    if (firstStepLabel) firstStepLabel.textContent = "Complete Profile";
    $("#pageTitle").textContent = "Complete your profile";
    $("#pageSub").textContent = isQuickCommerce
      ? "Google se login ho gaya! Bas apna Naam aur Mobile Number likhein aur aagay chalein."
      : "Signed in with Google. Add your profile picture, mobile number, country, province & city to enter your Pending Approval page.";
    emailEl.value = user.email || "";
    emailEl.readOnly = true;
    $("#fullName").value = user.displayName || "";
    if (emailHint) {
      emailHint.textContent = "Linked with your Google account above (one Wapas Mila account per Gmail).";
      emailHint.style.color = "#15803D";
    }
    const gBanner = $("#googleAccountBanner");
    if (gBanner) {
      const gName = $("#googleAccountName");
      const gEmail = $("#googleAccountEmail");
      const gInit = $("#googleAccountInitial");
      const gPhoto = $("#googleAccountPhoto");
      const gSwitch = $("#switchGoogleAccountBtn");
      if (gName) gName.textContent = user.displayName || "Google Account";
      if (gEmail) gEmail.textContent = user.email || "";
      if (gInit) gInit.textContent = (user.displayName || user.email || "G").trim().charAt(0).toUpperCase();
      if (gPhoto && user.photoURL) {
        gPhoto.src = user.photoURL;
        gPhoto.hidden = false;
        if (gInit) gInit.hidden = true;
        gPhoto.addEventListener("error", () => {
          gPhoto.hidden = true;
          if (gInit) gInit.hidden = false;
        }, { once: true });
      }
      gBanner.hidden = false;
      gSwitch?.addEventListener("click", async () => {
        busy(gSwitch, true, "Switching...");
        await A.logout().catch(() => {});
        location.replace("signup.html");
      });
    }
    $("#googleBlock").remove();
    submit.textContent = "Finish & Go to Pending Page →";

    if (user.email) {
      A.checkRegistrationAvailability({ email: user.email }).then(async avail => {
        if (!avail.emailAvailable) {
          // Re-check profile directly (server can relink verified-email profiles).
          const freshProfile = await A.getProfile(user.uid, { force: true }).catch(() => null);
          if (freshProfile) {
            await afterLogin(user, msg, { fromSignup: false });
            return;
          }
          // Account already exists on Wapas Mila; do not trap verified existing logins on Complete Profile.
          if (user.emailVerified) {
            location.replace("workspace.html");
            return;
          }
          emailEl.setAttribute("aria-invalid", "true");
          if (emailHint) {
            emailHint.textContent = "This Gmail address is already registered to a Wapas Mila account.";
            emailHint.style.color = "#B91C1C";
          }
          notice(msg, "This Gmail address already has a Wapas Mila account. Please log in to open your User Workspace (this page is only for creating a new account).", "error");
          let dupActions = $("#dupAccountActions");
          if (!dupActions && msg?.parentNode) {
            dupActions = document.createElement("div");
            dupActions.id = "dupAccountActions";
            dupActions.className = "auth-dup-actions";
            const wsBtn = document.createElement("a");
            wsBtn.className = "btn btn-sm";
            wsBtn.href = "workspace.html";
            wsBtn.textContent = "Open User Workspace →";
            const loginBtn = document.createElement("a");
            loginBtn.className = "btn btn-outline btn-sm";
            loginBtn.href = "login.html";
            loginBtn.textContent = "Go to Log in";
            const forgotBtn = document.createElement("a");
            forgotBtn.className = "btn btn-outline btn-sm";
            forgotBtn.href = "login.html?forgot=1";
            forgotBtn.textContent = "Reset Password";
            dupActions.append(wsBtn, loginBtn, forgotBtn);
            msg.insertAdjacentElement("afterend", dupActions);
          }
          submit.disabled = true;
        }
      });
    }
  } else {
    $("#googleBtn")?.addEventListener("click", () => googleLogin(msg, $("#googleBtn"), { fromSignup: true }));
    Promise.all([authReady, redirectPromise]).then(async ([signedIn, redirectUser]) => {
      if (!signedIn || authBusy || signupInFlight) return;
      const { profile: existingProfile, error } = await fetchProfileSafe(signedIn.uid);
      if (error) {
        notice(msg, A.friendlyError(error), "error");
        return;
      }
      if (existingProfile) {
        await afterLogin(signedIn, msg, { fromSignup: Boolean(redirectUser && redirectUser.uid === signedIn.uid) });
      } else if (redirectUser && redirectUser.uid === signedIn.uid && !(await isAdminAccount(signedIn, null))) {
        location.replace("signup.html?complete=1");
      }
    });
  }

  const quickSearchEl = $("#cityQuickSearch"), quickResultsEl = $("#cityQuickResults"), useDetectedBtn = $("#useDetectedCityBtn");
  let userManuallyPickedCity = false, detectedCityMatch = null;

  function findMatchingEnabledCity(name) {
    const clean = String(name || "").trim().toLowerCase();
    if (!clean) return null;
    const enabled = cities.filter(c => c.enabled);
    return enabled.find(c => c.name.toLowerCase() === clean)
      || enabled.find(c => clean.includes(c.name.toLowerCase()) || c.name.toLowerCase().includes(clean))
      || null;
  }

  function fillSuggestionLists() {
    const prov = provSel.value;
    if (districtListEl) {
      const distOpts = prov && Array.isArray(districts[prov])
        ? districts[prov]
        : [...new Set(Object.values(districts).flat())].sort((a, b) => a.localeCompare(b));
      districtListEl.replaceChildren(...distOpts.map(d => option(d, d)));
    }
    if (cityListEl) {
      const available = cities
        .filter(c => c.country === countrySel.value && (!prov || c.province === prov) && c.enabled)
        .sort((a, b) => a.name.localeCompare(b.name));
      const names = [...new Set(available.map(c => c.name))];
      cityListEl.replaceChildren(...names.map(n => option(n, n)));
    }
  }

  function selectCityRecord(cityRecord, markManual = true) {
    if (!cityRecord) return;
    if (markManual) userManuallyPickedCity = true;
    if (cityRecord.country) countrySel.value = cityRecord.country;
    fillProvinces(cityRecord.province);
    if (cityInput) cityInput.value = cityRecord.name || "";
    if (districtInput && !districtInput.value.trim()) {
      const provDistricts = districts[cityRecord.province] || [];
      const exactDist = provDistricts.find(d => d.toLowerCase() === String(cityRecord.name || "").toLowerCase());
      if (exactDist) districtInput.value = exactDist;
    }
  }

  function renderQuickCityMatches(showDefault = false) {
    if (!quickResultsEl || !quickSearchEl) return;
    const term = quickSearchEl.value.trim().toLowerCase();
    const enabled = cities.filter(c => c.enabled);
    if ((!enabled.length && !allPakistanEnabled) || (!term && !showDefault)) {
      quickResultsEl.hidden = true;
      quickResultsEl.replaceChildren();
      return;
    }
    const matches = (term
      ? enabled.filter(c => `${c.name} ${c.province} ${c.kind || ""}`.toLowerCase().includes(term))
      : enabled
    ).slice(0, 8);
    if (!matches.length) {
      quickResultsEl.hidden = false;
      const none = document.createElement("span");
      none.className = "signup-city-empty";
      none.textContent = allPakistanEnabled
        ? "Not in quick list — type your City & District directly below!"
        : "No enabled city matched your search.";
      quickResultsEl.replaceChildren(none);
      return;
    }
    quickResultsEl.hidden = false;
    quickResultsEl.replaceChildren(...matches.map(c => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = cityInput && cityInput.value.trim().toLowerCase() === c.name.toLowerCase() && provSel.value === c.province;
      btn.className = `signup-city-chip${isSelected ? " is-selected" : ""}`;
      btn.textContent = `${c.name} · ${c.province}`;
      btn.addEventListener("click", () => {
        selectCityRecord(c, true);
        quickSearchEl.value = c.name;
        quickResultsEl.hidden = true;
      });
      return btn;
    }));
  }

  const signupLocBtn = $("#signupOneClickLocBtn");
  const signupLocStatus = $("#signupOneClickLocStatus");
  let signupLocBusy = false;

  function setSignupLocStatus(text, color = "") {
    if (!signupLocStatus) return;
    signupLocStatus.textContent = text;
    signupLocStatus.style.color = color;
  }

  function syncDetectedCityOption(loc, { forceSelect = false } = {}) {
    if (!loc?.city && !loc?.district) return null;
    const match = findMatchingEnabledCity(loc.city);
    detectedCityMatch = match || (allPakistanEnabled && loc.city ? {
      id: makeCityId(COUNTRY, loc.province || provSel.value || "Punjab", loc.city),
      name: loc.city,
      district: loc.district || "",
      province: loc.province || provSel.value || "Punjab",
      country: COUNTRY,
      enabled: true
    } : null);
    if (useDetectedBtn) {
      if (detectedCityMatch) {
        useDetectedBtn.textContent = `Use Detected: ${detectedCityMatch.name}`;
        useDetectedBtn.hidden = false;
      } else {
        useDetectedBtn.hidden = true;
      }
    }
    if (detectedCityMatch && (forceSelect || (!userManuallyPickedCity && !cityInput?.value.trim()))) {
      if (detectedCityMatch.province) fillProvinces(detectedCityMatch.province);
      if (cityInput && loc.city) cityInput.value = detectedCityMatch.name;
      if (districtInput && (loc.district || detectedCityMatch.district)) {
        districtInput.value = loc.district || detectedCityMatch.district;
      }
      if (quickSearchEl && forceSelect) quickSearchEl.value = detectedCityMatch.name;
      if (quickResultsEl && forceSelect) quickResultsEl.hidden = true;
      setSignupLocStatus(`Location ON: ${formatDetectedLocation(loc)} — auto-filled.`, "#15803D");
    } else if (detectedCityMatch) {
      setSignupLocStatus(`Location ON: ${formatDetectedLocation(loc)} — tap "Use Detected: ${detectedCityMatch.name}" to switch.`, "#15803D");
    } else {
      setSignupLocStatus(`Location ON: ${formatDetectedLocation(loc)} — please enter an enabled city below.`, "#92400E");
    }
    return detectedCityMatch;
  }

  async function runSignupOneClickLocation({ fromWatcher = false } = {}) {
    if (signupLocBusy) return;
    signupLocBusy = true;
    const label = signupLocBtn?.querySelector("span");
    if (signupLocBtn) signupLocBtn.disabled = true;
    if (label && !fromWatcher) label.textContent = "Turning ON GPS...";
    setSignupLocStatus(fromWatcher ? "Location allowed! Auto-detecting your city..." : "Turning on GPS & detecting your city...", "#15803D");
    try {
      const res = await triggerOneClickLocation({
        requireLocation: false,
        allowDismiss: true,
        showPromptOnError: !fromWatcher,
        onUpdate: update => {
          if (update?.location) {
            syncDetectedCityOption(update.location, { forceSelect: !fromWatcher });
          } else if (update?.geoError && !fromWatcher) {
            setSignupLocStatus(
              update.geoError === "denied"
                ? "Browser mein Location Allow karein — Allow hotay hi auto-fill ho jayega."
                : "Phone GPS ON karein aur dobara click karein.",
              "#B91C1C"
            );
          }
        }
      });
      if (res?.location) {
        syncDetectedCityOption(res.location, { forceSelect: !fromWatcher });
      }
    } catch {
      if (!fromWatcher) setSignupLocStatus("Could not detect location right now. You can type your city & district below.", "#B91C1C");
    } finally {
      signupLocBusy = false;
      if (signupLocBtn) signupLocBtn.disabled = false;
      if (label) label.textContent = "Turn ON Location (1-Click)";
    }
  }

  signupLocBtn?.addEventListener("click", () => { runSignupOneClickLocation({ fromWatcher: false }); });
  startLocationPermissionWatcher(() => {
    if (!getCachedLocation()?.city && !cityInput?.value.trim()) {
      runSignupOneClickLocation({ fromWatcher: true });
    }
  });

  function fillProvinces(preferredProvince = provSel.value) {
    const inCountry = cities.filter(c => c.country === countrySel.value);
    const provSet = new Set([
      ...(countrySel.value === COUNTRY && allPakistanEnabled ? PROVINCES : []),
      ...inCountry.map(c => c.province)
    ].filter(Boolean));
    const provinces = [...provSet].sort((a, b) => a.localeCompare(b));
    if (!provinces.length) {
      provSel.replaceChildren(option("", "No locations opened by Admin yet", true));
      fillSuggestionLists();
      return;
    }
    provSel.replaceChildren(option("", "Select province / region"));
    provinces.forEach(p => provSel.appendChild(option(p, p)));
    if (provinces.includes(preferredProvince)) provSel.value = preferredProvince;
    else {
      const firstEnabled = inCountry.find(c => c.enabled);
      if (firstEnabled) provSel.value = firstEnabled.province;
      else if (provinces.includes("Punjab")) provSel.value = "Punjab";
    }
    fillSuggestionLists();
  }
  function applyBootstrap(data) {
    const selection = { country: countrySel.value, province: provSel.value };
    settings = data.settings;
    allPakistanEnabled = isAllPakistanEnabled(settings);
    districts = data.districts && typeof data.districts === "object" ? data.districts : DISTRICT_DATA;
    cities = mergeAllPakistanCities(Array.isArray(data.cities) ? data.cities : [], { ...settings, allPakistanEnabled });
    const openCountries = Object.entries(settings?.countries || { [COUNTRY]: true })
      .filter(([, enabled]) => enabled).map(([name]) => name);
    const countries = openCountries.length ? openCountries : [COUNTRY];
    countrySel.replaceChildren(...countries.map(country => option(country, country)));
    countrySel.value = countries.includes(selection.country) ? selection.country : countries[0];
    fillProvinces(selection.province);
    syncDetectedCityOption(getCachedLocation());
    if (quickSearchEl?.value.trim()) renderQuickCityMatches(false);
    const hint = $("#signupCityHint");
    const hasEnabled = cities.some(c => c.enabled);
    if (hint) {
      if (allPakistanEnabled) {
        hint.textContent = "All Pakistan is open — pick from suggestions or type your own City & District.";
      } else {
        hint.textContent = hasEnabled
          ? "Only currently enabled cities & universities can be selected."
          : "No cities or universities have been enabled yet. Please check back once locations are opened.";
      }
    }
    submit.disabled = settings?.registrationOpen === false;
    if (submit.disabled) notice(msg, "New registrations are temporarily closed by the Admin.", "warn");
  }

  countrySel.addEventListener("change", () => { userManuallyPickedCity = true; fillProvinces(); });
  provSel.addEventListener("change", () => { userManuallyPickedCity = true; fillSuggestionLists(); });
  cityInput?.addEventListener("input", () => { userManuallyPickedCity = true; });
  districtInput?.addEventListener("input", () => { userManuallyPickedCity = true; });
  quickSearchEl?.addEventListener("focus", () => renderQuickCityMatches(true));
  quickSearchEl?.addEventListener("input", () => renderQuickCityMatches(true));
  useDetectedBtn?.addEventListener("click", () => {
    if (detectedCityMatch) {
      selectCityRecord(detectedCityMatch, true);
      if (detectedCityMatch.district && districtInput) districtInput.value = detectedCityMatch.district;
      if (quickSearchEl) quickSearchEl.value = detectedCityMatch.name;
      if (quickResultsEl) quickResultsEl.hidden = true;
    }
  });
  window.addEventListener("wm:location-updated", ev => syncDetectedCityOption(ev.detail?.location));
  if (cachedBootstrap) applyBootstrap(cachedBootstrap);
  else {
    countrySel.replaceChildren(option(COUNTRY, COUNTRY));
    cities = mergeAllPakistanCities([], { allPakistanEnabled: true });
    fillProvinces("Punjab");
  }
  const bootstrapPromise = A.refreshSignupBootstrap().then(data => {
    applyBootstrap(data);
    bootstrapVerified = true;
    bootstrapError = null;
  }).catch(error => {
    bootstrapError = error;
  });

  const photoInput = $("#profilePhoto"), photoPreview = $("#profilePhotoPreview"), photoPlaceholder = $("#signupAvatarPlaceholder");
  const photoStatus = $("#signupPhotoStatus"), photoPickLabel = $("#profilePhotoPickLabel");
  let previewUrl = null;
  photoInput.addEventListener("change", () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    photoPreview.hidden = true;
    if (photoPlaceholder) photoPlaceholder.hidden = false;
    const file = photoInput.files[0];
    if (!file) {
      if (photoStatus) photoStatus.textContent = "No photo selected yet";
      if (photoPickLabel) photoPickLabel.textContent = "Choose / Take Photo";
      return;
    }
    const mime = String(file.type || "").toLowerCase();
    const extOk = /\.(jpe?g|png|webp)$/i.test(String(file.name || ""));
    if ((!["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(mime) && !(mime === "" && extOk)) || file.size > 10 * 1024 * 1024) {
      if (photoStatus) photoStatus.textContent = "Please choose a JPG, PNG, or WebP photo (max 10 MB).";
      return;
    }
    previewUrl = URL.createObjectURL(file);
    photoPreview.src = previewUrl;
    photoPreview.hidden = false;
    if (photoPlaceholder) photoPlaceholder.hidden = true;
    if (photoStatus) photoStatus.textContent = `${file.name || "Photo"} ready`;
    if (photoPickLabel) photoPickLabel.textContent = "Change Photo";
    import("./profile-photos.js?v=2")
      .then(m => { m.warmProfilePhotoStorage(); return m.precompressProfilePhoto(file); })
      .catch(() => {});
  });
  window.addEventListener("pagehide", () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, { once: true });

  const pw = $("#password"), bar = $("#meterBar"), pwHint = $("#pwHint"), confirmEl = $("#confirm"), confirmHint = $("#confirmHint");
  const updateConfirmHint = () => {
    if (!confirmHint || !confirmEl || !pw) return;
    if (!confirmEl.value) { confirmHint.textContent = "Must match your password."; confirmHint.style.color = ""; return; }
    const matched = pw.value === confirmEl.value;
    confirmHint.textContent = matched ? "Passwords match" : "Passwords do not match yet";
    confirmHint.style.color = matched ? "#15803D" : "#B91C1C";
  };
  pw?.addEventListener("input", () => {
    const s = A.passwordScore(pw.value);
    bar.style.width = (pw.value.length ? Math.max(20, Math.min(100, s * 20)) : 0) + "%";
    bar.style.background = pw.value.length < 8 ? "#c62828" : s <= 3 ? "#15803D" : "#14532D";
    const issues = A.passwordIssues(pw.value);
    pwHint.textContent = issues.length ? "Needs: " + issues.join(", ") : "Password ready (8+ characters)";
    updateConfirmHint();
  });
  confirmEl?.addEventListener("input", updateConfirmHint);

  let emailCheckTimer = null, emailCheckSeq = 0, lastCheckedEmail = "", lastEmailAvailable = true, lastEmailCheckAt = 0;
  let mobileCheckTimer = null, mobileCheckSeq = 0, lastCheckedMobile = "", lastMobileAvailable = true, lastMobileCheckAt = 0;

  const applyEmailAvailability = (cleanEmail, available, serverChecked) => {
    lastCheckedEmail = cleanEmail;
    lastEmailAvailable = available;
    lastEmailCheckAt = Date.now();
    if (!available) {
      emailEl?.setAttribute("aria-invalid", "true");
      if (emailHint) {
        emailHint.textContent = "This email / Gmail is already registered on Wapas Mila. Please log in instead.";
        emailHint.style.color = "#B91C1C";
      }
      return;
    }
    emailEl?.removeAttribute("aria-invalid");
    if (emailHint) {
      emailHint.textContent = serverChecked
        ? "Email / Gmail is available for a new account."
        : "One Wapas Mila account per email / Gmail address.";
      emailHint.style.color = serverChecked ? "#15803D" : "";
    }
  };

  const applyMobileAvailability = (normalized, available, serverChecked) => {
    lastCheckedMobile = normalized;
    lastMobileAvailable = available;
    lastMobileCheckAt = Date.now();
    if (!available) {
      mobileEl?.setAttribute("aria-invalid", "true");
      if (mobileHint) {
        mobileHint.textContent = "This mobile number is already registered with another account. Use a different number.";
        mobileHint.style.color = "#B91C1C";
      }
      return;
    }
    mobileEl?.removeAttribute("aria-invalid");
    if (mobileHint) {
      mobileHint.textContent = serverChecked
        ? "Pakistani mobile number is valid & available."
        : "Valid Pakistani mobile number.";
      mobileHint.style.color = "#15803D";
    }
  };

  const runEmailCheck = async (rawVal = emailEl?.value) => {
    if (!emailEl || emailEl.readOnly) return true;
    const cleanEmail = String(rawVal || "").trim().toLowerCase();
    if (!A.isEmail(cleanEmail)) return true;
    if (cleanEmail === lastCheckedEmail && Date.now() - lastEmailCheckAt < 60_000) {
      applyEmailAvailability(cleanEmail, lastEmailAvailable, true);
      return lastEmailAvailable;
    }
    const seq = ++emailCheckSeq;
    if (emailHint) {
      emailHint.textContent = "Checking email availability...";
      emailHint.style.color = "";
    }
    const res = await A.checkRegistrationAvailability({ email: cleanEmail });
    if (seq !== emailCheckSeq) return lastEmailAvailable;
    if (res.serverChecked) {
      applyEmailAvailability(cleanEmail, res.emailAvailable, true);
    } else if (emailHint) {
      emailEl.removeAttribute("aria-invalid");
      emailHint.textContent = "One Wapas Mila account per email / Gmail address.";
      emailHint.style.color = "";
    }
    return res.emailAvailable;
  };

  const runMobileCheck = async (rawVal = mobileEl?.value) => {
    if (!mobileEl) return true;
    const normalized = A.normalizePkMobile(rawVal);
    if (!normalized) return true;
    if (normalized === lastCheckedMobile && Date.now() - lastMobileCheckAt < 60_000) {
      applyMobileAvailability(normalized, lastMobileAvailable, true);
      return lastMobileAvailable;
    }
    const seq = ++mobileCheckSeq;
    if (mobileHint) {
      mobileHint.textContent = "Checking mobile number availability...";
      mobileHint.style.color = "";
    }
    const res = await A.checkRegistrationAvailability({ mobile: normalized });
    if (seq !== mobileCheckSeq) return lastMobileAvailable;
    applyMobileAvailability(normalized, res.mobileAvailable, res.serverChecked);
    return res.mobileAvailable;
  };

  if (!completing && emailEl) {
    emailEl.addEventListener("input", () => {
      clearTimeout(emailCheckTimer);
      emailCheckSeq++;
      const cleanEmail = emailEl.value.trim().toLowerCase();
      emailEl.removeAttribute("aria-invalid");
      if (!cleanEmail) {
        lastCheckedEmail = "";
        if (emailHint) {
          emailHint.textContent = "One Wapas Mila account per email / Gmail address.";
          emailHint.style.color = "";
        }
        return;
      }
      if (!A.isEmail(cleanEmail)) {
        if (emailHint) {
          emailHint.textContent = "Enter a valid email or Gmail address.";
          emailHint.style.color = "#B45309";
        }
        return;
      }
      if (cleanEmail === lastCheckedEmail) {
        applyEmailAvailability(cleanEmail, lastEmailAvailable, true);
        return;
      }
      emailCheckTimer = setTimeout(() => { runEmailCheck(cleanEmail); }, 480);
    });
    emailEl.addEventListener("blur", () => {
      clearTimeout(emailCheckTimer);
      runEmailCheck();
    });
  }

  mobileEl?.addEventListener("input", () => {
    clearTimeout(mobileCheckTimer);
    mobileCheckSeq++;
    mobileEl.removeAttribute("aria-invalid");
    if (!mobileHint) return;
    if (!mobileEl.value.trim()) {
      lastCheckedMobile = "";
      mobileHint.textContent = "One account per Pakistani mobile number.";
      mobileHint.style.color = "";
      return;
    }
    const normalized = A.normalizePkMobile(mobileEl.value);
    if (!normalized) {
      mobileHint.textContent = "Use format 0300 1234567 or +92 300 1234567";
      mobileHint.style.color = "#B45309";
      return;
    }
    if (normalized === lastCheckedMobile) {
      applyMobileAvailability(normalized, lastMobileAvailable, true);
      return;
    }
    mobileHint.textContent = "Checking Pakistani mobile number...";
    mobileHint.style.color = "";
    mobileCheckTimer = setTimeout(() => { runMobileCheck(mobileEl.value); }, 450);
  });
  mobileEl?.addEventListener("blur", () => {
    clearTimeout(mobileCheckTimer);
    runMobileCheck();
  });

  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (signupInFlight) return;
    msg.hidden = true;

    const fullName = $("#fullName").value.replace(/\s+/g, " ").trim();
    const email = (completing ? (user?.email || emailEl.value) : emailEl.value).trim();
    const mobile = A.normalizePkMobile(mobileEl.value);
    const cityName = (cityInput?.value || "").replace(/\s+/g, " ").trim();
    const district = (districtInput?.value || "").replace(/\s+/g, " ").trim();
    const province = provSel.value;
    const country = countrySel.value || COUNTRY;
    const photoFile = photoInput.files[0];

    const earlyErrors = [];
    if (isQuickCommerce) {
      if (fullName.length < 2) earlyErrors.push("Apna poora naam likhein.");
      if (!A.isEmail(email)) earlyErrors.push("Sahi Gmail ya email address likhein.");
      if (!mobile) earlyErrors.push("Sahi Pakistani mobile number likhein (e.g. 0300 1234567).");
      if (!completing) {
        const issues = A.passwordIssues(pw.value);
        if (issues.length) earlyErrors.push("Password kam se kam 8 letters ya numbers ka hona chahiye.");
      }
    } else {
      if (fullName.length < 3) earlyErrors.push("Enter your full name.");
      if (!A.isEmail(email)) earlyErrors.push("Enter a valid email address.");
      if (!mobile) earlyErrors.push("Enter a valid Pakistani mobile number, e.g. 0300 1234567.");
      if (!province) earlyErrors.push("Select your province.");
      if (district.length < 2) earlyErrors.push("Enter your district.");
      if (cityName.length < 2) earlyErrors.push("Enter your city / area.");
      if (!photoFile) earlyErrors.push("Choose a profile photo.");
      else {
        const mime = String(photoFile.type || "").toLowerCase();
        const extOk = /\.(jpe?g|png|webp)$/i.test(String(photoFile.name || ""));
        if (!["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(mime) && !(mime === "" && extOk)) earlyErrors.push("Choose a JPG, PNG or WebP profile photo.");
        else if (photoFile.size > 10 * 1024 * 1024) earlyErrors.push("The profile photo must be 10 MB or smaller.");
      }
      if (!completing) {
        const issues = A.passwordIssues(pw.value);
        if (issues.length) earlyErrors.push("Password needs: " + issues.join(", ") + ".");
        if (pw.value !== $("#confirm").value) earlyErrors.push("Passwords do not match.");
      }
    }
    if (earlyErrors.length) return notice(msg, earlyErrors.join(" "), "error");

    signupInFlight = true;
    try {
      const cleanLowerEmail = email.toLowerCase();
      const emailFresh = completing || (cleanLowerEmail === lastCheckedEmail && Date.now() - lastEmailCheckAt < 60_000);
      const mobileFresh = mobile === lastCheckedMobile && Date.now() - lastMobileCheckAt < 60_000;
      let emailAvailable = emailFresh ? lastEmailAvailable : true;
      let mobileAvailable = mobileFresh ? lastMobileAvailable : true;
      let serverChecked = false;

      if (!emailFresh || !mobileFresh) {
        busy(submit, true, "Checking availability...");
        const avail = await A.checkRegistrationAvailability({
          email: emailFresh ? "" : email,
          mobile: mobileFresh ? "" : mobile
        });
        if (!emailFresh) emailAvailable = avail.emailAvailable;
        if (!mobileFresh) mobileAvailable = avail.mobileAvailable;
        serverChecked = avail.serverChecked;
      }

      const dupErrors = [];
      if (!emailAvailable) {
        applyEmailAvailability(cleanLowerEmail, false, serverChecked || emailFresh);
        dupErrors.push(completing
          ? "This Gmail address is already registered to another Wapas Mila account."
          : "This email / Gmail is already registered on Wapas Mila. Please log in instead.");
      }
      if (!mobileAvailable) {
        applyMobileAvailability(mobile, false, serverChecked || mobileFresh);
        dupErrors.push("This mobile number is already registered with another Wapas Mila account. Please use a different number.");
      }
      if (dupErrors.length) {
        busy(submit, false);
        return notice(msg, dupErrors.join(" "), "error");
      }

      if (settings?.registrationOpen === false) {
        submit.disabled = true;
        busy(submit, false);
        return notice(msg, "New registrations are temporarily closed by the Admin.", "warn");
      }

      let data;
      if (isQuickCommerce) {
        data = {
          fullName,
          mobile,
          country: COUNTRY,
          province: "",
          district: "",
          cityId: "",
          cityName: "",
          signupMode: "quick_commerce",
          signupPortal: portalCtx.portal
        };
      } else {
        if (!bootstrapVerified && !bootstrapError && !cities.length) {
          busy(submit, true, "Verifying city availability...");
          await Promise.race([bootstrapPromise, new Promise(resolve => setTimeout(resolve, 2500))]);
        }
        if (bootstrapError && !cities.length) {
          busy(submit, false);
          return notice(msg, A.friendlyError(bootstrapError), "error");
        }
        const computedId = makeCityId(country, province, cityName);
        const matchedRecord = cities.find(c =>
          c.id === computedId
          || (c.country === country && c.province === province && c.name.toLowerCase() === cityName.toLowerCase())
        );
        if (matchedRecord && matchedRecord.enabled === false) {
          busy(submit, false);
          return notice(msg, "This city is currently disabled by Admin. Please choose another city.", "error");
        }
        if (!matchedRecord && !(allPakistanEnabled && country === COUNTRY)) {
          busy(submit, false);
          return notice(msg, "This city is not available yet. Please choose an enabled city.", "error");
        }

        data = {
          fullName,
          mobile,
          country: matchedRecord?.country || country,
          province: matchedRecord?.province || province,
          district,
          cityId: matchedRecord?.id || computedId,
          cityName: matchedRecord?.name || cityName
        };
      }

      busy(submit, true, isQuickCommerce ? "Account ban raha hai..." : "Creating your account...");
      let signedUser = user || null;
      let createdProfile = null;
      if (completing) {
        const photoPath = isQuickCommerce ? "" : await A.uploadProfilePhoto(user, photoFile);
        try {
          createdProfile = await A.createProfile(user, data, user.providerData[0]?.providerId === "google.com" ? "google" : "password", photoPath);
        } catch (error) {
          if (photoPath) {
            await A.deleteProfilePhoto(user.uid).catch(() => {
              console.warn("[Wapas Mila] Could not clean up an incomplete profile photo upload.");
            });
          }
          throw error;
        }
      } else {
        signedUser = await A.registerWithEmail({ email, password: pw.value, photoFile: isQuickCommerce ? null : photoFile, ...data });
        createdProfile = signedUser ? A.peekProfileHint(signedUser.uid) : null;
      }
      try {
        localStorage.setItem("wm_user_first_name", fullName);
        sessionStorage.setItem("wm_just_joined", "1");
        localStorage.setItem("wm_first_welcome_pending", "1");
      } catch { /* ignore */ }
      const signupNext = portalCtx.nextTarget;
      if (portalCtx.cfg.isCommerce && signupNext) {
        notice(msg, "Account created! Opening your portal...", "success");
        submit.textContent = "Opening Portal...";
        location.replace(signupNext);
        return;
      }
      if (createdProfile?.status === "APPROVED") {
        if (signedUser?.emailVerified) {
          notice(msg, "Account created & approved! Preparing your welcome workspace...", "success");
          submit.textContent = "Opening Your Workspace...";
          location.replace(signupNext || "workspace.html?welcome=1");
        } else {
          notice(msg, "Account approved! Opening your one-click email verification...", "success");
          submit.textContent = "Opening Email Verification...";
          location.replace(signupNext === "community.html" || signupNext.startsWith("community.html?") ? signupNext : "verify-email.html");
        }
      } else if (!signedUser?.emailVerified) {
        notice(msg, "Account created! Opening your one-click email verification...", "success");
        submit.textContent = "Opening Email Verification...";
        location.replace(signupNext === "community.html" || signupNext.startsWith("community.html?") ? signupNext : "verify-email.html");
      } else {
        notice(msg, "Account created! Opening your Pending Approval page...", "success");
        submit.textContent = "Opening Pending Page...";
        location.replace(signupNext === "community.html" || signupNext.startsWith("community.html?") ? signupNext : "pending.html");
      }
    } catch (err) {
      notice(msg, A.friendlyError(err), "error");
      busy(submit, false);
    } finally {
      signupInFlight = false;
    }
  });
}

// =====================================================================
// LOGIN
// =====================================================================
async function initLogin() {
  const portalCtx = applyAuthPortalChrome("login");
  if (!portalCtx.cfg.isCommerce) initDailyAuthPhoto();
  setTimeout(() => initLocationVpnGuard({ requireLocation: false }).catch(() => {}), 900);
  const form = $("#loginForm"), msg = $("#msg"), btn = $("#submitBtn");
  const q = new URLSearchParams(location.search);
  if (q.get("blocked")) notice(msg, A.STATUS_MESSAGES.BLOCKED, "error");
  if (q.get("logout")) notice(msg, "You have been logged out.", "info");
  if (q.get("verified") === "1") notice(msg, portalCtx.cfg.isCommerce ? "Email verified! Log in below to continue." : "Email verified! Log in below to open your Workspace.", "success");

  form.addEventListener("submit", async e => {
    e.preventDefault(); msg.hidden = true;
    if (authBusy) return;
    const email = $("#email").value.trim(), password = $("#password").value;
    if (!A.isEmail(email) || !password) return notice(msg, "Enter a valid email address and password.", "error");
    authBusy = true;
    try {
      busy(btn, true, "Signing in...");
      const u = await A.loginWithEmail(email, password);
      busy(btn, true, "Opening your dashboard...");
      await afterLogin(u, msg);
    }
    catch (err) { notice(msg, A.friendlyError(err), "error"); }
    finally { authBusy = false; busy(btn, false); }
  });
  $("#googleBtn").addEventListener("click", () => googleLogin(msg, $("#googleBtn")));
  const redirectPromise = A.consumeGoogleRedirect().catch(() => null);

  Promise.all([authReady, redirectPromise]).then(async ([signedIn, redirectUser]) => {
    if (authBusy || q.get("blocked") || q.get("logout") || q.get("forgot") === "1" || location.hash === "#forgot") return;
    if (redirectUser) {
      await afterLogin(redirectUser, msg);
      return;
    }
    if (!signedIn) return;
    let { profile: p, error } = await fetchProfileSafe(signedIn.uid);
    if (error || !p) {
      const hint = A.peekProfileHint(signedIn.uid);
      if (hint && hint.status) {
        p = hint;
      } else {
        // Stay on the login page when the user has not submitted anything and has no completed profile.
        return;
      }
    }
    const target = resolvePostAuthRedirect({
      nextTarget: portalCtx.nextTarget,
      status: p.status,
      emailVerified: Boolean(signedIn.emailVerified),
      fromSignup: false,
      wantWelcome: false
    });
    if (p.status === "BLOCKED") {
      location.replace("pending.html");
    } else if (target) {
      location.replace(target);
    }
  });

  const mainView = $("#loginMainView");
  const forgot = $("#forgotBox");
  const forgotForm = $("#forgotForm");
  const resetEmail = $("#resetEmail");
  const resetBtn = $("#resetBtn");
  const resetInboxActions = $("#resetInboxActions");
  const loginKicker = $("#loginKicker");
  const loginTitle = $("#loginTitle");
  const loginSub = $("#loginSub");
  const loginSteps = $("#loginSteps");
  const defaultKicker = loginKicker?.textContent || "YOUR ACCESS";
  const defaultTitle = loginTitle?.textContent || "Welcome back";
  const defaultSubHtml = loginSub?.innerHTML || "";

  const openForgotView = ({ prefill = true } = {}) => {
    if (!forgot) return;
    msg.hidden = true;
    if (resetInboxActions) {
      resetInboxActions.hidden = true;
      resetInboxActions.replaceChildren();
    }
    if (prefill && resetEmail && $("#email")?.value.trim()) {
      resetEmail.value = $("#email").value.trim();
    }
    if (mainView) mainView.hidden = true;
    if (loginSteps) loginSteps.hidden = true;
    if (loginKicker) loginKicker.textContent = "RESET PASSWORD";
    if (loginTitle) loginTitle.textContent = "Reset your password";
    if (loginSub) loginSub.textContent = "Enter your registered email address and we will send you a password reset link.";
    forgot.hidden = false;
    forgot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => resetEmail?.focus(), 40);
  };

  const closeForgotView = () => {
    if (!forgot) return;
    msg.hidden = true;
    forgot.hidden = true;
    if (mainView) mainView.hidden = false;
    if (loginSteps) loginSteps.hidden = false;
    if (loginKicker) loginKicker.textContent = defaultKicker;
    if (loginTitle) loginTitle.textContent = defaultTitle;
    if (loginSub) loginSub.innerHTML = defaultSubHtml;
    setTimeout(() => $("#email")?.focus(), 40);
  };

  $("#forgotLink")?.addEventListener("click", () => openForgotView({ prefill: true }));
  $("#backToLoginBtn")?.addEventListener("click", closeForgotView);

  if (q.get("forgot") === "1" || location.hash === "#forgot") {
    openForgotView({ prefill: false });
  }

  forgotForm?.addEventListener("submit", async e => {
    e.preventDefault();
    const email = (resetEmail?.value || "").trim();
    if (!A.isEmail(email)) return notice(msg, "Enter the email you registered with.", "error");
    busy(resetBtn, true, "Sending reset link...");
    try { await A.resetPassword(email); } catch { /* same message either way */ }
    finally { busy(resetBtn, false); }
    notice(msg, "If this email is registered, a password-reset link has been sent. Check your inbox and Spam folder.", "success");
    if (resetInboxActions) {
      resetInboxActions.replaceChildren();
      const info = A.getEmailInboxInfo(email);
      if (info?.inboxUrl) {
        const inboxLink = document.createElement("a");
        inboxLink.className = "btn btn-outline btn-sm";
        inboxLink.href = info.inboxUrl;
        inboxLink.target = "_blank";
        inboxLink.rel = "noopener noreferrer";
        inboxLink.textContent = info.label;
        resetInboxActions.appendChild(inboxLink);
      }
      if (info?.spamUrl && info?.spamLabel) {
        const spamLink = document.createElement("a");
        spamLink.className = "btn btn-outline btn-sm";
        spamLink.href = info.spamUrl;
        spamLink.target = "_blank";
        spamLink.rel = "noopener noreferrer";
        spamLink.textContent = info.spamLabel;
        resetInboxActions.appendChild(spamLink);
      }
      resetInboxActions.hidden = !resetInboxActions.childNodes.length;
    }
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
  if (profile.status === "BLOCKED" || profile.status === "PENDING") { location.replace("pending.html"); return; }

  $("#loading").hidden = true; box.hidden = false;
  $("#pName").textContent = profile.fullName;
  const badge = $("#pStatus"); badge.textContent = profile.status; badge.className = "badge badge-" + profile.status;
  const type = { APPROVED: "success", PENDING: "warn", REJECTED: "error" }[profile.status] || "info";
  notice(msg, A.STATUS_MESSAGES[profile.status] || "", type);

  const pAvatarImg = $("#pAvatarImg"), pAvatarInitial = $("#pAvatarInitial");
  const pPhotoInput = $("#pPhotoInput"), pPhotoBtnText = $("#pPhotoBtnText"), pPhotoHint = $("#pPhotoHint");
  if (pAvatarInitial) pAvatarInitial.textContent = (profile.fullName || "?").trim().charAt(0).toUpperCase();
  const applyAvatarUrl = (src, fallbackGoogleUrl = "") => {
    if (!pAvatarImg || !src) return;
    pAvatarImg.referrerPolicy = "no-referrer";
    pAvatarImg.onerror = () => {
      if (fallbackGoogleUrl && pAvatarImg.src !== fallbackGoogleUrl) {
        pAvatarImg.src = fallbackGoogleUrl;
        return;
      }
      pAvatarImg.hidden = true;
      if (pAvatarInitial) pAvatarInitial.hidden = false;
    };
    pAvatarImg.src = src;
    pAvatarImg.hidden = false;
    if (pAvatarInitial) pAvatarInitial.hidden = true;
  };
  const googlePhotoUrl = user.photoURL && /^https:\/\//i.test(user.photoURL) ? user.photoURL : "";
  const loadMemberPhoto = async path => {
    if (!pAvatarImg) return false;
    if (path) {
      try {
        const { readProfilePhoto } = await import("./profile-photos.js?v=2");
        const blob = await readProfilePhoto(path);
        applyAvatarUrl(URL.createObjectURL(blob), googlePhotoUrl);
        return true;
      } catch { /* fall through to Google photoURL */ }
    }
    if (googlePhotoUrl) {
      applyAvatarUrl(googlePhotoUrl);
      return true;
    }
    return false;
  };
  const photoPathCandidate = profile.profilePhotoPath || `profile-photos/${user.uid}/avatar.jpg`;
  loadMemberPhoto(photoPathCandidate).then(loaded => {
    if (!loaded && !profile.profilePhotoPath) {
      if (pPhotoBtnText) pPhotoBtnText.textContent = "Upload Required Photo";
      if (pPhotoHint) pPhotoHint.textContent = "Profile photo missing — please upload a photo to complete your profile.";
    }
  });
  pPhotoInput?.addEventListener("change", async ev => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      if (pPhotoBtnText) pPhotoBtnText.textContent = "Uploading...";
      const photoPath = await A.uploadProfilePhoto(user, file);
      const token = await user.getIdToken();
      const saveRes = await fetch(`${API_BASE}/api/account/profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ fullName: profile.fullName, photoPath })
      });
      if (!saveRes.ok) {
        const errData = await saveRes.json().catch(() => ({}));
        throw new Error(errData.error || "Could not save profile photo.");
      }
      profile.profilePhotoPath = photoPath;
      const { precompressProfilePhoto } = await import("./profile-photos.js?v=2");
      const previewBlob = await precompressProfilePhoto(file).catch(() => file);
      applyAvatarUrl(URL.createObjectURL(previewBlob || file));
      if (pPhotoHint) pPhotoHint.textContent = "Profile photo updated.";
      notice(msg, "Profile photo updated successfully.", "success");
    } catch (err) {
      notice(msg, A.friendlyError(err), "error");
    } finally {
      if (pPhotoBtnText) pPhotoBtnText.textContent = "Update Profile Photo";
      ev.target.value = "";
    }
  });

  const profileDistPart = profile.district && String(profile.district).toLowerCase() !== String(profile.cityName || "").toLowerCase()
    ? `Dist. ${profile.district}`
    : "";
  const fields = {
    dEmail: user.email, dMobile: A.formatMobile(profile.mobile) || "-",
    dCity: [profile.cityName, profileDistPart, profile.province, profile.country].filter(Boolean).join(", "),
    dDetectedLocation: formatDetectedLocation(profile.detectedLocation || getCachedLocation()),
    dEmailVerified: user.emailVerified ? "Verified" : "Not verified yet",
    dJoined: profile.createdAt?.toDate ? profile.createdAt.toDate().toLocaleDateString() : "-"
  };
  for (const [id, v] of Object.entries(fields)) {
    const target = $("#" + id);
    if (target) target.textContent = v;
  }

  const updateDetectedEl = loc => {
    const el = $("#dDetectedLocation");
    if (el && loc) el.textContent = formatDetectedLocation(loc);
  };
  initLocationVpnGuard({
    requireLocation: false,
    allowDismiss: true,
    onUpdate: res => { if (res?.location) updateDetectedEl(res.location); }
  }).catch(() => {});
  $("#refreshLocationBtn")?.addEventListener("click", async () => {
    const btn = $("#refreshLocationBtn");
    busy(btn, true, "Detecting...");
    try {
      const res = await refreshLocationVerification({ requireLocation: false, allowDismiss: true, showPromptOnError: true, highAccuracy: true });
      if (res?.location) {
        updateDetectedEl(res.location);
        notice(msg, `Live location updated: ${formatDetectedLocation(res.location)}`, "success");
      }
    } finally {
      busy(btn, false);
    }
  });

  if (!user.emailVerified) {
    const warn = $("#verifyBox"); warn.hidden = false;
    $("#resendBtn").onclick = async () => {
      try { await A.resendVerification(user); notice($("#verifyMsg"), "Verification email sent. Check your inbox and Spam.", "success"); }
      catch (e) { notice($("#verifyMsg"), A.friendlyError(e), "error"); }
    };
    $("#refreshBtn").onclick = async () => {
      await user.reload();
      if (user.emailVerified && profile.status === "APPROVED") {
        let wantWelcome = false;
        try {
          wantWelcome = localStorage.getItem("wm_first_welcome_pending") === "1";
          if (wantWelcome) sessionStorage.setItem("wm_just_joined", "1");
        } catch { /* ignore */ }
        location.replace(wantWelcome ? "workspace.html?welcome=1" : "workspace.html");
      } else {
        location.reload();
      }
    };
    const verifyTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        await user.reload();
        if (user.emailVerified && profile.status === "APPROVED") {
          clearInterval(verifyTimer);
          let wantWelcome = false;
          try {
            wantWelcome = localStorage.getItem("wm_first_welcome_pending") === "1";
            if (wantWelcome) sessionStorage.setItem("wm_just_joined", "1");
          } catch { /* ignore */ }
          location.replace(wantWelcome ? "workspace.html?welcome=1" : "workspace.html");
        }
      } catch { /* ignore background poll error */ }
    }, 8000);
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

async function initContact() {
  $("#contactGoogleBtn")?.addEventListener("click", () => googleLogin($("#contactFormMsg") || $("#msg"), $("#contactGoogleBtn")));

  $("#contactForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const formMsg = $("#contactFormMsg");
    const submitBtn = $("#contactSubmitBtn");
    const user = currentAuthUser ?? await authReady;
    if (!user) { location.href = "login.html?next=contact.html"; return; }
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
      notice(formMsg, "Message delivered to Salman Ghani's Admin Dashboard. Replies will appear below.", "success");
      loadHomeContactMessages(user);
    } catch (err) {
      notice(formMsg, err.message || "Could not send your message.", "error");
    } finally {
      busy(submitBtn, false);
    }
  });

  window.addEventListener("wm:support-sent", () => {
    if (currentAuthUser) loadHomeContactMessages(currentAuthUser);
  });
}

// ---------- start ----------
document.addEventListener("click", async event => {
  const gated = event.target.closest("[data-requires-auth]");
  if (!gated) return;
  const href = gated.getAttribute("href");
  if (!href || href.startsWith("#")) return;
  event.preventDefault();
  const user = currentAuthUser ?? await A.withTimeout(authReady, 2500, null);
  if (!user) {
    const gate = $("#authGateDialog");
    if (gate) {
      const label = (gated.textContent || "").replace(/[→↗]/g, "").trim() || "this section";
      const titleEl = $("#authGateTitle");
      const subEl = $("#authGateSub");
      const msgEl = $("#authGateMsg");
      const loginLink = $("#authGateLoginLink");
      const signupLink = $("#authGateSignupLink");
      if (titleEl) titleEl.textContent = `Create an account to open ${label}`;
      if (subEl) subEl.textContent = "Create your free Wapas Mila account first, or log in if you already have one.";
      if (msgEl) { msgEl.hidden = true; msgEl.textContent = ""; }
      const nextTarget = encodeURIComponent(href);
      if (signupLink) signupLink.href = `signup.html?next=${nextTarget}`;
      if (loginLink) loginLink.href = `login.html?next=${nextTarget}`;
      if (typeof gate.showModal === "function") {
        if (!gate.open) gate.showModal();
      } else {
        gate.setAttribute("open", "");
      }
      return;
    }
    location.href = `signup.html?next=${encodeURIComponent(href)}`;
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

({ home: initHome, contact: initContact, signup: initSignup, login: initLogin, profile: initProfile })[page]?.();

