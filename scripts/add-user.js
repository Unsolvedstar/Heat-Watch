// Create a sign-in token for a person or sensor gateway.
// Usage: node scripts/add-user.js users.json "Name" supervisor|viewer|manager|medical|device [days] [W-1,W-2]
// What each role may do: lib/accounts.js.
// A device token may be tied to the listed workers (recommended).
// The token expires after that many days (default 90).
// The token is shown once; only its hash is stored. Running again for a name replaces the token.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const { INVITED, hashToken } = require('../lib/accounts.js');

const roles = [...INVITED, 'device'];
const [file, name, role, days = '90', workers] = process.argv.slice(2);
if (!file || !name || !roles.includes(role) || !(Number(days) > 0) || (workers && role !== 'device')) {
  console.error(`Usage: node scripts/add-user.js users.json "Name" ${roles.join('|')} [days] [worker ids, devices only]`);
  process.exit(1);
}
const users = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
const token = crypto.randomBytes(24).toString('base64url');
const expires = new Date(Date.now() + Number(days) * 86400000).toISOString();
const entry = { name: name.slice(0, 60), role, tokenHash: hashToken(token), expires };
if (workers) entry.workers = workers.split(',').map(w => w.trim()).filter(Boolean);
fs.writeFileSync(file, JSON.stringify([...users.filter(u => u.name !== entry.name), entry], null, 2) + '\n');
console.log(`${role} "${entry.name}" saved to ${file}, expires ${expires.slice(0, 10)}.\nToken (shown only now): ${token}`);
