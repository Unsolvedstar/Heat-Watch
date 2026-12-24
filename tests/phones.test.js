// Everything between a worker's strap and the server: codes, certificate, addresses and Bluetooth.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { authority, serverCertificate } = require('../lib/cert.js');
const { Network, addresses } = require('../lib/network.js');
const { encode } = require('../src/qr.js');
const { Sensors, CORE_SERVICE, PRACTICE } = require('../src/ble.js');
const { fit } = require('../scripts/tune.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('a phone that trusts this site trusts its certificate, and nothing else signed with it', () => {
  const from = authority({ label: 'Example mine', names: ['heatwatch.mine.example'] });
  const root = new crypto.X509Certificate(from.root), issuer = new crypto.X509Certificate(from.cert);
  assert.strictEqual(root.subject, 'CN=Heat Watch Example mine');
  assert.ok(root.ca && root.verify(root.publicKey) && issuer.ca && issuer.verify(root.publicKey) && issuer.checkPrivateKey(crypto.createPrivateKey(from.key)));
  assert.ok(!JSON.stringify(from).includes(root.fingerprint256) && Object.keys(from).join() === 'names,root,cert,key', 'the key of the root is not kept');
  const { cert, key } = serverCertificate(from, { ips: ['192.168.1.20', '10.0.0.5'], names: ['heatwatch.mine.example'] });
  const x = new crypto.X509Certificate(cert);
  assert.ok(x.checkIP('192.168.1.20') && x.checkIP('10.0.0.5') && !x.checkIP('192.168.1.21') && x.checkHost('heatwatch.mine.example'));
  assert.ok(x.verify(issuer.publicKey) && x.checkPrivateKey(crypto.createPrivateKey(key)));
  assert.strictEqual(x.ca, false);
  const days = (Date.parse(x.validTo) - Date.now()) / 86400000;
  assert.ok(days > 396 && days < 398, 'Chrome refuses more than 398');
});

const HOST = '127.0.0.1';
// Asks a server the way a phone would that has only this root.
const get = (port, ca, host = HOST) => new Promise((resolve, reject) => {
  https.get({ host: HOST, port, path: '/', ca, agent: false, servername: /[a-z]/.test(host) ? host : '', checkServerIdentity: (_, c) => tls.checkServerIdentity(host, c) },
    res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
});
const network = (dir, more = {}) => new Network({ dir, handler: (req, res) => res.end('hello'), port: 0, host: HOST, isPublic: async () => false, ...more });
const rootOf = n => new crypto.X509Certificate(n.root()).toString();

test('phones get an encrypted address that can be switched off, with a root that is kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-net-')), copy = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-net-'));
  const first = network(dir, { about: () => ({ mirrorDir: copy }) });
  assert.strictEqual(first.status().on, false);
  await first.set(true);
  await first.set(true); // twice is harmless
  const root = rootOf(first), { port } = first;
  assert.strictEqual(await get(port, root), 200);
  await assert.rejects(get(port), /self-signed|local issuer/i);
  assert.match(first.status().fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  await first.set(false);
  await assert.rejects(get(port, root));
  // Another start, and another computer with only the second copy: the phones need nothing new.
  for (const place of [dir, copy]) {
    const next = network(place);
    await next.set(true);
    assert.strictEqual(await get(next.port, root), 200);
    await next.set(false);
  }
});

test('a certificate is renewed in time, and one forged for another name is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-net-'));
  const n = network(dir);
  await n.set(true);
  const root = rootOf(n), before = n.kept.server.cert;
  n.refresh();
  assert.strictEqual(n.kept.server.cert, before, 'nothing to do yet');
  n.kept.server = serverCertificate(n.kept, { ips: [HOST], days: 20 });
  n.refresh();
  assert.ok((Date.parse(new crypto.X509Certificate(n.kept.server.cert).validTo) - Date.now()) / 86400000 > 390);
  assert.strictEqual(await get(n.port, root), 200);
  for (const wrong of [{ names: ['www.bank.example'] }, { ips: ['8.8.8.8'] }]) {
    n.server.setSecureContext(serverCertificate(n.kept, wrong));
    await assert.rejects(get(n.port, root, wrong.names?.[0] ?? wrong.ips[0]), /permitted subtree violation/);
  }
  await n.set(false);
});

