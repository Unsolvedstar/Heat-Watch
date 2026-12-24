// Advice from published rules: sleep, breaks, work and rest, and a whole area in trouble.
const test = require('node:test');
const assert = require('node:assert');
const { CFG, WORK, Profiler, tiredness, tiredBand, recovery, workMinutes, wbgtLimit, wbgtOf, kitLoad, withKit, workMinutesIn, CLOTHES, placement, bodyArea } = require('../src/model.js');
const { areas, areaText } = require('../src/alerts.js');

const slept = (hoursSlept, both, awakeH) => ({ hoursSlept, sleptBefore: both == null ? null : both - hoursSlept, wokeAt: awakeH == null ? null : -60 * awakeH });

test('tiredness gives the points of the published table', () => {
  const points = (...a) => tiredness(slept(...a), 0).points;
  assert.deepStrictEqual([2, 3, 4, 5, 8].map(h => points(h, 12 + h, 1)), [12, 8, 4, 0, 0], 'sleep in 24 hours');
  assert.deepStrictEqual([8, 9, 10, 11, 12, 16].map(h => points(5, h, 1)), [8, 6, 4, 2, 0, 0], 'sleep in 48 hours');
  assert.deepStrictEqual([12, 13, 16].map(h => points(6, 12, h)), [0, 1, 4], 'one for each hour awake beyond that');
  assert.strictEqual(points(0, 0, 0), 20, 'and no more than the table gives');
});

test('the six examples in the guide come out as the guide says', () => {
  const band = (...a) => tiredBand(tiredness(slept(...a), 0).points);
  assert.deepStrictEqual([band(6, 12, 8), band(5, 11, 8), band(5, 11, 18), band(4, 10, 8), band(4, 8, 8), band(2, 5, 4)],
    ['fine', 'self', 'stop', 'watch', 'stop', 'stop']);
});

test('tiredness grows with the hours of the shift, and says when an answer is missing', () => {
  const early = tiredness(slept(6, 12, 8), 0), late = tiredness(slept(6, 12, 8), 9 * 60);
  assert.deepStrictEqual([early.points, late.points, late.awake], [0, 5, 17]);
  assert.strictEqual(tiredness({}, 0), null);
  assert.deepStrictEqual(tiredness(slept(4, null, 20), 0), { points: 4, known: false, awake: 20 }, 'awake for long means nothing without the 48 hours');
  assert.strictEqual(tiredness(slept(4, 9, null), 0).known, false);
});

test('minutes of work an hour: normal breaks at the limit, fewer above it, none when NIOSH draws no schedule', () => {
  for (const watts of Object.values(WORK)) for (const used of [true, false]) {
    const limit = wbgtLimit(watts, used);
    assert.strictEqual(workMinutes(limit - 0.01, watts, used), 60);
    let last = 60;
    for (let t = limit + 0.1; t < limit + 8; t += 0.1) {
      const minutes = workMinutes(t, watts, used);
      assert.ok(minutes <= last && minutes % 5 === 0 && minutes >= 0);
      // Work and rest together stay within the limit for the hour.
      const mean = (minutes * watts + (60 - minutes) * CFG.restMetabolicW) / 60;
      if (minutes) assert.ok(t <= wbgtLimit(mean, used) + 1e-9, `${watts} W at ${t}`);
      last = minutes;
    }
  }
  // NIOSH figure 8-2, read by eye for people used to the heat and moderate work: 45 min/h near 29, 30 near 30, 15 near 31 °C.
  assert.deepStrictEqual([29, 30, 31].map(t => workMinutes(t, WORK.moderate, true)), [45, 30, 15]);
  assert.ok(workMinutes(29, WORK.moderate, false) < workMinutes(29, WORK.moderate, true));
});

test('WBGT comes from whatever was measured', () => {
  assert.strictEqual(wbgtOf({ wbgt: 27, wb: 40, db: 50 }), 27);
  assert.ok(Math.abs(wbgtOf({ tnwb: 26, tg: 30 }) - 27.2) < 1e-9);
  assert.ok(Math.abs(wbgtOf({ wb: 26, db: 30 }) - 27.32) < 1e-9);
  assert.strictEqual(wbgtOf({ wb: 26 }), null);
});

