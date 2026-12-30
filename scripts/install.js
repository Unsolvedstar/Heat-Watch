// Puts Heat Watch on a Windows computer for everyone who uses it, or takes it off again. "Install Heat Watch.cmd" starts this.
// Usage: node scripts/install.js [--show] [--quiet] [--data FOLDER] [--for GROUP]
//        node scripts/install.js --remove [--show] [--quiet]
//   --show         only list what would be done, with every command
//   --quiet        ask nothing (for software distribution; needs to be started as administrator)
//   --data FOLDER  take crew lists and shifts from there, for example from the second copy of a broken computer
//   --for GROUP    which Windows group may open the dashboard here; otherwise everyone who can sign in to this computer
'use strict';
const at = process.versions.node.split('.').map(Number); // old versions must be able to read this far
if (at[0] < 20 || (at[0] === 20 && at[1] < 10)) {
  console.error('Heat Watch needs Node.js 20.10 or newer. This computer has ' + process.versions.node + '.');
  process.exit(2);
}
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const ops = require('../lib/ops.js');
const guides = require('../lib/guide.js');
const { installed } = require('./open.js');

const ROOT = path.join(__dirname, '..');
const NAME = 'Heat Watch', PORT = 8443, KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Heat Watch';
// Windows accounts by number, because their names differ from language to language.
const SYSTEM = '*S-1-5-18', ADMINS = '*S-1-5-32-544', SERVICE = 'S-1-5-19', SIGNED_IN = '*S-1-5-4';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sleepNow = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// What belongs to the program. Never data, test data or anything else that may lie in the folder.
const PROGRAM = ['server.js', 'package.json', 'index.html', 'styles.css', 'phone.html', 'phone.css', 'phone.webmanifest', 'sw.js', 'check.html', 'problem.html',
  // LICENSE and NOTICE.md travel with every copy: the licence says whoever gets one gets its terms as well.
  'icon.svg', 'icon.ico', 'icon-192.png', 'icon-512.png', 'README.md', 'LICENSE', 'NOTICE.md', 'CITATION.cff', 'lib', 'src', 'docs', 'examples',
  'scripts/run.js', 'scripts/open.js', 'scripts/install.js', 'scripts/add-user.js', 'scripts/verify-audit.js'];
const NOT = [path.join('src', 'bridge.js')]; // an old page's

function filesOf(from, names = PROGRAM, not = NOT) {
  const out = [];
  const add = name => {
    if (not.includes(name)) return;
    const file = path.join(from, name);
    if (fs.statSync(file).isDirectory()) fs.readdirSync(file).forEach(n => add(path.join(name, n)));
    else out.push(name);
  };
  names.forEach(n => add(path.normalize(n)));
  return out;
}

// Written anew, not copied: a copy keeps the mark "from the internet", and Windows would ask about it every time.
function put(from, to, names) {
  for (const name of names) {
    fs.mkdirSync(path.dirname(path.join(to, name)), { recursive: true });
    fs.writeFileSync(path.join(to, name), fs.readFileSync(path.join(from, name)));
  }
}

function places(env = process.env) {
  const menu = path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), base = path.join(env.ProgramData, NAME);
  return { program: path.join(env.ProgramW6432 || env.ProgramFiles, NAME), base, data: path.join(base, 'data'), open: path.join(base, 'open'),
    desktop: path.join(env.PUBLIC, 'Desktop'), menu: path.join(menu, NAME), startup: path.join(menu, 'StartUp'), system: path.join(env.SystemRoot, 'System32') };
}

const xml = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
// Runs from the start of Windows, before anyone signs in, without a time limit, on battery too. The second trigger brings
// it back within a minute if it ever ends: a new one is not started while one runs.
const taskFile = place => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Keeps Heat Watch running: the monitoring of heat stress on this site.</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger><Repetition><Interval>PT1M</Interval></Repetition><StartBoundary>2026-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
    <BootTrigger><Enabled>true</Enabled></BootTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>${SERVICE}</UserId><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec>
    <Command>${xml(path.join(place.program, 'node.exe'))}</Command>
    <Arguments>scripts\\run.js --service &#34;${xml(place.base)}&#34;</Arguments>
    <WorkingDirectory>${xml(place.program)}</WorkingDirectory>
  </Exec></Actions>
