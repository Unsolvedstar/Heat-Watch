// "Are you all right?": asked by the phone when someone stops moving, or by the control room.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Shift } = require('../server.js');
const { Motion, LIMIT, GAP_MS } = require('../src/still.js');
const { buildReport } = require('../lib/report.js');
const { digest } = require('../lib/past.js');

function setup(options = {}) {
  const clock = { t: 1_000_000_000 };
  const shift = new Shift({ now: () => clock.t, ...options });
  const wait = minutes => { clock.t += minutes * 60000; shift.advance(); };
  const work = (id, minutes, sample) => { for (let i = 0; i < minutes; i++) { shift.addSample({ worker_id: id, ...sample }); wait(1); } };
  const last = id => shift.workers.get(id).frames.at(-1);
  const open = id => shift.alerts.items.filter(a => a.workerId === id && a.ackBy == null);
  const say = (id, said, asked = false) => shift.setAnswer({ worker_id: id, said, asked });
  return { clock, shift, wait, work, last, open, say };
}
const EASY = { hr_bpm: 80, skin_temp_c: 33 };
const DANGER = { hr_bpm: 168, core_sensor_c: 38.9 };

test('a phone that raises the alarm by itself is counted for the site, and so is how it turned out', () => {
  const { shift, work, wait, say } = setup();
  work('B', 5, EASY);
  for (let i = 0; i < 2; i++) { // B stops moving, does not answer, and is fine when somebody gets there
    say('B', 'silent');
    say('B', 'fine');
    work('B', 2, EASY);
  }
  say('B', 'silent'); // and once where a workmate found them and stayed
  say('B', 'helped');
  work('A', 2, EASY);
  shift.setCheck({ worker_id: 'A', on: true, by: 'Sup' }); // the control room's own question is not the phone's
  wait(4);
  say('A', 'fine', true);
  wait(1);
  const { sum } = digest(buildReport(shift, { id: '1', site: 'S', endMinute: 30 }));
  assert.deepStrictEqual(sum.still, { alarms: 3, fine: 2 }, 'three alarms from the phones, two of them false');
});

test('no answer from someone lying still is Critical at once, and the alert waits for a person', () => {
  const { shift, work, last, open, say } = setup();
  work('A', 5, EASY);
  say('A', 'fine');
  assert.strictEqual(shift.workers.get('A').check, null, 'an answer nobody asked for changes nothing');
  say('A', 'silent');
  assert.deepStrictEqual([last('A').level, last('A').reasons[0]], ['critical', 'Not moving, and not answering their phone']);
  say('A', 'silent');
  assert.strictEqual(open('A').length, 1, 'said twice, one alert');
  work('A', 2, EASY);
  assert.strictEqual(last('A').level, 'critical', 'ordinary readings do not end it');
  say('A', 'helped');
  assert.match(last('A').reasons[0], /^Not moving, and not answering their phone\. Someone is with them/);
  assert.deepStrictEqual([shift.state().workers[0].check.said, open('A').length], ['helped', 1]);
  say('A', 'fine');
  assert.deepStrictEqual([last('A').level, shift.state().workers[0].check], ['normal', { since: 5, by: null, said: 'fine', at: 7 }]);
  assert.strictEqual(open('A').length, 1, 'someone still has to say what was done');
  work('A', 1, DANGER);
  assert.strictEqual(open('A').length, 2, 'getting too hot after that is a new alert');
});

test('someone already Critical who then stops moving raises a new alert, and workmates hear of it', () => {
  const { shift, work, open, say } = setup();
  for (const id of ['A', 'B']) shift.addWorker({ worker_id: id, name: `Name ${id}`, zone: 'Stope 1', age: 30 });
  shift.addSample({ worker_id: 'B', ...EASY });
  work('A', 2, DANGER);
  shift.addSample({ worker_id: 'B', ...EASY });
  shift.acknowledge({ id: open('A')[0].id, by: 'Sup', action: 'medical' });
  assert.strictEqual(shift.phone('B').others[0].silent, false);
  say('A', 'silent');
  assert.strictEqual(open('A').length, 1);
  assert.strictEqual(shift.phone('B').others[0].silent, true, 'so they are told to check the air first');
  say('A', 'fine');
  work('A', 1, DANGER);
  assert.strictEqual(open('A').length, 1, 'still just as hot: nothing new');
});

test('answering the alert face to face ends it; calling for help does not', () => {
  const { shift, work, last, open, say } = setup();
  work('A', 5, EASY);
  say('A', 'silent');
  shift.acknowledge({ id: open('A')[0].id, by: 'Sup', action: 'medical' });
  assert.strictEqual(last('A').level, 'critical');
  shift.setCheck({ worker_id: 'A', on: false, by: 'Sup' });
  assert.deepStrictEqual([last('A').level, shift.workers.get('A').check], ['normal', null]);
  say('A', 'silent');
  shift.acknowledge({ id: open('A')[0].id, by: 'Sup', action: 'checked' });
  assert.strictEqual(last('A').level, 'normal');
  // An older alert answered later says nothing about a new silence.
  say('A', 'silent');
  say('A', 'fine');
  work('A', 1, EASY);
  say('A', 'silent');
  shift.acknowledge({ id: open('A')[0].id, by: 'Sup', action: 'checked' });
  assert.deepStrictEqual([last('A').level, open('A').length], ['critical', 1]);
});

