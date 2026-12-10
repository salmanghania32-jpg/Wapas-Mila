// Shared page controllers for Wapas Mila authentication and account navigation.
// Final admin authorization is always enforced on the server; this file only controls UI routing.
import { auth, configured } from "./firebase-config.js";
import { firebaseAuthDiagnostic } from "./auth-diagnostics.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import * as A from "./auth.js";
import { COUNTRY, PROVINCES } from "./cities.js";
import "./pwa.js";
import "./i18n.js";

const page = document.body.dataset.page;
const $ = (selector, root = document) => root.querySelector(selector);

function notice(element, message, type = "info") {
  if (!element) return;
  element.className = `alert alert-${type}`;
  element.textContent = message;
  element.hidden = false;
}

function busy(button, on, text) {
  if (!button) return;
  if (on) {
    button.dataset.label = button.textContent;
    button.textContent = text || "Please wait...";
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

function option(value, text, disabled = false) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = text;
  element.disabled = disabled;
  return element;
}

async function trustedAdminState(user) {
  if (!user) return false;
  try {
    const result = await user.getIdTokenResult(true);
    return result.claims.superAdmin === true
      && result.claims.email_verified !== false
      && Number(result.claims.unlockUntil) > Date.now();
  } catch {
    return false;
  }
}

if (!configured) {
  const banner = $("#configBanner");
  if (banner) {
    banner.hidden = false;
    banner.textContent = "Firebase is not configured yet. Open public/firebase-config.js and paste the public Firebase web settings.";
  }
}

async function buildNav(user) {
  const nav = $("#navLinks");
  if (!nav) return;
  nav.innerHTML = "";
  const link = (text, href, cls) => {
    const anchor = document.createElement("a");
    anchor.textContent = text;
    anchor.href = href;
    if (cls) anchor.className = cls;
    nav.append(anchor);
  };

  link("Home", "index.html");
  link("About", "about.html");
  link("Lost & Found", "lost-found.html");
  link("Heroes", "heroes.html");

  if (user) {
    link("My Workspace", "workspace.html");
    link("My Account", "profile.html");
    if (await trustedAdminState(user)) {
      const adminLink = document.createElement("a");
      adminLink.textContent = "Admin Panel";
      adminLink.href = "admin.html";
      nav.insertBefore(adminLink, nav.querySelector("button") || null);
    }
    const logout = document.createElement("button");
    logout.className = "btn btn-outline btn-sm";
    logout.textContent = "Logout";
    logout.onclick = async () => {
      await A.logout();
      location.href = "index.html";
    };
    nav.append(logout);
  } else {
    link("Login", "login.html", "btn btn-outline btn-sm");
    link("Sign up", "signup.html", "btn btn-primary btn-sm");
  }
}

let resolveAuthReady;
let initialAuthResolved = false;
const authReady = new Promise(resolve => { resolveAuthReady = resolve; });

onAuthStateChanged(auth, user => {
  buildNav(user).catch(() => {});
  if (!initialAuthResolved) {
    initialAuthResolved = true;
    resolveAuthReady(user);
  }
});

async function afterLogin(user, messageElement) {
  if (await trustedAdminState(user)) {
    notice(messageElement, "Admin session detected. Opening the Admin Panel...", "info");
    setTimeout(() => { location.href = "admin.html"; }, 300);
    return;
  }

  const profile = await A.getProfile(user.uid);
  if (!profile) {
    location.href = "signup.html?complete=1";
    return;
  }
  if (profile.status === "BLOCKED" || profile.status === "REJECTED") {
    notice(messageElement, A.STATUS_MESSAGES[profile.status], "error");
    await A.logout();
    return;
  }
  if (profile.status === "PENDING") {
    location.href = "pending.html";
    return;
  }
  location.href = profile.status === "APPROVED" && user.emailVerified ? "workspace.html" : "profile.html";
}

async function googleLogin(messageElement, button) {
  try {
    busy(button, true);
    const user = await A.loginWithGoogle();
    await afterLogin(user, messageElement);
  } catch (error) {
    console.error("[Wapas Mila] Google sign-in failed", firebaseAuthDiagnostic(error));
    notice(messageElement, A.friendlyError(error), "error");
  } finally {
    busy(button, false);
  }
}

async function initHome() {
  const cityList = $("#cityList");
  try {
    const cities = (await A.loadCities()).filter(city => city.enabled);
    cityList.innerHTML = "";
    if (!cities.length) {
      cityList.textContent = "No city is open yet. Please check back soon.";
      return;
    }
    cities.forEach(city => {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = `${city.name}, ${city.country}`;
      cityList.append(chip);
    });
  } catch {
    cityList.textContent = configured
      ? "Could not load cities. Check Firebase configuration."
      : "Waiting for Firebase setup.";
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
    location.href = "lost-found.html" + (term ? `?search=${encodeURIComponent(term)}` : "");
  });
}

