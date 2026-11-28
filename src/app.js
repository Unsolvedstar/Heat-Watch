// Dashboard. Opened as a file it replays data in the browser; served by server.js it shows live data.
(function () {
  'use strict';
  const { Profiler, CFG } = window.HeatModel;
  const { simulate, parseCsv } = window.HeatData;
  const { AlertLog, toCsv } = window.HeatAlerts;
  const { LEVEL, fmt, el, badge, keyedList, runway, section, chart, replaceCharts } = window.HeatViews;
  const $ = id => document.getElementById(id);
  const all = selector => [...document.querySelectorAll(selector)];

  const ACTIONS = {
    critical: ['Stop work now and call the mine emergency / medical team.',
      'Move to a cool area and start active cooling. Do not leave the worker alone.',
      'Confusion, collapse or hot skin means suspected heat stroke: cool immediately.'],
    high: ['Withdraw from the heat for a cooling break now.',
      'Supervisor checks symptoms face to face; offer fluids.', 'Do not return until reassessed.'],
    nodata: ['Contact the worker now by radio or buddy.', 'Check the wearable fit, battery and link.'],
    caution: ['Increase rest frequency and prompt hydration.', 'Check ventilation and cooling in the zone.'],
    normal: ['Continue the normal work-rest schedule. This is not a fitness-for-work clearance.'],
  };
  const DRIVER = {
    core: 'Core temp estimate', psi: 'Physiological strain', skin: 'Skin temp / gradient',
    hrv: 'HRV suppression', env: 'WBGT vs limit',
  };
  const SA_BAND = {
    abnormal: 'abnormally hot (SA guideline)', hot: 'hot environment (SA guideline)',
    monitor: 'above SA monitoring level', below: 'below SA monitoring level',
  };
  const RUNWAY_ROWS = 8;
  const TITLES = { overview: 'Control room', alerts: 'Alerts', data: 'Data & limits' };

  const state = {
    live: false, workers: [], selected: null, minute: 0, minMinute: 0, timer: null, speed: 250,
    view: 'overview', level: null, zone: '', query: '', range: 90, alertFilter: 'open',
    alerts: [], user: null, role: 'supervisor',
    allRunway: false, token: null, startMs: null, closed: -1, following: true, source: '', expires: null,
  };
  const symptomsFrom = new Map(); // replay: worker id -> minute reported
  const acks = new Map(); // replay: alert id -> { by, minute }
  const pending = new Set(); // live requests in flight

  const store = {
    get: (s, k) => { try { return window[s].getItem(k); } catch { return null; } },
    set: (s, k, v) => { try { window[s].setItem(k, v); } catch { /* storage unavailable */ } },
    del: (s, k) => { try { window[s].removeItem(k); } catch { /* storage unavailable */ } },
  };

  const blankFrame = m => ({
    t: m, level: 'nodata', score: null, ct: null, psi: null, forecast: null, drivers: [],
    reasons: ['No readings yet'], missing: [], fatigue: 0, hr: null, skin: null, wbgt: null,
    wbgtLimit: null, rmssd: null, hrvDrop: null, wb: null, saBand: null,
  });
  // Past live minutes arrive trimmed, so fill in whatever was left out.
  const frameAt = (w, m) => (w.frames.has(m) ? { drivers: [], missing: [], ...w.frames.get(m) } : blankFrame(m));
  const current = () => state.workers.find(w => w.id === state.selected);
  const canAct = () => !state.live || state.role === 'supervisor' || state.role === 'admin';

  let toastTimer = null;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
  }
  function showError(message) {
    $('error-text').textContent = message;
    $('error').hidden = !message;
  }

  // ---- replay ----

  // Run the model over a worker once; frames[m] is what was known at minute m.
  function replay(w, first, end) {
    const model = new Profiler(w.profile);
    const byT = new Map(w.samples.map(s => [Math.round(s.t), s]));
    const frames = new Map();
    for (let m = first; m <= end; m++) {
      model.symptoms = symptomsFrom.has(w.id) && m >= symptomsFrom.get(w.id);
      const s = byT.get(m);
      frames.set(m, s ? model.push(Object.assign({}, s, { t: m })) : model.assess(m));
    }
    return frames;
  }

  function load(list, label, mode) {
    if (!list.length) throw new Error('No workers found.');
    const times = list.flatMap(w => [Math.round(w.samples[0].t), Math.round(w.samples[w.samples.length - 1].t)]);
    const first = Math.min(...times), end = Math.max(...times);
    if (end - first > 24 * 60) throw new Error('Replay is limited to 24 hours of data.');
    stop();
    symptomsFrom.clear();
    acks.clear();
    list.forEach(w => { w.frames = replay(w, first, end); });
    Object.assign(state, {
      workers: list, minMinute: first, selected: list[0].id, minute: Math.min(end, first + 180),
      source: label, level: null, zone: '', query: '',
    });
    $('search').value = '';
    for (const id of ['crew', 'runway', 'zones', 'alert-list']) $(id).replaceChildren();
    $('scrub').min = first;
    $('scrub').max = end;
    $('mode').textContent = mode;
    render();
  }

  function replayAlerts() {
    const log = new AlertLog();
    for (let m = state.minMinute; m <= state.minute; m++) {
      for (const w of state.workers) log.update(w.id, w.frames.get(m));
    }
    for (const [id, a] of acks) {
      if (a.minute <= state.minute) log.ack(id, a.by, a.minute);
    }
    return log.items;
  }

  function stop() {
    clearInterval(state.timer);
    state.timer = null;
    $('play').textContent = 'Play';
  }
  function start() {
    if (state.minute >= Number($('scrub').max)) state.minute = state.minMinute;
    $('play').textContent = 'Pause';
    state.timer = setInterval(() => {
      if (state.minute >= Number($('scrub').max)) return stop();
      state.minute++;
      render();
    }, state.speed);
    render();
  }
  function step(by) {
    stop();
    state.minute = Math.min(Number($('scrub').max), Math.max(state.minMinute, state.minute + by));
    render();
  }

  // ---- rendering ----

  const entries = () => state.workers.map(w => ({ worker: w, frame: frameAt(w, state.minute) }));

  function filtered() {
    const q = state.query.trim().toLowerCase();
    return entries().filter(({ worker: w, frame: f }) =>
      (!state.level || f.level === state.level) && (!state.zone || w.zone === state.zone) &&
      (!q || `${w.id} ${w.name} ${w.zone}`.toLowerCase().includes(q)));
  }

  function select(id) {
    state.selected = id;
    render();
  }

  function showZone(zone) {
    Object.assign(state, { zone, level: null, query: '' });
    $('search').value = '';
    render();
    $('crew').scrollIntoView({ block: 'center' });
  }

  function renderKpis(list) {
    for (const button of all('#kpis button')) {
      const level = button.dataset.level;
      button.querySelector('b').textContent = list.filter(e => e.frame.level === level).length;
      button.setAttribute('aria-pressed', String(state.level === level));
    }
  }

  function renderZoneOptions() {
    const wanted = ['', ...[...new Set(state.workers.map(w => w.zone))].sort()];
    const picker = $('zone');
    // Rebuilding an open drop-down would close it, so only do it when the zones change.
    if ([...picker.options].map(o => o.value).join('|') !== wanted.join('|')) {
      picker.replaceChildren(...wanted.map(z => el('option', { value: z }, z || 'All zones')));
    }
    if (!wanted.includes(state.zone)) state.zone = '';
    picker.value = state.zone;
  }

  function renderCrew() {
    const list = filtered().sort((a, b) =>
      LEVEL[a.frame.level].order - LEVEL[b.frame.level].order || (b.frame.score ?? 0) - (a.frame.score ?? 0));
    keyedList($('crew'), list, e => e.worker.id,
      ({ worker: w }) => el('li', {}, el('button', { type: 'button', 'data-test': 'crew', onclick: () => select(w.id) },
        el('span', { class: 'row' }, el('strong', {}, w.name === w.id ? w.id : `${w.id} ${w.name}`)),
        el('span', { class: 'row status' }))),
      (li, { worker: w, frame: f }) => {
        const button = li.firstChild;
        button.className = `lvl-${f.level}`;
        button.setAttribute('aria-current', String(w.id === state.selected));
        button.querySelector('.status').replaceChildren(badge(f.level), el('span', { class: 'muted' },
          f.reasons.includes('Symptoms reported') ? 'symptoms reported' : f.score == null ? 'no score' : `risk ${f.score}`));
      });
    $('crew-empty').hidden = list.length > 0 || !state.workers.length;
  }

  function renderDetail() {
    const w = current();
    const f = frameAt(w, state.minute);
    if (state.live && state.range > 90) loadHistory(w);
    const earliest = state.live && w.fullHistory && w.frames.size ? Math.min(...w.frames.keys()) : state.minMinute;
    const start = Math.max(Math.min(earliest, state.minute), state.minute - state.range);
    const history = [];
    for (let m = start; m <= state.minute; m++) history.push(frameAt(w, m));
    const pick = key => history.map(h => ({ t: h.t, y: h[key] ?? null }));
    const reported = state.live ? w.symptoms : symptomsFrom.has(w.id);

    $('head').className = `card head lvl-${f.level}`;
    $('head-body').replaceChildren(...[
      el('div', { class: 'row' }, el('h2', {}, `${w.id} · ${w.zone} · ${w.note}`), badge(f.level)),
      f.reasons.length ? el('ul', {}, ...f.reasons.map(r => el('li', {}, r))) : el('p', {}, 'No threshold crossed.'),
      f.missing.length ? el('p', { class: 'muted' }, `Missing inputs: ${f.missing.join(', ')}`) : null,
    ].filter(Boolean));
    $('actions').replaceChildren(el('h3', {}, 'Do this now (site procedure comes first)'),
      el('ul', {}, ...ACTIONS[f.level].map(a => el('li', {}, a))));
    const symptoms = $('symptoms');
    symptoms.textContent = reported ? 'Withdraw symptom report' : 'Report symptoms (dizzy, nausea, cramps, confusion)';
    symptoms.className = reported ? '' : 'danger';
    symptoms.disabled = !canAct() || pending.has(`symptoms:${w.id}`);
    symptoms.title = canAct() ? '' : 'Your role can view only.';

    const eta = f.forecast?.minutesToCritical;
    const tile = (label, value, sub) => el('div', { class: 'card tile' },
      el('span', {}, label), el('b', {}, value), el('small', {}, sub));
    $('tiles').replaceChildren(
      tile('Heat risk score', f.score ?? '–', 'index 0–100, not a probability'),
      tile(`To ${CFG.coreCritical} °C`, eta === 0 ? 'Now' : eta ? `${eta} min` : '–',
        !f.forecast ? 'cannot forecast' : eta == null ? `not within ${CFG.horizonMin} min` : 'forecast'),
      tile('Core temp (est.)', f.ct == null ? '–' : `${fmt(f.ct)} °C`, 'from heart rate, not measured'),
      tile('Strain (PSI)', fmt(f.psi), 'scale 0–10'),
      tile('HRV (RMSSD)', f.rmssd == null ? '–' : `${fmt(f.rmssd, 0)} ms`,
        f.hrvDrop == null ? 'no baseline comparison' : `${Math.round(f.hrvDrop * 100)}% below baseline`),
      tile('Shift fatigue', f.fatigue, 'index 0–100'),
      tile('Wet bulb', f.wb == null ? '–' : `${fmt(f.wb)} °C`, SA_BAND[f.saBand] || 'not received'));

    const make = o => chart(Object.assign({ start, now: state.minute }, o));
    replaceCharts($('charts'), [
      make({ id: 'core', title: 'Estimated core temperature (°C), dashed = forecast', series: pick('ct'),
        forecast: f.forecast?.path, threshold: { value: CFG.coreCritical, label: `action ${CFG.coreCritical}` } }),
      make({ id: 'wbgt', title: 'Ambient WBGT (°C)', series: pick('wbgt'),
        threshold: { value: f.wbgtLimit, label: `limit ${fmt(f.wbgtLimit)} (1 h mean)` } }),
      make({ id: 'hr', title: 'Heart rate (bpm)', series: pick('hr'), digits: 0 }),
      make({ id: 'skin', title: 'Skin temperature (°C)', series: pick('skin') }),
      make({ id: 'rmssd', title: 'HRV, 5-min RMSSD (ms)', series: pick('rmssd'), digits: 0 }),
    ]);

    $('drivers').replaceChildren(el('h3', {}, 'What is driving the score (points)'),
      ...(f.drivers.length ? f.drivers.map(d => {
        const bar = el('div', {});
        bar.style.width = `${(d.value ?? 0) * 100}%`;
        return el('div', { class: 'driver' }, el('span', {}, DRIVER[d.key]), el('div', { class: 'track' }, bar),
          el('span', {}, d.points == null ? 'missing' : `+${d.points.toFixed(0)}`));
      }) : [el('p', { class: 'muted' },
        f.score == null ? 'No score without heart rate.' : 'The breakdown is kept for the latest minute only.')]));

    const cols = ['Minute', 'HR', 'RMSSD', 'Skin °C', 'WBGT °C', 'Core est.', 'Score', 'Level'];
    $('table').querySelector('div').replaceChildren(el('table', {},
      el('thead', {}, el('tr', {}, ...cols.map(c => el('th', {}, c)))),
      el('tbody', {}, ...history.slice(-30).reverse().map(h => el('tr', {},
        ...[h.t, fmt(h.hr, 0), fmt(h.rmssd, 0), fmt(h.skin), fmt(h.wbgt), fmt(h.ct), h.score ?? '–',
          LEVEL[h.level].label].map(v => el('td', {}, String(v))))))));
  }

  function openWorker(id) {
    Object.assign(state, { level: null, zone: '', query: '', selected: id });
    $('search').value = '';
    show('overview');
    $('head').scrollIntoView({ block: 'start' });
  }

  function renderAlerts() {
    if (!state.live) state.alerts = replayAlerts();
    const open = state.alerts.filter(a => a.ackBy == null);
    $('nav-count').textContent = open.length;
    $('nav-count').hidden = !open.length;
    const urgent = open.filter(a => a.level === 'critical' || a.level === 'high');
    renderPriority(urgent);

    const wanted = { open, done: state.alerts.filter(a => a.ackBy != null), all: state.alerts }[state.alertFilter];
    const sorted = [...wanted].sort((a, b) =>
      (a.ackBy != null) - (b.ackBy != null) || LEVEL[a.level].order - LEVEL[b.level].order || b.minute - a.minute);
    keyedList($('alert-list'), sorted, a => a.id,
      a => el('li', {}, badge(a.level),
        el('button', { type: 'button', class: 'link', 'data-test': 'alert-open', onclick: () => openWorker(a.workerId) },
          `${a.workerId}, minute ${a.minute}`),
        el('span', {}, a.reasons), el('span', { class: 'outcome' })),
      (li, a) => {
        const cell = li.querySelector('.outcome');
        const key = a.ackBy != null ? `done:${a.ackBy}` : `open:${canAct()}:${pending.has(`ack:${a.id}`)}`;
        if (cell.dataset.state === key) return;
        cell.dataset.state = key;
        if (a.ackBy != null) {
          cell.replaceChildren(el('span', { class: 'muted' }, `Acknowledged by ${a.ackBy}, minute ${a.ackMinute}`));
          return;
        }
        const button = el('button', { type: 'button', 'data-test': 'ack', onclick: () => acknowledge(a.id) }, 'Acknowledge');
        button.disabled = !canAct() || pending.has(`ack:${a.id}`);
        cell.replaceChildren(button);
      });
    $('alert-empty').textContent = sorted.length ? ''
      : { open: 'No alerts are waiting.', done: 'Nothing has been acknowledged yet.', all: 'No alerts so far.' }[state.alertFilter];
    for (const b of all('[data-alerts]')) b.setAttribute('aria-pressed', String(b.dataset.alerts === state.alertFilter));
    $('export').disabled = !state.alerts.length;
  }

  // The one thing to do next, visible without scrolling.
  function renderPriority(urgent) {
    const worst = entries().filter(e => e.frame.level === 'critical' || e.frame.level === 'high')
      .sort((a, b) => LEVEL[a.frame.level].order - LEVEL[b.frame.level].order || (b.frame.score ?? 0) - (a.frame.score ?? 0))[0];
    $('urgent').hidden = state.view === 'alerts' || (!worst && !urgent.length);
    $('urgent-action').textContent = worst
      ? `${worst.worker.id} ${LEVEL[worst.frame.level].label}, ${worst.worker.zone}: ${ACTIONS[worst.frame.level][0]}`
      : 'No one is High or Critical now, but alerts are still open.';
    $('urgent-text').textContent = urgent.length
      ? `${urgent.length} High or Critical alert${urgent.length === 1 ? '' : 's'} not acknowledged`
      : 'All alerts acknowledged';
    $('urgent-open').hidden = !worst;
    if (worst) {
      $('urgent-open').textContent = `Open ${worst.worker.id}`;
      $('urgent-open').dataset.worker = worst.worker.id;
    }
  }

  function renderTimeline() {
    $('scrub').value = state.minute;
    $('clock').textContent = state.minute;
    $('back').disabled = state.minute <= state.minMinute;
    $('fwd').disabled = state.minute >= Number($('scrub').max);
    $('golive').hidden = !state.live || state.following;
    $('source').textContent = state.live && !state.following ? 'Viewing the past, not live' : state.source;
  }

  function render() {
    renderTimeline();
    const has = state.workers.length > 0;
    $('detail').hidden = !has;
    if (has && !current()) state.selected = state.workers[0].id;
    const list = entries();
    renderZoneOptions();
    renderAlerts();
    renderKpis(list);
    for (const b of all('[data-range]')) b.setAttribute('aria-pressed', String(Number(b.dataset.range) === state.range));
    if (state.view !== 'overview') return;
    runway($('runway'), list, state.selected, select, state.allRunway ? Infinity : RUNWAY_ROWS);
    $('runway-more').hidden = list.length <= RUNWAY_ROWS;
    $('runway-more').textContent = state.allRunway ? 'Show most urgent only' : `Show all ${list.length} workers`;
    $('runway').classList.toggle('all', state.allRunway);
    section($('zones'), list, state.selected, select, showZone);
    renderCrew();
    if (has) renderDetail();
  }

  function show(view) {
    state.view = view;
    for (const b of all('[data-view]')) {
      if (b.dataset.view === view) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    for (const name of Object.keys(TITLES)) $(`view-${name}`).hidden = name !== view;
    $('view-title').textContent = TITLES[view];
    $('timeline').hidden = view === 'data';
    window.scrollTo(0, 0);
    render();
  }

  // ---- actions ----

  function acknowledge(id) {
    const by = state.user || $('who').value.trim();
    if (!by) {
      $('who-error').textContent = 'Enter your name before acknowledging, so the log shows who acted.';
      $('who').focus();
      return;
    }
    $('who-error').textContent = '';
    if (state.live) return post(`ack:${id}`, '/api/ack', { id, by }, 'Alert acknowledged');
    acks.set(id, { by, minute: state.minute });
    render();
    toast('Alert acknowledged');
  }

  function setSymptoms(w, on) {
    const done = on ? `Symptoms reported for ${w.id}` : `Report withdrawn for ${w.id}`;
    if (state.live) return post(`symptoms:${w.id}`, '/api/symptoms', { worker_id: w.id, on }, done);
    if (on) symptomsFrom.set(w.id, state.minute);
    else symptomsFrom.delete(w.id);
    w.frames = replay(w, state.minMinute, Number($('scrub').max));
    render();
    toast(done);
  }

  function download(name, content) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv' }));
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Downloaded ${name}`);
  }

  async function openFile(file) {
    if (!file || state.live) return;
    try {
      load(parseCsv(await file.text()), `Replaying ${file.name}`, 'CSV replay');
      showError('');
      show('overview');
      toast(`Loaded ${file.name}`);
    } catch (err) {
      showError(`Could not load ${file.name}: ${err.message} Previous data is still shown.`);
    }
  }

  // ---- live ----

  const api = (url, options = {}) => fetch(url, Object.assign({
    signal: AbortSignal.timeout(5000),
    headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' },
  }, options));

  async function post(key, url, body, done) {
    if (pending.has(key)) return;
    pending.add(key);
    render();
    try {
      const res = await api(url, { method: 'POST', body: JSON.stringify(body) });
      if (!res.ok) {
        const info = await res.json().catch(() => ({}));
        throw new Error(info.error || info.errors?.[0]?.error || `server replied ${res.status}`);
      }
      showError('');
      toast(done);
      await refresh();
    } catch (err) {
      showError(`NOT SAVED: ${err.message}. Try again and act on the worker directly.`);
    } finally {
      pending.delete(key);
      render();
    }
  }

  class AuthError extends Error {}

  // The server's thresholds are the ones in force; keep labels and charts in step.
  function showLimits(limits) {
    Object.assign(CFG, limits.values);
    all('[data-core]').forEach(n => { n.textContent = CFG.coreCritical; });
    all('[data-psi]').forEach(n => { n.textContent = CFG.psiCritical; });
    $('approval').textContent = limits.approvedBy
      ? `Thresholds approved by ${limits.approvedBy} on ${limits.approvedOn}.`
      : 'Built-in thresholds. Not medically approved.';
  }

  // The first load carries recent minutes only; fetch a worker's whole shift when asked for.
  async function loadHistory(w) {
    if (w.fullHistory || pending.has(`history:${w.id}`)) return;
    pending.add(`history:${w.id}`);
    try {
      const res = await api(`/api/history?worker=${encodeURIComponent(w.id)}`);
      if (!res.ok) throw new Error(`server replied ${res.status}`);
      for (const f of (await res.json()).frames) if (!w.frames.has(f.t)) w.frames.set(f.t, f);
      w.fullHistory = true;
      render();
    } catch (err) {
      showError(`Could not load the whole shift: ${err.message}`);
      state.range = 90;
    } finally {
      pending.delete(`history:${w.id}`);
    }
  }

  async function refresh() {
    // The first load is large: on a slow link a short limit would fail and retry for ever.
    const res = await api(`/api/state?since=${state.closed}`,
      state.closed < 0 ? { signal: AbortSignal.timeout(30000) } : {});
    if (res.status === 401) throw new AuthError('That access token was not accepted.');
    if (res.status === 403) throw new AuthError('This token is for sensors and cannot open the dashboard.');
    if (!res.ok) throw new Error(`Server replied ${res.status}.`);
    const data = await res.json();
    if (state.startMs !== null && data.startMs !== state.startMs) { // new shift on the server
      Object.assign(state, { startMs: null, closed: -1, workers: [], following: true });
      $('problems').hidden = true;
      for (const id of ['crew', 'runway', 'zones', 'alert-list']) $(id).replaceChildren();
      return refresh();
    }
    state.startMs = data.startMs;
    const known = new Map(state.workers.map(w => [w.id, w]));
    state.workers = data.workers.map(update => {
      const w = known.get(update.id) || { frames: new Map() };
      for (const f of update.frames) w.frames.set(f.t, f);
      const { frames, ...info } = update;
      return Object.assign(w, info);
    });
    state.closed = data.closed;
    state.alerts = data.alerts;
    showLimits(data.limits);
    $('problems').textContent = data.problems.join(' ');
    $('problems').hidden = !data.problems.length;
    const last = Math.max(0, data.closed);
    // The scrubber covers the minutes every worker has: the recent window.
    if (!state.workers.some(w => w.frames.size)) state.minMinute = last;
    else if (state.following) state.minMinute = Math.max(0, last - 100);
    $('scrub').min = state.minMinute;
    $('scrub').max = last;
    if (state.following) state.minute = last;
    state.source = state.workers.length ? `Live, shift minute ${data.now}` : 'Live: waiting for the first worker';
    render();
  }

  async function poll() {
    try {
      await refresh();
      $('offline').hidden = true;
    } catch (err) {
      if (err instanceof AuthError) return askSignIn(err.message);
      $('offline').textContent = `CONNECTION LOST. Everything below is out of date. Check on workers by radio. (${err.message})`;
      $('offline').hidden = false;
    }
    setTimeout(poll, 1000);
  }

  function askSignIn(message) {
    store.del('sessionStorage', 'heat-token');
    state.token = null;
    state.workers = [];
    for (const id of ['crew', 'runway', 'zones', 'alert-list', 'head-body', 'charts', 'tiles']) $(id).replaceChildren();
    $('app').hidden = true;
    $('signin').hidden = false;
    $('signin-error').textContent = message || '';
    $('token-input').value = '';
    $('token-input').focus();
  }

  async function signIn(token) {
    state.token = token;
    try {
      const res = await api('/api/me');
      if (res.status === 401) return askSignIn('That access token was not accepted.');
      if (!res.ok) throw new Error(`Server replied ${res.status}.`);
      const me = await res.json();
      if (me.role === 'device') return askSignIn('This token is for sensors and cannot open the dashboard.');
      state.user = me.name;
      state.role = me.role;
      state.expires = me.expires;
    } catch (err) {
      return askSignIn(`Cannot reach the server (${err.message}). Try again.`);
    }
    store.set('sessionStorage', 'heat-token', token);
    $('signin').hidden = true;
    $('app').hidden = false;
    $('user').hidden = false;
    $('user').textContent = state.user ? `${state.user} (${state.role})` : 'Shared access token';
    const hoursLeft = state.expires ? (Date.parse(state.expires) - Date.now()) / 3600000 : Infinity;
    // Being signed out mid-shift would blind the control room, so warn well ahead.
    showError(hoursLeft < 24 ? `Your access token expires in ${Math.max(1, Math.round(hoursLeft))} h. Ask for a new one now.` : '');
    $('who-field').hidden = Boolean(state.user);
    $('signout').hidden = false;
    $('sound').hidden = false;
    poll();
  }

  let audio = null, soundOn = false;
  function beep() {
    if (!soundOn || !audio) return;
    if (!state.alerts.some(a => a.ackBy == null && (a.level === 'critical' || a.level === 'high'))) return;
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.25);
  }

  // ---- wiring ----

  for (const level of Object.keys(LEVEL).sort((a, b) => LEVEL[a].order - LEVEL[b].order)) {
    $('kpis').append(el('button', { type: 'button', class: `card lvl-${level}`, 'data-level': level, 'data-test': 'kpi',
      onclick: () => { state.level = state.level === level ? null : level; render(); } },
    el('b', {}, '0'), badge(level)));
  }
  all('[data-view]').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
  all('[data-range]').forEach(b => b.addEventListener('click', () => { state.range = Number(b.dataset.range); render(); }));
  all('[data-alerts]').forEach(b => b.addEventListener('click', () => { state.alertFilter = b.dataset.alerts; render(); }));
  $('urgent-open').addEventListener('click', e => openWorker(e.target.dataset.worker));
  $('urgent-go').addEventListener('click', () => { state.alertFilter = 'open'; show('alerts'); });
  $('error-close').addEventListener('click', () => showError(''));

  $('play').addEventListener('click', () => (state.timer ? stop() : start()));
  $('back').addEventListener('click', () => step(-1));
  $('fwd').addEventListener('click', () => step(1));
  $('speed').addEventListener('change', e => {
    state.speed = Number(e.target.value);
    if (state.timer) { stop(); start(); }
  });
  $('scrub').addEventListener('input', e => {
    state.minute = Number(e.target.value);
    state.following = state.minute >= Number(e.target.max);
    render();
  });
  $('golive').addEventListener('click', () => {
    state.following = true;
    state.minute = Number($('scrub').max);
    render();
  });

  $('runway-more').addEventListener('click', () => { state.allRunway = !state.allRunway; render(); });
  $('search').addEventListener('input', e => { state.query = e.target.value; render(); });
  $('zone').addEventListener('change', e => { state.zone = e.target.value; render(); });
  $('clear').addEventListener('click', () => {
    Object.assign(state, { level: null, zone: '', query: '' });
    $('search').value = '';
    render();
  });

  // Reporting is one click; undoing a report needs confirmation.
  let withdrawing = null;
  $('symptoms').addEventListener('click', () => {
    const w = current();
    if (!w) return;
    const reported = state.live ? w.symptoms : symptomsFrom.has(w.id);
    if (!reported) return setSymptoms(w, true);
    withdrawing = w;
    $('confirm-text').textContent = `Only withdraw if the report for ${w.id} was a mistake or a medical check has cleared it.`;
    $('confirm').showModal();
  });
  $('confirm-no').addEventListener('click', () => $('confirm').close());
  $('confirm-yes').addEventListener('click', () => {
    $('confirm').close();
    if (withdrawing) setSymptoms(withdrawing, false);
  });

  $('who').value = store.get('sessionStorage', 'heat-who') || '';
  $('who').addEventListener('input', e => {
    store.set('sessionStorage', 'heat-who', e.target.value);
    $('who-error').textContent = '';
  });
  $('export').addEventListener('click', () => download('alert-log.csv', toCsv(state.alerts)));

  $('csv-button').addEventListener('click', () => $('csv').click());
  $('csv').addEventListener('change', async e => {
    await openFile(e.target.files[0]);
    e.target.value = '';
  });
  for (const type of ['dragover', 'dragleave', 'drop']) {
    $('drop').addEventListener(type, e => {
      e.preventDefault();
      $('drop').classList.toggle('over', type === 'dragover');
      if (type === 'drop') openFile(e.dataTransfer.files[0]);
    });
  }
  $('demo').addEventListener('click', () => {
    showError('');
    load(simulate(), 'Simulated shift, no real people', 'Simulation');
    show('overview');
    toast('Simulated crew reloaded');
  });
  $('template').addEventListener('click', () => download('heat-template.csv',
    'worker_id,zone,age,acclimatized,rest_hr,base_rmssd,hours_slept,minute,hr_bpm,rmssd_ms,skin_temp_c,wbgt_c,wb_c,db_c,metabolic_w\n' +
    'EXAMPLE-1,Level 1,35,yes,65,40,7,0,92,34,33.6,26.5,25.6,28.0,300\n'));

  const THEMES = ['system', 'light', 'dark'];
  function setTheme(name) {
    if (name === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = name;
    $('theme').textContent = `Theme: ${name}`;
    $('theme').dataset.value = name;
    store.set('localStorage', 'heat-theme', name);
  }
  const saved = store.get('localStorage', 'heat-theme');
  setTheme(THEMES.includes(saved) ? saved : 'system');
  $('theme').addEventListener('click', () =>
    setTheme(THEMES[(THEMES.indexOf($('theme').dataset.value) + 1) % THEMES.length]));

  $('sound').addEventListener('click', () => {
    soundOn = !soundOn;
    if (soundOn) {
      audio ||= new AudioContext();
      audio.resume();
    }
    $('sound').textContent = `Alarm sound: ${soundOn ? 'on' : 'off'}`;
    $('sound').setAttribute('aria-pressed', String(soundOn));
  });
  $('signout').addEventListener('click', () => {
    store.del('sessionStorage', 'heat-token');
    location.reload();
  });
  $('signin-form').addEventListener('submit', e => {
    e.preventDefault();
    signIn($('token-input').value.trim());
  });

  if (location.protocol.startsWith('http')) {
    const linked = new URLSearchParams(location.hash.slice(1)).get('token');
    if (location.hash) history.replaceState(null, '', location.pathname);
    state.live = true;
    $('mode').textContent = 'Live monitoring';
    $('transport').hidden = true;
    $('replay-data').hidden = true;
    $('sensor-card').hidden = false;
    setInterval(beep, 2000);
    const token = linked || store.get('sessionStorage', 'heat-token');
    if (token) signIn(token);
    else askSignIn('');
  } else {
    load(simulate(), 'Simulated shift, no real people', 'Simulation');
  }
})();
