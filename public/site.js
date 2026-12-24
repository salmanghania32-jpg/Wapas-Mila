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
  if (!header) return;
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
// Inner pages use #navLinks; the homepage intentionally keeps these inside the left sidebar.
(() => {
  const header = document.querySelector("header.nav");
  const navLinks = document.getElementById("navLinks");
  if (!header || !navLinks || document.body?.dataset?.page === "home") return;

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
    actions.querySelectorAll("[data-moved]").forEach(node => node.remove());
    buttons.forEach(node => { node.dataset.moved = "1"; node.classList.add("btn-sm"); actions.appendChild(node); });
    actions.classList.toggle("has-moved", buttons.length > 0);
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

