// Browser test of every control, in headless Edge or Chrome. Needs Node 20.10+.
// Usage: node --experimental-websocket scripts/e2e.js [--shots folder] [part ...]
// The parts below do not depend on each other. As many run at the same time as the computer can carry, each with its own server.
'use strict';
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { pathToFileURL } = require('node:url');
const { Shift, hashToken } = require('../server.js');
const { CORE_SERVICE, PRACTICE } = require('../src/ble.js');
const { WORDS } = require('../src/words.js');
const { Browser, sleep, until } = require('./browser.js');

const root = path.join(__dirname, '..');
const TOKEN = 'browser-test&token+1%'; // awkward in a link on purpose
const fileUrl = name => pathToFileURL(path.join(root, name)).href;
const crewRow = id => `#crew li[data-key="${id}"] button`;
const PHONE = { width: 360, height: 720, scale: 2 };

// Notes the pitch of every tone a page plays.
const LISTEN = `(() => { const start = OscillatorNode.prototype.start; window.tones = [];
  OscillatorNode.prototype.start = function (...at) { window.tones.push(this.frequency.value); return start.apply(this, at); }; })()`;

// ================= replay, opened as a file =================

async function replay({ page, tmp }) {
  const p = await page('replay');
  const minute = async () => Number(await p.text('#clock'));
  await p.go(fileUrl('index.html'));
  await until(async () => (await p.count('#crew li')) === 6, 'six simulated workers');
  assert.strictEqual(await p.text('#mode'), 'Simulation');
  await p.shot('overview');
  await p.click('#menu');
  assert.deepStrictEqual([await p.text('#user'), await p.visible('#signout')], ['This computer', false]);
  for (const theme of ['light', 'dark', 'system']) {
    await p.click(`[data-theme-name="${theme}"]`);
    assert.strictEqual(await p.attr(`[data-theme-name="${theme}"]`, 'aria-pressed'), 'true');
    assert.strictEqual(await p.js('document.documentElement.dataset.theme ?? "system"'), theme);
    if (theme === 'dark') await p.shot('dark');
  }
  await p.click('#more-close');
  await p.hides('#more');

  const t0 = await minute();
  await p.click('#back');
  assert.strictEqual(await minute(), t0 - 1);
  await p.click('#fwd');
  assert.strictEqual(await minute(), t0);
  await p.choose('#speed', 60);
  await p.click('#play');
  assert.strictEqual(await p.text('#play'), 'Pause');
  await until(async () => (await minute()) > t0 + 5, 'playback');
  await p.choose('#speed', 1000);
  assert.strictEqual(await p.text('#play'), 'Pause', 'changing speed keeps playing');
  await p.click('#play');
  const paused = await minute();
  await sleep(1200);
  assert.strictEqual(await minute(), paused);
  await p.choose('#scrub', 0);
  assert.strictEqual(await p.prop('#back', 'disabled'), true);
  await p.choose('#scrub', 239);
  assert.strictEqual(await p.prop('#fwd', 'disabled'), true);
  await p.click('#play'); // at the end it restarts from the beginning
  await until(async () => (await minute()) < 20, 'restart');
  await p.click('#play');
  await p.choose('#scrub', 190);

  const total = await p.js('[...document.querySelectorAll("#kpis button:not([hidden]) b")].reduce((s, b) => s + Number(b.textContent), 0)');
  assert.strictEqual(total, 6);
  for (const level of ['critical', 'high', 'nodata', 'caution', 'normal']) {
    const n = Number(await p.text(`#kpis [data-level="${level}"] b`));
    await p.click(`#kpis [data-level="${level}"]`);
    assert.strictEqual(await p.count('#crew li'), n, `filter ${level}`);
    assert.strictEqual(await p.visible('#crew-empty'), n === 0);
    assert.match(await p.text('#filtered-text'), new RegExp(`^${n} of 6: `));
    await p.click(`#kpis [data-level="${level}"]`);
    assert.strictEqual(await p.count('#crew li'), 6);
  }
  await p.type('#search', 'winch');
  assert.strictEqual(await p.count('#crew li'), 1);
  await p.type('#search', 'zzz');
  assert.ok(await p.visible('#crew-empty'));
  await p.click('#clear');
  assert.deepStrictEqual([await p.count('#crew li'), await p.visible('#filtered')], [6, false]);
  await p.choose('#zone', 'Stope 4');
  assert.strictEqual(await p.count('#crew li'), 2);
  await p.click('#clear');
  assert.strictEqual(await p.prop('#zone', 'value'), '');

  // Whoever has something to look at has a lamp in their place too; everybody else is only counted there.
  const other = w => crewRow(w === 'W-101' ? 'W-102' : 'W-101');
  for (const w of ['W-101', 'W-102', 'W-103', 'W-104', 'W-105', 'W-106']) {
    await p.click(other(w));
    await p.click(crewRow(w));
    assert.match(await p.text('#head-top h2'), new RegExp(`^${w} · `));
  }
  const lit = await p.js('[...document.querySelectorAll("#zones .lamps button")].map(b => b.dataset.id).sort()');
  assert.deepStrictEqual(lit, await p.js('[...document.querySelectorAll("#crew button:not(.lvl-normal)")].map(b => b.parentNode.dataset.key).sort()'));
  for (const w of lit) {
    await p.click(other(w));
    await p.click(`#zones button[data-id="${w}"]`);
    assert.match(await p.text('#head-top h2'), new RegExp(`^${w} · `));
  }

  await p.click(crewRow('W-101'));
  for (const range of ['30', '720', '90']) {
    await p.click(`[data-range="${range}"]`);
    assert.strictEqual(await p.attr(`[data-range="${range}"]`, 'aria-pressed'), 'true');
    assert.strictEqual(await p.count('#charts svg.plot'), 6);
  }
  assert.match(await p.text('[data-chart="level"]'), /High \d+ min.*Caution \d+ min/);
  await p.hover('[data-chart="hr"] .plot');
  assert.match(await p.text('[data-chart="hr"] .tip'), /min \d+: \d+/);
  await p.leave();
  await p.js('document.querySelector(\'[data-chart="core"] .plot\').focus()');
  await p.key('ArrowLeft', 37);
  assert.match(await p.text('[data-chart="core"] .tip'), /min 189/);
  await p.key('ArrowRight', 39);
  await p.key('ArrowRight', 39);
  assert.match(await p.text('[data-chart="core"] .tip'), /min 190/, 'stops at the present');
  await p.click('#table summary');
  assert.strictEqual(await p.prop('#table', 'open'), true);
  await until(async () => (await p.count('#table tbody tr')) > 10, 'the table to be filled in');
  await p.click('#table summary');
  assert.strictEqual(await p.prop('#table', 'open'), false);

  await p.click(crewRow('W-103'));
  assert.deepStrictEqual([await p.text('#respond'), await p.prop('#respond', 'disabled')], ['No open alert', true]);
  await p.click('#symptoms');
  assert.match(await p.text('#head-body'), /Symptoms reported/);
  assert.match(await p.text('#actions'), /Stop work now/);
  await p.click('#symptoms');
  assert.ok(await p.visible('#confirm'));
  await p.click('#confirm-no');
  assert.match(await p.text('#head-body'), /Symptoms reported/);
  await p.click('#symptoms');
  await p.key('Escape', 27);
  assert.ok(!(await p.visible('#confirm')));
  assert.match(await p.text('#head-body'), /Symptoms reported/, 'Escape keeps the report');
  await p.click('#symptoms');
  await p.click('#confirm-yes');
  assert.doesNotMatch(await p.text('#head-body'), /Symptoms reported/);

  await p.choose('#scrub', 200);
  assert.match(await p.text('#urgent-action'), /^W-101 Critical, Stope 4: Stop work now/);
  assert.ok(await p.js('document.querySelector("#urgent").getBoundingClientRect().bottom + scrollY < 400'), 'the action is above the fold');
  await p.click(crewRow('W-103'));
  await p.click('#urgent-open');
  assert.match(await p.text('#head-top h2'), /^W-101/);
  assert.match(await p.text('#area'), /^Stope 4: 2 of 2 people are in trouble at the same time\. Get everyone out/);
  assert.match(await p.text('#zones li[data-key="Stope 4"]'), /GET EVERYONE OUT/);
  await p.click(crewRow('W-105'));
  assert.match(await p.text('#head-top'), /Tired: slept 4\.5 h in the 24 hours before work, 6 h the day before, awake for 7 h now\. Keep an eye on them/);
  assert.match(await p.text('#tiles'), /Tiredness5 points/);
  await p.click('#nav-glance');
  assert.match(await p.text('#glance-title'), /^WHOLE AREA: Stope 4/);
  assert.match(await p.text('#glance-people li:first-child'), /^W-101 Stope 4 drillerCritical, Stope 4/);
  assert.ok(!(await p.visible('#area')) && !(await p.visible('#urgent')), 'said once');
  await p.click('#nav-overview');
  await p.choose('#scrub', 190);

  // From the person, and from the list of alerts.
  await p.click(crewRow('W-101'));
  await p.click('#respond');
  assert.strictEqual(await p.text('#answer-title'), 'Alert for W-101');
  await p.click('#answer-cancel');
  await p.click('#urgent-go');
  assert.strictEqual(await p.text('#view-title'), 'Alerts');
  const open = await p.count('#alert-list li');
  assert.ok(open > 0);
  await p.click('#alert-list [data-test="ack"]');
  await p.click('#answer-cancel');
  assert.strictEqual(await p.count('#alert-list li'), open);
  await p.click('#alert-list [data-test="ack"]');
  await p.click('[data-answer="checked"]');
  assert.match(await p.text('#who-error'), /Enter your name/);
  assert.ok(await p.visible('#answer'));
  await p.type('#who', 'Test Supervisor');
  await p.type('#answer-note', 'resting in the shade');
  for (const value of ['false', 'null', 'true']) await p.click(`[data-right="${value}"]`);
  assert.deepStrictEqual(await p.js('[...document.querySelectorAll("[data-right]")].map(b => b.ariaPressed)'), ['true', 'false', 'false']);
  await p.shot('answer', { top: false });
  await p.click('[data-answer="checked"]');
  assert.ok(await p.count('#alert-list li') < open);
  await p.click('[data-alerts="done"]');
  assert.match(await p.text('#alert-list'), /Checked face to face by Test Supervisor, min 190: resting in the shade\. They were too hot\./);
  await p.click('[data-alerts="all"]');
  assert.strictEqual(await p.count('#alert-list li'), open);
  await p.click('[data-alerts="open"]');
  await p.click('#export');
  assert.match(await p.downloaded('alert-log.csv'), /"Test Supervisor","min 190","Checked face to face","resting in the shade","yes"/);
  await p.click('#alert-list [data-test="alert-open"]');
  assert.strictEqual(await p.text('#view-title'), 'Control room');

  await p.click('#nav-data');
  assert.ok(!(await p.visible('#timeline')));
  assert.ok(!(await p.visible('#guides')), 'the guides come from the server');
  await p.shot('data', { full: true });
  await p.click('#template');
  assert.match(await p.downloaded('heat-template.csv'), /worker_id,zone/);
  await p.js('window.__picked = 0; document.querySelector("#csv").addEventListener("click", e => { window.__picked++; e.preventDefault(); }, { once: true })');
  await p.click('#csv-button');
  assert.strictEqual(await p.js('window.__picked'), 1, 'the button opens the file picker');
  await p.mark('#csv');
  await p.upload('#csv', path.join(root, 'examples', 'sample.csv'));
  await p.says('#crew', /DEMO-1/);
  assert.strictEqual(await p.text('#mode'), 'CSV replay');
  await p.click('#nav-data');
  fs.writeFileSync(`${tmp}/bad.csv`, 'worker_id,minute\nA,0\n');
  await p.upload('#csv', path.join(tmp, 'bad.csv'));
  await p.says('#error-text', /missing the "hr_bpm"/);
  await p.click('#error-close');
  assert.ok(!(await p.visible('#error')));
  await p.js(`(() => { const dt = new DataTransfer();
    dt.items.add(new File(['worker_id,minute,hr_bpm\\nDROPPED,0,80'], 'drop.csv'));
    document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  await p.says('#crew', /DROPPED/);
  await p.click('#nav-data');
  await p.click('#demo');
  assert.strictEqual(await p.count('#crew li'), 6);
  await p.click('#nav-alerts');
  await p.click('#nav-overview');

  // A full place: the lamps are for those with something wrong, and only as many as fit.
  const rows = ['worker_id,zone,minute,hr_bpm'];
  for (let i = 0; i < 30; i++) rows.push(`BIG-${i},Level 9,0,${i >= 15 ? '' : 80}`);
  fs.writeFileSync(`${tmp}/big.csv`, rows.join('\n'));
  await p.click('#nav-data');
  await p.upload('#csv', path.join(tmp, 'big.csv'));
  await p.says('#crew', /BIG-/);
  assert.match(await p.text('#crew li:first-child'), /No data, Level 9, no heart rate/, 'whoever has no data comes first');
  assert.deepStrictEqual([await p.count('#crew li'), await p.count('#zones .lamps button')], [30, 12]);
  assert.strictEqual(await p.text('#zones [data-test="zone-more"]'), '30 people here');
  await p.click('#zones [data-test="zone-more"]');
  assert.strictEqual(await p.prop('#zone', 'value'), 'Level 9');
  await p.click('#nav-data');
  await p.click('#demo');

  // The place and the people share a column on a smaller screen.
  await p.size(1100, 800);
  await p.click('#people [data-pane="places"]');
  assert.deepStrictEqual([await p.visible('#zones'), await p.visible('#crew')], [true, false]);
  await p.click('#places [data-pane="people"]');
  assert.deepStrictEqual([await p.visible('#zones'), await p.visible('#crew')], [false, true]);
  await fits(p, ['overview', 'glance', 'alerts', 'data']);
}

// The buttons at the side. On a phone the most needed ones are at the bottom, and the rest under More.
async function openView(p, view) {
  if (await p.visible(`#nav-${view}`)) return p.click(`#nav-${view}`);
  await p.click('#nav-more');
  await p.click(`[data-more="${view}"]`);
}

// No page may scroll sideways at desktop, tablet or phone width.
async function fits(p, views) {
  for (const [width, height] of [[1366, 860], [900, 800], [390, 840]]) {
    await p.size(width, height);
    await sleep(100);
    for (const view of views) {
      await openView(p, view);
      await sleep(150);
      const wide = await p.js('document.documentElement.scrollWidth');
      assert.ok(wide <= width, `${view} at ${width}px scrolls sideways (${wide}px)`);
      if (width === 390) await p.shot(`small-${view}`);
    }
  }
  await p.size(1366, 860);
  await p.hides('#nav-more'); // the page arranges itself again
}

// ================= the fast demo, live =================

async function live({ page, serve }) {
  const p = await page('live');
  const s = await serve(['--demo', '--speed', '420']); // seven shift minutes a second from minute 100: the made-up shift is over after 20 seconds
  const now = async () => Number((await p.text('#time')).replace('Minute ', ''));
  const crewShown = () => until(async () => (await p.count('#crew li')) === 14, 'live workers');
  await p.go(s.url);
  await crewShown();
  assert.strictEqual(await p.js('location.hash'), '', 'token removed from the address bar');
  await keptAwake(p);
  assert.ok(!(await p.visible('#mode')) && !(await p.visible('#timeline')), 'the present needs no buttons to play it');
  await p.says('#site-label', /^Example mine/);
  await p.says('#sound', /^Sound is off/);
  await p.click('#sound');
  await p.says('#sound', /^Sound on/);
  await p.click('#sound');
  await p.says('#sound', /^Sound is off/);

  await p.click(crewRow('W-107'));
  await p.click('#symptoms');
  await p.says('#head-body', /Symptoms reported/);
  await p.click('#symptoms');
  await p.click('#confirm-yes');
  await p.says('#symptoms', /^Report symptoms/);
  await p.js('document.querySelector(\'[data-chart="hr"] .plot\').focus()');
  await p.key('ArrowLeft', 37);
  const before = await now();
  await until(async () => (await now()) > before + 12, 'refresh');
  assert.ok(await p.visible('[data-chart="hr"] .tip'), 'what is being read stays through the refresh every second');
  await p.js('document.activeElement.blur()');

  // The past is looked at only when somebody asks for it.
  await p.click('#lookback');
  const past = (await now()) - 40;
  await p.choose('#scrub', past);
  await p.says('#source', /^Viewing the past, not live/);
  assert.match(await p.text('#clock-label'), /Looking at the past/);
  await p.shot('past');
  await sleep(600);
  assert.strictEqual(Number(await p.text('#clock')), past, 'stays put while viewing the past');
  await p.click('#golive');
  await p.hides('#timeline');
  await p.says('#source', /^Live/);

  // Heat Watch was updated: the page loads itself again. It then has only the latest part; "Whole shift" fetches the rest.
  await p.js(`(() => { window.old = true; const get = window.fetch; window.fetch = async (...a) => { const res = await get(...a); if (!/state/.test(a[0])) return res;
    const data = await res.json(); return Response.json({ ...data, site: { ...data.site, version: 'the next one' } }); }; })()`);
  await until(() => p.js('!window.old').catch(() => false), 'the page to load itself again after an update');
  await crewShown();
  await p.click(crewRow('W-107'));
  const from = () => p.text('[data-chart="hr"] svg .from');
  const first = `min ${(await s.api('history?worker=W-107')).frames[0].t}`;
  assert.notStrictEqual(await from(), first);
  await p.click('[data-range="720"]');
  await until(async () => (await from()) === first, 'whole shift history'); // from their first minute on duty
  await p.click('[data-range="90"]');

  // Their shift is over: whoever is well goes home, the others wait for the supervisor.
  await until(async () => (await now()) > 243, 'the end of the made-up shift', 30000);
  await p.says(crewRow('W-107'), /Off duty/);
  await p.says(crewRow('W-106'), /Off duty/);
  await p.says(crewRow('W-101'), /Critical/);
  assert.doesNotMatch(await p.text('#crew'), /No data/);
  await p.shot('over');

  await p.click('#nav-alerts');
  const alert = await p.js('document.querySelector("#alert-list li").dataset.key');
  await p.click(`#alert-list li[data-key="${alert}"] [data-test="ack"]`);
  await p.type('#who', 'Live Sup');
  await p.click('[data-answer="other"]');
  await until(async () => (await p.count(`#alert-list li[data-key="${alert}"]`)) === 0, 'live answer');
  assert.match(s.file('demo.jsonl'), /"type":"ack".*"by":"Live Sup","action":"other"/);
  await p.click('#nav-overview');
  s.child.kill();
  await p.shows('#offline');
  assert.match(await p.text('#offline'), /CONNECTION LOST/);
}

// The demo through the eyes of each person: they see what their work needs, and the server refuses them the rest.
async function sides({ page, serve }) {
  const p = await page('sides', { width: 1440, height: 900 });
  const s = await serve(['--demo']); // a shift minute a second
  const side = key => p.click(`[data-side="${key}"]`), inside = '#framed >>> ';
  const as = (who, action) => fetch(`${s.base}/api/${action}`, { headers: { Authorization: `Bearer ${TOKEN}`, 'X-Heat-As': who } }).then(res => res.status);
  await p.go(s.url);
  await until(async () => (await p.count('#crew li')) === 14, 'the demo crew');

  // A worker, first at work and then on the first day.
  await side('worker');
  await p.says(`${inside}#me`, /^W-1\d\d /);
  await p.choose('#framed-who', 'W-109');
  await p.says(`${inside}#me`, /^W-109 Electrician/);
  await p.says(`${inside}#lamp-title`, /^No warning/);
  assert.match(await p.text(`${inside}#where`), /Haulage/);
  assert.match(await p.text(`${inside}#watch-hr`), /^\d{2,3}$/);
  assert.ok(!(await p.visible('.rail')) && !(await p.visible('#menu')), 'only the phone is shown');
  await p.shot('1-worker');
  await p.click(`${inside}#unwell`);
  await p.click(`${inside}#sure-yes`);
  await p.says(`${inside}#lamp-title`, /^STOP/);
  await p.shot('1-worker-unwell');
  await side('room');
  await p.says(crewRow('W-109'), /Critical, Haulage, symptoms reported/);
  await p.click(crewRow('W-109'));
  await p.click('#symptoms');
  await p.click('#confirm-yes');
  await side('worker');
  await p.click('[data-day="first"]');
  await p.shows(`${inside}#step-agree`);
  assert.ok(await p.visible(`${inside}#agree-mates`));
  await p.shot('1-worker-first');
  await p.click(`${inside}#agree`);
  await p.click(`${inside}#connect`);
  await p.says(`${inside}#strap-status`, /Strap: \d+ beats/);
  await p.click(`${inside}#strap-next`);
  await p.click(`${inside}#rest-skip`);
  await p.shows(`${inside}#step-watch`);
  await p.click('[data-day="work"]');
  await p.shows(`${inside}#step-watch`);

  // A supervisor on the move: the dashboard on a phone.
  await side('supervisor');
  await p.shows(`${inside}#glance-title`);
  assert.ok(!(await p.visible(`${inside}#demo-bar`)) && !(await p.visible('#framed-who')));
  await p.shot('2-supervisor');
  for (const [tab, title] of [['overview', 'People'], ['places', 'Places'], ['alerts', 'Alerts'], ['glance', 'At a glance']]) {
    await p.click(`${inside}#nav-${tab}`);
    assert.strictEqual(await p.text(`${inside}#view-title`), title);
  }
  await p.click(`${inside}#nav-more`);
  assert.deepStrictEqual([await p.text(`${inside}#user`), await p.visible(`${inside}#signout`)], ['Demo: supervisor', false]);
  await p.click(`${inside}[data-more="setup"]`);
  await p.shows(`${inside}#languages-card`);
  assert.ok(!(await p.visible(`${inside}#people-card`)) && !(await p.visible(`${inside}#computer-card`)), 'what only the main computer can do is not offered');

  // The manager: numbers and places, never who.
  await side('manager');
  await until(async () => (await p.count('#trend-findings li')) > 0, 'the made-up weeks to look back on', 25000);
  assert.deepStrictEqual(await p.js('[...document.querySelectorAll(".rail button:not([hidden])")].map(b => b.id)'), ['nav-trends', 'nav-data']);
  assert.ok(!(await p.visible('#sound')) && !(await p.visible('#lookback')) && !(await p.visible('#urgent')));
  assert.doesNotMatch(await p.text('#view-trends'), /W-1\d\d|driller|Electrician|T\. Example/);
  assert.strictEqual(await p.text('#source'), 'Closed shifts and places, without names');
  assert.deepStrictEqual(await Promise.all(['state', 'shifts', 'records', 'history?worker=W-101', 'trends'].map(a => as('manager', a))), [403, 403, 403, 403, 200]);
  for (const days of ['7', '365', '90', '30']) {
    await p.click(`[data-days="${days}"]`);
    await until(async () => (await p.attr(`[data-days="${days}"]`, 'aria-pressed')) === 'true', `${days} days`);
  }
  await until(async () => (await p.count('#trend-shifts tbody tr')) > 10, 'the shifts of 30 days', 25000); // they are asked for every 20 seconds
  assert.strictEqual(await p.count('#trend-charts svg.plot'), 3);
  await p.hover('[data-chart="alerts"] .plot');
  assert.match(await p.text('[data-chart="alerts"] .tip'), /\d Critical, \d+ High, \d+ for a hot place\n\d+ people watched/);
  await p.leave();
  await p.js('document.querySelector(\'[data-chart="answers"] .plot\').focus()');
  await p.key('ArrowLeft', 37);
  assert.match(await p.text('[data-chart="answers"] .tip'), /typically \d+ min|nothing to answer/);
  await p.click('#view-trends summary');
  assert.ok(await p.visible('#trend-shifts'));
  await p.shot('3-manager', { full: true });
  await p.js('window.print = () => { window.__printed = (window.__printed ?? 0) + 1; }');
  await p.click('#trend-print');
  await p.click('#trend-csv');
  assert.match(await p.downloaded('trends-30-days.csv'), /"By shift".*"Began","People".*"By place".*"Stope 4"/s);

  // The nurse or doctor: one person's shifts, and every look is written down.
  await side('medical');
  await until(async () => (await p.count('#record-list li')) === 14, 'the people');
  await p.type('#record-search', 'winch');
  assert.strictEqual(await p.count('#record-list li'), 1);
  await p.type('#record-search', 'zzz');
  assert.ok(await p.visible('#record-none'));
  await p.type('#record-search', '');
  await p.click('#record-list li[data-key="W-101"] [data-test="record"]');
  await p.says('#record h2', /^W-101 · Stope 4 driller/);
  await until(async () => (await p.count('#record svg.plot')) === 6, 'the readings of the latest shift');
  assert.strictEqual(await p.count('#record-shifts tbody tr'), 8);
  await p.click('#record-every');
  assert.ok(await p.count('#record-shifts tbody tr') > 10);
  await p.click('#record-shifts tbody tr:nth-child(3) [data-test="record-shift"]');
  await until(async () => (await p.count('#record svg.plot')) === 6, 'the readings of that shift');
  await p.shot('4-medical', { full: true });
  await p.click('#record-print');
  assert.strictEqual(await p.js('window.__printed'), 2);
  await p.click('#record-csv');
  assert.match(await p.downloaded('record-W-101.csv'), /^\uFEFF?"Shift","Place","Watched","Highest level"/);
  await p.click('#nav-overview');
  await p.shows('#crew');
  assert.deepStrictEqual([await p.prop('#symptoms', 'disabled'), await p.visible('#see-phone')], [true, false]);
  await p.click('#nav-records'); // whoever was looked at is still there
  await p.says('#record h2', /^W-101/);
  await p.size(390, 840); // and on a phone, one thing at a time
  await p.shows('#record-back');
  assert.ok(!(await p.visible('#record-list')) && await p.js('document.documentElement.scrollWidth') <= 390);
  await p.shot('4-medical-small');
  await p.click('#record-back');
  await p.shows('#record-list');
  assert.ok(!(await p.visible('#record h2')));
  await p.size(1440, 900);
  await p.hides('#nav-more');
  const audit = s.file('audit.jsonl');
  assert.match(audit, /"role":"medical".*"action":"record","detail":\{"worker":"W-101","shift":"\d+"\}/);
  assert.deepStrictEqual(await Promise.all(['records', 'records?worker=W-101', 'state', 'trends', 'setup'].map(a => as('medical', a))), [200, 200, 200, 403, 403]);
  assert.strictEqual(await as('supervisor', 'records'), 403);

  // Whoever sets it up. The demo connects no phones and sends nothing.
  await side('setup');
  await p.says('#phones-text', /demo cannot connect phones/);
  assert.strictEqual(await p.prop('#phones-switch', 'disabled'), true);
  assert.ok(!(await p.visible('#computer-card')) && !(await p.visible('#push-on')));
  await p.click('#nav-data');
  assert.match(await p.text('#approval'), /Not medically approved/);
  assert.deepStrictEqual([await p.visible('#replay-data'), await p.visible('#guides')], [false, true]);
  const guides = await p.js('[...document.querySelectorAll("#guides a")].map(a => a.href)');
  for (const href of guides) assert.strictEqual((await fetch(href)).status, 200, href);

  // What somebody's phone shows, seen from the control room: nothing can be pressed there.
  await side('room');
  await p.click(crewRow('W-108'));
  await p.click('#see-phone');
  await p.says('#see-frame >>> #me', /^W-108/);
  await p.says('#see-frame >>> #lamp-title', /./);
  assert.strictEqual(await p.js('document.querySelector("#see-frame").contentDocument.querySelector("#step-watch").inert'), true);
  await p.shot('5-their-phone', { top: false });
  await p.click('#see-close');
  await until(async () => !(await p.count('#see-frame')), 'their phone to be closed');

  await p.size(390, 840); // the bar at the top fits a phone as well
  await sleep(300);
  const wide = await p.js('document.documentElement.scrollWidth');
  assert.ok(wide <= 390, `the demo on a phone scrolls sideways (${wide}px)`);
  await p.shot('6-small');
}

// ================= named users, thresholds, backup and a shift left open =================

async function roles({ page, serve, tmp }) {
  const p = await page('roles');
  const users = `${tmp}/users.json`;
  fs.writeFileSync(users, JSON.stringify(['supervisor', 'viewer', 'device', 'manager', 'medical']
    .map(role => ({ name: `Test ${role}`, role, tokenHash: hashToken(`tok-${role}`) }))));
  const s = await serve(['--users', users, '--roster', path.join(root, 'examples', 'roster.json')]);
  await p.go(s.url);
  await p.shows('#signin-form');
  const signIn = async token => {
    await p.type('#token-input', token);
    await p.click('#signin-submit');
  };
  const signOut = async () => {
    await p.click('#menu');
    await p.click('#signout');
    await p.shows('#signin-form');
  };
  const buttons = () => p.js('[...document.querySelectorAll(".rail button:not([hidden])")].map(b => b.id.slice(4))');
  await signIn('wrong');
  await p.says('#signin-error', /not accepted/);
  await p.shot('signin');
  await signIn('tok-device');
  await p.says('#signin-error', /sensors/);

  await signIn('tok-viewer'); // the safety officer, or a screen on the wall
  await p.says('#glance-title', /^Nobody is on duty/);
  assert.deepStrictEqual(await buttons(), ['glance', 'overview', 'alerts', 'data']);
  await p.click('#nav-overview');
  await until(async () => (await p.count('#crew li')) === 2, 'viewer dashboard');
  assert.strictEqual(await p.text('#user'), 'Test viewer (looks only)');
  assert.strictEqual(await p.prop('#symptoms', 'disabled'), true);
  assert.strictEqual(await p.count('#zones .enter:not([hidden])'), 0, 'a viewer cannot enter readings');
  await signOut();

  await signIn(`${s.base}/#token=tok-supervisor`); // a whole link pasted into the box
  await until(async () => (await p.count('#crew li')) === 2, 'supervisor dashboard');
  assert.deepStrictEqual(await buttons(), ['overview', 'glance', 'alerts', 'crew', 'shifts', 'trends', 'setup', 'data']);
  await p.click('#symptoms');
  await p.says('#head-body', /Symptoms reported/);
  await p.click('#nav-crew');
  await p.says('#crew-table', /W-201/);
  await p.click('#nav-setup');
  await p.shows('#languages-card');
  for (const id of ['first-card', 'site-form', 'people-card', 'phones-switch', 'host-form', 'computer-card', 'push-card']) assert.ok(!(await p.visible(`#${id}`)), `${id} is for the main computer only`);
  await p.click('#nav-alerts');
  await p.click('#alert-list [data-test="ack"]');
  assert.ok(!(await p.visible('#who')), 'signed-in users are not asked for a name');
  await p.click('[data-answer="medical"]');
  await p.click('[data-alerts="done"]');
  await p.says('#alert-list', /Called medical help by Test supervisor/);
  await signOut();

  await signIn('tok-manager');
  await p.says('#trend-nothing', /no closed shifts/);
  assert.deepStrictEqual([await buttons(), await p.text('#user'), await p.text('#view-title')], [['trends', 'data'], 'Test manager (manager)', 'Trends']);
  await p.says('#trend-now', /^Now: \d of 2 on duty/);
  assert.doesNotMatch(await p.text('#main'), /W-20\d/);
  await signOut();

  await signIn('tok-medical');
  await until(async () => (await p.count('#record-list li')) === 2, 'the people');
  assert.deepStrictEqual([await buttons(), await p.text('#user'), await p.text('#view-title')], [['records', 'overview', 'glance', 'alerts', 'data'], 'Test medical (nurse or doctor)', 'Health records']);
  await p.click('#record-list [data-test="record"]');
  await p.says('#record', /The shift now|No shift of this person is kept/);
  await signOut();
  const audit = s.file('audit.jsonl');
  assert.match(audit, /"action":"ack"/);
  assert.match(audit, /"action":"denied"/);
  assert.match(audit, /"user":"Test medical".*"action":"record"/);
}

async function safeguards({ page, serve, tmp }) {
  const p = await page('safeguards');
  fs.writeFileSync(`${tmp}/limits.json`, JSON.stringify({ approvedBy: 'Dr Browser', approvedOn: '2027-01-01',
    thresholds: { coreCritical: 38.2, riskHigh: 20 } }));
  const mirror = path.join(tmp, 'mirror');
  const strict = await serve(['--demo', '--mirror', mirror, '--thresholds', `${tmp}/limits.json`, '--speed', '600']);
  await p.go(strict.url);
  await until(async () => (await p.count('#crew li')) === 14, 'strict server');
  assert.match(await p.text('#tiles'), /High from 20%/);
  await p.says('[data-chart="core"]', /act at 38\.2/);
  await p.click('#nav-data');
  assert.match(await p.text('#approval'), /approved by Dr Browser/);
  assert.strictEqual(await p.text('[data-limit="riskHigh"]'), '20');
  assert.ok(!(await p.visible('#problems')));
  await until(() => {
    try { fs.rmSync(mirror, { recursive: true, force: true }); } catch { /* the server wrote to it meanwhile */ }
    return !fs.existsSync(mirror);
  }, 'the backup folder to be gone');
  await p.says('#problems', /second copy/);
  assert.ok(await p.visible('#problems'));

  // Someone went home without closing the shift and without signing A off.
  const dir = path.join(tmp, 'left-open');
  fs.mkdirSync(dir);
  let now = Date.now() - 10 * 3600000;
  const old = new Shift({ journal: path.join(dir, 'shift.jsonl'), now: () => now });
  for (let i = 0; i < 5; i++) {
    old.addSample({ worker_id: 'A', hr_bpm: 90 });
    now += 60000;
  }
  const s = await serve(['--data', dir]);
  await p.go(s.url);
  await p.says('#notice-text', /never signed off: A\. Make sure they are safe/);
  await p.shot('notice');
  await p.click('#notice-close');
  await p.hides('#notice');
  await until(async () => (await s.api('state')).site.notice === '', 'the notice to be cleared');
}

// ================= setting up a site, its crew, phones and people =================

// Before anything else: the site, a second copy, phones, and who may open it. An empty site opens on this page.
async function setup({ page, serve, tmp }) {
  const p = await page('setup');
  const s = await serve();
  const doStep = n => p.click(`#first li:nth-child(${n}) button`), focused = () => p.js('document.activeElement.id');
  await p.go(s.url);
  await p.says('#view-title', /^Set up$/);
  await p.says('#first', /Name the site.*Add the people.*Let phones connect.*Give the supervisors access.*Keep a second copy/);
  await p.shot('1-empty');
  await p.click('#nav-overview');
  await p.click('#welcome-go');
  assert.strictEqual(await p.text('#view-title'), 'Crew');
  await p.click('#nav-setup');
  await doStep(1);
  assert.strictEqual(await focused(), 'site-name');
  await p.type('#site-name', 'Shaft 3');
  await p.type('#site-emergency', 'Rescue, extension 555');
  await p.type('#site-privacy', 'Ms Example, extension 201');
  await p.type('#site-zones', 'Stope 1\nStope 2');
  await p.choose('#site-keep', '90');
  await p.type('#site-hours', '6');
  await p.choose('#site-water', '20');
  await p.choose('#site-still', '10');
  await p.click('#site-mates');
  await p.click('#site-save');
  await p.says('#site-label', /Shaft 3/);
  const { workmates, shiftHours, waterMin, stillMin } = await s.api('setup');
  assert.deepStrictEqual([workmates, shiftHours, waterMin, stillMin], [false, 6, 20, 10]);
  await p.says('#first li:nth-child(1)', /✓/);

  // A second copy of everything, on another disk.
  await doStep(5);
  assert.strictEqual(await focused(), 'site-mirror');
  await p.type('#site-mirror', 'copy');
  await p.click('#mirror-save');
  await p.says('#computer-error', /^Not saved: /);
  const copy = path.join(tmp, 'second copy');
  fs.mkdirSync(copy);
  await p.type('#site-mirror', copy);
  await p.click('#mirror-save');
  await p.says('#computer', /second copy/);
  await until(() => fs.existsSync(path.join(copy, 'site.json')) && fs.existsSync(path.join(copy, 'shift.jsonl')), 'the second copy to be made');
  assert.match(fs.readFileSync(path.join(copy, 'site.json'), 'utf8'), /Shaft 3/);
  assert.match(await p.text('#computer'), /Version\d+\.\d+\.\d+Starts by itself with WindowsNo/);

  // Phones, by address and by name. "Prepare a phone" leads to a page that checks it.
  await doStep(3);
  assert.strictEqual(await focused(), 'phones-switch');
  await p.click('#phones-switch');
  await p.says('#phones-text', /https:\/\/127\.0\.0\.1:\d+/);
  assert.match(await p.text('#computer'), /SHA-256 fingerprint of the certificate on the phones(\w\w:){31}\w\w/);
  await p.click('#phones-prepare');
  await p.says('#code-title', /^Prepare a phone/);
  await p.shot('2-prepare', { top: false });
  const copied = async () => {
    await p.click('#code-copy');
    await p.says('#toast', /Link copied/);
    return p.js('navigator.clipboard.readText()');
  };
  assert.match(await copied(), /^https:\/\/127\.0\.0\.1:\d+\/check\.html$/);
  await p.click('#code-close');
  await p.type('#site-host', 'not a name');
  await p.click('#host-save');
  await p.says('#phones-error', /that is not a name on a network/);
  await p.type('#site-host', 'heatwatch.example.test');
  await p.click('#host-save');
  await p.says('#toast', /Codes now use heatwatch\.example\.test/);
  await p.click('#phones-prepare');
  assert.match(await copied(), /^https:\/\/heatwatch\.example\.test:\d+\/check\.html$/);
  await p.click('#code-close');
  await p.type('#site-host', '');
  await p.click('#host-save');
  await p.says('#toast', /Codes use the address again/);

  // People, each with what their work needs.
  await s.api('workers', { worker_id: 'W-1', name: 'T. One', zone: 'Stope 1', age: 41 });
  await doStep(4);
  assert.strictEqual(await focused(), 'invite-name');
  const seen = { supervisor: /^Control room|^At a glance/, viewer: /^At a glance/, manager: /^Trends/, medical: /^Health records/ }, others = {};
  for (const role of Object.keys(seen)) {
    await p.type('#invite-name', `Test ${role}`);
    await p.click(`[data-role="${role}"]`);
    await p.click('#invite-send');
    await p.says('#code-title', new RegExp(`Link for Test ${role}`));
    await p.choose('#code-which', '1');
    others[role] = await page(`setup-${role}`);
    await others[role].go(await copied());
    await others[role].says('#view-title', seen[role]);
    assert.match(await others[role].text('#user'), new RegExp(`^Test ${role} \\(`));
    await p.click('#code-close');
  }
  await p.says('#people-list', /Test supervisor, supervisor, until.*Test medical, nurse or doctor, until/);
  await p.shot('3-done', { full: true });
  await p.click('#people-list li:nth-child(2) [data-test="revoke"]');
  await p.click('#confirm-yes');
  await others.viewer.shows('#signin-form');
  assert.ok(await others.supervisor.visible('#app'), 'the others stay signed in');

  // Naming the computer later would cut off the phones that are linked by then, so it is asked first.
  const token = (await s.api('pair', { worker_id: 'W-1' })).result.links[0].url.split('#pair=')[1];
  await fetch(`${s.base}/api/consent`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ worker_id: 'W-1' }) });
  await until(async () => (await s.api('setup')).workers[0].phone.consentAt, 'a linked phone');
  await p.click('#nav-setup');
  await sleep(300);
  await p.type('#site-host', 'other.example.test');
  await p.click('#host-save');
  await p.says('#confirm-text', /Phones that are linked now keep the old address/);
  await p.click('#confirm-no');
  assert.strictEqual((await s.api('setup')).host, '');

  await p.click('#phones-switch');
  await p.click('#confirm-yes');
  await p.says('#phones-text', /Only this computer/);
  await p.type('#site-mirror', '');
  await p.click('#mirror-save');
  await p.says('#toast', /No second copy any more/);
  await fits(p, ['setup']);
}

