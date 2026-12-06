(() => {
  const qs = (q, r = document) => r.querySelector(q);
  const qsa = (q, r = document) => r.querySelectorAll(q);

  const SERIES_COLORS = [
    { line: '#6366f1', fill: 'rgba(99, 102, 241, 0.14)' },
    { line: '#f59e0b', fill: 'rgba(245, 158, 11, 0.14)' },
    { line: '#10b981', fill: 'rgba(16, 185, 129, 0.14)' },
    { line: '#ec4899', fill: 'rgba(236, 72, 153, 0.14)' },
  ];

  const COMPARE_PRESETS = [
    { label: 'bazinga · minecraft · fortnite', terms: ['bazinga', 'minecraft', 'fortnite'] },
    { label: 'ludwig · bobby · mayor', terms: ['ludwig', 'bobby', 'mayor'] },
    { label: 'chungus · chud · woke', terms: ['chungus', 'chud', 'woke'] },
    { label: 'bald · balding · hairline', terms: ['bald', 'balding', 'hairline'] },
  ];

  /* DOM refs */
  const kpiStrip = qs('#an-kpi-strip');
  const subtabsEl = qs('#an-subtabs');
  const panels = qsa('[data-an-panel]');
  const compareModeEl = qs('#an-compare-mode');
  const compareChipsEl = qs('#an-compare-chips');
  const compareForm = qs('#an-compare-form');
  const compareInput = qs('#an-compare-input');
  const comparePresetsEl = qs('#an-compare-presets');
  const compareCanvas = qs('#an-compare-chart');

  const vodSearchInput = qs('#an-vod-search');
  const vodRandomBtn = qs('#an-vod-random-btn');
  const vodDropdown = qs('#an-vod-dropdown');
  const spotlightMetaEl = qs('#an-spotlight-meta');
  const spotlightStandoutsEl = qs('#an-spotlight-standouts');
  const spotlightCalloutsEl = qs('#an-spotlight-callouts');
  const spotlightMetricEl = qs('#an-spotlight-metric');
  const pacingHintEl = qs('#an-pacing-hint');
  const pacingCanvas = qs('#an-pacing-chart');

  const risingPillsEl = qs('#an-rising-pills');
  const erasModeEl = qs('#an-eras-mode');
  const erasSubEl = qs('#an-eras-sub');
  const erasRibbonEl = qs('#an-eras-ribbon');
  const erasGridEl = qs('#an-eras-grid');
  const cadenceCanvas = qs('#an-cadence-chart');
  const cadenceOverlayEl = qs('#an-cadence-overlay');
  const cadenceSubEl = qs('#an-cadence-sub');
  const cadenceHighlightsEl = qs('#an-cadence-highlights');
  const durDistCanvas = qs('#an-durdist-chart');
  const dowCanvas = qs('#an-dow-chart');
  const lbTabsEl = qs('#an-lb-tabs');
  const lbListEl = qs('#an-lb-list');

  /* State */
  const VALID_TABS = new Set(['eras', 'compare', 'spotlight', 'leaderboards', 'cadence']);
  let analyticsData = null;
  let allVodsList = []; // [{ vid, title, date, ts, duration, wpm }]
  let initialized = false;
  let activeTab = 'eras';
  let compareDirty = true;
  let cadenceDirty = true;
  let erasMode = 'detected'; // 'detected' | 'yearly'
  let spotlightMetric = 'wpm'; // 'wpm' | 'vocab'

  let compareTerms = ['bazinga', 'minecraft', 'fortnite'];
  let compareMode = 'rate'; // 'rate' | 'raw'
  const compareCache = new Map(); // term -> { monthCounts: Map<YYYY-MM, number>, totalMentions, totalVids }
  let compareChart = null;

  let activeSpotlightVid = '';
  let activeSpotlightData = null;
  const pacingCache = new Map(); // vid -> api response
  let pacingChart = null;

  let cadenceChart = null;
  let durDistChart = null;
  let dowChart = null;
  let cadenceOverlay = 'wpm'; // 'wpm' | 'vocab' | 'duration'
  let activeLb = 'peakYap';
  let activeLbDir = 'desc'; // 'desc' | 'asc'

  function app() {
    return window.SqueexApp;
  }

  function formatCompactNumber(n) {
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
    return String(n);
  }

  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function formatMonthLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${MONTH_NAMES[(m - 1) % 12]} '${String(y).slice(-2)}`;
  }

  function formatMonthFull(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${MONTH_NAMES[(m - 1) % 12]} ${y}`;
  }

  function getThemePalette() {
    const dark = document.body.classList.contains('dark');
    return {
      dark,
      text: dark ? '#8b949e' : '#6b7280',
      textStrong: dark ? '#e6edf3' : '#111827',
      grid: dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(17, 24, 39, 0.06)',
      bar: dark ? 'rgba(129, 140, 248, 0.52)' : 'rgba(79, 70, 229, 0.55)',
      barHover: dark ? '#a5b4fc' : '#4338ca',
      peakBar: dark ? '#f59e0b' : '#d97706',
      avgLine: dark ? 'rgba(230, 237, 243, 0.45)' : 'rgba(17, 24, 39, 0.4)',
      cadenceBar: dark ? 'rgba(129, 140, 248, 0.34)' : 'rgba(79, 70, 229, 0.28)',
      cadenceLine: dark ? '#fbbf24' : '#d97706',
      tooltipBg: dark ? '#161b22' : '#111827',
      tooltipBorder: dark ? '#30363d' : '#111827',
    };
  }

  /* 1. KPI Strip */
  function renderKpis(corpus) {
    kpiStrip.replaceChildren();
    const items = [
      { label: 'Indexed VODs', value: corpus.totalVods.toLocaleString(), sub: `${corpus.firstDate.slice(0, 4)}\u2013${corpus.lastDate.slice(0, 4)}` },
      { label: 'Hours Streamed', value: Math.round(corpus.totalHours).toLocaleString(), sub: `${Math.round(corpus.totalHours / 24)} full days` },
      { label: 'Words Spoken', value: formatCompactNumber(corpus.totalWords), sub: `${corpus.avgWpm} avg wpm` },
      { label: 'Median Pace', value: `${corpus.medianWpm} wpm`, sub: 'words per minute' },
      { label: 'Avg VOD Length', value: app().formatDuration(corpus.avgDurationSec), sub: 'per stream' },
    ];
    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'an-kpi';
      const lbl = document.createElement('div');
      lbl.className = 'an-kpi-label';
      lbl.textContent = item.label;
      const val = document.createElement('div');
      val.className = 'an-kpi-value';
      val.textContent = item.value;
      const sub = document.createElement('div');
      sub.className = 'an-kpi-sub';
      sub.textContent = item.sub;
      card.append(lbl, val, sub);
      kpiStrip.append(card);
    }
  }

  /* 2. Word Compare */
  async function loadCompareSeries(term) {
    const key = term.trim().toLowerCase();
    if (!key) return null;
    if (compareCache.has(key)) return compareCache.get(key);

    const data = await app().fetchSearch(key);
    const monthCounts = new Map();
    let totalMentions = 0;
    const segments = (data && data.segments) || {};
    const meta = (data && data.meta) || {};
    const vids = Object.keys(segments);

    for (const vid of vids) {
      const cnt = segments[vid].length;
      totalMentions += cnt;
      const m = meta[vid];
      if (!m || !m.upload_date) continue;
      const d = new Date(m.upload_date);
      if (Number.isNaN(d.getTime())) continue;
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      monthCounts.set(ym, (monthCounts.get(ym) || 0) + cnt);
    }

    const res = { term: key, monthCounts, totalMentions, totalVids: vids.length };
    compareCache.set(key, res);
    return res;
  }

  function renderComparePresets() {
    comparePresetsEl.replaceChildren();
    const lbl = document.createElement('span');
    lbl.className = 'an-preset-label';
    lbl.textContent = 'Presets:';
    comparePresetsEl.append(lbl);
    for (const p of COMPARE_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'an-preset-btn';
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        compareTerms = [...p.terms];
        refreshCompareChart();
      });
      comparePresetsEl.append(btn);
    }
  }

  function renderCompareChips(seriesList) {
    compareChipsEl.replaceChildren();
    compareTerms.forEach((term, idx) => {
      const color = SERIES_COLORS[idx % SERIES_COLORS.length].line;
      const info = seriesList[idx];
      const chip = document.createElement('div');
      chip.className = 'an-chip';
      chip.style.setProperty('--chip-color', color);

      const dot = document.createElement('span');
      dot.className = 'an-chip-dot';

      const textBtn = document.createElement('button');
      textBtn.type = 'button';
      textBtn.className = 'an-chip-text';
      textBtn.title = `Search "${term}"`;
      textBtn.textContent = term;
      if (info) {
        const meta = document.createElement('span');
        meta.className = 'an-chip-count';
        meta.textContent = info.totalMentions.toLocaleString();
        textBtn.append(meta);
      }
      textBtn.addEventListener('click', () => app().doSearch(term));

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'an-chip-rm';
      rmBtn.setAttribute('aria-label', `Remove ${term}`);
      rmBtn.textContent = '\u00D7';
      rmBtn.addEventListener('click', () => {
        compareTerms = compareTerms.filter(t => t !== term);
        refreshCompareChart();
      });

      chip.append(dot, textBtn, rmBtn);
      compareChipsEl.append(chip);
    });
  }

  async function refreshCompareChart() {
    if (!analyticsData) return;
    renderCompareChips([]);

    const months = analyticsData.monthly.map(m => m.month);
    const hoursByMonth = new Map(analyticsData.monthly.map(m => [m.month, m.hours]));

    const seriesList = await Promise.all(
      compareTerms.map(t => loadCompareSeries(t).catch(() => ({ term: t, monthCounts: new Map(), totalMentions: 0, totalVids: 0 })))
    );
    renderCompareChips(seriesList);

    const pal = getThemePalette();
    const datasets = seriesList.map((s, idx) => {
      const c = SERIES_COLORS[idx % SERIES_COLORS.length];
      const values = months.map(ym => {
        const raw = s.monthCounts.get(ym) || 0;
        if (compareMode === 'rate') {
          const hrs = hoursByMonth.get(ym) || 0;
          return hrs > 0 ? Number((raw / hrs).toFixed(2)) : 0;
        }
        return raw;
      });
      return {
        label: s.term,
        data: values,
        borderColor: c.line,
        backgroundColor: c.fill,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: 0.25,
        fill: compareTerms.length === 1,
      };
    });

    if (compareChart) compareChart.destroy();
    compareChart = new Chart(compareCanvas, {
      type: 'line',
      data: {
        labels: months.map(formatMonthLabel),
        datasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: pal.tooltipBg,
            borderColor: pal.tooltipBorder,
            borderWidth: 1,
            padding: 10,
            callbacks: {
              label: ctx => {
                const v = ctx.parsed.y;
                return compareMode === 'rate'
                  ? ` ${ctx.dataset.label}: ${v.toFixed(2)} / hr`
                  : ` ${ctx.dataset.label}: ${v.toLocaleString()} mentions`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: pal.text,
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 10,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { color: pal.grid },
          },
          y: {
            beginAtZero: true,
            grid: { color: pal.grid },
            ticks: {
              color: pal.text,
              maxTicksLimit: 5,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { display: false },
            title: {
              display: true,
              text: compareMode === 'rate' ? 'mentions / streamed hr' : 'mentions / month',
              color: pal.text,
              font: { size: 11 },
            },
          },
        },
      },
    });
  }

  /* 3. VOD Spotlight */
  async function loadVodSpotlight(vid, { scroll = false, updateUrl = false } = {}) {
    if (!vid) return;
    activeSpotlightVid = vid;
    if (updateUrl) {
      app().setUrlParams({ view: 'analytics', tab: 'spotlight', vid });
    }

    spotlightMetaEl.textContent = 'Loading VOD pacing...';
    spotlightStandoutsEl.replaceChildren();
    spotlightCalloutsEl.replaceChildren();

    try {
      let data = pacingCache.get(vid);
      if (!data) {
        const res = await fetch(`${app().HOST}/api/video/${encodeURIComponent(vid)}/analytics?v=2`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
        pacingCache.set(vid, data);
      }
      activeSpotlightData = data;
      renderVodSpotlight(data);
      if (scroll) {
        qs('#an-spotlight-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      console.error('VOD spotlight error:', err);
      spotlightMetaEl.textContent = 'Could not load pacing analytics for this VOD.';
    }
  }

  function renderVodSpotlight(data) {
    const {
      vid, title, upload_date, duration, wpm, channelAvgWpm,
      vocabScore, uniqueWords, bucketSec,
      peakBucket, quietBucket, peakVocabBucket, lowVocabBucket,
    } = data;
    const metaOverride = { title, upload_date, duration, wpm };

    spotlightMetaEl.replaceChildren();
    const titleWrap = document.createElement('div');
    titleWrap.className = 'an-spot-title-row';

    const titleEl = document.createElement('div');
    titleEl.className = 'an-spot-title';
    titleEl.textContent = title;

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'an-spot-play-btn';
    playBtn.textContent = '\u25B6 Play VOD';
    playBtn.addEventListener('click', () => app().openPlayer(vid, 0, '', { exactStart: true, metaOverride }));

    titleWrap.append(titleEl, playBtn);

    const subEl = document.createElement('div');
    subEl.className = 'an-spot-sub';
    const delta = wpm && channelAvgWpm ? wpm - channelAvgWpm : 0;
    const deltaStr = delta !== 0 ? ` (${delta > 0 ? '+' : ''}${delta} vs avg)` : '';
    const parts = [
      app().formatDate(upload_date),
      app().formatDuration(duration),
      `${app().formatWpm(wpm)}${deltaStr}`,
    ];
    if (vocabScore) {
      const avgVocab = analyticsData && analyticsData.corpus && analyticsData.corpus.avgVocab;
      const vDelta = avgVocab ? Math.round((vocabScore - avgVocab) * 10) / 10 : 0;
      const vDeltaStr = avgVocab && vDelta !== 0 ? ` (${vDelta > 0 ? '+' : ''}${vDelta} vs avg)` : '';
      parts.push(`Vocab ${vocabScore} uniq/500w${vDeltaStr}`);
    } else if (uniqueWords) {
      parts.push(`${uniqueWords.toLocaleString()} unique words`);
    }
    subEl.textContent = parts.join(' \u00B7 ');
    spotlightMetaEl.append(titleWrap, subEl);

    // Standout words vs +-15 surrounding VODs
    const standouts = analyticsData && analyticsData.vodStandouts && analyticsData.vodStandouts[vid];
    spotlightStandoutsEl.replaceChildren();
    if (standouts && standouts.length > 0) {
      const lbl = document.createElement('span');
      lbl.className = 'standout-label';
      lbl.textContent = 'Standout words (\u00B115 VODs):';
      spotlightStandoutsEl.append(lbl);
      for (const [word, count] of standouts) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'standout-pill';
        pill.textContent = word;
        const cnt = document.createElement('span');
        cnt.className = 'standout-cnt';
        cnt.textContent = String(count);
        pill.append(cnt);
        pill.title = `Search "${word}" across all VODs`;
        pill.addEventListener('click', () => app().doSearch(word));
        spotlightStandoutsEl.append(pill);
      }
      spotlightStandoutsEl.hidden = false;
    } else {
      spotlightStandoutsEl.hidden = true;
    }

    renderSpotlightMetricUI(data);
  }

  function renderSpotlightMetricUI(data) {
    const {
      vid, title, upload_date, duration, wpm, bucketSec,
      peakBucket, quietBucket, peakVocabBucket, lowVocabBucket,
    } = data;
    const metaOverride = { title, upload_date, duration, wpm };
    const bucketMin = Math.round(bucketSec / 60);

    qsa('button', spotlightMetricEl).forEach(b => b.classList.toggle('active', b.dataset.metric === spotlightMetric));

    spotlightCalloutsEl.replaceChildren();
    if (spotlightMetric === 'vocab') {
      if (peakVocabBucket) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-callout-btn peak';
        const tag = document.createElement('span');
        tag.className = 'an-callout-tag';
        tag.textContent = `Richest ${bucketMin}m`;
        const val = document.createElement('span');
        val.className = 'an-callout-val';
        val.textContent = `${peakVocabBucket.vocab}/100w @ ${app().formatTimestamp(peakVocabBucket.start)} \u25B6`;
        btn.append(tag, val);
        btn.title = peakVocabBucket.sample || 'Jump to richest vocabulary window';
        btn.addEventListener('click', () => {
          app().openPlayer(vid, peakVocabBucket.start, peakVocabBucket.sample || '', { exactStart: true, metaOverride });
        });
        spotlightCalloutsEl.append(btn);
      }
      if (lowVocabBucket && lowVocabBucket !== peakVocabBucket) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-callout-btn quiet';
        const tag = document.createElement('span');
        tag.className = 'an-callout-tag';
        tag.textContent = `Most repetitive ${bucketMin}m`;
        const val = document.createElement('span');
        val.className = 'an-callout-val';
        val.textContent = `${lowVocabBucket.vocab}/100w @ ${app().formatTimestamp(lowVocabBucket.start)} \u25B6`;
        btn.append(tag, val);
        btn.title = lowVocabBucket.sample || 'Jump to most repetitive vocabulary window';
        btn.addEventListener('click', () => {
          app().openPlayer(vid, lowVocabBucket.start, lowVocabBucket.sample || '', { exactStart: true, metaOverride });
        });
        spotlightCalloutsEl.append(btn);
      }
      if (pacingHintEl) {
        pacingHintEl.textContent = 'Click any bar to jump \u00B7 unique words per 100 spoken words (MATTR-100, buckets with \u2265100 words) \u00B7 dashed line = VOD average';
      }
    } else {
      if (peakBucket) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-callout-btn peak';
        const tag = document.createElement('span');
        tag.className = 'an-callout-tag';
        tag.textContent = `Peak ${bucketMin}m pace`;
        const val = document.createElement('span');
        val.className = 'an-callout-val';
        val.textContent = `${peakBucket.wpm} wpm @ ${app().formatTimestamp(peakBucket.start)} \u25B6`;
        btn.append(tag, val);
        btn.title = peakBucket.sample || 'Jump to peak WPM window';
        btn.addEventListener('click', () => {
          app().openPlayer(vid, peakBucket.start, peakBucket.sample || '', { exactStart: true, metaOverride });
        });
        spotlightCalloutsEl.append(btn);
      }
      if (quietBucket && quietBucket !== peakBucket) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-callout-btn quiet';
        const tag = document.createElement('span');
        tag.className = 'an-callout-tag';
        tag.textContent = `Quietest ${bucketMin}m`;
        const val = document.createElement('span');
        val.className = 'an-callout-val';
        val.textContent = `${quietBucket.wpm} wpm @ ${app().formatTimestamp(quietBucket.start)} \u25B6`;
        btn.append(tag, val);
        btn.title = quietBucket.sample || 'Jump to quietest window';
        btn.addEventListener('click', () => {
          app().openPlayer(vid, quietBucket.start, quietBucket.sample || '', { exactStart: true, metaOverride });
        });
        spotlightCalloutsEl.append(btn);
      }
      if (pacingHintEl) {
        pacingHintEl.textContent = 'Click any bar to jump the player to that moment \u00B7 dashed line = channel average WPM';
      }
    }

    renderPacingChart(data);
  }

  function renderPacingChart(data) {
    const pal = getThemePalette();
    const {
      vid, title, upload_date, duration, wpm, channelAvgWpm,
      avgBucketVocab, pacing, peakBucket, peakVocabBucket,
    } = data;
    const metaOverride = { title, upload_date, duration, wpm };
    const isVocab = spotlightMetric === 'vocab';

    const labels = pacing.map(b => app().formatTimestamp(b.start));
    const values = pacing.map(b => (isVocab ? b.vocab : b.wpm));
    const normalBarColor = isVocab
      ? (pal.dark ? 'rgba(16, 185, 129, 0.55)' : 'rgba(5, 150, 105, 0.55)')
      : pal.bar;
    const hoverBarColor = isVocab
      ? (pal.dark ? '#34d399' : '#047857')
      : pal.barHover;
    const peakRef = isVocab ? peakVocabBucket : peakBucket;
    const bgColors = pacing.map(b => (peakRef && b.start === peakRef.start ? pal.peakBar : normalBarColor));
    const avgRefVal = isVocab ? avgBucketVocab : channelAvgWpm;

    const datasets = [
      {
        type: 'bar',
        label: isVocab ? 'Vocab richness (uniq/100w)' : 'WPM',
        data: values,
        backgroundColor: bgColors,
        hoverBackgroundColor: hoverBarColor,
        borderRadius: 2,
        borderSkipped: false,
        order: 2,
      },
    ];

    if (avgRefVal !== null && avgRefVal !== undefined && avgRefVal > 0) {
      datasets.push({
        type: 'line',
        label: isVocab ? `VOD avg (${avgRefVal}/100w)` : `Channel avg (${avgRefVal} wpm)`,
        data: pacing.map(() => avgRefVal),
        borderColor: pal.avgLine,
        borderWidth: 1.5,
        borderDash: [5, 4],
        pointRadius: 0,
        pointHoverRadius: 0,
        order: 1,
      });
    }

    if (pacingChart) pacingChart.destroy();
    pacingChart = new Chart(pacingCanvas, {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        onClick: (event, elements) => {
          if (!elements || elements.length === 0) return;
          const idx = elements[0].index;
          const b = pacing[idx];
          if (b) {
            app().openPlayer(vid, b.start, b.sample || '', { exactStart: true, metaOverride });
          }
        },
        onHover: (event, elements) => {
          if (event.native && event.native.target) {
            event.native.target.style.cursor = elements.length > 0 ? 'pointer' : 'default';
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: pal.tooltipBg,
            borderColor: pal.tooltipBorder,
            borderWidth: 1,
            padding: 10,
            callbacks: {
              title: items => {
                const idx = items[0].dataIndex;
                const b = pacing[idx];
                return `${app().formatTimestamp(b.start)} \u2013 ${app().formatTimestamp(b.end)}`;
              },
              label: ctx => {
                if (ctx.datasetIndex === 1) {
                  return isVocab ? ` VOD avg: ${avgRefVal} uniq / 100w` : ` Channel avg: ${channelAvgWpm} wpm`;
                }
                const b = pacing[ctx.dataIndex];
                if (isVocab) {
                  return b.vocab !== null
                    ? ` ${b.vocab} unique / 100 words (${b.words} words spoken)`
                    : ` < 100 words spoken (${b.words}w)`;
                }
                return ` ${b.wpm} wpm (${b.words} words)`;
              },
              afterBody: items => {
                const b = pacing[items[0].dataIndex];
                return b && b.sample ? [`"${b.sample}"`, 'Click bar to jump here'] : ['Click bar to jump here'];
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: pal.text,
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 10,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { color: pal.grid },
          },
          y: {
            beginAtZero: !isVocab,
            suggestedMin: isVocab ? 35 : 0,
            suggestedMax: isVocab ? 85 : undefined,
            grid: { color: pal.grid },
            ticks: {
              color: pal.text,
              maxTicksLimit: 4,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { display: false },
          },
        },
      },
    });
  }

  function renderVodDropdown(query) {
    const q = query.trim().toLowerCase();
    const matches = q
      ? allVodsList.filter(v => v.title.toLowerCase().includes(q) || v.dateStr.toLowerCase().includes(q)).slice(0, 12)
      : allVodsList.slice(0, 12);

    vodDropdown.replaceChildren();
    if (matches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'an-vod-opt-empty';
      empty.textContent = 'No matching VODs';
      vodDropdown.append(empty);
      vodDropdown.hidden = false;
      return;
    }

    for (const v of matches) {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'an-vod-opt';
      const t = document.createElement('span');
      t.className = 'an-vod-opt-title';
      t.textContent = v.title;
      const m = document.createElement('span');
      m.className = 'an-vod-opt-meta';
      m.textContent = `${v.dateStr} \u00B7 ${app().formatDuration(v.duration)} \u00B7 ${app().formatWpm(v.wpm)}`;
      opt.append(t, m);
      opt.addEventListener('mousedown', e => {
        e.preventDefault();
        vodSearchInput.value = '';
        vodDropdown.hidden = true;
        loadVodSpotlight(v.vid, { updateUrl: true });
      });
      vodDropdown.append(opt);
    }
    vodDropdown.hidden = false;
  }

  function formatLift(lift) {
    const n = Number(lift) || 0;
    if (n >= 100) return `${Math.round(n)}\u00D7`;
    if (n >= 10) return `${n.toFixed(1).replace(/\.0$/, '')}\u00D7`;
    return `${n.toFixed(1)}\u00D7`;
  }

  function formatEraRange(startYm, endYm) {
    if (startYm === endYm) return formatMonthFull(startYm);
    const [sy, sm] = startYm.split('-').map(Number);
    const [ey, em] = endYm.split('-').map(Number);
    if (sy === ey) {
      return `${MONTH_NAMES[(sm - 1) % 12]} \u2013 ${MONTH_NAMES[(em - 1) % 12]} ${ey}`;
    }
    return `${MONTH_NAMES[(sm - 1) % 12]} ${sy} \u2013 ${MONTH_NAMES[(em - 1) % 12]} ${ey}`;
  }

  /* 4. Eras & Rising */
  function renderRising(rising) {
    risingPillsEl.replaceChildren();
    for (const r of rising || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'an-rising-pill';
      btn.title = `${r.count} mentions across ${r.vids} recent VODs (${formatLift(r.lift)} vs prior archive)`;
      btn.textContent = r.word;
      const lift = document.createElement('span');
      lift.className = 'an-rising-lift';
      lift.textContent = formatLift(r.lift);
      btn.append(lift);
      btn.addEventListener('click', () => app().doSearch(r.word));
      risingPillsEl.append(btn);
    }
  }

  function renderErasGrid() {
    if (!analyticsData) return;
    const isDetected = erasMode === 'detected' && Array.isArray(analyticsData.detectedEras) && analyticsData.detectedEras.length > 0;
    qsa('button', erasModeEl).forEach(b => b.classList.toggle('active', b.dataset.mode === (isDetected ? 'detected' : 'yearly')));

    if (erasSubEl) {
      erasSubEl.textContent = isDetected
        ? 'Analytically derived vocabulary eras (TF-IDF temporal segmentation) \u00B7 multiplier = frequency vs rest of archive \u00B7 click any word to search'
        : 'Calendar-year vocabulary breakouts \u00B7 multiplier = frequency vs other years \u00B7 click any word to search';
    }

    erasRibbonEl.replaceChildren();
    erasGridEl.replaceChildren();
    erasGridEl.classList.toggle('mode-detected', isDetected);

    const ERA_TINTS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316', '#3b82f6', '#eab308'];

    if (isDetected) {
      const chrono = analyticsData.detectedEras; // oldest -> newest
      const totalMonths = chrono.reduce((sum, e) => sum + (e.months || 1), 0) || 1;
      erasRibbonEl.hidden = false;

      chrono.forEach((era, idx) => {
        const seg = document.createElement('button');
        seg.type = 'button';
        seg.className = 'an-ribbon-seg';
        seg.style.flexGrow = String(era.months || 1);
        seg.style.setProperty('--era-tint', ERA_TINTS[idx % ERA_TINTS.length]);
        const rangeLabel = formatEraRange(era.startMonth, era.endMonth);
        seg.title = `${rangeLabel} (${era.months} mo, ${era.vods} VODs) — ${era.theme}`;

        const lbl = document.createElement('span');
        lbl.className = 'an-ribbon-lbl';
        lbl.textContent = era.title || (era.words[0] ? era.words[0].word : rangeLabel);

        const dt = document.createElement('span');
        dt.className = 'an-ribbon-dt';
        dt.textContent = formatMonthLabel(era.startMonth);

        seg.append(lbl, dt);
        seg.addEventListener('click', () => {
          const card = qs(`.an-era-col[data-era-idx="${idx}"]`, erasGridEl);
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            card.classList.remove('flash');
            void card.offsetWidth;
            card.classList.add('flash');
          }
        });
        erasRibbonEl.append(seg);
      });

      // Render cards newest -> oldest
      const indexed = chrono.map((era, idx) => ({ era, idx })).reverse();
      for (const { era, idx } of indexed) {
        const col = document.createElement('div');
        col.className = 'an-era-col';
        col.dataset.eraIdx = String(idx);
        col.style.setProperty('--era-tint', ERA_TINTS[idx % ERA_TINTS.length]);

        const head = document.createElement('div');
        head.className = 'an-era-head';

        const topRow = document.createElement('div');
        topRow.className = 'an-era-top';
        const titleEl = document.createElement('span');
        titleEl.className = 'an-era-title';
        titleEl.textContent = era.title || formatEraRange(era.startMonth, era.endMonth);
        titleEl.title = era.theme || titleEl.textContent;
        const durBadge = document.createElement('span');
        durBadge.className = 'an-era-months';
        durBadge.textContent = `${era.months}m`;
        topRow.append(titleEl, durBadge);

        const rangeEl = document.createElement('div');
        rangeEl.className = 'an-era-range';
        rangeEl.textContent = formatEraRange(era.startMonth, era.endMonth);

        const stats = document.createElement('span');
        stats.className = 'an-era-stats';
        stats.textContent = `${era.vods} VODs \u00B7 ${Math.round(era.hours)}h \u00B7 ${era.avgWpm} wpm`;
        head.append(topRow, rangeEl, stats);

        const list = document.createElement('div');
        list.className = 'an-era-words';
        const maxLogLift = era.words.reduce((m, w) => Math.max(m, Math.log2(Math.max(w.lift || 1, 1.1))), 1);
        for (const w of era.words.slice(0, 10)) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'an-era-word';
          row.title = `${formatLift(w.lift)} more frequent than rest of archive (${w.count.toLocaleString()} mentions across ${w.vids} VODs)`;

          const bg = document.createElement('span');
          bg.className = 'an-era-bar';
          const pct = Math.max(10, Math.round((Math.log2(Math.max(w.lift || 1, 1.1)) / maxLogLift) * 100));
          bg.style.width = `${pct}%`;

          const name = document.createElement('span');
          name.className = 'an-era-name';
          name.textContent = w.word;

          const mult = document.createElement('span');
          mult.className = 'an-era-mult';
          mult.textContent = formatLift(w.lift);

          row.append(bg, name, mult);
          row.addEventListener('click', () => app().doSearch(w.word));
          list.append(row);
        }

        col.append(head, list);
        erasGridEl.append(col);
      }
      return;
    }

    // Calendar-year mode
    erasRibbonEl.hidden = true;
    const sortedEras = [...(analyticsData.eras || [])].sort((a, b) => b.year - a.year);
    for (const era of sortedEras) {
      const col = document.createElement('div');
      col.className = 'an-era-col';

      const head = document.createElement('div');
      head.className = 'an-era-head';
      const yr = document.createElement('span');
      yr.className = 'an-era-year';
      yr.textContent = String(era.year);
      const stats = document.createElement('span');
      stats.className = 'an-era-stats';
      stats.textContent = `${era.vods} VODs \u00B7 ${era.avgWpm} wpm`;
      head.append(yr, stats);

      const list = document.createElement('div');
      list.className = 'an-era-words';
      const maxLogLift = era.words.reduce((m, w) => Math.max(m, Math.log2(Math.max(w.lift || 1, 1.1))), 1);
      for (const w of era.words.slice(0, 10)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'an-era-word';
        row.title = `${formatLift(w.lift)} more frequent than other years (${w.count.toLocaleString()} mentions across ${w.vids} VODs)`;

        const bg = document.createElement('span');
        bg.className = 'an-era-bar';
        const pct = Math.max(10, Math.round((Math.log2(Math.max(w.lift || 1, 1.1)) / maxLogLift) * 100));
        bg.style.width = `${pct}%`;

        const name = document.createElement('span');
        name.className = 'an-era-name';
        name.textContent = w.word;

        const mult = document.createElement('span');
        mult.className = 'an-era-mult';
        mult.textContent = formatLift(w.lift);

        row.append(bg, name, mult);
        row.addEventListener('click', () => app().doSearch(w.word));
        list.append(row);
      }

      col.append(head, list);
      erasGridEl.append(col);
    }
  }

  /* 5. Stream Cadence & Longitudinal Trends */
  function renderCadenceChart(monthly) {
    const pal = getThemePalette();
    qsa('button[data-overlay]', cadenceOverlayEl).forEach(b => b.classList.toggle('active', b.dataset.overlay === cadenceOverlay));

    const overlayMeta = {
      wpm: {
        label: 'Avg WPM',
        axis: 'avg wpm',
        color: pal.cadenceLine,
        sub: 'Monthly streamed hours (bars) vs average speaking rate (line)',
        values: monthly.map(m => m.avgWpm),
        fmt: v => `${v} wpm`,
        beginAtZero: false,
      },
      vocab: {
        label: 'Vocab Richness',
        axis: 'uniq / 500w',
        color: pal.dark ? '#34d399' : '#059669',
        sub: 'Monthly streamed hours (bars) vs average VOD vocab richness (MATTR-500, \u22651h VODs)',
        values: monthly.map(m => (m.avgVocab !== undefined ? m.avgVocab : null)),
        fmt: v => `${v} uniq / 500w`,
        beginAtZero: false,
      },
      duration: {
        label: 'Avg VOD Length',
        axis: 'avg hours / VOD',
        color: pal.dark ? '#f472b6' : '#db2777',
        sub: 'Monthly streamed hours (bars) vs average VOD duration (line)',
        values: monthly.map(m => Number(((m.avgDurationMin || 0) / 60).toFixed(2))),
        fmt: v => app().formatDuration(Math.round(v * 3600)),
        beginAtZero: true,
      },
    }[cadenceOverlay];

    if (cadenceSubEl) cadenceSubEl.textContent = overlayMeta.sub;

    if (cadenceChart) cadenceChart.destroy();
    cadenceChart = new Chart(cadenceCanvas, {
      type: 'bar',
      data: {
        labels: monthly.map(m => formatMonthLabel(m.month)),
        datasets: [
          {
            type: 'bar',
            label: 'Hours streamed',
            data: monthly.map(m => m.hours),
            backgroundColor: pal.cadenceBar,
            borderRadius: 2,
            yAxisID: 'yHours',
            order: 2,
          },
          {
            type: 'line',
            label: overlayMeta.label,
            data: overlayMeta.values,
            borderColor: overlayMeta.color,
            backgroundColor: overlayMeta.color,
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            spanGaps: true,
            tension: 0.3,
            yAxisID: 'yRight',
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            align: 'end',
            labels: {
              color: pal.text,
              boxWidth: 10,
              boxHeight: 10,
              font: { size: 11 },
            },
          },
          tooltip: {
            backgroundColor: pal.tooltipBg,
            borderColor: pal.tooltipBorder,
            borderWidth: 1,
            padding: 10,
            callbacks: {
              label: ctx => {
                if (ctx.datasetIndex === 0) return ` Hours streamed: ${ctx.parsed.y}h`;
                return ` ${overlayMeta.label}: ${overlayMeta.fmt(ctx.parsed.y)}`;
              },
              afterBody: items => {
                const m = monthly[items[0].dataIndex];
                if (!m) return [];
                const extra = [`${m.vods} VODs \u00B7 ${formatCompactNumber(m.words)} words`];
                if (cadenceOverlay !== 'vocab' && m.avgVocab) extra.push(`Vocab: ${m.avgVocab} uniq / 500w`);
                if (cadenceOverlay !== 'wpm' && m.avgWpm) extra.push(`Pace: ${m.avgWpm} wpm`);
                return extra;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: pal.text,
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 10,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { color: pal.grid },
          },
          yHours: {
            position: 'left',
            beginAtZero: true,
            grid: { color: pal.grid },
            ticks: {
              color: pal.text,
              maxTicksLimit: 4,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { display: false },
            title: { display: true, text: 'hours / month', color: pal.text, font: { size: 11 } },
          },
          yRight: {
            position: 'right',
            beginAtZero: overlayMeta.beginAtZero,
            grid: { drawOnChartArea: false },
            ticks: {
              color: overlayMeta.color,
              maxTicksLimit: 4,
              font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
            },
            border: { display: false },
            title: { display: true, text: overlayMeta.axis, color: overlayMeta.color, font: { size: 11 } },
          },
        },
      },
    });
  }

  function renderCadenceExtras(cadence) {
    if (!cadence) return;
    const pal = getThemePalette();

    // 4-card highlights strip
    cadenceHighlightsEl.replaceChildren();
    const bm = cadence.busiestMonth;
    const st = cadence.longestStreak;
    const gp = cadence.longestGap;
    const cards = [
      {
        label: 'Busiest Month',
        value: bm ? `${Math.round(bm.hours)}h` : '\u2014',
        sub: bm ? `${formatMonthFull(bm.month)} \u00B7 ${bm.vods} VODs` : '',
      },
      {
        label: 'Longest Streak',
        value: st && st.days ? `${st.days} days` : '\u2014',
        sub: st && st.start ? `${app().formatDate(st.start)} \u2013 ${app().formatDate(st.end)}` : '',
      },
      {
        label: 'Longest Break',
        value: gp && gp.days ? `${gp.days} days` : '\u2014',
        sub: gp && gp.start ? `${app().formatDate(gp.start)} \u2013 ${app().formatDate(gp.end)}` : '',
      },
      {
        label: 'Weekly Pace',
        value: `${cadence.avgVodsPerWeek} VODs/wk`,
        sub: `${cadence.avgHoursPerWeek} hrs / week avg`,
      },
    ];
    for (const c of cards) {
      const el = document.createElement('div');
      el.className = 'an-kpi';
      const l = document.createElement('div');
      l.className = 'an-kpi-label';
      l.textContent = c.label;
      const v = document.createElement('div');
      v.className = 'an-kpi-value an-kpi-value-sm';
      v.textContent = c.value;
      const s = document.createElement('div');
      s.className = 'an-kpi-sub';
      s.textContent = c.sub;
      el.append(l, v, s);
      cadenceHighlightsEl.append(el);
    }

    // Duration distribution bar chart
    if (durDistChart) durDistChart.destroy();
    const dist = cadence.durationDist || [];
    durDistChart = new Chart(durDistCanvas, {
      type: 'bar',
      data: {
        labels: dist.map(d => d.label),
        datasets: [{
          data: dist.map(d => d.vods),
          backgroundColor: pal.bar,
          hoverBackgroundColor: pal.barHover,
          borderRadius: 3,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: pal.tooltipBg,
            borderColor: pal.tooltipBorder,
            borderWidth: 1,
            callbacks: {
              label: ctx => ` ${ctx.parsed.y} VODs`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: pal.text, font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
            border: { color: pal.grid },
          },
          y: {
            beginAtZero: true,
            grid: { color: pal.grid },
            ticks: { color: pal.text, maxTicksLimit: 4, font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
            border: { display: false },
          },
        },
      },
    });

    // Day-of-week bar chart
    if (dowChart) dowChart.destroy();
    const dow = cadence.dayOfWeek || [];
    dowChart = new Chart(dowCanvas, {
      type: 'bar',
      data: {
        labels: dow.map(d => d.day),
        datasets: [{
          data: dow.map(d => d.vods),
          backgroundColor: pal.dark ? 'rgba(16, 185, 129, 0.5)' : 'rgba(5, 150, 105, 0.5)',
          hoverBackgroundColor: pal.dark ? '#34d399' : '#047857',
          borderRadius: 3,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: pal.tooltipBg,
            borderColor: pal.tooltipBorder,
            borderWidth: 1,
            callbacks: {
              label: ctx => {
                const d = dow[ctx.dataIndex];
                return ` ${d.vods} VODs (${Math.round(d.hours)}h total)`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: pal.text, font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
            border: { color: pal.grid },
          },
          y: {
            beginAtZero: true,
            grid: { color: pal.grid },
            ticks: { color: pal.text, maxTicksLimit: 4, font: { size: 11, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
            border: { display: false },
          },
        },
      },
    });
  }

  function renderCadenceAll() {
    if (!analyticsData) return;
    renderCadenceChart(analyticsData.monthly);
    renderCadenceExtras(analyticsData.cadence);
  }

  /* 6. Leaderboards */
  function renderLeaderboard(category, dir = activeLbDir) {
    activeLb = category;
    activeLbDir = dir;

    qsa('button[data-lb]', lbTabsEl).forEach(b => {
      const isAct = b.dataset.lb === category;
      b.classList.toggle('active', isAct);
      const ind = qs('.lb-ind', b);
      if (ind) ind.textContent = isAct ? (dir === 'desc' ? '\u2193' : '\u2191') : '';
    });

    if (!analyticsData || !analyticsData.leaderboards) return;
    const bucket = analyticsData.leaderboards[category];
    const rows = Array.isArray(bucket) ? bucket : ((bucket && bucket[dir]) || []);
    lbListEl.replaceChildren();

    rows.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'an-lb-row';

      const rank = document.createElement('span');
      rank.className = 'an-lb-rank';
      rank.textContent = String(idx + 1);

      const main = document.createElement('div');
      main.className = 'an-lb-main';
      const title = document.createElement('div');
      title.className = 'an-lb-title';
      title.textContent = item.title;
      title.title = item.title;
      const meta = document.createElement('div');
      meta.className = 'an-lb-meta';
      const standouts = analyticsData.vodStandouts && analyticsData.vodStandouts[item.vid];
      const tagStr = standouts && standouts.length > 0
        ? ` \u00B7 ${standouts.slice(0, 4).map(([w]) => w).join(', ')}`
        : '';
      meta.textContent = `${app().formatDate(item.date)} \u00B7 ${app().formatDuration(item.duration)} \u00B7 ${app().formatWpm(item.wpm)}${tagStr}`;
      main.append(title, meta);

      const val = document.createElement('span');
      val.className = 'an-lb-val';
      if (category === 'length') {
        val.textContent = app().formatDuration(item.value);
      } else if (category === 'wpm') {
        val.textContent = `${item.value} wpm`;
      } else if (category === 'peakYap') {
        val.textContent = `${item.value} wpm @ ${app().formatTimestamp(item.startSec)}`;
      } else if (category === 'richestVocab') {
        val.textContent = `${item.value} uniq / 500w`;
      }

      const inspectBtn = document.createElement('button');
      inspectBtn.type = 'button';
      inspectBtn.className = 'an-lb-inspect';
      inspectBtn.textContent = 'Inspect';
      inspectBtn.title = 'Load this VOD in VOD Spotlight';
      inspectBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (category === 'richestVocab') {
          spotlightMetric = 'vocab';
        }
        setActiveTab('spotlight', { updateUrl: true, vid: item.vid });
      });

      row.addEventListener('click', () => {
        const startSec = category === 'peakYap' ? item.startSec : 0;
        const caption = category === 'peakYap'
          ? `Peak 5-minute speaking burst (${item.value} wpm)`
          : '';
        app().openPlayer(item.vid, startSec, caption, {
          exactStart: true,
          metaOverride: {
            title: item.title,
            upload_date: item.date,
            duration: item.duration,
            wpm: item.wpm,
          },
        });
      });

      row.append(rank, main, val, inspectBtn);
      lbListEl.append(row);
    });
  }

  /* Wiring */
  compareModeEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    compareMode = btn.dataset.mode;
    qsa('button', compareModeEl).forEach(b => b.classList.toggle('active', b.dataset.mode === compareMode));
    refreshCompareChart();
  });

  compareForm.addEventListener('submit', e => {
    e.preventDefault();
    const term = compareInput.value.trim().toLowerCase();
    if (!term) return;
    if (!compareTerms.includes(term)) {
      if (compareTerms.length >= 4) compareTerms.shift();
      compareTerms.push(term);
    }
    compareInput.value = '';
    refreshCompareChart();
  });

  vodSearchInput.addEventListener('focus', () => renderVodDropdown(vodSearchInput.value));
  vodSearchInput.addEventListener('input', () => renderVodDropdown(vodSearchInput.value));
  vodSearchInput.addEventListener('blur', () => setTimeout(() => { vodDropdown.hidden = true; }, 160));

  vodRandomBtn.addEventListener('click', () => {
    if (allVodsList.length === 0) return;
    const eligible = allVodsList.filter(v => v.duration >= 1800);
    const pool = eligible.length > 0 ? eligible : allVodsList;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    loadVodSpotlight(pick.vid, { updateUrl: true });
  });

  spotlightMetricEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-metric]');
    if (!btn) return;
    spotlightMetric = btn.dataset.metric;
    if (activeSpotlightData) renderSpotlightMetricUI(activeSpotlightData);
  });

  lbTabsEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-lb]');
    if (!btn) return;
    const cat = btn.dataset.lb;
    if (cat === activeLb) {
      renderLeaderboard(cat, activeLbDir === 'desc' ? 'asc' : 'desc');
    } else {
      renderLeaderboard(cat, 'desc');
    }
  });

  erasModeEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    erasMode = btn.dataset.mode;
    renderErasGrid();
  });

  cadenceOverlayEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-overlay]');
    if (!btn) return;
    cadenceOverlay = btn.dataset.overlay;
    if (analyticsData) renderCadenceChart(analyticsData.monthly);
  });

  subtabsEl.addEventListener('click', e => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    setActiveTab(btn.dataset.tab, { updateUrl: true });
  });

  function setActiveTab(tab, { updateUrl = false, vid = '' } = {}) {
    const nextTab = VALID_TABS.has(tab) ? tab : 'eras';
    activeTab = nextTab;

    qsa('button[data-tab]', subtabsEl).forEach(b => {
      const isAct = b.dataset.tab === nextTab;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-selected', String(isAct));
    });

    panels.forEach(p => {
      p.hidden = p.dataset.anPanel !== nextTab;
    });

    if (updateUrl) {
      const targetVid = nextTab === 'spotlight' ? (vid || activeSpotlightVid) : '';
      app().setUrlParams({ view: 'analytics', tab: nextTab, vid: targetVid });
    }

    if (!analyticsData) return;

    if (nextTab === 'compare') {
      if (compareDirty || !compareChart) {
        compareDirty = false;
        refreshCompareChart();
      } else {
        compareChart.resize();
      }
    } else if (nextTab === 'cadence') {
      if (cadenceDirty || !cadenceChart) {
        cadenceDirty = false;
        renderCadenceAll();
      } else {
        cadenceChart.resize();
        if (durDistChart) durDistChart.resize();
        if (dowChart) dowChart.resize();
      }
    } else if (nextTab === 'spotlight') {
      const targetVid = vid || activeSpotlightVid;
      if (targetVid && (targetVid !== activeSpotlightVid || !activeSpotlightData)) {
        loadVodSpotlight(targetVid, { updateUrl: false });
      } else if (!targetVid) {
        const standouts = analyticsData.vodStandouts || {};
        const topYap = analyticsData.leaderboards.peakYap && analyticsData.leaderboards.peakYap.desc && analyticsData.leaderboards.peakYap.desc[0];
        const goodDefault = allVodsList.find(v => v.duration >= 3600 && (standouts[v.vid] || []).length >= 4) || topYap;
        if (goodDefault) loadVodSpotlight(goodDefault.vid, { updateUrl: false });
      } else if (activeSpotlightData) {
        renderSpotlightMetricUI(activeSpotlightData);
      }
    }
  }

  async function ensureAllVodsList() {
    if (allVodsList.length > 0) return allVodsList;
    const data = await app().fetchAllVideos();
    const meta = (data && data.meta) || {};
    allVodsList = Object.entries(meta)
      .map(([vid, m]) => ({
        vid,
        title: m.title || vid,
        date: m.upload_date,
        dateStr: app().formatDate(m.upload_date),
        ts: new Date(m.upload_date).getTime() || 0,
        duration: Number(m.duration) || 0,
        wpm: Number(m.wpm) || 0,
      }))
      .sort((a, b) => b.ts - a.ts);
    return allVodsList;
  }

  async function open(requestedVid = '', requestedTab = '') {
    try {
      const [data] = await Promise.all([
        app().loadAnalyticsData(),
        ensureAllVodsList().catch(() => []),
      ]);
      analyticsData = data;

      if (!initialized) {
        initialized = true;
        renderKpis(data.corpus);
        renderComparePresets();
        renderRising(data.rising);
        renderErasGrid();
        renderLeaderboard(activeLb);
      }

      const targetTab = requestedTab || (requestedVid ? 'spotlight' : activeTab || 'eras');
      setActiveTab(targetTab, { updateUrl: false, vid: requestedVid });
    } catch (err) {
      console.error('Analytics open error:', err);
      kpiStrip.textContent = 'Could not load analytics.json.';
    }
  }

  function onThemeChange() {
    if (!initialized || !analyticsData) return;
    compareDirty = true;
    cadenceDirty = true;
    if (activeTab === 'compare') {
      compareDirty = false;
      refreshCompareChart();
    } else if (activeTab === 'cadence') {
      cadenceDirty = false;
      renderCadenceAll();
    } else if (activeTab === 'spotlight' && activeSpotlightData) {
      renderPacingChart(activeSpotlightData);
    }
  }

  window.SqueexAnalytics = { open, onThemeChange };
})();
