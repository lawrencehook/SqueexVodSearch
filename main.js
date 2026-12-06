const HOST = (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ? 'http://127.0.0.1:3003'
  : 'https://server.lawrencehook.com/SqueexVodSearch';

const PAGE_SIZE = 40;
const SEGMENTS_PER_EXPANDED_VIDEO = 12;

/* DOM refs */
const qs = (q, r = document) => r.querySelector(q);
const qsa = (q, r = document) => r.querySelectorAll(q);

const searchContainer = qs('#search-container');
const input = qs('#search-input');
const clearBtn = qs('#clear-btn');
const spinner = qs('#loading-spinner');
const allVodsBtn = qs('#all-vods-btn');
const analyticsBtn = qs('#analytics-btn');
const randomBtn = qs('#random-btn');
const shareBtn = qs('#share-btn');
const suggestionsBar = qs('#suggestions-bar');
const suggestionsEl = qs('#suggestions');
const sugLeftBtn = qs('.sug-scroll.left');
const sugRightBtn = qs('.sug-scroll.right');

const chartPanel = qs('#chart-panel');
const statsMain = qs('#stats-main');
const statsUpdated = qs('#stats-updated');
const resetZoomBtn = qs('#reset-zoom-btn');
const zoomInBtn = qs('#zoom-in-btn');
const zoomOutBtn = qs('#zoom-out-btn');
const rangeBtns = qsa('#chart-range-buttons button');
const ctx = qs('#barchart');
const chartHint = qs('#chart-hint');
const infoMessage = qs('#info-message');

const playerDock = qs('#player-dock');
const playerFrameWrap = qs('#player-frame-wrap');
const playerScrubberWrap = qs('#player-scrubber-wrap');
const playerScrubber = qs('#player-scrubber');
const playerScrubberMarkers = qs('#player-scrubber-markers');
const playerScrubberPlayhead = qs('#player-scrubber-playhead');
const playerScrubberTooltip = qs('#player-scrubber-tooltip');
const playerScrubberHint = qs('#player-scrubber-hint');
const playerScrubberEnd = qs('#player-scrubber-end');
const playerTitle = qs('#player-title');
const playerDate = qs('#player-date');
const playerExtLink = qs('#player-ext-link');
const playerCloseBtn = qs('#player-close-btn');
const speedBtns = qsa('#speed-buttons button');
const playerStandouts = qs('#player-standouts');
const playerCaption = qs('#player-caption');
const playerTimestamps = qs('#player-timestamps');

const resultsSection = qs('#results-section');
const analyticsView = qs('#analytics-view');
const visibleCountEl = qs('#visible-count');
const filterInput = qs('#filter-input');
const expandAllBtn = qs('#expand-all-btn');
const colSortBtns = qsa('#results-table-header .col-sort');
const resultsList = qs('#results-list');
const loadMoreBar = qs('#load-more-bar');
const loadMoreBtn = qs('#load-more-btn');
const loadAllBtn = qs('#load-all-btn');

/* State */
let activeSearchController = null;
let chart = null;
let browseAllMode = false;
let analyticsMode = false;
let allVideosCache = null;
let analyticsDataCache = null;
let analyticsDataPromise = null;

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

let sortKey = 'date'; // 'title' | 'duration' | 'wpm' | 'date' | 'hits'
let sortDir = 'desc'; // 'asc' | 'desc'
let currentFilter = '';
let visibleLimit = PAGE_SIZE;
let allExpanded = false;
let expandedVideos = new Set();
let fullyExpandedSegments = new Set();
let randomPool = [];
let activePlayback = null; // { vid, startTime, duration, meta }
let playerFocusWord = null;
let playerFocusSegments = null;
const videoWordCache = new Map();
let ytApiPromise = null;
let ytPlayer = null;
let ytPlayerVid = null;
let ytPlayerReady = false;
let playerMountSeq = 0;
let playbackSpeed = Number(localStorage.getItem('playbackSpeed')) || 1;
if (![1, 1.25, 1.5, 1.75, 2].includes(playbackSpeed)) playbackSpeed = 1;

/* Formatting helpers */
const dateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

const monthFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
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

function formatWpm(wpm) {
  const val = Math.round(Number(wpm) || 0);
  return val > 0 ? `${val} wpm` : '\u2014';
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
  if (!regex) {
    parent.append(document.createTextNode(clean));
    return;
  }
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

async function fetchAllVideos(signal) {
  if (allVideosCache) return allVideosCache;
  const resp = await fetch(`${HOST}/api/videos`, { signal });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  allVideosCache = data;
  return data;
}

/* Chart hover date plugin */
const hoverDatePlugin = {
  id: 'hoverDate',
  afterEvent(chartInstance, args) {
    const event = args.event;
    // Skip redraws while dragging/panning so zoom selection box renders cleanly
    if (event.native && event.native.buttons) {
      hoverDateX = null;
      return;
    }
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

ctx.addEventListener('dblclick', e => {
  if (!chart) return;
  e.preventDefault();
  e.stopPropagation();
  resetZoom();
}, true);

/* Suggestions horizontal scroll */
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

/* Inline YouTube Player + Interactive Scrubber */
function renderPlayerScrubber(vid, startTime, duration, segments) {
  if (!duration || duration <= 0) {
    playerScrubberWrap.hidden = true;
    return;
  }

  playerScrubberWrap.hidden = false;
  playerScrubberEnd.textContent = formatTimestamp(duration);

  const playPct = Math.max(0, Math.min(100, (startTime / duration) * 100));
  playerScrubberPlayhead.style.left = `${playPct.toFixed(2)}%`;

  playerScrubberMarkers.replaceChildren();
  const usedSlots = new Set();
  for (const [segStart] of segments) {
    const pct = Math.max(0.5, Math.min(99.5, (Number(segStart) / duration) * 100));
    const slot = Math.round(pct * 2); // ~200 visual slots across 900px
    if (usedSlots.has(slot)) continue;
    usedSlots.add(slot);
    const m = document.createElement('span');
    m.className = 'scrubber-marker';
    m.style.left = `${pct.toFixed(2)}%`;
    playerScrubberMarkers.append(m);
  }
}

function getActivePlayerSegments(vid) {
  if (playerFocusWord && activePlayback && activePlayback.vid === vid && Array.isArray(playerFocusSegments)) {
    return playerFocusSegments;
  }
  return (!analyticsMode && currentSegments[vid]) || [];
}

function getScrubberPointerInfo(clientX) {
  if (!activePlayback || !activePlayback.duration) return null;
  const rect = playerScrubber.getBoundingClientRect();
  if (rect.width <= 0) return null;
  const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const sec = Math.round(pct * activePlayback.duration);
  const segs = getActivePlayerSegments(activePlayback.vid);
  let nearest = null;
  const snapThreshold = Math.max(8, activePlayback.duration * 0.012);
  let bestDist = snapThreshold;
  for (const seg of segs) {
    const dist = Math.abs(Number(seg[0]) - sec);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = seg;
    }
  }
  return { pct, sec, nearest };
}

playerScrubber.addEventListener('mousemove', e => {
  const info = getScrubberPointerInfo(e.clientX);
  if (!info) return;
  playerScrubberTooltip.hidden = false;
  const clampedPct = Math.max(8, Math.min(92, info.pct * 100));
  playerScrubberTooltip.style.left = `${clampedPct.toFixed(1)}%`;
  if (info.nearest) {
    playerScrubberTooltip.textContent = `${formatTimestamp(info.nearest[0])} \u00B7 ${decodeCaptionText(info.nearest[1])}`;
  } else {
    playerScrubberTooltip.textContent = formatTimestamp(info.sec);
  }
});

playerScrubber.addEventListener('mouseleave', () => {
  playerScrubberTooltip.hidden = true;
});

playerScrubber.addEventListener('click', e => {
  const info = getScrubberPointerInfo(e.clientX);
  if (!info || !activePlayback) return;
  if (info.nearest) {
    openPlayer(activePlayback.vid, info.nearest[0], info.nearest[1], {
      scroll: false,
      exactStart: false,
      keepFocus: true,
      metaOverride: activePlayback.meta,
    });
  } else {
    openPlayer(activePlayback.vid, info.sec, '', {
      scroll: false,
      exactStart: true,
      keepFocus: true,
      metaOverride: activePlayback.meta,
    });
  }
});

/* YouTube IFrame API loader + persistent playback speed */
function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') prev();
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => reject(new Error('Failed to load YouTube IFrame API'));
    document.head.append(s);
  });
  return ytApiPromise;
}

