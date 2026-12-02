/* ==========================================================================
 * MSM Study — Smart Cache, Persistent Favorites & Learning Progress Engine
 * Uses IndexedDB for structured datasets (catalog/metadata cache, favorites,
 * watch history, chapter playlists) and localStorage for lightweight prefs.
 * Never caches expired signed CloudFront URLs or API secrets.
 * ========================================================================== */
(function (global) {
  'use strict';

  const DB_NAME = 'msm_study_db';
  const DB_VERSION = 1;
  const CACHE_SCHEMA_VERSION = 2;
  const PREFS_KEY = 'msm_study_prefs_v1';
  const LEGACY_PROGRESS_KEY = 'pw_video_progress';
  const SYNC_CHANNEL_NAME = 'msm_study_sync_v1';

  const DEFAULT_PREFS = {
    theme: 'obsidian',          // 'obsidian' | 'pearl'
    skipSeconds: 10,            // 5 | 10 | 15 | 30
    resumeEnabled: true,
    gesturesEnabled: true,
    defaultSpeed: 1,
    playerTheme: 'obsidian',    // 'obsidian' | 'oled'
    lastBatchId: '',
    lastBatchName: ''
  };

  let dbPromise = null;
  let idbUnavailable = false;
  const memoryFallback = {
    cache: new Map(),
    favorites: new Map(),
    history: new Map(),
    playlists: new Map()
  };

  let syncChannel = null;
  const syncListeners = new Set();

  try {
    if (typeof BroadcastChannel === 'function') {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      syncChannel.onmessage = (ev) => {
        if (ev && ev.data) {
          syncListeners.forEach((fn) => {
            try { fn(ev.data); } catch (_) {}
          });
        }
      };
    }
  } catch (_) {}

  function emitSync(type, payload = {}) {
    const msg = { type, payload, ts: Date.now() };
    try { if (syncChannel) syncChannel.postMessage(msg); } catch (_) {}
    try { localStorage.setItem('msm_sync_ping', JSON.stringify(msg)); } catch (_) {}
  }

  try {
    global.addEventListener('storage', (ev) => {
      if (ev.key === 'msm_sync_ping' && ev.newValue) {
        try {
          const msg = JSON.parse(ev.newValue);
          syncListeners.forEach((fn) => { try { fn(msg); } catch (_) {} });
        } catch (_) {}
      }
    });
  } catch (_) {}

  /* -------------------- Preferences (localStorage) -------------------- */
  function getPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return { ...DEFAULT_PREFS };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_PREFS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch (_) {
      return { ...DEFAULT_PREFS };
    }
  }

  function setPref(key, value) {
    const next = getPrefs();
    next[key] = value;
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch (_) {}
    emitSync('prefs', { key, value });
    return next;
  }

  function setPrefs(patch) {
    const next = { ...getPrefs(), ...(patch || {}) };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch (_) {}
    emitSync('prefs', patch || {});
    return next;
  }

  /* -------------------- IndexedDB Bootstrap -------------------- */
  function openDB() {
    if (idbUnavailable || typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains('cache')) {
            const store = db.createObjectStore('cache', { keyPath: 'key' });
            store.createIndex('expiresAt', 'expiresAt', { unique: false });
          }
          if (!db.objectStoreNames.contains('favorites')) {
            const store = db.createObjectStore('favorites', { keyPath: 'favKey' });
            store.createIndex('type', 'type', { unique: false });
            store.createIndex('addedAt', 'addedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains('history')) {
            const store = db.createObjectStore('history', { keyPath: 'contentKey' });
            store.createIndex('batchId', 'batchId', { unique: false });
            store.createIndex('lastWatchedAt', 'lastWatchedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains('playlists')) {
            db.createObjectStore('playlists', { keyPath: 'playlistKey' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { try { db.close(); } catch (_) {} dbPromise = null; };
          resolve(db);
        };
        req.onerror = () => { idbUnavailable = true; resolve(null); };
        req.onblocked = () => resolve(null);
      } catch (_) {
        idbUnavailable = true;
        resolve(null);
      }
    });

    return dbPromise;
  }

  async function idbGet(storeName, key) {
    const db = await openDB();
    if (!db) return memoryFallback[storeName]?.get(key) || null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(memoryFallback[storeName]?.get(key) || null);
      } catch (_) {
        resolve(memoryFallback[storeName]?.get(key) || null);
      }
    });
  }

  async function idbGetAll(storeName) {
    const db = await openDB();
    if (!db) return Array.from(memoryFallback[storeName]?.values() || []);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve(Array.from(memoryFallback[storeName]?.values() || []));
      } catch (_) {
        resolve(Array.from(memoryFallback[storeName]?.values() || []));
      }
    });
  }

  async function idbPut(storeName, record) {
    const keyField = storeName === 'cache' ? 'key'
      : storeName === 'favorites' ? 'favKey'
      : storeName === 'history' ? 'contentKey'
      : 'playlistKey';
    if (record && record[keyField]) memoryFallback[storeName]?.set(record[keyField], record);
    const db = await openDB();
    if (!db) return true;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  async function idbDelete(storeName, key) {
    memoryFallback[storeName]?.delete(key);
    const db = await openDB();
    if (!db) return true;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  async function idbClearStore(storeName) {
    memoryFallback[storeName]?.clear();
    const db = await openDB();
    if (!db) return true;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }

  /* -------------------- Smart Cache (Stale-While-Revalidate) -------------------- */
  function sanitizeForCache(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(sanitizeForCache);
    const clean = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && /cloudfront\.net/i.test(v) && /(Signature=|Policy=|Key-Pair-Id=)/i.test(v)) {
        clean[k] = '';
      } else if (v && typeof v === 'object') {
        clean[k] = sanitizeForCache(v);
      } else {
        clean[k] = v;
      }
    }
    return clean;
  }

  async function getCache(key) {
    const entry = await idbGet('cache', key);
    if (!entry || entry.schemaVersion !== CACHE_SCHEMA_VERSION) return null;
    const now = Date.now();
    return { data: entry.data, stale: now > entry.expiresAt, updatedAt: entry.updatedAt };
  }

  async function setCache(key, data, ttlMs = 15 * 60 * 1000) {
    const now = Date.now();
    const record = {
      key,
      schemaVersion: CACHE_SCHEMA_VERSION,
      data: sanitizeForCache(data),
      updatedAt: now,
      expiresAt: now + ttlMs
    };
    await idbPut('cache', record);
    return record;
  }

  async function clearCatalogueCache() {
    return idbClearStore('cache');
  }

  /* -------------------- Persistent Favorites -------------------- */
  function makeFavKey(type, parts) {
    const cleanParts = (Array.isArray(parts) ? parts : [parts])
      .map((p) => String(p ?? '').trim())
      .filter(Boolean);
    return `${String(type || 'item').toLowerCase()}:${cleanParts.join(':')}`;
  }

  async function getAllFavorites() {
    const items = await idbGetAll('favorites');
    return items.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  async function isFavorite(favKey) {
    const item = await idbGet('favorites', favKey);
    return Boolean(item);
  }

  async function toggleFavorite(item) {
    if (!item || !item.favKey) return { saved: false };
    const existing = await idbGet('favorites', item.favKey);
    if (existing) {
      await idbDelete('favorites', item.favKey);
      emitSync('favorites', { action: 'removed', favKey: item.favKey });
      return { saved: false, favKey: item.favKey };
    }
    const record = {
      favKey: String(item.favKey),
      type: String(item.type || 'lecture'),
      id: String(item.id || ''),
      batchId: String(item.batchId || ''),
      batchName: String(item.batchName || ''),
      subjectId: String(item.subjectId || ''),
      subjectName: String(item.subjectName || ''),
      topicId: String(item.topicId || ''),
      topicName: String(item.topicName || ''),
      title: String(item.title || 'Saved Item'),
      subtitle: String(item.subtitle || ''),
      thumbnail: typeof item.thumbnail === 'string' ? item.thumbnail : '',
      url: typeof item.url === 'string' && !/cloudfront\.net.*Signature=/i.test(item.url) ? item.url : '',
      contentType: String(item.contentType || ''),
      addedAt: Date.now()
    };
    await idbPut('favorites', record);
    emitSync('favorites', { action: 'added', favKey: record.favKey });
    return { saved: true, record };
  }

  async function removeFavorite(favKey) {
    await idbDelete('favorites', favKey);
    emitSync('favorites', { action: 'removed', favKey });
    return true;
  }

  /* -------------------- Watch History & Progress -------------------- */
  function makeContentKey(batchId, videoId) {
    const b = String(batchId || 'global').trim();
    const v = String(videoId || '').trim();
    return v ? `${b}:${v}` : '';
  }

  function syncLegacyProgress(videoId, currentTime, percent) {
    if (!videoId || currentTime < 5) return;
    try {
      let all = JSON.parse(localStorage.getItem(LEGACY_PROGRESS_KEY) || '{}');
      if (!all || typeof all !== 'object') all = {};
      all[videoId] = {
        time: percent >= 98 ? 0 : currentTime,
        percent: Number(percent || 0).toFixed(2),
        updated: Date.now()
      };
      const keys = Object.keys(all);
      if (keys.length > 25) {
        keys.sort((a, b) => (all[b]?.updated || 0) - (all[a]?.updated || 0));
        const trimmed = {};
        keys.slice(0, 25).forEach((k) => { trimmed[k] = all[k]; });
        all = trimmed;
      }
      localStorage.setItem(LEGACY_PROGRESS_KEY, JSON.stringify(all));
    } catch (_) {}
  }

  async function getProgress(batchId, videoId) {
    const key = makeContentKey(batchId, videoId);
    if (!key) return null;
    const rec = await idbGet('history', key);
    if (rec) return rec;
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_PROGRESS_KEY) || '{}');
      if (legacy && legacy[videoId] && legacy[videoId].time > 2) {
        return {
          contentKey: key,
          videoId: String(videoId),
          batchId: String(batchId || ''),
          currentTime: Number(legacy[videoId].time) || 0,
          duration: 0,
          percent: Number(legacy[videoId].percent) || 0,
          completed: Number(legacy[videoId].percent) >= 90,
          lastWatchedAt: legacy[videoId].updated || Date.now()
        };
      }
    } catch (_) {}
    return null;
  }

  async function saveWatchProgress(payload) {
    if (!payload || !payload.videoId || payload.isLive) return null;
    const contentKey = makeContentKey(payload.batchId, payload.videoId);
    if (!contentKey) return null;

    const currentTime = Math.max(0, Number(payload.currentTime) || 0);
    const duration = Math.max(0, Number(payload.duration) || 0);
    const rawPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : Math.min(100, Number(payload.percent) || 0);

    const existing = await idbGet('history', contentKey);
    if (!existing && currentTime < 3 && !payload.forceSave) return null;

    let completed = existing ? Boolean(existing.completed) : false;
    let manualStatus = existing ? (existing.manualStatus || null) : null;

    if (rawPct >= 90 && manualStatus !== 'unwatched') completed = true;

    const now = Date.now();
    const record = {
      contentKey,
      videoId: String(payload.videoId),
      lectureId: String(payload.lectureId || payload.videoId),
      batchId: String(payload.batchId || existing?.batchId || ''),
      batchName: String(payload.batchName || existing?.batchName || ''),
      subjectId: String(payload.subjectId || existing?.subjectId || ''),
      subjectName: String(payload.subjectName || existing?.subjectName || ''),
      tagId: String(payload.tagId || existing?.tagId || ''),
      topicName: String(payload.topicName || existing?.topicName || ''),
      title: String(payload.title || existing?.title || 'Recorded Lecture'),
      thumbnail: String(payload.thumbnail || existing?.thumbnail || ''),
      currentTime: rawPct >= 98 ? duration : currentTime,
      duration: duration || existing?.duration || 0,
      percent: Number(rawPct.toFixed(1)),
      completed,
      manualStatus,
      isLive: false,
      lastWatchedAt: now,
      updatedAt: now
    };

    await idbPut('history', record);
    syncLegacyProgress(record.videoId, record.currentTime, record.percent);
    emitSync('history', { contentKey, completed: record.completed, percent: record.percent });
    return record;
  }

  async function setCompletionStatus(item, completed) {
    const contentKey = makeContentKey(item.batchId, item.videoId || item.id);
    if (!contentKey) return null;
    const existing = await idbGet('history', contentKey);
    const now = Date.now();
    const record = {
      contentKey,
      videoId: String(item.videoId || item.id),
      lectureId: String(item.lectureId || item.videoId || item.id),
      batchId: String(item.batchId || existing?.batchId || ''),
      batchName: String(item.batchName || existing?.batchName || ''),
      subjectId: String(item.subjectId || existing?.subjectId || ''),
      subjectName: String(item.subjectName || existing?.subjectName || ''),
      tagId: String(item.tagId || existing?.tagId || ''),
      topicName: String(item.topicName || existing?.topicName || ''),
      title: String(item.title || existing?.title || 'Recorded Lecture'),
      thumbnail: String(item.thumbnail || existing?.thumbnail || ''),
      currentTime: completed ? (existing?.duration || existing?.currentTime || 0) : 0,
      duration: existing?.duration || 0,
      percent: completed ? 100 : 0,
      completed: Boolean(completed),
      manualStatus: completed ? 'completed' : 'unwatched',
      isLive: false,
      lastWatchedAt: existing?.lastWatchedAt || now,
      updatedAt: now
    };
    await idbPut('history', record);
    emitSync('history', { contentKey, completed: record.completed, percent: record.percent });
    return record;
  }

  async function removeHistoryItem(contentKey) {
    await idbDelete('history', contentKey);
    emitSync('history', { contentKey, removed: true });
    return true;
  }

  async function getAllHistory() {
    const items = await idbGetAll('history');
    return items.filter((i) => i && !i.isLive).sort((a, b) => (b.lastWatchedAt || 0) - (a.lastWatchedAt || 0));
  }

  async function getHistoryMap() {
    const all = await getAllHistory();
    const map = new Map();
    all.forEach((item) => {
      map.set(item.contentKey, item);
      if (item.videoId && !map.has(item.videoId)) map.set(item.videoId, item);
    });
    return map;
  }

  /* -------------------- Chapter Playlists (Prev / Next in Player) -------------------- */
  function makePlaylistKey(batchId, subjectId, tagId) {
    return `${String(batchId || '')}:${String(subjectId || '')}:${String(tagId || '')}`;
  }

  async function savePlaylist(batchId, subjectId, tagId, items) {
    if (!batchId || !tagId || !Array.isArray(items) || !items.length) return;
    const playlistKey = makePlaylistKey(batchId, subjectId, tagId);
    const clean = items.map((it) => ({
      id: String(it.id || ''),
      title: String(it.title || 'Lecture'),
      batchId: String(batchId),
      subjectId: String(subjectId || ''),
      tagId: String(tagId || '')
    })).filter((it) => it.id);
    if (!clean.length) return;
    await idbPut('playlists', { playlistKey, items: clean, updatedAt: Date.now() });
  }

  async function getPlaylist(batchId, subjectId, tagId) {
    if (!batchId || !tagId) return [];
    const rec = await idbGet('playlists', makePlaylistKey(batchId, subjectId, tagId));
    return Array.isArray(rec?.items) ? rec.items : [];
  }

  function onSync(callback) {
    if (typeof callback === 'function') {
      syncListeners.add(callback);
      return () => syncListeners.delete(callback);
    }
    return () => {};
  }

  global.MSMStorage = {
    getPrefs, setPref, setPrefs,
    getCache, setCache, clearCatalogueCache,
    makeFavKey, getAllFavorites, isFavorite, toggleFavorite, removeFavorite,
    makeContentKey, getProgress, saveWatchProgress, setCompletionStatus, removeHistoryItem,
    getAllHistory, getHistoryMap,
    savePlaylist, getPlaylist, onSync
  };
})(window);
