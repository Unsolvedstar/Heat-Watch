// Compare the model with measured core temperature (e.g. ingestible sensor) in a CSV.
// Usage: node scripts/validate.js data.csv [thresholds.json]   (CSV as for replay, plus core_temp_c)
'use strict';
const fs = require('node:fs');
const { Profiler, CFG } = require('../src/model.js');
const { parseCsv } = require('../src/data.js');
const { checkLimits } = require('../lib/ops.js');

const WINDOW_MIN = 30; // an alert counts as a warning if trouble follows within this time
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const median = a => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);

// The minute a trial went wrong: measured core reached the action level, or the person had to stop.
function troubleMinute(w) {
  const hot = w.samples.find(s => s.coreMeasured >= CFG.coreCritical)?.t ?? Infinity;
  const stopped = /^stopped/.test(w.outcome || '') ? w.samples.at(-1).t : Infinity;
  const first = Math.min(hot, stopped);
  return first === Infinity ? null : first;
}

function runTrial(w, Model = Profiler) {
  const model = new Model(w.profile);
  const trouble = troubleMinute(w);
  const out = { id: w.id, person: w.person ?? w.id, sex: w.profile.sex ?? null, age: w.profile.age ?? null, clothing: w.profile.clothing ?? null, bodyKg: w.profile.bodyKg ?? null,
    vo2peak: w.profile.vo2peak ?? null, bmi: w.profile.bodyKg && w.profile.heightM ? w.profile.bodyKg / w.profile.heightM ** 2 : null,
    trouble, errors: [], hotErrors: [], hot: [], calm: [], frames: [], points: [],
    warnedAt: null, anyBodyAlert: false };
  const ownKg = w.profile.bodyKg ?? CFG.bodyKg;
  let bodyAlert = false;
  for (const s of w.samples) {
    const f = model.push(s);
    const measured = s.coreMeasured;
    const any = f.level === 'high' || f.level === 'critical';
    // With no heart rate there is nothing new from the body: keep the last verdict, so an alert
    // that only says "signal lost in a hot place" is not credited as a warning.
    if (f.hr != null) bodyAlert = any && !f.envOnly;
    const flags = { any, body: bodyAlert };
    out.frames.push(f);
    if (bodyAlert) {
      out.anyBodyAlert = true;
      if (trouble != null && s.t <= trouble && s.t >= trouble - WINDOW_MIN) out.warnedAt ??= s.t;
    }
    if (measured == null) continue;
    if (f.ct != null) {
      out.errors.push(f.ct - measured);
      if (measured >= CFG.coreCritical) out.hotErrors.push(f.ct - measured);
      // Kept so the report can say where the estimate reads low: how hard the heart is working for
      // each watt the body makes per kg, which is what the filter has to go on.
      const wkg = s.metabolicW == null ? null : s.metabolicW / ownKg;
      out.points.push({ err: f.ct - measured, measured, kg: w.profile.bodyKg ?? null,
        ratio: wkg != null && wkg >= 3 && f.effort != null ? f.effort / wkg : null });
    }
    if (measured >= CFG.coreCritical) out.hot.push(flags);
    else if (measured < CFG.coreCaution && !(trouble != null && trouble >= s.t && trouble - s.t <= WINDOW_MIN)) out.calm.push(flags);
  }
  return out;
}

function summarise(trials) {
  const errors = trials.flatMap(t => t.errors);
  const n = errors.length;
  const bias = mean(errors);
  const sd = n > 1 ? Math.sqrt(errors.reduce((a, b) => a + (b - bias) ** 2, 0) / (n - 1)) : 0;
  const hot = trials.flatMap(t => t.hot), calm = trials.flatMap(t => t.calm);
  const share = (list, key) => (list.length ? list.filter(f => f[key]).length / list.length : null);
  const bad = trials.filter(t => t.trouble != null), quiet = trials.filter(t => t.trouble == null);
  const warned = bad.filter(t => t.warnedAt != null);
  return {
    trials: trials.length, people: new Set(trials.map(t => t.person)).size, minutes: n, bias,
    rmse: n ? Math.sqrt(errors.reduce((a, b) => a + b * b, 0) / n) : null,
    limitsOfAgreement: [bias - 1.96 * sd, bias + 1.96 * sd], hotBias: mean(trials.flatMap(t => t.hotErrors)),
    troubles: bad.length, warned: warned.length, warnedShare: bad.length ? warned.length / bad.length : null,
    medianLead: median(warned.map(t => t.trouble - t.warnedAt)),
    missed: bad.filter(t => t.warnedAt == null).map(t => ({ id: t.id, trouble: t.trouble })),
    hotFlagged: share(hot, 'body'), hotFlaggedAny: share(hot, 'any'), hotMinutes: hot.length,
    falseAlarms: share(calm, 'body'), falseAlarmsAny: share(calm, 'any'), calmMinutes: calm.length,
    quietTrials: quiet.length, quietAlerted: quiet.length ? quiet.filter(t => t.anyBodyAlert).length / quiet.length : null,
  };
}

