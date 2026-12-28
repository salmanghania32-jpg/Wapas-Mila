import { auth, db, configured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, getDocs, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getProfile, canAccess, logout } from "./auth.js";
import "./pwa.js";
import "./i18n.js";

const $ = s => document.querySelector(s);
const nav = $("#navLinks");

onAuthStateChanged(auth, async user => {
  const makeNavLink = (href, label, current = false) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = label;
    if (current) a.setAttribute("aria-current", "page");
    return a;
  };
  if (!user) {
    const loginLink = makeNavLink("login.html?next=" + encodeURIComponent("heroes.html"), "Log In");
    loginLink.className = "btn btn-ghost btn-sm";
    const signupLink = makeNavLink("signup.html?next=" + encodeURIComponent("heroes.html"), "Sign Up Free →");
    signupLink.className = "btn btn-primary btn-sm";
    nav.replaceChildren(
      makeNavLink("index.html", "Home"),
      makeNavLink("about.html", "About"),
      makeNavLink("lost-found.html", "Lost & Found"),
      makeNavLink("heroes.html", "Heroes", true),
      makeNavLink("community.html", "Community"),
      loginLink,
      signupLink
    );
    loadHeroes();
    return;
  }
  const profile = await getProfile(user.uid).catch(() => null);
  const allowed = canAccess(user, profile);
  const outBtn = document.createElement("button");
  outBtn.className = "btn btn-outline btn-sm";
  outBtn.id = "logoutBtn";
  outBtn.type = "button";
  outBtn.textContent = "Logout";
  outBtn.addEventListener("click", async () => {
    await logout();
    location.href = "index.html";
  });
  const items = [
    makeNavLink("index.html", "Home"),
    makeNavLink("about.html", "About"),
    makeNavLink("lost-found.html", "Lost & Found"),
    makeNavLink("heroes.html", "Heroes", true),
    makeNavLink("community.html", "Community")
  ];
  if (allowed) items.push(makeNavLink("workspace.html", "User Workspace"));
  items.push(outBtn);
  nav.replaceChildren(...items);
  loadHeroes();
});

async function loadHeroes() {
  if (!configured) return;
  try {
    const snap = await getDocs(query(collection(db, "heroes"), orderBy("verifiedReturns", "desc"), limit(100)));
    const body = $("#heroList");
    body.replaceChildren();
    const approvedDocs = snap.docs.filter(d => {
      const h = d.data() || {};
      return Number(h.verifiedReturns) > 0 && h.status !== "PENDING" && h.status !== "REJECTED";
    });
    if (!approvedDocs.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = "Abhi koi admin-approved hero nahi hai.";
      tr.append(td);
      body.append(tr);
      return;
    }
    approvedDocs.forEach(d => {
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
