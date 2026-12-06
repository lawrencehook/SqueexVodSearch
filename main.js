// const HOST = 'http://localhost:3003';
const HOST = 'https://server.lawrencehook.com/SqueexVodSearch';

const PAGE_SIZE = 40;
const SEGMENTS_PER_EXPANDED_VIDEO = 12;

/* DOM refs */
const qs = (q, r = document) => r.querySelector(q);
const qsa = (q, r = document) => r.querySelectorAll(q);

const searchContainer = qs('#search-container');
const input = qs('#search-input');
const clearBtn = qs('#clear-btn');
const spinner = qs('#loading-spinner');
const randomBtn = qs('#random-btn');
const shareBtn = qs('#share-btn');
const suggestionsEl = qs('#suggestions');
const sugLeftBtn = qs('.sug-scroll.left');
const sugRightBtn = qs('.sug-scroll.right');

const chartPanel = qs('#chart-panel');
const statsMain = qs('#stats-main');
const statsUpdated = qs('#stats-updated');
const resetZoomBtn = qs('#reset-zoom-btn');
const rangeBtns = qsa('#chart-range-buttons button');
const ctx = qs('#barchart');
const chartHint = qs('#chart-hint');
const infoMessage = qs('#info-message');

const playerDock = qs('#player-dock');
const playerFrameWrap = qs('#player-frame-wrap');
const playerTitle = qs('#player-title');
const playerDate = qs('#player-date');
const playerExtLink = qs('#player-ext-link');
const playerCloseBtn = qs('#player-close-btn');
const playerCaption = qs('#player-caption');
const playerTimestamps = qs('#player-timestamps');

const resultsSection = qs('#results-section');
const visibleCountEl = qs('#visible-count');
const filterInput = qs('#filter-input');
const expandAllBtn = qs('#expand-all-btn');
const sortBtns = qsa('#sort-buttons button');
const resultsList = qs('#results-list');
const loadMoreBar = qs('#load-more-bar');
const loadMoreBtn = qs('#load-more-btn');
const loadAllBtn = qs('#load-all-btn');

/* State */
let activeSearchController = null;
let chart = null;
let currentWord = '';
let currentSegments = {};
let currentMeta = {};
let currentUpdatedAt = '';
let chartBuckets = []; // [{ x, y, ids, label }]
let currentBucketUnit = 'month';
let chartGlobalMin = null;
let chartGlobalMax = null;
let activeRangeMin = null;
let activeRangeMax = null;
let isZoomed = false;
let hoverDateX = null;

let currentSort = 'newest';
let currentFilter = '';
let visibleLimit = PAGE_SIZE;
let allExpanded = false;
let expandedVideos = new Set();
let fullyExpandedSegments = new Set();
let randomPool = [];
let activePlayback = null; // { vid, startTime }

/* Formatting helpers */
const dateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function formatDate(dateVal) {
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '';
  return dateFormatter.format(d);
}

function formatTimestamp(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total === 0) return '\u2014';
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

function calcDensity(hitCount, durationSec) {
  const dur = Number(durationSec) || 0;
  if (dur <= 0 || hitCount <= 0) return 0;
  return hitCount / (Math.max(dur, 60) / 3600);
}

function formatDensity(density) {
  if (!density || density <= 0) return '\u2014';
  if (density >= 100) return `${Math.round(density)}/hr`;
  return `${density.toFixed(1)}/hr`;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeCaptionText(text) {
  if (!text) return '';
  return text
    .replace(/&gt;&gt;\s*/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'");
}

function appendHighlightedText(parent, text, regex) {
  const clean = decodeCaptionText(text);
  const parts = clean.split(regex);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      const mark = document.createElement('mark');
      mark.textContent = part;
      parent.append(mark);
    } else {
      parent.append(document.createTextNode(part));
    }
  }
}

/* API */
async function fetchSearch(word, signal) {
  const url = `${HOST}/${encodeURIComponent(word.trim())}`;
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

/* Chart hover date plugin */
const hoverDatePlugin = {
  id: 'hoverDate',
  afterEvent(chartInstance, args) {
    const event = args.event;
    const prevX = hoverDateX;
    if (event.type === 'mousemove' && args.inChartArea) {
      hoverDateX = event.x;
    } else if (event.type === 'mouseout') {
      hoverDateX = null;
    }
    if (hoverDateX !== prevX) {
      chartInstance.draw();
    }
  },
  afterDraw(chartInstance) {
    if (hoverDateX === null) return;
    const xScale = chartInstance.scales.x;
    const dateVal = xScale.getValueForPixel(hoverDateX);
    if (!dateVal) return;
    const label = new Date(dateVal).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const c = chartInstance.ctx;
    const colors = getChartColors();
    c.save();
    c.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    c.fillStyle = colors.text;
    c.textAlign = 'center';
    c.fillText(label, hoverDateX, chartInstance.chartArea.bottom + 14);
    c.restore();
  },
};

ctx.addEventListener('dblclick', () => {
  if (!chart) return;
  resetZoom();
}, true);

/* Suggestions horizontal scroll (fixed non-overlapping arrows + vertical mouse wheel scrolls horizontally) */
function updateSuggestionsScroll() {
  const { scrollLeft, scrollWidth, clientWidth } = suggestionsEl;
  sugLeftBtn.disabled = scrollLeft <= 1;
  sugRightBtn.disabled = scrollLeft + clientWidth >= scrollWidth - 1;
}

sugLeftBtn.addEventListener('click', () => suggestionsEl.scrollBy({ left: -260, behavior: 'smooth' }));
sugRightBtn.addEventListener('click', () => suggestionsEl.scrollBy({ left: 260, behavior: 'smooth' }));
suggestionsEl.addEventListener('scroll', updateSuggestionsScroll);
suggestionsEl.addEventListener('wheel', e => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.preventDefault();
    suggestionsEl.scrollLeft += e.deltaY;
  }
}, { passive: false });
new ResizeObserver(updateSuggestionsScroll).observe(suggestionsEl);

