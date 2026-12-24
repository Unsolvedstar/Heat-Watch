// Check the audit log chain. Usage: node scripts/verify-audit.js [data/audit.jsonl]
// Set HEAT_JOURNAL_KEY if the server ran with it.
'use strict';
const path = require('node:path');
const { verifyAudit } = require('../lib/secure.js');

const file = process.argv[2] || path.join(__dirname, '..', 'data', 'audit.jsonl');
const { entries, brokenAt, unkeyed } = verifyAudit(file, process.env.HEAT_JOURNAL_KEY || null);
if (brokenAt) {
  console.error(`BROKEN at line ${brokenAt} of ${entries}: edited, removed or written with a different key.`);
  process.exit(1);
}
console.log(`${entries} entries, chain intact. (Lines cut from the end cannot be detected this way.)`
  + (unkeyed ? ` The first ${unkeyed} are from before HEAT_JOURNAL_KEY was set, so they prove less.` : ''));
