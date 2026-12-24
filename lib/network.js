// Lets phones and other computers on the same network reach Heat Watch, always over HTTPS.
'use strict';
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { authority, serverCertificate } = require('./cert.js');
const secure = require('./secure.js');

const VIRTUAL = /vethernet|virtualbox|vmware|wsl|docker|hyper-v|tailscale|zerotier|vpn|tap|tun/i;
const PRIVATE = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./;
const RENEW_DAYS = 30; // before the certificate runs out
const FILE = 'phone-certificates.json';

// This computer's addresses, the likeliest one first.
function addresses(interfaces = os.networkInterfaces()) {
  const found = Object.entries(interfaces).flatMap(([name, list]) => list
    .filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map(a => ({ ip: a.address, rank: (VIRTUAL.test(name) ? 2 : 0) + (PRIVATE.test(a.address) ? 0 : 1) })));
  return found.sort((a, b) => a.rank - b.rank).map(a => a.ip);
}

// Windows keeps everybody out on a network it calls public, whatever else is allowed. True if that is the one phones would use.
const calledPublic = () => new Promise(resolve => {
  if (process.platform !== 'win32') return resolve(false);
  const ask = "Get-NetConnectionProfile | ForEach-Object { $_.InterfaceAlias + '|' + $_.NetworkCategory }";
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ask], { windowsHide: true, timeout: 20000 }, (e, out) => {
    const [first] = addresses(), used = Object.entries(os.networkInterfaces()).find(([, list]) => list.some(a => a.address === first))?.[0];
    resolve(!e && out.split(/\r?\n/).includes(`${used}|Public`));
  });
});

class Network {
  // about: () => ({ label: the site's name, name: this computer's name on the network, if it has one, mirrorDir, passphrase }).
  // own: files { cert, key } of a certificate from the mine itself, used instead of the ones made here.
  constructor({ dir, handler, port = 8443, host = '0.0.0.0', about = () => ({}), own = null, isPublic = calledPublic }) {
    Object.assign(this, { dir, handler, port, host, about, own, isPublic, server: null, public: false, kept: null });
  }

  ips() { return this.host === '0.0.0.0' ? addresses() : [this.host]; }

  names() { return [this.about().name].filter(Boolean); }

  // The certificates are kept, here and with the second copy: with a new root, every phone would have to be prepared again.
  authority() {
    const { label, mirrorDir, passphrase } = this.about(), names = this.names();
    for (const dir of this.kept ? [] : [this.dir, mirrorDir].filter(Boolean)) {
      try { this.kept ??= secure.loadFile(path.join(dir, FILE), passphrase); } catch { /* none there, or unreadable */ }
    }
    if (!this.kept || names.some(n => !this.kept.names.includes(n))) {
      this.kept = authority({ label, names });
      this.keep();
    }
    return this.kept;
  }

  keep() {
    const { mirrorDir, passphrase } = this.about();
    for (const dir of [this.dir, mirrorDir].filter(Boolean)) {
      try {
        secure.saveFile(path.join(dir, FILE), this.kept, passphrase);
      } catch (e) { // phones can still connect, until the next start
        console.error(`The certificate for the phones is not kept in ${dir} (${e.code || e.message}).`);
      }
    }
  }

  certificate(ips) {
    if (this.own) return { cert: fs.readFileSync(this.own.cert), key: fs.readFileSync(this.own.key) };
    const from = this.authority(), names = this.names(), inside = ips.filter(ip => PRIVATE.test(ip) || ip.startsWith('127.'));
    const covers = inside.length ? inside : ips; // one address outside the private ranges would spoil it for the others
    const x = from.server && new crypto.X509Certificate(from.server.cert);
    if (!x || !covers.every(ip => x.checkIP(ip)) || !names.every(n => x.checkHost(n)) || Date.parse(x.validTo) - Date.now() < RENEW_DAYS * 86400000) {
      from.server = serverCertificate(from, { ips: covers, names });
      this.keep();
    }
    return from.server;
  }

  // What a phone has to be given once to trust this computer, as Android and iPhones want it. Null with the mine's own certificate.
  root() { return this.own ? null : new crypto.X509Certificate(this.authority().root).raw; }

  async set(on) {
    if (Boolean(this.server) === on) return;
    if (!on) {
      const old = this.server;
      this.server = null;
      old.closeAllConnections();
      return new Promise(resolve => old.close(resolve));
    }
    this.covers = this.wants();
    const server = https.createServer({ ...this.certificate(this.ips()), minVersion: 'TLSv1.2' }, this.handler);
    server.on('tlsClientError', () => {}); // a phone that has not accepted the certificate yet
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, resolve);
    });
    this.port = server.address().port;
    this.server = server;
    this.look();
  }

  look() { this.isPublic().then(is => { this.public = is; }); }

  wants() { return [...this.names(), ...this.ips()].join(); }

  // Called now and then: this computer can get another address, and the certificate runs out in the end.
  refresh() {
    if (!this.server) return;
    this.covers = this.wants();
    this.server.setSecureContext(this.certificate(this.ips()));
    this.look();
  }

  status() {
    if (this.server && this.wants() !== this.covers) this.refresh();
    return { on: Boolean(this.server), port: this.port, addresses: this.ips(), name: this.names()[0] ?? '', public: this.public, own: Boolean(this.own),
      fingerprint: this.server && !this.own ? new crypto.X509Certificate(this.authority().root).fingerprint256 : null };
  }
}

module.exports = { Network, addresses };
