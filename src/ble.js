// Standard Bluetooth Heart Rate Measurement (service 0x180D, characteristic 0x2A37).
(function (root) {
  'use strict';

  // view: DataView of one notification. Returns { hr, rr (ms), contact (true, false or null) }.
  function parseHeartRate(view) {
    const flags = view.getUint8(0);
    let at = 1;
    let hr;
    if (flags & 0x01) {
      hr = view.getUint16(at, true);
      at += 2;
    } else {
      hr = view.getUint8(at);
      at += 1;
    }
    const contact = flags & 0x04 ? Boolean(flags & 0x02) : null;
    if (flags & 0x08) at += 2; // energy expended, unused
    const rr = [];
    if (flags & 0x10) {
      for (; at + 1 < view.byteLength; at += 2) rr.push(Math.round((view.getUint16(at, true) * 1000) / 1024));
    }
    return { hr, rr, contact };
  }

  // Collects notifications into one sample; readings without skin contact are discarded.
  class Collector {
    constructor() { this.reset(); }
    reset() { this.hr = []; this.rr = []; }
    add({ hr, rr, contact }) {
      if (contact === false || !hr) return false;
      this.hr.push(hr);
      this.rr.push(...rr);
      return true;
    }
    // Returns null when there is nothing trustworthy to send.
    take(workerId) {
      if (!this.hr.length) return null;
      const sample = { worker_id: workerId, hr_bpm: Math.round(this.hr.reduce((a, b) => a + b, 0) / this.hr.length) };
      if (this.rr.length) sample.rr_ms = this.rr.slice(-600);
      this.reset();
      return sample;
    }
  }

  const api = { parseHeartRate, Collector };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatBle = api;
})(this);