async function crew({ page, serve }) {
  const p = await page('crew');
  const s = await serve();
  await s.api('site', { name: 'Shaft 3', emergency: 'Rescue 555', zones: ['Stope 1', 'Stope 2'], workmates: false });
  await p.before(LISTEN);
  await p.go(s.url);
  await p.click('#nav-crew');
  // By what the step says, so that another step in the list does not move it.
  const doStep = async says => {
    const n = await p.js(`[...document.querySelectorAll('#steps li')].findIndex(li => ${says}.test(li.textContent)) + 1`);
    return p.click(`#steps li:nth-child(${n}) button`);
  };
  await p.says('#steps', /Add the people.*Let phones connect.*Turn on the alarm sound/);
  await doStep('/alarm sound/');
  await p.says('#steps', /The alarm sound is on/);

  await p.click('#worker-add');
  assert.strictEqual(await p.prop('#worker-id', 'value'), 'W-101');
  await p.type('#worker-name', 'T. One');
  await p.type('#worker-zone', 'Stope 1');
  await p.type('#worker-age', '41');
  await p.choose('#worker-used', 'yes');
  await p.type('#worker-rest', '58');
  await p.type('#worker-kit', '6.5');
  await s.api('work', { zone: 'Stope 1', kind: 'heavy' });
  await p.type('#worker-body', '53');
  await p.type('#worker-height', '1.55');
  await p.choose('#worker-clothing', 'sealed');
  await p.choose('#worker-sex', 'female');
  await p.click('#worker-unsure');
  await p.shot('worker', { top: false });
  await p.click('#worker-unsure');
  await p.click('#worker-save');
  await p.hides('#worker');
  const row = id => `#crew-table tr[data-key="${id}"]`;
  assert.match(await p.text(row('W-101')), /W-101 T\. OneBody mass 53 kg: not for strenuous work.*the work here is over that.*Stope 141586\.5 kg, a suit that sweat cannot get throughYesNo phone paired/);
  await p.says('#steps', /1 person may not be given the work where they are/);
  await p.click('#worker-add');
  assert.strictEqual(await p.prop('#worker-id', 'value'), 'W-102');
  await p.type('#worker-id', 'W-101');
  await p.type('#worker-age', '30');
  await p.click('#worker-save');
  await p.says('#worker-error', /already in the crew/);
  await p.click('#worker-cancel');
  await p.click(`${row('W-101')} [data-test="worker-edit"]`);
  assert.strictEqual(await p.prop('#worker-id', 'disabled'), true);
  await p.type('#worker-name', 'Thabo One');
  await p.choose('#worker-used', 'back');
  await p.click('#worker-restricted');
  await p.click('#worker-save');
  await p.says(row('W-101'), /Thabo One.*the work here is over that \(and 1 more\).*Back from leave, day 1/); // the doctor's limit

  await p.click('#worker-paste');
  await p.type('#paste-text', 'W-102, T. Two, Stope 2, 35, no\nbad line, X, Y, 30\nW-104, Too Young, Stope 2, 9, no\nW-103\tT. Three\tStope 2\t29\tyes\tF\t58\t1,58\t7,5\tsealed\nW-105, T. Five, Stope 2, 30, yes, maybe');
  await p.click('#paste-save');
  await p.says('#paste-error', /2 saved\. Not saved: "bad line.*may only have letters.*age must be 15 to 80.*sex must be female or male/);
  assert.match(await p.prop('#paste-text', 'value'), /^bad line.*\nW-104.*9, no\nW-105.*maybe$/s, 'only the lines that failed are left');
  await p.click('#paste-cancel');
  assert.match(await p.text(row('W-103')), /Stope 229Not known7\.5 kg, a suit that sweat cannot get throughYes/);
  // The same people again, with the columns named in another order and some left out.
  await p.click('#worker-paste');
  await p.type('#paste-text', 'Worker number;Gear (kg);Place;Age\nW-103;3;Stope 7;29');
  await p.click('#paste-save');
  await p.says('#toast', /1 worker saved, 1 of them already listed/);
  await p.says(row('W-103'), /W-103 T\. ThreeStope 729Not known3 kg, a suit that sweat cannot get throughYes/);
  await p.click('#worker-paste');
  await p.type('#paste-text', 'W-106, T. Six, Stope 2, 30, yes, female, 50, 1.6, 4, nonesuch');
  await p.click('#paste-save');
  await p.says('#paste-error', /what they wear must be one of ordinary, thin/);
  await p.click('#paste-cancel');
  await p.click(`${row('W-103')} [data-test="worker-remove"]`);
  await p.click('#confirm-yes');
  await until(async () => (await p.count(row('W-103'))) === 0, 'W-103 to go');

  await p.click(`${row('W-101')} [data-test="pair"]`);
  await p.says('#code-steps', /Phones cannot connect yet/);
  await p.click('#code-close');
  await doStep('/Let phones connect/'); // to the switch for phones, under Set up
  assert.strictEqual(await p.js('document.activeElement.id'), 'phones-switch');
  await p.click('#phones-switch');
  await p.says('#phones-text', /https:\/\/127\.0\.0\.1:\d+/);
  await p.click('#nav-crew');
  await p.click(`${row('W-101')} [data-test="pair"]`);
  await p.shows('#code');
  await p.says('#code-steps', /same Wi-Fi.*not private.*works for one phone/s);
  await p.shot('pairing', { top: false });
  const drawn = () => p.prop('#code-image', 'innerHTML');
  const outside = await drawn();
  await p.choose('#code-which', '1');
  assert.notStrictEqual(await drawn(), outside);
  await p.click('#code-copy');
  await p.says('#toast', /Link copied/);
  const link = await p.js('navigator.clipboard.readText()');
  assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/phone\.html#pair=[\w-]{32}$/);
  const phone = await page('crew-phone', PHONE);
  await phone.go(link);
  await phone.shows('#step-agree');
  assert.ok(!(await phone.visible('#agree-mates')), 'nothing is said about workmates at a site that does not use them');
  await phone.click('#agree');
  await p.says('#code-status', /The phone is linked/);
  await p.click('#code-close');
  await p.says(row('W-101'), /Paired and agreed/);
  await p.says('#steps', /1 of 2 have a phone paired/);
  await p.shot('page', { full: true });

  // How hot it is, measured by hand.
  await p.click('#nav-overview');
  await p.click('#zones li[data-key="Stope 2"] [data-test="zone-reading"]');
  await p.type('#reading-wb', '33');
  await p.type('#reading-db', '30');
  await p.type('#reading-tg', '34');
  await p.click('#reading-save');
  await p.says('#reading-error', /Choose how hard the work is/);
  await p.choose('#reading-work', 'heavy');
  await p.shot('reading', { top: false });
  await p.click('#reading-save');
  await p.says('#reading-error', /wet bulb cannot read higher/);
  await p.type('#reading-db', '36');
  await p.click('#reading-save');
  await p.says('#zones li[data-key="Stope 2"]', /33\.0°CStope 2Abnormally hotTake people out, or follow the site procedureMeasured \d\d:\d\d by the control room/);
  await p.click('#zones li[data-key="Stope 2"] [data-test="zone-reading"]'); // it knows how hard the work is by now
  await p.type('#reading-wb', '26');
  await p.click('#reading-save');
  await p.says('#reading-error', /both the wet and the dry bulb/);
  await p.type('#reading-db', '30');
  await p.click('#reading-save');
  await p.says('#zones li[data-key="Stope 2"]', /26\.0°C.*Heavy work: 45 min, then 15 min restNew to the heat: 15 min, then 45 min rest/);
  await p.click('#zones li[data-key="Stope 2"] [data-test="zone-reading"]'); // hot by the dry bulb, though not by the wet bulb shown
  await p.type('#reading-wb', '26');
  await p.type('#reading-db', '33');
  await p.click('#reading-save');
  await p.says('#zones li[data-key="Stope 2"]', /26\.0°CStope 2Hot \(dry bulb 33\.0 °C\)/);
  await p.click('#zones li[data-key="Stope 1"] [data-test="zone-reading"]');
  await p.click('#reading-cancel');
  assert.match(await p.text('#source'), /Live\. 0 of 2 on duty/);
  await fits(p, ['overview', 'crew', 'shifts', 'trends']);
  await p.click('#nav-crew');
  await p.says('#steps', /Temperature measured in 1 of 2 places/);
  await doStep('/Temperature measured/');
  await p.says('#reading-title', /^Temperature in Stope 1/);
  await p.click('#reading-cancel');

  assert.deepStrictEqual(await p.js('window.tones'), [], 'silent while nothing is wrong');
  s.child.kill();
  await p.shows('#offline');
  await until(() => p.js('window.tones.includes(440)'), 'the alarm for a lost connection');
  assert.match(await p.js('document.title'), /^CONNECTION LOST/);
}

// Paper to hand out: one page for each kind of person, and a card with a code for each phone.
async function papers({ page, serve }) {
  const p = await page('papers');
  const s = await serve();
  await s.api('site', { name: 'Shaft 3', emergency: 'Rescue 555' });
  await s.api('workers', Array.from({ length: 10 }, (_, i) => ({ worker_id: `W-${101 + i}`, name: `Worker ${i + 1}`, zone: 'Stope 1', age: 30 })));
  await s.api('language', { language: 'Tshivenda', key: 'critical.title', text: 'ZZ STOP' });
  await p.before('window.print = () => { window.__printed = (window.__printed ?? 0) + 1; }');
  await p.go(s.url);
  await p.click('#nav-setup');
  await p.click('#paper-open');
  await p.says('#paper', /Your phone and Heat Watch/);
  assert.strictEqual(await p.text('#view-title'), 'Paper to hand out');
  const titles = { supervisor: /For the supervisor.*Every shift/s, room: /For the control room.*CONNECTION LOST.*Call Rescue 555/s, medical: /For the nurse or doctor.*Every look is written down/s, manager: /For the manager.*Never who/s, worker: /Your phone and Heat Watch.*Call Rescue 555/s };
  for (const [kind, says] of Object.entries(titles)) {
    await p.click(`[data-paper="${kind}"]`);
    assert.strictEqual(await p.count('#paper .leaf'), 1, kind);
    assert.match(await p.text('#paper'), says);
    assert.strictEqual(await p.visible('#paper-language'), kind === 'worker');
  }
  await p.choose('#paper-language', 'Tshivenda');
  await p.says('#paper', /ZZ STOP STOP\. Get help now/); // with the English beside it
  await p.click('#paper-print');
  assert.strictEqual(await p.js('window.__printed'), 1);

  await p.click('[data-paper="codes"]');
  await p.says('#paper-text', /First let phones connect/);
  assert.deepStrictEqual([await p.prop('#codes-make', 'disabled'), await p.prop('#paper-print', 'disabled')], [true, true]);
  await s.api('site', { phones: true });
  await p.click('#up'); // back to where it was opened
  assert.strictEqual(await p.text('#view-title'), 'Set up');
  await p.click('#nav-crew');
  await p.click('#worker-codes');
  await p.says('#paper-text', /A card for each worker/);
  await p.click('#codes-make');
  await until(async () => (await p.count('#paper .cards > li')) === 10, 'a card for everybody');
  assert.strictEqual(await p.count('#paper .leaf'), 2, 'eight on a page');
  assert.match(await p.text('#paper .cards > li:first-child'), /^W-101Worker 1.*Works for one phone, until .*Give it only to Worker 1/);
  await p.says('#paper-text', /shown only now/);
  await p.shot('codes', { full: true });
  assert.ok((await s.api('setup')).workers.every(w => w.phone && !w.phone.consentAt));

  // Somebody has used theirs: next time only the others get a new card, unless asked otherwise.
  const token = (await s.api('pair', { worker_id: 'W-103' })).result.links[0].url.split('#pair=')[1];
  await fetch(`${s.base}/api/consent`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ worker_id: 'W-103' }) });
  await p.click('#up');
  await p.says('#crew-table tr[data-key="W-103"]', /Paired and agreed/);
  await p.click('#worker-codes');
  await p.says('#codes-who', /not linked yet \(9\).*Everyone \(10\)/);
  assert.strictEqual(await p.count('#paper .cards'), 0, 'codes are not kept on the screen');
  await p.click('#codes-make');
  await until(async () => (await p.count('#paper .cards > li')) === 9, 'a card for the other nine');
  assert.doesNotMatch(await p.text('#paper'), /W-103/);
  await p.choose('#codes-who', 'all');
  await p.click('#codes-make');
  await until(async () => (await p.count('#paper .cards > li')) === 10, 'a new card for everybody');
  await p.size(390, 840);
  await sleep(300);
  assert.strictEqual(await p.count('#paper .cards > li'), 10, 'codes that are shown once stay when the screen changes');
  await p.send('Page.printToPDF', { printBackground: true });
  await sleep(300);
  assert.strictEqual(await p.count('#paper .cards > li'), 10, 'and after they are printed, in case the printer jams');
  await p.size(1366, 860);
  await fits(p, ['crew']);
}

