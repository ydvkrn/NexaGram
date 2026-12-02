/* ==========================================================================
 * MSM Study — Liquid Glass Learning Platform Application (v2.4)
 * Preserves all existing /api/catalog and ParchamCore (/api/data) contracts
 * and player URL parameters while adding SWR IndexedDB cache, persistent
 * Favorites, Watch History, Completion Ticks, Continue Learning, and Search.
 * ========================================================================== */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const store = window.MSMStorage;

  const state = {
    view: 'home',
    batches: [],
    filtered: [],
    currentBatch: null,
    batchDetails: null,
    subjects: [],
    currentSubject: null,
    chapters: [],
    currentTopic: null,
    contentFilter: 'ALL',
    contentPage: 1,
    contentSkip: 0,
    contentSeen: new Set(),
    contentItems: [],
    todayClasses: [],
    favorites: [],
    favKeySet: new Set(),
    history: [],
    historyMap: new Map(),
    courseFilter: 'all',
    courseSort: 'az',
    favFilter: 'all',
    historyFilter: 'all',
    globalQuery: '',
    chapterQuery: '',
    contentQuery: '',
    inflight: new Map()
  };

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    return `${m}:${String(rem).padStart(2, '0')}`;
  }

  function formatRelativeTime(ts) {
    if (!ts) return '';
    const diff = Math.max(0, Date.now() - ts);
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  function showToast(message) {
    const toast = $('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 3200);
  }

  /* -------------------- Theme Management -------------------- */
  function applyTheme(theme) {
    const t = theme === 'pearl' ? 'pearl' : 'obsidian';
    document.documentElement.setAttribute('data-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'pearl' ? '#eef3fb' : '#070a12');
    const icon = $('theme-toggle-icon');
    const label = $('theme-toggle-label');
    if (icon) icon.innerHTML = t === 'pearl' ? '<i class="fas fa-moon"></i>' : '<i class="fas fa-sun"></i>';
    if (label) label.textContent = t === 'pearl' ? 'Obsidian Dark Glass' : 'Pearl Light Glass';
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'obsidian';
    const next = current === 'pearl' ? 'obsidian' : 'pearl';
    applyTheme(next);
    if (store) store.setPref('theme', next);
    showToast(next === 'pearl' ? 'Switched to Pearl Light Glass' : 'Switched to Obsidian Dark Glass');
  }

  /* -------------------- View Navigation -------------------- */
  function closeSidebar() {
    $('sidebar')?.classList.remove('open');
    $('sidebar-backdrop')?.classList.remove('show');
  }

  function setView(name) {
    state.view = name;
    const map = {
      home: 'view-home',
      courses: 'view-courses',
      continue: 'view-continue',
      live: 'view-live',
      favorites: 'view-favorites',
      history: 'view-history',
      course: 'view-course',
      chapters: 'view-chapters',
      content: 'view-content',
      empty: 'view-empty'
    };
    Object.values(map).forEach((id) => $(id)?.classList.remove('active'));
    $(map[name] || map.empty)?.classList.add('active');

    const labels = {
      home: 'Overview',
      courses: 'My Courses',
      continue: 'Continue Learning',
      live: 'Live Classes',
      favorites: 'My Favorites',
      history: 'Recently Watched',
      course: state.currentBatch?.name || 'Active Course',
      chapters: state.currentSubject?.name || 'Chapters',
      content: state.currentTopic?.name || 'Content',
      empty: 'Workspace'
    };
    if ($('crumb-current')) $('crumb-current').textContent = labels[name] || 'Overview';

    const navActiveKey = (name === 'course' || name === 'chapters' || name === 'content') ? 'current' : name;
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === navActiveKey);
    });

    closeSidebar();
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (name === 'favorites') renderFavoritesView();
    if (name === 'history') renderHistoryView();
    if (name === 'continue') renderContinueViews();
  }

  /* -------------------- Network & Deduplicated SWR Helpers -------------------- */
  function extractArray(payload, depth = 0) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object' || depth > 5) return [];
    const preferredKeys = ['data', 'batches', 'items', 'courses', 'results', 'list', 'batchList'];
    for (const key of preferredKeys) {
      if (payload[key] !== undefined) {
        const found = extractArray(payload[key], depth + 1);
        if (found.length) return found;
      }
    }
    return [];
  }

  async function safeJson(url) {
    const response = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const text = await response.text();
    if (!text.trim()) throw new Error(`${url}: empty response`);
    try { return JSON.parse(text); }
    catch (_) { throw new Error(`${url}: response was not JSON`); }
  }

  async function api(action, params = {}, method = 'GET', payload = null) {
    if (typeof window.ParchamCore !== 'function') {
      throw new Error('Core API bridge did not load.');
    }
    return window.ParchamCore(action, params, method, payload);
  }

  function dedupeFetch(key, fn) {
    if (state.inflight.has(key)) return state.inflight.get(key);
    const p = Promise.resolve().then(fn).finally(() => state.inflight.delete(key));
    state.inflight.set(key, p);
    return p;
  }

  async function fetchWithSWR(cacheKey, ttlMs, fetcher, { forceRefresh = false, onRevalidated = null } = {}) {
    if (store && !forceRefresh) {
      const cached = await store.getCache(cacheKey);
      if (cached && cached.data !== undefined && cached.data !== null) {
        if (cached.stale) {
          dedupeFetch(cacheKey, async () => {
            try {
              const fresh = await fetcher();
              await store.setCache(cacheKey, fresh, ttlMs);
              if (typeof onRevalidated === 'function') onRevalidated(fresh);
            } catch (_) {}
          });
        }
        return cached.data;
      }
    }
    const fresh = await dedupeFetch(cacheKey, fetcher);
    if (store) await store.setCache(cacheKey, fresh, ttlMs);
    return fresh;
  }

  function setPanelMessage(target, text, error = false, retryAction = '') {
    const el = $(target);
    if (!el) return;
    const retryHtml = retryAction
      ? `<div class="state-actions"><button class="small-btn" data-retry="${escapeHtml(retryAction)}" type="button">↻ Retry</button></div>`
      : '';
    el.innerHTML = `<div class="${error ? 'error-state' : 'empty-state'}" style="grid-column:1/-1">${escapeHtml(text)}${retryHtml}</div>`;
  }

  /* -------------------- Library State Refresh (Favorites + History) -------------------- */
  async function refreshLibraryState() {
    if (!store) return;
    const [favs, hist] = await Promise.all([store.getAllFavorites(), store.getAllHistory()]);
    state.favorites = favs || [];
    state.favKeySet = new Set(state.favorites.map((f) => f.favKey));
    state.history = hist || [];
    state.historyMap = new Map();
    state.history.forEach((item) => {
      state.historyMap.set(item.contentKey, item);
      if (item.videoId && !state.historyMap.has(item.videoId)) state.historyMap.set(item.videoId, item);
    });

    const inProgress = state.history.filter((h) => !h.completed && h.percent > 1);
    const completedCount = state.history.filter((h) => h.completed).length;

    if ($('stat-favorites')) $('stat-favorites').textContent = String(state.favorites.length);
    if ($('stat-completed')) $('stat-completed').textContent = String(completedCount);
    if ($('nav-badge-favs')) $('nav-badge-favs').textContent = String(state.favorites.length);
    if ($('nav-badge-continue')) $('nav-badge-continue').textContent = String(inProgress.length);

    updateHeroResume(inProgress[0] || state.history[0] || null);
    renderContinueViews();
    if (state.batches.length) renderCourses();
    if (state.view === 'favorites') renderFavoritesView();
    if (state.view === 'history') renderHistoryView();
    if (state.view === 'course') updateCourseFavButton();
    if (state.view === 'chapters') updateSubjectFavButton();
    if (state.view === 'content') {
      updateTopicFavButton();
      rerenderLoadedContent();
    }
  }

  function updateHeroResume(item) {
    const card = $('hero-resume-card');
    if (!card) return;
    if (!item || !item.videoId) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    if ($('hero-resume-title')) $('hero-resume-title').textContent = item.title || 'Recorded Lecture';
    const metaParts = [];
    if (item.batchName) metaParts.push(item.batchName);
    if (item.duration > 0) metaParts.push(`${formatDuration(item.currentTime)} / ${formatDuration(item.duration)}`);
    else if (item.currentTime > 0) metaParts.push(`Paused at ${formatDuration(item.currentTime)}`);
    if ($('hero-resume-meta')) $('hero-resume-meta').textContent = metaParts.join(' · ') || 'Ready to resume';
    if ($('hero-resume-bar')) $('hero-resume-bar').style.width = `${Math.min(100, Math.max(4, item.percent || 0))}%`;
    const btn = $('hero-resume-btn');
    if (btn) {
      btn.dataset.resumeKey = item.contentKey;
      btn.textContent = item.completed ? '↻ Watch Again' : '▶ Resume Lecture';
    }
  }

  /* -------------------- Course Catalogue -------------------- */
  function resolveMediaUrl(value) {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    const direct = [value.url, value.src, value.uri, value.secure_url, value.downloadUrl, value.fileUrl, value.file_url]
      .find((part) => typeof part === 'string' && /^https?:\/\//i.test(part));
    if (direct) return direct;
    const base = value.baseUrl || value.base_url || value.urlPrefix || value.host || '';
    const key = value.key || value.path || value.filePath || value.file_path || value.filename || value.fileName || '';
    if (typeof base === 'string' && typeof key === 'string' && base && key) {
      return `${base.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`;
    }
    return '';
  }

  function pickContentTitle(item, attachment, rawType, fallbackUrl) {
    const candidates = [
      item?.name, item?.topic, item?.title, item?.noteName, item?.note_name,
      item?.documentName, item?.document_name, item?.fileName, item?.file_name,
      item?.resourceName, item?.resource_name, item?.displayName, item?.display_name,
      item?.attachmentName, item?.attachment_name, item?.file?.name, item?.file?.title,
      item?.note?.name, item?.note?.title, item?.resource?.name, item?.resource?.title,
      attachment?.name, attachment?.title, attachment?.fileName, attachment?.file_name,
      attachment?.originalName, attachment?.original_name, attachment?.filename,
      attachment?.file?.name, item?.dppQuizDetails?.test?.name
    ];
    const meaningful = candidates.map((v) => String(v || '').trim()).find((v) =>
      v && !/^(notes?|pdf|resource|item|lecture|document|dpp)\s*\d*$/i.test(v)
    );
    if (meaningful) return meaningful;
    try {
      const path = new URL(fallbackUrl, location.origin).pathname;
      const file = decodeURIComponent(path.split('/').pop() || '').replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[_-]+/g, ' ').trim();
      if (file && !/^\d+$/.test(file)) return file;
    } catch (_) {}
    if (rawType === 'NOTES' || rawType === 'DPP_PDF' || rawType.includes('PDF')) {
      return `${state.currentTopic?.name || state.currentSubject?.name || 'Chapter'} Notes`;
    }
    return `${rawType || 'Study'} material`;
  }
  function normalizeBatch(item) {
    const id = item?._id || item?.id || item?.batch_id || item?.batchId || item?.courseId;
    if (!id) return null;
    const name = item.name || item.batchName || item.batch_name || item.batchTitle || item.courseName || item.title;
    const image = item.imageUrl || item.previewImage || item.photo || item.image || item.coverImage || item.thumbnail;
    const meta = item.exam || item.class || item.category || item.language || '';
    return {
      id: String(id),
      name: String(name || 'Untitled Course'),
      image: resolveMediaUrl(image),
      meta: typeof meta === 'string' ? meta : ''
    };
  }

  function applyCatalogPayload(payload) {
    const records = extractArray(payload);
    const map = new Map();
    records.forEach((item) => {
      const batch = normalizeBatch(item);
      if (batch && !map.has(batch.id)) map.set(batch.id, batch);
    });
    state.batches = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    if ($('stat-courses')) $('stat-courses').textContent = String(state.batches.length);
    if ($('nav-badge-courses')) $('nav-badge-courses').textContent = String(state.batches.length);
    populateLiveCourseSelect();
    renderCourses();
  }

  async function loadCatalog(forceRefresh = false) {
    if (!state.batches.length) {
      const skel = '<div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div>';
      if ($('home-course-grid')) $('home-course-grid').innerHTML = skel;
      if ($('all-course-grid')) $('all-course-grid').innerHTML = skel;
    }

    try {
      const payload = await fetchWithSWR(
        'catalog:allbatches',
        20 * 60 * 1000,
        () => safeJson('/api/catalog'),
        { forceRefresh, onRevalidated: (fresh) => applyCatalogPayload(fresh) }
      );
      applyCatalogPayload(payload);

      if (!state.batches.length) {
        setPanelMessage('home-course-grid', 'No courses were found in the catalogue right now.', false, 'catalog');
        setPanelMessage('all-course-grid', 'No courses were found in the catalogue right now.', false, 'catalog');
      }
    } catch (error) {
      state.batches = [];
      if ($('stat-courses')) $('stat-courses').textContent = '0';
      if ($('nav-badge-courses')) $('nav-badge-courses').textContent = '0';
      setPanelMessage('home-course-grid', `Could not load courses: ${error.message}`, true, 'catalog');
      setPanelMessage('all-course-grid', `Could not load courses: ${error.message}`, true, 'catalog');
    }
  }

  function getBatchProgressStats(batchId) {
    const items = state.history.filter((h) => h.batchId === batchId);
    if (!items.length) return { watched: 0, completed: 0, lastWatchedAt: 0 };
    const completed = items.filter((i) => i.completed).length;
    const lastWatchedAt = items.reduce((max, i) => Math.max(max, i.lastWatchedAt || 0), 0);
    return { watched: items.length, completed, lastWatchedAt };
  }

  function getFilteredCourses() {
    const q = state.globalQuery.trim().toLowerCase();
    let list = [...state.batches];

    if (q) {
      list = list.filter((b) =>
        b.name.toLowerCase().includes(q) ||
        b.id.toLowerCase().includes(q) ||
        (b.meta && b.meta.toLowerCase().includes(q))
      );
    }

    if (state.courseFilter === 'favorites') {
      list = list.filter((b) => state.favKeySet.has(store ? store.makeFavKey('course', b.id) : `course:${b.id}`));
    } else if (state.courseFilter === 'inprogress') {
      list = list.filter((b) => getBatchProgressStats(b.id).watched > 0);
    }

    if (state.courseSort === 'za') {
      list.sort((a, b) => b.name.localeCompare(a.name));
    } else if (state.courseSort === 'recent') {
      list.sort((a, b) => {
        const ra = getBatchProgressStats(a.id).lastWatchedAt;
        const rb = getBatchProgressStats(b.id).lastWatchedAt;
        return (rb - ra) || a.name.localeCompare(b.name);
      });
    } else {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }

    state.filtered = list;
    return list;
  }

  function renderCourseCards(list) {
    const palettes = [
      'linear-gradient(135deg,#1d3b6e,#3b82f6)',
      'linear-gradient(135deg,#0f5b61,#14b8a6)',
      'linear-gradient(135deg,#4c2f7a,#8b5cf6)',
      'linear-gradient(135deg,#7c3f1d,#f59e0b)',
      'linear-gradient(135deg,#1e3a5f,#0ea5e9)'
    ];
    return list.map((batch, index) => {
      const favKey = store ? store.makeFavKey('course', batch.id) : `course:${batch.id}`;
      const saved = state.favKeySet.has(favKey);
      const prog = getBatchProgressStats(batch.id);
      const art = batch.image
        ? `<img src="${escapeHtml(batch.image)}" alt="${escapeHtml(batch.name)}" loading="lazy" decoding="async" width="640" height="360" onload="this.classList.toggle('portrait', this.naturalHeight > this.naturalWidth)" onerror="this.remove()">`
        : '';
      const progressHtml = prog.watched > 0
        ? `<div class="course-progress">
            <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, Math.round((prog.completed / Math.max(1, prog.watched)) * 100))}%"></div></div>
            <div class="progress-caption"><span>${prog.completed} completed</span><span>${prog.watched} watched</span></div>
          </div>`
        : '';
      return `<article class="course-card glass-sheen" tabindex="0" role="button" data-open-course="${escapeHtml(batch.id)}">
        <div class="course-art" style="background:${palettes[index % palettes.length]}">
          ${art}
          <span class="art-tag">${escapeHtml(batch.meta || 'Course')}</span>
          <button class="fav-btn ${saved ? 'saved' : ''}" type="button" data-toggle-fav-course="${escapeHtml(batch.id)}" aria-label="${saved ? 'Remove course from favorites' : 'Save course to favorites'}" title="${saved ? 'Saved' : 'Save course'}">${saved ? '★' : '☆'}</button>
        </div>
        <div class="course-body">
          <h3>${escapeHtml(batch.name)}</h3>
          ${progressHtml}
          <div class="course-meta">
            <span>${prog.watched > 0 ? 'Continue course' : 'Explore syllabus'}</span>
            <span class="course-open">${prog.watched > 0 ? 'Continue →' : 'Open →'}</span>
          </div>
        </div>
      </article>`;
    }).join('');
  }

  function renderCourses() {
    const list = getFilteredCourses();
    const homeGrid = $('home-course-grid');
    const allGrid = $('all-course-grid');
    const emptyMsg = '<div class="empty-state" style="grid-column:1/-1">No matching courses found. Try adjusting your search or filter.</div>';

    if (homeGrid) {
      const homeList = list.slice(0, 6);
      homeGrid.innerHTML = homeList.length ? renderCourseCards(homeList) : emptyMsg;
    }
    if (allGrid) {
      allGrid.innerHTML = list.length ? renderCourseCards(list) : emptyMsg;
    }
  }

  function populateLiveCourseSelect() {
    const sel = $('live-course-select');
    if (!sel) return;
    const currentId = state.currentBatch?.id || '';
    sel.innerHTML = '<option value="">Select a course…</option>' + state.batches.map((b) =>
      `<option value="${escapeHtml(b.id)}" ${b.id === currentId ? 'selected' : ''}>${escapeHtml(b.name)}</option>`
    ).join('');
  }

  /* -------------------- Continue Learning & History Views -------------------- */
  function renderContinueCard(item) {
    const pct = Math.min(100, Math.max(0, Number(item.percent) || 0));
    const timeLabel = item.duration > 0
      ? `${formatDuration(item.currentTime)} / ${formatDuration(item.duration)}`
      : formatDuration(item.currentTime);
    return `<article class="media-card glass-sheen">
      <div class="media-card-top">
        <span class="media-badge ${item.completed ? 'done' : ''}">${item.completed ? '✓ Completed' : `${Math.round(pct)}% watched`}</span>
        <span class="muted" style="font-size:11px;">${escapeHtml(formatRelativeTime(item.lastWatchedAt))}</span>
      </div>
      <h4>${escapeHtml(item.title)}</h4>
      <div class="media-sub">${escapeHtml([item.batchName, item.subjectName].filter(Boolean).join(' · ') || 'Recorded Lecture')}</div>
      <div>
        <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${pct}%"></div></div>
        <div class="progress-caption"><span>${escapeHtml(timeLabel)}</span><span>${Math.round(pct)}%</span></div>
      </div>
      <div class="media-actions">
        <button class="small-btn" type="button" data-resume-history="${escapeHtml(item.contentKey)}">▶ Resume</button>
        <button class="small-btn secondary" type="button" data-toggle-complete-key="${escapeHtml(item.contentKey)}">${item.completed ? 'Mark Unwatched' : '✓ Mark Done'}</button>
      </div>
    </article>`;
  }

  function renderContinueViews() {
    const inProgress = state.history.filter((h) => !h.completed && h.percent > 0);
    const homeSec = $('home-continue-section');
    const homeGrid = $('home-continue-grid');
    const pageGrid = $('continue-page-grid');

    if (homeSec && homeGrid) {
      if (inProgress.length) {
        homeSec.classList.remove('hidden');
        homeGrid.innerHTML = inProgress.slice(0, 3).map(renderContinueCard).join('');
      } else {
        homeSec.classList.add('hidden');
        homeGrid.innerHTML = '';
      }
    }

    if (pageGrid) {
      pageGrid.innerHTML = inProgress.length
        ? inProgress.map(renderContinueCard).join('')
        : '<div class="empty-state" style="grid-column:1/-1">Lectures you start watching will appear here so you can resume right where you left off.</div>';
    }
  }

  function renderHistoryView() {
    const box = $('history-list');
    if (!box) return;
    const q = state.globalQuery.trim().toLowerCase();
    let list = [...state.history];
    if (state.historyFilter === 'completed') list = list.filter((i) => i.completed);
    else if (state.historyFilter === 'inprogress') list = list.filter((i) => !i.completed);
    if (q) {
      list = list.filter((i) =>
        (i.title || '').toLowerCase().includes(q) ||
        (i.batchName || '').toLowerCase().includes(q) ||
        (i.subjectName || '').toLowerCase().includes(q)
      );
    }

    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No watched lectures match this filter yet.</div>';
      return;
    }

    box.innerHTML = list.map((item) => {
      const pct = Math.min(100, Math.max(0, Number(item.percent) || 0));
      const meta = [item.batchName, item.subjectName, formatRelativeTime(item.lastWatchedAt)].filter(Boolean).join(' · ');
      return `<div class="content-item">
        <div class="content-thumb ${item.completed ? 'done' : 'video'}">${item.completed ? '✓' : '▶'}</div>
        <div class="row-main">
          <strong>${escapeHtml(item.title)}</strong>
          <small>${escapeHtml(meta || 'Recorded Lecture')} · ${formatDuration(item.currentTime)}${item.duration ? ' / ' + formatDuration(item.duration) : ''}</small>
          <div class="inline-progress"><div class="progress-bar-track"><div class="progress-bar-fill" style="width:${pct}%"></div></div></div>
        </div>
        <div class="row-actions">
          <button class="small-btn ${item.completed ? 'completed' : 'secondary'}" type="button" data-toggle-complete-key="${escapeHtml(item.contentKey)}">${item.completed ? '✓ Completed' : 'Mark Done'}</button>
          <button class="small-btn" type="button" data-resume-history="${escapeHtml(item.contentKey)}">${item.completed ? 'Replay' : 'Resume'}</button>
          <button class="small-btn secondary" type="button" data-remove-history="${escapeHtml(item.contentKey)}" aria-label="Remove from history" title="Remove">✕</button>
        </div>
      </div>`;
    }).join('');
  }

  /* -------------------- Favorites View -------------------- */
  function renderFavoritesView() {
    const box = $('favorites-list');
    if (!box) return;
    const q = state.globalQuery.trim().toLowerCase();
    let list = [...state.favorites];
    if (state.favFilter !== 'all') list = list.filter((f) => f.type === state.favFilter);
    if (q) {
      list = list.filter((f) =>
        (f.title || '').toLowerCase().includes(q) ||
        (f.batchName || '').toLowerCase().includes(q) ||
        (f.subjectName || '').toLowerCase().includes(q)
      );
    }

    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No saved favorites yet. Tap ☆ on any course, subject, chapter, lecture, or PDF to bookmark it here.</div>';
      return;
    }

    const typeMeta = {
      course: { icon: '▦', cls: 'video', label: 'Course' },
      subject: { icon: '▤', cls: 'video', label: 'Subject' },
      chapter: { icon: '§', cls: 'dpp', label: 'Chapter' },
      lecture: { icon: '▶', cls: 'video', label: 'Lecture' },
      resource: { icon: '📄', cls: 'pdf', label: 'Note / PDF' }
    };

    box.innerHTML = list.map((fav) => {
      const m = typeMeta[fav.type] || typeMeta.lecture;
      const sub = [m.label, fav.batchName, fav.subjectName, fav.topicName].filter(Boolean).join(' · ');
      return `<div class="content-item">
        <div class="content-thumb ${m.cls}">${m.icon}</div>
        <div class="row-main">
          <strong>${escapeHtml(fav.title)}</strong>
          <small>${escapeHtml(sub)}</small>
        </div>
        <div class="row-actions">
          <button class="small-btn" type="button" data-open-favorite="${escapeHtml(fav.favKey)}">Open ↗</button>
          <button class="small-btn secondary" type="button" data-remove-favorite="${escapeHtml(fav.favKey)}" aria-label="Remove favorite" title="Remove">✕</button>
        </div>
      </div>`;
    }).join('');
  }

  async function openFavoriteItem(favKey) {
    const fav = state.favorites.find((f) => f.favKey === favKey);
    if (!fav) return;

    if (fav.type === 'course') {
      const batch = state.batches.find((b) => b.id === fav.batchId) || { id: fav.batchId, name: fav.title, image: fav.thumbnail || '' };
      await openBatch(batch);
      return;
    }
    if (fav.type === 'lecture') {
      openRecordedPlayer({
        id: fav.id,
        title: fav.title,
        batchId: fav.batchId,
        batchName: fav.batchName,
        subjectId: fav.subjectId,
        subjectName: fav.subjectName,
        tagId: fav.topicId,
        topicName: fav.topicName
      });
      return;
    }
    if (fav.type === 'resource') {
      if (fav.url && /^https?:\/\//i.test(fav.url)) {
        window.open(fav.url, '_blank', 'noopener');
      } else {
        showToast('Resource link is unavailable — open its chapter to refresh.');
      }
      return;
    }
    if (fav.type === 'subject') {
      const batch = state.batches.find((b) => b.id === fav.batchId) || { id: fav.batchId, name: fav.batchName || 'Course', image: '' };
      await openBatch(batch);
      const foundSub = state.subjects.find((s) => String(s._id || s.subjectId) === String(fav.subjectId));
      if (foundSub) {
        await openSubject(fav.subjectId);
      } else {
        showToast('This subject may have been renamed or moved in the course.');
      }
      return;
    }
    if (fav.type === 'chapter') {
      const batch = state.batches.find((b) => b.id === fav.batchId) || { id: fav.batchId, name: fav.batchName || 'Course', image: '' };
      await openBatch(batch);
      if (fav.subjectId) {
        await openSubject(fav.subjectId);
        const foundTopic = state.chapters.find((c) => String(c._id) === String(fav.topicId));
        if (foundTopic) await openTopic(fav.topicId);
        else showToast('This chapter may have been updated in the course.');
      }
    }
  }

  /* -------------------- Course Workspace: Subjects & Live -------------------- */
  function updateCourseFavButton() {
    const btn = $('course-fav-btn');
    if (!btn || !state.currentBatch) return;
    const key = store ? store.makeFavKey('course', state.currentBatch.id) : `course:${state.currentBatch.id}`;
    const saved = state.favKeySet.has(key);
    btn.textContent = saved ? '★ Saved in Favorites' : '☆ Save Course';
  }

  async function openBatch(batch) {
    state.currentBatch = batch;
    state.currentSubject = null;
    state.currentTopic = null;

    if ($('course-title')) $('course-title').textContent = batch.name;
    if ($('course-banner-title')) $('course-banner-title').textContent = batch.name;
    if ($('course-subtitle')) $('course-subtitle').textContent = batch.meta ? `${batch.meta} · Course Workspace` : 'Course Workspace';
    if ($('subject-list')) $('subject-list').innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div>';
    if ($('course-live-list')) $('course-live-list').innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div>';

    updateCourseFavButton();
    populateLiveCourseSelect();
    setView('course');

    try { localStorage.setItem('msm_last_batch_id', batch.id); } catch (_) {}
    if (store) store.setPrefs({ lastBatchId: batch.id, lastBatchName: batch.name });

    await Promise.allSettled([loadBatchDetails(), loadTodayClasses()]);
  }

  async function loadBatchDetails(forceRefresh = false) {
    const batchId = state.currentBatch?.id;
    if (!batchId) return;
    try {
      const response = await fetchWithSWR(
        `batch:${batchId}:details`,
        30 * 60 * 1000,
        () => api('pw_btch_dtl', { batchId }),
        {
          forceRefresh,
          onRevalidated: (fresh) => {
            if (state.currentBatch?.id === batchId) {
              state.batchDetails = fresh?.data || fresh;
              state.subjects = Array.isArray(state.batchDetails?.subjects) ? state.batchDetails.subjects : [];
              renderSubjects();
            }
          }
        }
      );
      state.batchDetails = response?.data || response;
      state.subjects = Array.isArray(state.batchDetails?.subjects) ? state.batchDetails.subjects : [];
      if ($('stat-subjects')) $('stat-subjects').textContent = String(state.subjects.length);
      if ($('subject-count-label')) $('subject-count-label').textContent = `${state.subjects.length} subjects`;
      renderSubjects();
    } catch (error) {
      state.subjects = [];
      if ($('stat-subjects')) $('stat-subjects').textContent = '—';
      setPanelMessage('subject-list', `Could not load subjects: ${error.message}`, true, 'subjects');
    }
  }

  function renderSubjects() {
    if (!state.subjects.length) {
      setPanelMessage('subject-list', 'No subjects were returned for this course.');
      return;
    }
    $('subject-list').innerHTML = state.subjects.map((subject) => {
      const id = String(subject._id || subject.subjectId || '');
      const label = subject.subject || subject.name || 'Subject';
      const initials = label.slice(0, 2).toUpperCase();
      const favKey = store ? store.makeFavKey('subject', [state.currentBatch.id, id]) : `subject:${state.currentBatch.id}:${id}`;
      const saved = state.favKeySet.has(favKey);
      return `<div class="subject-item" role="button" tabindex="0" data-open-subject="${escapeHtml(id)}">
        <span class="subject-icon">${escapeHtml(initials)}</span>
        <span class="row-main">
          <strong>${escapeHtml(label)}</strong>
          <small>Chapters, lectures, notes &amp; practice</small>
        </span>
        <button class="fav-btn inline ${saved ? 'saved' : ''}" type="button" data-toggle-fav-subject="${escapeHtml(id)}" aria-label="Favorite subject">${saved ? '★' : '☆'}</button>
        <span class="chev" aria-hidden="true">›</span>
      </div>`;
    }).join('');
  }

  /* -------------------- Live Classes -------------------- */
  function classInfo(entry) {
    const details = entry?.data || entry?.videoDetails || entry?.data?.videoDetails || entry;
    const start = details?.startTime ? new Date(details.startTime) : null;
    const end = details?.endTime ? new Date(details.endTime) : null;
    const now = Date.now();
    const cancelled = /cancel/i.test(details?.status || '');
    const live = !cancelled && (details?.status === 'LIVE' || (start && end && start.getTime() <= now && end.getTime() >= now));
    const ended = !cancelled && end && end.getTime() < now && details?.status !== 'LIVE';
    const subjectId = details?.subjectId?._id || details?.subjectId || '';
    const liveId = entry?._id || details?._id || '';
    const tagId = details?.tags?.[0]?._id || '';
    const videoId = details?._id || entry?._id || '';
    return {
      details, live, ended, cancelled, subjectId, liveId, tagId, videoId,
      title: details?.topic || details?.name || 'Class session',
      time: start ? start.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : 'Time not set',
      thumb: resolveMediaUrl(details?.videoDetails?.image || entry?.videoDetails?.image || details?.image || entry?.image)
    };
  }

  function playerUrl(info, batchId) {
    const params = new URLSearchParams();
    params.set('videoId', info.videoId);
    params.set('batchId', batchId);
    if (info.subjectId) params.set('subjectId', info.subjectId);
    if (info.liveId) params.set('liveId', info.liveId);
    if (info.tagId) params.set('tagId', info.tagId);
    params.set('title', info.title || 'Class');
    return `/SAGE/player/?${params.toString()}`;
  }

  function renderLiveEntries(entries, targetId) {
    const items = (entries || []).filter((entry) => entry && (entry.type === 'LECTURE' || entry.data || entry.videoDetails)).map(classInfo);
    state.todayClasses = items;
    const activeCount = items.filter((item) => !item.cancelled && (!item.ended || item.live)).length;
    if ($('stat-live')) $('stat-live').textContent = String(activeCount);
    if ($('nav-badge-live')) $('nav-badge-live').textContent = String(activeCount);

    if (!items.length) {
      setPanelMessage(targetId, 'No live or scheduled classes for today.');
      return;
    }
    $(targetId).innerHTML = items.map((info, index) => {
      const badge = info.cancelled
        ? '<span class="tag ended">CANCELLED</span>'
        : info.live
          ? '<span class="tag live-dot">LIVE NOW</span>'
          : info.ended
            ? '<span class="tag ended">ENDED · REPLAY</span>'
            : '<span class="tag upcoming">UPCOMING</span>';
      const action = info.cancelled
        ? '<button class="small-btn secondary" disabled type="button">Unavailable</button>'
        : info.ended
          ? `<button class="small-btn" data-play-live="${index}" type="button">Watch Replay ↗</button>`
          : info.live
            ? `<button class="small-btn" data-play-live="${index}" type="button">Join Live ↗</button>`
            : '<button class="small-btn secondary" disabled type="button">Scheduled</button>';
      const thumb = info.thumb
        ? `<img src="${escapeHtml(info.thumb)}" alt="" loading="lazy" onerror="this.remove()">`
        : '▶';
      return `<div class="live-item">
        <div class="live-mark">${thumb}</div>
        <div class="row-main">${badge}<strong>${escapeHtml(info.title)}</strong><small>${escapeHtml(info.time)}</small></div>
        <div class="row-actions">${action}</div>
      </div>`;
    }).join('');
  }

  async function loadTodayClasses() {
    if (!state.currentBatch?.id) return;
    const targets = ['course-live-list', 'home-live-list', 'live-page-list'];
    targets.forEach((id) => {
      if ($(id)) $(id).innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div>';
    });
    try {
      const response = await api('pw_tdy_sch', { batchId: state.currentBatch.id });
      const entries = Array.isArray(response?.data) ? response.data : extractArray(response);
      targets.forEach((id) => { if ($(id)) renderLiveEntries(entries, id); });
    } catch (error) {
      targets.forEach((id) => setPanelMessage(id, `Could not load today’s schedule: ${error.message}`, true, 'live'));
      if ($('stat-live')) $('stat-live').textContent = '—';
    }
  }

  /* -------------------- Chapters -------------------- */
  function updateSubjectFavButton() {
    const btn = $('subject-fav-btn');
    if (!btn || !state.currentBatch || !state.currentSubject) return;
    const key = store ? store.makeFavKey('subject', [state.currentBatch.id, state.currentSubject.id]) : '';
    const saved = state.favKeySet.has(key);
    btn.classList.toggle('saved', saved);
    btn.textContent = saved ? '★' : '☆';
  }

  async function openSubject(id) {
    const subject = state.subjects.find((item) => String(item._id || item.subjectId) === String(id));
    if (!subject) return;
    state.currentSubject = {
      id: String(subject._id || subject.subjectId),
      internalId: String(subject.subjectId || subject._id),
      name: subject.subject || subject.name || 'Subject'
    };
    state.chapterQuery = '';
    if ($('chapter-search')) $('chapter-search').value = '';
    if ($('subject-title')) $('subject-title').textContent = state.currentSubject.name;
    if ($('subject-subtitle')) $('subject-subtitle').textContent = `${state.currentBatch?.name || 'Course'} · Chapters & Units`;
    if ($('chapter-list')) $('chapter-list').innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div>';
    updateSubjectFavButton();
    setView('chapters');
    await loadChapters('UNITS');
  }

  async function loadChapters(tagType, forceRefresh = false) {
    const batchId = state.currentBatch?.id;
    const subjectId = state.currentSubject?.id;
    if (!batchId || !subjectId) return;

    try {
      const all = await fetchWithSWR(
        `chapters:${batchId}:${subjectId}:${tagType}`,
        20 * 60 * 1000,
        async () => {
          const collected = [];
          let page = 1;
          while (page <= 12) {
            const response = await api('pw_sub_topics', { batchId, subjectId, page, tagType, limit: 50 });
            const nodes = extractArray(response);
            collected.push(...nodes);
            if (nodes.length < 50) break;
            page += 1;
          }
          return collected;
        },
        {
          forceRefresh,
          onRevalidated: (fresh) => {
            if (state.currentSubject?.id === subjectId) {
              state.chapters = fresh;
              renderChapters();
            }
          }
        }
      );
      state.chapters = all;
      renderChapters();
    } catch (error) {
      setPanelMessage('chapter-list', `Could not load chapters: ${error.message}`, true, 'chapters');
    }
  }

  function renderChapters() {
    const q = state.chapterQuery.trim().toLowerCase();
    const list = q ? state.chapters.filter((c) => (c.name || '').toLowerCase().includes(q)) : state.chapters;
    if (!list.length) {
      setPanelMessage('chapter-list', q ? 'No chapters match your filter.' : 'No chapters were returned for this subject.');
      return;
    }
    $('chapter-list').innerHTML = list.map((chapter, index) => {
      const id = String(chapter._id || '');
      const favKey = store ? store.makeFavKey('chapter', [state.currentBatch.id, state.currentSubject.id, id]) : '';
      const saved = state.favKeySet.has(favKey);
      const videos = Number(chapter.videos ?? chapter.lectureVideos ?? 0);
      const notes = Number(chapter.notes ?? 0);
      const exercises = Number(chapter.exercises ?? 0);
      return `<div class="chapter-item" role="button" tabindex="0" data-open-topic="${escapeHtml(id)}">
        <span class="subject-icon">${String(index + 1).padStart(2, '0')}</span>
        <span class="row-main">
          <strong>${escapeHtml(chapter.name || 'Untitled Chapter')}</strong>
          <small>${videos} videos · ${notes} notes · ${exercises} practice items</small>
        </span>
        <button class="fav-btn inline ${saved ? 'saved' : ''}" type="button" data-toggle-fav-chapter="${escapeHtml(id)}" aria-label="Favorite chapter">${saved ? '★' : '☆'}</button>
        <span class="chev" aria-hidden="true">›</span>
      </div>`;
    }).join('');
  }

  /* -------------------- Chapter Content & Accurate Classification -------------------- */
  function updateTopicFavButton() {
    const btn = $('topic-fav-btn');
    if (!btn || !state.currentBatch || !state.currentSubject || !state.currentTopic) return;
    const key = store ? store.makeFavKey('chapter', [state.currentBatch.id, state.currentSubject.id, state.currentTopic.id]) : '';
    const saved = state.favKeySet.has(key);
    btn.classList.toggle('saved', saved);
    btn.textContent = saved ? '★' : '☆';
  }

  async function openTopic(id) {
    const topic = state.chapters.find((item) => String(item._id) === String(id));
    if (!topic) return;
    state.currentTopic = { id: String(topic._id), name: topic.name || 'Chapter' };
    state.contentQuery = '';
    if ($('content-search')) $('content-search').value = '';
    if ($('topic-title')) $('topic-title').textContent = state.currentTopic.name;
    if ($('topic-subtitle')) $('topic-subtitle').textContent = `${state.currentSubject?.name || 'Subject'} · Lectures, notes, PDFs & DPPs`;
    state.contentFilter = 'ALL';
    document.querySelectorAll('[data-filter]').forEach((button) => button.classList.toggle('active', button.dataset.filter === 'ALL'));
    updateTopicFavButton();
    setView('content');
    await loadContent('ALL');
  }

  function classifyContentItem(wrapper, filter, index) {
    const item = wrapper?.data || wrapper || {};
    const rawType = String(wrapper?.type || item?.type || filter || '').toUpperCase();
    const id = String(item?._id || item?.id || item?.dppQuizDetails?.test?._id || '');
    const attachment = item?.attachment || item?.homeworkIds?.[0]?.attachmentIds?.[0] || item?.attachments?.[0];
    const pdfFromAttachment = resolveMediaUrl(attachment);
    const rawUrl = resolveMediaUrl(item?.url || item?.pdfUrl || item?.fileUrl || item?.documentUrl || item?.document_url);
    const title = pickContentTitle(item, attachment, rawType, rawUrl || pdfFromAttachment);
    const looksLikePdf = /\.pdf(\?|$)/i.test(rawUrl) || /\.pdf(\?|$)/i.test(pdfFromAttachment) || rawType === 'NOTES' || rawType === 'DPP_PDF' || rawType.includes('PDF');

    const streamCandidate = item?.videoDetails?.videoUrl || item?.videoDetails?.video_url || item?.videoDetails?.url || item?.videoUrl || item?.video_url || (!looksLikePdf ? item?.url : '');
    const hasVideoUrl = typeof streamCandidate === 'string' && /^https?:\/\//i.test(streamCandidate) && !/\.pdf(\?|$)/i.test(streamCandidate);

    const isVideo = !looksLikePdf && (
      rawType === 'LECTURE' ||
      rawType === 'DPP_VIDEOS' ||
      rawType === 'BATCH_SCHEDULE_VIDEO' ||
      Boolean(item?.isVideoLecture) ||
      Boolean(item?.videoDetails) ||
      hasVideoUrl
    );

    const pdfUrl = looksLikePdf
      ? (pdfFromAttachment || (rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : ''))
      : (pdfFromAttachment || (item?.pdfUrl && /^https?:\/\//i.test(item.pdfUrl) ? item.pdfUrl : ''));

    const isDppTest = rawType === 'DPP_TEST' || Boolean(item?.dppQuizDetails);
    const kind = isVideo ? 'video' : (pdfUrl ? 'pdf' : (isDppTest ? 'dpp' : 'resource'));
    const label = isVideo
      ? (rawType === 'DPP_VIDEOS' ? 'DPP Video' : 'Video Lecture')
      : (rawType === 'DPP_PDF' ? 'DPP PDF' : (rawType === 'NOTES' || pdfUrl ? 'Notes / PDF' : (isDppTest ? 'DPP / Practice' : 'Resource')));

    const thumb = resolveMediaUrl(item?.videoDetails?.image || item?.thumbnail || item?.thumbnailUrl || item?.image || item?.previewImage || attachment?.thumbnail || attachment?.previewImage || attachment?.image);
    const duration = item?.videoDetails?.duration || item?.duration || '';

    return {
      id,
      title,
      rawType,
      kind,
      label,
      isVideo,
      streamUrl: hasVideoUrl ? streamCandidate : '',
      pdfUrl: /^https?:\/\//i.test(pdfUrl) ? pdfUrl : '',
      thumb,
      duration: typeof duration === 'string' || typeof duration === 'number' ? String(duration) : ''
    };
  }

  async function loadContent(filter, append = false) {
    state.contentFilter = filter;
    if (!append) {
      state.contentPage = 1;
      state.contentSkip = 0;
      state.contentSeen.clear();
      state.contentItems = [];
      if ($('content-list')) $('content-list').innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div>';
    } else {
      $('content-more').disabled = true;
      $('content-more').textContent = 'Loading…';
    }
    $('content-more-wrap')?.classList.add('hidden');

    try {
      let nodes = [];
      const subjectId = state.currentSubject.id || state.currentSubject.internalId;
      if (filter === 'DPP_TEST') {
        const response = await api('pw_dpp_lst', { page: state.contentPage, batchId: state.currentBatch.id, subjectId, chapterId: state.currentTopic.id, limit: 50 });
        nodes = extractArray(response);
      } else if (filter === 'LECTURE' || filter === 'DPP_VIDEOS') {
        const contentType = filter === 'LECTURE' ? 'videos' : 'exercises-videos';
        const response = await api('pw_v2_list', { batchId: state.currentBatch.id, subjectId, tagId: state.currentTopic.id, contentType, page: state.contentPage, limit: 50 });
        nodes = extractArray(response).map((item) => ({ type: filter, data: item }));
      } else {
        let allV2Videos = [];
        if (filter === 'ALL') {
          try {
            const v2Response = await api('pw_v2_list', { batchId: state.currentBatch.id, subjectId, tagId: state.currentTopic.id, contentType: 'videos', page: state.contentPage, limit: 50 });
            allV2Videos = extractArray(v2Response);
          } catch (_) {}
        }
        const response = await api('pw_sch_cntnt', { batchId: state.currentBatch.id, subjectId, page: state.contentPage, skip: state.contentSkip, limit: 50, contentType: filter, tagId: state.currentTopic.id });
        nodes = extractArray(response);
        if (filter === 'ALL' && allV2Videos.length) {
          const urlMap = new Map(allV2Videos.map((item) => [item._id, item.url || item.videoDetails?.videoUrl]).filter((entry) => entry[1]));
          nodes.forEach((wrapper) => {
            const item = wrapper?.data || wrapper;
            if (item && urlMap.has(item._id)) {
              item.videoDetails = item.videoDetails || {};
              item.videoDetails.videoUrl = urlMap.get(item._id);
              item.url = urlMap.get(item._id);
            }
          });
        }
      }

      let added = 0;
      nodes.forEach((wrapper, idx) => {
        const normalized = classifyContentItem(wrapper, filter, state.contentItems.length + idx);
        const dedupeId = normalized.id || `${normalized.kind}:${normalized.title}`;
        if (state.contentSeen.has(dedupeId)) return;
        state.contentSeen.add(dedupeId);
        state.contentItems.push(normalized);
        added += 1;
      });

      // Persist chapter video playlist for Prev/Next in the player
      const videoPlaylist = state.contentItems.filter((i) => i.isVideo && i.id);
      if (store && videoPlaylist.length) {
        store.savePlaylist(state.currentBatch.id, subjectId, state.currentTopic.id, videoPlaylist);
      }

      rerenderLoadedContent();
      state.contentSkip += nodes.length;
      state.contentPage += 1;
      if (nodes.length >= 20 && added > 0) $('content-more-wrap')?.classList.remove('hidden');
      else $('content-more-wrap')?.classList.add('hidden');
    } catch (error) {
      if (!append) setPanelMessage('content-list', `Could not load chapter content: ${error.message}`, true, 'content');
      else showToast(`Could not load more items: ${error.message}`);
    } finally {
      if ($('content-more')) {
        $('content-more').disabled = false;
        $('content-more').textContent = 'Load more';
      }
    }
  }

  function rerenderLoadedContent() {
    const box = $('content-list');
    if (!box) return;
    const q = state.contentQuery.trim().toLowerCase();
    const list = q ? state.contentItems.filter((i) => i.title.toLowerCase().includes(q) || i.label.toLowerCase().includes(q)) : state.contentItems;

    if (!list.length) {
      setPanelMessage('content-list', q ? 'No items match your search in this chapter.' : 'No items were returned for this category.');
      return;
    }

    const batchId = state.currentBatch?.id || '';
    box.innerHTML = list.map((item, idx) => {
      const contentKey = store ? store.makeContentKey(batchId, item.id) : `${batchId}:${item.id}`;
      const progress = item.isVideo && item.id ? (state.historyMap.get(contentKey) || state.historyMap.get(item.id)) : null;
      const isDone = Boolean(progress?.completed);
      const pct = Math.min(100, Math.max(0, Number(progress?.percent) || 0));

      const favType = item.isVideo ? 'lecture' : 'resource';
      const favKey = store ? store.makeFavKey(favType, [batchId, item.id || item.title]) : '';
      const isFav = state.favKeySet.has(favKey);

      const icon = isDone ? '✓' : (item.isVideo ? '▶' : (item.kind === 'pdf' ? '📄' : '✎'));
      const thumbHtml = item.thumb
        ? `<img src="${escapeHtml(item.thumb)}" alt="${escapeHtml(item.title)}" loading="lazy" decoding="async" width="96" height="96" onerror="this.remove()">`
        : icon;

      const progBar = item.isVideo && pct > 0
        ? `<div class="inline-progress"><div class="progress-bar-track"><div class="progress-bar-fill" style="width:${pct}%"></div></div></div>`
        : '';

      const metaParts = [item.label];
      if (!item.isVideo && (item.kind === 'pdf' || item.rawType === 'NOTES')) {
        if (state.currentSubject?.name) metaParts.push(state.currentSubject.name);
        if (state.currentTopic?.name) metaParts.push(state.currentTopic.name);
      }
      if (item.duration) metaParts.push(item.duration);
      if (isDone) metaParts.push('Completed');
      else if (pct > 0) metaParts.push(`${Math.round(pct)}% watched`);

      const originalIndex = state.contentItems.indexOf(item);
      let primaryAction = '<span class="tag ended">RESOURCE</span>';
      if (item.isVideo && item.id) {
        primaryAction = '';
      } else if (item.pdfUrl) {
        primaryAction = `<a class="small-btn" href="${escapeHtml(item.pdfUrl)}" target="_blank" rel="noopener">Open PDF ↗</a>`;
      }

      const completeBtn = item.isVideo && item.id
        ? `<button class="small-btn ${isDone ? 'completed' : 'secondary'}" type="button" data-toggle-complete-index="${originalIndex}" title="${isDone ? 'Mark as unwatched' : 'Mark as completed'}">${isDone ? '✓ Done' : '✓'}</button>`
        : '';
      const playableAttrs = item.isVideo && item.id
        ? ` is-playable" data-play-index="${originalIndex}" role="button" tabindex="0" aria-label="Play ${escapeHtml(item.title)}"`
        : '"';

      return `<div class="content-item${playableAttrs}>
        <div class="content-thumb ${isDone ? 'done' : item.kind}">${thumbHtml}</div>
        <div class="row-main">
          <strong>${escapeHtml(item.title)}</strong>
          <small>${escapeHtml(metaParts.join(' · '))}</small>
          ${progBar}
        </div>
        <div class="row-actions">
          ${completeBtn}
          <button class="fav-btn inline ${isFav ? 'saved' : ''}" type="button" data-toggle-fav-content="${originalIndex}" aria-label="Favorite item">${isFav ? '★' : '☆'}</button>
          ${primaryAction}
        </div>
      </div>`;
    }).join('');
  }

  /* -------------------- Launching the Unified Player -------------------- */
  function openRecordedPlayer(meta) {
    const url = new URL('/SAGE/player/', location.origin);
    url.searchParams.set('videoId', meta.id);
    url.searchParams.set('lectureId', meta.id);
    url.searchParams.set('batchId', meta.batchId || '');
    if (meta.subjectId) url.searchParams.set('subjectId', meta.subjectId);
    if (meta.tagId) url.searchParams.set('tagId', meta.tagId);
    url.searchParams.set('title', meta.title || 'Recorded Class');
    if (typeof meta.streamUrl === 'string' && /^https?:\/\//i.test(meta.streamUrl)) {
      url.searchParams.set('vUrl', meta.streamUrl);
    }
    // Pass optional display metadata in sessionStorage so history shows rich course/subject names
    try {
      sessionStorage.setItem(`msm_meta_${meta.id}`, JSON.stringify({
        batchName: meta.batchName || '',
        subjectName: meta.subjectName || '',
        topicName: meta.topicName || '',
        thumbnail: meta.thumbnail || ''
      }));
    } catch (_) {}
    window.open(url.href, '_blank', 'noopener');
  }

  function playLive(index) {
    const info = state.todayClasses[index];
    if (!info || info.cancelled || !state.currentBatch) return;
    const url = playerUrl(info, state.currentBatch.id);
    window.open(new URL(url, location.origin).href, '_blank', 'noopener');
  }

  /* -------------------- Global Click Delegation -------------------- */
  async function handleClick(event) {
    // 1. Favorite toggles (must run before card open)
    const favCourse = event.target.closest('[data-toggle-fav-course]');
    if (favCourse && store) {
      event.stopPropagation();
      const b = state.batches.find((x) => x.id === favCourse.dataset.toggleFavCourse);
      if (!b) return;
      const res = await store.toggleFavorite({
        favKey: store.makeFavKey('course', b.id),
        type: 'course', id: b.id, batchId: b.id, batchName: b.name, title: b.name, thumbnail: b.image
      });
      showToast(res.saved ? 'Course saved to Favorites' : 'Removed from Favorites');
      await refreshLibraryState();
      return;
    }

    const favSub = event.target.closest('[data-toggle-fav-subject]');
    if (favSub && store && state.currentBatch) {
      event.stopPropagation();
      const s = state.subjects.find((x) => String(x._id || x.subjectId) === favSub.dataset.toggleFavSubject);
      if (!s) return;
      const sid = String(s._id || s.subjectId);
      const name = s.subject || s.name || 'Subject';
      const res = await store.toggleFavorite({
        favKey: store.makeFavKey('subject', [state.currentBatch.id, sid]),
        type: 'subject', id: sid, batchId: state.currentBatch.id, batchName: state.currentBatch.name,
        subjectId: sid, subjectName: name, title: name
      });
      showToast(res.saved ? 'Subject saved to Favorites' : 'Removed from Favorites');
      await refreshLibraryState();
      renderSubjects();
      return;
    }

    const favChap = event.target.closest('[data-toggle-fav-chapter]');
    if (favChap && store && state.currentBatch && state.currentSubject) {
      event.stopPropagation();
      const c = state.chapters.find((x) => String(x._id) === favChap.dataset.toggleFavChapter);
      if (!c) return;
      const cid = String(c._id);
      const res = await store.toggleFavorite({
        favKey: store.makeFavKey('chapter', [state.currentBatch.id, state.currentSubject.id, cid]),
        type: 'chapter', id: cid, batchId: state.currentBatch.id, batchName: state.currentBatch.name,
        subjectId: state.currentSubject.id, subjectName: state.currentSubject.name,
        topicId: cid, topicName: c.name || 'Chapter', title: c.name || 'Chapter'
      });
      showToast(res.saved ? 'Chapter saved to Favorites' : 'Removed from Favorites');
      await refreshLibraryState();
      renderChapters();
      return;
    }

    const favContent = event.target.closest('[data-toggle-fav-content]');
    if (favContent && store && state.currentBatch && state.currentSubject && state.currentTopic) {
      event.stopPropagation();
      const item = state.contentItems[Number(favContent.dataset.toggleFavContent)];
      if (!item) return;
      const type = item.isVideo ? 'lecture' : 'resource';
      const res = await store.toggleFavorite({
        favKey: store.makeFavKey(type, [state.currentBatch.id, item.id || item.title]),
        type, id: item.id || item.title,
        batchId: state.currentBatch.id, batchName: state.currentBatch.name,
        subjectId: state.currentSubject.id, subjectName: state.currentSubject.name,
        topicId: state.currentTopic.id, topicName: state.currentTopic.name,
        title: item.title, url: item.pdfUrl || '', contentType: item.label
      });
      showToast(res.saved ? 'Saved to Favorites' : 'Removed from Favorites');
      await refreshLibraryState();
      return;
    }

    // 2. Completion tick toggles
    const compIdx = event.target.closest('[data-toggle-complete-index]');
    if (compIdx && store && state.currentBatch && state.currentSubject && state.currentTopic) {
      event.stopPropagation();
      const item = state.contentItems[Number(compIdx.dataset.toggleCompleteIndex)];
      if (!item || !item.id) return;
      const key = store.makeContentKey(state.currentBatch.id, item.id);
      const existing = state.historyMap.get(key) || state.historyMap.get(item.id);
      const nextDone = !existing?.completed;
      await store.setCompletionStatus({
        videoId: item.id, lectureId: item.id,
        batchId: state.currentBatch.id, batchName: state.currentBatch.name,
        subjectId: state.currentSubject.id, subjectName: state.currentSubject.name,
        tagId: state.currentTopic.id, topicName: state.currentTopic.name,
        title: item.title, thumbnail: item.thumb
      }, nextDone);
      showToast(nextDone ? 'Marked as completed ✓' : 'Marked as unwatched');
      await refreshLibraryState();
      return;
    }

    const compKey = event.target.closest('[data-toggle-complete-key]');
    if (compKey && store) {
      event.stopPropagation();
      const rec = state.historyMap.get(compKey.dataset.toggleCompleteKey);
      if (!rec) return;
      const nextDone = !rec.completed;
      await store.setCompletionStatus(rec, nextDone);
      showToast(nextDone ? 'Marked as completed ✓' : 'Marked as unwatched');
      await refreshLibraryState();
      return;
    }

    const remHist = event.target.closest('[data-remove-history]');
    if (remHist && store) {
      event.stopPropagation();
      await store.removeHistoryItem(remHist.dataset.removeHistory);
      showToast('Removed from watch history');
      await refreshLibraryState();
      return;
    }

    const remFav = event.target.closest('[data-remove-favorite]');
    if (remFav && store) {
      event.stopPropagation();
      await store.removeFavorite(remFav.dataset.removeFavorite);
      showToast('Removed from Favorites');
      await refreshLibraryState();
      return;
    }

    const openFav = event.target.closest('[data-open-favorite]');
    if (openFav) {
      await openFavoriteItem(openFav.dataset.openFavorite);
      return;
    }

    const resumeHist = event.target.closest('[data-resume-history]');
    if (resumeHist) {
      const rec = state.historyMap.get(resumeHist.dataset.resumeHistory);
      if (rec) {
        openRecordedPlayer({
          id: rec.videoId, title: rec.title, batchId: rec.batchId, batchName: rec.batchName,
          subjectId: rec.subjectId, subjectName: rec.subjectName, tagId: rec.tagId, topicName: rec.topicName
        });
      }
      return;
    }

    // 3. Navigation & Workspace Actions
    const nav = event.target.closest('[data-nav]');
    if (nav) {
      const key = nav.dataset.nav;
      if (key === 'current') setView(state.currentBatch ? 'course' : 'empty');
      else setView(key);
      return;
    }

    const courseCard = event.target.closest('[data-open-course]');
    if (courseCard) {
      const batch = state.batches.find((item) => item.id === courseCard.dataset.openCourse);
      if (batch) openBatch(batch);
      return;
    }

    const subRow = event.target.closest('[data-open-subject]');
    if (subRow) { openSubject(subRow.dataset.openSubject); return; }

    const topRow = event.target.closest('[data-open-topic]');
    if (topRow) { openTopic(topRow.dataset.openTopic); return; }

    const playIdx = event.target.closest('[data-play-index]');
    if (playIdx) {
      const item = state.contentItems[Number(playIdx.dataset.playIndex)];
      if (item && item.id) {
        openRecordedPlayer({
          id: item.id, title: item.title, streamUrl: item.streamUrl,
          batchId: state.currentBatch.id, batchName: state.currentBatch.name,
          subjectId: state.currentSubject.id || state.currentSubject.internalId, subjectName: state.currentSubject.name,
          tagId: state.currentTopic.id, topicName: state.currentTopic.name, thumbnail: item.thumb
        });
      }
      return;
    }

    const liveBtn = event.target.closest('[data-play-live]');
    if (liveBtn) { playLive(Number(liveBtn.dataset.playLive)); return; }

    const filterBtn = event.target.closest('[data-filter]');
    if (filterBtn) {
      document.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('active', b === filterBtn));
      loadContent(filterBtn.dataset.filter);
      return;
    }

    const cFilter = event.target.closest('[data-course-filter]');
    if (cFilter) {
      state.courseFilter = cFilter.dataset.courseFilter;
      document.querySelectorAll('[data-course-filter]').forEach((b) => b.classList.toggle('active', b === cFilter));
      renderCourses();
      return;
    }

    const fFilter = event.target.closest('[data-fav-filter]');
    if (fFilter) {
      state.favFilter = fFilter.dataset.favFilter;
      document.querySelectorAll('[data-fav-filter]').forEach((b) => b.classList.toggle('active', b === fFilter));
      renderFavoritesView();
      return;
    }

    const hFilter = event.target.closest('[data-history-filter]');
    if (hFilter) {
      state.historyFilter = hFilter.dataset.historyFilter;
      document.querySelectorAll('[data-history-filter]').forEach((b) => b.classList.toggle('active', b === hFilter));
      renderHistoryView();
      return;
    }

    const retryBtn = event.target.closest('[data-retry]');
    if (retryBtn) {
      const kind = retryBtn.dataset.retry;
      if (kind === 'catalog') loadCatalog(true);
      else if (kind === 'subjects') loadBatchDetails(true);
      else if (kind === 'live') loadTodayClasses();
      else if (kind === 'chapters') loadChapters('UNITS', true);
      else if (kind === 'content') loadContent(state.contentFilter);
      return;
    }

    const back = event.target.closest('[data-back]');
    if (back) { setView(back.dataset.back); return; }
  }

  /* -------------------- Event Listeners -------------------- */
  document.addEventListener('click', handleClick);

  $('global-search')?.addEventListener('input', (e) => {
    state.globalQuery = e.target.value || '';
    renderCourses();
    if (state.view === 'favorites') renderFavoritesView();
    if (state.view === 'history') renderHistoryView();
  });

  $('chapter-search')?.addEventListener('input', (e) => {
    state.chapterQuery = e.target.value || '';
    renderChapters();
  });

  $('content-search')?.addEventListener('input', (e) => {
    state.contentQuery = e.target.value || '';
    rerenderLoadedContent();
  });

  $('course-sort')?.addEventListener('change', (e) => {
    state.courseSort = e.target.value || 'az';
    renderCourses();
  });

  $('live-course-select')?.addEventListener('change', (e) => {
    const batch = state.batches.find((b) => b.id === e.target.value);
    if (batch) {
      state.currentBatch = batch;
      loadTodayClasses();
    }
  });

  $('hero-courses')?.addEventListener('click', () => setView('courses'));
  $('view-all-courses')?.addEventListener('click', () => setView('courses'));
  $('view-all-continue')?.addEventListener('click', () => setView('continue'));
  $('view-all-live')?.addEventListener('click', () => setView('live'));
  $('empty-courses')?.addEventListener('click', () => setView('courses'));

  $('hero-resume-btn')?.addEventListener('click', (e) => {
    const key = e.currentTarget.dataset.resumeKey;
    const rec = key ? state.historyMap.get(key) : null;
    if (rec) {
      openRecordedPlayer({
        id: rec.videoId, title: rec.title, batchId: rec.batchId, batchName: rec.batchName,
        subjectId: rec.subjectId, subjectName: rec.subjectName, tagId: rec.tagId, topicName: rec.topicName
      });
    }
  });

  $('hero-refresh')?.addEventListener('click', () => loadCatalog(true).then(() => showToast('Catalogue refreshed')));
  $('courses-refresh')?.addEventListener('click', () => loadCatalog(true).then(() => showToast('Catalogue refreshed')));
  $('live-refresh')?.addEventListener('click', () => state.currentBatch ? loadTodayClasses().then(() => showToast('Schedule refreshed')) : showToast('Select a course first'));
  $('content-more')?.addEventListener('click', () => loadContent(state.contentFilter, true));

  $('course-fav-btn')?.addEventListener('click', async () => {
    if (!store || !state.currentBatch) return;
    const b = state.currentBatch;
    const res = await store.toggleFavorite({
      favKey: store.makeFavKey('course', b.id),
      type: 'course', id: b.id, batchId: b.id, batchName: b.name, title: b.name, thumbnail: b.image
    });
    showToast(res.saved ? 'Course saved to Favorites' : 'Removed from Favorites');
    await refreshLibraryState();
  });

  $('subject-fav-btn')?.addEventListener('click', async () => {
    if (!store || !state.currentBatch || !state.currentSubject) return;
    const res = await store.toggleFavorite({
      favKey: store.makeFavKey('subject', [state.currentBatch.id, state.currentSubject.id]),
      type: 'subject', id: state.currentSubject.id,
      batchId: state.currentBatch.id, batchName: state.currentBatch.name,
      subjectId: state.currentSubject.id, subjectName: state.currentSubject.name,
      title: state.currentSubject.name
    });
    showToast(res.saved ? 'Subject saved to Favorites' : 'Removed from Favorites');
    await refreshLibraryState();
  });

  $('topic-fav-btn')?.addEventListener('click', async () => {
    if (!store || !state.currentBatch || !state.currentSubject || !state.currentTopic) return;
    const res = await store.toggleFavorite({
      favKey: store.makeFavKey('chapter', [state.currentBatch.id, state.currentSubject.id, state.currentTopic.id]),
      type: 'chapter', id: state.currentTopic.id,
      batchId: state.currentBatch.id, batchName: state.currentBatch.name,
      subjectId: state.currentSubject.id, subjectName: state.currentSubject.name,
      topicId: state.currentTopic.id, topicName: state.currentTopic.name,
      title: state.currentTopic.name
    });
    showToast(res.saved ? 'Chapter saved to Favorites' : 'Removed from Favorites');
    await refreshLibraryState();
  });

  $('theme-toggle')?.addEventListener('click', toggleTheme);
  $('top-theme-toggle')?.addEventListener('click', toggleTheme);

  $('mobile-menu')?.addEventListener('click', () => {
    const open = $('sidebar')?.classList.toggle('open');
    $('sidebar-backdrop')?.classList.toggle('show', Boolean(open));
  });
  $('sidebar-backdrop')?.addEventListener('click', closeSidebar);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSidebar();
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-open-course], [data-open-subject], [data-open-topic], [data-play-index]')) {
      event.preventDefault();
      event.target.click();
    }
  });

  if (store) {
    store.onSync((msg) => {
      if (msg.type === 'history' || msg.type === 'favorites') refreshLibraryState();
      if (msg.type === 'prefs' && msg.payload?.theme) applyTheme(msg.payload.theme);
    });
  }

  /* -------------------- Boot -------------------- */
  async function boot() {
    const prefs = store ? store.getPrefs() : { theme: 'obsidian' };
    applyTheme(prefs.theme);
    await refreshLibraryState();
    await loadCatalog(false);

    const lastId = prefs.lastBatchId || localStorage.getItem('msm_last_batch_id') || '';
    if (lastId) {
      const last = state.batches.find((b) => b.id === lastId);
      if (last) {
        state.currentBatch = last;
        populateLiveCourseSelect();
        loadTodayClasses().catch(() => {});
      }
    }
  }

  boot().catch((error) => {
    console.error('[MSM Study] Dashboard boot failed:', error);
    setPanelMessage('home-course-grid', error.message, true, 'catalog');
  });
})();
