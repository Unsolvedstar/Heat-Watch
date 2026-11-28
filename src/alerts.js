// Alert log: one entry each time a worker's situation gets worse, kept until acknowledged.
(function (root) {
  'use strict';
  const RANK = { normal: 0, caution: 0, nodata: 1, high: 2, critical: 3 };

  class AlertLog {
    constructor() {
      this.items = [];
      this.current = new Map(); // worker id -> highest rank already alerted
    }

    update(workerId, frame) {
      const rank = RANK[frame.level];
      const before = this.current.get(workerId) || 0;
      if (rank === 0) this.current.delete(workerId);
      if (rank <= before) return null;
      this.current.set(workerId, rank);
      const alert = {
        id: `${workerId}-${frame.t}-${frame.level}`, workerId, minute: frame.t, level: frame.level,
        reasons: frame.reasons.join('; '), ackBy: null, ackMinute: null,
      };
      this.items.push(alert);
      return alert;
    }

    ack(id, by, minute) {
      const a = this.items.find(x => x.id === id);
      if (!a || a.ackBy != null) return false;
      a.ackBy = String(by || 'unnamed').slice(0, 60);
      a.ackMinute = minute;
      return true;
    }
  }

  // Cells are quoted, and a leading = + - @ is defused so spreadsheets do not run it.
  function toCsv(items) {
    const cell = v => {
      let s = v == null ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const head = ['worker_id', 'minute', 'level', 'reasons', 'acknowledged_by', 'acknowledged_minute'];
    return [head, ...items.map(a => [a.workerId, a.minute, a.level, a.reasons, a.ackBy, a.ackMinute])]
      .map(r => r.map(cell).join(',')).join('\n') + '\n';
  }

  const api = { AlertLog, toCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatAlerts = api;
})(this);