// ================= running and closing a shift =================

async function shift({ page, serve, tmp }) {
  const p = await page('shift');
  const s = await serve(['--speed', '60']); // one shift minute a second
  await s.api('site', { name: 'Shaft 3', emergency: 'Rescue 555' });
  await s.api('workers', ['A', 'B', 'C'].map(id => ({ worker_id: id, name: `Worker ${id}`, zone: 'Stope 1', age: 30, acclimatized: true })));
  const readings = { A: { hr_bpm: 168, skin_temp_c: 37 }, B: { hr_bpm: 80, skin_temp_c: 33 } };
  const feed = setInterval(() => Object.entries(readings).forEach(([id, r]) => s.api('samples', { worker_id: id, ...r }).catch(() => {})), 300);
  try {
    await p.go(s.url);
    await p.says(crewRow('C'), /not started/);
    await p.says('#urgent-action', /^A (High|Critical), Stope 1/);
    await p.click('#urgent-go');
    await p.click('#alert-list [data-test="ack"]');
    await p.type('#who', 'Sup One');
    await p.click('[data-right="true"]');
    await p.click('[data-answer="cooling"]');
    await p.click('#nav-overview');
    await p.says(crewRow('A'), /cooling down/);
    await p.click(crewRow('A'));
    await p.says('#cooling', /Back from cooling break/);
    await p.says('#head-body', /Not recovered yet: heart rate 168, should be 90 or less/);
    await p.click('#cooling');
    assert.match(await p.text('#confirm-text'), /Not recovered yet.*starts again closer to the limit/);
    await p.click('#confirm-no');
    await p.click('#cooling');
    await p.click('#confirm-yes');
    await p.says('#cooling', /Start a cooling break/);
    await p.click('#cooling');
    await p.says('#cooling', /Back from/);

    await p.click('#nav-shifts');
    await p.says('#shift-text', /2 on duty, 0 signed off, 1 not started/);
    assert.strictEqual(await p.prop('#shift-close', 'disabled'), true);
    await p.click('#on-duty li[data-key="A"] [data-test="duty-open"]');
    assert.match(await p.text('#head-top h2'), /^A · /);
    delete readings.A;
    await p.click('#signoff');
    assert.match(await p.text('#confirm-text'), /Their last level was (High|Critical)/);
    await p.click('#confirm-no');
    await p.click('#signoff');
    await p.click('#confirm-yes');
    await p.says('#head-body', /Signed off by Sup One/);
    assert.ok(!(await p.visible('#signoff')));

    await p.click('#nav-shifts');
    await p.click('#shift-report');
    await p.says('#report', /shift so far.*Still running/s);
    await p.click('#report-shut');
    delete readings.B;
    await p.click('#on-duty li[data-key="B"] [data-test="duty-open"]');
    await p.click('#signoff');
    await p.click('#confirm-yes');
    await p.says('#head-body', /Signed off by Sup One/);
    await p.click('#nav-shifts');
    await until(async () => !(await p.prop('#shift-close', 'disabled')), 'closing to be possible');
    await p.shot('ready');
    await p.click('#shift-close');
    await p.click('#confirm-yes');
    await p.says('#report', /Shaft 3: shift report.*Closed by Sup One.*People watched21 on the list did not start/s);
    assert.match(await p.text('#report'), /On the crew list but not watched: C\..*Sent to cool down by Sup One, min \d+\. They were too hot\./s);
    assert.doesNotMatch(await p.text('#report'), /Cooling breaks/, 'what matters most first');
    await p.click('#report-all');
    assert.match(await p.text('#report'), /Cooling breaks.*\(sent back with heart rate 168, should be 90 or less/s);
    await p.shot('report', { full: true });
    await p.click('#report-all');
    await p.js('window.print = () => { window.__printed = true; }');
    await p.click('#report-print');
    assert.strictEqual(await p.js('window.__printed'), true);
    await p.click('#report-csv');
    const day = new Date().toISOString().slice(0, 10);
    assert.match(await p.downloaded(`shift-${day}.csv`), /"Worker","Place".*"Cooling breaks".*"A Worker A","Stope 1"/s, 'the file has every column');
    await p.click('#report-readings'); // and every minute, which the replay can show again
    fs.writeFileSync(`${tmp}/readings.csv`, await p.downloaded(`readings-${day}.csv`));
    const again = await page('shift-replay');
    await again.go(fileUrl('index.html'));
    await again.click('#nav-data');
    await again.upload('#csv', path.join(tmp, 'readings.csv'));
    await again.says(crewRow('A'), /^A/);
    assert.deepStrictEqual([await again.text('#mode'), await again.count('#crew li')], ['CSV replay', 2]);
    await p.click('#report-shut');
    await p.says('#shift-list', /2 workers, \d+ alert/);
    await p.says('#results', /Since .*: (1 of 1 judged alert was|2 of 2 judged alerts were) right\.( That is [^.]+\.)? That is too few to rely on yet/);
    await p.click('#shift-list [data-test="report-open"]');
    await p.says('#report', /Closed by Sup One/);
    await p.size(390, 840);
    await sleep(200);
    assert.ok(await p.visible('#report') && await p.js('document.documentElement.scrollWidth') <= 390, 'the report stays, and fits a phone');
    await p.shot('report-small', { full: true });
    await p.size(1366, 860);
    await p.hides('#nav-more');
    await p.click('#nav-trends');
    await p.says('#trend-tiles', /Closed shifts12 people watched in all/);
    await p.click('#nav-overview');
    await until(async () => (await p.count('#crew button.lvl-off')) === 3, 'the next shift to start empty');
    assert.ok(!(await p.visible('#nav-count')));
    await p.says('#urgent-action', /^Nobody is on duty/);
  } finally {
    clearInterval(feed);
  }
}

// ================= at a glance: a supervisor's phone, and a screen on the wall =================

async function glance({ page, serve }) {
  const s = await serve(['--speed', '60']);
  await s.api('site', { name: 'Shaft 3', emergency: 'Rescue 555' });
  await s.api('workers', ['A', 'B', 'C', 'D'].map(id => ({ worker_id: id, name: `Worker ${id}`, zone: id === 'D' ? 'Haulage' : 'Stope 1', age: 30, acclimatized: true })));
  await s.api('workers', { worker_id: 'E', name: 'Worker E', zone: 'Plant', age: 30 }); // their strap never gets through
  const calm = { hr_bpm: 80, skin_temp_c: 33 }, hot = { hr_bpm: 168, skin_temp_c: 37 }, readings = { A: calm, B: calm, C: calm, D: calm };
  const feed = setInterval(() => Object.entries(readings).forEach(([id, r]) => s.api('samples', { worker_id: id, ...r }).catch(() => {})), 300);
  try {
    const p = await page('glance', PHONE);
    await p.before('window.heatTest = { glanceDimMs: 2500 }; window.__buzz = 0; navigator.vibrate = () => { window.__buzz++; return true; };');
    await p.go(s.url);
    await p.says('#glance-title', /^No alarm/); // a small screen opens on it
    assert.match(await p.text('#glance-text'), /^4 people are being watched/);
    assert.match(await p.text('#glance-places'), /Haulage.*Plant.*Stope 1/);
    await narrow(p);
    await p.shot('1-calm');
    await p.shows('#glance-dim', 8000);
    await p.shot('2-dim');
    await p.click('#glance-dim').catch(e => { if (!/invisible/.test(e.message)) throw e; }); // the first touch wakes it, even before it is let go
    assert.ok(!(await p.visible('#glance-dim')));
    await p.shows('#glance-dim', 8000);
    assert.strictEqual(await p.js('window.__buzz'), 0);
    readings.A = hot;
    await p.says('#glance-title', /^1 person needs someone/);
    assert.ok(!(await p.visible('#glance-dim')), 'an alarm wakes it');
    await until(() => p.js('window.__buzz > 0'), 'the phone to shake');
    await p.says('#glance-people', /A Worker A(High|Critical), Stope 1.*Not answered/);
    await p.click('#glance-people [data-test="glance-answer"]');
    await p.type('#who', 'Sup One');
    await p.click('[data-answer="cooling"]');
    await p.says('#glance-people', /Cooling break since .*Sent to cool down by Sup One/);
    await p.shot('3-one', { full: true });

    // One person, and back to the list: with the buttons of the page and with those of the phone.
    await p.click('#nav-overview');
    assert.strictEqual(await p.text('#view-title'), 'People');
    await p.click(crewRow('B'));
    await p.says('#view-title', /^Person$/);
    assert.deepStrictEqual([await p.visible('#crew'), await p.visible('#head'), await p.text('#head-top h2')], [false, true, 'B · Worker B']);
    await narrow(p);
    await p.shot('person', { full: true });
    await p.click('#up');
    await p.shows('#crew');
    await p.click(crewRow('B'));
    await p.shows('#head');
    await p.js('history.back()');
    await p.shows('#crew');
    await p.click('#nav-places');
    assert.deepStrictEqual([await p.visible('#zones'), await p.visible('#crew')], [true, false]);
    await p.click('#nav-more');
    await p.click('#more-lookback');
    await p.shows('#timeline');
    await narrow(p);
    await p.click('#golive');
    await p.click('#nav-glance');

    readings.B = readings.C = hot;
    await p.says('#glance-title', /^WHOLE AREA: Stope 1/);
    assert.match(await p.text('#glance-text'), /3 of 3 people are in trouble at the same time.*check the air and the ventilation/);
    await narrow(p);
    await p.shot('4-area', { full: true });
    const wall = await page('wall', { width: 1920, height: 1080 });
    await wall.before('window.heatTest = { glanceDimMs: 10 }');
    await wall.go(s.url);
    await wall.shows(crewRow('A'));
    await wall.click('#nav-glance');
    await wall.says('#glance-title', /^WHOLE AREA/);
    await wall.shot('area');
    const token = (await s.api('pair', { worker_id: 'E' })).result.links[0].url.split('#pair=')[1]; // only their own phone can say so
    await fetch(`${s.base}/api/answer`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ worker_id: 'E', said: 'silent' }) });
    await wall.says('#glance-people', /E Worker ECritical, Plant.*Not moving, and not answering their phone/);
    await p.click('#glance-people [data-test="glance-open"]');
    assert.strictEqual(await p.text('#view-title'), 'Person');
    assert.match(await p.text('#area'), /^Stope 1: 3 of 3/);
    await p.click('#nav-places');
    assert.match(await p.text('#zones li[data-key="Stope 1"]'), /GET EVERYONE OUT/);
    assert.ok(!(await wall.visible('#glance-dim')), 'a screen on the wall stays bright');
    s.child.kill();
    await wall.says('#glance-title', /^CONNECTION LOST/);
  } finally {
    clearInterval(feed);
  }
}