/* Inline YouTube Player — always mounts a fresh visible iframe for reliable first-click autoplay */
function openPlayer(vid, startTime, captionText) {
  const meta = currentMeta[vid];
  const segments = currentSegments[vid] || [];
  const t = Math.max(0, Math.floor(Number(startTime) || 0) - 3);

  activePlayback = { vid, startTime: Number(startTime) };
  playerDock.hidden = false;

  const iframe = document.createElement('iframe');
  iframe.id = 'player-iframe';
  iframe.title = meta ? meta.title : 'YouTube video player';
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
  iframe.allowFullscreen = true;
  iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(vid)}?start=${t}&autoplay=1&rel=0`;
  playerFrameWrap.replaceChildren(iframe);

  playerTitle.textContent = meta ? meta.title : vid;
  playerTitle.href = `https://www.youtube.com/watch?v=${vid}&t=${t}`;
  playerDate.textContent = meta
    ? `${formatDate(meta.upload_date)}${meta.duration ? ` \u00B7 ${formatDuration(meta.duration)}` : ''}`
    : '';
  playerExtLink.href = `https://www.youtube.com/watch?v=${vid}&t=${t}`;

  const highlightRegex = new RegExp(`(${escapeRegExp(currentWord)})`, 'gi');
  playerCaption.replaceChildren();
  const tsSpan = document.createElement('span');
  tsSpan.className = 'seg-time';
  tsSpan.style.marginRight = '10px';
  tsSpan.textContent = formatTimestamp(startTime);
  playerCaption.append(tsSpan);
  appendHighlightedText(playerCaption, captionText || '', highlightRegex);

  playerTimestamps.replaceChildren();
  segments.forEach(([segStart, segText]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = formatTimestamp(segStart);
    btn.title = decodeCaptionText(segText);
    if (Number(segStart) === Number(startTime)) btn.classList.add('active');
    btn.addEventListener('click', () => openPlayer(vid, segStart, segText));
    playerTimestamps.append(btn);
  });

  syncPlayingRowHighlight();
  playerDock.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closePlayer() {
  activePlayback = null;
  playerDock.hidden = true;
  playerFrameWrap.replaceChildren();
  syncPlayingRowHighlight();
}

function syncPlayingRowHighlight() {
  qsa('.segment-row.playing', resultsList).forEach(el => el.classList.remove('playing'));
  if (!activePlayback) return;
  const sel = `.video-row[data-video-id="${activePlayback.vid}"] .segment-row[data-start="${activePlayback.startTime}"]`;
  const row = qs(sel, resultsList);
  if (row) row.classList.add('playing');
}

playerCloseBtn.addEventListener('click', closePlayer);

/* Filtering, sorting & dynamic stats */
function getFilteredSortedEntries() {
  const filterLower = currentFilter.trim().toLowerCase();
  const entries = [];

  for (const [vid, vidSegments] of Object.entries(currentSegments)) {
    const m = currentMeta[vid];
    if (!m) continue;
    const ts = new Date(m.upload_date).getTime();

    if (activeRangeMin !== null && activeRangeMax !== null) {
      if (ts < activeRangeMin || ts > activeRangeMax) continue;
    }

    if (filterLower) {
      const titleHit = (m.title || '').toLowerCase().includes(filterLower);
      const matchingSegs = titleHit
        ? vidSegments
        : vidSegments.filter(([, text]) => decodeCaptionText(text).toLowerCase().includes(filterLower));
      if (!titleHit && matchingSegs.length === 0) continue;
      entries.push({ vid, meta: m, ts, segments: matchingSegs });
    } else {
      entries.push({ vid, meta: m, ts, segments: vidSegments });
    }
  }

  if (currentSort === 'newest') {
    entries.sort((a, b) => b.ts - a.ts);
  } else if (currentSort === 'oldest') {
    entries.sort((a, b) => a.ts - b.ts);
  } else if (currentSort === 'mentions') {
    entries.sort((a, b) => b.segments.length - a.segments.length || b.ts - a.ts);
  } else if (currentSort === 'density') {
    entries.sort((a, b) => {
      const da = calcDensity(a.segments.length, a.meta.duration);
      const db = calcDensity(b.segments.length, b.meta.duration);
      return db - da || b.segments.length - a.segments.length || b.ts - a.ts;
    });
  }

  return entries;
}