function syncSpeedUI() {
  speedBtns.forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.speed) === playbackSpeed);
  });
}

function applyPlaybackSpeed(rate) {
  playbackSpeed = rate;
  localStorage.setItem('playbackSpeed', String(rate));
  syncSpeedUI();
  if (ytPlayer && ytPlayerReady) {
    try {
      ytPlayer.setPlaybackRate(playbackSpeed);
    } catch {
      // Ignore if player is mid-transition
    }
  }
}

speedBtns.forEach(btn => {
  btn.addEventListener('click', () => applyPlaybackSpeed(Number(btn.dataset.speed)));
});
syncSpeedUI();

function destroyYtPlayer() {
  playerMountSeq += 1;
  ytPlayerReady = false;
  ytPlayerVid = null;
  if (ytPlayer) {
    try {
      ytPlayer.destroy();
    } catch {
      // Ignore destroy errors
    }
    ytPlayer = null;
  }
  playerFrameWrap.replaceChildren();
}

function mountOrSeekPlayer(vid, startSec) {
  // Fast in-place seek if same video is already mounted & ready
  if (ytPlayer && ytPlayerReady && ytPlayerVid === vid) {
    try {
      ytPlayer.seekTo(startSec, true);
      ytPlayer.setPlaybackRate(playbackSpeed);
      ytPlayer.playVideo();
      return;
    } catch {
      // Fall through to clean remount
    }
  }

  destroyYtPlayer();
  const seq = playerMountSeq;
  const hostEl = document.createElement('div');
  hostEl.id = 'player-iframe';
  playerFrameWrap.replaceChildren(hostEl);

  loadYouTubeApi().then(() => {
    if (seq !== playerMountSeq) return; // Superseded by another click or close
    ytPlayerVid = vid;
    ytPlayer = new window.YT.Player(hostEl, {
      videoId: vid,
      playerVars: {
        start: startSec,
        autoplay: 1,
        rel: 0,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: e => {
          if (seq !== playerMountSeq) return;
          ytPlayerReady = true;
          try {
            e.target.setPlaybackRate(playbackSpeed);
            e.target.playVideo();
          } catch {
            // Ignore autoplay restriction if any
          }
        },
        onStateChange: e => {
          if (seq !== playerMountSeq) return;
          if (e.data === window.YT.PlayerState.PLAYING) {
            try {
              if (e.target.getPlaybackRate() !== playbackSpeed) {
                e.target.setPlaybackRate(playbackSpeed);
              }
            } catch {
              // Ignore
            }
          }
        },
      },
    });
  }).catch(() => {
    if (seq !== playerMountSeq) return;
    // Fallback to direct iframe if API script is blocked
    const iframe = document.createElement('iframe');
    iframe.id = 'player-iframe';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.allowFullscreen = true;
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(vid)}?start=${startSec}&autoplay=1&rel=0`;
    playerFrameWrap.replaceChildren(iframe);
  });
}

function loadAnalyticsData() {
  if (analyticsDataCache) return Promise.resolve(analyticsDataCache);
  if (analyticsDataPromise) return analyticsDataPromise;
  analyticsDataPromise = fetch('analytics.json?v=' + Date.now())
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then(data => {
      analyticsDataCache = data;
      // Refresh standout strips & list row tags once analytics.json loads
      if (!playerDock.hidden && activePlayback) {
        renderPlayerStandouts(activePlayback.vid);
      }
      if (!analyticsMode && !resultsSection.hidden) {
        renderResultsList();
      }
      return data;
    })
    .catch(err => {
      analyticsDataPromise = null;
      throw err;
    });
  return analyticsDataPromise;
}

function renderStandoutStrip(container, vid, { showInspectLink = true, activeWord = null, onWordClick = null } = {}) {
  if (!container) return;
  const standouts = analyticsDataCache && analyticsDataCache.vodStandouts && analyticsDataCache.vodStandouts[vid];
  container.replaceChildren();
  if ((!standouts || standouts.length === 0) && !showInspectLink) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  if (standouts && standouts.length > 0) {
    const label = document.createElement('span');
    label.className = 'standout-label';
    label.textContent = 'Standout words:';
    label.title = 'Most unusually frequent words in this VOD vs the surrounding ±15 VODs';
    container.append(label);

    for (const [word, count] of standouts) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'standout-pill';
      if (activeWord && activeWord === word) pill.classList.add('active');
      pill.title = onWordClick
        ? `Show timeline of "${word}" in this video (${count} mentions)`
        : `Search "${word}" (${count} mentions in this VOD)`;
      pill.textContent = word;
      const cnt = document.createElement('span');
      cnt.className = 'standout-cnt';
      cnt.textContent = String(count);
      pill.append(cnt);
      pill.addEventListener('click', e => {
        e.stopPropagation();
        if (onWordClick) onWordClick(word);
        else doSearch(word);
      });
      container.append(pill);
    }
  }

  if (showInspectLink) {
    const inspectBtn = document.createElement('button');
    inspectBtn.type = 'button';
    inspectBtn.className = 'standout-inspect-btn';
    inspectBtn.textContent = 'VOD analytics \u2192';
    inspectBtn.title = 'Open WPM pacing & standout analytics for this VOD';
    inspectBtn.addEventListener('click', e => {
      e.stopPropagation();
      doOpenAnalytics(vid, true);
    });
    container.append(inspectBtn);
  }
}

function renderPlayerStandouts(vid) {
  renderStandoutStrip(playerStandouts, vid, {
    showInspectLink: !analyticsMode,
    activeWord: playerFocusWord,
    onWordClick: word => togglePlayerStandoutWord(vid, word),
  });
}

function renderPlayerTimelineAndTimestamps(vid, rawStart, duration, segments, metaOverride) {
  renderPlayerScrubber(vid, rawStart, duration, segments);

  if (playerScrubberHint) {
    if (playerFocusWord) {
      playerScrubberHint.textContent = `Timeline for "${playerFocusWord}" (${segments.length} mention${segments.length !== 1 ? 's' : ''} in this video)`;
    } else if (segments.length > 0 && currentWord && !analyticsMode) {
      playerScrubberHint.textContent = `Timeline for "${currentWord}" (${segments.length} mention${segments.length !== 1 ? 's' : ''}) \u00B7 click to jump`;
    } else {
      playerScrubberHint.textContent = 'Click anywhere on timeline to jump';
    }
  }

  playerTimestamps.replaceChildren();
  playerTimestamps.hidden = segments.length === 0;
  segments.forEach(([segStart, segText]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = formatTimestamp(segStart);
    btn.title = decodeCaptionText(segText);
    if (Number(segStart) === rawStart) btn.classList.add('active');
    btn.addEventListener('click', () => openPlayer(vid, segStart, segText, {
      scroll: false,
      keepFocus: true,
      metaOverride,
    }));
    playerTimestamps.append(btn);
  });
}

async function togglePlayerStandoutWord(vid, word) {
  if (!activePlayback || activePlayback.vid !== vid) return;

  if (playerFocusWord === word) {
    playerFocusWord = null;
    playerFocusSegments = null;
    renderPlayerStandouts(vid);
    const baseSegs = getActivePlayerSegments(vid);
    renderPlayerTimelineAndTimestamps(vid, activePlayback.startTime, activePlayback.duration, baseSegs, activePlayback.meta);
    return;
  }

  playerFocusWord = word;
  playerFocusSegments = [];
  renderPlayerStandouts(vid);
  if (playerScrubberHint) {
    playerScrubberHint.textContent = `Loading "${word}" timeline for this video...`;
  }

  const cacheKey = `${vid}:${word}`;
  try {
    let segs = videoWordCache.get(cacheKey);
    if (!segs) {
      const res = await fetch(`${HOST}/api/video/${encodeURIComponent(vid)}/word/${encodeURIComponent(word)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      segs = data.segments || [];
      videoWordCache.set(cacheKey, segs);
    }
    if (!activePlayback || activePlayback.vid !== vid || playerFocusWord !== word) return;
    playerFocusSegments = segs;
    renderPlayerTimelineAndTimestamps(vid, activePlayback.startTime, activePlayback.duration, segs, activePlayback.meta);
  } catch (err) {
    console.error('Failed to load in-video word timeline:', err);
    if (playerScrubberHint) {
      playerScrubberHint.textContent = `Could not load "${word}" mentions for this video`;
    }
  }
}

