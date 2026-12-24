// Web Bluetooth sensors on one worker -> POST /api/samples every 10 seconds.
(function () {
  'use strict';
  const { CORE_SERVICE, CORE_TEMPERATURE, parseHeartRate, parseCoreTemp, Collector } = window.HeatBle;
  const $ = id => document.getElementById(id);
  const collector = new Collector();
  const devices = new Set();
  let timer = null, workerId = null, token = null, lastSent = null;

  const status = message => { $('bridge-status').textContent = message; };
  const names = () => [...devices].map(d => d.name || 'unnamed sensor').join(' and ');
  const sent = () => (lastSent ? `, last sent ${lastSent}` : '');

  function onHeartRate(event) {
    const reading = parseHeartRate(event.target.value);
    $('bridge-reading').textContent = collector.add(reading)
      ? `Heart rate ${reading.hr} bpm${sent()}`
      : 'No skin contact: adjust the strap. Its heart rate is not being sent.';
  }

  function onCore(event) {
    const reading = parseCoreTemp(event.target.value);
    collector.addCore(reading);
    const skin = reading.skin == null ? '' : `, skin ${reading.skin.toFixed(1)} °C`;
    $('bridge-core').textContent = reading.trusted
      ? `Core sensor ${reading.core.toFixed(1)} °C${skin}${sent()}`
      : `Core sensor is settling or badly placed: its core temperature is not being sent${skin}`;
  }

  async function send() {
    const sample = collector.take(workerId);
    if (!sample) return;
    try {
      const res = await fetch('/api/samples', {
        method: 'POST', signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...sample, time: new Date().toISOString() }),
      });
      if (!res.ok) {
        const info = await res.json().catch(() => ({}));
        throw new Error(info.error || info.errors?.[0]?.error || `server replied ${res.status}`);
      }
      lastSent = new Date().toLocaleTimeString();
      status(sample.hr_bpm ? `Sending ${workerId} from ${names()}.`
        : `Sending ${workerId}, but with NO HEART RATE: connect a strap or the worker shows No data.`);
    } catch (err) {
      // Dropped, not queued: old readings must never be shown as current.
      status(`NOT SENT: ${err.message}`);
    }
  }

  async function subscribe(device) {
    const server = await device.gatt.connect();
    let found = 0;
    for (const [service, characteristic, handler] of [
      ['heart_rate', 'heart_rate_measurement', onHeartRate], [CORE_SERVICE, CORE_TEMPERATURE, onCore]]) {
      const offered = await server.getPrimaryService(service).catch(err => {
        if (err.name === 'NotFoundError') return null; // this device does not have it
        throw err;
      });
      if (!offered) continue;
      const source = await offered.getCharacteristic(characteristic);
      source.addEventListener('characteristicvaluechanged', handler);
      await source.startNotifications();
      found++;
    }
    if (!found) throw new Error('that device sends neither heart rate nor CORE temperature');
  }

  const onLost = event => reconnect(event.target);

  async function reconnect(device) {
    if (!devices.has(device)) return;
    status(`${device.name || 'Sensor'} disconnected. Reconnecting...`);
    try {
      await subscribe(device);
      if (!devices.has(device)) return device.gatt.disconnect(); // stopped meanwhile
      status(`${device.name || 'Sensor'} reconnected for ${workerId}.`);
    } catch {
      setTimeout(reconnect, 5000, device);
    }
  }

  // The worker cannot change while sensors are connected, or readings would go to the wrong person.
  function lock(on) {
    $('worker').disabled = on;
    $('device-token').disabled = on;
    $('disconnect').disabled = !on;
    $('connect').textContent = on ? 'Add another sensor' : 'Connect a sensor';
  }

  function stop(message) {
    clearInterval(timer);
    timer = null;
    collector.reset();
    const old = [...devices];
    devices.clear(); // first, so the disconnect events do not reconnect
    old.forEach(d => { if (d.gatt.connected) d.gatt.disconnect(); });
    lock(false);
    $('bridge-reading').textContent = '';
    $('bridge-core').textContent = '';
    status(message);
  }

  $('bridge-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!navigator.bluetooth) {
      return status('This browser has no Web Bluetooth. Use Chrome or Edge over HTTPS or on localhost.');
    }
    if (!devices.size) {
      workerId = $('worker').value.trim();
      token = $('device-token').value.trim();
    }
    $('connect').disabled = true;
    status('Choose the sensor in the browser window...');
    let device = null, isNew = false;
    try {
      device = await navigator.bluetooth.requestDevice({
        filters: [{ services: ['heart_rate'] }, { services: [CORE_SERVICE] }],
        optionalServices: ['heart_rate', CORE_SERVICE],
      });
      if (devices.has(device)) return status(`${device.name || 'That sensor'} is already connected.`);
      isNew = true;
      await subscribe(device);
      devices.add(device);
      device.addEventListener('gattserverdisconnected', onLost); // same function, so never added twice
      lock(true);
      timer ||= setInterval(send, Number(new URLSearchParams(location.search).get('every')) || 10000);
      status(`Connected to ${names()} for ${workerId}.`);
    } catch (err) {
      if (isNew && device.gatt.connected) device.gatt.disconnect();
      // A failed second sensor must not stop the first.
      status(`Could not connect: ${err.message}${devices.size ? ` Still sending from ${names()}.` : ''}`);
    } finally {
      $('connect').disabled = false;
    }
  });
  $('disconnect').addEventListener('click', () => stop('Disconnected. Nothing is being sent.'));

  if (!location.protocol.startsWith('http')) {
    $('connect').disabled = true;
    status('This page only works when opened from the running server: start "node server.js", then open ' +
      'bridge.html at the address it prints.');
  }
})();
