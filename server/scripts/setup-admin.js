// Run once, AFTER the owner has signed up on the website and verified the email:
//   npm run setup-admin
// Binds the Super Admin role to the owner's account (OWNER_EMAIL in .env) using
// Firebase custom claims. The private access code is checked later by the server.
import "dotenv/config";
import { adminAuth, adminDb, FieldValue } from "../firebaseAdmin.js";

const email = String(process.env.OWNER_EMAIL || "").trim().toLowerCase();
const ownerName = process.env.OWNER_NAME || "Salman Ghani";
if (!email) { console.error("Set OWNER_EMAIL in your .env file first."); process.exit(1); }
if (!process.env.ADMIN_CODE_HASH) { console.error("Run 'npm run hash-code' and put ADMIN_CODE_HASH in .env first."); process.exit(1); }

let user;
try { user = await adminAuth.getUserByEmail(email); }
catch {
  console.error(`No account found for ${email}.\nOpen the website, sign up (or use Google) with exactly this email, verify it, then run this again.`);
  process.exit(1);
}
if (!user.emailVerified) {
  console.error(`The email ${email} is not verified yet.\nOpen the verification email (check Spam), click the link, then run this again.`);
  process.exit(1);
}

const existing = await adminDb.doc("website_settings/owner").get();
if (existing.exists && existing.data().uid !== user.uid) {
  console.error("A different account is already bound as Super Admin. Delete the 'owner' document in website_settings (Firebase Console) only if you are sure, then retry.");
  process.exit(1);
}

await adminAuth.setCustomUserClaims(user.uid, { superAdmin: true, unlockUntil: 0 });
await adminDb.doc("website_settings/owner").set({ uid: user.uid, email, ownerName, boundAt: FieldValue.serverTimestamp() });

const userRef = adminDb.doc("users/" + user.uid);
const snap = await userRef.get();
if (snap.exists) {
  await userRef.update({ role: "super_admin", status: "APPROVED", statusUpdatedAt: FieldValue.serverTimestamp() });
} else {
  await userRef.set({
    uid: user.uid, fullName: ownerName, email, mobile: "", country: "Pakistan", province: "Punjab",
    cityId: "pakistan-punjab-shorkot", cityName: "Shorkot", role: "super_admin", status: "APPROVED",
    provider: user.providerData[0]?.providerId === "google.com" ? "google" : "password",
    createdAt: FieldValue.serverTimestamp()
  });
}
await adminDb.collection("admin_logs").add({
  action: "SUPER_ADMIN_BOUND", targetType: "admin", targetId: user.uid, details: `Super Admin bound to ${email}`,
  actorUid: user.uid, actorEmail: email, createdAt: FieldValue.serverTimestamp()
});

console.log(`\nSuper Admin is now bound to ${email} (${ownerName}).`);
console.log("Next: run 'npm start', open /admin.html, sign in with this same account and enter your access code.\n");
process.exit(0);
