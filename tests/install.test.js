// The installer, in temporary folders. Nothing here changes Windows: its commands are recorded, not run,
// apart from those that only check something or write into the temporary folder.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { filesOf, icons, installing, perform, places, removing, taskFile, elevated } = require('../scripts/install.js');
const { installed } = require('../scripts/open.js');

const ROOT = path.join(__dirname, '..');
const windows = { skip: process.platform !== 'win32' && 'only on Windows' };
const powershell = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, what) {
  for (const end = Date.now() + 20000; Date.now() < end; await sleep(50)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

function computer() {
  const disk = fs.mkdtempSync(path.join(os.tmpdir(), 'heat install \' '));
  const place = places({ ProgramData: path.join(disk, 'ProgramData'), ProgramFiles: path.join(disk, 'Program Files'), PUBLIC: path.join(disk, 'Public'), SystemRoot: process.env.SystemRoot || '/' });
  for (const dir of [place.desktop, place.startup]) fs.mkdirSync(dir, { recursive: true });
  const node = path.join(disk, 'some-node.exe');
  fs.writeFileSync(node, 'the program that runs it');
  const ran = [], lines = [];
  const install = options => perform(installing({ place, from: ROOT, node, version: '9.9.9', size: 1e6, ...options }), { run: c => ran.push(c.map(String)), say: l => lines.push(l) });
  return { disk, place, ran, lines, install };
}

test('the program is copied whole, without data, tests or anything else that lies in the folder', () => {
  const files = filesOf(ROOT).map(f => f.replaceAll('\\', '/'));
  const served = [...fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').matchAll(/\['([\w.-]+\.\w+)', '(?:text|image|application)/g)].map(m => m[1]);
  assert.ok(served.length > 9 && served.every(f => files.includes(f)), 'every page the server hands out');
  const needed = new Set();
  const follow = file => {
    if (needed.has(file)) return;
    needed.add(file);
    for (const [, name] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/require\('(\.[^']+)'\)/g)) follow(path.posix.join(path.posix.dirname(file), name));
  };
  ['server.js', 'scripts/run.js', 'scripts/open.js', 'scripts/install.js', 'scripts/add-user.js', 'scripts/verify-audit.js'].forEach(follow);
  assert.deepStrictEqual([...needed].filter(f => !files.includes(f)), [], 'and every file those need');
  assert.deepStrictEqual(files.filter(f => /^(data|datasets|tests|dist|walkthrough|\.git)|\.pem$|users.*\.json$|bridge|e2e/.test(f)), []);
});

test('installing puts the program, a protected folder, the task, the firewall rule and the icons in place', () => {
  const { place, ran, lines, install, disk } = computer();
  const before = path.join(disk, 'before');
  for (const [name, text] of [['site.json', '{"name":"Our mine"}'], ['shift.jsonl', 'a shift'], ['server.lock', '999999999'], ['demo/x.jsonl', 'made up']]) {
    fs.mkdirSync(path.dirname(path.join(before, name)), { recursive: true });
    fs.writeFileSync(path.join(before, name), text);
  }
  install({ take: before, group: 'MINE\\Control room' });
  assert.ok(lines.every(l => l.startsWith('   OK')) && lines.length === 8, lines.join('\n'));
  assert.strictEqual(fs.readFileSync(path.join(place.program, 'node.exe'), 'utf8'), 'the program that runs it');
  assert.ok(fs.existsSync(path.join(place.program, 'src', 'app.js')) && !fs.existsSync(`${place.program}.new`) && !fs.existsSync(`${place.program}.old`));
  assert.deepStrictEqual(fs.readdirSync(place.data).sort(), ['shift.jsonl', 'site.json'], 'the crew list and shifts come along, without the lock and the demo');
  assert.ok(fs.existsSync(path.join(before, 'site.json')), 'and stay where they were');

  const said = ran.map(c => c.filter(x => x !== '?').map((x, i) => (i ? x : path.basename(x, '.exe'))).join(' '));
  const only = said.find(c => c.includes('/inheritance:r'));
  assert.ok(only.includes('*S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M') && !/S-1-5-(4|11|32-545)\b|S-1-1-0/.test(only), 'nobody else may read the readings');
  assert.ok(said.some(c => c.startsWith('icacls') && c.includes(`${place.open} /grant:r MINE\\Control room:(OI)(CI)R`)), 'only this group may open the dashboard');
  assert.match(said.find(c => c.includes('add rule')), /dir=in action=allow program=.*node\.exe protocol=TCP localport=8443 profile=private,domain$/);
  assert.ok(said.some(c => /^schtasks \/create \/tn Heat Watch \/xml .* \/f$/.test(c)) && said.includes('schtasks /run /tn Heat Watch'));
  assert.ok(said.some(c => c.includes('UninstallString') && c.includes('--remove')));
  assert.ok(!said.some(c => c.includes('/end')), 'nothing to stop the first time');
});

test('a crew list from elsewhere is taken only where there is none yet', windows, () => {
  const { disk, place } = computer(), other = path.join(disk, 'second copy');
  const list = (dir, data) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'site.json'), typeof data === 'string' ? data : JSON.stringify({ name: '', workers: {}, history: [], ...data })); };
  const show = () => {
    try {
      return [0, execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'install.js'), '--show', '--data', other], { encoding: 'utf8', env: { ...process.env, ProgramData: path.dirname(place.base) } })];
    } catch (e) { return [e.status, e.stdout]; }
  };
  assert.match(show()[1], /There is no crew list in .*second copy/);
  list(other, { workers: { A: {} } });
  assert.ok(show()[1].includes(`Taking along the crew list and shifts from ${other}`));
  list(place.data, {}); // Heat Watch has run here, but nobody has put anything in
  assert.ok(show()[1].includes(`Taking along the crew list and shifts from ${other}`));
  for (const data of [{ workers: { B: {} } }, { history: [{}] }, { name: 'Shaft 3' }, 'encrypted']) {
    list(place.data, data);
    const [code, text] = show();
    assert.ok(code === 2 && /already has a crew list, in .*Nothing was changed/.test(text), text);
  }
});

