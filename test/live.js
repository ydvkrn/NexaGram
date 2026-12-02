/* ============================================================
   Live Player (cleaned, de-obfuscated, works on any website)
   Defaults are built in. To override, set window.PLAYER_CONFIG
   BEFORE loading this file.
   ============================================================ */
(() => {
  "use strict";

  /* ---------- CONFIG ---------- */
  const CFG = Object.assign({
    apiBase: "",                                   // "" = same origin, or "https://studyparcham.in"
    secret: "SP_X_NODE_V2_MASTER_2026xuthuyadav",
    allowedHosts: [],                              // [] = every website allowed
    addBatchUrl: "https://studyparcham.in/addbatch",
    fallbackSlideImg: "https://i.ibb.co/svXfcmJr"
  }, window.PLAYER_CONFIG || {});

  if (CFG.allowedHosts.length && !CFG.allowedHosts.includes(location.hostname)) {
    document.body.innerHTML =
      '<div style="background:#000;color:#f00;height:100vh;display:flex;align-items:center;justify-content:center;font-family:sans-serif;text-align:center"><h1>Unauthorized domain</h1></div>';
    throw new Error("Domain not allowed");
  }

  /* ---------- HELPERS ---------- */
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const encoder = new TextEncoder();
  const escapeHtml = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function formatTimeNum(sec) {
    if (isNaN(sec) || !isFinite(sec) || sec < 0) return "00:00";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return (h > 0 ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (s < 10 ? "0" : "") + s;
  }

  /* ---------- URL PARAMS ---------- */
  const params = new URLSearchParams(location.search);
  const batchId = params.get("batchId") || "";
  const subjectId = params.get("subjectId") || "ABC";
  const schId = params.get("schId") || params.get("videoId") || params.get("liveId") || "";
  const liveId = params.get("liveId") || schId;
  const tagId = params.get("tagId") || "";
  const titleParam = params.get("title") || "Live Class";
  document.title = `${titleParam} | Live Player`;
  if ($("video-title")) $("video-title").textContent = titleParam;

  /* ---------- ELEMENTS / STATE ---------- */
  const video = $("video");
  const controls = $("controls");
  const wrapper = $("video-wrapper");
  const speedIndicator = $("speed-indicator");
  const progressWrapper = $("progress-wrapper");
  const progressFill = $("progress-fill");
  const durationEl = $("duration-time");

  let shakaPlayer = null;
  let hideTimeout = null;
  let liveUiTimer = null;
  let stallWatchdogTimer = null;
  let globalStartTimeUnix = null;
  let availableQualities = [];
  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
  let currentSpeed = 1;
  let conversationId = null;
  let lastCommentId = "";
  let liveChatInterval = null;
  let activePollInterval = null;
  let slidesLoaded = false;
  let isDragging = false;

  let liveAwsSignature = "";
  let liveCloudFrontDomain = "";
  let activeSkipApi = "";
  let sigRefreshTimer = null;
  let sigRefreshPromise = null;

  let lastTapTime = 0, singleTapTimeout = null, longPressTimeout = null, isLongPressing = false;
  let touchStartX = 0, touchStartY = 0;

  /* ---------- LIVE BADGE ---------- */
  const liveBadge = document.createElement("span");
  liveBadge.id = "live-badge";
  liveBadge.innerHTML = '<i class="fas fa-circle" style="font-size:8px;margin-right:4px;position:relative;top:-1px"></i>LIVE';
  liveBadge.style.cssText =
    "display:none;background:#ef4444;color:#fff;padding:2px 8px;border-radius:4px;font-weight:bold;font-size:11px;margin-left:10px;cursor:pointer;text-transform:uppercase;";
  if (durationEl && durationEl.parentNode) durationEl.parentNode.appendChild(liveBadge);

  liveBadge.addEventListener("click", () => {
    if (shakaPlayer && shakaPlayer.isLive()) {
      const r = shakaPlayer.seekRange();
      if (r.end > 0) video.currentTime = Math.max(r.start, r.end - 3);
      video.play().catch(() => {});
    }
  });

  /* ---------- CRYPTO ---------- */
  async function generateHMAC(message, secret) {
    const key = await crypto.subtle.importKey(
      "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
    return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function decryptResponse(b64, secret) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const iv = bytes.slice(0, 12);
    const data = bytes.slice(12);
    const keyHash = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
    const key = await crypto.subtle.importKey("raw", keyHash, { name: "AES-GCM" }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  /* ---------- STATUS / ERROR UI ---------- */
  function updateStatus(msg, isError = false) {
    const loader = $("loader");
    const errBox = $("error-box");
    const errText = $("error-text");
    let statusText = $("status-text");
    const spinner = document.querySelector(".spinner-ring");

    if (!statusText && loader) {
      statusText = document.createElement("div");
      statusText.id = "status-text";
      statusText.style.cssText = "margin-top:15px;font-weight:bold;font-size:14px;color:#fff;letter-spacing:1px;";
      loader.appendChild(statusText);
    }

    if (isError) {
      if (loader) loader.style.display = "none";
      if (errText) {
        errText.innerText = msg;
        Object.assign(errText.style, { fontSize: "0.9rem", wordBreak: "break-word", whiteSpace: "pre-wrap", lineHeight: "1.4" });
      }
      if (!$("retry-btn") && errBox) {
        const btn = document.createElement("button");
        btn.id = "retry-btn";
        btn.innerHTML = '<i class="fas fa-redo-alt me-2"></i> Retry Connection';
        btn.style.cssText =
          "margin-top:20px;background:#ef4444;color:#fff;border:none;padding:10px 24px;border-radius:25px;font-weight:700;cursor:pointer;box-shadow:0 4px 15px rgba(239,68,68,.4);";
        btn.onclick = () => {
          errBox.style.display = "none";
          if (loader) { loader.style.background = "#000"; loader.style.display = "flex"; }
          initPlayer();
        };
        errBox.appendChild(btn);
      }
      if (errBox) errBox.style.display = "block";
    } else {
      if (statusText) { statusText.style.display = "block"; statusText.innerText = msg || "Loading..."; }
      if (spinner) spinner.style.display = "block";
      if (loader) loader.style.display = "flex";
      if (errBox) errBox.style.display = "none";
    }
  }

  function showAddBatchPopup() {
    const errBox = $("error-box");
    const loader = $("loader");
    if (loader) loader.style.display = "none";
    if (!errBox) return;
    const link = CFG.addBatchUrl
      ? `<button onclick="window.open('${escapeHtml(CFG.addBatchUrl)}','_blank')" style="background:#3b82f6;color:#fff;border:none;padding:12px 24px;border-radius:8px;font-weight:700;cursor:pointer"><i class="fas fa-plus me-2"></i> Add Batch</button>`
      : "";
    errBox.innerHTML = `
      <i class="fas fa-lock" style="font-size:2.5rem;margin-bottom:15px;color:#3b82f6"></i><br>
      <div style="font-size:1.05rem;margin-bottom:20px;color:#fff;font-weight:500;line-height:1.5">
        This batch is not available to us right now.<br>Please login if you or your friends have it!
      </div>${link}`;
    errBox.style.display = "block";
  }

  /* ---------- PROGRESS BAR EXTRAS ---------- */
  let progressThumb = $("progress-thumb");
  let bufferFill = $("buffer-fill");
  if (progressFill) {
    progressFill.style.position = "relative";
    progressFill.style.zIndex = "2";
    if (!progressThumb) {
      progressThumb = document.createElement("div");
      progressThumb.id = "progress-thumb";
      progressThumb.style.cssText =
        "width:14px;height:14px;background:#fff;border-radius:50%;position:absolute;right:-7px;top:50%;transform:translateY(-50%);display:block;box-shadow:0 0 5px rgba(0,0,0,.5);pointer-events:none;";
      progressFill.appendChild(progressThumb);
    }
    if (!bufferFill) {
      bufferFill = document.createElement("div");
      bufferFill.id = "buffer-fill";
      bufferFill.style.cssText =
        "position:absolute;top:0;left:0;height:100%;background:rgba(255,255,255,.4);width:0%;pointer-events:none;z-index:1;border-radius:inherit;";
      progressFill.parentNode.insertBefore(bufferFill, progressFill);
    }
  }
  progressWrapper.addEventListener("pointerenter", () => { if (progressThumb) progressThumb.style.display = "block"; });
  progressWrapper.addEventListener("pointerleave", () => { if (!isDragging && progressThumb) progressThumb.style.display = "none"; });

  /* ---------- CLOUDFRONT SIGNATURE HELPERS ---------- */
  function b64urlToJson(str) {
    let s = str.replace(/-/g, "+").replace(/_/g, "=").replace(/~/g, "/");
    while (s.length % 4 !== 0) s += "=";
    return JSON.parse(atob(s));
  }

  function getSignatureExpiryMs(sig) {
    if (!sig) return 0;
    try {
      const q = new URLSearchParams(sig.replace(/^\?/, ""));
      const expires = q.get("Expires");
      if (expires && !isNaN(Number(expires))) return Number(expires) * 1000;
      const policy = q.get("Policy");
      if (policy) {
        const pol = b64urlToJson(policy);
        const t = pol?.Statement?.[0]?.Condition?.DateLessThan?.["AWS:EpochTime"];
        if (t) return Number(t) * 1000;
      }
    } catch (_) {}
    return 0;
  }

  const isSignatureExpired = (sig) => {
    const exp = getSignatureExpiryMs(sig);
    return exp ? Date.now() >= exp : false;
  };

  function extractPolicyDomain(sig) {
    if (!sig) return "";
    try {
      const m = sig.match(/(?:^|[?&])Policy=([^&]+)/);
      if (m && m[1]) {
        const pol = b64urlToJson(decodeURIComponent(m[1]));
        const resource = pol?.Statement?.[0]?.Resource;
        const d = resource && resource.match(/https:\/\/([^\/\*]+)/i);
        if (d && d[1]) return d[1];
      }
    } catch (e) { console.warn("Policy parse fallback:", e); }
    return "";
  }

  function extractCleanLiveSignature(url, signedUrl) {
    let q = (signedUrl || "").trim();
    if (!q && url && url.includes("?")) q = url.substring(url.indexOf("?") + 1);
    return q.replace(/^[?&]+/, "").split("&").filter((p) => p && !/^start=/i.test(p)).join("&");
  }

  function scheduleSignatureRefresh(apiData, sig = liveAwsSignature) {
    if (sigRefreshTimer) clearTimeout(sigRefreshTimer);
    const expiry = getSignatureExpiryMs(sig);
    const serverTime = apiData?.serverTime || Date.now();
    const serverExpiry = apiData?.signatureExpireAt || apiData?.session?.signatureExpireAt || 0;
    let delay = 10 * 60 * 1000;
    if (expiry > 0) delay = Math.max(5000, expiry - Date.now() - 60000);
    else if (serverExpiry > serverTime) delay = Math.max(5000, serverExpiry - serverTime - 60000);

    sigRefreshTimer = setTimeout(() => {
      refreshLiveSignature(liveAwsSignature).catch((e) => console.warn("Sig refresh failed:", e));
    }, delay);
  }

  /* ---------- API ---------- */
  async function fetchLiveApiData(skipApi = "", timeoutMs = 20000, isRefresh = false) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let lastApiUsed = 0;
    let retried = false;
    try {
      while (true) {
        const ts = Math.floor(Date.now() / 1000).toString();
        const sig = await generateHMAC(ts + CFG.secret, CFG.secret);
        const url =
          `${CFG.apiBase}/api/live?videoId=${encodeURIComponent(schId)}` +
          `&batchId=${encodeURIComponent(batchId)}&subjectId=${encodeURIComponent(subjectId)}` +
          `&liveId=${encodeURIComponent(liveId)}` +
          (tagId ? `&tagId=${encodeURIComponent(tagId)}` : "") +
          (skipApi ? `&skip_api=${skipApi}` : "") +
          (isRefresh ? `&_t=${Date.now()}` : "");

        const res = await fetch(url, {
          headers: { "x-sp-time": ts, "x-sp-signature": sig },
          signal: ctrl.signal
        });

        if (res.status === 202) {
          if (!isRefresh) updateStatus("Connecting securely...");
          await sleep(2000);
          continue;
        }

        const raw = await res.json();
        if (raw.api) lastApiUsed = raw.api;
        let body = raw;
        if (raw.encryptedData) {
          try { body = await decryptResponse(raw.encryptedData, CFG.secret); }
          catch (_) { body = raw; }
        }

        const failed = res.status === 403 || res.status === 404 ||
          body.error === "Video source failed" || raw.error === "Video source failed";
        if (failed) {
          if (!retried) { retried = true; await sleep(1500); continue; }
          const e = new Error("VIDEO_NOT_AVAILABLE");
          e.lastApiUsed = lastApiUsed;
          throw e;
        }

        const dataUrl = body?.data?.url;
        const videoUrl = body?.video_url || body?.data?.video_url || body?.url;
        if (body.error || (!body.success && body.status !== 200 && !dataUrl && !videoUrl)) {
          const e = new Error(body.error || JSON.stringify(body));
          e.lastApiUsed = lastApiUsed;
          throw e;
        }
        if (!dataUrl && !videoUrl) {
          const e = new Error("Invalid API Response: " + JSON.stringify(body));
          e.lastApiUsed = lastApiUsed;
          throw e;
        }
        return { data: body, lastApiUsed };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshLiveSignature(oldSig = liveAwsSignature, attempts = 3) {
    if (sigRefreshPromise) return sigRefreshPromise;
    sigRefreshPromise = (async () => {
      try {
        for (let i = 1; i <= attempts; i++) {
          try {
            const { data } = await fetchLiveApiData(activeSkipApi, 15000, true);
            const d = data.data || data;
            const url = (d.video_url || d.url || data.video_url || data.url || "").trim();
            const signed = (d.signedUrl || data.signedUrl || "").trim();
            const sig = extractCleanLiveSignature(url, signed);
            if (sig && (sig !== oldSig || !isSignatureExpired(sig))) {
              liveAwsSignature = sig;
              const dom = extractPolicyDomain(sig);
              if (dom) liveCloudFrontDomain = dom;
              scheduleSignatureRefresh(d, sig);
              return liveAwsSignature;
            }
            console.warn(`Signature refresh ${i}/${attempts}: same/expired sig`);
          } catch (e) {
            console.warn(`Signature refresh ${i}/${attempts} failed:`, e.message);
          }
          if (i < attempts) await sleep(1500 * i);
        }
        return liveAwsSignature;
      } finally {
        sigRefreshPromise = null;
      }
    })();
    return sigRefreshPromise;
  }

  /* ---------- PLAYER INIT ---------- */
  async function initPlayer(skipApi = "") {
    const loader = $("loader");
    if (loader) loader.style.background = "#000";
    updateStatus(skipApi ? "Switching to backup server..." : "Authenticating...");
    let lastApiUsed = 0;

    try {
      if (!schId || !batchId) throw new Error("Missing video or batch ID.");
      activeSkipApi = skipApi;

      const result = await fetchLiveApiData(skipApi, 25000, false);
      const body = result.data;
      lastApiUsed = result.lastApiUsed;
      const d = body.data || body;
      conversationId = d.conversationId || body.conversationId || schId;

      let videoUrl = (d.video_url || d.url || body.video_url || body.url || "").trim();
      let signedUrl = (d.signedUrl || body.signedUrl || "").trim();

      if (videoUrl.includes("?")) {
        const qi = videoUrl.indexOf("?");
        if (!signedUrl) signedUrl = videoUrl.substring(qi + 1);
        videoUrl = videoUrl.substring(0, qi);
      }

      const hostMatch = videoUrl.match(/^https?:\/\/([^\/?#]+)/i);
      let domain = hostMatch ? hostMatch[1] : "d1s3qm7un6hgrg.cloudfront.net";
      const policyDomain = extractPolicyDomain(signedUrl);
      if (policyDomain) domain = policyDomain;
      liveCloudFrontDomain = domain;

      let startParam = null;
      const sm = signedUrl.match(/(?:^|[?&])start=(\d+)/i);
      if (sm && sm[1]) startParam = sm[1];
      else {
        const sch = body.scheduleInfo || d.scheduleInfo;
        if (sch && sch.startTime) startParam = Math.floor(new Date(sch.startTime).getTime() / 1000).toString();
      }
      globalStartTimeUnix = startParam ? parseInt(startParam, 10) : null;

      const cleanSig = extractCleanLiveSignature("", signedUrl);
      liveAwsSignature = cleanSig;
      scheduleSignatureRefresh(d, cleanSig);

      const path = videoUrl.replace(/^https?:\/\/[^\/]+/i, "");
      const baseUrl = `https://${domain}${path}`;
      const qs = [];
      if (startParam) qs.push(`start=${startParam}`);
      if (cleanSig) qs.push(cleanSig);
      const finalUrl = qs.length ? `${baseUrl}?${qs.join("&")}` : baseUrl;

      if (!window.shaka || !shaka.Player.isBrowserSupported()) {
        video.src = finalUrl;
        if ($("loader")) $("loader").style.display = "none";
        video.play().catch(() => togglePlayUI(false));
        return;
      }

      if (!shakaPlayer) {
        shaka.polyfill.installAll();
        shakaPlayer = new shaka.Player(video);
        shakaPlayer.addEventListener("error", onShakaError);
      }

      const net = shakaPlayer.getNetworkingEngine();
      net.clearAllRequestFilters();
      net.clearAllResponseFilters();

      net.registerRequestFilter(async (type, request) => {
        let uri = request.uris[0];
        if (!uri.includes("cloudfront.net") && !(liveCloudFrontDomain && uri.includes(liveCloudFrontDomain))) return;

        if (sigRefreshPromise) await sigRefreshPromise;
        else if (isSignatureExpired(liveAwsSignature)) await refreshLiveSignature(liveAwsSignature);

        const host = liveCloudFrontDomain || domain;
        uri = uri.replace(/^https?:\/\/[^\/]+/i, `https://${host}`);
        const basePath = uri.split("?")[0];
        const isManifest = type === shaka.net.NetworkingEngine.RequestType.MANIFEST || basePath.endsWith(".m3u8");
        const oldQuery = uri.includes("?") ? uri.substring(uri.indexOf("?") + 1) : "";
        const parts = oldQuery.split("&").filter(Boolean)
          .filter((p) => !/^(Signature|Key-Pair-Id|Policy|Expires|start)=/i.test(p));

        if (isManifest && startParam) parts.push(`start=${startParam}`);
        const sig = (liveAwsSignature || cleanSig).replace(/^[?&]+/, "");
        if (sig) parts.push(sig);
        request.uris[0] = parts.length ? `${basePath}?${parts.join("&")}` : basePath;
      });

      net.registerResponseFilter((type, response) => {
        if (response.status === 403 || response.status === 401) {
          refreshLiveSignature(liveAwsSignature).catch(() => {});
        }
      });

      const retry = { maxAttempts: 6, baseDelay: 600, backoffFactor: 1.5, fuzzFactor: 0.3, timeout: 15000 };
      shakaPlayer.configure({
        drm: { clearKeys: {} },
        manifest: { disableVideo: false, defaultPresentationDelay: 6, retryParameters: retry, hls: { ignoreTextStreamFailures: true } },
        streaming: {
          bufferingGoal: 30, rebufferingGoal: 2, bufferBehind: 60,
          jumpLargeGaps: true, safeSeekOffset: 5,
          stallEnabled: true, stallThreshold: 1.5, stallSkip: 0.5,
          retryParameters: retry,
          failureCallback: () => { if (shakaPlayer) shakaPlayer.retryStreaming(5); }
        }
      });

      video.addEventListener("loadedmetadata", () => {
        liveBadge.style.display = "inline-block";
        updateLiveProgressUI();
      }, { once: true });

      updateStatus("Buffering...");
      await shakaPlayer.load(finalUrl);
      if ($("loader")) $("loader").style.display = "none";

      const tracks = shakaPlayer.getVariantTracks();
      availableQualities = [...new Set(tracks.map((t) => t.height))].filter(Boolean).sort((a, b) => b - a);
      availableQualities.unshift(0);
      buildQualityMenu();
      startLiveTimersAndWatchdog();

      try { await video.play(); togglePlayUI(true); }
      catch (_) { togglePlayUI(false); controls.classList.remove("hidden"); }
    } catch (err) {
      if (!lastApiUsed && err && err.lastApiUsed) lastApiUsed = err.lastApiUsed;
      if (!skipApi && lastApiUsed) {
        console.warn(`API ${lastApiUsed} failed, switching to alternate...`, err);
        return initPlayer(String(lastApiUsed));
      }
      if (err && err.message === "VIDEO_NOT_AVAILABLE") { showAddBatchPopup(); return; }
      const msg = err?.message || (err?.code ? "Shaka Code " + err.code : JSON.stringify(err));
      console.error("Live Player Init Error:", err);
      updateStatus("Live Stream Error: " + msg, true);
    }
  }

  function jumpToLiveEdgeIfOutOfRange() {
    const r = shakaPlayer.seekRange();
    if (r.end > r.start + 1 && (video.currentTime < r.start || video.currentTime > r.end)) {
      video.currentTime = Math.max(r.start + 1, r.end - 3);
    }
  }

  function onShakaError(ev) {
    const detail = ev.detail;
    const code = detail ? detail.code : 0;

    if (code === 1001 && (detail.data?.[1] === 403 || detail.data?.[1] === 401)) {
      console.warn(`Shaka Auth Error (${detail.data[1]}) - refreshing signature...`);
      refreshLiveSignature(liveAwsSignature)
        .then(() => shakaPlayer && shakaPlayer.retryStreaming(1))
        .catch(() => shakaPlayer && shakaPlayer.retryStreaming(1));
      return;
    }

    const recoverable = [1002, 1003, 1004, 1006, 1007, 3016, 4000];
    if (recoverable.includes(code)) {
      console.warn(`Shaka Recoverable Error ${code} - recovering...`);
      if (shakaPlayer) {
        shakaPlayer.retryStreaming(1);
        if (shakaPlayer.isLive()) jumpToLiveEdgeIfOutOfRange();
        video.play().catch(() => {});
      }
      return;
    }

    const msg = detail?.message || (code ? "Code: " + code : JSON.stringify(detail));
    console.error("Shaka Error Event:", detail);
    updateStatus(`Playback Error (${msg})`, true);
  }

  /* ---------- PROGRESS UI ---------- */
  function updateLiveProgressUI() {
    if (isDragging) return;
    const fill = $("progress-fill");
    const cur = $("current-time");

    if (shakaPlayer && shakaPlayer.isLive()) {
      liveBadge.style.display = "inline-block";
      const r = shakaPlayer.seekRange();
      const total = Math.max(0, r.end - r.start);
      const pos = Math.max(0, video.currentTime - r.start);
      const behind = Math.max(0, r.end - video.currentTime);
      if ($("duration-time")) $("duration-time").innerText = "";

      let elapsed = total;
      if (elapsed < 60 && globalStartTimeUnix) {
        const e = Math.floor(Date.now() / 1000) - globalStartTimeUnix;
        if (e > 0 && e < 86400) elapsed = e;
      }
      liveBadge.innerHTML =
        '<i class="fas fa-circle" style="font-size:8px;margin-right:4px;position:relative;top:-1px"></i>LIVE &bull; ' + formatTimeNum(elapsed);

      if (behind < 8) { cur.innerText = "LIVE"; liveBadge.style.background = "#ef4444"; }
      else { cur.innerText = "-" + formatTimeNum(behind); liveBadge.style.background = "#6b7280"; }

      if (total > 0) {
        fill.style.width = Math.min(100, Math.max(0, (pos / total) * 100)) + "%";
        if (video.buffered && video.buffered.length > 0 && bufferFill) {
          const bEnd = video.buffered.end(video.buffered.length - 1);
          const bLen = Math.max(0, bEnd - r.start);
          bufferFill.style.width = Math.min(100, (bLen / total) * 100) + "%";
        }
      } else fill.style.width = "100%";
    } else {
      const t = video.currentTime, d = video.duration;
      cur.innerText = formatTimeNum(t);
      if ($("duration-time")) $("duration-time").innerText = formatTimeNum(d);
      if (d > 0) fill.style.width = (t / d) * 100 + "%";
      if (video.buffered && video.buffered.length > 0 && bufferFill && d > 0) {
        const bEnd = video.buffered.end(video.buffered.length - 1);
        bufferFill.style.width = (bEnd / d) * 100 + "%";
      }
    }
  }

  function startLiveTimersAndWatchdog() {
    clearInterval(liveUiTimer);
    clearInterval(stallWatchdogTimer);
    liveUiTimer = setInterval(updateLiveProgressUI, 1000);

    let lastTime = -1;
    let stuckCount = 0;
    stallWatchdogTimer = setInterval(() => {
      if (!video || video.paused || isDragging) { stuckCount = 0; return; }
      if (Math.abs(video.currentTime - lastTime) < 0.05) {
        stuckCount++;
        if (stuckCount >= 3) {
          if (video.buffered && video.buffered.length > 0) {
            const bEnd = video.buffered.end(video.buffered.length - 1);
            if (bEnd > video.currentTime + 0.6) {
              video.currentTime += 0.4;
              video.play().catch(() => {});
            } else if (shakaPlayer && shakaPlayer.isLive()) {
              shakaPlayer.retryStreaming(0.5);
            }
          }
          stuckCount = 0;
        }
      } else stuckCount = 0;
      lastTime = video.currentTime;
    }, 2000);
  }

  /* ---------- PROGRESS DRAG ---------- */
  function ratioFromX(clientX) {
    const rect = progressWrapper.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function updateProgressDrag(clientX) {
    const ratio = ratioFromX(clientX);
    $("progress-fill").style.width = ratio * 100 + "%";
    if (shakaPlayer && shakaPlayer.isLive()) {
      const r = shakaPlayer.seekRange();
      const target = r.start + ratio * (r.end - r.start);
      const behind = r.end - target;
      $("current-time").innerText = behind < 8 ? "LIVE" : "-" + formatTimeNum(behind);
    } else if (video.duration) {
      $("current-time").innerText = formatTimeNum(ratio * video.duration);
    }
  }

  progressWrapper.addEventListener("pointerdown", (e) => {
    isDragging = true;
    if (progressThumb) progressThumb.style.display = "block";
    updateProgressDrag(e.clientX);
    video.pause();
  });
  window.addEventListener("pointermove", (e) => { if (isDragging) updateProgressDrag(e.clientX); });
  window.addEventListener("pointerup", (e) => {
    if (!isDragging) return;
    isDragging = false;
    if (!progressWrapper.matches(":hover") && progressThumb) progressThumb.style.display = "none";
    const ratio = ratioFromX(e.clientX);
    if (shakaPlayer && shakaPlayer.isLive()) {
      const r = shakaPlayer.seekRange();
      const start = r.start + 1;
      const end = Math.max(start, r.end - 3);
      const span = Math.max(0, end - start);
      if (span > 0) video.currentTime = Math.min(end, start + ratio * span);
    } else if (video.duration) {
      video.currentTime = ratio * video.duration;
    }
    video.play().catch(() => {});
    togglePlayUI(true);
  });

  /* ---------- TOUCH / CLICK ON VIDEO ---------- */
  function isClickOnControls(e) {
    const id = e.target.id;
    if (id === "center-click-area" || id === "video-wrapper" || e.target.tagName.toLowerCase() === "video") return false;
    return !!(
      e.target.closest(".bottom-gradient") || e.target.closest(".top-bar") ||
      e.target.closest(".settings-float") || e.target.closest(".sheet-overlay") ||
      e.target.closest(".bottom-sheet") || e.target.closest("#progress-wrapper") ||
      e.target.closest(".action-icon") || e.target.closest('[id*="btn"]')
    );
  }

  wrapper.addEventListener("pointerdown", (e) => {
    if (isClickOnControls(e) || isDragging) return;
    touchStartX = e.clientX;
    touchStartY = e.clientY;
    longPressTimeout = setTimeout(() => {
      isLongPressing = true;
      video.playbackRate = 2;
      if (speedIndicator) speedIndicator.classList.add("active");
      hideControls();
    }, 500);
  });

  wrapper.addEventListener("pointerup", (e) => {
    if (isClickOnControls(e) || isDragging) return;
    clearTimeout(longPressTimeout);
    if (isLongPressing) {
      video.playbackRate = currentSpeed;
      if (speedIndicator) speedIndicator.classList.remove("active");
      isLongPressing = false;
      return;
    }
    if (Math.abs(e.clientX - touchStartX) > 10 || Math.abs(e.clientY - touchStartY) > 10) return;

    const now = Date.now();
    const diff = now - lastTapTime;
    if (diff < 300 && diff > 0) {
      clearTimeout(singleTapTimeout);
      lastTapTime = 0;
      const rect = wrapper.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const ripple = document.createElement("div");
      ripple.className = "ripple-animation";
      ripple.style.left = e.clientX - rect.left + "px";
      ripple.style.top = e.clientY - rect.top + "px";
      if (x < rect.width / 3) {
        ripple.innerHTML = '<span class="ripple-text"><i class="fas fa-backward"></i> 10s</span>';
        seekVideo(-10);
      } else {
        ripple.innerHTML = '<span class="ripple-text">10s <i class="fas fa-forward"></i></span>';
        seekVideo(10);
      }
      wrapper.appendChild(ripple);
      setTimeout(() => ripple.remove(), 500);
      showControls();
    } else {
      lastTapTime = now;
      singleTapTimeout = setTimeout(() => {
        const settings = $("settings-float");
        if (settings && settings.classList.contains("active")) {
          settings.classList.remove("active");
          lastTapTime = 0;
          return;
        }
        if (controls.classList.contains("hidden")) showControls(); else hideControls();
        lastTapTime = 0;
      }, 300);
    }
  });

  function cancelInteractions() {
    clearTimeout(longPressTimeout);
    if (isLongPressing) {
      video.playbackRate = currentSpeed;
      if (speedIndicator) speedIndicator.classList.remove("active");
      isLongPressing = false;
    }
  }
  wrapper.addEventListener("pointercancel", cancelInteractions);
  wrapper.addEventListener("pointerleave", cancelInteractions);

  /* ---------- PLAY / CONTROLS ---------- */
  function togglePlayUI(playing) {
    const html = playing ? '<i class="fas fa-pause"></i>' : '<i class="fas fa-play" style="margin-left:8px;"></i>';
    if ($("play-btn")) $("play-btn").innerHTML = html;
    if ($("center-play-btn")) $("center-play-btn").innerHTML = html;
  }

  function togglePlay() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function showControls() { controls.classList.remove("hidden"); startHideTimer(); }

  function hideControls() {
    if ($("sheet-overlay").classList.contains("active") ||
        $("settings-float").classList.contains("active") || video.paused) return;
    controls.classList.add("hidden");
  }

  function startHideTimer() {
    clearTimeout(hideTimeout);
    if (!video.paused) hideTimeout = setTimeout(hideControls, 3000);
  }

  function seekVideo(delta) {
    if (shakaPlayer && shakaPlayer.isLive()) {
      const r = shakaPlayer.seekRange();
      const start = r.start + 1;
      const end = Math.max(start, r.end - 3);
      video.currentTime = Math.min(end, Math.max(start, video.currentTime + delta));
    } else {
      video.currentTime += delta;
    }
  }
  window.seekVideo = seekVideo;

  video.addEventListener("play", () => { startHideTimer(); togglePlayUI(true); });
  video.addEventListener("pause", () => { clearTimeout(hideTimeout); controls.classList.remove("hidden"); togglePlayUI(false); });
  video.addEventListener("playing", () => { if ($("loader")) $("loader").style.display = "none"; togglePlayUI(true); });
  video.addEventListener("canplay", () => { if ($("loader")) $("loader").style.display = "none"; });
  video.addEventListener("timeupdate", updateLiveProgressUI);
  video.addEventListener("waiting", () => {
    const l = $("loader");
    if (l) { l.style.background = "transparent"; l.style.display = "flex"; }
    const st = $("status-text");
    if (st) { st.innerText = ""; st.style.display = "none"; }
  });

  $("center-play-btn").addEventListener("click", (e) => { e.stopPropagation(); togglePlay(); showControls(); });
  $("play-btn").addEventListener("click", togglePlay);
  $("btn-skip-back").addEventListener("click", () => seekVideo(-10));
  $("btn-skip-fwd").addEventListener("click", () => seekVideo(10));
  $("btn-mute").addEventListener("click", () => {
    video.muted = !video.muted;
    $("vol-icon").className = video.muted ? "fas fa-volume-mute" : "fas fa-volume-up";
  });
  $("fullscreen-btn").addEventListener("click", async () => {
    const el = $("video-wrapper");
    if (!document.fullscreenElement) {
      if (el.requestFullscreen) await el.requestFullscreen();
      if (screen.orientation && screen.orientation.lock) screen.orientation.lock("landscape").catch(() => {});
    } else {
      if (document.exitFullscreen) await document.exitFullscreen();
      if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
    }
  });

  /* ---------- SETTINGS MENUS ---------- */
  function toggleSettings() {
    const el = $("settings-float");
    if (el.classList.contains("active")) el.classList.remove("active");
    else { el.classList.add("active"); showMainMenu(); }
  }
  function showMainMenu() {
    document.querySelectorAll(".settings-menu-panel").forEach((p) => p.classList.remove("active"));
    $("menu-main").classList.add("active");
    $("settings-back-btn").style.display = "none";
  }
  function openSubMenu(id) {
    document.querySelectorAll(".settings-menu-panel").forEach((p) => p.classList.remove("active"));
    $(id).classList.add("active");
    $("settings-back-btn").style.display = "flex";
  }
  window.openSubMenu = openSubMenu;
  window.toggleSettings = toggleSettings;
  $("btn-settings").addEventListener("click", toggleSettings);
  $("settings-back-btn").addEventListener("click", showMainMenu);

  function buildSpeedMenu() {
    const menu = $("menu-speed");
    menu.innerHTML = "";
    speeds.forEach((s) => {
      const label = s === 1 ? "Normal" : s + "x";
      const item = document.createElement("div");
      item.className = "float-item " + (s === currentSpeed ? "selected" : "");
      item.innerHTML = `<span>${label}</span> <i class="fas fa-check check-icon"></i>`;
      item.onclick = () => setSpeed(s);
      menu.appendChild(item);
    });
    if ($("speed-val-menu")) $("speed-val-menu").innerText = currentSpeed === 1 ? "Normal" : currentSpeed + "x";
    if ($("speed-val-display")) $("speed-val-display").innerText = currentSpeed === 1 ? "1x" : currentSpeed + "x";
  }
  function setSpeed(s) {
    currentSpeed = s;
    video.playbackRate = s;
    buildSpeedMenu();
    setTimeout(toggleSettings, 200);
  }

  function buildQualityMenu() {
    const menu = $("menu-quality");
    if (!menu) return;
    menu.innerHTML = "";
    const current = $("quality-val-display").innerText;
    availableQualities.forEach((q) => {
      const label = q === 0 ? "Auto" : q + "p";
      const selected = label === current || (current === "Auto" && q === 0);
      const item = document.createElement("div");
      item.className = "float-item " + (selected ? "selected" : "");
      item.innerHTML = `<span>${label}</span> <i class="fas fa-check check-icon"></i>`;
      item.onclick = () => setQuality(q);
      menu.appendChild(item);
    });
  }
  function setQuality(q) {
    if (!shakaPlayer) return;
    if (q === 0) {
      shakaPlayer.configure({ abr: { enabled: true } });
      $("quality-val-display").innerText = "Auto";
    } else {
      shakaPlayer.configure({ abr: { enabled: false } });
      const track = shakaPlayer.getVariantTracks().find((t) => t.height === q);
      if (track) shakaPlayer.selectVariantTrack(track, true);
      $("quality-val-display").innerText = q + "p";
    }
    buildQualityMenu();
    setTimeout(toggleSettings, 200);
  }

  /* ---------- PANELS (chat / slides / polls) ---------- */
  function openPanel(id) {
    controls.classList.add("hidden");
    $("settings-float").classList.remove("active");
    document.querySelectorAll(".bottom-sheet").forEach((p) => p.classList.remove("show"));
    const panel = $(id);
    if (panel) panel.classList.add("show");
    $("sheet-overlay").classList.add("active");

    if (id === "menu-panel" && typeof window.loadNotesData === "function") window.loadNotesData();
    if (id === "timeline-panel") loadSlides();

    if (id === "chat-panel") {
      loadLiveChat();
      clearInterval(liveChatInterval);
      liveChatInterval = setInterval(() => loadLiveChat(true), 5000);
    } else clearInterval(liveChatInterval);

    if (id === "poll-panel") {
      if (typeof window.loadActivePoll === "function") window.loadActivePoll();
      clearInterval(activePollInterval);
      activePollInterval = setInterval(() => {
        if (typeof window.loadActivePoll === "function") window.loadActivePoll();
      }, 5000);
    } else clearInterval(activePollInterval);
  }

  function closePanels(e, force = false) {
    if (force || (e && e.target && e.target.id === "sheet-overlay")) {
      document.querySelectorAll(".bottom-sheet").forEach((p) => p.classList.remove("show"));
      $("sheet-overlay").classList.remove("active");
      clearInterval(liveChatInterval);
      clearInterval(activePollInterval);
      showControls();
    }
  }
  window.openPanel = openPanel;
  window.closePanels = closePanels;

  document.addEventListener("DOMContentLoaded", () => {
    const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    bind("btn-more-menu", (e) => { e.stopPropagation(); openPanel("menu-panel"); });
    bind("btn-timeline", (e) => { e.stopPropagation(); openPanel("timeline-panel"); });
    bind("btn-chat", () => openPanel("chat-panel"));
    bind("btn-menu-chat", () => openPanel("chat-panel"));
    bind("sheet-overlay", closePanels);
    bind("close-chat", () => closePanels(null, true));
  });

  /* ---------- LIVE CHAT (needs global ParchamCore) ---------- */
  async function loadLiveChat(isUpdate = false) {
    if (!conversationId) return;
    const box = $("chat-messages");
    if (!isUpdate && box) {
      box.innerHTML = '<div class="text-center text-muted mt-5"><i class="fas fa-circle-notch fa-spin fs-4 mb-2"></i><br>Connecting Live Chat...</div>';
    }
    try {
      if (typeof window.ParchamCore !== "function") return;
      const res = await window.ParchamCore("pw_chat_get", {
        conversationId, limit: 50, lastSeenId: lastCommentId
      });
      if (res && res.success && res.data && res.data.length > 0) {
        const list = res.data.slice().reverse();
        let html = "";
        list.forEach((c) => {
          const name = c.user?.firstName || c.createdBy?.name || "Student";
          html += `<div class="comment-box"><div class="c-name"><span>${escapeHtml(name)}</span></div><div class="c-text">${escapeHtml(c.message || c.text || "")}</div></div>`;
        });
        lastCommentId = list[list.length - 1]._id;
        if (!isUpdate) box.innerHTML = html;
        else box.insertAdjacentHTML("beforeend", html);
        box.scrollTop = box.scrollHeight;
      } else if (!isUpdate && (!res || !res.data || res.data.length === 0)) {
        box.innerHTML = '<div class="text-center text-muted mt-4">Say hi! You are the first here.</div>';
      }
    } catch (e) {
      console.error("Live Chat Error", e);
    }
  }

  /* ---------- SLIDES / TIMELINE (needs global ParchamCore) ---------- */
  async function loadSlides() {
    if (slidesLoaded || !batchId || !schId || !subjectId) return;
    const grid = $("timeline-grid");
    if (!grid) return;
    grid.innerHTML = '<div class="text-center text-muted w-100 mt-5"><i class="fas fa-circle-notch fa-spin fs-4 mb-2"></i><br>Loading Slides...</div>';
    try {
      if (typeof window.ParchamCore !== "function") throw new Error("ParchamCore missing");
      const res = await window.ParchamCore("pw_slides", { batchId, subjectId, scheduleId: schId });
      if (res && res.data && res.data.slides && res.data.slides.length > 0) {
        renderTimelineMarkers(res.data.slides);
        slidesLoaded = true;
      } else {
        grid.innerHTML = "<div class='text-center w-100 mt-4'>No slides available.</div>";
      }
    } catch (_) {
      grid.innerHTML = "<div class='text-center w-100 mt-4 text-danger'>Failed to load slides.</div>";
    }
  }

  function renderTimelineMarkers(slides) {
    if (!slides || slides.length === 0) return;
    const markers = $("slide-markers");
    const grid = $("timeline-grid");
    if (!markers || !grid) return;

    const build = () => {
      const total = shakaPlayer && shakaPlayer.isLive() ? shakaPlayer.seekRange().end : video.duration;
      if (total <= 0 || !isFinite(total)) return;
      markers.innerHTML = "";
      grid.innerHTML = "";
      slides.forEach((s, i) => {
        const ts = parseInt(s.timeStamp, 10);
        let pct = (ts / total) * 100;
        if (pct > 100) pct = 100;

        const m = document.createElement("div");
        m.className = "slide-marker";
        m.style.left = pct + "%";
        m.onclick = (e) => {
          e.stopPropagation();
          video.currentTime = ts;
          video.play().catch(() => {});
          togglePlayUI(true);
        };
        markers.appendChild(m);

        const img = s.img?.baseUrl ? s.img.baseUrl + s.img.key : CFG.fallbackSlideImg;
        grid.innerHTML += `
          <div class="slide-card" onclick="seekVideo(${ts - video.currentTime}); closePanels(null, true)">
            <img src="${escapeHtml(img)}" class="slide-img">
            <div class="slide-time"><i class="fas fa-play-circle text-danger"></i> Slide ${i + 1} (${formatTimeNum(ts)})</div>
          </div>`;
      });
    };

    if (video.readyState >= 1) build();
    else video.addEventListener("loadedmetadata", build, { once: true });
    if (shakaPlayer && shakaPlayer.isLive()) setInterval(build, 60000);
  }

  /* ---------- START ---------- */
  buildSpeedMenu();
  document.addEventListener("DOMContentLoaded", () => initPlayer());
})();