function openPlayer(vid, startTime, captionText, { scroll = true, exactStart = false, metaOverride = null, keepFocus = false } = {}) {
  const isSameVideo = Boolean(activePlayback && activePlayback.vid === vid);
  if (!isSameVideo || !keepFocus) {
    playerFocusWord = null;
    playerFocusSegments = null;
  }

  const meta = metaOverride || (isSameVideo && activePlayback.meta) || currentMeta[vid] || (allVideosCache && allVideosCache.meta && allVideosCache.meta[vid]);
  const segments = getActivePlayerSegments(vid);
  const duration = Number(meta && meta.duration) || (segments.length ? Number(segments[segments.length - 1][0]) || 0 : 0);
  const rawStart = Math.max(0, Math.floor(Number(startTime) || 0));
  const t = exactStart ? rawStart : Math.max(0, rawStart - 3);

  activePlayback = { vid, startTime: rawStart, duration, meta };
  playerDock.hidden = false;

  mountOrSeekPlayer(vid, t);
  renderPlayerTimelineAndTimestamps(vid, rawStart, duration, segments, meta);

  playerTitle.textContent = meta ? meta.title : vid;
  playerTitle.href = `https://www.youtube.com/watch?v=${vid}&t=${t}`;
  if (meta) {
    const metaParts = [formatDate(meta.upload_date || meta.date)];
    if (meta.duration) metaParts.push(formatDuration(meta.duration));
    if (meta.wpm) metaParts.push(formatWpm(meta.wpm));
    playerDate.textContent = metaParts.filter(Boolean).join(' \u00B7 ');
  } else {
    playerDate.textContent = '';
  }
  playerExtLink.href = `https://www.youtube.com/watch?v=${vid}&t=${t}`;
  renderPlayerStandouts(vid);

  const highlightTerm = playerFocusWord || (!analyticsMode ? currentWord : '');
  if (captionText) {
    playerCaption.hidden = false;
    const highlightRegex = highlightTerm ? new RegExp(`(${escapeRegExp(highlightTerm)})`, 'gi') : null;
    playerCaption.replaceChildren();
    const tsSpan = document.createElement('span');
    tsSpan.className = 'seg-time';
    tsSpan.style.marginRight = '10px';
    tsSpan.textContent = formatTimestamp(rawStart);
    playerCaption.append(tsSpan);
    appendHighlightedText(playerCaption, captionText, highlightRegex);
  } else if (rawStart > 0) {
    playerCaption.hidden = false;
    playerCaption.replaceChildren();
    const tsSpan = document.createElement('span');
    tsSpan.className = 'seg-time';
    tsSpan.style.marginRight = '10px';
    tsSpan.textContent = formatTimestamp(rawStart);
    playerCaption.append(tsSpan, document.createTextNode('Jumped to timeline position'));
  } else {
    playerCaption.hidden = true;
  }

  syncPlayingRowHighlight();
  if (scroll) {
    playerDock.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function closePlayer() {
  activePlayback = null;
  playerFocusWord = null;
  playerFocusSegments = null;
  playerDock.hidden = true;
  destroyYtPlayer();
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

/* Column sorting UI */
function syncSortHeaderUI() {
  colSortBtns.forEach(btn => {
    const key = btn.dataset.sort;
    const isActive = key === sortKey;
    btn.classList.toggle('active', isActive);
    const ind = qs('.sort-ind', btn);
    if (ind) {
      ind.textContent = isActive ? (sortDir === 'desc' ? '\u2193' : '\u2191') : '';
    }
  });
}

colSortBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.sort;
    if (key === sortKey) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc';
    } else {
      sortKey = key;
      sortDir = key === 'title' ? 'asc' : 'desc';
    }
    syncSortHeaderUI();
    visibleLimit = PAGE_SIZE;
    renderResultsList();
  });
});