async function initSignup() {
  const form = $("#signupForm");
  const message = $("#msg");
  const submit = $("#submitBtn");
  const completing = new URLSearchParams(location.search).get("complete") === "1";
  const countrySelect = $("#country");
  const provinceSelect = $("#province");
  const citySelect = $("#city");
  let cities = [];
  let settings = null;
  let user = null;

  const cached = A.getSignupBootstrapCache();
  if (cached) {
    cities = cached.cities;
    settings = cached.settings;
  }

  if (completing) {
    user = await authReady;
    if (!user) {
      location.href = "login.html";
      return;
    }
    if (await A.getProfile(user.uid)) {
      location.href = "profile.html";
      return;
    }
    document.querySelectorAll(".pw-only").forEach(element => element.remove());
    $("#pageTitle").textContent = "Complete your profile";
    $("#pageSub").textContent = "Signed in with Google. Add the remaining details to finish registration.";
    $("#email").value = user.email || "";
    $("#email").readOnly = true;
    $("#fullName").value = user.displayName || "";
    $("#googleBlock")?.remove();
    submit.textContent = "Finish registration";
  } else {
    $("#googleBtn")?.addEventListener("click", () => googleLogin(message, $("#googleBtn")));
  }

  function fillCities(preferredCity = citySelect.value) {
    const available = cities
      .filter(city => city.country === countrySelect.value && city.province === provinceSelect.value)
      .sort((left, right) => left.name.localeCompare(right.name));
    citySelect.replaceChildren(option("", "Select city"));
    available.forEach(city => citySelect.append(option(city.id, city.enabled ? city.name : `${city.name} (not available yet)`, !city.enabled)));
    if (available.some(city => city.enabled && city.id === preferredCity)) citySelect.value = preferredCity;
  }

  function fillProvinces(preferredProvince = provinceSelect.value, preferredCity = citySelect.value) {
    const provinces = [...new Set(cities.filter(city => city.country === countrySelect.value).map(city => city.province))];
    const list = provinces.length ? provinces : (countrySelect.value === COUNTRY ? PROVINCES : []);
    provinceSelect.replaceChildren(option("", "Select province"));
    list.forEach(province => provinceSelect.append(option(province, province)));
    if (list.includes(preferredProvince)) provinceSelect.value = preferredProvince;
    fillCities(preferredCity);
  }

  function applyBootstrap(data) {
    const selection = { country: countrySelect.value, province: provinceSelect.value, city: citySelect.value };
    cities = data.cities;
    settings = data.settings;
    const openCountries = Object.entries(settings?.countries || { [COUNTRY]: true })
      .filter(([, enabled]) => enabled)
      .map(([name]) => name);
    const countries = openCountries.length ? openCountries : [COUNTRY];
    countrySelect.replaceChildren(...countries.map(country => option(country, country)));
    countrySelect.value = countries.includes(selection.country) ? selection.country : countries[0];
    fillProvinces(selection.province, selection.city);
    submit.disabled = settings?.registrationOpen === false;
    if (submit.disabled) notice(message, "New registrations are temporarily closed by the Admin.", "warn");
  }

  countrySelect.addEventListener("change", () => fillProvinces());
  provinceSelect.addEventListener("change", () => fillCities());

  if (cached) applyBootstrap(cached);
  else {
    countrySelect.replaceChildren(option(COUNTRY, COUNTRY));
    fillProvinces();
  }

  let bootstrapVerified = false;
  let bootstrapError = null;
  const bootstrapPromise = A.refreshSignupBootstrap()
    .then(data => { applyBootstrap(data); bootstrapVerified = true; })
    .catch(error => { bootstrapError = error; });

  const photoInput = $("#profilePhoto");
  const photoPreview = $("#profilePhotoPreview");
  let previewUrl = null;
  photoInput?.addEventListener("change", () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    if (photoPreview) photoPreview.hidden = true;
    const file = photoInput.files[0];
    if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) return;
    previewUrl = URL.createObjectURL(file);
    if (photoPreview) {
      photoPreview.src = previewUrl;
      photoPreview.hidden = false;
    }
  });

  const password = $("#password");
  const meter = $("#meterBar");
  const passwordHint = $("#pwHint");
  password?.addEventListener("input", () => {
    const score = A.passwordScore(password.value);
    if (meter) {
      meter.style.width = `${score / 5 * 100}%`;
      meter.style.background = score <= 2 ? "#c62828" : score <= 3 ? "#ef6c00" : "#2E7D32";
    }
    const issues = A.passwordIssues(password.value);
    if (passwordHint) passwordHint.textContent = issues.length ? `Needs: ${issues.join(", ")}` : "Strong password";
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    message.hidden = true;
    if (!bootstrapVerified && !bootstrapError) {
      busy(submit, true, "Checking registration...");
      await bootstrapPromise;
      busy(submit, false);
    }
    if (bootstrapError) return notice(message, "Could not verify the registration status. Please refresh and try again.", "error");
    if (settings?.registrationOpen === false) return notice(message, "New registrations are temporarily closed by the Admin.", "warn");

    const fullName = $("#fullName").value.replace(/\s+/g, " ").trim();
    const email = $("#email").value.trim();
    const mobile = A.normalizePkMobile($("#mobile").value);
    const cityId = citySelect.value;
    const city = cities.find(candidate => candidate.id === cityId);
    const photoFile = photoInput.files[0];
    const errors = [];
    if (fullName.length < 3) errors.push("Enter your full name.");
    if (!A.isEmail(email)) errors.push("Enter a valid email address.");
    if (!mobile) errors.push("Enter a valid Pakistani mobile number.");
    if (!provinceSelect.value) errors.push("Select your province.");
    if (!city || !city.enabled) errors.push("Select an available city.");
    if (!photoFile) errors.push("Choose a profile photo.");
    else if (!["image/jpeg", "image/png", "image/webp"].includes(photoFile.type)) errors.push("Choose a JPG, PNG or WebP profile photo.");
    else if (photoFile.size > 10 * 1024 * 1024) errors.push("The profile photo must be 10 MB or smaller.");
    if (!completing) {
      const issues = A.passwordIssues(password.value);
      if (issues.length) errors.push(`Password needs: ${issues.join(", ")}.`);
      if (password.value !== $("#confirm").value) errors.push("Passwords do not match.");
    }
    if (errors.length) return notice(message, errors.join(" "), "error");

    const data = {
      fullName,
      mobile,
      country: countrySelect.value,
      province: provinceSelect.value,
      cityId,
      cityName: city.name
    };

    try {
      busy(submit, true, "Creating account...");
      if (completing) {
        const photoPath = await A.uploadProfilePhoto(user, photoFile);
        try {
          await A.createProfile(user, data, user.providerData[0]?.providerId === "google.com" ? "google" : "password", photoPath);
        } catch (error) {
          await A.deleteProfilePhoto(user.uid).catch(() => {});
          throw error;
        }
        location.href = "profile.html";
      } else {
        await A.registerWithEmail({ email, password: password.value, photoFile, ...data });
        notice(message, `Account created. Verify the email sent to ${email}; new accounts remain pending.`, "success");
        form.querySelectorAll("input,select,button").forEach(element => { element.disabled = true; });
        setTimeout(() => { location.href = "profile.html"; }, 3500);
      }
    } catch (error) {
      notice(message, A.friendlyError(error), "error");
      busy(submit, false);
    }
  });
}

