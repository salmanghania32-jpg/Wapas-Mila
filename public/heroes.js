import { auth } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getProfile, canAccess, logout } from "./auth.js";
import {
  sanitizeFirstName,
  sanitizeCity,
  formatRelativeDays,
  formatReturnItemLabel,
  normalizeHeroRecord,
  filterAndSortHeroes,
  buildPodium
} from "./hero-wall-logic.js";
import "./pwa.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const THANKED_KEY = "wm_hero_thanked_v1";

let allHeroes = [];
let monthlyChampions = null;
let monthlyTotalReturned = 0;
let allTimeTotalReturned = 0;
let activeTab = "month";
let selectedCity = "";
let showAllCards = false;
let currentUser = null;
let myProfile = null;

function readThankedSet() {
  try {
    const arr = JSON.parse(localStorage.getItem(THANKED_KEY) || "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveThankedSet(set) {
  try {
    localStorage.setItem(THANKED_KEY, JSON.stringify([...set].slice(0, 200)));
  } catch { /* ignore */ }
}

const thankedSet = readThankedSet();

function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function makeItemSvg(kind) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const defs = {
    phone: ['<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10 18.5h4"/>'],
    id: ['<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><circle cx="8.5" cy="11.5" r="2"/><path d="M13 10h5M13 14h4"/>'],
    wallet: ['<rect x="2.5" y="6" width="19" height="13" rx="2.5"/><path d="M16 12.5h5.5M2.5 10h19"/>'],
    key: ['<circle cx="8" cy="12" r="4"/><path d="m12 12 9 0M18 12v3M21 12v2"/>'],
    bag: ['<path d="M5 8h14l1 12H4L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'],
    doc: ['<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>'],
    bike: ['<circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17 10 9h4l4 8M10 9l-1-3"/>'],
    gift: ['<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/>']
  };
  svg.innerHTML = (defs[kind] || defs.gift).join("");
  return svg;
}

function makeAvatar(hero, sizeCls = "") {
  const first = sanitizeFirstName(hero.firstName || "Hero");
  const initial = first.slice(0, 1).toUpperCase();
  const wrap = h("div", { class: `hw-avatar ${sizeCls}` });
  if (hero.photoUrl) {
    const img = h("img", {
      src: hero.photoUrl,
      alt: first,
      loading: "lazy",
      referrerpolicy: "no-referrer"
    });
    img.addEventListener("error", () => {
      img.remove();
      wrap.textContent = initial;
    }, { once: true });
    wrap.append(img);
  } else {
    wrap.textContent = initial;
  }
  return wrap;
}

function showMsg(text, kind = "info") {
  const el = $("#heroMsg");
  if (!el) return;
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `alert ${kind === "error" ? "alert-error" : kind === "success" ? "alert-success" : "alert-info"}`;
  el.textContent = text;
}

function updateHeaderSubtitle() {
  const el = $("#hwSubtitle");
  if (!el) return;
  const cityLabel = selectedCity ? sanitizeCity(selectedCity) : "Shorkot";
  el.replaceChildren(
    document.createTextNode(`${cityLabel} ke Nek Log,`),
    document.createElement("br"),
    document.createTextNode("Jinhon ne khoi cheez wapas ki.")
  );
}

function updateMonthlyCounter() {
  const el = $("#hwMonthCounter");
  if (!el) return;
  const n = activeTab === "all" ? allTimeTotalReturned : monthlyTotalReturned;
  const label = activeTab === "all"
    ? ["Ab tak ", " cheezen wapas mileen."]
    : ["Is mahine ", " cheezen wapas mileen."];
  el.replaceChildren(
    document.createTextNode(label[0]),
    h("strong", { text: String(n) }),
    document.createTextNode(label[1])
  );
}

function makeCrownSvg() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = '<path d="M5 17 3 8l5 3 4-6 4 6 5-3-2 9H5Zm0 2h14v2H5v-2Z"/>';
  return svg;
}

