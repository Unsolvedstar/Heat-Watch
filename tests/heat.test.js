// Getting used to the heat: what is advised each day, and how the days add up across shifts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Site } = require('../server.js');
const heat = require('../lib/heat.js');

const HOT = { wb_c: 26, db_c: 33 }; // WBGT 28
const COOL = { wb_c: 18, db_c: 24 };
const DAY = 86400000;

function open(options = {}) {
  const clock = options.clock ?? { t: new Date(2027, 0, 11, 8).getTime() };
  const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'heat-days-'));
  const site = new Site({ dir, now: () => clock.t, ...options });
  const add = (id, more) => site.addWorker({ worker_id: id, zone: 'Z', age: 30, ...more });
  const plan = id => site.shift.workers.get(id).plan;
  // One shift: these people work so many minutes, then everyone goes home until `next` days later (0: the same evening).
  const work = async (minutes, temperature = HOT, next = 1) => {
    const began = clock.t;
    for (let m = 0; m < Math.max(...Object.values(minutes)); m++) {
      if (temperature && m % 60 === 0) site.shift.addEnv({ zone: 'Z', ...temperature, manual: true });
      for (const [id, n] of Object.entries(minutes)) if (m < n) site.shift.addSample({ worker_id: id, hr_bpm: 80 });
      clock.t += 60000;
      site.tick();
      for (const [id, n] of Object.entries(minutes)) if (m === n - 1) site.shift.setDuty({ worker_id: id, on: false });
    }
    const { id } = await site.endShift({ by: 'Sup' });
    clock.t = began + (next * DAY || DAY / 3);
    site.tick();
    return site.report(id);
  };
  return { site, clock, dir, add, plan, work, again: () => { site.flush(); return open({ ...options, dir, clock }); } };
}

test('NIOSH\'s schedule: five days for someone new, four for someone back from leave', () => {
  const days = worker => {
    const out = [];
    for (let i = 1; i <= 6; i++) {
      const today = heat.plan(worker, 8);
      out.push(today?.minutes ?? null);
      heat.count(worker, { hot: 480, unknown: 0 }, today, `2027-01-0${i}`);
    }
    return out;
  };
  assert.deepStrictEqual(days({ acclimatized: false, heat: { days: 0 } }), [96, 192, 288, 384, null, null]);
  assert.deepStrictEqual(days({ acclimatized: true, heat: { back: true, days: 0 } }), [240, 288, 384, null, null, null]);
  assert.strictEqual(heat.plan({ acclimatized: true }, 8), null);
  assert.deepStrictEqual(heat.plan({}, 8), { kind: 'unknown', day: 1, minutes: 96 });
});

test('a new worker is told when it is enough for today, and gets more once the day is done', async () => {
  const { site, add, plan, work, again } = open();
  add('N', { acclimatized: false });
  add('U', { acclimatized: true });
  assert.deepStrictEqual([plan('N'), plan('U')], [{ kind: 'new', day: 1, minutes: 96 }, null]);
  const seen = [];
  const publish = site.shift.publish;
  site.shift.publish = function (w, frame) { if (w.id === 'N') seen.push(frame); return publish.call(this, w, frame); };
  const report = await work({ N: 100, U: 100 });
  const first = seen.findIndex(f => f.reasons.some(r => r.startsWith('Enough heat for today: 96 min, and 96 min is advised on day 1')));
  assert.strictEqual(first, 95, 'after 96 minutes');
  assert.strictEqual(seen[first].level, 'caution');
  assert.deepStrictEqual(report.workers.map(w => [w.id, w.heat.hot, w.plan?.day]), [['N', 100, 1], ['U', 100, undefined]]);
  assert.deepStrictEqual(plan('N'), { kind: 'new', day: 2, minutes: 192 });

  await work({ N: 60 }); // sent out early: the day is not done
  assert.strictEqual(plan('N').day, 2);
  await work({ N: 150 }, COOL);
  assert.strictEqual(plan('N').day, 2, 'time in a cool place does not count');
  await work({ N: 130 }, HOT, 0);
  await work({ N: 130 });
  assert.strictEqual(plan('N').day, 3, 'two shifts on one date are one day');
  assert.deepStrictEqual(again().plan('N'), { kind: 'new', day: 3, minutes: 288 });
  await site.update({ shift_hours: 6 });
  assert.strictEqual(plan('N').minutes, 216);
  await assert.rejects(site.update({ shift_hours: 24 }), /1-12/);
  await assert.rejects(site.update({ water_min: 5 }), /10-60/);
  await site.update({ water_min: 0 });
  assert.strictEqual(site.shift.phone('N').waterMin, 0);
});