test('an update replaces the program and leaves crew lists, shifts and settings alone', () => {
  const { place, ran, lines, install } = computer();
  install({});
  fs.writeFileSync(path.join(place.data, 'site.json'), '{"name":"Our mine"}');
  fs.writeFileSync(path.join(place.base, 'settings.json'), '{"options":["--retain-days","30"]}');
  fs.writeFileSync(path.join(place.program, 'left-over.js'), 'from the old version');
  ran.length = lines.length = 0;
  install({ had: true });
  assert.ok(!fs.existsSync(path.join(place.program, 'left-over.js')) && fs.existsSync(path.join(place.program, 'server.js')));
  assert.strictEqual(fs.readFileSync(path.join(place.data, 'site.json'), 'utf8'), '{"name":"Our mine"}');
  assert.ok(fs.existsSync(path.join(place.base, 'settings.json')));
  assert.match(lines.join('\n'), /Copying the program[^]*Stopping the version that runs now[^]*Putting the new files in place/, 'copied before anything is stopped');
  assert.ok(ran.some(c => c.includes('/disable')), 'or Windows would start the old version again meanwhile');
});

test('a step that fails ends the installation and says which', () => {
  const { place, lines } = computer();
  const steps = [{ text: 'First', run: [['fine']] }, { text: 'Second', run: [['breaks']] }, { text: 'Third', run: [['never']] }], ran = [];
  assert.throws(() => perform(steps, { say: l => lines.push(l), run: ([c]) => { ran.push(c); if (c === 'breaks') throw new Error('Access is denied.'); } }), /Access is denied/);
  assert.deepStrictEqual([ran, lines], [['fine', 'breaks'], ['   OK  First', '   NOT DONE  Second']]);
  // A folder that someone prepared with a link in it is not used.
  fs.mkdirSync(place.base, { recursive: true });
  fs.symlinkSync(os.tmpdir(), path.join(place.base, 'data'), 'junction');
  const { text } = installing({ place, from: ROOT, node: __filename, version: '1', size: 1 }).find(s => s.text.startsWith('Making'));
  assert.throws(() => perform(installing({ place, from: ROOT, node: __filename, version: '1', size: 1 }).filter(s => s.text === text), { say() {}, run() {} }), /links to other folders/);
});

