// Cloudflare Pages Function
// Deploy path: functions/api/live.js  ->  available at  /api/live  on your pages.dev site
//
// Forward signed live API requests through the user's reverse-proxy Worker.
// The Worker handles the upstream hop, so the browser never hits the main site.

const UPSTREAM = "https://verify.btfcompany1.workers.dev/api/live/";

export async function onRequest(context) {
  const { request } = context;

  // Handle CORS preflight (OPTIONS) just in case
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders()
    });
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = UPSTREAM + incomingUrl.search; // forward all query params as-is

  // Forward only the headers the backend actually needs
  const fwdHeaders = {};
  const t = request.headers.get("x-sp-time");
  const s = request.headers.get("x-sp-signature");
  if (t) fwdHeaders["x-sp-time"] = t;
  if (s) fwdHeaders["x-sp-signature"] = s;

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: "GET",
      headers: fwdHeaders,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    const body = await upstreamRes.text();

    return new Response(body, {
      status: upstreamRes.status,
      headers: {
        "Content-Type": upstreamRes.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        ...corsHeaders()
      }
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Proxy fetch failed", detail: String(err) }),
      {
        status: 502,
        headers: { "Content-Type": "application/json", ...corsHeaders() }
      }
    );
  }
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "x-sp-time, x-sp-signature, Content-Type"
  };
}
