// Opens the dashboard of the installed Heat Watch. The icons on the desktop and in the Start menu start this.
// Usage: node scripts/open.js [--startup]
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const LINK = path.join(process.env.ProgramData || '/', 'Heat Watch', 'open', 'link.json'); // written by run.js --service
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Any answer counts, even one that reports problems. Only this computer's own server is asked.
const answers = (address, ms) => new Promise(resolve => {
  const get = address.startsWith('https') ? https.get : http.get;
  const req = get(`${address}/healthz`, { rejectUnauthorized: false, timeout: ms, agent: false }, res => { res.resume(); resolve(true); });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(false));
});

// The link of the installed copy when it is running; '' when it is not; 'denied' when this Windows user may not have it.
async function installed(ms, file = LINK) {
  for (const end = Date.now() + ms; ; await sleep(500)) {
    try {
      const { link, address } = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (/^https?:\/\/[\w.-]+:\d+$/.test(address) && link.startsWith(`${address}/#token=`) && /^[\w%.~-]+$/.test(link.split('#token=')[1]) && await answers(address, 3000)) return link;
    } catch (e) {
      if (e.code === 'EACCES' || e.code === 'EPERM') return 'denied';
    }
    if (Date.now() >= end) return '';
  }
}

const start = (program, args) => spawn(program, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
function browse(link) {
  if (process.platform === 'win32') start('cmd', ['/c', 'start', '', link]);
  else start(process.platform === 'darwin' ? 'open' : 'xdg-open', [link]);
}

// Edge as a window of its own: no address bar or tabs to get lost in, and settings of its own, with which
// the alarm may sound without a click first. Without Edge, the usual browser.
function ownWindow(link, env = process.env) {
  const edge = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)
    .map(dir => path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(f => fs.existsSync(f));
  if (!edge) return browse(link);
  start(edge, [`--app=${link}`, `--user-data-dir=${path.join(env.LOCALAPPDATA, 'Heat Watch', 'window')}`, '--start-maximized',
    '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required']);
}

async function main(argv) {
  const startup = argv.includes('--startup'); // right after Windows itself, everything is slow
  console.log('Opening Heat Watch...');
  const link = await installed(startup ? 180000 : 45000);
  if (link === 'denied' && startup) return; // this person has nothing to do with it
  const problem = pathToFileURL(path.join(__dirname, '..', 'problem.html')).href;
  ownWindow(link === 'denied' ? `${problem}#denied` : link || problem);
}

module.exports = { answers, browse, installed };
if (require.main === module) main(process.argv.slice(2));
