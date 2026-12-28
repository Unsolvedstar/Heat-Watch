// Synthetic crew (seeded, repeatable) and CSV import. No real worker data.
(function (root) {
  'use strict';

  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let x = Math.imul(s ^ (s >>> 15), 1 | s);
      x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }
  const gauss = r => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
  const ramp = (t, a, b, from, to) => from + (to - from) * Math.min(1, Math.max(0, (t - a) / (b - a)));

  const SHIFT_MIN = 240;

  // Each scenario returns the target heart rate and ambient WBGT at minute t.
  const CREW = [
    { id: 'W-101', name: 'Stope 4 driller', zone: 'Stope 4', note: 'Ventilation fails mid-shift',
      profile: { age: 41, acclimatized: true, restHr: 62, baseRmssd: 38, sex: 'male', bodyKg: 78, heightM: 1.78, kitKg: 6 },
      hr: t => ramp(t, 90, 190, 100, 146), wbgt: t => ramp(t, 90, 130, 27, 31.5) },
    { id: 'W-102', name: 'New starter', zone: 'Stope 4', note: 'Not yet acclimatised',
      profile: { age: 23, acclimatized: false, restHr: 68, baseRmssd: 55, sex: 'female', bodyKg: 56, heightM: 1.58, kitKg: 6 },
      hr: t => ramp(t, 20, 170, 102, 134), wbgt: t => ramp(t, 90, 130, 27, 31) },
    { id: 'W-103', name: 'Loader operator', zone: 'Haulage', note: 'Cool airway, light work',
      profile: { age: 36, acclimatized: true, restHr: 64, baseRmssd: 42 },
      hr: () => 90, wbgt: () => 24.5 },
    { id: 'W-104', name: 'Support crew', zone: 'Stope 2', note: 'Takes a cooling break',
      profile: { age: 33, acclimatized: true, restHr: 60, baseRmssd: 46 },
      hr: t => (t < 140 ? ramp(t, 50, 130, 104, 136) : t < 170 ? 80 : 108), wbgt: t => (t >= 140 && t < 170 ? 23 : 29) },
    { id: 'W-105', name: 'Winch operator', zone: 'Stope 2', note: 'Short night, slow cardiac drift',
      profile: { age: 52, acclimatized: true, restHr: 70, baseRmssd: 28, hoursSlept: 4.5, sleptBefore: 6, wokeAt: -240 },
      hr: t => ramp(t, 0, 240, 92, 128), wbgt: () => 28.5 },
    { id: 'W-106', name: 'Sampler', zone: 'Return airway', note: 'Wearable drops out late in shift',
      profile: { age: 29, acclimatized: true, restHr: 58, baseRmssd: 60 },
      hr: t => ramp(t, 100, 200, 98, 114), wbgt: t => ramp(t, 100, 180, 27, 30), dropAfter: 205 },
  ];

  // More people, so that the demo looks like a real section. Little happens to them.
  const person = (id, name, zone, age, restHr, baseRmssd, hr, wbgt) => ({ id, name, zone, note: '', profile: { age, acclimatized: true, restHr, baseRmssd }, hr, wbgt });
  const failing = t => ramp(t, 90, 130, 27, 31.2);
  const OTHERS = [
    person('W-107', 'Belt attendant', 'Haulage', 47, 66, 33, () => 84, () => 24.6),
    person('W-108', 'Roof bolter', 'Stope 2', 38, 61, 44, t => ramp(t, 30, 200, 98, 108), () => 28.2),
    person('W-109', 'Electrician', 'Haulage', 44, 63, 39, () => 88, () => 24.4),
    person('W-110', 'Drill assistant', 'Stope 4', 27, 59, 52, t => ramp(t, 90, 210, 96, 122), failing),
    person('W-111', 'Team leader', 'Stope 4', 45, 64, 36, t => ramp(t, 90, 210, 90, 104), failing),
    person('W-112', 'Water jet operator', 'Stope 2', 31, 58, 50, t => ramp(t, 30, 200, 96, 106), () => 28.3),
    person('W-113', 'Pump attendant', 'Return airway', 50, 67, 30, () => 90, t => ramp(t, 100, 180, 27, 30)),
    person('W-114', 'Trammer', 'Haulage', 34, 60, 46, () => 96, () => 24.7),
  ];

  // vary(worker) gives { strain, heat, warm } for another day: how hard they work, how much of the heat that builds up
  // comes, and how many degrees are added to all of it.
  function simulate({ everyone = false, seed = 1000, vary = null } = {}) {
    return (everyone ? [...CREW, ...OTHERS] : CREW).map((plain, i) => {
      const { strain, heat, warm } = vary?.(plain) ?? {}, rest = plain.profile.restHr;
      const w = !vary ? plain : { ...plain, hr: t => rest + (plain.hr(t) - rest) * strain, wbgt: t => plain.wbgt(0) + (plain.wbgt(t) - plain.wbgt(0)) * heat + warm };
      const r = rng(seed + i);
      const samples = [];
      let hr = w.profile.restHr + 10, skin = 33.4;
      for (let t = 0; t < SHIFT_MIN; t++) {
        const wbgt = w.wbgt(t) + 0.15 * gauss(r);
        hr += 0.3 * (w.hr(t) - hr);
        const h = Math.round(hr + 2.5 * gauss(r));
        skin += 0.08 * (33.2 + 0.28 * (w.wbgt(t) - 24) + 0.018 * Math.max(0, hr - 90) - skin);
        // Component temperatures consistent with 0.7 wet bulb + 0.3 globe = WBGT.
        const s = {
          t, wbgt: +wbgt.toFixed(2), metabolicW: 300,
          wb: +(wbgt - 0.9).toFixed(2), db: +(wbgt + 1.5).toFixed(2), tg: +(wbgt + 2.1).toFixed(2),
        };
        if (w.dropAfter == null || t < w.dropAfter) {
          s.hr = h;
          s.skin = +(skin + 0.07 * gauss(r)).toFixed(2);
          // RR series whose RMSSD falls as heart rate climbs above rest.
          const target = w.profile.baseRmssd *
            Math.max(0.15, 1 - 0.011 * Math.max(0, hr - w.profile.restHr - 20));
          const rr = 60000 / h;
          s.rr = Array.from({ length: 60 }, () => Math.round(rr + (target / Math.SQRT2) * gauss(r)));
        }
        samples.push(s);
      }
      return { id: w.id, name: w.name, zone: w.zone, note: w.note, profile: w.profile, samples };
    });
  }

  const NUMERIC = {
    minute: 't', hr_bpm: 'hr', rmssd_ms: 'rmssd', skin_temp_c: 'skin', wbgt_c: 'wbgt',
    tnwb_c: 'tnwb', tg_c: 'tg', wb_c: 'wb', db_c: 'db', metabolic_w: 'metabolicW',
    core_sensor_c: 'coreSensor', // wearable reading, used by the model
    core_temp_c: 'coreMeasured', // study reference, never shown to the model
  };
  const PROFILE = { age: 'age', rest_hr: 'restHr', base_rmssd: 'baseRmssd', hours_slept: 'hoursSlept', slept_before: 'sleptBefore', hours_awake: 'awake', body_kg: 'bodyKg', height_m: 'heightM', kit_kg: 'kitKg', vo2peak: 'vo2peak' };

  // The rows of a CSV file. Excel separates cells with ; where the comma is the decimal sign, as in South Africa.
  function readTable(text) {
    const plain = text.replace(/^\ufeff/, ''), head = plain.split('\n', 1)[0];
    const mark = [';', '\t'].find(m => head.split(m).length > head.split(',').length) ?? ',';
    const rows = [];
    let row = [], cell = '', quoted = false;
    const endCell = () => { row.push(cell.trim()); cell = ''; };
    const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
    for (let i = 0; i < plain.length; i++) {
      const c = plain[i];
      if (c === '"' && quoted && plain[i + 1] === '"') cell += plain[++i];
      else if (c === '"') quoted = !quoted;
      else if (quoted) cell += c;
      else if (c === mark) endCell();
      else if (c === '\n') endRow();
      else cell += c;
    }
    endRow();
    return rows;
  }

  function parseCsv(text) {
    const [first = [], ...lines] = readTable(text);
    if (!lines.length) throw new Error('CSV needs a header row and at least one data row.');
    const head = first.map(h => h.toLowerCase());
    for (const need of ['worker_id', 'minute', 'hr_bpm']) {
      if (!head.includes(need)) throw new Error(`CSV is missing the "${need}" column.`);
    }
    const workers = new Map();
    lines.forEach((cells, i) => {
      const row = Object.fromEntries(head.map((h, j) => [h, cells[j] ?? '']));
      const num = key => (row[key] === undefined || row[key] === '' ? null : Number(row[key].replace(',', '.')));
      const sample = {};
      for (const [col, key] of Object.entries(NUMERIC)) {
        const v = num(col);
        if (v != null && Number.isFinite(v)) sample[key] = v;
      }
      if (!row.worker_id || sample.t === undefined) {
        throw new Error(`Line ${i + 2}: worker_id and a numeric minute are required.`);
      }
      if (!Number.isInteger(sample.t)) throw new Error(`Line ${i + 2}: minute must be a whole number.`);
      if (row.rr_ms) sample.rr = row.rr_ms.split(';').map(Number).filter(Number.isFinite);
      let w = workers.get(row.worker_id);
      if (!w) {
        const profile = {};
        for (const [col, key] of Object.entries(PROFILE)) {
          if (Number.isFinite(num(col))) profile[key] = num(col);
        }
        if (profile.awake != null) profile.wokeAt = -60 * profile.awake; // awake is at minute 0
        delete profile.awake;
        // Unknown acclimatisation is treated as not acclimatised (stricter limit).
        profile.acclimatized = /^(1|true|yes)$/i.test(row.acclimatized || '');
        profile.hrUnreliable = /^(1|true|yes)$/i.test(row.hr_unreliable || '');
        profile.restricted = /^(1|true|yes)$/i.test(row.restricted || '');
        if (/^(f|m|female|male)$/i.test(row.sex || '')) profile.sex = /^f/i.test(row.sex) ? 'female' : 'male';
        if (/^(ordinary|thin|coated|double|sealed|closed)$/i.test(row.clothing || '')) profile.clothing = row.clothing.toLowerCase();
        const assumed = ['age', 'rest_hr', 'base_rmssd', 'acclimatized']
          .filter(c => row[c] === undefined || row[c] === '');
        w = {
          id: row.worker_id, name: row.worker_id, person: row.person || row.worker_id, outcome: row.outcome || '', zone: row.zone || '-', profile, samples: [],
          note: assumed.length ? `Default values used for: ${assumed.join(', ')}` : 'Imported',
        };
        workers.set(row.worker_id, w);
      }
      w.samples.push(sample);
    });
    for (const w of workers.values()) {
      w.samples.sort((a, b) => a.t - b.t);
      for (let i = 1; i < w.samples.length; i++) {
        if (w.samples[i].t === w.samples[i - 1].t) {
          throw new Error(`${w.id}: two rows for minute ${w.samples[i].t}.`);
        }
      }
    }
    return [...workers.values()];
  }

  const api = { simulate, parseCsv, rng, SHIFT_MIN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatData = api;
})(this);