// ================= alerts on a locked phone, with a stand-in for ntfy on this computer =================

async function push({ page, serve }) {
  const got = [];
  const ntfy = http.createServer((req, res) => {
    let text = '';
    req.on('data', d => { text += d; });
    req.on('end', () => { got.push(JSON.parse(text)); res.end('{}'); });
  });
  await new Promise(resolve => ntfy.listen(0, '127.0.0.1', resolve));
  try {
    const p = await page('push'), s = await serve(['--speed', '60']);
    await s.api('workers', { worker_id: 'A', name: 'Worker A', zone: 'Stope 1', age: 30, acclimatized: true });
    await p.go(s.url);
    await p.shows(crewRow('A'));
    await p.click('#nav-setup');
    await p.says('#push-text', /off until you switch it on/);
    await p.click('#push-on');
    await p.says('#push-error', /Make an address first/);
    await p.click('#push-make');
    assert.match(await p.prop('#push-address', 'value'), /^https:\/\/ntfy\.sh\/[a-km-np-z2-9]{20}$/);
    await p.type('#push-address', `http://127.0.0.1:${ntfy.address().port}/alerts`); // the test never leaves this computer
    await p.click('#push-on');
    assert.match(await p.text('#confirm-text'), /go through 127\.0\.0\.1:\d+\. Tell your crew/);
    await p.click('#confirm-yes');
    await p.says('#code-steps', /free app ntfy.*type alerts, with http:\/\/127\.0\.0\.1:\d+ as its server/s);
    await p.shot('code', { top: false });
    await p.click('#code-close');
    await p.click('#push-code');
    await p.shows('#code');
    await p.click('#code-close');
    await p.click('#push-test');
    await until(() => got.length === 1, 'the test message');
    assert.strictEqual(got[0].title, 'Heat Watch test');
    await p.shot('on', { full: true });
    for (let i = 0; i < 8 && got.length < 2; i++) {
      await s.api('samples', { worker_id: 'A', hr_bpm: 168, core_sensor_c: 38.9 });
      await sleep(500);
    }
    await until(() => got.length > 1, 'the alert to be sent');
    assert.match(got[1].title, /^CRITICAL: A, Stope 1$/);
    assert.ok(!/Worker|168|38\.9/.test(JSON.stringify(got)), 'neither a name nor a reading leaves the site');
    await p.click('#push-off');
    await p.click('#confirm-yes');
    await p.says('#push-text', /off until you switch it on/);
  } finally {
    ntfy.close();
  }
}