function updateStats(entries) {
  const wordRegex = new RegExp(escapeRegExp(currentWord), 'ig');
  let totalMentions = 0;
  for (const e of entries) {
    for (const [, text] of e.segments) {
      totalMentions += (text.match(wordRegex) || []).length;
    }
  }
  const videoCount = entries.length;
  const isFiltered = isZoomed || Boolean(currentFilter.trim());

  statsMain.replaceChildren();
  const wordSpan = document.createElement('span');
  wordSpan.className = 'stats-word';
  wordSpan.textContent = currentWord;

  const mStrong = document.createElement('strong');
  mStrong.textContent = totalMentions.toLocaleString();

  const vStrong = document.createElement('strong');
  vStrong.textContent = videoCount.toLocaleString();

  statsMain.append(
    wordSpan,
    mStrong,
    ` mention${totalMentions !== 1 ? 's' : ''} across `,
    vStrong,
    ` video${videoCount !== 1 ? 's' : ''}`
  );

  if (isFiltered) {
    const note = document.createElement('span');
    note.className = 'stats-range-note';
    note.textContent = isZoomed && currentFilter.trim()
      ? ' (filtered + range)'
      : isZoomed
        ? ' (in selected range)'
        : ' (filtered)';
    statsMain.append(note);
  }

  statsUpdated.textContent = currentUpdatedAt ? `Updated ${formatDate(currentUpdatedAt)}` : '';
}

