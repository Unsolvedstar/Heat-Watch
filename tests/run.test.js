// The launcher: brings the server back after a crash or a hang, and leaves nothing behind.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { keepRunning } = require('../scripts/run.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, what) {
  for (const end = Date.now() + 15000; Date.now() < end; await sleep(50)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

test('a killed server comes back at the same address with the same token and shift', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-run-'));
  const launcher = spawn(process.execPath, [path.join(__dirname, '../scripts/run.js'), '--no-browser', '--data', dir, '--port', '0', '--new-shift'],
    { env: { ...process.env, HEAT_TOKEN: 'launcher-test-token' } });
  t.after(() => launcher.kill());
  let output = '';
  for (const s of [launcher.stdout, launcher.stderr]) s.on('data', d => { output += d; });
  const link = await until(() => output.match(/http:\/\/\S+/)?.[0], 'the link');
  const call = (action, body) => fetch(`${new URL(link).origin}/api/${action}`, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer launcher-test-token' }, body: body && JSON.stringify(body) }).then(r => r.json()).catch(() => null);
  await call('samples', { worker_id: 'A', hr_bpm: 80 });
  const lock = path.join(dir, 'server.lock');
  const first = Number(fs.readFileSync(lock, 'utf8'));
  process.kill(first, 'SIGKILL');
  await until(() => /running again/.test(output), 'the restart');
  const state = await until(() => call('state'), 'an answer');
  assert.deepStrictEqual(state.workers.map(w => [w.id, w.duty]), [['A', 'on']], 'the shift goes on');
  const second = Number(fs.readFileSync(lock, 'utf8'));
  assert.notStrictEqual(second, first);
  launcher.kill('SIGKILL');
  await until(() => { try { process.kill(second, 0); return false; } catch { return true; } }, 'the server to end with its launcher');
});

test('a server that hangs is replaced, and one that keeps stopping is given up on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-hang-'));
  const fake = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `require('node:http').createServer((q, r) => r.end()).listen(0, '127.0.0.1', function () {
      const address = 'http://127.0.0.1:' + this.address().port; process.send({ link: address, address }); ${body} });
      process.on('disconnect', () => process.exit());`);
    return file;
  };
  const watch = (server, enough) => new Promise(resolve => {
    const seen = [];
    const add = what => { seen.push(what); if (seen.length === enough || what.startsWith('gone')) { running.stop(); resolve(seen); } };
    const running = keepRunning({ server, checkMs: 60, waitMs: 10, say: () => {}, onReady: (link, first) => add(first ? 'up' : 'again'), onGone: why => add(`gone: ${why}`) });
  });
  assert.deepStrictEqual(await watch(fake('hang.js', 'setTimeout(() => { for (;;); }, 50);'), 2), ['up', 'again']);
  assert.deepStrictEqual(await watch(fake('crash.js', 'setTimeout(() => process.exit(1), 20);'), 9), ['up', 'again', 'again', 'again', 'gone: keeps stopping']);
  fs.writeFileSync(path.join(dir, 'never.js'), 'process.exit(1)');
  assert.deepStrictEqual(await watch(path.join(dir, 'never.js'), 9), ['gone: could not start']);
});
