// Check the audit log chain. Usage: node scripts/verify-audit.js [data/audit.jsonl]
// Set HEAT_JOURNAL_KEY if the server ran with it.
'use strict';
const path = require('node:path');
const { verifyAudit } = require('../lib/secure.js');

const file = process.argv[2] || path.join(__dirname, '..', 'data', 'audit.jsonl');
const { entries, brokenAt, unkeyed, cut } = verifyAudit(file, process.env.HEAT_JOURNAL_KEY || null);
if (brokenAt) {
  console.error(`BROKEN at line ${brokenAt} of ${entries}: edited, removed or written with a different key.`);
  process.exit(1);
}
if (cut) {
  console.error(`CUT SHORT: ${entries} entries are here and ${entries + cut} were written. ${cut} ${cut === 1 ? 'has' : 'have'} been taken off the end.`);
  process.exit(1);
}
console.log(`${entries} entries, chain intact.`
  + (cut === null ? ` (${path.basename(file)}.head is missing, so lines cut from the end cannot be detected.)` : ' Nothing has been cut off the end.')
  + (unkeyed ? ` The first ${unkeyed} are from before HEAT_JOURNAL_KEY was set, so they prove less.` : ''));