function buildVideoRow(entry, highlightRegex, maxHits) {
  const { vid, meta, segments } = entry;
  const isRowExpanded = allExpanded || expandedVideos.has(vid);

  const row = document.createElement('article');
  row.className = 'video-row' + (isRowExpanded ? ' expanded' : '');
  row.dataset.videoId = vid;
  row.dataset.uploadDate = String(entry.ts);

  // Collapsed/expandable table header row
  const header = document.createElement('div');
  header.className = 'video-row-header';
  header.setAttribute('role', 'button');
  header.setAttribute('aria-expanded', String(isRowExpanded));

  const chevron = document.createElement('span');
  chevron.className = 'row-chevron';
  chevron.textContent = '\u25B8';

  // Thumbnail button plays first hit in the internal player (never opens YouTube)
  const thumbBtn = document.createElement('button');
  thumbBtn.type = 'button';
  thumbBtn.className = 'thumb-btn';
  thumbBtn.title = 'Play first mention in inline player';
  const img = document.createElement('img');
  img.src = `https://img.youtube.com/vi/${vid}/mqdefault.jpg`;
  img.alt = '';
  img.loading = 'lazy';
  img.onerror = () => { img.style.display = 'none'; };
  const playOverlay = document.createElement('span');
  playOverlay.className = 'thumb-play';
  playOverlay.textContent = '\u25B6';
  thumbBtn.append(img, playOverlay);
  thumbBtn.addEventListener('click', e => {
    e.stopPropagation();
    expandedVideos.add(vid);
    const first = segments[0];
    if (first) openPlayer(vid, first[0], first[1]);
    renderResultsList();
  });

  // Title is plain text — clicking the row expands details instead of leaving the page
  const titleSpan = document.createElement('span');
  titleSpan.className = 'video-title';
  titleSpan.title = meta.title;
  titleSpan.textContent = meta.title;

  // Mini VOD timeline sparkline (0%-100% mention positions)
  const duration = Number(meta.duration) || (segments.length ? Number(segments[segments.length - 1][0]) || 0 : 0);
  const timelineEl = document.createElement('div');
  timelineEl.className = 'vod-timeline';
  timelineEl.title = duration > 0
    ? `${segments.length} mention${segments.length !== 1 ? 's' : ''} across ${formatDuration(duration)}`
    : '';
  const track = document.createElement('div');
  track.className = 'vod-timeline-track';
  timelineEl.append(track);
  if (duration > 0) {
    // Deduplicate visual buckets (~40 slots) so 60-hit VODs stay crisp
    const usedSlots = new Set();
    for (const [segStart] of segments) {
      const pct = Math.max(2, Math.min(98, (Number(segStart) / duration) * 100));
      const slot = Math.round(pct / 2.2);
      if (usedSlots.has(slot)) continue;
      usedSlots.add(slot);
      const tick = document.createElement('span');
      tick.className = 'vod-timeline-tick';
      tick.style.left = `${pct.toFixed(1)}%`;
      timelineEl.append(tick);
    }
  }

  const lengthStat = document.createElement('span');
  lengthStat.className = 'col-stat stat-length';
  lengthStat.textContent = formatDuration(duration);

  const densityVal = calcDensity(segments.length, duration);
  const densityStat = document.createElement('span');
  densityStat.className = 'col-stat stat-density';
  densityStat.textContent = formatDensity(densityVal);

  const dateEl = document.createElement('span');
  dateEl.className = 'col-stat stat-date';
  dateEl.textContent = formatDate(meta.upload_date);

  const hitsCell = document.createElement('div');
  hitsCell.className = 'hits-cell';
  const badge = document.createElement('span');
  badge.className = 'mention-badge';
  badge.textContent = `${segments.length}\u00D7`;
  badge.title = `${segments.length} mention${segments.length !== 1 ? 's' : ''}`;
  const barTrack = document.createElement('div');
  barTrack.className = 'hits-bar-track';
  const barFill = document.createElement('div');
  barFill.className = 'hits-bar-fill';
  const pct = maxHits > 0 ? Math.max(8, Math.round((segments.length / maxHits) * 100)) : 0;
  barFill.style.width = `${pct}%`;
  barTrack.append(barFill);
  hitsCell.append(badge, barTrack);

  header.append(chevron, thumbBtn, titleSpan, timelineEl, lengthStat, densityStat, dateEl, hitsCell);
  header.addEventListener('click', () => {
    if (allExpanded) {
      allExpanded = false;
      expandAllBtn.textContent = 'Expand all';
      expandedVideos = new Set(Object.keys(currentSegments));
      expandedVideos.delete(vid);
    } else if (expandedVideos.has(vid)) {
      expandedVideos.delete(vid);
    } else {
      expandedVideos.add(vid);
    }
    renderResultsList();
  });

  row.append(header);

  // Render expanded timestamp details only when expanded
  if (isRowExpanded) {
    const segWrap = document.createElement('div');
    segWrap.className = 'segments-wrap';

    const segList = document.createElement('div');
    segList.className = 'segments-list';

    const showAllSegs = fullyExpandedSegments.has(vid) || segments.length <= SEGMENTS_PER_EXPANDED_VIDEO + 2;
    const shown = showAllSegs ? segments : segments.slice(0, SEGMENTS_PER_EXPANDED_VIDEO);

    shown.forEach(([startTime, text]) => {
      const segRow = document.createElement('div');
      segRow.className = 'segment-row';
      segRow.dataset.start = String(startTime);
      if (activePlayback && activePlayback.vid === vid && activePlayback.startTime === Number(startTime)) {
        segRow.classList.add('playing');
      }

      const timeSpan = document.createElement('span');
      timeSpan.className = 'seg-time';
      timeSpan.textContent = formatTimestamp(startTime);

      const textSpan = document.createElement('span');
      textSpan.className = 'seg-text';
      appendHighlightedText(textSpan, text, highlightRegex);

      const playHint = document.createElement('span');
      playHint.className = 'seg-play-hint';
      playHint.textContent = '\u25B6';
      playHint.title = 'Play in inline player';

      segRow.addEventListener('click', () => openPlayer(vid, startTime, text));
      segRow.append(timeSpan, textSpan, playHint);
      segList.append(segRow);
    });

    segWrap.append(segList);

    if (segments.length > SEGMENTS_PER_EXPANDED_VIDEO + 2) {
      const remaining = segments.length - SEGMENTS_PER_EXPANDED_VIDEO;
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'seg-toggle-btn';
      toggleBtn.textContent = showAllSegs ? 'Show fewer timestamps' : `+ ${remaining} more mention${remaining !== 1 ? 's' : ''}`;
      toggleBtn.addEventListener('click', () => {
        if (fullyExpandedSegments.has(vid)) fullyExpandedSegments.delete(vid);
        else fullyExpandedSegments.add(vid);
        renderResultsList();
      });
      segWrap.append(toggleBtn);
    }

    row.append(segWrap);
  }

  return row;
}

