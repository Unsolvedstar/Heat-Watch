// Live monitoring server. No dependencies. `node server.js --help` for options.
'use strict';
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Profiler, CFG } = require('./src/model.js');
const { AlertLog } = require('./src/alerts.js');
const { simulate } = require('./src/data.js');
const secure = require('./lib/secure.js');
const ops = require('./lib/ops.js');

const MAX_WORKERS = 2000;
const MAX_SAMPLES_PER_MIN = 120; // per worker: contains a faulty or hostile sensor

const KEEP_MIN = 12 * 60;
const RECENT_MIN = 100; // sent on a dashboard's first load; older minutes come from /api/history
const MAX_BODY = 256 * 1024;
const FIELDS = { // wire name -> model name
  hr_bpm: 'hr', rmssd_ms: 'rmssd', skin_temp_c: 'skin', wbgt_c: 'wbgt', tnwb_c: 'tnwb', tg_c: 'tg',
  wb_c: 'wb', db_c: 'db', metabolic_w: 'metabolicW',
};
const ENV_KEYS = ['wbgt', 'tnwb', 'tg', 'wb', 'db'];
const STATIC = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/styles.css': ['styles.css', 'text/css'],
  '/bridge.html': ['bridge.html', 'text/html'],
  ...Object.fromEntries(['model', 'data', 'alerts', 'views', 'app', 'ble', 'bridge'].map(n =>
    [`/src/${n}.js`, [`src/${n}.js`, 'text/javascript']])),
};

class BadRequest extends Error {}
const need = (ok, message) => { if (!ok) throw new BadRequest(message); };
const validId = id => typeof id === 'string' && /^[\w.-]{1,40}$/.test(id);
const text = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : fallback);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

// Past minutes keep what charts and review need; forecast curves and breakdowns are latest-only.
const round = x => (typeof x === 'number' ? Math.round(x * 100) / 100 : x);
function compact(f) {
  const out = { t: f.t, level: f.level, reasons: f.reasons };
  for (const k of ['score', 'ct', 'psi', 'hr', 'skin', 'wbgt', 'wbgtLimit', 'rmssd', 'hrvDrop', 'wb', 'saBand', 'fatigue']) {
    out[k] = round(f[k]);
  }
  out.forecast = f.forecast ? { minutesToCritical: f.forecast.minutesToCritical } : null;
  return out;
}

// What each role may do. "admin" is the single shared token used when no users file is given.
const ROLES = {
  admin: ['me', 'state', 'history', 'samples', 'env', 'workers', 'symptoms', 'ack'],
  supervisor: ['me', 'state', 'history', 'workers', 'symptoms', 'ack'],
  viewer: ['me', 'state', 'history'],
  device: ['me', 'samples', 'env'],
};
const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');

function loadUsers(file) {
  const users = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(users) || !users.length) throw new Error(`${file}: expected a non-empty list of users.`);
  for (const u of users) {
    if (!u.name || !Object.hasOwn(ROLES, u.role) || u.role === 'admin' || !/^[0-9a-f]{64}$/.test(u.tokenHash)) {
      throw new Error(`${file}: each user needs a name, a role (supervisor, viewer, device) and a tokenHash.`);
    }
    for (const k of ['workers', 'zones']) {
      if (u[k] != null && !(u.role === 'device' && Array.isArray(u[k]))) throw new Error(`${file}: "${k}" is a list for device users only.`);
    }
    if (u.expires != null && Number.isNaN(Date.parse(u.expires))) throw new Error(`${file}: bad expiry date for ${u.name}.`);
  }
  return users;
}

