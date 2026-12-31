document.querySelectorAll("#yr").forEach(element => {
  element.textContent = String(Math.max(2027, new Date().getFullYear()));
});

if (!window.__wmInstallHookBound) {
  window.__wmInstallHookBound = true;
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    window.__wmDeferredPrompt = event;
    try { window.dispatchEvent(new CustomEvent("wm-install-ready")); } catch { /* ignore */ }
  });
}

const menuButton = document.getElementById("navToggle");
const navLinks = document.getElementById("navLinks");
menuButton?.addEventListener("click", () => {
  const isOpen = navLinks?.classList.toggle("open") || false;
  menuButton.setAttribute("aria-expanded", String(isOpen));
  menuButton.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
});
navLinks?.addEventListener("click", event => {
  if (event.target.closest("a")) {
    navLinks.classList.remove("open");
    menuButton?.setAttribute("aria-expanded", "false");
    menuButton?.setAttribute("aria-label", "Open navigation");
  }
});

document.querySelectorAll("[data-toggle-password]").forEach(button => {
  button.addEventListener("click", () => {
    const input = document.getElementById(button.dataset.togglePassword);
    if (!input) return;
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    button.textContent = reveal ? "Hide" : "Show";
    button.setAttribute("aria-label", reveal ? "Hide password" : "Show password");
  });
});

