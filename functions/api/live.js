// Cloudflare Pages Function
// Deploy path: functions/api/live.js  ->  available at  /api/live  on your pages.dev site
//
// This runs on Cloudflare's edge (server-side), so the request to
// pw.studyparcham.in is server-to-server. Browsers never see that
// cross-origin request, so CORS does not apply to it. We then return
// the response to the browser as if it came from our own domain.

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
      headers: fwdHeaders
    });

    const body = await upstreamRes.text();

    return new Response(body, {
      status: upstreamRes.status,
      headers: {
        "Content-Type": upstreamRes.headers.get("content-type") || "application/json",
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