// ================= the worker's phone, with a stand-in for Bluetooth =================

const FAKE_SENSORS = `(() => {
  const none = () => new DOMException('none', 'NotFoundError');
  const packet = bytes => new DataView(new Uint8Array(bytes).buffer);
  const make = (name, services) => {
    const device = Object.assign(new EventTarget(), { name }), sources = {};
    for (const [s, read] of Object.entries(services)) {
      sources[s] = { readValue: async () => packet(read()), startNotifications: async () => {
        clearInterval(sources[s].timer);
        sources[s].timer = setInterval(() => { if (device.gatt.connected) sources[s].oncharacteristicvaluechanged?.({ target: { value: packet(read()) } }); }, 50); } };
    }
    device.gatt = { connected: false,
      connect: async () => { if (window.__away) throw new Error('out of range'); device.gatt.connected = true; return device.gatt; },
      getPrimaryService: async s => {
        if (!sources[s]) throw none();
        return { getCharacteristic: async c => sources[c === '${PRACTICE}' ? c : s] ?? Promise.reject(none()) };
      },
      disconnect: () => { device.gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); } };
    return device;
  };
  window.__hr = Number(sessionStorage.hr ?? 72);
  const strap = make('Test strap', { heart_rate: () => [window.__contact === false ? 0x14 : 0x16, window.__hr, 0x80, 0x02], battery_service: () => [64] });
  const core = make('Test CORE', { '${CORE_SERVICE}': () => [0, 0x42, 0x0e] }); // 36.50
  const laptop = make('Test laptop', { heart_rate: () => [0x16, window.__hr, 0x80, 0x02], '${PRACTICE}': () => [4, 0x9c, 0x0e, 4] }); // 37.40
  window.__drop = () => strap.gatt.disconnect();
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => {
    if (window.__none) throw none();
    return { strap, core, laptop }[window.__pick ?? 'strap']; } } });
  window.__buzz = 0;
  navigator.vibrate = () => { window.__buzz++; return true; };
  // true: carried about. false: lies still. Not set: this phone has no movement sensor.
  setInterval(() => {
    if (window.__moving == null) return;
    const x = window.__moving ? 4 * Math.sin(Date.now() / 300) : 0;
    window.dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: { x, y: 0.3, z: 9.7 }, interval: 50 }));
  }, 50);
  window.heatTest = { sendMs: 250, minuteMs: 1000, restMs: 2400, dimMs: 2500, countdownMs: 2500, checkMs: 4500, askedMs: 7000, quietMs: 4000, retryMs: 300, idleMs: 20000 };
})()`;

// One shift minute a second, on the phone and on the server alike.
async function phoneSetup({ page, serve }, name, workers, secondsPerMinute = 1, extra = []) {
  const s = await serve([...extra, '--speed', String(60 / secondsPerMinute)]);
  await s.api('site', { name: 'Shaft 3', emergency: 'Rescue 555', privacy: 'Ms Example', retain_days: 90, phones: true });
  await s.api('workers', workers.map(id => ({ worker_id: id, name: `Worker ${id}`, zone: 'Stope 1', age: 30, acclimatized: true })));
  const link = async (id, secure = false) => {
    const { links } = (await s.api('pair', { worker_id: id })).result;
    return links[secure ? 0 : 1].url;
  };
  const p = await page(name, PHONE);
  await p.before(FAKE_SENSORS);
  await p.before(`window.heatTest.minuteMs = ${1000 * secondsPerMinute}`);
  const worker = async id => (await s.api('state')).workers.find(w => w.id === id);
  return { s, p, link, worker };
}
const put = (p, name, value) => p.js(`window.${name} = ${JSON.stringify(value)}`);
// The screen dims by itself, and the first tap only wakes it. The touch keeps it from dimming just before the press.
const press = async (p, selector) => {
  await p.js('document.dispatchEvent(new Event("pointerdown"))');
  if (await p.visible('#dim')) await p.click('#dim');
  await p.click(selector);
};
const agree = async p => {
  await p.shows('#step-agree');
  await p.click('#agree');
};
// An answer that calls off help is pressed twice, the second time at the top of the screen.
const twice = async (p, selector, says = /^Press once more, so that we know it was not a pocket/) => {
  await p.click(selector);
  await p.says('#check-text', says);
  await sleep(700); // sooner would be a double tap
  await p.click(selector);
};
// Held for good, it keeps the browser from stopping a page that nobody sees. Without it no alarm sounds after five minutes.
const keptAwake = async p => assert.ok(await p.js('navigator.locks.query().then(q => q.held.some(l => l.name.startsWith("heat-watch-")))'), 'the browser may stop this page');
const narrow = async p => assert.ok(await p.js('document.documentElement.scrollWidth') <= PHONE.width, `${await p.text('h1')} scrolls sideways`);
async function startOnPhone(p) {
  await p.click('#connect');
  await p.shows('#strap-next');
  await p.click('#strap-next');
  await p.click('#rest-skip');
  await p.shows('#step-watch');
  await keptAwake(p);
}

