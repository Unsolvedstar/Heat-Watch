// Browser test of every control, in headless Edge or Chrome. Needs Node 20.10+.
// Usage: node --experimental-websocket scripts/e2e.js [screenshot-folder]
'use strict';
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { hashToken } = require('../server.js');

const root = path.join(__dirname, '..');
const shots = process.argv[2];
const BROWSERS = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].filter(p => p && fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// Every control must be exercised. Repeated ones (one per worker or alert) count by kind.
const KIND = `n => n.id || (n.dataset.view && 'view') || (n.dataset.range && 'range:' + n.dataset.range)
  || (n.dataset.alerts && 'alerts:' + n.dataset.alerts) || n.dataset.test || (n.tagName === 'SUMMARY' && 'summary')
  || ('unnamed ' + n.tagName + ' ' + n.textContent.slice(0, 30))`;

async function main() {
  assert.ok(BROWSERS.length, 'No browser found: set BROWSER to its path.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-e2e-'));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads);
  const browser = spawn(BROWSERS[0], ['--headless=new', '--disable-gpu', '--remote-debugging-port=0',
    '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${tmp}/profile`, 'about:blank'], { stdio: 'ignore' });
  const servers = [];
  const found = new Set();
  const used = new Set();
  let step = 'start';
  try {
    const portFile = `${tmp}/profile/DevToolsActivePort`;
    const port = await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0], 'browser');
    const target = await until(async () =>
      (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'), 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0;
    const waiting = new Map();
    const errors = [];
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id) waiting.get(msg.id)(msg);
      else if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description);
      else if (msg.method === 'Log.entryAdded' && /Content Security/.test(msg.params.entry.text)) errors.push(msg.params.entry.text);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      waiting.set(++id, m => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
    const js = async expression => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception.description);
      return r.result.value;
    };
    const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
    const inventory = async () => {
      const kinds = await js(`[...document.querySelectorAll('button, input, select, summary')].map(${KIND})`);
      kinds.forEach(k => found.add(k));
    };
    const mark = async selector => {
      await inventory();
      used.add(await js(`(${KIND})(${q(selector)})`));
    };
    // Real mouse events: a covered, hidden, disabled or off-screen control fails the test.
    const click = async selector => {
      const at = await js(`(() => { const n = ${q(selector)};
        if (!n) return 'missing';
        n.scrollIntoView({ block: 'center', inline: 'center' });
        const r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        if (!r.width) return 'invisible';
        if (n.disabled) return 'disabled';
        const top = document.elementFromPoint(x, y);
        if (!n.contains(top)) return 'covered by ' + (top && top.outerHTML.slice(0, 80));
        return { x, y }; })()`);
      assert.ok(typeof at === 'object', `cannot click ${selector}: ${at}`);
      await mark(selector);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      }
    };
    const type = async (selector, value) => {
      await click(selector);
      await js(`${q(selector)}.select()`);
      if (value) await send('Input.insertText', { text: value });
      else await key('Backspace', 8);
    };
    const key = async (name, code) => {
      for (const t of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type: t, key: name, code: name, windowsVirtualKeyCode: code });
      }
    };
    // Native drop-downs and range sliders are set by value, then fire the same events a person would.
    const choose = async (selector, value) => {
      await mark(selector);
      await js(`(() => { const n = ${q(selector)}; n.value = ${JSON.stringify(String(value))};
        n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    };
    const text = selector => js(`${q(selector)}?.textContent ?? ''`);
    const count = selector => js(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
    const visible = selector => js(`Boolean(${q(selector)}?.getClientRects().length)`);
    const attr = (selector, name) => js(`${q(selector)}.getAttribute('${name}')`);
    const minute = async () => Number(await text('#clock'));
    const size = (width, height) => send('Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor: 1, mobile: false });
    const shot = async name => {
      if (!shots) return;
      await js('window.scrollTo(0, 0); document.querySelector("#toast")?.setAttribute("hidden", "")');
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shots, name), Buffer.from(data, 'base64'));
    };
    const downloaded = async name => {
      const file = path.join(downloads, name);
      await until(() => fs.existsSync(file) && fs.statSync(file).size, `download ${name}`);
      const content = fs.readFileSync(file, 'utf8');
      fs.rmSync(file);
      return content;
    };
    const upload = async file => {
      const { root: doc } = await send('DOM.getDocument');
      const { nodeId } = await send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#csv' });
      await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    };
    const pass = name => console.log(`PASS ${name}`);

    await send('Runtime.enable');
    await send('Log.enable');
    await send('Page.enable');
    await send('DOM.enable');
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await size(1366, 860);

    // ================= replay mode, opened as a file =================
    step = 'replay load';
    await send('Page.navigate', { url: pathToFileURL(path.join(root, 'index.html')).href });
    await until(async () => (await count('#crew li')) === 6, 'six simulated workers');
    await shot('overview.png');

    step = 'theme';
    for (const expected of ['light', 'dark', 'system']) {
      await click('#theme');
      assert.strictEqual(await text('#theme'), `Theme: ${expected}`);
      if (expected === 'dark') await shot('dark.png');
    }
    pass('theme cycles system, light, dark');

    step = 'transport';
    const t0 = await minute();
    await click('#back');
    assert.strictEqual(await minute(), t0 - 1);
    await click('#fwd');
    assert.strictEqual(await minute(), t0);
    await choose('#speed', 60);
    await click('#play');
    assert.strictEqual(await text('#play'), 'Pause');
    await until(async () => (await minute()) > t0 + 5, 'playback');
    await choose('#speed', 1000);
    assert.strictEqual(await text('#play'), 'Pause', 'changing speed keeps playing');
    await click('#play');
    const paused = await minute();
    await sleep(1200);
    assert.strictEqual(await minute(), paused);
    await choose('#scrub', 0);
    assert.strictEqual(await js('document.querySelector("#back").disabled'), true);
    await choose('#scrub', 239);
    assert.strictEqual(await js('document.querySelector("#fwd").disabled'), true);
    await click('#play'); // restarts from the beginning at the end
    await until(async () => (await minute()) < 20, 'restart');
    await click('#play');
    await choose('#scrub', 190);
    pass('timeline: back, forward, play, pause, speed, scrubber, restart');

    step = 'kpi filters';
    const total = await js('[...document.querySelectorAll("#kpis b")].reduce((s, b) => s + Number(b.textContent), 0)');
    assert.strictEqual(total, 6);
    for (const level of ['critical', 'high', 'nodata', 'caution', 'normal']) {
      const n = Number(await text(`[data-level="${level}"] b`));
      await click(`[data-level="${level}"]`);
      assert.strictEqual(await count('#crew li'), n, `filter ${level}`);
      assert.strictEqual(await visible('#crew-empty'), n === 0);
      await click(`[data-level="${level}"]`);
      assert.strictEqual(await count('#crew li'), 6);
    }
    pass('every status tile filters and unfilters');

    step = 'search and zone';
    await type('#search', 'winch');
    assert.strictEqual(await count('#crew li'), 1);
    await type('#search', 'zzz');
    assert.ok(await visible('#crew-empty'));
    await click('#clear');
    assert.strictEqual(await count('#crew li'), 6);
    await choose('#zone', 'Stope 4');
    assert.strictEqual(await count('#crew li'), 2);
    await click('#clear');
    assert.strictEqual(await js('document.querySelector("#zone").value'), '');
    pass('search, zone and clear');

    step = 'selection';
    for (const w of ['W-101', 'W-102', 'W-103', 'W-104', 'W-105', 'W-106']) {
      for (const sel of [`#crew li[data-key="${w}"] button`, `#runway li[data-key="${w}"] button`, `#zones button[data-id="${w}"]`]) {
        await click(w === 'W-101' ? '#crew li[data-key="W-102"] button' : '#crew li[data-key="W-101"] button');
        await click(sel);
        assert.match(await text('#head-body h2'), new RegExp(`^${w}`), sel);
      }
    }
    pass('crew list, heat runway and section lamps select all six workers');

    step = 'charts';
    await click('#crew li[data-key="W-101"] button');
    for (const range of ['30', '720', '90']) {
      await click(`[data-range="${range}"]`);
      assert.strictEqual(await attr(`[data-range="${range}"]`, 'aria-pressed'), 'true');
      assert.strictEqual(await count('#charts .chart svg'), 5);
    }
    await js('document.querySelector(\'[data-chart="hr"] svg\').scrollIntoView({block:"center"})');
    const at = await js(`(() => { const r = document.querySelector('[data-chart="hr"] svg').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    assert.match(await text('[data-chart="hr"] .tip'), /min \d+: \d+/);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    await js('document.querySelector(\'[data-chart="core"] svg\').focus()');
    await key('ArrowLeft', 37);
    assert.match(await text('[data-chart="core"] .tip'), /min 189/);
    await key('ArrowRight', 39);
    await key('ArrowRight', 39);
    assert.match(await text('[data-chart="core"] .tip'), /forecast/);
    await click('#table summary');
    assert.strictEqual(await js('document.querySelector("#table").open'), true);
    assert.ok(await count('#table tbody tr') > 10);
    await click('#table summary');
    assert.strictEqual(await js('document.querySelector("#table").open'), false);
    pass('chart windows, hover and keyboard tooltips, data table');

    step = 'symptoms';
    await click('#crew li[data-key="W-103"] button');
    await click('#symptoms');
    assert.match(await text('#head-body'), /Symptoms reported/);
    assert.match(await text('#actions'), /Stop work now/);
    await click('#symptoms');
    assert.ok(await visible('#confirm'));
    await click('#confirm-no');
    assert.match(await text('#head-body'), /Symptoms reported/);
    await click('#symptoms');
    await key('Escape', 27);
    assert.ok(!(await visible('#confirm')));
    assert.match(await text('#head-body'), /Symptoms reported/);
    await click('#symptoms');
    await click('#confirm-yes');
    assert.doesNotMatch(await text('#head-body'), /Symptoms reported/);
    pass('report symptoms; withdraw needs confirmation (keep, Escape, withdraw)');

    step = 'priority strip';
    await choose('#scrub', 200);
    assert.match(await text('#urgent-action'), /W-101 Critical.*Stop work now/);
    assert.ok(await js('document.querySelector("#urgent").getBoundingClientRect().bottom < 400'), 'action is above the fold');
    await click('#crew li[data-key="W-103"] button');
    await click('#urgent-open');
    assert.match(await text('#head-body h2'), /^W-101/);
    await choose('#scrub', 190);
    pass('priority strip names the action and opens the worker');

    step = 'alerts';
    assert.ok(await visible('#urgent'));
    await click('#urgent-go');
    assert.strictEqual(await text('#view-title'), 'Alerts');
    const open = await count('#alert-list li');
    assert.ok(open > 0);
    await click('#alert-list [data-test="ack"]');
    assert.match(await text('#who-error'), /Enter your name/);
    assert.strictEqual(await count('#alert-list li'), open);
    await type('#who', 'Test Supervisor');
    await click('#alert-list [data-test="ack"]');
    assert.strictEqual(await count('#alert-list li'), open - 1);
    await click('[data-alerts="done"]');
    assert.match(await text('#alert-list'), /Acknowledged by Test Supervisor/);
    await click('[data-alerts="all"]');
    assert.strictEqual(await count('#alert-list li'), open);
    await click('[data-alerts="open"]');
    await click('#export');
    assert.match(await downloaded('alert-log.csv'), /"Test Supervisor"/);
    await shot('alerts.png');
    await click('#alert-list [data-test="alert-open"]');
    assert.strictEqual(await text('#view-title'), 'Control room');
    pass('alerts: banner, name required, acknowledge, three filters, export, open worker');

    step = 'data view';
    await click('#nav-data');
    assert.ok(!(await visible('#timeline')));
    await shot('data.png');
    await click('#template');
    assert.match(await downloaded('heat-template.csv'), /worker_id,zone/);
    await js('window.__picked = 0; document.querySelector("#csv").addEventListener("click", e => { window.__picked++; e.preventDefault(); }, { once: true })');
    await click('#csv-button');
    assert.strictEqual(await js('window.__picked'), 1, 'button opens the file picker');
    await mark('#csv');
    await upload(path.join(root, 'examples', 'sample.csv'));
    await until(async () => /DEMO-1/.test(await text('#crew')), 'CSV replay');
    assert.strictEqual(await text('#mode'), 'CSV replay');
    await click('#nav-data');
    fs.writeFileSync(`${tmp}/bad.csv`, 'worker_id,minute\nA,0\n');
    await upload(path.join(tmp, 'bad.csv'));
    await until(async () => /missing the "hr_bpm"/.test(await text('#error-text')), 'CSV error');
    await click('#error-close');
    assert.ok(!(await visible('#error')));
    await js(`(() => { const dt = new DataTransfer();
      dt.items.add(new File(['worker_id,minute,hr_bpm\\nDROPPED,0,80'], 'drop.csv'));
      document.querySelector('#drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
    await until(async () => /DROPPED/.test(await text('#crew')), 'dropped file');
    await click('#nav-data');
    await click('#demo');
    assert.strictEqual(await count('#crew li'), 6);
    await click('#nav-alerts');
    await click('#nav-overview');
    pass('data view: navigation, template, file picker, upload, bad file, drag and drop, reload');

    step = 'large crew';
    const rows = ['worker_id,zone,minute,hr_bpm'];
    for (let i = 0; i < 30; i++) rows.push(`BIG-${i},Level 9,0,${i === 29 ? '' : 80}`);
    fs.writeFileSync(`${tmp}/big.csv`, rows.join('\n'));
    await click('#nav-data');
    await upload(path.join(tmp, 'big.csv'));
    await until(async () => /BIG-/.test(await text('#crew')), 'large crew');
    assert.strictEqual(await count('#runway li'), 8);
    assert.match(await text('#runway li:first-child'), /BIG-29/, 'the worker with no data is never hidden');
    assert.strictEqual(await count('#zones .lamps button'), 12);
    await click('#runway-more');
    assert.strictEqual(await count('#runway li'), 30);
    await click('#runway-more');
    assert.strictEqual(await count('#runway li'), 8);
    await click('#zones [data-test="zone-more"]');
    assert.strictEqual(await js('document.querySelector("#zone").value'), 'Level 9');
    await click('#nav-data');
    await click('#demo');
    pass('large crew: runway and lamps are capped, show all, show zone');

    step = 'layout';
    for (const [width, height] of [[1366, 860], [900, 800], [390, 840]]) {
      await size(width, height);
      for (const view of ['overview', 'alerts', 'data']) {
        await click(`#nav-${view}`);
        const wide = await js('document.documentElement.scrollWidth');
        assert.ok(wide <= width, `${view} at ${width}px scrolls sideways (${wide}px)`);
      }
      await click('#nav-overview');
    }
    await shot('phone.png');
    await size(1366, 860);
    pass('no sideways scrolling at desktop, tablet and phone widths');

    // ================= live mode, shared token =================
    const serve = async (args, env = {}) => {
      const child = spawn(process.execPath, [path.join(root, 'server.js'), '--port', '0', ...args],
        { env: { ...process.env, ...env } });
      servers.push(child);
      let output = '';
      child.stdout.on('data', d => { output += d; });
      const url = await until(() => output.match(/http:\/\/\S+/)?.[0], 'server');
      return { child, url };
    };

    step = 'live';
    const demo = await serve(['--demo', '--data', `${tmp}/data`, '--speed', '600'], { HEAT_TOKEN: 'e2e-token' });
    await send('Page.navigate', { url: demo.url });
    await until(async () => (await count('#crew li')) === 6, 'live workers');
    assert.strictEqual(await js('location.hash'), '', 'token removed from the address bar');
    assert.strictEqual(await text('#mode'), 'Live monitoring');
    assert.ok(!(await visible('#play')));
    await click('#sound');
    assert.strictEqual(await text('#sound'), 'Alarm sound: on');
    await click('#sound');
    assert.strictEqual(await text('#sound'), 'Alarm sound: off');
    await until(async () => (await minute()) > 185, 'live shift', 40000);
    await shot('live.png');

    // A tooltip must survive the once-a-second refresh.
    await js('document.querySelector(\'[data-chart="hr"] svg\').scrollIntoView({block:"center"})');
    const hov = await js(`(() => { const r = document.querySelector('[data-chart="hr"] svg').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hov });
    const before = await minute();
    await until(async () => (await minute()) > before + 3, 'refresh');
    assert.ok(await visible('[data-chart="hr"] .tip'), 'tooltip survives refresh');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });

    const past = (await minute()) - 40;
    await choose('#scrub', past);
    assert.match(await text('#source'), /past/);
    await sleep(600);
    assert.strictEqual(await minute(), past, 'stays put while viewing the past');
    await click('#golive');
    assert.ok(!(await visible('#golive')));

    // The first load is trimmed; "Whole shift" fetches the rest.
    const firstLabel = () => js('document.querySelector(\'[data-chart="hr"] svg text:nth-of-type(5)\').textContent');
    assert.notStrictEqual(await firstLabel(), '0 min');
    await click('[data-range="720"]');
    await until(async () => (await firstLabel()) === '0 min', 'whole shift history');
    await click('[data-range="90"]');
    await click('#nav-data');
    assert.match(await text('#approval'), /Not medically approved/);
    assert.ok(await visible('#bridge-link'));
    assert.ok(!(await visible('#replay-data')));
    await click('#nav-overview');

    await click('#crew li[data-key="W-103"] button');
    await click('#symptoms');
    await until(async () => /Symptoms reported/.test(await text('#head-body')), 'live report');
    await click('#symptoms');
    await click('#confirm-yes');
    await until(async () => (await text('#symptoms')).startsWith('Report symptoms'), 'live withdrawal');
    await click('#nav-alerts');
    await type('#who', 'Live Sup');
    const first = await js('document.querySelector("#alert-list li").dataset.key');
    await click(`#alert-list li[data-key="${first}"] [data-test="ack"]`);
    await until(async () => (await count(`#alert-list li[data-key="${first}"]`)) === 0, 'live acknowledgement');
    assert.match(fs.readFileSync(`${tmp}/data/demo.jsonl`, 'utf8'), /"type":"ack".*"by":"Live Sup"/);
    await click('#nav-overview');
    demo.child.kill();
    await until(() => visible('#offline'), 'connection-lost banner');
    assert.match(await text('#offline'), /CONNECTION LOST/);
    pass('live: sound, tooltip across refresh, history and return, symptoms, acknowledge, connection lost');

    // ================= live mode, named users and roles =================
    step = 'roles';
    const users = `${tmp}/users.json`;
    fs.writeFileSync(users, JSON.stringify(['supervisor', 'viewer', 'device']
      .map(role => ({ name: `Test ${role}`, role, tokenHash: hashToken(`tok-${role}`) }))));
    const secured = await serve(['--users', users, '--data', `${tmp}/data2`, '--speed', '600',
      '--roster', path.join(root, 'examples', 'roster.json')]);
    await send('Page.navigate', { url: secured.url });
    await until(() => visible('#signin-form'), 'sign-in screen');
    const signIn = async token => {
      await type('#token-input', token);
      await click('#signin-submit');
    };
    await signIn('wrong');
    await until(async () => /not accepted/.test(await text('#signin-error')), 'bad token message');
    await shot('signin.png');
    await signIn('tok-device');
    await until(async () => /sensors/.test(await text('#signin-error')), 'device refused');
    await signIn('tok-viewer');
    await until(async () => (await count('#crew li')) === 2, 'viewer dashboard');
    assert.match(await text('#user'), /Test viewer \(viewer\)/);
    assert.strictEqual(await js('document.querySelector("#symptoms").disabled'), true);
    await click('#signout');
    await until(() => visible('#signin-form'), 'signed out');
    await signIn('tok-supervisor');
    await until(async () => (await count('#crew li')) === 2, 'supervisor dashboard');
    await click('#symptoms');
    await until(async () => /Symptoms reported/.test(await text('#head-body')), 'supervisor report');
    await click('#nav-alerts');
    assert.ok(!(await visible('#who')), 'signed-in users are not asked for a name');
    await click('#alert-list [data-test="ack"]');
    await click('[data-alerts="done"]');
    await until(async () => /Acknowledged by Test supervisor/.test(await text('#alert-list')), 'named ack');
    await click('#signout');
    await until(() => visible('#signin-form'), 'signed out again');
    pass('sign in: wrong token, sensor token, viewer is read-only, supervisor acts under own name, sign out');

    // ================= approved thresholds and a failing backup =================
    step = 'thresholds';
    fs.writeFileSync(`${tmp}/limits.json`, JSON.stringify({ approvedBy: 'Dr Browser', approvedOn: '2027-01-01',
      thresholds: { coreCritical: 38.2, psiCritical: 7 } }));
    const strict = await serve(['--demo', '--data', `${tmp}/data3`, '--mirror', `${tmp}/mirror3`,
      '--thresholds', `${tmp}/limits.json`, '--speed', '600'], { HEAT_TOKEN: 'e2e-token' });
    await send('Page.navigate', { url: strict.url });
    await until(async () => (await count('#crew li')) === 6, 'strict server');
    assert.match(await text('#runway-title'), /before 38\.2/);
    assert.match(await text('#tiles'), /To 38\.2/);
    await click('#nav-data');
    assert.match(await text('#approval'), /approved by Dr Browser/);
    assert.ok(!(await visible('#problems')));
    fs.rmSync(`${tmp}/mirror3`, { recursive: true, force: true });
    await until(async () => /backup copy/.test(await text('#problems')) && visible('#problems'), 'backup warning');
    strict.child.kill();
    pass('approved thresholds reach every label; a failing backup raises a banner');

    step = 'bridge as file';
    await send('Page.navigate', { url: pathToFileURL(path.join(root, 'bridge.html')).href });
    await until(async () => /only works when opened from the running server/.test(await text('#bridge-status')), 'notice');
    assert.strictEqual(await js('document.querySelector("#connect").disabled'), true);
    pass('bridge opened as a file explains itself');

    // ================= Bluetooth bridge, with a stand-in strap =================
    step = 'bridge';
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      const ch = new EventTarget();
      ch.startNotifications = async () => { window.__beat = setInterval(() => {
        ch.value = new DataView(new Uint8Array([0x16, window.__contact === false ? 0 : 96, 0x80, 0x02]).buffer);
        if (window.__contact === false) ch.value.setUint8(0, 0x14);
        ch.dispatchEvent(new Event('characteristicvaluechanged')); }, 100); };
      const gatt = { connected: true,
        connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }),
        disconnect: () => { gatt.connected = false; clearInterval(window.__beat); } };
      const device = Object.assign(new EventTarget(), { name: 'Test strap', gatt });
      Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => device } });` });
    await send('Page.navigate', { url: new URL('bridge.html?every=400', secured.url).href });
    const ready = () => until(() => js('document.readyState === "complete" && Boolean(window.HeatBle)'), 'bridge page');
    await ready();
    await type('#worker', 'W-201');
    await type('#device-token', 'tok-viewer');
    await click('#connect');
    await until(async () => /NOT SENT.*viewer role/.test(await text('#bridge-status')), 'viewer token refused');
    await click('#disconnect');
    assert.match(await text('#bridge-status'), /Disconnected/);
    await js('delete window.HeatBle; location.reload()');
    await sleep(200);
    await ready();
    await type('#worker', 'W-201');
    await type('#device-token', 'tok-device');
    await click('#connect');
    await until(async () => /Sending W-201/.test(await text('#bridge-status')), 'samples sent');
    await shot('bridge.png');
    await until(() => fs.readFileSync(`${tmp}/data2/shift.jsonl`, 'utf8').includes('"hr":96'), 'sample journalled');
    await js('window.__contact = false');
    await until(async () => /No skin contact/.test(await text('#bridge-reading')), 'contact warning');
    await click('#disconnect');
    const audit = fs.readFileSync(`${tmp}/data2/audit.jsonl`, 'utf8');
    assert.match(audit, /"action":"ack"/);
    assert.match(audit, /"action":"denied"/);
    pass('sensor bridge: refused token, sends readings, contact warning, disconnect; actions audited');

    step = 'coverage';
    const missed = [...found].filter(k => !used.has(k));
    assert.deepStrictEqual(missed, [], 'controls never exercised');
    pass(`all ${found.size} kinds of control were exercised`);
    assert.deepStrictEqual(errors, [], 'page errors');
    pass('no page errors');
    ws.close();
  } catch (e) {
    e.message = `[${step}] ${e.message}`;
    throw e;
  } finally {
    servers.forEach(s => s.kill());
    browser.kill();
    await sleep(500);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* browser may still hold files */ }
  }
}

main().catch(e => { console.error('FAIL', e.message); process.exitCode = 1; });