function initLogin() {
  const form = $("#loginForm");
  const message = $("#msg");
  const submit = $("#submitBtn");
  const query = new URLSearchParams(location.search);
  if (query.get("blocked")) notice(message, A.STATUS_MESSAGES.BLOCKED, "error");
  if (query.get("logout") === "1") notice(message, "You have been logged out.", "info");

  form.addEventListener("submit", async event => {
    event.preventDefault();
    message.hidden = true;
    const email = $("#email").value.trim();
    const password = $("#password").value;
    if (!A.isEmail(email) || !password) return notice(message, "Enter your email and password.", "error");
    try {
      busy(submit, true, "Logging in...");
      const user = await A.loginWithEmail(email, password);
      await afterLogin(user, message);
    } catch (error) {
      notice(message, A.friendlyError(error), "error");
    } finally {
      busy(submit, false);
    }
  });

  $("#googleBtn")?.addEventListener("click", () => googleLogin(message, $("#googleBtn")));

  const forgot = $("#forgotBox");
  $("#forgotLink")?.addEventListener("click", () => {
    if (forgot) forgot.hidden = !forgot.hidden;
    const resetEmail = $("#resetEmail");
    if (resetEmail) resetEmail.value = $("#email").value;
  });
  $("#resetBtn")?.addEventListener("click", async () => {
    const email = $("#resetEmail").value.trim();
    if (!A.isEmail(email)) return notice(message, "Enter the email you registered with.", "error");
    try { await A.resetPassword(email); } catch { /* Do not disclose account existence. */ }
    notice(message, "If this email is registered, a password-reset link has been sent.", "success");
  });
}