test('the kind of work moves the heat limit', () => {
  const level = metabolicW => {
    const model = new Profiler({ acclimatized: true });
    let f;
    for (let t = 0; t < 30; t++) f = model.push({ t, hr: 85, wbgt: 27.5, metabolicW });
    return f;
  };
  assert.ok(level(WORK.light).wbgtLimit > level(undefined).wbgtLimit && level(undefined).wbgtLimit === level(WORK.moderate).wbgtLimit);
  assert.deepStrictEqual([level(WORK.moderate).level, level(WORK.heavy).level], ['normal', 'caution']);
});

test('a cooling break is only called done when nothing speaks against it', () => {
  const ready = (f, rest = 60, unwell) => recovery(f, rest, unwell).ready;
  assert.strictEqual(ready({ hr: 88, ct: 37.4 }), true);
  assert.strictEqual(ready({ hr: 91, ct: 37.4 }), false);
  assert.strictEqual(ready({ hr: 91, ct: 37.4 }, 85), true, 'someone whose heart is always fast');
  assert.strictEqual(ready({ hr: 96, ct: 37.4 }, 85), false);
  assert.strictEqual(ready({ hr: 80, ct: 38.0 }), false);
  assert.strictEqual(ready({ hr: 80, ct: 37.2, coreSensor: 38.1 }), false);
  assert.strictEqual(ready({ hr: 80, ct: 37.2 }, 60, true), false);
  assert.strictEqual(ready({ hr: null, ct: null }), null);
  assert.strictEqual(ready(null), null);
  assert.strictEqual(ready({ hr: null, coreSensor: 38.4 }), false, 'a hot core sensor counts even without a heart rate');
  assert.match(recovery({ hr: 104, ct: 38.2 }, 60).against.join(), /heart rate 104, should be 90 or less,estimated core temperature 38\.2 °C, should be below 38\.0/);
});

test('someone who does not answer is Critical at once, whatever their readings, and only for that long', () => {
  const model = new Profiler({});
  const run = (n, sample) => { let f; for (let i = 0; i < n; i++) f = model.push({ t: (model.t ?? -1) + 1, ...sample }); return f; };
  assert.strictEqual(run(5, { hr: 75 }).level, 'normal');
  model.silent = 'Not moving';
  const f = run(1, { hr: 75 });
  assert.deepStrictEqual([f.level, f.envOnly, f.reasons[0]], ['critical', false, 'Not moving']);
  assert.deepStrictEqual([run(5, {}).level, model.assess(model.t).reasons[0]], ['critical', 'Not moving'], 'without a heart rate too');
  model.silent = null;
  assert.strictEqual(run(1, { hr: 75 }).level, 'normal', 'no five minutes of waiting as after a hot body');
  model.silent = 'Not moving';
  assert.deepStrictEqual([run(1, { hr: 75, wb: 34, db: 36 }).envOnly], [false], 'not only the place');
});

test('two or three people in trouble in one place point at the place', () => {
  const p = (id, zone, level, more) => ({ id, zone, level, envOnly: false, practice: false, ...more });
  const crew = [p('A', 'Stope 4', 'critical'), p('B', 'Stope 4', 'high'), p('C', 'Stope 4', 'normal'), p('D', 'Stope 2', 'critical')];
  assert.deepStrictEqual(areas(crew), [{ zone: 'Stope 4', of: 3, who: ['A', 'B'] }]);
  assert.match(areaText(areas(crew)[0]), /^Stope 4: 2 of 3 people are in trouble at the same time\. Get everyone out/);
  const many = n => Array.from({ length: 10 }, (_, i) => p(`W${i}`, 'Level 9', i < n ? 'high' : 'caution'));
  assert.deepStrictEqual([areas(many(2)).length, areas(many(3)).length], [0, 1], 'two of ten can be chance');
  assert.deepStrictEqual(areas([p('A', 'X', 'high', { envOnly: true }), p('B', 'X', 'high', { envOnly: true })]), [], 'a hot place is said already');
  assert.deepStrictEqual(areas([p('A', 'X', 'critical', { practice: true }), p('B', 'X', 'critical')]), []);
  assert.deepStrictEqual(areas([p('A', '-', 'critical'), p('B', '-', 'critical')]), [], 'no zone, no area');
  assert.deepStrictEqual(areas([p('A', 'X', 'nodata'), p('B', 'X', 'critical')]), []);
});

