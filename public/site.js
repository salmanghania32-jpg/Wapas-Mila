document.querySelectorAll("#yr").forEach(element => {
  element.textContent = String(new Date().getFullYear());
});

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

// ---------- header corner: Install App + Login / Sign up (or Logout) ----------
// Pages build their nav links with different scripts; this keeps the account buttons
// pinned in the header corner (always visible, also on phones) without touching those scripts.
(() => {
  const header = document.querySelector("header.nav");
  const navLinks = document.getElementById("navLinks");
  if (!header || !navLinks) return;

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
    if (buttons.length) {
      actions.querySelectorAll("[data-moved]").forEach(node => node.remove());
      buttons.forEach(node => { node.dataset.moved = "1"; node.classList.add("btn-sm"); actions.appendChild(node); });
    }
    if (navLinks.lastElementChild !== extras) navLinks.appendChild(extras);
    syncLang();
    moving = false;
  }
  new MutationObserver(arrange).observe(navLinks, { childList: true });
  new MutationObserver(syncLang).observe(header, { childList: true, subtree: true, characterData: true });
  arrange();
})();
