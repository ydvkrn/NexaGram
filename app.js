(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    batches: [], filtered: [], currentBatch: null, batchDetails: null,
    subjects: [], currentSubject: null, chapters: [], currentTopic: null,
    contentFilter: 'ALL', contentPage: 1, contentSkip: 0, contentSeen: new Set(), isLoading: false, todayClasses: []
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
    const map = { home: 'view-home', courses: 'view-courses', live: 'view-live', course: 'view-course', chapters: 'view-chapters', content: 'view-content', empty: 'view-empty' };
    Object.values(map).forEach((id) => $(id)?.classList.remove('active'));
    $(map[name] || map.empty)?.classList.add('active');
    const label = { home: 'Overview', courses: 'All Courses', live: 'Live Classes', course: state.currentBatch?.name || 'Current Course', chapters: state.currentSubject?.name || 'Chapters', content: state.currentTopic?.name || 'Content', empty: 'Workspace' };
    $('crumb-current').textContent = label[name] || 'Workspace';
    document.querySelectorAll('[data-nav]').forEach((button) => button.classList.toggle('active', button.dataset.nav === (name === 'course' || name === 'chapters' || name === 'content' ? 'current' : name)));
    $('sidebar').classList.remove('open');
  }

  function extractArray(payload, depth = 0) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object' || depth > 3) return [];
    const candidates = [payload.batches, payload.data, payload.items, payload.courses, payload.result, payload.results];
    for (const candidate of candidates) {
      if (Array.isArray(candidate)) return candidate;
      if (candidate && typeof candidate === 'object') {
        const nested = extractArray(candidate, depth + 1);
        if (nested.length) return nested;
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
      throw new Error('core.js did not load. Check that /core.js exists in the GitHub root.');
    }
    return window.ParchamCore(action, params, method, payload);
  }

  function normalizeBatch(item, source) {
    const id = item?._id || item?.id || item?.batch_id || item?.batchId;
    if (!id) return null;
    return {
      id: String(id),
      name: item.name || item.batchName || item.batch_name || item.title || item.courseName || 'Untitled course',
      image: item.imageUrl || item.previewImage || item.preview_image || item.photo || item.image || '',
      source: source || 'catalog'
    };
  }

  async function loadCatalog() {
    $('home-course-grid').innerHTML = '<div class="loading-state" style="grid-column:1/-1">Loading course catalogue…</div>';
    $('all-course-grid').innerHTML = '<div class="loading-state" style="grid-column:1/-1">Loading course catalogue…</div>';
    // Public course catalogue is fetched through a same-origin Pages Function.
    const sources = [
      { url: '/api/catalog', name: 'MSM Worker' }
    ];
    const results = await Promise.allSettled(sources.map((s) => safeJson(s.url)));
    const map = new Map();
    let successfulSources = 0;
    results.forEach((result, index) => {
      if (result.status !== 'fulfilled') return;
      successfulSources += 1;
      extractArray(result.value).forEach((item) => {
        const batch = normalizeBatch(item, sources[index].name);
        if (batch && !map.has(batch.id)) map.set(batch.id, batch);
      });
    });
    state.batches = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    state.filtered = [...state.batches];
    $('stat-courses').textContent = String(state.batches.length);
    renderCourses();
    if (!state.batches.length) {
      const missing = results.map((r, i) => r.status === 'rejected' ? `${sources[i].url}: ${r.reason.message}` : null).filter(Boolean);
      const message = successfulSources
        ? 'The Worker catalogue responded, but no course items were found. Check that its JSON contains an array, batches, or data list.'
        : 'Could not load the MSM Worker catalogue. Check the /api/catalog response.';
      const detail = missing.length ? `<div class="muted" style="font-size:10px;margin-top:9px">${escapeHtml(missing.join(' · '))}</div>` : '';
      $('home-course-grid').innerHTML = `<div class="empty-state" style="grid-column:1/-1">${escapeHtml(message)}${detail}</div>`;
      $('all-course-grid').innerHTML = $('home-course-grid').innerHTML;
    }
  }

  function renderCourses() {
    const makeCards = (list) => list.map((batch, index) => {
      const palette = ['linear-gradient(135deg,#284b78,#537ddb)','linear-gradient(135deg,#116e72,#2eaa9a)','linear-gradient(135deg,#63467e,#a170b5)','linear-gradient(135deg,#9a6136,#e4a45a)'];
      const art = batch.image
        ? `<img src="${escapeHtml(batch.image)}" alt="" loading="lazy" onerror="this.remove()">`
        : '';
      return `<article class="course-card" tabindex="0" role="button" data-open-course="${escapeHtml(batch.id)}">
        <div class="course-art" style="background:${palette[index % palette.length]}">${art}<span class="art-tag">MSM Study · Course</span></div>
        <div class="course-body"><h3>${escapeHtml(batch.name)}</h3><div class="course-meta"><span>${escapeHtml(batch.source)} catalogue</span><span class="course-open">Open&nbsp; →</span></div></div>
      </article>`;
    }).join('');
    $('home-course-grid').innerHTML = state.filtered.slice(0, 6).length ? makeCards(state.filtered.slice(0, 6)) : '<div class="empty-state" style="grid-column:1/-1">No matching courses found.</div>';
    $('all-course-grid').innerHTML = state.filtered.length ? makeCards(state.filtered) : '<div class="empty-state" style="grid-column:1/-1">No matching courses found.</div>';
  }

  function filterCatalog(query) {
    const q = String(query || '').trim().toLowerCase();
    state.filtered = !q ? [...state.batches] : state.batches.filter((b) => b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q));
    renderCourses();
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
    await Promise.allSettled([loadBatchDetails(), loadTodayClasses()]);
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
      setPanelMessage('subject-list', `${error.message}. The Worker API request for subject data failed.`, true);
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
    const targets = ['course-live-list', 'home-live-list', 'live-page-list'];
    targets.forEach((id) => { if ($(id)) $(id).innerHTML = '<div class="loading-state">Loading today’s classes…</div>'; });
    try {
      const response = await api('pw_tdy_sch', { batchId: state.currentBatch.id });
      const entries = Array.isArray(response?.data) ? response.data : extractArray(response);
      targets.forEach((id) => renderLiveEntries(entries, id));
    } catch (error) {
      targets.forEach((id) => setPanelMessage(id, `${error.message}. The Worker API schedule request failed.`, true));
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
      setPanelMessage('chapter-list', `${error.message}. The Worker API chapter request failed.`, true);
    }
  }

  async function openTopic(id) {
    const topic = state.chapters.find((item) => String(item._id) === String(id));
    if (!topic) return;
    state.currentTopic = { id: topic._id, name: topic.name || 'Chapter' };
    $('topic-title').textContent = state.currentTopic.name;
    state.contentFilter = 'ALL';
    document.querySelectorAll('[data-filter]').forEach((button) => button.classList.toggle('active', button.dataset.filter === 'ALL'));
    setView('content');
    await loadContent('ALL');
  }

  async function loadContent(filter, append = false) {
    state.contentFilter = filter;
    if (!append) {
      state.contentPage = 1;
      state.contentSkip = 0;
      state.contentSeen.clear();
      $('content-list').innerHTML = '<div class="loading-state">Fetching chapter content…</div>';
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
      if (!append) setPanelMessage('content-list', `${error.message}. The Worker API content request failed.`, true);
      else showToast(`Could not load the next page: ${error.message}`);
    } finally {
      $('content-more').disabled = false;
      $('content-more').textContent = 'Load more';
    }
  }

  function renderContent(nodes, filter, append = false) {
    if (!nodes.length) return 0;
    let added = 0;
    const html = nodes.map((wrapper, index) => {
      const item = wrapper?.data || wrapper;
      const type = wrapper?.type || item?.type || filter;
      const id = item?._id || item?.id || item?.dppQuizDetails?.test?._id || '';
      if (id && state.contentSeen.has(String(id))) return '';
      if (id) state.contentSeen.add(String(id));
      const title = item?.name || item?.topic || item?.title || `${type} ${index + 1}`;
      const isNote = type === 'NOTES' || type === 'DPP_PDF' || filter === 'NOTES' || filter === 'DPP_PDF';
      const isVideo = !isNote && (
        type === 'LECTURE' || type === 'DPP_VIDEOS' || type === 'BATCH_SCHEDULE_VIDEO' ||
        item?.isVideoLecture || item?.videoDetails?.videoUrl || item?.url
      );
      const attachment = item?.attachment;
      const pdf = item?.pdfUrl || item?.url ||
        (attachment?.baseUrl && attachment?.key ? attachment.baseUrl + attachment.key : '');
      let action = '<span class="tag ended">RESOURCE</span>';

      if (isVideo && id) {
        action = `<button class="small-btn" data-play-recorded="${escapeHtml(id)}" data-item-title="${escapeHtml(title)}">Play ↗</button>`;
      } else if (pdf && /^https?:\/\//i.test(pdf)) {
        action = `<a class="small-btn" href="${escapeHtml(pdf)}" target="_blank" rel="noopener">Open ↗</a>`;
      } else if (isNote && id) {
        action = `<button class="small-btn" data-open-note="${escapeHtml(id)}" data-item-title="${escapeHtml(title)}">Open ↗</button>`;
      }

      const icon = isVideo ? '▶' : (String(type).includes('DPP') ? '✎' : '▤');
      added += 1;
      return `<div class="content-item"><div class="content-icon">${icon}</div><div class="row-info"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(type)}${id ? ` · ${escapeHtml(String(id).slice(-8))}` : ''}</small></div>${action}</div>`;
    }).join('');
    if (html) $('content-list').insertAdjacentHTML('beforeend', html);
    return added;
  }

  function resourceUrl(attachment) {
    if (!attachment || typeof attachment !== 'object') return '';
    let url = attachment.url || attachment.fileUrl || attachment.pdfUrl || '';
    if (!url && (attachment.baseUrl || attachment.key)) {
      url = String(attachment.baseUrl || '') + String(attachment.key || '');
    }
    url = String(url || '').trim();
    if (!url) return '';
    if (/^https?:\/\//i.test(url)) return url;
    return 'https://static.pw.live/' + url.replace(/^\/+/, '');
  }

  function collectNoteAttachments(details, title) {
    const found = [];
    const add = (items, fallbackTitle) => {
      if (!Array.isArray(items)) return;
      items.forEach((attachment) => {
        const url = resourceUrl(attachment);
        if (!url) return;
        found.push({
          title: attachment.title || attachment.name || attachment.topic || fallbackTitle || title || 'Study resource',
          url
        });
      });
    };

    add(details?.attachmentIds, title);
    (Array.isArray(details?.homeworkIds) ? details.homeworkIds : []).forEach((homework) => {
      add(homework?.attachmentIds, homework?.topic || 'Class note');
    });
    (Array.isArray(details?.exerciseIds) ? details.exerciseIds : []).forEach((exercise) => {
      add(exercise?.attachmentIds, exercise?.title || 'DPP resource');
    });

    const unique = new Map();
    found.forEach((item) => { if (!unique.has(item.url)) unique.set(item.url, item); });
    return [...unique.values()];
  }

  function closeResourceModal() {
    const modal = $('resource-modal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    $('resource-modal-list').replaceChildren();
  }

  function showResourceModal(title, attachments) {
    $('resource-modal-title').textContent = title || 'Study resources';
    const list = $('resource-modal-list');
    list.replaceChildren();

    attachments.forEach((attachment, index) => {
      const row = document.createElement('div');
      row.className = 'resource-link-row';

      const label = document.createElement('div');
      label.className = 'resource-link-label';
      label.textContent = attachment.title || `Attachment ${index + 1}`;

      const link = document.createElement('a');
      link.className = 'small-btn';
      link.href = attachment.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'View ↗';

      row.append(label, link);
      list.appendChild(row);
    });

    const modal = $('resource-modal');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
  }

  async function openNoteResource(scheduleId, title, button) {
    if (!state.currentBatch || !state.currentSubject) {
      showToast('Open a course and subject before viewing notes.');
      return;
    }

    const originalText = button?.textContent || 'Open ↗';
    if (button) {
      button.disabled = true;
      button.textContent = 'Loading…';
    }

    try {
      const response = await api('pw_sch_dtl', {
        batchId: state.currentBatch.id,
        subjectId: state.currentSubject.id || state.currentSubject.internalId,
        scheduleId
      });
      const details = response?.data?.data || response?.data || response;
      const attachments = collectNoteAttachments(details, title);
      if (!attachments.length) throw new Error('No attachments were returned for this note.');
      showResourceModal(title, attachments);
    } catch (error) {
      console.error('[MSM Study] Could not open note:', error);
      showToast(`Could not open note: ${error.message || 'Request failed'}`);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = originalText;
      }
    }
  }

  function playRecorded(id, title) {
    const url = new URL('/test/player.html', location.origin);
    url.searchParams.set('videoId', id);
    url.searchParams.set('lectureId', id);
    url.searchParams.set('batchId', state.currentBatch.id);
    url.searchParams.set('subjectId', state.currentSubject.id || state.currentSubject.internalId);
    url.searchParams.set('tagId', state.currentTopic.id);
    url.searchParams.set('title', title || 'Recorded class');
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
    const video = event.target.closest('[data-play-recorded]');
    if (video) { playRecorded(video.dataset.playRecorded, video.dataset.itemTitle); return; }
    const note = event.target.closest('[data-open-note]');
    if (note) { openNoteResource(note.dataset.openNote, note.dataset.itemTitle, note); return; }
    if (event.target.closest('[data-close-resource]') || event.target.id === 'resource-modal') {
      closeResourceModal();
      return;
    }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      document.querySelectorAll('[data-filter]').forEach((button) => button.classList.toggle('active', button === filter));
      loadContent(filter.dataset.filter);
      return;
    }
    const back = event.target.closest('[data-back]');
    if (back) { setView(back.dataset.back); return; }
  }

  document.addEventListener('click', handleClick);
  $('global-search').addEventListener('input', (event) => filterCatalog(event.target.value));
  $('hero-courses').addEventListener('click', () => setView('courses'));
  $('view-all-courses').addEventListener('click', () => setView('courses'));
  $('empty-courses').addEventListener('click', () => setView('courses'));
  $('hero-refresh').addEventListener('click', () => loadCatalog().then(() => showToast('Course catalogue refreshed.')));
  $('courses-refresh').addEventListener('click', () => loadCatalog().then(() => showToast('Course catalogue refreshed.')));
  $('live-refresh').addEventListener('click', () => state.currentBatch ? loadTodayClasses().then(() => showToast('Schedule refreshed.')) : showToast('Open a course first.'));
  $('content-more').addEventListener('click', () => loadContent(state.contentFilter, true));
  $('mobile-menu').addEventListener('click', () => $('sidebar').classList.toggle('open'));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      $('sidebar').classList.remove('open');
      closeResourceModal();
    }
    if (event.key === 'Enter' && event.target.matches('[data-open-course]')) event.target.click();
  });

  async function boot() {
    await loadCatalog();
    const lastId = localStorage.getItem('msm_last_batch_id');
    if (lastId) {
      const last = state.batches.find((batch) => batch.id === lastId);
      if (last) $('course-subtitle').textContent = `Last opened · ${last.name}`;
    }
  }

  boot().catch((error) => {
    console.error('[MSM Study] Dashboard start failed:', error);
    setPanelMessage('home-course-grid', error.message, true);
  });
})();
