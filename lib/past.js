// What closed shifts add up to. For a manager: numbers by shift and by place, never who. For a nurse or doctor: the
// shifts of one person. Everything comes from the saved reports, so it goes when they are deleted.
'use strict';
const { PATIENCE, HOT_PLACE, aboutBody } = require('../src/alerts.js');
const { saEnvironment, worstPlace } = require('../src/model.js');
const { buildReport } = require('./report.js');
const { NOT_MOVING } = require('./shift.js');
const heat = require('./heat.js');

const DAY = 86400000;
const BARS = 40; // more shifts than this are shown by week
const FEW = 30; // too few judged alerts to say how often they are right

const pause = () => new Promise(resolve => setImmediate(resolve));
const middle = list => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : null);
const top = (a, b) => (a == null ? b ?? null : b == null ? a : Math.max(a, b));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const share = (part, whole) => (whole ? part / whole : 0);

const blank = () => ({ shifts: 0, people: 0, minutes: 0, noHeartRate: 0, hot: 0, unmeasured: 0, alerts: { critical: 0, high: 0, place: 0, nodata: 0 },
  reached: { critical: 0, high: 0 }, waits: [], late: 0, never: 0, symptoms: 0, silent: 0, breaks: 0, early: 0, right: 0, wrong: 0, left: 0,
  // The same answers again, kept apart by what was said: a site whose Critical alerts are nearly always right
  // and whose High alerts are half wrong has one threshold to talk about, not two.
  judged: { critical: { right: 0, wrong: 0 }, high: { right: 0, wrong: 0 } },
  // What came of the alarm a phone raises by itself when its owner stops moving and does not answer it.
  // alarms: how often that happened. fine: how many of those people turned out to be all right. A site whose
  // alarms are always false has its waiting time too short for the way people work there. A question answered in
  // time is not here: nothing is sent when somebody simply moves again or presses the button, and nothing should be.
  still: { alarms: 0, fine: 0 } });

// Adds b to a: numbers are summed, lists joined.
function plus(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === 'number') a[k] = (a[k] ?? 0) + v;
    else if (Array.isArray(v)) a[k] = [...(a[k] ?? []), ...v];
    else a[k] = plus(a[k] ?? {}, v);
  }
  return a;
}

// Reports from before places were saved only have what was measured by hand.
const byHand = report => report.log.filter(e => e.type === 'reading').map(e => [e.zone, { wb: e.env.wb, wbgt: null }]);

// One report in numbers. who stays on the server, to find the shifts of one person.
function digest(report) {
  const at = m => report.startMs + (m * 60000) / report.speed;
  const sum = { ...blank(), shifts: 1 }, places = {}, who = [];
  const place = zone => (places[zone] ??= { ...blank(), shifts: 1, wb: null, wbgt: null });
  const both = (zone, numbers) => { plus(sum, numbers); plus(place(zone), numbers); };
  for (const w of report.workers) {
    if (w.practice || w.from == null) continue;
    both(w.zone, { people: 1, minutes: w.minutes, noHeartRate: w.noHeartRate, hot: w.heat?.total ?? w.heat?.hot ?? 0, unmeasured: w.heat?.unknown ?? 0,
      reached: w.worst ? { [w.worst.level]: 1 } : {}, symptoms: w.symptoms.length, silent: w.silent?.length ?? 0,
      breaks: w.cooling.length, early: w.cooling.filter(c => c.against).length, left: w.stillOn ? 1 : 0 });
    who.push({ id: w.id, name: w.name, zone: w.zone, worst: w.worst?.level ?? null, symptoms: w.symptoms.length, silent: w.silent?.length ?? 0 });
  }
  const zoneOf = new Map(report.workers.map(w => [w.id, w.zone]));
  const ownAlarm = new Set(); // whose phone raised the alarm itself, with nobody having answered for them yet
  for (const e of report.log ?? []) {
    const zone = zoneOf.get(e.id) ?? '-';
    if (e.type === 'silent' && e.why === NOT_MOVING) {
      ownAlarm.add(e.id);
      both(zone, { still: { alarms: 1 } });
    } else if (['fine', 'unwell', 'helped', 'off'].includes(e.type) && ownAlarm.delete(e.id)) {
      if (e.type === 'fine') both(zone, { still: { fine: 1 } }); // the others found something, or nobody said
    }
  }
  for (const a of report.alerts) {
    if (a.practice) continue;
    const zone = zoneOf.get(a.workerId) ?? '-', wait = a.ackBy == null ? null : a.ackMinute - a.minute;
    both(zone, { alerts: { [a.rank === HOT_PLACE ? 'place' : a.level]: 1 } });
    if (a.rank >= HOT_PLACE) both(zone, wait == null ? { never: 1 } : { waits: [wait], late: wait > PATIENCE[a.level] ? 1 : 0 });
    if (aboutBody(a) && a.right != null) {
      const said = a.right ? { right: 1 } : { wrong: 1 };
      both(zone, { ...said, judged: { [a.level]: said } });
    }
  }
  for (const [zone, { wb, wbgt, band, by }] of report.places ? Object.entries(report.places) : byHand(report)) {
    const p = place(zone);
    Object.assign(p, { wb: top(p.wb, wb), wbgt: top(p.wbgt, wbgt) }, band ? { band, by } : saEnvironment({ wb })); // older reports have only the wet bulb
  }
  return { id: report.id, began: at(report.began), ended: at(report.ended), sum, places, who };
}