// One shift: worker models, minute buckets and alerts, rebuilt from the journal on restart.
class Shift {
  constructor({ journal = null, speed = 1, now = Date.now, key = null, mirror = null, limits = null } = {}) {
    this.limits = limits; // approved threshold file, or null for built-in values
    this.mirror = mirror;
    this.mirrorQueue = Promise.resolve();
    this.problems = new Map(); // shown to the control room
    this.version = 0; // bumped whenever what a dashboard sees changes
    this.journal = journal;
    this.key = null; // set once the journal's header has been read or written
    this.speed = speed;
    this.clock = now;
    this.workers = new Map();
    this.zones = new Map();
    this.alerts = new AlertLog();
    this.closed = -1; // last minute fed to the models
    this.startMs = now();
    const lines = journal && fs.existsSync(journal)
      ? fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean) : [];
    if (!lines.length) {
      if (journal && key) {
        const header = secure.newHeader(key);
        fs.writeFileSync(journal, header.line + '\n');
        this.key = header.key;
      }
      this.write({ type: 'start', startMs: this.startMs, speed, limits: limits?.values ?? {} });
      this.copyToMirror();
      return;
    }
    this.key = secure.journalKey(lines[0], key);
    lines.forEach((line, i) => {
      if (i === 0 && this.key) return;
      let event;
      try {
        event = JSON.parse(this.key ? secure.open(this.key, line) : line);
      } catch {
        if (i === lines.length - 1) { // torn final write after a crash: drop it
          fs.writeFileSync(journal, lines.slice(0, i).join('\n') + '\n');
          return;
        }
        throw new Error(`Journal ${journal} is corrupt at line ${i + 1}.`);
      }
      if (event.type === 'start') {
        // Replaying under other thresholds would silently rewrite what the control room was told.
        const sorted = o => JSON.stringify(Object.entries(o || {}).sort());
        if (sorted(event.limits) !== sorted(limits?.values)) {
          throw new Error('This shift started with different thresholds. Use the same file, or --new-shift.');
        }
        this.startMs = event.startMs;
        this.speed = event.speed;
        return;
      }
      this.advance(event.m);
      this.apply(event);
    });
    if (this.minute() - this.closed > 24 * 60) {
      throw new Error('The journal is more than 24 hours old. Start with --new-shift.');
    }
    this.copyToMirror();
  }

  mirrorTask(task) {
    if (!this.mirror) return;
    // Queued and asynchronous, so a slow second disk cannot stall monitoring.
    this.mirrorQueue = this.mirrorQueue.then(task).catch(e => {
      this.problems.set('mirror', `The backup copy of the shift is not being written (${e.code || e.message}).`);
    });
  }

  // Runs once at start-up, before any line is queued, so nothing is copied twice.
  copyToMirror() {
    if (!this.journal || !this.mirror) return;
    try {
      fs.copyFileSync(this.journal, this.mirror);
    } catch (e) {
      this.mirrorTask(() => Promise.reject(e));
    }
    this.mirrorReady = true;
  }

  minute() { return Math.max(0, Math.floor(((this.clock() - this.startMs) * this.speed) / 60000)); }

  write(event) {
    if (!this.journal) return;
    const plain = JSON.stringify(event);
    const line = (this.key ? secure.seal(this.key, plain) : plain) + '\n';
    try {
      fs.appendFileSync(this.journal, line);
    } catch (e) {
      // Keep monitoring even if the disk fails, and say so.
      this.problems.set('journal', `The shift is NOT being saved (${e.code || e.message}). A restart would lose it.`);
    }
    if (this.mirrorReady) this.mirrorTask(() => fs.promises.appendFile(this.mirror, line));
  }

  record(event) {
    event.m = this.minute();
    this.advance(event.m);
    this.write(event);
    this.apply(event);
  }

  // Close every minute before `target`.
  advance(target = this.minute()) {
    while (this.closed < target - 1) this.closeMinute(this.closed + 1);
  }

  closeMinute(m) {
    for (const w of this.workers.values()) {
      const zone = this.zones.get(w.zone);
      const env = zone && zone.m === m ? zone.env : null;
      const bucket = w.bucket && w.bucket.m === m ? w.bucket : null;
      let frame;
      if (bucket || (env && w.seen != null)) {
        const sample = { t: m, ...env };
        if (bucket) {
          for (const [k, v] of Object.entries(bucket.values)) sample[k] = mean(v);
          if (bucket.rr.length) sample.rr = bucket.rr;
        }
        frame = w.model.push(sample);
      } else {
        frame = w.model.assess(m);
      }
      this.publish(w, frame);
    }
    this.closed = m;
  }

  publish(w, frame) {
    this.version++;
    const last = w.frames[w.frames.length - 1];
    if (last && last.t === frame.t) {
      w.frames[w.frames.length - 1] = frame;
    } else {
      if (last) w.frames[w.frames.length - 1] = compact(last);
      w.frames.push(frame);
    }
    if (w.frames.length > KEEP_MIN) w.frames.shift();
    // A rostered worker who has not started yet shows No data but raises no alert.
    if (w.seen != null || w.model.symptoms) this.alerts.update(w.id, frame);
  }

  register(info) {
    this.version++;
    let w = this.workers.get(info.id);
    if (!w) {
      w = { id: info.id, frames: [], bucket: null, seen: null, model: new Profiler(info.profile) };
      this.workers.set(info.id, w);
    } else {
      Object.assign(w.model.p, info.profile);
    }
    Object.assign(w, { name: info.name, zone: info.zone, note: info.note });
  }

  apply(e) {
    if (e.type === 'worker') {
      this.register(e.info);
    } else if (e.type === 'env') {
      this.zones.set(e.zone, { m: e.m, env: e.env });
    } else if (e.type === 'ack') {
      this.alerts.ack(e.id, e.by, e.m);
      this.version++;
    } else if (e.type === 'symptoms') {
      const w = this.workers.get(e.id);
      w.model.symptoms = e.on;
      // Show it now rather than at the end of the minute.
      this.publish(w, w.model.assess(Math.max(0, this.closed)));
    } else if (e.type === 'sample') {
      const w = this.workers.get(e.id);
      if (!w.bucket || w.bucket.m !== e.m) w.bucket = { m: e.m, values: {}, rr: [], n: 0 };
      w.bucket.n++;
      for (const [k, v] of Object.entries(e.values)) (w.bucket.values[k] ||= []).push(v);
      if (e.rr) w.bucket.rr = w.bucket.rr.concat(e.rr).slice(-600);
      w.seen = e.m;
    }
  }

  // ---- validated input from the network ----

  readings(body) {
    const values = {};
    for (const [wire, key] of Object.entries(FIELDS)) {
      if (body[wire] == null) continue;
      need(Number.isFinite(body[wire]), `${wire} must be a number`);
      values[key] = body[wire];
    }
    return values;
  }

  addWorker(body) {
    need(body && validId(body.worker_id), 'worker_id: 1-40 letters, digits, _ . -');
    const profile = {};
    const numbers = {
      age: ['age', 15, 80], rest_hr: ['restHr', 35, 120],
      base_rmssd: ['baseRmssd', 5, 250], hours_slept: ['hoursSlept', 0, 24],
    };
    const assumed = [];
    for (const [wire, [key, lo, hi]] of Object.entries(numbers)) {
      if (body[wire] == null) {
        if (wire !== 'hours_slept') assumed.push(wire);
        continue;
      }
      need(Number.isFinite(body[wire]) && body[wire] >= lo && body[wire] <= hi, `${wire} must be ${lo}-${hi}`);
      profile[key] = body[wire];
    }
    if (body.hr_unreliable != null) {
      need(typeof body.hr_unreliable === 'boolean', 'hr_unreliable must be true or false');
      profile.hrUnreliable = body.hr_unreliable;
    }
    need(this.workers.has(body.worker_id) || this.workers.size < MAX_WORKERS, `no more than ${MAX_WORKERS} workers`);
    // Unknown acclimatisation gets the stricter limit.
    profile.acclimatized = body.acclimatized === true;
    if (typeof body.acclimatized !== 'boolean') assumed.push('acclimatized');
    this.record({
      type: 'worker',
      info: {
        id: body.worker_id, profile, name: text(body.name, body.worker_id), zone: text(body.zone, '-'),
        note: text(body.note, assumed.length ? `Defaults used: ${assumed.join(', ')}` : 'Registered'),
      },
    });
  }

  addSample(body) {
    need(body && validId(body.worker_id), 'worker_id is required');
    // Delayed data must not be presented as current.
    if (body.time != null) {
      const age = (this.clock() - Date.parse(body.time)) / 1000;
      need(Number.isFinite(age) && age < 90 && age > -30, 'time is stale or invalid; only live readings are accepted');
    }
    const values = this.readings(body);
    let rr;
    if (body.rr_ms != null) {
      need(Array.isArray(body.rr_ms) && body.rr_ms.length <= 600 && body.rr_ms.every(Number.isFinite),
        'rr_ms must be an array of up to 600 numbers');
      rr = body.rr_ms;
    }
    if (!this.workers.has(body.worker_id)) this.addWorker({ worker_id: body.worker_id });
    const bucket = this.workers.get(body.worker_id).bucket;
    need(!(bucket && bucket.m === this.minute() && bucket.n >= MAX_SAMPLES_PER_MIN),
      `more than ${MAX_SAMPLES_PER_MIN} samples in one minute for this worker`);
    this.record({ type: 'sample', id: body.worker_id, values, rr });
  }

  addEnv(body) {
    need(body && typeof body.zone === 'string' && body.zone.trim(), 'zone is required');
    const env = Object.fromEntries(Object.entries(this.readings(body)).filter(([k]) => ENV_KEYS.includes(k)));
    need(Object.keys(env).length, 'send at least one temperature');
    this.record({ type: 'env', zone: text(body.zone), env });
  }

  setSymptoms(body) {
    need(body && this.workers.has(body.worker_id), 'unknown worker_id');
    need(typeof body.on === 'boolean', 'on must be true or false');
    this.record({ type: 'symptoms', id: body.worker_id, on: body.on, by: text(body.by, 'unnamed') });
  }

  acknowledge(body) {
    need(body && this.alerts.items.some(a => a.id === body.id && a.ackBy == null), 'no open alert with that id');
    this.record({ type: 'ack', id: body.id, by: text(body.by, 'unnamed') });
  }

  state(since = -1) {
    this.advance();
    const from = since < 0 ? this.closed - RECENT_MIN : since;
    return {
      startMs: this.startMs, now: this.minute(), closed: this.closed, horizonMin: CFG.horizonMin,
      alerts: this.alerts.items,
      problems: [...this.problems.values()],
      limits: {
        approvedBy: this.limits?.approvedBy ?? null, approvedOn: this.limits?.approvedOn ?? null,
        values: { coreCritical: CFG.coreCritical, coreCaution: CFG.coreCaution, psiCritical: CFG.psiCritical },
      },
      workers: [...this.workers.values()].map(w => ({
        id: w.id, name: w.name, zone: w.zone, note: w.note, symptoms: w.model.symptoms,
        frames: w.frames.filter(f => f.t >= from),
      })),
    };
  }

  health() {
    const behind = Math.max(0, this.minute() - 1 - this.closed);
    return { ok: behind <= 2 && !this.problems.size, closedMinute: this.closed, behindMinutes: behind,
      problems: this.problems.size };
  }

  history(id) {
    need(this.workers.has(id), 'unknown worker_id');
    this.advance();
    return { frames: this.workers.get(id).frames };
  }
}