</Task>
`;

const quoted = text => `'${text.replace(/'/g, "''")}'`; // for PowerShell
function icons(place) {
  const node = path.join(place.program, 'node.exe');
  const icon = (file, args, text, target = node) => `$l = $s.CreateShortcut(${quoted(file)}); $l.TargetPath = ${quoted(target)}; $l.Arguments = ${quoted(args)}; `
    + `$l.WorkingDirectory = ${quoted(place.program)}; $l.IconLocation = ${quoted(path.join(place.program, 'icon.ico'))}; $l.Description = ${quoted(text)}; $l.WindowStyle = 7; $l.Save()`;
  return ['$ErrorActionPreference = "Stop"', '$s = New-Object -ComObject WScript.Shell',
    icon(path.join(place.desktop, `${NAME}.lnk`), 'scripts\\open.js', 'Opens Heat Watch'),
    icon(path.join(place.menu, `${NAME}.lnk`), 'scripts\\open.js', 'Opens Heat Watch'),
    icon(path.join(place.menu, 'Heat Watch demo.lnk'), 'scripts\\run.js --demo', 'A made-up crew, to try things on. It keeps nothing.'),
    icon(path.join(place.menu, 'Heat Watch guides.lnk'), '', 'How to set up and use Heat Watch', path.join(place.program, 'guide', 'index.html')),
    icon(path.join(place.startup, `${NAME}.lnk`), 'scripts\\open.js --startup', 'Opens Heat Watch when someone signs in')].join('; ');
}

const remove = target => fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

// Each step: what it does in words, and either commands ("?" in front: it may fail) or something done here.
function installing({ place, from, node, licence, take, group, version, had, size }) {
  const { system, program, base } = place, fresh = `${program}.new`, old = `${program}.old`;
  const tool = name => path.join(system, name), powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const entry = (name, value, type = 'REG_SZ') => [tool('reg.exe'), 'add', KEY, '/v', name, '/t', type, '/d', String(value), '/f'];
  const own = `"${path.join(program, 'node.exe')}" "${path.join(program, 'scripts', 'install.js')}" --remove`;
  return [
    { text: `Copying the program to ${program}`, do() {
      remove(fresh);
      put(from, fresh, filesOf(from));
      fs.writeFileSync(path.join(fresh, 'node.exe'), fs.readFileSync(node));
      if (licence) fs.writeFileSync(path.join(fresh, 'node-licence.txt'), fs.readFileSync(licence));
      guides.write(path.join(fresh, 'guide')); // from the disk, they can be read when Heat Watch does not run
    } },
    had && { text: 'Stopping the version that runs now', run: stopping(place) },
    { text: 'Putting the new files in place', do() {
      remove(old);
      for (let tries = 0; ; tries++) {
        try {
          if (fs.existsSync(program)) fs.renameSync(program, old);
          break;
        } catch (e) { // a program that was just stopped, or a virus scanner, may hold on to it for a moment
          if (tries === 40) throw new Error(`Files in ${program} are in use (${e.code}). Close every Heat Watch window and install again.`);
          sleepNow(500);
        }
      }
      try {
        fs.renameSync(fresh, program);
      } catch (e) {
        if (fs.existsSync(old)) fs.renameSync(old, program);
        throw e;
      }
      try { remove(old); } catch { /* the next update takes it */ }
    } },
    { text: `Making ${base}, where crew lists and shifts are kept. Only Heat Watch and administrators can read them`,
      do() {
        if (fs.existsSync(base) && strange(base)) throw new Error(`${base} contains links to other folders. Remove it and install again.`);
        for (const dir of [place.data, place.open]) fs.mkdirSync(dir, { recursive: true });
      },
      run: [[tool('icacls.exe'), base, '/setowner', ADMINS, '/T', '/C', '/Q'],
        [tool('icacls.exe'), base, '/inheritance:r', '/grant:r', `${SYSTEM}:(OI)(CI)F`, `${ADMINS}:(OI)(CI)F`, `*${SERVICE}:(OI)(CI)M`, '/Q'],
        [tool('icacls.exe'), path.join(base, '*'), '/reset', '/T', '/C', '/Q'],
        [tool('icacls.exe'), place.open, '/grant:r', `${group || SIGNED_IN}:(OI)(CI)R`, '/Q']] },
    take && { text: `Taking along the crew list and shifts from ${take}`, do() {
      const release = ops.lock(take);
      try { put(take, place.data, filesOf(take, fs.readdirSync(take), ['server.lock', 'demo'])); } finally { release(); }
    } },
    { text: `Letting phones through the Windows firewall (port ${PORT}, not on public networks)`,
      run: [['?', tool('netsh.exe'), 'advfirewall', 'firewall', 'delete', 'rule', `name=${NAME}`],
        [tool('netsh.exe'), 'advfirewall', 'firewall', 'add', 'rule', `name=${NAME}`, 'dir=in', 'action=allow', `program=${path.join(program, 'node.exe')}`,
          'protocol=TCP', `localport=${PORT}`, 'profile=private,domain']] },
    { text: 'Starting it with Windows, before anyone signs in, and again if it ever stops', do(run) {
      const file = path.join(os.tmpdir(), `heat-watch-${crypto.randomUUID()}.xml`);
      fs.writeFileSync(file, `\uFEFF${taskFile(place)}`, 'utf16le');
      try { run([tool('schtasks.exe'), '/create', '/tn', NAME, '/xml', file, '/f']); } finally { fs.rmSync(file); }
      run([tool('schtasks.exe'), '/run', '/tn', NAME]);
    }, show: [`schtasks /create /tn "${NAME}" /xml FILE /f, with this file:`, ...taskFile(place).trim().split('\n').map(l => `  ${l}`)] },
    { text: 'Icons on the desktop and in the Start menu, and the dashboard opens when someone signs in', do() { fs.mkdirSync(place.menu, { recursive: true }); },
      run: [[powershell, '-NoProfile', '-NonInteractive', '-Command', icons(place)]] },
    { text: 'Adding it to the installed apps of Windows', run: [entry('DisplayName', NAME), entry('DisplayVersion', version), entry('Publisher', 'Heat Watch (prototype, not a safety device)'),
      entry('DisplayIcon', path.join(program, 'icon.ico')), entry('InstallLocation', program), entry('UninstallString', own), entry('QuietUninstallString', `${own} --quiet`),
      entry('NoModify', 1, 'REG_DWORD'), entry('NoRepair', 1, 'REG_DWORD'), entry('EstimatedSize', Math.round(size / 1024), 'REG_DWORD')] },
  ].filter(Boolean);
}