test('Windows accepts the task, without it being registered', windows, () => {
  const { place, disk } = computer(), file = path.join(disk, 'task.xml');
  fs.writeFileSync(file, `\uFEFF${taskFile(place)}`, 'utf16le');
  const out = powershell(`$s = New-Object -ComObject Schedule.Service; $s.Connect(); $t = $s.NewTask(0); $t.XmlText = [IO.File]::ReadAllText('${file.replace(/'/g, "''")}');
    $null = $s.GetFolder('\\').RegisterTaskDefinition('Heat Watch check only', $t, 1, $null, $null, 5);
    $r = $t.Triggers | ForEach-Object { "$($_.Type):$($_.Repetition.Interval)" }; $a = $t.Actions.Item(1);
    "$($t.Principal.UserId)|$($r -join ',')|$($t.Settings.ExecutionTimeLimit)|$($t.Settings.MultipleInstances)|$($t.Settings.DisallowStartIfOnBatteries)|$($a.Path)|$($a.Arguments)"`);
  const [user, triggers, limit, more, battery, program, args] = out.split('|');
  assert.match(user, /S-1-5-19|LOCAL SERVICE/i);
  assert.deepStrictEqual([triggers, limit, more, battery], ['1:PT1M,8:', 'PT0S', '2', 'False']);
  assert.deepStrictEqual([program, args], [path.join(place.program, 'node.exe'), `scripts\\run.js --service "${place.base}"`]);
});

test('the icons start the installed copy', windows, () => {
  const { place } = computer();
  fs.mkdirSync(place.menu, { recursive: true });
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', icons(place)]);
  const read = file => powershell(`$l = (New-Object -ComObject WScript.Shell).CreateShortcut('${file.replace(/'/g, "''")}'); "$($l.TargetPath)|$($l.Arguments)|$($l.WorkingDirectory)|$($l.IconLocation)"`).split('|');
  const at = path.join(place.program, 'node.exe'), icon = `${path.join(place.program, 'icon.ico')},0`;
  assert.deepStrictEqual(read(path.join(place.desktop, 'Heat Watch.lnk')), [at, 'scripts\\open.js', place.program, icon]);
  assert.deepStrictEqual(read(path.join(place.startup, 'Heat Watch.lnk')), [at, 'scripts\\open.js --startup', place.program, icon]);
  assert.deepStrictEqual(fs.readdirSync(place.menu).sort(), ['Heat Watch demo.lnk', 'Heat Watch guides.lnk', 'Heat Watch.lnk']);
});

test('removing takes the program and the icons, and keeps crew lists and shifts', windows, async () => {
  const { place, install, ran } = computer();
  install({});
  fs.writeFileSync(path.join(place.data, 'site.json'), '{}');
  for (const file of [path.join(place.desktop, 'Heat Watch.lnk'), path.join(place.startup, 'Heat Watch.lnk'), path.join(place.startup, 'Another.lnk')]) fs.writeFileSync(file, '');
  ran.length = 0;
  perform(removing({ place }), { run: c => ran.push(c), say() {} });
  assert.ok(ran.some(c => c.includes('/delete') && c.includes('/tn')) && ran.some(c => c.includes('delete') && c.includes('rule')));
  await until(() => !fs.existsSync(place.program), 'the program to go');
  assert.deepStrictEqual([fs.existsSync(path.join(place.data, 'site.json')), fs.readdirSync(place.desktop), fs.readdirSync(place.startup), fs.existsSync(place.menu)], [true, [], ['Another.lnk'], false]);

  fs.mkdirSync(place.program, { recursive: true });
  fs.writeFileSync(path.join(place.program, 'holiday.jpg'), '');
  assert.throws(() => perform(removing({ place }), { run() {}, say() {} }), /does not look like Heat Watch/);
  assert.ok(fs.existsSync(path.join(place.program, 'holiday.jpg')));
});

