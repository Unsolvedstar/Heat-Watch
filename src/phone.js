// The page on a worker's phone: sensors -> server, and the warning back to the person wearing them.
// Without signal it judges by itself with the same model, and sends the missing minutes later.
(function () {
  'use strict';
  const { CFG, Profiler, rmssd, tiredness, tiredBand } = window.HeatModel;
  const { Collector, Sensors } = window.HeatBle;
  const { Motion } = window.HeatStill;
  const { say } = window.HeatWords;
  const { icon, lamp, fill } = window.HeatIcons;
  const $ = id => document.getElementById(id);
  // Shown inside the dashboard, without a strap, a sound or anything kept. see: a supervisor looks at what somebody's phone
  // shows. be: the demo, where it works as that person's phone would.
  const LINK = new URLSearchParams(location.hash.slice(1)), SEEN = LINK.get('see'), PLAYED = LINK.get('be'), FRAMED = Boolean(SEEN ?? PLAYED);
  const T = Object.assign({ sendMs: 10000, minuteMs: 60000, restMs: 180000, dimMs: 30000, countdownMs: 5000, checkMs: 60000, askedMs: 120000, againMs: 6000, quietMs: 120000, retryMs: 5000, idleMs: 600000 },
    FRAMED && { sendMs: 2000, dimMs: Infinity }, PLAYED && { minuteMs: 1000, restMs: 12000 }, window.heatTest);
  const STEPS = ['none', 'no', 'agree', 'strap', 'rest', 'watch'];
  const RANK = { off: 0, starting: 1, normal: 2, caution: 3, nodata: 4, high: 5, critical: 6 };
  // What to do, in pictures: the same things, in the same order, as the words below them.
  const DO = { off: [], starting: [], normal: [], caution: ['drink', 'sit'], time: ['cool', 'tell'], nodata: ['wet', 'strap'], high: ['leave', 'tell'], place: ['leave'], critical: ['hand', 'leave', 'people'] };

  const KEEP_ROWS = 600; // minutes
  const PLACE_QUIET = 15; // someone working in a hot place under the site's procedure is not nagged every 2 min

  const kept = new Map();
  const store = FRAMED ? { get: (k, other = null) => kept.get(k) ?? other, set: (k, v) => kept.set(k, v) } : {
    get(k, other = null) { try { return JSON.parse(localStorage.getItem(`heat-phone-${k}`)) ?? other; } catch { return other; } },
    set(k, v) { try { localStorage.setItem(`heat-phone-${k}`, JSON.stringify(v)); } catch { /* full or blocked */ } },
  };
  const collector = new Collector();
  const state = {
    token: store.get('token'), mine: null, heardMs: 0, step: null, practice: null, on: false, note: '',
    queue: store.get('queue', []), // whole minutes the server has not had yet
    outbox: store.get('outbox', []), // reports and sign-offs it has not had yet
    rows: store.get('rows', []), // the latest minutes, so this phone's own estimate survives the page being opened again
    hr: null, hrMs: 0, bucket: null, model: null, frame: null, quietUntil: 0, sleptSent: '', battery: null, touchedMs: Date.now(),
    check: null, // "are you all right?" on the screen: { asked, since, end, silent, once: { said, at } the first press }
    flowingSince: null, // first reading since the strap was connected
    resumed: false, // the page was opened again in the middle of a shift
    said: {}, saidMs: 0, // what this person answered when a workmate needed help
    toldTime: false, // that their time in the heat is over for today
    hotMin: 0, // minutes in the heat since the last reminder to drink
    language: store.get('language', ''), words: store.get('words'), // a language the site has added; '' for English
  };
  const id = () => state.mine?.worker_id;
  const t = (key, gaps) => say(state.words, key, gaps); // in this person's language
  const note = (text, ms = 60000, picture = 'info') => Object.assign(state, { note: text, noteUntil: Date.now() + ms, notePicture: picture });
  const span = m => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const online = () => Date.now() - state.heardMs < 4.5 * T.sendMs;

  function go(step) {
    state.step = step;
    for (const s of STEPS) $(`step-${s}`).hidden = s !== step;
    $('language-field').hidden = !['agree', 'strap'].includes(step) || $('language').options.length < 2;
    const on = [...$('steps').children], at = on.findIndex(li => li.dataset.step === step);
    $('steps').hidden = at < 0 || step === 'watch' || state.resumed;
    on.forEach((li, i) => {
      li.classList.toggle('done', i < at);
      if (i === at) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    draw();
  }

  // ---- server ----

  const ASK = SEEN ? `see?worker=${encodeURIComponent(SEEN)}` : 'mine'; // how this person is doing, by the server
  class Refused extends Error {}
  let asked = 0, newest = 0; // replies can overtake each other: an older one must not undo a newer one
  async function call(action, body) {
    const turn = ++asked;
    const res = await fetch(`api/${action}${body ? '?mine' : ''}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', ...(PLAYED ? { 'X-Heat-As': `device ${PLAYED}` } : {}) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Refused('unlinked');
    if (res.status >= 500) throw new Error(`the server replied ${res.status}`);
    state.heardMs = Date.now();
    const mine = action !== ASK ? data.mine : res.ok ? data : null;
    if (mine && turn > newest) {
      newest = turn;
      const done = (state.mine?.others ?? []).find(o => ['going', 'there'].includes(said(o)) && !mine.others.some(x => key(x) === key(o)));
      state.mine = { ...state.mine, ...mine };
      store.set('mine', { ...state.mine, others: [], help: null, keptMs: Date.now() }); // for opening this page without signal
      if (done) note(t('mate.done', { who: done.name }));
    }
    if (!res.ok) throw Object.assign(new Refused(data.error || data.errors?.[0]?.error || `the server replied ${res.status}`), { data });
    return data;
  }

  function unlink() {
    stop();
    clearInterval(ticker);
    state.token = null;
    store.set('token', null);
    $('none-title').textContent = 'This phone is not linked';
    $('none-text').textContent = 'This code does not work. It has been used before, has run out or was replaced. Ask your supervisor for a new one and scan it with this phone\'s camera.';
    go('none');
  }

  // The code on the paper works once. Agreeing gives this phone a token of its own, and with it the code is used up.
  function renew(token) {
    store.set('code', state.token);
    store.set('token', token);
    state.token = token;
  }

  // Reports made without signal are kept and sent as soon as there is some. True once it is sent.
  function tell(action, body) {
    state.outbox.push({ action, body });
    store.set('outbox', state.outbox);
    return flushOutbox();
  }
  let flushing = null; // one at a time: two would each drop the report the other was still sending
  function flushOutbox() {
    flushing ??= drain().finally(() => { flushing = null; });
    return flushing;
  }
  async function drain() {
    while (state.outbox.length) {
      const { action, body } = state.outbox[0];
      try {
        const { result } = await call(action, body);
        if (result?.token) renew(result.token);
      } catch (e) {
        if (e.message === 'unlinked') unlink();
        if (e.message === 'unlinked' || !(e instanceof Refused)) return false; // no signal: again with the next reading
        note(`Not accepted: ${e.message}.`);
      }
      state.outbox.shift();
      store.set('outbox', state.outbox);
    }
    return true;
  }

  // ---- readings ----

  const sensors = new Sensors({
    onHeartRate(r) {
      if (!collector.add(r)) return draw();
      state.hr = r.hr;
      state.hrMs = Date.now();
      state.flowingSince ??= Date.now();
      rest?.add(r.hr);
      draw();
    },
    onCore: r => collector.addCore(r),
    onChange: draw,
    // Pretend and real readings never mix: a practice strap (scripts/strap.ps1) makes all of it practice.
    check(practice) {
      if (practice === Boolean(state.practice)) return;
      if (state.on || state.resumed || sensors.list().length) {
        throw new Error(practice ? 'that is the practice strap, and you are working with real readings' : 'you are practising. End your shift first, then put on a real strap');
      }
      state.practice = practice ? 'strap' : null;
    },
    retryMs: T.retryMs,
  });

  // Pretend sensors for training, clearly marked everywhere they are shown.
  const STILL = 'Not moving';
  const PRETEND = { Resting: [68, null], Working: [118, null], Overheating: [168, 38.7], [STILL]: [74, null] };
  let pretender = null;
  function pretend(kind) {
    state.practice = kind;
    clearInterval(pretender);
    document.querySelectorAll('[data-pretend]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.pretend === kind)));
    if (!kind) return;
    const [hr, core] = PRETEND[kind];
    const beat = () => {
      sensors.onHeartRate({ hr: Math.round(hr + 6 * Math.random() - 3), rr: [], contact: true });
      if (core) sensors.onCore({ core, skin: 37, hr: null, trusted: true });
    };
    beat();
    pretender = setInterval(beat, T.sendMs / 10);
    draw();
  }

  const minute = () => Math.floor(Date.now() / T.minuteMs);

  // The phone's own judgement, once a minute, from the same model the server uses.
  function closeMinute() {
    const b = state.bucket;
    state.bucket = { m: minute(), hr: [], skin: [], core: [], rr: [], lost: false };
    if (!b) return;
    // Thirst comes too late in the heat (SA guideline: at least two cups an hour, whether thirsty or not).
    if (state.on && state.mine.hot && state.mine.waterMin && ++state.hotMin >= state.mine.waterMin) {
      state.hotMin = 0;
      note(t('drink'), 120000, 'drink');
      nudge([587, 784]);
    }
    if (FRAMED) return; // the server judges
    const row = { t: b.m, hr: mean(b.hr), skin: mean(b.skin), coreSensor: mean(b.core), rmssd: rmssd(b.rr) };
    const some = b.hr.length || b.skin.length || b.core.length;
    state.model ??= state.practice ? new Profiler(state.mine?.profile) : Profiler.resume(state.mine?.profile, state.rows, b.m);
    if (b.m <= state.model.t) return; // the phone's clock was put back
    state.frame = some ? state.model.push(row) : state.model.assess(b.m);
    if (some && !state.practice) {
      state.rows = [...state.rows, row].slice(-KEEP_ROWS);
      store.set('rows', state.rows);
    }
    if (b.lost && some && !state.practice) {
      state.queue.push({ at: (b.m + 0.5) * T.minuteMs, hr: row.hr, skin: row.skin, core: row.coreSensor, rmssd: row.rmssd });
      store.set('queue', state.queue);
    }
  }

  let sending = false;
  async function tick() {
    if (state.bucket?.m !== minute()) closeMinute();
    const sample = FRAMED ? null : collector.take(id());
    const b = state.bucket;
    // Nobody is left on the starting screens, watched by the server but never warned by their own phone.
    if (!state.on && !rest && state.flowingSince && Date.now() - state.flowingSince > T.idleMs) startShift();
    if (sample) {
      if (sample.hr_bpm) b.hr.push(sample.hr_bpm);
      if (sample.skin_temp_c) b.skin.push(sample.skin_temp_c);
      if (sample.core_sensor_c) b.core.push(sample.core_sensor_c);
      if (sample.rr_ms) b.rr.push(...sample.rr_ms);
    }
    draw();
    if (sending) { // the last try is still hanging: this reading goes with the stored minutes
      if (sample) b.lost = true;
      return;
    }
    sending = true;
    const late = state.queue.slice(0, 100);
    try {
      if (sample || late.length) {
        const rows = late.map(q => ({
          worker_id: id(), ago_s: Number(Math.max(0, (Date.now() - q.at) / 1000).toFixed(1)), hr_bpm: q.hr ?? undefined, skin_temp_c: q.skin ?? undefined,
          core_sensor_c: q.core ?? undefined, rmssd_ms: q.rmssd ?? undefined,
        }));
        if (sample) rows.push({ ...sample, practice: state.practice ? true : undefined, moves: watchesMoves() && motion.still(Date.now()) != null, battery: { phone: state.battery, strap: sensors.list().map(s => s.battery).filter(v => v != null).sort((x, y) => x - y)[0] } });
        await call('samples', rows).catch(e => {
          if (!e.data) throw e;
          // Refused, not lost: sending the same thing again would not help.
          if (e.data.errors?.some(x => x.index === rows.length - 1) && sample) note(`Not accepted: ${e.message}.`);
        });
      } else {
        await call(ASK);
      }
      state.queue.splice(0, late.length);
      if (late.length) store.set('queue', state.queue);
      await flushOutbox();
      if (state.mine.duty === 'done' && state.on) signedOff();
      if (FRAMED) follow();
    } catch (e) {
      if (e.message === 'unlinked') return unlink();
      if (sample) b.lost = true;
    } finally {
      sending = false;
      draw();
    }
  }

  // A framed phone has no strap of its own: it shows what the server has.
  function follow() {
    const { hr, battery, duty } = state.mine;
    if (hr != null) Object.assign(state, { hr: Math.round(hr), hrMs: Date.now() });
    state.battery = battery?.phone ?? null;
    if (state.step !== 'watch' || state.on === (duty === 'on')) return;
    state.on = duty === 'on';
    if (state.on) state.note = '';
  }

  // Runs from the worker's agreement on. Without a sensor it only asks what the control room says.
  let ticker = null, unstoppable = false;
  function run() {
    clearInterval(ticker);
    ticker = setInterval(tick, T.sendMs);
    if (!unstoppable) navigator.locks?.request(`heat-watch-${Math.random()}`, () => new Promise(() => {})); // behind another app the browser would stop this page after a few minutes
    unstoppable = true;
  }
  function stop() {
    rest?.cancel();
    pretend(null);
    sensors.stop();
    collector.reset();
    closeCheck();
    for (const field of SLEEP) $(field).value = ''; // the next shift is another night
    state.sleptSent = '';
    Object.assign(state, { on: false, hr: null, hrMs: 0, bucket: null, model: null, frame: null, flowingSince: null, resumed: false, toldTime: false, hotMin: 0 });
    lock?.release().catch(() => {});
  }

  // ---- are you all right? ----

  const motion = new Motion();
  let deafUntil = 0; // the phone shakes itself when it buzzes
  function buzz(pattern) {
    if (FRAMED) return;
    navigator.vibrate?.(pattern);
    deafUntil = Date.now() + 1000 + [pattern].flat().reduce((sum, ms) => sum + ms, 0);
  }
  window.addEventListener('devicemotion', e => {
    const a = e.accelerationIncludingGravity;
    if (!a) return;
    if (Date.now() < deafUntil) motion.shaken();
    else motion.add(a.x, a.y, a.z, Date.now());
  });
  // Only for someone who has agreed to it.
  const watchesMoves = () => state.mine?.stillMin > 0 && /and moves/.test(store.get('agreed'));
  const answering = () => state.outbox.some(o => o.action === 'answer');
  const waiting = () => Boolean(state.mine?.check?.by && !state.mine.check.said) && !answering(); // for an answer to the control room

  // Opens the question, sounds the alarm when nobody answers it, and closes it when that is no longer needed.
  function watchOver() {
    if (SEEN) return;
    const c = state.check, now = Date.now();
    if (!c) {
      if (!['strap', 'rest', 'watch'].includes(state.step)) return;
      const still = state.practice === STILL ? Infinity : motion.still(now), known = answering() ? null : state.mine.check?.said;
      if (waiting()) openCheck(true);
      // The alarm went while this phone was out of reach, or before its page was opened again: they can still answer.
      else if (known === 'silent') openCheck(Boolean(state.mine.check.by), true);
      else if (known !== 'helped' && state.on && watchesMoves() && still >= state.mine.stillMin * T.minuteMs) openCheck(false);
      return;
    }
    // Their own question goes away when they move. After the alarm somebody has to press a button, here or in the control room.
    if (c.silent ? !answering() && state.mine.check?.said !== 'silent' : c.asked ? !waiting() : state.practice !== STILL && motion.moved > c.since) return closeCheck();
    if (!c.silent && now >= c.end) {
      c.silent = true;
      tell('answer', { worker_id: id(), said: 'silent', asked: c.asked });
      alarm();
    }
    drawCheck();
  }
  function openCheck(asked, silent = false) {
    const now = Date.now();
    state.check = { asked, silent, since: now, end: now + (asked ? T.askedMs : state.practice === STILL ? T.checkMs / 4 : T.checkMs) };
    $('dim').hidden = true;
    drawCheck();
    alarm();
  }
  function closeCheck() {
    state.check = null;
    if ($('check').open) $('check').close();
    motion.touched(Date.now());
    if (state.practice === STILL) pretend('Resting'); // or it would ask again at once
    state.touchedMs = Date.now();
  }
  function drawCheck() {
    const { asked, silent, end, once } = state.check, unsent = silent && answering() && !online();
    const again = once && Date.now() - once.at < T.againMs ? once.said : null;
    if (!$('check').open) $('check').showModal(); // the phone's Back button closes it too, and that is no answer
    $('check').className = [silent && 'silent', again && 'again'].filter(Boolean).join(' ');
    $('check-title').textContent = silent ? t('mate.title', { who: state.mine.name }) : t('check.title');
    $('check-text').textContent = again ? t('check.again') : !silent ? t(asked ? 'check.asked' : 'check.still')
      : [t('check.near'), t('mate.care'), state.mine.emergency ? t('call', { who: state.mine.emergency }) : ''].filter(Boolean).join(' ');
    $('check-left').textContent = !silent ? t('check.left', { n: Math.max(0, Math.ceil((end - Date.now()) / 1000)) }) : unsent ? t('check.unsent') : '';
    $('check-fine-text').textContent = t(silent ? 'check.me' : 'check.fine');
    $('check-fine').hidden = again === 'helped';
    $('check-unwell').hidden = silent || Boolean(again);
    $('check-with').hidden = !silent || again === 'fine';
  }
  // A wet pocket can press a button too. An answer that calls off help is therefore pressed twice, the second time at the
  // top of the screen and not as a double tap. Asking for help takes one press.
  function pressCheck(said) {
    const { once } = state.check, now = Date.now();
    if (once?.said === said && now - once.at < T.againMs) return now - once.at < 600 ? undefined : answerCheck(said);
    state.check.once = { said, at: now };
    drawCheck();
  }
  // said: fine, unwell or helped. Their own question needs no answer in the control room unless the alarm has gone.
  function answerCheck(said) {
    const { asked, silent } = state.check;
    if (asked || silent || waiting()) tell('answer', { worker_id: id(), said, asked });
    if (said === 'helped') Object.assign(state, { quietUntil: Date.now() + T.quietMs, quietFor: 'critical' });
    closeCheck();
    if (said === 'unwell') return feelUnwell();
    draw();
  }

  // ---- a workmate nearby needs help ----

  const key = o => `${o.id} ${o.since}`;
  const said = o => state.said[key(o)] ?? o.answers.find(a => a.id === id())?.answer;
  // The one to show: first anyone this person has not answered yet.
  const mate = () => (['strap', 'rest', 'watch'].includes(state.step) ? state.mine?.others ?? [] : [])
    .filter(o => said(o) !== 'cannot').sort((a, b) => Boolean(said(a)) - Boolean(said(b)))[0];
  // Sounds until this person has answered or somebody is there.
  const calling = () => { const o = mate(); return Boolean(o) && !said(o) && !o.answers.some(a => a.answer === 'there'); };
  const names = (answers, answer) => answers.filter(a => a.answer === answer && a.id !== id()).map(a => a.name).join(', ');

  function drawMate() {
    const o = mate();
    $('mate').hidden = !o;
    if (!o) return;
    const mine = said(o), there = names(o.answers, 'there'), going = names(o.answers, 'going');
    $('mate').classList.toggle('going', mine === 'going');
    $('mate-title').textContent = t(mine === 'there' ? 'mate.thereTitle' : mine === 'going' ? 'mate.goTitle' : 'mate.title', { who: o.name });
    $('mate-text').textContent = [o.zone === '-' ? '' : t('mate.place', { place: o.zone }), mine === 'there' ? '' : t(o.silent ? 'check.near' : 'mate.safe'), t('mate.care'),
      state.mine.emergency ? t('call', { who: state.mine.emergency }) : ''].filter(Boolean).join(' ');
    $('mate-who').textContent = [there && t('mate.otherThere', { who: there }), going && t('mate.otherGoing', { who: going })].filter(Boolean).join(' ');
    $('mate-yes').textContent = t(mine === 'going' ? 'mate.there' : 'mate.go');
    $('mate-yes').hidden = $('mate-no').hidden = mine === 'there';
  }

  function sayToMate(answer) {
    const o = mate();
    if (!o || Date.now() - state.saidMs < 1200) return; // a double tap must not say "with them" as well
    state.saidMs = Date.now();
    state.said[key(o)] = answer;
    tell('going', { worker_id: id(), helps: o.id, answer });
    draw();
  }

  // ---- what the worker sees ----

  // They pressed "I feel unwell": while it is waiting to be sent, and afterwards until a supervisor withdraws it
  // and this phone hears that. A report of how somebody feels does not go stale the way a heart rate does.
  const reported = () => Boolean(state.mine?.symptoms) || state.outbox.some(o => o.action === 'symptoms');

  // Without a signal the server's last word about the body is minutes old and this phone measures that better
  // itself. What it said about the place, and about the heat used up today, does not go stale with the heart
  // rate: nobody has measured the place cooler, so it is kept until the signal is back.
  function lastPlace() {
    const m = state.mine;
    if (m?.envOnly && RANK[m.level] >= RANK.caution) return m.level;
    return m?.heat?.over ? 'caution' : 'off';
  }

  // The worse of the server's verdict and the phone's own, so neither can hide the other's warning.
  function verdict() {
    if (!state.on) return { level: 'off' };
    const beating = Date.now() - state.hrMs < CFG.hrStaleMin * T.minuteMs;
    let own = state.frame?.level ?? 'starting';
    if (own === 'nodata' && beating) own = 'starting';
    if (reported()) own = 'critical';
    let theirs = online() ? state.mine.level : lastPlace();
    if (theirs === 'nodata' && beating) theirs = 'starting';
    if (theirs === 'off') theirs = 'starting';
    const level = RANK[theirs] >= RANK[own] || (own === 'starting' && theirs !== 'starting') ? theirs : own;
    return { level, place: level === theirs && theirs === 'high' && state.mine.envOnly, time: level === 'caution' && Boolean(state.mine.heat?.over) };
  }

  // Changes a part of the page only when it shows something new: a screen reader would read it again every second.
  const shown = new Map();
  function put(where, what, make) {
    if (shown.get(where) === what) return;
    shown.set(where, what);
    $(where).replaceChildren(...make());
  }

  function draw() {
    const m = state.mine;
    $('me').textContent = m ? [m.worker_id, m.name === m.worker_id ? '' : m.name].filter(Boolean).join(' ') : 'Heat Watch';
    const place = m?.zone && m.zone !== '-' ? m.zone : '', signal = !['strap', 'rest', 'watch'].includes(state.step) ? '' : online() ? t('online') : state.heardMs ? t('offline') : '…';
    put('where', place, () => (place ? [icon('place'), place] : [])); // the heat is judged by this place: they can see when it is wrong
    put('signal', signal, () => (signal ? [icon(online() ? 'signal' : 'nosignal'), signal] : []));
    $('signal').className = online() || !signal ? '' : 'bad';
    $('practice-label').hidden = !state.practice;
    const beating = Date.now() - state.hrMs < 15000;
    const hr = beating && state.hr ? String(state.hr) : '–';
    $('rest-hr').textContent = $('watch-hr').textContent = hr;
    if (state.step === 'strap') {
      const names = PLAYED && state.practice ? 'Strap' : sensors.list().filter(s => s.up).map(s => s.name).join(', ');
      if (names) $('strap-status').textContent = hr === '–' ? t('strap.waiting', { sensor: names }) : t('strap.beats', { sensor: names, beats: hr });
      $('strap-title').textContent = t(state.resumed ? 'strap.again' : 'strap.title');
      $('strap-next').hidden = !(names && hr !== '–');
      $('practise').hidden = Boolean(names) || state.resumed;
      $('connect').textContent = t(names ? 'strap.more' : 'strap.connect');
      $('connect').className = names ? '' : 'primary';
    }
    drawMate();
    if (state.step !== 'watch') return;

    const { level, place: tooHot, time } = verdict();
    const what = tooHot ? 'place' : time ? 'time' : level, shape = level === 'starting' ? 'off' : level, title = t(`${what}.title`), english = say(null, `${what}.title`);
    $('lamp').className = `lamp lvl-${shape}`;
    put('lamp-icon', shape, () => [lamp(shape)]);
    put('lamp-do', what, () => DO[what].map(icon));
    $('lamp-title').textContent = title;
    $('lamp-english').textContent = english === title ? '' : english; // so that anyone nearby can help
    $('lamp-text').textContent = [t(`${what}.text`), level === 'critical' && m?.emergency ? t('call', { who: m.emergency }) : ''].filter(Boolean).join(' ');
    const alarming = RANK[level] >= RANK.nodata;
    if (time && !state.toldTime) { // heard once: it is advice for the day, not an emergency
      state.toldTime = true;
      nudge([660, 880]);
    }
    $('quieten').hidden = !alarming || Date.now() < state.quietUntil;
    $('quieten-text').textContent = t(tooHot ? 'quiet.place' : level === 'nodata' ? 'quiet.nodata' : 'quiet.stopped');
    $('pretend').hidden = !PRETEND[state.practice]; // a practice strap has its own buttons, on the computer

    const unsent = state.queue.length;
    const lines = [], line = (text, picture, bad = false) => { if (text) lines.push({ text, picture, bad }); };
    if (state.outbox.some(o => o.action === 'symptoms')) line(t('unwell.waiting'), 'nosignal', true);
    else if (m?.symptoms) line(m.seen && !m.open ? t('unwell.seen', { who: m.seen.by }) : t('unwell.told'), 'tell');
    if (SEEN && waiting()) line(t('check.title'), 'ask');
    if (m?.help) {
      const there = names(m.help.answers, 'there'), going = names(m.help.answers, 'going');
      line(there ? t('help.there', { who: there }) : going ? t('help.going', { who: going }) : m.help.asked ? t('help.asked') : '', 'people');
    }
    if (m?.check?.said === 'helped') line(t('check.helped'), 'people');
    if (m?.cooling && !m.symptoms) {
      line(t('cooling', { min: m.cooling.minutes }), 'cool');
      if (m.cooling.ready === false) line(t('cooling.not'), 'sit');
    }
    if (state.on && !beating && RANK[level] > RANK.nodata) line(t('strap'), 'strap');
    if (state.on && !online()) line([t('alone'), unsent ? t('alone.later', { min: unsent }) : ''].filter(Boolean).join(' '), 'nosignal');
    if (state.note && Date.now() < state.noteUntil) line(state.note, state.notePicture);
    put('watch-note', JSON.stringify(lines), () => lines.map(({ text, picture, bad }) => {
      const li = document.createElement('li'), words = document.createElement('span');
      li.className = bad ? 'bad' : '';
      words.textContent = text;
      li.append(icon(picture), words);
      return li;
    }));

    const today = (row, text) => { $(`today-${row}`).hidden = !text; $(row === 'power' ? 'watch-info' : `${row}-text`).textContent = text; };
    const safe = state.on && !m?.cooling && RANK[level] < RANK.high; // or it says something more urgent than this
    today('drink', safe && !SEEN && m?.hot && m.waterMin ? t('drink.next', { min: Math.max(1, m.waterMin - state.hotMin) }) : '');
    today('pace', !safe || time || !online() || m?.pace == null || m.pace >= 60 ? '' : m.pace < 15 ? t('pace.none') : t('pace', { work: m.pace, rest: 60 - m.pace }));
    const h = state.on && m?.heat?.minutes != null ? m.heat : null, known = h && (h.hot || !h.unknown);
    today('heat', h ? t(known ? 'days' : 'days.start', { day: h.day, most: span(h.minutes), done: span(h.hot) }) : '');
    $('heat-bar').hidden = !known;
    $('heat-bar').value = known ? Math.min(100, (100 * h.hot) / Math.max(1, h.minutes)) : 0;
    $('heat-bar').className = h?.over ? 'full' : '';
    const charge = (what, n) => (n == null ? what : t('battery', { what, n }));
    const straps = FRAMED ? [m?.battery?.strap].filter(n => n != null).map(battery => ({ name: 'Strap', up: true, battery })) : sensors.list();
    const low = [state.battery, ...straps.map(s => s.battery)].some(v => v != null && v < 20);
    today('power', [...straps.map(s => charge(s.up ? s.name : t('reconnecting', { sensor: s.name }), s.battery)),
      state.battery == null ? null : charge(t('battery.phone'), state.battery), low ? t('battery.low') : null].filter(Boolean).join('. '));
    $('finish-text').textContent = t(state.on ? 'finish' : 'off.again');
    put('dim-lamp', shape, () => [lamp(shape)]);
    $('dim-text').textContent = `${title}${online() || !state.on ? '' : `. ${t('offline')}`}`;
    // Anything that needs a person wakes the screen again.
    if (alarming || calling() || state.outbox.length) $('dim').hidden = true;
  }

  // ---- alarm ----

  let audio = null;
  function sound(tones, loud = 0.5) {
    if (FRAMED) return; // the dashboard around it has its own
    try {
      audio ||= new AudioContext();
      audio.resume();
      tones.forEach((frequency, i) => {
        const osc = audio.createOscillator(), gain = audio.createGain(), at = audio.currentTime + i * 0.22;
        osc.type = 'square';
        osc.frequency.value = frequency;
        gain.gain.value = loud;
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + 0.18);
      });
    } catch { /* no audio on this phone */ }
  }
  // Once, and wakes the screen: worth knowing, but no emergency.
  function nudge(tones) {
    sound(tones, 0.3);
    buzz(400);
    $('dim').hidden = true;
    state.touchedMs = Date.now();
  }
  function alarm() {
    if (state.check) { // a question first, louder in its second half; then loud enough for people nearby to find them
      const { silent, since, end } = state.check;
      sound(silent ? [988, 740, 988, 740, 988, 740] : [660, 660], silent ? 1 : Date.now() > (since + end) / 2 ? 0.7 : 0.3);
      return buzz(silent ? [600, 150, 600] : [300, 100, 300]);
    }
    const { level, place } = state.step === 'watch' ? verdict() : { level: 'off' };
    if (calling() && (RANK[level] < RANK.high || place)) { // rising, unlike this person's own alarm
      sound([523, 659, 784]);
      buzz([200, 100, 200, 100, 200]);
      return;
    }
    if (state.step !== 'watch') return;
    if (level === 'critical' && state.mine.check?.said === 'helped') return; // someone is looking after them
    if (Date.now() < state.quietUntil && state.quietFor === (place ? 'place' : level)) return; // anything new sounds again
    state.quietUntil = 0;
    if (RANK[level] < RANK.nodata) return;
    state.alarms = (state.alarms ?? 0) + 1;
    if (level === 'nodata') return state.alarms % 5 ? undefined : sound([440, 440], 0.3);
    sound(level === 'critical' ? [988, 740, 988, 740, 988, 740] : [880, 880, 880]);
    buzz(level === 'critical' ? [600, 150, 600, 150, 600] : [500, 200, 500]);
  }

  // ---- questions that must not be answered by a pocket ----

  let answer = null, counting = null;
  function sure({ title, text, yes, no, countdown = false }, then) {
    clearInterval(counting);
    answer = then;
    $('sure-title').textContent = title;
    $('sure-text').textContent = text;
    $('sure-yes').textContent = yes;
    $('sure-no').textContent = no;
    if (!$('sure').open) $('sure').showModal();
    if (!countdown) return;
    // Doing nothing sends it: someone who is about to faint should not have to press twice.
    const end = Date.now() + T.countdownMs;
    const count = () => {
      const left = Math.ceil((end - Date.now()) / 1000);
      $('sure-title').textContent = `${title} ${Math.max(0, left)}…`;
      if (left <= 0) settle(true);
    };
    count();
    counting = setInterval(count, 200);
  }
  function settle(yes) {
    clearInterval(counting);
    if ($('sure').open) $('sure').close();
    const then = answer;
    answer = null;
    if (yes) then?.();
  }

  // ---- rest check ----

  let rest = null;
  class RestCheck {
    constructor() {
      this.start = Date.now();
      this.beats = [];
      this.timer = setInterval(() => this.show(), 250);
    }
    add(hr) { this.beats.push([Date.now() - this.start, hr]); }
    show() {
      const passed = Date.now() - this.start;
      $('rest-bar').value = Math.min(100, (100 * passed) / T.restMs);
      if (passed >= T.restMs) this.finish();
    }
    finish() {
      clearInterval(this.timer);
      rest = null;
      const settled = this.beats.filter(([at]) => at > T.restMs / 3).map(b => b[1]); // the first minute is settling down
      const hr = Math.round(mean(settled) ?? 0);
      const good = settled.length >= 5 && hr >= 35 && hr <= 90;
      $('rest-start').hidden = good;
      $('rest-start').textContent = t('rest.again');
      $('rest-done').hidden = !good;
      $('rest-skip').hidden = good;
      const lost = settled.length < 5;
      $('rest-title').textContent = t(good ? 'rest.good' : lost ? 'rest.lost' : 'rest.high', { beats: hr });
      $('rest-text').textContent = t(good ? 'rest.saved' : lost ? 'rest.lostText' : 'rest.highText');
      if (good) {
        state.mine.profile = { ...state.mine.profile, restHr: hr }; // in case there is no signal
        if (!state.practice) tell('baseline', { worker_id: id(), rest_hr: hr });
      }
      draw();
    }
    cancel() { clearInterval(this.timer); rest = null; }
  }

  // ---- steps ----

  // What they said about their sleep, sent once unless they change it.
  const SLEEP = ['slept', 'slept-before', 'awake'];
  const answered = field => ($(field).value === '' ? undefined : Number($(field).value));
  function tellSleep() {
    const said = { hours_slept: answered('slept'), slept_before: answered('slept-before'), hours_awake: answered('awake') }, text = JSON.stringify(said);
    if (state.practice || text === '{}' || text === state.sleptSent) return;
    state.sleptSent = text;
    tell('baseline', { worker_id: id(), ...said });
  }
  // From the rest check to work. Someone who has hardly slept is told to talk to their supervisor first.
  function ready() {
    tellSleep();
    const awake = answered('awake'), sleep = { hoursSlept: answered('slept'), sleptBefore: answered('slept-before'), wokeAt: awake == null ? null : -60 * awake };
    const band = state.practice ? 'fine' : tiredBand(tiredness(sleep, 0)?.points ?? 0);
    if (band === 'stop') return sure({ title: t('tired.title'), text: t('tired.text'), yes: t('tired.start'), no: t('tired.no') }, startShift);
    startShift();
    if (band === 'watch') note(t('tired.watch'), 120000);
    draw();
  }

  function startShift() {
    rest?.cancel();
    tellSleep();
    motion.touched(Date.now());
    Object.assign(state, { on: true, note: '', quietUntil: 0, touchedMs: Date.now() });
    if (state.mine.duty === 'done') tell('duty', { worker_id: id(), on: true, practice: state.practice ? true : undefined });
    sound([880, 880]); // so the volume is right before it matters
    buzz(300);
    stayAwake();
    if (!FRAMED) history.pushState('on duty', '');
    if (PLAYED) pretend(null); // from here on the demo's own readings
    go('watch');
  }

  function signedOff() {
    const by = state.mine.offBy;
    stop();
    note(by ? t('off.by', { who: by }) : t('off.done'), Infinity);
    draw();
  }

  function finish() {
    if (!state.on) return PLAYED ? startShift() : go('strap'); // the strap has to be connected again
    sure({ title: t('finish.title'), text: t('finish.text'), yes: t('finish'), no: t('finish.no') }, async () => {
      // The server refuses this too, but this phone may see the danger up to a minute earlier.
      const { level, place } = verdict();
      const unwell = reported();
      if (unwell || (RANK[level] >= RANK.high && !place)) {
        note(t(unwell ? 'finish.unwell' : 'finish.danger'));
        return draw();
      }
      state.note = '';
      const sent = await tell('duty', { worker_id: id(), on: false });
      if (state.mine.duty === 'done') return signedOff();
      if (!sent && state.token) note(t('finish.offline'), Infinity);
      draw(); // or the supervisor has to do it, and the note says why
    });
  }

  function feelUnwell() {
    sound([660], 0.3);
    sure({ title: t('unwell.title'), text: t('unwell.text'), yes: t('unwell.send'), no: t('unwell.cancel'), countdown: true },
      () => { tell('symptoms', { worker_id: id(), on: true }).then(draw); draw(); });
  }

  // Said before anybody agrees to anything, and again at the strap.
  const wrongBrowser = () => (navigator.bluetooth || FRAMED ? '' : /iPhone|iPad/.test(navigator.userAgent)
    ? 'This iPhone browser cannot use Bluetooth sensors. Use an Android phone, or open the link in the Bluefy browser.'
    : 'This browser cannot use Bluetooth sensors. Use Chrome on an Android phone.');
  async function connect(where) {
    if (PLAYED) return pretend('Resting');
    window.DeviceMotionEvent?.requestPermission?.().catch(() => {}); // iPhones ask before a page may feel movement
    if (wrongBrowser()) {
      if (where === 'watch-note') note(wrongBrowser());
      else $(where).textContent = wrongBrowser();
      return draw();
    }
    $('connect').disabled = $('add-sensor').disabled = true;
    try {
      const name = await sensors.add();
      if (where === 'watch-note') note(t('strap.added', { sensor: name }));
    } catch (e) {
      const text = e.name === 'NotFoundError' ? t('strap.none') : `Could not connect: ${e.message}.`;
      if (where === 'watch-note') note(text);
      else $(where).textContent = text;
    } finally {
      $('connect').disabled = $('add-sensor').disabled = false;
      draw();
    }
  }

  // The page only works while it is showing, so the screen has to stay on.
  let lock = null;
  async function stayAwake() {
    if (FRAMED) return;
    try { lock = await navigator.wakeLock.request('screen'); } catch { lock = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (state.on && (!lock || lock.released)) stayAwake();
    draw();
  });

  // ---- language ----

  function translate() {
    document.querySelectorAll('[data-say]').forEach(n => { n.textContent = t(n.dataset.say); });
    const m = state.mine;
    if (m) {
      $('agree-title').textContent = t('hello', { who: m.name });
      $('agree-who').textContent = `${t('sees.text', { site: m.site || t('sees.site') })} ${m.retainDays ? t('sees.days', { days: m.retainDays }) : t('sees.kept')}`;
      $('agree-mates').hidden = !m.workmates;
      $('agree-moves').hidden = !m.stillMin;
      $('agree-push').hidden = !m.push;
      $('agree-medical').hidden = !m.medical;
      $('agree-rights').textContent = t('rights.ask', { who: m.privacy || t('rights.who') });
    }
    $('browser').textContent = wrongBrowser();
    $('browser').hidden = !wrongBrowser();
    draw();
  }
  async function choose(language) {
    try {
      const words = language ? (await call(`words?language=${encodeURIComponent(language)}`)).words : null;
      Object.assign(state, { language, words });
      store.set('language', language);
      store.set('words', words);
    } catch { /* no signal: it stays as it was */ }
    $('language').value = state.language;
    translate();
  }
  function offerLanguages(names) {
    $('language').replaceChildren(...['', ...names].map(n => Object.assign(document.createElement('option'), { value: n, textContent: n || 'English' })));
    $('language').value = names.includes(state.language) ? state.language : '';
    $('language-field').hidden = !names.length;
    if (state.language !== $('language').value) return choose(''); // no longer offered
    if (state.language) choose(state.language); // the latest wording
  }
  $('language').addEventListener('change', e => choose(e.target.value));

  // ---- wiring ----

  fill();
  for (const field of SLEEP) { // nothing chosen for them: a guess would count as an answer
    $(field).append(...['', ...Array(field === 'awake' ? 25 : 13).keys()].map(n => Object.assign(document.createElement('option'), { value: n, textContent: n === '' ? '–' : n })));
  }
  for (const kind of Object.keys(PRETEND)) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: kind });
    b.dataset.pretend = kind;
    b.addEventListener('click', () => pretend(kind));
    $('pretend').append(b);
  }
  $('agree').addEventListener('click', () => {
    store.set('agreed', agreement());
    if (!PLAYED) tell('consent', { worker_id: id() });
    run();
    go('strap');
  });
  $('disagree').addEventListener('click', () => { // whatever they agreed to before
    store.set('agreed', null);
    stop();
    clearInterval(ticker);
    go('no');
  });
  $('again').addEventListener('click', () => go('agree'));
  $('connect').addEventListener('click', () => connect('strap-status'));
  $('add-sensor').addEventListener('click', () => connect('watch-note'));
  $('strap-next').addEventListener('click', () => {
    if (state.resumed) return startShift(); // no rest check in the middle of work
    $('rest-start').textContent = t('rest.start');
    $('rest-title').textContent = t('rest.title');
    $('rest-text').textContent = t('rest.text');
    $('rest-start').hidden = false;
    $('rest-done').hidden = true;
    $('rest-skip').hidden = false;
    $('rest-bar').value = 0;
    stayAwake();
    go('rest');
  });
  $('practise').addEventListener('click', () => {
    pretend('Resting');
    startShift();
  });
  $('rest-start').addEventListener('click', () => {
    $('rest-start').hidden = true;
    $('rest-title').textContent = t('rest.now');
    $('rest-text').textContent = t('rest.text');
    rest = new RestCheck();
  });
  $('rest-done').addEventListener('click', ready);
  $('rest-skip').addEventListener('click', ready);
  $('unwell').addEventListener('click', feelUnwell);
  $('check-fine').addEventListener('click', () => pressCheck('fine'));
  $('check-unwell').addEventListener('click', () => answerCheck('unwell'));
  $('check-with').addEventListener('click', () => pressCheck('helped'));
  $('check').addEventListener('cancel', e => e.preventDefault());
  $('quieten').addEventListener('click', () => {
    const { level, place } = verdict();
    Object.assign(state, { quietUntil: Date.now() + T.quietMs * (place ? PLACE_QUIET : 1), quietFor: place ? 'place' : level });
    draw();
  });
  $('mate-yes').addEventListener('click', () => sayToMate(said(mate()) === 'going' ? 'there' : 'going'));
  $('mate-no').addEventListener('click', () => sayToMate('cannot'));
  $('finish').addEventListener('click', finish);
  $('sure-yes').addEventListener('click', () => settle(true));
  $('sure-no').addEventListener('click', () => settle(false));
  $('sure').addEventListener('cancel', () => settle(false));

  // A dark screen saves the battery and catches accidental touches: the first tap only wakes it.
  document.addEventListener('pointerdown', () => { state.touchedMs = Date.now(); });
  $('dim').addEventListener('click', () => { $('dim').hidden = true; state.touchedMs = Date.now(); });
  setInterval(watchOver, 250);
  setInterval(() => {
    alarm();
    if (state.step === 'watch' && !$('sure').open && !state.check && RANK[verdict().level] < RANK.nodata && !calling() && !state.outbox.length && Date.now() - state.touchedMs > T.dimMs) $('dim').hidden = false;
  }, 3000);
  const readBattery = b => { state.battery = Math.round(b.level * 100); };
  navigator.getBattery?.().then(b => { readBattery(b); b.addEventListener('levelchange', () => readBattery(b)); }).catch(() => {});
  setInterval(() => sensors.readBatteries(), 600000);
  // Without signal the page cannot be opened again, so leaving it by accident is made hard.
  window.addEventListener('beforeunload', e => { if (state.on && !FRAMED) e.preventDefault(); });
  window.addEventListener('popstate', () => { // the Back button
    if (!state.on || FRAMED) return;
    history.pushState('on duty', '');
    note(t('keep'));
    draw();
  });

  // Whoever agreed to less than is done now is asked again.
  const agreement = () => [id(), state.mine.workmates && 'workmates', state.mine.stillMin && 'moves', state.mine.push && 'messages', state.mine.medical && 'earlier shifts'].filter(Boolean).join(' and ');

  async function begin() {
    const linked = new URLSearchParams(location.hash.slice(1)).get('pair');
    if (location.hash && !FRAMED) history.replaceState(null, '', location.pathname);
    if (FRAMED) state.token = sessionStorage.getItem('heat-token'); // the one of the dashboard around it
    $('step-watch').inert = Boolean(SEEN);
    if (linked && linked !== state.token && linked !== store.get('code')) { // a new code: nothing kept for the last worker may be sent as this one
      Object.assign(state, { token: linked, queue: [], outbox: [], rows: [] });
      store.set('token', linked);
      store.set('rows', []);
      store.set('queue', []);
      store.set('outbox', []);
      for (const k of ['agreed', 'mine', 'code']) store.set(k, null);
    }
    if (!location.protocol.startsWith('http')) {
      $('none-text').textContent = 'This page only works when opened from the code shown in the control room.';
      return go('none');
    }
    if (!state.token) return go('none');
    draw();
    try {
      await call(ASK);
    } catch (e) {
      if (e instanceof Refused) return unlink();
      // Opened again underground, after the phone went off: it carries on by itself with what it knows.
      const kept = store.get('mine');
      if (!kept || !store.get('agreed')) {
        $('none-title').textContent = 'No connection';
        $('none-text').textContent = `Cannot reach Heat Watch (${e.message}). Check that the phone is on the right Wi-Fi. Trying again…`;
        go('none');
        return setTimeout(begin, 3000);
      }
      Object.assign(state, { mine: kept, heardMs: 1 });
    }
    Object.assign(CFG, state.mine.limits);
    offerLanguages(state.mine.languages ?? []);
    translate();
    if (FRAMED) {
      const first = PLAYED && LINK.get('step') === 'agree';
      go(first ? 'agree' : 'watch');
      if (first) return;
      follow();
      draw();
      return run();
    }
    const known = Date.now() - (state.mine.keptMs ?? Date.now()) < 12 * 3600000; // not yesterday's shift
    state.resumed = known && state.mine.duty === 'on' && !state.mine.practice && state.mine.minute - state.mine.dutyAt > 10;
    flushOutbox();
    const agreed = store.get('agreed') === agreement();
    if (agreed) run();
    go(agreed ? 'strap' : 'agree');
  }
  // A new code opened in this same tab changes only the end of the address, which does not reload the page.
  window.addEventListener('hashchange', () => {
    if (FRAMED) return location.reload();
    if (!/pair=/.test(location.hash)) return;
    stop();
    clearInterval(ticker);
    begin();
  });
  translate();
  begin();
  // Kept on this phone, the page opens without signal too. Browsers refuse while the phone does not trust the certificate.
  if (!FRAMED && navigator.serviceWorker && location.protocol.startsWith('http')) {
    const before = navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(() => before?.postMessage('keep')).catch(() => {});
  }
})();
