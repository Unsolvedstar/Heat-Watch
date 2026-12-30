// The demo: a made-up crew whose readings take the same path as real ones, after some weeks of shifts to look back on.
'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { Shift, FIELDS, maySignOff } = require('./shift.js');
const { buildReport, readings } = require('./report.js');
const { simulate, rng } = require('../src/data.js');

const PLACE = { name: 'Example mine, section B', emergency: 'Mine rescue, extension 555', privacy: 'Information officer, extension 201' };
const workIn = zone => (zone === 'Haulage' ? 'light' : 'moderate');

const entry = w => ({ worker_id: w.id, name: w.name, zone: w.zone, note: w.note, age: w.profile.age, acclimatized: w.profile.acclimatized,
  rest_hr: w.profile.restHr, base_rmssd: w.profile.baseRmssd, sex: w.profile.sex, body_kg: w.profile.bodyKg, height_m: w.profile.heightM, kit_kg: w.profile.kitKg, clothing: w.profile.clothing });
const sleep = ({ id, profile: p }) => (p.hoursSlept == null ? null
  : { worker_id: id, hours_slept: p.hoursSlept, slept_before: p.sleptBefore, hours_awake: -p.wokeAt / 60, by: id });
function reading(w, s) {
  const body = { worker_id: w.id, rr_ms: s.rr };
  for (const [wire, key] of Object.entries(FIELDS)) if (s[key] != null) body[wire] = s[key];
  return body;
}

// Feeds the crew to the shift that is open, and again to each new one. skip: minutes that have passed when it opens, so
// that something happens soon.
function startDemo(site, { skip = 0 } = {}) {
  const crew = simulate({ everyone: true });
  const last = crew[0].samples.length - 1;
  let shift = null, sent = -1;

  function feed(m) {
    for (const w of crew) {
      // Their shift is over: whoever is well signs off, the others keep sending until the supervisor has helped them.
      // Through the site, not the shift: signing off is what ends a day in the heat (lib/heat.js).
      if (m > last && maySignOff(shift.mine(w.id))) site.setDuty({ worker_id: w.id, on: false, by: w.name });
      // One of them stops moving and does not answer, until somebody gets there.
      const said = w.id === 'W-103' && { 172: 'silent', 180: 'helped', 184: 'fine' }[m];
      if (said) shift.setAnswer({ worker_id: w.id, said });
      const s = w.samples[Math.min(m, last)];
      if (s.hr == null || shift.workers.get(w.id)?.duty === 'done') continue; // dropped-out wearable, or strap taken off
      shift.addSample(reading(w, s));
    }
  }

  function begin() {
    shift = site.shift;
    sent = skip - 1;
    const { clock } = shift;
    shift.startMs -= (skip * 60000) / shift.speed;
    const setTime = m => { shift.clock = () => shift.startMs + (m * 60000) / shift.speed; };
    if (skip) setTime(0);
    for (const k of Object.keys(PLACE)) site.data[k] ||= PLACE[k];
    crew.forEach(w => site.addWorker(entry(w)));
    for (const w of crew) site.setWork({ zone: w.zone, kind: workIn(w.zone) });
    crew.map(sleep).filter(Boolean).forEach(s => shift.setBaseline(s));
    for (let m = 0; m < skip; m++) {
      setTime(m);
      feed(m);
    }
    shift.clock = clock;
  }

  return setInterval(() => {
    if (shift !== site.shift) begin();
    const now = shift.minute();
    while (sent < now) {
      sent = sent < last ? sent + 1 : now;
      feed(sent);
    }
    // Their phones: whoever works nearest goes to help, so the demo shows how that looks.
    for (const w of crew) {
      const [other] = shift.phone(w.id).others;
      if (site.played?.id === w.id && Date.now() - site.played.ms < 10000) continue; // somebody is being this person
      const answer = !other || other.minutes < 2 ? null : other.minutes < 5 ? 'going' : 'there';
      if (answer && !other.answers.some(a => a.answer === answer)) shift.answerHelp({ worker_id: w.id, helps: other.id, answer });
    }
  }, 200);
}

