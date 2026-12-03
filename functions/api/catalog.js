// MSM Study - paginated public course catalogue proxy
// Browser receives only 40 course cards per request; the full source is cached at the edge.
const CATALOG_URL = "https://verify.btfcompany1.workers.dev/data/allbatches.json";
const CACHE_TTL_SECONDS = 300;
const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 60;

export async function onRequest({ request }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const url = new URL(request.url);
    const page = clampInt(url.searchParams.get("page"), 1, 1, 1000000);
    const limit = clampInt(url.searchParams.get("limit"), DEFAULT_LIMIT, 1, MAX_LIMIT);
    const query = String(url.searchParams.get("q") || "").trim().slice(0, 120).toLocaleLowerCase();
    const sort = ["az", "za", "recent"].includes(url.searchParams.get("sort")) ? url.searchParams.get("sort") : "az";

    const source = await getCatalogue(request);
    const parsed = JSON.parse(source);
    const allItems = extractItems(parsed);
    let items = allItems.filter(isCourse);

    if (query) {
      items = items.filter((item) => {
        const name = String(item.name || item.batchName || item.title || "").toLocaleLowerCase();
        const id = String(item._id || item.id || item.batch_id || "").toLocaleLowerCase();
        return name.includes(query) || id.includes(query);
      });
    }

    items.sort((a, b) => {
      const an = String(a.name || a.batchName || a.title || "").toLocaleLowerCase();
      const bn = String(b.name || b.batchName || b.title || "").toLocaleLowerCase();
      if (sort === "za") return bn.localeCompare(an);
      if (sort === "recent") {
        const at = Date.parse(a.updatedAt || a.createdAt || a.startDate || 0) || 0;
        const bt = Date.parse(b.updatedAt || b.createdAt || b.startDate || 0) || 0;
        return bt - at;
      }
      return an.localeCompare(bn);
    });

    const total = items.length;
    const start = (page - 1) * limit;
    const pageItems = items.slice(start, start + limit);
    const hasMore = start + pageItems.length < total;
    return json({
      items: pageItems,
      page,
      limit,
      total,
      hasMore,
      nextPage: hasMore ? page + 1 : null
    }, 200, {
      "Cache-Control": "public, max-age=30, s-maxage=120, stale-while-revalidate=300"
    });
  } catch (error) {
    return json({
      error: "Could not load the MSM Worker catalogue.",
      detail: String(error?.message || error)
    }, 502);
  }
}

async function getCatalogue(request) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const requestUrl = new URL(request.url);
  const cacheKey = new Request(requestUrl.origin + "/__msm_cache/catalogue-v1");
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached.text();
  }

  const upstream = await fetch(CATALOG_URL, {
    headers: { Accept: "application/json" },
    cf: { cacheTtl: CACHE_TTL_SECONDS, cacheEverything: true }
  });
  if (!upstream.ok) throw new Error("Upstream catalogue returned HTTP " + upstream.status);
  const body = await upstream.text();
  if (!body.trim()) throw new Error("Upstream catalogue was empty");
  JSON.parse(body);

  if (cache) {
    const cachedResponse = new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=" + CACHE_TTL_SECONDS
      }
    });
    await cache.put(cacheKey, cachedResponse);
  }
  return body;
}

function extractItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data?.data)) return payload.data.data;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.batches)) return payload.batches;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}

function isCourse(item) {
  return Boolean(item && typeof item === "object" && (item._id || item.id || item.batch_id));
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function json(data, status, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders
    }
  });
}