test('gear makes the work heavier, more so for someone light, and never lighter', () => {
  const more = p => Number(kitLoad(p).more.toFixed(3));
  assert.strictEqual(kitLoad({}), null, 'nobody said what it weighs');
  assert.strictEqual(more({ kitKg: 10, bodyKg: 70 }), 0.27);
  assert.ok(more({ kitKg: 10, bodyKg: 50 }) > 0.27);
  assert.strictEqual(more({ kitKg: 10, bodyKg: 110 }), 0.27, 'no discount for someone heavy');
  assert.strictEqual(more({ kitKg: 0, bodyKg: 50 }), 0);
  // Sex only stands in for a body weight that nobody gave.
  assert.strictEqual(more({ kitKg: 6, sex: 'female', bodyKg: 80 }), more({ kitKg: 6, sex: 'male', bodyKg: 80 }));
  assert.strictEqual(more({ kitKg: 6, sex: 'female' }), more({ kitKg: 6, bodyKg: 60 }));
  assert.strictEqual(more({ kitKg: 6 }), more({ kitKg: 6, sex: 'female' }), 'not known: the stricter one');
  assert.strictEqual(withKit(300, null), 300);
  assert.strictEqual(withKit(525, kitLoad({ kitKg: 40, bodyKg: 40 })), 700);
});

test('gear lowers the heat limit and the time to work, but leaves the risk from the heart alone', () => {
  const run = profile => {
    const model = new Profiler({ age: 30, restHr: 60, ...profile });
    let f;
    for (let t = 0; t < 30; t++) f = model.push({ t, hr: 85, wbgt: 27.5, metabolicW: 300 });
    return { f, model };
  };
  const plain = run({}), geared = run({ kitKg: 8, bodyKg: 55 });
  assert.ok(geared.f.wbgtLimit < plain.f.wbgtLimit - 0.5);
  assert.deepStrictEqual([plain.f.level, geared.f.level], ['normal', 'caution']);
  assert.match(geared.f.reasons.join(), /with 8 kg of gear/);
  for (const k of ['risk', 'ct', 'psi', 'effort']) assert.strictEqual(geared.f[k], plain.f[k], k);
  assert.strictEqual(geared.model.history[0].metabolicW, 300, 'kept without the gear, so that it never counts twice');
  assert.ok(workMinutes(29, withKit(300, kitLoad({ kitKg: 8, bodyKg: 55 })), true) < workMinutes(29, 300, true));
  const woman = run({ sex: 'female', kitKg: 6, bodyKg: 70 }).f, man = run({ sex: 'male', kitKg: 6, bodyKg: 70 }).f;
  assert.deepStrictEqual(woman, man, 'sex by itself changes nothing');
});

test('clothing counts as hotter by the ACGIH table, and a fully closed suit has no limit', () => {
  assert.deepStrictEqual(Object.values(CLOTHES).map(c => c.add), [0, 0.5, 1, 3, 11, 11]);
  assert.strictEqual(kitLoad({ clothing: 'ordinary' }), null);
  assert.strictEqual(kitLoad({ clothing: 'sealed', kitKg: 6 }).text, '6 kg of gear and a suit that sweat cannot get through');
  const last = clothing => {
    const model = new Profiler({ age: 30, restHr: 60, clothing });
    let f;
    for (let t = 0; t < 30; t++) f = model.push({ t, hr: 85, wbgt: 21 });
    return f;
  };
  const plain = last('ordinary'), sealed = last('sealed'), closed = last('closed');
  assert.deepStrictEqual([plain.level, sealed.level, closed.level], ['normal', 'caution', 'caution']);
  assert.ok(Math.abs(plain.wbgtLimit - sealed.wbgtLimit - 11) < 1e-9);
  assert.strictEqual(sealed.wbgt, 21, 'the place is shown as it was measured');
  assert.strictEqual(sealed.risk, plain.risk);
  assert.match(closed.reasons.join(), /no heat limit covers it/);
  assert.strictEqual(workMinutesIn(kitLoad({ clothing: 'double' }), 26, 300, true), workMinutes(29, 300, true));
  assert.strictEqual(workMinutesIn(kitLoad({ clothing: 'closed' }), 10, 210, true), 0, 'cold makes it no safer to say');
  assert.strictEqual(workMinutesIn(null, 29, 300, true), workMinutes(29, 300, true));
});

