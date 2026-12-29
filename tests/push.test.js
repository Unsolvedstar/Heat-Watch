// Alerts on locked phones, against a stand-in for the message service on this computer. Nothing leaves it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Site, createServer } = require('../server.js');
const { areas } = require('../src/alerts.js');
const { parse } = require('../lib/push.js');
const { Audit } = require('../lib/secure.js');

const EASY = { hr_bpm: 80, skin_temp_c: 33 };
const DANGER = { hr_bpm: 168, core_sensor_c: 38.9 };
const HOT = { hr_bpm: 168, core_sensor_c: 38.1 };

async function service(t) {
  const got = [];
  const state = { status: 200, got };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; }).on('end', () => { got.push({ url: req.url, ...JSON.parse(body) }); res.statusCode = state.status; res.end('{}'); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return Object.assign(state, { address: `http://127.0.0.1:${server.address().port}/alerts` });
}
function open(options = {}) {
  const clock = options.clock ?? { t: 1_800_000_000_000 };
  const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'heat-push-'));
  const site = new Site({ dir, now: () => clock.t, ...options });
  // One look every ten seconds, as the server would do more often.
  const look = async () => { site.shift.advance(); await site.push?.watch(site.shift); };
  const work = async (readings, minutes = 1) => {
    for (let i = 0; i < minutes; i++) {
      for (const [id, r] of Object.entries(readings)) site.shift.addSample({ worker_id: id, ...r });
      for (let s = 0; s < 6; s++) { clock.t += 10000; await look(); }
    }
  };
  return { site, clock, dir, work, look };
}

test('an address is checked before it is used', () => {
  assert.deepStrictEqual(parse('https://ntfy.sh/heat-3f9c2a77b1d04e5c'), { server: 'https://ntfy.sh', topic: 'heat-3f9c2a77b1d04e5c' });
  assert.deepStrictEqual(parse('http://192.168.1.20:8090/heat'), { server: 'http://192.168.1.20:8090', topic: 'heat' }, 'a server of their own');
  for (const [bad, why] of [['nonsense', /not a web address/], ['http://ntfy.sh/heat-3f9c2a77b1d04e5c', /begin with https/], ['https://ntfy.sh/heat', /guesses the name.*16/],
    ['https://ntfy.sh/', /must end in/], ['https://ntfy.sh/a/b', /must end in/], ['https://ntfy.sh/heat-3f9c2a77b1d04e5c?x=1', /must end in/],
    ['https://me:pw@ntfy.sh/heat-3f9c2a77b1d04e5c', /must end in/], ['file:///etc/passwd', /begin with https/], ['http://10.evil.example/heat-3f9c2a77b1d04e5c', /begin with https/]]) {
    assert.match(parse(bad).wrong ?? 'accepted', why, bad);
  }
});

test('a danger alert goes out at once, twice more while nobody answers, and then stops', async t => {
  const s = await service(t);
  const { site, clock, work } = open();
  site.addWorker({ worker_id: 'W-1', name: 'SECRET NAME', zone: 'Stope 4', age: 30 });
  await site.update({ push: s.address });
  await work({ 'W-1': EASY }, 3);
  assert.deepStrictEqual(s.got, []);
  await work({ 'W-1': DANGER });
  assert.strictEqual(s.got.length, 1);
  const [first] = s.got;
  assert.deepStrictEqual([first.url, first.topic, first.title, first.priority], ['/', 'alerts', 'CRITICAL: W-1, Stope 4', 5]);
  assert.match(first.message, /^W-1, Stope 4: CRITICAL\nGo to them or answer in Heat Watch\.$/);
  await work({ 'W-1': DANGER }, 10);
  assert.strictEqual(s.got.length, 3);
  assert.match(s.got[1].message, /not answered for 3 min/);
  assert.doesNotMatch(JSON.stringify(s.got), /SECRET|38\.|168|core|heart/i, 'no name and no reading leaves the site');
  assert.ok(clock.t);
});

test('an answered alert is repeated only while the person is still in danger, and a lost signal, a hot place and practice are not sent', async t => {
  const s = await service(t);
  const { site, work } = open();
  await site.update({ push: s.address });
  await work({ A: DANGER });
  const answer = () => site.shift.acknowledge({ id: site.shift.alerts.items.at(-1).id, by: 'Sup', action: 'medical' });
  answer();
  await work({ A: DANGER }, 6);
  assert.strictEqual(s.got.length, 1, 'an answer stops the reminders');
  await work({ A: DANGER }, 5);
  assert.strictEqual(s.got.length, 2, 'but still Critical ten minutes after the answer is news again');
  assert.match(site.shift.alerts.items.at(-1).reasons, /^Still Critical 10 min after the last answer/);
  answer();
  site.shift.setDuty({ worker_id: 'A', on: false, by: 'Sup' }); // out of the system's care: nothing more about them
  await work({ P: { ...DANGER, practice: true } }, 3);
  site.addWorker({ worker_id: 'H', zone: 'Hot', age: 30 });
  site.shift.addEnv({ zone: 'Hot', wb_c: 34, db_c: 36, manual: true });
  await work({ H: EASY, N: EASY }, 3);
  await work({ H: EASY }, 15);
  assert.deepStrictEqual(['N', 'H'].map(id => site.shift.alerts.items.find(a => a.workerId === id).rank), [1, 2]);
  assert.strictEqual(s.got.length, 2);
});