test('a shift nobody closes still counts the days, because a spell of work is a day in the heat', async () => {
  const { site, clock, add, plan } = open();
  add('D', { acclimatized: false }); // new to the heat, and on days
  add('K', { acclimatized: true });  // the night crew, who keep the shift open: nobody ever closes it
  site.setDuty({ worker_id: 'K', on: true, by: 'Sup' });
  const run = (who, minutes) => {
    for (let m = 0; m < minutes; m++) {
      if (m % 60 === 0) site.shift.addEnv({ zone: 'Z', ...HOT, manual: true });
      for (const id of who) site.shift.addSample({ worker_id: id, hr_bpm: 80 });
      clock.t += 60000;
      site.tick();
    }
  };
  const days = [];
  for (let day = 0; day < 4; day++) {
    site.setDuty({ worker_id: 'D', on: true, by: 'Sup' });
    const advised = plan('D');
    run(['D', 'K'], 130);
    const { hot, over } = site.shift.workers.get('D').heat;
    days.push([advised.day, advised.minutes, hot, over]);
    site.setDuty({ worker_id: 'D', on: false, by: 'Sup' });
    run(['K'], 24 * 60 - 130); // the rest of the day and the night: still the same shift
  }
  assert.deepStrictEqual(days, [[1, 96, 130, true], [2, 192, 130, false], [3, 288, 130, false], [4, 384, 130, false]],
    'each spell of work is its own day, counted when they sign off');
  assert.deepStrictEqual([site.data.history.length, site.shift.minute() >= 4 * 24 * 60], [0, true], 'and no shift was ever closed');
  assert.match([...site.shift.problems.values()].join(' | '), /^Sign off K \(9\d h\) if they have finished\./,
    'the one nobody signed off is said out loud: only a person can end somebody else\'s day in the heat');
  assert.deepStrictEqual(heat.plan(site.data.workers.D, 8), { kind: 'new', day: 5, minutes: null },
    'four days in the heat: a full shift is all right now');

  site.setDuty({ worker_id: 'K', on: false, by: 'Sup' });
  const { id } = await site.endShift({ by: 'Sup' });
  const row = (await site.report(id)).workers.find(w => w.id === 'D');
  assert.deepStrictEqual([row.heat.hot, row.heat.total], [130, 520], 'the report still shows the whole shift');
});

test('whoever leaves the heat when told is not told again, unless they go back into it', () => {
  const { site, clock, add } = open();
  add('N', { acclimatized: false });
  const last = (temperature, minutes) => {
    site.shift.addEnv({ zone: 'Z', ...temperature, manual: true });
    for (let m = 0; m < minutes; m++) {
      site.shift.addSample({ worker_id: 'N', hr_bpm: 75 });
      clock.t += 60000;
      site.tick();
    }
    const f = site.shift.workers.get('N').frames.at(-1);
    const mine = site.shift.phone('N');
    assert.strictEqual(mine.hot, temperature === HOT && !mine.cooling);
    return [f.reasons.some(r => r.startsWith('Enough heat')), mine.heat.over, mine.heat.hot];
  };
  assert.deepStrictEqual(last(HOT, 95), [false, false, 95]);
  assert.deepStrictEqual(last(HOT, 5), [true, true, 100]);
  site.shift.setCooling({ worker_id: 'N', on: true });
  assert.deepStrictEqual(last(HOT, 5), [false, false, 100], 'a cooling break is not time in the heat');
  site.shift.setCooling({ worker_id: 'N', on: false });
  assert.deepStrictEqual(last(COOL, 10).slice(0, 2), [false, false]);
  assert.deepStrictEqual(last(HOT, 10).slice(0, 2), [true, true]);
});

test('being away for a week is noticed, and only a person can overrule that', async () => {
  const { site, clock, add, plan, work } = open();
  for (const id of ['A', 'B', 'C']) add(id, { acclimatized: true });
  add('N', { acclimatized: false });
  const strict = id => site.shift.workers.get(id).model.p.acclimatized === false;
  await work({ A: 130, B: 130, C: 130, N: 130 }, HOT, 6);
  assert.deepStrictEqual([plan('A'), plan('N').day], [null, 2], 'six days are not a week');
  await work({ B: 130 }, null, 1); // B is at work, but nobody measures the heat
  assert.deepStrictEqual([plan('A'), strict('A')], [{ kind: 'back', day: 1, minutes: 240 }, true]);
  assert.deepStrictEqual([plan('B'), plan('N')], [null, { kind: 'new', day: 1, minutes: 96 }]);

  add('C', { acclimatized: true }); // saved again without a change: still back from leave
  assert.strictEqual(plan('C').kind, 'back');
  add('C', { acclimatized: true, back: false }); // the supervisor knows better: they worked in the heat elsewhere
  assert.deepStrictEqual([plan('C'), strict('C'), site.setup({ role: 'admin' }).workers.find(w => w.worker_id === 'C').used], [null, false, 'yes']);
  add('B', { acclimatized: true, back: true });
  assert.strictEqual(plan('B').kind, 'back');

  for (const day of [1, 2, 3]) {
    assert.strictEqual(plan('A').day, day);
    await work({ A: 130 });
  }
  assert.deepStrictEqual([plan('A'), strict('A')], [null, false], 'used to it again');

  // The computer stays on over the holidays: the change of date is enough.
  clock.t += 10 * DAY;
  site.tick();
  assert.strictEqual(plan('A').kind, 'back');
});

test('midnight changes nothing for someone who is at work', () => {
  const { site, clock, add, plan } = open({ clock: { t: new Date(2027, 0, 11, 23, 30).getTime() } });
  add('A', { acclimatized: false, note: 'Knee brace' });
  add('B', { acclimatized: true });
  site.data.workers.B.heat.last = '2027-01-05'; // a week ago once it is the 12th
  for (let m = 0; m < 60; m++) {
    site.shift.addSample({ worker_id: 'A', hr_bpm: 80 });
    clock.t += 60000;
    site.tick();
  }
  assert.deepStrictEqual([site.shift.workers.get('A').note, plan('A').day, plan('B').kind], ['Knee brace', 1, 'back']);
});
