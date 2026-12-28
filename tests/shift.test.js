// One shift: duty, late readings, practice, cooling breaks, rest checks and readings typed in by hand.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Shift } = require('../server.js');

const START = 1_000_000_000;
function setup(options = {}) {
  const clock = { t: START };
  const shift = new Shift({ now: () => clock.t, ...options });
  const wait = minutes => { clock.t += minutes * 60000; shift.advance(); };
  const work = (id, minutes, sample) => {
    for (let i = 0; i < minutes; i++) {
      shift.addSample({ worker_id: id, ...sample });
      wait(1);
    }
  };
  const last = id => shift.workers.get(id).frames.at(-1);
  const alerts = id => shift.alerts.items.filter(a => a.workerId === id);
  return { clock, shift, wait, work, last, alerts };
}
const HARD = { hr_bpm: 160, skin_temp_c: 36.8 };
const DANGER = { hr_bpm: 168, core_sensor_c: 38.9 };
const EASY = { hr_bpm: 80, skin_temp_c: 33 };

test('people who have not started are not assessed; the first heart rate puts them on duty', () => {
  const { shift, wait, work, alerts } = setup();
  shift.addWorker({ worker_id: 'A', age: 30, zone: 'Z' });
  shift.addEnv({ zone: 'Z', wb_c: 34, db_c: 36 });
  wait(30);
  const w = shift.workers.get('A');
  assert.deepStrictEqual([w.duty, w.frames.length, alerts('A').length], ['waiting', 0, 0]);
  shift.addSample({ worker_id: 'A', wbgt_c: 25 });
  assert.strictEqual(w.duty, 'waiting', 'a temperature is not a person');
  work('A', 2, EASY);
  assert.deepStrictEqual([w.duty, w.dutyAt], ['on', 30]);
  wait(10);
  assert.strictEqual(w.frames.at(-1).level, 'nodata');
  assert.strictEqual(alerts('A').at(-1).level, 'nodata', 'silence on duty alerts');
});

test('a sensor that keeps dropping out raises one alert, not one for every gap', () => {
  const { shift, wait, work, alerts } = setup();
  const dropOut = () => { work('A', 2, EASY); wait(10); }; // back in contact, then out of it long enough to be noticed
  for (let i = 0; i < 3; i++) dropOut();
  const lost = () => alerts('A').filter(a => a.level === 'nodata').length;
  assert.strictEqual(lost(), 1, 'one line for a sensor that comes and goes');
  assert.strictEqual(shift.workers.get('A').frames.at(-1).level, 'nodata', 'and the screen still says nothing is known');
  shift.acknowledge({ id: alerts('A').at(-1).id, by: 'Sup', action: 'sensor' });
  dropOut();
  assert.strictEqual(lost(), 2, 'it drops again after the sensor was seen to: news again');
});

test('signing off stops alerts and forgets the level; further readings bring the person back', () => {
  const { shift, wait, work, last, alerts } = setup();
  work('A', 150, HARD);
  assert.strictEqual(last('A').level, 'critical');
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  const w = shift.workers.get('A');
  const before = alerts('A').length;
  assert.deepStrictEqual([w.duty, w.offBy, shift.mine('A').level], ['done', 'Sup', 'off']);
  shift.addSample({ worker_id: 'A', ...EASY }); // the phone has not noticed yet
  assert.strictEqual(w.duty, 'done');
  wait(60);
  assert.strictEqual(alerts('A').length, before);
  work('A', 1, EASY);
  assert.strictEqual(w.duty, 'on', 'still wearing the strap an hour later means still at work');
  assert.strictEqual(last('A').level, 'normal', 'the hour signed off counts as rest');
});

