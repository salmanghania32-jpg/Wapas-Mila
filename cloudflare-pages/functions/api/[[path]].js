export async function onRequest({ request, env }) {
  const configuredOrigin = env.WORKER_API_ORIGIN || env.RENDER_API_ORIGIN;
  if (!configuredOrigin) {
    return new Response("API backend is not configured.", { status: 503 });
  }

  let backend;
  try {
    backend = new URL(configuredOrigin);
  } catch {
    return new Response("Invalid API backend configuration.", { status: 500 });
  }

  if (backend.protocol !== "https:"
      || backend.username
      || backend.password
      || backend.pathname !== "/"
      || backend.search
      || backend.hash) {
    return new Response("Invalid API backend configuration.", { status: 500 });
  }

  const incoming = new URL(request.url);
  const destination = new URL(incoming.pathname + incoming.search, backend.origin);

  try {
    return await fetch(new Request(destination, request));
  } catch {
    console.error("Render API proxy request failed.");
    return new Response("API backend is unavailable.", { status: 502 });
  }
}