async function phoneStart(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'phone', ['A']);
  const code = await link('A', true); // the encrypted address real phones use
  await p.send('Security.setIgnoreCertificateErrors', { ignore: true });
  await p.go(code);
  await p.says('#agree-title', /Hello Worker A/);
  assert.match(await p.js('location.href'), /^https:.*phone\.html$/, 'the code is removed from the address bar');
  assert.match(await p.text('#agree-who'), /control room of Shaft 3.*deleted after 90 days/);
  assert.match(await p.text('#agree-rights'), /Ask Ms Example to see or correct/);
  assert.ok(!(await p.visible('#agree-medical')) && !(await p.visible('#agree-push')), 'only what is true here');
  await p.shot('1-agree', { full: true });
  await narrow(p);
  await p.click('#disagree'); // it is their choice, and they can think again
  await p.says('#step-no', /You said no.*This phone sends nothing/s);
  assert.strictEqual(await p.text('#signal'), '', 'not connected, and that is what they chose');
  await p.shot('1-no');
  assert.ok(!(await s.api('setup')).workers[0].phone.consentAt);
  await p.click('#again');
  await agree(p);
  await until(async () => (await s.api('setup')).workers[0].phone.consentAt, 'the agreement to be recorded');
  const thief = await env.page('phone-second', PHONE); // the paper with the code is found by somebody else
  await thief.send('Security.setIgnoreCertificateErrors', { ignore: true });
  await until(() => p.js('Boolean(localStorage["heat-phone-code"])'), 'the code to be used up');
  await thief.go(code);
  await thief.says('#none-text', /This code does not work\. It has been used before/);

  await put(p, '__none', true);
  await p.click('#connect');
  await p.says('#strap-status', /No sensor was chosen/);
  await put(p, '__none', false);
  await put(p, '__contact', false);
  await p.click('#connect');
  await p.says('#strap-status', /Waiting for a heartbeat/);
  assert.ok(!(await p.visible('#strap-next')));
  await put(p, '__contact', true);
  await p.says('#strap-status', /Test strap: 72 beats/);
  await p.shot('2-strap');
  await narrow(p);
  await p.click('#strap-next');

  await put(p, '__hr', 104);
  await p.click('#rest-start');
  await p.says('#rest-title', /104 is high for someone sitting still/);
  assert.ok(!(await p.visible('#rest-done')));
  await put(p, '__hr', 58);
  await sleep(300);
  await p.click('#rest-start');
  await p.shot('3-rest');
  await p.says('#rest-title', /Your resting heart rate is 58/);
  await until(async () => (await s.api('setup')).workers[0].rest_hr === 58, 'the resting heart rate to be saved');
  const slept = async (last, before, awake) => { for (const [id, hours] of [['slept', last], ['slept-before', before], ['awake', awake]]) await p.choose(`#${id}`, hours); };
  await slept(2, 4, 8);
  await narrow(p);
  await p.click('#rest-done');
  await p.says('#sure-title', /too tired to start/);
  await p.shot('3-tired', { top: false });
  await p.click('#sure-no');
  assert.ok(await p.visible('#step-rest'));
  await slept(4, 7, 3);
  await p.click('#rest-done');
  await p.says('#watch-note', /You have slept little\. Tell your supervisor/);
  await put(p, '__hr', 80);
  await p.says('#lamp-title', /No warning/);
  await p.says('#watch-info', /Test strap, battery 64%/);
  await until(async () => (await worker('A')).battery?.strap === 64, 'the battery to reach the control room');
  assert.match(s.file('shift.jsonl'), /"hoursSlept":4,"sleptBefore":7,"wokeAt":-\d+/);
  await p.shot('4-watch');
  await narrow(p);
  // The button for feeling unwell never moves, and is in sight on a short screen too.
  const unwellAt = async height => {
    await p.size(PHONE.width, height, PHONE.scale);
    const at = await p.js(`(() => { const r = document.querySelector('#unwell').getBoundingClientRect(); return { top: r.top, seen: r.top > 0 && r.bottom <= innerHeight }; })()`);
    assert.ok(at.seen, `"I feel unwell" is out of sight at ${height} px`);
    return at.top;
  };
  const calm = [await unwellAt(540), await unwellAt(PHONE.height)];

  await p.shows('#dim', 6000);
  await p.shot('5-dim');
  await p.click('#dim');
  assert.ok(!(await p.visible('#dim')));

  await press(p, '#unwell');
  await p.click('#sure-no');
  await sleep(2800);
  assert.strictEqual((await worker('A')).symptoms, false, 'cancelled');
  await press(p, '#unwell');
  await p.shot('6-unwell', { top: false });
  await p.says('#lamp-title', /STOP\. Get help now/); // nobody pressed anything: the countdown sent it
  assert.match(await p.text('#lamp-text'), /Call Rescue 555/);
  await p.says('#watch-note', /supervisor has been told/);
  assert.strictEqual(await p.count('#lamp-do svg'), 3, 'what to do, in pictures too');
  assert.deepStrictEqual([await unwellAt(540), await unwellAt(PHONE.height)], calm, 'it stays where it was when the alarm goes');
  await p.shot('7-critical');
  await until(() => p.js('window.__buzz > 1'), 'the alarm to buzz');
  await p.click('#quieten');
  const buzzed = await p.js('window.__buzz');
  await sleep(3100);
  assert.strictEqual(await p.js('window.__buzz'), buzzed, 'quiet while silenced');
  const alert = (await s.api('state')).alerts.at(-1);
  await s.api('ack', { id: alert.id, by: 'Sup One', action: 'cooling' });
  await p.says('#watch-note', /Sup One has seen your report/);
  await press(p, '#finish');
  await p.click('#sure-yes');
  await p.says('#watch-note', /supervisor has to sign you off, because you feel unwell/);
  await s.api('symptoms', { worker_id: 'A', on: false });
  await p.says('#watch-note', /Cooling break/);
  await p.says('#lamp-title', /No warning/);
  await s.api('duty', { worker_id: 'A', on: false, by: 'Sup One' });
  await p.says('#lamp-title', /Not on duty/);
  assert.match(await p.text('#watch-note'), /Signed off by Sup One/);
  await sleep(2500);
  assert.strictEqual((await worker('A')).duty, 'done', 'the phone has really stopped sending');
  assert.strictEqual(await p.prop('#slept', 'value'), '', 'the next shift is another night');
  await press(p, '#finish'); // back on duty
  await p.shows('#step-strap');

  const again = await link('A');
  await p.says('#none-text', /This code does not work/);
  await p.go(again);
  await p.shows('#step-agree');
}

async function phoneSignal(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'signal', ['A']);
  await p.go(await link('A'));
  await agree(p);
  await startOnPhone(p);
  await p.says('#lamp-title', /No warning/);
  await until(async () => (await worker('A')).frames.length > 12, 'some ordinary minutes');

  await p.js('history.back()'); // the phone's Back button
  await p.says('#watch-note', /Keep this page open/);
  assert.ok(await p.visible('#step-watch'));

  // The page is opened again in the middle of the shift: straight back to work, no rest check.
  const minutesKept = () => p.js('JSON.parse(localStorage["heat-phone-rows"]).length');
  const kept = await minutesKept();
  assert.ok(kept > 9, `${kept} minutes kept`);
  await p.js('sessionStorage.hr = 81; location.reload()');
  await p.says('#strap-title', /still on duty/);
  assert.ok(!(await p.visible('#practise')));
  await p.click('#connect');
  await p.shows('#strap-next');
  await p.click('#strap-next');
  await p.shows('#step-watch');
  await p.says('#lamp-title', /No warning/);
  assert.ok(await minutesKept() >= kept, 'its own estimate goes on from there');

  await put(p, '__away', true);
  await p.js('window.__drop()');
  await p.says('#watch-info', /Test strap \(reconnecting\)/);
  await p.says('#lamp-title', /No heart rate/, 9000);
  await s.api('cooling', { worker_id: 'A', on: true, by: 'Sup' }); // without a strap the phone still hears from the control room
  await p.says('#watch-note', /Cooling break/, 5000);
  await s.api('cooling', { worker_id: 'A', on: false, by: 'Sup' });
  await until(async () => !/Cooling break/.test(await p.text('#watch-note')), 'the end of the break to reach the phone', 5000);
  await put(p, '__away', false);
  await p.says('#lamp-title', /No warning/);
  await put(p, '__pick', 'core');
  await press(p, '#add-sensor');
  await p.says('#watch-note', /Test CORE is connected/);
  await until(async () => (await worker('A')).frames.at(-1).coreSensor === 36.5, 'the core sensor to reach the control room');
  await put(p, '__pick', 'laptop');
  await press(p, '#add-sensor');
  await p.says('#watch-note', /that is the practice strap, and you are working with real readings/);
  assert.ok(!(await p.visible('#practice-label')) && !(await worker('A')).practice);

  // No signal: the phone judges alone, and says so.
  await put(p, '__hr', 172);
  await p.offline(true);
  await p.says('#signal', /NO SIGNAL/);
  await p.says('#watch-note', /No signal\. This phone is checking you by itself\. \d+ min will be sent later/, 6000);
  await p.says('#lamp-title', /Stop and cool down|STOP/, 15000);
  await p.shot('no-signal');
  const signOffAlone = async why => {
    await press(p, '#finish');
    await p.click('#sure-yes');
    await p.says('#watch-note', why);
    assert.ok(!(await p.js('localStorage["heat-phone-outbox"] ?? ""')).includes('duty'), 'no sign-off is waiting to be sent');
  };
  await signOffAlone(/supervisor has to sign you off, because of your last readings/);
  await press(p, '#unwell');
  await p.click('#sure-yes');
  await p.says('#watch-note', /YOUR REPORT IS NOT SENT/);
  await signOffAlone(/supervisor has to sign you off, because you feel unwell/);
  const gap = await worker('A');
  assert.strictEqual(gap.symptoms, false);
  await p.offline(false);
  await until(async () => (await worker('A')).symptoms, 'the kept report to arrive');
  const { frames } = await until(async () => {
    const h = await s.api('history?worker=A');
    return h.frames.filter(f => f.late && f.hr === 172).length > 2 && h;
  }, 'the missing minutes to arrive');
  const past = gap.frames.slice(0, -1); // the latest minute may still turn Critical when the report comes in
  assert.deepStrictEqual(past.map(g => [g.t, frames.find(f => f.t === g.t).level]), past.map(g => [g.t, g.level]), 'levels already shown are not rewritten');
  await p.says('#signal', /Connected/);
  await until(() => p.js('JSON.parse(localStorage["heat-phone-queue"]).length === 0'), 'nothing left to send');
  await p.js('location.reload()'); // on duty, so the browser would ask first
}

// Without signal the phone judges the body itself, but three things it cannot measure must not go quiet with the
// signal, because none of them goes stale the way a heart rate does: a report of how somebody feels, how hot the
// place is, and how much heat they have used up today. Each of these used to fall back to "No warning".
async function phoneAlone(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'alone', ['A']);
  await s.api('site', { shift_hours: 1 }); // so that 12 minutes is a day's worth of heat for someone new to it
  await s.api('workers', { worker_id: 'A', name: 'Worker A', zone: 'Stope 1', age: 30, acclimatized: false });
  const reading = (wb, db) => s.api('env', { zone: 'Stope 1', manual: true, wb_c: wb, db_c: db, by: 'Sup' });
  // Still said after this long without a signal; the phone's own readings stay calm throughout.
  const alone = async says => {
    await p.offline(true);
    await p.says('#signal', /NO SIGNAL/);
    await sleep(9000); // nine shift minutes: long past anything the server said about the body
    await p.says('#lamp-title', says, 4000);
    await p.offline(false);
    await p.says('#signal', /Connected/, 20000);
  };

  await reading(24.5, 29); // warm enough to count towards the day, not hot enough to warn by itself
  await p.go(await link('A'));
  await agree(p);
  await startOnPhone(p);
  await p.says('#lamp-title', /Enough heat for today/, 40000);
  await alone(/Enough heat for today/); // the heat used up today is not forgotten with the signal

  await reading(33.5, 38); // abnormally hot by the SA guideline: the place warns, not the person
  await p.says('#lamp-title', /Too hot here/, 12000);
  await alone(/Too hot here/); // a place does not cool down because a phone lost its signal

  const lamp = () => p.text('#lamp-title');
  await reading(20, 24); // out of the heat: the place and the day's worth of it are both over
  await until(async () => !/Too hot here|Enough heat/.test(await lamp()), 'the place to read cool again', 20000);
  await press(p, '#unwell');
  await p.click('#sure-yes');
  await until(async () => (await worker('A')).symptoms, 'the report to reach the control room');
  await p.says('#lamp-title', /STOP/, 12000);
  await alone(/STOP/); // a report of how somebody feels does not go stale
  await p.shot('alone-unwell');

  await s.api('symptoms', { worker_id: 'A', on: false, by: 'Sup' }); // a supervisor saw them and withdrew it
  await until(async () => !/STOP/.test(await lamp()), 'the withdrawal to reach the phone', 12000);
  await p.offline(true);
  await p.says('#signal', /NO SIGNAL/);
  await press(p, '#unwell');
  await p.click('#sure-yes');
  await p.says('#watch-note', /YOUR REPORT IS NOT SENT/);
  await p.says('#lamp-title', /STOP/, 6000); // pressed with nobody to tell: the phone says it itself
}

async function phoneOther(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'practice', ['A', 'B']);
  const plain = await env.page('phone-plain', PHONE);
  await plain.before('Object.defineProperty(navigator, "bluetooth", { value: undefined })');
  await plain.go(fileUrl('phone.html'));
  await plain.says('#none-text', /only works when opened from the code/);
  await plain.go(`${s.base}/phone.html`);
  await plain.says('#none-text', /Pair phone/);
  await plain.go(await link('B')); // in the same tab: only the end of the address changes
  await agree(plain);
  await plain.click('#connect');
  await plain.says('#strap-status', /cannot use Bluetooth sensors\. Use Chrome on an Android phone/);

  await p.go(await link('A'));
  await agree(p);
  await p.click('#practise');
  assert.ok(await p.visible('#practice-label'));
  await p.says('#lamp-title', /No warning/);
  await press(p, '[data-pretend="Not moving"]');
  await p.says('#check-title', /^Are you all right/);
  await p.says('#check-title', /^Worker A needs help/);
  await until(async () => /^PRACTICE.*Not moving/.test((await worker('A')).frames.at(-1).reasons.join()), 'the practice alarm in the control room');
  await twice(p, '#check-fine');
  await p.hides('#check');
  assert.strictEqual(await p.attr('[data-pretend="Resting"]', 'aria-pressed'), 'true');
  await p.says('#lamp-title', /No warning/);
  await press(p, '[data-pretend="Overheating"]');
  await p.says('#lamp-title', /STOP/);
  await p.shot('overheating');
  const w = await worker('A');
  assert.strictEqual(w.practice, true);
  assert.match(w.frames.at(-1).reasons[0], /^PRACTICE/);
  await press(p, '#finish');
  await p.click('#sure-yes');
  await p.says('#watch-note', /supervisor has to sign you off/);
  await press(p, '[data-pretend="Resting"]');
  await p.says('#lamp-title', /No warning/, 25000);
  await press(p, '#finish');
  await p.click('#sure-no');
  assert.ok(!(await p.visible('#sure')));
  await press(p, '#finish');
  await p.click('#sure-yes');
  await p.says('#lamp-title', /Not on duty/);
  assert.ok(!(await p.visible('#practice-label')) && !(await p.visible('#pretend')));
  await press(p, '#finish'); // and practise once more, with a computer as the strap
  await put(p, '__pick', 'laptop');
  await startOnPhone(p);
  assert.ok(await p.visible('#practice-label') && !(await p.visible('#pretend')));
  await p.says('#lamp-title', /No warning/);
  assert.doesNotMatch(await p.text('#watch-note'), /Not accepted/);
  const pupil = await until(async () => { const w = await worker('A'); return w.frames.at(-1).coreSensor === 37.4 && w; }, 'its core temperature to reach the control room');
  assert.strictEqual(pupil.practice, true);
  await put(p, '__pick', 'strap');
  await press(p, '#add-sensor');
  await p.says('#watch-note', /you are practising\. End your shift first/);

  // A place that is too hot is not the worker's own danger, and says so.
  await s.api('env', { zone: 'Stope 1', wb_c: 34, db_c: 36, manual: true });
  await p.says('#lamp-title', /Too hot here/);
  assert.match(await p.text('#quieten'), /30 minutes/);
}

