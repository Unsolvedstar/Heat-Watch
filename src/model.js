// Heat-stress fusion model. Pure functions plus a per-worker streaming profiler.
// Runs in the browser (window.HeatModel) and in Node (require).
// NOT clinically validated: see README.md for what is published vs. heuristic.
(function (root) {
  'use strict';

  const CFG = {
    coreStart: 37.1,         // starting core temperature assumed for the filter and strain index
    coreCritical: 38.5,      // degC, estimated core temperature action level
    coreCaution: 38.0,
    psiCritical: 7.5,
    horizonMin: 30,          // forecast horizon
    trendWindowMin: 15,
    trendDampingMin: 45,     // trend decays with this time constant
    envDrivePerDegMin: 0.001,// heuristic: extra core drift per degC over WBGT limit
    stepDownMin: 5,          // an alert only drops after this long below its level
    hrStaleMin: 3,
    skinStaleMin: 3,
    envStaleMin: 15,
    defaultMetabolicW: 300,  // moderate work
    weights: { core: 0.30, psi: 0.20, skin: 0.15, hrv: 0.15, env: 0.20 }, // expert-set, not fitted
  };

  const LEVELS = ['normal', 'caution', 'high', 'critical'];
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const unit = (x, lo, hi) => clamp((x - lo) / (hi - lo), 0, 1);
  const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const inRange = (x, lo, hi) => (typeof x === 'number' && x >= lo && x <= hi ? x : null);

  // Underground WBGT (no solar load): 0.7 natural wet bulb + 0.3 globe.
  const wbgtUnderground = (tnwb, tg) => 0.7 * tnwb + 0.3 * tg;

  // NIOSH (2016) 1-hour time-weighted WBGT limit; metabolic rate in watts.
  function wbgtLimit(metabolicW, acclimatized) {
    const l = Math.log10(metabolicW);
    return acclimatized ? 56.7 - 11.5 * l : 59.9 - 14.1 * l;
  }

  // Buller et al. (2013) Kalman filter: core temperature from 1-minute heart rate.
  function coreTempStep(state, hr) {
    const x = state.ct;
    const v = state.v + 0.022 * 0.022;
    if (hr == null) return { ct: x, v };
    const c = -9.1428 * x + 384.4286;
    const k = (v * c) / (c * c * v + 18.88 * 18.88);
    const predictedHr = -4.5714 * x * x + 384.4286 * x - 7887.1;
    return { ct: x + k * (hr - predictedHr), v: (1 - k * c) * v };
  }

  // Moran et al. (1998) Physiological Strain Index, 0-10.
  function psi(ct, hr, ct0, hr0) {
    const t = (5 * (ct - ct0)) / (39.5 - ct0);
    const h = (5 * (hr - hr0)) / (180 - hr0);
    return clamp(t + h, 0, 10);
  }

  // RMSSD (ms) from raw RR intervals, rejecting implausible and ectopic beats.
  function rmssd(rr) {
    if (!rr || rr.length < 2) return null;
    const ok = x => x >= 300 && x <= 2000;
    let sum = 0, n = 0;
    for (let i = 1; i < rr.length; i++) {
      const a = rr[i - 1], b = rr[i];
      if (!ok(a) || !ok(b) || Math.abs(b - a) > 0.2 * a) continue;
      sum += (b - a) ** 2;
      n++;
    }
    return n >= 20 ? Math.sqrt(sum / n) : null;
  }

  function slopePerMin(points) {
    if (points.length < 5) return 0;
    const mt = mean(points.map(p => p.t)), my = mean(points.map(p => p.y));
    let num = 0, den = 0;
    for (const p of points) { num += (p.t - mt) * (p.y - my); den += (p.t - mt) ** 2; }
    return den ? num / den : 0;
  }

  // Damped-trend projection of estimated core temperature.
  function forecastCore(ct, ratePerMin, horizon) {
    const tau = CFG.trendDampingMin;
    const at = h => ct + ratePerMin * tau * (1 - Math.exp(-h / tau));
    const path = [];
    for (let h = 0; h <= horizon; h += 5) path.push({ h, ct: at(h), band: 0.3 + 0.005 * h });
    let minutesToCritical = null;
    if (ct >= CFG.coreCritical) minutesToCritical = 0;
    else if (ratePerMin > 0) {
      const frac = (CFG.coreCritical - ct) / (ratePerMin * tau);
      if (frac < 1) {
        const h = -tau * Math.log(1 - frac);
        if (h <= horizon) minutesToCritical = Math.ceil(h);
      }
    }
    return { path, end: at(horizon), minutesToCritical };
  }

  // Underground thermal environment bands from the South African DMR thermal stress
  // guideline (GN R146, Government Gazette 39656, 5 February 2016). Temperatures in degC.
  function saEnvironment(wb, db, tg) {
    if (wb == null && db == null) return null;
    if ((wb != null && wb > 32.5) || (db != null && db > 37)) return 'abnormal';
    // Globe at 37 or more falls outside the guideline's "hot" definition; treated as abnormal here.
    if (tg != null && tg >= 37) return 'abnormal';
    if (wb != null && wb >= 27.5) return 'hot';
    if ((wb != null && wb > 25) || (db != null && db > 32) || (tg != null && tg > 32)) return 'monitor';
    return 'below';
  }

  class Profiler {
    constructor(profile) {
      this.p = Object.assign(
        { age: 35, acclimatized: true, restHr: 65, baseRmssd: 40, hoursSlept: null }, profile);
      this.core = { ct: CFG.coreStart, v: 0 };
      this.t = null;
      this.startT = null;
      this.history = [];
      this.heatDose = 0; // degC*min above the WBGT limit
      this.symptoms = false;
      this.held = { rank: 0, belowSince: null };
    }

    // Escalate at once; step down only after a sustained improvement, to stop flapping.
    hold(rank, now) {
      const h = this.held;
      if (rank >= h.rank) { h.rank = rank; h.belowSince = null; }
      else if (h.belowSince == null) h.belowSince = now;
      else if (now - h.belowSince >= CFG.stepDownMin) { h.rank = rank; h.belowSince = null; }
      return h.rank;
    }

    // sample: { t (minutes), hr, rr[] | rmssd, skin, wbgt | tnwb+tg, metabolicW }
    push(sample) {
      const t = sample.t;
      if (!Number.isFinite(t)) throw new Error('sample.t must be a number of minutes');
      if (this.t != null && t <= this.t) throw new Error(`samples out of order at t=${t}`);
      if (this.startT == null) this.startT = t;
      // Missing minutes widen the filter uncertainty without inventing readings.
      if (this.t != null) {
        for (let m = this.t + 1; m < t; m++) this.core = coreTempStep(this.core, null);
      }
      const dt = this.t == null ? 1 : t - this.t;
      this.t = t;

      const hr = inRange(sample.hr, 30, 220);
      this.core = coreTempStep(this.core, hr);
      let wbgt = sample.wbgt;
      if (wbgt == null && sample.tnwb != null && sample.tg != null) {
        wbgt = wbgtUnderground(sample.tnwb, sample.tg);
      }
      const row = {
        t, hr,
        skin: inRange(sample.skin, 20, 42),
        wbgt: inRange(wbgt, 5, 50),
        rmssd: inRange(sample.rr ? rmssd(sample.rr) : sample.rmssd, 1, 300),
        metabolicW: inRange(sample.metabolicW, 100, 700) || CFG.defaultMetabolicW,
        // The guideline speaks of wet bulb; natural wet bulb stands in if that is all there is.
        wb: inRange(sample.wb ?? sample.tnwb, 0, 50),
        db: inRange(sample.db, 0, 70),
        tg: inRange(sample.tg, 0, 80),
        ct: this.core.ct,
      };
      this.history.push(row);
      if (this.history.length > 1500) this.history.splice(0, this.history.length - 1440);
      if (row.wbgt != null) {
        const over = row.wbgt - wbgtLimit(row.metabolicW, this.p.acclimatized);
        this.heatDose += Math.max(0, over) * Math.min(dt, CFG.envStaleMin);
      }
      return this.assess(t);
    }

    recent(key, minutes, now) {
      const out = [];
      for (let i = this.history.length - 1; i >= 0; i--) {
        const r = this.history[i];
        if (r.t <= now - minutes) break;
        if (r[key] != null) out.push({ t: r.t, y: r[key], row: r });
      }
      return out.reverse();
    }

    assess(now) {
      const p = this.p;
      const last = (key, maxAge) => {
        const a = this.recent(key, maxAge, now);
        return a.length ? a[a.length - 1].y : null;
      };
      const hr = last('hr', CFG.hrStaleMin);
      const skin = last('skin', CFG.skinStaleMin);
      const hourEnv = this.recent('wbgt', 60, now);
      const envFresh = this.recent('wbgt', CFG.envStaleMin, now).length > 0;
      const metabolicW = mean(this.recent('metabolicW', 60, now).map(x => x.y)) || CFG.defaultMetabolicW;
      const limit = wbgtLimit(metabolicW, p.acclimatized);
      const wbgtHour = envFresh ? mean(hourEnv.map(x => x.y)) : null;
      const wbgtNow = envFresh ? mean(this.recent('wbgt', 5, now).map(x => x.y)) ?? last('wbgt', CFG.envStaleMin) : null;
      const excess = wbgtHour == null ? null : wbgtHour - limit;
      const hrvNow = mean(this.recent('rmssd', 5, now).map(x => x.y));
      const hrvDrop = hrvNow == null ? null : clamp(1 - hrvNow / p.baseRmssd, 0, 1);

      const lastEnv = key => last(key, CFG.envStaleMin);
      const saBand = saEnvironment(lastEnv('wb'), lastEnv('db'), lastEnv('tg'));
      const saReason = saBand === 'abnormal'
        ? 'Abnormally hot environment (SA mine thermal stress guideline)'
        : saBand === 'hot' ? 'Hot environment (SA guideline: wet bulb 27.5 to 32.5 °C)' : null;

      const base = {
        saBand, wb: lastEnv('wb'), db: lastEnv('db'),
        t: now, hr, skin, wbgt: wbgtNow, wbgtHour, wbgtLimit: limit, rmssd: hrvNow, hrvDrop,
        heatDose: this.heatDose, fatigue: this.fatigue(now), missing: [],
      };
      if (hr == null) base.missing.push('heart rate');
      if (skin == null) base.missing.push('skin temperature');
      if (hrvNow == null) base.missing.push('HRV');
      if (wbgtNow == null) base.missing.push('WBGT');

      // Without heart rate there is no core estimate. Never report that as safe.
      if (hr == null) {
        // A worker who was High or Critical when the signal dropped stays at that level.
        const kept = this.symptoms ? 3 : this.held.rank >= 2 ? this.held.rank
          : saBand === 'abnormal' ? 2 : null;
        const reasons = ['No usable heart rate: check on worker and sensor'];
        if (this.symptoms) reasons.unshift('Symptoms reported');
        else if (this.held.rank >= 2) reasons.unshift(`Signal lost while ${LEVELS[this.held.rank]}`);
        if (saReason) reasons.push(saReason);
        return Object.assign(base, {
          level: kept == null ? 'nodata' : LEVELS[kept], score: null, ct: null, psi: null,
          forecast: null, drivers: [], reasons,
        });
      }

      const ct = this.core.ct;
      const strain = psi(ct, hr, CFG.coreStart, p.restHr);
      const trend = slopePerMin(this.recent('ct', CFG.trendWindowMin, now));
      const nowExcess = wbgtNow == null ? 0 : Math.max(0, wbgtNow - limit);
      const rate = clamp(trend, -0.03, 0.04) + CFG.envDrivePerDegMin * nowExcess;
      const forecast = forecastCore(ct, rate, CFG.horizonMin);

      const gradient = skin == null ? null : ct - skin;
      const parts = {
        core: unit(ct, 37.5, CFG.coreCritical),
        psi: unit(strain, 4, CFG.psiCritical),
        // Hot skin, or a collapsing core-to-skin gradient, means heat is not leaving.
        skin: skin == null ? null : Math.max(unit(skin, 34.5, 36.5), unit(2.5 - gradient, 0, 1.5)),
        hrv: hrvDrop == null ? null : unit(hrvDrop, 0.3, 0.8),
        env: excess == null ? null : unit(excess, -1, 3),
      };
      let total = 0, weight = 0;
      for (const k in parts) {
        if (parts[k] == null) continue;
        total += parts[k] * CFG.weights[k];
        weight += CFG.weights[k];
      }
      const score = Math.round((100 * total) / weight);
      const drivers = Object.keys(parts).map(k => ({
        key: k,
        value: parts[k],
        points: parts[k] == null ? null : (100 * parts[k] * CFG.weights[k]) / weight,
      }));

      let rank = score >= 75 ? 3 : score >= 55 ? 2 : score >= 30 ? 1 : 0;
      const reasons = [];
      const floor = (r, why) => { rank = Math.max(rank, r); reasons.push(why); };
      if (this.symptoms) floor(3, 'Symptoms reported');
      if (score >= 55) reasons.push(`Combined risk score ${score} of 100`);
      if (ct >= CFG.coreCritical) floor(3, `Estimated core temp ${ct.toFixed(1)} °C`);
      else if (ct >= CFG.coreCaution) floor(1, `Estimated core temp ${ct.toFixed(1)} °C`);
      if (strain >= CFG.psiCritical) floor(3, `Physiological strain ${strain.toFixed(1)} / 10`);
      if (forecast.minutesToCritical > 0) {
        floor(2, `Forecast to reach ${CFG.coreCritical} °C in about ${forecast.minutesToCritical} min`);
      }
      const hrWindow = this.recent('hr', 5, now);
      if (hrWindow.length >= 5 && hrWindow.every(x => x.y > 180 - p.age)) {
        floor(2, `Heart rate above ${180 - p.age} bpm for 5 min`);
      }
      // E.g. heart-rate-altering medicine: the estimate can read low, so no forecast is offered.
      if (p.hrUnreliable) floor(1, 'Heart rate may mislead for this worker: check in person');
      if (excess != null && excess > 0) floor(1, `WBGT ${excess.toFixed(1)} °C over limit (1 h mean)`);

      if (saBand === 'abnormal') floor(2, saReason);
      else if (saBand === 'hot') floor(1, saReason);

      const shown = this.hold(rank, now);
      if (shown > rank) reasons.push(`Alert held until ${CFG.stepDownMin} min of sustained improvement`);

      return Object.assign(base, {
        level: LEVELS[shown], score, ct, psi: strain, ratePerMin: rate,
        forecast: p.hrUnreliable ? null : forecast, drivers, reasons,
      });
    }

    // Shift fatigue indicator (0-100), reported separately from acute heat risk.
    fatigue(now) {
      if (this.startT == null) return 0;
      const hours = (now - this.startT) / 60;
      const hrv = mean(this.recent('rmssd', 30, now).map(x => x.y));
      const drop = hrv == null ? 0 : clamp(1 - hrv / this.p.baseRmssd, 0, 1);
      let f = 30 * unit(hours, 2, 10) + 35 * unit(drop, 0.2, 0.7) + 35 * unit(this.heatDose, 0, 400);
      if (this.p.hoursSlept != null) f += 25 * unit(7 - this.p.hoursSlept, 0, 3);
      return Math.round(Math.min(100, f));
    }
  }

  const api = { CFG, Profiler, wbgtUnderground, wbgtLimit, coreTempStep, psi, rmssd, forecastCore, saEnvironment };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatModel = api;
})(this);