test('the control room asks: the phone answers, or the alarm goes, even when the phone is out of reach', () => {
  const { shift, wait, work, last, open, say } = setup();
  assert.throws(() => shift.setCheck({ worker_id: 'A', on: true }), /unknown/);
  shift.addWorker({ worker_id: 'A', age: 30 });
  assert.throws(() => shift.setCheck({ worker_id: 'A', on: true }), /not on duty/);
  work('A', 5, EASY);
  const ask = () => shift.setCheck({ worker_id: 'A', on: true, by: 'Sup' });
  ask();
  ask();
  assert.strictEqual(shift.log.filter(e => e.type === 'asked').length, 1, 'asking twice is one question');
  assert.deepStrictEqual(shift.mine('A').check, { since: 5, by: 'Sup', said: null });
  say('A', 'fine', true);
  assert.deepStrictEqual([shift.mine('A').check.said, open('A').length], ['fine', 0]);
  ask();
  say('A', 'unwell', true);
  assert.strictEqual(shift.mine('A').check.said, 'unwell');
  ask();
  shift.setCheck({ worker_id: 'A', on: false, by: 'Sup' }); // reached by radio
  say('A', 'silent', true);
  assert.strictEqual(last('A').level, 'normal', 'too late: the question was taken back');
  ask();
  say('A', 'silent', true);
  assert.deepStrictEqual([last('A').level, last('A').reasons[0]], ['critical', 'Not answering the control room']);
  say('A', 'fine', true);
  ask();
  wait(3);
  assert.notStrictEqual(last('A').level, 'critical');
  wait(1);
  assert.deepStrictEqual([last('A').level, open('A').at(-1).reasons.includes('Not answering the control room')], ['critical', true], 'nothing heard at all');
  assert.throws(() => shift.setAnswer({ worker_id: 'A', said: 'maybe' }), /said must be/);
  assert.throws(() => shift.setCheck({ worker_id: 'A' }), /on must be/);
});

test('their own alarm counts even while the control room is waiting for an answer', () => {
  const { shift, work, last, say } = setup();
  work('A', 5, EASY);
  shift.setCheck({ worker_id: 'A', on: true, by: 'Sup' });
  say('A', 'silent');
  assert.match(last('A').reasons[0], /^Not moving/);
});

test('signing off ends it; a report from someone not yet on duty still raises the alarm', () => {
  const { shift, wait, work, last, open, say } = setup();
  work('A', 5, EASY);
  say('A', 'silent');
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  const w = shift.workers.get('A');
  assert.deepStrictEqual([w.model.silent, w.check, shift.active(w)], [null, null, false]);
  shift.addWorker({ worker_id: 'B', age: 30 });
  say('B', 'silent'); // their readings are still on the way
  wait(1);
  assert.deepStrictEqual([last('B').level, open('B').length], ['critical', 1]);
  const seen = id => shift.state().workers.find(x => x.id === id).active;
  assert.deepStrictEqual([seen('A'), seen('B')], [false, true], 'so the dashboard shows B, though nothing was ever measured');
  say('B', 'fine');
  assert.strictEqual(shift.active(shift.workers.get('B')), false);
  say('B', 'silent');
  assert.strictEqual(open('B').length, 2, 'and again the next time');
});

test('a restart keeps the question, the alarm and the report the same', () => {
  const journal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-check-')), 's.jsonl');
  const { shift, clock, wait, work, open, say } = setup({ journal });
  shift.addWorker({ worker_id: 'A', age: 30, zone: 'Z' });
  shift.setWork('Z', 'heavy');
  shift.setWork('Z', 'heavy');
  work('A', 5, EASY);
  shift.setCheck({ worker_id: 'A', on: true, by: 'Sup' });
  wait(5);
  work('A', 2, EASY);
  shift.acknowledge({ id: open('A').at(-1).id, by: 'Sup', action: 'checked' });
  work('A', 3, { hr_bpm: 130, ago_s: 90 });
  say('A', 'silent');
  work('A', 2, EASY);
  const again = new Shift({ journal, now: () => clock.t });
  again.advance();
  for (const k of ['frames', 'check', 'duty']) assert.deepStrictEqual(again.workers.get('A')[k], shift.workers.get('A')[k], k);
  assert.deepStrictEqual([again.alerts.items, again.log, again.workers.get('A').model.silent], [shift.alerts.items, shift.log, shift.workers.get('A').model.silent]);
  assert.strictEqual(fs.readFileSync(journal, 'utf8').match(/"type":"work"/g).length, 1);
  assert.ok(shift.workers.get('A').model.history.every(r => r.metabolicW === 415));
  const [a] = buildReport(shift, { id: 'now' }).workers;
  assert.deepStrictEqual(a.silent.map(s => [s.from, s.to]), [[8, 12], [15, null]]);
});