// Two phones and the control room: workmates are asked to help, and everyone sees who goes.
async function phoneMates(env) {
  const { s, p, link } = await phoneSetup(env, 'mates-a', ['A', 'B']);
  const q = await env.page('mates-b', PHONE), room = await env.page('mates-room');
  await q.before(FAKE_SENSORS);
  await q.before(LISTEN);
  await Promise.all([[p, 'A'], [q, 'B']].map(async ([phone, id]) => {
    await phone.go(await link(id));
    await phone.shows('#agree-mates');
    assert.match(await phone.text('#agree-mates'), /show your name and the place/);
    await agree(phone);
    await startOnPhone(phone);
    await phone.says('#lamp-title', /No warning/);
  }));
  await room.go(s.url);
  await room.shows(crewRow('A'));
  await room.click(crewRow('A'));
  assert.ok(!(await q.visible('#mate')));

  // Asked by the supervisor, before anything is wrong.
  await room.says('#mates', /^Ask workmates to help/);
  await room.click('#mates');
  await q.says('#mate-title', /^Worker A needs help/);
  await q.says('#mate-text', /Place: Stope 1\. Go only if you can get there safely.*Call Rescue 555/);
  await until(() => q.js('window.tones.includes(523)'), 'the call for help to sound');
  assert.ok(!(await q.visible('#dim')));
  await q.shot('1-needed');
  await narrow(q);
  await p.says('#watch-note', /workmates nearby are being asked to help you/);
  await room.says('#head-body', /Asked, no answer yet: B Worker B/);
  const within = () => q.js(`(() => { const box = document.querySelector('#mate').getBoundingClientRect(), r = document.querySelector('#mate-yes').getBoundingClientRect(); return [r.top - box.top, r.bottom - box.top]; })()`);
  const [, bottom] = await within();
  await q.mark('#mate-yes');
  await q.js("document.querySelector('#mate-yes').click(); document.querySelector('#mate-yes').click()"); // a double tap
  await q.says('#mate-title', /^Go to Worker A now/);
  assert.ok((await within())[0] > bottom, 'where "I am going" was, there is nothing left to press by accident');
  await p.says('#watch-note', /Coming to you: Worker B/);
  await room.says('#head-body', /B Worker B is on the way/);
  await q.shot('2-going');
  await sleep(1300);
  await press(q, '#mate-yes');
  await q.says('#mate-title', /^You are with Worker A/);
  await p.says('#watch-note', /With you: Worker B/);
  await room.says('#head-body', /B Worker B is with them/);
  await room.shot('there');
  await room.click('#mates');
  await q.says('#watch-note', /no longer asked to help Worker A/);
  assert.ok(!(await q.visible('#mate')));

  // By itself, once A is Critical. B cannot go, so somebody has to be sent.
  await press(p, '#unwell');
  await p.click('#sure-yes');
  await q.says('#mate-title', /^Worker A needs help/);
  await room.says('#urgent-text', /Workmates asked, no answer yet/);
  await q.click('#mate-no');
  await q.hides('#mate');
  await room.says('#head-body', /B Worker B cannot go.*No workmate nearby can be asked by phone\. Send someone/);
  await room.says('#urgent-text', /No workmate nearby can be asked: send someone/);
  await room.shot('nobody');
  await p.shot('3-asked');
  await s.api('duty', { worker_id: 'A', on: false, by: 'Sup One' });
  const { workers } = await s.api('shifts?id=now');
  const calls = workers.find(w => w.id === 'A').help;
  assert.deepStrictEqual(calls.map(c => [c.by, c.going?.who, c.there?.who]), [['the control room', 'B', 'B'], [null, undefined, undefined]]);
}

// "Are you all right?" when someone stops moving, with a workmate and the control room looking on.
async function onTheMove(phone, address) {
  await phone.go(address);
  await phone.says('#agree-moves', /ask if you are all right and call for help if you do not answer/);
  await put(phone, '__moving', true);
  await agree(phone);
  await startOnPhone(phone);
  await phone.says('#lamp-title', /No warning/);
}
async function phoneCheck(env) {
  const { p, link, worker } = await phoneSetup(env, 'check', ['A']);
  await onTheMove(p, await link('A'));
  await until(async () => (await worker('A')).moves === true, 'the control room to hear that the phone feels movement');
  await put(p, '__moving', false);
  await p.says('#check-title', /^Are you all right\?/, 9000);
  assert.match(await p.text('#check-text'), /has not felt you move for a while/);
  assert.match(await p.text('#check-left'), /help is called in \d seconds/);
  await p.shot('1-question', { top: false });
  await narrow(p);
  await put(p, '__moving', true); // moving is an answer too
  await p.hides('#check');
  await put(p, '__moving', false);
  await p.shows('#check', 9000);
  await p.key('Escape', 27); // like the phone's Back button: no answer
  await sleep(400);
  assert.ok(await p.visible('#check'), 'it does not go away by itself');
  const place = () => p.js("(({ top, bottom }) => [top, bottom])(document.querySelector('#check-fine').getBoundingClientRect())");
  const [first] = await place();
  await p.js("document.querySelector('#check-fine').click(); document.querySelector('#check-fine').click()");
  await p.says('#check-text', /^Press once more/); // a double tap in a pocket is not an answer
  assert.ok((await place())[1] < first, 'the second press is somewhere else on the screen');
  await sleep(700);
  await p.click('#check-fine');
  await p.hides('#check');
  const well = await worker('A');
  assert.deepStrictEqual([well.check, well.frames.at(-1).level], [null, 'normal'], 'nothing for the control room to do');
}

// Nobody answers: everyone hears of it, until somebody is with them and has said so.
async function phoneSilent(env) {
  const { s, p, link } = await phoneSetup(env, 'silent-a', ['A', 'B']);
  const q = await env.page('silent-b', PHONE), room = await env.page('silent-room');
  await q.before(FAKE_SENSORS);
  await p.before(LISTEN);
  await Promise.all([onTheMove(p, await link('A')), onTheMove(q, await link('B'))]);
  await room.go(s.url);
  await room.shows(crewRow('A'));
  await room.click(crewRow('A'));
  await put(p, '__moving', false);
  await p.says('#check-title', /^Worker A needs help/, 15000);
  assert.match(await p.text('#check-text'), /They do not answer\. Make sure the air is safe before you go in\..*Call Rescue 555/);
  await p.shot('alarm', { top: false });
  await narrow(p);
  await until(() => p.js('window.tones.includes(988)'), 'the loud alarm');
  await room.says('#urgent-action', /A Critical, Stope 1: Send someone to them now\..*check the air/);
  await room.says('#head-body', /No answer since.*Not moving, and not answering their phone/);
  await room.says(crewRow('A'), /no answer/);
  await q.says('#mate-text', /They do not answer\. Make sure the air is safe/);
  await q.shot('mate');
  await room.shot('alarm');
  await twice(p, '#check-with');
  await p.hides('#check');
  await p.says('#watch-note', /control room knows that someone is with you/);
  const buzzed = await p.js('window.__buzz');
  await sleep(7000); // longer than the phone waits for a movement
  assert.deepStrictEqual([await p.js('window.__buzz'), await p.visible('#check')], [buzzed, false], 'quiet while someone looks after them');
  await room.says('#head-body', /Someone who found them pressed the button on their phone at/);
  await room.says('#urgent-action', /Someone is with them: find out by radio how they are/);
  await room.says('#check', /^They have been reached/);
  await room.click('#check');
  assert.match(await room.text('#confirm-title'), /Has someone seen or spoken to A\?/);
  await room.click('#confirm-no');
  await room.click('#check');
  await put(p, '__moving', true);
  await room.click('#confirm-yes');
  await p.says('#lamp-title', /No warning/);
  await room.says('#check', /^Ask if they are all right/);
  const { workers } = await s.api('shifts?id=now');
  const [spell, ...more] = workers.find(w => w.id === 'A').silent;
  assert.ok(!more.length && spell.to > spell.from, 'one time without an answer in the report');
}

// The control room asks. An answer after the alarm still counts.
async function phoneAsked(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'asked', ['A'], 3); // slower, so that everyone sees each step
  const room = await env.page('asked-room');
  await p.go(await link('A'));
  await agree(p);
  await startOnPhone(p);
  await room.go(s.url);
  await room.shows(crewRow('A'));
  await room.click(crewRow('A'));
  await room.says('#head-top', /Their phone cannot tell when they stop moving/);
  await room.says('#check', /^Ask if they are all right/);
  await room.click('#check');
  await p.says('#check-text', /The control room wants to know/);
  await room.says('#head-body', /the control room asked at min \d+ if they are all right\. No answer yet/);
  await room.says(crewRow('A'), /asked, no answer yet/);
  await p.shot('question', { top: false });
  await twice(p, '#check-fine');
  await room.says('#head-body', /They answered that they are fine at/);

  await room.click('#check');
  await p.shows('#check');
  await p.click('#check-unwell');
  await p.says('#sure-title', /^Telling your supervisor in/);
  await room.says('#head-body', /They answered that they feel unwell at.*Symptoms reported/); // nobody pressed anything more
  await s.api('symptoms', { worker_id: 'A', on: false });

  await until(async () => !(await worker('A')).symptoms, 'the report to be withdrawn');
  await room.click('#check');
  await p.shows('#check');
  await p.click('#check-fine'); // once, and never again: that may have been the pocket
  await p.says('#check-title', /^Worker A needs help/, 15000);
  await room.says('#head-body', /Not answering the control room/);
  await p.js('location.reload()'); // the page is opened again, and the question is still there
  await p.shows('#step-strap');
  await p.says('#check-title', /^Worker A needs help/);
  assert.match(await p.text('#check-fine'), /It is me, I am fine/);
  await twice(p, '#check-fine');
  await room.says('#head-body', /They answered that they are fine at/);
  assert.strictEqual((await worker('A')).check.said, 'fine');
}

// Without signal the phone says that nobody knows yet, and the alarm arrives as soon as there is some.
async function phoneUnheard(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'unheard', ['A'], 3);
  await s.api('site', { still_min: 2 });
  await onTheMove(p, await link('A'));
  await until(async () => (await worker('A')).moves === true, 'the phone to feel movement');
  await p.offline(true);
  await p.says('#signal', /NO SIGNAL/);
  await put(p, '__moving', false);
  await p.says('#check-title', /^Worker A needs help/, 20000);
  await p.says('#check-left', /The control room does NOT know yet: there is no signal\. Use the radio/);
  await p.shot('no-signal', { top: false });
  await narrow(p);
  const alerts = (await s.api('state')).alerts.length;
  await p.offline(false);
  await until(async () => (await worker('A')).check?.said === 'silent', 'the alarm to arrive once there is signal');
  assert.strictEqual((await s.api('state')).alerts.length, alerts + 1);
  await p.hides('#check-left');
  await put(p, '__moving', true);
  await sleep(600);
  assert.ok(await p.visible('#check'), 'after the alarm, moving is not enough: somebody has to press a button');
  await twice(p, '#check-fine');
  await until(async () => (await worker('A')).check?.said === 'fine', 'the answer to arrive');
}

// Someone new to the heat: the phone and the control room count their time in it.
async function phoneNew(env) {
  const { s, p, link } = await phoneSetup(env, 'new', ['A']);
  await p.before(LISTEN);
  await s.api('site', { shift_hours: 1, water_min: 10 }); // a fifth of that on the first day: 12 minutes
  await s.api('workers', { worker_id: 'A', acclimatized: false });
  await s.api('env', { zone: 'Stope 1', wb_c: 26, db_c: 33, manual: true });
  await p.go(await link('A'));
  await agree(p);
  await startOnPhone(p);
  await p.says('#heat-text', /^Day 1 in the heat: at most 12 min today, \d+ min so far/);
  await p.says('#drink-text', /^Next cup of water in \d+ min/);
  assert.ok(await p.visible('#heat-bar'));
  const room = await env.page('new-room');
  await room.go(s.url);
  await room.says('#head-top', /New to the heat, day 1: \d+ min of at most 12 min in the heat today\. Keep a close eye on them/);
  await room.says(crewRow('A'), /, Stope 1, new to the heat/);
  await p.says('#lamp-title', /Enough heat for today/, 25000);
  assert.ok(await p.js('window.tones.includes(660)') && !(await p.visible('#dim')));
  await p.says('#watch-note', /Time to drink a cup of water/);
  assert.ok(await p.js('window.tones.includes(587)'));
  assert.ok(!(await p.visible('#today-pace')), 'nothing that contradicts it');
  await p.shot('enough');
  await narrow(p);
  await room.says(crewRow('A'), /enough heat for today/);
  await room.says('#head-body', /Enough heat for today: 1\d min, and 12 min is advised on day 1/);
  await room.shot('enough');
}

// The phone in another language, filled in on the dashboard. The stand-in texts are half as long again as the English,
// as translations often are, so that anything that does not fit shows.
async function phoneLanguage(env) {
  const { s, p, link, worker } = await phoneSetup(env, 'language', ['A']);
  await p.before('window.heatTest.countdownMs = 8000'); // there is a lot to look at meanwhile
  const zz = text => `ZZ ${text}${' zz'.repeat(Math.ceil(text.length / 6))}`;
  const room = await env.page('language-room');
  await room.go(s.url);
  await room.shows(crewRow('A'));
  await room.click('#nav-setup');
  await room.type('#language-name', 'Tshivenda');
  await room.click('#language-add');
  await room.shows('#words');
  assert.match(await room.text('#words-title'), /Heat Watch in Tshivenda/);
  const box = key => `#words [data-key="${key}"]`;
  const stored = () => s.api('words?language=Tshivenda').then(r => r.words, () => ({}));
  await room.type(box('critical.title'), zz(WORDS['critical.title']));
  await room.type(box('mate.title'), 'ZZ'); // leaving the first box has saved it
  await until(async () => (await stored())['critical.title'], 'the first phrase to be saved');
  await room.click('#words-close');
  await room.says('#words-error', /1 phrase not saved/);
  assert.match(await room.text(`${box('mate.title')} + small`), /it must contain \{who\}/);
  await room.shot('dialog', { top: false });
  await room.type(box('mate.title'), 'ZZ {who}');
  await room.key('Escape', 27); // closing without Done keeps what was typed
  await room.hides('#words');
  await until(async () => (await stored())['mate.title'], 'the last phrase to be saved');
  await room.says('#languages', /Tshivenda 2 of \d+ phrases/);

  // Everything at once: a column copied from a spreadsheet.
  await room.click('[data-test="language-edit"]');
  await room.shows('#words');
  assert.strictEqual(await room.prop(box('mate.title'), 'value'), 'ZZ {who}');
  await room.click('#words-copy');
  await room.says('#words-count', /Copied/);
  const english = (await room.js('navigator.clipboard.readText()')).split(/\r?\n/);
  assert.deepStrictEqual(english, Object.values(WORDS));
  await room.js(`(() => { const data = new DataTransfer(); data.setData('text', ${JSON.stringify(`${english.map(zz).join('\r\n')}\r\n`)});
    document.querySelector('#words [data-test="phrase"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); })()`);
  await room.says('#words-count', new RegExp(`^${english.length} of ${english.length} phrases`));
  await room.click('#words-close');
  await room.hides('#words');
  await room.says('#languages', new RegExp(`Tshivenda ${english.length} of ${english.length} phrases`));
  await room.shot('list', { full: true });

  // The control room itself, now that every phrase is filled in. Nobody is on duty yet, so the banner
  // says so, and it must say it in Tshivenda once this screen is set to it.
  await room.click('#nav-overview');
  await room.says('#urgent-action', /^Nobody is on duty$/);
  await room.shows('#screen-language'); // it appears on the next poll, like everything else Set up changes
  await room.choose('#screen-language', 'Tshivenda');
  await room.says('#urgent-action', /^ZZ Nobody is on duty/);
  await room.says('#urgent-text', /^ZZ People appear/);
  await room.shot('control-room', { full: true });
  await room.choose('#screen-language', '');
  await room.says('#urgent-action', /^Nobody is on duty$/);
  await room.click('#nav-setup');

  await p.go(await link('A'));
  await p.shows('#step-agree');
  await p.says('#agree-title', /^Hello Worker A/);
  await p.choose('#language', 'Tshivenda');
  await p.says('#agree-title', /^ZZ Hello Worker A zz/);
  // Nothing may stay English: whatever a person can read starts with the stand-in's mark.
  const leftOver = () => p.js(`[...document.querySelectorAll('main section:not([hidden]) *, dialog[open] *, .phone-top *')].filter(n => n.getClientRects().length
    && [...n.childNodes].some(c => c.nodeType === 3 && /[a-z]{3}/i.test(c.data)) && !/^ZZ |ZZ /.test(n.textContent) && !['me', 'where', 'lamp-english'].includes(n.id)).map(n => n.outerHTML.slice(0, 120))`);
  const check = async where => {
    assert.deepStrictEqual(await leftOver(), [], `still English: ${where}`);
    await narrow(p);
    await p.shot(where, { full: true, top: false });
  };
  await check('1-agree');
  await p.click('#agree');
  await check('2-strap');
  await p.click('#connect');
  await p.says('#strap-status', /ZZ Test strap: 72 beats/);
  await check('3-connected');
  await p.click('#strap-next');
  await check('4-rest');
  await p.click('#rest-start');
  await p.says('#rest-title', /^ZZ Your resting heart rate is 72/);
  await check('5-rested');
  await p.choose('#slept', 1);
  await p.click('#rest-done');
  await check('5-tired');
  await p.click('#sure-yes');
  await p.says('#lamp-title', /^ZZ No warning/);
  assert.strictEqual(await p.text('#lamp-english'), 'No warning');
  assert.match(await p.text('#watch-info'), /ZZ Test strap, battery 64%/);
  await check('6-watch');
  await put(p, '__moving', false);
  await p.says('#check-title', /^ZZ Are you all right/, 9000);
  await check('6-question');
  await p.says('#check-title', /^ZZ Worker A needs help/);
  await check('6-silent');
  await p.click('#check-fine');
  await p.says('#check-text', /^ZZ Press once more/);
  await sleep(700);
  await check('6-again');
  await p.click('#check-fine');
  await p.hides('#check');
  await put(p, '__moving', true);
  await p.says('#lamp-title', /^ZZ No warning/);
  await press(p, '#unwell');
  await check('7-unwell');
  await p.click('#sure-yes');
  await p.says('#lamp-title', /^ZZ STOP\. Get help now/);
  await p.says('#watch-note', /^ZZ Your supervisor has been told/);
  assert.match(await p.text('#lamp-text'), /ZZ Call Rescue 555/);
  await check('8-critical');
  await until(async () => (await worker('A')).symptoms, 'the report to arrive');

  // Taken away again: back to English the next time the page is opened, not in the middle of an emergency.
  await room.click('[data-test="language-remove"]');
  await room.click('#confirm-yes');
  await until(async () => !(await room.count('#languages li')), 'the language to go');
  assert.match(await p.text('#lamp-title'), /^ZZ STOP/);
  await p.js('location.reload()');
  await p.says('#strap-title', /^(You are still on duty|Put on your strap)/);
  assert.ok(!(await p.visible('#language')));
}