function createServer(shift, auth, { audit = null, tls = null, failDelayMs = 500 } = {}) {
  const accounts = typeof auth === 'string'
    ? [{ name: null, role: 'admin', tokenHash: hashToken(auth) }] : auth;
  const identify = req => {
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!match) return null;
    const got = Buffer.from(hashToken(match[1]));
    const user = accounts.find(u => crypto.timingSafeEqual(got, Buffer.from(u.tokenHash)));
    if (!user || (user.expires && Date.parse(user.expires) <= Date.now())) return null;
    return user;
  };
  // Refusals are logged at most once per address per 10 s so a faulty sensor cannot flood the log.
  const lastDenied = new Map();
  const note = (req, user, action, detail) => audit?.add({
    user: user?.name ?? (user ? 'shared token' : null), role: user?.role ?? null,
    ip: req.socket.remoteAddress, action, detail,
  });
  const denied = (req, user, detail) => {
    const ip = req.socket.remoteAddress;
    if (Date.now() - (lastDenied.get(ip) || 0) < 10000) return;
    lastDenied.set(ip, Date.now());
    note(req, user, 'denied', detail);
  };
  const send = (res, status, body, type = 'application/json', ready = false) => {
    res.statusCode = status;
    const headers = {
      'Content-Type': `${type}; charset=utf-8`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
      ...(tls ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    };
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    let out = type === 'application/json' && !ready ? JSON.stringify(body) : body;
    if (!ready && out.length > 2048 && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '')) {
      out = zlib.gzipSync(out, { level: 4 });
      res.setHeader('Content-Encoding', 'gzip');
    }
    res.end(out);
  };
  const cache = new Map();
  let cachedFor = '';
  const sendState = (req, res, since) => {
    shift.advance();
    const stamp = `${shift.version}:${shift.minute()}:${[...shift.problems.values()].join()}`;
    if (stamp !== cachedFor) {
      cache.clear();
      cachedFor = stamp;
    }
    let entry = cache.get(since);
    if (!entry) {
      const json = JSON.stringify(shift.state(since));
      entry = { json, gzip: json.length > 2048 ? zlib.gzipSync(json, { level: 1 }) : null };
      if (cache.size >= 50) cache.clear(); // odd "since" values cannot grow it without limit
      cache.set(since, entry);
    }
    const compressed = entry.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (compressed) res.setHeader('Content-Encoding', 'gzip');
    return send(res, 200, compressed ? entry.gzip : entry.json, 'application/json', true);
  };
  const readJson = req => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new BadRequest('body too large'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new BadRequest('body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
  const POSTS = {
    '/api/samples': 'addSample', '/api/workers': 'addWorker', '/api/env': 'addEnv',
    '/api/symptoms': 'setSymptoms', '/api/ack': 'acknowledge',
  };

  const handle = async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
        const [file, type] = STATIC[url.pathname];
        return send(res, 200, fs.readFileSync(path.join(__dirname, file)), type);
      }
      // For uptime monitoring. No token, and nothing about any worker.
      if (req.method === 'GET' && url.pathname === '/healthz') {
        const health = shift.health();
        return send(res, health.ok ? 200 : 503, health);
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      const user = identify(req);
      if (!user) {
        denied(req, null, url.pathname);
        await new Promise(resolve => setTimeout(resolve, failDelayMs));
        return send(res, 401, { error: 'missing, wrong or expired token' });
      }
      const action = url.pathname.slice('/api/'.length);
      const known = ROLES.admin.includes(action);
      if (known && !ROLES[user.role].includes(action)) {
        denied(req, user, url.pathname);
        return send(res, 403, { error: `the ${user.role} role may not do this` });
      }
      if (req.method === 'GET' && url.pathname === '/api/me') {
        note(req, user, 'sign-in', null);
        return send(res, 200, { name: user.name, role: user.role, expires: user.expires ?? null });
      }
      if (req.method === 'GET' && url.pathname === '/api/history') {
        return send(res, 200, shift.history(url.searchParams.get('worker')));
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        const since = Number(url.searchParams.get('since') ?? -1);
        return sendState(req, res, Number.isFinite(since) ? since : -1);
      }
      if (req.method === 'POST' && Object.hasOwn(POSTS, url.pathname)) {
        const body = await readJson(req);
        let items = Array.isArray(body) ? body : [body];
        // A signed-in person is recorded under their own name, whatever the request says.
        if (user.name) items = items.map(item => (item && typeof item === 'object' ? { ...item, by: user.name } : item));
        const errors = [];
        items.forEach((item, index) => {
          try {
            // A sensor token tied to workers or zones cannot speak for anyone else.
            if (user.workers || user.zones) {
              const own = action === 'samples' ? user.workers?.includes(item?.worker_id)
                : action === 'env' && user.zones?.includes(item?.zone);
              if (!own) denied(req, user, `${url.pathname} for another worker or zone`);
              need(own, 'this sensor token is not registered for that worker or zone');
            }
            shift[POSTS[url.pathname]](item);
            // What people did, not the sensor stream.
            if (['symptoms', 'ack', 'workers'].includes(action)) note(req, user, action, item);
          } catch (e) {
            if (!(e instanceof BadRequest)) throw e;
            errors.push({ index, error: e.message });
          }
        });
        return send(res, errors.length ? 400 : 200, { accepted: items.length - errors.length, errors });
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof BadRequest) return send(res, 400, { error: e.message });
      console.error(e);
      return send(res, 500, { error: 'server error' });
    }
  };
  return tls ? https.createServer(tls, handle) : http.createServer(handle);
}

