// MSM Study — Adaptive Security-Safe Live API Proxy
// Deploy path: functions/api/live.js -> /api/live
// Dynamically forwards safe security/auth headers (X-*, Authorization, Cookie, Turnstile)
// and supports GET/HEAD/POST so upstream security updates never break live streams.

const UPSTREAM = "https://verify.btfcompany1.workers.dev/api/live/";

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

export async function onRequest(context) {
  const { request } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...corsHeaders(request), "Cache-Control": "no-store" }
    });
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = UPSTREAM + incomingUrl.search;
  const fwdHeaders = buildForwardHeaders(request);

  try {
    const init = {
      method: ["GET", "HEAD", "POST"].includes(request.method) ? request.method : "GET",
      headers: fwdHeaders,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    };
    if (init.method === "POST") {
      init.body = await request.arrayBuffer();
    }

    const upstreamRes = await fetch(targetUrl, init);
    const responseHeaders = new Headers(upstreamRes.headers);
    for (const [k, v] of Object.entries(corsHeaders(request))) {
      responseHeaders.set(k, v);
    }
    responseHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    responseHeaders.set("Pragma", "no-cache");
    responseHeaders.set("X-MSM-Upstream-Status", String(upstreamRes.status));
    responseHeaders.delete("Content-Length");

    return new Response(request.method === "HEAD" ? null : upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Proxy fetch failed", detail: String(err) }),
      {
        status: 502,
        headers: { "Content-Type": "application/json", ...corsHeaders(request) }
      }
    );
  }
}