test('a break that ends too early is let through, and kept for the report', () => {
  const { shift, work } = setup();
  shift.addWorker({ worker_id: 'A', age: 30, rest_hr: 60 });
  work('A', 40, { hr_bpm: 150 });
  shift.setCooling({ worker_id: 'A', on: true, by: 'Sup' });
  work('A', 2, { hr_bpm: 118 });
  const during = shift.state().workers[0].cooling;
  assert.deepStrictEqual([during.ready, shift.mine('A').cooling.ready], [false, false]);
  assert.match(during.against[0], /heart rate 118, should be 90 or less/);
  shift.setCooling({ worker_id: 'A', on: false, by: 'Sup' });
  shift.setCooling({ worker_id: 'A', on: true, by: 'Sup' });
  work('A', 60, { hr_bpm: 70 });
  assert.deepStrictEqual(shift.state().workers[0].cooling.ready, true);
  shift.setCooling({ worker_id: 'A', on: false, by: 'Sup' });
  const [first, second] = buildReport(shift, { id: 'now' }).workers[0].cooling;
  assert.match(first.against[0], /heart rate 118/);
  assert.strictEqual(second.against, undefined);
});

test('a phone says whether it can tell that someone stopped moving; it is not told to anyone how much they move', () => {
  const { shift, work } = setup();
  work('A', 1, { ...EASY, moves: true, battery: { phone: 50 } });
  assert.strictEqual(shift.state().workers[0].moves, true);
  work('A', 1, { ...EASY, moves: false });
  assert.strictEqual(shift.state().workers[0].moves, false);
  work('A', 1, { ...EASY, moves: 'lots' });
  assert.strictEqual(shift.state().workers[0].moves, false);
});

// ---- the phone's side: has it moved? ----

const G = 9.81;
function feel(motion, from, seconds, at) {
  let t = from;
  for (let i = 0; i < seconds * 50; i++) motion.add(...at((t += 20) / 1000), t);
  return t;
}

test('a phone at rest is still; breathing, sensor noise and an engine do not count as moving', () => {
  const motion = new Motion();
  assert.strictEqual(motion.still(0), null, 'no readings yet');
  let t = feel(motion, 0, 60, s => [0.04 * Math.sin(97 * s), 0.12 * Math.sin(1.6 * s), G]);
  assert.ok(motion.still(t) > 59000);
  t = feel(motion, t, 60, s => { const v = 2.5 * Math.sin(2 * Math.PI * 11 * s); return [v, v, G + v]; });
  assert.ok(motion.still(t) > 119000);
});

test('turning over, walking and a touch are signs of life', () => {
  const motion = new Motion();
  const tilt = degrees => { const a = (degrees * Math.PI) / 180; return [G * Math.sin(a), 0, G * Math.cos(a)]; };
  let t = feel(motion, 0, 30, () => tilt(0));
  t = feel(motion, t, 3, () => tilt(2));
  assert.ok(motion.still(t) > 32000, 'two degrees are nothing');
  t = feel(motion, t, 3, () => tilt(6));
  assert.ok(motion.still(t) < 3000, 'six are');
  t = feel(motion, t, 20, s => [2 * Math.sin(12 * s), 3 * Math.sin(6 * s), G + 3 * Math.sin(12 * s)]);
  assert.ok(motion.still(t) < 1000);
  t = feel(motion, t, 20, () => tilt(0));
  assert.ok(motion.still(t) > 15000);
  motion.touched(t);
  assert.strictEqual(motion.still(t), 0);
  assert.ok(LIMIT > 0.3 && LIMIT < 1);
});

test('a phone that shifts because it buzzed has not been moved by anyone', () => {
  const lying = [() => [0, 0, G], () => [0, G * Math.sin(0.4), G * Math.cos(0.4)]];
  const quiet = new Motion(), buzzed = new Motion();
  let t = feel(quiet, 0, 60, lying[0]);
  feel(buzzed, 0, 60, lying[0]);
  buzzed.shaken();
  feel(quiet, t, 5, lying[1]);
  t = feel(buzzed, t, 5, lying[1]);
  assert.ok(quiet.still(t) < 5000, 'the same shift without a buzz is a movement');
  assert.strictEqual(buzzed.still(t), 65000 - 20, 'the time lying still goes on');
  t = feel(buzzed, t, 2, lying[0]);
  assert.ok(buzzed.still(t) < 2000, 'and they are felt when they do move');
});

test('a phone that says nothing for a while cannot tell, and starts afresh afterwards', () => {
  const motion = new Motion();
  const t = feel(motion, 0, 60, () => [0, 0, G]);
  assert.strictEqual(motion.still(t + GAP_MS + 1), null);
  motion.touched(t + GAP_MS + 1);
  feel(motion, t + 60000, 1, () => [0, 0, G]);
  assert.ok(motion.still(t + 61000) <= 1000, 'the time in between is not counted as lying still');
  assert.strictEqual(motion.add(NaN, 0, G, t + 62000), false);
});
