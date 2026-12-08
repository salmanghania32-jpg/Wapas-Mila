import { FirebaseRestAdapter, firebaseScopes } from "./firebase-rest.js";

function toBase64(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export default {
  async fetch() {
    const pair = await crypto.subtle.generateKey({
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    }, true, ["sign", "verify"]);
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
    const privateKey = `-----BEGIN PRIVATE KEY-----\n${toBase64(pkcs8)}\n-----END PRIVATE KEY-----`;
    const env = {
      FIREBASE_PROJECT_ID: "demo-wapas-mila",
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        type: "service_account",
        project_id: "demo-wapas-mila",
        client_email: "runtime-probe@demo-wapas-mila.iam.gserviceaccount.com",
        private_key: privateKey,
        token_uri: "https://oauth2.googleapis.com/token"
      })
    };
    const adapter = new FirebaseRestAdapter(env, async (url, init) => {
      if (url !== "https://oauth2.googleapis.com/token" || init.method !== "POST") {
        return new Response("Unexpected mock request.", { status: 500 });
      }
      return Response.json({ access_token: "mock-worker-token", expires_in: 3600 });
    });
    const token = await adapter.getServiceAccessToken(firebaseScopes.datastore);
    return new Response(token === "mock-worker-token" ? "Worker WebCrypto OAuth probe passed." : "Unexpected token.", {
      status: token === "mock-worker-token" ? 200 : 500
    });
  }
};
