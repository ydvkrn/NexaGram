// MSM Study - recorded HLS fallback proxy
// Deploy path: functions/api/fetch.js -> /api/fetch
// Preserves query parameters and streams the response from the configured Worker.

const WORKER_URL = "https://verify.btfcompany1.workers.dev/api/fetch";

export async function onRequest({ request }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const incoming = new URL(request.url);
    const target = new URL(WORKER_URL);
    target.search = incoming.search;

    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers: { Accept: request.headers.get("Accept") || "*/*" },
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    const headers = new Headers(upstream.headers);
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.delete("Content-Length");

    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers
    });
  } catch (error) {
    return json({ error: "Could not reach the HLS fallback endpoint.", detail: String(error?.message || error) }, 502);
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