function renderPodiumSlot(hero, rank) {
  if (!hero) {
    return h("div", { class: `hw-pod-slot is-rank-${rank} is-empty` },
      h("div", { class: "hw-pod-avatar-wrap" },
        h("div", { class: "hw-avatar hw-pod-avatar is-ghost", text: "?" })
      ),
      h("div", { class: "hw-pod-base" },
        h("span", { class: "hw-pod-num", text: String(rank) }),
        h("strong", { text: "Khali" }),
        h("span", { class: "hw-pod-count", text: "Pehle Hero bano" })
      )
    );
  }
  const count = activeTab === "month" ? hero.monthlyReturns : hero.verifiedReturns;
  return h("article", { class: `hw-pod-slot is-rank-${rank}` },
    rank === 1 ? h("span", { class: "hw-crown", "aria-hidden": "true" }, makeCrownSvg()) : null,
    h("div", { class: "hw-pod-avatar-wrap" },
      makeAvatar(hero, "hw-pod-avatar"),
      h("span", { class: "hw-pod-medal", text: `Number ${rank}` })
    ),
    h("div", { class: "hw-pod-base" },
      h("span", { class: "hw-pod-num", text: String(rank) }),
      h("strong", { text: sanitizeFirstName(hero.firstName) }),
      h("span", { class: "hw-pod-count", text: `${count} cheezen wapas keen` })
    )
  );
}

