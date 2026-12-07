// Starts the Firebase Admin SDK. The service-account key is read from a local file
// (or an environment variable when hosted). It is NEVER sent to the browser.
import "dotenv/config";
import fs from "fs";
import path from "path";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { getMessaging } from "firebase-admin/messaging";

function loadCredential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON));
  }
  if (process.env.K_SERVICE && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return null;
  }
  const file = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS || "server/serviceAccountKey.json");
  if (!fs.existsSync(file)) {
    throw new Error(
      "Service-account key not found at " + file +
      "\nDownload it from Firebase Console > Project settings > Service accounts > Generate new private key," +
      "\nthen save it as server/serviceAccountKey.json (see README Firebase setup)."
    );
  }
  return cert(JSON.parse(fs.readFileSync(file, "utf8")));
}

if (!getApps().length) {
  const credential = loadCredential();
  initializeApp(credential ? { credential } : {});
}

export const adminAuth = getAuth();
export const adminDb = getFirestore();
export const adminStorage = getStorage();
export const adminMessaging = getMessaging();
export { FieldValue, Timestamp };