// One earlier shift, judged by the same model, with a supervisor who answers most alerts and sends people to cool down.
// It gets warmer in one stope as the weeks go by, so that there is something to find in the trends.
function earlier(daysAgo, today) {
  const r = rng(900 + daysAgo), sup = r() < 0.6 ? 'T. Example' : 'S. Sample';
  const began = new Date(today);
  began.setDate(began.getDate() - daysAgo);
  began.setHours(6, Math.floor(30 * r()), 0, 0);
  const clock = { t: began.getTime() };
  const shift = new Shift({ now: () => clock.t });
  const weather = 1.6 * r() - 1.2, warmer = Math.max(0, 1.4 - daysAgo / 12), fails = r() < 0.3 ? 1 : 0.5 * r();
  const crew = simulate({ everyone: true, seed: 7000 + 50 * daysAgo,
    vary: w => ({ strain: 0.74 + 0.24 * r(), heat: fails, warm: weather + (w.zone === 'Stope 4' ? warmer : 0) }) }).filter(() => r() < 0.93); // some are not at work
  for (const w of crew) shift.addWorker(entry(w));
  crew.map(sleep).filter(Boolean).forEach(s => shift.setBaseline(s));
  for (const zone of new Set(crew.map(w => w.zone))) {
    shift.setWork(zone, workIn(zone));
    const s = crew.find(w => w.zone === zone).samples[0];
    if (r() < 0.9) shift.addEnv({ zone, manual: true, by: sup, wb_c: Number(s.wb.toFixed(1)), db_c: Number(s.db.toFixed(1)) });
  }
  const answers = new Map(), back = new Map(), quiet = crew[Math.floor(crew.length * r())].id, quietAt = 60 + Math.floor(150 * r());
  for (let m = 0; m < crew[0].samples.length; m++, clock.t += 60000) {
    for (const a of shift.alerts.items) {
      if (a.ackBy != null) continue;
      if (!answers.has(a.id)) answers.set(a.id, r() < 0.06 ? Infinity : m + 1 + Math.floor((a.level === 'critical' ? 2.4 : 7) * r() ** 2));
      if (answers.get(a.id) > m) continue;
      const body = a.rank >= 3 && !/^Not /.test(a.reasons), action = body ? 'cooling' : a.level === 'nodata' ? 'sensor' : 'checked';
      shift.acknowledge({ id: a.id, by: sup, action, right: body ? r() < 0.7 : null });
      if (action === 'cooling') back.set(a.workerId, m + 12 + Math.floor(20 * r()));
    }
    for (const [id, until] of back) if (m >= until) { shift.setCooling({ worker_id: id, on: false, by: sup }); back.delete(id); }
    if (r() < 0.0012) shift.setSymptoms({ worker_id: crew[Math.floor(crew.length * r())].id, on: true, by: sup });
    for (const w of crew) {
      const s = w.samples[m], away = w.id === quiet && m >= quietAt && m < quietAt + 25; // no signal for a while
      if (s.hr == null || away) continue;
      const resting = shift.workers.get(w.id).cooling;
      shift.addSample(reading(w, !resting ? s : { ...s, hr: Math.round(w.profile.restHr + 18 + 4 * r()), rr: undefined, wbgt: 23, wb: 21.5, db: 26, tg: 26.5 }));
    }
  }
  for (const w of crew) shift.setDuty({ worker_id: w.id, on: false, by: maySignOff(shift.mine(w.id)) ? w.name : sup });
  shift.end(sup);
  const report = buildReport(shift, { id: String(clock.t), site: PLACE.name, closedBy: sup, endMinute: shift.minute() });
  return { report, minutes: { rows: readings(shift), frames: Object.fromEntries([...shift.workers].map(([id, w]) => [id, w.frames])) } };
}

// Weekdays of the last four weeks, the oldest first. Worked out beside the server, so that the demo itself runs smoothly.
const weekdays = today => Array.from({ length: 27 }, (_, i) => 27 - i).filter(n => {
  const d = new Date(today);
  d.setDate(d.getDate() - n);
  return d.getDay() % 6;
});
function startPast(site) {
  const worker = new Worker(__filename, { workerData: { demoPast: site.clock() } });
  worker.on('message', ({ report, minutes }) => { site.remember(report, minutes); site.shift.version++; });
  worker.on('error', e => console.error(`The demo has no earlier shifts: ${e.message}`));
  worker.unref();
}
if (!isMainThread && workerData?.demoPast) for (const n of weekdays(workerData.demoPast)) parentPort.postMessage(earlier(n, workerData.demoPast));

module.exports = { startDemo, startPast, earlier };
