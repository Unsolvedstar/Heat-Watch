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

test('a page opened again goes on from the minutes it had, but not from the shift before', () => {
  const profile = { age: 30, restHr: 60 };
  const rows = Array.from({ length: 90 }, (_, t) => ({ t, hr: 150, skin: 36 }));
  const whole = new M.Profiler(profile);
  rows.forEach(r => whole.push(r));
  assert.strictEqual(M.Profiler.resume(profile, rows, 95).core.ct, whole.core.ct);
  assert.ok(whole.core.ct > 38, 'worth keeping');
  assert.strictEqual(M.Profiler.resume(profile, rows, 89 + 360).t, null, 'six hours later it is a new shift');
  const later = rows.map(r => ({ ...r, t: r.t + 1000 }));
  assert.strictEqual(M.Profiler.resume(profile, [...rows, ...later], 1095).history.length, 90);
  assert.strictEqual(M.Profiler.resume(profile, [...rows, ...rows.slice(0, 5)], 95).history.length, 90, 'out of order minutes are left out');
  assert.strictEqual(M.Profiler.resume(profile, [], 5).t, null);
});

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

test('the risk rises with core temperature, effort and skin, and warns before the action level', () => {
  const risk = (...a) => M.heatRisk(...a).percent;
  assert.ok(risk(38.2, 0.6, 36) > risk(37.8, 0.6, 36));
  assert.ok(risk(38.2, 0.8, 36) > risk(38.2, 0.6, 36));
  assert.ok(risk(38.2, 0.6, 37) > risk(38.2, 0.6, 35.5));
  const p = new M.Profiler();
  let f, t = 0;
  do f = p.push({ t, hr: 155, skin: 36.5 }); while (f.level !== 'high' && f.level !== 'critical' && ++t < 200);
  assert.ok(f.ct < M.CFG.coreCritical, `first warning at an estimated ${f.ct} °C`);
});

test('a loose skin sensor cannot hide the risk', () => {
  const without = M.heatRisk(38.4, 0.8, null).percent;
  assert.ok(M.heatRisk(38.4, 0.8, 25).percent >= Math.floor(M.CFG.risk.skinTrust * without));
  assert.strictEqual(M.heatRisk(38.4, 0.8, 25).drivers.find(d => d.key === 'skin').share, null, 'and is shown as not used');
});

test('a strap put on in the middle of work catches up; one put on at rest does not jump', () => {
  const after = (hr, minutes) => feed(new M.Profiler({ restHr: 70 }), minutes, { hr }).ct;
  const worked = feed(new M.Profiler({ restHr: 70 }), 120, { hr: 140 }).ct;
  assert.ok(worked - after(140, 15) < 0.35, 'within 15 min');
  close(after(75, 1), 37.1, 0.1);
});

test('after a long gap the estimate follows the new heart rate faster', () => {
  const worked = () => { const p = new M.Profiler(); feed(p, 60, { hr: 90 }); return p; };
  const gap = worked().push({ t: 100, hr: 150 }).ct - worked().push({ t: 60, hr: 150 }).ct;
  assert.ok(gap > 0.1, String(gap));
});

test('a low resting heart rate raises the estimate, a high one lowers it', () => {
  const at = restHr => feed(new M.Profiler({ restHr }), 90, { hr: 130 }).ct;
  assert.ok(at(50) > at(70) && at(70) > at(90));
});

test('WBGT from a whirling hygrometer, and none from half a reading', () => {
  close(M.wbgtFromWetDry(28, 34), 29.98, 0.01);
  close(new M.Profiler().push({ t: 0, hr: 80, wb: 28, db: 34 }).wbgt, 29.98, 0.01);
  assert.strictEqual(new M.Profiler().push({ t: 0, hr: 80, wb: 28 }).wbgt, null);
});

test('lost heart rate is never reported as safe', () => {
  const p = new M.Profiler();
  feed(p, 30, { hr: 75, rmssd: 40, skin: 33, wbgt: 22 });
  const after = p.assess(40);
  assert.strictEqual(after.level, 'nodata');
  assert.strictEqual(after.risk, null);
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
  assert.deepStrictEqual(peak, { 'W-101': 'critical', 'W-102': 'high', 'W-103': 'normal', 'W-104': 'high', 'W-105': 'high', 'W-106': 'caution' });
  assert.strictEqual(final['W-106'].level, 'nodata');
  assert.ok(order.indexOf(final['W-104'].level) < 3, 'recovers after the cooling break');
});

test('a CSV file is read whichever way a spreadsheet saved it', () => {
  const expected = D.parseCsv('worker_id,zone,minute,hr_bpm,skin_temp_c,rr_ms\nA,"Level 9, east",0,90,36.5,"800;810"\nA,x,1,,,');
  assert.deepStrictEqual([expected[0].zone, expected[0].samples], ['Level 9, east', [{ t: 0, hr: 90, skin: 36.5, rr: [800, 810] }, { t: 1 }]]);
  for (const text of [
    '\ufeffworker_id;zone;minute;hr_bpm;skin_temp_c;rr_ms\r\nA;Level 9, east;0;90;36,5;"800;810"\r\nA;x;1;;;\r\n;;;;;\r\n',
    'worker_id\tzone\tminute\thr_bpm\tskin_temp_c\trr_ms\nA\t"Level 9, east"\t0\t90\t36,5\t800;810\nA\tx\t1\t\t\t',
    '"worker_id","zone","minute","hr_bpm","skin_temp_c","rr_ms"\n"A","Level 9, east","0","90","36.5","800;810"\n"A","x","1","","",""\n',
  ]) assert.deepStrictEqual(D.parseCsv(text), expected);
  assert.strictEqual(D.parseCsv('worker_id,zone,minute,hr_bpm\nA,"the ""old"" stope",0,80')[0].zone, 'the "old" stope');
});