// 95% intervals from resampling whole people, because one person's minutes and trials are alike.
function intervals(trials, keys = ['bias', 'rmse', 'hotBias', 'warnedShare', 'hotFlagged', 'falseAlarms'], rounds = 400) {
  const groups = [...trials.reduce((m, t) => m.set(t.person, [...(m.get(t.person) || []), t]), new Map()).values()];
  if (groups.length < 5) return {};
  let seed = 1;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const draws = Array.from({ length: rounds }, () =>
    summarise(Array.from(groups, () => groups[Math.floor(random() * groups.length)]).flat()));
  return Object.fromEntries(keys.map(k => {
    const v = draws.map(d => d[k]).filter(x => x != null).sort((a, b) => a - b);
    return [k, v.length ? [v[Math.floor(v.length * 0.025)], v[Math.floor(v.length * 0.975)]] : null];
  }));
}

// Do the warnings work as well for women as for men, and for older people? A group of fewer than five says nothing.
function byGroup(trials) {
  const pct = x => (x == null ? 'n/a' : `${(100 * x).toFixed(0)}%`);
  const groups = { Women: t => t.sex === 'female', Men: t => t.sex === 'male',
    [`Under ${CFG.olderFrom}`]: t => t.age != null && t.age < CFG.olderFrom, [`${CFG.olderFrom} or older`]: t => t.age >= CFG.olderFrom,
    'Under 60 kg': t => t.bodyKg != null && t.bodyKg < 60, '60 to 75 kg': t => t.bodyKg >= 60 && t.bodyKg < 75, '75 kg or more': t => t.bodyKg >= 75,
    'BMI under 25': t => t.bmi != null && t.bmi < 25, 'BMI 25 or more': t => t.bmi != null && t.bmi >= 25,
    'Least fit third': t => t.vo2peak != null && t.vo2peak < 45, 'Middle third': t => t.vo2peak != null && t.vo2peak >= 45 && t.vo2peak < 55, 'Fittest third': t => t.vo2peak != null && t.vo2peak >= 55,
    'Cloth overalls': t => t.clothing === 'ordinary', 'Sealed suit': t => t.clothing === 'sealed' };
  return ['', 'The same for each group', ...Object.entries(groups).map(([name, belongs]) => {
    const r = summarise(trials.filter(belongs));
    return `  ${name}: ${r.people} people${r.people < 5 ? ', too few to say' : `, warned ${r.warned} of ${r.troubles}, false alarms ${pct(r.falseAlarms)}`}`;
  })].join('\n');
}

// Where does the estimate read low? The filter has only the heart rate to go on, so it understates
// whoever's pulse stays low under load: a heavier person, or anyone working hard at a modest heart rate.
// Worth knowing before deciding who most needs a real core sensor.
function whereLow(trials) {
  const pts = trials.flatMap(t => t.points || []);
  if (!pts.length) return '';
  const deg = x => (x == null ? '   n/a' : `${x >= 0 ? '+' : ''}${x.toFixed(2)} °C`);
  const line = (name, set) => {
    const hot = set.filter(p => p.measured >= CFG.coreCaution);
    return `  ${name.padEnd(22)} ${String(set.length).padStart(5)} min  ${deg(mean(set.map(p => p.err)))}` +
      `   while measured >= ${CFG.coreCaution} °C: ${deg(hot.length ? mean(hot.map(p => p.err)) : null)} over ${hot.length}`;
  };
  const bands = [
    ['By body weight', [['Under 60 kg', p => p.kg != null && p.kg < 60], ['60 to 75 kg', p => p.kg != null && p.kg >= 60 && p.kg < 75], ['75 kg or more', p => p.kg != null && p.kg >= 75]]],
    ['By heart rate for the work done (heart effort per W/kg)',
      [['Under 0.06, low', p => p.ratio != null && p.ratio < 0.06], ['0.06 to 0.09', p => p.ratio != null && p.ratio >= 0.06 && p.ratio < 0.09],
        ['0.09 or more', p => p.ratio != null && p.ratio >= 0.09]]],
  ];
  const out = ['', 'Where the estimate reads low (negative means it understates how hot the person is)'];
  for (const [title, groups] of bands) {
    const any = groups.some(([, pick]) => pts.some(pick));
    if (!any) continue;
    out.push(`  ${title}`);
    for (const [name, pick] of groups) {
      const set = pts.filter(pick);
      if (set.length) out.push(line(`  ${name}`, set));
    }
  }
  return out.length > 2 ? out.join('\n') : '';
}

