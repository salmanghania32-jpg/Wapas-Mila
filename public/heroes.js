import { auth, db, configured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, getDocs, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getProfile, canAccess, logout } from "./auth.js";
import "./pwa.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
const nav = $("#navLinks");

onAuthStateChanged(auth, async user => {
  if (!user) {
    location.href = "login.html?next=" + encodeURIComponent("heroes.html");
    return;
  }
  const profile = await getProfile(user.uid).catch(() => null);
  if (profile?.status === "PENDING") {
    location.href = "pending.html";
    return;
  }
  if (!canAccess(user, profile)) {
    location.href = "profile.html";
    return;
  }
  const makeNavLink = (href, label, current = false) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = label;
    if (current) a.setAttribute("aria-current", "page");
    return a;
  };
  const outBtn = document.createElement("button");
  outBtn.className = "btn btn-outline btn-sm";
  outBtn.id = "logoutBtn";
  outBtn.type = "button";
  outBtn.textContent = "Logout";
  outBtn.addEventListener("click", async () => {
    await logout();
    location.href = "index.html";
  });
  nav.replaceChildren(
    makeNavLink("index.html", "Home"),
    makeNavLink("about.html", "About"),
    makeNavLink("lost-found.html", "Lost & Found"),
    makeNavLink("heroes.html", "Heroes", true),
    makeNavLink("community.html", "Community"),
    makeNavLink("workspace.html", "User Workspace"),
    outBtn
  );
  loadHeroes();
});

async function loadHeroes() {
  if (!configured) return;
  try {
    const snap = await getDocs(query(collection(db, "heroes"), orderBy("verifiedReturns", "desc"), limit(100)));
    const body = $("#heroList");
    body.replaceChildren();
    snap.docs.forEach(d => {
      const h = d.data();
      const tr = document.createElement("tr");
      const cells = [
        h.displayName || "Wapas Mila Hero",
        String(h.verifiedReturns || 0),
        String(h.monthlyStars || 0),
        String(h.reputationScore || 100)
      ];
      cells.forEach(text => {
        const td = document.createElement("td");
        td.textContent = text;
        tr.append(td);
      });
      body.append(tr);
    });
  } catch {
    $("#heroMsg").hidden = false; $("#heroMsg").className = "alert alert-warn";
    $("#heroMsg").textContent = "Heroes are shown after the first verified return.";
  }
}
