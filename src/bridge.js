// Web Bluetooth heart rate strap -> POST /api/samples every 10 seconds.
(function () {
  'use strict';
  const { parseHeartRate, Collector } = window.HeatBle;
  const $ = id => document.getElementById(id);
  const collector = new Collector();
  let device = null, timer = null, workerId = null, token = null, wanted = false, lastSent = null;

  const status = message => { $('bridge-status').textContent = message; };

  function onReading(event) {
    const reading = parseHeartRate(event.target.value);
    const ok = collector.add(reading);
    $('bridge-reading').textContent = ok
      ? `Heart rate ${reading.hr} bpm${lastSent ? `, last sent ${lastSent}` : ''}`
      : 'No skin contact: adjust the strap. Nothing is being sent.';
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
      status(`Sending ${workerId}.`);
    } catch (err) {
      // Dropped, not queued: old readings must never be shown as current.
      status(`NOT SENT: ${err.message}`);
    }
  }

  async function subscribe() {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService('heart_rate');
    const characteristic = await service.getCharacteristic('heart_rate_measurement');
    characteristic.addEventListener('characteristicvaluechanged', onReading);
    await characteristic.startNotifications();
    status(`Connected to ${device.name || 'strap'} for ${workerId}.`);
  }

  async function reconnect() {
    if (!wanted) return;
    status('Strap disconnected. Reconnecting...');
    try {
      await subscribe();
    } catch {
      setTimeout(reconnect, 5000);
    }
  }

  function stop(message) {
    wanted = false;
    clearInterval(timer);
    collector.reset();
    if (device?.gatt.connected) device.gatt.disconnect();
    device = null;
    $('connect').disabled = false;
    $('disconnect').disabled = true;
    $('bridge-reading').textContent = '';
    status(message);
  }

  $('bridge-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!navigator.bluetooth) {
      return status('This browser has no Web Bluetooth. Use Chrome or Edge over HTTPS or on localhost.');
    }
    workerId = $('worker').value.trim();
    token = $('device-token').value.trim();
    $('connect').disabled = true;
    status('Choose the strap in the browser window...');
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
      wanted = true;
      device.addEventListener('gattserverdisconnected', reconnect);
      await subscribe();
      $('disconnect').disabled = false;
      timer = setInterval(send, Number(new URLSearchParams(location.search).get('every')) || 10000);
    } catch (err) {
      stop(`Could not connect: ${err.message}`);
    }
  });
  $('disconnect').addEventListener('click', () => stop('Disconnected. Nothing is being sent.'));

  if (!location.protocol.startsWith('http')) {
    $('connect').disabled = true;
    status('This page only works when opened from the running server: start "node server.js", then open ' +
      'bridge.html at the address it prints.');
  }
})();