function evaluate(workers) {
  const trials = workers.map(w => runTrial(w));
  const result = summarise(trials);
  if (!result.minutes) throw new Error('No minutes with both an estimate and a measured core_temp_c.');
  result.ci = intervals(trials);
  result.groups = byGroup(trials);
  result.whereLow = whereLow(trials);
  return result;
}

function report(r) {
  const pct = x => (x == null ? 'n/a' : `${(100 * x).toFixed(0)}%`);
  const deg = x => (x == null ? 'n/a' : `${x.toFixed(2)} °C`);
  const ci = (key, show) => (r.ci?.[key] ? ` (95% interval ${show(r.ci[key][0])} to ${show(r.ci[key][1])})` : '');
  return [
    `Trials: ${r.trials}   people: ${r.people}   paired minutes: ${r.minutes}`,
    '',
    'Core temperature estimate minus measured',
    `  bias ${deg(r.bias)}${ci('bias', deg)}`,
    `  RMSE ${deg(r.rmse)}${ci('rmse', deg)}`,
    `  95% limits of agreement ${r.limitsOfAgreement.map(deg).join(' to ')}`,
    `  bias while measured >= ${CFG.coreCritical} °C: ${deg(r.hotBias)}${ci('hotBias', deg)}`,
    '',
    `High/Critical alerts from the worker's own readings`,
    `  trouble (reached ${CFG.coreCritical} °C or had to stop) with an alert in the ${WINDOW_MIN} min before: `
      + `${r.warned} of ${r.troubles}, ${pct(r.warnedShare)}${ci('warnedShare', pct)}`,
    `  typical warning: ${r.medianLead ?? 'n/a'} min`,
    `  minutes measured >= ${CFG.coreCritical} °C flagged: ${pct(r.hotFlagged)} of ${r.hotMinutes}${ci('hotFlagged', pct)}`,
    `  false alarms, share of minutes below ${CFG.coreCaution} °C with no trouble in the next ${WINDOW_MIN} min: `
      + `${pct(r.falseAlarms)} of ${r.calmMinutes}${ci('falseAlarms', pct)}`,
    `  trials without trouble that alerted at some point: ${pct(r.quietAlerted)} of ${r.quietTrials}`,
    '',
    'Counting "abnormally hot place" alerts as well',
    `  hot minutes flagged ${pct(r.hotFlaggedAny)}, false alarms ${pct(r.falseAlarmsAny)}`,
    ...(r.whereLow ? [r.whereLow] : []),
    ...(r.groups ? [r.groups] : []),
    ...r.missed.slice(0, 20).map(e => `  no warning: ${e.id}, trouble at minute ${e.trouble}`),
    '',
    'Judge the evidence by the number of people and events, not minutes.',
  ].join('\n');
}

module.exports = { evaluate, report, runTrial, summarise, intervals, byGroup, whereLow, troubleMinute };

if (require.main === module) {
  try {
    const [file, thresholds] = process.argv.slice(2);
    if (!file) throw new Error('Usage: node scripts/validate.js data.csv [thresholds.json]');
    if (thresholds) Object.assign(CFG, checkLimits(JSON.parse(fs.readFileSync(thresholds, 'utf8')), CFG).values);
    console.log(`${file}\n${thresholds ? `Thresholds from ${thresholds}` : 'Built-in thresholds'}`);
    console.log(report(evaluate(parseCsv(fs.readFileSync(file, 'utf8')))));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
