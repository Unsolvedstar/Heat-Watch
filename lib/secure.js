// Server-side protections: encrypted journal lines and a tamper-evident audit log.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');

const MARK = 'E1.';

function seal(key, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return MARK + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

function open(key, line) {
  if (!line.startsWith(MARK)) throw new Error('not an encrypted line');
  const raw = Buffer.from(line.slice(MARK.length), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

const derive = (passphrase, salt) => crypto.scryptSync(passphrase, Buffer.from(salt, 'base64'), 32);

// Header for a new encrypted journal; `check` lets a wrong passphrase be told apart from damage.
function newHeader(passphrase) {
  if (passphrase.length < 16) throw new Error('HEAT_JOURNAL_KEY must be at least 16 characters.');
  const salt = crypto.randomBytes(16).toString('base64');
  const key = derive(passphrase, salt);
  return { key, line: JSON.stringify({ type: 'encrypted', salt, check: seal(key, 'ok') }) };
}

// The header of an encrypted file, or null for a plain or damaged one.
function headerOf(firstLine) {
  try {
    const header = JSON.parse(firstLine);
    return header?.type === 'encrypted' ? header : null;
  } catch {
    return null;
  }
}

// Returns the key for an existing journal, or null for a plain one. Throws rather than guess.
function journalKey(firstLine, passphrase) {
  const header = headerOf(firstLine);
  if (!header) {
    if (passphrase) throw new Error('The existing journal is not encrypted. Start with --new-shift to encrypt.');
    return null;
  }
  if (!passphrase) throw new Error('The journal is encrypted. Set HEAT_JOURNAL_KEY.');
  const key = derive(passphrase, header.salt);
  try { open(key, header.check); } catch { throw new Error('HEAT_JOURNAL_KEY does not match this journal.'); }
  return key;
}

// Small whole files (site data, reports): plain JSON, or one sealed line when there is a passphrase.
function saveFile(file, data, passphrase = null) {
  let out = JSON.stringify(data, null, passphrase ? 0 : 1);
  if (passphrase) {
    const header = newHeader(passphrase);
    out = `${header.line}\n${seal(header.key, out)}`;
  }
  fs.writeFileSync(`${file}.tmp`, out + '\n');
  fs.renameSync(`${file}.tmp`, file); // so a crash never leaves half a file
}

function loadFile(file, passphrase = null) {
  const whole = fs.readFileSync(file, 'utf8');
  const [first, sealed] = whole.split('\n');
  if (!headerOf(first)) return JSON.parse(whole);
  return JSON.parse(open(journalKey(first, passphrase), sealed));
}

// Each entry carries a hash of the one before, so edits and removals inside the log show.
// With a secret the hashes are keyed, so the chain cannot be rebuilt without it.
const digest = (secret, text) => (secret ? crypto.createHmac('sha256', secret) : crypto.createHash('sha256'))
  .update(text).digest('hex');

function readLines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

// Beside the log, how long it should be. Chaining each entry to the one before shows an edit or a removal
// inside the log, but not lines cut from its end: nothing in what is left says anything is missing. This file
// does. Keyed with the same secret, so whoever cuts the log cannot write a matching one without it.
const headFile = file => `${file}.head`;
const HEAD_MS = 1000; // a burst of actions writes one head, not one for each

class Audit {
  constructor(file, secret = null) {
    this.file = file;
    this.secret = secret;
    const lines = readLines(file);
    // Not the lines there are, but the most the log has ever had: a restart after somebody cut it must not
    // write a head that fits what is left and so tidy the evidence away.
    this.entries = Math.max(lines.length, auditHead(file, secret)?.entries ?? 0);
    this.pending = null;
    try { this.prev = lines.length ? JSON.parse(lines.at(-1)).hash : ''; } catch { this.prev = 'damaged'; }
  }

  add(entry) {
    const body = { at: new Date().toISOString(), ...entry, prev: this.prev };
    const hash = digest(this.secret, JSON.stringify(body));
    fs.appendFileSync(this.file, JSON.stringify({ ...body, hash }) + '\n');
    this.prev = hash;
    this.entries++;
    // Behind the entries, not with each one: a whole file goes out for the head, and synchronous writing does
    // not belong on the path of a request. At worst the last second of entries is not covered yet, and a head
    // that lags says too few rather than too many, so nothing is ever wrongly called cut.
    if (!this.pending) {
      this.pending = setTimeout(() => this.writeHead(), HEAD_MS);
      this.pending.unref?.();
    }
  }

  writeHead() {
    clearTimeout(this.pending);
    this.pending = null;
    const head = { entries: this.entries, hash: this.prev };
    try {
      saveFile(headFile(this.file), { ...head, seal: digest(this.secret, JSON.stringify(head)) });
    } catch { /* the log itself is written: a missing head shows as unknown, not as intact */ }
  }
}

// What the log should end with, or null when nothing says. Damaged or rewritten counts as nothing.
function auditHead(file, secret = null) {
  try {
    const { entries, hash, seal } = loadFile(headFile(file));
    if (!Number.isInteger(entries) || digest(secret, JSON.stringify({ entries, hash })) !== seal) return null;
    return { entries, hash };
  } catch {
    return null;
  }
}

// brokenAt is the first bad line number or null. `unkeyed` counts entries from before the secret was set:
// their chain holds, but anyone with the file could have rebuilt it. `cut` is how many entries are missing
// from the end, or null when nothing beside the log says how long it should be.
function verifyAudit(file, secret = null) {
  const lines = readLines(file);
  const head = auditHead(file, secret);
  const cut = head ? Math.max(0, head.entries - lines.length) : null;
  let prev = '', unkeyed = 0;
  for (let i = 0; i < lines.length; i++) {
    try {
      const { hash, ...body } = JSON.parse(lines[i]);
      const text = JSON.stringify(body);
      const early = secret != null && unkeyed === i && digest(null, text) === hash;
      if (body.prev !== prev || !(early || digest(secret, text) === hash)) return { entries: lines.length, brokenAt: i + 1, unkeyed, cut };
      if (early) unkeyed++;
      prev = hash;
    } catch {
      return { entries: lines.length, brokenAt: i + 1, unkeyed, cut };
    }
  }
  return { entries: lines.length, brokenAt: null, unkeyed, cut };
}

module.exports = { seal, open, newHeader, headerOf, journalKey, saveFile, loadFile, Audit, auditHead, verifyAudit };
