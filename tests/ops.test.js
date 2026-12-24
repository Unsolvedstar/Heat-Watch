const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Shift, createServer, hashToken } = require('../server.js');
const { checkLimits, lock } = require('../lib/ops.js');
const { Profiler, CFG } = require('../src/model.js');
const { parseCsv } = require('../src/data.js');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'heat-ops-'));
const approved = thresholds => ({ approvedBy: 'Dr Test', approvedOn: '2027-01-01', thresholds });

async function serve(t, shift, auth) {
  const server = createServer(shift, auth, { failDelayMs: 0 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('threshold files need a named approver and can only be stricter', () => {
  assert.deepStrictEqual(checkLimits(approved({ coreCritical: 38.2 }), CFG).values, { coreCritical: 38.2 });
  assert.throws(() => checkLimits(approved({ coreCritical: 39 }), CFG), /between/);
  assert.throws(() => checkLimits(approved({ psiCritical: 9 }), CFG), /between/);
  assert.throws(() => checkLimits(approved({ weights: 1 }), CFG), /unknown/);
  assert.throws(() => checkLimits(approved({ coreCritical: 37.8, coreCaution: 38 }), CFG), /below/);
  assert.throws(() => checkLimits(approved({ riskHigh: 40 }), CFG), /between/);
  assert.throws(() => checkLimits(approved({ riskHigh: 10 }), CFG), /riskCaution must be below/);
  assert.doesNotThrow(() => checkLimits(approved({ riskHigh: 20, riskCaution: 10 }), CFG));
  assert.throws(() => checkLimits({ approvedOn: '2027-01-01' }, CFG), /approvedBy/);
  const example = require('../examples/thresholds.example.json');
  assert.doesNotThrow(() => checkLimits(example, CFG));
});

test('a restart refuses to replay a shift under different thresholds', () => {
  const journal = path.join(dir(), 'shift.jsonl');
  const limits = checkLimits(approved({ coreCritical: 38.2, psiCritical: 7 }), CFG);
  const first = new Shift({ journal, limits });
  assert.doesNotThrow(() => new Shift({ journal }), 'nobody has worked yet, so nothing would be rewritten');
  first.addSample({ worker_id: 'A', hr_bpm: 80 });
  const reordered = { ...limits, values: { psiCritical: 7, coreCritical: 38.2 } };
  assert.doesNotThrow(() => new Shift({ journal, limits: reordered }));
  assert.throws(() => new Shift({ journal }), /different thresholds/);
});

test('an untrustworthy heart rate is never shown as clear', () => {
  const p = new Profiler({ hrUnreliable: true });
  const f = p.push({ t: 0, hr: 70, rmssd: 40, skin: 33, wbgt: 22 });
  assert.strictEqual(f.level, 'caution');
  assert.match(f.reasons.join(), /check in person/);
  const [w] = parseCsv('worker_id,minute,hr_bpm,hr_unreliable\nA,0,70,yes');
  assert.strictEqual(w.profile.hrUnreliable, true);
  const shift = new Shift();
  shift.addWorker({ worker_id: 'A', hr_unreliable: true });
  shift.addWorker({ worker_id: 'A', age: 40 });
  assert.strictEqual(shift.workers.get('A').model.p.hrUnreliable, true, 'an update must not clear the flag');
});

test('a sensor token tied to a worker cannot report for anyone else', async t => {
  const device = { name: 'Strap', role: 'device', tokenHash: hashToken('strap'), workers: ['A'], zones: ['Z1'] };
  const shift = new Shift();
  const base = await serve(t, shift, [device]);
  const post = (route, body) => fetch(`${base}/api/${route}`, {
    method: 'POST', headers: { Authorization: 'Bearer strap' }, body: JSON.stringify(body),
  }).then(r => r.status);
  assert.strictEqual(await post('samples', { worker_id: 'A', hr_bpm: 80 }), 200);
  assert.strictEqual(await post('samples', { worker_id: 'B', hr_bpm: 60 }), 400);
  assert.strictEqual(await post('env', { zone: 'Z1', wb_c: 25 }), 200);
  assert.strictEqual(await post('env', { zone: 'Z2', wb_c: 20 }), 400);
  assert.deepStrictEqual([...shift.workers.keys()], ['A']);
});

test('one worker cannot be flooded with samples', () => {
  const shift = new Shift({ now: () => 5000 });
  for (let i = 0; i < 120; i++) shift.addSample({ worker_id: 'A', hr_bpm: 80 });
  assert.throws(() => shift.addSample({ worker_id: 'A', hr_bpm: 80 }), /more than 120/);
  assert.doesNotThrow(() => shift.addSample({ worker_id: 'B', hr_bpm: 80 }));
});

test('the backup copy matches the journal and can restore the shift', async () => {
  const journal = path.join(dir(), 'shift.jsonl');
  const mirror = path.join(dir(), 'shift.jsonl');
  const clock = { t: 1e6 };
  const shift = new Shift({ journal, mirror, now: () => clock.t });
  for (let i = 0; i < 5; i++) {
    shift.addSample({ worker_id: 'A', hr_bpm: 120 });
    clock.t += 60000;
  }
  await shift.mirrorQueue;
  assert.strictEqual(fs.readFileSync(mirror, 'utf8'), fs.readFileSync(journal, 'utf8'));
  const restored = new Shift({ journal: mirror, now: () => clock.t });
  restored.advance();
  shift.advance();
  assert.strictEqual(restored.workers.get('A').frames.at(-1).ct, shift.workers.get('A').frames.at(-1).ct);
});

test('monitoring continues and says so when saving fails; health reports it', async t => {
  const folder = dir();
  const journal = path.join(folder, 'shift.jsonl');
  const shift = new Shift({ journal, mirror: path.join(folder, 'missing', 'shift.jsonl') });
  const base = await serve(t, shift, 'token');
  await shift.mirrorQueue;
  assert.match(shift.state().problems.join(), /second copy/);
  fs.rmSync(journal);
  fs.mkdirSync(journal); // appending to a folder fails
  assert.doesNotThrow(() => shift.addSample({ worker_id: 'A', hr_bpm: 80 }));
  assert.ok(shift.workers.has('A'));
  assert.match(shift.state().problems.join(), /NOT being saved/);
  const res = await fetch(`${base}/healthz`);
  assert.strictEqual(res.status, 503);
  assert.doesNotMatch(await res.text(), /"A"/);
  assert.strictEqual((await fetch(`${await serve(t, new Shift(), 'x')}/healthz`)).status, 200);
});

test('shared dashboard answers are refreshed after any visible change', async t => {
  const clock = { t: 1e6 };
  const shift = new Shift({ now: () => clock.t });
  shift.addSample({ worker_id: 'A', hr_bpm: 80 });
  clock.t += 60000;
  const base = await serve(t, shift, 'token');
  const get = () => fetch(`${base}/api/state`, { headers: { Authorization: 'Bearer token' } }).then(r => r.json());
  const before = await get();
  assert.deepStrictEqual(await get(), before);
  shift.setSymptoms({ worker_id: 'A', on: true });
  const reported = await get();
  assert.strictEqual(reported.workers[0].symptoms, true);
  shift.acknowledge({ id: reported.alerts[0].id, by: 'Sup' });
  assert.strictEqual((await get()).alerts[0].ackBy, 'Sup');
  shift.addWorker({ worker_id: 'B', zone: 'Z' });
  assert.strictEqual((await get()).workers.length, 2);
  clock.t += 60000;
  assert.strictEqual((await get()).closed, before.closed + 1);
});

test('only one server may use a data folder; a dead one does not block it', () => {
  const folder = dir();
  const release = lock(folder);
  assert.throws(() => lock(folder), /already running/);
  release();
  fs.writeFileSync(path.join(folder, 'server.lock'), '999999999');
  assert.doesNotThrow(() => lock(folder)());
  if (process.platform !== 'win32') return;
  fs.writeFileSync(path.join(folder, 'server.lock'), '4'); // running, but it is Windows itself
  assert.doesNotThrow(() => lock(folder)());
});
