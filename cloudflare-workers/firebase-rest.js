const DATASTORE_SCOPE = "https://www.googleapis.com/auth/datastore";
const IDENTITY_TOOLKIT_SCOPE = "https://www.googleapis.com/auth/identitytoolkit";
const STORAGE_SCOPE = "https://www.googleapis.com/auth/devstorage.read_write";
const MESSAGING_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const SECURE_TOKEN_JWKS =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const FIRESTORE_API = "https://firestore.googleapis.com/v1";
const IDENTITY_TOOLKIT_API = "https://identitytoolkit.googleapis.com/v1";

const DELETE_FIELD = Symbol("delete-field");
const SERVER_TIMESTAMP = Symbol("server-timestamp");

export class FirebaseRestError extends Error {
  constructor(operation, status, code = "UNKNOWN") {
    super(`Firebase ${operation} failed (${status}, ${code}).`);
    this.name = "FirebaseRestError";
    this.status = status;
    this.code = code;
  }
}

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function encodeQueryComponent(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeObjectPath(value) {
  return value.split("/").map(encodeURIComponent).join("/");
}

export class FirestoreTimestamp {
  constructor(seconds, nanoseconds = 0) {
    if (!Number.isInteger(seconds) || !Number.isInteger(nanoseconds)
        || nanoseconds < 0 || nanoseconds >= 1_000_000_000) {
      throw new TypeError("Invalid Firestore timestamp.");
    }
    this.seconds = seconds;
    this.nanoseconds = nanoseconds;
  }

  static now() {
    return FirestoreTimestamp.fromMillis(Date.now());
  }

  static fromMillis(milliseconds) {
    if (!Number.isFinite(milliseconds)) throw new TypeError("Invalid timestamp milliseconds.");
    const seconds = Math.floor(milliseconds / 1000);
    return new FirestoreTimestamp(seconds, Math.floor((milliseconds - seconds * 1000) * 1_000_000));
  }

  toMillis() {
    return this.seconds * 1000 + this.nanoseconds / 1_000_000;
  }

  toDate() {
    return new Date(this.toMillis());
  }

  toJSON() {
    return {
      seconds: this.seconds,
      nanoseconds: this.nanoseconds,
      type: "firestore/timestamp/1.0"
    };
  }
}

export const FirestoreFieldValue = Object.freeze({
  delete: () => DELETE_FIELD,
  serverTimestamp: () => SERVER_TIMESTAMP
});

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function base64UrlEncode(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return bytesToBase64(bytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(value) {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("Invalid base64url value.");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  return base64ToBytes(base64 + "=".repeat((4 - base64.length % 4) % 4));
}

function parseJsonSegment(value) {
  return JSON.parse(new TextDecoder().decode(base64UrlDecode(value)));
}

function pemToBytes(pem) {
  const normalized = String(pem || "").replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").trim();
  const match = /^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\r\n]+)\s+-----END PRIVATE KEY-----\s*$/.exec(normalized);
  if (!match) throw new Error("Service-account private key must be a PKCS#8 PEM key.");
  return base64ToBytes(match[1].replace(/\s/g, ""));
}

function encodeValue(value) {
  if (value === null) return { nullValue: "NULL_VALUE" };
  if (value === DELETE_FIELD || value === SERVER_TIMESTAMP) {
    throw new TypeError("Firestore sentinels must be encoded as write transforms.");
  }
  if (value instanceof FirestoreTimestamp) {
    return { timestampValue: new Date(value.toMillis()).toISOString() };
  }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new TypeError("Invalid Firestore date.");
    return { timestampValue: value.toISOString() };
  }
  if (value instanceof Uint8Array) return { bytesValue: bytesToBase64(value) };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Firestore numbers must be finite.");
    return Number.isSafeInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (typeof value === "bigint") return { integerValue: String(value) };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(encodeValue) } };
  }
  if (typeof value === "object") {
    const fields = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) fields[key] = encodeValue(item);
    }
    return { mapValue: { fields } };
  }
  throw new TypeError("Unsupported Firestore value.");
}

