// MSM Study - action API proxy
// Deploy path: functions/api/data.js -> /api/data
// Preserves the JSON action contract sent by core.js and forwards it to the
// user's configured Worker. This does not replace or bypass upstream access rules.

const WORKER_API_URL = "https://verify.btfcompany1.workers.dev/api/data";

export async function onRequest({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept, X-SP-Time, X-SP-Signature",
        "Cache-Control": "no-store"
      }
    });
  }

  if (request.method !== "POST") {
    return json({
      success: false,
      error: "Method not allowed. Send the existing action payload using POST."
    }, 405);
  }

  try {
    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(WORKER_API_URL);
    targetUrl.search = incomingUrl.search;

    const headers = new Headers({
      "Accept": request.headers.get("Accept") || "application/json",
      "Content-Type": request.headers.get("Content-Type") || "application/json"
    });

    // Forward only the player protocol's optional request-signing headers.
    const signedAt = request.headers.get("x-sp-time");
    const signature = request.headers.get("x-sp-signature");
    if (signedAt) headers.set("x-sp-time", signedAt);
    if (signature) headers.set("x-sp-signature", signature);

    const upstream = await fetch(targetUrl.toString(), {
      method: "POST",
      headers,
      body: request.body,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    const body = await upstream.text();
    const responseHeaders = {
      "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff"
    };

    if (!body.trim()) {
      return new Response(JSON.stringify({
        success: false,
        error: `Worker returned an empty response (HTTP ${upstream.status}).`,
        upstreamStatus: upstream.status
      }), {
        status: upstream.ok ? 502 : upstream.status,
        headers: { ...responseHeaders, "Content-Type": "application/json; charset=utf-8" }
      });
    }

    return new Response(body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  } catch (error) {
    return json({
      success: false,
      error: "Could not reach the MSM Worker API.",
      detail: String(error?.message || error)
    }, 502);
  }
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
