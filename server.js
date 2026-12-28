// Live monitoring server. No dependencies. `node server.js --help` for options.
'use strict';
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { CFG } = require('./src/model.js');
const { Shift, BadRequest, need, maySignOff } = require('./lib/shift.js');
const { Site } = require('./lib/site.js');
const { Network } = require('./lib/network.js');
const { ROLES, OWN_ONLY, hashToken, loadUsers } = require('./lib/accounts.js');
const { startDemo, startPast } = require('./lib/demo.js');
const secure = require('./lib/secure.js');
const ops = require('./lib/ops.js');
const { guide } = require('./lib/guide.js');

const MAX_BODY = 256 * 1024;
const STATIC = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/phone.html': ['phone.html', 'text/html'],
  '/styles.css': ['styles.css', 'text/css'],
  '/phone.css': ['phone.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/phone.webmanifest': ['phone.webmanifest', 'application/manifest+json'],
  '/sw.js': ['sw.js', 'text/javascript'],
  '/check.html': ['check.html', 'text/html'],
  ...Object.fromEntries(['model', 'data', 'alerts', 'icons', 'views', 'app', 'clock', 'manage', 'trends', 'records', 'qr', 'ble', 'still', 'words', 'phone', 'check', 'papers'].map(n =>
    [`/src/${n}.js`, [`src/${n}.js`, 'text/javascript']])),
};
const POSTS = { // address -> method of the site, or of the shift when the site has none
  samples: 'addSample', env: 'addEnv', workers: 'addWorker', remove: 'removeWorker', symptoms: 'setSymptoms', ack: 'acknowledge',
  duty: 'setDuty', cooling: 'setCooling', baseline: 'setBaseline', consent: 'setConsent', help: 'setHelp', going: 'answerHelp',
  check: 'setCheck', answer: 'setAnswer', work: 'setWork', pair: 'pair', invite: 'invite', revoke: 'revoke', site: 'update', push: 'tryPush',
  language: 'setPhrase', end: 'endShift',
};
const GETS = ['history', 'mine', 'see', 'setup', 'shifts', 'trends', 'records', 'words'];
const KNOWN = new Set(Object.values(ROLES).flat());

