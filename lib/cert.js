// Certificates for the phone address, made here so that nothing has to be bought and no internet is needed.
//   root    what a phone is told to trust, once. Its key is thrown away as soon as the issuer is signed.
//   issuer  stays on this computer and signs the server's certificate again when an address changes or it runs out. It can
//           only vouch for private network addresses and this computer's own name: whoever steals it cannot pose as a bank.
//   server  what this computer shows to phones. One without the root shows a warning, which can be accepted.
'use strict';
const crypto = require('node:crypto');

const DAY = 86400000;
const YEARS = 10, SERVER_DAYS = 397; // Chrome and iPhones refuse server certificates that last much longer
const PRIVATE = [['10.0.0.0', '255.0.0.0'], ['172.16.0.0', '255.240.0.0'], ['192.168.0.0', '255.255.0.0'], ['127.0.0.0', '255.0.0.0']];
const INSIDE = ['local', 'internal', 'home.arpa']; // endings no web site on the internet can have

const size = n => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]);
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map(p => Buffer.from(p)));
  return Buffer.concat([Buffer.from([tag, ...size(body.length)]), body]);
};
const seq = (...parts) => der(0x30, ...parts);
const oid = dotted => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const n of rest) {
    const groups = [n & 127];
    for (let x = n >> 7; x; x >>= 7) groups.unshift((x & 127) | 128);
    bytes.push(...groups);
  }
  return der(0x06, bytes);
};
const time = ms => der(0x17, Buffer.from(new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z')); // UTCTime, to 2049
const extension = (id, value, critical) => seq(oid(id), ...(critical ? [[1, 1, 255]] : []), der(0x04, value));
const called = name => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(name)))));
const octets = ip => ip.split('.').map(Number);
const pem = (kind, bytes) => `-----BEGIN ${kind}-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${kind}-----\n`;
const newKey = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const spki = key => key.export({ type: 'spki', format: 'der' });
const keyId = key => crypto.createHash('sha256').update(spki(key)).digest().subarray(0, 20);

const USE = { // extensions, by what a certificate is for
  authority: below => [extension('2.5.29.19', seq([1, 1, 255], [2, 1, below]), true), extension('2.5.29.15', [3, 2, 2, 4], true)], // may sign certificates
  server: () => [extension('2.5.29.19', seq(), true), extension('2.5.29.15', [3, 2, 7, 0x80], true)], // may vouch for nothing else
};
const FOR_WEB = extension('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1')));

function sign({ name, key, by, days, now, extensions }) {
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, no leading zero
  const algorithm = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const body = seq(
    der(0xa0, [2, 1, 2]), der(0x02, serial), algorithm, called(by.name), seq(time(now - DAY), time(now + days * DAY)), called(name), spki(key),
    der(0xa3, seq(...extensions, extension('2.5.29.14', der(0x04, keyId(key))), extension('2.5.29.35', seq(der(0x80, keyId(crypto.createPublicKey(by.key))))))));
  return pem('CERTIFICATE', seq(body, algorithm, der(0x03, [0], crypto.sign('sha256', body, by.key))));
}

const ISSUER = 'Heat Watch issuer';

// names: DNS names this computer has. Returns { names, root, cert, key }: the certificates as PEM and the issuer's key.
function authority({ label = '', names = [], now = Date.now() } = {}) {
  const root = newKey(), issuer = newKey(), days = 365 * YEARS;
  const name = `Heat Watch ${label || new Date(now).toISOString().slice(0, 10)}`.slice(0, 60), by = { name, key: root.privateKey };
  const allowed = [...PRIVATE.map(([ip, mask]) => der(0x87, octets(ip), octets(mask))), ...[...names, ...INSIDE].map(n => der(0x82, Buffer.from(n)))];
  return {
    names, root: sign({ name, key: root.publicKey, by, days, now, extensions: USE.authority(1) }),
    cert: sign({ name: ISSUER, key: issuer.publicKey, by, days, now,
      extensions: [...USE.authority(0), FOR_WEB, extension('2.5.29.30', seq(der(0xa0, ...allowed.map(a => seq(a)))), true)] }),
    key: issuer.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

// A certificate for these IPv4 addresses and names. cert ends with the issuer's, which phones need to find the root.
function serverCertificate(from, { ips = [], names = [], days = SERVER_DAYS, now = Date.now() }) {
  const { publicKey, privateKey } = newKey();
  const cert = sign({ name: 'Heat Watch', key: publicKey, by: { name: ISSUER, key: crypto.createPrivateKey(from.key) }, days, now,
    extensions: [...USE.server(), FOR_WEB, extension('2.5.29.17', seq(...names.map(n => der(0x82, Buffer.from(n))), ...ips.map(ip => der(0x87, octets(ip)))))] });
  return { cert: cert + from.cert, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

module.exports = { authority, serverCertificate };
