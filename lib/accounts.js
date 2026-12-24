// Tokens, roles and what each role may do. Only hashes of tokens are stored.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');

const LOOK = ['me', 'state', 'history'];
const RUN = [...LOOK, 'see', 'setup', 'shifts', 'trends', 'words', 'language', 'workers', 'remove', 'env', 'symptoms', 'ack', 'duty', 'baseline', 'cooling', 'check', 'help', 'work', 'pair', 'end'];
// Everyone gets what their work needs and no more. Someone's record over many shifts is for a nurse or doctor invited by
// name, and not even for "admin", which is whoever started the server on this computer.
const ROLES = {
  admin: [...RUN, 'samples', 'site', 'push', 'invite', 'revoke'],
  supervisor: RUN,
  viewer: LOOK,
  manager: ['me', 'trends'], // numbers, never who
  medical: [...LOOK, 'records'],
  device: ['me', 'samples', 'env', 'mine', 'words', 'symptoms', 'duty', 'baseline', 'consent', 'answer', 'going'],
};
const INVITED = ['supervisor', 'viewer', 'manager', 'medical']; // roles for people
// A phone or sensor may do these only for the worker it is tied to.
const OWN_ONLY = ['mine', 'symptoms', 'duty', 'baseline', 'consent', 'answer', 'going'];

const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');

function loadUsers(file) {
  const users = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(users) || !users.length) throw new Error(`${file}: expected a non-empty list of users.`);
  for (const u of users) {
    if (!u.name || !Object.hasOwn(ROLES, u.role) || u.role === 'admin' || !/^[0-9a-f]{64}$/.test(u.tokenHash)) {
      throw new Error(`${file}: each user needs a name, a role (${[...INVITED, 'device'].join(', ')}) and a tokenHash.`);
    }
    for (const k of ['workers', 'zones']) {
      if (u[k] != null && !(u.role === 'device' && Array.isArray(u[k]))) throw new Error(`${file}: "${k}" is a list for device users only.`);
    }
    if (u.expires != null && Number.isNaN(Date.parse(u.expires))) throw new Error(`${file}: bad expiry date for ${u.name}.`);
  }
  return users;
}

module.exports = { ROLES, INVITED, OWN_ONLY, hashToken, newToken, loadUsers };
