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

function parseCredential(value, source) {
  let account;
  try {
    account = JSON.parse(value);
  } catch {
    throw new Error(`${source} must contain valid JSON.`);
  }
  if (!account || typeof account !== "object" || Array.isArray(account)) {
    throw new Error(`${source} must contain a Firebase Admin service-account object.`);
  }
  try {
    return cert(account);
  } catch {
    throw new Error(`${source} must contain valid Firebase Admin service-account credentials.`);
  }
}

function loadCredential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return parseCredential(process.env.FIREBASE_SERVICE_ACCOUNT_JSON, "FIREBASE_SERVICE_ACCOUNT_JSON");
  }
  if (process.env.K_SERVICE && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return null;
  }
  const file = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS || "server/serviceAccountKey.json");
  if (!fs.existsSync(file)) {
    throw new Error(
      "Firebase Admin credentials are missing. Set FIREBASE_SERVICE_ACCOUNT_JSON or " +
      "GOOGLE_APPLICATION_CREDENTIALS, or place a local key at " + file + "."
    );
  }
  return parseCredential(fs.readFileSync(file, "utf8"), "Firebase service-account file");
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