test('the part with administrator rights reports to the window that asked', windows, async () => {
  const lines = [], system = path.join(process.env.SystemRoot, 'System32');
  assert.strictEqual(await elevated(['--show', '--for', 'MINE\\Control room'], system, l => lines.push(l), null), 0, 'started here without asking for rights, only to list');
  assert.ok(lines[0].includes('Nothing has been changed') && lines.some(l => l.includes('MINE\\Control room:(OI)(CI)R')), lines.join('\n'));
});

test('the installed copy runs on its own: one folder, a log, a link for the icon, and the same link after a crash', async t => {
  const { place, install } = computer();
  install({});
  const env = { ...process.env, ProgramData: path.dirname(place.base) };
  delete env.HEAT_TOKEN;
  fs.writeFileSync(path.join(place.base, 'settings.json'), `\uFEFF${JSON.stringify({ options: ['--port', '0'] })}`);
  const run = () => spawn(process.execPath, [path.join(place.program, 'scripts', 'run.js'), '--service', place.base], { env, stdio: 'ignore' });
  let service = run();
  t.after(() => service.kill());
  const file = path.join(place.open, 'link.json'), log = () => fs.readFileSync(path.join(place.base, 'log.txt'), 'utf8');
  const link = await until(() => installed(0, file), 'the link');
  const { origin, hash } = new URL(link), headers = { Authorization: `Bearer ${hash.slice(7)}` };
  const setup = await (await fetch(`${origin}/api/setup`, { headers })).json();
  assert.deepStrictEqual([setup.computer.service, setup.computer.dir], [true, place.data]);
  for (const page of ['/', '/phone.html', '/check.html', '/styles.css', '/sw.js', '/src/app.js', '/src/papers.js', '/icon-192.png']) assert.strictEqual((await fetch(origin + page)).status, 200, page);
  assert.ok(!log().includes(hash.slice(7)), 'the log can be sent to someone without giving access');

  service.kill('SIGKILL');
  await until(async () => !(await installed(0, file)), 'it to stop');
  service = run();
  const again = await until(() => installed(0, file), 'the link after a restart');
  assert.strictEqual(new URL(again).hash, hash, 'open dashboards and icons go on working');

  service.kill('SIGKILL');
  await until(async () => !(await installed(0, file)), 'it to stop');
  fs.writeFileSync(path.join(place.base, 'settings.json'), '{ "options": [');
  service = run();
  assert.strictEqual(await new Promise(r => service.on('exit', r)), 1);
  assert.match(log(), /settings\.json cannot be used/);
});

test('the icon follows only a link of this computer', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-link-')), 'link.json');
  assert.strictEqual(await installed(0, file), '');
  const server = require('node:http').createServer((q, r) => r.end()).listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  const address = `http://127.0.0.1:${server.address().port}`;
  const tries = { [`${address}/#token=abcDEF-_123`]: true, [`${address}/#token=x&calc`]: false, [`${address}/ & calc #token=abc`]: false, 'http://elsewhere.example/#token=abc': false };
  for (const [link, good] of Object.entries(tries)) {
    fs.writeFileSync(file, JSON.stringify({ link, address }));
    assert.strictEqual(await installed(0, file), good ? link : '', link);
  }
  server.close();
});
