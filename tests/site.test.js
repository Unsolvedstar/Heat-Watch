// What outlives a shift: crew, phones, people, closed shifts and their reports.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Site, createServer, startDemo } = require('../server.js');
const { Profiler } = require('../src/model.js');
const { parseCsv } = require('../src/data.js');
const { table } = require('../src/alerts.js');

const PASS = 'a long enough passphrase';
const ADMIN = 'the-admin-token';
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'heat-site-'));
const EASY = { hr_bpm: 80, skin_temp_c: 33 };
const HARD = { hr_bpm: 160, skin_temp_c: 36.8 };

function open(options = {}) {
  const clock = options.clock ?? { t: 1_800_000_000_000 };
  const dir = options.dir ?? folder();
  const site = new Site({ dir, now: () => clock.t, ...options });
  site.bases = () => [{ label: 'This computer', url: 'https://example.test' }];
  const work = (id, minutes, sample) => {
    for (let i = 0; i < minutes; i++) {
      site.shift.addSample({ worker_id: id, ...sample });
      clock.t += 60000;
      site.shift.advance();
    }
  };
  const again = more => { site.flush(); return open({ ...options, dir, clock, ...more }); };
  return { site, clock, dir, work, again };
}
const tokenIn = result => /[=]([\w-]{20,})$/.exec(result.links[0].url)[1];

