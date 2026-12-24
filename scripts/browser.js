// One headless Edge or Chrome with separate, isolated windows, driven over the DevTools protocol.
// Used by scripts/e2e.js. Needs Node 20.10+ with --experimental-websocket.
'use strict';
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROGRAMS = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].filter(p => p && fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// Every control must be exercised. Repeated ones (one per worker, alert or choice) count by kind.
const KIND = `n => n.id || ['range', 'alerts', 'right', 'pane', 'days', 'day', 'side', 'paper', 'themeName', 'role'].filter(k => n.dataset[k]).map(k => k + ':' + n.dataset[k])[0]
  || ['answer', 'pretend', 'more'].find(k => n.dataset[k]) || n.dataset.test || (n.tagName === 'SUMMARY' && 'summary')
  || ('unnamed ' + n.tagName + ' ' + n.textContent.slice(0, 30))`;

class Browser {
  static async launch(flags = []) {
    assert.ok(PROGRAMS.length, 'No browser found: set BROWSER to its path.');
    const b = new Browser();
    b.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-e2e-'));
    b.process = spawn(PROGRAMS[0], ['--headless=new', '--disable-gpu', '--remote-debugging-port=0', '--no-first-run',
      '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', `--user-data-dir=${b.tmp}/profile`, ...flags, 'about:blank'], { stdio: 'ignore' });
    const file = `${b.tmp}/profile/DevToolsActivePort`;
    const [port, address] = await until(() => {
      const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
      return lines.length > 1 && lines;
    }, 'browser');
    b.ws = new WebSocket(`ws://127.0.0.1:${port}${address}`);
    await new Promise((resolve, reject) => { b.ws.onopen = resolve; b.ws.onerror = reject; });
    b.count = 0;
    b.waiting = new Map();
    b.pages = new Map();
    b.found = new Set();
    b.used = new Set();
    b.ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id) b.waiting.get(msg.id)?.(msg);
      else b.pages.get(msg.sessionId)?.event(msg.method, msg.params);
    };
    return b;
  }

  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.count;
      this.waiting.set(id, m => {
        this.waiting.delete(id);
        if (m.error) reject(new Error(`${method}: ${m.error.message}`));
        else resolve(m.result);
      });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  // name labels its screenshots and errors. Every page has its own storage, like a different device.
  async page(name, { width = 1366, height = 860, scale = 1, shots = null } = {}) {
    const { browserContextId } = await this.send('Target.createBrowserContext');
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const p = new Page(this, name, sessionId, shots);
    this.pages.set(sessionId, p);
    p.downloads = path.join(this.tmp, `downloads-${this.pages.size}`);
    fs.mkdirSync(p.downloads);
    for (const domain of ['Runtime', 'Log', 'Page', 'DOM', 'Network']) await p.send(`${domain}.enable`);
    await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await this.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: p.downloads, browserContextId });
    await this.send('Browser.grantPermissions', { browserContextId, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await p.size(width, height, scale);
    return p;
  }

  async close() {
    this.ws?.close();
    this.process.kill();
    await sleep(400);
    try { fs.rmSync(this.tmp, { recursive: true, force: true }); } catch { /* the browser may still hold files */ }
  }
}

// "#frame >>> #button" means a button in the page inside that frame.
function find(selector, all = false) {
  const parts = selector.split(' >>> ').map(s => JSON.stringify(s)), last = parts.pop();
  return `${['document', ...parts.map(s => `querySelector(${s})?.contentDocument`)].join('?.')}?.querySelector${all ? 'All' : ''}(${last})`;
}
const q = selector => find(selector);

class Page {
  constructor(browser, name, sessionId, shots) {
    Object.assign(this, { browser, name, sessionId, shots, errors: [] });
  }

  send(method, params) { return this.browser.send(method, params, this.sessionId); }

  event(method, params) {
    if (method === 'Runtime.exceptionThrown') this.errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    else if (method === 'Log.entryAdded' && /Content Security/.test(params.entry.text)) this.errors.push(params.entry.text);
    else if (method === 'Page.javascriptDialogOpening') this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  }