/* Filtering, sorting & dynamic stats */
function getFilteredSortedEntries() {
  const filterLower = currentFilter.trim().toLowerCase();
  const entries = [];

  if (browseAllMode) {
    for (const [vid, m] of Object.entries(currentMeta)) {
      const ts = new Date(m.upload_date).getTime();
      if (activeRangeMin !== null && activeRangeMax !== null) {
        if (ts < activeRangeMin || ts > activeRangeMax) continue;
      }
      if (filterLower && !(m.title || '').toLowerCase().includes(filterLower)) continue;
      entries.push({ vid, meta: m, ts, segments: [] });
    }
  } else {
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
  }

  const mult = sortDir === 'asc' ? 1 : -1;
  entries.sort((a, b) => {
    let cmp = 0;
    if (sortKey === 'title') {
      cmp = (a.meta.title || '').localeCompare(b.meta.title || '', undefined, { sensitivity: 'base' });
    } else if (sortKey === 'duration') {
      cmp = (Number(a.meta.duration) || 0) - (Number(b.meta.duration) || 0);
    } else if (sortKey === 'wpm') {
      cmp = (Number(a.meta.wpm) || 0) - (Number(b.meta.wpm) || 0);
    } else if (sortKey === 'hits') {
      cmp = a.segments.length - b.segments.length;
    } else {
      cmp = a.ts - b.ts;
    }
    if (cmp !== 0) return cmp * mult;
    return b.ts - a.ts;
  });

  return entries;
}

