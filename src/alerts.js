// Alert log: one entry each time a worker's situation gets worse, kept until someone says what they did.
(function (root) {
  'use strict';
  // A hot place ranks below a hot person, so a worker who deteriorates there raises a new alert.
  const RANK = { off: 0, normal: 0, caution: 0, nodata: 1, high: 3, critical: 4 };
  const HOT_PLACE = 2;
  const ACTIONS = {
    checked: 'Checked face to face', cooling: 'Sent to cool down', medical: 'Called medical help',
    sensor: 'Fixed the sensor', other: 'Something else',
  };
  const PATIENCE = { critical: 2, high: 5, nodata: 5 }; // minutes an alert may wait before it is overdue
  // Still in danger this long after the last answer about them: the control room is told again. PATIENCE is how
  // quickly somebody must answer; this is how long a case that was answered may stay bad before the alarm insists.
  // Long enough that a supervisor who is running a cooling break is not nagged for doing the right thing.
  const AGAIN_MIN = { critical: 10, high: 20 };
  const LEVEL_NAME = { critical: 'Critical', high: 'High' };
  const aboutBody = alert => alert.rank >= RANK.high; // not a lost signal, nor only a hot place
  const RIGHT = { true: 'They were too hot.', false: 'They were not too hot.' };
  const rankOf = frame => (frame.envOnly ? HOT_PLACE : RANK[frame.level]);

  class AlertLog {
    constructor() {
      this.items = [];
      this.current = new Map(); // worker id -> highest rank already alerted
    }

    // The worst of what somebody still owes an answer for about this worker.
    openRank(workerId, practice = false) {
      let top = 0;
      for (const a of this.items) {
        if (a.workerId !== workerId || a.ackBy != null || Boolean(a.practice) !== practice) continue;
        top = Math.max(top, a.rank ?? RANK[a.level] ?? 0);
      }
      return top;
    }

    update(workerId, frame) {
      const rank = rankOf(frame);
      const before = this.current.get(workerId) || 0;
      if (rank === 0) this.current.delete(workerId);
      // Recovered but still in the hot place: the next deterioration must alert again.
      if (rank === HOT_PLACE && before > rank) this.current.set(workerId, rank);
      if (rank <= before) return this.stillBad(workerId, frame, rank);
      this.current.set(workerId, rank);
      // A signal that comes and goes would otherwise put the same line on the list again and again while the
      // first still waits for an answer. Nothing is known either time and the control room is already being
      // asked to do the same thing, so one line is enough: it stays visible as the person's level, and the
      // alert still goes overdue, which is what makes the sound urgent. Only a lost signal and a hot place
      // are held back this way. A worker who is too hot is never the same news as a sensor that dropped, so
      // anything above those alerts again even while an answer is owed, and so does a worse episode of this.
      if (rank <= HOT_PLACE && rank <= this.openRank(workerId, Boolean(frame.practice))) return null;
      return this.add(workerId, frame.t, frame.level, frame.reasons, { rank, ...(frame.practice ? { practice: true } : {}) });
    }

    // Nothing got worse, but the person is still High or Critical and every alert about them has been answered.
    // Without this the control room goes quiet while a worker stays at 39 °C: an answer is about what was done,
    // not proof that it worked. Only a person in danger repeats, never a lost signal or a hot place, and only one
    // at a time, because the new alert is itself open until somebody answers it in turn.
    stillBad(workerId, frame, rank) {
      if (rank < RANK.high) return null;
      let answered = null;
      for (const a of this.items) {
        if (a.workerId !== workerId || Boolean(a.practice) !== Boolean(frame.practice)) continue;
        if ((a.rank ?? RANK[a.level] ?? 0) < rank) continue;
        if (a.ackBy == null) return null; // somebody still owes an answer about this
        answered = answered == null ? a.ackMinute : Math.max(answered, a.ackMinute);
      }
      if (answered == null) return null; // never alerted about at this rank, so there is nothing to repeat
      const since = frame.t - answered;
      if (since < AGAIN_MIN[frame.level]) return null;
      return this.add(workerId, frame.t, frame.level,
        [`Still ${LEVEL_NAME[frame.level]} ${since} min after the last answer`, ...frame.reasons],
        { rank, again: since, ...(frame.practice ? { practice: true } : {}) });
    }

    // Happened while the worker was out of contact (minutes from-to) and learned only now.
    late(workerId, minute, { level, from, to, reasons }) {
      return this.add(workerId, minute, level, reasons, { rank: RANK[level], from, to });
    }

    add(workerId, minute, level, reasons, more) {
      let id = `${workerId}-${minute}-${level}${more.from == null ? '' : '-late'}`;
      if (this.items.some(a => a.id === id)) id += `-${this.items.length}`; // twice in one minute
      const alert = { id, workerId, minute, level, reasons: reasons.join('; '), ackBy: null, ackMinute: null, ...more };
      this.items.push(alert);
      return alert;
    }

    // One answer covers the same worker's earlier alerts that were no more serious. right: was this person
    // really too hot? true, false, or null when nobody can say.
    ack(id, by, minute, action = null, note = '', right = null) {
      const a = this.items.find(x => x.id === id);
      if (!a || a.ackBy != null) return false;
      for (const b of this.items) {
        if (b.workerId !== a.workerId || b.ackBy != null || b.minute > a.minute || b.rank > a.rank) continue;
        Object.assign(b, { ackBy: String(by || 'unnamed').slice(0, 60), ackMinute: minute, action, note: String(note).slice(0, 200),
          right: aboutBody(b) ? right : null });
      }
      return true;
    }
  }

  // Several people in trouble at once in one place point at the place: the ventilation has stopped, or the air is bad.
  // people: { id, zone, level, envOnly, lostOnly, practice } of everyone on duty. A network that fails is not a sign of bad air.
  function areas(people) {
    const zones = new Map();
    for (const p of people) if (!p.practice && p.zone && p.zone !== '-') zones.set(p.zone, [...(zones.get(p.zone) ?? []), p]);
    return [...zones].map(([zone, there]) => ({ zone, of: there.length, who: there.filter(p => RANK[p.level] >= RANK.high && !p.envOnly && !p.lostOnly).map(p => p.id) }))
      .filter(({ who, of }) => who.length >= 3 || (who.length === 2 && of <= 4));
  }
  const areaText = ({ zone, who, of }) => `${zone}: ${who.length} of ${of} people are in trouble at the same time. Get everyone out, and check the air and the ventilation before anyone goes back.`;

  // What the control room hears: a person in danger first, then that nobody can be watched, then that
  // someone has gone silent. `every` is in seconds; what is urgent also makes a phone shake.
  function soundFor(open, overdue, lost) {
    const urgent = open.filter(a => RANK[a.level] >= RANK.high);
    if (urgent.some(overdue)) return { tones: [988, 740, 988, 740], every: 2, volume: 0.3, urgent: true };
    if (urgent.length) return { tones: urgent.some(a => a.level === 'critical') ? [988, 740] : [880], every: 2, volume: 0.15, urgent: true };
    if (lost) return { tones: [440, 660, 440], every: 4, volume: 0.2, urgent: true };
    if (open.length) return { tones: [587], every: open.some(overdue) ? 6 : 20, volume: 0.1 };
    return null;
  }

  // Cells are quoted, and a leading = + - @ is defused so spreadsheets do not run it.
  function table(rows) {
    const cell = v => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    return rows.map(r => r.map(cell).join(',')).join('\n') + '\n';
  }

  const toCsv = (items, when = m => m) => table([
    ['worker_id', 'when', 'level', 'reasons', 'acknowledged_by', 'acknowledged_when', 'action', 'note', 'was_too_hot'],
    ...items.map(a => [a.workerId, when(a.minute), a.level, a.reasons, a.ackBy,
      a.ackMinute == null ? null : when(a.ackMinute), ACTIONS[a.action], a.note, a.right == null ? null : a.right ? 'yes' : 'no'])]);

  const api = { AlertLog, ACTIONS, RANK, RIGHT, PATIENCE, AGAIN_MIN, HOT_PLACE, rankOf, aboutBody, areas, areaText, soundFor, table, toCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatAlerts = api;
})(this);
