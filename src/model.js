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
    riskHorizonMin: 20,      // the risk looks this far ahead
    riskCaution: 15,         // percent
    riskHigh: 30,
    riskCritical: 75,
    stepDownMin: 5,          // an alert only drops after this long below its level
    hrStaleMin: 3,
    skinStaleMin: 3,
    envStaleMin: 15,
    defaultMetabolicW: 300,  // moderate work
    restMetabolicW: 117,     // sitting still
    restHrRef: 70,           // resting heart rate the filter was built around (assumed)
    restHrShare: 0.5,        // how much of a person's difference from it is removed
    lateStartHr: 25,         // first reading this far above rest: already working, so may already be hot
    unsureSd: 0.3,           // degC, uncertainty then
    gapSdPerMin: 0.01,       // degC of uncertainty gained per minute without heart rate
    offDutyHr: 10,           // time signed off counts as rest, at this many beats above resting heart rate
    kitPerKg: 0.027,         // each kg worn makes work this much heavier (Dorman & Havenith 2009)
    bodyKg: 70,              // the weight that watts in the NIOSH and ACGIH tables are for
    usualKg: { male: 70, female: 60 }, // stands in for a body weight nobody gave; the lighter one if sex is not known either
    olderFrom: 50,           // years: from here the SA guideline asks for a special medical assessment before strenuous work in heat
    recoveredHr: 90,         // after a break the heart should be no faster than this (NIOSH 2016, recovery heart rate)
    // Logistic regressions fitted by scripts/tune.js on the PROSPIE study (CC BY-NC 4.0).
    risk: {
      withSkin: { base: -154.452, core: 3.217, effort: 1.053, skin: 0.848 },
      hrOnly: { base: -118.721, core: 3.079, effort: 2.267 },
      skinTrust: 0.7,        // a loose skin sensor reads cool: it may only lower the risk to this share
    },
  };

  const LEVELS = ['normal', 'caution', 'high', 'critical'];
  // Watts: a little above the middle of each class of work in NIOSH (2016), table 5-1.
  const WORK = { light: 210, moderate: 300, heavy: 415, very: 525 };
  // Degrees of WBGT that clothing is worth, because less sweat can dry: ACGIH TLV for heat stress, table 1. It gives none
  // for a fully closed suit, where these limits must not be used at all.
  const CLOTHES = {
    ordinary: { add: 0, name: 'ordinary work clothes' },
    thin: { add: 0.5, name: 'thin disposable overalls' },
    coated: { add: 1, name: 'coated disposable overalls' },
    double: { add: 3, name: 'two layers of clothing' },
    sealed: { add: 11, name: 'a suit that sweat cannot get through' },
    closed: { add: 11, name: 'a fully closed suit', noLimit: true },
  };
  // The South African guideline on thermal stress in mines: DMRE notice 1754 of 2022, Government Gazette 45903 of
  // 11 February 2022, in force since 1 May 2022 in place of GN R146 of 2016.
  // Its table 1 puts a place in class A (abnormally hot), B (hot), C ("significant risk") or D. Each line is the lowest value
  // of that class in degC, and the worst measurement decides. Dry bulb and globe of 32 to 37 stand in both B and C there:
  // taken as B, the stricter one.
  const SA_FROM = {
    abnormal: { wb: 32.5, db: 37, tg: 37, wbgt: 34 },
    hot: { wb: 27.5, db: 32, tg: 32, wbgt: 30 },
    monitor: { wb: 25, db: 32, tg: 32, wbgt: 25 },
  };
  const SA_ORDER = ['below', 'monitor', 'hot', 'abnormal'];
  const SA_NAME = { wb: 'wet bulb', db: 'dry bulb', tg: 'globe', wbgt: 'WBGT' };
  // Body dimensions as criteria for work in heat: its annexure 6, table 1, and the employee risk profile in section 1.3.1
  // there. Work above 160 W for each square metre of skin is "strenuous", and strenuous work is the single biggest cause
  // of heat stroke in SA mines.
  const STRENUOUS_WM2 = 160;
  const STANDARD_AREA = 1.8;    // m², the body the watt figures in the tables are written for
  const bodyArea = (kg, m) => (kg == null || m == null ? null : 0.007184 * kg ** 0.425 * (100 * m) ** 0.725); // Du Bois
  const bmiOf = (kg, m) => (kg == null || m == null ? null : kg / (m * m));
  const MOST_W = 700;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const inRange = (x, lo, hi) => (typeof x === 'number' && x >= lo && x <= hi ? x : null);

  // Underground WBGT (no solar load): 0.7 natural wet bulb + 0.3 globe.
  const wbgtUnderground = (tnwb, tg) => 0.7 * tnwb + 0.3 * tg;

  // The same from a whirling hygrometer (aspirated wet bulb and dry bulb), for people moving at walking
  // pace and no hot surfaces: Bernard's method, equation 8 in Lemke & Kjellstrom (2012).
  const wbgtFromWetDry = (wb, db) => 0.67 * wb + 0.33 * db;

  // WBGT from whatever was measured, or null.
  function wbgtOf({ wbgt, tnwb, tg, wb, db }) {
    if (wbgt != null) return wbgt;
    if (tnwb != null && tg != null) return wbgtUnderground(tnwb, tg);
    return wb != null && db != null ? wbgtFromWetDry(wb, Math.max(db, tg ?? db)) : null;
  }

  // NIOSH (2016) 1-hour time-weighted WBGT limit; metabolic rate in watts.
  const LIMIT = { used: [56.7, 11.5], new: [59.9, 14.1] };
  function wbgtLimit(metabolicW, acclimatized) {
    const [a, b] = LIMIT[acclimatized ? 'used' : 'new'];
    return a - b * Math.log10(metabolicW);
  }

  // The same limit turned round: minutes of work in each hour, sitting still in the same place for the rest of it.
  // In steps of 5. 60 means the normal breaks are enough; NIOSH draws no schedule below 15.
  function workMinutes(wbgt, metabolicW, acclimatized) {
    const [a, b] = LIMIT[acclimatized ? 'used' : 'new'], rest = CFG.restMetabolicW;
    const mean = 10 ** ((a - wbgt) / b); // the most heat a body may make, averaged over the hour
    return clamp(5 * Math.floor((12 * (mean - rest)) / (metabolicW - rest)), 0, 60);
  }

  // What the protective gear adds to the work and to the heat, or null if nobody said anything that counts. For someone lighter than the tables
  // assume, the same gear is a bigger part of what they carry, so it counts for more. Someone heavier gets no discount.
  function kitLoad({ kitKg, bodyKg, sex, clothing } = {}) {
    const wears = CLOTHES[clothing], special = Boolean(wears?.add);
    if (kitKg == null && !special) return null;
    const body = bodyKg ?? CFG.usualKg[sex] ?? CFG.usualKg.female;
    return { kg: kitKg ?? null, share: kitKg == null ? null : kitKg / body, more: CFG.kitPerKg * (kitKg ?? 0) * Math.max(1, CFG.bodyKg / body), assumed: bodyKg == null,
      add: wears?.add ?? 0, noLimit: Boolean(wears?.noLimit), wears: special ? wears.name : null, text: [kitKg ? `${kitKg} kg of gear` : '', special ? wears.name : ''].filter(Boolean).join(' and ') };
  }
  const withKit = (watts, kit) => Math.min(MOST_W, watts * (1 + (kit?.more ?? 0)));
  // Minutes of work in each hour for someone dressed like that.
  const workMinutesIn = (kit, wbgt, watts, acclimatized) => (kit?.noLimit ? 0 : workMinutes(wbgt + (kit?.add ?? 0), withKit(watts, kit), acclimatized));

  // What the guideline says about putting this person to this work. It is about who may be given the job, so it
  // changes no alert level and clears nobody: that is for a doctor and whoever allocates the work.
  // watts is how hard the work is where they are, or null if nobody has said.
  function placement(p = {}, watts = null) {
    const { bodyKg = null, heightM = null, age = null } = p;
    const area = bodyArea(bodyKg, heightM), bmi = bmiOf(bodyKg, heightM);
    const load = watts == null ? null : withKit(watts, kitLoad(p)) / (area ?? STANDARD_AREA);
    const strenuous = load == null ? null : load > STRENUOUS_WM2;
    const flags = [];
    const say = (stop, text) => flags.push({ stop, text });
    const kg = bodyKg == null ? '' : `Body mass ${bodyKg} kg: `;
    if (bodyKg != null && bodyKg < 45) say(true, `${kg}under 45 kg is not fit for work in heat`);
    else if (bodyKg != null && bodyKg <= 55) {
      if (bodyKg < 50) say(false, `${kg}only with no medical problem and no heat illness before. A new recruit under 50 kg is not fit for work in heat`);
      say(strenuous === true, `${kg}not for strenuous work, over ${STRENUOUS_WM2} W for each m² of skin${strenuous === true ? ', and the work here is over that' : ''}`);
    }
    if (bmi != null) {
      const says = `BMI ${bmi.toFixed(0)}: `;
      if (bmi > 35 || bmi < 15) say(true, `${says}not fit for work in heat until it is 15 to 35`);
      else if (bmi >= 30) say(false, `${says}obesity is a known cause of heat stroke; only with no medical problem`);
      else if (bmi < 20) say(false, `${says}underweight; only with no medical problem and no heat illness before`);
    }
    if (age >= CFG.olderFrom && strenuous) say(false, `${age} years at strenuous work: from ${CFG.olderFrom} the guideline asks for a special medical assessment first`);
    if (p.restricted) say(true, 'A doctor has limited their work in heat');
    return { bmi, area, load, strenuous, flags: flags.sort((a, b) => b.stop - a.stop) };
  }

  // Points for too little sleep, from Transport Canada TP 14575E (2007), chapter 6: under 5 h in the last 24, under 12 h
  // in the last 48, and awake for longer than those 48 h of sleep. now and wokeAt are minutes of the shift.
  // known is false while an answer is missing: the points are then the least it can be. Null if nothing is known.
  function tiredness({ hoursSlept, sleptBefore, wokeAt }, now) {
    if (hoursSlept == null) return null;
    const both = sleptBefore == null ? null : hoursSlept + sleptBefore;
    const awake = wokeAt == null ? null : (now - wokeAt) / 60;
    const points = 4 * clamp(5 - hoursSlept, 0, 3) + (both == null ? 0 : 2 * clamp(12 - both, 0, 4) + Math.max(0, (awake ?? 0) - both));
    return { points: Math.round(points), known: both != null && awake != null, awake };
  }
  // What the guide asks for: nothing, watching yourself, a supervisor watching, or not starting until fit for work.
  const tiredBand = points => (points >= 9 ? 'stop' : points >= 5 ? 'watch' : points >= 1 ? 'self' : 'fine');

  // Has a cooling break done its work? ready is false while something still speaks against going back, null when that
  // cannot be told, and true when no reading speaks against it. It never means that someone is fit.
  function recovery(frame, restHr, symptoms = false) {
    const { hr = null, ct = null, coreSensor = null } = frame ?? {};
    const most = Math.max(CFG.recoveredHr, Math.round(restHr) + CFG.offDutyHr);
    const against = [];
    if (symptoms) against.push('symptoms reported');
    if (hr != null && Math.round(hr) > most) against.push(`heart rate ${Math.round(hr)}, should be ${most} or less`);
    if (coreSensor >= CFG.coreCaution) against.push(`core sensor reads ${coreSensor.toFixed(1)} °C, should be below ${CFG.coreCaution.toFixed(1)}`);
    else if (ct >= CFG.coreCaution) against.push(`estimated core temperature ${ct.toFixed(1)} °C, should be below ${CFG.coreCaution.toFixed(1)}`);
    return { ready: against.length ? false : hr == null ? null : true, against };
  }

  // Buller et al. (2013) Kalman filter: core temperature from 1-minute heart rate.
  // `offset` removes part of a person's unusual resting heart rate.
  function coreTempStep(state, hr, offset = 0) {
    const x = state.ct;
    const v = state.v + 0.022 * 0.022;
    if (hr == null) return { ct: x, v };
    const c = -9.1428 * x + 384.4286;
    const k = (v * c) / (c * c * v + 18.88 * 18.88);
    const predictedHr = -4.5714 * x * x + 384.4286 * x - 7887.1;
    return { ct: x + k * (hr - offset - predictedHr), v: (1 - k * c) * v };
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

  // Heart rate as a share of the person's range, using maximum = 208 - 0.7 x age (Tanaka 2001).
  const heartEffort = (hr, restHr, age) => clamp((hr - restHr) / (208 - 0.7 * age - restHr), 0, 1.2);

  // Chance in percent of reaching the action level, or having to stop, within riskHorizonMin.
  // `drivers` shows how much each reading adds compared with a cool, resting worker.
  function heatRisk(ct, effort, skin) {
    const { hrOnly, withSkin, skinTrust } = CFG.risk;
    const chance = (m, warm) => 1 / (1 + Math.exp(-(m.base + m.core * ct + m.effort * effort + (warm ? m.skin * skin : 0))));
    const plain = chance(hrOnly, false);
    const full = skin == null ? null : chance(withSkin, true);
    const useSkin = full != null && full >= skinTrust * plain;
    const m = useSkin ? withSkin : hrOnly;
    const push = {
      core: Math.max(0, m.core * (ct - CFG.coreStart)), effort: m.effort * effort,
      skin: useSkin ? Math.max(0, m.skin * (skin - 34)) : null,
    };
    const total = Object.values(push).reduce((sum, x) => sum + (x || 0), 0) || 1;
    return {
      percent: Math.round(100 * (useSkin ? full : full == null ? plain : skinTrust * plain)),
      drivers: Object.entries(push).map(([key, x]) => ({ key, share: x == null ? null : x / total })),
    };
  }

  // The class of a place from what was measured there, to a tenth of a degree, as it is shown. `by` says what decides when the
  // wet bulb alone would not, because the screens show the wet bulb. Natural wet bulb stands in if that is all there is.
  // The guideline means the WBGT of an hour; what comes in here is that of the last minutes, so that rising heat is not missed.
  function saEnvironment(env) {
    const seen = { wb: env.wb ?? env.tnwb, db: env.db, tg: env.tg, wbgt: wbgtOf(env) };
    const known = Object.keys(SA_NAME).filter(k => seen[k] != null);
    if (!known.length) return null;
    for (const [band, from] of Object.entries(SA_FROM)) {
      const k = known.find(key => Number(seen[key].toFixed(1)) >= from[key]);
      if (k) return { band, by: k === 'wb' ? null : `${SA_NAME[k]} ${seen[k].toFixed(1)} °C` };
    }
    return { band: 'below', by: null };
  }
  // The worst of several, or nothing if none is known.
  const worstPlace = list => list.filter(p => p?.band).sort((a, b) => SA_ORDER.indexOf(b.band) - SA_ORDER.indexOf(a.band) || Boolean(a.by) - Boolean(b.by))[0];

  class Profiler {
    constructor(profile) {
      this.p = Object.assign(
        { age: 35, acclimatized: true, restHr: CFG.restHrRef, baseRmssd: 40 }, profile);
      this.core = { ct: CFG.coreStart, v: 0 };
      this.lastHr = null; // { t, hr }
      this.t = null;
      this.history = [];
      this.symptoms = false;
      this.silent = null; // why they may be lying somewhere, unable to call: they did not answer
      this.held = { rank: 0, belowSince: null };
      this.heldBody = { rank: 0, belowSince: null }; // the same, ignoring the air temperature rule
    }

    // A model that has already seen these minutes, for a page opened again during a shift. A break of
    // `restart` minutes or more means a new shift: only what came after it counts.
    static resume(profile, rows, now, restart = 360) {
      const known = rows.filter(r => r.t < now);
      const from = known.findLastIndex((r, i) => (known[i + 1]?.t ?? now) - r.t >= restart) + 1;
      const model = new Profiler(profile);
      for (const row of known.slice(from)) if (model.t == null || row.t > model.t) model.push(row);
      return model;
    }

    // Escalate at once; step down only after a sustained improvement, to stop flapping.
    hold(rank, now, h = this.held) {
      if (rank >= h.rank) { h.rank = rank; h.belowSince = null; }
      else if (h.belowSince == null) h.belowSince = now;
      else if (now - h.belowSince >= CFG.stepDownMin) { h.rank = rank; h.belowSince = null; }
      return h.rank;
    }

    // One minute of the core temperature filter. A short pause keeps the last heart rate. After a long
    // one, or when a strap goes on mid-work, the estimate is unsure and so catches up quickly.
    filterMinute(t, hr, offDuty = false) {
      const offset = CFG.restHrShare * (this.p.restHr - CFG.restHrRef);
      const away = this.lastHr ? t - this.lastHr.t : null;
      if (hr == null) {
        const assumed = offDuty ? this.p.restHr + CFG.offDutyHr : away != null && away <= CFG.hrStaleMin ? this.lastHr.hr : null;
        this.core = coreTempStep(this.core, assumed, offset);
        return;
      }
      let sd = 0;
      if (away == null) sd = hr > this.p.restHr + CFG.lateStartHr ? CFG.unsureSd : 0;
      else if (away > CFG.hrStaleMin) sd = Math.min(CFG.unsureSd, CFG.gapSdPerMin * away);
      this.core = coreTempStep({ ct: this.core.ct, v: Math.max(this.core.v, sd * sd) }, hr, offset);
      this.lastHr = { t, hr };
    }

    // sample: { t (minutes), hr, rr[] | rmssd, skin, coreSensor, wbgt | tnwb+tg, metabolicW,
    //           offDuty: [from, to) minutes signed off since the last sample }
    push(sample) {
      const t = sample.t;
      if (!Number.isFinite(t)) throw new Error('sample.t must be a number of minutes');
      if (this.t != null && t <= this.t) throw new Error(`samples out of order at t=${t}`);
      const [off, on] = sample.offDuty ?? [];
      if (this.t != null) for (let m = this.t + 1; m < t; m++) this.filterMinute(m, null, m >= off && m < on);
      this.t = t;

      const hr = inRange(sample.hr, 30, 220);
      this.filterMinute(t, hr);
      const row = {
        t, hr,
        skin: inRange(sample.skin, 20, 42),
        coreSensor: inRange(sample.coreSensor, 35, 43),
        wbgt: inRange(wbgtOf(sample), 5, 50),
        rmssd: inRange(sample.rr ? rmssd(sample.rr) : sample.rmssd, 1, 300),
        metabolicW: Math.min(MOST_W, inRange(sample.metabolicW, 100, 2000) ?? CFG.defaultMetabolicW),
        // The guideline speaks of wet bulb; natural wet bulb stands in if that is all there is.
        wb: inRange(sample.wb ?? sample.tnwb, 0, 50),
        db: inRange(sample.db, 0, 70),
        tg: inRange(sample.tg, 0, 80),
        ct: this.core.ct,
      };
      if (sample.offDuty) row.offDuty = sample.offDuty;
      this.history.push(row);
      if (this.history.length > 1500) this.history.splice(0, this.history.length - 1440);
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
      const coreSensor = last('coreSensor', CFG.skinStaleMin);
      const hourEnv = this.recent('wbgt', 60, now);
      const envFresh = this.recent('wbgt', CFG.envStaleMin, now).length > 0;
      // Heavier gear also raises the heart rate, so the risk has it already: here it only counts for the heat limit.
      const kit = kitLoad(p);
      const metabolicW = withKit(mean(this.recent('metabolicW', 60, now).map(x => x.y)) || CFG.defaultMetabolicW, kit);
      const limit = wbgtLimit(metabolicW, p.acclimatized) - (kit?.add ?? 0); // for the heat of the place as it is measured
      const wbgtHour = envFresh ? mean(hourEnv.map(x => x.y)) : null;
      const wbgtNow = envFresh ? mean(this.recent('wbgt', 5, now).map(x => x.y)) ?? last('wbgt', CFG.envStaleMin) : null;
      const excess = wbgtHour == null ? null : wbgtHour - limit;
      const hrvNow = mean(this.recent('rmssd', 5, now).map(x => x.y));
      const hrvDrop = hrvNow == null ? null : clamp(1 - hrvNow / p.baseRmssd, 0, 1);

      const lastEnv = key => last(key, CFG.envStaleMin);
      const { band: saBand = null, by: saBy = null } = saEnvironment({ wb: lastEnv('wb'), db: lastEnv('db'), tg: lastEnv('tg'), wbgt: wbgtNow }) ?? {};
      const saName = { abnormal: 'Abnormally hot', hot: 'Hot' }[saBand];
      const saReason = saName ? `${saName} environment (SA guideline): ${saBy ?? `wet bulb ${lastEnv('wb').toFixed(1)} °C`}` : null;

      const base = {
        saBand, saBy, wb: lastEnv('wb'), db: lastEnv('db'),
        t: now, hr, skin, coreSensor, envOnly: false, wbgt: wbgtNow, wbgtHour, wbgtLimit: limit, rmssd: hrvNow, hrvDrop,
        missing: [],
      };
      if (hr == null) base.missing.push('heart rate');
      if (skin == null) base.missing.push('skin temperature');
      if (hrvNow == null) base.missing.push('HRV');
      if (wbgtNow == null) base.missing.push('WBGT');

      // Without heart rate there is no core estimate. Never report that as safe.
      if (hr == null) {
        // A worker who was High or Critical when the signal dropped stays at that level.
        const sensorHot = coreSensor != null && coreSensor >= CFG.coreCritical;
        const kept = this.silent || this.symptoms || sensorHot ? 3 : this.held.rank >= 2 ? this.held.rank
          : saBand === 'abnormal' ? 2 : null;
        const reasons = ['No usable heart rate: check on worker and sensor'];
        if (sensorHot) reasons.unshift(`Core sensor reads ${coreSensor.toFixed(1)} °C`);
        if (this.symptoms) reasons.unshift('Symptoms reported');
        else if (this.held.rank >= 2) reasons.unshift(`Signal lost while ${LEVELS[this.held.rank]}`);
        if (this.silent) reasons.unshift(this.silent);
        if (saReason) reasons.push(saReason);
        return Object.assign(base, {
          level: kept == null ? 'nodata' : LEVELS[kept], risk: null, ct: null, psi: null, effort: null,
          drivers: [], reasons,
          // True when nothing but the lost signal, or a hot place, is behind the level: they were well when it dropped.
          lostOnly: !(this.silent || this.symptoms || sensorHot || this.heldBody.rank >= 2),
        });
      }

      const ct = this.core.ct;
      const strain = psi(ct, hr, CFG.coreStart, p.restHr);
      const effort = heartEffort(hr, p.restHr, p.age);
      const { percent: risk, drivers } = heatRisk(Math.max(ct, coreSensor ?? ct), effort, skin);

      let rank = risk >= CFG.riskCritical ? 3 : risk >= CFG.riskHigh ? 2 : risk >= CFG.riskCaution ? 1 : 0;
      const reasons = [];
      const floor = (r, why) => { rank = Math.max(rank, r); reasons.push(why); };
      if (this.symptoms) floor(3, 'Symptoms reported');
      if (rank > 0) reasons.push(`${risk}% risk of overheating within ${CFG.riskHorizonMin} min`);
      if (ct >= CFG.coreCritical) floor(3, `Estimated core temp ${ct.toFixed(1)} °C`);
      else if (ct >= CFG.coreCaution) floor(1, `Estimated core temp ${ct.toFixed(1)} °C`);
      // Wearable core sensors can read low, so one may raise the level but never lower it.
      if (coreSensor >= CFG.coreCritical) floor(3, `Core sensor reads ${coreSensor.toFixed(1)} °C`);
      else if (coreSensor >= CFG.coreCaution) floor(1, `Core sensor reads ${coreSensor.toFixed(1)} °C`);
      if (strain >= CFG.psiCritical) floor(3, `Physiological strain ${strain.toFixed(1)} / 10`);
      const hrWindow = this.recent('hr', 5, now);
      if (hrWindow.length >= 5 && hrWindow.every(x => x.y > 180 - p.age)) {
        floor(2, `Heart rate above ${180 - p.age} bpm for 5 min`);
      }
      // E.g. heart-rate-altering medicine: the estimate and the risk can read low.
      if (p.hrUnreliable) floor(1, 'Heart rate may mislead for this worker: check in person');
      if (p.restricted) floor(1, 'A doctor has limited their work in heat: check in person');
      if (excess != null && excess > 0) floor(1, `WBGT ${excess.toFixed(1)} °C over limit (1 h mean${kit?.text ? `, with ${kit.text}` : ''})`);
      if (kit?.noLimit) floor(1, 'Fully closed suit: no heat limit covers it. Follow the site procedure');

      const body = this.hold(rank, now, this.heldBody);
      if (saBand === 'abnormal') floor(2, saReason);
      else if (saBand === 'hot') floor(1, saReason);

      const shown = this.hold(rank, now);
      if (shown > rank) reasons.push(`Alert held until ${CFG.stepDownMin} min of sustained improvement`);
      // After the hold, so that it ends at once when they answer.
      if (this.silent) reasons.unshift(this.silent);

      return Object.assign(base, {
        // True when the place, not this worker's body, is the only cause of the alert.
        level: this.silent ? 'critical' : LEVELS[shown], envOnly: !this.silent && shown >= 2 && body < 2,
        risk, ct, psi: strain, effort, drivers, reasons,
      });
    }
  }

  const api = { CFG, WORK, Profiler, wbgtUnderground, wbgtFromWetDry, wbgtOf, wbgtLimit, workMinutes, workMinutesIn, kitLoad, withKit, CLOTHES, placement, bodyArea, bmiOf, STRENUOUS_WM2, tiredness, tiredBand, recovery,
    coreTempStep, psi, rmssd, heartEffort, heatRisk, saEnvironment, worstPlace };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatModel = api;
})(this);