test('a network that fails in a hot place is no whole-area alarm; people who were in danger before it failed are', async () => {
  const { site, work } = open();
  for (const id of ['A', 'B', 'C']) site.addWorker({ worker_id: id, zone: 'Hot', age: 30 });
  site.shift.addEnv({ zone: 'Hot', wb_c: 34, db_c: 36, manual: true });
  await work({ A: EASY, B: EASY, C: EASY }, 5);
  await work({}, 5);
  assert.ok(site.shift.people().every(p => p.level === 'high' && !p.envOnly), 'each of them is an alert');
  assert.deepStrictEqual(areas(site.shift.people()), []);
  await work({ A: DANGER, B: DANGER, C: EASY }, 2);
  await work({}, 5);
  assert.deepStrictEqual(areas(site.shift.people()).map(a => a.who), [['A', 'B']]);
});

test('several alerts at once are one message, the worst first, and a whole area comes before all of them', async t => {
  const s = await service(t);
  const { site, work } = open();
  for (const [id, zone] of [['A', 'Stope 1'], ['B', 'Stope 2'], ['C', 'Stope 3'], ['D', 'Stope 3']]) site.addWorker({ worker_id: id, zone, age: 30, acclimatized: true });
  await site.update({ push: s.address });
  await work({ A: HOT, B: DANGER });
  assert.deepStrictEqual([s.got.length, s.got[0].title], [1, 'CRITICAL: B, Stope 2 and 1 more']);
  assert.match(s.got[0].message, /^B, Stope 2: CRITICAL\nA, Stope 1: High\n/);
  await work({ C: DANGER, D: DANGER });
  const area = s.got.filter(m => /^WHOLE AREA/.test(m.title));
  assert.deepStrictEqual([area.length, area[0].title, area[0].priority], [1, 'WHOLE AREA: Stope 3', 5]);
  assert.match(area[0].message, /^Stope 3: 2 of 2 people are in trouble at the same time\. Get everyone out/);
  await work({ C: DANGER, D: DANGER }, 5);
  assert.strictEqual(s.got.filter(m => /^WHOLE AREA/.test(m.title)).length, 1, 'said once while it lasts');
});

test('while messages do not get through the dashboard says so, and they are tried again', async t => {
  const s = await service(t);
  const { site, work } = open();
  await site.update({ push: s.address });
  s.status = 429;
  await work({ A: DANGER }, 2);
  assert.match(site.shift.state().problems.join(), /NOT reaching the phones of supervisors \(127\.0\.0\.1:\d+ replied 429\)/);
  assert.ok(s.got.length >= 2 && s.got.length <= 5, `${s.got.length} tries in a minute`);
  s.status = 200;
  const before = s.got.length;
  await work({ A: DANGER });
  assert.strictEqual(s.got.length, before + 1);
  assert.deepStrictEqual(site.shift.state().problems, []);
  await site.update({ push: 'http://127.0.0.1:1/alerts' }); // nothing listens there
  await assert.rejects(site.tryPush(), /no connection: ECONNREFUSED|no connection/);
  await work({ B: DANGER });
  assert.match(site.shift.state().problems.join(), /no connection/);
  await site.update({ push: '' });
  assert.deepStrictEqual(site.shift.state().problems, []);
  await assert.rejects(site.tryPush(), /give an address/);
});

test('a restart does not send everything again, only the reminder for what is still open', async t => {
  const s = await service(t);
  const first = open();
  await first.site.update({ push: s.address });
  await first.work({ A: DANGER, B: DANGER });
  first.site.shift.acknowledge({ id: first.site.shift.alerts.items.find(a => a.workerId === 'B').id, by: 'Sup', action: 'medical' });
  first.site.flush();
  const sent = s.got.length;
  const next = open({ dir: first.dir, clock: first.clock });
  await next.look();
  assert.strictEqual(s.got.length, sent);
  await next.work({ A: DANGER, B: DANGER }, 2);
  assert.strictEqual(s.got.length, sent + 1);
  assert.match(s.got.at(-1).title, /CRITICAL: A$/);
});

test('only the main computer sees or changes the address, and the log does not keep it', async t => {
  const s = await service(t);
  const { site, dir } = open();
  const file = path.join(dir, 'audit.jsonl');
  const server = createServer(site, 'the-admin-token', { failDelayMs: 0, audit: new Audit(file) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const call = async (who, action, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${action}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${who}` }, body: body && JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  site.bases = () => [{ label: 'x', url: 'https://example.test' }];
  site.addWorker({ worker_id: 'A', age: 30 });
  const token = r => /[=]([\w-]{20,})$/.exec(r.result.links[0].url)[1];
  const phone = token(await call('the-admin-token', 'pair', { worker_id: 'A' }));
  const sup = token(await call('the-admin-token', 'invite', { name: 'Sup', role: 'supervisor' }));
  site.data.accounts.forEach(a => { delete a.expires; });
  assert.strictEqual((await call(phone, 'mine')).push, false);
  assert.strictEqual((await call('the-admin-token', 'site', { push: s.address })).status, 200);
  assert.match((await call('the-admin-token', 'site', { push: 'https://ntfy.sh/short' })).errors[0].error, /16 characters/);
  assert.strictEqual((await call('the-admin-token', 'push', {})).status, 200);
  assert.match(s.got[0].message, /while your phone is locked/);
  for (const who of [phone, sup]) assert.strictEqual((await call(who, 'push', {})).status, 403);
  assert.strictEqual((await call('the-admin-token', 'setup')).push, s.address);
  assert.strictEqual((await call(sup, 'setup')).push, true);
  assert.strictEqual((await call(phone, 'mine')).push, true, 'so the worker is told before agreeing');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /127\.0\.0\.1:\d+\/alerts/);
  const demo = open({ keep: false, name: 'demo' });
  await assert.rejects(demo.site.update({ push: s.address }), /demo sends nothing/);
});
