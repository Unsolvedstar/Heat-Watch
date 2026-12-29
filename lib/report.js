// The record of a closed shift: who was monitored, what happened, what was done about it.
'use strict';
const { CFG, tiredness, wbgtOf, saEnvironment, worstPlace } = require('../src/model.js');
const { RANK, aboutBody } = require('../src/alerts.js');

const peak = (frames, key) => frames.reduce((best, f) => (f[key] != null && (!best || f[key] > best.v) ? { v: f[key], m: f.t } : best), null);

// Pairs each start with the next end; an unfinished one has no end.
function spells(log, id, from, to) {
  const out = [];
  for (const e of log) {
    if (e.id !== id) continue;
    if (e.type === from) out.push({ from: e.m, by: e.by, to: null });
    else if (to.includes(e.type) && out.length && out.at(-1).to == null) Object.assign(out.at(-1), { to: e.m }, e.against && { against: e.against });
  }
  return out;
}

// Each time workmates were asked: by whom (null: by itself), who went first and who got there first.
function helpCalls(log, id) {
  const out = [];
  for (const e of log) {
    if (e.id !== id) continue;
    if (e.type === 'help') out.push({ from: e.m, by: e.by, going: null, there: null });
    else if (e.type === 'going' || e.type === 'there') out.at(-1)[e.type] ??= { who: e.who, m: e.m };
  }
  return out;
}

function workerRow(shift, w) {
  const own = w.frames.filter(f => !f.practice);
  const shown = own.filter(f => f.level !== 'off');
  const body = shown.filter(f => !f.envOnly);
  const worst = body.reduce((a, f) => (RANK[f.level] >= RANK.high && (!a || RANK[f.level] > RANK[a.level]) ? { level: f.level, m: f.t } : a), null);
  return {
    id: w.id, name: w.name, zone: w.zone, note: w.note, practice: w.practice || own.length < w.frames.length,
    from: own[0]?.t ?? null, to: own.at(-1)?.t ?? null,
    minutes: shown.length, noHeartRate: shown.filter(f => f.hr == null).length, filledLater: own.filter(f => f.late).length,
    worst, high: body.filter(f => f.level === 'high').length, critical: body.filter(f => f.level === 'critical').length,
    hotPlace: shown.filter(f => f.envOnly).length,
    risk: peak(own, 'risk'), core: peak(own, 'ct'), hr: peak(own, 'hr'), restHr: w.model.p.restHr,
    cooling: spells(shift.log, w.id, 'cooling', ['back', 'off']), symptoms: spells(shift.log, w.id, 'symptoms', ['withdrawn', 'off']),
    silent: spells(shift.log, w.id, 'silent', ['fine', 'unwell', 'reached', 'off']), tired: tiredness(w.given, own[0]?.t ?? 0),
    // heat.hot is their last spell of work; `total` adds the earlier spells of a shift that ran over several days.
    help: helpCalls(shift.log, w.id), heat: { ...w.heat, total: w.heat.before + w.heat.hot }, plan: w.plan,
    signedOff: w.duty === 'done' ? { m: w.dutyAt, by: w.offBy } : null, stillOn: shift.active(w),
  };
}

// A warning from someone's own readings at that minute, not one from a symptom report or only still held.
const ownWarning = f => RANK[f.level] >= RANK.high && !f.envOnly && !f.reasons.some(r => /^(Symptoms reported|Alert held|Not )/.test(r));

// How well did it do? What people said about each alert, and who felt unwell with or without a warning in the hour before.
function results(shift) {
  const judged = shift.alerts.items.filter(a => !a.practice && a.right != null);
  const right = judged.filter(a => a.right).length;
  const unwell = shift.log.filter((e, i) => e.type === 'symptoms' && !shift.workers.get(e.id)?.practice
    && shift.log.slice(i + 1).find(x => x.id === e.id && ['symptoms', 'withdrawn', 'off'].includes(x.type))?.type !== 'withdrawn');
  const warned = unwell.filter(e => shift.workers.get(e.id)?.frames.some(f => f.t > e.m - 60 && f.t <= e.m && ownWarning(f))).length;
  // Kept apart by what was said as well: the site can then see which of the two warnings is the noisy one.
  const at = (level, was) => judged.filter(a => a.level === level && a.right === was).length;
  return { right, wrong: judged.length - right, unwell: unwell.length, warned,
    rightCritical: at('critical', true), wrongCritical: at('critical', false), rightHigh: at('high', true), wrongHigh: at('high', false) };
}

