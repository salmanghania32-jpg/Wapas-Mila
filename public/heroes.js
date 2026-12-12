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
  nav.innerHTML = '<a href="index.html">Home</a><a href="about.html">About</a><a href="lost-found.html">Lost &amp; Found</a><a href="heroes.html" aria-current="page">Heroes</a><a href="workspace.html">My Account</a><button class="btn btn-outline btn-sm" id="logoutBtn" type="button">Logout</button>';
  $("#logoutBtn")?.addEventListener("click", async () => {
    await logout();
    location.href = "index.html";
  });
  loadHeroes();
});

async function loadHeroes() {
  if (!configured) return;
  try {
    const snap = await getDocs(query(collection(db, "heroes"), orderBy("verifiedReturns", "desc"), limit(100)));
    const body = $("#heroList"); body.innerHTML = "";
    snap.docs.forEach(d => {
      const h = d.data();
      const tr = document.createElement("tr");
      tr.innerHTML = "<td></td><td></td><td></td><td></td>";
      tr.cells[0].textContent = h.displayName || "Wapas Mila Hero";
      tr.cells[1].textContent = h.verifiedReturns || 0;
      tr.cells[2].textContent = h.monthlyStars || 0;
      tr.cells[3].textContent = h.reputationScore || 100;
      body.append(tr);
    });
  } catch {
    $("#heroMsg").hidden = false; $("#heroMsg").className = "alert alert-warn";
    $("#heroMsg").textContent = "Heroes are shown after the first verified return.";
  }
}
