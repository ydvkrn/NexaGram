// MSM Study - public course catalogue proxy
// Deploy path: functions/api/catalog.js -> /api/catalog
// Fetches the public course list from the configured Worker without browser CORS.

const CATALOG_URL = "https://verify.btfcompany1.workers.dev/data/allbatches.json";

export async function onRequest({ request }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const upstream = await fetch(CATALOG_URL, {
      method: request.method,
      headers: { Accept: "application/json" },
      cf: { cacheTtl: 0, cacheEverything: false }
    });

    if (!upstream.ok) {
      return json({
        error: "The MSM Worker catalogue request failed.",
        upstreamStatus: upstream.status
      }, 502);
    }

    if (request.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"
        }
      });
    }

    const body = await upstream.text();
    if (!body.trim()) {
      return json({ error: "The MSM Worker returned an empty catalogue." }, 502);
    }

    try {
      JSON.parse(body);
    } catch {
      return json({ error: "The MSM Worker catalogue did not return valid JSON." }, 502);
    }

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch (error) {
    return json({
      error: "Could not reach the MSM Worker catalogue.",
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
