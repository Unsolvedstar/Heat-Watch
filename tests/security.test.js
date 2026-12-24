const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Shift, createServer, hashToken } = require('../server.js');
const { Audit, verifyAudit } = require('../lib/secure.js');
const { parseHeartRate, Collector } = require('../src/ble.js');
const { coreTempStep, CFG } = require('../src/model.js');

const tmp = name => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-sec-')), name);
const PASS = 'a long enough passphrase';

test('core temperature filter matches the equations in US patent 10,702,165', () => {
  const state = { ct: CFG.coreStart, v: 0 };
  const v = state.v + 0.000484;
  const c = -9.1428 * state.ct + 384.4286;
  const k = (v * c) / (c * c * v + 356.4544);
  const expected = state.ct + k * (140 - (-4.5714 * state.ct ** 2 + 384.4286 * state.ct - 7887.1));
  assert.ok(Math.abs(coreTempStep(state, 140).ct - expected) < 1e-9);
});

function fill(shift, clock) {
  for (let i = 0; i < 5; i++) {
    shift.addSample({ worker_id: 'SECRET-ID', hr_bpm: 120 });
    clock.t += 60000;
    shift.advance();
  }
}

test('encrypted journal hides data, restores state and refuses the wrong key', () => {
  const journal = tmp('shift.jsonl');
  const clock = { t: 1e6 };
  const options = { journal, now: () => clock.t };
  const first = new Shift({ ...options, key: PASS });
  fill(first, clock);
  const raw = fs.readFileSync(journal, 'utf8');
  assert.doesNotMatch(raw, /SECRET-ID|"hr"/);
  const second = new Shift({ ...options, key: PASS });
  second.advance();
  assert.strictEqual(second.workers.get('SECRET-ID').frames.at(-1).ct, first.workers.get('SECRET-ID').frames.at(-1).ct);
  assert.throws(() => new Shift({ ...options, key: 'a different passphrase' }), /does not match/);
  assert.throws(() => new Shift(options), /is encrypted/);
  assert.strictEqual(fs.readFileSync(journal, 'utf8'), raw, 'a wrong key must not alter the journal');
  fs.appendFileSync(journal, 'E1.torn');
  new Shift({ ...options, key: PASS });
  assert.strictEqual(fs.readFileSync(journal, 'utf8'), raw);
  assert.throws(() => new Shift({ journal: tmp('s.jsonl'), key: 'short' }), /16 characters/);
});

test('audit log shows edits and removals, and survives a restart', () => {
  const file = tmp('audit.jsonl');
  new Audit(file, PASS).add({ action: 'a' });
  const again = new Audit(file, PASS);
  again.add({ action: 'b' });
  again.add({ action: 'c' });
  assert.deepStrictEqual(verifyAudit(file, PASS), { entries: 3, brokenAt: null, unkeyed: 0 });
  assert.strictEqual(verifyAudit(file, 'wrong').brokenAt, 1);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  fs.writeFileSync(file, [lines[0], lines[1].replace('"b"', '"x"'), lines[2]].join('\n'));
  assert.strictEqual(verifyAudit(file, PASS).brokenAt, 2);
  fs.writeFileSync(file, [lines[0], lines[2]].join('\n'));
  assert.strictEqual(verifyAudit(file, PASS).brokenAt, 2);
});

test('audit entries from before the key was set are told apart, not called broken', () => {
  const file = tmp('audit.jsonl');
  new Audit(file).add({ action: 'a' });
  new Audit(file).add({ action: 'b' });
  new Audit(file, PASS).add({ action: 'c' });
  assert.deepStrictEqual(verifyAudit(file, PASS), { entries: 3, brokenAt: null, unkeyed: 2 });
  const forged = tmp('audit.jsonl'); // someone without the key cannot add to the keyed part
  fs.copyFileSync(file, forged);
  new Audit(forged).add({ action: 'd' });
  assert.strictEqual(verifyAudit(forged, PASS).brokenAt, 4);
});

test('expired tokens are refused; actions and refusals are audited', async t => {
  const file = tmp('audit.jsonl');
  const user = (token, expires) => ({ name: token, role: 'supervisor', tokenHash: hashToken(token), expires });
  const shift = new Shift();
  shift.addSample({ worker_id: 'A', hr_bpm: 80 });
  const server = createServer(shift, [user('current', '2999-01-01'), user('old', '2000-01-01')],
    { audit: new Audit(file), failDelayMs: 0 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = (token, route, body) => fetch(`${base}/${route}`, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body),
  });
  assert.strictEqual((await call('old', 'state')).status, 401);
  assert.strictEqual((await call('current', 'me')).status, 200);
  assert.strictEqual((await call('current', 'symptoms', { worker_id: 'A', on: true })).status, 200);
  assert.strictEqual((await call('current', 'history?worker=A')).status, 200);
  assert.strictEqual((await call('current', 'history?worker=nobody')).status, 400);
  const log = fs.readFileSync(file, 'utf8');
  assert.deepStrictEqual(log.trim().split('\n').map(l => JSON.parse(l).action), ['denied', 'sign-in', 'symptoms']);
  assert.doesNotMatch(log, /Bearer|"old"/);
});

test('past minutes are trimmed and a first load carries only recent ones', () => {
  const clock = { t: 1e6 };
  const shift = new Shift({ now: () => clock.t });
  for (let i = 0; i < 200; i++) {
    shift.addSample({ worker_id: 'A', hr_bpm: 100 });
    clock.t += 60000;
    shift.advance();
  }
  const frames = shift.state(-1).workers[0].frames;
  assert.strictEqual(frames[0].t, shift.closed - 100);
  assert.strictEqual(frames[0].drivers, undefined);
  assert.ok(frames.at(-1).drivers.length);
  assert.strictEqual(shift.history('A').frames.length, 200);
});

test('Bluetooth heart rate packets are decoded', () => {
  const packet = (...bytes) => new DataView(new Uint8Array(bytes).buffer);
  assert.deepStrictEqual(parseHeartRate(packet(0x00, 72)), { hr: 72, rr: [], contact: null });
  assert.deepStrictEqual(parseHeartRate(packet(0x01, 0x2c, 0x01)), { hr: 300, rr: [], contact: null });
  // contact detected, energy expended skipped, two RR intervals of 1024 and 512 (1/1024 s)
  assert.deepStrictEqual(parseHeartRate(packet(0x1e, 90, 5, 0, 0x00, 0x04, 0x00, 0x02)),
    { hr: 90, rr: [1000, 500], contact: true });
  assert.strictEqual(parseHeartRate(packet(0x04, 90)).contact, false);
});

test('readings without skin contact are never sent', () => {
  const c = new Collector();
  assert.strictEqual(c.add({ hr: 90, rr: [], contact: false }), false);
  assert.strictEqual(c.take('A'), null);
  c.add({ hr: 90, rr: [700], contact: true });
  c.add({ hr: 94, rr: [650], contact: null });
  assert.deepStrictEqual(c.take('A'), { worker_id: 'A', hr_bpm: 92, rr_ms: [700, 650] });
  assert.strictEqual(c.take('A'), null);
});