// source: a Site, or a single Shift. auth: one shared token, or a list of users.
function createHandler(source, auth, { audit = null, hsts = false, failDelayMs = 500, wrongMax = 20 } = {}) {
  const site = source instanceof Site ? source : null;
  const shift = () => (site ? site.shift : source);
  const fixed = typeof auth === 'string' ? [{ name: null, role: 'admin', tokenHash: hashToken(auth) }] : auth;
  const identify = req => {
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!match) return null;
    const got = Buffer.from(hashToken(match[1])), is = hash => Boolean(hash) && crypto.timingSafeEqual(got, Buffer.from(hash));
    const user = [...fixed, ...(site?.data.accounts ?? [])].find(u => is(u.tokenHash) || is(u.nextHash));
    if (!user || (user.expires && Date.parse(user.expires) <= Date.now())) return null;
    if (is(user.nextHash)) site.settle(user);
    // The demo shows every side of Heat Watch: whoever opens it may look as someone else, with that person's rights.
    const [as, worker] = (req.headers['x-heat-as'] ?? '').split(' ');
    if (!site || site.keep || user.role !== 'admin' || !Object.hasOwn(ROLES, as) || (as === 'device') !== Boolean(worker)) return user;
    if (worker) site.played = { id: worker, ms: Date.now() }; // the demo leaves this person's answers to them
    return { ...user, role: as, ...(worker ? { workers: [worker] } : {}) };
  };
  // Wrong tokens from one address. After wrongMax of them within the minute the address is refused before
  // the token is even looked at, so guessing costs a wait and this computer does no work for it. One token
  // that works clears the count. A token is long and random, so an honest client never comes near the limit.
  const WRONG_FOR_MS = 60000, ADDRESSES = 1000;
  const wrong = new Map();
  const shutOut = ip => { const seen = wrong.get(ip); return Boolean(seen && seen.n >= wrongMax && Date.now() < seen.until); };
  const wrongToken = ip => {
    const now = Date.now();
    if (wrong.size >= ADDRESSES) {
      for (const [at, seen] of wrong) if (now >= seen.until) wrong.delete(at);
      if (wrong.size >= ADDRESSES) wrong.clear(); // made-up addresses must not fill the memory of this computer
    }
    const seen = wrong.get(ip);
    wrong.set(ip, { n: seen && now < seen.until ? seen.n + 1 : 1, until: now + WRONG_FOR_MS });
  };
  // Refusals are logged at most once per address per 10 s so a faulty sensor cannot flood the log.
  const lastDenied = new Map();
  const note = (req, user, action, detail) => audit?.add({
    user: user?.name ?? (user ? 'shared token' : null), role: user?.role ?? null,
    ip: req.socket.remoteAddress, action, detail,
  });
  const denied = (req, user, detail) => {
    const ip = req.socket.remoteAddress, now = Date.now();
    if (now - (lastDenied.get(ip) || 0) < 10000) return;
    if (lastDenied.size >= ADDRESSES) for (const [at, when] of lastDenied) if (now - when >= 10000) lastDenied.delete(at);
    lastDenied.set(ip, now);
    note(req, user, 'denied', detail);
  };
  const send = (res, status, body, type = 'application/json', ready = false) => {
    res.statusCode = status;
    const headers = {
      'Content-Type': /^(text|application\/(json|manifest))/.test(type) ? `${type}; charset=utf-8` : type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'self'",
      ...(hsts ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    };
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    let out = type === 'application/json' && !ready ? JSON.stringify(body) : body;
    if (!ready && type !== 'image/png' && out.length > 2048 && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '')) {
      out = zlib.gzipSync(out, { level: 4 });
      res.setHeader('Content-Encoding', 'gzip');
    }
    res.end(out);
  };
  const cache = new Map();
  let cachedFor = '';
  const sendState = (req, res, since) => {
    const now = shift();
    now.advance();
    const stamp = `${now.startMs}:${now.version}:${now.minute()}:${[...now.problems.values()].join()}`;
    if (stamp !== cachedFor) {
      cache.clear();
      cachedFor = stamp;
    }
    let entry = cache.get(since);
    if (!entry) {
      const json = JSON.stringify({ ...now.state(since), site: site?.public() ?? null });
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

  // What a phone or sensor token may not do, beyond its role.
  const checkDevice = (req, user, action, item) => {
    if (user.role !== 'device') return;
    if (user.workers || user.zones || OWN_ONLY.includes(action)) {
      const own = action === 'env' ? user.zones?.includes(item?.zone) : user.workers?.includes(item?.worker_id);
      if (!own) denied(req, user, `${action} for another worker or zone`);
      need(own, 'this sensor token is not registered for that worker or zone');
    }
    if (action === 'symptoms') need(item.on === true, 'only a supervisor can withdraw a report');
    if (action === 'duty' && item.on === false) {
      need(maySignOff(shift().mine(item.worker_id)), 'your supervisor has to sign you off, because of your last readings');
    }
  };

  const act = async (req, user, action, body, wantsMine) => {
    const method = POSTS[action];
    const target = site && typeof site[method] === 'function' ? site : shift();
    need(typeof target[method] === 'function', 'not available on this server');
    let items = Array.isArray(body) ? body : [body];
    // A signed-in person is recorded under their own name, whatever the request says.
    if (user.name) items = items.map(item => (item && typeof item === 'object' ? { ...item, by: user.name } : item));
    const errors = [], results = [];
    let result;
    for (const [index, item] of items.entries()) {
      try {
        checkDevice(req, user, action, item);
        result = results[index] = await target[method](item, user);
        // What people did, not the sensor stream.
        const { push, ...rest } = item ?? {}; // its address works like a password
        if (action !== 'samples' && !(action === 'env' && !item.manual)) note(req, user, action, push ? { ...rest, push: '(an address)' } : item);
      } catch (e) {
        if (!(e instanceof BadRequest)) throw e;
        errors.push({ index, error: e.message });
      }
    }
    const out = { accepted: items.length - errors.length, errors };
    if (!Array.isArray(body) && result !== undefined) out.result = result;
    if (Array.isArray(body) && results.some(r => r !== undefined)) out.results = items.map((_, i) => results[i] ?? null);
    // A phone asks to hear back what it must show. Other devices of one worker do not count as a phone.
    const own = wantsMine && user.role === 'device' && user.workers?.length === 1 ? user.workers[0] : null;
    if (own && shift().workers.has(own)) out.mine = shift().phone(own);
    return out;
  };

  const look = async (action, url, user) => {
    const who = url.searchParams.get('worker');
    if (action === 'history') return shift().history(who);
    if (action === 'mine' || action === 'see') { // see: a supervisor looks at what somebody's phone shows
      need(action === 'see' || user.workers?.length === 1, 'this token is not tied to one worker');
      const mine = action === 'mine' ? shift().phone(user.workers[0]) : shift().mine(who);
      return { ...mine, site: site?.data.name ?? '', emergency: site?.data.emergency ?? '',
        retainDays: site?.data.retainDays ?? null, privacy: site?.data.privacy ?? '', workmates: shift().workmates, push: Boolean(site?.data.push),
        medical: [...fixed, ...(site?.data.accounts ?? [])].some(u => u.role === 'medical'), consentAt: user.consentAt ?? null,
        languages: Object.keys(site?.data.languages ?? {}) };
    }
    need(site, 'not available on this server');
    if (action === 'trends') {
      const days = Number(url.searchParams.get('days') ?? 30);
      need(Number.isInteger(days) && days >= 1 && days <= 730, 'days must be 1-730');
      return site.past.trends(days);
    }
    if (action === 'records') {
      const at = url.searchParams.get('shift');
      return !who ? site.past.people() : at ? site.minutes(at, who) : site.past.person(who);
    }
    if (action === 'setup') return site.setup(user);
    if (action === 'words') return { words: site.words(url.searchParams.get('language')) };
    const id = url.searchParams.get('id');
    if (id && url.searchParams.has('readings')) return { rows: site.readings(id) };
    return id ? site.report(id) : site.shifts();
  };

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const page = req.method === 'GET' && /^\/guide\/([a-z]+)\.(html|css)$/.exec(url.pathname);
      if (page && (page[1] === 'style') === (page[2] === 'css') && guide(page[1])) return send(res, 200, guide(page[1]), `text/${page[2]}`);
      if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
        const [file, type] = STATIC[url.pathname];
        return send(res, 200, fs.readFileSync(path.join(__dirname, file)), type);
      }
      // What phones are told to trust, once. Not a secret.
      if (req.method === 'GET' && url.pathname === '/heat-watch.crt' && site?.network?.root()) {
        res.setHeader('Content-Disposition', 'attachment; filename="Heat Watch.crt"');
        return send(res, 200, site.network.root(), 'application/x-x509-ca-cert', true);
      }
      // For uptime monitoring. No token, and nothing about any worker.
      if (req.method === 'GET' && url.pathname === '/healthz') {
        const health = shift().health();
        return send(res, health.ok ? 200 : 503, health);
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      const from = req.socket.remoteAddress;
      if (wrongMax && shutOut(from)) {
        await new Promise(resolve => setTimeout(resolve, failDelayMs));
        return send(res, 429, { error: 'too many wrong tokens from this address; wait a minute' });
      }
      const user = identify(req);
      if (!user) {
        wrongToken(from);
        denied(req, null, url.pathname);
        await new Promise(resolve => setTimeout(resolve, failDelayMs));
        return send(res, 401, { error: 'missing, wrong or expired token' });
      }
      wrong.delete(from);
      const action = url.pathname.slice('/api/'.length);
      if (KNOWN.has(action) && !ROLES[user.role].includes(action)) {
        denied(req, user, url.pathname);
        return send(res, 403, { error: `the ${user.role} role may not do this` });
      }
      if (req.method === 'GET' && action === 'me') {
        note(req, user, 'sign-in', null);
        return send(res, 200, { name: user.name, role: user.role, expires: user.expires ?? null, demo: site?.keep === false || undefined });
      }
      if (req.method === 'GET' && action === 'state') {
        const since = Number(url.searchParams.get('since') ?? -1);
        return sendState(req, res, Number.isFinite(since) ? since : -1);
      }
      if (req.method === 'GET' && GETS.includes(action)) {
        const found = await look(action, url, user);
        if (action === 'records') note(req, user, 'record', { worker: url.searchParams.get('worker'), shift: url.searchParams.get('shift') }); // who looked at whose
        else if (action === 'shifts' && found.rows) note(req, user, 'readings', { shift: url.searchParams.get('id') }); // health data leaves the program
        return send(res, 200, found);
      }
      if (req.method === 'POST' && Object.hasOwn(POSTS, action)) {
        const out = await act(req, user, action, await readJson(req), url.searchParams.has('mine'));
        return send(res, out.errors.length ? 400 : 200, out);
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof BadRequest) return send(res, 400, { error: e.message });
      console.error(e);
      return send(res, 500, { error: 'server error' });
    }
  };
}

