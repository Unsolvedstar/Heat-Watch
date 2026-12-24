// Many dashboards at once over HTTP, while every worker's phone keeps sending.
// Usage: node scripts/load-viewers.js [dashboards] [workers] [seconds]
// The server runs in its own process and reports its own longest pause, so a slow test program is
// not mistaken for a slow server.
'use strict';
const http = require('node:http');
const zlib = require('node:zlib');
const { fork } = require('node:child_process');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { Shift, createServer, hashToken } = require('../server.js');

const TOKEN = 'load-test-token-123456';
const MINUTE_MS = 6000; // one shift minute, ten times faster than real life
const phone = i => `load-test-phone-${i}`;
// Varied, because identical readings would compress better than real ones do.
const vary = (base, span) => Math.round((base + Math.random() * span) * 100) / 100;
const sample = i => ({ worker_id: `W${i}`, hr_bpm: vary(95 + (i % 40), 15), skin_temp_c: vary(34, 2), wbgt_c: vary(26, 3), wb_c: vary(25, 3) });

function serve(workers) {
  process.on('disconnect', () => process.exit()); // never outlive the test
  let now = 1_000_000;
  const shift = new Shift({ now: () => now });
  for (let m = 0; m < 120; m++) {
    for (let i = 0; i < workers; i++) shift.addSample(sample(i));
    now += 60000;
  }
  shift.advance();
  const pauses = monitorEventLoopDelay({ resolution: 5 });
  process.on('message', () => process.send({ pause: pauses.max / 1e6 }));
  const users = [{ name: 'Control room', role: 'supervisor', tokenHash: hashToken(TOKEN) },
    ...Array.from({ length: workers }, (_, i) => ({ name: `Phone ${i}`, role: 'device', workers: [`W${i}`], tokenHash: hashToken(phone(i)) }))];
  const server = createServer(shift, users);
  server.listen(0, '127.0.0.1', () => {
    pauses.enable();
    setInterval(() => { now += 60000; shift.advance(); }, MINUTE_MS);
    process.send({ port: server.address().port });
  });
}

async function main() {
  const [viewers = 20, workers = 200, seconds = 12] = process.argv.slice(2).map(Number);
  const child = fork(__filename, ['serve', String(workers)]);
  const { port } = await new Promise(resolve => child.once('message', resolve));
  const agent = new http.Agent({ keepAlive: true });
  const until = Date.now() + seconds * 1000;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  let failures = 0;

  // Bytes only: unpacking them is the work of someone else's browser.
  const ask = (path, token, bucket, body) => new Promise(resolve => {
    const start = performance.now();
    const failed = () => { failures++; resolve(null); };
    const req = http.request({ port, path, agent, method: body ? 'POST' : 'GET', timeout: 5000,
      headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return failed();
        bucket.push(performance.now() - start);
        resolve({ zipped: res.headers['content-encoding'] === 'gzip', bytes: Buffer.concat(chunks) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', failed);
    req.end(body && JSON.stringify(body));
  });
  // The minute reached is near the start of the reply.
  const reached = reply => {
    if (!reply) return -1;
    const head = reply.bytes.subarray(0, 4096);
    const plain = reply.zipped ? zlib.gunzipSync(head, { finishFlush: zlib.constants.Z_SYNC_FLUSH }) : head;
    return Number(/"closed":(-?\d+)/.exec(plain.toString('latin1'))[1]);
  };

  const first = [], refresh = [], sent = [];
  let size = 0;
  await Promise.all([
    ...Array.from({ length: viewers }, async () => {
      let reply = await ask('/api/state', TOKEN, first);
      size = Math.max(size, reply?.bytes.length ?? 0);
      let minute = reached(reply);
      while (Date.now() < until) {
        await pause(1000); // the dashboard's own pause
        reply = await ask(`/api/state?since=${minute}`, TOKEN, refresh);
        if (reply) minute = reached(reply);
      }
    }),
    ...Array.from({ length: workers }, async (_, i) => {
      await pause((i / workers) * MINUTE_MS / 2);
      while (Date.now() < until) {
        await ask('/api/samples', phone(i), sent, sample(i));
        await pause(MINUTE_MS / 2);
      }
    }),
  ]);
  const longest = await new Promise(resolve => {
    child.once('message', m => resolve(m.pause));
    child.send('done');
  });
  child.kill();
  agent.destroy();

  const at = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(q * list.length))]?.toFixed(0);
  const line = (what, list) => console.log(`${what} ms: median ${at(list, 0.5)}, 95th ${at(list, 0.95)}, worst ${at(list, 1)} (${list.length} requests)`);
  console.log(`${viewers} dashboards, ${workers} workers with phones, ${seconds} s`);
  line(`first load (${(size / 1e6).toFixed(1)} MB sent)`, first);
  line('refresh', refresh);
  line('phone sending', sent);
  console.log(`longest pause of the server: ${longest.toFixed(0)} ms`);
  console.log(`failed or over 5 s (would show "Connection lost"): ${failures}`);
}

if (process.argv[2] === 'serve') serve(Number(process.argv[3]));
else main();
