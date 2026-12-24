// Bluetooth sensors: the standard Heart Rate Measurement (service 0x180D, characteristic 0x2A37),
// Battery Level, and greenTEG's open Core Body Temperature service (specification 2.2). The practice strap
// (scripts/strap.ps1) is a heart rate strap with one extra characteristic.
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

  const CORE_SERVICE = '00002100-5b1e-4347-b07c-97b514dae121';
  const CORE_TEMPERATURE = '00002101-5b1e-4347-b07c-97b514dae121';
  const PRACTICE = '48656174-5761-7463-6800-707261637469'; // sends a pretend core temperature, in CORE's format

  // Returns { core, skin (degC), hr }, each null when missing. `trusted` is false when the sensor
  // itself rates its core reading invalid or poor; it is then left out.
  function parseCoreTemp(view) {
    const flags = view.getUint8(0);
    const celsius = raw => (raw === 0x7fff ? null : flags & 0x08 ? (raw / 100 - 32) / 1.8 : raw / 100);
    let at = 3;
    const next = (bit, size, read) => {
      if (!(flags & bit) || at + size > view.byteLength) return null;
      at += size;
      return read(at - size);
    };
    const raw = celsius(view.getInt16(1, true));
    const skin = next(0x01, 2, i => celsius(view.getInt16(i, true)));
    next(0x02, 2, () => null); // reserved
    const quality = next(0x04, 1, i => view.getUint8(i) & 0x07);
    const hr = next(0x10, 1, i => view.getUint8(i)) || null; // 0 means no paired strap
    const trusted = raw != null && quality !== 0 && quality !== 1;
    return { core: trusted ? raw : null, skin, hr, trusted };
  }

  // Collects notifications into one sample; readings without skin contact are discarded.
  class Collector {
    constructor() { this.reset(); }
    reset() { this.hr = []; this.rr = []; this.core = []; this.skin = []; this.relayed = []; }
    add({ hr, rr, contact }) {
      if (contact === false || !hr) return false;
      this.hr.push(hr);
      this.rr.push(...rr);
      return true;
    }
    addCore({ core, skin, hr }) {
      if (core != null) this.core.push(core);
      if (skin != null) this.skin.push(skin);
      if (hr) this.relayed.push(hr);
      return core != null || skin != null;
    }
    // Returns null when there is nothing trustworthy to send.
    take(workerId) {
      const mean = (a, digits) => Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(digits));
      const hr = this.hr.length ? this.hr : this.relayed; // a strap connected here beats one relayed by CORE
      if (!hr.length && !this.core.length && !this.skin.length) return null;
      const sample = { worker_id: workerId };
      if (hr.length) sample.hr_bpm = mean(hr, 0);
      if (this.core.length) sample.core_sensor_c = mean(this.core, 2);
      if (this.skin.length) sample.skin_temp_c = mean(this.skin, 2);
      if (this.rr.length) sample.rr_ms = this.rr.slice(-600);
      this.reset();
      return sample;
    }
  }

  // The sensors one person wears. Any that drop out are reconnected until stop() is called.
  class Sensors {
    // check(practice) may throw, to refuse a sensor before any of its readings are used.
    constructor({ onHeartRate, onCore, onChange, check = () => {}, retryMs = 5000 }) {
      Object.assign(this, { onHeartRate, onCore, onChange, check, retryMs });
      this.devices = new Map(); // device -> { name, up, battery }
      this.lost = event => this.reconnect(event.target); // one function, so never added twice
    }

    list() { return [...this.devices.values()]; }

    // Must be called from a tap: the browser shows its own list of nearby sensors.
    async add() {
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: ['heart_rate'] }, { services: [CORE_SERVICE] }],
        optionalServices: ['heart_rate', CORE_SERVICE, 'battery_service'],
      });
      const name = device.name || 'Sensor';
      if (this.devices.get(device)?.up) throw new Error(`${name} is already connected`);
      try {
        await this.subscribe(device);
      } catch (e) {
        if (device.gatt.connected) device.gatt.disconnect();
        throw e;
      }
      this.devices.set(device, { name, up: true, battery: null });
      device.addEventListener('gattserverdisconnected', this.lost);
      this.readBattery(device);
      this.onChange();
      return name;
    }

    async subscribe(device) {
      const server = await device.gatt.connect();
      const orNone = e => { // this device does not have it
        if (e.name !== 'NotFoundError') throw e;
        return null;
      };
      const listen = async (source, use) => {
        source.oncharacteristicvaluechanged = e => use(e.target.value);
        await source.startNotifications();
      };
      const heart = await server.getPrimaryService('heart_rate').catch(orNone);
      const core = await server.getPrimaryService(CORE_SERVICE).catch(orNone);
      if (!heart && !core) throw new Error('that device sends neither heart rate nor CORE temperature');
      const practice = heart && await heart.getCharacteristic(PRACTICE).catch(orNone);
      this.check(Boolean(practice));
      if (heart) await listen(await heart.getCharacteristic('heart_rate_measurement'), v => this.onHeartRate(parseHeartRate(v)));
      if (practice || core) await listen(practice || await core.getCharacteristic(CORE_TEMPERATURE), v => this.onCore(parseCoreTemp(v)));
    }

    async readBattery(device) {
      try {
        const service = await device.gatt.getPrimaryService('battery_service');
        const level = await (await service.getCharacteristic('battery_level')).readValue();
        const info = this.devices.get(device);
        if (info) info.battery = level.getUint8(0);
      } catch { /* many sensors do not say */ }
    }

    readBatteries() { for (const [device, info] of this.devices) if (info.up) this.readBattery(device); }

    async reconnect(device) {
      const info = this.devices.get(device);
      if (!info) return;
      info.up = false;
      this.onChange();
      try {
        await this.subscribe(device);
        if (!this.devices.has(device)) return device.gatt.disconnect(); // stopped meanwhile
        info.up = true;
        this.onChange();
      } catch {
        setTimeout(() => this.reconnect(device), this.retryMs);
      }
    }

    stop() {
      const old = [...this.devices.keys()];
      this.devices.clear(); // first, so the disconnect events do not reconnect
      old.forEach(d => { if (d.gatt.connected) d.gatt.disconnect(); });
      this.onChange();
    }
  }

  const api = { CORE_SERVICE, CORE_TEMPERATURE, PRACTICE, parseHeartRate, parseCoreTemp, Collector, Sensors };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatBle = api;
})(this);
