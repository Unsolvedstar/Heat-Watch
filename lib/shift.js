// One shift: a model per worker, minute buckets and alerts, rebuilt from the journal on restart.
'use strict';
const fs = require('node:fs');
const { Profiler, CFG, WORK, recovery, saEnvironment, worstPlace, workMinutesIn, kitLoad, CLOTHES, placement } = require('../src/model.js');
const { AlertLog, ACTIONS, RANK, PATIENCE, rankOf } = require('../src/alerts.js');
const { HEAT_WBGT } = require('./heat.js');
const secure = require('./secure.js');

const MAX_WORKERS = 2000;
const MAX_SAMPLES_PER_MIN = 120; // per worker: contains a faulty or hostile sensor
const MAX_LATE_PER_MIN = 1500;
const STALE_S = 90; // a reading with a clock time may be this old and still count as current
const LATE_MAX_S = 14 * 3600;
const KEEP_MIN = 14 * 60;
const RECENT_MIN = 100; // sent on a dashboard's first load; older minutes come from /api/history
const MANUAL_ENV_MIN = 120; // a temperature typed in by hand counts for this long
const HOT_BANDS = new Set(['hot', 'abnormal']); // SA classes B and A: these are the ones that raise a level by themselves
const SA_NAMES = { hot: 'hot', abnormal: 'abnormally hot' };
const BACK_ON_MIN = 2; // readings this long after signing off mean the person is still working
const FRESH_MIN = 6 * 60; // signed off for this long: the estimate starts again from rest
const LONG_DUTY_MIN = 16 * 60; // on duty this long with nobody signing them off: longer than any shift
const PHONE_MS = 60000; // a phone heard from this recently is in touch
const HELP_ANSWERS = ['going', 'there', 'cannot'];
const CHECK_ANSWERS = ['fine', 'unwell', 'silent', 'helped'];
const ANSWER_MIN = 3; // asked by the control room and nothing heard for this long: the alarm, even if their phone is out of reach
const NO_ANSWER = 'Not answering the control room';
const NOT_MOVING = 'Not moving, and not answering their phone';
const WITH_THEM = 'Someone is with them';
const FIELDS = { // wire name -> model name
  hr_bpm: 'hr', rmssd_ms: 'rmssd', skin_temp_c: 'skin', core_sensor_c: 'coreSensor', wbgt_c: 'wbgt', tnwb_c: 'tnwb', tg_c: 'tg',
  wb_c: 'wb', db_c: 'db', metabolic_w: 'metabolicW',
};
const ENV_KEYS = ['wbgt', 'tnwb', 'tg', 'wb', 'db'];
const BODY_KEYS = ['hr', 'rmssd', 'skin', 'coreSensor'];
const LIMITS = ['coreCritical', 'coreCaution', 'psiCritical', 'riskCaution', 'riskHigh', 'riskCritical'];
const PRACTICE = 'PRACTICE: pretend readings, not a real person';
const CONTROL = 'the control room'; // whoever is at the shared computer, unless they gave a name
const BUILT_IN = { ...CFG }; // before any thresholds file is applied

class BadRequest extends Error {}
const need = (ok, message) => { if (!ok) throw new BadRequest(message); };
const validId = id => typeof id === 'string' && /^[\w.-]{1,40}$/.test(id);
const text = (v, fallback, max = 60) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);
// Workers in danger, or who feel unwell, need a supervisor to sign them off.
const maySignOff = ({ level, envOnly, symptoms }) => !symptoms && (envOnly || !['high', 'critical'].includes(level));
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const round = x => (typeof x === 'number' ? Math.round(x * 100) / 100 : x);

// Past minutes keep what charts and review need; the breakdown of the risk is latest-only.
function compact(f) {
  const out = { t: f.t, level: f.level, reasons: f.reasons, envOnly: f.envOnly };
  for (const k of ['risk', 'ct', 'psi', 'hr', 'skin', 'coreSensor', 'wbgt', 'wbgtLimit', 'rmssd', 'hrvDrop', 'wb', 'saBand', 'saBy']) {
    out[k] = round(f[k]);
  }
  if (f.lostOnly) out.lostOnly = true;
  if (f.late) out.late = true;
  if (f.practice) out.practice = true;
  return out;
}

