// The sides of Heat Watch: what each role may see and do, looking back over shifts, one person's record, the demo's
// roles, the page a phone keeps, and the guides.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Site, createServer } = require('../server.js');
const { INVITED } = require('../lib/accounts.js');
const { earlier } = require('../lib/demo.js');
const { digest } = require('../lib/past.js');
const guides = require('../lib/guide.js');
const secure = require('../lib/secure.js');

const ROOT = path.join(__dirname, '..'), ADMIN = 'the-admin-token', DAY = 86400000;
const EASY = { hr_bpm: 80, skin_temp_c: 33 }, HARD = { hr_bpm: 165, skin_temp_c: 37 };
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

async function start(t, options = {}) {
  const clock = options.clock ?? { t: new Date(2027, 0, 13, 6).getTime() }, dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'heat-sides-'));
  const site = new Site({ dir, now: () => clock.t, ...options });
  site.bases = () => [{ label: 'This computer', url: 'https://example.test' }];
  const log = path.join(dir, 'audit.jsonl'), server = createServer(site, ADMIN, { failDelayMs: 0, audit: new secure.Audit(log) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (who, action, body, headers = {}) => {
    const res = await fetch(`${base}/api/${action}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${who}`, ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  const token = result => /=([\w-]{20,})$/.exec(result.links[0].url)[1];
  const people = { admin: ADMIN };
  const invite = () => { for (const role of INVITED) people[role] = token(site.invite({ name: `The ${role}`, role })); };
  const work = (minutes, readings) => {
    for (let i = 0; i < minutes; i++) {
      for (const [id, r] of Object.entries(readings)) site.shift.addSample({ worker_id: id, ...r });
      clock.t += 60000;
      site.shift.advance();
    }
  };
  // A shift in which A gets too hot, is answered after two minutes and cools down, while B is fine.
  const shift = async () => {
    work(10, { A: EASY, B: EASY });
    work(25, { A: HARD, B: EASY });
    clock.t += 2 * 60000;
    for (const a of site.shift.alerts.items.filter(a => a.ackBy == null)) site.shift.acknowledge({ id: a.id, by: 'Sup One', action: 'cooling', right: true });
    work(60, { A: { hr_bpm: 70, skin_temp_c: 32 }, B: EASY });
    for (const id of ['A', 'B']) site.shift.setDuty({ worker_id: id, on: false, by: 'Sup One' });
    return (await site.endShift({ by: 'Sup One' })).id;
  };
  return { site, clock, dir, base, call, token, people, invite, work, shift, log: () => fs.readFileSync(log, 'utf8') };
}
const crew = site => {
  site.addWorker({ worker_id: 'A', name: 'SECRET ONE', zone: 'Stope 1', age: 30, acclimatized: true });
  site.addWorker({ worker_id: 'B', name: 'SECRET TWO', zone: 'Haulage', age: 40, acclimatized: true });
};

test('each role gets what its work needs, and nothing else', async t => {
  const { site, call, token, people, invite } = await start(t);
  crew(site);
  invite();
  people.device = token(site.pair({ worker_id: 'A' }));
  const may = { // everything not named here must be refused
    me: 'admin supervisor viewer manager medical device', state: 'admin supervisor viewer medical', 'history?worker=A': 'admin supervisor viewer medical',
    trends: 'admin supervisor manager', records: 'medical', 'records?worker=A': 'medical', 'see?worker=A': 'admin supervisor', setup: 'admin supervisor',
    shifts: 'admin supervisor', 'shifts?id=now&readings': 'admin supervisor', words: 'admin supervisor device', mine: 'device',
  };
  const change = { samples: 'admin device', env: 'admin supervisor device', symptoms: 'admin supervisor device', duty: 'admin supervisor device', baseline: 'admin supervisor device',
    consent: 'device', answer: 'device', going: 'device', site: 'admin', push: 'admin', invite: 'admin', revoke: 'admin' };
  for (const action of ['workers', 'remove', 'ack', 'cooling', 'check', 'help', 'work', 'pair', 'end', 'language']) change[action] = 'admin supervisor';
  for (const [table, body] of [[may], [change, {}]]) {
    for (const [action, roles] of Object.entries(table)) {
      for (const [role, who] of Object.entries(people)) {
        const { status } = await call(who, action, body);
        assert.strictEqual(status !== 403, roles.split(' ').includes(role), `${role} ${action}: ${status}`);
      }
    }
  }
});

test('a manager sees what the shifts add up to, and never who it was about', async t => {
  const { site, call, people, invite, shift, clock } = await start(t);
  crew(site);
  await site.update({ name: 'Shaft 3', shift_hours: 6 });
  await shift();
  clock.t += DAY;
  site.shift.addEnv({ zone: 'Stope 1', wb_c: 33.5, db_c: 35, manual: true, by: 'SECRET THREE' });
  await shift();
  invite();
  const trends = await call(people.manager, 'trends?days=7'), text = JSON.stringify(trends);
  for (const word of ['SECRET', 'Sup One', '"A"', '"B"', 'worker']) assert.ok(!text.includes(word), `it says ${word}`);
  const { total, bars, places, before, site: name } = trends;
  assert.deepStrictEqual([name, total.shifts, total.people, bars.length, before], ['Shaft 3', 2, 4, 2, null]);
  assert.ok(total.urgent >= 2 && total.answered + total.never === total.urgent && total.typical >= 2 && total.slowest >= total.typical, JSON.stringify(total));
  assert.deepStrictEqual([total.right, total.wrong, total.left, total.reached], [2, 0, 0, { critical: 1, high: 1 }]);
  assert.deepStrictEqual([total.judged.critical.right + total.judged.high.right, total.judged.critical.wrong + total.judged.high.wrong],
    [total.right, total.wrong], 'the answers are kept apart by what was said as well');
  assert.deepStrictEqual(places.map(p => [p.zone, p.shifts, p.wb, p.band]), [['Stope 1', 2, 33.5, 'abnormal'], ['Haulage', 2, null, null]], 'the worst place first');
  assert.strictEqual(places[1].urgent, 0);
  assert.ok(trends.findings.some(f => f.text.startsWith('Stope 1 ') && f.todo), 'and what to do about it');
  assert.strictEqual((await call(people.manager, 'trends?days=1')).total.shifts, 1, 'only the days that were asked for');
  for (const days of ['0', '731', 'x']) assert.strictEqual((await call(people.manager, `trends?days=${days}`)).status, 400);
});

test('a place that is hot by its dry bulb is called so now, in the report and in the trends', async t => {
  const { site, call, people, invite, work } = await start(t);
  crew(site);
  site.shift.addEnv({ zone: 'Stope 1', wb_c: 26, db_c: 38, manual: true });
  site.shift.addEnv({ zone: 'Haulage', wb_c: 26, db_c: 33, manual: true });
  work(10, { A: EASY, B: EASY });
  invite();
  const of = list => list.map(p => [p.zone, p.wb, p.band, p.by]).sort();
  const hot = [['Haulage', 26, 'hot', 'dry bulb 33.0 °C'], ['Stope 1', 26, 'abnormal', 'dry bulb 38.0 °C']];
  assert.deepStrictEqual(of((await call(people.manager, 'trends')).now.places), hot);
  for (const id of ['A', 'B']) site.shift.setDuty({ worker_id: id, on: false, by: 'Sup' });
  const { id } = await site.endShift({ by: 'Sup' });
  assert.deepStrictEqual(site.report(id).places['Stope 1'], { wb: 26, wbgt: 29.96, band: 'abnormal', by: 'dry bulb 38.0 °C' });
  const { places, findings } = await call(people.manager, 'trends');
  assert.deepStrictEqual(of(places), hot);
  assert.ok(findings.some(f => f.text === 'Stope 1 was abnormally hot: dry bulb 38.0 °C.'), JSON.stringify(findings));
  // A report from before the class was saved has only the wet bulb to go by.
  const old = structuredClone(site.report(id));
  for (const p of Object.values(old.places)) { delete p.band; delete p.by; p.wb = 28; }
  assert.deepStrictEqual(Object.values(digest(old).places).map(p => p.band), ['hot', 'hot']);
});

test('a nurse or doctor sees one person over many shifts, also after a restart, and every look is written down', async t => {
  const first = await start(t);
  crew(first.site);
  first.invite();
  const id = await first.shift();
  first.site.flush();
  const { site, call, log, clock } = await start(t, { dir: first.dir, clock: first.clock }), { medical, supervisor } = first.people;
  clock.t += DAY;
  const { people } = await call(medical, 'records');
  assert.deepStrictEqual(people.map(p => [p.id, p.name, p.shifts, p.critical + p.high]), [['A', 'SECRET ONE', 1, 1], ['B', 'SECRET TWO', 1, 0]]);
  const { rows, name, used } = await call(medical, 'records?worker=A');
  assert.deepStrictEqual([name, used, rows.length, rows[0].shift], ['SECRET ONE', 'yes', 1, id]);
  assert.ok(rows[0].alerts.length && rows[0].alerts.every(a => a.workerId === 'A' && a.ackBy === 'Sup One'));
  const { frames } = await call(medical, `records?worker=A&shift=${id}`);
  assert.ok(frames.length > 90, 'every minute is there');
  assert.deepStrictEqual([frames[5].hr, frames[30].hr], [80, 165]);
  assert.strictEqual(frames.reduce((n, f) => n + (f.level === 'critical' ? 1 : 0), 0), rows[0].critical, 'judged as it was then');
  const looks = log().trim().split('\n').map(l => JSON.parse(l)).filter(e => e.action === 'record');
  assert.deepStrictEqual(looks.map(e => [e.user, e.detail.worker, e.detail.shift]), [['The medical', null, null], ['The medical', 'A', null], ['The medical', 'A', id]]);
  for (const who of [ADMIN, supervisor]) assert.strictEqual((await call(who, 'records?worker=A')).status, 403);
  assert.strictEqual((await call(medical, 'records?worker=A&shift=1234567890123')).status, 400);

  await site.update({ retain_days: 30 });
  clock.t += 31 * DAY;
  site.prune();
  assert.deepStrictEqual((await call(medical, 'records?worker=A')).rows, [], 'a deleted shift is gone here too');
  assert.strictEqual((await call(supervisor, 'trends?days=365')).total.shifts, 0);
});

test('phones say whether a nurse or doctor can see earlier shifts, so that the agreement is true', async t => {
  const { site, call, token } = await start(t);
  crew(site);
  const phone = token(site.pair({ worker_id: 'A' }));
  assert.strictEqual((await call(phone, 'mine')).medical, false);
  site.invite({ name: 'Sr Example', role: 'medical' });
  assert.strictEqual((await call(phone, 'mine')).medical, true);
});

test('only the demo lets somebody look as another person, with that person\'s rights', async t => {
  const as = who => ({ 'X-Heat-As': who });
  const real = await start(t);
  crew(real.site);
  real.invite();
  assert.strictEqual((await real.call(ADMIN, 'records', null, as('medical'))).status, 403, 'at a real site the main computer stays what it is');
  assert.strictEqual((await real.call(real.people.viewer, 'setup', null, as('admin'))).status, 403);

  const demo = await start(t, { keep: false });
  crew(demo.site);
  const see = async (who, action, body) => (await demo.call(ADMIN, action, body, as(who))).status;
  assert.deepStrictEqual([await see('manager', 'state'), await see('manager', 'trends'), await see('medical', 'records'), await see('viewer', 'setup')], [403, 200, 200, 403]);
  assert.deepStrictEqual([await see('device A', 'mine'), await see('device A', 'state'), await see('device A', 'symptoms', { worker_id: 'B', on: true }), await see('device A', 'symptoms', { worker_id: 'A', on: true })],
    [200, 403, 400, 200], 'a worker in the demo speaks for themselves only');
  for (const odd of ['device', 'manager A', 'root', '__proto__', '']) assert.strictEqual(await see(odd, 'setup'), 200, `"${odd}" is nobody`);
  demo.site.invite({ name: 'Somebody', role: 'viewer' });
  const viewer = demo.token(demo.site.invite({ name: 'Another', role: 'viewer' }));
  assert.strictEqual((await demo.call(viewer, 'setup', null, as('admin'))).status, 403, 'nobody gets more than they have');
});

test('the demo\'s made-up weeks look like real shifts', async t => {
  const { site, clock, call } = await start(t, { keep: false });
  const { report, minutes } = earlier(1, clock.t);
  site.remember(report, minutes);
  const as = { 'X-Heat-As': 'medical' }, { people } = await call(ADMIN, 'records', null, as);
  assert.ok(report.workers.length === 14 && report.alerts.length > 3 && people.length === 14);
  assert.ok(report.ended > report.began && report.startMs < clock.t, 'before today');
  const { rows } = await call(ADMIN, 'records?worker=W-101', null, as);
  assert.ok((await call(ADMIN, `records?worker=W-101&shift=${rows[0].shift}`, null, as)).frames.length > 60);
  assert.strictEqual(JSON.stringify((await call(ADMIN, 'trends')).places).includes('W-1'), false);
});

test('a phone keeps every file its page needs, and only those', () => {
  const files = new Function(`${/const FILES = \[[^]*?\];/.exec(read('sw.js'))[0]} return FILES;`)();
  const page = read('phone.html'), manifest = JSON.parse(read('phone.webmanifest'));
  const loaded = [...page.matchAll(/(?:src|href)="([^"#:]+)"/g)].map(m => m[1]).filter(f => f && !/\.html$/.test(f));
  assert.deepStrictEqual([...new Set(['phone.html', ...loaded, ...manifest.icons.map(i => i.src).filter(f => files.includes(f))])].sort(), [...files].sort());
  const served = read('server.js');
  for (const f of files.filter(f => !f.startsWith('src/'))) assert.ok(served.includes(`'/${f}'`), `${f} is served`);
});

test('the certificate for the phones can be fetched without signing in, when there is one', async t => {
  const { site, base } = await start(t);
  const get = async () => { const res = await fetch(`${base}/heat-watch.crt`); return [res.status, res.headers.get('content-type'), Buffer.from(await res.arrayBuffer()).toString()]; };
  site.network = { root: () => Buffer.from('the certificate'), refresh() {}, status: () => null };
  assert.deepStrictEqual(await get(), [200, 'application/x-x509-ca-cert', 'the certificate']);
  site.network.root = () => null; // the mine brings its own
  assert.strictEqual((await get())[0], 404);
});

test('every guide can be read as a web page, and its links lead somewhere', () => {
  const pages = Object.fromEntries(['index', ...Object.keys(guides.GUIDES)].map(name => [name, guides.guide(name)]));
  for (const [name, page] of Object.entries(pages)) {
    assert.ok(page.length > 1500 || name === 'index', `${name} has something to say`);
    const text = page.replace(/<(style|code|pre)[^]*?<\/\1>/g, '');
    assert.doesNotMatch(text, /\*\*|\]\(|^#+ |^\|/m, `${name}: markup that was not understood`);
    assert.doesNotMatch(page, /<script|onerror|javascript:/i);
    for (const [, to] of page.matchAll(/href="([^"]+)"/g)) {
      if (/^https?:|\.css$/.test(to)) continue;
      const [file, at] = to.split('#'), target = file ? pages[file.replace('.html', '')] : page;
      assert.ok(target, `${name} links to ${to}`);
      if (at) assert.ok(target.includes(`id="${at}"`), `${name} links to ${to}`);
    }
  }
  assert.strictEqual(guides.guide('nothing'), null);
  assert.strictEqual(guides.html('1. A < B & `**not bold**` [away](https://example.test/x)'),
    '<ol><li>A &#60; B &#38; <code>**not bold**</code> <a href="https://example.test/x" target="_blank" rel="noopener">away</a></li></ol>');
});
