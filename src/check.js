// Tells whoever hands out phones what this one can do, before a worker has to rely on it. Nothing is sent or kept.
(function () {
  'use strict';
  const { lamp } = window.HeatIcons;
  const $ = id => document.getElementById(id);
  const T = Object.assign({ askMs: 1000, moveMs: 4000 }, window.heatTest);
  const found = new Map(); // what was checked -> { ok: true, false (it matters) or null (it helps), text }

  const LEVEL = { true: 'normal', false: 'critical', null: 'caution' };
  function say(what, ok, text) {
    found.set(what, { ok, text });
    $('checks').replaceChildren(...[...found].map(([name, f]) => {
      const li = document.createElement('li'), words = document.createElement('span'), title = document.createElement('strong');
      title.textContent = name;
      words.append(title, ` ${f.text}`);
      li.append(lamp(LEVEL[f.ok]), words);
      return li;
    }));
    const bad = [...found].filter(([, f]) => f.ok === false).map(([name]) => name.toLowerCase());
    $('verdict').classList.toggle('good', !bad.length);
    $('verdict').textContent = bad.length ? `Not suitable yet: ${bad.join(', ')}. See below.` : 'This phone can be used.';
  }

  // Browsers keep a page for use without signal only when they trust the connection, so that shows whether it is trusted.
  async function trust() {
    let ok = false;
    try { ok = Boolean(await navigator.serviceWorker.register('sw.js')); } catch { /* not trusted, or too old a browser */ }
    $('trust').hidden = ok;
    $('trust-text').textContent = ok ? 'Done. This phone trusts this site, and the page opens without signal too.' : 'This phone does not trust this site yet.';
    if (ok) return;
    const { ok: there } = await fetch('heat-watch.crt', { method: 'GET' }).catch(() => ({ ok: false }));
    $('certificate').hidden = !there; // the mine's own certificate comes from the mine
  }

  async function bluetooth() {
    if (!navigator.bluetooth) {
      return say('Browser', false, /iPhone|iPad/.test(navigator.userAgent) ? 'An iPhone browser cannot use heart rate straps. Use an Android phone.'
        : 'This one cannot use heart rate straps. Open this page in Chrome.');
    }
    say('Browser', true, 'It can use heart rate straps.');
    const on = await navigator.bluetooth.getAvailability?.().catch(() => true);
    say('Bluetooth', on !== false, on === false ? 'It is switched off, or this phone has none. Switch it on and open this page again.' : 'It is on.');
  }

  function movement() {
    let felt = false;
    window.addEventListener('devicemotion', e => {
      if (felt || e.accelerationIncludingGravity?.x == null) return;
      felt = true;
      say('Movement', true, 'It feels when its owner stops moving.');
    });
    setTimeout(() => { if (!felt) say('Movement', null, 'It cannot feel movement, so it will not notice when its owner stops moving. Everything else works.'); }, T.moveMs);
  }

  async function screen() {
    try {
      (await navigator.wakeLock.request('screen')).release();
      say('Screen', true, 'It can be kept on.');
    } catch {
      say('Screen', false, 'It cannot be kept on, and the page stops when the screen goes off. Switch off battery saver and open this page again.');
    }
  }

  async function battery() {
    const b = await navigator.getBattery?.().catch(() => null);
    if (b) say('Battery', b.level > 0.2 ? true : null, `${Math.round(100 * b.level)}%.`);
  }

  // The alarm itself, so that the volume is right.
  function noise() {
    const audio = new AudioContext();
    [988, 740, 988, 740, 988, 740].forEach((frequency, i) => {
      const osc = audio.createOscillator(), at = audio.currentTime + 0.22 * i;
      osc.type = 'square';
      osc.frequency.value = frequency;
      osc.connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.18);
    });
    navigator.vibrate?.([600, 150, 600]);
    $('heard').hidden = false;
  }

  let asked = 0, lost = 0;
  async function reach() {
    const at = performance.now();
    asked++;
    try {
      await fetch('healthz', { cache: 'no-store', signal: AbortSignal.timeout(3 * T.askMs) }); // any answer will do
      $('reach').className = 'reach';
      $('reach').replaceChildren(lamp('normal'), `Connected, ${Math.round(performance.now() - at)} ms`);
    } catch {
      lost++;
      $('reach').className = 'reach bad';
      $('reach').replaceChildren(lamp('critical'), 'NO SIGNAL here');
    }
    $('lost').textContent = `${lost} of ${asked} times without an answer.`;
    setTimeout(reach, T.askMs);
  }

  $('noise').addEventListener('click', noise);
  $('loud').addEventListener('click', () => { say('Sound', true, 'Loud enough.'); $('heard').hidden = true; });
  $('quiet').addEventListener('click', () => { say('Sound', false, 'Turn the volume up, for calls and for media, and switch off "Do not disturb". Then try again.'); $('heard').hidden = true; });
  trust();
  bluetooth();
  movement();
  screen();
  battery();
  reach();
})();
