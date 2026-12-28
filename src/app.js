// Dashboard. Opened as a file it replays data in the browser; served by server.js it shows live data. What it offers
// depends on who is signed in: a control room, a supervisor on the move, a manager and a nurse need different things.
(function () {
  'use strict';
  const { Profiler, CFG, tiredness, tiredBand } = window.HeatModel;
  const { simulate, parseCsv } = window.HeatData;
  const { AlertLog, ACTIONS: ANSWERS, RIGHT, PATIENCE, aboutBody, areas, areaText, soundFor, toCsv } = window.HeatAlerts;
  const { icon, lamp, fill } = window.HeatIcons;
  const views = window.HeatViews, { LEVEL, byUrgency, fmt, span, el, badge, setLamp, keyedList, tile, chart } = views;
  const manage = window.HeatManage, trends = window.HeatTrends, records = window.HeatRecords, papers = window.HeatPapers;
  const { t, use: useWords } = window.HeatWords;
  const $ = id => document.getElementById(id);
  const all = selector => [...document.querySelectorAll(selector)];

  const help = () => state.site?.emergency || 'the mine emergency / medical team';
  // Each line is a phrase the site can have in its own language; {who} becomes whoever answers an emergency.
  const LINES = { silent: 3, found: 3, critical: 3, high: 3, nodata: 2, caution: 2, hotPlace: 2, normal: 1, off: 1 };
  const advice = what => Array.from({ length: LINES[what] }, (x, i) => t(`s.do.${what}.${i + 1}`, { who: help() }));
  const ADVICE = Object.fromEntries(Object.keys(LINES).map(what => [what, () => advice(what)]));
  const DRIVER = { core: 'Estimated core temperature', effort: 'How hard the heart is working', skin: 'Skin temperature' };
  const SA_BAND = {
    abnormal: 'abnormally hot (SA guideline)', hot: 'hot environment (SA guideline)',
    monitor: 'above SA monitoring level', below: 'below SA monitoring level',
  };
  const TIRED = { fine: 'rested, by the sleep rule', self: 'a little short of sleep', watch: 'keep an eye on them', stop: 'too tired to work safely' };
  // ---- who sees what ----

  const TITLES = { overview: 'Control room', glance: 'At a glance', alerts: 'Alerts', records: 'Health records', crew: 'Crew', shifts: 'Shifts', trends: 'Trends', setup: 'Set up', data: 'About', framed: 'Demo', paper: 'Paper to hand out' };
  const SEES = { // the first one opens by itself
    admin: ['overview', 'glance', 'alerts', 'crew', 'shifts', 'trends', 'setup', 'data'],
    supervisor: ['overview', 'glance', 'alerts', 'crew', 'shifts', 'trends', 'setup', 'data'],
    viewer: ['glance', 'overview', 'alerts', 'data'],
    medical: ['records', 'overview', 'glance', 'alerts', 'data'],
    manager: ['trends', 'data'],
    replay: ['overview', 'glance', 'alerts', 'data'],
  };
  const TABS = { medical: ['records', 'glance', 'overview', 'alerts'], manager: ['trends', 'data'], others: ['glance', 'overview', 'places', 'alerts'] }; // on a phone; the rest is under More
  const ROLE = { admin: 'this computer', supervisor: 'supervisor', viewer: 'looks only', medical: 'nurse or doctor', manager: 'manager' };
  // The demo shows the same server through the eyes of each of them. frame: a second page inside this one.
  const SIDES = [
    { key: 'worker', icon: 'helmet', label: 'Worker', frame: id => `phone.html#be=${encodeURIComponent(id)}`, title: 'The worker', who: true,
      text: 'Their own phone, in a pocket or on the helmet. It says how they are doing and what to do, one thing at a time, and never shows anybody else\'s readings. It works here as it would for them: press "I feel unwell", then look at the control room.' },
    { key: 'supervisor', icon: 'phone', label: 'Supervisor on the move', frame: () => 'index.html#side=supervisor', title: 'The supervisor on the move',
      text: 'The same picture as in the control room, on a phone. "Now" says whether anybody needs you. Answer an alert, enter a temperature or open a person from here.' },
    { key: 'room', icon: 'screen', label: 'Control room', view: 'overview' },
    { key: 'manager', icon: 'trend', label: 'Manager', as: 'manager', view: 'trends' },
    { key: 'medical', icon: 'record', label: 'Nurse or doctor', as: 'medical', view: 'records' },
    { key: 'setup', icon: 'setup', label: 'Setting it up', view: 'setup' },
  ];
  const LISTS = ['crew', 'zones', 'alert-list', 'glance-people', 'glance-places'];
  const LOST_MS = 8000; // without the server for this long is an alarm; restarting it takes less
  const DIM_MS = window.heatTest?.glanceDimMs ?? 60000; // a phone showing "At a glance" saves its battery when nobody has touched it for this long
  const PHONE = window.matchMedia('(max-width: 760px)');
  const narrow = () => PHONE.matches;

  const state = {
    live: false, workers: [], selected: null, minute: 0, minMinute: 0, timer: null, pace: 250,
    view: 'overview', pane: 'people', level: null, zone: '', query: '', range: 90, alertFilter: 'open',
    alerts: [], user: null, role: 'supervisor', as: null, token: null, expires: null, demo: false, framed: false,
    startMs: null, closed: -1, now: 0, clockSpeed: 1, following: true, looking: false, source: '', readings: {}, site: null,
    lostMs: null, // since when the server has not answered
    touchedMs: Date.now(),
  };
  const symptomsFrom = new Map(); // replay: worker id -> minute reported
  const acks = new Map(); // replay: alert id -> { by, minute, action, note }
  const pending = new Set(); // live requests in flight

  const store = {
    get: (s, k) => { try { return window[s].getItem(k); } catch { return null; } },
    set: (s, k, v) => { try { window[s].setItem(k, v); } catch { /* storage unavailable */ } },
    del: (s, k) => { try { window[s].removeItem(k); } catch { /* storage unavailable */ } },
  };

  // A real shift shows the time of day; replays and the fast demo count minutes.
  const timed = () => state.live && state.clockSpeed === 1;
  const when = m => (timed()
    ? new Date(state.startMs + m * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : `min ${m}`);
  const noAnswer = f => f.reasons.find(r => /^Not (moving|answering)/.test(r)); // to "Are you all right?"
  const adviceFor = f => ADVICE[noAnswer(f) ? (/with them$/.test(noAnswer(f)) ? 'found' : 'silent') : f.envOnly ? 'hotPlace' : f.level]();
  const EMPTY = {
    risk: null, ct: null, psi: null, drivers: [], missing: [], hr: null, skin: null, wbgt: null,
    wbgtLimit: null, rmssd: null, hrvDrop: null, wb: null, saBand: null, saBy: null, envOnly: false,
  };
  // Live minutes exist only while someone is watched: on duty, or in trouble before their first reading. Past ones arrive trimmed.
  function frameAt(w, m) {
    const latest = state.live && state.following;
    const here = w.frames.get(m);
    if (here && !(latest && !w.active)) return { ...EMPTY, ...here };
    const why = !latest ? 'Not monitored at this time' : w.duty === 'on' ? 'Connected. The first result comes within a minute.'
      : w.duty === 'done' ? `Signed off by ${w.offBy}` : 'Not started yet';
    return { ...EMPTY, t: m, level: 'off', reasons: [why] };
  }
  const current = () => state.workers.find(w => w.id === state.selected);
  const canAct = () => !state.live || state.role === 'supervisor' || state.role === 'admin';
  const watches = () => state.role !== 'manager'; // a manager sees what closed shifts add up to, not people
  const sees = () => SEES[state.live ? state.role : 'replay'];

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

  // One dialog for everything that should not happen by a slip of the hand.
  let onYes = null;
  function ask({ title, text, yes, no = 'Cancel' }, then) {
    onYes = then;
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yes;
    $('confirm-no').textContent = no;
    $('confirm').showModal();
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
      const frame = s ? model.push(Object.assign({}, s, { t: m })) : model.assess(m);
      frame.coreMeasured = s?.coreMeasured ?? null; // study data: shown for comparison, unseen by the model
      frames.set(m, frame);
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
    for (const id of LISTS) $(id).replaceChildren();
    $('scrub').min = first;
    $('scrub').max = end;
    $('mode').textContent = mode;
    $('mode').hidden = false;
    render();
  }

  function replayAlerts() {
    const log = new AlertLog();
    for (let m = state.minMinute; m <= state.minute; m++) {
      for (const w of state.workers) log.update(w.id, w.frames.get(m));
      for (const [id, a] of acks) if (a.minute === m) log.ack(id, a.by, m, a.action, a.note, a.right);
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
    }, state.pace);
    render();
  }
  function step(by) {
    stop();
    state.minute = Math.min(Number($('scrub').max), Math.max(state.minMinute, state.minute + by));
    render();
  }

  // ---- rendering ----

  const entries = () => state.workers.map(w => ({ worker: w, frame: frameAt(w, state.minute) }));
  const nameOf = w => `${w.name === w.id ? w.id : `${w.id} ${w.name}`}${w.practice ? ' (practice)' : ''}`;

  function filtered() {
    const q = state.query.trim().toLowerCase();
    return entries().filter(({ worker: w, frame: f }) =>
      (!state.level || f.level === state.level) && (!state.zone || w.zone === state.zone) &&
      (!q || `${w.id} ${w.name} ${w.zone}`.toLowerCase().includes(q)));
  }

  function select(id) {
    if (narrow()) return openWorker(id);
    state.selected = id;
    render();
    $('detail').scrollTop = 0;
  }

  function showZone(zone) {
    Object.assign(state, { zone, level: null, query: '' });
    $('search').value = '';
    show('overview', { pane: 'people' });
  }

  function renderKpis(list) {
    for (const button of all('#kpis button')) {
      const { level } = button.dataset, n = list.filter(e => e.frame.level === level).length;
      button.hidden = level === 'off' && !state.live;
      button.classList.toggle('none', !n);
      button.querySelector('b').textContent = n;
      button.setAttribute('aria-pressed', String(state.level === level));
    }
  }

  function renderZoneOptions() {
    const wanted = ['', ...[...new Set(state.workers.map(w => w.zone))].sort()];
    const picker = $('zone');
    // Rebuilding an open drop-down would close it, so only do it when the places change.
    if ([...picker.options].map(o => o.value).join('|') !== wanted.join('|')) {
      picker.replaceChildren(...wanted.map(z => el('option', { value: z }, z || 'Every place')));
    }
    if (!wanted.includes(state.zone)) state.zone = '';
    picker.value = state.zone;
  }

  // People not used to the heat yet, and how long they have been in it today.
  const KIND = { new: ['New to the heat', 'new to the heat'], back: ['Back from leave', 'back from leave'], unknown: ['Not known if used to the heat', ''] };
  function heatLine(w) {
    if (!state.live || !state.following || !w.plan) return null;
    const { kind, day, minutes } = w.plan, { hot, unknown } = w.heat;
    return `${KIND[kind][0]}, day ${day}${minutes == null ? '' : hot || !unknown ? `: ${span(hot)} of at most ${span(minutes)} in the heat today`
      : `: at most ${span(minutes)} in the heat today, but it is not counted while nobody measures the temperature in ${w.zone}`}. Keep a close eye on them.`;
  }

  // How rested they were when they started, from what they said about their sleep. It never changes the heat level.
  const tired = w => tiredness(w.sleep ?? w.profile ?? {}, state.minute);
  function tiredLine(w) {
    const t = tired(w), band = t && tiredBand(t.points), { hoursSlept, sleptBefore } = w.sleep ?? w.profile ?? {};
    if (!['watch', 'stop'].includes(band)) return null;
    return [band === 'stop' ? 'Too tired to work safely:' : 'Tired:', [`slept ${hoursSlept} h in the 24 hours before work`, sleptBefore == null ? '' : `${sleptBefore} h the day before`,
      t.awake == null ? '' : `awake for ${Math.round(t.awake)} h now`].filter(Boolean).join(', ') + '.', band === 'stop' ? 'Let someone take over from them.' : 'Keep an eye on them.'].join(' ');
  }

  // What their protective gear weighs on them.
  function kitLine(w) {
    const k = views.kitOf(w);
    if (!k?.text) return null;
    const suit = !k.add ? '' : k.noLimit ? 'Wears a fully closed suit. No heat limit covers it: follow the site procedure.' : `Wears ${k.wears}. Sweat dries less well, so it counts as ${k.add} °C hotter there.`;
    return !k.kg ? suit : `${suit} Wears ${k.kg} kg of gear, ${Math.round(100 * k.share)}% of ${k.assumed ? 'an assumed body weight' : 'their body weight'}. That makes the work about ${Math.round(100 * k.more)}% heavier. The heat limit and the times to work and rest count it.`.trim();
  }
  // What the guideline says about giving them the work they are doing. It changes no level.
  const fitLines = w => (state.following ? w.fit?.flags ?? [] : []);

  // The last time they were asked if they are all right, and what came of it.
  const unheard = check => Boolean(check) && (!check.said || ['silent', 'helped'].includes(check.said)); // nobody knows yet how they are
  const CHECKED = { silent: 'No answer since', helped: 'Someone who found them pressed the button on their phone at', fine: 'They answered that they are fine at', unwell: 'They answered that they feel unwell at' };
  function checkLine({ check: c }) {
    if (!c || !state.following) return null;
    if (!c.said) return `${c.by} asked at ${when(c.since)} if they are all right. No answer yet. After 3 minutes without one the alarm goes.`;
    return unheard(c) || state.now - c.at < 15 ? `${CHECKED[c.said]} ${when(c.at)}.` : null;
  }

  // Has a cooling break done its work? Readings can speak against going back, never for it.
  function coolingLine({ cooling: c }) {
    if (!c || !state.following) return null;
    if (c.ready === false) return `Not recovered yet: ${c.against.join(', ')}.`;
    return `${c.ready ? 'No reading speaks against going back' : 'Without a heart rate nobody can tell if they have recovered'}. Check them face to face before you send them back.`;
  }

  const summary = (w, f) => (f.level === 'off' ? (w.duty === 'done' ? 'signed off' : w.duty === 'on' ? 'just connected' : 'not started')
    : noAnswer(f) ? 'no answer' : f.reasons.includes('Symptoms reported') ? 'symptoms reported'
      : state.following && w.check && !w.check.said ? 'asked, no answer yet' : w.cooling ? 'cooling down'
      : f.envOnly ? 'hot place' : f.risk == null ? 'no heart rate' : f.level === 'caution' && w.heat?.over ? 'enough heat for today'
        : state.live && w.plan ? KIND[w.plan.kind][1] : '');

  function renderCrew() {
    const list = filtered().sort(byUrgency), cut = [state.level && LEVEL[state.level].label, state.zone, state.query.trim() && `"${state.query.trim()}"`].filter(Boolean);
    views.people($('crew'), list, { selected: state.selected, onSelect: select, nameOf, stateOf: summary });
    $('filtered').hidden = !cut.length;
    $('filtered-text').textContent = `${list.length} of ${state.workers.length}: ${cut.join(', ')}`;
    $('crew-empty').hidden = list.length > 0 || !state.workers.length;
  }

  function phoneLine(w) {
    if (!state.live || w.duty !== 'on') return null;
    const parts = [`On duty since ${when(w.dutyAt)}`];
    if (w.cooling) parts.push(`cooling break since ${when(w.cooling.since)}`);
    if (w.battery?.phone != null) parts.push(`phone battery ${w.battery.phone}%`);
    if (w.battery?.strap != null) parts.push(`strap battery ${w.battery.strap}%`);
    return parts.join(', ') + (w.moves === false && state.site?.stillMin ? '. Their phone cannot tell when they stop moving' : '');
  }

  // ---- help from workmates ----

  const SAID = { going: 'is on the way', there: 'is with them', cannot: 'cannot go' };
  const named = id => [id, ...state.workers.filter(w => w.id === id && w.name !== id).map(w => w.name)].join(' ');
  const found = w => w.check?.said === 'helped'; // someone there pressed the button on their phone
  function helpLines({ help, ...w }) {
    if (!help) return [];
    const silent = help.asked.filter(id => !help.answers.some(a => a.id === id));
    return [...help.answers.map(a => `${named(a.id)} ${SAID[a.answer]} (${when(a.m)}).`),
      silent.length ? `Asked, no answer yet: ${silent.map(named).join(', ')}.` : '',
      silent.length || found(w) || help.answers.some(a => a.answer !== 'cannot') ? '' : 'No workmate nearby can be asked by phone. Send someone.'].filter(Boolean);
  }
  // The same in one sentence, for the banner.
  function helpShort({ help, ...w }) {
    if (!help || found(w)) return '';
    const who = answer => help.answers.filter(a => a.answer === answer).map(a => a.id).join(' and ');
    return who('there') ? `${who('there')} with them. ` : who('going') ? `${who('going')} on the way. `
      : help.asked.some(id => !help.answers.some(a => a.id === id)) ? 'Workmates asked, no answer yet. ' : 'No workmate nearby can be asked: send someone. ';
  }

  const openAlert = id => state.alerts.filter(a => a.workerId === id && a.ackBy == null).sort((a, b) => b.rank - a.rank || b.minute - a.minute)[0];

  function renderDetail() {
    const w = current();
    const f = frameAt(w, state.minute);
    if (state.live && (state.range > 90 || w.outdated)) loadHistory(w);
    const earliest = state.live && w.fullHistory && w.frames.size ? Math.min(...w.frames.keys()) : state.minMinute;
    const start = Math.max(Math.min(earliest, state.minute), state.minute - state.range);
    const history = [];
    for (let m = start; m <= state.minute; m++) history.push(frameAt(w, m));
    const pick = key => history.map(h => ({ t: h.t, y: h[key] ?? null, late: h.late }));
    const reported = state.live ? w.symptoms : symptomsFrom.has(w.id);

    $('head').className = `card person lvl-${f.level}`;
    $('head-top').replaceChildren(...[
      el('div', { class: 'who-now' }, lamp(f.level), el('div', {}, el('h2', {}, [w.id, w.name === w.id ? '' : w.name].filter(Boolean).join(' · ')),
        el('p', {}, el('strong', {}, LEVEL[f.level].label), w.zone === '-' ? '' : `, ${w.zone}`))),
      phoneLine(w) ? el('p', { class: 'muted' }, phoneLine(w)) : null,
      w.note ? el('p', { class: 'muted' }, w.note) : null,
      heatLine(w) ? el('p', { class: w.heat.over ? '' : 'muted' }, heatLine(w)) : null,
      tiredLine(w) ? el('p', {}, tiredLine(w)) : null,
      kitLine(w) ? el('p', { class: 'muted' }, kitLine(w)) : null,
      ...fitLines(w).map(f => el('p', { class: f.stop ? 'field-error' : 'muted' }, f.text)),
    ].filter(Boolean));
    const mates = state.following ? helpLines(w) : [];
    $('head-body').replaceChildren(...[
      ...[checkLine(w), coolingLine(w)].map(line => line && el('p', { class: 'now' }, line)),
      mates.length ? el('div', { class: 'mates' }, el('h3', {}, 'Help from workmates'), ...mates.map(line => el('p', {}, line))) : null,
      f.reasons.length ? el('h3', {}, 'Why') : null,
      f.reasons.length ? el('ul', {}, ...f.reasons.map(r => el('li', {}, r))) : el('p', {}, 'No limit is crossed.'),
      f.missing.length ? el('p', { class: 'muted' }, `Not measured: ${f.missing.join(', ')}`) : null,
    ].filter(Boolean));
    $('actions').replaceChildren(el('h3', {}, 'Do this now (site procedure comes first)'),
      el('ul', {}, ...adviceFor(f).map(a => el('li', {}, a))));
    const button = (id, text, off = false) => {
      $(id).querySelector('span').textContent = text;
      $(id).disabled = off || !canAct() || pending.has(`${id}:${w.id}`);
      $(id).title = canAct() ? '' : 'You can look only.';
    };
    // Always there, so that the other buttons stay where they are when an alert comes or goes.
    const alert = openAlert(w.id);
    button('respond', alert ? 'Answer the alert' : 'No open alert', !alert || (state.live && !state.following));
    button('symptoms', reported ? 'Withdraw symptom report' : 'Report symptoms');
    if (canAct() && !reported) $('symptoms').title = 'Dizzy, nausea, cramps, confusion';
    $('symptoms').className = reported ? '' : 'danger';
    button('cooling', w.cooling ? 'Back from cooling break' : 'Start a cooling break');
    button('signoff', 'Sign off');
    button('mates', w.help ? 'Stop asking workmates' : 'Ask workmates to help');
    button('check', unheard(w.check) ? 'They have been reached' : 'Ask if they are all right');
    $('cooling').hidden = $('signoff').hidden = $('check').hidden = !state.live || !w.active;
    $('mates').hidden = $('signoff').hidden || !state.site?.workmates;
    $('see-phone').hidden = !state.live || !canAct();

    const rested = tired(w), worse = (value, limits) => limits.findLast(([from]) => value != null && value >= from)?.[1] ?? null;
    $('tiles').replaceChildren(...[
      tile({ label: 'Heat risk', value: f.risk == null ? '–' : `${f.risk}%`, sub: `of overheating within ${CFG.riskHorizonMin} min. High from ${CFG.riskHigh}%`,
        gauge: { value: f.risk, lo: 0, hi: 100, marks: [CFG.riskHigh], level: worse(f.risk, [[CFG.riskCaution, 'caution'], [CFG.riskHigh, 'high'], [CFG.riskCritical, 'critical']]) } }),
      tile({ label: 'Core temperature', value: f.ct == null ? '–' : `${fmt(f.ct)} °C`, sub: `estimated from heart rate, not measured. Act at ${CFG.coreCritical}`,
        gauge: { value: f.ct, lo: 36.5, hi: 40, marks: [CFG.coreCritical], level: worse(f.ct, [[CFG.coreCritical, 'high']]) } }),
      f.coreSensor == null ? null : tile({ label: 'Core sensor', value: `${fmt(f.coreSensor)} °C`, sub: 'worn sensor; can raise an alert, never lower it' }),
      f.coreMeasured == null ? null : tile({ label: 'Core measured', value: `${fmt(f.coreMeasured)} °C`, sub: 'study reference, unseen by the model' }),
      tile({ label: 'Heart rate', value: f.hr == null ? '–' : fmt(f.hr, 0), sub: f.effort == null ? 'beats per minute' : `beats per minute, ${Math.round(f.effort * 100)}% of the way from rest to maximum`,
        gauge: { value: f.effort, lo: 0, hi: 1 } }),
      tile({ label: 'Strain on the body', value: fmt(f.psi), sub: `PSI, from 0 to 10. Critical from ${CFG.psiCritical}`,
        gauge: { value: f.psi, lo: 0, hi: 10, marks: [CFG.psiCritical], level: worse(f.psi, [[CFG.psiCritical, 'critical']]) } }),
      tile({ label: 'Tiredness', value: rested ? `${rested.points} points` : '–', sub: rested ? `${TIRED[tiredBand(rested.points)]}${rested.known ? '' : ' (not all is known)'}` : 'nothing known about their sleep',
        gauge: { value: rested?.points, lo: 0, hi: 14, marks: [5, 9], level: worse(rested?.points, [[5, 'caution'], [9, 'high']]) } }),
      tile({ label: 'Wet bulb there', value: f.wb == null ? '–' : `${fmt(f.wb)} °C`, sub: f.saBand ? SA_BAND[f.saBand] + (f.saBy ? `: ${f.saBy}` : '') : 'no reading for this place',
        gauge: { value: f.wb, lo: 20, hi: 36, marks: [27.5, 32.5], level: { hot: 'caution', abnormal: 'critical' }[f.saBand] ?? null } }),
      tile({ label: 'Heart rhythm (HRV)', value: f.rmssd == null ? '–' : `${fmt(f.rmssd, 0)} ms`, sub: f.hrvDrop == null ? 'needs beat intervals' : `${Math.round(f.hrvDrop * 100)}% below baseline` }),
    ].filter(Boolean));

    const make = o => chart(Object.assign({ start, now: state.minute, when, width: views.chartWidth($('charts')) }, o));
    views.replaceCharts($('charts'), [
      views.levelStrip({ history, when }),
      make({ id: 'risk', title: `Heat risk (%), next ${CFG.riskHorizonMin} min`, series: pick('risk'), digits: 0, domain: [0, 100],
        threshold: { value: CFG.riskHigh, label: `High ${CFG.riskHigh}%` } }),
      make({ id: 'core', title: 'Estimated core temperature (°C)', series: pick('ct'),
        compare: [{ series: pick('coreMeasured'), label: 'Measured in study', kind: 'measured' },
          { series: pick('coreSensor'), label: 'Core sensor', kind: 'sensor' }],
        threshold: { value: CFG.coreCritical, label: `act at ${CFG.coreCritical}` } }),
      make({ id: 'hr', title: 'Heart rate (beats per minute)', series: pick('hr'), digits: 0 }),
      make({ id: 'skin', title: 'Skin temperature (°C)', series: pick('skin') }),
      make({ id: 'wbgt', title: 'Heat of the place, WBGT (°C)', series: pick('wbgt'),
        threshold: { value: f.wbgtLimit, label: `limit ${fmt(f.wbgtLimit)} (1 h mean)` } }),
      make({ id: 'rmssd', title: 'Heart rhythm, 5-min RMSSD (ms)', series: pick('rmssd'), digits: 0 }),
    ]);

    $('drivers').replaceChildren(el('h2', {}, 'What drives the risk'),
      ...(f.drivers.length ? f.drivers.map(d => {
        const bar = el('span', { class: 'fill' });
        bar.style.width = `${(d.share ?? 0) * 100}%`;
        return el('div', { class: 'driver' }, el('span', {}, DRIVER[d.key]), el('div', { class: 'track' }, bar),
          el('span', {}, d.share == null ? 'not used' : `${Math.round(d.share * 100)}%`));
      }) : [el('p', { class: 'muted' }, f.risk == null ? 'No risk without heart rate.' : 'This is kept for the latest minute only.')]));

    if (!$('table').open) return;
    const cols = ['When', 'Heart rate', 'RMSSD', 'Skin °C', 'WBGT °C', 'Core est.', 'Risk %', 'Level'];
    $('table').querySelector('div').replaceChildren(el('table', {},
      el('thead', {}, el('tr', {}, ...cols.map(c => el('th', {}, c)))),
      el('tbody', {}, ...history.slice(-30).reverse().map(h => el('tr', {},
        ...[when(h.t), fmt(h.hr, 0), fmt(h.rmssd, 0), fmt(h.skin), fmt(h.wbgt), fmt(h.ct), h.risk ?? '–',
          LEVEL[h.level].label + (h.late ? ' (readings came later)' : '')].map(v => el('td', {}, String(v))))))));
  }

  // Several people in trouble at once in one place, at the minute shown.
  const troubled = list => areas(list.filter(e => e.frame.level !== 'off').map(({ worker: w, frame: f }) => ({ id: w.id, zone: w.zone, practice: w.practice, level: f.level, envOnly: f.envOnly, lostOnly: f.lostOnly })));

  // ---- at a glance: does anybody need me now? ----

  const calm = f => ['caution', 'normal', 'off'].includes(f.level);
  const watched = (on, count) => `${on.length} ${on.length === 1 ? 'person is' : 'people are'} being watched.${count ? ` ${count} at Caution: see that they rest and drink.` : ''}`;

  function renderGlance(list, bad) {
    const need = list.map(e => ({ ...e, alert: openAlert(e.worker.id) })).filter(e => e.alert || !calm(e.frame))
      .sort((a, b) => Boolean(a.worker.practice) - Boolean(b.worker.practice) || byUrgency(a, b));
    const real = need.filter(e => !e.worker.practice), who = real.length ? real : need;
    const on = list.filter(e => e.frame.level !== 'off');
    const say = (level, title, text) => {
      $('glance-lamp').className = `glance-lamp lvl-${level}`;
      setLamp($('glance-icon'), level);
      $('glance-title').textContent = title;
      $('glance-text').textContent = text;
    };
    if (lost()) say('nodata', 'CONNECTION LOST', 'What you see is out of date. Check on people by radio.');
    else if (bad.length) say('critical', `WHOLE AREA: ${bad.map(b => b.zone).join(', ')}`, bad.map(areaText).join(' '));
    else if (who.length) say(calm(who[0].frame) ? 'high' : who[0].frame.level, `${who.length} ${who.length === 1 ? 'person needs' : 'people need'} someone${real.length ? '' : ' (practice)'}`, 'The most urgent comes first.');
    else if (on.length) say('normal', 'No alarm', watched(on, on.filter(e => e.frame.level === 'caution').length));
    else say('off', t('s.nobody'), t('s.appear'));
    views.glance($('glance-people'), need.map(({ worker: w, frame: f, alert }) => {
      const done = state.alerts.findLast(a => a.workerId === w.id && a.ackBy != null);
      return { id: w.id, name: nameOf(w), level: f.level, zone: w.zone, canAnswer: Boolean(alert) && canAct(),
        why: calm(f) ? `Alert at ${when(alert.minute)}: ${alertText(alert)}` : f.reasons.filter(r => !/^PRACTICE/.test(r)).slice(0, 2).join('. '),
        note: [w.cooling ? `Cooling break since ${when(w.cooling.since)}.` : '', helpShort(w), alert ? `Not answered${waited(alert) < 1 ? '' : ` for ${waited(alert)} min`}${overdue(alert) ? ': too long' : ''}.`
          : done ? `${ANSWERS[done.action] ?? 'Acknowledged'} by ${done.ackBy}, ${when(done.ackMinute)}.` : ''].filter(Boolean).join(' '), late: Boolean(alert) && overdue(alert) };
    }), { onOpen: openWorker, onAnswer: id => openAnswer(openAlert(id)) });
    views.placeCards($('glance-places'), list, { names: state.site?.zones, readings: state.following ? state.readings : {} });
    $('glance-counts').replaceChildren(...Object.keys(LEVEL).filter(level => list.some(e => e.frame.level === level))
      .map(level => el('span', {}, badge(level), ` ${list.filter(e => e.frame.level === level).length}`)));
    // A phone in the hand saves its battery; whatever happens wakes it again. A screen on the wall stays bright.
    const quiet = !need.length && !bad.length && !lost();
    $('glance-dim').hidden = !(narrow() && quiet && Date.now() - state.touchedMs > DIM_MS);
    $('glance-dim-text').textContent = $('glance-title').textContent;
  }

  function openWorker(id) {
    Object.assign(state, { level: null, zone: '', query: '', selected: id });
    $('search').value = '';
    show('overview', { pane: 'person' });
    $('detail').scrollTop = 0;
  }

  // ---- alerts ----

  const waited = a => Math.max(0, (state.live ? state.now : state.minute) - a.minute);
  const overdue = a => a.ackBy == null && waited(a) >= PATIENCE[a.level];
  const alertText = a => (a.from == null ? a.reasons
    : `Learned late. While out of contact, ${when(a.from)} to ${when(a.to)}: ${a.reasons}`);

  function renderAlerts(list, bad) {
    if (!state.live) state.alerts = replayAlerts();
    const open = state.alerts.filter(a => a.ackBy == null);
    $('nav-count').textContent = open.length;
    $('nav-count').hidden = !open.length;
    const urgent = open.filter(a => a.level === 'critical' || a.level === 'high');
    document.title = `${state.lostMs ? 'CONNECTION LOST ' : urgent.length ? `(${urgent.length}) ` : ''}Heat Watch`;
    renderPriority(list, open, urgent, bad);
    if (state.view !== 'alerts') return;

    const wanted = { open, done: state.alerts.filter(a => a.ackBy != null), all: state.alerts }[state.alertFilter];
    // One answer covers that person's lesser lines, so their lines belong together, under the worst of them.
    // Otherwise a person who went from a lost signal to Critical is read three times in three places.
    const worstOpen = new Map();
    for (const a of wanted) {
      if (a.ackBy != null) continue;
      worstOpen.set(a.workerId, Math.min(worstOpen.get(a.workerId) ?? Infinity, LEVEL[a.level].order));
    }
    const urgency = a => (a.ackBy == null ? worstOpen.get(a.workerId) : LEVEL[a.level].order);
    const sorted = [...wanted].sort((a, b) =>
      (a.ackBy != null) - (b.ackBy != null) || urgency(a) - urgency(b)
      || (a.workerId < b.workerId ? -1 : a.workerId > b.workerId ? 1 : 0)
      || LEVEL[a.level].order - LEVEL[b.level].order || b.minute - a.minute);
    const people = new Map(state.workers.map(w => [w.id, w]));
    keyedList($('alert-list'), sorted, a => a.id,
      a => el('li', {}, lamp(a.level),
        el('div', {}, el('button', { type: 'button', class: 'link', 'data-test': 'alert-open', onclick: () => openWorker(a.workerId) },
          [people.has(a.workerId) ? nameOf(people.get(a.workerId)) : a.workerId, people.get(a.workerId)?.zone].filter(z => z && z !== '-').join(', ')),
        el('p', { class: 'muted' }, `${LEVEL[a.level].label} at ${when(a.minute)}`), el('p', {}, alertText(a)), el('p', { class: 'wait' })),
        el('div', { class: 'outcome' })),
      (li, a) => {
        li.className = `lvl-${a.level}${a.ackBy == null ? ' waiting' : ''}`;
        li.querySelector('.wait').textContent = a.ackBy != null || waited(a) < 1 ? '' : `Waiting ${waited(a)} min${overdue(a) ? ': overdue' : ''}`;
        const cell = li.querySelector('.outcome');
        const key = a.ackBy != null ? `done:${a.ackBy}` : `open:${canAct()}:${pending.has(`ack:${a.id}`)}`;
        if (cell.dataset.state === key) return;
        cell.dataset.state = key;
        if (a.ackBy != null) {
          cell.replaceChildren(el('span', { class: 'muted' },
            `${[`${ANSWERS[a.action] ?? 'Acknowledged'} by ${a.ackBy}, ${when(a.ackMinute)}`, a.note].filter(Boolean).join(': ')}. ${RIGHT[a.right] ?? ''}`));
          return;
        }
        const button = el('button', { type: 'button', class: 'primary', 'data-test': 'ack', onclick: () => openAnswer(a) }, 'Answer');
        button.disabled = !canAct() || pending.has(`ack:${a.id}`);
        cell.replaceChildren(button);
      });
    $('alert-empty').textContent = sorted.length ? ''
      : { open: 'No alerts are waiting.', done: 'Nothing has been answered yet.', all: 'No alerts so far.' }[state.alertFilter];
    for (const b of all('[data-alerts]')) b.setAttribute('aria-pressed', String(b.dataset.alerts === state.alertFilter));
    $('export').disabled = !state.alerts.length;
  }

  // The one thing to do next, always in the same place. A wide screen has it when all is well too: if it only came with an
  // alarm, it would push the page down under somebody's finger.
  function renderPriority(list, open, urgent, bad) {
    const area = watches() ? bad.map(areaText).join(' ') : '', roomy = !narrow();
    $('area').hidden = !area || state.view === 'glance';
    if ($('area').textContent !== area) $('area').textContent = area; // a screen reader says every change
    const worst = list.filter(e => e.frame.level === 'critical' || e.frame.level === 'high').sort(byUrgency)[0];
    const late = urgent.filter(overdue), on = list.filter(e => e.frame.level !== 'off'), quiet = !worst && !urgent.length;
    const small = narrow(), onScreen = small && state.view === 'overview' && state.pane === 'person' && worst?.worker.id === state.selected && urgent.every(a => a.workerId === state.selected);
    $('urgent').hidden = !watches() || !list.length || onScreen || ['alerts', 'glance', 'framed'].includes(state.view) || (quiet && !roomy);
    const level = worst?.frame.level ?? (urgent.length ? urgent[0].level : on.length ? 'normal' : 'off');
    $('urgent').className = `strip urgent lvl-${level}${late.length ? ' overdue' : ''}`;
    setLamp($('urgent-lamp'), level);
    $('urgent-action').textContent = worst
      ? `${worst.worker.practice ? 'PRACTICE: ' : ''}${worst.worker.id} ${LEVEL[worst.frame.level].label}, ${worst.worker.zone}${small ? '' : `: ${adviceFor(worst.frame)[0]}`}`
      : urgent.length ? t('s.openalerts') : on.length ? t('s.noalarm') : t('s.nobody');
    const lostSignals = open.length - urgent.length;
    $('urgent-text').textContent = (worst ? helpShort(worst.worker) : '') + (urgent.length
      ? `${urgent.length} High or Critical alert${urgent.length === 1 ? '' : 's'} not answered${late.length ? `, waiting up to ${Math.max(...late.map(waited))} min` : ''}`
      : worst ? 'All alerts answered' : [on.length ? watched(on, on.filter(e => e.frame.level === 'caution').length) : t('s.appear'),
        lostSignals ? `${lostSignals} lost signal${lostSignals === 1 ? '' : 's'} not answered.` : ''].filter(Boolean).join(' '));
    if (small && urgent.length) $('urgent-text').textContent = `${urgent.length === 1 ? 'Not answered' : `${urgent.length} not answered`}${late.length ? `, waiting up to ${Math.max(...late.map(waited))} min` : ''}`;
    $('urgent-go').hidden = !open.length || (small && Boolean(worst));
    $('urgent-open').hidden = !worst;
    if (worst) {
      $('urgent-open').textContent = small ? 'Open' : `Open ${worst.worker.id}`;
      $('urgent-open').dataset.worker = worst.worker.id;
    }
  }

  let answering = null, right = null;
  function chooseRight(value) {
    right = value;
    for (const b of all('[data-right]')) b.setAttribute('aria-pressed', String(b.dataset.right === String(value)));
  }
  function openAnswer(a) {
    answering = a;
    chooseRight(null);
    $('right-field').hidden = !aboutBody(a);
    $('answer-title').textContent = `Alert for ${a.workerId}`;
    $('answer-note').value = '';
    $('who-error').textContent = '';
    $('answer').showModal();
  }

  function answer(action) {
    const by = state.user || $('who').value.trim();
    if (!by) {
      $('who-error').textContent = 'Enter your name first, so the record shows who acted.';
      $('who').focus();
      return;
    }
    const { id } = answering, note = $('answer-note').value.trim();
    $('answer').close();
    if (state.live) return post(`ack:${id}`, 'ack', { id, by, action, note, right }, 'Answer recorded');
    acks.set(id, { by, minute: state.minute, action, note, right });
    render();
    toast('Answer recorded');
  }

  // ---- the page as a whole ----

  function renderTimeline() {
    const past = state.live && !state.following;
    $('timeline').hidden = !(state.live ? state.looking && ['overview', 'alerts'].includes(state.view) : ['overview', 'alerts', 'glance'].includes(state.view)) || !state.workers.length;
    $('timeline').classList.toggle('past', past);
    $('scrub').value = state.minute;
    $('clock-label').textContent = past ? 'Looking at the past:' : timed() ? 'Showing' : 'Shift minute';
    $('clock').textContent = timed() ? when(state.minute) : state.minute;
    $('back').disabled = state.minute <= state.minMinute;
    $('fwd').disabled = state.minute >= Number($('scrub').max);
    $('golive').hidden = !state.live;
    $('lookback').hidden = !state.live || !watches() || !state.workers.length || !['overview', 'alerts'].includes(state.view);
    $('lookback').setAttribute('aria-pressed', String(state.looking));
    $('source').textContent = !watches() ? 'Closed shifts and places, without names' : past ? 'Viewing the past, not live' : state.source;
    $('time').textContent = !state.live || !watches() ? '' : timed() ? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : `Minute ${state.now}`;
  }

  function lookBack(on) {
    state.looking = on;
    if (!on) Object.assign(state, { following: true, minute: Number($('scrub').max) });
    render();
  }

  // ---- the language of this screen ----
  // One language per computer, kept here, so a control room reads its own. What nobody has filled in
  // stays English, phrase by phrase. Reasons put together from readings stay English in any case.
  async function chooseScreen(name) {
    try {
      const words = name ? (await call(`words?language=${encodeURIComponent(name)}`)).words : null;
      useWords(words);
      store.set('localStorage', 'heat-screen-language', name);
    } catch {
      useWords(null); // the language has gone: English rather than a half-translated screen
      store.del('localStorage', 'heat-screen-language');
    }
    renderScreenLanguages();
    render();
  }

  function renderScreenLanguages() {
    const names = state.site?.languages ?? [], box = $('screen-language');
    const wanted = store.get('localStorage', 'heat-screen-language') ?? '';
    box.hidden = !names.length;
    if (!names.length) return;
    const options = ['', ...names];
    if (box.options.length !== options.length || options.some((n, i) => box.options[i].value !== n)) {
      box.replaceChildren(...options.map(n => Object.assign(document.createElement('option'), { value: n, textContent: n || 'English' })));
    }
    box.value = names.includes(wanted) ? wanted : '';
    if (box.value !== wanted) { // it was removed while this screen was open: back to English
      store.del('localStorage', 'heat-screen-language');
      useWords(null);
    }
  }

  function render() {
    renderScreenLanguages();
    renderTimeline();
    const has = state.workers.length > 0;
    if (has && !current()) state.selected = [...entries()].sort(byUrgency)[0].worker.id;
    const list = entries(), bad = troubled(list);
    renderAlerts(list, bad);
    if (['crew', 'setup', 'shifts'].includes(state.view)) manage.refresh(state.view);
    if (state.view === 'glance') renderGlance(list, bad);
    if (state.view !== 'overview') return;
    $('welcome').hidden = !state.live || has || !state.site;
    $('welcome-go').hidden = !canAct();
    for (const id of ['places', 'people', 'detail']) $(id).hidden = !has;
    if (!has) return;
    renderZoneOptions();
    renderKpis(list);
    for (const b of all('[data-range]')) b.setAttribute('aria-pressed', String(Number(b.dataset.range) === state.range));
    views.places($('zones'), list, {
      selected: state.selected, onSelect: select, onMore: showZone, when,
      names: state.site?.zones, readings: state.following ? state.readings : {}, work: state.site?.work, bad: bad.map(b => b.zone),
      onReading: state.live && canAct() && state.following ? manage.openReading : null,
    });
    renderCrew();
    if (!narrow() || state.pane === 'person') renderDetail();
  }

  // The first page somebody needs: a phone starts with "does anybody need me?", an empty site with what is still to be done.
  function home() {
    if (canAct() && state.site && !state.site.crew && !state.workers.length) return state.role === 'admin' ? 'setup' : 'crew';
    return narrow() && sees()[0] === 'overview' ? 'glance' : sees()[0];
  }

  // The buttons at the side, or at the bottom of a phone, for whoever is signed in.
  function arrange() {
    const nav = document.querySelector('.rail'), mine = sees(), tabs = narrow() ? TABS[state.role] ?? TABS.others : mine;
    nav.querySelectorAll('button').forEach(b => { b.hidden = true; });
    for (const name of narrow() ? [...tabs, 'more'] : tabs) {
      $(`nav-${name}`).hidden = false;
      nav.append($(`nav-${name}`));
    }
    const look = el('button', { type: 'button', id: 'more-lookback', 'data-icon': 'history', onclick: () => { $('more').close(); show('overview'); lookBack(true); } }, 'Look back');
    look.hidden = !narrow() || !state.live || !watches();
    $('more-views').replaceChildren(...mine.filter(v => !tabs.includes(v)).map(v => {
      const b = el('button', { type: 'button', 'data-more': v, onclick: () => { $('more').close(); show(v); } }, TITLES[v]);
      b.prepend(icon({ overview: 'screen', glance: 'lamp', alerts: 'bell', crew: 'helmet', shifts: 'shifts', trends: 'trend', setup: 'setup', data: 'info' }[v]));
      return b;
    }), look);
    fill($('more-views'));
  }

  // Opens a view. The back button of a phone or browser goes back to the one before. fresh: false only arranges it again,
  // so that an open report, or codes that are shown once, stay when a phone is turned or a page is printed.
  function show(view, { pane = state.pane, push = true, fresh = true, paper } = {}) {
    const inner = view === 'framed' || (view === 'paper' && sees().includes('crew')); // opened from another view
    if (!inner && !sees().includes(view)) view = sees()[0];
    const moved = view !== state.view || pane !== state.pane;
    Object.assign(state, { view, pane });
    if (push && moved) history.pushState({ view, pane, selected: state.selected, inner: true }, '');
    else history.replaceState({ ...history.state, view, pane, selected: state.selected }, '');
    for (const b of all('.rail [data-view]')) {
      const here = b.dataset.view === view && (!b.dataset.pane || pane === b.dataset.pane) && !(narrow() && b.id === 'nav-overview' && pane === 'places');
      if (here) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    for (const name of Object.keys(TITLES)) $(`view-${name}`).hidden = name !== view;
    $('main').dataset.view = view;
    $('view-overview').dataset.pane = pane;
    for (const b of all('.panes button')) b.setAttribute('aria-pressed', String((b.dataset.pane === 'places') === (pane === 'places')));
    const one = view === 'overview' && narrow() && pane === 'person';
    $('up').hidden = !one && view !== 'paper';
    $('view-title').textContent = !narrow() || view !== 'overview' ? TITLES[view] : one ? 'Person' : pane === 'places' ? 'Places' : 'People';
    if (view === 'glance' && state.live) Object.assign(state, { looking: false, following: true, minute: Number($('scrub').max) }); // it always shows the present
    if (moved) {
      $('main').scrollTop = 0;
      window.scrollTo(0, 0);
    }
    if (fresh) {
      if (['crew', 'setup', 'shifts'].includes(view)) manage.open(view);
      if (view === 'trends') trends.open();
      if (view === 'records') records.open();
      if (view === 'paper') papers.open(paper);
    }
    render();
  }

  // ---- actions ----

  function setSymptoms(w, on) {
    const done = on ? `Symptoms reported for ${w.id}` : `Report withdrawn for ${w.id}`;
    if (state.live) return post(`symptoms:${w.id}`, 'symptoms', { worker_id: w.id, on }, done);
    if (on) symptomsFrom.set(w.id, state.minute);
    else symptomsFrom.delete(w.id);
    w.frames = replay(w, state.minMinute, Number($('scrub').max));
    render();
    toast(done);
  }

  function signOff(w) {
    const f = frameAt(w, state.minute);
    const risky = f.level === 'high' || f.level === 'critical';
    ask({
      title: `Sign off ${w.id}?`, yes: 'Sign off',
      text: risky ? `Their last level was ${LEVEL[f.level].label}. Only sign them off once they are out of the heat and someone is with them.`
        : 'Do this when they have left the heat and are safe. Lost-signal alerts for them stop.',
    }, () => post(`signoff:${w.id}`, 'duty', { worker_id: w.id, on: false }, `${w.id} signed off`));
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

  const api = (action, options = {}) => fetch(`/api/${action}`, Object.assign({
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', ...(state.as ? { 'X-Heat-As': state.as } : {}) },
  }, options));

  // One request; throws an Error with a readable message unless it worked. A signed-in person's name is
  // added by the server; on the shared computer it is the name last typed when answering an alert.
  async function call(action, body) {
    const by = $('who').value.trim() || undefined;
    const res = await api(action, body === undefined ? {} : { method: 'POST', body: JSON.stringify({ by, ...body }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.errors?.[0]?.error || `server replied ${res.status}`);
    return data;
  }

  // For actions about a worker: shows progress, success, and a failure that cannot be missed.
  async function post(key, action, body, done) {
    if (pending.has(key)) return null;
    pending.add(key);
    render();
    try {
      const out = await call(action, body);
      showError('');
      toast(done);
      await refresh();
      return out;
    } catch (err) {
      showError(`NOT SAVED: ${err.message}. Try again and act on the worker directly.`);
      return null;
    } finally {
      pending.delete(key);
      render();
    }
  }

  class AuthError extends Error {}

  // The server's thresholds are the ones in force; keep labels and charts in step.
  function showLimits(limits) {
    Object.assign(CFG, limits.values);
    all('[data-limit]').forEach(n => { n.textContent = CFG[n.dataset.limit]; });
    $('approval').textContent = limits.approvedBy
      ? `Thresholds approved by ${limits.approvedBy} on ${limits.approvedOn}.`
      : 'Built-in thresholds. Not medically approved.';
  }

  // The first load carries recent minutes only; fetch a worker's whole shift when asked for, and again
  // when late readings have filled in minutes already shown.
  async function loadHistory(w) {
    if ((w.fullHistory && !w.outdated) || pending.has(`history:${w.id}`)) return;
    pending.add(`history:${w.id}`);
    const rev = w.rev;
    try {
      const res = await api(`history?worker=${encodeURIComponent(w.id)}`);
      if (!res.ok) throw new Error(`server replied ${res.status}`);
      for (const f of (await res.json()).frames) if (!w.frames.has(f.t) || f.late) w.frames.set(f.t, f);
      w.fullHistory = true;
      w.outdated = w.rev !== rev;
      render();
    } catch (err) {
      showError(`Could not load the whole shift: ${err.message}`);
      state.range = 90;
      w.outdated = false;
    } finally {
      pending.delete(`history:${w.id}`);
    }
  }

  async function refresh() {
    // The first load is large: on a slow link a short limit would fail and retry for ever.
    const res = await api(`state?since=${state.closed}`,
      state.closed < 0 ? { signal: AbortSignal.timeout(30000) } : {});
    if (res.status === 401) throw new AuthError('That code was not accepted. Ask for a new link.');
    if (res.status === 403) throw new AuthError('That code is for sensors and phones. It cannot open this page.');
    if (!res.ok) throw new Error(`Server replied ${res.status}.`);
    const data = await res.json();
    if ((state.version ??= data.site?.version) !== data.site?.version) return location.reload(); // Heat Watch was updated: this is the old page
    if (state.startMs !== null && data.startMs !== state.startMs) { // new shift on the server
      Object.assign(state, { startMs: null, closed: -1, workers: [], following: true, looking: false });
      $('problems').hidden = true;
      for (const id of LISTS) $(id).replaceChildren();
      return refresh();
    }
    const first = state.startMs === null;
    const known = new Map(state.workers.map(w => [w.id, w]));
    state.workers = data.workers.map(update => {
      const w = known.get(update.id) || { frames: new Map(), rev: update.rev };
      if (w.rev !== update.rev) w.outdated = true;
      for (const f of update.frames) w.frames.set(f.t, f);
      const { frames, ...info } = update;
      return Object.assign(w, info);
    });
    const before = new Set(state.alerts.map(a => a.id));
    Object.assign(state, {
      startMs: data.startMs, closed: data.closed, now: data.now, clockSpeed: data.speed,
      alerts: data.alerts, readings: data.zones, site: data.site,
    });
    if (!first) notify(data.alerts.filter(a => !before.has(a.id)));
    showLimits(data.limits);
    $('problems').textContent = data.problems.join(' ');
    $('problems').hidden = !data.problems.length;
    $('site-label').textContent = data.site?.name || '';
    if (data.site) $('still-limit').textContent = data.site.stillMin ? `Phones ask after ${data.site.stillMin} min without moving.` : 'Phones do not ask by themselves here.';
    $('notice-text').textContent = data.site?.notice ?? '';
    $('notice').hidden = !data.site?.notice || !canAct() || store.get('sessionStorage', 'heat-notice') === data.site.notice;
    const last = Math.max(0, data.closed);
    // The scrubber covers the minutes every worker has: the recent window.
    if (!state.workers.some(w => w.frames.size)) state.minMinute = last;
    else if (state.following) state.minMinute = Math.max(0, last - 100);
    $('scrub').min = state.minMinute;
    $('scrub').max = last;
    if (state.following) state.minute = last;
    const on = state.workers.filter(w => w.duty === 'on').length;
    state.source = !state.workers.length ? 'Live. Nobody is set up yet.' : `Live. ${on} of ${state.workers.length} on duty.`;
    if (first && !state.opened) {
      state.opened = true;
      return show(home(), { push: false });
    }
    render();
  }

  async function poll() {
    const was = lost();
    try {
      await (watches() ? refresh() : trends.refresh());
      state.lostMs = null;
      $('offline').hidden = true;
    } catch (err) {
      if (err instanceof AuthError) return askSignIn(err.message);
      state.lostMs ??= Date.now();
      document.title = 'CONNECTION LOST Heat Watch';
      if (lost() && !was) tell('Heat Watch: connection lost', 'Nobody can be watched from here now. Check on workers by radio.', 'lost');
      $('offline').textContent = watches() ? `CONNECTION LOST. Everything below is out of date. Check on workers by radio. (${err.message})` : `Heat Watch cannot be reached. The numbers below may be old. (${err.message})`;
      $('offline').hidden = false;
      if (state.view === 'glance') render();
    }
    later(poll);
  }

  function askSignIn(message) {
    store.del('sessionStorage', 'heat-token');
    state.token = null;
    state.workers = [];
    for (const id of [...LISTS, 'head-top', 'head-body', 'charts', 'tiles', 'record', 'record-list']) $(id).replaceChildren();
    $('app').hidden = true;
    $('demo-bar').hidden = true;
    $('signin').hidden = false;
    $('signin-error').textContent = message || '';
    $('token-input').value = '';
    $('token-input').focus();
  }

  async function signIn(token) {
    state.token = token;
    try {
      const res = await api('me');
      if (res.status === 401) return askSignIn('That code was not accepted. Ask for a new link.');
      if (!res.ok) throw new Error(`Server replied ${res.status}.`);
      const me = await res.json();
      if (me.role === 'device') return askSignIn('That code is for sensors and phones. It cannot open this page.');
      Object.assign(state, { user: me.name, role: me.role, expires: me.expires, demo: Boolean(me.demo) });
    } catch (err) {
      return askSignIn(`Cannot reach the server (${err.message}). Try again.`);
    }
    store.set('sessionStorage', 'heat-token', token);
    $('signin').hidden = true;
    $('app').hidden = false;
    $('demo-bar').hidden = !state.demo || state.framed;
    $('user').textContent = state.user ? `${state.user} (${ROLE[state.role]})` : state.as ? `Demo: ${ROLE[state.as]}` : 'This computer';
    const hoursLeft = state.expires ? (Date.parse(state.expires) - Date.now()) / 3600000 : Infinity;
    // Being signed out mid-shift would blind the control room, so warn well ahead.
    showError(hoursLeft < 24 ? `Your access expires in ${Math.max(1, Math.round(hoursLeft))} h. Ask for a new invitation now.` : '');
    $('who-field').hidden = Boolean(state.user);
    $('signout').hidden = state.framed;
    $('sound').hidden = !watches();
    arrange();
    if (!watches()) show(home(), { push: false });
    if (!state.framed && store.get('localStorage', 'heat-sound') === 'on') setSound(true, false);
    renderSound();
    $('screen-language').addEventListener('change', e => chooseScreen(e.target.value));
    const spoken = store.get('localStorage', 'heat-screen-language');
    if (spoken) chooseScreen(spoken);
    stayAwake();
    poll();
  }

  const frame = (title, src) => {
    $('framed')?.remove();
    $('view-framed').append(el('iframe', { id: 'framed', title, src }));
    for (const b of all('#framed-days button')) b.setAttribute('aria-pressed', String((b.dataset.day === 'first') === src.includes('step=')));
  };

  // The demo looks at the same shift as somebody else. What that person may not see is refused by the server too.
  function lookAs(side) {
    for (const b of all('#sides button')) b.setAttribute('aria-pressed', String(b.dataset.side === side.key));
    $('app').classList.toggle('bare', Boolean(side.frame));
    $('framed')?.remove();
    if (side.frame) {
      $('framed-title').textContent = side.title;
      $('framed-text').textContent = side.text;
      $('framed-field').hidden = $('framed-days').hidden = !side.who;
      const ranked = entries().filter(e => e.frame.level !== 'off').sort(byUrgency).map(e => e.worker), list = ranked.length ? ranked : state.workers;
      $('framed-who').replaceChildren(...list.map(w => el('option', { value: w.id }, nameOf(w))));
      frame(side.title, side.frame(list[0]?.id ?? 'W-101'));
      return show('framed');
    }
    const as = side.as ?? null;
    if (as !== state.as) {
      Object.assign(state, { as, role: as ?? 'admin', looking: false, following: true });
      $('user').textContent = as ? `Demo: ${ROLE[as]}` : 'This computer';
      $('sound').hidden = !watches();
      for (const id of ['offline', 'problems']) $(id).hidden = true;
      arrange();
    }
    show(side.view);
  }

  function seePhone(w) {
    $('see-title').textContent = `The phone of ${nameOf(w)}`;
    $('see-frame')?.remove();
    $('see').querySelector('.row').after(el('iframe', { id: 'see-frame', title: 'What the phone shows', src: `phone.html#see=${encodeURIComponent(w.id)}` }));
    $('see').showModal();
  }

  // Behind another tab or window, browsers slow a page down and after five minutes stop it: no alarm would sound any more.
  // A worker goes on counting the seconds, and a lock that is never given back keeps the page from being stopped.
  let clock = null;
  const later = f => clock.addEventListener('message', f, { once: true });
  function stayOn() {
    clock = new Worker('src/clock.js');
    navigator.locks?.request(`heat-watch-${Math.random()}`, () => new Promise(() => {}));
    let seconds = 0;
    clock.addEventListener('message', () => { if (++seconds % 2) beep(); });
  }

  // A screen that sleeps can put the whole computer to sleep, and the monitoring with it.
  const stayAwake = () => navigator.wakeLock?.request('screen').catch(() => {});
  document.addEventListener('visibilitychange', () => { if (state.live && state.token && !document.hidden) stayAwake(); });

  // ---- alarm ----

  let audio = null, soundOn = false;
  const audible = () => soundOn && audio?.state === 'running';
  function renderSound() {
    const on = audible();
    $('sound').replaceChildren(icon(on ? 'sound' : 'mute'), el('span', {}, on ? 'Sound on' : 'Sound is off'));
    $('sound').classList.toggle('off', !on);
    $('sound').setAttribute('aria-pressed', String(on));
    $('sound').title = on ? 'The alarm sounds on this device' : 'No alarm will sound on this device. Press to turn it on.';
  }
  function setSound(on, asked = true) {
    soundOn = on;
    if (on) {
      audio ||= new AudioContext();
      audio.onstatechange = renderSound;
      audio.resume();
      if (asked && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    }
    if (!state.framed) store.set('localStorage', 'heat-sound', on ? 'on' : 'off');
    renderSound();
  }
  // Browsers keep sound off until the first click, so a remembered "on" takes effect then.
  document.addEventListener('pointerdown', () => {
    state.touchedMs = Date.now();
    if (soundOn && audio?.state === 'suspended') audio.resume();
  });

  const lost = () => state.lostMs != null && Date.now() - state.lostMs > LOST_MS;
  let heard = { key: '', at: 0 };
  function beep() {
    if (!watches()) return;
    const open = state.alerts.filter(a => a.ackBy == null);
    const due = soundFor(open, overdue, lost()), sound = audible() ? due : null;
    if (due?.urgent && narrow()) navigator.vibrate?.([300, 120, 300]);
    const key = sound ? `${sound.tones} ${open.at(-1)?.id}` : '';
    // Anything new is heard at once, the same again only after its pause.
    if (key === heard.key && (!sound || Date.now() - heard.at < sound.every * 1000 - 200)) return;
    heard = { key, at: Date.now() };
    sound?.tones.forEach((frequency, i) => {
      const osc = audio.createOscillator(), gain = audio.createGain();
      const at = audio.currentTime + i * 0.25;
      osc.frequency.value = frequency;
      gain.gain.value = sound.volume;
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.2);
    });
  }

  // For when the dashboard is behind another window.
  function tell(title, body, tag) {
    if (state.framed || !document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    new Notification(title, { body, tag, requireInteraction: true });
  }
  const notify = alerts => alerts.forEach(a => tell(`${a.workerId}: ${LEVEL[a.level].label}`, alertText(a), a.id));

  // ---- wiring ----

  fill();
  const tools = { state, entries, call, api, post, ask, toast, showError, when, timed, download, canAct, show, refresh, setSound, audible, openWorker };
  for (const part of [manage, trends, records, papers]) part.init(tools);

  for (const level of Object.keys(LEVEL).sort((a, b) => LEVEL[a].order - LEVEL[b].order)) {
    $('kpis').append(el('button', { type: 'button', class: `lvl-${level}`, 'data-level': level, 'data-test': 'kpi',
      onclick: () => { state.level = state.level === level ? null : level; render(); } }, lamp(level), el('b', {}, '0'), LEVEL[level].label));
  }
  for (const [value, label] of [[true, 'Yes'], [false, 'No'], [null, 'Not known']]) {
    $('right').append(el('button', { type: 'button', 'data-right': String(value), onclick: () => chooseRight(value) }, label));
  }
  for (const [key, label] of Object.entries(ANSWERS)) {
    $('answer-list').append(el('button', { type: 'button', 'data-answer': key, onclick: () => answer(key) }, label));
  }
  for (const side of SIDES) {
    const b = el('button', { type: 'button', 'data-side': side.key, 'aria-pressed': String(side.key === 'room'), onclick: () => lookAs(side) }, side.label);
    b.prepend(icon(side.icon));
    $('sides').append(b);
  }
  const phoneOf = (first = false) => frame(SIDES[0].title, SIDES[0].frame($('framed-who').value) + (first ? '&step=agree' : ''));
  $('framed-who').addEventListener('change', () => phoneOf());
  all('#framed-days button').forEach(b => b.addEventListener('click', () => phoneOf(b.dataset.day === 'first')));
  all('.rail [data-view]').forEach(b => b.addEventListener('click', () => show(b.dataset.view, { pane: b.dataset.pane ?? (b.dataset.view === 'overview' ? 'people' : state.pane) })));
  all('.panes button').forEach(b => b.addEventListener('click', () => show('overview', { pane: b.dataset.pane })));
  for (const id of ['nav-more', 'menu']) $(id).addEventListener('click', () => $('more').showModal());
  $('more-close').addEventListener('click', () => $('more').close());
  $('up').addEventListener('click', () => (history.state?.inner ? history.back() : show(state.view === 'paper' ? 'crew' : 'overview', { pane: 'people', push: false })));
  window.addEventListener('popstate', e => {
    if (!e.state?.view) return;
    if (e.state.selected) state.selected = e.state.selected;
    show(e.state.view, { pane: e.state.pane, push: false });
  });
  PHONE.addEventListener('change', () => { arrange(); show(state.view, { push: false, fresh: false }); });
  let resized = null; // the charts are drawn at the size of the window
  window.addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(() => (state.view === 'trends' ? trends.draw() : state.view === 'records' ? records.draw() : render()), 150); });
  all('[data-range]').forEach(b => b.addEventListener('click', () => { state.range = Number(b.dataset.range); render(); }));
  all('[data-alerts]').forEach(b => b.addEventListener('click', () => { state.alertFilter = b.dataset.alerts; render(); }));
  $('urgent-open').addEventListener('click', e => openWorker(e.currentTarget.dataset.worker));
  $('urgent-go').addEventListener('click', () => { state.alertFilter = 'open'; show('alerts'); });
  $('error-close').addEventListener('click', () => showError(''));
  $('notice-close').addEventListener('click', () => {
    store.set('sessionStorage', 'heat-notice', state.site.notice);
    $('notice').hidden = true;
    if (state.role === 'admin') call('site', { notice: '' }).catch(() => {});
  });
  $('welcome-go').addEventListener('click', () => show('crew'));
  $('glance-dim-lamp').append(lamp('normal'));
  $('glance-dim').addEventListener('click', () => { $('glance-dim').hidden = true; });

  $('play').addEventListener('click', () => (state.timer ? stop() : start()));
  $('back').addEventListener('click', () => step(-1));
  $('fwd').addEventListener('click', () => step(1));
  $('speed').addEventListener('change', e => {
    state.pace = Number(e.target.value);
    if (state.timer) { stop(); start(); }
  });
  $('scrub').addEventListener('input', e => {
    state.minute = Number(e.target.value);
    state.following = state.minute >= Number(e.target.max);
    render();
  });
  $('lookback').addEventListener('click', () => lookBack(!state.looking));
  $('golive').addEventListener('click', () => lookBack(false));

  $('search').addEventListener('input', e => { state.query = e.target.value; render(); });
  $('zone').addEventListener('change', e => { state.zone = e.target.value; render(); });
  $('clear').addEventListener('click', () => {
    Object.assign(state, { level: null, zone: '', query: '' });
    $('search').value = '';
    render();
  });
  $('table').addEventListener('toggle', () => { if ($('table').open && current()) render(); });

  $('respond').addEventListener('click', () => { const a = openAlert(state.selected); if (a) openAnswer(a); });
  $('see-phone').addEventListener('click', () => seePhone(current()));
  $('see-close').addEventListener('click', () => $('see').close());
  $('see').addEventListener('close', () => $('see-frame')?.remove());
  // Reporting is one click; undoing a report needs confirmation.
  $('symptoms').addEventListener('click', () => {
    const w = current();
    if (!w) return;
    if (!(state.live ? w.symptoms : symptomsFrom.has(w.id))) return setSymptoms(w, true);
    ask({ title: 'Withdraw symptom report?', yes: 'Withdraw', no: 'Keep report',
      text: `Only withdraw if the report for ${w.id} was a mistake or a medical check has cleared it.` }, () => setSymptoms(w, false));
  });
  $('cooling').addEventListener('click', () => {
    const w = current(), on = !w.cooling;
    const go = () => post(`cooling:${w.id}`, 'cooling', { worker_id: w.id, on }, on ? `${w.id} is on a cooling break` : `${w.id} is back from the break`);
    if (on || w.cooling.ready !== false) return go();
    ask({ title: `Send ${w.id} back already?`, yes: 'Send them back', no: 'Keep resting',
      text: `${coolingLine(w)} Whoever goes back too soon starts again closer to the limit.` }, go);
  });
  $('check').addEventListener('click', () => {
    const w = current(), on = !unheard(w.check);
    const go = () => post(`check:${w.id}`, 'check', { worker_id: w.id, on }, on ? `${w.id} is being asked` : `Recorded: ${w.id} has been reached`);
    if (on) return go();
    ask({ title: `Has someone seen or spoken to ${w.id}?`, yes: 'They have been reached', no: 'Not yet',
      text: 'Say so only when someone is with them or has heard their voice. The alarm for giving no answer then ends.' }, go);
  });
  $('mates').addEventListener('click', () => {
    const w = current(), on = !w.help;
    post(`mates:${w.id}`, 'help', { worker_id: w.id, on }, on ? `Workmates near ${w.id} are being asked` : 'Workmates are no longer asked');
  });
  $('signoff').addEventListener('click', () => signOff(current()));
  $('confirm-no').addEventListener('click', () => $('confirm').close());
  $('confirm-yes').addEventListener('click', () => {
    $('confirm').close();
    onYes?.();
  });

  $('who').value = store.get('sessionStorage', 'heat-who') || '';
  $('who').addEventListener('input', e => {
    store.set('sessionStorage', 'heat-who', e.target.value);
    $('who-error').textContent = '';
  });
  $('answer-cancel').addEventListener('click', () => $('answer').close());
  $('export').addEventListener('click', () => download('alert-log.csv', toCsv(state.alerts, when)));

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
    'worker_id,zone,age,acclimatized,rest_hr,base_rmssd,hours_slept,slept_before,hours_awake,sex,body_kg,height_m,kit_kg,clothing,minute,hr_bpm,rmssd_ms,skin_temp_c,core_sensor_c,wbgt_c,wb_c,db_c,metabolic_w\n' +
    'EXAMPLE-1,Level 1,35,yes,65,40,7,7.5,2,female,62,1.6,6,ordinary,0,92,34,33.6,,26.5,25.6,28.0,300\n'));

  function setTheme(name) {
    if (name === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = name;
    for (const b of all('[data-theme-name]')) b.setAttribute('aria-pressed', String(b.dataset.themeName === name));
    store.set('localStorage', 'heat-theme', name);
  }
  const saved = store.get('localStorage', 'heat-theme');
  setTheme(['system', 'light', 'dark'].includes(saved) ? saved : 'system');
  all('[data-theme-name]').forEach(b => b.addEventListener('click', () => setTheme(b.dataset.themeName)));

  $('sound').addEventListener('click', () => setSound(!audible()));
  $('signout').addEventListener('click', () => {
    store.del('sessionStorage', 'heat-token');
    location.reload();
  });
  $('signin-form').addEventListener('submit', e => {
    e.preventDefault();
    // A whole invitation link pasted into the box works too.
    const typed = $('token-input').value.trim();
    signIn(/#token=/.test(typed) ? new URLSearchParams(typed.split('#')[1]).get('token') : typed);
  });

  if (location.protocol.startsWith('http')) {
    const link = new URLSearchParams(location.hash.slice(1)), side = SIDES.find(s => s.key === link.get('side'));
    if (location.hash) history.replaceState(null, '', location.pathname);
    state.live = true;
    if (side) Object.assign(state, { framed: true, as: side.key }); // a page inside the demo
    $('transport').hidden = true;
    $('replay-data').hidden = true;
    $('guides').hidden = false;
    stayOn();
    const token = link.get('token') || store.get('sessionStorage', 'heat-token');
    if (token) signIn(token);
    else askSignIn('');
    window.addEventListener('hashchange', () => { if (/token=/.test(location.hash)) location.reload(); }); // another link in the same tab
  } else {
    arrange();
    load(simulate(), 'Simulated shift, no real people', 'Simulation');
    show('overview', { push: false });
  }
})();
