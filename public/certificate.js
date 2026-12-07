import { auth, db, configured } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import "./i18n.js";

const $ = selector => document.querySelector(selector);
const certificateId = new URLSearchParams(location.search).get("id");

function showMessage(message, type = "info") {
  const box = $("#certificateMessage");
  box.className = "alert alert-" + type;
  box.textContent = message;
  box.hidden = false;
}

$("#printCertificate").addEventListener("click", () => window.print());

onAuthStateChanged(auth, async user => {
  if (!configured) return showMessage("Firebase is not configured yet.", "warn");
  if (!user) return showMessage("Sign in to view your private return certificate.", "warn");
  if (!certificateId || !/^[A-Za-z0-9_-]{1,128}$/.test(certificateId)) {
    return showMessage("This certificate link is invalid.", "error");
  }
  try {
    const snapshot = await getDoc(doc(db, "certificates", certificateId));
    if (!snapshot.exists() || snapshot.data().uid !== user.uid || snapshot.data().status !== "VERIFIED") {
      return showMessage("This certificate was not found or is not available to your account.", "error");
    }
    const certificate = snapshot.data();
    $("#certificateTitle").textContent = certificate.title || "Certificate of Appreciation";
    $("#certificateAlias").textContent = certificate.displayName || "Wapas Mila Hero";
    const issued = certificate.issuedAt?.toDate?.();
    $("#certificateDate").textContent = issued
      ? `Verified on ${issued.toLocaleDateString()}`
      : "Return verified by Wapas Mila";
    $("#certificate").hidden = false;
    $("#certificateActions").hidden = false;
  } catch (error) {
    showMessage("Could not load this certificate. Sign in with the account that earned it.", "error");
  }
});
