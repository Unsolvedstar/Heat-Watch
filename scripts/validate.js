// Compare the model with measured core temperature (e.g. ingestible sensor) in a CSV.
// Usage: node scripts/validate.js data.csv [thresholds.json]   (CSV as for replay, plus core_temp_c)
'use strict';
const fs = require('node:fs');
const { Profiler, CFG } = require('../src/model.js');
const { parseCsv } = require('../src/data.js');
const { checkLimits } = require('../lib/ops.js');

function evaluate(workers) {
  const errors = [];
  const events = [];
  let eventMinutes = 0, eventFlagged = 0, calmMinutes = 0, calmFlagged = 0;

  for (const w of workers) {
    const model = new Profiler(w.profile);
    let firstAlert = null, firstEvent = null;
    for (const s of w.samples) {
      const f = model.push(s);
      const measured = s.coreMeasured;
      const alerted = f.level === 'high' || f.level === 'critical';
      if (alerted && firstAlert == null) firstAlert = s.t;
      if (measured == null) continue;
      if (f.ct != null) errors.push(f.ct - measured);
      if (measured >= CFG.coreCritical) {
        if (firstEvent == null) firstEvent = s.t;
        eventMinutes++;
        if (alerted) eventFlagged++;
      } else if (measured < CFG.coreCaution) {
        calmMinutes++;
        if (alerted) calmFlagged++;
      }
    }
    if (firstEvent != null) {
      events.push({
        id: w.id, firstEvent, firstAlert,
        leadMin: firstAlert == null ? null : firstEvent - firstAlert,
      });
    }
  }

  const n = errors.length;
  if (!n) throw new Error('No minutes with both an estimate and a measured core_temp_c.');
  const bias = errors.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(errors.reduce((a, b) => a + (b - bias) ** 2, 0) / (n - 1)) : 0;
  return {
    workers: workers.length, minutes: n, bias,
    rmse: Math.sqrt(errors.reduce((a, b) => a + b * b, 0) / n),
    limitsOfAgreement: [bias - 1.96 * sd, bias + 1.96 * sd],
    events,
    sensitivity: eventMinutes ? eventFlagged / eventMinutes : null,
    falseAlarmRate: calmMinutes ? calmFlagged / calmMinutes : null,
    eventMinutes, calmMinutes,
  };
}

function report(r) {
  const pct = x => (x == null ? 'n/a' : `${(100 * x).toFixed(1)}%`);
  const lines = [
    `Workers: ${r.workers}   paired minutes: ${r.minutes}`,
    `Core temp estimate minus measured: bias ${r.bias.toFixed(2)} °C, RMSE ${r.rmse.toFixed(2)} °C`,
    `95% limits of agreement: ${r.limitsOfAgreement.map(x => x.toFixed(2)).join(' to ')} °C`,
    `Minutes measured >= ${CFG.coreCritical} °C flagged High/Critical: ${pct(r.sensitivity)} of ${r.eventMinutes}`,
    `Minutes measured < ${CFG.coreCaution} °C flagged High/Critical: ${pct(r.falseAlarmRate)} of ${r.calmMinutes}`,
    ...r.events.map(e => (e.leadMin == null
      ? `${e.id}: MISSED (reached threshold at minute ${e.firstEvent}, never alerted)`
      : `${e.id}: first alert ${e.leadMin} min before the threshold (negative = late)`)),
    '',
    'Minutes from one worker are not independent: judge the evidence by the number of workers and events.',
  ];
  return lines.join('\n');
}

module.exports = { evaluate, report };

if (require.main === module) {
  try {
    const [file, thresholds] = process.argv.slice(2);
    if (!file) throw new Error('Usage: node scripts/validate.js data.csv [thresholds.json]');
    if (thresholds) Object.assign(CFG, checkLimits(JSON.parse(fs.readFileSync(thresholds, 'utf8')), CFG).values);
    console.log(thresholds ? `Thresholds from ${thresholds}` : 'Built-in thresholds');
    console.log(report(evaluate(parseCsv(fs.readFileSync(file, 'utf8')))));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