// Ready to send: how long answers took, instead of every single wait.
function tidy({ waits, ...rest }) {
  const urgent = rest.alerts.critical + rest.alerts.high + rest.alerts.place;
  return { ...rest, urgent, answered: waits.length, typical: middle(waits), slowest: waits.length ? Math.max(...waits) : null };
}

// What stands out, in plain words, each with what to do about it. The most important first.
function findings(total, places) {
  const out = [], urgent = total.alerts.critical + total.alerts.high + total.alerts.place;
  const say = (text, todo) => out.push({ text, todo });
  if (!total.shifts) return out;
  if (total.left) say(`${plural(total.left, 'time')} someone was never signed off at the end of a shift.`, 'Make sure a supervisor signs everyone off: it is how you know they came out.');
  if (total.never) say(`${plural(total.never, 'urgent alert')} ${total.never === 1 ? 'was' : 'were'} never answered.`, 'Find out who was watching then, and whether the alarm sound was on.');
  if (total.late) say(`${total.late} of ${plural(urgent, 'urgent alert')} waited longer than planned: over ${PATIENCE.critical} min for Critical, over ${PATIENCE.high} for High.`, 'Give more people access on a phone, or switch on alerts for locked phones.');
  for (const p of places) {
    const here = p.alerts.critical + p.alerts.high + p.alerts.place, part = share(here, urgent), time = share(p.minutes, total.minutes);
    if (here >= 3 && part >= 0.4 && part > 1.4 * time) {
      say(`${p.zone} had ${here} of the ${plural(urgent, 'urgent alert')} in ${Math.round(100 * time)}% of the hours watched.${p.wb == null ? '' : ` Its wet bulb reached ${p.wb.toFixed(1)} °C.`}`,
        'Look at the ventilation and cooling there first, or at how heavy the work is.');
    } else if (p.band === 'abnormal' && p.minutes) {
      say(`${p.zone} was abnormally hot: ${p.by ?? `its wet bulb reached ${p.wb.toFixed(1)} °C`}.`, 'Nobody should do normal work there until it is cooler.');
    }
  }
  for (const p of places) {
    if (p.minutes >= 300 && share(p.noHeartRate, p.minutes) > 0.1) {
      say(`${p.zone}: no heart rate for ${Math.round(100 * share(p.noHeartRate, p.minutes))}% of the time.`, 'Check the signal there, and whether straps are worn tight and wet.');
    }
    if (p.minutes >= 300 && share(p.unmeasured, p.minutes) > 0.5) {
      say(`${p.zone}: nobody measured the temperature for ${Math.round(100 * share(p.unmeasured, p.minutes))}% of the time.`, 'Measure at the start of each shift and every two hours. Work and rest times depend on it.');
    }
  }
  if (total.early >= 2 && share(total.early, total.breaks) > 0.2) {
    say(`${total.early} of ${plural(total.breaks, 'cooling break')} ended before the readings allowed it.`, 'Give people longer to recover: whoever goes back too soon is in trouble again sooner.');
  }
  const judged = total.right + total.wrong;
  if (judged >= FEW && share(total.right, judged) < 0.5) {
    say(`Only ${total.right} of ${judged} judged alerts were right.`, 'Too many false alarms make people stop listening. Talk to your safety officer and doctor about the thresholds.');
  }
  // How the five-minute rule is working out here. The waiting time is a site setting with no study behind it, so
  // this is the only evidence a site has for whether its own is right for the work people do.
  const still = total.still ?? { alarms: 0, fine: 0 };
  if (still.alarms >= FEW / 3 && still.fine === still.alarms) {
    say(`Phones raised the alarm ${still.alarms} times after somebody stopped moving, and every one of those people was all right.`,
      'None of them has been a real one yet. If people are being asked while they sit to rest or wait for a hoist, give them longer before the phone asks, under Set up.');
  }
  // Which of the two is the noisy one. Worth saying only when each has been judged often enough to mean something.
  const level = name => { const { right, wrong } = total.judged?.[name] ?? { right: 0, wrong: 0 }; return { right, n: right + wrong }; };
  const [crit, high] = [level('critical'), level('high')];
  if (crit.n >= FEW / 2 && high.n >= FEW / 2 && share(high.right, high.n) + 0.25 < share(crit.right, crit.n)) {
    say(`${high.right} of ${high.n} High alerts were right, against ${crit.right} of ${crit.n} Critical ones.`,
      'The Critical warnings are being borne out and the High ones often are not. Take that difference to your safety officer: it is the High threshold to ask about, not the whole thing.');
  }
  return out;
}