test('only time signed off counts as rest, not time out of signal', () => {
  const back = away => {
    const { shift, wait, work, last } = setup();
    work('A', 150, HARD);
    away(shift, wait);
    work('A', 1, EASY);
    return last('A');
  };
  assert.strictEqual(back((shift, wait) => wait(60)).level, 'critical', 'lost signal assumes nothing');
  const brief = back((shift, wait) => { shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' }); wait(5); });
  assert.strictEqual(brief.level, 'critical', 'five minutes off do not cool anyone');
  const nextDay = back((shift, wait) => { shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' }); wait(16 * 60); });
  assert.strictEqual(nextDay.level, 'normal', 'the next day starts afresh');
});

test('a sign-off can be undone, and does nothing twice', () => {
  const { shift, work } = setup();
  work('A', 3, EASY);
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  const entries = shift.log.length;
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  assert.strictEqual(shift.log.length, entries);
  shift.setDuty({ worker_id: 'A', on: true, by: 'Sup' });
  assert.strictEqual(shift.workers.get('A').duty, 'on');
});

test('late readings fill the gap and correct the estimate, but never rewrite what was shown', () => {
  const journal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-late-')), 'shift.jsonl');
  const { clock, shift, wait, work, last, alerts } = setup({ journal });
  work('A', 20, EASY);
  wait(90); // underground, out of signal, working hard
  const shown = shift.workers.get('A').frames.map(f => [f.t, f.level]);
  assert.strictEqual(last('A').level, 'nodata');
  for (let m = 20; m < 110; m++) {
    shift.addSample({ worker_id: 'A', ...HARD, ago_s: Math.round((clock.t - START) / 1000) - m * 60 - 30 });
  }
  shift.addSample({ worker_id: 'A', hr_bpm: 100, skin_temp_c: 35 });
  assert.strictEqual(shift.workers.get('A').rev, 0);
  wait(1);
  const w = shift.workers.get('A');
  assert.deepStrictEqual(w.frames.filter(f => f.t < 110).map(f => [f.t, f.level]), shown, 'shown levels stay as they were');
  const filled = w.frames.find(f => f.t === 100);
  assert.deepStrictEqual([filled.hr, filled.late], [160, true]);
  assert.ok(last('A').ct > 38.4, `estimate now knows about the hard work: ${last('A').ct}`);
  assert.strictEqual(w.rev, 1, 'dashboards are told to fetch the minutes again');
  const late = alerts('A').at(-1).from != null ? alerts('A').at(-1) : alerts('A').find(a => a.from != null);
  assert.ok(late === undefined || (late.from >= 20 && late.to < 110 && late.minute === 110));
  const again = new Shift({ journal, now: () => clock.t });
  again.advance();
  assert.deepStrictEqual(again.alerts.items, shift.alerts.items);
  assert.deepStrictEqual(again.workers.get('A').frames, w.frames);
});

test('danger while out of contact raises an alert even if the person has recovered since', () => {
  const { clock, shift, wait, work, alerts } = setup();
  work('A', 20, EASY);
  wait(240);
  const ago = m => Math.round((clock.t - START) / 1000) - m * 60 - 30;
  for (let m = 20; m < 120; m++) shift.addSample({ worker_id: 'A', ...HARD, ago_s: ago(m) });
  for (let m = 120; m < 260; m++) shift.addSample({ worker_id: 'A', hr_bpm: 70, skin_temp_c: 32.5, ago_s: ago(m) });
  work('A', 1, { hr_bpm: 70, skin_temp_c: 32.5 });
  const late = alerts('A').find(a => a.from != null);
  assert.ok(late, 'a late alert exists');
  assert.strictEqual(late.level, 'critical');
  assert.ok(late.from > 20 && late.to < 200, `${late.from} to ${late.to}`);
  assert.strictEqual(alerts('A').filter(a => a.from != null).length, 1, 'one alert, not one per minute');
});

test('a stored minute goes to its own place even when it is only just over', () => {
  const { clock, shift, wait, work } = setup();
  work('A', 5, EASY);
  wait(1);
  clock.t += 20000;
  shift.addSample({ worker_id: 'A', hr_bpm: 90, ago_s: 50 }); // the minute that ended 20 s ago
  shift.addSample({ worker_id: 'A', hr_bpm: 100, ago_s: 5 }); // this minute
  clock.t += 40000;
  shift.advance();
  assert.deepStrictEqual(shift.workers.get('A').frames.slice(-2).map(f => [f.t, f.hr, f.late ?? false]), [[5, 90, true], [6, 100, false]]);
});

test('a late copy of a minute that did arrive is ignored; impossible ages are refused', () => {
  const { shift, wait, work } = setup();
  work('A', 10, EASY);
  const before = structuredClone(shift.workers.get('A').frames);
  shift.addSample({ worker_id: 'A', hr_bpm: 190, ago_s: 300 });
  wait(1);
  assert.deepStrictEqual(shift.workers.get('A').frames.slice(0, 9), before.slice(0, 9));
  assert.strictEqual(shift.workers.get('A').rev, 0);
  assert.throws(() => shift.addSample({ worker_id: 'A', hr_bpm: 80, ago_s: 3600 }), /before this shift/);
  assert.throws(() => shift.addSample({ worker_id: 'A', hr_bpm: 80, ago_s: -5 }), /ago_s/);
  assert.throws(() => shift.addSample({ worker_id: 'A', hr_bpm: 80, ago_s: 1e6 }), /ago_s/);
});

test('practice is marked everywhere, never mixes with real readings and never covers a real person', () => {
  const { shift, work, last, alerts } = setup();
  work('A', 3, { hr_bpm: 168, core_sensor_c: 38.7, practice: true });
  assert.strictEqual(last('A').level, 'critical');
  assert.match(last('A').reasons[0], /^PRACTICE/);
  assert.match(alerts('A')[0].reasons, /^PRACTICE/);
  const hot = last('A').ct;
  work('A', 1, EASY);
  assert.strictEqual(last('A').practice, undefined);
  assert.ok(last('A').ct < hot && last('A').ct < 37.3, 'the estimate starts again');
  assert.throws(() => shift.addSample({ worker_id: 'A', hr_bpm: 70, practice: true }), /practise as someone else/);
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  shift.setDuty({ worker_id: 'A', on: true, by: 'A', practice: true });
  assert.doesNotThrow(() => shift.addSample({ worker_id: 'A', hr_bpm: 70, practice: true }), 'allowed again after signing off');
});

test('cooling breaks start from the answer or a button, and end at sign-off', () => {
  const { shift, wait, work, alerts } = setup();
  work('A', 120, HARD);
  const w = shift.workers.get('A');
  shift.acknowledge({ id: alerts('A').at(-1).id, by: 'Sup', action: 'cooling', note: 'to the station' });
  assert.deepStrictEqual(w.cooling, { since: 120, by: 'Sup' });
  assert.ok(alerts('A').every(a => a.ackBy === 'Sup' && a.action === 'cooling'), 'one answer covers the earlier alerts');
  wait(7);
  assert.deepStrictEqual(shift.mine('A').cooling, { by: 'Sup', minutes: 7, ready: null }, 'without a heart rate it cannot be told');
  shift.setCooling({ worker_id: 'A', on: false, by: 'Sup' });
  assert.strictEqual(w.cooling, null);
  shift.setCooling({ worker_id: 'A', on: true, by: 'Sup' });
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  assert.strictEqual(w.cooling, null);
  assert.throws(() => shift.setCooling({ worker_id: 'A', on: true, by: 'Sup' }), /not on duty/);
  assert.throws(() => shift.acknowledge({ id: alerts('A')[0].id, by: 'Sup' }), /no open alert/);
});

test('an unknown action or alert is refused', () => {
  const { shift, work, alerts } = setup();
  work('A', 1, { core_sensor_c: 39, hr_bpm: 100 });
  assert.throws(() => shift.acknowledge({ id: alerts('A')[0].id, by: 'Sup', action: 'toString' }), /unknown action/);
  assert.throws(() => shift.acknowledge({ id: 'nope', by: 'Sup' }), /no open alert/);
});

test('feeling unwell again after the first report was answered alerts again', () => {
  const { shift, work, last, alerts } = setup();
  work('A', 2, EASY);
  const unwell = () => shift.setSymptoms({ worker_id: 'A', on: true, by: 'A' });
  unwell();
  unwell();
  assert.strictEqual(alerts('A').length, 1, 'pressing twice is one alert');
  shift.acknowledge({ id: alerts('A')[0].id, by: 'Sup', action: 'checked' });
  unwell();
  assert.strictEqual(alerts('A').filter(a => a.ackBy == null).length, 1);
  shift.setSymptoms({ worker_id: 'A', on: false, by: 'Sup' });
  work('A', 6, EASY);
  assert.strictEqual(last('A').level, 'normal');
});

test('someone already Critical who then feels unwell raises a new alert', () => {
  const { shift, work, alerts } = setup();
  work('A', 2, { ...EASY, core_sensor_c: 38.8 });
  shift.acknowledge({ id: alerts('A')[0].id, by: 'Sup', action: 'sensor' });
  shift.setSymptoms({ worker_id: 'A', on: true, by: 'A' });
  const open = alerts('A').filter(a => a.ackBy == null);
  assert.strictEqual(open.length, 1);
  assert.match(open[0].reasons, /Symptoms reported/);
});

test('symptoms from someone who has not started or has signed off still alert', () => {
  const { shift, wait, work, last, alerts } = setup();
  shift.addWorker({ worker_id: 'A', age: 30 });
  shift.setSymptoms({ worker_id: 'A', on: true, by: 'A' });
  assert.strictEqual(alerts('A').length, 1);
  work('B', 2, EASY);
  shift.setDuty({ worker_id: 'B', on: false, by: 'Sup' });
  shift.setSymptoms({ worker_id: 'B', on: true, by: 'B' });
  wait(5);
  assert.strictEqual(last('B').level, 'critical');
  shift.setDuty({ worker_id: 'B', on: false, by: 'Sup' });
  assert.strictEqual(shift.workers.get('B').model.symptoms, false, 'whoever signs them off takes over');
});

test('a rest check changes the estimate; one taken while still warm from work is refused', () => {
  const { shift, work, last } = setup();
  const { shift: other, work: workOther, last: lastOther } = setup();
  shift.addWorker({ worker_id: 'A', age: 30 });
  shift.setBaseline({ worker_id: 'A', rest_hr: 52, hours_slept: 5, by: 'A' });
  work('A', 60, { hr_bpm: 120 });
  workOther('A', 60, { hr_bpm: 120 });
  assert.ok(last('A').ct > lastOther('A').ct + 0.1);
  assert.throws(() => shift.setBaseline({ worker_id: 'A', rest_hr: 104 }), /35-90/);
  assert.throws(() => shift.setBaseline({ worker_id: 'A' }), /rest_hr or hours_slept/);
  assert.throws(() => other.setBaseline({ worker_id: 'nobody', rest_hr: 60 }), /unknown/);
});

test('a temperature typed in by hand counts for two hours and is then called old', () => {
  const { shift, wait, work, last } = setup();
  shift.addWorker({ worker_id: 'A', age: 30, zone: 'Z' });
  shift.addEnv({ zone: 'Z', wb_c: 33, db_c: 35, manual: true, by: 'Sup' });
  work('A', 60, EASY);
  assert.deepStrictEqual([last('A').saBand, last('A').level, last('A').envOnly], ['abnormal', 'high', true]);
  assert.strictEqual(shift.state().zones.Z.old, false);
  work('A', 90, EASY);
  assert.strictEqual(shift.state().zones.Z.old, true);
  assert.strictEqual(last('A').saBand, null);
  wait(1);
  assert.throws(() => shift.addEnv({ zone: 'Z', wb_c: 35, db_c: 33, manual: true }), /wet bulb cannot/);
  assert.throws(() => shift.addEnv({ zone: 'Z', wb_c: 90, db_c: 95, manual: true }), /°C/);
  assert.throws(() => shift.addEnv({ zone: 'Z' }), /at least one/);
});

test('someone who has worked cannot be removed; someone who has not can', () => {
  const { shift, work } = setup();
  shift.addWorker({ worker_id: 'A', age: 30 });
  work('B', 2, EASY);
  shift.removeWorker({ worker_id: 'A' });
  assert.throws(() => shift.removeWorker({ worker_id: 'B' }), /has worked/);
  assert.deepStrictEqual([...shift.workers.keys()], ['B']);
});

test('a phone is never told an old level is current', () => {
  const { shift, wait, work } = setup();
  shift.addWorker({ worker_id: 'A', age: 30 });
  assert.strictEqual(shift.mine('A').level, 'off');
  shift.addSample({ worker_id: 'A', ...EASY });
  assert.strictEqual(shift.mine('A').level, 'starting');
  work('A', 3, EASY);
  assert.strictEqual(shift.mine('A').level, 'normal');
  wait(10);
  assert.strictEqual(shift.mine('A').level, 'nodata');
});

test('a shift counts as left behind after four quiet hours', () => {
  const { shift, wait, work } = setup();
  assert.strictEqual(shift.worked(), false);
  work('A', 2, EASY);
  assert.deepStrictEqual([shift.worked(), shift.over()], [true, false]);
  wait(241);
  assert.strictEqual(shift.over(), true);
});

test('workmates nearby are asked to help while someone is Critical, and only those who are fit to', () => {
  const { shift, wait, clock } = setup();
  const crew = { A: 'Stope 1', B: 'Stope 1', C: 'Stope 1', D: 'Stope 2', E: 'Stope 1', F: 'Stope 1', G: 'Stope 1' };
  for (const [id, zone] of Object.entries(crew)) shift.addWorker({ worker_id: id, name: `Name ${id}`, zone, age: 30 });
  const minute = readings => {
    for (const [id, r] of Object.entries(readings)) shift.addSample({ worker_id: id, ...r });
    wait(1);
    for (const id of ['A', 'B', 'D', 'E', 'F']) shift.phone(id); // C has no phone in touch, G has not started
  };
  const told = id => shift.phone(id).others.map(x => x.name);
  const help = () => shift.state().workers.find(w => w.id === 'A').help;
  minute({ A: EASY, B: EASY, C: EASY, D: EASY, E: { ...EASY, practice: true }, F: DANGER });
  assert.deepStrictEqual([help(), told('A'), told('E')], [null, ['Name F'], []], 'someone practising is not sent to a real emergency');
  minute({ A: DANGER, B: EASY, C: EASY, D: EASY, F: DANGER });
  assert.deepStrictEqual([help().by, help().asked, told('B'), told('D')], [null, ['B'], ['Name A', 'Name F'], []], 'not F, who is in danger too');
  assert.strictEqual(shift.phone('B').others[0].zone, 'Stope 1');
  assert.ok(!JSON.stringify(shift.phone('B').others).match(/hr|core|risk|reason/), 'no readings of others');
  assert.throws(() => shift.answerHelp({ worker_id: 'D', helps: 'A', answer: 'going' }), /not working near/);
  assert.throws(() => shift.answerHelp({ worker_id: 'B', helps: 'A', answer: 'maybe' }), /answer must be/);

  shift.answerHelp({ worker_id: 'B', helps: 'A', answer: 'going' });
  shift.answerHelp({ worker_id: 'B', helps: 'A', answer: 'there' });
  assert.deepStrictEqual(shift.mine('A').help, { asked: 1, answers: [{ id: 'B', name: 'Name B', answer: 'there' }] });
  clock.t += 61000;
  assert.deepStrictEqual(help().asked, [], 'a phone that has gone quiet cannot be asked');

  shift.setCooling({ worker_id: 'B', on: true });
  assert.deepStrictEqual(told('B'), [], 'someone on a cooling break is left in peace');
  shift.setCooling({ worker_id: 'B', on: false });
  shift.setHelp({ worker_id: 'A', on: false, by: 'Sup' });
  minute({ A: DANGER, B: EASY });
  assert.deepStrictEqual([help(), shift.mine('A').help], [null, null], 'called off, although still Critical');
  assert.throws(() => shift.answerHelp({ worker_id: 'B', helps: 'A', answer: 'going' }), /no longer needs help/);
  shift.setSymptoms({ worker_id: 'A', on: true });
  assert.strictEqual(help().by, null, 'feeling unwell asks again');
  shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  assert.strictEqual(help(), null);
  shift.workmates = false;
  assert.deepStrictEqual(told('B'), []);
  assert.throws(() => shift.setHelp({ worker_id: 'B', on: true }), /switched off for this site/);
});

test('a supervisor can ask workmates sooner; it ends when called off, or by itself once a Critical worker is better', () => {
  const journal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-help-')), 's.jsonl');
  const { shift, work, clock } = setup({ journal });
  const wanted = (id, s = shift) => Boolean(s.state().workers.find(w => w.id === id).help);
  work('A', 2, EASY);
  shift.setHelp({ worker_id: 'A', on: true, by: 'Sup' });
  work('A', 3, EASY);
  assert.strictEqual(wanted('A'), true, 'not ended by an ordinary minute');
  shift.setHelp({ worker_id: 'A', on: false, by: 'Sup' });
  work('A', 1, EASY);
  assert.strictEqual(wanted('A'), false);
  work('A', 1, DANGER);
  assert.strictEqual(wanted('A'), true);
  shift.addSample({ worker_id: 'B', ...EASY });
  shift.answerHelp({ worker_id: 'B', helps: 'A', answer: 'cannot' });
  const again = new Shift({ journal, now: () => clock.t });
  assert.deepStrictEqual(again.workers.get('A').help, shift.workers.get('A').help, 'a restart keeps it');
  work('A', 10, EASY);
  assert.strictEqual(wanted('A'), false, 'better again');
  assert.deepStrictEqual(shift.log.filter(e => ['help', 'cannot'].includes(e.type)).map(e => [e.type, e.m, e.by ?? e.who]),
    [['help', 2, 'Sup'], ['help', 6, undefined], ['cannot', 7, 'B']]);
});
