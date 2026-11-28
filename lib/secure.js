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

// Returns the key for an existing journal, or null for a plain one. Throws rather than guess.
function journalKey(firstLine, passphrase) {
  let header = null;
  try { header = JSON.parse(firstLine); } catch { /* damaged or not a header */ }
  if (header?.type !== 'encrypted') {
    if (passphrase) throw new Error('The existing journal is not encrypted. Start with --new-shift to encrypt.');
    return null;
  }
  if (!passphrase) throw new Error('The journal is encrypted. Set HEAT_JOURNAL_KEY.');
  const key = derive(passphrase, header.salt);
  try { open(key, header.check); } catch { throw new Error('HEAT_JOURNAL_KEY does not match this journal.'); }
  return key;
}

// Each entry carries a hash of the one before, so edits and removals inside the log show.
// With a secret the hashes are keyed, so the chain cannot be rebuilt without it.
const digest = (secret, text) => (secret ? crypto.createHmac('sha256', secret) : crypto.createHash('sha256'))
  .update(text).digest('hex');

function readLines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

class Audit {
  constructor(file, secret = null) {
    this.file = file;
    this.secret = secret;
    const lines = readLines(file);
    try { this.prev = lines.length ? JSON.parse(lines.at(-1)).hash : ''; } catch { this.prev = 'damaged'; }
  }

  add(entry) {
    const body = { at: new Date().toISOString(), ...entry, prev: this.prev };
    const hash = digest(this.secret, JSON.stringify(body));
    fs.appendFileSync(this.file, JSON.stringify({ ...body, hash }) + '\n');
    this.prev = hash;
  }
}

// Returns { entries, brokenAt } where brokenAt is the first bad line number or null.
function verifyAudit(file, secret = null) {
  const lines = readLines(file);
  let prev = '';
  for (let i = 0; i < lines.length; i++) {
    try {
      const { hash, ...body } = JSON.parse(lines[i]);
      if (body.prev !== prev || digest(secret, JSON.stringify(body)) !== hash) return { entries: lines.length, brokenAt: i + 1 };
      prev = hash;
    } catch {
      return { entries: lines.length, brokenAt: i + 1 };
    }
  }
  return { entries: lines.length, brokenAt: null };
}

module.exports = { seal, open, newHeader, journalKey, Audit, verifyAudit };
