// Downloads open heat-stress studies with measured core temperature and converts them to this
// app's CSV format, in ./datasets (not committed: PROSPIE is CC BY-NC, Notley states no licence).
// Usage: node scripts/datasets.js [folder-with-already-downloaded-files]
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'datasets');
const SOURCES = {
  prospie: {
    file: 'prospie.xlsx', url: 'https://ndownloader.figshare.com/files/47227096',
    sha256: '5209b4e5ffb2f6a515a276e6b55cdc33190f514b7ac02528e04bc32cc35ebd3e',
    credit: 'PROSPIE project, Loughborough University, doi:10.17028/rd.lboro.26076577, CC BY-NC 4.0 (non-commercial use only)',
  },
  notley: {
    file: 'notley.csv', url: 'https://osf.io/download/p9uyg/',
    sha256: '36c6057aca455c4442d85afe9e28fa33661a63b3ac998014fb38791b440b1814',
    credit: 'Notley, Meade & Kenny 2020, osf.io/c3r4x (public; no licence stated, so ask before redistributing)',
  },
};
const HEAD = ['worker_id', 'minute', 'hr_bpm', 'rmssd_ms', 'skin_temp_c', 'wbgt_c', 'wb_c', 'db_c', 'metabolic_w',
  'core_temp_c', 'zone', 'age', 'acclimatized', 'rest_hr', 'base_rmssd', 'person', 'outcome', 'sex', 'body_kg', 'clothing',
  'height_m', 'vo2peak'];

const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const fix = (x, n) => (x == null || !Number.isFinite(x) ? '' : String(Number(x.toFixed(n))));

// Psychrometric wet bulb from air temperature and humidity: Stull (2011), sea-level pressure.
function wetBulb(t, rh) {
  return t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) + Math.atan(t + rh) - Math.atan(rh - 1.676331)
    + 0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) - 4.686035;
}

// The files in a zip, from its central directory: name -> a function that unpacks it.
function files(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip file');
  const out = new Map();
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const nameLen = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42), size = buf.readUInt32LE(at + 20), packed = buf.readUInt16LE(at + 10) === 8;
    out.set(buf.toString('utf8', at + 46, at + 46 + nameLen), () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), data = buf.subarray(start, start + size);
      return packed ? zlib.inflateRawSync(data) : data;
    });
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}
function unzip(buf, name) {
  const read = files(buf).get(name);
  if (!read) throw new Error(`${name} is not in the workbook`);
  return read().toString('utf8');
}