function renderResultsList() {
  const entries = getFilteredSortedEntries();
  updateStats(entries);

  const highlightRegex = new RegExp(`(${escapeRegExp(currentWord)})`, 'gi');
  const slice = entries.slice(0, visibleLimit);
  const maxHits = entries.reduce((m, e) => Math.max(m, e.segments.length), 0);

  resultsList.replaceChildren();
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.style.padding = '18px';
    empty.style.textAlign = 'center';
    empty.style.color = 'var(--text-muted)';
    empty.style.fontSize = '0.9rem';
    empty.textContent = 'No videos match the current filter / date range.';
    resultsList.append(empty);
    visibleCountEl.textContent = '0 videos';
    loadMoreBar.hidden = true;
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of slice) {
    fragment.append(buildVideoRow(entry, highlightRegex, maxHits));
  }
  resultsList.append(fragment);

  visibleCountEl.textContent = slice.length < entries.length
    ? `Showing ${slice.length} of ${entries.length} videos`
    : `${entries.length} video${entries.length !== 1 ? 's' : ''}`;

  const remaining = entries.length - slice.length;
  if (remaining > 0) {
    loadMoreBar.hidden = false;
    loadMoreBtn.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} left)`;
  } else {
    loadMoreBar.hidden = true;
  }
}

/* Chart rendering */
function getChartColors() {
  const style = getComputedStyle(document.body);
  const isDark = document.body.classList.contains('dark');
  return {
    bar: isDark ? 'rgba(129, 140, 248, 0.88)' : 'rgba(79, 70, 229, 0.85)',
    barHover: isDark ? 'rgba(165, 180, 252, 1)' : 'rgba(67, 56, 202, 1)',
    text: style.getPropertyValue('--text-muted').trim(),
    grid: isDark ? 'rgba(55, 62, 71, 0.6)' : 'rgba(229, 231, 235, 0.9)',
    tooltip: isDark ? 'rgba(22, 27, 34, 0.96)' : 'rgba(17, 24, 39, 0.94)',
  };
}

function updateChartColors() {
  if (!chart) return;
  const colors = getChartColors();
  chart.data.datasets[0].backgroundColor = colors.bar;
  chart.data.datasets[0].borderColor = colors.bar;
  chart.data.datasets[0].hoverBackgroundColor = colors.barHover;
  chart.data.datasets[0].hoverBorderColor = colors.barHover;
  chart.options.plugins.tooltip.backgroundColor = colors.tooltip;
  chart.options.scales.x.ticks.color = colors.text;
  chart.options.scales.x.border.color = colors.grid;
  chart.options.scales.y.ticks.color = colors.text;
  chart.options.scales.y.grid.color = colors.grid;
  chart.options.scales.y.border.color = colors.grid;
  chart.update();
}

function chooseBucketUnit(minMs, maxMs) {
  const days = (maxMs - minMs) / 86400000;
  if (days > 420) return 'month';
  if (days > 110) return 'week';
  return 'day';
}

const monthFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

function buildBuckets(segments, meta, unit) {
  const map = new Map();

  for (const [vid, vidSegments] of Object.entries(segments)) {
    const m = meta[vid];
    if (!m) continue;
    const d = new Date(m.upload_date);
    const y = d.getUTCFullYear();
    const mo = d.getUTCMonth();
    const day = d.getUTCDate();

    let key, centerMs, label;
    if (unit === 'month') {
      key = `${y}-${String(mo + 1).padStart(2, '0')}`;
      centerMs = Date.UTC(y, mo, 15);
      label = monthFormatter.format(new Date(Date.UTC(y, mo, 1)));
    } else if (unit === 'week') {
      const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
      const monMs = Date.UTC(y, mo, day - dow);
      const monDate = new Date(monMs);
      key = monDate.toISOString().slice(0, 10);
      centerMs = monMs + 3 * 86400000;
      label = `Week of ${dateFormatter.format(monDate)}`;
    } else {
      const dayMs = Date.UTC(y, mo, day);
      key = new Date(dayMs).toISOString().slice(0, 10);
      centerMs = dayMs;
      label = dateFormatter.format(new Date(dayMs));
    }

    let b = map.get(key);
    if (!b) {
      b = { x: new Date(centerMs), y: 0, ids: [], label };
      map.set(key, b);
    }
    b.y += vidSegments.length;
    b.ids.push(vid);
  }

  return Array.from(map.values()).sort((a, b) => a.x.getTime() - b.x.getTime());
}

function barStyleForUnit(unit) {
  if (unit === 'month') return { barThickness: 12, borderRadius: 3, borderWidth: 0 };
  if (unit === 'week') return { barThickness: 9, borderRadius: 2, borderWidth: 0 };
  return { barThickness: 6, borderRadius: 2, borderWidth: 0 };
}

function updateChartHint(unit) {
  const unitLabel = unit === 'month' ? 'Monthly buckets' : unit === 'week' ? 'Weekly buckets' : 'Daily buckets';
  chartHint.replaceChildren();
  const pill = document.createElement('span');
  pill.className = 'bucket-pill';
  pill.textContent = unitLabel;
  const tip = document.createElement('span');
  tip.textContent = 'Drag chart to zoom \u00B7 click a bar to jump \u00B7 double-click to reset';
  chartHint.append(pill, tip);
}

function applyBucketUnit(unit) {
  if (!chart || unit === currentBucketUnit) return;
  currentBucketUnit = unit;
  chartBuckets = buildBuckets(currentSegments, currentMeta, unit);
  const ds = chart.data.datasets[0];
  const st = barStyleForUnit(unit);
  ds.data = chartBuckets.map(b => ({ x: b.x, y: b.y }));
  ds.barThickness = st.barThickness;
  ds.borderRadius = st.borderRadius;
  ds.borderWidth = st.borderWidth;
  updateChartHint(unit);
  chart.update('none');
}

function jumpToVideos(videoIds) {
  if (!videoIds || videoIds.length === 0) return;
  const idSet = new Set(videoIds);
  const entries = getFilteredSortedEntries();
  const targetIdx = entries.findIndex(e => idSet.has(e.vid));
  if (targetIdx === -1) return;

  const firstVid = entries[targetIdx].vid;
  expandedVideos.add(firstVid);
  if (targetIdx >= visibleLimit) {
    visibleLimit = targetIdx + 10;
  }
  renderResultsList();

  const firstEl = qs(`.video-row[data-video-id="${firstVid}"]`, resultsList);
  if (firstEl) {
    firstEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  videoIds.forEach(id => {
    const el = qs(`.video-row[data-video-id="${id}"]`, resultsList);
    if (el) {
      el.classList.add('highlight');
      setTimeout(() => el.classList.remove('highlight'), 2200);
    }
  });
}

function onChartRangeChanged() {
  if (!chart) return;
  const xScale = chart.scales.x;
  activeRangeMin = xScale.min;
  activeRangeMax = xScale.max;
  const fullMin = chartGlobalMin ? chartGlobalMin.getTime() : 0;
  const fullMax = chartGlobalMax ? chartGlobalMax.getTime() : 0;
  isZoomed = (activeRangeMin > fullMin + 86400000) || (activeRangeMax < fullMax - 86400000);
  resetZoomBtn.hidden = !isZoomed;
  applyBucketUnit(chooseBucketUnit(activeRangeMin, activeRangeMax));
  visibleLimit = PAGE_SIZE;
  renderResultsList();
}

function resetZoom() {
  if (!chart) return;
  chart.resetZoom();
  activeRangeMin = null;
  activeRangeMax = null;
  isZoomed = false;
  resetZoomBtn.hidden = true;
  rangeBtns.forEach(b => b.classList.toggle('active', b.dataset.range === 'all'));
  if (chartGlobalMin && chartGlobalMax) {
    applyBucketUnit(chooseBucketUnit(chartGlobalMin.getTime(), chartGlobalMax.getTime()));
  }
  visibleLimit = PAGE_SIZE;
  renderResultsList();
}

function setChartRange(range) {
  if (!chart || !chartGlobalMax) return;
  rangeBtns.forEach(b => b.classList.toggle('active', b.dataset.range === range));
  if (range === 'all') {
    resetZoom();
    return;
  }
  const max = new Date(chartGlobalMax);
  const min = new Date(chartGlobalMax);
  if (range === '3m') min.setMonth(min.getMonth() - 3);
  else if (range === '6m') min.setMonth(min.getMonth() - 6);
  else if (range === '1y') min.setFullYear(min.getFullYear() - 1);
  chart.zoomScale('x', { min: min.getTime(), max: max.getTime() });
  onChartRangeChanged();
}

function renderChart(word, segments, meta, dateRange) {
  if (chart) {
    chart.destroy();
    chart = null;
    hoverDateX = null;
  }

  let globalMin, globalMax;
  if (Array.isArray(dateRange) && dateRange.length === 2) {
    globalMin = new Date(dateRange[0]);
    globalMax = new Date(dateRange[1]);
  } else {
    const allDates = Object.values(meta).map(m => new Date(m.upload_date).getTime());
    globalMin = new Date(Math.min(...allDates));
    globalMax = new Date(Math.max(...allDates));
  }
  globalMin.setDate(globalMin.getDate() - 15);
  globalMax.setDate(globalMax.getDate() + 15);
  chartGlobalMin = globalMin;
  chartGlobalMax = globalMax;

  currentBucketUnit = chooseBucketUnit(globalMin.getTime(), globalMax.getTime());
  chartBuckets = buildBuckets(segments, meta, currentBucketUnit);
  updateChartHint(currentBucketUnit);

  const data = chartBuckets.map(b => ({ x: b.x, y: b.y }));
  const st = barStyleForUnit(currentBucketUnit);
  const colors = getChartColors();

  chart = new Chart(ctx, {
    type: 'bar',
    plugins: [hoverDatePlugin],
    data: {
      datasets: [{
        label: `Mentions of '${word}'`,
        data,
        backgroundColor: colors.bar,
        borderColor: colors.bar,
        borderWidth: st.borderWidth,
        hoverBackgroundColor: colors.barHover,
        hoverBorderColor: colors.barHover,
        borderRadius: st.borderRadius,
        borderSkipped: false,
        barThickness: st.barThickness,
        minBarLength: 4,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: 'nearest', intersect: true },
      onHover: (event, elements) => {
        event.native.target.style.cursor = elements.length ? 'pointer' : 'default';
      },
      onClick: (event, elements) => {
        if (elements.length > 0) {
          const bucket = chartBuckets[elements[0].index];
          if (bucket) jumpToVideos(bucket.ids);
        }
      },
      plugins: {
        legend: { display: false },
        zoom: {
          zoom: {
            drag: {
              enabled: true,
              backgroundColor: 'rgba(79, 70, 229, 0.14)',
              borderColor: 'rgba(79, 70, 229, 0.45)',
              borderWidth: 1,
            },
            mode: 'x',
            onZoomComplete: () => {
              rangeBtns.forEach(b => b.classList.remove('active'));
              onChartRangeChanged();
            },
          },
          limits: {
            x: { min: globalMin.getTime(), max: globalMax.getTime() },
          },
        },
        tooltip: {
          backgroundColor: colors.tooltip,
          titleFont: { size: 13, weight: '600' },
          bodyFont: { size: 12 },
          padding: 9,
          cornerRadius: 4,
          displayColors: false,
          callbacks: {
            title: items => {
              const bucket = items.length ? chartBuckets[items[0].dataIndex] : null;
              return bucket ? bucket.label : '';
            },
            label: item => {
              const bucket = chartBuckets[item.dataIndex];
              const vids = bucket ? bucket.ids.length : 1;
              const m = item.raw.y;
              return `${m} mention${m !== 1 ? 's' : ''} across ${vids} video${vids !== 1 ? 's' : ''} \u2014 click to jump`;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'time',
          min: globalMin,
          max: globalMax,
          time: {
            unit: 'month',
            displayFormats: { month: 'MMM yyyy' },
            tooltipFormat: 'MMM d, yyyy',
          },
          offset: true,
          grid: { display: false },
          ticks: {
            maxRotation: 0,
            color: colors.text,
            font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            callback(value) {
              return new Date(value).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
            },
          },
          afterBuildTicks(axis) {
            const min = axis.min;
            const max = axis.max;
            const range = max - min;
            const ticks = [{ value: min }];
            const minBuffer = range * 0.08;
            const startYear = new Date(min).getFullYear() + 1;
            const endYear = new Date(max).getFullYear();
            for (let y = startYear; y <= endYear; y++) {
              const jan1 = new Date(y, 0, 1).getTime();
              if (jan1 - min > minBuffer && max - jan1 > minBuffer) {
                ticks.push({ value: jan1 });
              }
            }
            ticks.push({ value: max });
            axis.ticks = ticks;
          },
          border: { display: true, color: colors.grid },
        },
        y: {
          beginAtZero: true,
          grid: { color: colors.grid, drawBorder: false },
          ticks: {
            color: colors.text,
            font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            padding: 6,
            maxTicksLimit: 3,
          },
          border: { display: false, color: colors.grid },
        },
      },
    },
  });
}

/* Response & Search flow */
function handleResponse(parsed) {
  spinner.classList.remove('active');
  searchContainer.classList.remove('loading');

  const { word, segments, meta, dateRange, updatedAt } = parsed || {};
  const videoCount = segments ? Object.keys(segments).length : 0;

  if (!word || videoCount === 0) {
    if (chart) {
      chart.destroy();
      chart = null;
      hoverDateX = null;
    }
    chartPanel.hidden = true;
    resultsSection.hidden = true;
    infoMessage.hidden = false;
    infoMessage.textContent = `No results for "${input.value}". Common stopwords and YouTube-censored swears are excluded — try an alternate spelling (e.g. "squeaks" instead of "squeex").`;
    return;
  }

  currentWord = word;
  currentSegments = segments;
  currentMeta = meta || {};
  currentUpdatedAt = updatedAt || '';
  activeRangeMin = null;
  activeRangeMax = null;
  isZoomed = false;
  visibleLimit = PAGE_SIZE;
  allExpanded = false;
  expandAllBtn.textContent = 'Expand all';
  expandedVideos.clear();
  fullyExpandedSegments.clear();
  currentFilter = '';
  filterInput.value = '';
  resetZoomBtn.hidden = true;
  rangeBtns.forEach(b => b.classList.toggle('active', b.dataset.range === 'all'));

  infoMessage.hidden = true;
  chartPanel.hidden = false;
  resultsSection.hidden = false;

  renderChart(word, segments, currentMeta, dateRange);
  renderResultsList();
}

function syncClearBtn() {
  clearBtn.classList.toggle('visible', input.value.length > 0);
}

function doSearch(term, updateUrl = true) {
  const trimmed = term.trim();
  if (!trimmed) return;

  if (updateUrl) setQueryParam(trimmed);
  if (activeSearchController) activeSearchController.abort();
  activeSearchController = new AbortController();

  spinner.classList.add('active');
  searchContainer.classList.add('loading');
  infoMessage.hidden = true;
  input.value = trimmed;
  syncClearBtn();

  fetchSearch(trimmed, activeSearchController.signal)
    .then(handleResponse)
    .catch(err => {
      if (err && err.name === 'AbortError') return;
      console.error('Search error:', err);
      spinner.classList.remove('active');
      searchContainer.classList.remove('loading');
      infoMessage.hidden = false;
      infoMessage.textContent = 'Something went wrong fetching results. Please try again.';
    });
}

/* URL params */
function getQueryParam() {
  return new URLSearchParams(window.location.search).get('q') || '';
}

function setQueryParam(term) {
  const url = new URL(window.location);
  url.searchParams.set('q', term);
  window.history.replaceState(null, '', url);
}

/* Event wiring */
input.addEventListener('input', syncClearBtn);
input.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    doSearch(input.value);
  }
});

clearBtn.addEventListener('click', () => {
  input.value = '';
  syncClearBtn();
  input.focus();
});

randomBtn.addEventListener('click', () => {
  if (randomPool.length === 0) return;
  let pick = randomPool[Math.floor(Math.random() * randomPool.length)];
  if (randomPool.length > 1 && pick === currentWord) {
    pick = randomPool[(randomPool.indexOf(pick) + 1) % randomPool.length];
  }
  doSearch(pick);
});

shareBtn.addEventListener('click', async () => {
  const url = window.location.href;
  try {
    await navigator.clipboard.writeText(url);
    const label = qs('.btn-label', shareBtn);
    shareBtn.classList.add('copied');
    if (label) label.textContent = 'Copied';
    setTimeout(() => {
      shareBtn.classList.remove('copied');
      if (label) label.textContent = 'Share';
    }, 1500);
  } catch {
    prompt('Copy link:', url);
  }
});

resetZoomBtn.addEventListener('click', resetZoom);
rangeBtns.forEach(btn => btn.addEventListener('click', () => setChartRange(btn.dataset.range)));

sortBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    currentSort = btn.dataset.sort;
    sortBtns.forEach(b => b.classList.toggle('active', b === btn));
    visibleLimit = PAGE_SIZE;
    renderResultsList();
  });
});

expandAllBtn.addEventListener('click', () => {
  allExpanded = !allExpanded;
  expandAllBtn.textContent = allExpanded ? 'Collapse all' : 'Expand all';
  if (!allExpanded) expandedVideos.clear();
  renderResultsList();
});

let filterTimer = null;
filterInput.addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    currentFilter = filterInput.value;
    visibleLimit = PAGE_SIZE;
    renderResultsList();
  }, 120);
});

loadMoreBtn.addEventListener('click', () => {
  visibleLimit += PAGE_SIZE;
  renderResultsList();
});

loadAllBtn.addEventListener('click', () => {
  visibleLimit = Number.MAX_SAFE_INTEGER;
  renderResultsList();
});

// Keyboard shortcuts: '/' focuses search, 'Esc' closes player or blurs input
document.addEventListener('keydown', e => {
  const tag = document.activeElement ? document.activeElement.tagName : '';
  if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
    e.preventDefault();
    input.focus();
    input.select();
  } else if (e.key === 'Escape') {
    if (!playerDock.hidden) {
      closePlayer();
    } else if (tag === 'INPUT') {
      document.activeElement.blur();
    }
  }
});

/* Suggestions & init */
const FALLBACK_SUGGESTIONS = ['bazinga', 'minecraft', 'speedrunner', 'fortnite', 'speedrun', 'emoji'];
const FALLBACK_RANDOM = [
  'unironically', 'speedrunning', 'instagram', 'twitchcon',
  'glitched', 'stardew', 'playthrough', 'subathon',
  'parasocial', 'koopas', 'goated', 'valorant',
];

function renderAllSuggestions(pills, trending, phrases) {
  suggestionsEl.replaceChildren();
  const phraseSet = new Set(phrases || []);
  const unique = [...new Set([...(pills || []), ...(trending || []), ...(phrases || [])])];

  for (let i = unique.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [unique[i], unique[j]] = [unique[j], unique[i]];
  }

  const frag = document.createDocumentFragment();
  unique.forEach(w => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = w;
    if (phraseSet.has(w)) btn.classList.add('sug-phrase');
    btn.addEventListener('click', () => doSearch(w));
    frag.append(btn);
  });
  suggestionsEl.append(frag);
  requestAnimationFrame(updateSuggestionsScroll);
}

function initSearch(randomWords) {
  randomPool = (randomWords && randomWords.length > 0) ? randomWords : FALLBACK_RANDOM;
  const paramWord = getQueryParam();
  if (!paramWord || paramWord === 'random') {
    const initial = randomPool[Math.floor(Math.random() * randomPool.length)];
    doSearch(initial, false);
  } else {
    doSearch(paramWord, false);
  }
}

fetch('suggestions.json?v=' + Date.now())
  .then(r => (r.ok ? r.json() : Promise.reject()))
  .then(data => {
    renderAllSuggestions(data.pills, data.trending, data.phrases);
    initSearch([...(data.random || []), ...(data.pills || []), ...(data.trending || [])]);
  })
  .catch(() => {
    renderAllSuggestions(FALLBACK_SUGGESTIONS);
    initSearch(FALLBACK_RANDOM);
  });

/* Theme switcher */
const themeBtns = qsa('#theme-switcher button');

function applyTheme(mode) {
  localStorage.setItem('theme', mode);
  themeBtns.forEach(b => b.classList.toggle('active', b.dataset.theme === mode));
  if (mode === 'system') {
    document.body.classList.toggle('dark', window.matchMedia('(prefers-color-scheme: dark)').matches);
  } else {
    document.body.classList.toggle('dark', mode === 'dark');
  }
  updateChartColors();
}

themeBtns.forEach(btn => btn.addEventListener('click', () => applyTheme(btn.dataset.theme)));
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (localStorage.getItem('theme') === 'system') applyTheme('system');
});
applyTheme(localStorage.getItem('theme') || 'system');
