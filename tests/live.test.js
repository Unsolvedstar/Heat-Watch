const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const M = require('../src/model.js');
const { AlertLog, soundFor, toCsv } = require('../src/alerts.js');
const { Shift, createServer, hashToken } = require('../server.js');
const { evaluate } = require('../scripts/validate.js');
const D = require('../src/data.js');

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-')), 'shift.jsonl');
const HOT = { worker_id: 'A', hr_bpm: 158, rmssd_ms: 9, skin_temp_c: 36.6, wbgt_c: 31.5 };

function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, tick: minutes => { t += minutes * 60000; } };
}
function run(shift, clock, minutes, sample) {
  for (let i = 0; i < minutes; i++) {
    shift.addSample(sample);
    clock.tick(1);
    shift.advance();
  }
}
const lastFrame = (shift, id) => shift.workers.get(id).frames.at(-1);

test('a place gets its class from table 1 of the South African guideline of 2022', () => {
  const band = env => M.saEnvironment(env)?.band;
  // The lowest value of each class, and a tenth of a degree less. One measurement is enough.
  for (const [key, value, from, under] of [
    ['wb', 32.5, 'abnormal', 'hot'], ['db', 37, 'abnormal', 'hot'], ['tg', 37, 'abnormal', 'hot'], ['wbgt', 34, 'abnormal', 'hot'],
    ['wb', 27.5, 'hot', 'monitor'], ['db', 32, 'hot', 'below'], ['tg', 32, 'hot', 'below'], ['wbgt', 30, 'hot', 'monitor'],
    ['wb', 25, 'monitor', 'below'], ['wbgt', 25, 'monitor', 'below']]) {
    assert.deepStrictEqual([band({ [key]: value }), band({ [key]: value - 0.1 })], [from, under], `${key} ${value}`);
  }
  assert.strictEqual(band({ wb: 23, db: 28, tg: 28 }), 'below');
  assert.strictEqual(band({ wb: 26, db: 30, tg: 31 }), 'monitor');
  assert.strictEqual(band({ wb: 32.4, db: 36.9, tg: 36.9 }), 'hot');
  assert.strictEqual(M.saEnvironment({}), null);
  // The worst measurement decides, and is named when it is not the wet bulb.
  const by = env => M.saEnvironment(env).by;
  assert.deepStrictEqual([by({ wb: 28, db: 33 }), by({ wb: 26, db: 33 }), by({ wb: 28, db: 38, tg: 38 })], [null, 'dry bulb 33.0 °C', 'dry bulb 38.0 °C']);
  assert.strictEqual(band({ wb: 32.46 }), 'abnormal', 'it is shown as 32.5');
  assert.strictEqual(band({ tnwb: 33, tg: 34 }), 'abnormal', 'natural wet bulb stands in');
});

test('a hot place raises the level and says what was measured', () => {
  const first = env => new M.Profiler().push({ t: 0, hr: 70, ...env });
  const said = env => { const { level, envOnly, reasons } = first(env); return [level, envOnly, reasons.join()]; };
  assert.deepStrictEqual(said({ wb: 33 }), ['high', true, 'Abnormally hot environment (SA guideline): wet bulb 33.0 °C']);
  assert.deepStrictEqual(said({ db: 37 }), ['high', true, 'Abnormally hot environment (SA guideline): dry bulb 37.0 °C']);
  assert.deepStrictEqual(said({ wb: 25, db: 33 }), ['caution', false, 'Hot environment (SA guideline): dry bulb 33.0 °C']);
  assert.deepStrictEqual(said({ wb: 26, db: 30 }), ['normal', false, '']);
  assert.strictEqual(new M.Profiler().push({ t: 0, wb: 33 }).level, 'high', 'also without a heart rate');
});

test('a cool place is not called hot because someone came there from a hot one', () => {
  const p = new M.Profiler();
  let f;
  for (let t = 0; t < 60; t++) f = p.push({ t, hr: 75, wbgt: 35 });
  assert.strictEqual(f.saBand, 'abnormal');
  for (let t = 60; t < 66; t++) f = p.push({ t, hr: 75, wbgt: 22 });
  assert.deepStrictEqual([f.saBand, f.wbgtHour > 30], ['below', true]);
});