function decodeValue(value) {
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("timestampValue" in value) {
    const millis = Date.parse(value.timestampValue);
    if (!Number.isFinite(millis)) throw new TypeError("Invalid Firestore timestamp response.");
    const nanos = /\.(\d{1,9})Z$/.exec(value.timestampValue)?.[1] || "";
    return new FirestoreTimestamp(
      Math.floor(millis / 1000),
      Number((nanos + "000000000").slice(0, 9))
    );
  }
  if ("bytesValue" in value) return base64ToBytes(value.bytesValue);
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  throw new TypeError("Unsupported Firestore value response.");
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

export function encodeFirestoreFields(fields) {
  const encoded = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== DELETE_FIELD && value !== SERVER_TIMESTAMP) {
      encoded[key] = encodeValue(value);
    }
  }
  return encoded;
}

function fieldPath(key) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    ? key
    : `\`${key.replace(/\\/g, "\\\\").replace(/`/g, "\\`")}\``;
}

function timestampString(value) {
  const milliseconds = value.toMillis();
  const seconds = Math.floor(milliseconds / 1000);
  const date = new Date(seconds * 1000).toISOString().slice(0, 19);
  const fraction = String(value.nanoseconds).padStart(9, "0").replace(/0+$/, "");
  return `${date}${fraction ? `.${fraction}` : ""}Z`;
}

function buildUpdateWrite(documentName, fields, { exists, merge } = {}) {
  const fieldTransforms = [];
  const fieldMask = [];
  for (const [key, value] of Object.entries(fields)) {
    const path = fieldPath(key);
    fieldMask.push(path);
    if (value === SERVER_TIMESTAMP) {
      fieldTransforms.push({ fieldPath: path, setToServerValue: "REQUEST_TIME" });
    } else if (value !== DELETE_FIELD && value !== undefined) {
      continue;
    }
  }

  const updateFields = encodeFirestoreFields(fields);
  const write = {
    update: { name: documentName, fields: updateFields }
  };
  if (exists !== undefined) write.currentDocument = { exists };
  if (merge || fieldTransforms.length || Object.values(fields).includes(DELETE_FIELD)) {
    write.updateMask = { fieldPaths: fieldMask };
  }
  if (fieldTransforms.length) write.updateTransforms = fieldTransforms;
  return write;
}

function readHostSetting(value, settingName) {
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(`http://${value}`);
  } catch {
    throw new Error(`${settingName} must be a local host and port.`);
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
      || parsed.username || parsed.password || parsed.pathname !== "/"
      || parsed.search || parsed.hash) {
    throw new Error(`${settingName} must point to a loopback emulator host.`);
  }
  return parsed.origin;
}

async function responseJson(response, operation) {
  let body = {};
  try {
    body = await response.json();
  } catch {
    if (response.ok) throw new FirebaseRestError(operation, response.status, "INVALID_RESPONSE");
  }
  if (!response.ok) {
    const errCode = typeof body?.error === "string"
      ? body.error
      : body?.error?.status || body?.error?.message?.split(/\s+/)[0] || "UNKNOWN";
    const err = new FirebaseRestError(operation, response.status, errCode);
    const detail = typeof body?.error_description === "string"
      ? body.error_description
      : typeof body?.error?.message === "string"
        ? body.error.message
        : "";
    if (detail) {
      err.detail = detail.replace(/\s+/g, " ").trim().slice(0, 180);
      err.message = `${err.message} ${err.detail}`;
    }
    throw err;
  }
  return body;
}

export class FirebaseRestAdapter {
  constructor(env, fetchImpl = globalThis.fetch, now = () => Date.now()) {
    this.env = env || {};
    const impl = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
    this.fetch = (...args) => impl(...args);
    this.now = now;
    this.projectId = String(this.env.FIREBASE_PROJECT_ID || "").trim();
    this.jwks = null;
    this.jwksExpiresAt = 0;
    this.oauthTokens = new Map();
    this.privateKeyPromise = null;
    this.authEmulator = readHostSetting(
      this.env.FIREBASE_AUTH_EMULATOR_HOST,
      "FIREBASE_AUTH_EMULATOR_HOST"
    );
    this.firestoreEmulator = readHostSetting(
      this.env.FIRESTORE_EMULATOR_HOST,
      "FIRESTORE_EMULATOR_HOST"
    );
    this.storageEmulator = readHostSetting(
      this.env.FIREBASE_STORAGE_EMULATOR_HOST,
      "FIREBASE_STORAGE_EMULATOR_HOST"
    );
  }