class Past {
  constructor(site) { Object.assign(this, { site, known: new Map() }); }

  add(report) { this.known.set(report.id, digest(report)); }

  // Reports that were deleted take their numbers with them.
  forget() {
    const kept = new Set(this.site.data.history.map(h => h.id));
    for (const id of this.known.keys()) if (!kept.has(id)) this.known.delete(id);
  }

  // Reads each report once, and lets the monitoring go on in between.
  async load() {
    for (const { id } of [...this.site.data.history]) {
      if (this.known.has(id)) continue;
      try { this.add(this.site.report(id)); } catch { this.known.set(id, null); } // it cannot be read: left out, and said
      await pause();
    }
    return [...this.known.values()].filter(Boolean).sort((a, b) => a.began - b.began);
  }

  async trends(days = 30) {
    const all = await this.load(), now = this.site.clock(), from = now - days * DAY;
    const shifts = all.filter(s => s.began >= from), before = all.filter(s => s.began < from && s.began >= from - days * DAY);
    const add = list => list.reduce((sum, s) => plus(sum, s.sum), blank());
    const places = new Map();
    for (const s of shifts) {
      for (const [zone, { wb, wbgt, band, by, ...numbers }] of Object.entries(s.places)) {
        const p = places.get(zone) ?? { ...blank(), zone, wb: null, wbgt: null, band: null, by: null };
        places.set(zone, Object.assign(plus(p, numbers), { wb: top(p.wb, wb), wbgt: top(p.wbgt, wbgt) }, worstPlace([p, { band, by }])));
      }
    }
    const list = [...places.values()].map(({ zone, ...p }) => ({ zone, ...tidy(p) }))
      .sort((a, b) => b.urgent - a.urgent || b.minutes - a.minutes);
    const total = add(shifts), weekly = shifts.length > BARS, groups = new Map();
    for (const s of shifts) {
      const day = new Date(s.began), monday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7)).getTime();
      const key = weekly ? monday : s.id;
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return {
      site: this.site.data.name, days, from, weekly, since: all[0]?.began ?? null, unread: [...this.known.values()].filter(v => v === null).length,
      bars: [...groups].map(([key, group]) => ({ from: weekly ? key : group[0].began, to: group.at(-1).ended, ...tidy(add(group)) })),
      total: tidy(total), before: before.length ? tidy(add(before)) : null, places: list, findings: findings(total, list), now: this.site.shift.counts(),
    };
  }

  // Everyone with a shift that is still kept, and everyone on the crew list.
  async people() {
    const { workers } = this.site.data, list = new Map();
    const entry = (id, name, zone) => {
      if (!list.has(id)) list.set(id, { id, name, zone, crew: Object.hasOwn(workers, id), shifts: 0, last: null, critical: 0, high: 0, symptoms: 0, silent: 0 });
      return list.get(id);
    };
    for (const w of Object.values(workers)) entry(w.worker_id, w.name ?? w.worker_id, w.zone ?? '-');
    for (const s of await this.load()) {
      for (const w of s.who) {
        const p = entry(w.id, w.name, w.zone);
        p.shifts++;
        p.last = s.began;
        if (w.worst) p[w.worst]++;
        p.symptoms += w.symptoms;
        p.silent += w.silent;
      }
    }
    return { people: [...list.values()], days: this.site.data.retainDays };
  }

  // One person: what is known about them and each of their shifts, the newest first.
  async person(id) {
    const { site } = this, w = site.data.workers[id], rows = [];
    const add = report => {
      const row = report.workers.find(x => x.id === id);
      if (!row || row.practice || row.from == null) return;
      rows.push({ shift: report.id, startMs: report.startMs, speed: report.speed, limits: report.limits, ...row, alerts: report.alerts.filter(a => a.workerId === id) });
    };
    if (site.shift.workers.get(id)?.frames.length) add(buildReport(site.shift, { id: 'now', site: site.data.name }));
    for (const s of (await this.load()).reverse()) {
      if (!s.who.some(x => x.id === id)) continue;
      add(site.report(s.id));
      await pause();
    }
    return { id, name: w?.name ?? rows[0]?.name ?? id, crew: Boolean(w), zone: w?.zone ?? null, age: w?.age ?? null, sex: w?.sex ?? null, bodyKg: w?.body_kg ?? null, kitKg: w?.kit_kg ?? null, heightM: w?.height_m ?? null, clothing: w?.clothing ?? null, restricted: Boolean(w?.restricted), restHr: w?.rest_hr ?? null, restAt: w?.rest_at ?? null,
      used: heat.usedTo(w), plan: w ? heat.plan(w, site.data.shiftHours) : null, unsure: Boolean(w?.hr_unreliable), rows };
  }
}

module.exports = { Past, digest };
