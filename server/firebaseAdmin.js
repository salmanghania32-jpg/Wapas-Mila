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
  const trimmed = String(value || "").trim();
  if (!trimmed) return { error: `${source} is empty.` };

  const candidates = [trimmed];
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    candidates.push(trimmed.slice(1, -1).trim());
  }
  if (!trimmed.startsWith("{")) {
    try {
      const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
      if (decoded.startsWith("{")) candidates.push(decoded);
    } catch {
      // Ignore base64 decode errors and fall through to JSON checks.
    }
  }

  let account = null;
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        account = parsed;
        break;
      }
      if (typeof parsed === "string" && parsed.trim().startsWith("{")) {
        const reparsed = JSON.parse(parsed.trim());
        if (reparsed && typeof reparsed === "object" && !Array.isArray(reparsed)) {
          account = reparsed;
          break;
        }
      }
    } catch {
      // Try next candidate format.
    }
  }

  if (!account) {
    return { error: `${source} does not contain valid JSON.` };
  }
  try {
    return { credential: cert(account) };
  } catch {
    return { error: `${source} does not contain valid Firebase Admin service-account credentials.` };
  }
}

function loadCredential() {
  if (String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim()) {
    const parsed = parseCredential(process.env.FIREBASE_SERVICE_ACCOUNT_JSON, "FIREBASE_SERVICE_ACCOUNT_JSON");
    if (parsed.credential) return { configured: true, credential: parsed.credential };
    return { configured: false, credential: null, reason: parsed.error };
  }
  const file = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS || "server/serviceAccountKey.json");
  if (!fs.existsSync(file)) {
    return { configured: false, credential: null, reason: `Firebase Admin credentials not found (${file})` };
  }
  try {
    const parsed = parseCredential(fs.readFileSync(file, "utf8"), "Firebase service-account file");
    if (parsed.credential) return { configured: true, credential: parsed.credential };
    return { configured: false, credential: null, reason: parsed.error };
  } catch (error) {
    return { configured: false, credential: null, reason: error.message };
  }
}

function createStubAdminDb() {
  const emptySnapshot = { empty: true, size: 0, docs: [] };
  const makeDocRef = (docPath = "") => {
    const id = docPath.split("/").filter(Boolean).pop() || "mock-id";
    return {
      id,
      path: docPath,
      get: async () => ({ exists: false, id, ref: makeDocRef(docPath), data: () => undefined }),
      set: async () => {},
      update: async () => {},
      delete: async () => {},
      collection: sub => makeCollectionRef(`${docPath}/${sub}`)
    };
  };
  const makeQuery = () => ({
    where: () => makeQuery(),
    orderBy: () => makeQuery(),
    limit: () => makeQuery(),
    get: async () => emptySnapshot
  });
  const makeCollectionRef = (colPath = "") => ({
    ...makeQuery(),
    doc: id => makeDocRef(`${colPath}/${id || "mock-id"}`),
    add: async () => makeDocRef(`${colPath}/mock-id`)
  });
  return {
    doc: p => makeDocRef(p),
    collection: p => makeCollectionRef(p),
    getAll: async (...refs) => refs.map(ref => ({ exists: false, id: ref?.id || "", ref, data: () => undefined })),
    runTransaction: async fn => fn({
      get: async ref => ({ exists: false, id: ref?.id || "", ref, data: () => undefined }),
      set: () => {},
      update: () => {},
      create: () => {},
      delete: () => {}
    }),
    batch: () => ({
      set: () => {},
      update: () => {},
      delete: () => {},
      commit: async () => {}
    })
  };
}

function createStubAdminAuth() {
  const notConfigured = () => {
    const err = new Error("Firebase Admin credentials are not configured on this server.");
    err.code = "app/not-configured";
    return err;
  };
  return {
    verifyIdToken: async () => { throw notConfigured(); },
    getUser: async () => { throw notConfigured(); },
    getUserByEmail: async () => { throw notConfigured(); },
    setCustomUserClaims: async () => { throw notConfigured(); },
    revokeRefreshTokens: async () => { throw notConfigured(); }
  };
}

function createStubAdminStorage() {
  const notConfigured = () => new Error("Firebase Admin Storage is not configured on this server.");
  return {
    bucket: () => ({
      file: name => ({
        name,
        getSignedUrl: async () => { throw notConfigured(); },
        getMetadata: async () => [{}],
        download: async () => [Buffer.alloc(0)],
        delete: async () => {},
        createReadStream: () => { throw notConfigured(); }
      }),
      getFiles: async () => [[]]
    })
  };
}

function createStubAdminMessaging() {
  return {
    sendEachForMulticast: async () => ({ responses: [], failureCount: 0 })
  };
}

let adminConfigured = false;
let adminAuth;
let adminDb;
let adminStorage;
let adminMessaging;

const loaded = loadCredential();
if (loaded.configured) {
  try {
    if (!getApps().length) {
      initializeApp(loaded.credential ? { credential: loaded.credential } : {});
    }
    adminConfigured = true;
    adminAuth = getAuth();
    adminDb = getFirestore();
    adminStorage = getStorage();
    adminMessaging = getMessaging();
  } catch (error) {
    console.warn(`[AI Studio] Firebase Admin initialization failed (${error.message}). Running with in-memory stub.`);
    adminConfigured = false;
  }
}

if (!adminConfigured) {
  if (loaded.reason) {
    console.warn(
      `[AI Studio] ${loaded.reason}. ` +
      "Running with in-memory Firebase Admin stub. Set valid FIREBASE_SERVICE_ACCOUNT_JSON to enable server-side Firebase Admin features."
    );
  }
  adminAuth = createStubAdminAuth();
  adminDb = createStubAdminDb();
  adminStorage = createStubAdminStorage();
  adminMessaging = createStubAdminMessaging();
}

export { adminConfigured, adminAuth, adminDb, adminStorage, adminMessaging, FieldValue, Timestamp };