async function serve(t, site) {
  const server = createServer(site, ADMIN, { failDelayMs: 0 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return async (who, action, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${action}`, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${who}` }, body: body && JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
}

test('the crew, zones and settings are still there after a restart', async () => {
  const { site, again } = open();
  site.addWorker({ worker_id: 'W-1', name: 'One', zone: 'Stope 1', age: 40, acclimatized: true });
  site.addWorker({ worker_id: 'W-1', rest_hr: 58 });
  await site.update({ name: 'Shaft 3', emergency: 'Rescue 555', privacy: 'Ms Example, 201', zones: ['Stope 1', 'Stope 2', 'Stope 2', ' '], retain_days: 90 });
  const { site: next } = again();
  assert.deepStrictEqual(next.data.workers['W-1'], { worker_id: 'W-1', name: 'One', zone: 'Stope 1', age: 40, acclimatized: true, rest_hr: 58, heat: { last: '2027-01-15' } });
  assert.deepStrictEqual([next.data.name, next.data.emergency, next.data.privacy, next.data.zones, next.data.retainDays],
    ['Shaft 3', 'Rescue 555', 'Ms Example, 201', ['Stope 1', 'Stope 2'], 90]);
  const w = next.shift.workers.get('W-1');
  assert.deepStrictEqual([w.name, w.model.p.restHr, w.duty], ['One', 58, 'waiting']);
});

test('encryption can be switched on between shifts, or by closing the one in progress', () => {
  const { site, dir, clock } = open();
  site.addWorker({ worker_id: 'A', name: 'SECRET NAME', age: 30 });
  site.flush();
  const waiting = open({ dir, clock, passphrase: PASS }); // nobody has worked yet: nothing to close
  assert.deepStrictEqual([waiting.site.data.history.length, waiting.site.shift.workers.size], [0, 1]);
  for (const file of ['shift.jsonl', 'site.json']) assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /SECRET NAME/);

  const busy = open({ clock });
  busy.site.addWorker({ worker_id: 'A', age: 30 });
  busy.work('A', 3, EASY);
  busy.site.flush();
  assert.throws(() => open({ dir: busy.dir, clock, passphrase: PASS }), /in progress is not encrypted.*--new-shift/);
  const { site: next } = open({ dir: busy.dir, clock, passphrase: PASS, closeNow: true });
  assert.strictEqual(next.report(next.data.history[0].id).workers.length, 1, 'the shift before it has its report');
  assert.match(fs.readFileSync(path.join(busy.dir, 'shift.jsonl'), 'utf8'), /^\{"type":"encrypted"/);
});

test('a refused worker is not kept', () => {
  const { site } = open();
  assert.throws(() => site.addWorker({ worker_id: 'W-1', age: 7 }), /age/);
  assert.throws(() => site.addWorker({ worker_id: '../x', age: 30 }), /worker_id/);
  assert.throws(() => site.addWorker(null), /worker_id/);
  assert.deepStrictEqual(site.data.workers, {});
});

test('a paired phone can do only what its worker may do', async t => {
  const { site, work } = open();
  for (const id of ['A', 'B']) site.addWorker({ worker_id: id, age: 30, zone: 'Z' });
  const call = await serve(t, site);
  const phone = tokenIn((await call(ADMIN, 'pair', { worker_id: 'A' })).result);
  await site.update({ privacy: 'Ms Example, 201' });
  const { worker_id, privacy } = await call(phone, 'mine');
  assert.deepStrictEqual([worker_id, privacy], ['A', 'Ms Example, 201'], 'the worker is told whom to ask before agreeing');
  assert.strictEqual((await call(phone, 'consent', { worker_id: 'A' })).status, 200);
  assert.ok(site.setup({ role: 'admin' }).workers.find(w => w.worker_id === 'A').phone.consentAt);
  assert.strictEqual((await call(phone, 'samples', [{ worker_id: 'A', ...EASY }])).mine, undefined);
  assert.strictEqual(site.shift.workers.get('A').phoneMs > 0, true, 'it asked for its own page above');
  site.shift.workers.get('A').phoneMs = null;
  await call(phone, 'samples', { worker_id: 'A', ...EASY });
  assert.strictEqual(site.shift.workers.get('A').phoneMs, null, 'another device of this worker cannot be asked to help');
  assert.strictEqual((await call(phone, 'samples?mine', [{ worker_id: 'A', ...EASY }])).mine.duty, 'on');
  assert.ok(site.shift.workers.get('A').phoneMs > 0);
  for (const [action, body] of [['samples', { worker_id: 'B', ...EASY }], ['symptoms', { worker_id: 'B', on: true }],
    ['duty', { worker_id: 'B', on: false }], ['baseline', { worker_id: 'B', rest_hr: 60 }], ['env', { zone: 'Z', wb_c: 20 }],
    ['symptoms', { worker_id: 'A', on: false }]]) {
    assert.strictEqual((await call(phone, action, body)).status, 400, `${action} ${JSON.stringify(body)}`);
  }
  for (const action of ['state', 'setup', 'shifts', 'history?worker=B']) assert.strictEqual((await call(phone, action)).status, 403, action);
  for (const action of ['ack', 'pair', 'invite', 'end', 'site', 'workers', 'remove', 'cooling']) {
    assert.strictEqual((await call(phone, action, { worker_id: 'A' })).status, 403, action);
  }
  assert.strictEqual((await call(phone, 'duty?mine', { worker_id: 'A', on: false })).mine.duty, 'done', 'may sign off when well');
  work('A', 150, HARD);
  assert.match((await call(phone, 'duty', { worker_id: 'A', on: false })).errors[0].error, /supervisor has to sign you off/);
  assert.strictEqual((await call(ADMIN, 'duty', { worker_id: 'A', on: false })).status, 200);
});

test('someone whose place is hot but who is well may sign themselves off; someone unwell may not', async t => {
  const { site, work } = open();
  site.addWorker({ worker_id: 'A', age: 30, zone: 'Z' });
  const call = await serve(t, site);
  const phone = tokenIn((await call(ADMIN, 'pair', { worker_id: 'A' })).result);
  site.shift.addEnv({ zone: 'Z', wb_c: 34, db_c: 36, manual: true });
  work('A', 5, EASY);
  const { mine } = await call(phone, 'symptoms?mine', { worker_id: 'A', on: true });
  assert.deepStrictEqual([mine.level, mine.symptoms], ['critical', true]);
  assert.strictEqual((await call(phone, 'duty', { worker_id: 'A', on: false })).status, 400);
  site.shift.setSymptoms({ worker_id: 'A', on: false });
  work('A', 6, EASY);
  assert.deepStrictEqual([site.shift.mine('A').level, site.shift.mine('A').envOnly], ['high', true]);
  assert.strictEqual((await call(phone, 'duty', { worker_id: 'A', on: false })).status, 200);
});

test('signing off over the network ends a day in the heat; a break for a meal does not', async t => {
  const { site, clock, work } = open();
  site.addWorker({ worker_id: 'A', age: 30, zone: 'Z', acclimatized: false });
  const call = await serve(t, site);
  const duty = on => call(ADMIN, 'duty', { worker_id: 'A', on, by: 'Sup' });
  const plan = () => site.shift.workers.get('A').plan;
  site.shift.addEnv({ zone: 'Z', wb_c: 26, db_c: 33, manual: true }); // WBGT 28: heat that counts towards a day
  work('A', 130, EASY);
  assert.deepStrictEqual([plan().day, site.data.workers.A.heat.days], [1, 0]);
  assert.strictEqual((await duty(false)).status, 200);
  assert.strictEqual(site.data.workers.A.heat.days, 1, 'the day is counted when they sign off, not when the shift closes');

  await duty(true); // straight back: the same spell of work, so still day 1 and still enough for today
  assert.deepStrictEqual([plan().day, site.shift.workers.get('A').heat.hot], [1, 130]);
  await duty(false);
  clock.t += 16 * 3600 * 1000;
  site.shift.advance();
  await duty(true); // the next morning
  assert.deepStrictEqual([plan(), site.shift.workers.get('A').heat.hot], [{ kind: 'new', day: 2, minutes: 192 }, 0]);

  // Day two's work, and then their strap starts sending the morning after, before anybody in the control room has
  // pressed anything: the shift brings them back on duty by itself, and that is a day in the heat as well.
  site.shift.addEnv({ zone: 'Z', wb_c: 26, db_c: 33, manual: true });
  work('A', 130, EASY);
  await duty(false);
  assert.strictEqual(site.data.workers.A.heat.days, 2, 'two days done');
  clock.t += 16 * 3600 * 1000;
  site.shift.advance();
  site.shift.addSample({ worker_id: 'A', ...EASY });
  clock.t += 60000;
  site.tick();
  assert.deepStrictEqual([site.shift.workers.get('A').duty, plan()], ['on', { kind: 'new', day: 3, minutes: 288 }],
    'a strap on its own starts a spell of work too, so day three is advised, not day two over again');
});

test('a new code cuts off the old phone, and removing a worker cuts off theirs', async t => {
  const { site } = open();
  site.addWorker({ worker_id: 'A', age: 30 });
  const call = await serve(t, site);
  const pair = async () => tokenIn((await call(ADMIN, 'pair', { worker_id: 'A' })).result);
  const first = await pair(), second = await pair();
  assert.strictEqual((await call(first, 'mine')).status, 401);
  assert.strictEqual((await call(second, 'mine')).status, 200);
  assert.doesNotMatch(JSON.stringify(site.data), new RegExp(second), 'only a hash of the code is kept');
  assert.strictEqual((await call(ADMIN, 'remove', { worker_id: 'A' })).status, 200);
  assert.strictEqual((await call(second, 'mine')).status, 401);
  assert.strictEqual((await call(ADMIN, 'pair', { worker_id: 'A' })).status, 400);
});

test('a code works for one phone only: agreeing gives that phone a token of its own', async t => {
  const { site } = open();
  site.addWorker({ worker_id: 'A', age: 30 });
  const call = await serve(t, site);
  const phone = async () => (await call(ADMIN, 'setup')).workers[0].phone;
  const code = tokenIn((await call(ADMIN, 'pair', { worker_id: 'A' })).result);
  assert.ok(Date.parse((await phone()).until) > site.clock() + 29 * 86400000, 'an unused code runs out');
  assert.strictEqual((await call(code, 'mine')).status, 200, 'looking does not use it up: the wrong browser may have opened it');
  const lost = (await call(code, 'consent', { worker_id: 'A' })).result.token; // this answer never arrived
  const token = (await call(code, 'consent', { worker_id: 'A' })).result.token;
  assert.strictEqual((await call(lost, 'mine')).status, 401);
  assert.strictEqual((await call(code, 'mine')).status, 200, 'not before the phone has shown its token');
  assert.strictEqual((await call(token, 'samples', { worker_id: 'A', hr_bpm: 80 })).status, 200);
  assert.strictEqual((await call(code, 'mine')).status, 401, 'whoever finds the paper later');
  assert.deepStrictEqual([(await phone()).until, Boolean((await phone()).consentAt)], [null, true]);
  assert.strictEqual((await call(token, 'consent', { worker_id: 'A' })).result, undefined, 'asked again: the token stays');
  assert.strictEqual((await call(token, 'mine')).status, 200);
  assert.doesNotMatch(JSON.stringify(site.data), new RegExp(`${code}|${token}`));
  const old = tokenIn((await call(ADMIN, 'pair', { worker_id: 'A' })).result);
  site.data.accounts.at(-1).expires = '2000-01-01T00:00:00Z';
  assert.strictEqual((await call(old, 'mine')).status, 401);
});

test('codes for a whole crew are made in one go', async t => {
  const { site } = open();
  for (const id of ['A', 'B']) site.addWorker({ worker_id: id, age: 30 });
  const call = await serve(t, site);
  const out = await call(ADMIN, 'pair', [{ worker_id: 'A' }, { worker_id: 'nobody' }, { worker_id: 'B' }]);
  assert.deepStrictEqual([out.accepted, out.errors.map(e => e.index), out.results.map(r => r?.worker_id ?? null)], [2, [1], ['A', null, 'B']]);
  assert.strictEqual((await call(tokenIn(out.results[2]), 'mine')).worker_id, 'B');
  assert.strictEqual((await call(ADMIN, 'workers', [{ worker_id: 'A', age: 31 }])).results, undefined, 'only where there is something to say');
});

test('a second copy can be started during a shift, and a disk that comes back catches up', async () => {
  const { site, dir, work, again } = open();
  const names = place => fs.readdirSync(place).filter(f => f !== 'site.json').sort(), read = (place, file) => fs.readFileSync(path.join(place, file), 'utf8');
  const close = async () => {
    for (const w of site.shift.workers.values()) if (site.shift.active(w)) site.shift.setDuty({ worker_id: w.id, on: false, by: 'Sup' });
    return (await site.endShift({ by: 'Sup' })).id;
  };
  work('A', 3, EASY);
  const first = await close();
  work('A', 3, EASY);
  const place = path.join(folder(), 'copy');
  await site.update({ mirror: place });
  await site.copying;
  work('A', 3, EASY);
  await site.shift.mirrorQueue;
  assert.deepStrictEqual(names(place), [`report-${first}.json`, `shift-${first}.jsonl`, 'shift.jsonl']);
  assert.strictEqual(read(place, 'shift.jsonl'), read(dir, 'shift.jsonl'));
  assert.strictEqual(again().site.mirrorDir, place, 'still so after a restart');

  // The disk is pulled out. The shift goes on and can be closed.
  fs.renameSync(place, `${place}-out`);
  work('A', 2, EASY);
  await site.shift.mirrorQueue;
  assert.match(site.shift.problems.get('mirror'), /not being written/);
  const second = await close();
  assert.match(site.shift.problems.get('mirror'), /not being written/);
  fs.renameSync(`${place}-out`, place);
  work('A', 2, EASY);
  site.lookAfter();
  work('A', 2, EASY);
  await Promise.all([site.copying, site.shift.mirrorQueue]);
  await site.shift.mirrorQueue;
  assert.strictEqual(site.shift.problems.has('mirror'), false);
  for (const file of [`report-${second}.json`, `shift-${second}.jsonl`, 'shift.jsonl']) assert.strictEqual(read(place, file), read(dir, file), file);

  const theirs = folder();
  fs.writeFileSync(path.join(theirs, 'holiday.jpg'), 'x');
  for (const [wrong, why] of [['copy', /whole path/], [path.join(dir, 'copy'), /outside/], [theirs, /not empty/], [path.join(theirs, 'holiday.jpg'), /cannot be used/]]) {
    await assert.rejects(site.update({ mirror: wrong }), why);
  }
  assert.deepStrictEqual(fs.readdirSync(theirs), ['holiday.jpg']);
  await site.update({ mirror: '' });
  assert.deepStrictEqual([site.mirrorDir, site.data.mirror], [null, '']);
  await assert.rejects(open({ mirrorDir: folder() }).site.update({ mirror: place }), /fixed by whoever installed/);
});

test('a disk that is almost full is reported in time', () => {
  const { site } = open();
  site.lookAfter();
  assert.ok(site.free() > 0);
  site.free = () => 120e6;
  site.lookAfter();
  assert.match(site.shift.problems.get('disk'), /almost full: 120 MB left/);
  site.free = () => 9e9;
  site.lookAfter();
  assert.strictEqual(site.shift.problems.has('disk'), false);
});

test('a name on the network goes into the links, and nonsense is refused', async () => {
  const { site } = open();
  await site.update({ host: 'HeatWatch.mine.example ' });
  assert.strictEqual(site.data.host, 'heatwatch.mine.example');
  for (const wrong of ['http://x', 'two words', '192.168.1.20', '-x.example', 'a..b']) await assert.rejects(site.update({ host: wrong }), /not a name on a network/, wrong);
  await site.update({ host: '' });
  assert.strictEqual(site.data.host, '');
});

test('invited people get their role, and lose it at once when removed or expired', async t => {
  const { site, clock } = open();
  site.addWorker({ worker_id: 'A', age: 30 });
  const call = await serve(t, site);
  const invite = async (name, role) => tokenIn((await call(ADMIN, 'invite', { name, role, days: 1 })).result);
  clock.t = Date.now();
  const sup = await invite('Sup One', 'supervisor'), view = await invite('View One', 'viewer');
  assert.strictEqual((await call(sup, 'me')).role, 'supervisor');
  assert.strictEqual((await call(sup, 'workers', { worker_id: 'C', age: 30 })).status, 200);
  assert.strictEqual((await call(sup, 'invite', { name: 'X', role: 'viewer' })).status, 403);
  assert.deepStrictEqual((await call(sup, 'setup')).people, [], 'only the admin sees who has access');
  assert.strictEqual((await call(view, 'state')).status, 200);
  for (const [action, body] of [['ack', { id: 'x' }], ['duty', { worker_id: 'A', on: false }], ['end', {}]]) {
    assert.strictEqual((await call(view, action, body)).status, 403);
  }
  assert.match((await call(ADMIN, 'invite', { name: 'sup one', role: 'viewer' })).errors[0].error, /already has access/);
  assert.strictEqual((await call(ADMIN, 'invite', { name: 'Y', role: 'admin' })).status, 400);
  const { people } = await call(ADMIN, 'setup');
  assert.deepStrictEqual(people.map(p => p.name), ['Sup One', 'View One']);
  await call(ADMIN, 'revoke', { id: people[0].id });
  assert.strictEqual((await call(sup, 'state')).status, 401);
  site.data.accounts.find(a => a.name === 'View One').expires = '2000-01-01T00:00:00Z';
  assert.strictEqual((await call(view, 'state')).status, 401);
});

test('closing a shift needs everyone signed off, keeps a report and starts empty', async () => {
  const mirrorDir = folder();
  const { site, dir, work, again } = open({ mirrorDir });
  site.data.name = 'Shaft 3';
  for (const id of ['A', 'B', 'C']) site.addWorker({ worker_id: id, name: `Name ${id}`, age: 30, zone: 'Z' });
  await assert.rejects(site.endShift({}), /nobody has worked/);
  site.shift.addEnv({ zone: 'Z', wb_c: 26, db_c: 30, manual: true, by: 'Sup' });
  work('A', 120, HARD);
  work('B', 3, EASY);
  await assert.rejects(site.endShift({ by: 'Sup' }), /still on duty: A, B/);
  const alert = site.shift.alerts.items.findLast(a => a.workerId === 'A');
  site.shift.acknowledge({ id: alert.id, by: 'Sup', action: 'cooling', note: 'with a buddy' });
  for (const id of ['A', 'B']) site.shift.setDuty({ worker_id: id, on: false, by: 'Sup' });
  const { id } = await site.endShift({ by: 'Sup' });
  const report = site.report(id);
  assert.deepStrictEqual(report.workers.map(w => [w.id, w.worst?.level ?? null, w.signedOff.by]), [['A', 'critical', 'Sup'], ['B', null, 'Sup']]);
  assert.deepStrictEqual([report.site, report.closedBy, report.notStarted], ['Shaft 3', 'Sup', ['C']]);
  assert.strictEqual(report.workers[0].cooling.length, 1);
  assert.ok(report.workers[0].critical > 10 && report.workers[0].core.v > 38.5);
  assert.strictEqual(report.log.find(e => e.type === 'reading').env.wb, 26);
  assert.deepStrictEqual([...site.shift.workers.values()].map(w => [w.id, w.duty, w.frames.length]), [['A', 'waiting', 0], ['B', 'waiting', 0], ['C', 'waiting', 0]]);
  assert.strictEqual(site.shift.alerts.items.length, 0);
  for (const place of [dir, mirrorDir]) {
    assert.ok(fs.existsSync(path.join(place, `report-${id}.json`)) && fs.existsSync(path.join(place, `shift-${id}.jsonl`)), place);
  }
  const { site: next } = again();
  assert.deepStrictEqual(next.shifts().shifts.map(s => [s.id, s.workers, s.worst]), [[id, 2, 'critical']]);
  assert.deepStrictEqual(next.report(id), report);
  assert.throws(() => next.report('../../etc'), /no such shift/);
  assert.throws(() => next.report('0000000000000'), /no such shift/);
});

test('the report so far can be read during a shift', () => {
  const { site, work } = open();
  work('A', 5, EASY);
  const r = site.report('now');
  assert.deepStrictEqual([r.id, r.workers[0].stillOn, r.closedBy], ['now', true, null]);
});

test('a shift everyone has left closes by itself; one with someone still on duty does not', () => {
  const { site, clock, work } = open();
  site.addWorker({ worker_id: 'A', age: 30 });
  work('A', 5, EASY);
  clock.t += 5 * 3600000;
  site.tick();
  assert.strictEqual(site.data.history.length, 0, 'someone may be lying somewhere');
  assert.strictEqual(site.shift.workers.get('A').frames.at(-1).level, 'nodata');
  site.shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  clock.t += 3 * 3600000;
  site.tick();
  assert.strictEqual(site.data.history.length, 0);
  clock.t += 2 * 3600000;
  site.tick();
  assert.strictEqual(site.data.history.length, 1);
  assert.deepStrictEqual([site.shift.worked(), site.data.notice], [false, '']);
});

test('a shift left open overnight is closed at the next start, naming who was never signed off', async () => {
  const { clock, work, again } = open();
  work('A', 5, EASY);
  clock.t += 12 * 3600000;
  const { site } = again();
  assert.match(site.public().notice, /never signed off: A\./);
  assert.match(site.report(site.data.history[0].id).why, /four hours/);
  assert.strictEqual(site.shift.worked(), false);
  await site.update({ notice: '' });
  assert.strictEqual(site.public().notice, '');
});

test('a restart in the middle of a shift carries on with it', () => {
  const { work, clock, again } = open();
  work('A', 60, HARD);
  clock.t += 5 * 60000;
  const { site } = again();
  site.shift.advance();
  assert.strictEqual(site.data.history.length, 0);
  assert.strictEqual(site.shift.workers.get('A').frames.length, 65);
  const { site: fresh } = again({ closeNow: true });
  assert.deepStrictEqual([fresh.data.history.length, fresh.shift.worked()], [1, false]);
});

test('closed shifts are deleted after the chosen time, in the backup too', async () => {
  const mirrorDir = folder();
  const { site, dir, clock, work } = open({ mirrorDir });
  const close = async () => {
    work('A', 3, EASY);
    site.shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
    return (await site.endShift({ by: 'Sup' })).id;
  };
  const old = await close();
  clock.t += 40 * 86400000;
  const recent = await close();
  await site.update({ retain_days: 30 });
  for (const place of [dir, mirrorDir]) {
    const files = fs.readdirSync(place).join(' ');
    assert.doesNotMatch(files, new RegExp(old));
    assert.match(files, new RegExp(recent));
  }
  assert.deepStrictEqual(site.data.history.map(h => h.id), [recent]);
  await assert.rejects(site.update({ retain_days: 0 }), /retain_days/);
});

test('with a passphrase nothing on disk names a worker', async () => {
  const { site, dir, work, again } = open({ passphrase: PASS });
  site.addWorker({ worker_id: 'SECRET-ID', name: 'Secret Name', age: 30, zone: 'Secret Zone' });
  work('SECRET-ID', 3, EASY);
  site.shift.setDuty({ worker_id: 'SECRET-ID', on: false, by: 'Secret Sup' });
  const { id } = await site.endShift({ by: 'Secret Sup' });
  site.flush();
  for (const file of fs.readdirSync(dir)) assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /secret/i, file);
  assert.strictEqual(again().site.report(id).workers[0].id, 'SECRET-ID');
  assert.throws(() => again({ passphrase: 'another long passphrase' }), /does not match/);
});

test('the demo keeps nothing and pairs no phones', async () => {
  const { site, dir, work } = open({ keep: false, name: 'demo' });
  site.addWorker({ worker_id: 'A', age: 30 });
  assert.throws(() => site.pair({ worker_id: 'A' }), /demo/);
  work('A', 3, EASY);
  site.shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' });
  const { id } = await site.endShift({ by: 'Sup' });
  site.flush();
  assert.strictEqual(site.report(id).workers.length, 1);
  assert.deepStrictEqual(fs.readdirSync(dir), ['demo.jsonl']);
});

test('the demo ends like a real shift, and nobody who was signed off comes back', async () => {
  const { site, clock } = open({ keep: false, name: 'demo' });
  let step;
  const real = global.setInterval;
  global.setInterval = fn => { step = fn; };
  try { startDemo(site); } finally { global.setInterval = real; }
  const run = minutes => { for (let i = 0; i < minutes; i++) { step(); clock.t += 60000; } };
  const crew = () => Object.fromEntries(site.shift.state().workers.map(w => [w.id, w.duty === 'on' ? w.frames.at(-1).level : w.duty]));

  run(100);
  site.shift.setDuty({ worker_id: 'W-104', on: false, by: 'Sup' });
  run(10);
  assert.strictEqual(crew()['W-104'], 'done');
  run(129);
  assert.strictEqual(crew()['W-103'], 'normal');
  assert.strictEqual(crew()['W-106'], 'nodata', 'their strap drops out late in the shift');
  run(30);
  const after = crew();
  assert.deepStrictEqual([after['W-103'], after['W-104'], after['W-106'], after['W-101']], ['done', 'done', 'done', 'critical']);
  assert.ok(!Object.values(after).includes('nodata'));
  assert.strictEqual(site.shift.workers.get('W-103').offBy, 'Loader operator');
  assert.strictEqual(site.shift.workers.get('W-104').offBy, 'Sup');

  for (const [id, now] of Object.entries(after)) if (now !== 'done') site.shift.setDuty({ worker_id: id, on: false, by: 'Sup' });
  run(10);
  await site.endShift({ by: 'Sup' }); // refused if anyone had come back
  run(5);
  assert.ok(Object.values(crew()).every(level => level !== 'done'), 'the next shift starts the demo again');
});

test('a disk that stops working is reported, and the crew list keeps working', () => {
  const { site, dir } = open();
  fs.mkdirSync(path.join(dir, 'site.json.tmp')); // writing the file now fails
  site.addWorker({ worker_id: 'A', age: 30 });
  site.flush();
  assert.match(site.shift.state().problems.join(), /crew list and settings are NOT being saved/);
  fs.rmdirSync(path.join(dir, 'site.json.tmp'));
  site.flush();
  assert.deepStrictEqual(site.shift.state().problems, []);
});

test('how often it was right at this site adds up over the shifts, without names, and outlives them', async () => {
  const { site, clock, work } = open();
  await site.update({ retain_days: 1 });
  site.addWorker({ worker_id: 'A', age: 30 });
  const answer = right => site.shift.acknowledge({ id: site.shift.alerts.items.findLast(a => a.workerId === 'A' && a.ackBy == null).id, by: 'Sup', action: 'checked', right });
  const close = async () => {
    for (const w of site.shift.workers.values()) site.shift.setDuty({ worker_id: w.id, on: false, by: 'Sup' });
    clock.t += 60000;
    return site.report((await site.endShift({ by: 'Sup' })).id).results;
  };
  work('A', 60, HARD);
  assert.throws(() => answer('yes'), /right must be true or false/);
  answer(true);
  site.shift.setSymptoms({ worker_id: 'A', on: true }); // after a warning
  work('A', 1, HARD);
  answer(true);
  site.shift.addSample({ worker_id: 'B', ...EASY, practice: true });
  clock.t += 60000;
  site.shift.setSymptoms({ worker_id: 'B', on: true }); // practice counts for nothing
  const first = await close();
  assert.deepStrictEqual([first.wrong, first.unwell, first.warned], [0, 1, 1]);
  assert.ok(first.right >= 2);

  work('A', 1, EASY);
  site.shift.setSymptoms({ worker_id: 'A', on: true }); // out of the blue
  answer(false);
  site.shift.setSymptoms({ worker_id: 'A', on: false }); // and it was a mistake
  work('A', 10, EASY);
  site.shift.setSymptoms({ worker_id: 'A', on: true });
  answer(null);
  assert.deepStrictEqual(await close(), { right: 0, wrong: 1, unwell: 1, warned: 0,
    rightCritical: 0, wrongCritical: 1, rightHigh: 0, wrongHigh: 0 });

  clock.t += 3 * 86400000;
  assert.strictEqual(site.prune().length, 4);
  const { shifts, results } = site.shifts();
  assert.deepStrictEqual([shifts.length, results.right, results.wrong, results.unwell, results.warned], [0, first.right, 1, 2, 1]);
  assert.strictEqual(results.wrongCritical + results.wrongHigh, results.wrong, 'every answer is counted under what was said');
  assert.strictEqual(results.rightCritical + results.rightHigh, results.right);
});

test('a language is filled in phrase by phrase, and the phones get it', async t => {
  const { site, again } = open();
  site.addWorker({ worker_id: 'A', name: 'A', age: 30 });
  const call = await serve(t, site);
  const phone = tokenIn((await call(ADMIN, 'pair', { worker_id: 'A' })).result);
  const viewer = tokenIn((await call(ADMIN, 'invite', { name: 'Look', role: 'viewer', days: 1 })).result);
  const fill = (key, text, language = 'Tshivenda', who = ADMIN) => call(who, 'language', { language, key, text });
  assert.deepStrictEqual((await call(phone, 'mine')).languages, []);
  assert.strictEqual((await fill('high.title', '  ZZ high  ')).status, 200);
  assert.strictEqual((await fill('mate.title', 'ZZ {who}', 'tshivenda')).status, 200, 'the same language');
  assert.match((await fill('mate.title', 'ZZ')).errors[0].error, /must contain \{who\}/);
  assert.deepStrictEqual((await call(phone, 'mine')).languages, ['Tshivenda']);
  assert.deepStrictEqual((await call(phone, 'words?language=Tshivenda')).words, { 'high.title': 'ZZ high', 'mate.title': 'ZZ {who}' });
  assert.deepStrictEqual((await call(ADMIN, 'setup')).languages, [{ name: 'Tshivenda', done: 2 }]);
  assert.deepStrictEqual(again().site.words('Tshivenda'), { 'high.title': 'ZZ high', 'mate.title': 'ZZ {who}' }, 'still there after a restart');

  await fill('high.title', '');
  assert.deepStrictEqual((await call(ADMIN, 'words?language=Tshivenda')).words, { 'mate.title': 'ZZ {who}' });
  assert.strictEqual((await fill('high.title', 'ZZ', 'Tshivenda', phone)).status, 403, 'a phone only reads');
  assert.strictEqual((await call(viewer, 'words?language=Tshivenda')).status, 403);
  for (const name of ['English', 'english ', '', '__proto__', '<b>', 5]) assert.strictEqual((await fill('high.title', 'ZZ', name)).status, 400, String(name));
  for (const name of ['constructor', '__proto__', 'Klingon', '']) assert.strictEqual((await call(phone, `words?language=${name}`)).status, 400, name);
  assert.strictEqual((await call(ADMIN, 'language', { language: 'constructor', remove: true })).status, 400);
  for (let i = 0; i < 11; i++) assert.strictEqual((await fill('high.title', 'ZZ', `Language ${'abcdefghijk'[i]}`)).status, 200);
  assert.match((await fill('high.title', 'ZZ', 'One too many')).errors[0].error, /at most 12/);
  assert.strictEqual((await call(ADMIN, 'language', { language: 'Tshivenda', remove: true })).status, 200);
  assert.ok(!(await call(phone, 'mine')).languages.includes('Tshivenda'));
});

test('every reading of a shift comes back out, and judged again it gives the same levels', async () => {
  for (const passphrase of [null, PASS]) {
    const { site, work, dir, clock } = open({ passphrase });
    site.addWorker({ worker_id: 'A', name: 'SECRET NAME', zone: 'Stope 1, east', age: 40, acclimatized: true, rest_hr: 60, sex: 'female', body_kg: 58.5, height_m: 1.62, kit_kg: 6, clothing: 'coated' });
    site.addWorker({ worker_id: 'B', zone: 'Stope 2' });
    site.addWorker({ worker_id: 'C', age: 30 });
    site.shift.addEnv({ zone: 'Stope 1, east', wb_c: 29, db_c: 33, manual: true });
    site.shift.addSample({ worker_id: 'B', ...EASY });
    site.shift.addSample({ worker_id: 'C', ...EASY, practice: true });
    work('A', 5, EASY);
    work('A', 15, HARD);
    work('A', 5, { ...HARD, core_sensor_c: 38.623 });
    const live = site.shift.workers.get('A').frames.map(f => [f.t, f.level]);
    for (const level of ['caution', 'high', 'critical']) assert.ok(live.some(f => f[1] === level), level);
    const check = rows => {
      assert.doesNotMatch(table(rows), /SECRET/);
      const workers = parseCsv(table(rows));
      assert.deepStrictEqual(workers.map(w => [w.id, w.zone]), [['A', 'Stope 1, east'], ['B', 'Stope 2']], 'practice is left out');
      const [a, b] = workers, model = new Profiler(a.profile);
      assert.deepStrictEqual(a.profile, { age: 40, restHr: 60, bodyKg: 58.5, heightM: 1.62, kitKg: 6, acclimatized: true, hrUnreliable: false, restricted: false, sex: 'female', clothing: 'coated' });
      assert.deepStrictEqual(a.samples.map(s => [s.t, model.push(s).level]), live);
      assert.match(b.note, /Default values used for: age, rest_hr, base_rmssd, acclimatized/, 'what nobody said is not made up');
      // Opened and saved again in a South African Excel.
      const cell = c => (typeof c === 'number' ? String(c).replace('.', ',') : c ?? '');
      assert.deepStrictEqual(parseCsv(`\ufeff${rows.map(r => r.map(cell).join(';')).join('\r\n')}\r\n`), workers);
      assert.match(rows[1][2], /^\d{4}-\d\d-\d\d \d\d:\d\d$/, 'the time of day, to match it with another instrument');
    };
    check(site.readings('now'));
    for (const worker_id of ['A', 'B', 'C']) site.shift.setDuty({ worker_id, on: false, by: 'Sup' });
    // Back much later, and practising after that: the estimate starts afresh each time, but nothing measured is lost.
    clock.t += 400 * 60000;
    const back = site.shift.minute();
    work('B', 3, EASY);
    site.shift.setDuty({ worker_id: 'B', on: false, by: 'Sup' });
    site.shift.setDuty({ worker_id: 'B', on: true, practice: true });
    work('B', 2, { ...EASY, practice: true });
    assert.deepStrictEqual(site.readings('now').filter(r => r[0] === 'B').map(r => r[1]), [0, back, back + 1, back + 2]);
    site.shift.setDuty({ worker_id: 'B', on: false, by: 'Sup' });
    const { id } = await site.endShift({ by: 'Sup' });
    const before = fs.readFileSync(path.join(dir, `shift-${id}.jsonl`));
    check(site.readings(id));
    assert.deepStrictEqual(fs.readFileSync(path.join(dir, `shift-${id}.jsonl`)), before, 'reading a closed shift changes nothing');
    assert.throws(() => site.readings('1234567890123'), /no such shift/);
    fs.rmSync(path.join(dir, `shift-${id}.jsonl`));
    assert.throws(() => site.readings(id), /no longer there/);
  }
});

test('what the gear weighs is kept, checked, shown without the sex, and can be taken back', () => {
  const { site } = open();
  const add = more => site.addWorker({ worker_id: 'A', zone: 'Z', age: 45, acclimatized: true, rest_hr: 60, ...more });
  add({ sex: 'female', body_kg: 50, kit_kg: 10 });
  const seen = () => site.shift.state().workers[0];
  assert.deepStrictEqual(seen().kit, { kg: 10, share: 0.2, more: 0.38, assumed: false, add: 0, noLimit: false, wears: null, text: '10 kg of gear' });
  assert.deepStrictEqual(seen().fit.flags, [{ stop: false, text: 'Body mass 50 kg: not for strenuous work, over 160 W for each m² of skin' }]);
  assert.doesNotMatch(JSON.stringify(seen()), /female/, 'the control room does not need it');
  add({}); // said again without them
  assert.strictEqual(seen().kit.kg, 10);
  assert.strictEqual(site.data.workers.A.sex, 'female');
  add({ body_kg: null, kit_kg: null, sex: null });
  assert.strictEqual(seen().kit, null);
  assert.ok(!('kit_kg' in site.data.workers.A) && !('sex' in site.data.workers.A));
  for (const wrong of [{ kit_kg: 41 }, { kit_kg: '6' }, { body_kg: 20 }, { sex: 'x' }, { clothing: 'toString' }, { height_m: 3 }, { restricted: 'yes' }]) assert.throws(() => add(wrong), /must be/);
});

test('a phone is told less time to work when the gear is heavy', () => {
  const { site, work } = open();
  const add = (id, more) => site.addWorker({ worker_id: id, zone: 'Z', age: 30, acclimatized: true, rest_hr: 60, ...more });
  add('A', {});
  add('B', { body_kg: 55, kit_kg: 9 });
  site.shift.setWork('Z', 'moderate');
  site.shift.addEnv({ zone: 'Z', wbgt_c: 29, manual: true });
  for (const id of ['A', 'B']) site.shift.setDuty({ worker_id: id, on: true });
  work('A', 2, EASY);
  const [a, b] = ['A', 'B'].map(id => site.shift.mine(id));
  assert.strictEqual(a.pace, 45);
  assert.ok(b.pace < a.pace, String(b.pace));
  // Changed for another job in the middle of the shift.
  site.shift.addEnv({ zone: 'Z', wbgt_c: 21, manual: true });
  work('A', 6, EASY); // the heat is averaged over five minutes
  assert.deepStrictEqual([site.shift.mine('A').pace, site.shift.mine('A').hot], [60, false]);
  add('A', { clothing: 'sealed' });
  assert.deepStrictEqual([site.shift.mine('A').pace < 15, site.shift.mine('A').hot], [true, true], 'not without special precautions');
  add('A', { clothing: null });
  assert.strictEqual(site.shift.mine('A').pace, 60);
});

test('the control room is told who may not be given the work where they are', () => {
  const { site } = open();
  site.addWorker({ worker_id: 'A', zone: 'Z', age: 30, body_kg: 52, height_m: 1.55 });
  site.addWorker({ worker_id: 'B', zone: 'Z', age: 30, body_kg: 80, height_m: 1.8 });
  const fit = id => site.shift.state().workers.find(w => w.id === id).fit;
  assert.deepStrictEqual([fit('A').flags[0].stop, fit('B').flags], [false, []], 'a standing restriction until the work is known');
  site.shift.setWork('Z', 'moderate');
  assert.match(fit('A').flags[0].text, /not for strenuous work.*the work here is over that/);
  assert.strictEqual(fit('A').flags[0].stop, true);
  assert.deepStrictEqual([fit('A').strenuous, fit('B').strenuous], [true, false]);
  assert.deepStrictEqual(fit('B').flags, []);
  site.addWorker({ worker_id: 'B', restricted: true });
  assert.deepStrictEqual(fit('B').flags, [{ stop: true, text: 'A doctor has limited their work in heat' }]);
  // A height typed wrong can be taken back, and its warning goes with it.
  const texts = id => fit(id).flags.map(f => f.text).join(' | ');
  site.addWorker({ worker_id: 'A', height_m: 1.1 });
  assert.match(texts('A'), /BMI 43: not fit for work in heat/);
  site.addWorker({ worker_id: 'A', height_m: null });
  assert.doesNotMatch(texts('A'), /BMI/);
  // Taking a weight back takes its warning back too.
  site.addWorker({ worker_id: 'A', body_kg: null });
  assert.deepStrictEqual(fit('A').flags, []);
});
