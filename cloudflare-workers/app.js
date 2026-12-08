function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" }
  });
}

export async function handleRequest(request) {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/health") {
    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed." }, 405);
    }
    return jsonResponse({
      ok: true,
      runtime: "cloudflare-workers",
      migratedRoutes: ["/api/health"]
    });
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return jsonResponse({ error: "This API route has not been migrated to Workers yet." }, 501);
  }

  return jsonResponse({ error: "Not found." }, 404);
}