// Its own processes only, and not the one that is doing this.
function stopping({ system, program }) {
  const tool = name => path.join(system, name), node = path.join(program, 'node.exe');
  return [['?', tool('schtasks.exe'), '/change', '/tn', NAME, '/disable'], ['?', tool('schtasks.exe'), '/end', '/tn', NAME],
    ['?', path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), '-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq ${quoted(node)} -and $_.CommandLine -notlike '*install.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`]];
}

function removing({ place }) {
  const { system, program } = place, tool = name => path.join(system, name);
  return [
    { text: 'Stopping Heat Watch', run: [...stopping(place), ['?', tool('schtasks.exe'), '/delete', '/tn', NAME, '/f']] },
    { text: 'Closing the port in the Windows firewall', run: [['?', tool('netsh.exe'), 'advfirewall', 'firewall', 'delete', 'rule', `name=${NAME}`]] },
    { text: 'Taking away the icons', do() {
      for (const dir of [place.desktop, place.startup]) fs.rmSync(path.join(dir, `${NAME}.lnk`), { force: true });
      remove(place.menu);
    } },
    { text: 'Taking it out of the installed apps of Windows', run: [['?', tool('reg.exe'), 'delete', KEY, '/f']] },
    { text: `Deleting ${program}`, do() {
      if (!fs.existsSync(program)) return;
      if (!isOurs(program)) throw new Error(`${program} does not look like Heat Watch and was left alone.`);
      // This very program runs from there, so the last part happens a moment after it has ended.
      const later = `for /l %i in (1,1,60) do @(ping -n 2 127.0.0.1 >nul & rmdir /s /q "${program}" 2>nul & if not exist "${program}" exit)`;
      spawn(tool('cmd.exe'), ['/d', '/s', '/c', `"${later}"`], { cwd: system, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
    } },
  ];
}

// Is there a crew list with something in it? Without the rights to look the answer is no: the part that has them asks again.
function inUse(dir) {
  const file = path.join(dir, 'site.json');
  if (!fs.existsSync(file)) return false;
  try {
    const { name, workers, history } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Boolean(name || Object.keys(workers).length || history.length);
  } catch { return true; } // encrypted
}
const isOurs = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'heat-stress-profiler' && fs.existsSync(path.join(dir, 'server.js')); } catch { return false; } };
// Someone without rights could have made the folder first: with settings of theirs, or with a link to a folder they may not write in.
const strange = dir => fs.lstatSync(dir).isSymbolicLink() || fs.readdirSync(dir, { withFileTypes: true }).some(f => f.isSymbolicLink() || (f.isDirectory() && strange(path.join(dir, f.name))));
function owner(dir, system) {
  const script = `(Get-Acl -LiteralPath ${quoted(dir)}).GetOwner([Security.Principal.SecurityIdentifier]).Value`;
  return execFileSync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim();
}
const shown = command => command.filter(c => c !== '?').map((c, i) => (i === 0 ? path.basename(c, '.exe') : /[\s"]/.test(c) || !c ? `"${c}"` : c)).join(' ');

function command([first, ...rest]) {
  const [program, ...args] = first === '?' ? rest : [first, ...rest];
  try {
    execFileSync(program, args, { stdio: 'pipe', windowsHide: true, timeout: 90000 });
  } catch (e) {
    if (first === '?') return;
    throw new Error(`${path.basename(program)}: ${String(e.stderr || '').trim() || String(e.stdout || '').trim() || e.message}`.slice(0, 400));
  }
}

// Does the steps in order. The first one that fails ends it.
function perform(steps, { run = command, say }) {
  for (const step of steps) {
    try {
      step.do?.(run);
      step.run?.forEach(c => run(c));
    } catch (e) {
      say(`   NOT DONE  ${step.text}`);
      throw e;
    }
    say(`   OK  ${step.text}`);
  }
}

// ---- the window ----

const has = (argv, name) => argv.includes(`--${name}`);
const value = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

function isAdmin(system) {
  try { return /S-1-16-(12288|16384)\b/.test(execFileSync(path.join(system, 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })); } catch { return false; }
}
function taskExists(system) {
  try { execFileSync(path.join(system, 'schtasks.exe'), ['/query', '/tn', NAME], { stdio: 'ignore', windowsHide: true }); return true; } catch { return false; }
}

// Asks for Enter. False when there is nobody to ask.
const enter = question => new Promise(resolve => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('close', () => resolve(false));
  rl.question(`  ${question} `, () => { resolve(true); rl.close(); });
});

// Windows asks for permission; the part that has it works without a window, and what it says is shown here.
async function elevated(argv, system, say, verb = '-Verb RunAs') {
  const log = path.join(os.tmpdir(), `heat-watch-${crypto.randomUUID()}.txt`);
  fs.writeFileSync(log, '');
  const args = [__filename, '--log', log, ...argv].map(a => `"${a.replace(/"/g, '').replace(/\\$/, '\\\\')}"`).join(' ');
  const script = `try { $p = Start-Process -FilePath ${quoted(process.execPath)} -ArgumentList ${quoted(args)} ${verb ?? ''} -WindowStyle Hidden -PassThru; $null = $p.Handle; $p.WaitForExit(); exit $p.ExitCode } catch { exit 1223 }`;
  const child = spawn(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore' }); // in this window, or the question may stay hidden behind it
  let code = null, seen = 0;
  child.on('exit', c => { code = c; }).on('error', () => { code = 1; });
  const show = () => {
    const text = fs.readFileSync(log, 'utf8'), whole = text.lastIndexOf('\n') + 1;
    text.slice(seen, whole).split('\n').filter(Boolean).forEach(say);
    seen = Math.max(seen, whole);
  };
  while (code === null) { show(); await sleep(150); }
  show();
  fs.rmSync(log, { force: true });
  return code;
}