class Shift {
  // only: read a finished journal for this one worker, to look back at their shift.
  constructor({ journal = null, speed = 1, now = Date.now, key = null, mirror = null, limits = null, only = null } = {}) {
    this.limits = limits; // approved threshold file, or null for built-in values
    this.mirror = mirror;
    this.mirrorQueue = Promise.resolve();
    this.mirrorTurn = 0; // of the whole copy that the queued lines belong to
    this.problems = new Map(); // shown to the control room
    this.workmates = true; // the phones of people nearby ask them to help someone who is Critical
    this.waterMin = 30; // minutes in the heat between reminders to drink; 0 for none
    this.stillMin = 5; // minutes without moving before a phone asks its owner if they are all right; 0 for never
    this.version = 0; // bumped whenever what a dashboard sees changes
    this.journal = journal;
    this.key = null; // set once the journal's header has been read or written
    this.speed = speed;
    this.clock = now;
    this.workers = new Map();
    this.zones = new Map();
    this.work = new Map(); // zone -> how hard the work is there, a key of WORK
    this.alerts = new AlertLog();
    this.log = []; // what people did, for the report
    this.ended = false;
    this.lastEvent = 0;
    this.closed = -1; // last minute fed to the models
    this.startMs = now();
    this.startLimits = limits?.values ?? {};
    const lines = journal && fs.existsSync(journal)
      ? fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean) : [];
    if (!lines.length) {
      if (journal && key) {
        const header = secure.newHeader(key);
        fs.writeFileSync(journal, header.line + '\n');
        this.key = header.key;
      }
      this.write({ type: 'start', startMs: this.startMs, speed, limits: this.startLimits });
      this.copyToMirror();
      return;
    }
    this.key = secure.journalKey(lines[0], key);
    const inForce = { ...CFG };
    lines.forEach((line, i) => {
      if (i === 0 && this.key) return;
      let event;
      try {
        event = JSON.parse(this.key ? secure.open(this.key, line) : line);
      } catch {
        if (i === lines.length - 1) { // torn final write after a crash: drop it
          fs.writeFileSync(journal, lines.slice(0, i).join('\n') + '\n');
          return;
        }
        throw new Error(`Journal ${journal} is corrupt at line ${i + 1}.`);
      }
      if (event.type === 'start') {
        // Replaying under other thresholds would silently rewrite what the control room was told.
        const sorted = o => JSON.stringify(Object.entries(o || {}).sort());
        this.otherLimits = sorted(event.limits) !== sorted(limits?.values);
        this.startLimits = event.limits || {};
        if (this.otherLimits) Object.assign(CFG, BUILT_IN, this.startLimits);
        this.startMs = event.startMs;
        this.speed = event.speed;
        return;
      }
      if (only && !['env', 'work', 'ack', 'end'].includes(event.type) && (event.info?.id ?? event.id) !== only) return;
      this.advance(event.m);
      this.apply(event);
      this.lastEvent = event.m;
    });
    Object.assign(CFG, inForce);
    if (this.otherLimits && !this.over() && this.worked()) {
      throw new Error('This shift started with different thresholds. Use the same file, or --new-shift.');
    }
    this.copyToMirror();
  }

  mirrorTask(task) {
    if (!this.mirror) return;
    // Queued and asynchronous, so a slow second disk cannot stall monitoring.
    const turn = this.mirrorTurn;
    this.mirrorQueue = this.mirrorQueue.then(() => (turn === this.mirrorTurn ? task() : null)).catch(e => {
      this.problems.set('mirror', `The second copy of the shift is not being written (${e.code || e.message}).`);
    });
  }

  // Runs once at start-up, before any line is queued, so nothing is copied twice.
  copyToMirror() {
    if (!this.journal || !this.mirror) return;
    try {
      fs.copyFileSync(this.journal, this.mirror);
    } catch (e) {
      this.mirrorTask(() => Promise.reject(e));
    }
    this.mirrorReady = true;
  }

  // Another place for the second copy from now on, or none. Also mends one that has missed something.
  mirrorTo(file) {
    this.mirrorQueue = this.mirrorQueue.then(() => {
      this.mirrorTurn++; // lines still waiting are in the journal already, and so in the copy made now
      this.mirrorReady = false;
      this.mirror = file;
      this.problems.delete('mirror');
      this.copyToMirror();
    });
  }

  minute() { return Math.max(0, Math.floor(((this.clock() - this.startMs) * this.speed) / 60000)); }

  // Closed by someone, or left behind: nothing has happened for four hours.
  over() { return this.ended || this.minute() - this.lastEvent > 4 * 60; }
  worked() { return this.alerts.items.length > 0 || [...this.workers.values()].some(w => w.frames.length || w.duty !== 'waiting'); }

  write(event) {
    if (!this.journal) return;
    const plain = JSON.stringify(event);
    const line = (this.key ? secure.seal(this.key, plain) : plain) + '\n';
    try {
      fs.appendFileSync(this.journal, line);
    } catch (e) {
      // Keep monitoring even if the disk fails, and say so.
      this.problems.set('journal', `The shift is NOT being saved (${e.code || e.message}). A restart would lose it.`);
    }
    const to = this.mirror;
    if (this.mirrorReady) this.mirrorTask(() => fs.promises.appendFile(to, line));
  }

  record(event) {
    event.m = this.minute();
    this.advance(event.m);
    this.write(event);
    this.apply(event);
    this.lastEvent = event.m;
  }

  // Close every minute before `target`.
  advance(target = this.minute()) {
    while (this.closed < target - 1) this.closeMinute(this.closed + 1);
  }

  // Not started or signed off means silence is expected, so nothing is assessed and nothing alerts.
  active(w) { return w.duty === 'on' || w.model.symptoms || w.model.silent != null; }

  envFor(zone, m) {
    const z = this.zones.get(zone);
    return z && (z.m === m || (z.manual && m >= z.m && m - z.m < MANUAL_ENV_MIN)) ? z.env : null;
  }

  closeMinute(m) {
    const busy = new Set(), long = [];
    for (const w of this.workers.values()) {
      if (this.active(w) && !w.practice) busy.add(w.zone);
      if (w.duty === 'on' && !w.practice && m - w.dutyAt >= LONG_DUTY_MIN) long.push(w);
      const missed = w.late.length ? this.refit(w) : null;
      const bucket = w.bucket?.m === m ? w.bucket : null;
      const env = this.envFor(w.zone, m);
      let level = 'off';
      if (w.check?.by && !w.check.said && m - w.check.since >= ANSWER_MIN) this.unanswered(w, m, NO_ANSWER);
      if (this.active(w)) {
        let frame;
        if (bucket || env) {
          const sample = { t: m, ...env, metabolicW: WORK[this.work.get(w.zone)] };
          if (w.offDuty) sample.offDuty = w.offDuty;
          w.offDuty = null;
          if (bucket) {
            for (const [k, v] of Object.entries(bucket.values)) sample[k] = mean(v);
            if (bucket.rr.length) sample.rr = bucket.rr;
          }
          frame = w.model.push(sample);
        } else {
          frame = w.model.assess(m);
        }
        this.timeInHeat(w, frame);
        level = frame.level;
        this.publish(w, frame);
      }
      if (missed && RANK[missed.level] > RANK[level]) this.alerts.late(w.id, m, missed);
    }
    this.oldReadings(m, busy);
    this.stillOnDuty(m, long);
    this.closed = m;
  }

  // Nobody works this long. Where crews overlap a shift is never closed by itself, so a worker the control room
  // forgot stays on duty for days: their day in the heat never ends and they are stuck on "Enough heat for today".
  // Heat Watch must not sign anybody off itself — whoever does takes responsibility for them — so it asks instead.
  stillOnDuty(m, long) {
    if (!long.length) return void this.problems.delete('duty');
    const who = long.map(w => `${w.name || w.id} (${Math.floor((m - w.dutyAt) / 60)} h)`).sort();
    this.problems.set('duty', `Sign off ${who.join(', ')} if they have finished. They have been on duty longer than`
      + ' any shift, and until somebody does, their day in the heat does not end, so they stay on "Enough heat for today".');
  }

  // A reading that has run out does not mean the place has cooled down. Everyone there quietly falls back to
  // their own heart rates, so a hot place stops warning anybody and the dashboard reads "No alarm". The control
  // room is told to measure again rather than left to spot the pale card.
  oldReadings(m, busy) {
    // Old enough that it has gone from the workers' own frames too (CFG.envStaleMin), so nothing is warning now.
    const stale = [...this.zones]
      .filter(([zone, z]) => busy.has(zone) && !this.envFor(zone, m) && m - z.m >= CFG.envStaleMin
        && HOT_BANDS.has(saEnvironment(z.env)?.band))
      .map(([zone, z]) => `${zone} (${SA_NAMES[saEnvironment(z.env).band]}, ${m - z.m} min ago)`)
      .sort();
    if (!stale.length) return void this.problems.delete('reading');
    this.problems.set('reading', `Measure the temperature again in ${stale.join(', ')}. It was above the guideline`
      + ' there and the last reading has run out, so Heat Watch no longer warns anybody about the place itself.');
  }

  // Minutes in the heat this shift, against what is advised for someone who is not used to it (lib/heat.js).
  timeInHeat(w, frame) {
    if (w.duty !== 'on' || w.practice) return;
    const cool = Boolean(w.cooling) || (frame.wbgt != null && frame.wbgt < HEAT_WBGT);
    if (!cool) w.heat[frame.wbgt == null ? 'unknown' : 'hot']++;
    // Said for as long as they stay: whoever has gone to a cooler place did the right thing.
    w.heat.over = !cool && w.plan?.minutes != null && w.heat.hot >= w.plan.minutes;
    if (!w.heat.over) return;
    frame.reasons.push(`Enough heat for today: ${w.heat.hot} min, and ${w.plan.minutes} min is advised on day ${w.plan.day}`);
    if (frame.level === 'normal') frame.level = 'caution';
  }

  publish(w, frame) {
    this.version++;
    if (w.practice) {
      frame.practice = true;
      frame.reasons.unshift(PRACTICE);
    }
    const last = w.frames[w.frames.length - 1];
    if (last && last.t === frame.t) {
      w.frames[w.frames.length - 1] = frame;
    } else {
      if (last) w.frames[w.frames.length - 1] = compact(last);
      w.frames.push(frame);
    }
    if (w.frames.length > KEEP_MIN) w.frames.shift();
    const alert = this.alerts.update(w.id, frame);
    if (alert && w.model.silent && w.check) w.check.alert ??= alert.id;
    // Workmates are asked by themselves while someone is Critical, or by a supervisor until that is called off.
    if (frame.level === 'critical') { if (!w.help) this.askHelp(w, null, frame.t); }
    else if (w.help && (w.help.by == null || w.help.stopped)) w.help = null;
  }

  // ---- are they all right? ----

  // No answer. They may be lying somewhere, so this is Critical whatever their readings say.
  unanswered(w, m, why) {
    w.check = { ...w.check, said: 'silent', at: m, alert: null };
    w.model.silent = why;
    this.alerts.current.delete(w.id); // a new alert, even if they were Critical already
    this.log.push({ m, type: 'silent', id: w.id, why });
  }

  // Heard from after all, or somebody has reached them: said is their answer, or null.
  settled(w, said, m) {
    const was = w.model.silent;
    w.check = said ? { ...w.check, said, at: m } : null;
    w.model.silent = null;
    this.version++;
    if (!was) return;
    if (!this.active(w)) return void this.alerts.current.delete(w.id);
    const frame = w.model.assess(Math.max(0, this.closed));
    this.alerts.current.set(w.id, rankOf(frame)); // so that getting worse after this alerts again
    this.publish(w, frame);
  }

  // Show a change now rather than at the end of the minute.
  showNow(w) { this.publish(w, w.model.assess(Math.max(0, this.closed))); }

  // ---- help from workmates ----

  askHelp(w, by, m) {
    w.help = { since: m, by, stopped: null, answers: [] };
    this.log.push({ m, type: 'help', id: w.id, by });
  }
  wanted(w) { return this.workmates && w.help != null && !w.help.stopped; }

  near(mate, w) { return mate !== w && mate.duty === 'on' && mate.zone === w.zone && mate.practice === w.practice; }

  // Someone who is in danger or recovering must not be sent to help. A hot place alone is no reason: they are both in it.
  fitToHelp(mate, w) {
    const f = mate.frames.at(-1);
    return this.near(mate, w) && !mate.model.symptoms && !mate.cooling && !(f && RANK[f.level] >= RANK.high && !f.envOnly);
  }

  // Whose phones are asking them now.
  asked(w) { return [...this.workers.values()].filter(x => this.clock() - x.phoneMs < PHONE_MS && this.fitToHelp(x, w)); }

  helpState(w) {
    if (!this.wanted(w)) return null;
    const { since, by, answers } = w.help;
    return { since, by, answers, asked: this.asked(w).map(x => x.id) };
  }

  // Late readings correct the estimate from here on. The levels the control room was shown stay as
  // they were: those minutes are only filled in and marked. Returns the worst level that was missed.
  refit(w) {
    const rows = new Map(w.model.history.map(r => [r.t, r]));
    const filled = new Set();
    for (const late of w.late) {
      const have = rows.get(late.t);
      if (have?.hr != null) continue; // it had arrived in time after all
      rows.set(late.t, { metabolicW: WORK[this.work.get(w.zone)], ...have, ...late });
      filled.add(late.t);
    }
    w.late = [];
    if (!filled.size) return null;
    const model = new Profiler(w.model.p);
    const frames = new Map(w.frames.map(f => [f.t, f]));
    let missed = null;
    for (const row of [...rows.values()].sort((a, b) => a.t - b.t)) {
      const f = model.push(row);
      if (!filled.has(row.t)) continue;
      const shown = frames.get(row.t) ?? { level: 'off', reasons: [], envOnly: false };
      frames.set(row.t, { ...compact(f), level: shown.level, reasons: shown.reasons, envOnly: shown.envOnly, late: true,
        ...(w.practice ? { practice: true } : {}) });
      const rank = f.envOnly ? 0 : RANK[f.level];
      if (rank < RANK.high || rank <= RANK[shown.level]) continue;
      if (!missed || rank > RANK[missed.level]) missed = { level: f.level, from: row.t, to: row.t, reasons: f.reasons };
      else if (rank === RANK[missed.level]) missed.to = row.t;
    }
    model.symptoms = w.model.symptoms;
    model.silent = w.model.silent;
    w.model = model;
    w.frames = [...frames.values()].sort((a, b) => a.t - b.t).slice(-KEEP_MIN);
    w.rev++; // dashboards fetch this worker's history again
    this.version++;
    return missed;
  }

  register(info) {
    this.version++;
    let w = this.workers.get(info.id);
    if (!w) {
      w = {
        id: info.id, frames: [], bucket: null, late: [], lateBucket: { m: -1, n: 0 }, rev: 0, model: new Profiler(info.profile),
        duty: 'waiting', dutyAt: null, offBy: null, offDuty: null, cooling: null, practice: false, seenMs: null, battery: null,
        // hot/unknown are minutes in the heat since this spell of work began; `before` is what earlier spells of
        // the same shift added up to, so the report still shows the whole shift.
        help: null, phoneMs: null, plan: null, heat: { hot: 0, unknown: 0, over: false, before: 0 }, fresh: false,
        check: null, // the last question whether they are all right: { since, by (null: their phone), said, at, alert }
        moves: null, // does their phone notice when they stop moving?
        given: {}, // what was said about them; the model fills in the rest
        past: [], // minutes fed to an earlier model of this shift
      };
      this.workers.set(info.id, w);
    } else {
      Object.assign(w.model.p, info.profile);
    }
    Object.assign(w, { name: info.name, zone: info.zone, note: info.note });
    Object.assign(w.given, info.profile);
  }

  // A fresh estimate. What was really measured so far is kept for the download.
  restart(w) {
    if (!w.practice) w.past.push(...w.model.history);
    w.model = new Profiler(w.model.p);
  }

  // Pretend readings must never shape the estimate for a real person, nor real ones a practice.
  practise(w, on) {
    if (w.practice === on) return;
    this.version++;
    this.restart(w);
    w.practice = on;
    w.help = w.check = null;
  }

  duty(w, on, by, m) {
    this.version++;
    if (on && w.duty === 'done') {
      if (m - w.dutyAt >= FRESH_MIN) {
        this.restart(w);
        // A fresh spell of work, so a fresh day's worth of heat is advised: a shift nobody closes can run for
        // days where crews overlap, and then nothing would ever start again. Site.setDuty counted the last one.
        // `fresh` tells whoever keeps the durable record, because a strap that starts sending brings somebody
        // back on duty by itself, with nobody in the control room pressing anything (see the sample in apply).
        w.heat = { hot: 0, unknown: 0, over: false, before: w.heat.before + w.heat.hot };
        w.fresh = true;
        for (const k of ['hoursSlept', 'sleptBefore', 'wokeAt']) delete w.given[k]; // they have slept since
      } else {
        w.offDuty = [w.dutyAt, m];
      }
    }
    Object.assign(w, { duty: on ? 'on' : 'done', dutyAt: m, offBy: on ? null : by, cooling: null });
    this.log.push({ m, type: on ? 'on' : 'off', id: w.id, by, symptoms: w.model.symptoms || undefined });
    if (on) return;
    // Whoever signs a worker off takes over responsibility for them.
    w.help = w.check = null;
    w.model.silent = null;
    w.model.symptoms = false;
    w.model.held = { rank: 0, belowSince: null };
    w.model.heldBody = { rank: 0, belowSince: null };
    this.alerts.current.delete(w.id);
  }

  // Is there an unanswered alert that already says this person feels unwell?
  toldUnwell(id) { return this.alerts.items.some(a => a.workerId === id && a.ackBy == null && a.reasons.includes('Symptoms reported')); }

  cool(w, on, by, m) {
    if (Boolean(w.cooling) === on) return;
    this.version++;
    // Back before the readings allowed it: kept for the report.
    const against = on ? [] : this.recovered(w).against;
    w.cooling = on ? { since: m, by } : null;
    this.log.push({ m, type: on ? 'cooling' : 'back', id: w.id, by, ...(against.length ? { against } : {}) });
  }

  // Does anything still speak against going back to work?
  recovered(w) {
    const f = w.frames.at(-1);
    return recovery(f && f.t >= this.closed - 1 ? f : null, w.model.p.restHr, w.model.symptoms);
  }

  apply(e) {
    const w = this.workers.get(e.id);
    if (e.type === 'worker') {
      this.register(e.info);
    } else if (e.type === 'remove') {
      this.workers.delete(e.id);
      this.version++;
    } else if (e.type === 'env') {
      this.zones.set(e.zone, { m: e.m, env: e.env, manual: Boolean(e.manual), by: e.by ?? null });
      if (e.manual) this.log.push({ m: e.m, type: 'reading', zone: e.zone, env: e.env, by: e.by });
      this.version++;
    } else if (e.type === 'ack') {
      this.alerts.ack(e.id, e.by, e.m, e.action, e.note, e.right);
      const about = this.workers.get(this.alerts.items.find(a => a.id === e.id)?.workerId);
      if (about && e.action === 'cooling') this.cool(about, true, e.by, e.m);
      // Whoever was with them face to face has answered for them.
      if (about?.model.silent && ['checked', 'cooling'].includes(e.action) && this.alerts.items.find(a => a.id === about.check?.alert)?.ackBy != null) {
        this.log.push({ m: e.m, type: 'reached', id: about.id, by: e.by });
        this.settled(about, null, e.m);
      }
      this.version++;
    } else if (e.type === 'symptoms') {
      if (e.on && !this.toldUnwell(w.id)) this.alerts.current.delete(w.id); // even if already Critical for another reason
      if (e.on && w.help?.stopped) w.help = null; // and workmates are asked again
      w.model.symptoms = e.on;
      this.log.push({ m: e.m, type: e.on ? 'symptoms' : 'withdrawn', id: e.id, by: e.by });
      if (this.active(w)) {
        this.showNow(w);
      } else {
        this.alerts.current.delete(w.id);
        this.version++;
      }
    } else if (e.type === 'check') {
      this.log.push({ m: e.m, type: e.on ? 'asked' : 'reached', id: e.id, by: e.by });
      if (e.on) w.check = { since: e.m, by: e.by, said: null, at: null, alert: null };
      else this.settled(w, null, e.m);
      this.version++;
    } else if (e.type === 'answer') {
      if (e.said === 'silent') {
        if (!e.asked) w.check = { since: e.m, by: null };
        this.unanswered(w, e.m, e.asked ? NO_ANSWER : NOT_MOVING);
        this.showNow(w);
      } else if (e.said === 'helped') {
        w.check.said = 'helped';
        w.model.silent = `${w.model.silent}. ${WITH_THEM}`;
        this.log.push({ m: e.m, type: 'helped', id: e.id });
        this.showNow(w);
      } else {
        this.log.push({ m: e.m, type: e.said, id: e.id });
        this.settled(w, e.said, e.m);
      }
    } else if (e.type === 'work') {
      this.work.set(e.zone, e.kind);
      this.version++;
    } else if (e.type === 'duty') {
      if (e.on) this.practise(w, Boolean(e.practice));
      this.duty(w, e.on, e.by, e.m);
    } else if (e.type === 'cooling') {
      this.cool(w, e.on, e.by, e.m);
    } else if (e.type === 'plan') {
      w.plan = e.plan;
      this.version++;
    } else if (e.type === 'help') {
      if (e.on) this.askHelp(w, e.by, e.m);
      else if (w.help) w.help.stopped = e.by;
      this.version++;
    } else if (e.type === 'going') {
      if (w.help) w.help.answers = [...w.help.answers.filter(a => a.id !== e.who), { id: e.who, answer: e.answer, m: e.m }];
      this.log.push({ m: e.m, type: e.answer, id: e.id, who: e.who });
      this.version++;
    } else if (e.type === 'baseline') {
      Object.assign(w.model.p, e.profile);
      Object.assign(w.given, e.profile);
      this.log.push({ m: e.m, type: 'rest', id: e.id, by: e.by, restHr: e.profile.restHr, slept: e.profile.hoursSlept });
      this.version++;
    } else if (e.type === 'late') {
      w.late.push({ t: e.t, ...e.values });
    } else if (e.type === 'sample') {
      this.practise(w, Boolean(e.practice));
      if (!w.bucket || w.bucket.m !== e.m) w.bucket = { m: e.m, values: {}, rr: [], n: 0 };
      w.bucket.n++;
      for (const [k, v] of Object.entries(e.values)) (w.bucket.values[k] ||= []).push(v);
      if (e.rr) w.bucket.rr = w.bucket.rr.concat(e.rr).slice(-600);
      if (w.duty !== 'on' && BODY_KEYS.some(k => e.values[k] != null) && !(w.duty === 'done' && e.m < w.dutyAt + BACK_ON_MIN)) {
        this.duty(w, true, null, e.m);
      }
    } else if (e.type === 'end') {
      this.ended = true;
      this.log.push({ m: e.m, type: 'end', by: e.by });
    }
  }

  // ---- validated input from the network ----

  readings(body) {
    const values = {};
    for (const [wire, key] of Object.entries(FIELDS)) {
      if (body[wire] == null) continue;
      need(Number.isFinite(body[wire]), `${wire} must be a number`);
      values[key] = body[wire];
    }
    return values;
  }

  known(body) {
    need(body && this.workers.has(body.worker_id), 'unknown worker_id');
    return this.workers.get(body.worker_id);
  }

  addWorker(body) {
    need(body && validId(body.worker_id), 'worker_id: 1-40 letters, digits, _ . -');
    const profile = {};
    const numbers = {
      age: ['age', 15, 80], rest_hr: ['restHr', 35, 120],
      base_rmssd: ['baseRmssd', 5, 250], hours_slept: ['hoursSlept', 0, 24],
      height_m: ['heightM', 0.9, 2.3],
    };
    const assumed = [];
    for (const [wire, [key, lo, hi]] of Object.entries(numbers)) {
      if (body[wire] == null) {
        if (wire === 'age' || wire === 'rest_hr') assumed.push(wire === 'age' ? 'age' : 'resting heart rate');
        if (body[wire] === null) profile[key] = null; // null takes back what was said before; left out, it stays
        continue;
      }
      need(Number.isFinite(body[wire]) && body[wire] >= lo && body[wire] <= hi, `${wire} must be ${lo}-${hi}`);
      profile[key] = body[wire];
    }
    // Null takes back what was said before; left out, it stays.
    for (const [wire, key, lo, hi] of [['body_kg', 'bodyKg', 35, 200], ['kit_kg', 'kitKg', 0, 40]]) {
      if (body[wire] === undefined) continue;
      need(body[wire] === null || (Number.isFinite(body[wire]) && body[wire] >= lo && body[wire] <= hi), `${wire} must be ${lo}-${hi}`);
      profile[key] = body[wire];
    }
    if (body.clothing !== undefined) {
      need(body.clothing === null || Object.hasOwn(CLOTHES, body.clothing), `clothing must be one of ${Object.keys(CLOTHES).join(', ')}`);
      profile.clothing = body.clothing;
    }
    if (body.sex !== undefined) {
      need([null, 'female', 'male'].includes(body.sex), 'sex must be female or male, or left out');
      profile.sex = body.sex;
    }
    for (const [wire, key] of [['hr_unreliable', 'hrUnreliable'], ['restricted', 'restricted']]) {
      if (body[wire] == null) continue;
      need(typeof body[wire] === 'boolean', `${wire} must be true or false`);
      profile[key] = body[wire];
    }
    need(this.workers.has(body.worker_id) || this.workers.size < MAX_WORKERS, `no more than ${MAX_WORKERS} workers`);
    // Unknown acclimatisation gets the stricter limit.
    profile.acclimatized = body.acclimatized === true;
    if (typeof body.acclimatized !== 'boolean') assumed.push('acclimatisation');
    this.record({
      type: 'worker',
      info: {
        id: body.worker_id, profile, name: text(body.name, body.worker_id), zone: text(body.zone, '-'),
        note: text(body.note, assumed.length ? `Not known: ${assumed.join(', ')}` : ''),
      },
    });
  }

  // How much heat is advised today: null, or { kind, day, minutes } from lib/heat.js.
  setPlan(id, plan) {
    if (JSON.stringify(this.workers.get(id).plan) !== JSON.stringify(plan)) this.record({ type: 'plan', id, plan });
  }

  removeWorker(body) {
    const w = this.known(body);
    need(!this.active(w) && !w.frames.length, `${w.id} has worked this shift. Remove them after the shift is closed.`);
    this.record({ type: 'remove', id: w.id });
  }

  addSample(body) {
    need(body && validId(body.worker_id), 'worker_id is required');
    let ago = 0;
    if (body.ago_s != null) {
      ago = body.ago_s;
      need(Number.isFinite(ago) && ago >= 0 && ago <= LATE_MAX_S, `ago_s must be 0-${LATE_MAX_S}`);
    } else if (body.time != null) {
      // Delayed data must not be presented as current.
      const age = (this.clock() - Date.parse(body.time)) / 1000;
      need(Number.isFinite(age) && age < STALE_S && age > -30, 'time is stale or invalid; send late readings with ago_s instead');
    }
    const values = this.readings(body);
    let rr;
    if (body.rr_ms != null) {
      need(Array.isArray(body.rr_ms) && body.rr_ms.length <= 600 && body.rr_ms.every(Number.isFinite),
        'rr_ms must be an array of up to 600 numbers');
      rr = body.rr_ms;
    }
    if (!this.workers.has(body.worker_id)) this.addWorker({ worker_id: body.worker_id });
    const w = this.workers.get(body.worker_id);
    const m = this.minute();
    need(body.practice !== true || w.practice || !this.active(w), `${w.id} is on duty with real readings: practise as someone else`);
    const t = Math.floor(((this.clock() - ago * 1000 - this.startMs) * this.speed) / 60000);
    if (t < m) { // its minute has been judged and shown already
      need(t >= 0, 'that reading is from before this shift');
      if (w.lateBucket.m !== m) w.lateBucket = { m, n: 0 };
      need(++w.lateBucket.n <= MAX_LATE_PER_MIN, 'too many late readings at once');
      return this.record({ type: 'late', id: w.id, t, values });
    }
    need(!(w.bucket?.m === m && w.bucket.n >= MAX_SAMPLES_PER_MIN),
      `more than ${MAX_SAMPLES_PER_MIN} samples in one minute for this worker`);
    w.seenMs = this.clock();
    if (body.battery && typeof body.battery === 'object') {
      const percent = v => (Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null);
      w.battery = { phone: percent(body.battery.phone), strap: percent(body.battery.strap) };
    }
    if (typeof body.moves === 'boolean') w.moves = body.moves;
    this.record({ type: 'sample', id: w.id, values, rr, practice: body.practice === true || undefined });
  }

  addEnv(body) {
    need(body && typeof body.zone === 'string' && body.zone.trim(), 'zone is required');
    const env = Object.fromEntries(Object.entries(this.readings(body)).filter(([k]) => ENV_KEYS.includes(k)));
    need(Object.keys(env).length, 'send at least one temperature');
    if (body.manual === true) {
      need(Object.values(env).every(v => v >= 0 && v <= 70), 'temperatures must be in °C');
      need(!(env.wb > env.db), 'the wet bulb cannot read higher than the dry bulb: check which is which');
    }
    this.record({ type: 'env', zone: text(body.zone), env, ...(body.manual === true ? { manual: true, by: text(body.by, CONTROL) } : {}) });
  }

  setSymptoms(body) {
    const w = this.known(body);
    need(typeof body.on === 'boolean', 'on must be true or false');
    if (body.on === w.model.symptoms && (!body.on || this.toldUnwell(w.id))) return; // nothing new to say
    this.record({ type: 'symptoms', id: w.id, on: body.on, by: text(body.by, CONTROL) });
  }

  acknowledge(body) {
    need(body && this.alerts.items.some(a => a.id === body.id && a.ackBy == null), 'no open alert with that id');
    need(body.action == null || Object.hasOwn(ACTIONS, body.action), 'unknown action');
    need(body.right == null || typeof body.right === 'boolean', 'right must be true or false');
    this.record({ type: 'ack', id: body.id, by: text(body.by, CONTROL), action: body.action ?? null, note: text(body.note, '', 200), right: body.right ?? null });
  }

  setDuty(body) {
    const w = this.known(body);
    need(typeof body.on === 'boolean', 'on must be true or false');
    if (body.on ? w.duty === 'on' : !this.active(w)) return;
    this.record({ type: 'duty', id: w.id, on: body.on, by: text(body.by, CONTROL), practice: (body.on && body.practice === true) || undefined });
  }

  setCooling(body) {
    const w = this.known(body);
    need(typeof body.on === 'boolean', 'on must be true or false');
    need(!body.on || this.active(w), `${w.id} is not on duty`);
    this.record({ type: 'cooling', id: w.id, on: body.on, by: text(body.by, CONTROL) });
  }

  // How hard the work is in a zone. It decides how much heat is too much there.
  setWork(zone, kind) {
    need(Object.hasOwn(WORK, kind), `the work must be one of ${Object.keys(WORK).join(', ')}`);
    if (this.work.get(zone) !== kind) this.record({ type: 'work', zone, kind });
  }

  // The control room asks whether someone is all right (on), or has heard from them another way.
  setCheck(body) {
    const w = this.known(body);
    need(typeof body.on === 'boolean', 'on must be true or false');
    need(!body.on || this.active(w), `${w.id} is not on duty`);
    const open = Boolean(w.check) && (!w.check.said || w.model.silent != null);
    if (open !== body.on) this.record({ type: 'check', id: w.id, on: body.on, by: text(body.by, CONTROL) });
  }

  // What a worker's own phone says: they are fine or feel unwell, nobody answered it, or someone there has them now.
  // asked: it was the control room's question. An answer to a question that is no longer open changes nothing.
  setAnswer(body) {
    const w = this.known(body);
    need(CHECK_ANSWERS.includes(body.said), `said must be one of ${CHECK_ANSWERS.join(', ')}`);
    const asked = body.asked === true, waiting = Boolean(w.check?.by && !w.check.said), silent = w.model.silent != null;
    const news = { silent: !silent && (waiting || !asked), helped: w.check?.said === 'silent', fine: waiting || silent, unwell: waiting || silent };
    if (news[body.said]) this.record({ type: 'answer', id: w.id, said: body.said, asked });
  }

  // A supervisor asks people nearby to look after someone, or calls it off.
  setHelp(body) {
    const w = this.known(body);
    need(typeof body.on === 'boolean', 'on must be true or false');
    need(this.workmates, 'asking workmates is switched off for this site');
    need(!body.on || this.active(w), `${w.id} is not on duty`);
    if (this.wanted(w) !== body.on) this.record({ type: 'help', id: w.id, on: body.on, by: text(body.by, CONTROL) });
  }

  // What a workmate's phone says: worker_id is their own, helps is the person who needs them.
  answerHelp(body) {
    const mate = this.known(body), w = this.known({ worker_id: body.helps });
    need(HELP_ANSWERS.includes(body.answer), `answer must be one of ${HELP_ANSWERS.join(', ')}`);
    need(this.near(mate, w), `${mate.id} is not working near ${w.id}`);
    need(this.wanted(w), `${w.name} no longer needs help`);
    this.record({ type: 'going', id: w.id, who: mate.id, answer: body.answer });
  }

  // A rest check: someone still warm from work would make themselves look too fit, hence the cap.
  setBaseline(body) {
    const w = this.known(body);
    const profile = {};
    if (body.rest_hr != null) {
      need(Number.isFinite(body.rest_hr) && body.rest_hr >= 35 && body.rest_hr <= 90, 'rest_hr must be 35-90');
      profile.restHr = Math.round(body.rest_hr);
    }
    // Sleep in the last 24 hours, in the 24 before that, and hours since waking.
    for (const [wire, key] of [['hours_slept', 'hoursSlept'], ['slept_before', 'sleptBefore'], ['hours_awake', 'wokeAt']]) {
      if (body[wire] == null) continue;
      need(Number.isFinite(body[wire]) && body[wire] >= 0 && body[wire] <= 24, `${wire} must be 0-24`);
      profile[key] = key === 'wokeAt' ? this.minute() - Math.round(body.hours_awake * 60) : body[wire];
    }
    need(Object.keys(profile).length, 'send rest_hr or hours_slept');
    this.record({ type: 'baseline', id: w.id, profile, by: text(body.by, CONTROL) });
  }

  end(by) {
    this.record({ type: 'end', by });
  }

  // Everyone on duty with their level now, for the whole-area warning.
  people() {
    return [...this.workers.values()].filter(w => this.active(w) && w.frames.length)
      .map(w => { const { level, envOnly, lostOnly } = w.frames.at(-1); return { id: w.id, zone: w.zone, practice: w.practice, level, envOnly, lostOnly }; });
  }

  // ---- what people see ----

  // How it stands now, in numbers: for those who need not know who it is.
  counts() {
    this.advance();
    const now = this.minute(), levels = {}, places = new Map();
    const place = zone => {
      if (!places.has(zone)) places.set(zone, { zone, people: 0, levels: {}, wb: null, band: null, by: null });
      return places.get(zone);
    };
    const warm = (zone, wb, found) => {
      const p = place(zone);
      if (wb != null && (p.wb == null || wb > p.wb)) p.wb = wb;
      Object.assign(p, worstPlace([p, found]));
    };
    const on = [...this.workers.values()].filter(w => this.active(w) && !w.practice);
    for (const w of on) {
      const f = w.frames.at(-1), p = place(w.zone);
      p.people++;
      if (!f) continue;
      levels[f.level] = (levels[f.level] ?? 0) + 1;
      p.levels[f.level] = (p.levels[f.level] ?? 0) + 1;
      warm(w.zone, f.wb, { band: f.saBand, by: f.saBy });
    }
    for (const zone of this.zones.keys()) {
      const env = this.envFor(zone, now);
      if (env) warm(zone, env.wb, saEnvironment(env));
    }
    const open = this.alerts.items.filter(a => a.ackBy == null && !a.practice);
    return { on: on.length, crew: this.workers.size, levels, open: open.length, overdue: open.filter(a => now - a.minute >= PATIENCE[a.level]).length,
      places: [...places.values()].sort((a, b) => a.zone.localeCompare(b.zone)) };
  }

  limitValues() { return Object.fromEntries(LIMITS.map(k => [k, CFG[k]])); }

  state(since = -1) {
    this.advance();
    const from = since < 0 ? this.closed - RECENT_MIN : since;
    const now = this.minute();
    return {
      startMs: this.startMs, now, closed: this.closed, speed: this.speed,
      alerts: this.alerts.items,
      problems: [...this.problems.values()],
      limits: { approvedBy: this.limits?.approvedBy ?? null, approvedOn: this.limits?.approvedOn ?? null, values: this.limitValues() },
      zones: Object.fromEntries([...this.zones].map(([name, z]) =>
        [name, { m: z.m, env: z.env, manual: z.manual, by: z.by, old: z.manual && now - z.m >= MANUAL_ENV_MIN }])),
      workers: [...this.workers.values()].map(w => ({
        id: w.id, name: w.name, zone: w.zone, note: w.note, symptoms: w.model.symptoms, active: this.active(w), duty: w.duty, dutyAt: w.dutyAt,
        offBy: w.offBy, cooling: w.cooling && { ...w.cooling, ...this.recovered(w) }, practice: w.practice, rev: w.rev, seenMs: w.seenMs,
        battery: w.battery, moves: w.moves, help: this.helpState(w), plan: w.plan, heat: w.heat, sleep: this.sleep(w), kit: this.kit(w), older: w.given.age >= CFG.olderFrom,
        fit: placement(w.model.p, WORK[this.work.get(w.zone)] ?? null),
        check: w.check && { since: w.check.since, by: w.check.by, said: w.check.said ?? null, at: w.check.at ?? null },
        frames: w.frames.filter(f => f.t >= from),
      })),
    };
  }

  // What their gear adds to the work, or null if nobody said.
  kit(w) {
    const kit = kitLoad(w.model.p);
    return kit && { ...kit, share: round(kit.share), more: round(kit.more) };
  }

  // What they said about their sleep before this shift, or null.
  sleep(w) {
    const { hoursSlept, sleptBefore, wokeAt } = w.given;
    return hoursSlept == null ? null : { hoursSlept, sleptBefore: sleptBefore ?? null, wokeAt: wokeAt ?? null };
  }

  // The same as mine(), for the worker's own phone, which is then known to be in touch.
  phone(id) {
    this.known({ worker_id: id }).phoneMs = this.clock();
    return this.mine(id);
  }

  // What a worker's own phone is told: about that worker, and who nearby needs their help. No readings of others.
  mine(id) {
    const w = this.known({ worker_id: id });
    this.advance();
    const f = w.frames[w.frames.length - 1];
    const on = this.active(w);
    const fresh = on && f && f.t >= this.closed - 1;
    const alert = this.alerts.items.findLast(a => a.workerId === id);
    const { age, acclimatized, restHr, baseRmssd, hrUnreliable, sex, bodyKg, kitKg, heightM, clothing, restricted } = w.model.p, kit = kitLoad(w.model.p);
    const now = this.minute(), work = this.work.get(w.zone);
    const answers = x => x.help.answers.map(a => ({ id: a.id, name: this.workers.get(a.id)?.name ?? a.id, answer: a.answer }));
    return {
      worker_id: id, name: w.name, zone: w.zone, hr: fresh ? f.hr ?? null : null, battery: w.battery, duty: w.duty, dutyAt: w.dutyAt, offBy: w.offBy, practice: w.practice, minute: now,
      level: !on ? 'off' : fresh ? f.level : 'starting', envOnly: Boolean(fresh && f.envOnly), reasons: fresh ? f.reasons : [],
      symptoms: w.model.symptoms, cooling: w.cooling ? { by: w.cooling.by, minutes: now - w.cooling.since, ready: this.recovered(w).ready } : null,
      check: w.check && { since: w.check.since, by: w.check.by, said: w.check.said ?? null }, stillMin: this.stillMin,
      heat: w.plan && { ...w.plan, ...w.heat }, hot: Boolean(on && !w.cooling && f?.wbgt + (kit?.add ?? 0) >= HEAT_WBGT), waterMin: this.waterMin,
      // Minutes of work in each hour here, for this person. Only where somebody has said how hard the work is: a guess could be too long.
      pace: fresh && work && f.wbgt != null && f.saBand !== 'abnormal' ? workMinutesIn(kit, f.wbgt, WORK[work], acclimatized) : null,
      help: this.wanted(w) ? { asked: this.asked(w).length, answers: answers(w) } : null,
      others: [...this.workers.values()].filter(x => this.wanted(x) && this.fitToHelp(w, x))
        .map(x => ({ id: x.id, name: x.name, zone: x.zone, since: x.help.since, minutes: now - x.help.since, answers: answers(x), silent: x.model.silent != null })),
      seen: alert?.ackBy ? { by: alert.ackBy, action: alert.action } : null, open: Boolean(alert && !alert.ackBy),
      profile: { age, acclimatized, restHr, baseRmssd, hrUnreliable, sex, bodyKg, kitKg, heightM, clothing, restricted }, limits: this.limitValues(),
    };
  }

  health() {
    const behind = Math.max(0, this.minute() - 1 - this.closed);
    return { ok: behind <= 2 && !this.problems.size, closedMinute: this.closed, behindMinutes: behind,
      problems: this.problems.size };
  }

  history(id) {
    this.advance();
    return { frames: this.known({ worker_id: id }).frames };
  }
}

module.exports = { Shift, BadRequest, need, text, validId, maySignOff, FIELDS, CONTROL, NOT_MOVING };
