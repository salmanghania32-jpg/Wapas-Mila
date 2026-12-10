// Starts the Firebase Admin SDK. The service-account key is read from a local file
// (or an environment variable when hosted). It is NEVER sent to the browser.
import "dotenv/config";
import fs from "fs";
import path from "path";
import { createPublicKey, createVerify, randomUUID } from "node:crypto";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { getMessaging } from "firebase-admin/messaging";

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "wapas-mila";
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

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

// ---------- In-memory Firestore-compatible store (fallback when service account is absent) ----------
function decodeBase64UrlJson(segment) {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
}

let jwksCache = { fetchedAt: 0, keys: new Map() };
async function getFirebaseJwks() {
  if (Date.now() - jwksCache.fetchedAt < 3600_000 && jwksCache.keys.size > 0) {
    return jwksCache.keys;
  }
  const response = await fetch(JWKS_URL);
  if (!response.ok) throw new Error("Could not fetch Firebase token verification keys.");
  const data = await response.json();
  const nextKeys = new Map();
  for (const jwk of data.keys || []) {
    if (jwk.kid) nextKeys.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
  }
  jwksCache = { fetchedAt: Date.now(), keys: nextKeys };
  return nextKeys;
}

async function verifyFirebaseIdTokenViaJwks(idToken) {
  const token = String(idToken || "").trim();
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid ID token format.");
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);

  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported token algorithm.");
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) throw new Error("Token audience mismatch.");
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) throw new Error("Token issuer mismatch.");
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("Token subject missing.");
  if (!Number.isFinite(payload.exp) || payload.exp <= nowSec) throw new Error("Token expired.");

  let keys = await getFirebaseJwks();
  let publicKey = keys.get(header.kid);
  if (!publicKey) {
    jwksCache.fetchedAt = 0;
    keys = await getFirebaseJwks();
    publicKey = keys.get(header.kid);
  }
  if (!publicKey) throw new Error("Signing key not found.");

  const sigNorm = sigB64.replace(/-/g, "+").replace(/_/g, "/");
  const sigBuf = Buffer.from(sigNorm + "=".repeat((4 - (sigNorm.length % 4)) % 4), "base64");
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  if (!verifier.verify(publicKey, sigBuf)) throw new Error("Invalid token signature.");

  return {
    ...payload,
    uid: payload.user_id || payload.sub,
    email: payload.email || "",
    email_verified: payload.email_verified === true
  };
}

function getNestedField(obj, fieldPath) {
  if (!obj || typeof obj !== "object") return undefined;
  return String(fieldPath).split(".").reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), obj);
}

function setNestedField(target, fieldPath, value) {
  const parts = String(fieldPath).split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!cursor[key] || typeof cursor[key] !== "object") cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
}

function deleteNestedField(target, fieldPath) {
  const parts = String(fieldPath).split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    cursor = cursor?.[parts[i]];
    if (!cursor || typeof cursor !== "object") return;
  }
  delete cursor[parts[parts.length - 1]];
}

function resolveValue(val, existingVal) {
  if (val && typeof val === "object") {
    const constructorName = val.constructor?.name || "";
    if (constructorName === "ServerTimestampTransform") return Timestamp.now();
    if (constructorName === "DeleteTransform") return Symbol.for("wm.delete");
    if (constructorName === "NumericIncrementTransform") {
      return (Number(existingVal) || 0) + (Number(val.operand) || 0);
    }
    if (constructorName === "ArrayUnionTransform") {
      const base = Array.isArray(existingVal) ? [...existingVal] : [];
      for (const item of val.elements || []) {
        if (!base.includes(item)) base.push(item);
      }
      return base;
    }
    if (constructorName === "ArrayRemoveTransform") {
      const base = Array.isArray(existingVal) ? existingVal : [];
      const toRemove = new Set(val.elements || []);
      return base.filter(item => !toRemove.has(item));
    }
  }
  return val;
}

function normalizeComparable(val) {
  if (val && typeof val.toMillis === "function") return val.toMillis();
  if (val instanceof Date) return val.getTime();
  return val;
}