  async js(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description} in ${expression.slice(0, 120)}`);
    return r.result.value;
  }

  // Runs before the page's own scripts on every later load.
  before(source) { return this.send('Page.addScriptToEvaluateOnNewDocument', { source }); }
  async go(url) {
    await this.send('Page.navigate', { url });
    await until(() => this.js('document.readyState === "complete"').catch(() => false), url);
  }
  offline(offline) { return this.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); }

  async inventory() {
    const kinds = await this.js(`[document, ...[...document.querySelectorAll('iframe')].map(f => f.contentDocument).filter(Boolean)]
      .flatMap(d => [...d.querySelectorAll('button, input, select, textarea, summary')]).map(${KIND})`);
    kinds.forEach(k => this.browser.found.add(k));
  }
  async mark(selector) {
    await this.inventory();
    this.browser.used.add(await this.js(`(${KIND})(${q(selector)})`));
  }

  // Real mouse events: a covered, hidden, disabled or off-screen control fails the test.
  // Shift minutes last a second or less here, so a control may move just before the press, or before it is let go. If that
  // did nothing, look again.
  async click(selector, tries = 3) {
    const at = await this.js(`(() => { const n = ${q(selector)};
      if (!n) return 'missing';
      const frame = n.ownerDocument.defaultView.frameElement;
      frame?.scrollIntoView({ block: 'center', inline: 'center' });
      n.scrollIntoView({ block: 'center', inline: 'center' });
      const r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (!r.width) return 'invisible';
      if (n.disabled) return 'disabled';
      const top = n.ownerDocument.elementFromPoint(x, y);
      if (!n.contains(top)) return 'covered by ' + (top && top.outerHTML.slice(0, 80));
      if (!frame) return { x, y };
      const f = frame.getBoundingClientRect(), at = { x: f.x + frame.clientLeft + x, y: f.y + frame.clientTop + y };
      return document.elementFromPoint(at.x, at.y) === frame ? at : 'outside its frame'; })()`);
    assert.ok(typeof at === 'object', `cannot click ${selector}: ${at}`);
    await this.mark(selector);
    await this.js(`(() => { const n = () => ${q(selector)}, w = n().ownerDocument.defaultView; window.__missed = { on: 'nothing' };
      w.addEventListener('mousedown', e => {
        window.__missed = n()?.contains(e.target) ? { on: 'it, but it moved before the button was let go' }
          : { on: e.target.outerHTML?.slice(0, 80) ?? 'the page', control: Boolean(e.target.closest?.('button, a, input, select, textarea, summary')) };
      }, { capture: true, once: true });
      w.addEventListener('click', e => { if (n()?.contains(e.target)) window.__missed = null; }, { capture: true, once: true }); })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    }
    const missed = await this.js('window.__missed').catch(() => null); // the click may have left the page
    if (missed && !missed.control && tries > 1) return this.click(selector, tries - 1);
    assert.ok(!missed, `the click on ${selector} landed on ${missed?.on}`);
  }
  async hover(selector) {
    const at = await this.js(`(() => { const n = ${q(selector)}; n.scrollIntoView({ block: 'center' });
      const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  }
  leave() { return this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }); }
  async key(name, code) {
    for (const type of ['keyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
  }
  async type(selector, value) {
    await this.click(selector);
    await this.js(`${q(selector)}.select()`);
    if (value) await this.send('Input.insertText', { text: value });
    else await this.key('Backspace', 8);
  }
  // Native drop-downs and sliders are set by value, then fire the same events a person would.
  async choose(selector, value) {
    await this.mark(selector);
    await this.js(`(() => { const n = ${q(selector)}; n.value = ${JSON.stringify(String(value))};
      n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  }
  async upload(selector, file) {
    const { root } = await this.send('DOM.getDocument');
    const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    await this.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  }

  text(selector) { return this.js(`${q(selector)}?.textContent ?? ''`); }
  count(selector) { return this.js(`${find(selector, true)}?.length ?? 0`); }
  visible(selector) { return this.js(`Boolean(${q(selector)}?.getClientRects().length)`); }
  attr(selector, name) { return this.js(`${q(selector)}.getAttribute('${name}')`); }
  prop(selector, name) { return this.js(`${q(selector)}.${name}`); }
  // Waits until the text matches; the failure shows what it said instead.
  async says(selector, pattern, ms) {
    let last = '';
    await until(async () => pattern.test(last = await this.text(selector)), `${selector} to say ${pattern}`, ms)
      .catch(e => { throw new Error(`${e.message}; it said "${last.slice(0, 200)}"`); });
    return last;
  }
  shows(selector, ms) { return until(() => this.visible(selector), `${selector} to show`, ms); }
  hides(selector, ms) { return until(async () => !(await this.visible(selector)), `${selector} to go`, ms); }

  size(width, height, scale = 1) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  }
  async shot(label, { full = false, top = true } = {}) {
    if (!this.shots) return;
    if (top) await this.js('window.scrollTo(0, 0); document.querySelector("#toast")?.setAttribute("hidden", "")');
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full,
      ...(full ? { clip: { x: 0, y: 0, scale: 1, ...(await this.js('({ width: Math.max(innerWidth, document.documentElement.scrollWidth), height: document.documentElement.scrollHeight })')) } } : {}) });
    fs.writeFileSync(path.join(this.shots, `${this.name}-${label}.png`), Buffer.from(data, 'base64'));
  }
  async downloaded(name) {
    const file = path.join(this.downloads, name);
    await until(() => fs.existsSync(file) && fs.statSync(file).size, `download ${name}`);
    const content = fs.readFileSync(file, 'utf8');
    fs.rmSync(file);
    return content;
  }
}

module.exports = { Browser, sleep, until };
