const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/model.js');
const D = require('../src/data.js');

const close = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
const feed = (model, minutes, sample, from = 0) => {
  let out;
  for (let t = from; t < from + minutes; t++) out = model.push(Object.assign({ t }, sample));
  return out;
};

test('underground WBGT and NIOSH limits', () => {
  close(M.wbgtUnderground(28, 34), 29.8, 1e-9);
  close(M.wbgtLimit(300, true), 28.2, 0.1);
  close(M.wbgtLimit(300, false), 25.0, 0.1);
});

test('core estimate tracks sustained heart rate and ignores a gap', () => {
  let s = { ct: 37, v: 0 };
  for (let i = 0; i < 240; i++) s = M.coreTempStep(s, 140);
  close(s.ct, 38.6, 0.15);
  assert.strictEqual(M.coreTempStep(s, null).ct, s.ct);
});

test('PSI endpoints', () => {
  assert.strictEqual(M.psi(37, 60, 37, 60), 0);
  assert.strictEqual(M.psi(39.5, 180, 37, 60), 10);
});

test('RMSSD rejects artifacts and needs enough beats', () => {
  const rr = Array.from({ length: 60 }, (_, i) => 800 + (i % 2 ? 20 : -20));
  close(M.rmssd(rr), 40, 1e-9);
  rr[10] = 2600;
  close(M.rmssd(rr), 40, 1e-9);
  assert.strictEqual(M.rmssd(rr.slice(0, 10)), null);
});

test('rest in cool air stays normal; hard work in heat escalates', () => {
  const calm = feed(new M.Profiler(), 60, { hr: 75, rmssd: 40, skin: 33, wbgt: 22 });
  assert.strictEqual(calm.level, 'normal');
  const hot = feed(new M.Profiler(), 180, { hr: 155, rmssd: 10, skin: 36.5, wbgt: 31 });
  assert.strictEqual(hot.level, 'critical');
});

test('forecast warns before the threshold is crossed', () => {
  const f = M.forecastCore(38.2, 0.02, 30);
  assert.ok(f.minutesToCritical > 0 && f.minutesToCritical <= 30);
  assert.strictEqual(M.forecastCore(37.2, -0.01, 30).minutesToCritical, null);
});

test('lost heart rate is never reported as safe', () => {
  const p = new M.Profiler();
  feed(p, 30, { hr: 75, rmssd: 40, skin: 33, wbgt: 22 });
  const after = p.assess(40);
  assert.strictEqual(after.level, 'nodata');
  assert.strictEqual(after.score, null);
  assert.strictEqual(new M.Profiler().push({ t: 0, hr: 0 }).level, 'nodata');
});

test('reported symptoms override good readings and missing sensors', () => {
  const p = new M.Profiler();
  p.symptoms = true;
  assert.strictEqual(p.push({ t: 0, hr: 70, wbgt: 22 }).level, 'critical');
  assert.strictEqual(p.assess(30).level, 'critical');
});

test('alerts escalate at once and step down only after sustained improvement', () => {
  const p = new M.Profiler();
  assert.strictEqual(p.hold(3, 0), 3);
  assert.strictEqual(p.hold(1, 1), 3);
  assert.strictEqual(p.hold(1, 5), 3);
  assert.strictEqual(p.hold(1, 6), 1);
});

test('losing the signal never downgrades a high or critical worker', () => {
  const p = new M.Profiler();
  feed(p, 180, { hr: 155, rmssd: 10, skin: 36.5, wbgt: 31 });
  const after = p.assess(200);
  assert.strictEqual(after.level, 'critical');
  assert.match(after.reasons[0], /Signal lost/);
});

test('fractional CSV minutes are refused', () => {
  assert.throws(() => D.parseCsv('worker_id,minute,hr_bpm\nA,1.5,80'), /whole number/);
});

test('out-of-order samples are refused', () => {
  const p = new M.Profiler();
  p.push({ t: 5, hr: 80 });
  assert.throws(() => p.push({ t: 5, hr: 80 }), /out of order/);
});

test('CSV import parses, applies strict defaults and rejects bad input', () => {
  const [w] = D.parseCsv('worker_id,minute,hr_bpm,tnwb_c,tg_c\nA,1,90,28,34\nA,0,88,28,34');
  assert.strictEqual(w.samples[0].t, 0);
  assert.strictEqual(w.profile.acclimatized, false);
  assert.match(w.note, /Default values/);
  assert.throws(() => D.parseCsv('worker_id,minute\nA,0'), /hr_bpm/);
  assert.throws(() => D.parseCsv('worker_id,minute,hr_bpm\nA,0,80\nA,0,81'), /two rows/);
});

test('simulated crew produces the intended spread', () => {
  const peak = {}, final = {};
  const order = ['nodata', 'normal', 'caution', 'high', 'critical'];
  for (const w of D.simulate()) {
    const p = new M.Profiler(w.profile);
    peak[w.id] = 'nodata';
    for (const s of w.samples) {
      final[w.id] = p.push(s);
      if (order.indexOf(final[w.id].level) > order.indexOf(peak[w.id])) peak[w.id] = final[w.id].level;
    }
  }
  assert.strictEqual(peak['W-101'], 'critical');
  assert.strictEqual(peak['W-103'], 'normal');
  assert.strictEqual(final['W-106'].level, 'nodata');
});