function updateStats(entries) {
  const videoCount = entries.length;
  const isFiltered = isZoomed || Boolean(currentFilter.trim());

  statsMain.replaceChildren();

  if (browseAllMode) {
    let totalSec = 0;
    let wpmSum = 0;
    let wpmCount = 0;
    for (const e of entries) {
      totalSec += Number(e.meta.duration) || 0;
      if (e.meta.wpm > 0) {
        wpmSum += e.meta.wpm;
        wpmCount += 1;
      }
    }
    const totalHours = Math.round(totalSec / 3600);
    const avgWpm = wpmCount > 0 ? Math.round(wpmSum / wpmCount) : 0;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'stats-word';
    titleSpan.textContent = 'All VODs';

    const vStrong = document.createElement('strong');
    vStrong.textContent = videoCount.toLocaleString();

    const hStrong = document.createElement('strong');
    hStrong.textContent = `${totalHours.toLocaleString()}h`;

    const wStrong = document.createElement('strong');
    wStrong.textContent = `${avgWpm} wpm`;

    statsMain.append(
      titleSpan,
      vStrong,
      ` video${videoCount !== 1 ? 's' : ''} \u00B7 `,
      hStrong,
      ' total \u00B7 avg ',
      wStrong
    );
  } else {
    const wordRegex = new RegExp(escapeRegExp(currentWord), 'ig');
    let totalMentions = 0;
    for (const e of entries) {
      for (const [, text] of e.segments) {
        totalMentions += (text.match(wordRegex) || []).length;
      }
    }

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
  }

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
  const isRowExpanded = !browseAllMode && (allExpanded || expandedVideos.has(vid));

  const row = document.createElement('article');
  row.className = 'video-row' + (isRowExpanded ? ' expanded' : '');
  row.dataset.videoId = vid;
  row.dataset.uploadDate = String(entry.ts);

  const header = document.createElement('div');
  header.className = 'video-row-header';
  header.setAttribute('role', 'button');
  if (!browseAllMode) header.setAttribute('aria-expanded', String(isRowExpanded));

  const chevron = document.createElement('span');
  chevron.className = 'row-chevron';
  chevron.textContent = '\u25B8';

  const thumbBtn = document.createElement('button');
  thumbBtn.type = 'button';
  thumbBtn.className = 'thumb-btn';
  thumbBtn.title = browseAllMode ? 'Play video in inline player' : 'Play first mention in inline player';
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
    if (browseAllMode) {
      openPlayer(vid, 0, '', { exactStart: true });
    } else {
      expandedVideos.add(vid);
      const first = segments[0];
      if (first) openPlayer(vid, first[0], first[1]);
      renderResultsList();
    }
  });

  const titleCell = document.createElement('div');
  titleCell.className = 'video-title-cell';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'video-title';
  titleSpan.title = meta.title;
  titleSpan.textContent = meta.title;
  titleCell.append(titleSpan);

  const standouts = analyticsDataCache && analyticsDataCache.vodStandouts && analyticsDataCache.vodStandouts[vid];
  if (standouts && standouts.length > 0) {
    const tagsEl = document.createElement('div');
    tagsEl.className = 'video-row-tags';
    for (const [word, count] of standouts.slice(0, 5)) {
      const tag = document.createElement('button');
      tag.type = 'button';
      tag.className = 'row-tag';
      tag.textContent = word;
      tag.title = `Open timeline of "${word}" in this video (${count} mentions)`;
      tag.addEventListener('click', e => {
        e.stopPropagation();
        openPlayer(vid, 0, '', { exactStart: true });
        togglePlayerStandoutWord(vid, word);
      });
      tagsEl.append(tag);
    }
    titleCell.append(tagsEl);
  }

  const duration = Number(meta.duration) || (segments.length ? Number(segments[segments.length - 1][0]) || 0 : 0);
  const timelineEl = document.createElement('div');
  timelineEl.className = 'vod-timeline';
  if (!browseAllMode) {
    timelineEl.title = duration > 0
      ? `${segments.length} mention${segments.length !== 1 ? 's' : ''} across ${formatDuration(duration)}`
      : '';
    const track = document.createElement('div');
    track.className = 'vod-timeline-track';
    timelineEl.append(track);
    if (duration > 0) {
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
  }

  const lengthStat = document.createElement('span');
  lengthStat.className = 'col-stat stat-length';
  lengthStat.textContent = formatDuration(duration);

  const wpmStat = document.createElement('span');
  wpmStat.className = 'col-stat stat-wpm';
  wpmStat.textContent = formatWpm(meta.wpm);
  if (meta.wpm) wpmStat.title = `Overall speaking rate: ${meta.wpm} words per minute`;

  const dateEl = document.createElement('span');
  dateEl.className = 'col-stat stat-date';
  dateEl.textContent = formatDate(meta.upload_date);

  const hitsCell = document.createElement('div');
  hitsCell.className = 'hits-cell';
  if (!browseAllMode) {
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
  }

  header.append(chevron, thumbBtn, titleCell, timelineEl, lengthStat, wpmStat, dateEl, hitsCell);
  header.addEventListener('click', () => {
    if (browseAllMode) {
      openPlayer(vid, 0, '', { exactStart: true });
      return;
    }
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

  if (isRowExpanded) {
    const segWrap = document.createElement('div');
    segWrap.className = 'segments-wrap';

    const standoutRow = document.createElement('div');
    standoutRow.className = 'standout-strip row-standout-strip';
    renderStandoutStrip(standoutRow, vid, { showInspectLink: true });
    if (!standoutRow.hidden) segWrap.append(standoutRow);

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

  const highlightRegex = !browseAllMode && currentWord ? new RegExp(`(${escapeRegExp(currentWord)})`, 'gi') : null;
  const slice = entries.slice(0, visibleLimit);
  const maxHits = browseAllMode ? 0 : entries.reduce((m, e) => Math.max(m, e.segments.length), 0);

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

/* Chart rendering with adaptive Monthly / Weekly / Daily bucketing */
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

function buildBuckets(segments, meta, unit) {
  const map = new Map();
  const iter = browseAllMode
    ? Object.entries(meta).map(([vid, m]) => [vid, m, 1])
    : Object.entries(segments).map(([vid, segs]) => [vid, meta[vid], segs.length]);

  for (const [vid, m, count] of iter) {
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
      const dow = (d.getUTCDay() + 6) % 7;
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
    b.y += count;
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
  pill.textContent = browseAllMode ? `${unitLabel} (VODs)` : unitLabel;
  const tip = document.createElement('span');
  tip.textContent = 'Scroll or drag to zoom \u00B7 Shift+drag to pan \u00B7 click bar to jump \u00B7 dbl-click to reset';
  chartHint.append(pill, tip);
}

function applyBucketUnit(unit, shouldUpdate = true) {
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
  if (shouldUpdate) chart.update('none');
}

function jumpToVideos(videoIds) {
  if (!videoIds || videoIds.length === 0) return;
  const idSet = new Set(videoIds);
  const entries = getFilteredSortedEntries();
  const targetIdx = entries.findIndex(e => idSet.has(e.vid));
  if (targetIdx === -1) return;

  const firstVid = entries[targetIdx].vid;
  if (!browseAllMode) expandedVideos.add(firstVid);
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
  const fullMin = chartGlobalMin ? chartGlobalMin.getTime() : 0;
  const fullMax = chartGlobalMax ? chartGlobalMax.getTime() : 0;
  const zoomedNow = (xScale.min > fullMin + 86400000) || (xScale.max < fullMax - 86400000);
  if (!zoomedNow) {
    resetZoom();
    return;
  }
  activeRangeMin = xScale.min;
  activeRangeMax = xScale.max;
  isZoomed = true;
  resetZoomBtn.hidden = false;
  applyBucketUnit(chooseBucketUnit(activeRangeMin, activeRangeMax), true);
  visibleLimit = PAGE_SIZE;
  renderResultsList();
}

function resetZoom() {
  if (!chart) return;
  activeRangeMin = null;
  activeRangeMax = null;
  isZoomed = false;
  resetZoomBtn.hidden = true;
  rangeBtns.forEach(b => b.classList.toggle('active', b.dataset.range === 'all'));
  if (chartGlobalMin && chartGlobalMax) {
    const fullMin = chartGlobalMin.getTime();
    const fullMax = chartGlobalMax.getTime();
    applyBucketUnit(chooseBucketUnit(fullMin, fullMax), false);
    chart.options.scales.x.min = fullMin;
    chart.options.scales.x.max = fullMax;
  }
  chart.resetZoom('none');
  chart.update('none');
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
  const minMs = Math.max(chartGlobalMin.getTime(), min.getTime());
  const maxMs = max.getTime();
  applyBucketUnit(chooseBucketUnit(minMs, maxMs), false);
  chart.zoomScale('x', { min: minMs, max: maxMs }, 'none');
  onChartRangeChanged();
}

function renderChart(labelName, segments, meta, dateRange) {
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
        label: labelName,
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
          pan: {
            enabled: true,
            mode: 'x',
            modifierKey: 'shift',
            onPanComplete: () => {
              rangeBtns.forEach(b => b.classList.remove('active'));
              onChartRangeChanged();
            },
          },
          zoom: {
            wheel: {
              enabled: true,
              speed: 0.12,
            },
            pinch: {
              enabled: true,
            },
            drag: {
              enabled: true,
              threshold: 8,
              backgroundColor: 'rgba(79, 70, 229, 0.18)',
              borderColor: 'rgba(79, 70, 229, 0.6)',
              borderWidth: 1,
            },
            mode: 'x',
            onZoomComplete: () => {
              rangeBtns.forEach(b => b.classList.remove('active'));
              onChartRangeChanged();
            },
          },
          limits: {
            x: {
              min: globalMin.getTime(),
              max: globalMax.getTime(),
              minRange: 14 * 86400000,
            },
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
              if (browseAllMode) {
                return `${vids} video${vids !== 1 ? 's' : ''} \u2014 click to jump`;
              }
              const m = item.raw.y;
              return `${m} mention${m !== 1 ? 's' : ''} across ${vids} video${vids !== 1 ? 's' : ''} \u2014 click to jump`;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'time',
          min: globalMin.getTime(),
          max: globalMax.getTime(),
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

/* View mode helpers */
function syncModeUI() {
  resultsSection.classList.toggle('mode-all', browseAllMode);
  allVodsBtn.classList.toggle('active', browseAllMode && !analyticsMode);
  analyticsBtn.classList.toggle('active', analyticsMode);
  analyticsView.hidden = !analyticsMode;
  suggestionsBar.hidden = analyticsMode;
  expandAllBtn.hidden = browseAllMode;
  filterInput.placeholder = browseAllMode ? 'Filter titles...' : 'Filter titles or captions...';
  if (browseAllMode && sortKey === 'hits') {
    sortKey = 'date';
    sortDir = 'desc';
  }
  syncSortHeaderUI();
}

function exitAnalyticsMode() {
  if (!analyticsMode) return;
  analyticsMode = false;
  syncModeUI();
}

function doOpenAnalytics(vid = '', updateUrl = true, tab = '') {
  if (activeSearchController) activeSearchController.abort();
  spinner.classList.remove('active');
  searchContainer.classList.remove('loading');

  analyticsMode = true;
  browseAllMode = false;
  const resolvedTab = tab || (vid ? 'spotlight' : '');
  if (updateUrl) setUrlParams({ view: 'analytics', tab: resolvedTab, vid });

  chartPanel.hidden = true;
  resultsSection.hidden = true;
  infoMessage.hidden = true;
  syncModeUI();

  if (window.SqueexAnalytics && typeof window.SqueexAnalytics.open === 'function') {
    window.SqueexAnalytics.open(vid, resolvedTab);
  }
}

function handleSearchResponse(parsed) {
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

  browseAllMode = false;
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

  syncModeUI();
  infoMessage.hidden = true;
  chartPanel.hidden = false;
  resultsSection.hidden = false;

  renderChart(`Mentions of '${word}'`, segments, currentMeta, dateRange);
  renderResultsList();
}

function handleAllVideosResponse(data) {
  spinner.classList.remove('active');
  searchContainer.classList.remove('loading');

  browseAllMode = true;
  currentWord = '';
  currentSegments = {};
  currentMeta = data.meta || {};
  currentUpdatedAt = data.updatedAt || '';
  activeRangeMin = null;
  activeRangeMax = null;
  isZoomed = false;
  visibleLimit = PAGE_SIZE;
  allExpanded = false;
  expandedVideos.clear();
  fullyExpandedSegments.clear();
  currentFilter = '';
  filterInput.value = '';
  resetZoomBtn.hidden = true;
  rangeBtns.forEach(b => b.classList.toggle('active', b.dataset.range === 'all'));

  syncModeUI();
  infoMessage.hidden = true;
  chartPanel.hidden = false;
  resultsSection.hidden = false;

  renderChart('VODs uploaded', {}, currentMeta, data.dateRange);
  renderResultsList();
}

function syncClearBtn() {
  clearBtn.classList.toggle('visible', input.value.length > 0);
}

function doBrowseAll(updateUrl = true) {
  exitAnalyticsMode();
  if (updateUrl) setUrlParams({ view: 'all' });
  if (activeSearchController) activeSearchController.abort();
  activeSearchController = new AbortController();

  spinner.classList.add('active');
  searchContainer.classList.add('loading');
  infoMessage.hidden = true;
  input.value = '';
  syncClearBtn();

  fetchAllVideos(activeSearchController.signal)
    .then(handleAllVideosResponse)
    .catch(err => {
      if (err && err.name === 'AbortError') return;
      console.error('Browse all error:', err);
      spinner.classList.remove('active');
      searchContainer.classList.remove('loading');
      infoMessage.hidden = false;
      infoMessage.textContent = 'Something went wrong loading all VODs. Please try again.';
    });
}

function doSearch(term, updateUrl = true) {
  const trimmed = term.trim();
  if (!trimmed) {
    doBrowseAll(updateUrl);
    return;
  }

  exitAnalyticsMode();
  if (updateUrl) setUrlParams({ q: trimmed });
  if (activeSearchController) activeSearchController.abort();
  activeSearchController = new AbortController();

  spinner.classList.add('active');
  searchContainer.classList.add('loading');
  infoMessage.hidden = true;
  input.value = trimmed;
  syncClearBtn();

  fetchSearch(trimmed, activeSearchController.signal)
    .then(handleSearchResponse)
    .catch(err => {
      if (err && err.name === 'AbortError') return;
      console.error('Search error:', err);
      spinner.classList.remove('active');
      searchContainer.classList.remove('loading');
      infoMessage.hidden = false;
      infoMessage.textContent = 'Something went wrong fetching results. Please try again.';
    });
}

/* URL params & browser history */
function getUrlParams() {
  const p = new URLSearchParams(window.location.search);
  return {
    q: p.get('q') || '',
    view: p.get('view') || '',
    tab: p.get('tab') || '',
    vid: p.get('vid') || '',
  };
}

function setUrlParams({ q = '', view = '', tab = '', vid = '' }, { replace = false } = {}) {
  const url = new URL(window.location);
  url.searchParams.delete('q');
  url.searchParams.delete('view');
  url.searchParams.delete('tab');
  url.searchParams.delete('vid');
  if (q) url.searchParams.set('q', q);
  else if (view) {
    url.searchParams.set('view', view);
    if (tab && tab !== 'eras') url.searchParams.set('tab', tab);
    if (vid) url.searchParams.set('vid', vid);
  }
  if (url.href === window.location.href) return;
  if (replace) {
    window.history.replaceState({ q, view, tab, vid }, '', url);
  } else {
    window.history.pushState({ q, view, tab, vid }, '', url);
  }
}

window.addEventListener('popstate', () => {
  const { q, view, tab, vid } = getUrlParams();
  if (!playerDock.hidden) closePlayer();
  if (view === 'analytics') {
    doOpenAnalytics(vid, false, tab);
  } else if (view === 'all') {
    doBrowseAll(false);
  } else if (q) {
    doSearch(q, false);
  } else {
    doBrowseAll(false);
  }
});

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

allVodsBtn.addEventListener('click', () => doBrowseAll(true));
analyticsBtn.addEventListener('click', () => doOpenAnalytics('', true));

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
zoomInBtn.addEventListener('click', () => {
  if (!chart) return;
  chart.zoom(1.35, 'none');
  rangeBtns.forEach(b => b.classList.remove('active'));
  onChartRangeChanged();
});
zoomOutBtn.addEventListener('click', () => {
  if (!chart) return;
  chart.zoom(0.74, 'none');
  rangeBtns.forEach(b => b.classList.remove('active'));
  onChartRangeChanged();
});
rangeBtns.forEach(btn => btn.addEventListener('click', () => setChartRange(btn.dataset.range)));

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
  const { q, view, tab, vid } = getUrlParams();
  if (view === 'analytics') {
    setUrlParams({ view: 'analytics', tab: tab || (vid ? 'spotlight' : 'eras'), vid }, { replace: true });
    doOpenAnalytics(vid, false, tab);
  } else if (view === 'all') {
    setUrlParams({ view: 'all' }, { replace: true });
    doBrowseAll(false);
  } else if (!q || q === 'random') {
    const initial = randomPool[Math.floor(Math.random() * randomPool.length)];
    setUrlParams({ q: initial }, { replace: true });
    doSearch(initial, false);
  } else {
    setUrlParams({ q }, { replace: true });
    doSearch(q, false);
  }
}

// Preload analytics.json quietly so standout word pills appear in expanded rows & player
loadAnalyticsData().catch(() => {});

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
  if (window.SqueexAnalytics && typeof window.SqueexAnalytics.onThemeChange === 'function') {
    window.SqueexAnalytics.onThemeChange();
  }
}

window.SqueexApp = {
  HOST,
  doSearch,
  doOpenAnalytics,
  openPlayer,
  fetchSearch,
  fetchAllVideos,
  loadAnalyticsData,
  setUrlParams,
  formatDate,
  formatDuration,
  formatTimestamp,
  formatWpm,
  getChartColors,
};

themeBtns.forEach(btn => btn.addEventListener('click', () => applyTheme(btn.dataset.theme)));
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (localStorage.getItem('theme') === 'system') applyTheme('system');
});
applyTheme(localStorage.getItem('theme') || 'system');
syncSortHeaderUI();