test('a name on the network is covered too, and the mine may bring its own certificate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heat-net-')), about = { name: '' };
  const n = network(dir, { about: () => about });
  await n.set(true);
  const old = rootOf(n);
  about.name = 'heatwatch.mine.example';
  assert.strictEqual(n.status().name, 'heatwatch.mine.example');
  assert.notStrictEqual(rootOf(n), old, 'the old one could not vouch for this name');
  assert.strictEqual(await get(n.port, rootOf(n), 'heatwatch.mine.example'), 200);
  await n.set(false);
  const theirs = authority({ label: 'the mine' }), made = serverCertificate(theirs, { ips: [HOST] }), file = name => path.join(dir, name);
  fs.writeFileSync(file('own.crt'), made.cert);
  fs.writeFileSync(file('own.key'), made.key);
  const own = network(dir, { own: { cert: file('own.crt'), key: file('own.key') } });
  await own.set(true);
  assert.strictEqual(await get(own.port, theirs.root), 200);
  assert.deepStrictEqual([own.root(), own.status().own, own.status().fingerprint], [null, true, null]);
  await own.set(false);
});

test('Windows is asked whether it calls the network public', async () => {
  const n = network(fs.mkdtempSync(path.join(os.tmpdir(), 'heat-net-')), { isPublic: async () => true });
  await n.set(true);
  await sleep(5);
  assert.strictEqual(n.status().public, true);
  await n.set(false);
});

test('the likeliest network address comes first', () => {
  const ip = (address, internal = false) => [{ family: 'IPv4', address, internal }];
  assert.deepStrictEqual(addresses({
    'Loopback': ip('127.0.0.1', true), 'vEthernet (WSL)': ip('172.28.0.1'), 'Ethernet 3': ip('169.254.7.7'),
    'Mobile': ip('41.13.2.2'), 'Wi-Fi': ip('192.168.0.12'), 'v6': [{ family: 'IPv6', address: 'fe80::1', internal: false }],
  }), ['192.168.0.12', '41.13.2.2', '172.28.0.1']);
});

// These grids were read back correctly by two independent decoders (ZXing and OpenCV).
test('codes are drawn as before, and an impossible length is refused', () => {
  const link = 'https://192.168.1.20:8443/phone.html#pair=abcdefghijklmnopqrstuvwxyz012345';
  const grid = encode(link);
  assert.strictEqual(grid.length, 37);
  assert.strictEqual(crypto.createHash('sha256').update(JSON.stringify(grid)).digest('hex').slice(0, 16), 'd9616727a8d365f0');
  assert.throws(() => encode('x'.repeat(400)));
});