const column = ref => [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

// Numeric cells only, which is all the PROSPIE data sheet holds. 9999 marks missing data.
function numericRows(xml) {
  const rows = [];
  for (const [, body] of xml.matchAll(/<row [^>]*>(.*?)<\/row>/gs)) {
    const row = [];
    for (const [, ref, attrs, value] of body.matchAll(/<c r="([A-Z]+)\d+"([^>]*)>(?:<f[^>]*\/>|<f[^>]*>.*?<\/f>)?<v>([^<]*)<\/v>/gs)) {
      if (!/t="(s|str|e)"/.test(attrs) && Number(value) !== 9999) row[column(ref)] = Number(value);
    }
    rows.push(row);
  }
  return rows;
}

const WBGT = { 1: 31.85, 2: 30.12, 3: 31.85, 6: 20.95, 7: 29.45, 8: 29.45, 9: 28.75, 10: 29.13, 11: 31.85 };
const C = { cond: 0, time: 1, code: 2, person: 3, sex: 4, age: 5, mass: 6, height: 7, peak: 9, acclim: 10, clothing: 12, rh: 13, temp: 14,
  work: 20, vo2: 21, speed: 22, grade: 23, core: 29, chest: 33, hr: 45, rmssdManual: 54, rmssdSoft: 57 };
const OUTCOME = { 1: 'completed', 2: 'stopped-intolerance', 3: 'stopped-39.5C' };

function prospie(buf) {
  const trials = new Map();
  for (const r of numericRows(unzip(buf, 'xl/worksheets/sheet3.xml'))) {
    if (r[C.cond] == null || r[C.person] == null || r[C.time] == null) continue;
    const id = `P${r[C.person]}-C${r[C.cond]}`;
    if (!trials.has(id)) trials.set(id, []);
    trials.get(id).push(r);
  }
  // Two people are down as a man in one trial and as a woman in another: left empty.
  const sexes = new Map();
  for (const r of [...trials.values()].flat()) sexes.set(r[C.person], (sexes.get(r[C.person]) ?? new Set()).add(r[C.sex]));
  const sexOf = p => (sexes.get(p).size === 1 ? { 1: 'male', 2: 'female' }[[...sexes.get(p)][0]] ?? '' : '');
  const out = [];
  for (const [id, rows] of trials) {
    // Baselines come only from the seated rest before work starts, as a real pre-shift check would.
    const rest = rows.filter(r => r[C.code] === 4);
    const pick = f => mean(rest.map(f).filter(x => x != null));
    const rmssd = r => r[C.rmssdManual] ?? r[C.rmssdSoft];
    const end = rows.map(r => OUTCOME[r[C.code]]).filter(Boolean).pop() ?? 'unknown';
    // Many trials took the pulse every 5 minutes, so a reading stands until the next one was due.
    let pulse = null, age = 0;
    for (const r of rows) {
      if (r[C.hr] != null) [pulse, age] = [r[C.hr], 0];
      else if (++age > 4) pulse = null;
      const outside = r[C.code] === 7; // cooling area, not the climate chamber
      const wb = r[C.temp] != null && r[C.rh] != null ? wetBulb(r[C.temp], r[C.rh]) : null;
      const metres = (r[C.speed] || 0) * 1000 / 60;
      const vo2 = r[C.vo2] ?? 3.5 + 0.1 * metres + 1.8 * metres * (r[C.grade] || 0) / 100; // ACSM walking equation
      out.push([id, Math.round(r[C.time] * 1440), fix(pulse, 0), fix(rmssd(r), 1), fix(r[C.chest], 2),
        fix(outside ? (wb == null ? null : 0.7 * wb + 0.3 * r[C.temp]) : WBGT[r[C.cond]], 2), fix(wb, 2), fix(r[C.temp], 1),
        fix(Math.max(100, vo2 * r[C.mass] / 1000 * 20900 / 60), 0), fix(r[C.core], 2), `Condition ${r[C.cond]}`,
        fix(r[C.age], 0), r[C.acclim] === 3, fix(pick(x => x[C.hr]), 0), fix(pick(rmssd), 0), `P${r[C.person]}`, end, sexOf(r[C.person]), fix(r[C.mass], 1), { 1: 'ordinary', 2: 'sealed' }[r[C.clothing]] ?? '',
        fix(r[C.height] == null ? null : r[C.height] / 100, 2), fix(r[C.peak], 1)]);
    }
  }
  return out;
}

// 40 degC, about 20% humidity throughout; WBGT is the value PROSPIE measured for the same climate.
function notley(buf) {
  const rows = buf.toString('utf8').trim().split(/\r?\n/).slice(1).map(l => l.split(',').map(x => (x === '' ? null : Number(x))));
  const wb = wetBulb(40, 20);
  return rows.map(r => {
    const rest = rows.filter(x => x[0] === r[0] && x[1] === r[1] && x[2] <= 15).map(x => x[9]);
    return [`N${r[0]}-${r[1]}`, r[2], r[9], '', fix(r[8], 2), 29.45, fix(wb, 2), 40, fix(Math.max(100, r[10] * 1.9), 0), r[3],
      'Dry heat', 26, false, fix(mean(rest), 0), '', `N${r[0]}`, 'completed', 'male', '', '', '', ''];
  });
}

// Takes a file from the folder if it is there and downloads it otherwise. Refuses anything but the expected file.
async function load(source, folder = OUT) {
  fs.mkdirSync(OUT, { recursive: true });
  const local = path.join(folder, source.file), have = fs.existsSync(local);
  const buf = have ? fs.readFileSync(local) : await (async () => {
    const res = await fetch(source.url, { signal: AbortSignal.timeout(900000) });
    if (!res.ok) throw new Error(`${source.url} replied ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  })();
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== source.sha256) throw new Error(`${source.file} is not the expected file (checksum ${got}). Nothing was converted.`);
  if (!have) fs.writeFileSync(path.join(OUT, source.file), buf);
  return buf;
}

const toCsv = rows => [HEAD, ...rows].map(r => r.join(',')).join('\n') + '\n';

async function main() {
  const folder = process.argv[2];
  const convert = { prospie, notley };
  await Promise.all(Object.entries(SOURCES).map(async ([name, source]) => {
    const rows = convert[name](await load(source, folder));
    fs.writeFileSync(path.join(OUT, `${name}-trials.csv`), toCsv(rows));
    if (name === 'prospie') {
      // A dashboard-sized set: one person per trial, half of them stopped early.
      const chosen = new Map();
      for (const want of ['stopped-39.5C', 'stopped-intolerance', 'completed']) {
        for (const r of rows) if (r[16] === want && [...chosen.values()].filter(x => x === want).length < 3 && !chosen.has(r[0])) chosen.set(r[0], want);
      }
      fs.writeFileSync(path.join(OUT, 'prospie-replay.csv'), toCsv(rows.filter(r => chosen.has(r[0]))));
    }
    console.log(`${name}: ${new Set(rows.map(r => r[0])).size} trials, ${new Set(rows.map(r => r[15])).size} people, ${rows.length} minutes\n  ${source.credit}`);
  }));
  console.log(`Saved in ${OUT}. Next: npm run validate:real`);
}

module.exports = { wetBulb, files, unzip, load, numericRows, prospie, notley };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
