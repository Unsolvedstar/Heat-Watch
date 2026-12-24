// Fits the overheating risk in src/model.js to the PROSPIE study and reports how it does on people
// left out of the fit. Prints the numbers for CFG.risk; it changes no files.
// Usage: node scripts/tune.js [--sweep]      (run scripts/datasets.js first)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { CFG } = require('../src/model.js');
const { parseCsv } = require('../src/data.js');
const { runTrial, summarise, intervals, report, byGroup, troubleMinute } = require('./validate.js');

const FOLDS = 10;
const load = name => parseCsv(fs.readFileSync(path.join(__dirname, '..', 'datasets', `${name}-trials.csv`), 'utf8'));

// One row per minute with heart rate: what the model knew, and whether trouble came within the horizon.
function rowsOf(w) {
  const trouble = troubleMinute(w);
  return runTrial(w).frames.flatMap((f, i) => {
    if (f.hr == null) return [];
    const near = trouble != null && trouble >= f.t && trouble - f.t <= CFG.riskHorizonMin;
    const hotAgain = w.samples.slice(i, i + CFG.riskHorizonMin + 1).some(s => s.coreMeasured >= CFG.coreCritical);
    const stops = /^stopped/.test(w.outcome || '') && w.samples.at(-1).t - f.t <= CFG.riskHorizonMin;
    return [{ core: f.ct, effort: f.effort, skin: f.skin, y: near || hotAgain || stops ? 1 : 0 }];
  });
}

// Logistic regression by Newton's method on standardised inputs.
function fit(rows, keys) {
  const stats = keys.map(k => {
    const m = rows.reduce((s, r) => s + r[k], 0) / rows.length;
    return { m, sd: Math.sqrt(rows.reduce((s, r) => s + (r[k] - m) ** 2, 0) / rows.length) };
  });
  const X = rows.map(r => [1, ...keys.map((k, j) => (r[k] - stats[j].m) / stats[j].sd)]);
  const size = keys.length + 1;
  let w = Array(size).fill(0);
  for (let round = 0; round < 25; round++) {
    const g = Array(size).fill(0), H = Array.from({ length: size }, (_, i) => Array.from({ length: size }, (__, j) => (i === j ? 1e-6 : 0)));
    X.forEach((x, n) => {
      const p = 1 / (1 + Math.exp(-x.reduce((s, v, j) => s + v * w[j], 0)));
      for (let i = 0; i < size; i++) {
        g[i] += (rows[n].y - p) * x[i];
        for (let j = 0; j < size; j++) H[i][j] += p * (1 - p) * x[i] * x[j];
      }
    });
    const step = solve(H, g);
    w = w.map((v, i) => v + step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  const out = { base: w[0] - keys.reduce((s, _, j) => s + (w[j + 1] * stats[j].m) / stats[j].sd, 0) };
  keys.forEach((k, j) => { out[k] = w[j + 1] / stats[j].sd; });
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Number(v.toFixed(3))]));
}

function solve(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < b.length; i++) {
    const p = M.slice(i).reduce((best, r, k) => (Math.abs(r[i]) > Math.abs(M[best][i]) ? k + i : best), i);
    [M[i], M[p]] = [M[p], M[i]];
    for (let r = 0; r < b.length; r++) {
      if (r === i) continue;
      const f = M[r][i] / M[i][i];
      for (let c = i; c <= b.length; c++) M[r][c] -= f * M[i][c];
    }
  }
  return M.map((r, i) => r[b.length] / r[i]);
}

const model = rows => ({
  ...CFG.risk,
  withSkin: fit(rows.filter(r => r.skin != null), ['core', 'effort', 'skin']),
  hrOnly: fit(rows, ['core', 'effort']),
});

function main() {
  const workers = load('prospie'), outside = load('notley');
  const people = [...new Set(workers.map(w => w.person))].sort();
  const fold = new Map(people.map((p, i) => [p, i % FOLDS]));
  const data = workers.map(w => ({ w, fold: fold.get(w.person), rows: rowsOf(w) }));
  const shipped = CFG.risk;
  const models = Array.from({ length: FOLDS }, (_, k) => model(data.filter(d => d.fold !== k).flatMap(d => d.rows)));
  const heldOut = () => {
    const trials = data.map(d => { CFG.risk = models[d.fold]; return runTrial(d.w); });
    CFG.risk = final;
    return trials;
  };
  const final = model(data.flatMap(d => d.rows));

  if (process.argv.includes('--sweep')) {
    console.log('High at   warned   typical warning   false alarms   (people left out of the fit)');
    const chosen = CFG.riskHigh;
    for (const high of [25, 30, 35, 40, 45, 50]) {
      CFG.riskHigh = high;
      const r = summarise(heldOut());
      console.log(`${high}%       ${r.warned}/${r.troubles}   ${r.medianLead} min            ${(100 * r.falseAlarms).toFixed(1)}%`);
    }
    CFG.riskHigh = chosen;
    return;
  }

  const trials = heldOut();
  console.log(`PROSPIE, each person scored by a model fitted without them (${FOLDS} groups)\n`);
  console.log(report({ ...summarise(trials), ci: intervals(trials), groups: byGroup(trials) }));

  console.log('\nDid the risk mean what it says? (same left-out people)');
  const bins = Array.from({ length: 10 }, () => ({ n: 0, said: 0, real: 0 }));
  trials.forEach((t, i) => {
    const seen = t.frames.filter(f => f.hr != null);
    seen.forEach((f, j) => {
      const b = bins[Math.min(9, Math.floor(f.risk / 10))];
      b.n++;
      b.said += f.risk;
      b.real += data[i].rows[j].y;
    });
  });
  for (const b of bins) if (b.n) console.log(`  said ${(b.said / b.n).toFixed(0)}%: happened ${((100 * b.real) / b.n).toFixed(0)}%  (${b.n} minutes)`);

  console.log('\nNotley, a different laboratory, never used for fitting\n');
  const other = outside.map(w => runTrial(w));
  console.log(report({ ...summarise(other), ci: intervals(other) }));
  console.log(`\nFitted on everyone in PROSPIE:\n${JSON.stringify(final, null, 2)}`);
  const same = ['withSkin', 'hrOnly'].every(m => Object.keys(final[m]).every(k => Math.abs(final[m][k] - shipped[m][k]) < 0.0015));
  console.log(same ? 'These match src/model.js.' : 'These DIFFER from src/model.js: update CFG.risk there.');
}

module.exports = { fit };
if (require.main === module) main();