function renderHeroCard(hero) {
  const first = sanitizeFirstName(hero.firstName);
  const city = sanitizeCity(hero.city);
  const item = formatReturnItemLabel(hero.lastItemTitle, hero.lastItemCategory);
  const when = formatRelativeDays(hero.lastReturnedAt);
  const alreadyThanked = thankedSet.has(hero.uid);
  const thanksCount = Math.max(0, Math.floor(Number(hero.thanksCount) || 0));

  const countEl = h("span", { class: "hw-hc-thanks-txt", text: `${thanksCount} logo ne shukriya kaha` });
  const btnEl = h("button", {
    type: "button",
    class: `hw-thank-btn${alreadyThanked ? " is-done" : ""}`,
    "aria-label": `${first} ko shukriya kaho`,
    onclick: async () => {
      if (thankedSet.has(hero.uid)) return;
      thankedSet.add(hero.uid);
      saveThankedSet(thankedSet);
      hero.thanksCount = (Number(hero.thanksCount) || 0) + 1;
      btnEl.classList.add("is-done");
      btnEl.textContent = "♥ Shukriya Bheja";
      countEl.textContent = `${hero.thanksCount} logo ne shukriya kaha`;
      try {
        const res = await fetch(`/api/public/hero-wall/${encodeURIComponent(hero.uid)}/thank`, { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (res.ok && Number.isFinite(data.thanksCount)) {
          hero.thanksCount = data.thanksCount;
          countEl.textContent = `${data.thanksCount} logo ne shukriya kaha`;
        }
      } catch { /* optimistic count remains cleanly */ }
    }
  }, alreadyThanked ? "♥ Shukriya Bheja" : "♥ Shukriya");

  return h("article", { class: "hw-card" },
    h("div", { class: "hw-card-main" },
      h("div", { class: "hw-hc-person" },
        h("div", { class: "hw-hc-ava-wrap" },
          makeAvatar(hero, "hw-hc-ava"),
          h("span", { class: "hw-hc-tick", "aria-label": "Verified", text: "✓" })
        ),
        h("div", { class: "hw-hc-name" },
          h("strong", { text: first }),
          h("span", { class: "hw-hc-city", text: `📍 ${city}` })
        )
      ),
      h("div", { class: "hw-hc-item" },
        h("span", { class: "hw-hc-item-ico", "aria-hidden": "true" }, makeItemSvg(item.icon)),
        h("div", { class: "hw-hc-item-txt" },
          h("strong", { text: item.title }),
          h("span", { text: item.sub }),
          h("small", { text: `◷ ${when}` })
        )
      ),
      h("span", { class: "hw-verified-pill", text: "✓ Verified" })
    ),
    h("div", { class: "hw-card-foot" },
      btnEl,
      countEl
    )
  );
}

function renderEmptyWall() {
  const podiumEl = $("#hwPodium");
  const listEl = $("#hwCardsList");
  const podiumSec = $("#hwPodiumSection");
  if (podiumSec) podiumSec.hidden = true;
  if (podiumEl) podiumEl.replaceChildren();
  if (listEl) {
    listEl.replaceChildren(
      h("div", { class: "hw-empty-card" },
        h("span", { class: "hw-empty-crown", "aria-hidden": "true" }, makeCrownSvg()),
        h("h3", { text: "Pehle Hero tum bano" }),
        h("p", { text: "Jab dono parties return confirm karein aur Admin approve kare, to aap ka naam aur city yahan Hero Wall par chamkega." }),
        h("a", { class: "btn btn-sm hw-empty-btn", href: "lost-found.html?create=1" }, "Post Lagao ›")
      )
    );
  }
}

function renderMinePanel() {
  const panel = $("#hwMinePanel");
  if (!panel) return;
  if (!currentUser) {
    panel.replaceChildren(
      h("div", { class: "hw-empty-card" },
        h("span", { class: "hw-empty-crown", "aria-hidden": "true" }, makeCrownSvg()),
        h("h3", { text: "Apni Hero Kahani Dekho" }),
        h("p", { text: "Login kar ke apne verified returns, monthly stars aur rank check karo." }),
        h("div", { class: "hw-mine-actions" },
          h("a", { class: "btn btn-sm", href: "login.html?next=heroes.html" }, "Log In"),
          h("a", { class: "btn btn-outline btn-sm", href: "lost-found.html?create=1" }, "Post Lagao")
        )
      )
    );
    return;
  }

  const mine = allHeroes.find(x => x.uid === currentUser.uid);
  const first = sanitizeFirstName(myProfile?.publicAlias || myProfile?.fullName || currentUser.displayName || "Hero");
  const city = sanitizeCity(myProfile?.cityName || selectedCity || "Shorkot");

  if (!mine) {
    panel.replaceChildren(
      h("div", { class: "hw-empty-card" },
        h("span", { class: "hw-empty-crown", "aria-hidden": "true" }, makeCrownSvg()),
        h("h3", { text: `${first}, Pehle Hero tum bano!` }),
        h("p", { text: "Abhi aap ka koi admin-approved return darj nahi hua. Kisi ki khoi cheez wapas kar ke dono parties se confirm karwayein aur Hero ban jayein." }),
        h("a", { class: "btn btn-sm", href: "lost-found.html?create=1" }, "Post Lagao ›")
      )
    );
    return;
  }

  const rankList = filterAndSortHeroes(allHeroes, { tab: "all", city: "" });
  const myRank = rankList.findIndex(x => x.uid === mine.uid) + 1;

  panel.replaceChildren(
    h("div", { class: "hw-mine-card" },
      h("div", { class: "hw-mine-head" },
        makeAvatar(mine, "hw-hc-ava"),
        h("div", {},
          h("strong", { text: `${first} ✓` }),
          h("span", { text: `📍 ${city} · Number ${myRank || "—"}` })
        )
      ),
      h("div", { class: "hw-mine-stats" },
        h("div", {}, h("strong", { text: String(mine.verifiedReturns) }), h("span", { text: "Kul Wapsi" })),
        h("div", {}, h("strong", { text: String(mine.monthlyReturns) }), h("span", { text: "Is Mahine" })),
        h("div", {}, h("strong", { text: String(mine.thanksCount) }), h("span", { text: "Shukriya" }))
      ),
      h("p", { class: "hw-mine-privacy", text: "Privacy: Hero Wall par sirf aap ka pehla naam aur shehar dikhta hai — mobile ya CNIC kabhi nahi." })
    )
  );
}

function renderWall() {
  updateHeaderSubtitle();
  updateMonthlyCounter();

  $$("[data-hw-tab]").forEach(btn => {
    const isOn = btn.dataset.hwTab === activeTab;
    btn.classList.toggle("is-active", isOn);
    btn.setAttribute("aria-selected", String(isOn));
  });

  const wallPanel = $("#hwWallPanel");
  const minePanel = $("#hwMinePanel");
  if (activeTab === "mine") {
    if (wallPanel) wallPanel.hidden = true;
    if (minePanel) minePanel.hidden = false;
    renderMinePanel();
    return;
  }
  if (wallPanel) wallPanel.hidden = false;
  if (minePanel) minePanel.hidden = true;

  let ranked = filterAndSortHeroes(allHeroes, { tab: activeTab, city: selectedCity });
  // If current month has 0 heroes yet but all-time approved heroes exist, keep the monthly tab truthful with an empty prompt
  if (!ranked.length) {
    renderEmptyWall();
    return;
  }

  const podiumSec = $("#hwPodiumSection");
  const podiumEl = $("#hwPodium");
  const listEl = $("#hwCardsList");
  const podium = buildPodium(ranked);
  if (podiumSec) podiumSec.hidden = false;
  if (podiumEl) {
    // Visual order: #2 left, #1 center (taller with crown), #3 right
    podiumEl.replaceChildren(
      renderPodiumSlot(podium.second, 2),
      renderPodiumSlot(podium.first, 1),
      renderPodiumSlot(podium.third, 3)
    );
  }
  if (listEl) {
    const visible = showAllCards ? ranked : ranked.slice(0, 6);
    listEl.replaceChildren(...visible.map(renderHeroCard));
  }
}

async function loadHeroes() {
  try {
    const res = await fetch("/api/public/hero-wall");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Hero Wall load nahi ho saka.");
    const monthKey = data.monthKey;
    allHeroes = (Array.isArray(data.heroes) ? data.heroes : []).map(h => normalizeHeroRecord(h, monthKey));
    monthlyChampions = data.monthlyChampions || null;
    monthlyTotalReturned = Math.max(0, Math.floor(Number(data.monthlyTotalReturned) || 0));
    allTimeTotalReturned = Math.max(0, Math.floor(Number(data.allTimeTotalReturned) || 0));
    showMsg("");
    renderChampionsStrip();
    renderWall();
  } catch {
    allHeroes = [];
    monthlyChampions = null;
    renderChampionsStrip();
    renderWall();
  }
}

function renderChampionsStrip() {
  const card = $("#hwChampsCard");
  const grid = $("#hwChampsGrid");
  const mkEl = $("#hwChampsMonth");
  if (!card || !grid) return;
  const c = monthlyChampions;
  if (!c || (!c.bestShop && !c.bestReseller && !c.bestPartner)) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  if (mkEl) mkEl.textContent = c.monthKey || "";
  const items = [];
  if (c.bestShop) {
    items.push(h("div", { class: "hw-champ-item" },
      h("span", { class: "hw-champ-role", text: "👑 Top Dukaan" }),
      h("strong", { text: c.bestShop.name || "Top Dukaan" }),
      h("small", { text: `📍 ${c.bestShop.city || "Shorkot"} • ${c.bestShop.deliveredOrders || 0} Deliver` })
    ));
  }
  if (c.bestReseller) {
    items.push(h("div", { class: "hw-champ-item" },
      h("span", { class: "hw-champ-role", text: "🥇 #1 Reseller" }),
      h("strong", { text: c.bestReseller.firstName || "Reseller" }),
      h("small", { text: `📍 ${c.bestReseller.city || "Shorkot"} • ${c.bestReseller.deliveredOrders || 0} Deliver` })
    ));
  }
  if (c.bestPartner) {
    items.push(h("div", { class: "hw-champ-item" },
      h("span", { class: "hw-champ-role", text: "🤝 Top Partner" }),
      h("strong", { text: c.bestPartner.firstName || "Partner" }),
      h("small", { text: `📍 ${c.bestPartner.city || "Shorkot"} • ${c.bestPartner.shopsCount || 0} Dukaanen` })
    ));
  }
  grid.replaceChildren(...items);
}

// Wire tabs, city selector, Sab Dekho
$$("[data-hw-tab]").forEach(btn => {
  btn.addEventListener("click", () => {
    activeTab = btn.dataset.hwTab || "month";
    renderWall();
  });
});

$("#hwCitySelect")?.addEventListener("change", e => {
  selectedCity = e.target.value || "";
  renderWall();
});

$("#hwSeeAllBtn")?.addEventListener("click", () => {
  activeTab = "all";
  showAllCards = true;
  renderWall();
});

// Desktop nav links (same pattern as rest of website)
const nav = $("#navLinks");
function buildDesktopNav(user, profile) {
  if (!nav) return;
  const link = (href, label, current = false) => {
    const a = h("a", { href, text: label });
    if (current) a.setAttribute("aria-current", "page");
    return a;
  };
  if (!user) {
    nav.replaceChildren(
      link("index.html", "Home"),
      link("shops.html", "Bazaar"),
      link("lost-found.html", "Lost & Found"),
      link("heroes.html", "Hero Wall", true),
      link("community.html", "Community"),
      h("a", { class: "btn btn-outline btn-sm", href: "login.html?next=heroes.html", text: "Log In" }),
      h("a", { class: "btn btn-primary btn-sm", href: "signup.html?next=heroes.html", text: "Sign Up Free" })
    );
    return;
  }
  const items = [
    link("index.html", "Home"),
    link("shops.html", "Bazaar"),
    link("lost-found.html", "Lost & Found"),
    link("heroes.html", "Hero Wall", true),
    link("community.html", "Community")
  ];
  if (canAccess(user, profile)) items.push(link("workspace.html", "User Workspace"));
  items.push(h("button", {
    type: "button",
    class: "btn btn-outline btn-sm",
    id: "logoutBtn",
    text: "Logout",
    onclick: async () => { await logout(); location.href = "index.html"; }
  }));
  nav.replaceChildren(...items);
}

// Render immediately without blocking on auth
loadHeroes();

onAuthStateChanged(auth, async user => {
  currentUser = user;
  if (!user) {
    myProfile = null;
    buildDesktopNav(null, null);
    if (activeTab === "mine") renderMinePanel();
    return;
  }
  myProfile = await getProfile(user.uid).catch(() => null);
  buildDesktopNav(user, myProfile);
  if (activeTab === "mine") renderMinePanel();
});
