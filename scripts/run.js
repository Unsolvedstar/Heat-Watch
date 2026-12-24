// Starts Heat Watch and keeps it going: opens the dashboard, restarts the server if it stops or hangs,
// and keeps Windows awake. Closing the window ends everything.
// Usage: node scripts/run.js [--no-browser] [options of server.js]
//        node scripts/run.js --service FOLDER   the way the installed copy runs: no window, everything in that folder, a log
'use strict';
const at = process.versions.node.split('.').map(Number); // old versions must be able to read this far
if (at[0] < 20 || (at[0] === 20 && at[1] < 10)) {
  console.error('Heat Watch needs Node.js 20.10 or newer. This computer has ' + process.versions.node + '.');
  console.error('Install the version marked LTS from https://nodejs.org and open Heat Watch again.');
  process.exit(1);
}
const { fork, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { answers, browse, installed } = require('./open.js');

const QUICK = 3; // this many stops within two minutes: starting again does not help
const LOG_BYTES = 2e6;

// Calls onReady(link, first, address) each time the server is up and onGone(reason) when it cannot be kept up.
// hear: gets what the server prints, when that should not go to the screen.
function keepRunning({ server, args = [], env = process.env, checkMs = 10000, waitMs = 1000, onReady, onGone, say = console.error, hear = null }) {
  const stops = [];
  let child = null, watch = null, port = null, up = false, over = false;

  function start() {
    // A restart carries on: same address, and --new-shift must not close the shift again.
    const again = port ? [...args.filter((a, i) => a !== '--new-shift' && a !== '--port' && args[i - 1] !== '--port'), '--port', port] : args;
    child = fork(server, again, { env, silent: Boolean(hear) });
    if (hear) for (const stream of [child.stdout, child.stderr]) stream.on('data', hear);
    child.on('message', ({ link, address }) => {
      const first = !up;
      up = true;
      port = new URL(address).port;
      onReady(link, first, address);
      let missed = 0;
      watch = setInterval(async () => {
        const mine = child;
        missed = (await answers(address, checkMs * 0.8)) ? 0 : missed + 1;
        if (missed < 3 || mine !== child || over) return;
        missed = 0;
        say(`${new Date().toLocaleTimeString()}  The server stopped answering.`);
        mine.kill('SIGKILL');
      }, checkMs);
    });
    child.on('exit', () => {
      clearInterval(watch);
      if (over) return;
      const now = Date.now();
      stops.push(now);
      if (!up || stops.filter(t => now - t < 120000).length > QUICK) {
        over = true;
        return onGone(up ? 'keeps stopping' : 'could not start');
      }
      say(`${new Date().toLocaleTimeString()}  The server stopped. Starting it again...`);
      setTimeout(() => { if (!over) start(); }, waitMs);
    });
  }
  start();
  return { stop() { over = true; clearInterval(watch); child.kill(); } };
}

// Asks Windows not to sleep for as long as this program runs. It changes no settings.
function keepAwake(refused = () => {}) {
  if (process.platform !== 'win32') return;
  const script = `$k = Add-Type -Name K -Namespace H -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
    [void]$k::SetThreadExecutionState([uint32]2147483649); [void][Console]::In.ReadLine()`;
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
    .on('error', refused).on('exit', refused); // it ends only with this program, unless Windows does not allow it
}

// Without a window: what would be on it goes to a log, and the link to a file that the icon on the desktop reads.
function service(base) {
  const log = path.join(base, 'log.txt'), file = path.join(base, 'open', 'link.json');
  const say = text => {
    try {
      if (fs.existsSync(log) && fs.statSync(log).size > LOG_BYTES) fs.renameSync(log, path.join(base, 'log-old.txt'));
      for (const line of String(text).split(/\r?\n/)) if (line.trim()) fs.appendFileSync(log, `${new Date().toLocaleString('sv')}  ${line.trim()}\r\n`);
    } catch { /* a full disk must not end the monitoring */ }
  };
  const read = name => { try { return JSON.parse(fs.readFileSync(name, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
  let settings;
  try {
    settings = read(path.join(base, 'settings.json'));
  } catch (e) { // going on without them could mean looser thresholds than the site decided on
    say(`settings.json cannot be used (${e.message}). Heat Watch starts once it is corrected or deleted.`);
    process.exit(1);
  }
  let token = '';
  try { token = decodeURIComponent(/#token=(.+)$/.exec(read(file).link)?.[1] ?? ''); } catch { /* a new one, then */ }
  if (token.length < 16) token = crypto.randomBytes(18).toString('base64url'); // the same one again keeps open dashboards going
  say('Starting.');
  keepRunning({
    server: path.join(__dirname, '..', 'server.js'), args: ['--data', path.join(base, 'data'), ...(settings.options ?? []).map(String)],
    env: { ...process.env, ...settings.environment, HEAT_TOKEN: token, HEAT_SERVICE: '1' }, say, hear: say,
    onReady(link, first, address) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.new`, JSON.stringify({ link, address }));
      fs.renameSync(`${file}.new`, file);
      say(`Running at ${address}.`);
    },
    onGone(reason) {
      say(`HEAT WATCH ${reason.toUpperCase()}. NOBODY IS BEING MONITORED. Windows tries again within a minute.`);
      process.exit(1);
    },
  });
  keepAwake(() => say('Windows did not let Heat Watch keep this computer awake. Set its sleep time to Never.'));
}

async function main(argv) {
  if (argv[0] === '--service') return service(path.resolve(argv[1]));
  const browser = !argv.includes('--no-browser');
  if (!argv.length) { // two of them would each have half of the phones
    const link = await installed(0);
    if (link && link !== 'denied') {
      console.log('\n  Heat Watch is installed on this computer and already running. It opens now.\n');
      return browse(link);
    }
  }
  const token = process.env.HEAT_TOKEN || crypto.randomBytes(18).toString('base64url'); // so open dashboards survive a restart
  const running = keepRunning({
    server: path.join(__dirname, '..', 'server.js'), args: argv.filter(a => a !== '--no-browser'), env: { ...process.env, HEAT_TOKEN: token },
    onReady(link, first) {
      if (!first) return console.log(`${new Date().toLocaleTimeString()}  Heat Watch is running again.`);
      if (browser) browse(link);
      console.log(`
  Heat Watch is running${argv.includes('--demo') ? ' its demo: a made-up crew, one shift minute per second' : ''}.

  KEEP THIS WINDOW OPEN. Closing it stops the monitoring.
  ${browser ? 'The dashboard opens in your browser. If it does not, use this link:' : 'Dashboard:'}
  ${link}

  This computer will not go to sleep by itself while this window is open.
  Keep it plugged in, and keep a laptop's lid open.
`);
    },
    onGone(reason) {
      console.error(`\x07\n  HEAT WATCH ${reason.toUpperCase()}. NOBODY IS BEING MONITORED. The reason is above.\n`);
      process.exit(1);
    },
  });
  keepAwake();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => { running.stop(); process.exit(0); });
  }
}

module.exports = { keepRunning, service };
if (require.main === module) main(process.argv.slice(2));