test('alerts are raised once per worsening and acknowledged once', () => {
  const log = new AlertLog();
  const frame = (t, level) => ({ t, level, reasons: ['x'] });
  assert.ok(log.update('A', frame(0, 'high')));
  assert.strictEqual(log.update('A', frame(1, 'high')), null);
  assert.ok(log.update('A', frame(2, 'critical')));
  assert.strictEqual(log.update('A', frame(3, 'high')), null);
  log.update('A', frame(4, 'normal'));
  assert.ok(log.update('A', frame(5, 'high')));
  assert.strictEqual(log.ack(log.items[0].id, 'Sup', 6), true);
  assert.strictEqual(log.ack(log.items[0].id, 'Other', 7), false);
});

test('a lost signal that comes and goes does not put the same alert on the list twice', () => {
  const log = new AlertLog();
  const frame = (t, level) => ({ t, level, reasons: ['x'] });
  assert.ok(log.update('A', frame(0, 'nodata')), 'the first lost signal alerts');
  log.update('A', frame(1, 'normal'));
  assert.strictEqual(log.update('A', frame(2, 'nodata')), null, 'the next one does not, while nobody has answered');
  assert.strictEqual(log.items.length, 1);
  assert.ok(log.update('A', frame(3, 'high')), 'a person in trouble is never held back by a lost signal');
  assert.strictEqual(log.ack(log.items[1].id, 'Sup', 4, 'sensor'), true);
  log.update('A', frame(5, 'normal'));
  assert.ok(log.update('A', frame(6, 'nodata')), 'once somebody has answered, the next drop is news again');
  assert.deepStrictEqual(log.items.map(a => a.level), ['nodata', 'high', 'nodata']);
});

test('the control room hears a person in danger first, then a lost server, then a silent worker', () => {
  const a = (level, late = false) => ({ level, late }), overdue = x => x.late;
  const loudness = (open, lost = false) => { const s = soundFor(open, overdue, lost); return s && [s.tones.length, s.every]; };
  assert.strictEqual(loudness([]), null);
  assert.deepStrictEqual(loudness([a('nodata')]), [1, 20]);
  assert.deepStrictEqual(loudness([a('nodata', true)]), [1, 6], 'more often once it is overdue');
  assert.deepStrictEqual(loudness([a('nodata')], true), loudness([], true), 'losing the server matters more');
  assert.ok(loudness([], true), 'a lost server is never silent');
  assert.deepStrictEqual(loudness([a('high')], true), [1, 2], 'a person in danger comes first');
  assert.deepStrictEqual(loudness([a('high'), a('critical')]), [2, 2]);
  assert.deepStrictEqual(loudness([a('high', true), a('critical')]), [4, 2]);
  const shakes = (open, lost = false) => Boolean(soundFor(open, overdue, lost)?.urgent);
  assert.deepStrictEqual([shakes([a('high')]), shakes([a('critical', true)]), shakes([], true), shakes([a('nodata', true)])], [true, true, true, false]);
});

test('alert export defuses spreadsheet formulas', () => {
  const csv = toCsv([{ workerId: 'A', minute: 1, level: 'high', reasons: 'r', ackBy: '=1+1', ackMinute: 2 }]);
  assert.match(csv, /"'=1\+1"/);
});

test('live shift averages a minute of samples and alerts', () => {
  const clock = fakeClock();
  const shift = new Shift({ now: clock.now });
  shift.addSample({ ...HOT, hr_bpm: 100 });
  shift.addSample({ ...HOT, hr_bpm: 120 });
  clock.tick(1);
  shift.advance();
  assert.strictEqual(lastFrame(shift, 'A').hr, 110);
  run(shift, clock, 180, HOT);
  assert.strictEqual(lastFrame(shift, 'A').level, 'critical');
  assert.ok(shift.alerts.items.some(a => a.level === 'critical'));
});

test('silence keeps a critical worker critical', () => {
  const clock = fakeClock();
  const shift = new Shift({ now: clock.now });
  run(shift, clock, 180, HOT);
  clock.tick(20);
  shift.advance();
  assert.strictEqual(lastFrame(shift, 'A').level, 'critical');
});

test('restart rebuilds the same state from the journal', () => {
  const journal = tmp();
  const clock = fakeClock();
  const first = new Shift({ journal, now: clock.now });
  run(first, clock, 150, HOT);
  first.setSymptoms({ worker_id: 'A', on: true });
  first.acknowledge({ id: first.alerts.items[0].id, by: 'Sup' });
  fs.appendFileSync(journal, '{"type":"sam'); // crash part-way through a write
  const second = new Shift({ journal, now: clock.now });
  second.advance();
  assert.deepStrictEqual(second.alerts.items, first.alerts.items);
  assert.strictEqual(second.workers.get('A').model.symptoms, true);
  assert.strictEqual(lastFrame(second, 'A').ct, lastFrame(first, 'A').ct);
  assert.doesNotThrow(() => new Shift({ journal, now: clock.now }));
});