async function initProfile() {
  const user = await authReady;
  if (!user) {
    location.href = "login.html";
    return;
  }
  const box = $("#profileBox");
  const message = $("#msg");
  const profile = await A.getProfile(user.uid);
  if (!profile) {
    location.href = "signup.html?complete=1";
    return;
  }
  if (profile.status === "BLOCKED") {
    await A.logout();
    location.href = "login.html?blocked=1";
    return;
  }
  if (profile.status === "PENDING") {
    location.href = "pending.html";
    return;
  }

  $("#loading").hidden = true;
  box.hidden = false;
  $("#pName").textContent = profile.fullName;
  const badge = $("#pStatus");
  badge.textContent = profile.status;
  badge.className = `badge badge-${profile.status}`;
  notice(message, A.STATUS_MESSAGES[profile.status] || "", profile.status === "APPROVED" ? "success" : "info");

  const fields = {
    dEmail: user.email,
    dMobile: A.formatMobile(profile.mobile) || "-",
    dCity: `${profile.cityName}, ${profile.province}, ${profile.country}`,
    dEmailVerified: user.emailVerified ? "Verified" : "Not verified yet",
    dJoined: profile.createdAt?.toDate ? profile.createdAt.toDate().toLocaleDateString() : "-"
  };
  Object.entries(fields).forEach(([id, value]) => { $("#" + id).textContent = value; });

  if (!user.emailVerified) {
    $("#verifyBox").hidden = false;
    $("#resendBtn").onclick = async () => {
      try {
        await A.resendVerification(user);
        notice($("#verifyMsg"), "Verification email sent. Check inbox and Spam.", "success");
      } catch (error) {
        notice($("#verifyMsg"), A.friendlyError(error), "error");
      }
    };
    $("#refreshBtn").onclick = async () => { await user.reload(); location.reload(); };
  }

  const memberAccess = A.canAccess(user, profile);
  $("#memberArea").hidden = !memberAccess;
  if (memberAccess) {
    try {
      const { loadMemberDashboard } = await import("./member-dashboard.js");
      await loadMemberDashboard(user, profile);
    } catch (error) {
      notice($("#memberDashboardMessage"), error.message || "Could not load the member dashboard.", "error");
    }
  }
}

({ home: initHome, signup: initSignup, login: initLogin, profile: initProfile })[page]?.();
