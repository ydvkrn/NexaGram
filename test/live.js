/* ============================================================
   Unified Live + Recorded Player (clean, open, no gatekeeper)
   - Tries the LIVE API first.
   - If the live class has ended / is unavailable, automatically
     falls back to the RECORDED (VOD) API using the same IDs.
   Configure via window.PLAYER_CONFIG before this script loads.
   ============================================================ */
(() => {
  "use strict";

  /* ---------- CONFIG ---------- */
  const CFG = Object.assign({
    apiBase: "",                                   // "" = same origin (recommended: proxy via Pages Functions)
    secret: "SP_X_NODE_V2_MASTER_2026xuthuyadav", // Live API signing key
    videoSecret: "SP_X_NODE_V2_MASTER_2026xuthuxmadman", // Recorded /api/video signing key
    proxyBase: "https://proxy.studyparcham.in/",    // used to build recorded-video CDN URLs
    allowedHosts: [],                               // [] = works on any website
    workerOrigin: "https://verify.btfcompany1.workers.dev",
    addBatchUrl: "https://verify.btfcompany1.workers.dev/addbatch",
    fallbackSlideImg: "https://i.ibb.co/svXfcmJr",
    adaptiveMode: true,
    fallbackSecrets: [],
    extraHeaders: {}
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
  const liveId = params.get("liveId") || (params.has("lectureId") ? "" : schId);
  const childId = params.get("lectureId") || schId;
  const tagId = params.get("tagId") || "";
  const titleParam = params.get("title") || "Class";
  const vUrlParam = params.get("vUrl") || "";
  document.title = `${titleParam} | MSM Study`;
  if ($("video-title")) $("video-title").textContent = titleParam;

  /* ---------- ELEMENTS / STATE ---------- */
  const video = $("video");
  const controls = $("controls");
  const topBar = $("top-bar");
  const wrapper = $("video-wrapper");
  const speedIndicator = $("speed-indicator");
  const progressWrapper = $("progress-wrapper");
  const progressFill = $("progress-fill");
  const durationEl = $("duration-time");

  let shakaPlayer = null;
  let hlsPlayer = null;
  let shakaErrorBound = false;
  let hideTimeout = null;
  let liveUiTimer = null;
  let stallWatchdogTimer = null;
  let globalStartTimeUnix = null;
  let liveStartedAtMs = 0;
  let availableQualities = [];
  const store = window.MSMStorage || null;
  const prefs = store ? store.getPrefs() : { skipSeconds: 10, resumeEnabled: true, gesturesEnabled: true, defaultSpeed: 1, playerTheme: "obsidian" };
  let skipSeconds = [5, 10, 15, 30].includes(Number(prefs.skipSeconds)) ? Number(prefs.skipSeconds) : 10;
  let resumeEnabled = prefs.resumeEnabled !== false;
  let gesturesEnabled = prefs.gesturesEnabled !== false;
  let playerTheme = prefs.playerTheme === "oled" ? "oled" : "obsidian";
  let isLocked = false;
  let lockOverlayTimer = null;
  let playlistItems = [];
  let playlistIndex = -1;
  document.documentElement.setAttribute("data-player-theme", playerTheme);

  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  let currentSpeed = speeds.includes(Number(prefs.defaultSpeed)) ? Number(prefs.defaultSpeed) : 1;

  let displayMeta = {};
  try {
    const rawMeta = sessionStorage.getItem("msm_meta_" + childId);
    if (rawMeta) displayMeta = JSON.parse(rawMeta) || {};
  } catch (_) {}

  function showPlayerToast(msg) {
    const t = $("player-toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(showPlayerToast.timer);
    showPlayerToast.timer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  function updateSkipLabels() {
    if ($("skip-back-label")) $("skip-back-label").textContent = String(skipSeconds);
    if ($("skip-fwd-label")) $("skip-fwd-label").textContent = String(skipSeconds);
    if ($("skip-val-display")) $("skip-val-display").textContent = skipSeconds + "s";
  }
  let conversationId = null;
  let lastCommentId = "";
  let liveChatInterval = null;
  let slidesLoaded = false;
  let commentsLoaded = false;
  let notesPdfUrl = null;
  let isDragging = false;
  let mode = "live"; // "live" | "recorded"
  let playerInitPromise = null;
  let lastProgressSaveAt = 0;
  let isStreamFallbackActive = false;

  let liveAwsSignature = "";
  let liveCloudFrontDomain = "";
  let sigRefreshTimer = null;
  let sigRefreshPromise = null;

  let lastTapTime = 0, singleTapTimeout = null, longPressTimeout = null, isLongPressing = false;
  let touchStartX = 0, touchStartY = 0;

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

  async function authHeaders(secret = CFG.secret) {
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = await generateHMAC(ts + secret, secret);
    const extra = (CFG.extraHeaders && typeof CFG.extraHeaders === "object") ? CFG.extraHeaders : {};
    return { ...extra, "x-sp-time": ts, "x-sp-signature": sig };
  }

  /* ---------- ADAPTIVE SMART RESILIENCE ENGINE ---------- */
  // Handles backend schema changes, key rotation, plain JSON, proxy/direct failover,
  // and edge anti-bot/security challenges without breaking playback.
  async function smartDecryptPayload(raw, preferredSecret) {
    if (!raw || typeof raw !== "object") return raw;
    const cipher = raw.encryptedData || raw.encrypted || raw.payload;
    if (typeof cipher !== "string" || !cipher.trim()) return raw;

    // 1. Try plain JSON or Base64-encoded JSON first (if server disabled encryption)
    try { return JSON.parse(cipher); } catch (_) {}
    try {
      const b64Plain = atob(cipher);
      if (b64Plain.trim().startsWith("{")) return JSON.parse(b64Plain);
    } catch (_) {}

    // 2. Try preferred key + cross-key + any configured fallbackSecrets
    const candidateKeys = [
      preferredSecret,
      CFG.videoSecret,
      CFG.secret,
      ...(Array.isArray(CFG.fallbackSecrets) ? CFG.fallbackSecrets : [])
    ].filter((k, idx, arr) => typeof k === "string" && k.length > 0 && arr.indexOf(k) === idx);

    for (const key of candidateKeys) {
      try {
        return await decryptResponse(cipher, key);
      } catch (_) {}
    }
    throw new Error("Could not decrypt API response with any configured key.");
  }

  function extractAnyPlayableUrl(obj, depth = 0) {
    if (!obj || depth > 6) return "";
    if (typeof obj === "string") {
      const s = obj.trim();
      if (/^https?:\/\/.+/i.test(s) && (/\.(mpd|m3u8|mp4)(\?|$)/i.test(s) || /cloudfront\.net|youtube\.com|youtu\.be|stream|manifest|playlist/i.test(s))) {
        return s;
      }
      return "";
    }
    if (Array.isArray(obj)) {
      for (const item of obj) {
        const found = extractAnyPlayableUrl(item, depth + 1);
        if (found) return found;
      }
      return "";
    }
    if (typeof obj === "object") {
      const priorityKeys = ["url", "video_url", "stream_url", "mpd_url", "hls_url", "playbackUrl", "manifestUrl", "signedUrl", "src", "file", "tested_url"];
      for (const k of priorityKeys) {
        if (typeof obj[k] === "string" && /^https?:\/\//i.test(obj[k].trim())) {
          return obj[k].trim();
        }
      }
      for (const k of Object.keys(obj)) {
        const found = extractAnyPlayableUrl(obj[k], depth + 1);
        if (found) return found;
      }
    }
    return "";
  }

  function normalizeAdaptiveBody(body) {
    if (!body || typeof body !== "object") return body;
    const d = body.data && typeof body.data === "object" ? body.data : body;
    if (!d.url && !d.video_url && !body.url && !body.video_url) {
      const discovered = extractAnyPlayableUrl(body);
      if (discovered) {
        if (body.data && typeof body.data === "object") {
          body.data.url = discovered;
          body.data.video_url = discovered;
        } else {
          body.url = discovered;
          body.video_url = discovered;
        }
      }
    }
    return body;
  }

  function looksLikeSecurityChallenge(res, text) {
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if ([401, 403, 429].includes(res.status)) return true;
    if (ct.includes("text/html") && /challenge|verify|turnstile|captcha|cloudflare|just a moment|proof.?of.?work|security/i.test(text)) {
      return true;
    }
    return false;
  }

  function showSecurityChallengeUI(verifyUrl, detail) {
    const errBox = $("error-box");
    const loader = $("loader");
    if (loader) loader.style.display = "none";
    if (!errBox) return;
    const safeUrl = escapeHtml(verifyUrl || CFG.workerOrigin || location.origin);
    errBox.innerHTML = `
      <i class="fas fa-shield-halved" style="font-size:2.3rem;margin-bottom:12px;color:#7c3aed"></i><br>
      <div style="font-size:1.02rem;font-weight:800;margin-bottom:6px;color:#1e1035">Security Verification Required</div>
      <div style="font-size:0.86rem;margin-bottom:18px;color:#4a3768;line-height:1.45">${escapeHtml(detail || "Server security check triggered. Complete quick verification and playback will resume automatically.")}</div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button id="verify-sec-btn" type="button"><i class="fas fa-shield-check"></i> Verify &amp; Resume</button>
        <button id="retry-btn" type="button"><i class="fas fa-redo-alt"></i> Retry Now</button>
      </div>`;
    errBox.style.display = "block";
    const vBtn = $("verify-sec-btn");
    if (vBtn) {
      vBtn.onclick = () => {
        window.open(safeUrl, "_blank", "noopener");
        const onFocus = () => {
          window.removeEventListener("focus", onFocus);
          errBox.style.display = "none";
          initPlayer();
        };
        window.addEventListener("focus", onFocus);
      };
    }
    const rBtn = $("retry-btn");
    if (rBtn) {
      rBtn.onclick = () => {
        errBox.style.display = "none";
        initPlayer();
      };
    }
  }

  async function smartAdaptiveFetch(urls, headersBuilder, { timeoutMs = 13000, maxAttempts = 4, silent = false } = {}) {
    let lastError = null;
    for (let uIdx = 0; uIdx < urls.length; uIdx++) {
      const targetUrl = urls[uIdx];
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const headers = await headersBuilder();
          const res = await fetch(targetUrl, {
            headers: { ...headers, "Accept": "application/json, text/plain, */*" },
            credentials: "same-origin",
            cache: "no-store",
            signal: ctrl.signal
          });
          clearTimeout(timer);

          if (res.status === 202) {
            if (!silent) updateStatus(`Connecting securely... (${attempt}/${maxAttempts})`);
            if (attempt < maxAttempts) await sleep(650 + Math.random() * 250);
            continue;
          }

          if ([408, 425, 429, 500, 502, 503, 504].includes(res.status) && attempt < maxAttempts) {
            if (!silent) updateStatus(`Adapting connection... (${attempt}/${maxAttempts})`);
            await sleep(Math.min(2200, 350 * attempt + Math.random() * 200));
            continue;
          }

          const text = await res.text();
          if (looksLikeSecurityChallenge(res, text)) {
            const challengeErr = new Error("SECURITY_CHALLENGE");
            challengeErr.isSecurityChallenge = true;
            challengeErr.verifyUrl = CFG.workerOrigin || targetUrl;
            challengeErr.httpStatus = res.status;
            lastError = challengeErr;
            // Try next endpoint (e.g. direct worker) before surfacing challenge UI
            break;
          }

          return { res, text, url: targetUrl };
        } catch (err) {
          clearTimeout(timer);
          lastError = err;
          if (attempt < maxAttempts) {
            if (!silent) updateStatus(`Reconnecting... (${attempt}/${maxAttempts})`);
            await sleep(Math.min(1800, 300 * attempt));
          }
        }
      }
    }
    throw lastError || new Error("All adaptive video endpoints failed.");
  }

  /* ---------- STATUS / ERROR UI ---------- */
  function updateStatus(msg, isError = false) {
    const loader = $("loader");
    const errBox = $("error-box");
    const errText = $("error-text");
    let statusText = $("status-text");

    if (!statusText && loader) {
      statusText = document.createElement("div");
      statusText.id = "status-text";
      statusText.style.cssText = "margin-top:15px;font-weight:bold;font-size:14px;color:#e9d5ff;letter-spacing:1px;";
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
          "margin-top:20px;background:linear-gradient(135deg,#a855f7,#7e22ce);color:#fff;border:none;padding:10px 24px;border-radius:25px;font-weight:700;cursor:pointer;box-shadow:0 4px 15px rgba(168,85,247,.45);";
        btn.onclick = () => {
          errBox.style.display = "none";
          if (loader) { loader.style.background = ""; loader.style.display = "flex"; }
          initPlayer();
        };
        errBox.appendChild(btn);
      }
      if (errBox) errBox.style.display = "block";
    } else {
      if (statusText) { statusText.style.display = "block"; statusText.innerText = msg || "Loading..."; }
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
        This content is not available right now.
      </div>${link}`;
    errBox.style.display = "block";
  }

  /* ---------- PROGRESS BAR EXTRAS ---------- */
  let progressThumb = $("progress-thumb");
  let bufferFill = $("buffer-fill");
  if (progressFill) {
    if (!progressThumb) {
      progressThumb = document.createElement("div");
      progressThumb.id = "progress-thumb";
      progressThumb.style.cssText =
        "width:14px;height:14px;background:#fff;border-radius:50%;position:absolute;right:-7px;top:50%;transform:translateY(-50%);display:none;box-shadow:0 0 5px rgba(0,0,0,.5);pointer-events:none;";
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

  /* ---------- WATCH PROGRESS (recorded videos via IndexedDB + legacy fallback) ---------- */
  async function applySavedProgress() {
    if (!resumeEnabled || mode === "live" || !childId) return;
    try {
      let resumeAt = 0;
      if (store) {
        const rec = await store.getProgress(batchId, childId);
        if (rec && rec.currentTime > 3 && rec.percent < 97) resumeAt = rec.currentTime;
      }
      if (!resumeAt) {
        const all = JSON.parse(localStorage.getItem("pw_video_progress") || "{}");
        if (all[childId] && all[childId].time > 3) resumeAt = Number(all[childId].time);
      }
      if (resumeAt > 3 && (!video.duration || resumeAt < video.duration - 5)) {
        video.currentTime = resumeAt;
        showPlayerToast("Resumed from " + formatTimeNum(resumeAt));
      }
    } catch (_) {}
  }

  function saveProgress(id, time, percent, force = false) {
    if (mode === "live" || !id || !isFinite(time)) return;
    if (!force && time < 4) return;
    const dur = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (store) {
      store.saveWatchProgress({
        videoId: id,
        lectureId: childId || id,
        batchId,
        batchName: displayMeta.batchName || "",
        subjectId,
        subjectName: displayMeta.subjectName || "",
        tagId,
        topicName: displayMeta.topicName || "",
        title: titleParam,
        thumbnail: displayMeta.thumbnail || "",
        currentTime: time,
        duration: dur,
        percent: Number(percent) || 0,
        isLive: false,
        forceSave: force
      }).catch(() => {});
      return;
    }
    try {
      if (percent > 98) time = 0;
      let all = JSON.parse(localStorage.getItem("pw_video_progress") || "{}");
      all[id] = { time, percent: Number(percent).toFixed(2), updated: Date.now() };
      localStorage.setItem("pw_video_progress", JSON.stringify(all));
    } catch (_) {}
  }

  function flushCurrentProgress() {
    if (mode === "live" || !video || !childId) return;
    const t = video.currentTime || 0;
    const d = video.duration || 0;
    if (d > 0 && t >= 4) {
      saveProgress(childId, t, (t / d) * 100, true);
    }
  }

  /* ---------- CLOUDFRONT SIGNATURE HELPERS (live mode) ---------- */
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
    } catch (_) {}
    return "";
  }
  function extractCleanLiveSignature(url, signedUrl) {
    let q = (signedUrl || "").trim();
    if (!q && url && url.includes("?")) q = url.substring(url.indexOf("?") + 1);
    return q.replace(/^[?&]+/, "").split("&").filter((p) => p && !/^start=/i.test(p)).join("&");
  }
  function replaceCloudFrontSignature(url, sig) {
    if (!sig) return url;
    try {
      let clean = String(sig).trim().replace(/^[?&]+/, "");
      if (/^https?:\/\//i.test(clean)) clean = new URL(clean).search.slice(1);
      const target = new URL(url, location.href);
      const auth = new URLSearchParams(clean);
      for (const [key, value] of auth.entries()) target.searchParams.set(key, value);
      return target.href;
    } catch (_) {
      return url;
    }
  }

  function hasCloudFrontSignature(url) {
    try {
      const query = new URL(url, location.href).searchParams;
      return query.has("Key-Pair-Id") &&
        query.has("Signature") &&
        (query.has("Policy") || query.has("Expires"));
    } catch (_) {
      return false;
    }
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
      refreshLiveSignature(liveAwsSignature).catch(() => {});
    }, delay);
  }

  /* ---------- API: LIVE ---------- */
  async function fetchLiveApiData(timeoutMs = 12000, isRefresh = false) {
    let attempt = 0;
    const maxAttempts = 5;

    while (attempt < maxAttempts) {
      attempt++;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res, raw;

      try {
        const headers = await authHeaders();
        const url =
          `${CFG.apiBase}/api/live?videoId=${encodeURIComponent(schId)}` +
          `&batchId=${encodeURIComponent(batchId)}&subjectId=${encodeURIComponent(subjectId)}` +
          `&liveId=${encodeURIComponent(liveId || schId)}` +
          (tagId ? `&tagId=${encodeURIComponent(tagId)}` : "") +
          (isRefresh ? `&_t=${Date.now()}` : "");

        res = await fetch(url, { headers, signal: ctrl.signal });
      } catch (fetchErr) {
        clearTimeout(timer);
        throw new Error(
          fetchErr.name === "AbortError"
            ? "Request timed out (network/CORS issue or server not responding)"
            : "Network error: " + fetchErr.message
        );
      }
      clearTimeout(timer);

      if (res.status === 202) {
        if (!isRefresh) updateStatus(`Connecting securely... (${attempt}/${maxAttempts})`);
        if (attempt < maxAttempts) await sleep(700);
        continue;
      }

      if ([408, 429, 500, 502, 503, 504].includes(res.status) && attempt < maxAttempts) {
        if (!isRefresh) updateStatus(`Reconnecting... (${attempt}/${maxAttempts})`);
        await sleep(Math.min(1600, 350 * attempt));
        continue;
      }

      try {
        raw = await res.json();
      } catch (_) {
        throw new Error(`Live API returned non-JSON response (HTTP ${res.status})`);
      }

      let body = await smartDecryptPayload(raw, CFG.secret);
      body = normalizeAdaptiveBody(body);

      const notLive =
        res.status === 404 || res.status === 410 ||
        /not live|ended|unavailable|VIDEO_NOT_AVAILABLE|Video source failed/i.test(body.error || raw.error || "");
      if (notLive) {
        const e = new Error("LIVE_NOT_AVAILABLE");
        e.liveEnded = true;
        throw e;
      }

      const dataUrl = body?.data?.url;
      const videoUrl = body?.video_url || body?.data?.video_url || body?.url;
      if (body.error || (!body.success && body.status !== 200 && !dataUrl && !videoUrl)) {
        throw new Error(body.error || JSON.stringify(body));
      }
      if (!dataUrl && !videoUrl) throw new Error("Invalid live API response");
      return body;
    }

    throw new Error("Live API kept returning HTTP 202; retry limit reached.");
  }

  async function refreshLiveSignature(oldSig = liveAwsSignature, attempts = 3) {
    if (sigRefreshPromise) return sigRefreshPromise;
    sigRefreshPromise = (async () => {
      try {
        for (let i = 1; i <= attempts; i++) {
          try {
            const body = await fetchLiveApiData(15000, true);
            const d = body.data || body;
            const url = (d.video_url || d.url || body.video_url || body.url || "").trim();
            const signed = (d.signedUrl || body.signedUrl || "").trim();
            const sig = extractCleanLiveSignature(url, signed);
            if (sig && (sig !== oldSig || !isSignatureExpired(sig))) {
              liveAwsSignature = sig;
              const dom = extractPolicyDomain(sig);
              if (dom) liveCloudFrontDomain = dom;
              scheduleSignatureRefresh(d, sig);
              return liveAwsSignature;
            }
          } catch (_) {}
          if (i < attempts) await sleep(1200 * i);
        }
        return liveAwsSignature;
      } finally {
        sigRefreshPromise = null;
      }
    })();
    return sigRefreshPromise;
  }

  /* ---------- API: RECORDED VIDEO (ADAPTIVE SMART) ---------- */
  async function fetchVideoApiData() {
    if (!CFG.videoSecret) throw new Error("Recorded API signing key is not configured.");
    const qs =
      `?batchId=${encodeURIComponent(batchId)}` +
      `&contentId=${encodeURIComponent(childId)}&subjectId=${encodeURIComponent(subjectId)}` +
      `&videoId=${encodeURIComponent(childId)}&video_id=${encodeURIComponent(childId)}&subject_id=${encodeURIComponent(subjectId)}` +
      `&batch_id=${encodeURIComponent(batchId)}`;

    const endpoints = [`${CFG.apiBase}/api/video/${qs}`];
    if (CFG.adaptiveMode && CFG.workerOrigin && !CFG.apiBase) {
      endpoints.push(`${CFG.workerOrigin.replace(/\/$/, "")}/api/video/${qs}`);
    }

    const { res, text: responseText } = await smartAdaptiveFetch(
      endpoints,
      () => authHeaders(CFG.videoSecret),
      { timeoutMs: 14000, maxAttempts: 4 }
    );

    let raw;
    try {
      raw = JSON.parse(responseText);
    } catch (_) {
      // If server returned a direct stream URL as plain text, adapt automatically!
      const plainUrl = extractAnyPlayableUrl(responseText);
      if (plainUrl) {
        return { success: true, data: { url: plainUrl, video_url: plainUrl }, _recoveredFromPlainText: true };
      }
      const contentType = res.headers.get("content-type") || "unknown content type";
      throw new Error(`Recorded video API returned ${contentType} instead of JSON (HTTP ${res.status}).`);
    }

    if (raw.api === 0 && raw.debug_errors) {
      const testedUrl = raw.debug_errors?.api2?.tested_url || extractAnyPlayableUrl(raw.debug_errors);
      if (testedUrl) {
        let tested;
        try { tested = new URL(testedUrl); } catch (_) {}
        const isCloudFrontDash = tested &&
          (tested.hostname === "cloudfront.net" || tested.hostname.endsWith(".cloudfront.net")) &&
          tested.pathname.toLowerCase().endsWith(".mpd");
        if (isCloudFrontDash && hasCloudFrontSignature(tested.href)) {
          const expiry = getSignatureExpiryMs(tested.search.slice(1));
          if (!expiry || Date.now() < expiry) {
            return {
              success: true,
              data: { url: tested.href, video_url: tested.href, urlType: "DASH", videoContainer: "DASH", cdnType: "Cloudfront" },
              _recoveredFromVerifier: true
            };
          }
          throw new Error("The API returned an expired CloudFront MPD signature. Fetch a fresh stream URL and retry.");
        }
      }
      const api1 = raw.debug_errors?.api1?.reason || (raw.debug_errors?.api1?.status ? "HTTP " + raw.debug_errors.api1.status : "unavailable");
      const api2 = raw.debug_errors?.api2?.reason || (raw.debug_errors?.api2?.status ? "HTTP " + raw.debug_errors.api2.status : "unavailable");
      throw new Error("Recorded API failed. API1: " + api1 + ". API2: " + api2 + ".");
    }

    let body = await smartDecryptPayload(raw, CFG.videoSecret);
    body = normalizeAdaptiveBody(body);

    const notFound = res.status === 404 || body.message === "Video source failed" || raw.error === "VIDEO_NOT_AVAILABLE";
    if (notFound) throw new Error("VIDEO_NOT_AVAILABLE");

    const d = body.data || body;
    const dataUrl = d?.url;
    const videoUrl = d?.video_url || body?.video_url || body?.url;
    if (body.error && !dataUrl && !videoUrl) {
      throw new Error(body.error || JSON.stringify(body));
    }
    if (!dataUrl && !videoUrl) throw new Error("Invalid video API response");
    return body;
  }

  function proxify(u) {
    return `${CFG.proxyBase}${u.replace(/^https?:\/\//, "")}`;
  }

  /* ---------- YOUTUBE FALLBACK ---------- */
  function loadYouTubeIframe(rawUrl) {
    let u = rawUrl;
    if (u.includes("watch?v=")) u = u.replace("watch?v=", "embed/");
    u += u.includes("?") ? "&autoplay=1&rel=0" : "?autoplay=1&rel=0";
    const wrap = $("video-wrapper");
    wrap.innerHTML = `
      <div style="position:absolute;top:15px;left:15px;z-index:100">
        <button onclick="window.close()" style="background:rgba(0,0,0,.7);color:#fff;border:1px solid rgba(255,255,255,.2);padding:10px 18px;border-radius:8px;font-weight:bold;cursor:pointer">
          <i class="fas fa-arrow-left me-2"></i> Back
        </button>
      </div>
      <iframe src="${escapeHtml(u)}" style="width:100%;height:100%;border:none;position:absolute;inset:0" allow="autoplay;fullscreen;encrypted-media" allowfullscreen></iframe>`;
    if ($("loader")) $("loader").style.display = "none";
  }

  /* ---------- DIRECT SOURCE (vUrl) PLAYBACK ---------- */
  async function playProvidedStream(rawUrl) {
    let source;
    try {
      source = new URL(rawUrl, location.href);
    } catch (_) {
      throw new Error("The supplied video URL is invalid.");
    }
    if (source.protocol !== "https:" && source.origin !== location.origin) {
      throw new Error("The supplied video URL must use HTTPS.");
    }
    const sourceUrl = source.href;
    const path = source.pathname.toLowerCase();
    mode = "recorded";

    if (path.endsWith(".mpd")) {
      if (!window.shaka || !shaka.Player.isBrowserSupported()) {
        throw new Error("DASH playback is not supported in this browser.");
      }
      if (!shakaPlayer) {
        shaka.polyfill.installAll();
        shakaPlayer = new shaka.Player(video);
      }
      const net = shakaPlayer.getNetworkingEngine();
      net.clearAllRequestFilters();
      net.clearAllResponseFilters();
      const directQuery = source.search.slice(1);
      liveAwsSignature = directQuery;
      const isCloudFront = source.hostname === "cloudfront.net" || source.hostname.endsWith(".cloudfront.net");
      const proxyHost = new URL(CFG.proxyBase).hostname.toLowerCase();
      let proxyManifestUrl = sourceUrl;
      if (isCloudFront && path.endsWith(".mpd")) {
        const mappedManifest = new URL(sourceUrl);
        mappedManifest.pathname = mappedManifest.pathname.replace(/\.mpd$/i, ".m3u8");
        proxyManifestUrl = mappedManifest.href;
      }
      const playbackUrl = isCloudFront ? proxify(proxyManifestUrl) : sourceUrl;

      if (isCloudFront) {
        if (!hasCloudFrontSignature(sourceUrl)) {
          throw new Error("CloudFront DASH URL is missing Key-Pair-Id/Signature/Policy.");
        }
        if (isSignatureExpired(directQuery)) {
          throw new Error("CloudFront DASH signature has expired. Fetch a fresh stream URL.");
        }
      }

      // Shaka parses DASH. Route the MPD and its CloudFront segment requests
      // through proxy.studyparcham.in, preserving the full signed query on
      // every request (including relative segment URLs).
      net.registerRequestFilter((_type, request) => {
        let requested;
        try { requested = new URL(request.uris[0], playbackUrl); } catch (_) { return; }
        const host = requested.hostname.toLowerCase();
        const isProxyRequest = host === proxyHost;
        const isCloudFrontRequest = host === "cloudfront.net" || host.endsWith(".cloudfront.net");
        if (!isProxyRequest && !isCloudFrontRequest) return;
        if (isCloudFrontRequest) {
          try { requested = new URL(proxify(requested.href)); } catch (_) { return; }
        }
        if (directQuery) {
          const auth = new URLSearchParams(directQuery);
          for (const [key, value] of auth.entries()) requested.searchParams.set(key, value);
        }
        request.uris[0] = requested.href;
      });

      const retry = { maxAttempts: 5, baseDelay: 500, backoffFactor: 1.5, fuzzFactor: 0.2, timeout: 20000 };
      shakaPlayer.configure({
        manifest: { retryParameters: retry },
        streaming: { bufferingGoal: 25, rebufferingGoal: 1.5, bufferBehind: 45, retryParameters: retry },
        abr: { defaultBandwidthEstimate: 2500000 }
      });
      updateStatus("Loading DASH through media proxy...");
      await shakaPlayer.load(playbackUrl);
      if ($("loader")) $("loader").style.display = "none";
      const tracks = shakaPlayer.getVariantTracks();
      availableQualities = [...new Set(tracks.map((t) => t.height))].filter(Boolean).sort((a, b) => b - a);
      availableQualities.unshift(0);
      buildQualityMenu();
      applySavedProgress();
      video.playbackRate = currentSpeed;
      video.play().catch(() => {
        togglePlayUI(false);
        controls.classList.remove("hidden");
      });
      return;
    }

    if (path.endsWith(".m3u8")) {
      await loadHlsScriptOnDemand();
      if (window.Hls && Hls.isSupported()) {
        hlsPlayer = new Hls({
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          backBufferLength: 20,
          enableWorker: true,
          manifestLoadingMaxRetry: 5,
          fragLoadingMaxRetry: 5
        });
        hlsPlayer.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          if ($("loader")) $("loader").style.display = "none";
          const levels = (data?.levels || hlsPlayer.levels || []).map((level, index) => ({
            index,
            height: level.height || 0,
            bitrate: level.bitrate || 0,
            label: level.height ? level.height + "p" : (level.name || "Q" + (index + 1))
          }));
          availableQualities = [{ index: -1, label: "Auto" }, ...levels];
          buildQualityMenu();
          applySavedProgress();
          video.playbackRate = currentSpeed;
          video.play().catch(() => togglePlayUI(false));
        });
        hlsPlayer.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          const status = data.response?.code || data.networkDetails?.status || "";
          updateStatus("HLS stream failed" + (status ? " (HTTP " + status + ")" : "") + ": " + (data.details || data.type || "Unknown error"), true);
          try { hlsPlayer.destroy(); } catch (_) {}
          hlsPlayer = null;
        });
        hlsPlayer.loadSource(sourceUrl);
        hlsPlayer.attachMedia(video);
        updateStatus("Loading HLS video...");
        return;
      }
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = sourceUrl;
        video.addEventListener("loadedmetadata", () => {
          if ($("loader")) $("loader").style.display = "none";
          applySavedProgress();
          video.playbackRate = currentSpeed;
        }, { once: true });
        await video.play().catch(() => {});
        return;
      }
      throw new Error("HLS playback is not supported in this browser.");
    }

    video.src = sourceUrl;
    video.addEventListener("loadedmetadata", () => {
      if ($("loader")) $("loader").style.display = "none";
      applySavedProgress();
      video.playbackRate = currentSpeed;
    }, { once: true });
    video.addEventListener("error", () => {
      updateStatus("The direct video file could not be loaded.", true);
    }, { once: true });
    await video.play().catch(() => {});
  }

  /* ---------- MAIN INIT ---------- */
  async function initPlayerInternal() {
    isStreamFallbackActive = false;
    if (sigRefreshTimer) { clearTimeout(sigRefreshTimer); sigRefreshTimer = null; }
    if (liveUiTimer) { clearInterval(liveUiTimer); liveUiTimer = null; }
    if (stallWatchdogTimer) { clearInterval(stallWatchdogTimer); stallWatchdogTimer = null; }

    if (shakaPlayer) {
      try { await shakaPlayer.unload(); } catch (_) {}
    }
    if (hlsPlayer) { try { hlsPlayer.destroy(); } catch (_) {} hlsPlayer = null; }
    if (video) {
      try { video.pause(); video.removeAttribute("src"); video.load(); } catch (_) {}
    }

    const loader = $("loader");
    if (loader) loader.style.background = "";

    if (vUrlParam && (vUrlParam.includes("youtube.com") || vUrlParam.includes("youtu.be"))) {
      loadYouTubeIframe(vUrlParam);
      return;
    }

    // Use a supplied URL first. If a CloudFront MPD is unsigned, expired,
    // or rejected by the media proxy, fall through to the Recorded API so
    // it can provide a fresh signed URL.
    if (vUrlParam) {
      let suppliedCloudFrontDash = false;
      let suppliedNeedsRefresh = false;
      try {
        const supplied = new URL(vUrlParam, location.href);
        suppliedCloudFrontDash =
          (supplied.hostname === "cloudfront.net" || supplied.hostname.endsWith(".cloudfront.net")) &&
          supplied.pathname.toLowerCase().endsWith(".mpd");
        suppliedNeedsRefresh = suppliedCloudFrontDash &&
          (!hasCloudFrontSignature(supplied.href) || isSignatureExpired(supplied.search.slice(1)));
      } catch (_) {}

      if (!suppliedNeedsRefresh) {
        try {
          await playProvidedStream(vUrlParam);
          return;
        } catch (error) {
          console.error("[MSM Study Player] Supplied stream failed:", error);
          if (!suppliedCloudFrontDash) {
            updateStatus("Direct stream error: " + (error?.message || "Unknown error"), true);
            return;
          }
        }
      } else {
        console.warn("[MSM Study Player] Supplied CloudFront MPD is unsigned/expired; requesting a fresh Recorded API URL.");
      }
    }

    if (!batchId || !(schId || childId)) {
      updateStatus("Missing batchId or videoId in URL.", true);
      return;
    }

    updateStatus("Authenticating...");

    // Live and recorded lessons carry different IDs in the dashboard.
    // Only call the live endpoint when the URL explicitly contains liveId
    // (or the legacy schId parameter). Recorded lessons go straight to /api/video,
    // matching the supplied working player instead of probing /api/live first.
    if (liveId) {
      try {
        const body = await fetchLiveApiData();
        mode = "live";
        await playLive(body);
        return;
      } catch (err) {
        if (!err.liveEnded && err.message !== "LIVE_NOT_AVAILABLE") {
          console.error("Live API failed; not switching APIs after an auth/network error:", err);
          updateStatus("Live connection failed: " + err.message, true);
          return;
        }
      }
    }

    // No liveId, or the live endpoint confirms the stream is unavailable:
    // resolve the recording with the recorded-video API.
    updateStatus("Loading recording...");
    try {
      const body = await fetchVideoApiData();
      mode = "recorded";
      await playRecorded(body);
    } catch (err) {
      if (err && err.isSecurityChallenge) {
        showSecurityChallengeUI(err.verifyUrl, "Your server security shield requested a quick verification (HTTP " + (err.httpStatus || "403") + ").");
      } else if (err.message === "VIDEO_NOT_AVAILABLE") {
        showAddBatchPopup();
      } else if (/Video source failed|CloudFront.*verification failed/i.test(err.message)) {
        await loadStreamFallback(err.message);
      } else {
        updateStatus("Error: " + err.message, true);
      }
    }
  }

  function initPlayer() {
    if (playerInitPromise) return playerInitPromise;
    playerInitPromise = initPlayerInternal().finally(() => {
      playerInitPromise = null;
    });
    return playerInitPromise;
  }

  /* ---------- PLAY: LIVE MODE ---------- */
  async function playLive(body) {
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
    let domain = hostMatch ? hostMatch[1] : "";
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
    liveStartedAtMs = globalStartTimeUnix ? globalStartTimeUnix * 1000 : Date.now();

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
      startLiveTimersAndWatchdog();
      return;
    }

    if (!shakaPlayer) { shaka.polyfill.installAll(); shakaPlayer = new shaka.Player(video); }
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
      const qParts = oldQuery.split("&").filter(Boolean)
        .filter((p) => !/^(Signature|Key-Pair-Id|Policy|Expires|start)=/i.test(p));
      if (isManifest && startParam) qParts.push(`start=${startParam}`);
      const sig = (liveAwsSignature || cleanSig).replace(/^[?&]+/, "");
      if (sig) qParts.push(sig);
      request.uris[0] = qParts.length ? `${basePath}?${qParts.join("&")}` : basePath;
    });

    net.registerResponseFilter((type, response) => {
      if (response.status === 403 || response.status === 401) refreshLiveSignature(liveAwsSignature).catch(() => {});
    });

    if (!shakaErrorBound) {
      shakaErrorBound = true;
      shakaPlayer.addEventListener("error", (ev) => {
        const detail = ev.detail;
        const code = detail ? detail.code : 0;
        if (code === 1001 && (detail.data?.[1] === 403 || detail.data?.[1] === 401)) {
          refreshLiveSignature(liveAwsSignature)
            .then(() => shakaPlayer && shakaPlayer.retryStreaming(1))
            .catch(() => shakaPlayer && shakaPlayer.retryStreaming(1));
          return;
        }
        const recoverable = [1002, 1003, 1004, 1006, 1007, 3016, 4000];
        if (recoverable.includes(code)) { if (shakaPlayer) shakaPlayer.retryStreaming(1); return; }
        console.error("Shaka Error:", detail);
        updateStatus("Live Stream Error: " + (detail?.message || code), true);
      });
    }

    const retry = { maxAttempts: 6, baseDelay: 600, backoffFactor: 1.5, fuzzFactor: 0.3, timeout: 15000 };
    shakaPlayer.configure({
      drm: { clearKeys: {} },
      manifest: { disableVideo: false, defaultPresentationDelay: 6, retryParameters: retry, hls: { ignoreTextStreamFailures: true } },
      streaming: {
        bufferingGoal: 30, rebufferingGoal: 2, bufferBehind: 60, jumpLargeGaps: true, safeSeekOffset: 5,
        stallEnabled: true, stallThreshold: 1.5, stallSkip: 0.5, retryParameters: retry,
        failureCallback: () => { if (shakaPlayer) shakaPlayer.retryStreaming(5); }
      },
      abr: { defaultBandwidthEstimate: 2500000 }
    });

    video.addEventListener("loadedmetadata", () => updateLiveProgressUI(), { once: true });
    video.addEventListener("durationchange", updateLiveProgressUI);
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
  }

  function loadHlsScriptOnDemand() {
    return new Promise((resolve, reject) => {
      if (window.Hls) return resolve();
      const src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.15/dist/hls.min.js";
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("HLS.js failed to load.")), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("HLS.js failed to load."));
      document.head.appendChild(script);
    });
  }

  async function loadStreamFallback(reason = "") {
    if (isStreamFallbackActive) return;
    isStreamFallbackActive = true;
    console.warn("[MSM Study Player] Using HLS fallback:", reason);
    updateStatus("Preparing video stream...");

    if (sigRefreshTimer) {
      clearTimeout(sigRefreshTimer);
      sigRefreshTimer = null;
    }
    if (shakaPlayer) {
      try { await shakaPlayer.unload(); } catch (_) {}
    }
    if (hlsPlayer) {
      try { hlsPlayer.destroy(); } catch (_) {}
      hlsPlayer = null;
    }

    const topicId = params.get("topicId") || params.get("tagId") || "";
    const fallbackUrl =
      "/api/fetch?batchId=" + encodeURIComponent(batchId) +
      "&contentId=" + encodeURIComponent(childId) +
      "&subjectId=" + encodeURIComponent(subjectId) +
      "&videoId=" + encodeURIComponent(childId) +
      "&topicId=" + encodeURIComponent(topicId);

    try {
      await loadHlsScriptOnDemand();

      if (window.Hls && Hls.isSupported()) {
        hlsPlayer = new Hls({
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          backBufferLength: 20,
          enableWorker: true,
          manifestLoadingTimeOut: 120000,
          levelLoadingTimeOut: 120000,
          fragLoadingTimeOut: 120000,
          manifestLoadingMaxRetry: 6,
          fragLoadingMaxRetry: 6
        });

        hlsPlayer.loadSource(fallbackUrl);
        hlsPlayer.attachMedia(video);

        let manifestParsed = false;
        hlsPlayer.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          manifestParsed = true;
          if ($("loader")) $("loader").style.display = "none";

          const levels = (data?.levels || hlsPlayer.levels || [])
            .map((level, index) => ({
              index,
              height: level.height || 0,
              bitrate: level.bitrate || 0,
              label: level.height ? level.height + "p" :
                (level.name || (level.bitrate ? Math.round(level.bitrate / 1000) + "k" : "Q" + (index + 1)))
            }))
            .sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);

          availableQualities = [{ index: -1, label: "Auto" }];
          const seen = new Set();
          levels.forEach((level) => {
            if (!seen.has(level.label)) {
              seen.add(level.label);
              availableQualities.push(level);
            }
          });
          buildQualityMenu();
          applySavedProgress();
          video.playbackRate = currentSpeed;
          video.play().catch(() => {
            togglePlayUI(false);
            controls.classList.remove("hidden");
          });
        });

        hlsPlayer.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hlsPlayer.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && manifestParsed) {
            hlsPlayer.recoverMediaError();
          } else {
            const status = data.response?.code || data.networkDetails?.status || "";
            const detail = data.details || data.type || "Unknown HLS error";
            updateStatus("Backup stream error" + (status ? " (HTTP " + status + ")" : "") + ": " + detail, true);
            try { hlsPlayer.destroy(); } catch (_) {}
            hlsPlayer = null;
          }
        });
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = fallbackUrl;
        video.addEventListener("loadedmetadata", () => {
          if ($("loader")) $("loader").style.display = "none";
          applySavedProgress();
          video.playbackRate = currentSpeed;
        }, { once: true });
        video.play().catch(() => togglePlayUI(false));
      } else {
        throw new Error("This browser does not support HLS playback.");
      }
    } catch (error) {
      updateStatus("Could not start backup stream: " + error.message, true);
    }
  }

  /* ---------- PLAY: RECORDED MODE ---------- */
  async function playRecorded(body) {
    const d = body.data || body;
    let videoUrl = d.video_url || d.url || body.video_url || body.url || "";
    let signedUrl = d.signedUrl || body.signedUrl || "";

    const isCloudFront = /cloudfront\.net/i.test(videoUrl);
    const isDashManifest = String(videoUrl).split("?")[0].toLowerCase().endsWith(".mpd");
    const isDrm = Boolean(d.drm || body.drm || videoUrl.includes("/drm/"));

    // CloudFront DASH is not HLS: keep .mpd on Shaka via the media proxy.
    // If the API returns its signature separately, merge it into the URL.
    if (isCloudFront && isDashManifest && !isDrm) {
      const dashUrl = signedUrl ? replaceCloudFrontSignature(videoUrl, signedUrl) : videoUrl;
      await playProvidedStream(dashUrl);
      return;
    }

    const requiresBackup = isCloudFront || isDrm;
    if (requiresBackup) {
      await loadStreamFallback("CloudFront HLS / DRM source");
      return;
    }

    if (videoUrl.includes("youtube.com") || videoUrl.includes("youtu.be")) {
      loadYouTubeIframe(videoUrl);
      return;
    }

    let basePath = videoUrl;
    if (videoUrl.includes("?")) {
      const qi = videoUrl.indexOf("?");
      basePath = videoUrl.substring(0, qi);
      if (!signedUrl) signedUrl = videoUrl.substring(qi);
    }
    if (signedUrl && !signedUrl.startsWith("?")) signedUrl = "?" + signedUrl;
    liveAwsSignature = signedUrl;

    const manifestUrl = basePath + liveAwsSignature;
    const finalUrl = proxify(manifestUrl);

    if (window.shaka && shaka.Player.isBrowserSupported()) {
      if (!shakaPlayer) { shaka.polyfill.installAll(); shakaPlayer = new shaka.Player(video); }
      shakaPlayer.getNetworkingEngine().clearAllRequestFilters();
      shakaPlayer.getNetworkingEngine().clearAllResponseFilters();
      shakaPlayer.getNetworkingEngine().registerRequestFilter((type, request) => {
        const uri = request.uris[0];
        const sig = liveAwsSignature;
        if (sig && (uri.includes("Expires=") || uri.includes("Signature=") || uri.includes("Policy="))) {
          request.uris[0] = replaceCloudFrontSignature(uri, sig);
        }
        if (!request.uris[0].includes("proxy.studyparcham.in")) {
          request.uris[0] = proxify(request.uris[0]);
        }
      });

      const recordedRetry = {
        maxAttempts: 6,
        baseDelay: 500,
        backoffFactor: 1.5,
        fuzzFactor: 0.2,
        timeout: 15000
      };
      shakaPlayer.configure({
        drm: { clearKeys: {} },
        manifest: { disableVideo: false, retryParameters: recordedRetry },
        streaming: {
          bufferingGoal: 25,
          rebufferingGoal: 1.5,
          bufferBehind: 45,
          jumpLargeGaps: true,
          stallEnabled: true,
          stallThreshold: 2,
          stallSkip: 0.5,
          retryParameters: recordedRetry
        },
        abr: {
          // A smarter cold-start bandwidth guess (2.5mbps instead of Shaka's
          // conservative default) so ABR begins closer to the right rendition
          // instead of starting low and stepping up; real measured bandwidth
          // still overrides this within a second or two either way.
          defaultBandwidthEstimate: 2500000
        }
      });

      updateStatus("Buffering...");
      await shakaPlayer.load(finalUrl);
      if ($("loader")) $("loader").style.display = "none";

      const tracks = shakaPlayer.getVariantTracks();
      availableQualities = [...new Set(tracks.map((t) => t.height))].filter(Boolean).sort((a, b) => b - a);
      availableQualities.unshift(0);
      buildQualityMenu();
      applySavedProgress();
      video.playbackRate = currentSpeed;
      video.play().catch(() => {});
    } else {
      video.src = finalUrl;
      if ($("loader")) $("loader").style.display = "none";
      video.addEventListener("loadedmetadata", () => { applySavedProgress(); video.playbackRate = currentSpeed; }, { once: true });
      video.play().catch(() => {});
    }
  }

  /* ---------- LIVE PROGRESS UI ---------- */
  function updateLiveProgressUI() {
    if (isDragging || mode !== "live") return;
    const elapsedEl = $("duration-time");
    if (elapsedEl) {
      const startMs = Number(globalStartTimeUnix) > 0 ? Number(globalStartTimeUnix) * 1000 : liveStartedAtMs;
      const elapsed = startMs ? Math.max(0, Math.floor((Date.now() - startMs) / 1000)) : 0;
      elapsedEl.textContent = formatTimeNum(elapsed);
      elapsedEl.setAttribute("aria-label", "Live class elapsed time " + formatTimeNum(elapsed));
    }
    if (!shakaPlayer || !shakaPlayer.isLive) return;
    try {
      if (!shakaPlayer.isLive()) return;
      const r = shakaPlayer.seekRange();
      const total = Math.max(0, r.end - r.start);
      const pos = Math.max(0, video.currentTime - r.start);
      const behind = Math.max(0, r.end - video.currentTime);
      const cur = $("current-time");
      if (cur) cur.innerText = behind < 8 ? "LIVE" : "-" + formatTimeNum(behind);
      const liveBtn = $("btn-live-edge");
      if (liveBtn) {
        liveBtn.classList.add("show");
        liveBtn.classList.toggle("at-live", behind < 8);
      }
      if (total > 0 && progressFill) progressFill.style.width = Math.min(100, (pos / total) * 100) + "%";
    } catch (_) {}
  }

  function startLiveTimersAndWatchdog() {
    clearInterval(liveUiTimer);
    clearInterval(stallWatchdogTimer);
    liveUiTimer = setInterval(updateLiveProgressUI, 1000);

    let lastTime = -1, stuckCount = 0;
    stallWatchdogTimer = setInterval(() => {
      if (!video || video.paused || isDragging) { stuckCount = 0; return; }
      if (Math.abs(video.currentTime - lastTime) < 0.05) {
        stuckCount++;
        if (stuckCount >= 3) {
          if (video.buffered && video.buffered.length > 0) {
            const bEnd = video.buffered.end(video.buffered.length - 1);
            if (bEnd > video.currentTime + 0.6) { video.currentTime += 0.4; video.play().catch(() => {}); }
            else if (shakaPlayer && shakaPlayer.isLive && shakaPlayer.isLive()) shakaPlayer.retryStreaming(0.5);
          }
          stuckCount = 0;
        }
      } else stuckCount = 0;
      lastTime = video.currentTime;
    }, 2000);
  }

  /* ---------- NORMAL (recorded/VOD) time UI ---------- */
  video.addEventListener("timeupdate", () => {
    if (isDragging || mode === "live") return;
    const t = video.currentTime, d = video.duration;
    if ($("current-time")) $("current-time").innerText = formatTimeNum(t);
    if (durationEl) durationEl.innerText = formatTimeNum(d);
    if (d > 0) {
      const pct = (t / d) * 100;
      if (progressFill) progressFill.style.width = pct + "%";
      const now = Date.now();
      if (now - lastProgressSaveAt >= 12000) {
        lastProgressSaveAt = now;
        saveProgress(childId, t, pct);
      }
    }
    if (video.buffered && video.buffered.length > 0 && bufferFill && d > 0) {
      const bEnd = video.buffered.end(video.buffered.length - 1);
      bufferFill.style.width = (bEnd / d) * 100 + "%";
    }
  });

  /* ---------- PROGRESS DRAG (works for both modes) ---------- */
  function ratioFromX(clientX) {
    const rect = progressWrapper.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }
  function updateProgressDrag(clientX) {
    const ratio = ratioFromX(clientX);
    if (progressFill) progressFill.style.width = ratio * 100 + "%";
    if (mode === "live" && shakaPlayer && shakaPlayer.isLive && shakaPlayer.isLive()) {
      const r = shakaPlayer.seekRange();
      const behind = r.end - (r.start + ratio * (r.end - r.start));
      if ($("current-time")) $("current-time").innerText = behind < 8 ? "LIVE" : "-" + formatTimeNum(behind);
    } else if (video.duration) {
      if ($("current-time")) $("current-time").innerText = formatTimeNum(ratio * video.duration);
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
    if (mode === "live" && shakaPlayer && shakaPlayer.isLive && shakaPlayer.isLive()) {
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
    if (isLocked) {
      if (!e.target.closest("#lock-unlock-overlay")) {
        const ov = $("lock-unlock-overlay");
        if (ov) {
          ov.classList.add("show");
          clearTimeout(lockOverlayTimer);
          lockOverlayTimer = setTimeout(() => ov.classList.remove("show"), 2600);
        }
      }
      return;
    }
    if (isClickOnControls(e) || isDragging) return;
    touchStartX = e.clientX; touchStartY = e.clientY;
    if (gesturesEnabled) {
      longPressTimeout = setTimeout(() => {
        isLongPressing = true;
        video.playbackRate = 2;
        if (speedIndicator) speedIndicator.classList.add("active");
      }, 450);
    }
  });

  wrapper.addEventListener("pointerup", (e) => {
    if (isLocked || isClickOnControls(e) || isDragging) return;
    clearTimeout(longPressTimeout);
    if (isLongPressing) {
      video.playbackRate = currentSpeed;
      if (speedIndicator) speedIndicator.classList.remove("active");
      isLongPressing = false;
      return;
    }
    if (Math.abs(e.clientX - touchStartX) > 15 || Math.abs(e.clientY - touchStartY) > 15) return;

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
      if (!gesturesEnabled) { ripple.remove(); return; }
      if (x < rect.width / 2) { ripple.innerHTML = '<span class="ripple-text"><i class="fas fa-backward"></i> ' + skipSeconds + 's</span>'; seekVideo(-skipSeconds); }
      else { ripple.innerHTML = '<span class="ripple-text">' + skipSeconds + 's <i class="fas fa-forward"></i></span>'; seekVideo(skipSeconds); }
      wrapper.appendChild(ripple);
      setTimeout(() => ripple.remove(), 500);
      showControls();
    } else {
      lastTapTime = now;
      singleTapTimeout = setTimeout(() => {
        const settings = $("settings-float");
        if (settings && settings.classList.contains("active")) { settings.classList.remove("active"); lastTapTime = 0; return; }
        controls.classList.contains("hidden") ? showControls() : hideControls();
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

  /* ---------- KEYBOARD SHORTCUTS ---------- */
  document.addEventListener("keydown", (e) => {
    const tag = e.target.tagName ? e.target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (e.code === "Space" || k === "k") { e.preventDefault(); togglePlay(); showControls(); }
    else if (e.code === "ArrowRight" || k === "l") { e.preventDefault(); seekVideo(skipSeconds); showControls(); }
    else if (e.code === "ArrowLeft" || k === "j") { e.preventDefault(); seekVideo(-skipSeconds); showControls(); }
    else if (k === "m") { video.muted = !video.muted; if ($("vol-icon")) $("vol-icon").className = "fas " + (video.muted ? "fa-volume-mute" : "fa-volume-up"); }
    else if (k === "f") { if ($("fullscreen-btn")) $("fullscreen-btn").click(); }
  });

  /* ---------- PLAY / CONTROLS ---------- */
  function togglePlayUI(playing) {
    const html = playing ? '<i class="fas fa-pause"></i>' : '<i class="fas fa-play" style="margin-left:8px;"></i>';
    if ($("play-btn")) $("play-btn").innerHTML = html;
    if ($("center-play-btn")) $("center-play-btn").innerHTML = html;
  }
  function togglePlay() { if (video.paused) video.play().catch(() => {}); else video.pause(); }
  function showControls() {
    controls.classList.remove("hidden");
    if (topBar) topBar.classList.remove("hidden");
    startHideTimer();
  }
  function hideControls() {
    if ($("sheet-overlay").classList.contains("active") || $("settings-float").classList.contains("active") || video.paused) return;
    controls.classList.add("hidden");
    if (topBar) topBar.classList.add("hidden");
  }
  function startHideTimer() { clearTimeout(hideTimeout); if (!video.paused) hideTimeout = setTimeout(hideControls, 3500); }
  function seekVideo(delta) {
    if (mode === "live" && shakaPlayer && shakaPlayer.isLive && shakaPlayer.isLive()) {
      const r = shakaPlayer.seekRange();
      const start = r.start + 1, end = Math.max(start, r.end - 3);
      video.currentTime = Math.min(end, Math.max(start, video.currentTime + delta));
    } else { video.currentTime += delta; }
  }
  window.seekVideo = seekVideo;

  video.addEventListener("play", () => { startHideTimer(); togglePlayUI(true); });
  video.addEventListener("pause", () => { togglePlayUI(false); showControls(); });
  video.addEventListener("playing", () => {
    if ($("loader")) $("loader").style.display = "none";
    if ($("buffer-spinner")) $("buffer-spinner").classList.remove("show");
    togglePlayUI(true);
  });
  video.addEventListener("canplay", () => {
    if ($("loader")) $("loader").style.display = "none";
    if ($("buffer-spinner")) $("buffer-spinner").classList.remove("show");
  });
  video.addEventListener("waiting", () => {
    // Mid-playback buffering: show a small non-blocking spinner only,
    // never the full loader overlay (it used to sit above the controls
    // and block taps on play/pause/seek while buffering).
    if ($("buffer-spinner")) $("buffer-spinner").classList.add("show");
  });

  if ($("center-play-btn")) $("center-play-btn").addEventListener("click", (e) => { e.stopPropagation(); togglePlay(); showControls(); });
  if ($("play-btn")) $("play-btn").addEventListener("click", togglePlay);
  if ($("btn-skip-back")) $("btn-skip-back").addEventListener("click", () => seekVideo(-skipSeconds));
  if ($("btn-skip-fwd")) $("btn-skip-fwd").addEventListener("click", () => seekVideo(skipSeconds));
  if ($("btn-back")) $("btn-back").addEventListener("click", () => window.close());
  if ($("btn-mute")) $("btn-mute").addEventListener("click", () => {
    video.muted = !video.muted;
    if ($("vol-icon")) $("vol-icon").className = "fas " + (video.muted ? "fa-volume-mute" : "fa-volume-up");
  });
  if ($("fullscreen-btn")) $("fullscreen-btn").addEventListener("click", async () => {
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
    if (el.classList.contains("active")) { el.classList.remove("active"); startHideTimer(); }
    else { el.classList.add("active"); clearTimeout(hideTimeout); showMainMenu(); }
  }
  function showMainMenu() {
    document.querySelectorAll(".settings-menu-panel").forEach((p) => p.classList.remove("active"));
    $("menu-main").classList.add("active");
    if ($("settings-back-btn")) $("settings-back-btn").style.display = "none";
  }
  function openSubMenu(id) {
    document.querySelectorAll(".settings-menu-panel").forEach((p) => p.classList.remove("active"));
    $(id).classList.add("active");
    if ($("settings-back-btn")) $("settings-back-btn").style.display = "flex";
    if (id === "menu-speed") buildSpeedMenu();
  }
  window.openSubMenu = openSubMenu;
  if ($("btn-settings")) $("btn-settings").addEventListener("click", toggleSettings);
  if ($("settings-back-btn")) $("settings-back-btn").addEventListener("click", showMainMenu);

  function buildSpeedMenu() {
    const menu = $("menu-speed");
    if (!menu) return;
    menu.innerHTML = "";
    speeds.forEach((s) => {
      const label = s === 1 ? "Normal" : s + "x";
      const item = document.createElement("div");
      item.className = "float-item " + (s === currentSpeed ? "selected" : "");
      item.innerHTML = `<span>${label}</span> <i class="fas fa-check check-icon"></i>`;
      item.onclick = () => setSpeed(s);
      menu.appendChild(item);
    });
    updateSpeedUI();
  }
  function setSpeed(s) {
    currentSpeed = s;
    video.playbackRate = s;
    buildSpeedMenu();
    setTimeout(toggleSettings, 150);
  }
  function updateSpeedUI() {
    const label = currentSpeed === 1 ? "Normal" : currentSpeed + "x";
    const short = currentSpeed === 1 ? "1x" : currentSpeed + "x";
    if ($("speed-val-menu")) $("speed-val-menu").innerText = label;
    if ($("speed-val-display")) $("speed-val-display").innerText = short;
  }
  window.setSpeed = setSpeed;

  function buildQualityMenu() {
    const menu = $("menu-quality");
    if (!menu) return;
    menu.innerHTML = "";
    const current = $("quality-val-display") ? $("quality-val-display").innerText : "Auto";
    availableQualities.forEach((q) => {
      const isLevel = typeof q === "object" && q !== null;
      const label = isLevel ? q.label : (q === 0 ? "Auto" : q + "p");
      const selected = label === current || (current === "Auto" && (q === 0 || q.index === -1));
      const item = document.createElement("div");
      item.className = "float-item " + (selected ? "selected" : "");
      item.innerHTML = `<span>${label}</span> <i class="fas fa-check check-icon"></i>`;
      item.onclick = () => setQuality(q);
      menu.appendChild(item);
    });
  }
  function setQuality(q) {
    if (hlsPlayer) {
      const isLevel = typeof q === "object" && q !== null;
      const levelIndex = isLevel ? q.index : (q === 0 ? -1 : hlsPlayer.levels.findIndex((level) => level.height === q));
      hlsPlayer.currentLevel = levelIndex;
      if ($("quality-val-display")) $("quality-val-display").innerText = isLevel ? q.label : (q === 0 ? "Auto" : q + "p");
      buildQualityMenu();
      setTimeout(toggleSettings, 150);
      return;
    }
    if (!shakaPlayer) return;
    if (q === 0) { shakaPlayer.configure({ abr: { enabled: true } }); if ($("quality-val-display")) $("quality-val-display").innerText = "Auto"; }
    else {
      shakaPlayer.configure({ abr: { enabled: false } });
      const track = shakaPlayer.getVariantTracks().find((t) => t.height === q);
      if (track) shakaPlayer.selectVariantTrack(track, true);
      if ($("quality-val-display")) $("quality-val-display").innerText = q + "p";
    }
    buildQualityMenu();
    setTimeout(toggleSettings, 150);
  }

  /* ---------- PANELS (chat / slides / notes) ---------- */
  function openPanel(id) {
    if ($("settings-float")) $("settings-float").classList.remove("active");
    document.querySelectorAll(".bottom-sheet").forEach((p) => p.classList.remove("show"));
    const panel = $(id);
    if (panel) panel.classList.add("show");
    $("sheet-overlay").classList.add("active");
    if (id === "menu-panel") loadNotesData();
    if (id === "timeline-panel") loadSlides();
    if (id === "chat-panel") loadComments();
  }
  function closePanels(e, force = false) {
    if (force || (e && e.target && e.target.id === "sheet-overlay")) {
      $("sheet-overlay").classList.remove("active");
      document.querySelectorAll(".bottom-sheet").forEach((p) => p.classList.remove("show"));
      startHideTimer();
    }
  }
  window.openPanel = openPanel;
  window.closePanels = closePanels;

  document.addEventListener("DOMContentLoaded", () => {
    const bind = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
    bind("btn-more-menu", () => openPanel("menu-panel"));
    bind("btn-timeline", () => openPanel("timeline-panel"));
    bind("btn-chat", () => openPanel("chat-panel"));
    bind("btn-menu-chat", () => openPanel("chat-panel"));
    bind("sheet-overlay", closePanels);
    bind("close-chat", () => closePanels(null, true));
    bind("close-timeline", () => closePanels(null, true));
    bind("notes-pdf-close", () => { const modal = $("notes-pdf-modal"), frame = $("notes-pdf-frame"); if (frame) frame.src = "about:blank"; if (modal) modal.classList.remove("active"); });
    bind("btn-copy-link", () => { navigator.clipboard.writeText(window.location.href); closePanels(null, true); });
  });

  /* ---------- NOTES / SLIDES / COMMENTS (needs global ParchamCore from core.js) ---------- */
  async function loadNotesData() {
    if (!batchId || !schId || !subjectId || notesPdfUrl) return;
    try {
      if (typeof window.ParchamCore !== "function") return;
      const res = await window.ParchamCore("pw_sch_cntnt", { batchId, subjectId, skip: 0, limit: 100, contentType: "ALL", tagId: "" });
      const rows = Array.isArray(res?.data) ? res.data : (Array.isArray(res?.data?.data) ? res.data.data : []);
      const match = rows.find((entry) => {
        const d = entry?.data || entry;
        return String(entry?._id || "") === String(schId) ||
          String(d?._id || "") === String(schId) ||
          String(d?.scheduleId?._id || d?.scheduleId?.id || d?.scheduleId || "") === String(schId) ||
          String(d?.videoDetails?._id || d?.videoDetails?.id || "") === String(schId);
      });
      if (!match) return;
      const d = match.data || match;
      const candidates = [
        ...(Array.isArray(d.homeworkIds) ? d.homeworkIds.flatMap((x) => x?.attachmentIds || []) : []),
        ...(Array.isArray(d.attachmentIds) ? d.attachmentIds : []),
        ...(Array.isArray(d.attachments) ? d.attachments : []),
        d.attachment, d.pdf, d.notes
      ].filter(Boolean);
      const file = candidates.find((x) => x && (x.key || x.url || x.fileUrl || x.baseUrl));
      if (!file) return;
      notesPdfUrl = file.url || file.fileUrl || ((file.baseUrl || "https://static.pw.live/") + (file.key || ""));
      if (!/^https?:\/\//i.test(notesPdfUrl)) return;
      const btn = $("menu-notes-btn");
      if (btn) {
        btn.style.display = "flex";
        btn.onclick = () => {
          closePanels(null, true);
          const modal = $("notes-pdf-modal"), frame = $("notes-pdf-frame");
          if (modal && frame) { frame.src = notesPdfUrl; modal.classList.add("active"); }
          else window.open(notesPdfUrl, "_blank", "noopener");
        };
      }
    } catch (error) {
      console.warn("[MSM Player] Notes lookup failed:", error);
    }
  }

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
      } else grid.innerHTML = "<div class='text-center w-100 mt-4'>No slides available.</div>";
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
      const total = mode === "live" && shakaPlayer && shakaPlayer.isLive && shakaPlayer.isLive() ? shakaPlayer.seekRange().end : video.duration;
      if (!total || total <= 0 || !isFinite(total)) return;
      markers.innerHTML = ""; grid.innerHTML = "";
      slides.forEach((s, i) => {
        const ts = parseInt(s.timeStamp, 10);
        let pct = (ts / total) * 100;
        if (pct > 100) return;
        const m = document.createElement("div");
        m.className = "slide-marker";
        m.style.left = pct + "%";
        m.onclick = (e) => { e.stopPropagation(); video.currentTime = ts; video.play().catch(() => {}); togglePlayUI(true); };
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
  }

  async function loadComments(isMore = false) {
    if (!schId) return;
    if (!isMore && commentsLoaded) return;
    const box = $("chat-messages");
    if (!isMore) { box.innerHTML = '<div class="text-center text-muted mt-5"><i class="fas fa-circle-notch fa-spin fs-4 mb-2"></i><br>Loading Comments...</div>'; lastCommentId = ""; }
    try {
      if (typeof window.ParchamCore !== "function") throw new Error();
      const res = await window.ParchamCore("pw_vid_cmnts", { schId, lastSeenId: isMore && lastCommentId ? lastCommentId : "" });
      if (res && res.success && res.data && res.data.length > 0) {
        let html = "";
        res.data.forEach((c) => {
          const name = c.user?.firstName || c.createdBy?.name || "Student";
          const time = new Date(c.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
          html += `<div class="comment-box"><div class="c-name"><span>${escapeHtml(name)}</span><span>${time}</span></div><div class="c-text">${escapeHtml(c.message || c.text || "")}</div></div>`;
        });
        lastCommentId = res.data[res.data.length - 1]._id;
        if (!isMore) box.innerHTML = html;
        else box.insertAdjacentHTML("beforeend", html);
        commentsLoaded = true;
      } else if (!isMore && !lastCommentId) {
        box.innerHTML = '<div class="text-center text-muted mt-4">No comments found.</div>';
      }
    } catch (_) {
      if (!isMore) box.innerHTML = '<div class="text-center mt-4"><span class="text-danger">Failed to load comments.</span></div>';
    }
  }
  if ($("load-more-btn")) $("load-more-btn").addEventListener("click", () => loadComments(true));

  /* ---------- EXOPLAYER EXTENSIONS (Lock, PiP, Volume, Live Edge, Tracks, Prefs, Playlist) ---------- */
  video.addEventListener("pause", () => flushCurrentProgress());
  document.addEventListener("visibilitychange", () => { if (document.hidden) flushCurrentProgress(); });
  window.addEventListener("pagehide", () => flushCurrentProgress());
  window.addEventListener("beforeunload", () => flushCurrentProgress());

  // Progress bar dragging class
  progressWrapper.addEventListener("pointerdown", () => progressWrapper.classList.add("dragging"));
  window.addEventListener("pointerup", () => progressWrapper.classList.remove("dragging"));

  // Speed badge click
  if ($("btn-menu-speed-badge")) {
    $("btn-menu-speed-badge").addEventListener("click", () => {
      const el = $("settings-float");
      if (el && !el.classList.contains("active")) toggleSettings();
      openSubMenu("menu-speed");
    });
  }

  // Volume slider sync
  if ($("vol-slider")) {
    $("vol-slider").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      video.volume = Math.max(0, Math.min(1, v));
      video.muted = v === 0;
      if ($("vol-icon")) $("vol-icon").className = "fas " + (video.muted || v === 0 ? "fa-volume-mute" : (v < 0.5 ? "fa-volume-down" : "fa-volume-up"));
    });
  }

  // Lock / Unlock Mode
  function setLocked(locked) {
    isLocked = Boolean(locked);
    controls.classList.toggle("locked", isLocked);
    const ov = $("lock-unlock-overlay");
    if (isLocked) {
      if ($("settings-float")) $("settings-float").classList.remove("active");
      if (ov) {
        ov.classList.add("show");
        clearTimeout(lockOverlayTimer);
        lockOverlayTimer = setTimeout(() => ov.classList.remove("show"), 2600);
      }
      showPlayerToast("Controls locked");
    } else {
      if (ov) ov.classList.remove("show");
      showControls();
      showPlayerToast("Controls unlocked");
    }
  }
  if ($("btn-lock")) $("btn-lock").addEventListener("click", () => setLocked(true));
  if ($("btn-unlock")) $("btn-unlock").addEventListener("click", () => setLocked(false));

  // Live Edge Jump
  if ($("btn-live-edge")) {
    $("btn-live-edge").addEventListener("click", () => {
      if (shakaPlayer && shakaPlayer.isLive && shakaPlayer.isLive()) {
        const r = shakaPlayer.seekRange();
        video.currentTime = Math.max(r.start, r.end - 2);
        video.play().catch(() => {});
        showPlayerToast("Jumped to live edge");
      }
    });
  }

  // Picture-in-Picture (only show when browser actually supports it)
  if ($("btn-pip") && document.pictureInPictureEnabled && !video.disablePictureInPicture) {
    $("btn-pip").classList.remove("hidden");
    $("btn-pip").addEventListener("click", async () => {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
      } catch (_) {
        showPlayerToast("Picture-in-Picture unavailable");
      }
    });
  }

  // Real Subtitle & Audio Track Inspection (never shows fake options)
  function refreshRealTracks() {
    const subRow = $("row-subtitles");
    const audRow = $("row-audio");
    const subMenu = $("menu-subtitles");
    const audMenu = $("menu-audio");

    if (shakaPlayer) {
      try {
        const textTracks = shakaPlayer.getTextTracks ? shakaPlayer.getTextTracks() : [];
        if (textTracks.length && subRow && subMenu) {
          subRow.classList.remove("hidden");
          subMenu.innerHTML = "";
          const offItem = document.createElement("div");
          offItem.className = "float-item " + (!shakaPlayer.isTextTrackVisible() ? "selected" : "");
          offItem.innerHTML = '<span>Off</span><i class="fas fa-check check-icon"></i>';
          offItem.onclick = () => {
            shakaPlayer.setTextTrackVisibility(false);
            if ($("subtitle-val-display")) $("subtitle-val-display").textContent = "Off";
            refreshRealTracks();
            setTimeout(toggleSettings, 150);
          };
          subMenu.appendChild(offItem);
          textTracks.forEach((tr) => {
            const label = tr.label || tr.language || "Subtitle";
            const item = document.createElement("div");
            item.className = "float-item " + (tr.active && shakaPlayer.isTextTrackVisible() ? "selected" : "");
            item.innerHTML = `<span>${escapeHtml(label)}</span><i class="fas fa-check check-icon"></i>`;
            item.onclick = () => {
              shakaPlayer.selectTextTrack(tr);
              shakaPlayer.setTextTrackVisibility(true);
              if ($("subtitle-val-display")) $("subtitle-val-display").textContent = label;
              refreshRealTracks();
              setTimeout(toggleSettings, 150);
            };
            subMenu.appendChild(item);
          });
        } else if (subRow) {
          subRow.classList.add("hidden");
        }

        const audioLangs = shakaPlayer.getAudioLanguages ? [...new Set(shakaPlayer.getAudioLanguages())] : [];
        if (audioLangs.length > 1 && audRow && audMenu) {
          audRow.classList.remove("hidden");
          audMenu.innerHTML = "";
          const activeTrack = shakaPlayer.getVariantTracks().find((t) => t.active);
          const curLang = activeTrack?.language || audioLangs[0];
          if ($("audio-val-display")) $("audio-val-display").textContent = curLang.toUpperCase();
          audioLangs.forEach((lang) => {
            const item = document.createElement("div");
            item.className = "float-item " + (lang === curLang ? "selected" : "");
            item.innerHTML = `<span>${escapeHtml(lang.toUpperCase())}</span><i class="fas fa-check check-icon"></i>`;
            item.onclick = () => {
              shakaPlayer.selectAudioLanguage(lang);
              if ($("audio-val-display")) $("audio-val-display").textContent = lang.toUpperCase();
              refreshRealTracks();
              setTimeout(toggleSettings, 150);
            };
            audMenu.appendChild(item);
          });
        } else if (audRow) {
          audRow.classList.add("hidden");
        }
      } catch (_) {}
    }
  }
  video.addEventListener("loadedmetadata", () => setTimeout(refreshRealTracks, 400));

  // Skip Interval Menu
  function buildSkipMenu() {
    const menu = $("menu-skip");
    if (!menu) return;
    menu.innerHTML = "";
    [5, 10, 15, 30].forEach((sec) => {
      const item = document.createElement("div");
      item.className = "float-item " + (sec === skipSeconds ? "selected" : "");
      item.innerHTML = `<span>${sec} seconds</span><i class="fas fa-check check-icon"></i>`;
      item.onclick = () => {
        skipSeconds = sec;
        if (store) store.setPref("skipSeconds", sec);
        updateSkipLabels();
        buildSkipMenu();
        setTimeout(toggleSettings, 150);
      };
      menu.appendChild(item);
    });
  }

  // Player Preferences Menu (Resume, Gestures, Appearance)
  function buildPrefsMenu() {
    const menu = $("menu-prefs");
    if (!menu) return;
    menu.innerHTML = "";
    const rows = [
      {
        label: "Auto-Resume Playback",
        val: resumeEnabled ? "On" : "Off",
        onClick: () => {
          resumeEnabled = !resumeEnabled;
          if (store) store.setPref("resumeEnabled", resumeEnabled);
          buildPrefsMenu();
        }
      },
      {
        label: "Touch Gestures (2x / Double-Tap)",
        val: gesturesEnabled ? "On" : "Off",
        onClick: () => {
          gesturesEnabled = !gesturesEnabled;
          if (store) store.setPref("gesturesEnabled", gesturesEnabled);
          buildPrefsMenu();
        }
      },
      {
        label: "Player Glass Style",
        val: playerTheme === "oled" ? "Pure OLED" : "Obsidian Glass",
        onClick: () => {
          playerTheme = playerTheme === "oled" ? "obsidian" : "oled";
          document.documentElement.setAttribute("data-player-theme", playerTheme);
          if (store) store.setPref("playerTheme", playerTheme);
          buildPrefsMenu();
        }
      }
    ];
    rows.forEach((r) => {
      const item = document.createElement("div");
      item.className = "float-item";
      item.innerHTML = `<span>${escapeHtml(r.label)}</span><span class="float-val">${escapeHtml(r.val)}</span>`;
      item.onclick = r.onClick;
      menu.appendChild(item);
    });
  }

  // Hook openSubMenu to populate dynamic menus
  const origOpenSubMenu = window.openSubMenu;
  window.openSubMenu = function (id) {
    if (id === "menu-skip") buildSkipMenu();
    if (id === "menu-prefs") buildPrefsMenu();
    if (id === "menu-subtitles" || id === "menu-audio") refreshRealTracks();
    origOpenSubMenu(id);
  };

  // Persist chosen default playback speed
  const origSetSpeed = window.setSpeed;
  window.setSpeed = function (s) {
    if (store) store.setPref("defaultSpeed", s);
    origSetSpeed(s);
  };

  // Previous / Next Lecture Navigation from real chapter playlist
  async function initPlaylistNavigation() {
    if (!store || !batchId || !tagId || !childId) return;
    try {
      playlistItems = await store.getPlaylist(batchId, subjectId, tagId);
      playlistIndex = playlistItems.findIndex((it) => String(it.id) === String(childId));
      const prevBtn = $("btn-prev-lec");
      const nextBtn = $("btn-next-lec");
      if (playlistIndex > 0 && prevBtn) {
        prevBtn.classList.remove("hidden");
        prevBtn.onclick = (e) => { e.stopPropagation(); navigatePlaylist(playlistIndex - 1); };
      }
      if (playlistIndex >= 0 && playlistIndex < playlistItems.length - 1 && nextBtn) {
        nextBtn.classList.remove("hidden");
        nextBtn.onclick = (e) => { e.stopPropagation(); navigatePlaylist(playlistIndex + 1); };
      }
    } catch (_) {}
  }

  function navigatePlaylist(idx) {
    const target = playlistItems[idx];
    if (!target || !target.id) return;
    flushCurrentProgress();
    const u = new URL(location.href);
    u.searchParams.set("videoId", target.id);
    u.searchParams.set("lectureId", target.id);
    u.searchParams.set("title", target.title || "Lecture");
    u.searchParams.delete("vUrl");
    u.searchParams.delete("liveId");
    location.href = u.href;
  }

  /* ---------- START ---------- */
  updateSkipLabels();
  buildSpeedMenu();
  initPlaylistNavigation();
  document.addEventListener("DOMContentLoaded", () => initPlayer());
})();
