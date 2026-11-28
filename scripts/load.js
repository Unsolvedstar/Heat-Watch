// Load test: a full shift for many workers, then restart and a dashboard's first load.
// Usage: node scripts/load.js [workers] [minutes]
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Shift } = require('../server.js');

const workers = Number(process.argv[2] || 200);
const minutes = Number(process.argv[3] || 480);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-load-'));
const journal = path.join(dir, 'shift.jsonl');
const key = process.env.HEAT_JOURNAL_KEY || null;
let now = 1_000_000;
const options = { journal, now: () => now, key };
const mb = bytes => `${(bytes / 1048576).toFixed(1)} MB`;
const timed = fn => {
  const t = process.hrtime.bigint();
  const value = fn();
  return [Number(process.hrtime.bigint() - t) / 1e6, value];
};

const shift = new Shift(options);
const rr = Array.from({ length: 60 }, (_, i) => 500 + (i % 2 ? 6 : -6));
const perMinute = [];
for (let m = 0; m < minutes; m++) {
  const [ms] = timed(() => {
    for (let i = 0; i < workers; i++) {
      shift.addSample({ worker_id: `W${i}`, hr_bpm: 100 + (i % 50), skin_temp_c: 35, wbgt_c: 28, wb_c: 27, rr_ms: rr });
    }
    now += 60000;
    shift.advance();
  });
  perMinute.push(ms);
}
perMinute.sort((a, b) => a - b);

const [firstMs, first] = timed(() => JSON.stringify(shift.state(-1)));
const [pollMs, poll] = timed(() => JSON.stringify(shift.state(shift.closed)));
const [restartMs] = timed(() => new Shift(options));

console.log(`${workers} workers x ${minutes} minutes`);
console.log(`work per shift minute: median ${perMinute[minutes >> 1].toFixed(0)} ms, worst ${perMinute.at(-1).toFixed(0)} ms (budget 60000 ms)`);
console.log(`dashboard first load: ${mb(first.length)} in ${firstMs.toFixed(0)} ms`);
console.log(`dashboard refresh (every second): ${mb(poll.length)} in ${pollMs.toFixed(0)} ms`);
console.log(`journal: ${mb(fs.statSync(journal).size)}; restart replay: ${(restartMs / 1000).toFixed(1)} s`);
console.log(`server memory: ${mb(process.memoryUsage().rss)}`);
fs.rmSync(dir, { recursive: true, force: true });
