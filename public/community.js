import { auth, API_BASE } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import * as A from "./auth.js";
import { mountCommunityBoard } from "./community-board.js";
import "./pwa.js";
import "./i18n.js";

const $ = selector => document.querySelector(selector);
const isPreview = new URLSearchParams(location.search).get("preview") === "1";

const previewStore = {
  messages: [
    {
      id: "pv-comm-1",
      authorName: "Ayesha K.",
      authorCity: "Lahore",
      authorBadge: "Verified Member",
      category: "Suggested Changes",
      rating: 5,
      message: "The split Lost and Found board inside User Workspace is much easier to browse on mobile now. Adding voice notes or quick location presets for major universities would make posting even faster!",
      status: "REPLIED",
      adminReply: "Thank you Ayesha! Campus & transit landmark presets are scheduled for our next update so posting takes under 30 seconds.",
      repliedByLabel: "Wapas Mila Admin",
      createdAt: Date.now() - 1000 * 60 * 60 * 5,
      repliedAt: Date.now() - 1000 * 60 * 60 * 3,
      isMine: false
    },
    {
      id: "pv-comm-2",
      authorName: "Usman T.",
      authorCity: "Islamabad",
      authorBadge: "New Member",
      category: "Website Experience",
      rating: 4,
      message: "Signup was quick and I appreciate that phone numbers stay hidden everywhere. Could we also show estimated review time on the pending status page?",
      status: "VISIBLE",
      adminReply: "",
      repliedByLabel: "",
      createdAt: Date.now() - 1000 * 60 * 60 * 14,
      repliedAt: 0,
      isMine: true
    }
  ]
};

const navLinks = $("#navLinks");
const navToggle = $("#navToggle");
if (navToggle && navLinks) {
  navToggle.addEventListener("click", () => {
    const open = navLinks.classList.toggle("open");
    navToggle.setAttribute("aria-expanded", String(open));
  });
}

function updateNavForSignedIn(isApproved) {
  if (!navLinks) return;
  const target = isApproved ? "workspace.html" : "pending.html";
  const label = isApproved ? "User Workspace" : "Account Status";
  const loginLink = navLinks.querySelector('a[href="login.html"]');
  const signupLink = navLinks.querySelector('a[href="signup.html"]');
  if (loginLink) {
    loginLink.href = target;
    loginLink.textContent = label;
  }
  if (signupLink) {
    signupLink.remove();
  }
}

async function mountSignedInCommunity(user, profile) {
  const isApproved = profile?.status === "APPROVED" && user?.emailVerified;
  if (!isPreview) updateNavForSignedIn(isApproved);

  const memberBar = $("#commMemberBar");
  const returnLink = $("#commReturnLink");
  const memberLabel = $("#commMemberLabel");
  const memberSub = $("#commMemberSub");
  const statusLabel = profile?.status === "APPROVED"
    ? "Approved Member"
    : profile?.status === "BLOCKED"
      ? "Blocked Account (Read Only)"
      : "Pending Approval";

  if (memberLabel) {
    memberLabel.textContent = `Welcome, ${(profile?.fullName || user?.displayName || "Member").split(" ")[0]} · ${statusLabel}`;
  }
  if (memberSub) {
    memberSub.textContent = "All messages are visible only to signed-in members. Your email and mobile are never shown.";
  }
  if (returnLink) {
    returnLink.href = isPreview ? "workspace.html?preview=1" : (isApproved ? "workspace.html" : "pending.html");
    returnLink.textContent = isApproved ? "Open User Workspace" : "Back to Account Status";
  }
  if (memberBar) memberBar.hidden = false;

  $("#commLogoutBtn")?.addEventListener("click", async () => {
    if (isPreview) { location.href = "index.html"; return; }
    await A.logout();
    location.href = "login.html";
  });

  const mountEl = $("#commBoardMount");
  mountEl.hidden = false;
  mountCommunityBoard({
    container: mountEl,
    user,
    profile,
    previewMode: isPreview,
    previewStore,
    apiFetch: async (path, method = "GET", body) => {
      const token = await user.getIdToken();
      const response = await fetch(`${API_BASE}/api${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { "Content-Type": "application/json" } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: response.status, data });
      return data;
    }
  });
}

if (isPreview) {
  $("#commLoading").hidden = true;
  $("#commAuthGate").hidden = true;
  $("#commPreviewBar").hidden = false;
  mountSignedInCommunity(
    { uid: "preview-member", displayName: "Ayesha Khan", emailVerified: true, getIdToken: async () => "" },
    { fullName: "Ayesha Khan", publicAlias: "Ayesha K.", cityName: "Lahore", status: "APPROVED" }
  );
} else {
  onAuthStateChanged(auth, async signedIn => {
    $("#commLoading").hidden = true;
    if (!signedIn) {
      $("#commMemberBar").hidden = true;
      $("#commBoardMount").hidden = true;
      $("#commAuthGate").hidden = false;
      return;
    }
    $("#commAuthGate").hidden = true;
    const profile = await A.getProfile(signedIn.uid).catch(() => null);
    await mountSignedInCommunity(signedIn, profile);
  });
}
