import { handleRequest, runEmailRetrySweep } from "./app.js";

const BLOCKED_ADMIN_PATHS = new Set(["/admin.html", "/admin", "/admin/", "/admin-portal", "/admin-portal/", "/staff-portal", "/staff-portal/", "/wm-ops-7x9k.html"]);

async function fetchRequest(request, env, context) {
  const url = new URL(request.url);
  if (BLOCKED_ADMIN_PATHS.has(url.pathname)) {
    return new Response("Not Found", { status: 404, headers: { "X-Robots-Tag": "noindex, nofollow, noarchive" } });
  }
  if ((url.pathname === "/wm-ops-7x9k" || url.pathname === "/wm-ops-7x9k/") && (request.method === "GET" || request.method === "HEAD") && env.ASSETS) {
    if (url.pathname === "/wm-ops-7x9k/") {
      return Response.redirect(new URL("/wm-ops-7x9k", url).toString(), 302);
    }
    const adminAsset = await env.ASSETS.fetch(new Request(new URL("/wm-ops-7x9k.html", url), request));
    const headers = new Headers(adminAsset.headers);
    headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    headers.set("Cache-Control", "no-store");
    return new Response(adminAsset.body, { status: adminAsset.status, headers });
  }
  if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD") && env.ASSETS) {
    const indexUrl = new URL("/index.html", url);
    return env.ASSETS.fetch(new Request(indexUrl, request));
  }
  if (!url.pathname.startsWith("/api/") && url.pathname !== "/api" && (request.method === "GET" || request.method === "HEAD") && env.ASSETS) {
    return env.ASSETS.fetch(request);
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
