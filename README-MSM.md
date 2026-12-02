# MSM Study dashboard

This is a new lightweight, responsive MSM Study dashboard built around the data flow found in the supplied `ffffffff.txt` dashboard and the supplied `NexaGram-main.zip` player project.

## Put these files in the GitHub repository root

- `index.html`
- `app.js`
- `core.js`
- `main.ico` — MSM Study favicon, already committed in the repository root.
- `functions/api/live.js`
- `test/player.html`
- `test/live.js`

Do not put `main.ico` inside `test/`; the page expects it at the repository root.

## What the dashboard currently does

- Uses the title and branding **MSM Study**.
- Reads the course catalogue from your Worker URL `https://verify.btfcompany1.workers.dev/data/allbatches.json` through the same-origin `/api/catalog` Pages Function. The loader accepts arrays and nested `batches`, `data`, `items`, `courses`, `result`, and `results` lists.
- Uses the existing action names for dynamic course data: `pw_btch_dtl`, `pw_tdy_sch`, `pw_sub_topics`, `pw_sch_cntnt`, `pw_v2_list`, and `pw_dpp_lst`.
- Opens the unified player at `/test/player.html` and passes `videoId`, `lectureId`, `batchId`, `subjectId`, `liveId`, `tagId`, and `title` as appropriate.
- The dashboard itself does not load the old `gatekeeper.js`, `blockon.js`, Firebase login, or key-verification UI.

## Important backend dependencies

The project includes these Pages Functions:

- `functions/api/catalog.js` maps to `/api/catalog` and fetches the public catalogue from `https://verify.btfcompany1.workers.dev/data/allbatches.json`.
- `functions/api/data.js` maps to `/api/data` and forwards the existing JSON action payload from `core.js` to the Worker root at `https://verify.btfcompany1.workers.dev/`. It preserves the `action`, `params`, `method`, and `payload` fields.
- `functions/api/live.js` maps to `/api/live` and forwards signed live requests through `https://verify.btfcompany1.workers.dev`.
- `functions/api/video/index.js` maps to `/api/video` and forwards signed recorded-video requests through the same Worker.
- `functions/api/fetch.js` maps to `/api/fetch` and forwards fallback requests (including `contentId`) through `https://verify.btfcompany1.workers.dev`. CloudFront/DRM playback uses this backup API route, matching the supplied reference player.

Subject, chapter, schedule, notes, and content data depend on the Worker accepting the requested action names and returning the expected JSON response. The proxy route is present, but each action still needs verification against the deployed Worker.

The `/api/live`, `/api/video`, `/api/fetch`, `/api/data`, and `/api/catalog` Pages Functions all route upstream API traffic through `https://verify.btfcompany1.workers.dev`; the Worker is the reverse-proxy hop to the upstream service. The standalone `testing.html` stream test also calls the Worker URL for `/api/stream`. The separate `proxy.studyparcham.in` setting in the player is only for CDN media requests, not the `pw.studyparcham.in` API origin.

## Deploy notes

Deploy this as the root of the same Cloudflare Pages project that contains the Functions directory. Cloudflare Pages routes `functions/api/live.js` to `/api/live`; the deployed `functions/api/data.js` and `functions/api/video.js` routes must be added separately once their intended, authorized backend implementation is available.

The current dashboard has no frontend gatekeeper flow. That does not alter access rules enforced by an upstream service. Keep any upstream credentials and signing secrets out of public client-side files; set server secrets using the deployment platform's secret/environment-variable facility when you implement the backend.

## Existing player security note

The supplied player implementation contains a client-side signing value in its JavaScript. This bundle keeps the existing request protocol intact so it does not silently break the supplied player, but a value shipped to the browser should be treated as exposed. Rotate it and move signing/decryption to a server-side Function before treating this as production-secure. This dashboard does not add a login screen or the previous frontend gatekeeper; it also does not bypass access rules enforced by the upstream API.

The dashboard no longer expects `/data/allbatches.json`, `/data/batcha.json`, or `/api/batches` in this Pages repository. It requests `/api/catalog`, which proxies the public catalogue from the Worker URL above.

### Static catalogue JSON shape

At least one catalogue file should exist. The accepted shapes are an array or an object containing `batches` / `data`. Example:

```json
[
  {
    "id": "YOUR_BATCH_ID",
    "name": "Your course title",
    "imageUrl": "https://example.com/course-cover.jpg"
  }
]
```

Use your own real batch IDs, titles and image URLs; the example is only a schema template.
