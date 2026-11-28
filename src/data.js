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
      profile: { age: 41, acclimatized: true, restHr: 62, baseRmssd: 38 },
      hr: t => ramp(t, 90, 190, 100, 146), wbgt: t => ramp(t, 90, 130, 27, 31.5) },
    { id: 'W-102', name: 'New starter', zone: 'Stope 4', note: 'Not yet acclimatised',
      profile: { age: 23, acclimatized: false, restHr: 68, baseRmssd: 55 },
      hr: t => ramp(t, 20, 170, 102, 134), wbgt: t => ramp(t, 90, 130, 27, 31) },
    { id: 'W-103', name: 'Loader operator', zone: 'Haulage', note: 'Cool airway, light work',
      profile: { age: 36, acclimatized: true, restHr: 64, baseRmssd: 42 },
      hr: () => 90, wbgt: () => 24.5 },
    { id: 'W-104', name: 'Support crew', zone: 'Stope 2', note: 'Takes a cooling break',
      profile: { age: 33, acclimatized: true, restHr: 60, baseRmssd: 46 },
      hr: t => (t >= 140 && t < 170 ? 80 : 124), wbgt: t => (t >= 140 && t < 170 ? 23 : 29) },
    { id: 'W-105', name: 'Winch operator', zone: 'Stope 2', note: 'Short night, slow cardiac drift',
      profile: { age: 52, acclimatized: true, restHr: 70, baseRmssd: 28, hoursSlept: 4.5 },
      hr: t => ramp(t, 0, 240, 92, 128), wbgt: () => 28.5 },
    { id: 'W-106', name: 'Sampler', zone: 'Return airway', note: 'Wearable drops out late in shift',
      profile: { age: 29, acclimatized: true, restHr: 58, baseRmssd: 60 },
      hr: t => ramp(t, 100, 200, 98, 128), wbgt: t => ramp(t, 100, 180, 27, 30), dropAfter: 205 },
  ];

  function simulate() {
    return CREW.map((w, i) => {
      const r = rng(1000 + i);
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
    core_temp_c: 'coreMeasured',
  };
  const PROFILE = { age: 'age', rest_hr: 'restHr', base_rmssd: 'baseRmssd', hours_slept: 'hoursSlept' };

  function parseCsv(text) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) throw new Error('CSV needs a header row and at least one data row.');
    const head = lines[0].split(',').map(h => h.trim().toLowerCase());
    for (const need of ['worker_id', 'minute', 'hr_bpm']) {
      if (!head.includes(need)) throw new Error(`CSV is missing the "${need}" column.`);
    }
    const workers = new Map();
    lines.slice(1).forEach((line, i) => {
      const cells = line.split(',').map(c => c.trim());
      const row = Object.fromEntries(head.map((h, j) => [h, cells[j] ?? '']));
      const num = key => (row[key] === undefined || row[key] === '' ? null : Number(row[key]));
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
        // Unknown acclimatisation is treated as not acclimatised (stricter limit).
        profile.acclimatized = /^(1|true|yes)$/i.test(row.acclimatized || '');
        profile.hrUnreliable = /^(1|true|yes)$/i.test(row.hr_unreliable || '');
        const assumed = ['age', 'rest_hr', 'base_rmssd', 'acclimatized']
          .filter(c => row[c] === undefined || row[c] === '');
        w = {
          id: row.worker_id, name: row.worker_id, zone: row.zone || '-', profile, samples: [],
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

  const api = { simulate, parseCsv, SHIFT_MIN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatData = api;
})(this);
