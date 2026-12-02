// MSM Study - recorded video API proxy
// Deploy path: functions/api/video/index.js -> /api/video and /api/video/
// Preserve the upstream API's authentication checks. This only forwards the
// player's existing GET request and its signed headers to the configured Worker.

const WORKER_ORIGIN = "https://verify.btfcompany1.workers.dev";

export async function onRequest({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Accept, X-SP-Time, X-SP-Signature",
        "Cache-Control": "no-store"
      }
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405);
  }

  const incoming = new URL(request.url);
  const suffix = incoming.pathname.replace(/^\/api\/video\/?/i, "");
  const target = new URL("/api/video/" + suffix, WORKER_ORIGIN);
  target.search = incoming.search;

  const headers = new Headers({
    Accept: request.headers.get("Accept") || "application/json"
  });
  for (const name of ["x-sp-time", "x-sp-signature"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    responseHeaders.set("Pragma", "no-cache");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    responseHeaders.delete("Content-Length");

    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  } catch (error) {
    return json({
      error: "Could not reach the recorded video API.",
      detail: String(error?.message || error)
    }, 502);
  }
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