test('who the SA guideline says may be given work in heat', () => {
  const flags = (p, watts) => placement(p, watts).flags.map(f => (f.stop ? 'STOP ' : '') + f.text);
  assert.deepStrictEqual(flags({}, 300), [], 'nothing known, nothing said');
  assert.deepStrictEqual(flags({ bodyKg: 70, heightM: 1.75, age: 30 }, 415), []);
  assert.match(flags({ bodyKg: 44, heightM: 1.6 }, 300)[0], /^STOP .*under 45 kg/);
  // From 45 to 50 kg two of its rules hold at once.
  assert.deepStrictEqual(flags({ bodyKg: 47 }).map(f => /new recruit under 50 kg|not for strenuous work/.exec(f)[0]), ['new recruit under 50 kg', 'not for strenuous work']);
  assert.match(flags({ bodyKg: 47, heightM: 1.6 }, 300)[0], /^STOP Body mass 47 kg: not for strenuous work.*the work here is over that/);
  assert.match(flags({ bodyKg: 53, heightM: 1.6 }, 210)[0], /^Body mass 53 kg: not for strenuous work, over 160 W/);
  assert.match(flags({ bodyKg: 53, heightM: 1.6 }, 300)[0], /^STOP .*the work here is over that/);
  assert.match(flags({ bodyKg: 95, heightM: 1.6 }, 300)[0], /^STOP BMI 37/);
  assert.match(flags({ bodyKg: 80, heightM: 1.6 }, 300)[0], /BMI 31: obesity/);
  assert.deepStrictEqual(flags({ restricted: true }), ['STOP A doctor has limited their work in heat']);
  // Age alone is no reason to keep anyone out of the heat; at strenuous work the guideline asks for a doctor.
  assert.deepStrictEqual(flags({ age: 58, bodyKg: 70, heightM: 1.75 }, 210), []);
  assert.match(flags({ age: 58, bodyKg: 70, heightM: 1.75 }, 300)[0], /special medical assessment/);
  assert.deepStrictEqual(flags({ age: 49, bodyKg: 70, heightM: 1.75 }, 525), []);
});

test('work counts as strenuous above 160 W for each square metre of that person"s skin', () => {
  const at = (p, watts) => placement(p, watts);
  assert.ok(Math.abs(bodyArea(70, 1.75) - 1.85) < 0.01, 'Du Bois');
  assert.strictEqual(bodyArea(70, null), null);
  // A smaller person crosses into strenuous at lighter work than a bigger one.
  const small = { bodyKg: 50, heightM: 1.55 }, big = { bodyKg: 90, heightM: 1.85 };
  assert.deepStrictEqual([at(small, WORK.light).strenuous, at(big, WORK.light).strenuous], [false, false]);
  assert.deepStrictEqual([at(small, WORK.moderate).strenuous, at(big, WORK.moderate).strenuous], [true, false]);
  assert.strictEqual(at({}, WORK.moderate).strenuous, true, 'a standard 1.8 m² body when nobody said');
  assert.strictEqual(at({}, null).strenuous, null, 'nobody has said how hard the work is');
  // Gear counts towards it.
  assert.strictEqual(at({ bodyKg: 90, heightM: 1.85, kitKg: 12 }, WORK.moderate).strenuous, true);
});

test('a doctor"s limit raises the level and says so without the reason', () => {
  const model = new Profiler({ age: 30, restHr: 60, restricted: true });
  let f;
  for (let t = 0; t < 10; t++) f = model.push({ t, hr: 70 });
  assert.strictEqual(f.level, 'caution');
  assert.match(f.reasons.join(), /A doctor has limited their work in heat/);
  assert.doesNotMatch(f.reasons.join(), /pregnan|illness|screen/i);
});