async function main(argv) {
  const quiet = has(argv, 'quiet'), log = value(argv, 'log'), removal = has(argv, 'remove');
  const say = log ? line => fs.appendFileSync(log, `${line}\n`) : line => console.log(line);
  if (process.platform !== 'win32') {
    say('This installs Heat Watch on Windows. On other systems start it with: npm start');
    return 2;
  }
  const place = places(), version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const own = value(argv, 'data'), lying = path.join(ROOT, 'data'), group = value(argv, 'for');
  const known = inUse(place.data);
  const from = own ? path.resolve(own) : fs.existsSync(path.join(lying, 'site.json')) ? lying : null;
  if (own && !fs.existsSync(path.join(from, 'site.json'))) {
    say(`  There is no crew list in ${from}. It should contain a file called site.json.`);
    return 2;
  }
  if (own && known && !removal) {
    say(`  This computer already has a crew list, in ${place.data}. Nothing was changed.\n  To use the one from ${from} instead: remove Heat Watch, rename that folder, and install again.`);
    return 2;
  }
  if (path.resolve(ROOT) === path.resolve(place.program) && !removal) {
    say('  This is the installed copy. To update it, open "Install Heat Watch" in the folder of the new version.');
    return 2;
  }
  const had = taskExists(place.system), take = known ? null : from;
  const licence = [path.join(ROOT, 'node-licence.txt'), path.join(path.dirname(process.execPath), 'LICENSE')].find(f => fs.existsSync(f));
  const steps = removal ? removing({ place }) : installing({ place, from: ROOT, node: process.execPath, licence, take, group, version, had, size: fs.statSync(process.execPath).size + 3e6 });

  if (has(argv, 'show')) {
    say(`${removal ? 'Removing' : 'Installing'} Heat Watch ${version} would do this. Nothing has been changed.\n`);
    steps.forEach((s, i) => {
      say(`${i + 1}. ${s.text}`);
      for (const line of [...(s.show ?? []), ...(s.run ?? []).map(shown)]) say(`     ${line}`);
    });
    return 0;
  }

  if (!log && !quiet) {
    say(removal ? `
  Remove Heat Watch ${version} from this computer?
  From then on nobody is monitored from here. Crew lists and shifts are not deleted:
  they stay in ${place.base}
` : `
  Heat Watch ${version}

  This puts Heat Watch on this computer, for everyone who uses it:
   - it starts by itself with Windows, and again if it ever stops
   - it opens when someone signs in, and with its icon on the desktop
   - phones on the same network can reach it
${had ? '\n  It is installed already: this puts the new version in its place. Crew lists and shifts stay.\n  The monitoring pauses for about half a minute.\n' : ''}${take ? `\n  The crew list and shifts in ${take} are taken along.\n` : ''}
  Windows will ask for permission, which needs an administrator.
  Prototype, not a medical or safety device.
`);
    if (!await enter(removal ? 'Press Enter to remove it, or close this window.' : 'Press Enter to install, or close this window.')) {
      say('\n  Nothing was changed.');
      return 2;
    }
    say('');
  }

  if (!isAdmin(place.system)) {
    if (log || quiet) {
      say('  This needs an administrator. Nothing was changed.');
      return 5;
    }
    if (/^\\\\(?!\?\\[A-Za-z]:)/.test(fs.realpathSync.native(ROOT))) {
      say('  Copy this folder to the computer itself first, for example to Downloads, and open it there.\n  An administrator may not see the network folder you are in now.');
      return 2;
    }
    say('  Windows asks for permission now. If you do not see it, look for a shield at the bottom of the screen.\n');
    const code = await elevated(argv.map((a, i) => (argv[i - 1] === '--data' ? path.resolve(a) : a)), place.system, say);
    if (code === 1223) {
      say(`  Nothing was changed: an administrator did not give permission.${removal ? '' : `

  Without one you can still use Heat Watch: open "Start Heat Watch" in this folder and leave its window open.
  Phones can only connect if whoever looks after this computer opens port ${PORT} in the firewall.`}`);
      return 2;
    }
    if (code === 0 && !removal) spawn(path.join(process.env.SystemRoot, 'explorer.exe'), [path.join(place.desktop, `${NAME}.lnk`)], { detached: true, stdio: 'ignore' }).unref(); // as the person, not as administrator
    return code;
  }

  try {
    // Both before anything is changed.
    if (!removal && fs.existsSync(place.base) && ![SYSTEM, ADMINS].includes(`*${owner(place.base, place.system)}`)) throw new Error(`${place.base} was not made by this installer. Look at what is in it, move it away and install again.`);
    if (take) ops.lock(take)(); // fails while Heat Watch still runs from that folder
    perform(steps, { say });
    if (removal) {
      say(`\n  Heat Watch is removed. Crew lists and shifts are still in ${place.base}\n  An administrator can delete that folder. It holds health information.`);
      return 0;
    }
    if (!await installed(60000)) throw new Error(`It is installed but does not answer yet. The reason is at the end of ${path.join(place.base, 'log.txt')}`);
    say(`   OK  Heat Watch is running\n\n  Done. Next: open Heat Watch with its icon on the desktop, choose Set up and follow the first steps.\n  You can delete this folder now. Keep the zip file for another computer.`);
    if (!log && !quiet) spawn(path.join(process.env.SystemRoot, 'explorer.exe'), [path.join(place.desktop, `${NAME}.lnk`)], { detached: true, stdio: 'ignore' }).unref();
    return 0;
  } catch (e) {
    say(`\n  ${e.message}`);
    if (had && !removal) for (const what of ['/enable', '/run']) command(['?', path.join(place.system, 'schtasks.exe'), ...(what === '/run' ? ['/run', '/tn', NAME] : ['/change', '/tn', NAME, '/enable'])]); // the old version goes on
    return 3;
  }
}

module.exports = { PROGRAM, elevated, filesOf, icons, installing, perform, places, put, removing, taskFile };
if (require.main === module) {
  const argv = process.argv.slice(2);
  main(argv).catch(e => { console.error(`\n  ${e.message}`); return 3; }).then(async code => {
    if (!has(argv, 'quiet') && !has(argv, 'log') && !has(argv, 'show') && process.stdin.isTTY) await enter('\n  Press Enter to close this window.');
    process.exit(code);
  });
}