// Feed the simulated crew through the same path real data would take.
function startDemo(shift) {
  const crew = simulate();
  crew.forEach(w => shift.addWorker({
    worker_id: w.id, name: w.name, zone: w.zone, note: w.note, age: w.profile.age,
    acclimatized: w.profile.acclimatized, rest_hr: w.profile.restHr,
    base_rmssd: w.profile.baseRmssd, hours_slept: w.profile.hoursSlept,
  }));
  let sent = -1;
  return setInterval(() => {
    const now = shift.minute();
    while (sent < now && sent < crew[0].samples.length - 1) {
      sent++;
      for (const w of crew) {
        const s = w.samples[sent];
        if (s.hr == null) continue; // dropped-out wearable
        const body = { worker_id: w.id, rr_ms: s.rr };
        for (const [wire, key] of Object.entries(FIELDS)) if (s[key] != null) body[wire] = s[key];
        shift.addSample(body);
      }
    }
  }, 200);
}

function main(argv) {
  const flag = name => argv.includes(`--${name}`);
  const option = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  if (flag('help')) {
    console.log(`Options:
  --port N        default 8080
  --host ADDR     default 127.0.0.1 (this computer only)
  --roster FILE   JSON array of workers (see examples/roster.json)
  --new-shift     archive the current journal and start again
  --demo          simulated crew, 1 shift minute per second, separate journal
  --speed N       clock multiplier for testing a new shift (default 1)
  --data DIR      journal folder (default ./data)
  --users FILE    named users with roles (create with scripts/add-user.js)
  --cert FILE --key FILE   serve HTTPS (PEM files)
  --retain-days N delete archived shift journals older than N days
  --mirror DIR    keep a second copy of the shift journal in another folder or disk
  --thresholds FILE  approved, stricter thresholds (see examples/thresholds.example.json)
Environment: HEAT_TOKEN sets the shared access token, 16+ characters (otherwise one is generated).
             HEAT_JOURNAL_KEY (16+ characters) encrypts journals and keys the audit log.`);
    return;
  }
  const demo = flag('demo');
  const dir = option('data', path.join(__dirname, 'data'));
  fs.mkdirSync(dir, { recursive: true });
  const release = ops.lock(dir);
  process.on('exit', release);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
  const journal = path.join(dir, demo ? 'demo.jsonl' : 'shift.jsonl');
  if ((demo || flag('new-shift')) && fs.existsSync(journal)) {
    if (demo) fs.rmSync(journal);
    else fs.renameSync(journal, path.join(dir, `shift-${Date.now()}.jsonl`));
  }
  const speed = Number(option('speed', demo ? 60 : 1));
  if (!(speed > 0)) throw new Error('--speed must be a positive number');
  const retain = option('retain-days');
  if (retain !== undefined) {
    if (!(Number(retain) > 0)) throw new Error('--retain-days must be a positive number');
    const folders = [dir, option('mirror')].filter(f => f && fs.existsSync(f));
    for (const [folder, name] of folders.flatMap(f => fs.readdirSync(f).map(n => [f, n]))) {
      const archived = /^shift-(\d{13})\.jsonl$/.exec(name);
      if (archived && Date.now() - Number(archived[1]) > Number(retain) * 86400000) {
        fs.rmSync(path.join(folder, name));
        console.log(`Deleted expired journal ${name}`);
      }
    }
  }
  const secret = process.env.HEAT_JOURNAL_KEY || null;
  const thresholds = option('thresholds');
  const limits = thresholds ? ops.checkLimits(JSON.parse(fs.readFileSync(thresholds, 'utf8')), CFG) : null;
  if (limits) Object.assign(CFG, limits.values);
  const mirrorDir = option('mirror');
  let mirror = null;
  if (mirrorDir) {
    if (path.resolve(mirrorDir) === path.resolve(dir)) throw new Error('--mirror must be a different folder from --data.');
    fs.mkdirSync(mirrorDir, { recursive: true });
    mirror = path.join(mirrorDir, path.basename(journal));
    // Never overwrite the previous shift's backup with a new one.
    if (flag('new-shift') && fs.existsSync(mirror)) fs.renameSync(mirror, path.join(mirrorDir, `shift-${Date.now()}.jsonl`));
    if (!fs.existsSync(journal) && fs.existsSync(mirror) && !demo && !flag('new-shift')) {
      throw new Error(`No journal in ${dir} but a backup exists: copy ${mirror} back, or use --new-shift.`);
    }
  }
  const shift = new Shift({ journal, speed, key: demo ? null : secret, mirror, limits });
  console.log(limits ? `Thresholds approved by ${limits.approvedBy} on ${limits.approvedOn}.`
    : 'Built-in thresholds: NOT medically approved.');
  const roster = option('roster');
  if (roster) JSON.parse(fs.readFileSync(roster, 'utf8')).forEach(w => shift.addWorker(w));
  if (demo) startDemo(shift);
  setInterval(() => shift.advance(), 250);

  const usersFile = option('users');
  if (!usersFile && !demo && process.env.HEAT_TOKEN && process.env.HEAT_TOKEN.length < 16) {
    throw new Error('HEAT_TOKEN must be at least 16 characters.');
  }
  const token = process.env.HEAT_TOKEN || crypto.randomBytes(18).toString('base64url');
  const cert = option('cert'), certKey = option('key');
  if (Boolean(cert) !== Boolean(certKey)) throw new Error('--cert and --key must be given together.');
  const tls = cert ? { cert: fs.readFileSync(cert), key: fs.readFileSync(certKey), minVersion: 'TLSv1.2' } : null;
  const host = option('host', '127.0.0.1');
  const audit = new secure.Audit(path.join(dir, 'audit.jsonl'), secret);
  const server = createServer(shift, usersFile ? loadUsers(usersFile) : token, { audit, tls });
  server.listen(Number(option('port', 8080)), host, () => {
    const shown = host === '0.0.0.0' ? '127.0.0.1' : host;
    const address = `${tls ? 'https' : 'http'}://${shown}:${server.address().port}/`;
    console.log(usersFile ? `Dashboard: ${address} (sign in with your own token)` : `Dashboard: ${address}#token=${token}`);
    if (!tls && host !== '127.0.0.1' && host !== 'localhost') {
      console.log('WARNING: plain HTTP on a network exposes biometrics and the token. Use --cert and --key.');
    }
  });
}

module.exports = { Shift, createServer, hashToken, loadUsers };
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
