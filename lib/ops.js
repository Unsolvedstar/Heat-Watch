// Operating safeguards: approved threshold files and a single-instance lock.
'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// A file may only make the built-in thresholds stricter, never looser.
const ALLOWED = {
  coreCritical: [37.8, 38.5],
  coreCaution: [37.5, 38.0],
  psiCritical: [6.0, 7.5],
  riskCaution: [5, 15],
  riskHigh: [10, 30],
  riskCritical: [40, 75],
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
  if (!(merged.riskCaution < merged.riskHigh)) fail('riskCaution must be below riskHigh.');
  return { approvedBy: data.approvedBy.trim().slice(0, 80), approvedOn: data.approvedOn, values };
}

// After a power cut the number in the lock may by now belong to some other program.
function stillServing(pid, file) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (e.code !== 'EPERM') return false;
  }
  try {
    const name = process.platform === 'win32'
      ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
      : fs.readFileSync(`/proc/${pid}/comm`, 'utf8');
    return /node/i.test(name);
  } catch {
    // Cannot tell: better to refuse than to let two servers write one shift, unless the computer has started again since.
    return fs.statSync(file).mtimeMs > Date.now() - os.uptime() * 1000;
  }
}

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
      if (pid && stillServing(pid, file)) {
        throw new Error(`Heat Watch is already running with the data in ${dir} (process ${pid}). Use the window that is open. If there is none, delete ${file}.`);
      }
      fs.rmSync(file);
    }
  }
  throw new Error(`Could not lock ${dir}.`);
}

module.exports = { ALLOWED, checkLimits, lock };