function createServer(source, auth, { tls = null, ...options } = {}) {
  const handler = createHandler(source, auth, { ...options, hsts: Boolean(tls) });
  return tls ? https.createServer(tls, handler) : http.createServer(handler);
}

function main(argv) {
  const flag = name => argv.includes(`--${name}`);
  const option = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  if (flag('help')) {
    console.log(`Options:
  --port N        default 8080, or the next free one
  --host ADDR     default 127.0.0.1 (this computer only)
  --phone-port N  default 8443, used once phones are switched on in Set up
  --phone-host ADDR   default 0.0.0.0 (every network this computer is on)
  --phone-cert FILE --phone-key FILE   a certificate of your own for phones (PEM files), instead of the one made here
  --roster FILE   JSON array of workers to add or update (see examples/roster.json)
  --new-shift     close the current shift and start again
  --demo          simulated crew, 1 shift minute per second, nothing kept
  --speed N       clock multiplier for testing a new shift (default 1)
  --data DIR      data folder (default ./data; the demo keeps nothing)
  --users FILE    named users with roles instead of the shared token (create with scripts/add-user.js)
  --cert FILE --key FILE   serve HTTPS (PEM files)
  --mirror DIR    keep a second copy of everything in another folder or disk (also in Set up)
  --retain-days N delete closed shifts older than N days (also in Set up)
  --thresholds FILE  approved, stricter thresholds (see examples/thresholds.example.json)
Environment: HEAT_TOKEN sets the shared access token, 16+ characters (otherwise one is generated).
             HEAT_JOURNAL_KEY (16+ characters) encrypts shifts, reports and the crew list, and keys the audit log.`);
    return;
  }
  const demo = flag('demo');
  // The demo runs beside the real thing, also from a folder nobody may write in.
  const dir = option('data', demo ? path.join(os.tmpdir(), 'heat-watch-demo') : path.join(__dirname, 'data'));
  fs.mkdirSync(dir, { recursive: true });
  const release = ops.lock(dir);
  let site = null, auditLog = null;
  process.on('exit', () => {
    if (site?.saving) site.flush();
    if (auditLog?.pending) auditLog.writeHead(); // the head is written a second behind: stopping must not lose it
    release();
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));
  if (process.send) process.on('disconnect', () => process.exit(0)); // the program keeping this one running has gone
  const name = demo ? 'demo' : 'shift';
  const journal = path.join(dir, `${name}.jsonl`);
  if (demo) fs.rmSync(journal, { force: true });
  const speed = Number(option('speed', demo ? 60 : 1));
  if (!(speed > 0)) throw new Error('--speed must be a positive number');
  const secret = process.env.HEAT_JOURNAL_KEY || null;
  const thresholds = option('thresholds');
  const limits = thresholds ? ops.checkLimits(JSON.parse(fs.readFileSync(thresholds, 'utf8')), CFG) : null;
  if (limits) Object.assign(CFG, limits.values);
  const mirrorDir = option('mirror', null);
  if (mirrorDir) {
    if (path.resolve(mirrorDir) === path.resolve(dir)) throw new Error('--mirror must be a different folder from --data.');
    fs.mkdirSync(mirrorDir, { recursive: true });
    if (!fs.existsSync(journal) && fs.existsSync(path.join(mirrorDir, 'shift.jsonl')) && !demo && !flag('new-shift')) {
      throw new Error(`No shift in ${dir} but a backup exists: copy the files from ${mirrorDir} back, or use --new-shift.`);
    }
  }
  const retain = option('retain-days');
  if (retain !== undefined && !(Number.isInteger(Number(retain)) && Number(retain) >= 1)) throw new Error('--retain-days must be a whole number of days');
  const usersFile = option('users');
  if (!usersFile && !demo && process.env.HEAT_TOKEN && process.env.HEAT_TOKEN.length < 16) {
    throw new Error('HEAT_TOKEN must be at least 16 characters.');
  }
  const cert = option('cert'), certKey = option('key'), phoneCert = option('phone-cert'), phoneKey = option('phone-key');
  if (Boolean(cert) !== Boolean(certKey)) throw new Error('--cert and --key must be given together.');
  if (Boolean(phoneCert) !== Boolean(phoneKey)) throw new Error('--phone-cert and --phone-key must be given together.');
  const tls = cert ? { cert: fs.readFileSync(cert), key: fs.readFileSync(certKey), minVersion: 'TLSv1.2' } : null;

  site = new Site({ dir, name, keep: !demo, mirrorDir, passphrase: demo ? null : secret, speed, limits, closeNow: flag('new-shift') });
  if (retain !== undefined) site.data.retainDays = Number(retain);
  site.prune().forEach(file => console.log(`Deleted ${file}, older than ${site.data.retainDays} days`));
  console.log(limits ? `Thresholds approved by ${limits.approvedBy} on ${limits.approvedOn}.`
    : 'Built-in thresholds: NOT medically approved.');
  const roster = option('roster');
  if (roster) JSON.parse(fs.readFileSync(roster, 'utf8')).forEach(w => site.addWorker(w));
  if (demo) {
    startDemo(site, { skip: 100 }); // something happens within the first minutes
    if (option('speed') === undefined) startPast(site); // another speed is for testing
  }
  setInterval(() => site.tick(), 250);
  setInterval(() => site.lookAfter(), 600000);
  site.about = { version: require('./package.json').version, service: Boolean(process.env.HEAT_SERVICE) };

  const token = process.env.HEAT_TOKEN || crypto.randomBytes(18).toString('base64url');
  const auth = usersFile ? loadUsers(usersFile) : token;
  const audit = auditLog = new secure.Audit(path.join(dir, 'audit.jsonl'), secret);
  const host = option('host', '127.0.0.1');
  const server = createServer(site, auth, { audit, tls });
  let port = Number(option('port', 8080));
  server.on('error', e => {
    if (e.code === 'EADDRINUSE' && option('port') === undefined && port < 8090) return server.listen(++port, host);
    console.error(e.code === 'EADDRINUSE' ? `Port ${e.port} is already used by another program. Close it, or add --port 8081.` : e.message);
    process.exit(1);
  });
  server.listen(port, host, async () => {
    const shown = host === '0.0.0.0' ? '127.0.0.1' : host;
    const address = `${tls ? 'https' : 'http'}://${shown}:${server.address().port}`;
    if (!demo) {
      site.network = new Network({ dir, handler: createHandler(site, auth, { audit }),
        port: Number(option('phone-port', 8443)), host: option('phone-host', '0.0.0.0'), own: phoneCert && { cert: phoneCert, key: phoneKey },
        about: () => ({ label: site.data.name, name: site.data.host, mirrorDir: site.mirrorDir, passphrase: site.passphrase }) });
      site.bases = () => {
        const { on, port, addresses, name } = site.network.status();
        return [...(on ? [name, ...addresses].filter(Boolean).map(at => ({ label: `Phones and computers on this network (${at})`, url: `https://${at}:${port}` })) : []),
          { label: 'This computer only', url: address }];
      };
      if (site.data.phones) {
        await site.network.set(true).catch(e => site.shift.problems.set('phones', `Phones cannot connect (${e.code || e.message}).`));
      }
    }
    const link = usersFile ? `${address}/` : `${address}/#token=${encodeURIComponent(token)}`;
    if (!process.send) console.log(usersFile ? `Dashboard: ${link} (sign in with your own token)` : `Dashboard: ${link}`);
    if (!tls && host !== '127.0.0.1' && host !== 'localhost') {
      console.log('WARNING: plain HTTP on a network exposes biometrics and the token. Use --cert and --key.');
    }
    process.send?.({ link, address });
  });
}

module.exports = { Shift, Site, createServer, createHandler, hashToken, loadUsers, startDemo };
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