// The hottest it was in each place, and its class by the SA guideline then: by the sensors there and by what was measured by hand.
function hottest(shift) {
  const out = {};
  const note = (zone, wb, wbgt, found) => {
    const z = out[zone] ??= { wb: null, wbgt: null };
    if (wb != null) z.wb = Math.max(z.wb ?? wb, wb);
    if (wbgt != null) z.wbgt = Math.max(z.wbgt ?? wbgt, wbgt);
    Object.assign(z, worstPlace([z, found]));
  };
  for (const w of shift.workers.values()) for (const f of w.frames) if (!f.practice) note(w.zone, f.wb, f.wbgt, { band: f.saBand, by: f.saBy });
  for (const e of shift.log) if (e.type === 'reading') note(e.zone, e.env.wb, wbgtOf(e.env), saEnvironment(e.env));
  return out;
}

function buildReport(shift, { id, site = '', closedBy = null, why = null, endMinute = shift.minute() }) {
  const workers = [...shift.workers.values()].filter(w => w.frames.length || w.duty !== 'waiting').map(w => workerRow(shift, w));
  const began = Math.min(...workers.map(w => w.from ?? Infinity));
  return {
    version: 1, id, site, startMs: shift.startMs, speed: shift.speed, began: Number.isFinite(began) ? began : 0, ended: endMinute,
    closedBy, why, notStarted: [...shift.workers.values()].filter(w => !w.frames.length && w.duty === 'waiting').map(w => w.id),
    limits: { approvedBy: shift.limits?.approvedBy ?? null, values: { ...shift.limitValues(), ...shift.startLimits }, riskHorizonMin: CFG.riskHorizonMin },
    workers, places: hottest(shift), alerts: shift.alerts.items, results: results(shift), log: shift.log, problems: [...shift.problems.values()],
  };
}

// Every minute the model was given, as rows for a CSV file: to replay the shift, or to compare with a measured core
// temperature in a study. Worker numbers but no names; practice is left out.
const COLUMNS = { hr_bpm: 'hr', rmssd_ms: 'rmssd', skin_temp_c: 'skin', core_sensor_c: 'coreSensor', metabolic_w: 'metabolicW', wbgt_c: 'wbgt', wb_c: 'wb', db_c: 'db', tg_c: 'tg' };

function readings(shift) {
  const local = ms => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ');
  const yes = v => (v == null ? null : v ? 'yes' : 'no');
  const rows = [['worker_id', 'minute', 'time', ...Object.keys(COLUMNS), 'core_temp_c', 'zone', 'age', 'acclimatized', 'rest_hr', 'base_rmssd', 'hours_slept', 'slept_before', 'hours_awake', 'hr_unreliable', 'sex', 'body_kg', 'height_m', 'kit_kg', 'clothing', 'restricted']];
  for (const w of shift.workers.values()) {
    const { age, acclimatized, restHr, baseRmssd, hoursSlept, sleptBefore, wokeAt, hrUnreliable, sex, bodyKg, kitKg, heightM, clothing, restricted } = w.given;
    const about = [w.zone, age, yes(w.plan?.kind === 'unknown' ? null : acclimatized), restHr, baseRmssd, hoursSlept, sleptBefore,
      wokeAt == null ? null : Number((-wokeAt / 60).toFixed(2)), yes(hrUnreliable), sex, bodyKg, heightM, kitKg, clothing, yes(restricted)];
    for (const r of [...w.past, ...(w.practice ? [] : w.model.history)]) {
      rows.push([w.id, r.t, local(shift.startMs + (r.t * 60000) / shift.speed),
        ...Object.values(COLUMNS).map(k => (r[k] == null ? null : Number(r[k].toFixed(3)))), null, ...about]);
    }
  }
  return rows;
}

module.exports = { buildReport, readings };