  #requireProjectId() {
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(this.projectId)) {
      throw new Error("FIREBASE_PROJECT_ID is required and must be a valid project ID.");
    }
    return this.projectId;
  }

  #credential() {
    const raw = String(this.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").replace(/^\uFEFF/, "").trim();
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is required for privileged Firebase operations.");
    let credential;
    try {
      credential = JSON.parse(raw);
    } catch {
      throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must contain valid JSON.");
    }
    if (!credential || credential.type !== "service_account"
        || typeof credential.client_email !== "string"
        || typeof credential.private_key !== "string"
        || typeof credential.token_uri !== "string"
        || credential.token_uri !== TOKEN_ENDPOINT) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not a supported Google service-account credential.");
    }
    const projectId = this.#requireProjectId();
    if (credential.project_id && credential.project_id !== projectId) {
      throw new Error("FIREBASE_PROJECT_ID does not match the service-account project.");
    }
    return credential;
  }

  async #privateKey() {
    if (!this.privateKeyPromise) {
      const credential = this.#credential();
      this.privateKeyPromise = crypto.subtle.importKey(
        "pkcs8",
        pemToBytes(credential.private_key),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"]
      ).catch(() => {
        this.privateKeyPromise = null;
        throw new Error("Could not import the Firebase service-account private key.");
      });
    }
    return this.privateKeyPromise;
  }

  async getServiceAccessToken(scope) {
    if (![DATASTORE_SCOPE, IDENTITY_TOOLKIT_SCOPE, STORAGE_SCOPE, MESSAGING_SCOPE].includes(scope)) {
      throw new Error("Unsupported Google OAuth scope.");
    }
    const cached = this.oauthTokens.get(scope);
    if (cached && cached.expiresAt > this.now() + 60_000) return cached.value;

    const credential = this.#credential();
    const issuedAt = Math.floor(this.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = base64UrlEncode(JSON.stringify({
      iss: credential.client_email,
      scope,
      aud: TOKEN_ENDPOINT,
      iat: issuedAt,
      exp: issuedAt + 3600
    }));
    const signingInput = `${header}.${claims}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      await this.#privateKey(),
      new TextEncoder().encode(signingInput)
    );
    const assertion = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

    let response;
    try {
      response = await this.fetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion
        })
      });
    } catch {
      throw new FirebaseRestError("OAuth token exchange", 503, "NETWORK_ERROR");
    }
    const result = await responseJson(response, "OAuth token exchange");
    if (typeof result.access_token !== "string" || !Number(result.expires_in)) {
      throw new FirebaseRestError("OAuth token exchange", 502, "INVALID_TOKEN_RESPONSE");
    }
    this.oauthTokens.set(scope, {
      value: result.access_token,
      expiresAt: this.now() + Number(result.expires_in) * 1000
    });
    return result.access_token;
  }

  async #loadJwks(forceRefresh = false) {
    if (!forceRefresh && this.jwks && this.jwksExpiresAt > this.now()) return this.jwks;
    let response;
    try {
      response = await this.fetch(SECURE_TOKEN_JWKS, { headers: { accept: "application/json" } });
    } catch {
      throw new FirebaseRestError("ID token key retrieval", 503, "NETWORK_ERROR");
    }
    const result = await responseJson(response, "ID token key retrieval");
    if (!Array.isArray(result.keys)) {
      throw new FirebaseRestError("ID token key retrieval", 502, "INVALID_KEY_RESPONSE");
    }
    const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(response.headers.get("cache-control") || "");
    this.jwks = result.keys;
    this.jwksExpiresAt = this.now() + (maxAge ? Number(maxAge[1]) : 3600) * 1000;
    return this.jwks;
  }

  async #lookupEmulatorAccount(idToken) {
    const url = `${this.authEmulator}/identitytoolkit.googleapis.com/v1/accounts:lookup?key=fake-api-key`;
    let response;
    try {
      response = await this.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idToken })
      });
    } catch {
      throw new FirebaseRestError("Auth Emulator account lookup", 503, "NETWORK_ERROR");
    }
    const result = await responseJson(response, "Auth Emulator account lookup");
    if (!Array.isArray(result.users) || result.users.length !== 1) {
      throw new Error("Firebase Auth Emulator did not recognize the ID token.");
    }
    return result.users[0];
  }

  async verifyIdToken(idToken, { checkRevoked = true } = {}) {
    this.#requireProjectId();
    if (typeof idToken !== "string") throw new Error("A Firebase ID token is required.");
    const parts = idToken.split(".");
    if (parts.length !== 3) throw new Error("Invalid Firebase ID token.");

    let header;
    let claims;
    try {
      header = parseJsonSegment(parts[0]);
      claims = parseJsonSegment(parts[1]);
    } catch {
      throw new Error("Invalid Firebase ID token.");
    }
    let emulatorAccount = null;
    if (this.authEmulator) {
      if (header.alg !== "none" || parts[2] !== "") {
        throw new Error("Unsupported Firebase Auth Emulator token.");
      }
      emulatorAccount = await this.#lookupEmulatorAccount(idToken);
      if (emulatorAccount.localId !== claims.sub) {
        throw new Error("Firebase Auth Emulator token subject does not match its account.");
      }
    } else {
      if (header.alg !== "RS256" || typeof header.kid !== "string") {
        throw new Error("Unsupported Firebase ID token signature.");
      }

      let jwks = await this.#loadJwks();
      let jwk = jwks.find(key => key.kid === header.kid);
      if (!jwk) {
        jwks = await this.#loadJwks(true);
        jwk = jwks.find(key => key.kid === header.kid);
      }
      if (!jwk) throw new Error("Firebase ID token signing key was not found.");

      let validSignature = false;
      try {
        const publicKey = await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"]
        );
        validSignature = await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          publicKey,
          base64UrlDecode(parts[2]),
          new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
        );
      } catch {
        throw new Error("Could not verify Firebase ID token signature.");
      }
      if (!validSignature) throw new Error("Firebase ID token signature is invalid.");
    }

    const nowSeconds = Math.floor(this.now() / 1000);
    if (claims.aud !== this.projectId
        || claims.iss !== `https://securetoken.google.com/${this.projectId}`
        || typeof claims.sub !== "string" || claims.sub.length === 0 || claims.sub.length > 128
        || !Number.isFinite(claims.exp) || claims.exp <= nowSeconds
        || !Number.isFinite(claims.iat) || claims.iat > nowSeconds + 30
        || !Number.isFinite(claims.auth_time) || claims.auth_time > nowSeconds + 30) {
      throw new Error("Firebase ID token is invalid or expired.");
    }

    if (checkRevoked) {
      const user = emulatorAccount || await this.getUser(claims.sub);
      if (user.disabled || (Number(user.validSince) > 0 && claims.auth_time < Number(user.validSince))) {
        throw new Error("Firebase ID token has been revoked or the account is disabled.");
      }
    }
    return { ...claims, uid: claims.sub };
  }

  async #authAdminRequest(method, body) {
    const projectId = this.#requireProjectId();
    const emulatorUrl = this.authEmulator
      ? `${this.authEmulator}/identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:${method}?key=fake-api-key`
      : null;
    const accessToken = this.authEmulator
      ? null
      : await this.getServiceAccessToken(IDENTITY_TOOLKIT_SCOPE);
    let response;
    try {
      response = await this.fetch(
        emulatorUrl || `${IDENTITY_TOOLKIT_API}/projects/${encodeURIComponent(projectId)}/accounts:${method}`,
        {
          method: "POST",
          headers: {
            ...(accessToken ? { authorization: `Bearer ${accessToken}` }
              : this.authEmulator ? { authorization: "Bearer owner" } : {}),
            "content-type": "application/json"
          },
          body: JSON.stringify(body)
        }
      );
    } catch {
      throw new FirebaseRestError(`Auth ${method}`, 503, "NETWORK_ERROR");
    }
    return responseJson(response, `Auth ${method}`);
  }

  async getUser(uid) {
    if (typeof uid !== "string" || !uid || uid.includes("/")) {
      throw new TypeError("A valid Firebase user ID is required.");
    }
    const result = await this.#authAdminRequest("lookup", { localId: [uid] });
    const user = result.users?.find(candidate => candidate.localId === uid);
    if (!user) throw new FirebaseRestError("Auth user lookup", 404, "USER_NOT_FOUND");
    return {
      uid,
      email: user.email || "",
      emailVerified: user.emailVerified === true,
      disabled: user.disabled === true,
      validSince: Number(user.validSince || 0),
      customClaims: (() => {
        try {
          return JSON.parse(user.customAttributes || "{}");
        } catch {
          throw new FirebaseRestError("Auth user lookup", 502, "INVALID_CUSTOM_CLAIMS");
        }
      })()
    };
  }

  async getUserByEmail(email) {
    const clean = String(email || "").trim().toLowerCase();
    if (!clean || !clean.includes("@")) return null;
    const result = await this.#authAdminRequest("lookup", { email: [clean] });
    const user = result.users?.[0];
    if (!user) return null;
    return {
      uid: user.localId,
      email: user.email || clean,
      emailVerified: user.emailVerified === true
    };
  }

  async setCustomUserClaims(uid, claims) {
    if (typeof uid !== "string" || !uid || uid.includes("/")
        || !claims || typeof claims !== "object" || Array.isArray(claims)) {
      throw new TypeError("A valid user ID and custom-claims object are required.");
    }
    await this.#authAdminRequest("update", {
      localId: uid,
      customAttributes: JSON.stringify(claims)
    });
  }

  async revokeRefreshTokens(uid) {
    if (typeof uid !== "string" || !uid || uid.includes("/")) {
      throw new TypeError("A valid Firebase user ID is required.");
    }
    await this.#authAdminRequest("update", {
      localId: uid,
      validSince: String(Math.floor(this.now() / 1000))
    });
  }

  async createStorageSignedUrl(objectPath, {
    action,
    expiresAt,
    contentType
  } = {}) {
    if (!["read", "write"].includes(action) || !Number.isFinite(expiresAt)
        || expiresAt <= this.now() || expiresAt - this.now() > 7 * 24 * 60 * 60 * 1000
        || typeof objectPath !== "string" || !objectPath || objectPath.startsWith("/")
        || objectPath.split("/").some(part => !part || part === "." || part === "..")
        || (action === "write" && typeof contentType !== "string")) {
      throw new TypeError("Invalid signed Storage URL request.");
    }
    const bucket = String(this.env.FIREBASE_STORAGE_BUCKET || "").trim();
    if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket)) {
      throw new Error("FIREBASE_STORAGE_BUCKET is required for Storage operations.");
    }
    if (this.storageEmulator) {
      const base = `/v0/b/${encodeURIComponent(bucket)}/o`;
      if (action === "write") {
        const upload = new URL(base, this.storageEmulator);
        upload.searchParams.set("uploadType", "media");
        upload.searchParams.set("name", objectPath);
        return upload.href;
      }
      const download = new URL(`${base}/${encodeURIComponent(objectPath)}`, this.storageEmulator);
      download.searchParams.set("alt", "media");
      return download.href;
    }
    const credential = this.#credential();
    const timestamp = new Date(this.now()).toISOString().replace(/[:-]|\.\d{3}/g, "");
    const day = timestamp.slice(0, 8);
    const scope = `${day}/auto/storage/goog4_request`;
    const headers = action === "write"
      ? `content-type:${contentType}\nhost:storage.googleapis.com\n`
      : "host:storage.googleapis.com\n";
    const signedHeaders = action === "write" ? "content-type;host" : "host";
    const query = [
      ["X-Goog-Algorithm", "GOOG4-RSA-SHA256"],
      ["X-Goog-Credential", `${credential.client_email}/${scope}`],
      ["X-Goog-Date", timestamp],
      ["X-Goog-Expires", String(Math.floor((expiresAt - this.now()) / 1000))],
      ["X-Goog-SignedHeaders", signedHeaders]
    ].map(([key, value]) => [encodeQueryComponent(key), encodeQueryComponent(value)])
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}=${value}`)
      .join("&");
    const method = action === "write" ? "PUT" : "GET";
    const path = `/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`;
    const canonicalRequest = [
      method, path, query, headers, signedHeaders, "UNSIGNED-PAYLOAD"
    ].join("\n");
    const requestHash = hex(new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(canonicalRequest)
    )));
    const stringToSign = `GOOG4-RSA-SHA256\n${timestamp}\n${scope}\n${requestHash}`;
    const signature = hex(new Uint8Array(await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      await this.#privateKey(),
      new TextEncoder().encode(stringToSign)
    )));
    return `https://storage.googleapis.com${path}?${query}&X-Goog-Signature=${signature}`;
  }

  async #storageRequest(path, { method = "GET", query = {} } = {}) {
    const bucket = String(this.env.FIREBASE_STORAGE_BUCKET || "").trim();
    if (!bucket) throw new Error("FIREBASE_STORAGE_BUCKET is required for Storage operations.");
    const accessToken = this.storageEmulator
      ? "owner"
      : await this.getServiceAccessToken(STORAGE_SCOPE);
    const base = this.storageEmulator
      ? `${this.storageEmulator}/v0/b/${encodeURIComponent(bucket)}/o`
      : `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o`;
    const url = path ? `${base}/${encodeURIComponent(path)}` : base;
    const target = new URL(url);
    if (!this.storageEmulator) target.searchParams.set("alt", "json");
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    let response;
    try {
      response = await this.fetch(target.href, {
        method,
        headers: { authorization: `Bearer ${accessToken}` }
      });
    } catch {
      throw new FirebaseRestError("Storage request", 503, "NETWORK_ERROR");
    }
    return response;
  }

  async listStorageFiles(prefix) {
    const response = await this.#storageRequest("", { query: { prefix } });
    const result = await responseJson(response, "Storage object listing");
    return (result.items || []).map(item => ({
      name: item.name, contentType: item.contentType, size: Number(item.size)
    }));
  }

  async getStorageMetadata(objectPath) {
    const response = await this.#storageRequest(objectPath);
    return responseJson(response, "Storage metadata");
  }

  async readStorageObject(objectPath) {
    const response = await this.#storageRequest(objectPath, { query: { alt: "media" } });
    if (!response.ok) await responseJson(response, "Storage object read");
    return {
      contentType: response.headers.get("content-type") || "",
      bytes: new Uint8Array(await response.arrayBuffer())
    };
  }

  async deleteStorageObject(objectPath) {
    const response = await this.#storageRequest(objectPath, { method: "DELETE" });
    if (response.status === 404) return false;
    if (!response.ok) await responseJson(response, "Storage object deletion");
    return true;
  }

  #documentName(path) {
    this.#requireProjectId();
    if (typeof path !== "string" || !path || path.startsWith("/") || path.endsWith("/")
        || path.split("/").some(segment => !segment || segment === "." || segment === "..")) {
      throw new TypeError("A valid Firestore document path is required.");
    }
    return `projects/${encodeURIComponent(this.projectId)}/databases/(default)/documents/${path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
  }

  #firestoreApi() {
    return this.firestoreEmulator ? `${this.firestoreEmulator}/v1` : FIRESTORE_API;
  }

  async #firestoreRequest(url, { method = "GET", body, idToken, transactionId } = {}) {
    let accessToken;
    if (idToken) {
      accessToken = idToken;
    } else if (!this.firestoreEmulator) {
      accessToken = await this.getServiceAccessToken(DATASTORE_SCOPE);
    } else if (this.env.FIRESTORE_EMULATOR_ADMIN === "true") {
      accessToken = "owner";
    }
    const target = new URL(url);
    if (transactionId) target.searchParams.set("transaction", transactionId);
    let response;
    try {
      response = await this.fetch(target.href, {
        method,
        headers: {
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
    } catch {
      throw new FirebaseRestError("Firestore request", 503, "NETWORK_ERROR");
    }
    if (response.status === 404 && method === "GET") return null;
    return responseJson(response, "Firestore request");
  }

  async getDocument(path, options = {}) {
    const name = this.#documentName(path);
    const query = options.transactionId
      ? `?transaction=${encodeURIComponent(options.transactionId)}`
      : "";
    const document = await this.#firestoreRequest(`${this.#firestoreApi()}/${name}${query}`, options);
    if (!document) return null;
    return {
      name: document.name,
      fields: decodeFields(document.fields),
      createTime: document.createTime ? decodeValue({ timestampValue: document.createTime }) : null,
      updateTime: document.updateTime ? decodeValue({ timestampValue: document.updateTime }) : null
    };
  }

  async runQuery(collectionPath, structuredQuery, options = {}) {
    const name = this.#documentName(`${collectionPath}/_query_placeholder`);
    const collectionName = name.slice(0, name.lastIndexOf("/"));
    const parent = collectionName.slice(0, collectionName.lastIndexOf("/"));
    const query = { structuredQuery };
    if (options.transactionId) query.transaction = options.transactionId;
    const rows = await this.#firestoreRequest(`${this.#firestoreApi()}/${parent}:runQuery`, {
      idToken: options.idToken,
      method: "POST",
      body: query
    });
    return (rows || []).filter(row => row.document).map(row => ({
      name: row.document.name,
      fields: decodeFields(row.document.fields),
      createTime: row.document.createTime ? decodeValue({ timestampValue: row.document.createTime }) : null,
      updateTime: row.document.updateTime ? decodeValue({ timestampValue: row.document.updateTime }) : null
    }));
  }

  async queryCollection(collectionPath, {
    filters = [],
    orderBy = [],
    limit,
    offset,
    idToken,
    transactionId
  } = {}) {
    const collectionId = collectionPath.split("/").pop();
    const query = { from: [{ collectionId }] };
    if (filters.length === 1) {
      const filter = filters[0];
      query.where = {
        fieldFilter: {
          field: { fieldPath: filter.field },
          op: filter.op || "EQUAL",
          value: encodeValue(filter.value)
        }
      };
    } else if (filters.length > 1) {
      query.where = {
        compositeFilter: {
          op: "AND",
          filters: filters.map(filter => ({
            fieldFilter: {
              field: { fieldPath: filter.field },
              op: filter.op || "EQUAL",
              value: encodeValue(filter.value)
            }
          }))
        }
      };
    }
    if (orderBy.length) {
      query.orderBy = orderBy.map(item => ({
        field: { fieldPath: item.field },
        direction: item.direction === "desc" ? "DESCENDING" : "ASCENDING"
      }));
    }
    if (Number.isInteger(limit)) query.limit = limit;
    if (Number.isInteger(offset)) query.offset = offset;
    return this.runQuery(collectionPath, query, { idToken, transactionId });
  }

  async setDocument(path, fields, { merge = false, idToken } = {}) {
    const name = this.#documentName(path);
    const write = buildUpdateWrite(name, fields, { merge });
    await this.commitWrites([write], { idToken });
  }

  async createDocument(path, fields, { idToken } = {}) {
    const name = this.#documentName(path);
    await this.commitWrites([buildUpdateWrite(name, fields, { exists: false })], { idToken });
  }

  async updateDocument(path, fields, { idToken } = {}) {
    const name = this.#documentName(path);
    await this.commitWrites([buildUpdateWrite(name, fields, { exists: true, merge: true })], { idToken });
  }

  async deleteDocument(path, { idToken } = {}) {
    await this.commitWrites([{ delete: this.#documentName(path) }], { idToken });
  }

  async addDocument(collectionPath, fields, { id = crypto.randomUUID(), idToken } = {}) {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      throw new TypeError("A valid Firestore document ID is required.");
    }
    const path = `${collectionPath}/${id}`;
    await this.createDocument(path, fields, { idToken });
    return id;
  }

  async beginTransaction(options = {}) {
    const name = `projects/${encodeURIComponent(this.#requireProjectId())}/databases/(default)/documents`;
    const result = await this.#firestoreRequest(`${this.#firestoreApi()}/${name}:beginTransaction`, {
      ...options,
      method: "POST",
      body: { options: { readWrite: {} } }
    });
    if (!result?.transaction) throw new FirebaseRestError("begin transaction", 502, "INVALID_RESPONSE");
    return result.transaction;
  }

  async commitWrites(writes, { transactionId, idToken } = {}) {
    if (!Array.isArray(writes)) {
      throw new TypeError("Firestore writes must be an array.");
    }
    const name = `projects/${encodeURIComponent(this.#requireProjectId())}/databases/(default)/documents`;
    return this.#firestoreRequest(`${this.#firestoreApi()}/${name}:commit`, {
      method: "POST",
      idToken,
      body: {
        writes,
        ...(transactionId ? { transaction: transactionId } : {})
      }
    });
  }

  async rollbackTransaction(transactionId, { idToken } = {}) {
    if (typeof transactionId !== "string" || !transactionId) {
      throw new TypeError("A Firestore transaction ID is required.");
    }
    const name = `projects/${encodeURIComponent(this.#requireProjectId())}/databases/(default)/documents`;
    return this.#firestoreRequest(`${this.#firestoreApi()}/${name}:rollback`, {
      method: "POST",
      idToken,
      body: { transaction: transactionId }
    });
  }

  async runTransaction(work, { idToken, maxAttempts = 5 } = {}) {
    if (typeof work !== "function" || !Number.isInteger(maxAttempts)
        || maxAttempts < 1 || maxAttempts > 10) {
      throw new TypeError("A transaction callback and 1-10 attempts are required.");
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let hasWrites = false;
      const writes = [];
      const reads = new Map();
      const writtenPaths = new Set();
      const tx = {
        getDocument: async path => {
          if (hasWrites) throw new Error("Firestore transactions must perform all reads before writes.");
          if (!reads.has(path)) reads.set(path, await this.getDocument(path, { idToken }));
          return reads.get(path);
        },
        runQuery: async () => {
          if (hasWrites) throw new Error("Firestore transactions must perform all reads before writes.");
          throw new Error("Firestore REST transactions do not support query reads; read document paths explicitly.");
        },
        set: (path, fields, { merge = false } = {}) => {
          hasWrites = true;
          const snapshot = reads.get(path);
          const write = buildUpdateWrite(this.#documentName(path), fields, { merge });
          if (reads.has(path)) {
            write.currentDocument = snapshot
              ? { updateTime: timestampString(snapshot.updateTime) }
              : { exists: false };
          }
          writes.push(write);
          writtenPaths.add(path);
        },
        create: (path, fields) => {
          hasWrites = true;
          writes.push(buildUpdateWrite(this.#documentName(path), fields, { exists: false }));
          writtenPaths.add(path);
        },
        update: (path, fields) => {
          hasWrites = true;
          const snapshot = reads.get(path);
          const write = buildUpdateWrite(this.#documentName(path), fields, { exists: true, merge: true });
          write.currentDocument = reads.has(path) && snapshot?.updateTime
            ? { updateTime: timestampString(snapshot.updateTime) }
            : { exists: true };
          writes.push(write);
          writtenPaths.add(path);
        },
        delete: path => {
          hasWrites = true;
          const snapshot = reads.get(path);
          const write = { delete: this.#documentName(path) };
          if (reads.has(path)) {
            if (!snapshot) {
              writes.push({
                verify: this.#documentName(path),
                currentDocument: { exists: false }
              });
              writtenPaths.add(path);
              return;
            }
            write.currentDocument = { updateTime: timestampString(snapshot.updateTime) };
          }
          writes.push(write);
          writtenPaths.add(path);
        }
      };

      try {
        const result = await work(tx);
        if (writes.length) {
          for (const [path, snapshot] of reads) {
            if (writtenPaths.has(path)) continue;
            writes.push({
              verify: this.#documentName(path),
              currentDocument: snapshot?.updateTime
                ? { updateTime: timestampString(snapshot.updateTime) }
                : { exists: false }
            });
          }
          await this.commitWrites(writes, { idToken });
        }
        return result;
      } catch (error) {
        const retryable = ["ABORTED", "FAILED_PRECONDITION"].includes(error?.code);
        if (attempt === maxAttempts || !retryable) {
          throw error;
        }
      }
    }
    throw new FirebaseRestError("transaction", 409, "ABORTED");
  }
}

export const firebaseScopes = Object.freeze({
  datastore: DATASTORE_SCOPE,
  identityToolkit: IDENTITY_TOOLKIT_SCOPE,
  storage: STORAGE_SCOPE,
  messaging: MESSAGING_SCOPE
});
