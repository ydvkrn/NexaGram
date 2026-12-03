// MSM Study — Adaptive Security-Safe Recorded Video API Proxy
// Deploy path: functions/api/video/index.js -> /api/video and /api/video/
// Dynamically forwards safe security/auth headers (X-*, Authorization, Cookie, Turnstile)
// and supports GET/HEAD/POST so upstream security updates never break playback.

const WORKER_ORIGIN = "https://verify.btfcompany1.workers.dev";

const ALLOWED_HEADER_EXACT = new Set([
  "accept",
  "content-type",
  "authorization",
  "cookie",
  "cf-turnstile-response",
  "x-requested-with"
]);

function buildForwardHeaders(request) {
  const headers = new Headers();
  for (const [k, v] of request.headers.entries()) {
    const lk = k.toLowerCase();
    if (ALLOWED_HEADER_EXACT.has(lk) || lk.startsWith("x-sp-") || lk.startsWith("x-msm-") || lk.startsWith("x-btf-") || lk.startsWith("x-pow-") || lk.startsWith("x-auth-") || lk.startsWith("x-api-") || lk.startsWith("x-csrf-")) {
      headers.set(k, v);
    }
  }
  if (!headers.has("accept")) headers.set("accept", "application/json, text/plain, */*");
  return headers;
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  const reqHeaders = request.headers.get("Access-Control-Request-Headers") || "Accept, Content-Type, Authorization, X-SP-Time, X-SP-Signature";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": origin === "*" ? "false" : "true",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": reqHeaders,
    "Access-Control-Expose-Headers": "*",
    "Vary": "Origin"
  };
}

export async function onRequest({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...corsHeaders(request), "Cache-Control": "no-store" }
    });
  }

  if (!["GET", "HEAD", "POST"].includes(request.method)) {
    return json({ error: "Method not allowed" }, 405, request);
  }

  const incoming = new URL(request.url);
  const suffix = incoming.pathname.replace(/^\/api\/video\/?/i, "");
  const target = new URL("/api/video/" + suffix, WORKER_ORIGIN);
  target.search = incoming.search;

  const headers = buildForwardHeaders(request);

  try {
    const init = {
      method: request.method,
      headers,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    };
    if (request.method === "POST") {
      init.body = await request.arrayBuffer();
    }

    const upstream = await fetch(target.toString(), init);

    const responseHeaders = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(corsHeaders(request))) {
      responseHeaders.set(k, v);
    }
    responseHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    responseHeaders.set("Pragma", "no-cache");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    responseHeaders.set("X-MSM-Upstream-Status", String(upstream.status));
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
    }, 502, request);
  }
}

function json(data, status, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(request)
    }
  });
}
