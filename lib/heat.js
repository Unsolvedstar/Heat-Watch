// Getting used to the heat: how much of it is advised today for someone new to it, or back after a week or more.
// Shares of a normal shift and the week: NIOSH (cdc.gov/niosh/heat-stress/recommendations/acclimatization.html).
'use strict';

const STEPS = { new: [0.2, 0.4, 0.6, 0.8], back: [0.5, 0.6, 0.8] };
const AWAY_DAYS = 7;
const USED_DAYS = 7; // NIOSH: it takes 7 to 14 days
const COUNTS_MIN = 120; // "about two hours" a day are needed (US Army Heat Acclimation Guide, 2011)
const HEAT_WBGT = 25; // degC: NIOSH's limit for moderate work by someone not used to it

const dayOf = ms => { // the local date
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
};
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;

// What the crew form says: yes, no, back (from leave) or null (not known).
const usedTo = w => (w?.acclimatized === true ? (w.heat?.back ? 'back' : 'yes') : w?.acclimatized === false ? 'no' : null);

// A worker's record, kept in site.json as `heat`: days done since they were new or came back, `on` the last of those,
// `last` the last day on which heat cannot be ruled out, and whether they are back from leave.
const fresh = (used, today) => ({ yes: { last: today }, back: { back: true, days: 0, last: today }, no: { days: 0 } }[used] ?? {});

// Away for a week or more: start again. Someone who was used to it needs fewer days than someone new.
function checkAway(w, today) {
  const last = w.heat?.last;
  if (!last || daysBetween(last, today) < AWAY_DAYS) return;
  w.heat = { ...(w.acclimatized === true ? { back: true } : {}), days: 0, last };
}

// Null for someone used to the heat. minutes is null once a full shift is all right.
function plan(w, shiftHours) {
  const used = usedTo(w), days = w.heat?.days ?? 0;
  if (used === 'yes') return null;
  const share = STEPS[used === 'back' ? 'back' : 'new'][days];
  return { kind: { no: 'new', back: 'back' }[used] ?? 'unknown', day: days + 1, minutes: share == null ? null : Math.round(share * shiftHours * 60) };
}

// After a shift. A day counts after two hours in the heat, or as long as was advised if that is less.
function count(w, { hot, unknown }, advised, day) {
  const h = w.heat ??= {};
  if (h.on === day) return; // two shifts in one day
  if (hot >= Math.min(COUNTS_MIN, advised?.minutes ?? COUNTS_MIN)) {
    Object.assign(h, { days: (h.days ?? 0) + 1, on: day, last: day });
    if (h.back && h.days >= STEPS.back.length) w.heat = { last: day, on: day };
  } else if (hot + unknown >= COUNTS_MIN) {
    h.last = day; // at work, but nobody measured the heat: not away
  }
}

module.exports = { HEAT_WBGT, USED_DAYS, dayOf, usedTo, fresh, checkAway, plan, count };
