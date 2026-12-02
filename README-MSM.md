# MSM Study dashboard

This is a new lightweight, responsive MSM Study dashboard built around the data flow found in the supplied `ffffffff.txt` dashboard and the supplied `NexaGram-main.zip` player project.

## Put these files in the GitHub repository root

- `index.html`
- `app.js`
- `core.js`
- `main.ico` — add your own icon file here, as planned.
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

The supplied ZIP only contains `functions/api/live.js`, which maps to `/api/live` under Cloudflare Pages' file-based Function routing. The dashboard's `core.js` calls `/api/data`, but the corresponding `functions/api/data.js` was not in the supplied ZIP. The supplied ZIP also does not include a `/api/video/` Function, and the player calls `/api/video/` for recorded-video fallback.

Therefore:

- The dashboard shell and public course catalogue run independently through `/api/catalog`, which fetches the catalogue from the Worker server-side.
- Subject/chapter/schedule/content loading needs the existing `/api/data` backend to be deployed.
- Live playback needs the provided `/api/live` Function and the upstream service to accept the request.
- Recorded playback needs the proper `/api/video/` backend; this package does not invent or proxy that missing backend.

The `/api/data` action router and `/api/video/` handler are intentionally not fabricated: the source files and upstream request contract were not supplied. Do not expect those features to return data until the correct backend handlers are added.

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
