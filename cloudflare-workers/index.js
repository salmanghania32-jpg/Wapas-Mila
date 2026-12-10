import { handleRequest, runEmailRetrySweep } from "./app.js";

async function fetchRequest(request, env, context) {
  const url = new URL(request.url);
  if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD") && env.ASSETS) {
    const indexUrl = new URL("/index.html", url);
    return env.ASSETS.fetch(new Request(indexUrl, request));
  }
  return handleRequest(request, env, context);
}

async function scheduledRetry(_event, env) {
  try {
    const summary = await runEmailRetrySweep(env);
    console.log(`E-mail retry sweep: ${JSON.stringify(summary)}`);
  } catch {
    console.error("E-mail retry sweep failed.");
  }
}

export default { fetch: fetchRequest, scheduled: scheduledRetry };
export { apiRouteInventory } from "./app.js";
export {
  FirebaseRestAdapter,
  FirestoreFieldValue,
  FirestoreTimestamp
} from "./firebase-rest.js";