test('zone sensor readings reach workers in that zone', () => {
  const clock = fakeClock();
  const shift = new Shift({ now: clock.now });
  shift.addWorker({ worker_id: 'A', zone: 'Z1' });
  shift.addSample({ worker_id: 'A', hr_bpm: 80 });
  shift.addEnv({ zone: 'Z1', wb_c: 33 });
  clock.tick(1);
  shift.advance();
  assert.strictEqual(lastFrame(shift, 'A').saBand, 'abnormal');
});

test('stale and malformed input is refused', () => {
  const shift = new Shift();
  assert.throws(() => shift.addSample({ worker_id: 'A', hr_bpm: '80' }), /number/);
  assert.throws(() => shift.addSample({ worker_id: '<img>' }), /worker_id/);
  assert.throws(() => shift.addSample({ worker_id: 'A', time: '2000-01-01T00:00:00Z' }), /stale/);
  assert.throws(() => shift.setSymptoms({ worker_id: 'nobody', on: true }), /unknown/);
  assert.strictEqual(shift.workers.size, 0);
});

test('HTTP API needs the token and does not serve other files', async t => {
  const server = createServer(new Shift(), 'secret');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { Authorization: 'Bearer secret' };
  assert.strictEqual((await fetch(`${base}/api/state`)).status, 401);
  assert.strictEqual((await fetch(`${base}/api/state`, { headers: auth })).status, 200);
  assert.strictEqual((await fetch(`${base}/server.js`)).status, 404);
  assert.strictEqual((await fetch(`${base}/data/shift.jsonl`)).status, 404);
  assert.strictEqual((await fetch(`${base}/`)).status, 200);
  const post = body => fetch(`${base}/api/samples`, { method: 'POST', headers: auth, body });
  assert.strictEqual((await post('{"worker_id":"A","hr_bpm":80}')).status, 200);
  assert.strictEqual((await post('not json')).status, 400);
  assert.strictEqual((await post('null')).status, 400);
  assert.strictEqual((await post('x'.repeat(300000))).status, 400);
});

test('roles limit what each token can do, and names come from the account', async t => {
  const shift = new Shift();
  const users = ['supervisor', 'viewer', 'device'].map(role => ({ name: `The ${role}`, role, tokenHash: hashToken(role) }));
  const server = createServer(shift, users);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = (who, route, body) => fetch(`${base}/${route}`, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${who}` }, body: body && JSON.stringify(body),
  });
  assert.strictEqual((await call('device', 'samples', { worker_id: 'A', hr_bpm: 80 })).status, 200);
  assert.strictEqual((await call('device', 'state')).status, 403);
  assert.strictEqual((await call('device', 'ack', { id: 'x' })).status, 403);
  assert.strictEqual((await call('viewer', 'state')).status, 200);
  assert.strictEqual((await call('viewer', 'symptoms', { worker_id: 'A', on: true })).status, 403);
  assert.strictEqual((await call('supervisor', 'samples', { worker_id: 'A' })).status, 403);
  assert.strictEqual((await call('nobody', 'state')).status, 401);
  assert.deepStrictEqual(await (await call('viewer', 'me')).json(), { name: 'The viewer', role: 'viewer', expires: null });
  assert.strictEqual((await call('supervisor', 'symptoms', { worker_id: 'A', on: true })).status, 200);
  const { id } = shift.alerts.items[0];
  assert.strictEqual((await call('supervisor', 'ack', { id, by: 'Someone else' })).status, 200);
  assert.strictEqual(shift.alerts.items[0].ackBy, 'The supervisor');
});

test('validation report measures error and missed events', () => {
  const rows = ['worker_id,minute,hr_bpm,core_temp_c'];
  for (let t = 0; t < 30; t++) rows.push(`A,${t},70,${t < 20 ? 37.0 : 38.8}`);
  const r = evaluate(D.parseCsv(rows.join('\n')));
  assert.strictEqual(r.minutes, 30);
  assert.deepStrictEqual([r.troubles, r.warned, r.hotFlagged], [1, 0, 0]);
  assert.deepStrictEqual(r.missed, [{ id: 'A', trouble: 20 }]);
  assert.ok(r.bias < 0);
});
