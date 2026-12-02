# MSM Study dashboard

This package is a responsive MSM Study dashboard using the supplied player and the Worker URL provided in chat.

## Files to place in the GitHub / Cloudflare Pages project root

- `index.html`
- `msm-app-v2.js`
- `msm-core-v2.js`
- `_headers`
- `main.ico` — add your own icon here (root level)
- `functions/api/catalog.js`
- `functions/api/data.js`
- `functions/api/live.js`
- `functions/api/video.js`
- `SAGE/player/index.html` (public player route) and `test/player.html` (legacy redirect)
- `test/live.js` (shared player engine)

Keep the `functions` and `test` folders in their shown locations. Do not flatten their contents.

## Worker connection

The dashboard uses the supplied Worker:

- Course list source: `https://verify.btfcompany1.workers.dev/data/allbatches.json`
- Action API expected by the existing `ParchamCore` contract: `https://verify.btfcompany1.workers.dev/api/data`
- Recorded-video route expected by the supplied player: `https://verify.btfcompany1.workers.dev/api/video/`

The browser calls same-origin Pages routes instead:

- `/api/catalog` fetches the Worker course JSON server-side.
- `/api/data` forwards the existing `{ action, params, method, payload }` JSON body to the Worker.
- `/api/video` forwards the player's query parameters and `x-sp-time` / `x-sp-signature` headers to the Worker's `/api/video/` route.
- `/api/live` remains the supplied local Pages Function and uses the existing live-player flow.

This same-origin proxy design avoids depending on CORS headers from `workers.dev`. The Worker must actually implement the `/api/data` and `/api/video/` routes for those functions to return useful data. The course catalogue path was provided directly; the Worker API routes were inferred from the existing frontend's current API contract and still need live deployment verification.

## Player parameter handling

- Live and live replay use `/SAGE/player/` with `videoId`, `batchId`, `subjectId`, `liveId`, `tagId`, and `title` when available.
- Recorded lectures use `/SAGE/player/` with `videoId`, `lectureId`, `batchId`, `subjectId`, `tagId`, and `title`.
- The player keeps its existing `test/live.js` (shared player engine) logic. Live playback uses `/api/live`; recorded playback uses `/api/video` through the new Worker proxy.

## Authentication and access rules

The new dashboard does not include the old frontend login/key gatekeeper UI. It does not remove or bypass authorization enforced by the Worker or upstream services. If the Worker requires a valid session or entitlement, its response will still enforce that.

## Deploy / test

1. Upload the ZIP contents to the root of the same Cloudflare Pages project.
2. Add `main.ico` to the repository root.
3. Deploy with Pages Functions enabled.
4. Open `/api/catalog` on the deployed site. It should return the Worker's course JSON, not the Pages 404 HTML page.
5. Open the dashboard and confirm course cards appear.
6. Open a course. Subject/schedule calls should reach `/api/data` and be forwarded to the Worker.
7. Test a live session and a recorded lecture separately. Live uses `/api/live`; recorded requires the Worker `/api/video/` route.

If `/api/catalog` returns 502, Pages could not reach the Worker. If it returns 200 but the dashboard still shows no courses, inspect the JSON shape and match the array wrapper / field names. If `/api/data` or `/api/video` returns 404, the Worker does not expose the inferred path and its actual route needs to be confirmed; do not replace it with fabricated data.


## Important cache / deployment fix

The app script files have versioned filenames (`msm-app-v2.js` and `msm-core-v2.js`) so a browser cannot keep reusing the previous `app.js?v=1` / `core.js?v=1` scripts. The `_headers` file also asks Pages not to cache the dashboard HTML/JS or API responses. After committing and waiting for the Pages deployment to complete, hard-refresh the site once.

The dashboard loads courses only from the Pages Function `/api/catalog`, which fetches the supplied Worker URL `https://verify.btfcompany1.workers.dev/data/allbatches.json`. It does not use the old `/data/allbatches.json`, `/data/batcha.json`, or `/api/batches` fallback probes. To diagnose deployment, open `https://YOUR-PAGES-DOMAIN/api/catalog`: it must display JSON. If it displays a 404 or HTML page, the `functions/api/catalog.js` Pages Function is not being deployed (check the Pages project root/build output configuration). If it displays JSON but no cards appear, the Worker JSON shape or course field names need to be matched.


## Branding and player route

- Dashboard brand: **MSM Study** — Management BTF Management.
- Company attribution: **S.A.G.E Intelligence Pvt. LTD.**
- Public player URL: `/SAGE/player/` with the original query parameters preserved.
- `/test/player.html` remains as a compatibility redirect to `/SAGE/player/`.
- The existing Shaka/HLS player engine and API-signing flow remain shared from `test/live.js`; only the public HTML route and branding were updated.
