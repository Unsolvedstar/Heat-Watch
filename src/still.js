// Has whoever carries this phone moved? Someone who lies still for minutes and does not answer may need help.
// The limit was chosen on recordings of people sitting, standing and lying down: scripts/still.js, docs/validation-results.md.
(function (root) {
  'use strict';
  const SMOOTH_S = 0.5; // averages out an engine or a drill nearby
  const LIMIT = 0.5; // m/s², about 3 degrees of tilt
  const GAP_MS = 10000; // no readings for this long: it cannot be told

  class Motion {
    constructor() { this.forget(); }
    forget() { Object.assign(this, { mean: null, mark: null, at: null, moved: null, shook: false }); }

    // One reading of the accelerometer in m/s², gravity included; ms is the time. True when it is a movement:
    // the smoothed reading has gone further than LIMIT from where it was at the last movement.
    add(x, y, z, ms) {
      const now = [x, y, z];
      if (!now.every(Number.isFinite)) return false;
      if (this.at == null || ms - this.at > GAP_MS) Object.assign(this, { mean: now, mark: now, moved: ms }); // starts afresh
      else if (this.shook) Object.assign(this, { mean: now, mark: now });
      this.shook = false;
      const share = 1 - Math.exp(-Math.max(0, ms - this.at) / 1000 / SMOOTH_S);
      this.at = ms;
      this.mean = this.mean.map((m, i) => m + share * (now[i] - m));
      if (Math.hypot(...this.mean.map((m, i) => m - this.mark[i])) < LIMIT) return false;
      this.mark = this.mean;
      this.moved = ms;
      return true;
    }

    // For how long, in ms, has it not moved? Null when the phone does not say.
    still(ms) { return this.at == null || ms - this.at > GAP_MS ? null : ms - this.moved; }
    touched(ms) { if (this.at != null) this.moved = ms; } // the screen was: that is a sign of life too
    shaken() { this.shook = true; } // the phone buzzed, and may lie differently now: nobody moved it
  }

  const api = { Motion, LIMIT, SMOOTH_S, GAP_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatStill = api;
})(this);