// A stand-in for the browser's Bluetooth: services is { name: characteristic }, and PRACTICE sits inside heart_rate.
function fakeDevice(name, services) {
  const device = Object.assign(new EventTarget(), { name });
  const characteristic = bytes => ({
    startNotifications: async () => {}, readValue: async () => new DataView(new Uint8Array(bytes).buffer),
  });
  device.sources = Object.fromEntries(Object.entries(services).map(([s, bytes]) => [s, characteristic(bytes)]));
  const find = name => {
    if (!device.sources[name]) throw Object.assign(new Error('none'), { name: 'NotFoundError' });
    return device.sources[name];
  };
  device.fails = 0;
  device.gatt = {
    connected: false,
    connect: async () => {
      if (device.fails-- > 0) throw new Error('out of range');
      device.gatt.connected = true;
      return device.gatt;
    },
    getPrimaryService: async s => ({ service: find(s), getCharacteristic: async c => find(c === PRACTICE ? c : s) }),
    disconnect: () => { device.gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
  };
  device.send = (s, bytes) => device.sources[s].oncharacteristicvaluechanged({ target: { value: new DataView(new Uint8Array(bytes).buffer) } });
  return device;
}

test('straps are connected, reconnected after a drop, and let go when the shift ends', async t => {
  const strap = fakeDevice('Strap', { heart_rate: [], battery_service: [64] });
  const core = fakeDevice('CORE', { [CORE_SERVICE]: [] });
  const lamp = fakeDevice('Lamp', {});
  let pick = strap;
  Object.defineProperty(globalThis, 'navigator', { value: { bluetooth: { requestDevice: async () => pick } }, configurable: true });
  t.after(() => { delete globalThis.navigator; });
  const seen = [];
  const sensors = new Sensors({ onHeartRate: r => seen.push(r.hr), onCore: r => seen.push(r.core), onChange: () => {}, retryMs: 5 });
  assert.strictEqual(await sensors.add(), 'Strap');
  strap.send('heart_rate', [0x16, 96]);
  await sleep(1);
  assert.deepStrictEqual([seen, sensors.list()], [[96], [{ name: 'Strap', up: true, battery: 64 }]]);
  await assert.rejects(sensors.add(), /already connected/);
  pick = lamp;
  await assert.rejects(sensors.add(), /neither heart rate nor CORE/);
  assert.strictEqual(lamp.gatt.connected, false, 'a device that is no use is let go');
  pick = core;
  await sensors.add();
  core.send(CORE_SERVICE, [0x00, 0x19, 0x0f]);
  assert.strictEqual(seen.at(-1), 38.65);
  strap.fails = 2;
  strap.gatt.disconnect();
  assert.strictEqual(sensors.list()[0].up, false);
  await sleep(60);
  assert.strictEqual(sensors.list()[0].up, true, 'back after two failed tries');
  sensors.stop();
  await sleep(20);
  assert.deepStrictEqual([strap.gatt.connected, core.gatt.connected, sensors.list().length], [false, false, 0]);
});

test('a practice strap is known by its mark before any of its readings are used', async t => {
  const laptop = fakeDevice('Laptop', { heart_rate: [], [PRACTICE]: [] }), strap = fakeDevice('Strap', { heart_rate: [] });
  let pick = laptop, refuse = null;
  Object.defineProperty(globalThis, 'navigator', { value: { bluetooth: { requestDevice: async () => pick } }, configurable: true });
  t.after(() => { delete globalThis.navigator; });
  const seen = [];
  const check = practice => {
    seen.push(practice);
    if (practice === refuse) throw new Error('not together');
  };
  const sensors = new Sensors({ onHeartRate: r => seen.push(r.hr), onCore: r => seen.push(r.core), onChange: () => {}, check, retryMs: 5 });
  await sensors.add();
  laptop.send('heart_rate', [0x16, 168]);
  laptop.send(PRACTICE, [0x04, 0x1e, 0x0f, 4]); // what scripts/strap.ps1 sends while overheating
  pick = strap;
  refuse = false;
  await assert.rejects(sensors.add(), /not together/);
  assert.deepStrictEqual([seen, strap.gatt.connected, strap.sources.heart_rate.oncharacteristicvaluechanged], [[true, 168, 38.7, false], false, undefined]);
  sensors.stop();
});

test('the fitting code recovers known coefficients', () => {
  let seed = 7;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const rows = Array.from({ length: 20000 }, () => {
    const core = 37 + 2 * random(), effort = random();
    return { core, effort, y: random() < 1 / (1 + Math.exp(-(-116 + 3 * core + 2 * effort))) ? 1 : 0 };
  });
  const { core, effort } = fit(rows, ['core', 'effort']);
  assert.ok(Math.abs(core - 3) < 0.2 && Math.abs(effort - 2) < 0.2, `${core}, ${effort}`);
});
