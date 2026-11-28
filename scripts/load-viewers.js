// Many dashboards at once over HTTP, while sensors keep posting.
// Usage: node scripts/load-viewers.js [viewers] [workers]
// The server runs in a child process so the clients do not share its CPU time slice.
'use strict';
const { fork } = require('node:child_process');
const { Shift, createServer } = require('../server.js');

const TOKEN = 'load-test-token-123456';
const sample = i => ({ worker_id: `W${i}`, hr_bpm: 100 + (i % 50), skin_temp_c: 35, wbgt_c: 28, wb_c: 27 });

function serve(workers) {
  process.on('disconnect', () => process.exit()); // never outlive the test
  let now = 1_000_000;
  const shift = new Shift({ now: () => now });
  const post = () => { for (let i = 0; i < workers; i++) shift.addSample(sample(i)); };
  for (let m = 0; m < 120; m++) { post(); now += 60000; }
  shift.advance();
  // One shift minute every 6 s, ten times faster than real life.
  setInterval(() => { post(); now += 60000; shift.advance(); }, 6000);
  const server = createServer(shift, TOKEN);
  server.listen(0, '127.0.0.1', () => process.send(server.address().port));
}

async function main() {
  const viewers = Number(process.argv[2] || 20);
  const workers = Number(process.argv[3] || 200);
  const child = fork(__filename, ['serve', String(workers)]);
  const port = await new Promise(resolve => child.once('message', resolve));
  const headers = { Authorization: `Bearer ${TOKEN}` };
  const first = [], refresh = [];
  let failures = 0;
  const until = Date.now() + 20000;

  const timed = async (url, bucket) => {
    const start = performance.now();
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      bucket.push(performance.now() - start);
      return body;
    } catch {
      failures++;
      return null;
    }
  };

  await Promise.all(Array.from({ length: viewers }, async () => {
    const base = `http://127.0.0.1:${port}/api/state`;
    let state = await timed(base, first);
    while (Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 1000)); // the dashboard's own pause
      state = (await timed(`${base}?since=${state?.closed ?? -1}`, refresh)) || state;
    }
  }));
  child.kill();

  const at = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(q * list.length))]?.toFixed(0);
  console.log(`${viewers} dashboards, ${workers} workers, 20 s`);
  console.log(`first load ms: median ${at(first, 0.5)}, worst ${at(first, 1)}`);
  console.log(`refresh ms: median ${at(refresh, 0.5)}, 95th ${at(refresh, 0.95)}, worst ${at(refresh, 1)} (${refresh.length} requests)`);
  console.log(`failed or over 5 s (would show "Connection lost"): ${failures}`);
}

if (process.argv[2] === 'serve') serve(Number(process.argv[3]));
else main();