// The page for whoever hands out the phones: does this one trust the site, can it do what is needed, and is there signal?
async function prepare({ page, serve }) {
  const s = await serve();
  await s.api('site', { name: 'Shaft 3', phones: true });
  const { network } = await s.api('setup');
  const p = await page('prepare', PHONE);
  await p.before(FAKE_SENSORS);
  await p.before(`window.heatTest = { askMs: 200, moveMs: 900 }; window.__moving = true;
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => ({ release() {} }) } });`);
  await p.go(`${s.base}/check.html`); // this computer's own address counts as trusted
  await p.says('#trust-text', /^Done\. This phone trusts this site/);
  assert.ok(!(await p.visible('#trust')));
  await p.says('#checks', /Movement It feels when its owner stops moving/);
  await p.says('#verdict', /^This phone can be used/);
  await p.click('#noise');
  assert.ok(await p.js('window.__buzz') > 0);
  await p.click('#quiet');
  await p.says('#verdict', /^Not suitable yet: sound/);
  await p.click('#noise');
  await p.click('#loud');
  await p.says('#verdict', /^This phone can be used/);
  await narrow(p);
  await p.says('#reach', /^Connected, \d+ ms/);
  await p.shot('1-good', { full: true });

  // Before it has the certificate, in a browser that cannot use straps, on a phone that feels nothing.
  const q = await page('prepare-not', PHONE);
  await q.before('Object.defineProperty(navigator, "bluetooth", { value: undefined }); window.heatTest = { askMs: 200, moveMs: 300 };');
  await q.send('Security.setIgnoreCertificateErrors', { ignore: true });
  await q.go(`https://127.0.0.1:${network.port}/check.html`);
  await q.says('#trust-text', /does not trust this site yet/);
  assert.ok(await q.visible('#certificate'));
  await q.says('#verdict', /^Not suitable yet: browser/);
  await q.says('#checks', /Open this page in Chrome.*It cannot feel movement/s);
  await narrow(q);
  await q.shot('2-not', { full: true });
  const file = await q.js('fetch("heat-watch.crt").then(async r => [r.status, r.headers.get("content-type"), (await r.arrayBuffer()).byteLength])');
  assert.deepStrictEqual([file[0], file[1], file[2] > 300], [200, 'application/x-x509-ca-cert', true]);

  s.child.kill();
  await p.says('#reach', /^NO SIGNAL here/);
  assert.match(await p.text('#lost'), /^[1-9]\d* of \d+ times without an answer/);
}

// A phone that has the certificate keeps the page: it opens without signal, in the middle of a shift, and goes on alone.
async function phoneKept(env) {
  const { s, p: ordinary, link } = await phoneSetup(env, 'kept-other', ['A']); // that page stays empty
  const { network } = await s.api('setup');
  const own = await new Promise((resolve, reject) => {
    const socket = tls.connect({ host: '127.0.0.1', port: network.port, rejectUnauthorized: false }, () => { resolve(socket.getPeerCertificate(true).raw); socket.destroy(); });
    socket.on('error', reject);
  });
  const key = new crypto.X509Certificate(own).publicKey.export({ type: 'spki', format: 'der' });
  // As if the certificate were installed: a browser of its own, which trusts this key and no other.
  const browser = await Browser.launch([`--ignore-certificate-errors-spki-list=${crypto.createHash('sha256').update(key).digest('base64')}`]);
  try {
    const p = await browser.page('kept', { ...PHONE, shots: ordinary.shots });
    await p.before(FAKE_SENSORS);
    await p.go(await link('A', true));
    await agree(p);
    await startOnPhone(p);
    await p.says('#lamp-title', /No warning/);
    const kept = () => p.js('caches.keys().then(async names => (await Promise.all(names.map(async n => (await (await caches.open(n)).keys()).length))).join())');
    await until(async () => Number(await kept()) > 8, 'the page to be kept on the phone');
    await until(async () => (await s.api('state')).workers[0].frames.length > 12, 'some ordinary minutes');
    s.child.kill();
    await p.says('#signal', /NO SIGNAL/);
    await p.go(`https://127.0.0.1:${network.port}/phone.html`); // the phone went off, or its owner closed the page
    await p.says('#strap-title', /still on duty/);
    await p.shot('1-again');
    await p.click('#connect');
    await p.shows('#strap-next');
    await p.click('#strap-next');
    await p.says('#watch-note', /^No signal\. This phone is checking you by itself/);
    await put(p, '__hr', 172);
    await p.says('#lamp-title', /Stop and cool down|STOP/, 15000);
    await p.shot('2-alone');
    assert.deepStrictEqual(p.errors, []);
    await p.go(`https://127.0.0.1:${network.port}/`).catch(() => {}); // only the worker's page is kept, never the dashboard
    assert.doesNotMatch(await p.text('body'), /Control room/);
  } finally {
    await browser.close();
  }
}

// ================= run them =================

// The longest first, so that none is left to run alone at the end.
// ================= the computer running Heat Watch dies in the middle of a shift =================

// A power cut, a blue screen, or somebody closing the window. The installed copy is started again by its own task
// within a minute, on the same folder and the same port, so that is what happens here. Three things have to hold:
// the phone goes on judging the worker while nobody is listening, nothing the worker has done is lost, and neither
// the phone nor the control room needs a person to touch it to come back.
async function restart(env) {
  const dir = path.join(env.tmp, 'restart-data');
  const { s, p, link, worker } = await phoneSetup(env, 'restart', ['A', 'B'], 1, ['--data', dir]);
  const { port } = new URL(s.base);
  const room = await env.page('restart-room');
  await room.go(s.url);
  await room.shows(crewRow('A'));
  await onTheMove(p, await link('A'));
  await put(p, '__hr', 172);
  const before = await until(async () => {
    const w = await worker('A');
    return w.frames.length > 2 && w;
  }, 'the first readings to reach the computer');

  // The computer stops. Underground a phone cannot tell a dead server from a lost signal, and must not care.
  s.child.kill();
  await room.says('#offline', /CONNECTION LOST\. Everything below is out of date\. Check on workers by radio/);
  assert.match(await room.js('document.title'), /^CONNECTION LOST/);
  await p.says('#watch-note', /No signal\. This phone is checking you by itself\. \d+ min will be sent later/, 9000);
  await p.says('#lamp-title', /Stop and cool down|STOP/, 25000); // judged on the phone, with nobody to ask
  await sleep(6000); // long enough for a real hole: at this speed the shift loses a minute a second
  await until(() => p.js('JSON.parse(localStorage["heat-phone-queue"] ?? "[]").length > 4'),
    'the phone to keep the minutes it could not send');
  await p.shot('phone-alone');
  await room.shot('control-room-lost', { full: true });

  // The task starts it again: the same folder and the same port, so the address in the phone still works.
  const again = await env.serve(['--data', dir, '--port', port, '--speed', '60']);
  assert.strictEqual(again.base, s.base, 'it comes back at the same address');
  const back = await until(async () => {
    const w = (await again.api('state')).workers.find(x => x.id === 'A');
    return w?.frames.length > before.frames.length && w;
  }, 'the kept minutes to arrive by themselves', 30000);
  await room.hides('#offline');
  await p.says('#signal', /Connected/);
  await until(() => p.js('JSON.parse(localStorage["heat-phone-queue"] ?? "[]").length === 0'), 'nothing left to send');

  // Nothing is lost: the crew, the settings, and every minute the worker had already sent.
  assert.deepStrictEqual((await again.api('state')).workers.map(w => w.id), ['A', 'B'], 'the crew list came back');
  assert.match(await room.text('#site-label'), /Shaft 3/);
  for (const id of ['A', 'B']) await room.shows(crewRow(id));
  const { frames } = await until(async () => {
    const h = await again.api('history?worker=A');
    return h.frames.filter(f => f.late).length > 2 && h;
  }, 'the hole in the history to be filled in', 30000);
  const old = before.frames.slice(0, -1); // the last one may still have been in flight
  assert.deepStrictEqual(old.map(f => [f.t, frames.find(n => n.t === f.t)?.level]), old.map(f => [f.t, f.level]),
    'the minutes from before the crash are still there, and say what they said');
  assert.ok(frames.filter(f => f.late && f.hr === 172).length > 2,
    `the minutes kept on the phone were taken in: ${JSON.stringify(frames.map(f => [f.t, f.hr, f.late ?? false]))}`);
  assert.strictEqual(back.duty, 'on', 'the worker is still on duty');
  await room.shot('control-room-back', { full: true });
}

const PARTS = { phoneStart, glance, restart, phoneSignal, phoneAlone, phoneSilent, phoneKept, phoneOther, phoneCheck, phoneAsked, crew, phoneLanguage, phoneUnheard, live, phoneMates, phoneNew, sides, setup, replay, safeguards, papers, shift, roles, prepare, push };
const AT_ONCE = Math.max(3, Math.min(10, os.availableParallelism() >> 1)); // more would make a slow page look like a broken one

async function main(argv) {
  const at = argv.indexOf('--shots');
  const shots = at >= 0 ? path.resolve(argv.splice(at, 2)[1]) : null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const wanted = argv.length ? [...argv] : Object.keys(PARTS);
  const browser = await Browser.launch();
  const servers = [];
  const began = Date.now();
  const run = async name => {
    const started = Date.now(), tmp = path.join(browser.tmp, name);
    fs.mkdirSync(tmp);
    const pages = [];
    const env = {
      tmp,
      page: async (label, options) => {
        const p = await browser.page(label, { ...options, shots });
        pages.push(p);
        return p;
      },
      // Phones are kept on this computer's own address, so Windows does not ask about its firewall.
      serve: async (args = []) => {
        const dir = args.includes('--data') ? args[args.indexOf('--data') + 1] : path.join(tmp, `data${servers.length}`);
        // The caller's own options come first: server.js reads the first --name it finds, so these win over the defaults.
        const child = spawn(process.execPath, [path.join(root, 'server.js'), ...args, '--port', '0', '--phone-port', '0', '--phone-host', '127.0.0.1', '--data', dir],
          { env: { ...process.env, HEAT_TOKEN: TOKEN } });
        servers.push(child);
        let output = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { output += d; });
        const url = await until(() => output.match(/http:\/\/\S+/)?.[0], 'server').catch(e => { throw new Error(`${e.message}: ${output}`); });
        const base = new URL(url).origin;
        const api = async (action, body) => {
          const res = await fetch(`${base}/api/${action}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${TOKEN}` }, body: body && JSON.stringify(body) });
          const data = await res.json();
          if (!res.ok) throw new Error(`${action}: ${JSON.stringify(data)}`);
          return data;
        };
        return { child, url, base, api, file: file => fs.readFileSync(path.join(dir, file), 'utf8') };
      },
    };
    try {
      await PARTS[name](env);
      for (const p of pages) assert.deepStrictEqual(p.errors, [], `page errors in ${p.name}`);
      console.log(`PASS ${name} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
      return true;
    } catch (e) {
      console.log(`FAIL ${name}: ${e.message.split('\n').slice(0, 12).join('\n')}\n${e.stack.split('\n').filter(l => /e2e\.js/.test(l)).slice(0, 3).join('\n')}`);
      for (const p of pages) if (p.errors.length) console.log(`  page errors in ${p.name}: ${p.errors.join(' | ')}`);
      for (const p of pages) await p.shot('FAILED', { top: false }).catch(() => {});
      return false;
    }
  };
  try {
    const results = [], next = async () => { while (wanted.length) results.push(await run(wanted.shift())); };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    let ok = results.every(Boolean);
    if (ok && !argv.length) {
      const missed = [...browser.found].filter(k => !browser.used.has(k));
      ok = !missed.length;
      console.log(ok ? `PASS all ${browser.found.size} kinds of control were used` : `FAIL never used: ${missed.join(', ')}`);
    }
    console.log(`${((Date.now() - began) / 1000).toFixed(0)} s, ${AT_ONCE} parts at a time`);
    if (!ok) process.exitCode = 1;
  } finally {
    servers.forEach(s => s.kill());
    await browser.close();
  }
}

main(process.argv.slice(2)).catch(e => { console.error('FAIL', e.message); process.exitCode = 1; });