// ---------- header back button (homepage + inner pages) ----------
(() => {
  const header = document.querySelector("header.nav");
  if (!header || header.classList.contains("bz-pro-nav")) return;
  const isHome = document.body?.dataset?.page === "home";
  const isCrawler = /Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google|Bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Applebot/i.test(navigator.userAgent || "");

  let backBtn = document.getElementById("headerBackBtn");
  if (!backBtn && !isHome) {
    backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.id = "headerBackBtn";
    backBtn.className = "wm-header-back";
    backBtn.setAttribute("aria-label", "Go back to previous page");
    backBtn.title = "Go back";
    backBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg><span>Back</span>';
    header.insertBefore(backBtn, header.firstChild);
  }
  if (!backBtn) return;

  backBtn.addEventListener("click", () => {
    const mobileMq = window.matchMedia("(max-width: 860px)");
    if (isHome && !isCrawler && mobileMq.matches) {
      const currentView = document.body.dataset.mobileView || "portal";
      if (currentView !== "portal") {
        const portalLink = document.querySelector('[data-mobile-nav="portal"]');
        if (portalLink) {
          portalLink.click();
          return;
        }
      }
    }
    const hasSameOriginReferrer = (() => {
      try {
        return Boolean(document.referrer) && new URL(document.referrer).origin === window.location.origin;
      } catch {
        return false;
      }
    })();
    if (window.history.length > 1 && (hasSameOriginReferrer || !isHome)) {
      window.history.back();
      return;
    }
    if (!isHome) {
      window.location.href = "index.html";
      return;
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
})();

// ---------- header corner: Install App + Login / Sign up (or Logout) ----------
// Applies uniformly across Home and inner pages using the top horizontal navbar.
(() => {
  const header = document.querySelector("header.nav");
  const navLinks = document.getElementById("navLinks");
  if (!header || !navLinks || header.classList.contains("bz-pro-nav")) return;

  const actions = document.createElement("div");
  actions.className = "nav-actions";
  header.insertBefore(actions, document.getElementById("navToggle") || navLinks);

  const installIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>';

  // Install button: reuse the page's own if present, otherwise create one.
  let install = header.querySelector(":scope > [data-install-app]");
  if (!install) {
    install = document.createElement("button");
    install.type = "button";
    install.className = "btn btn-install btn-sm";
    install.setAttribute("data-install-app", "");
    install.innerHTML = installIcon + "<span>Install App</span>";
  }
  install.classList.remove("install-top");
  actions.appendChild(install);

  // Mobile menu extras (install + language), shown only on small screens via CSS.
  const extras = document.createElement("div");
  extras.className = "nav-extras";
  const extraInstall = document.createElement("button");
  extraInstall.type = "button";
  extraInstall.className = "btn btn-install";
  extraInstall.setAttribute("data-install-app", "");
  extraInstall.innerHTML = installIcon + "<span>Install App</span>";
  const extraLang = document.createElement("button");
  extraLang.type = "button";
  extraLang.className = "btn btn-outline";
  extraLang.addEventListener("click", () => {
    document.querySelector("[data-language-toggle]")?.click();
    setTimeout(syncLang, 0);
  });
  extras.append(extraInstall, extraLang);
  function syncLang() {
    const original = document.querySelector("[data-language-toggle]");
    extraLang.hidden = !original;
    if (original && extraLang.textContent !== original.textContent) extraLang.textContent = original.textContent;
  }

  let moving = false;
  function arrange() {
    if (moving) return;
    moving = true;
    const buttons = [...navLinks.querySelectorAll(":scope > .btn")];
    if (buttons.length > 0) {
      actions.querySelectorAll("[data-moved]").forEach(node => node.remove());
      buttons.forEach(node => { node.dataset.moved = "1"; node.classList.add("btn-sm"); actions.appendChild(node); });
    }
    actions.classList.toggle("has-moved", actions.querySelectorAll("[data-moved]").length > 0);
    if (navLinks.lastElementChild !== extras) navLinks.appendChild(extras);
    syncLang();
    moving = false;
  }
  new MutationObserver(arrange).observe(navLinks, { childList: true });
  new MutationObserver(syncLang).observe(header, { childList: true, subtree: true, characterData: true });
  arrange();
})();

(() => {
  const shell = document.getElementById("homeShell");
  const sidebar = document.getElementById("homeSidebar");
  const mobileToggle = document.getElementById("homeSidebarToggle");
  const collapseBtn = document.getElementById("homeSidebarCollapse");
  const scrim = document.getElementById("homeSidebarScrim");
  if (!shell || !sidebar) return;

  try {
    if (localStorage.getItem("wm_home_sidebar_collapsed") === "1") {
      shell.classList.add("sidebar-collapsed");
    }
  } catch { /* ignore storage errors */ }

  function setDrawerOpen(open) {
    sidebar.classList.toggle("open", open);
    if (scrim) scrim.hidden = !open;
    mobileToggle?.setAttribute("aria-expanded", String(open));
  }

  mobileToggle?.addEventListener("click", () => {
    if (window.matchMedia("(min-width: 1080px)").matches) {
      const collapsed = shell.classList.toggle("sidebar-collapsed");
      try { localStorage.setItem("wm_home_sidebar_collapsed", collapsed ? "1" : "0"); } catch { /* ignore */ }
    } else {
      setDrawerOpen(!sidebar.classList.contains("open"));
    }
  });

  collapseBtn?.addEventListener("click", () => {
    if (window.matchMedia("(min-width: 1080px)").matches) {
      const collapsed = shell.classList.toggle("sidebar-collapsed");
      collapseBtn.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
      collapseBtn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
      try { localStorage.setItem("wm_home_sidebar_collapsed", collapsed ? "1" : "0"); } catch { /* ignore */ }
    } else {
      setDrawerOpen(false);
    }
  });

  scrim?.addEventListener("click", () => setDrawerOpen(false));

  const isHome = document.body?.dataset?.page === "home";
  const isCrawler = /Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google|Bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Applebot/i.test(navigator.userAgent || "");
  if (isHome && isCrawler) {
    document.body.dataset.mobileCrawler = "1";
  }

  const mobileMq = window.matchMedia("(max-width: 860px)");
  const VIEW_LABELS = {
    portal: "Quick Sign In",
    home: "Home",
    about: "About Wapas Mila",
    "how-it-works": "How It Works",
    safety: "Safety Guidelines",
    contact: "Contact Us & Support"
  };

  function viewFromHash(hash) {
    const clean = String(hash || "").replace(/^#/, "").toLowerCase();
    if (clean === "about") return "about";
    if (clean === "how-it-works") return "how-it-works";
    if (clean === "safety") return "safety";
    if (clean === "contact" || clean === "help-support") return "contact";
    if (clean === "recent-items" || clean === "return-stories" || clean === "home") return "home";
    return "portal";
  }

  const SIDE_TAB_KEY = "wm_home_sidebar_tab";
  const sideTabs = Array.from(sidebar.querySelectorAll("[data-side-tab]"));
  const sidePanels = Array.from(sidebar.querySelectorAll("[data-side-panel]"));

  function setSideTab(tabId, { persist = true, focus = false } = {}) {
    if (!sideTabs.length || !sidePanels.length) return;
    const valid = sideTabs.some(btn => btn.dataset.sideTab === tabId) ? tabId : sideTabs[0].dataset.sideTab;
    sideTabs.forEach(btn => {
      const active = btn.dataset.sideTab === valid;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) btn.focus();
    });
    sidePanels.forEach(panel => {
      const active = panel.dataset.sidePanel === valid;
      panel.classList.toggle("is-active", active);
      panel.hidden = !active;
    });
    if (persist) {
      try { localStorage.setItem(SIDE_TAB_KEY, valid); } catch { /* ignore */ }
    }
  }

  if (sideTabs.length && sidePanels.length) {
    let savedTab = "lf";
    try {
      const stored = localStorage.getItem(SIDE_TAB_KEY);
      if (stored && sideTabs.some(btn => btn.dataset.sideTab === stored)) savedTab = stored;
    } catch { /* ignore */ }
    setSideTab(savedTab, { persist: false });

    const tabList = sidebar.querySelector(".wm-side-tabs");
    tabList?.addEventListener("click", event => {
      const btn = event.target.closest("[data-side-tab]");
      if (!btn) return;
      event.stopPropagation();
      setSideTab(btn.dataset.sideTab, { persist: true });
    });
    tabList?.addEventListener("keydown", event => {
      const idx = sideTabs.findIndex(btn => btn === document.activeElement);
      if (idx === -1) return;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        setSideTab(sideTabs[(idx + 1) % sideTabs.length].dataset.sideTab, { persist: true, focus: true });
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        setSideTab(sideTabs[(idx - 1 + sideTabs.length) % sideTabs.length].dataset.sideTab, { persist: true, focus: true });
      } else if (event.key === "Home") {
        event.preventDefault();
        setSideTab(sideTabs[0].dataset.sideTab, { persist: true, focus: true });
      } else if (event.key === "End") {
        event.preventDefault();
        setSideTab(sideTabs[sideTabs.length - 1].dataset.sideTab, { persist: true, focus: true });
      }
    });
  }

  function revealTabForLink(link) {
    const panel = link?.closest?.("[data-side-panel]");
    if (panel?.dataset.sidePanel) setSideTab(panel.dataset.sidePanel, { persist: false });
  }

  function syncSidebarActive(view, explicitLink = null) {
    const activeView = (!mobileMq.matches && view === "portal") ? "home" : view;
    sidebar.querySelectorAll(".home-side-link.active").forEach(a => a.classList.remove("active"));
    if (explicitLink && (mobileMq.matches || !explicitLink.classList.contains("mobile-only-side-link"))) {
      explicitLink.classList.add("active");
      revealTabForLink(explicitLink);
      return;
    }
    const matching = sidebar.querySelector(`[data-mobile-nav="${activeView}"]`);
    if (matching) {
      matching.classList.add("active");
      revealTabForLink(matching);
    }
  }

  function setMobileHomeView(view, { scroll = true, updateHash = false, explicitLink = null } = {}) {
    if (!isHome || isCrawler) return;
    const nextView = VIEW_LABELS[view] ? view : "portal";
    document.body.dataset.mobileView = nextView;
    const titleEl = document.getElementById("mobileSectionTitle");
    if (titleEl) titleEl.textContent = VIEW_LABELS[nextView] || "Home";

    syncSidebarActive(nextView, explicitLink);

    if (updateHash && mobileMq.matches) {
      const targetUrl = nextView === "portal"
        ? (window.location.pathname + window.location.search)
        : `#${nextView}`;
      try { window.history.replaceState(null, "", targetUrl); } catch { /* ignore */ }
    }

    if (!window.matchMedia("(min-width: 1080px)").matches) {
      setDrawerOpen(false);
    }
    if (scroll && mobileMq.matches) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  if (isHome && !isCrawler) {
    setMobileHomeView(viewFromHash(window.location.hash), { scroll: false, updateHash: false });
    window.addEventListener("hashchange", () => {
      if (mobileMq.matches) {
        setMobileHomeView(viewFromHash(window.location.hash), { scroll: true, updateHash: false });
      }
    });
    const onViewportChange = () => {
      syncSidebarActive(document.body.dataset.mobileView || "portal");
    };
    if (mobileMq.addEventListener) mobileMq.addEventListener("change", onViewportChange);
    else if (mobileMq.addListener) mobileMq.addListener(onViewportChange);
  }

  document.addEventListener("click", event => {
    const navTarget = event.target.closest("[data-mobile-nav]");
    if (navTarget && isHome && !isCrawler && mobileMq.matches) {
      const targetView = navTarget.getAttribute("data-mobile-nav");
      if (targetView && VIEW_LABELS[targetView]) {
        event.preventDefault();
        setMobileHomeView(targetView, {
          scroll: true,
          updateHash: true,
          explicitLink: navTarget.classList.contains("home-side-link") ? navTarget : null
        });
        return;
      }
    }

    const inPageAnchor = event.target.closest('a[href^="#"]');
    if (inPageAnchor && isHome && !isCrawler && mobileMq.matches) {
      const v = viewFromHash(inPageAnchor.getAttribute("href"));
      if (v && v !== "portal") {
        event.preventDefault();
        setMobileHomeView(v, { scroll: true, updateHash: true });
      }
    }
  });

  sidebar.addEventListener("click", event => {
    const link = event.target.closest("a.home-side-link, button.home-side-link");
    if (!link) return;
    if (link.tagName === "A") {
      sidebar.querySelectorAll(".home-side-link.active").forEach(a => a.classList.remove("active"));
      link.classList.add("active");
    }
    if (!window.matchMedia("(min-width: 1080px)").matches) setDrawerOpen(false);
  });
})();

// ---------- YouTube-style Mobile Bottom Nav Bar & Settings Sheet ----------
// Active only on mobile screens (<= 860px via CSS). Desktop stays 100% untouched.
(() => {
  if (!document.body) return;
  const path = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  const isExcluded =
    document.body.classList.contains("admin") ||
    document.body.classList.contains("ws-body") ||
    path.includes("wm-ops-7x9k") ||
    path === "admin-report.html" ||
    path === "workspace.html" ||
    path === "pending.html" ||
    path === "verify-email.html";
  if (isExcluded) return;
  if (document.getElementById("wmAppBottomBar")) return;

  document.body.classList.add("has-wm-app-nav");

  const LOGO_SRC = "/assets/icon-96.png?v=2028";

  const isHome = path === "" || path === "index.html";
  const isBazaar = path === "shops.html";
  const isPost = path === "post.html";
  const isMyShop = path === "shop-manager.html";
  const isSettingsGroup = [
    "about.html", "contact.html", "heroes.html", "community.html",
    "partners.html", "lost-found.html", "earn.html", "profile.html",
    "login.html", "signup.html", "chat.html", "certificate.html"
  ].includes(path);

  const nav = document.createElement("nav");
  nav.id = "wmAppBottomBar";
  nav.className = "wm-app-bottom-bar";
  nav.setAttribute("aria-label", "Mobile app navigation");
  const authParams = (path === "login.html" || path === "signup.html")
    ? new URLSearchParams(location.search)
    : null;
  const authPortalHint = authParams ? String(authParams.get("portal") || "").toLowerCase() : "";
  const authNextPage = authParams ? String(authParams.get("next") || "").split(/[?#]/)[0].toLowerCase() : "";
  const isAuthCommerce = Boolean(authParams && (
    ["shop", "seller", "myshop", "bazaar", "shopping", "shops", "earn", "earning", "partner", "partners", "reseller"].includes(authPortalHint) ||
    ["shop-manager.html", "shops.html", "partners.html", "earn.html", "bazaar-guide.html"].includes(authNextPage)
  ));
  const isAuthLostFound = Boolean(authParams && !isAuthCommerce);
  const isLostFoundGroup = isAuthLostFound || [
    "lost-found.html", "heroes.html", "community.html", "post.html", "chat.html", "certificate.html"
  ].includes(path);
  const isBazaarGroup = isAuthCommerce || [
    "shops.html", "partners.html", "earn.html", "shop-manager.html", "bazaar-guide.html"
  ].includes(path);
  const isHeroWall = path === "heroes.html";
  const isCommunity = path === "community.html";
  const isLostFound = path === "lost-found.html";
  const isPartners = path === "partners.html";
  const isBazaarGuide = path === "bazaar-guide.html" || path === "earn.html";
  const isProfile = path === "profile.html";
  const isDealsHash = isBazaar && (location.hash === "#deals");

  const switchIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/></svg>';

  const settingsBtnIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>';
  const isLfSettingActive = isHeroWall || isCommunity;

  if (isLostFoundGroup) {
    // STRICT LOST & FOUND BAR — Home | Talash | + Post | Meri Post | Setting
    // Zero Bazaar / My Shop / Reseller / Partner links
    nav.setAttribute("aria-label", "Lost and Found navigation");
    nav.innerHTML =
      `<a class="wm-bnav-item${isLostFound ? " is-active" : ""}" href="lost-found.html"${isLostFound ? ' aria-current="page"' : ""}>` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1V9.5"/></svg></span>' +
        "<span>Home</span>" +
      "</a>" +
      `<a class="wm-bnav-item" href="lost-found.html#lfSearchSection" aria-label="Talash karo">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg></span>' +
        "<span>Talash</span>" +
      "</a>" +
      `<a class="wm-bnav-item wm-bnav-post${isPost ? " is-active" : ""}" href="lost-found.html?create=1" data-requires-auth="1" aria-label="Post Lost or Found item"${isPost ? ' aria-current="page"' : ""}>` +
        '<span class="wm-bnav-fab" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg></span>' +
        "<span>Post</span>" +
      "</a>" +
      `<a class="wm-bnav-item${path === "chat.html" ? " is-active" : ""}" href="workspace.html#posts" data-requires-auth="1" aria-label="Meri Post aur Workspace">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8 9h8M8 13h8M8 17h5"/></svg></span>' +
        "<span>Meri Post</span>" +
      "</a>" +
      `<button type="button" class="wm-bnav-item wm-bnav-settings${isLfSettingActive ? " is-active" : ""}" id="wmAppSettingsBtn" aria-controls="wmMobileSheet" aria-expanded="false">` +
        `<span class="wm-bnav-ico" aria-hidden="true">${settingsBtnIcon}</span>` +
        "<span>Setting</span>" +
      "</button>";
  } else if (isBazaarGroup) {
    // STRICT BAZAAR & SHOP CREATOR BAR — Zero Lost & Found / Hero Wall / Post links
    nav.setAttribute("aria-label", "Bazaar and Shop navigation");
    nav.innerHTML =
      `<a class="wm-bnav-item${isBazaar && !isDealsHash ? " is-active" : ""}" href="shops.html"${isBazaar && !isDealsHash ? ' aria-current="page"' : ""}>` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg></span>' +
        "<span>Bazaar</span>" +
      "</a>" +
      `<a class="wm-bnav-item${isDealsHash ? " is-active" : ""}" href="shops.html#deals">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg></span>' +
        "<span>Deals</span>" +
      "</a>" +
      `<a class="wm-bnav-item wm-bnav-post${isMyShop ? " is-active" : ""}" href="shop-manager.html" data-requires-auth="1" aria-label="My Shop"${isMyShop ? ' aria-current="page"' : ""}>` +
        '<span class="wm-bnav-fab wm-bnav-fab-gold" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.6-5h14.8L21 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/></svg></span>' +
        "<span>My Shop</span>" +
      "</a>" +
      `<a class="wm-bnav-item${isPartners ? " is-active" : ""}" href="partners.html"${isPartners ? ' aria-current="page"' : ""}>` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg></span>' +
        "<span>Earning</span>" +
      "</a>" +
      `<button type="button" class="wm-bnav-item wm-bnav-settings${isBazaarGuide ? " is-active" : ""}" id="wmAppSettingsBtn" aria-controls="wmMobileSheet" aria-expanded="false">` +
        `<span class="wm-bnav-ico" aria-hidden="true">${settingsBtnIcon}</span>` +
        "<span>Setting</span>" +
      "</button>";
  } else {
    // GENERAL PAGES (Home fallback, Profile, Login, About, Contact)
    nav.innerHTML =
      `<a class="wm-bnav-item${isHome ? " is-active" : ""}" href="index.html?welcome=1"${isHome ? ' aria-current="page"' : ""}>` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1V9.5"/></svg></span>' +
        "<span>Portal</span>" +
      "</a>" +
      `<a class="wm-bnav-item" href="lost-found.html">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg></span>' +
        "<span>Lost &amp; Found</span>" +
      "</a>" +
      `<a class="wm-bnav-item" href="shops.html">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg></span>' +
        "<span>Bazaar</span>" +
      "</a>" +
      `<a class="wm-bnav-item${isProfile ? " is-active" : ""}" href="profile.html" data-requires-auth="1">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></span>' +
        "<span>Profile</span>" +
      "</a>" +
      `<button type="button" class="wm-bnav-item wm-bnav-settings${isSettingsGroup ? " is-active" : ""}" id="wmAppSettingsBtn" aria-controls="wmMobileSheet" aria-expanded="false">` +
        '<span class="wm-bnav-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg></span>' +
        "<span>Settings</span>" +
      "</button>";
  }

  const backdrop = document.createElement("div");
  backdrop.id = "wmMobileSheetBackdrop";
  backdrop.className = "wm-sheet-backdrop";
  backdrop.hidden = true;

  const sheet = document.createElement("aside");
  sheet.id = "wmMobileSheet";
  sheet.className = "wm-mobile-sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "wmSheetTitle");
  sheet.hidden = true;

  const installHidden =
    window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

  const sheetHeaderSubtitle = isLostFoundGroup
    ? "Lost & Found Menu"
    : isBazaarGroup
      ? "Bazaar & Kamai Menu"
      : "Mera Menu";
  const sheetGridHtml = isLostFoundGroup
    ? '<div class="wm-sheet-label">Lost &amp; Found</div>' +
      '<div class="wm-sheet-grid">' +
        '<a class="wm-sheet-tile" href="workspace.html" data-requires-auth="1">' +
          '<span class="wm-st-ico is-emerald"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg></span>' +
          "<strong>User Workspace</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="chat.html" data-requires-auth="1">' +
          '<span class="wm-st-ico is-teal"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span>' +
          "<strong>Live Chat</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="heroes.html">' +
          '<span class="wm-st-ico is-gold"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg></span>' +
          "<strong>Hero Wall</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="community.html">' +
          '<span class="wm-st-ico is-green"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>' +
          "<strong>Community</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="about.html">' +
          '<span class="wm-st-ico is-emerald"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg></span>' +
          "<strong>About</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="contact.html">' +
          '<span class="wm-st-ico is-gold"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z"/></svg></span>' +
          "<strong>Contact</strong>" +
        "</a>" +
      "</div>" +
      '<div class="wm-sheet-label">Maloomat Aur Madad</div>' +
      '<div class="wm-sheet-list">' +
        '<a class="wm-sheet-row" href="about.html#safety"><span>Hifazat Ke Usool</span><span class="wm-sr-arrow">›</span></a>' +
        '<a class="wm-sheet-row" href="about.html#rules"><span>Community Ke Usool</span><span class="wm-sr-arrow">›</span></a>' +
        '<a class="wm-sheet-row" href="index.html?welcome=1"><span>Portal Badlo</span><span class="wm-sr-arrow">›</span></a>' +
        `<button type="button" class="wm-sheet-row wm-sheet-install" data-install-app${installHidden ? " hidden" : ""}><span>App Lagao</span><span class="wm-sr-badge">FREE</span></button>` +
      "</div>"
    : isBazaarGroup
      ? '<div class="wm-sheet-label">Dukaan Aur Kamai</div>' +
        '<div class="wm-sheet-grid">' +
          '<a class="wm-sheet-tile" href="shop-manager.html" data-requires-auth="1">' +
            '<span class="wm-st-ico is-green"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.6-5h14.8L21 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/></svg></span>' +
            "<strong>My Shop</strong>" +
          "</a>" +
          '<a class="wm-sheet-tile" href="partners.html#reseller">' +
            '<span class="wm-st-ico is-teal"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg></span>' +
            "<strong>Reseller</strong>" +
          "</a>" +
          '<a class="wm-sheet-tile" href="partners.html#partner">' +
            '<span class="wm-st-ico is-emerald"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>' +
            "<strong>Partner</strong>" +
          "</a>" +
          '<a class="wm-sheet-tile" href="bazaar-guide.html">' +
            '<span class="wm-st-ico is-gold"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg></span>' +
            "<strong>Kamao Guide</strong>" +
          "</a>" +
          '<a class="wm-sheet-tile" href="about.html">' +
            '<span class="wm-st-ico is-emerald"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg></span>' +
            "<strong>About</strong>" +
          "</a>" +
          '<a class="wm-sheet-tile" href="contact.html">' +
            '<span class="wm-st-ico is-gold"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z"/></svg></span>' +
            "<strong>Contact</strong>" +
          "</a>" +
        "</div>" +
        '<div class="wm-sheet-label">Seekho Aur Madad</div>' +
        '<div class="wm-sheet-list">' +
          '<a class="wm-sheet-row" href="bazaar-guide.html#shop"><span>Dukaan Kaise Banayein</span><span class="wm-sr-arrow">›</span></a>' +
          '<a class="wm-sheet-row" href="bazaar-guide.html#reseller"><span>Reseller Kaise Kamao</span><span class="wm-sr-arrow">›</span></a>' +
          '<a class="wm-sheet-row" href="bazaar-guide.html#partner"><span>Partner Kaise Kamao</span><span class="wm-sr-arrow">›</span></a>' +
          '<a class="wm-sheet-row" href="earn.html"><span>Deal &amp; Boost Plans</span><span class="wm-sr-arrow">›</span></a>' +
          '<a class="wm-sheet-row" href="index.html?welcome=1"><span>Portal Badlo</span><span class="wm-sr-arrow">›</span></a>' +
          `<button type="button" class="wm-sheet-row wm-sheet-install" data-install-app${installHidden ? " hidden" : ""}><span>App Lagao</span><span class="wm-sr-badge">FREE</span></button>` +
        "</div>"
      : '<div class="wm-sheet-label">Portals</div>' +
      '<div class="wm-sheet-grid">' +
        '<a class="wm-sheet-tile" href="shop-manager.html" data-requires-auth="1">' +
          '<span class="wm-st-ico is-green"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.6-5h14.8L21 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/></svg></span>' +
          "<strong>My Shop</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="partners.html#reseller" data-requires-auth="1">' +
          '<span class="wm-st-ico is-teal"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg></span>' +
          "<strong>Reseller Dashboard</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="lost-found.html">' +
          '<span class="wm-st-ico is-emerald"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6l-7-3Z"/><circle cx="12" cy="11.5" r="2.2"/></svg></span>' +
          "<strong>Lost &amp; Found</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="partners.html">' +
          '<span class="wm-st-ico is-teal"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>' +
          "<strong>Partners</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="heroes.html">' +
          '<span class="wm-st-ico is-gold"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg></span>' +
          "<strong>Hero Wall</strong>" +
        "</a>" +
        '<a class="wm-sheet-tile" href="community.html">' +
          '<span class="wm-st-ico is-emerald"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span>' +
          "<strong>Community</strong>" +
        "</a>" +
      "</div>" +
      '<div class="wm-sheet-label">Maloomat Aur Madad</div>' +
      '<div class="wm-sheet-list">' +
        '<a class="wm-sheet-row" href="about.html"><span>Ham Kon Hain</span><span class="wm-sr-arrow">›</span></a>' +
        '<a class="wm-sheet-row" href="contact.html"><span>Rabta Karo</span><span class="wm-sr-arrow">›</span></a>' +
        '<a class="wm-sheet-row" href="about.html#safety"><span>Hifazat Ke Usool</span><span class="wm-sr-arrow">›</span></a>' +
        '<a class="wm-sheet-row" href="about.html#rules"><span>Community Ke Usool</span><span class="wm-sr-arrow">›</span></a>' +
        `<button type="button" class="wm-sheet-row wm-sheet-install" data-install-app${installHidden ? " hidden" : ""}><span>App Lagao</span><span class="wm-sr-badge">FREE</span></button>` +
      "</div>";

  sheet.innerHTML =
    '<div class="wm-sheet-handle" aria-hidden="true"></div>' +
    '<div class="wm-sheet-head">' +
      '<div class="wm-sheet-brand">' +
        `<img src="${LOGO_SRC}" referrerpolicy="no-referrer" alt="" width="34" height="34">` +
        `<div><strong id="wmSheetTitle">Wapas Mila</strong><span>${sheetHeaderSubtitle}</span></div>` +
      "</div>" +
      '<button type="button" class="wm-sheet-close" id="wmSheetClose" aria-label="Menu band karein">&times;</button>' +
    "</div>" +
    '<div class="wm-sheet-body">' +
      '<div class="wm-sheet-account" id="wmSheetAccount"></div>' +
      sheetGridHtml +
      '<button type="button" class="wm-sheet-logout" id="wmSheetLogoutBtn" hidden>Log Out</button>' +
      `<div class="wm-sheet-foot">&copy; ${Math.max(2027, new Date().getFullYear())} Wapas Mila · Shorkot, Punjab</div>` +
    "</div>";

  document.body.append(backdrop, sheet, nav);

  const settingsBtn = document.getElementById("wmAppSettingsBtn");
  const closeBtn = document.getElementById("wmSheetClose");
  const accountBox = document.getElementById("wmSheetAccount");
  const logoutActionBtn = document.getElementById("wmSheetLogoutBtn");
  const SESSION_USER_KEY = "wm_session_user";
  function readSessionHint() {
    try {
      const raw = localStorage.getItem(SESSION_USER_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.uid ? parsed : null;
    } catch {
      return null;
    }
  }
  function saveSessionHint(user) {
    if (!user?.uid) return;
    try {
      const prev = readSessionHint();
      const sameUid = prev && prev.uid === user.uid;
      localStorage.setItem(SESSION_USER_KEY, JSON.stringify({
        uid: user.uid,
        displayName: String(user.displayName || (sameUid ? prev.displayName : "") || "").trim(),
        email: String(user.email || (sameUid ? prev.email : "") || "").trim(),
        photoURL: String(user.photoURL || (sameUid ? prev.photoURL : "") || "").trim(),
        savedAt: Date.now()
      }));
    } catch { /* ignore */ }
  }
  function clearSessionHints() {
    try {
      localStorage.removeItem(SESSION_USER_KEY);
      localStorage.removeItem("wm_user_first_name");
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key && key.startsWith("wm_profile_hint_")) localStorage.removeItem(key);
      }
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith("wm_profile_hint_")) sessionStorage.removeItem(key);
      }
    } catch { /* ignore */ }
  }

  let sheetAuthUser = readSessionHint();
  let firebaseAuthRef = null;
  let firebaseSignOutFn = null;

  function renderSheetAccount(user) {
    if (!accountBox) return;
    const header = document.querySelector("header.nav");
    const headerLogoutBtn = header?.querySelector('[data-logout], #logoutBtn, button.btn-logout');
    const isSignedIn = Boolean(user || headerLogoutBtn);

    if (logoutActionBtn) logoutActionBtn.hidden = !isSignedIn;

    if (isSignedIn) {
      const displayName = String(
        user?.displayName ||
        (user?.email ? user.email.split("@")[0] : "") ||
        "Mera Account"
      ).trim().slice(0, 60);
      const initials = displayName
        .split(/\s+/)
        .map(p => p.charAt(0))
        .join("")
        .slice(0, 2)
        .toUpperCase() || "WM";
      const photoUrl = String(user?.photoURL || "").trim();

      const card = document.createElement("div");
      card.className = "wm-sa-profile";

      const avatar = document.createElement("div");
      avatar.className = "wm-sa-avatar";
      if (photoUrl) {
        const img = document.createElement("img");
        img.src = photoUrl;
        img.alt = displayName;
        img.referrerPolicy = "no-referrer";
        img.addEventListener("error", () => {
          img.remove();
          avatar.textContent = initials;
        }, { once: true });
        avatar.appendChild(img);
      } else {
        avatar.textContent = initials;
      }

      const info = document.createElement("div");
      info.className = "wm-sa-info";
      const strong = document.createElement("strong");
      strong.textContent = displayName;
      const small = document.createElement("small");
      small.textContent = user?.email || "Verified Account";
      info.append(strong, small);

      const shortcutLink = document.createElement("a");
      shortcutLink.className = "wm-sa-orders";
      shortcutLink.href = isLostFoundGroup
        ? "workspace.html"
        : (isMyShop || authPortalHint === "shop" || authNextPage === "shop-manager.html")
          ? "shop-manager.html"
          : (isPartners || authPortalHint === "earn" || authNextPage === "partners.html")
            ? "partners.html"
            : "shops.html?open=orders";
      shortcutLink.textContent = isLostFoundGroup
        ? "Workspace"
        : (isMyShop || authPortalHint === "shop" || authNextPage === "shop-manager.html")
          ? "My Shop"
          : (isPartners || authPortalHint === "earn" || authNextPage === "partners.html")
            ? "Earning"
            : "Mere Order";

      card.append(avatar, info, shortcutLink);
      accountBox.replaceChildren(card);
    } else {
      const sheetNext = isMyShop
        ? "shop-manager.html"
        : isPartners
          ? "partners.html"
          : isBazaar
            ? "shops.html"
            : isLostFoundGroup
              ? "workspace.html"
              : "";
      const sheetPortal = isMyShop ? "shop" : isPartners ? "earn" : isBazaar ? "bazaar" : "";
      const sheetQs = sheetNext
        ? `?next=${encodeURIComponent(sheetNext)}${sheetPortal ? `&portal=${sheetPortal}` : ""}`
        : "";
      accountBox.innerHTML =
        '<div class="wm-sa-row">' +
          `<a class="wm-sa-btn wm-sa-primary" href="signup.html${sheetQs}">Sign Up Free →</a>` +
          `<a class="wm-sa-btn wm-sa-outline" href="login.html${sheetQs}">Log In</a>` +
        "</div>";
    }
  }

  function syncSheetAccount() {
    renderSheetAccount(sheetAuthUser);
  }

  // Bind real Firebase Auth user state so name, photo, Mere Order & Log Out work on every page
  (async () => {
    try {
      const [cfgMod, authMod] = await Promise.all([
        import("./firebase-config.js"),
        import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js")
      ]);
      if (cfgMod?.auth && authMod?.onAuthStateChanged) {
        firebaseAuthRef = cfgMod.auth;
        firebaseSignOutFn = authMod.signOut;
        authMod.onAuthStateChanged(cfgMod.auth, user => {
          sheetAuthUser = user || null;
          if (user) saveSessionHint(user);
          else clearSessionHints();
          renderSheetAccount(sheetAuthUser);
        });
      }
    } catch { /* fallback to header detection if module unavailable */ }
  })();

  logoutActionBtn?.addEventListener("click", async () => {
    logoutActionBtn.disabled = true;
    logoutActionBtn.textContent = "Logging out...";
    clearSessionHints();
    try {
      if (firebaseAuthRef && firebaseSignOutFn) {
        await firebaseSignOutFn(firebaseAuthRef);
      } else {
        const headerLogout = document.querySelector('header.nav [data-logout], header.nav #logoutBtn, header.nav button.btn-logout');
        if (headerLogout) headerLogout.click();
      }
    } catch { /* ignore */ }
    setSheetOpen(false);
    location.href = "index.html";
  });

  function setSheetOpen(open) {
    sheet.hidden = !open;
    backdrop.hidden = !open;
    document.body.classList.toggle("wm-sheet-open", open);
    settingsBtn?.setAttribute("aria-expanded", String(open));
    document.querySelectorAll("[data-wm-open-settings]").forEach(btn => {
      btn.setAttribute("aria-expanded", String(open));
    });
    if (open) {
      syncSheetAccount();
      requestAnimationFrame(() => {
        sheet.classList.add("is-open");
        backdrop.classList.add("is-open");
      });
    } else {
      sheet.classList.remove("is-open");
      backdrop.classList.remove("is-open");
    }
  }

  settingsBtn?.addEventListener("click", () => {
    setSheetOpen(sheet.hidden);
  });
  document.addEventListener("click", e => {
    const trigger = e.target.closest("[data-wm-open-settings]");
    if (!trigger) return;
    e.preventDefault();
    setSheetOpen(sheet.hidden);
  });
  closeBtn?.addEventListener("click", () => setSheetOpen(false));
  backdrop.addEventListener("click", () => setSheetOpen(false));
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !sheet.hidden) setSheetOpen(false);
  });
  sheet.addEventListener("click", event => {
    if (event.target.closest("a, [data-install-app]")) {
      setSheetOpen(false);
    }
  });

  syncSheetAccount();
  const header = document.querySelector("header.nav");
  if (header) {
    new MutationObserver(syncSheetAccount).observe(header, { childList: true, subtree: true });
  }
})();

// ---------- Signature Wapas Mila Notification Bell (Shop, Reseller, Partner & Member Approvals) ----------
(() => {
  if (document.getElementById("wmBellLoader")) return;
  const path = String(location.pathname || "");
  if (path.startsWith("/wm-ops-7x9k") || path.includes("private-admin")) return;
  const isCrawler = /Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google|Bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Applebot/i.test(navigator.userAgent || "");
  if (isCrawler) return;
  const script = document.createElement("script");
  script.id = "wmBellLoader";
  script.type = "module";
  script.src = "wm-bell.js?v=1";
  document.head.appendChild(script);
})();