function createStubAdminDb() {
  const store = new Map();

  const cloneDocData = data => {
    if (!data) return undefined;
    return { ...data };
  };

  const applyPatch = (base, patch, merge = true) => {
    const next = merge && base ? { ...base } : {};
    for (const [key, rawVal] of Object.entries(patch || {})) {
      const currentVal = key.includes(".") ? getNestedField(next, key) : next[key];
      const resolved = resolveValue(rawVal, currentVal);
      if (resolved === Symbol.for("wm.delete")) {
        if (key.includes(".")) deleteNestedField(next, key);
        else delete next[key];
      } else if (key.includes(".")) {
        setNestedField(next, key, resolved);
      } else if (resolved && typeof resolved === "object" && !Array.isArray(resolved) && !(resolved instanceof Timestamp) && !(resolved instanceof Date)) {
        next[key] = applyPatch(currentVal && typeof currentVal === "object" ? currentVal : {}, resolved, true);
      } else {
        next[key] = resolved;
      }
    }
    return next;
  };

  const makeDocRef = (docPath = "") => {
    const cleanPath = String(docPath).replace(/^\/+|\/+$/g, "");
    const id = cleanPath.split("/").filter(Boolean).pop() || randomUUID();
    const ref = {
      id,
      path: cleanPath,
      get: async () => {
        const data = store.get(cleanPath);
        return {
          exists: data !== undefined,
          id,
          ref,
          data: () => cloneDocData(data)
        };
      },
      set: async (data, opts = {}) => {
        const existing = store.get(cleanPath);
        store.set(cleanPath, applyPatch(existing, data, Boolean(opts?.merge)));
      },
      update: async data => {
        const existing = store.get(cleanPath);
        if (!existing) throw new Error(`Document ${cleanPath} does not exist.`);
        store.set(cleanPath, applyPatch(existing, data, true));
      },
      create: async data => {
        if (store.has(cleanPath)) throw new Error(`Document ${cleanPath} already exists.`);
        store.set(cleanPath, applyPatch(null, data, false));
      },
      delete: async () => { store.delete(cleanPath); },
      collection: sub => makeCollectionRef(`${cleanPath}/${sub}`)
    };
    return ref;
  };

  const makeQuery = (colPath, filters = [], orders = [], maxLimit = null) => ({
    where: (field, op, value) => makeQuery(colPath, [...filters, { field, op, value }], orders, maxLimit),
    orderBy: (field, dir = "asc") => makeQuery(colPath, filters, [...orders, { field, dir }], maxLimit),
    limit: n => makeQuery(colPath, filters, orders, n),
    get: async () => {
      const prefix = colPath + "/";
      const matches = [];
      for (const [docPath, data] of store.entries()) {
        if (!docPath.startsWith(prefix)) continue;
        const rest = docPath.slice(prefix.length);
        if (rest.includes("/")) continue; // direct children only
        const passes = filters.every(({ field, op, value }) => {
          const actual = normalizeComparable(getNestedField(data, field));
          const target = normalizeComparable(value);
          if (op === "==") return actual === target;
          if (op === "!=") return actual !== target;
          if (op === ">") return actual > target;
          if (op === ">=") return actual >= target;
          if (op === "<") return actual < target;
          if (op === "<=") return actual <= target;
          if (op === "in") return Array.isArray(value) && value.map(normalizeComparable).includes(actual);
          if (op === "array-contains") return Array.isArray(actual) && actual.includes(target);
          return true;
        });
        if (!passes) continue;
        const ref = makeDocRef(docPath);
        matches.push({ id: ref.id, ref, exists: true, data: () => cloneDocData(data) });
      }
      if (orders.length) {
        matches.sort((a, b) => {
          for (const { field, dir } of orders) {
            const va = normalizeComparable(getNestedField(a.data(), field)) ?? 0;
            const vb = normalizeComparable(getNestedField(b.data(), field)) ?? 0;
            if (va < vb) return dir === "desc" ? 1 : -1;
            if (va > vb) return dir === "desc" ? -1 : 1;
          }
          return 0;
        });
      }
      const sliced = Number.isFinite(maxLimit) && maxLimit >= 0 ? matches.slice(0, maxLimit) : matches;
      return { empty: sliced.length === 0, size: sliced.length, docs: sliced };
    }
  });

  const makeCollectionRef = (colPath = "") => {
    const cleanCol = String(colPath).replace(/^\/+|\/+$/g, "");
    return {
      ...makeQuery(cleanCol),
      doc: id => makeDocRef(`${cleanCol}/${id || randomUUID()}`),
      add: async data => {
        const ref = makeDocRef(`${cleanCol}/${randomUUID()}`);
        await ref.set(data);
        return ref;
      }
    };
  };

  return {
    doc: p => makeDocRef(p),
    collection: p => makeCollectionRef(p),
    getAll: async (...refs) => Promise.all(refs.map(ref => ref.get())),
    runTransaction: async fn => fn({
      get: async ref => ref.get(),
      set: (ref, data, opts) => { ref.set(data, opts); },
      update: (ref, data) => { ref.update(data); },
      create: (ref, data) => { ref.create(data); },
      delete: ref => { ref.delete(); }
    }),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data, opts) => ops.push(() => ref.set(data, opts)),
        update: (ref, data) => ops.push(() => ref.update(data)),
        delete: ref => ops.push(() => ref.delete()),
        commit: async () => { for (const op of ops) await op(); }
      };
    }
  };
}

function createStubAdminAuth() {
  const notConfigured = () => {
    const err = new Error("Firebase Admin credentials are not configured on this server.");
    err.code = "app/not-configured";
    return err;
  };
  return {
    verifyIdToken: async idToken => verifyFirebaseIdTokenViaJwks(idToken),
    getUser: async () => { throw notConfigured(); },
    getUserByEmail: async () => { throw notConfigured(); },
    setCustomUserClaims: async () => { throw notConfigured(); },
    revokeRefreshTokens: async () => {}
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
      "Using Firebase public JWKS token verification + in-memory Firestore fallback. Set FIREBASE_SERVICE_ACCOUNT_JSON to enable full Admin SDK features."
    );
  }
  adminAuth = createStubAdminAuth();
  adminDb = createStubAdminDb();
  adminStorage = createStubAdminStorage();
  adminMessaging = createStubAdminMessaging();
}

export { adminConfigured, adminAuth, adminDb, adminStorage, adminMessaging, FieldValue, Timestamp, FIREBASE_PROJECT_ID };
