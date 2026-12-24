// Can a phone tell that someone has stopped moving? Measures src/still.js on two open recordings, 50 readings a second:
// people sitting and standing with a phone in a trouser pocket, and people lying down with a phone on the waist.
// Downloads them to ./datasets (150 MB, not committed). Usage: node scripts/still.js [folder-with-the-downloaded-files]
'use strict';
const path = require('node:path');
const { load, files } = require('./datasets.js');
const { Motion, LIMIT } = require('../src/still.js');

const SOURCES = {
  pocket: {
    file: 'motionsense.zip', url: 'https://github.com/mmalekzadeh/motion-sense/raw/master/data/A_DeviceMotion_data.zip',
    sha256: 'bc632abddbb1e92db31daa7b740710bc8f756f90febe385e6f1dc32ff8d92285',
    credit: 'MotionSense: Malekzadeh et al. 2019, github.com/mmalekzadeh/motion-sense, MIT licence',
  },
  waist: {
    file: 'hapt.zip', url: 'https://archive.ics.uci.edu/static/public/341/smartphone+based+recognition+of+human+activities+and+postural+transitions.zip',
    sha256: '4ac4ae064227c07045a99551876b54d204837e995e298b6488559e209b3deb09',
    credit: 'Smartphone-Based Recognition of Human Activities and Postural Transitions: Reyes-Ortiz et al. 2015, doi:10.24432/C54G7M, CC BY 4.0',
  },
};
const HZ = 50, G = 9.81;

// Recordings as lists of [x, y, z] in m/s², gravity included.
function pocket(zip) {
  const out = { 'walking, pocket': [], 'standing, pocket': [], 'sitting, pocket': [] };
  for (const [name, read] of files(zip)) {
    const kind = /^A_DeviceMotion_data\/(wlk|std|sit)_\d+\/sub_\d+\.csv$/.exec(name)?.[1];
    if (!kind) continue;
    const [head, ...rows] = read().toString('utf8').trim().split(/\r?\n/).map(l => l.split(','));
    const at = ['x', 'y', 'z'].map(k => [head.indexOf(`gravity.${k}`), head.indexOf(`userAcceleration.${k}`)]);
    out[{ wlk: 'walking, pocket', std: 'standing, pocket', sit: 'sitting, pocket' }[kind]].push(rows.map(r => at.map(([g, u]) => G * (Number(r[g]) + Number(r[u])))));
  }
  return out;
}
function waist(zip) {
  const all = files(zip), out = [];
  const pad = n => String(n).padStart(2, '0');
  const read = new Map();
  for (const line of all.get('RawData/labels.txt')().toString('utf8').trim().split(/\r?\n/)) {
    const [run, user, what, from, to] = line.trim().split(/\s+/).map(Number);
    if (what !== 6) continue; // lying
    const name = `RawData/acc_exp${pad(run)}_user${pad(user)}.txt`;
    if (!read.has(name)) read.set(name, all.get(name)().toString('utf8').trim().split(/\r?\n/).map(l => l.trim().split(/\s+/).map(v => G * Number(v))));
    out.push(read.get(name).slice(from - 1, to));
  }
  return out;
}

// Lying down is recorded for half a minute at most, and people settle down first and get up last.
const CALM = [6 * HZ, -5 * HZ];
function staysStill(recording) {
  const motion = new Motion();
  let mark = null, still = true;
  recording.forEach(([x, y, z], i) => {
    motion.add(x, y, z, (i * 1000) / HZ);
    if (i < CALM[0] || i >= recording.length + CALM[1]) return;
    if (i === CALM[0]) mark = motion.mean;
    if (Math.hypot(...motion.mean.map((m, k) => m - mark[k])) >= LIMIT) still = false;
  });
  return still;
}

// The longest time in seconds without a movement.
function longestStill(recording) {
  const motion = new Motion();
  let most = 0;
  recording.forEach(([x, y, z], i) => {
    const before = motion.still((i * 1000) / HZ) ?? 0;
    most = Math.max(most, before);
    motion.add(x, y, z, (i * 1000) / HZ);
  });
  return most / 1000;
}
const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

async function main() {
  const folder = process.argv[2];
  const [a, b] = await Promise.all(Object.values(SOURCES).map(s => load(s, folder)));
  console.log(`A movement is ${LIMIT} m/s² or more. People who are awake should seldom go long without one.\n`);
  console.log('                    recordings  length (s)   longest time without a movement (s)');
  console.log('                                             half under   90% under   worst');
  for (const [name, recordings] of Object.entries(pocket(a))) {
    const still = recordings.map(longestStill).sort((x, y) => x - y), long = recordings.map(r => r.length / HZ).sort((x, y) => x - y);
    console.log(`${name.padEnd(18)}  ${String(recordings.length).padStart(10)}  ${`${long[0].toFixed(0)} to ${long.at(-1).toFixed(0)}`.padStart(10)}`
      + `  ${at(still, 0.5).toFixed(0).padStart(11)}  ${at(still, 0.9).toFixed(0).padStart(10)}  ${still.at(-1).toFixed(0).padStart(6)}`);
  }
  const calm = waist(b).filter(r => r.length + CALM[1] - CALM[0] > 4 * HZ), still = calm.filter(staysStill).length;
  console.log(`\nSomeone lying quietly must not be taken for awake because they breathe. Phone on the waist, once settled:\n`
    + `no movement in ${still} of ${calm.length} recordings (${Math.round((100 * still) / calm.length)}%), each 5 to 23 s long.`);
  console.log(`\n${Object.values(SOURCES).map(s => s.credit).join('\n')}`);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
