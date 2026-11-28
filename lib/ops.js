// Operating safeguards: approved threshold files and a single-instance lock.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// A file may only make the built-in thresholds stricter, never looser.
const ALLOWED = {
  coreCritical: [37.8, 38.5],
  coreCaution: [37.5, 38.0],
  psiCritical: [6.0, 7.5],
  stepDownMin: [5, 60],
  hrStaleMin: [1, 3],
  envStaleMin: [5, 15],
};

function checkLimits(data, defaults) {
  const fail = message => { throw new Error(`Thresholds file: ${message}`); };
  if (!data || typeof data.approvedBy !== 'string' || !data.approvedBy.trim()) fail('"approvedBy" is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.approvedOn || '')) fail('"approvedOn" must be a date such as 2027-01-31.');
  const values = data.thresholds || {};
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(ALLOWED, key)) fail(`unknown threshold "${key}".`);
    const [lo, hi] = ALLOWED[key];
    if (!(typeof value === 'number' && value >= lo && value <= hi)) {
      fail(`${key} must be between ${lo} and ${hi} (stricter than or equal to the built-in value).`);
    }
  }
  const merged = { ...defaults, ...values };
  if (merged.coreCaution >= merged.coreCritical) fail('coreCaution must be below coreCritical.');
  return { approvedBy: data.approvedBy.trim().slice(0, 80), approvedOn: data.approvedOn, values };
}

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

// Two servers writing one journal would corrupt it. Returns a function that releases the lock.
function lock(dir) {
  const file = path.join(dir, 'server.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => { try { fs.rmSync(file); } catch { /* already gone */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      if (pid && alive(pid)) {
        throw new Error(`A server (process ${pid}) is already using ${dir}. If not, delete ${file}.`);
      }
      fs.rmSync(file);
    }
  }
  throw new Error(`Could not lock ${dir}.`);
}

module.exports = { ALLOWED, checkLimits, lock };
