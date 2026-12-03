(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    batches: [], filtered: [], currentBatch: null, batchDetails: null,
    subjects: [], currentSubject: null, chapters: [], currentTopic: null,
    contentFilter: 'ALL', contentPage: 1, contentSkip: 0, contentSeen: new Set(), isLoading: false, todayClasses: [],
    catalogPage: 1, catalogHasMore: false, catalogLoading: false, catalogQuery: '', catalogSort: 'az', catalogAbort: null, favorites: [], history: [], activeBatchId: '', liveRequestId: 0
  };

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 3500);
  }

  function setView(name) {
    const map = { home: 'view-home', courses: 'view-courses', live: 'view-live', favorites: 'view-favorites', history: 'view-history', continue: 'view-continue', course: 'view-course', chapters: 'view-chapters', content: 'view-content', empty: 'view-empty' };
    Object.values(map).forEach((id) => $(id)?.classList.remove('active'));
    $(map[name] || map.empty)?.classList.add('active');
    const label = { home: 'Overview', courses: 'All Courses', live: 'Live Classes', favorites: 'My Favorites', history: 'Recently Watched', continue: 'Continue Learning', course: state.currentBatch?.name || 'Current Course', chapters: state.currentSubject?.name || 'Chapters', content: state.currentTopic?.name || 'Content', empty: 'Workspace' };
    $('crumb-current').textContent = label[name] || 'Workspace';
    document.querySelectorAll('[data-nav]').forEach((button) => button.classList.toggle('active', button.dataset.nav === (name === 'course' || name === 'chapters' || name === 'content' ? 'current' : name)));
    $('sidebar').classList.remove('open');
  }

  function extractArray(payload) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object') return [];
    if (Array.isArray(payload.data?.data)) return payload.data.data;
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.batches)) return payload.batches;
    if (Array.isArray(payload.items)) return payload.items;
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
      throw new Error('core.js did not load. Check that /core.js exists in the GitHub root.');
    }
    return window.ParchamCore(action, params, method, payload);
  }

  function firstImage(...values) {
    for (const value of values) {
      const candidate = typeof value === 'string' ? value : (value?.url || value?.src || value?.secure_url || '');
      if (candidate.startsWith('http://') || candidate.startsWith('https://') || candidate.startsWith('//') || candidate.startsWith('/')) return candidate;
    }
    return '';
  }

  function normalizeBatch(item, source) {
    const id = item?._id || item?.id || item?.batch_id;
    if (!id) return null;
    return {
      id: String(id),
      name: item.name || item.batchName || item.title || 'Untitled course',
      image: firstImage(item.imageUrl, item.previewImage, item.photo, item.image, item.thumbnail, item.thumbnailUrl, item.coverImage, item.banner, item.bannerUrl, item.courseImage, item.details?.image, item.batchDetails?.image),
      source: source || 'catalog'
    };
  }

  async function loadCatalog({ reset = true, query = state.catalogQuery, sort = state.catalogSort } = {}) {
    if (state.catalogLoading) {
      if (!reset) return;
      try { state.catalogAbort?.abort(); } catch (_) {}
      state.catalogLoading = false;
    }
    if (reset) {
      state.catalogPage = 1;
      state.catalogHasMore = false;
      state.catalogQuery = String(query || '').trim();
      state.catalogSort = sort || 'az';
      state.batches = [];
      state.filtered = [];
      $('home-course-grid').innerHTML = '<div class="loading-state" style="grid-column:1/-1">Loading course catalogue…</div>';
      $('all-course-grid').innerHTML = '<div class="loading-state" style="grid-column:1/-1">Loading course catalogue…</div>';
    }
    if (!state.catalogHasMore && !reset && state.catalogPage > 1) return;

    state.catalogLoading = true;
    const controller = new AbortController();
    state.catalogAbort = controller;
    const page = reset ? 1 : state.catalogPage;
    const params = new URLSearchParams({
      page: String(page),
      limit: '40',
      sort: state.catalogSort
    });
    if (state.catalogQuery) params.set('q', state.catalogQuery);

    const more = $('catalog-more');
    if (more) {
      more.disabled = true;
      more.textContent = page === 1 ? 'Loading courses…' : 'Loading more…';
      more.classList.remove('hidden');
    }

    try {
      const response = await fetch('/api/catalog?' + params.toString(), {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error('Catalogue request failed (HTTP ' + response.status + ')');
      const payload = await response.json();
      if (controller.signal.aborted) return;
      const rawItems = Array.isArray(payload?.items) ? payload.items : extractArray(payload);
      const seen = new Set(state.batches.map((item) => item.id));
      const incoming = rawItems.map((item) => normalizeBatch(item, 'catalog')).filter((item) => {
        if (!item || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
      state.batches = reset ? incoming : state.batches.concat(incoming);
      state.filtered = state.batches;
      state.catalogPage = Number(payload?.nextPage || (page + 1));
      state.catalogHasMore = Boolean(payload?.hasMore);
      $('stat-courses').textContent = Number.isFinite(Number(payload?.total)) ? Number(payload.total).toLocaleString() : '13,000+';
      renderCourses();
      if (reset && !incoming.length) {
        const message = state.catalogQuery ? 'No courses match this search.' : 'The catalogue is empty or unavailable.';
        $('home-course-grid').innerHTML = '<div class="empty-state" style="grid-column:1/-1">' + escapeHtml(message) + '</div>';
        $('all-course-grid').innerHTML = $('home-course-grid').innerHTML;
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (reset) {
        const message = error.message + '. Check the /api/catalog Pages Function and upstream catalogue.';
        $('home-course-grid').innerHTML = '<div class="error-state" style="grid-column:1/-1">' + escapeHtml(message) + '</div>';
        $('all-course-grid').innerHTML = $('home-course-grid').innerHTML;
      } else {
        showToast('Could not load more courses: ' + error.message);
      }
      state.catalogHasMore = false;
    } finally {
      if (state.catalogAbort === controller) {
        state.catalogAbort = null;
        state.catalogLoading = false;
      }
      if (more && state.catalogAbort === null) {
        more.disabled = false;
        more.textContent = state.catalogHasMore ? 'Load 40 more courses' : 'All courses loaded';
        more.classList.toggle('hidden', !state.catalogHasMore);
      }
    }
  }

  function loadMoreCatalog() {
    if (!state.catalogLoading && state.catalogHasMore) loadCatalog({ reset: false });
  }

  function renderCourses() {
    const makeCards = (list) => list.map((batch, index) => {
      const palette = ['linear-gradient(135deg,#284b78,#537ddb)','linear-gradient(135deg,#116e72,#2eaa9a)','linear-gradient(135deg,#63467e,#a170b5)','linear-gradient(135deg,#9a6136,#e4a45a)'];
      const art = batch.image
        ? `<img src="${escapeHtml(batch.image)}" alt="${escapeHtml(batch.name)}" loading="lazy" decoding="async" onerror="this.classList.add('image-failed')">`
        : '';
      return `<article class="course-card" tabindex="0" role="button" data-open-course="${escapeHtml(batch.id)}">
        <div class="course-art" style="background:${palette[index % palette.length]}">${art}<span class="art-tag">MSM Study · Course</span></div>
        <div class="course-body"><h3>${escapeHtml(batch.name)}</h3><div class="course-meta"><span>${escapeHtml(batch.source)} catalogue</span><span class="course-open">Open&nbsp; →</span></div></div>
      </article>`;
    }).join('');
    $('home-course-grid').innerHTML = state.filtered.slice(0, 6).length ? makeCards(state.filtered.slice(0, 6)) : '<div class="empty-state" style="grid-column:1/-1">No matching courses found.</div>';
    const courseFilter = document.querySelector('[data-course-filter].active')?.dataset.courseFilter || 'all';
    const favoriteIds = new Set(state.favorites.filter(x => x.type === 'course').map(x => String(x.batchId || x.id)));
    const progressIds = new Set(state.history.filter(x => !x.completed && x.batchId).map(x => String(x.batchId)));
    const visibleCourses = state.filtered.filter(x => courseFilter === 'favorites' ? favoriteIds.has(String(x.id)) : courseFilter === 'inprogress' ? progressIds.has(String(x.id)) : true);
    $('all-course-grid').innerHTML = visibleCourses.length ? makeCards(visibleCourses) : '<div class="empty-state" style="grid-column:1/-1">No courses in this filter yet.</div>';
    const more = $('catalog-more');
    if (more) {
      more.classList.toggle('hidden', !state.catalogHasMore);
      more.disabled = state.catalogLoading;
      more.textContent = state.catalogLoading ? 'Loading…' : (state.catalogHasMore ? 'Load 40 more courses' : 'All courses loaded');
    }
  }

  let catalogSearchTimer = null;
  function filterCatalog(query) {
    const q = String(query || '').trim();
    clearTimeout(catalogSearchTimer);
    catalogSearchTimer = setTimeout(() => loadCatalog({ reset: true, query: q }), 220);
  }

  function setPanelMessage(target, text, error = false) {
    $(target).innerHTML = `<div class="${error ? 'error-state' : 'empty-state'}">${escapeHtml(text)}</div>`;
  }

  async function openBatch(batch) {
    state.currentBatch = batch;
    state.currentSubject = null;
    state.currentTopic = null;
    $('course-title').textContent = batch.name;
    $('course-banner-title').textContent = batch.name;
    $('course-subtitle').textContent = `Course ID · ${batch.id}`;
    $('subject-list').innerHTML = '<div class="loading-state">Loading subjects…</div>';
    $('course-live-list').innerHTML = '<div class="loading-state">Loading today’s classes…</div>';
    setView('course');
    localStorage.setItem('msm_last_batch_id', batch.id);
    state.activeBatchId = batch.id; updateCourseFavoriteButton();
    await Promise.allSettled([loadBatchDetails(), loadTodayClasses()]); await refreshPersonalLibrary();
  }

  async function loadBatchDetails() {
    try {
      const response = await api('pw_btch_dtl', { batchId: state.currentBatch.id });
      state.batchDetails = response?.data || response;
      state.subjects = Array.isArray(state.batchDetails?.subjects) ? state.batchDetails.subjects : [];
      $('stat-subjects').textContent = String(state.subjects.length);
      renderSubjects();
    } catch (error) {
      state.subjects = [];
      $('stat-subjects').textContent = '—';
      setPanelMessage('subject-list', `${error.message}. The course details request failed. Check the Worker response and try again.`, true);
    }
  }

  function renderSubjects() {
    if (!state.subjects.length) {
      setPanelMessage('subject-list', 'No subjects were returned for this course.');
      return;
    }
    $('subject-list').innerHTML = state.subjects.map((subject) => {
      const id = subject._id || subject.subjectId || '';
      const label = subject.subject || subject.name || 'Subject';
      const initials = label.slice(0, 2).toUpperCase();
      return `<button class="subject-item" data-open-subject="${escapeHtml(id)}"><span class="subject-icon">${escapeHtml(initials)}</span><span><strong>${escapeHtml(label)}</strong><small>Open chapters and study material</small></span><span class="chev">›</span></button>`;
    }).join('');
  }


  const storage = window.MSMStorage || null;
  function favoriteKey(type, ids) { return storage ? storage.makeFavKey(type, ids) : type + ':' + (Array.isArray(ids) ? ids.join(':') : ids); }
  function courseFavoriteRecord(batch) { return { favKey: favoriteKey('course', [batch.id]), type: 'course', id: batch.id, batchId: batch.id, batchName: batch.name, title: batch.name, subtitle: 'Course · MSM Study', thumbnail: batch.image || '' }; }
  async function updateCourseFavoriteButton() { const b = $('course-fav-btn'); if (!b || !state.currentBatch) return; const saved = storage ? await storage.isFavorite(courseFavoriteRecord(state.currentBatch).favKey) : false; b.textContent = saved ? '★ Saved Course' : '☆ Save Course'; b.setAttribute('aria-pressed', String(saved)); }
  async function toggleFavoriteRecord(record) { if (!storage) { showToast('Browser storage is unavailable.'); return; } const result = await storage.toggleFavorite(record); showToast(result.saved ? 'Added to My Favorites.' : 'Removed from My Favorites.'); await refreshPersonalLibrary(); if (record.type === 'course') await updateCourseFavoriteButton(); }
  async function refreshPersonalLibrary() {
    if (!storage) return;
    try { state.favorites = await storage.getAllFavorites(); state.history = await storage.getAllHistory();
      const liveSelect = $('live-course-select'); if (liveSelect) { const courseOptions = state.favorites.filter(x => x.type === 'course').map(x => '<option value="' + escapeHtml(x.batchId || x.id) + '">' + escapeHtml(x.title || x.batchName || 'Saved course') + '</option>'); if (state.currentBatch && !state.favorites.some(x => x.type === 'course' && String(x.batchId || x.id) === String(state.currentBatch.id))) courseOptions.unshift('<option value="' + escapeHtml(state.currentBatch.id) + '">' + escapeHtml(state.currentBatch.name) + '</option>'); liveSelect.innerHTML = courseOptions.length ? courseOptions.join('') : '<option value="">Save a course to add it here</option>'; if (state.currentBatch) liveSelect.value = state.currentBatch.id; } $('stat-favorites').textContent = String(state.favorites.length); $('stat-completed').textContent = String(state.history.filter(x => x.completed).length); $('nav-badge-favs').textContent = String(state.favorites.length); $('nav-badge-continue').textContent = String(state.history.filter(x => !x.completed).length); renderFavorites(); renderHistory(); if (state.filtered.length) renderCourses(); }
    catch (e) { console.warn('[MSM Study] Personal library refresh failed:', e); }
  }
  function renderFavorites() {
    const target = $('favorites-list'); if (!target) return;
    const filter = document.querySelector('[data-fav-filter].active')?.dataset.favFilter || 'all';
    const items = state.favorites.filter(x => filter === 'all' || x.type === filter || (filter === 'resource' && /resource|note|pdf/i.test(x.type)));
    if (!items.length) { setPanelMessage('favorites-list', state.favorites.length ? 'No saved items in this filter.' : 'Save a course, chapter, lecture or note using its star button.'); return; }
    target.innerHTML = items.map(x => '<div class="content-item"><div class="content-icon">★</div><div class="row-info"><strong>' + escapeHtml(x.title || x.batchName || 'Saved item') + '</strong><small>' + escapeHtml(x.subtitle || x.type || 'Saved') + '</small></div>' + (x.type === 'course' ? '<button class="small-btn" data-open-favorite-course="' + escapeHtml(x.batchId || x.id) + '">Open</button>' : (x.type === 'subject' || x.type === 'chapter' ? '<button class="small-btn" data-open-favorite-item="' + escapeHtml(x.favKey) + '">Open</button>' : (x.type === 'resource' && x.url ? '<button class="small-btn" data-open-favorite-pdf="' + escapeHtml(x.favKey) + '">Open PDF</button>' : (x.type === 'lecture' ? '<button class="small-btn" data-open-favorite-lecture="' + escapeHtml(x.favKey) + '">Play</button>' : ''))) + '<button class="small-btn" data-remove-favorite="' + escapeHtml(x.favKey) + '">Remove</button>') + '</div>').join('');
  }
  function renderHistory() {
    const target = $('history-list'), cont = $('continue-page-grid'); if (!target || !cont) return;
    const filter = document.querySelector('[data-history-filter].active')?.dataset.historyFilter || 'all';
    const filtered = state.history.filter(x => filter === 'all' || (filter === 'completed' ? x.completed : !x.completed));
    const row = x => '<div class="content-item"><div class="content-icon">' + (x.completed ? '✓' : '▶') + '</div><div class="row-info"><strong>' + escapeHtml(x.title || 'Recorded lecture') + '</strong><small>' + escapeHtml(x.batchName || 'Course') + ' · ' + Math.round(Number(x.percent) || 0) + '% watched</small></div><button class="small-btn" data-resume-history="' + escapeHtml(x.videoId) + '">Resume</button></div>';
    target.innerHTML = filtered.length ? filtered.map(row).join('') : '<div class="empty-state">No watch history in this filter yet.</div>';
    const unfinished = state.history.filter(x => !x.completed).slice(0, 8);
    cont.innerHTML = unfinished.length ? unfinished.map(row).join('') : '<div class="empty-state">Start a recorded lecture and your progress will appear here.</div>';
    $('home-continue-section')?.classList.toggle('hidden', !unfinished.length);
    $('home-continue-grid').innerHTML = unfinished.slice(0, 4).map(row).join('');
  }
  async function openFavoriteCourse(id) {
    let batch = state.batches.find(x => x.id === String(id));
    if (!batch) { try { const res = await fetch('/api/catalog?q=' + encodeURIComponent(id) + '&limit=60'); if (res.ok) { const p = await res.json(); const rows = Array.isArray(p.items) ? p.items : extractArray(p); const found = rows.find(x => String(x._id || x.id || x.batch_id) === String(id)); if (found) batch = normalizeBatch(found, 'catalog'); } } catch (_) {} }
    if (batch) await openBatch(batch); else showToast('Saved course not found. Refresh and try again.');
  }
  async function openFavoriteItem(favKey) {
    const item = state.favorites.find(x => x.favKey === favKey); if (!item) return;
    await openFavoriteCourse(item.batchId || item.id);
    if (item.subjectId) await openSubject(item.subjectId);
    if (item.topicId) await openTopic(item.topicId);
  }
  function openFavoriteLecture(favKey) {
    const item = state.favorites.find(x => x.favKey === favKey); if (!item) return;
    const url = new URL('/test/player.html', location.origin);
    url.searchParams.set('videoId', item.id); url.searchParams.set('lectureId', item.id);
    url.searchParams.set('batchId', item.batchId || ''); url.searchParams.set('title', item.title || 'Saved lecture');
    if (item.subjectId) url.searchParams.set('subjectId', item.subjectId);
    if (item.topicId) url.searchParams.set('tagId', item.topicId);
    window.open(url.href, '_blank', 'noopener');
  }
  function openFavoritePdf(favKey) {
    const item = state.favorites.find(x => x.favKey === favKey);
    if (item?.url) openPdfViewer(item.url, item.title || 'Study Notes');
    else showToast('This saved note no longer has a PDF link. Open the chapter to refresh it.');
  }
  function openPdfViewer(url, title) { if (!/^https?:\/\//i.test(url || '')) { showToast('Invalid PDF link.'); return; } $('pdf-viewer-title').textContent = title || 'Study Notes'; $('pdf-viewer-frame').src = url; $('pdf-viewer-modal').classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
  function closePdfViewer() { $('pdf-viewer-frame').src = 'about:blank'; $('pdf-viewer-modal').classList.add('hidden'); document.body.style.overflow = ''; }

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
      time: start ? start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Time not set',
      thumb: details?.videoDetails?.image || entry?.videoDetails?.image || details?.image || ''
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
    return `/test/player.html?${params.toString()}`;
  }

  function renderLiveEntries(entries, targetId) {
    const items = (entries || []).filter((entry) => entry && (entry.type === 'LECTURE' || entry.data || entry.videoDetails)).map(classInfo);
    state.todayClasses = items;
    $('stat-live').textContent = String(items.filter((item) => !item.cancelled && (!item.ended || item.live)).length);
    if (!items.length) {
      setPanelMessage(targetId, 'No live or scheduled classes were returned for today.');
      return;
    }
    $(targetId).innerHTML = items.map((info, index) => {
      const badge = info.cancelled ? '<span class="tag ended">CANCELLED</span>' : info.live ? '<span class="tag">LIVE NOW</span>' : info.ended ? '<span class="tag ended">ENDED · REPLAY</span>' : '<span class="tag upcoming">UPCOMING</span>';
      const action = info.cancelled ? '<button class="small-btn" disabled>Unavailable</button>' : info.ended ? `<button class="small-btn" data-play-live="${index}">Open replay</button>` : info.live ? `<button class="small-btn" data-play-live="${index}">Join live ↗</button>` : '<button class="small-btn" disabled>Not started</button>';
      return `<div class="live-item"><div class="live-mark">▶</div><div class="live-info">${badge}<strong>${escapeHtml(info.title)}</strong><small>${escapeHtml(info.time)}</small></div>${action}</div>`;
    }).join('');
  }

  async function loadTodayClasses() {
    if (!state.currentBatch) return;
    const requestId = ++state.liveRequestId;
    const targets = ['course-live-list', 'home-live-list', 'live-page-list'];
    targets.forEach((id) => { if ($(id)) $(id).innerHTML = '<div class="loading-state">Loading today’s classes…</div>'; });
    try {
      const response = await api('pw_tdy_sch', { batchId: state.currentBatch.id });
      if (requestId !== state.liveRequestId) return;
      const entries = Array.isArray(response?.data) ? response.data : extractArray(response);
      targets.forEach((id) => renderLiveEntries(entries, id));
    } catch (error) {
      if (requestId !== state.liveRequestId) return;
      targets.forEach((id) => setPanelMessage(id, `${error.message}. The /api/data backend route is needed for schedule data.`, true));
      $('stat-live').textContent = '—';
    }
  }

  async function openSubject(id) {
    const subject = state.subjects.find((item) => String(item._id || item.subjectId) === String(id));
    if (!subject) return;
    state.currentSubject = {
      id: subject._id || subject.subjectId,
      internalId: subject.subjectId || subject._id,
      name: subject.subject || subject.name || 'Subject'
    };
    $('subject-title').textContent = state.currentSubject.name;
    const subjectSaved = storage ? await storage.isFavorite(favoriteKey('subject', [state.currentBatch?.id, state.currentSubject.id])) : false;
    $('subject-fav-btn').textContent = subjectSaved ? '★' : '☆'; $('subject-fav-btn').setAttribute('aria-pressed', String(subjectSaved));
    $('chapter-list').innerHTML = '<div class="loading-state">Loading chapters…</div>';
    setView('chapters');
    await loadChapters('UNITS');
  }

  async function loadChapters(tagType) {
    try {
      const all = [];
      let page = 1;
      while (page <= 12) {
        const response = await api('pw_sub_topics', {
          batchId: state.currentBatch.id,
          subjectId: state.currentSubject.id,
          page,
          tagType,
          limit: 50
        });
        const nodes = extractArray(response);
        all.push(...nodes);
        if (nodes.length < 50) break;
        page += 1;
      }
      state.chapters = all;
      if (!all.length) {
        setPanelMessage('chapter-list', 'No chapters were returned for this subject.');
        return;
      }
      $('chapter-list').innerHTML = all.map((chapter, index) => `<button class="chapter-item" data-open-topic="${escapeHtml(chapter._id)}"><span class="subject-icon">${String(index + 1).padStart(2, '0')}</span><span><strong>${escapeHtml(chapter.name || 'Untitled chapter')}</strong><small>${Number(chapter.videos ?? chapter.lectureVideos ?? 0)} videos · ${Number(chapter.notes ?? 0)} notes · ${Number(chapter.exercises ?? 0)} practice items</small></span><span class="chev">›</span></button>`).join('');
    } catch (error) {
      setPanelMessage('chapter-list', `${error.message}. Chapter lists require the /api/data backend route.`, true);
    }
  }

  async function openTopic(id) {
    const topic = state.chapters.find((item) => String(item._id) === String(id));
    if (!topic) return;
    state.currentTopic = { id: topic._id, name: topic.name || 'Chapter' };
    const topicSaved = storage ? await storage.isFavorite(favoriteKey('chapter', [state.currentBatch?.id, state.currentSubject?.id, state.currentTopic.id])) : false;
    $('topic-fav-btn').textContent = topicSaved ? '★' : '☆'; $('topic-fav-btn').setAttribute('aria-pressed', String(topicSaved));
    $('topic-title').textContent = state.currentTopic.name;
    state.contentFilter = 'ALL';
    document.querySelectorAll('[data-filter]').forEach((button) => button.classList.toggle('active', button.dataset.filter === 'ALL'));
    setView('content');
    await loadContent('ALL');
  }

  async function loadContent(filter, append = false) {
    state.contentFilter = filter;
    const resourceTitle = $('content-resource-title'), resourceDescription = $('content-resource-description');
    const resourceCopy = ({ NOTES: ['Notes & PDF Library','Find class notes, chapter handouts and reference PDFs in one place.'], DPP_TEST: ['Practice DPP & Tests','Fetch chapter-wise practice sets and test papers to check your preparation.'], DPP_PDF: ['DPP PDF Library','Open and revise downloadable practice sheets for this chapter.'], DPP_VIDEOS: ['DPP Video Solutions','Watch step-by-step explanations for practice questions.'], LECTURE: ['Recorded Lectures','Pick a lesson and start watching directly from its thumbnail.'] })[filter] || ['Your study library','Watch lessons, open class notes and practice with chapter-wise DPPs.'];
    if (resourceTitle) resourceTitle.textContent = resourceCopy[0]; if (resourceDescription) resourceDescription.textContent = resourceCopy[1];
    if (!append) {
      state.contentPage = 1;
      state.contentSkip = 0;
      state.contentSeen.clear();
      $('content-list').innerHTML = '<div class="loading-state">Fetching chapter content…</div>';
      const fetchAction = $('content-fetch-action'); if (fetchAction) { fetchAction.disabled = true; fetchAction.textContent = 'Fetching…'; }
    } else {
      $('content-more').disabled = true;
      $('content-more').textContent = 'Loading…';
    }
    $('content-more-wrap').classList.add('hidden');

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
          } catch (error) {
            console.info('[MSM Study] V2 video list not available for this page:', error.message);
          }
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

      if (!append) $('content-list').innerHTML = '';
      if (!nodes.length && !append && !state.contentSeen.size) {
        setPanelMessage('content-list', 'No items were returned for this filter.');
        return;
      }
      const added = renderContent(nodes, filter, true);
      state.contentSkip += nodes.length;
      state.contentPage += 1;
      if (nodes.length >= 20 && added > 0) $('content-more-wrap').classList.remove('hidden');
      if (!nodes.length || added === 0 || nodes.length < 20) $('content-more-wrap').classList.add('hidden');
    } catch (error) {
      if (!append) setPanelMessage('content-list', `${error.message}. The content request failed. Check the Worker response and try again.`, true);
      else showToast(`Could not load the next page: ${error.message}`);
    } finally {
      $('content-more').disabled = false;
      $('content-more').textContent = 'Load more';
      const fetchAction = $('content-fetch-action'); if (fetchAction) { fetchAction.disabled = false; fetchAction.textContent = '↻ Fetch'; }
    }
  }

  function renderContent(nodes, filter, append = false) {
    if (!nodes.length) return 0;
    let added = 0;
    const html = nodes.map((wrapper, index) => {
      const item = wrapper?.data || wrapper;
      const type = wrapper?.type || filter;
      const id = item?._id || item?.id || item?.dppQuizDetails?.test?._id || '';
      if (id && state.contentSeen.has(String(id))) return '';
      if (id) state.contentSeen.add(String(id));
      const attachment = item?.attachment || item?.attachmentIds?.[0] || item?.attachments?.[0] || item?.homeworkIds?.[0]?.attachmentIds?.[0] || item?.dppQuizDetails?.test?.attachment;
      const title = item?.name || item?.topic || item?.title || item?.displayName || attachment?.fileName || attachment?.filename || attachment?.name || item?.fileName || item?.filename || item?.documentName || item?.homeworkName || item?.testName || `${String(type).replace(/_/g, ' ')} · ${index + 1}`;
      const directUrl = typeof item?.url === 'string' ? item.url : '';
      const urlLooksVideo = /\.(m3u8|mpd|mp4|m4v)(?:[?#]|$)/i.test(directUrl);
      const isVideo = type === 'LECTURE' || type === 'DPP_VIDEOS' || type === 'BATCH_SCHEDULE_VIDEO' || item?.isVideoLecture || item?.videoDetails?.videoUrl || item?.videoDetails?.video_url || item?.videoUrl || item?.video_url || urlLooksVideo;
      const streamCandidate = item?.videoDetails?.videoUrl || item?.videoDetails?.video_url || item?.videoDetails?.url || item?.videoUrl || item?.video_url || (isVideo ? directUrl : '');
      const streamUrl = typeof streamCandidate === 'string' && (streamCandidate.startsWith('https://') || streamCandidate.startsWith('http://')) ? streamCandidate : '';
      const pdf = item?.pdfUrl || item?.fileUrl || item?.documentUrl || item?.attachmentUrl || (attachment?.baseUrl && attachment?.key ? attachment.baseUrl + attachment.key : '') || (String(item?.url || '').toLowerCase().includes('.pdf') ? item.url : '');
      const thumbnail = firstImage(item?.thumbnail, item?.thumbnailUrl, item?.image, item?.imageUrl, item?.previewImage, item?.coverImage, item?.videoDetails?.image, item?.videoDetails?.thumbnail, item?.videoDetails?.thumbnailUrl, item?.attachment?.thumbnail, item?.attachments?.[0]?.thumbnail, item?.dppQuizDetails?.test?.image);
      const cleanTitle = String(title).replace(/\.(pdf|docx?|pptx?)(?:[?#].*)?$/i, '');
      let action = '<span class="tag ended">RESOURCE</span>';
      if (isVideo && id) action = '<span class="content-open-hint">Open lecture ↗</span>';
      else if (pdf && (pdf.startsWith('https://') || pdf.startsWith('http://'))) action = '<button class="small-btn" data-open-pdf="' + escapeHtml(pdf) + '" data-pdf-title="' + escapeHtml(cleanTitle) + '">Open PDF ↗</button>';
      const favType = isVideo ? 'lecture' : (pdf ? 'resource' : '');
      const saveButton = id && favType ? `<button class="small-btn" data-save-content="${escapeHtml(id)}" data-save-type="${favType}" data-save-title="${escapeHtml(title)}" data-save-url="${escapeHtml(pdf || '')}" aria-label="Save to favorites">☆</button>` : '';
      const icon = isVideo ? '▶' : (String(type).includes('DPP') ? '✎' : '▤');
      const thumb = thumbnail ? `<img src="${escapeHtml(thumbnail)}" alt="" loading="lazy" decoding="async" onerror="this.parentElement.classList.add('thumb-fallback');this.remove()">` : '';
      const meta = [String(type).replace(/_/g, ' '), item?.duration || item?.durationText || item?.time || '', item?.fileSize || item?.size || ''].filter(Boolean).join(' · ');
      added += 1;
      return `<article class="content-item ${isVideo ? 'is-playable' : (pdf ? 'is-document' : '')}" ${isVideo && id ? `role="button" tabindex="0" data-play-recorded="${escapeHtml(id)}" data-item-title="${escapeHtml(cleanTitle)}" data-video-url="${escapeHtml(streamUrl)}"` : ''}>
        <div class="content-thumb ${isVideo ? 'video' : (pdf ? 'pdf' : 'dpp')}">${thumb || `<span class="thumb-icon">${icon}</span>`}${isVideo ? '<span class="thumb-play" aria-hidden="true">▶</span>' : ''}</div>
        <div class="row-info"><strong>${escapeHtml(cleanTitle)}</strong><small>${escapeHtml(meta)}${id ? ` · ${escapeHtml(String(id).slice(-8))}` : ''}</small></div>
        <div class="content-actions">${saveButton}${action}</div>
      </article>`;
    }).join('');
    if (html) $('content-list').insertAdjacentHTML('beforeend', html);
    return added;
  }

  function playRecorded(id, title, streamUrl = '') {
    const url = new URL('/test/player.html', location.origin);
    url.searchParams.set('videoId', id);
    url.searchParams.set('lectureId', id);
    url.searchParams.set('batchId', state.currentBatch.id);
    url.searchParams.set('subjectId', state.currentSubject.id || state.currentSubject.internalId);
    url.searchParams.set('tagId', state.currentTopic.id);
    url.searchParams.set('title', title || 'Recorded class');
    if (streamUrl && (streamUrl.startsWith('https://') || streamUrl.startsWith('http://'))) {
      url.searchParams.set('vUrl', streamUrl);
    }
    window.open(url.href, '_blank', 'noopener');
  }

  function playLive(index) {
    const info = state.todayClasses[index];
    if (!info || info.cancelled) return;
    const url = playerUrl(info, state.currentBatch.id);
    window.open(new URL(url, location.origin).href, '_blank', 'noopener');
  }

  function handleClick(event) {
    const nav = event.target.closest('[data-nav]');
    if (nav) {
      const key = nav.dataset.nav;
      if (key === 'current') {
        if (state.currentBatch) setView('course'); else setView('empty');
      } else setView(key);
      return;
    }
    const course = event.target.closest('[data-open-course]');
    if (course) {
      const batch = state.batches.find((item) => item.id === course.dataset.openCourse);
      if (batch) openBatch(batch);
      return;
    }
    const subject = event.target.closest('[data-open-subject]');
    if (subject) { openSubject(subject.dataset.openSubject); return; }
    const topic = event.target.closest('[data-open-topic]');
    if (topic) { openTopic(topic.dataset.openTopic); return; }
    const live = event.target.closest('[data-play-live]');
    if (live) { playLive(Number(live.dataset.playLive)); return; }
    const saveContent = event.target.closest('[data-save-content]'); if (saveContent) { const type = saveContent.dataset.saveType; toggleFavoriteRecord({ favKey: favoriteKey(type, [state.currentBatch?.id, state.currentSubject?.id, state.currentTopic?.id, saveContent.dataset.saveContent]), type, id: saveContent.dataset.saveContent, batchId: state.currentBatch?.id, batchName: state.currentBatch?.name, subjectId: state.currentSubject?.id, subjectName: state.currentSubject?.name, topicId: state.currentTopic?.id, topicName: state.currentTopic?.name, title: saveContent.dataset.saveTitle, subtitle: state.currentBatch?.name + ' · ' + state.currentSubject?.name, url: saveContent.dataset.saveUrl, contentType: type }); return; }
    const saveContent = event.target.closest('[data-save-content]');
    if (saveContent) { const type = saveContent.dataset.saveType; toggleFavoriteRecord({ favKey: favoriteKey(type, [state.currentBatch?.id, state.currentSubject?.id, state.currentTopic?.id, saveContent.dataset.saveContent]), type, id: saveContent.dataset.saveContent, batchId: state.currentBatch?.id, batchName: state.currentBatch?.name, subjectId: state.currentSubject?.id, subjectName: state.currentSubject?.name, topicId: state.currentTopic?.id, topicName: state.currentTopic?.name, title: saveContent.dataset.saveTitle, subtitle: state.currentBatch?.name + ' · ' + state.currentSubject?.name, url: saveContent.dataset.saveUrl, contentType: type }); return; }
    const video = event.target.closest('[data-play-recorded]');
    if (video) { playRecorded(video.dataset.playRecorded, video.dataset.itemTitle, video.dataset.videoUrl || ''); return; }
    const pdf = event.target.closest('[data-open-pdf]'); if (pdf) { openPdfViewer(pdf.dataset.openPdf, pdf.dataset.pdfTitle); return; }
    const openFav = event.target.closest('[data-open-favorite-course]'); if (openFav) { openFavoriteCourse(openFav.dataset.openFavoriteCourse); return; }
    const openFavItem = event.target.closest('[data-open-favorite-item]'); if (openFavItem) { openFavoriteItem(openFavItem.dataset.openFavoriteItem); return; }
    const openFavLecture = event.target.closest('[data-open-favorite-lecture]'); if (openFavLecture) { openFavoriteLecture(openFavLecture.dataset.openFavoriteLecture); return; }
    const openFavPdf = event.target.closest('[data-open-favorite-pdf]'); if (openFavPdf) { openFavoritePdf(openFavPdf.dataset.openFavoritePdf); return; }
    const removeFav = event.target.closest('[data-remove-favorite]'); if (removeFav && storage) { storage.removeFavorite(removeFav.dataset.removeFavorite).then(refreshPersonalLibrary); return; }
    const resume = event.target.closest('[data-resume-history]'); if (resume) { const item = state.history.find(x => String(x.videoId) === String(resume.dataset.resumeHistory)); if (item) { const url = new URL('/test/player.html', location.origin); url.searchParams.set('videoId', item.videoId); url.searchParams.set('lectureId', item.lectureId || item.videoId); url.searchParams.set('batchId', item.batchId); url.searchParams.set('title', item.title || 'Continue lecture'); if (item.subjectId) url.searchParams.set('subjectId', item.subjectId); if (item.tagId) url.searchParams.set('tagId', item.tagId); window.open(url.href, '_blank', 'noopener'); } return; }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      document.querySelectorAll('[data-filter]').forEach((button) => button.classList.toggle('active', button === filter));
      loadContent(filter.dataset.filter);
      return;
    }
    const favFilter = event.target.closest('[data-fav-filter]'); if (favFilter) { document.querySelectorAll('[data-fav-filter]').forEach(b => b.classList.toggle('active', b === favFilter)); renderFavorites(); return; }
    const historyFilter = event.target.closest('[data-history-filter]'); if (historyFilter) { document.querySelectorAll('[data-history-filter]').forEach(b => b.classList.toggle('active', b === historyFilter)); renderHistory(); return; }
    const back = event.target.closest('[data-back]');
    if (back) { setView(back.dataset.back); return; }
  }

  document.addEventListener('click', handleClick);
  document.addEventListener('keydown', (event) => { const card = event.target.closest('.content-item.is-playable[data-play-recorded]'); if (card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); playRecorded(card.dataset.playRecorded, card.dataset.itemTitle, card.dataset.videoUrl || ''); } });
  document.querySelectorAll('[data-course-filter]').forEach((button) => button.addEventListener('click', () => { document.querySelectorAll('[data-course-filter]').forEach((item) => item.classList.toggle('active', item === button)); renderCourses(); }));
  if (storage) storage.onSync((message) => { if (message?.type === 'favorites' || message?.type === 'history') refreshPersonalLibrary(); });
  $('global-search').addEventListener('input', (event) => filterCatalog(event.target.value));
  $('hero-courses').addEventListener('click', () => setView('courses'));
  $('view-all-courses').addEventListener('click', () => setView('courses'));
  $('empty-courses').addEventListener('click', () => setView('courses'));
  $('hero-refresh').addEventListener('click', () => loadCatalog({ reset: true }).then(() => showToast('Course catalogue refreshed.')));
  $('courses-refresh').addEventListener('click', () => loadCatalog({ reset: true }).then(() => showToast('Course catalogue refreshed.')));
  $('catalog-more')?.addEventListener('click', loadMoreCatalog);
  $('course-sort')?.addEventListener('change', (event) => loadCatalog({ reset: true, sort: event.target.value }));
  $('live-refresh').addEventListener('click', () => state.currentBatch ? loadTodayClasses().then(() => showToast('Schedule refreshed.')) : showToast('Open a course first.'));
  $('live-course-select')?.addEventListener('change', async e => { await openFavoriteCourse(e.target.value); setView('live'); });
  $('course-fav-btn')?.addEventListener('click', () => state.currentBatch && toggleFavoriteRecord(courseFavoriteRecord(state.currentBatch)));
  $('subject-fav-btn')?.addEventListener('click', () => state.currentSubject && toggleFavoriteRecord({ favKey: favoriteKey('subject', [state.currentBatch?.id, state.currentSubject.id]), type: 'subject', id: state.currentSubject.id, batchId: state.currentBatch?.id, batchName: state.currentBatch?.name, subjectId: state.currentSubject.id, subjectName: state.currentSubject.name, title: state.currentSubject.name, subtitle: state.currentBatch?.name || 'Subject' }));
  $('topic-fav-btn')?.addEventListener('click', () => state.currentTopic && toggleFavoriteRecord({ favKey: favoriteKey('chapter', [state.currentBatch?.id, state.currentSubject?.id, state.currentTopic.id]), type: 'chapter', id: state.currentTopic.id, batchId: state.currentBatch?.id, batchName: state.currentBatch?.name, subjectId: state.currentSubject?.id, subjectName: state.currentSubject?.name, topicId: state.currentTopic.id, topicName: state.currentTopic.name, title: state.currentTopic.name, subtitle: (state.currentBatch?.name || '') + ' · ' + (state.currentSubject?.name || '') }));
  $('pdf-viewer-close')?.addEventListener('click', closePdfViewer); $('pdf-viewer-modal')?.addEventListener('click', e => { if (e.target.id === 'pdf-viewer-modal') closePdfViewer(); }); $('view-all-continue')?.addEventListener('click', () => setView('continue'));
  $('content-more').addEventListener('click', () => loadContent(state.contentFilter, true));
  $('content-fetch-action')?.addEventListener('click', () => loadContent(state.contentFilter));
  $('mobile-menu').addEventListener('click', () => $('sidebar').classList.toggle('open'));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') $('sidebar').classList.remove('open');
    if (event.key === 'Enter' && event.target.matches('[data-open-course]')) event.target.click();
  });

  async function boot() {
    await refreshPersonalLibrary(); await loadCatalog();
    const lastId = localStorage.getItem('msm_last_batch_id');
    if (lastId) { let last = state.batches.find(batch => batch.id === lastId); if (!last) { try { const res = await fetch('/api/catalog?q=' + encodeURIComponent(lastId) + '&limit=60'); if (res.ok) { const p = await res.json(); const rows = Array.isArray(p.items) ? p.items : extractArray(p); const found = rows.find(x => String(x._id || x.id || x.batch_id) === String(lastId)); if (found) last = normalizeBatch(found, 'catalog'); } } catch (e) { console.warn('[MSM Study] Active course restore failed:', e); } } if (last) await openBatch(last); }
  }

  boot().catch((error) => {
    console.error('[MSM Study] Dashboard start failed:', error);
    setPanelMessage('home-course-grid', error.message, true);
  });
})();
