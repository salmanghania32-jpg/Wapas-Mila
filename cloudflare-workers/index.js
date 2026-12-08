import { handleRequest } from "./app.js";

async function fetchRequest(request, env, context) {
  const url = new URL(request.url);
  if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD") && env.ASSETS) {
    const indexUrl = new URL("/index.html", url);
    return env.ASSETS.fetch(new Request(indexUrl, request));
  }
  return handleRequest(request, env, context);
}

export default { fetch: fetchRequest };
export { apiRouteInventory } from "./app.js";
export {
  FirebaseRestAdapter,
  FirestoreFieldValue,
  FirestoreTimestamp
} from "./firebase-rest.js";
