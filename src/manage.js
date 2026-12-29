// Crew, Set up and Shifts, and the dialogs they use. Live mode only.
(function (root) {
  'use strict';
  const { CLOTHES, WORK, placement } = root.HeatModel;
  const { el, svgEl, badge, keyedList, placesOf, span, day, clock, WORKS } = root.HeatViews;
  const { ACTIONS, RIGHT, table } = root.HeatAlerts;
  const { LIST, SCREEN, WORDS, problem } = root.HeatWords;
  const $ = id => document.getElementById(id);
  let app = null; // tools handed over by app.js
  let setup = null, shifts = null, results = null, report = null;
  let zone = null, editing = null, code = null, language = null, loadedAt = 0;

  const say = (id, message) => { if (id) $(id).textContent = message || ''; };
  const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
  const HEADS = ['Worker', 'Place', 'Age', 'Resting heart rate', 'Gear', 'Used to heat', 'Phone', ''];
  // What to call each role, and what it opens.
  const ROLES = {
    supervisor: ['Supervisor', 'Runs the shift: the crew, alerts, temperatures, sign-off, and the trends.'],
    viewer: ['Looks only', 'Sees who needs help and changes nothing. For a screen on the wall, or the safety officer.'],
    manager: ['Manager', 'Sees numbers and places over weeks. Never who.'],
    medical: ['Nurse or doctor', 'Sees one person\'s readings over their shifts, and who needs help now. Every look is written down.'],
  };
  const live = id => app.state.workers.find(w => w.id === id);

  // Runs a change, then shows either a toast or the reason next to the form that asked for it.
  async function change(errorId, action, body, done) {
    say(errorId, '');
    try {
      const out = await app.call(action, body);
      app.toast(done);
      await Promise.all([load(), app.refresh()]);
      return out;
    } catch (e) {
      if (errorId) say(errorId, `Not saved: ${e.message}`);
      else app.showError(`Not saved: ${e.message}`);
      return null;
    }
  }

  // ---- crew ----

  async function load() {
    loadedAt = Date.now();
    try {
      setup = await app.call('setup');
      render();
    } catch (e) {
      app.showError(`Could not load the crew list: ${e.message}`);
    }
  }

  function phoneText(w) {
    const now = live(w.worker_id);
    if (now?.duty === 'on' && now.seenMs) {
      const battery = [['phone', now.battery?.phone], ['strap', now.battery?.strap]].filter(b => b[1] != null).map(b => `${b[0]} ${b[1]}%`);
      return `Sending, last at ${new Date(now.seenMs).toLocaleTimeString([], { hour12: false })}${battery.length ? ` (${battery.join(', ')})` : ''}`;
    }
    if (now?.duty === 'done') return 'Signed off';
    if (!w.phone) return w.extra ? 'Sending without being on this list' : 'No phone paired';
    return w.phone.consentAt ? 'Paired and agreed, not sending' : `Has a code, not used yet${w.phone.until ? `. It works until ${new Date(w.phone.until).toLocaleDateString()}` : ''}`;
  }

  const USED = { yes: 'Yes', no: 'No', back: 'Back from leave' };
  function usedText(w) {
    const plan = live(w.worker_id)?.plan;
    if (!USED[w.used] || !plan) return USED[w.used] ?? 'Not known';
    return `${USED[w.used]}, day ${plan.day}${w.used === 'no' && plan.day > setup.usedDays ? `. Used to it after ${plan.day - 1} days? Then change it.` : ''}`;
  }

  // Clothing that holds the heat in matters more than its weight, so it is named here.
  // What the guideline says about giving this person the work done where they are.
  const fitOf = w => placement({ bodyKg: w.body_kg, heightM: w.height_m, age: w.age, kitKg: w.kit_kg, clothing: w.clothing,
    sex: w.sex, restricted: w.restricted }, WORK[setup.work?.[w.zone]] ?? null);

  const gearText = w => [w.kit_kg == null ? '' : `${w.kit_kg} kg`, CLOTHES[w.clothing]?.add ? CLOTHES[w.clothing].name : ''].filter(Boolean).join(', ') || 'Not known';

  function render() {
    if (!setup) return;
    if (app.state.view === 'crew') renderCrew();
    if (app.state.view === 'setup') renderSetup();
    followPairing();
  }

  function renderCrew() {
    const listed = new Set(setup.workers.map(w => w.worker_id));
    const extra = app.state.workers.filter(w => !listed.has(w.id)).map(w => ({ worker_id: w.id, name: w.name, zone: w.zone, extra: true }));
    const rows = [...setup.workers, ...extra].sort((a, b) => a.worker_id.localeCompare(b.worker_id, undefined, { numeric: true }));
    let body = $('crew-table').querySelector('tbody');
    if (!body) {
      body = el('tbody');
      $('crew-table').append(el('thead', {}, el('tr', {}, ...HEADS.map(h => el('th', {}, h)))), body);
    }
    $('crew-table').hidden = !rows.length;
    $('crew-none').hidden = rows.length > 0;
    keyedList(body, rows, w => w.worker_id,
      w => el('tr', {}, el('td', {}, el('strong', {}, w.worker_id), ' ', el('span', { class: 'name' }), el('div', { class: 'fit' })), ...HEADS.slice(1, 7).map((h, i) => el('td', { 'data-label': h, class: i >= 1 && i <= 3 ? 'less' : null })),
        el('td', {}, el('span', { class: 'group end' },
          el('button', { type: 'button', 'data-test': 'pair', onclick: () => pair(w.worker_id) }, 'Pair phone'),
          el('button', { type: 'button', 'data-test': 'worker-edit', onclick: () => openWorker(w.worker_id) }, 'Edit'),
          el('button', { type: 'button', 'data-test': 'worker-remove', onclick: () => remove(w.worker_id) }, 'Remove')))),
      (tr, w) => {
        tr.querySelector('.name').textContent = w.name && w.name !== w.worker_id ? w.name : '';
        const fit = w.extra ? { flags: [] } : fitOf(w), worst = fit.flags[0];
        const note = tr.querySelector('.fit');
        note.textContent = worst ? worst.text + (fit.flags.length > 1 ? ` (and ${fit.flags.length - 1} more)` : '') : '';
        note.className = `fit${worst?.stop ? ' field-error' : ' muted'}`;
        [w.zone || '–', w.age ?? 'Not known', w.rest_hr ?? 'Not known', gearText(w), usedText(w), phoneText(w)].forEach((t, i) => { tr.children[i + 1].textContent = t; });
        const pairing = tr.querySelector('[data-test="pair"]');
        pairing.disabled = Boolean(w.extra) || !setup.network;
        pairing.textContent = w.phone ? 'New code' : 'Pair phone';
        tr.querySelector('[data-test="worker-edit"]').textContent = w.extra ? 'Add' : 'Edit';
        tr.querySelector('[data-test="worker-remove"]').hidden = Boolean(w.extra);
      });
    renderSteps();
  }

  // ---- set up: once, by whoever puts Heat Watch in. A supervisor sees only what is theirs to change. ----

  function renderSetup() {
    renderFirst();
    renderNetwork();
    renderComputer();
    renderPush();
    for (const id of ['first-card', 'site-form', 'people-card', 'phones-switch', 'host-form', 'push-card']) $(id).hidden = !setup.admin;
    keyedList($('people-list'), setup.people, p => p.id,
      p => el('li', {}, el('span', {}, el('strong', {}, p.name), `, ${(ROLES[p.role]?.[0] ?? p.role).toLowerCase()}, until ${new Date(p.expires).toLocaleDateString()}`),
        el('button', { type: 'button', 'data-test': 'revoke', onclick: () => revoke(p) }, 'Remove access')), () => {});
    keyedList($('languages'), setup.languages, l => l.name,
      l => el('li', {}, el('span', {}, el('strong', {}, l.name), ' ', el('span', { class: 'done' })), el('span', { class: 'group' },
        el('button', { type: 'button', 'data-test': 'language-edit', onclick: () => openLanguage(l.name) }, 'Fill in'),
        el('button', { type: 'button', 'data-test': 'language-remove', onclick: () => removeLanguage(l.name) }, 'Remove'))),
      (li, l) => { li.querySelector('.done').textContent = `${l.done} of ${PHRASES} phrases`; });
  }

  // A list of what is still to be done, each with a button that does it or leads there.
  function checklist(id, list) {
    keyedList($(id), list.map((s, i) => ({ ...s, key: String(i) })), s => s.key,
      () => el('li', {}, el('i', { 'aria-hidden': 'true' }), el('span'), el('button', { type: 'button', 'data-test': 'step' }, 'Do this')),
      (li, s) => {
        li.className = s.done ? 'done' : '';
        li.querySelector('i').textContent = s.done ? '✓' : '';
        li.querySelector('span').textContent = s.text;
        const b = li.querySelector('button');
        b.hidden = Boolean(s.done) || !s.go;
        b.onclick = s.go || null;
      });
  }

  // Before each shift.
  function renderSteps() {
    const crew = setup.workers, paired = crew.filter(w => w.phone?.consentAt).length;
    const places = [...new Set(crew.map(w => w.zone).filter(Boolean))];
    // By hand or by a sensor: whatever the control room shows for a place counts.
    const known = new Map(placesOf(app.entries(), { readings: app.state.readings }).map(p => [p.zone, p.wet ?? p.wbgt])), missing = places.filter(z => known.get(z) == null);
    const list = [
      { done: crew.length, text: crew.length ? `${plural(crew.length, 'worker')} in the crew` : 'Add the people you want to watch', go: () => openWorker(null) },
      setup.network && !setup.network.on && { done: false, text: 'Let phones connect to this computer', go: setup.admin ? () => focus('phones-switch') : null },
      setup.network && crew.length && { done: paired === crew.length, text: `${paired} of ${crew.length} have a phone paired`, go: () => app.show('paper', { paper: 'codes' }) },
      { done: app.audible(), text: app.audible() ? 'The alarm sound is on' : 'Turn on the alarm sound', go: () => app.setSound(true) },
      crew.length && (([n]) => ({ done: !n, text: n ? `${plural(n, 'person', 'people')} may not be given the work where they are: see the list`
        : 'Everyone may be given the work where they are' }))([crew.filter(w => fitOf(w).flags.length).length]),
      places.length && { done: !missing.length, text: `Temperature measured in ${places.length - missing.length} of ${plural(places.length, 'place')}`, go: () => openReading(missing[0]) },
    ].filter(Boolean);
    $('steps-title').textContent = list.every(s => s.done) ? 'Ready for the shift' : 'Getting ready for the shift';
    checklist('steps', list);
  }

  // Once, for the whole site.
  const focus = id => { app.show('setup'); $(id).scrollIntoView({ block: 'center' }); $(id).focus({ preventScroll: true }); };
  function renderFirst() {
    const list = [
      { done: setup.name && setup.emergency, text: 'Name the site and say who to call in an emergency', go: () => focus('site-name') },
      { done: setup.workers.length, text: setup.workers.length ? `${plural(setup.workers.length, 'worker')} in the crew` : 'Add the people you want to watch', go: () => app.show('crew') },
      setup.network && { done: setup.network.on, text: setup.network.on ? 'Phones can connect' : 'Let phones connect to this computer', go: () => focus('phones-switch') },
      setup.network && { done: setup.people.length, text: setup.people.length ? `${plural(setup.people.length, 'person', 'people')} can open Heat Watch on their own phone` : 'Give the supervisors access on their own phone', go: () => focus('invite-name') },
      setup.computer && { done: setup.computer.mirror, text: setup.computer.mirror ? 'A second copy is kept on another disk' : 'Keep a second copy on another disk, in case this one breaks', go: () => focus('site-mirror') },
    ].filter(Boolean);
    $('first-title').textContent = list.every(s => s.done) ? 'Everything is set up' : 'First steps';
    checklist('first', list);
  }

  function renderNetwork() {
    const n = setup.network;
    $('phones-switch').textContent = n?.on ? 'Switch off' : 'Let phones connect';
    $('phones-switch').disabled = !n;
    $('phones-text').textContent = !n ? 'The demo cannot connect phones. Start Heat Watch normally to use them.'
      : !n.on ? 'Only this computer can open Heat Watch. Switching this on lets devices on the same network reach it over an '
        + 'encrypted link. Windows may ask for permission the first time: choose Allow.'
        : n.addresses.length ? `On. Devices on the same network reach this computer at ${n.addresses.map(ip => `https://${ip}:${n.port}`).join(' or ')}.`
          : 'On, but this computer is not connected to any network.';
    $('phones-public').hidden = !(n?.on && n.public);
    $('phones-prepare').hidden = !(n?.on && n.addresses.length);
  }

  // Once for each phone: it learns to trust this computer and is checked, before a worker relies on it.
  function preparePhone() {
    const { name, addresses, port } = setup.network;
    openCode({ title: 'Prepare a phone', links: [name, ...addresses].filter(Boolean).map(at => ({ label: at, url: `https://${at}:${port}/check.html` })), steps: [
      'Do this once for each phone, before you hand it out.',
      'Put the phone on the same Wi-Fi as this computer, scan this code with its camera and open it in Chrome.',
      'The phone warns about the connection this once: choose Advanced, then Proceed.',
      'The page shows how to install the certificate of this site, and says whether the phone is good enough.'] });
  }

  const room = bytes => (bytes == null ? 'Not known' : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${Math.round(bytes / 1e9)} GB`);
  let shownComputer = '';
  function renderComputer() {
    const c = setup.computer, print = setup.network?.fingerprint;
    $('computer-card').hidden = !c;
    if (!c || JSON.stringify([c, print]) === shownComputer) return; // or a path being copied would lose its selection
    shownComputer = JSON.stringify([c, print]);
    const facts = { 'Version': c.version, 'Starts by itself with Windows': c.service ? 'Yes' : 'No. Open "Install Heat Watch" for that',
      'Everything is kept in': c.dir, 'Room left on that disk': room(c.free), 'Second copy': c.mirror || 'None. If this disk breaks, everything is lost',
      ...(print && { 'SHA-256 fingerprint of the certificate on the phones': print }) };
    $('computer').replaceChildren(...Object.entries(facts).map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v))));
    $('mirror-form').hidden = c.fixed;
  }

  // ---- alerts on a locked phone, through ntfy (lib/push.js) ----

  const service = address => { try { return new URL(address).host; } catch { return 'the service'; } };
  function renderPush() {
    const on = Boolean(setup.push), demo = setup.demo;
    $('push-text').textContent = demo ? 'The demo sends nothing to phones. Start Heat Watch normally to use this.'
      : on ? `On. High and Critical alerts go to every phone with this address, through ${service(setup.push)}. Whoever knows the address can read them.`
        : 'A phone in a pocket cannot sound the alarm by itself, but the free app ntfy can. It gets the worker number, place and level of each '
          + 'High or Critical alert, never a name or a reading. They travel over the internet, so this is off until you switch it on.';
    $('push-label').hidden = $('push-address').hidden = demo;
    $('push-address').readOnly = on;
    if (on) $('push-address').value = setup.push;
    for (const id of ['push-make', 'push-on']) $(id).hidden = on || demo;
    for (const id of ['push-code', 'push-test', 'push-off']) $(id).hidden = !on;
  }
  // Long and random, because it works like a password. No letters that look alike: someone may have to type it.
  const newAddress = () => `https://ntfy.sh/${[...crypto.getRandomValues(new Uint8Array(20))].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('')}`;
  function pushOn() {
    const address = $('push-address').value.trim();
    if (!address) return say('push-error', 'Make an address first, or enter that of your own server.');
    app.ask({ title: 'Send alerts outside this site?', yes: 'Switch on', no: 'Not now',
      text: `The worker number, place and level of whoever is in danger go through ${service(address)}. Tell your crew: their phones ask them to agree again the next time they are opened.` },
    async () => { if (await change('push-error', 'site', { push: address }, 'Alerts go to phones with this address')) showPush(); });
  }
  function showPush() {
    const { host, pathname } = new URL(setup.push), topic = pathname.slice(1);
    openCode({ title: 'Alerts on a locked phone', links: [{ label: 'ntfy', url: `ntfy://${host}/${topic}` }], steps: [
      'Install the free app ntfy on the phone of each supervisor, from the Play Store or the App Store.',
      'Android: point the camera at this code and open it in ntfy.',
      `iPhone, or if the code does not open: add a subscription in the app and type ${topic}${host === 'ntfy.sh' ? '' : `, with ${new URL(setup.push).origin} as its server`}.`,
      'Lock the phone and choose "Send a test" here. On Android, also switch on "Instant delivery" for it in the app, or an alert may come late.'] });
  }

  function fillSite() {
    $('site-name').value = setup.name;
    $('site-emergency').value = setup.emergency;
    $('site-privacy').value = setup.privacy;
    $('site-zones').value = setup.zones.join('\n');
    const pick = (id, value, label) => { // a value set another way is added to the list
      if (![...$(id).options].some(o => o.value === value)) $(id).append(el('option', { value }, label));
      $(id).value = value;
    };
    pick('site-keep', String(setup.retainDays ?? ''), `${setup.retainDays} days`);
    pick('site-water', String(setup.waterMin), `Every ${setup.waterMin} minutes`);
    pick('site-still', String(setup.stillMin), `for ${setup.stillMin} minutes`);
    $('site-hours').value = setup.shiftHours;
    $('site-host').value = setup.host;
    $('site-mirror').value = setup.computer?.mirror ?? '';
    $('site-mates').checked = setup.workmates;
  }

  const suggestId = () => {
    const last = setup.workers.map(w => /^(.*?)(\d+)$/.exec(w.worker_id)).filter(Boolean).sort((a, b) => a[2] - b[2]).pop();
    return last ? last[1] + String(Number(last[2]) + 1).padStart(last[2].length, '0') : 'W-101';
  };

  function openWorker(id) {
    const w = setup.workers.find(x => x.worker_id === id);
    editing = w ? id : null;
    $('worker-title').textContent = w ? `Edit ${id}` : 'Add a worker';
    $('worker-id').value = id ?? suggestId();
    $('worker-id').disabled = Boolean(w);
    $('worker-name').value = w?.name && w.name !== id ? w.name : '';
    $('worker-zone').value = w?.zone ?? '';
    $('worker-age').value = w?.age ?? '';
    $('worker-sex').value = w?.sex ?? '';
    $('worker-body').value = w?.body_kg ?? '';
    $('worker-kit').value = w?.kit_kg ?? '';
    $('worker-clothing').value = w?.clothing ?? '';
    $('worker-used').value = w?.used ?? '';
    $('worker-rest').value = w?.rest_hr ?? '';
    $('worker-unsure').checked = Boolean(w?.hr_unreliable);
    $('worker-restricted').checked = Boolean(w?.restricted);
    $('worker-height').value = w?.height_m ?? '';
    $('zone-names').replaceChildren(...setup.zones.map(z => el('option', { value: z })));
    say('worker-error', '');
    $('worker').showModal();
  }

  async function saveWorker() {
    const number = id => ($(id).value === '' ? null : Number($(id).value));
    const id = $('worker-id').value.trim();
    if (!editing && setup.workers.some(w => w.worker_id === id)) return say('worker-error', `${id} is already in the crew. Choose Edit in the list to change them.`);
    const used = $('worker-used').value;
    const out = await change('worker-error', 'workers', {
      worker_id: id, name: $('worker-name').value.trim() || id, zone: $('worker-zone').value.trim() || null, age: number('worker-age'),
      acclimatized: used ? used !== 'no' : null, back: used === 'back', rest_hr: number('worker-rest'), hr_unreliable: $('worker-unsure').checked,
      sex: $('worker-sex').value || null, body_kg: number('worker-body'), height_m: number('worker-height'),
      kit_kg: number('worker-kit'), clothing: $('worker-clothing').value || null, restricted: $('worker-restricted').checked,
    }, `${id} saved`);
    if (out) $('worker').close();
  }

  // The columns of a pasted list, in this order unless a first row names them.
  const PASTE = [['worker_id', /number|worker|\bid\b/], ['name', /name/], ['zone', /place|zone|area|section/], ['age', /age/],
    ['used', /used|acclimat|heat/], ['sex', /sex|gender/], ['body_kg', /body|mass|weight/], ['height_m', /height|stature/],
    ['kit_kg', /gear|kit|ppe|equip/], ['clothing', /cloth|wear|suit|overall/]];
  // A spreadsheet's own separator first, so that the comma in 6,5 kg stays a decimal comma.
  const cellsOf = line => line.split(/\t/.test(line) ? '\t' : line.includes(';') ? ';' : ',').map(c => c.trim());
  const named = cells => (cells.every(c => !c || PASTE.some(([, looks]) => looks.test(c.toLowerCase())))
    ? cells.map(c => PASTE.find(([, looks]) => looks.test(c.toLowerCase()))?.[0] ?? null) : null);

  // Accepts commas, semicolons or the tabs a spreadsheet copies. Lines that fail stay in the box.
  async function savePasted() {
    const lines = $('paste-text').value.split(/\r?\n/).filter(l => l.trim());
    const heads = named(cellsOf(lines[0] ?? ''));
    if (heads) lines.shift();
    const order = heads ?? PASTE.map(c => c[0]);
    const known = new Set(setup.workers.map(w => w.worker_id));
    const bad = [], good = [];
    for (const line of lines) {
      const cells = cellsOf(line);
      const cell = key => { const i = order.indexOf(key); return i < 0 ? '' : cells[i] ?? ''; };
      const number = key => (cell(key) ? Number(cell(key).replace(',', '.')) : undefined);
      const [id, age, used, sex, clothing] = ['worker_id', 'age', 'used', 'sex', 'clothing'].map(cell);
      const years = Number(age), [bodyKg, heightM, kitKg] = ['body_kg', 'height_m', 'kit_kg'].map(number);
      const wrong = [bodyKg, heightM, kitKg].some(Number.isNaN) ? 'the weights and the height must be numbers, in kg and m'
        : !/^[\w.-]{1,40}$/.test(id) ? 'the number may only have letters, digits, dot, dash or underscore'
        : !age || !(years >= 15 && years <= 80) ? 'age must be 15 to 80'
        : sex && !/^(f|m|female|male)$/i.test(sex) ? 'sex must be female or male, or empty'
        : clothing && !Object.hasOwn(CLOTHES, clothing.toLowerCase()) ? `what they wear must be one of ${Object.keys(CLOTHES).join(', ')}, or empty`
        : cells.length > order.length ? `a line may have at most ${order.length} columns` : null;
      // Only what this list really says. A column it leaves out keeps whatever is already known about them.
      const body = { worker_id: id, age: years };
      for (const [key, value] of [['name', cell('name')], ['zone', cell('zone')], ['body_kg', bodyKg], ['height_m', heightM],
        ['kit_kg', kitKg], ['clothing', clothing.toLowerCase()], ['sex', sex && (/^f/i.test(sex) ? 'female' : 'male')],
        ['acclimatized', used && /^y/i.test(used)]]) if (value !== '' && value !== undefined) body[key] = value;
      if (wrong) bad.push([line, wrong]);
      else good.push({ line, body });
    }
    try {
      if (good.length) {
        const res = await app.api('workers', { method: 'POST', body: JSON.stringify(good.map(g => g.body)) });
        const out = await res.json();
        if (!out.errors) throw new Error(out.error);
        out.errors.forEach(e => bad.push([good[e.index].line, e.error]));
      }
      const saved = lines.length - bad.length;
      const updated = good.filter(g => known.has(g.body.worker_id)).length;
      await Promise.all([load(), app.refresh()]);
      $('paste-text').value = bad.map(b => b[0]).join('\n');
      say('paste-error', bad.length ? `${saved} saved. Not saved: ${bad.slice(0, 5).map(([line, why]) => `"${line.slice(0, 30)}": ${why}`).join('; ')}` : '');
      if (bad.length) return;
      $('paste').close();
      app.toast(`${plural(saved, 'worker')} saved${updated ? `, ${updated} of them already listed` : ''}`);
    } catch (e) {
      say('paste-error', `Not saved: ${e.message}`);
    }
  }

  function remove(id) {
    app.ask({ title: `Remove ${id}?`, text: 'They leave the crew list and their phone is disconnected. Closed shift reports are kept.', yes: 'Remove', no: 'Keep' },
      () => change(null, 'remove', { worker_id: id }, `${id} removed`));
  }

  function revoke(p) {
    app.ask({ title: `Remove access for ${p.name}?`, text: 'Their link stops working at once.', yes: 'Remove access', no: 'Keep' },
      () => change('invite-error', 'revoke', { id: p.id }, `${p.name} can no longer sign in`));
  }

  function openReading(z) {
    zone = z;
    $('reading-title').textContent = `Temperature in ${z}`;
    for (const id of ['wb', 'db', 'tg']) $(`reading-${id}`).value = '';
    $('reading-work').value = workIn(z);
    say('reading-error', '');
    $('reading').showModal();
  }

  const workIn = z => app.state.site?.work?.[z] ?? '';
  async function saveReading() {
    const body = { zone, manual: true }, kind = $('reading-work').value;
    for (const id of ['wb', 'db', 'tg']) if ($(`reading-${id}`).value !== '') body[`${id}_c`] = Number($(`reading-${id}`).value);
    const measured = body.wb_c != null && body.db_c != null, partly = !measured && Object.keys(body).length > 2, harder = kind !== workIn(zone);
    if (partly || (!measured && !harder)) return say('reading-error', 'Enter both the wet and the dry bulb temperature.');
    if (!kind) return say('reading-error', 'Choose how hard the work is: it decides how much rest is needed.');
    if (harder && !(await change('reading-error', 'work', { zone, kind }, `${WORKS[kind]} in ${zone}`))) return;
    if (!measured || await change('reading-error', 'env', body, `Reading saved for ${zone}`)) $('reading').close();
  }

  // ---- links and codes ----

  function picture(text) {
    const grid = root.HeatQr.encode(text), n = grid.length + 8; // with the blank border scanners need
    const svg = svgEl('svg', { viewBox: `0 0 ${n} ${n}`, role: 'img', 'aria-label': 'QR code of the link' });
    const dark = grid.flatMap((row, y) => row.map((on, x) => (on ? `M${x + 4},${y + 4}h1v1h-1z` : ''))).join('');
    svg.append(svgEl('rect', { width: n, height: n, fill: '#fff' }), svgEl('path', { d: dark, fill: '#000', 'shape-rendering': 'crispEdges' }));
    return svg;
  }

  function openCode({ title, links, steps, worker = null }) {
    code = { links, worker, since: Date.now() };
    $('code-title').textContent = title;
    $('code-steps').replaceChildren(...steps.map(s => el('li', {}, s)));
    $('code-which').replaceChildren(...links.map((l, i) => el('option', { value: String(i) }, l.label)));
    $('code-which-field').hidden = links.length < 2;
    $('code-image').replaceChildren(picture(links[0].url));
    say('code-status', worker ? 'Waiting for the phone…' : '');
    $('code').showModal();
  }

  const WARNING = 'The phone warns that the connection is not private, because this computer made its own certificate. '
    + 'Choose Advanced, then Proceed. It asks again about once a week, unless you prepare the phone first: Set up, Prepare a phone.';

  async function pair(id) {
    const out = await change(null, 'pair', { worker_id: id }, `New code for ${id}`);
    if (!out) return;
    const reachable = out.result.links.length > 1;
    openCode({
      title: `Pair a phone with ${id}`, links: out.result.links, worker: id,
      steps: [...(reachable ? ['Put the phone on the same Wi-Fi as this computer.', 'Point its camera at this code and open the link in Chrome.', WARNING]
        : ['Phones cannot connect yet, so this link only works in a browser on this computer. Switch on "Phones and other screens" under Set up first to use a phone.']),
      `The code works for one phone, until it is used. Making a new one cuts off the phone ${id} has now.`],
    });
  }

  // Tells the supervisor, while the code is still on screen, that the phone made it through.
  function followPairing() {
    if (!code?.worker || !$('code').open) return;
    const w = setup.workers.find(x => x.worker_id === code.worker), now = live(code.worker);
    if (now?.seenMs > code.since) say('code-status', `✓ Heart rate from ${code.worker} is arriving.`);
    else if (w?.phone?.consentAt) say('code-status', '✓ The phone is linked. Next, connect the strap on the phone.');
  }

  async function invite() {
    const name = $('invite-name').value.trim(), role = $('invite-roles').querySelector(':checked').value;
    const out = await change('invite-error', 'invite', { name, role }, `${name} invited`);
    if (!out) return;
    $('invite-name').value = '';
    openCode({
      title: `Link for ${name}`, links: out.result.links,
      steps: ['Let them scan this code, or copy the link and give it to them privately.', ...(out.result.links.length > 1 ? [WARNING] : []),
        `Whoever has the link can sign in as ${name}. It is shown only now.`],
    });
  }

  // ---- what the phones say, in other languages ----

  const PHRASES = Object.keys(WORDS).length;
  const boxes = () => [...$('words-list').querySelectorAll('textarea')];
  const countWords = () => { $('words-count').textContent = `${Object.keys(language.words).length} of ${PHRASES} phrases`; };

  async function openLanguage(name) {
    say('language-error', '');
    try {
      const known = setup.languages.find(l => l.name.toLowerCase() === name.toLowerCase());
      language = { name: known?.name ?? name, words: known ? (await app.call(`words?language=${encodeURIComponent(known.name)}`)).words : {} };
    } catch (e) {
      return say('language-error', `Could not open it: ${e.message}`);
    }
    $('words-title').textContent = `Heat Watch in ${language.name}`;
    const parts = [['For the phones', LIST], ['For the control room', SCREEN]];
    $('words-list').replaceChildren(...parts.flatMap(([which, groups]) => [el('h2', {}, which),
      ...Object.entries(groups).flatMap(([part, phrases]) => [el('h3', {}, part),
      ...Object.entries(phrases).map(([key, english]) => {
        const box = el('textarea', { rows: '2', maxlength: '300', 'data-key': key, 'data-test': 'phrase' });
        box.value = language.words[key] ?? '';
        return el('label', {}, english, box, el('small', { class: 'field-error', role: 'alert' }));
      })])]));
    say('words-error', '');
    countWords();
    $('words').showModal();
    $('words-list').scrollTop = 0;
  }

  // Each phrase is saved when its box is left, so that an hour of typing cannot be lost. True when all are saved.
  async function saveWords(from) {
    const note = (box, text) => { box.nextSibling.textContent = text ?? ''; return !text; };
    const asked = from.map(box => ({ box, key: box.dataset.key, text: box.value.trim() }));
    asked.forEach(a => note(a.box));
    const good = asked.filter(a => a.text !== (language.words[a.key] ?? '')).filter(a => { const why = problem(a.key, a.text); return note(a.box, why && `Not saved: ${why}.`); });
    if (good.length) {
      try {
        const res = await app.api('language', { method: 'POST', body: JSON.stringify(good.map(({ key, text }) => ({ language: language.name, key, text }))) });
        const { errors, error } = await res.json();
        if (!errors) throw new Error(error);
        good.forEach((a, i) => {
          const refused = errors.find(e => e.index === i);
          if (!note(a.box, refused && `Not saved: ${refused.error}.`)) return;
          if (a.text) language.words[a.key] = a.text;
          else delete language.words[a.key];
        });
      } catch (e) {
        good.forEach(a => note(a.box, `Not saved: ${e.message}`));
      }
    }
    countWords();
    return !asked.some(a => a.box.nextSibling.textContent);
  }

  async function closeWords() {
    if (!(await saveWords(boxes()))) {
      const wrong = boxes().filter(b => b.nextSibling.textContent);
      say('words-error', `${plural(wrong.length, 'phrase')} not saved. Correct or empty the box.`);
      return wrong[0].scrollIntoView({ block: 'center' });
    }
    $('words').close();
  }

  // A column copied from a spreadsheet fills the boxes from this one down.
  function pasteWords(e) {
    const lines = e.clipboardData.getData('text').replace(/\r?\n$/, '').split(/\r?\n/);
    if (lines.length < 2 || !e.target.dataset.key) return;
    e.preventDefault();
    const all = boxes(), from = all.slice(all.indexOf(e.target)).slice(0, lines.length);
    from.forEach((box, i) => { if (lines[i].trim()) box.value = lines[i].trim(); });
    saveWords(from);
  }

  function removeLanguage(name) {
    app.ask({ title: `Remove ${name}?`, text: 'Everything filled in for it is lost, and phones that use it go back to English.', yes: 'Remove', no: 'Keep' },
      () => change('language-error', 'language', { language: name, remove: true }, `${name} removed`));
  }

  // ---- shifts ----

  async function loadShifts() {
    loadedAt = Date.now();
    try {
      ({ shifts, results } = await app.call('shifts'));
      renderShifts();
    } catch (e) {
      app.showError(`Could not load the shifts: ${e.message}`);
    }
  }

  // In plain words, how often it was right at this site.
  function resultText(res) {
    const { since, right, wrong, unwell, warned } = res;
    const judged = right + wrong;
    if (!judged && !unwell) return shifts.length ? 'Nobody has said yet whether an alert was right. Heat Watch asks when an alert is answered, and shows here how often it was.' : '';
    // Which of the two warnings the answers were about: one of them may be carrying all the false alarms.
    const part = (level, name) => {
      const r = res[`right${level}`] ?? 0, n = r + (res[`wrong${level}`] ?? 0);
      return n ? `${r} of ${n} ${name}` : '';
    };
    const split = [part('Critical', 'Critical'), part('High', 'High')].filter(Boolean);
    return [`Since ${day(since)}:`, judged ? `${right} of ${plural(judged, 'judged alert')} ${right === 1 ? 'was' : 'were'} right.` : 'no alert has been judged.',
      split.length === 2 ? `That is ${split.join(', and ')}.` : '',
      unwell ? `${unwell} ${unwell === 1 ? 'person' : 'people'} felt unwell, ${warned} of them after a warning.` : '',
      judged && judged < 30 ? 'That is too few to rely on yet.' : ''].filter(Boolean).join(' ');
  }

  function renderShifts() {
    const { workers, alerts } = app.state;
    const on = workers.filter(w => w.active), done = workers.filter(w => w.duty === 'done').length;
    const open = alerts.filter(a => a.ackBy == null).length;
    $('shift-text').textContent = on.length + done === 0 ? 'Nobody has started yet. The shift begins with the first heart rate.'
      : `${on.length} on duty, ${done} signed off, ${workers.length - on.length - done} not started. ${open ? `${plural(open, 'alert')} not answered.` : 'All alerts answered.'}`
        + (on.length ? ' Sign everyone off to close the shift.' : '');
    $('shift-close').disabled = on.length > 0 || done === 0;
    $('shift-report').disabled = on.length + done === 0;
    keyedList($('on-duty'), on, w => w.id,
      w => el('li', {}, el('span', {}, el('strong', {}, w.id), ` ${w.name === w.id ? '' : w.name}, ${w.zone}`),
        el('button', { type: 'button', 'data-test': 'duty-open', onclick: () => app.openWorker(w.id) }, 'Open to sign off')), () => {});
    if (!shifts) return;
    $('results').textContent = resultText(results);
    $('shift-none').hidden = shifts.length > 0;
    keyedList($('shift-list'), shifts, s => s.id,
      s => el('li', {}, el('span', {}, el('strong', {}, day(s.began)), ` ${clock(s.began)} to ${clock(s.ended)}. ${plural(s.workers, 'worker')}, ${plural(s.alerts, 'alert')}. `,
        s.worst ? badge(s.worst) : null),
      el('button', { type: 'button', 'data-test': 'report-open', onclick: () => openReport(s.id) }, 'Open report')), () => {});
  }

  function closeShift() {
    app.ask({ title: 'Close the shift?', text: 'A report is saved and the board starts empty for the next shift. Temperatures must be measured again.', yes: 'Close the shift', no: 'Not yet' },
      async () => {
        try {
          const out = await app.call('end', {});
          app.toast('Shift closed and saved');
          await Promise.all([loadShifts(), app.refresh()]);
          openReport(out.result.id);
        } catch (e) {
          app.showError(`The shift was not closed: ${e.message}`);
        }
      });
  }

  async function openReport(id) {
    try {
      report = await app.call(`shifts?id=${encodeURIComponent(id)}`);
      renderReport();
    } catch (e) {
      app.showError(`Could not open the report: ${e.message}`);
    }
  }

  const at = m => report.startMs + (m * 60000) / report.speed;
  const timeIn = r => m => (r.speed === 1 ? clock(r.startMs + m * 60000) : `min ${m}`); // the demo's shift goes too fast for a clock
  // The whole shift, however many spells of work it held; reports written before that was counted have only the last.
  const heatMin = w => w.heat.total ?? w.heat.hot;
  // What a report says about each person: heading, text (at: minute of that shift -> time), and whether it is shown at first.
  const COLUMNS = [
    ['Worker', w => `${w.id}${w.name === w.id ? '' : ` ${w.name}`}${w.practice ? ' (practice, not real)' : ''}`, true],
    ['Place', w => w.zone, true],
    ['Watched', (w, at) => (w.from == null ? '–' : `${at(w.from)} to ${at(w.to)}`)],
    ['Highest level', (w, at) => (w.worst ? `${w.worst.level === 'critical' ? 'Critical' : 'High'} at ${at(w.worst.m)}` : 'Below High'), true],
    ['Time High or Critical', w => span(w.high + w.critical), true],
    ['Highest risk', w => (w.risk ? `${w.risk.v}%` : '–')],
    ['Highest core (est.)', w => (w.core ? `${w.core.v.toFixed(1)} °C` : '–'), true],
    ['Time in the heat', w => (!w.heat ? '–' : [heatMin(w) || !w.heat.unknown ? span(heatMin(w)) : 'not measured',
      w.plan ? ` (${{ new: 'new to it', back: 'back from leave', unknown: 'not known if used to it' }[w.plan.kind]}, day ${w.plan.day}${w.plan.minutes == null ? '' : `, ${span(w.plan.minutes)} advised`})` : ''].join('')), true],
    ['Symptoms', (w, at) => (w.symptoms.length ? w.symptoms.map(s => at(s.from)).join('; ') : '–'), true],
    ['Cooling breaks', (w, at) => (w.cooling.length ? w.cooling.map(c => `${at(c.from)}, ${c.to == null ? 'not ended' : span(c.to - c.from)}${c.against ? ` (sent back with ${c.against.join(', ')})` : ''}`).join('; ') : '–')],
    ['Did not answer', (w, at) => (w.silent?.length ? w.silent.map(s => `${at(s.from)}, ${s.to == null ? 'never reached' : `reached after ${span(s.to - s.from)}`}`).join('; ') : '–')],
    ['No heart rate', w => span(w.noHeartRate) + (w.filledLater ? `, ${span(w.filledLater)} came later` : '')],
    ['Tiredness at the start', w => (w.tired ? `${w.tired.points} points` : '–')],
    ['Workmates asked to help', (w, at) => (w.help?.length ? w.help.map(h => `${at(h.from)}, ${h.there ? `${h.there.who} with them after ${span(h.there.m - h.from)}`
      : h.going ? `${h.going.who} went` : 'nobody went'}`).join('; ') : '–')],
  ];
  let everyColumn = false;

  function renderReport() {
    const r = report, real = r.workers.filter(w => !w.practice), when = timeIn(r);
    const answered = r.alerts.filter(a => a.ackBy != null).map(a => a.ackMinute - a.minute).sort((a, b) => a - b);
    const reached = level => real.filter(w => w.worst?.level === level).length;
    const grid = (heads, rows) => el('div', { class: 'scroll' }, el('table', { class: 'stack' }, el('thead', {}, el('tr', {}, ...heads.map(h => el('th', {}, h)))),
      el('tbody', {}, ...rows.map(cells => el('tr', {}, ...cells.map((c, i) => el('td', { 'data-label': heads[i] }, c)))))));
    const readings = r.log.filter(e => e.type === 'reading'), shown = COLUMNS.filter(c => everyColumn || c[2]);
    const tiles = [
      ['People watched', real.length, r.notStarted.length ? `${r.notStarted.length} on the list did not start` : 'everyone on the list'],
      ['Reached Critical', reached('critical'), 'from their own readings'],
      ['Reached High', reached('high'), 'from their own readings'],
      ['Alerts', r.alerts.length, `${r.alerts.length - answered.length} never answered`],
      ['Typical answer after', answered.length ? span(answered[answered.length >> 1]) : '–', answered.length ? `slowest ${span(answered.at(-1))}` : 'nothing was answered'],
    ].map(([label, value, sub]) => root.HeatViews.tile({ label, value: String(value), sub }));
    const left = r.workers.filter(w => w.stillOn && r.id !== 'now').map(w => w.id);
    $('report').replaceChildren(
      el('div', { class: 'toolbar' }, el('h2', {}, `${r.site || 'Heat Watch'}: ${r.id === 'now' ? 'shift so far' : 'shift report'}`),
        el('div', { class: 'group noprint' },
          el('button', { type: 'button', id: 'report-print', class: 'primary', onclick: () => root.print() }, 'Print'),
          el('button', { type: 'button', id: 'report-csv', onclick: saveCsv }, 'Download this list'),
          el('button', { type: 'button', id: 'report-readings', onclick: saveReadings }, 'Download every reading'),
          el('button', { type: 'button', id: 'report-shut', onclick: shutReport }, 'Close report'))),
      el('p', {}, `${day(at(r.began))}, ${when(r.began)} to ${when(r.ended)}. ${r.why ?? (r.closedBy ? `Closed by ${r.closedBy}.` : 'Still running.')}`),
      el('div', { class: 'tiles' }, ...tiles),
      left.length ? el('p', { class: 'field-error' }, `Never signed off: ${left.join(', ')}.`) : '',
      r.notStarted.length ? el('p', { class: 'muted' }, `On the crew list but not watched: ${r.notStarted.join(', ')}.`) : '',
      el('div', { class: 'toolbar' }, el('h3', {}, 'People'),
        el('button', { type: 'button', id: 'report-all', class: 'noprint', 'aria-pressed': String(everyColumn), onclick: () => { everyColumn = !everyColumn; renderReport(); } }, 'Show every column')),
      grid(shown.map(c => c[0]), r.workers.map(w => shown.map(c => c[1](w, when)))),
      el('h3', {}, 'Alerts'),
      r.alerts.length ? grid(['When', 'Worker', 'Level', 'Why', 'What was done'], r.alerts.map(a => [when(a.minute), a.workerId, badge(a.level),
        a.from == null ? a.reasons : `Learned late, ${when(a.from)} to ${when(a.to)}: ${a.reasons}`,
        a.ackBy == null ? 'Never answered' : `${[`${ACTIONS[a.action] ?? 'Acknowledged'} by ${a.ackBy}, ${when(a.ackMinute)}`, a.note].filter(Boolean).join(': ')}. ${RIGHT[a.right] ?? ''}`])) : el('p', { class: 'muted' }, 'None.'),
      el('h3', {}, 'Temperatures entered by hand'),
      readings.length ? grid(['When', 'Place', 'Wet bulb', 'Dry bulb', 'Globe', 'By'], readings.map(e => [when(e.m), e.zone,
        ...['wb', 'db', 'tg'].map(k => (e.env[k] == null ? '–' : `${e.env[k]} °C`)), e.by])) : el('p', { class: 'muted' }, 'None.'),
      ...(r.problems.length ? [el('p', { class: 'field-error' }, r.problems.join(' '))] : []),
      el('p', { class: 'muted' }, `Risk is the estimated chance of overheating within ${r.limits.riskHorizonMin} minutes; High starts at ${r.limits.values.riskHigh}%. `
        + `Core temperatures are estimated from heart rate, not measured. ${r.limits.approvedBy ? `Thresholds approved by ${r.limits.approvedBy}.` : 'Thresholds are not medically approved.'} `
        + 'This is not a medical record and clears no one for work.'));
    $('report').hidden = false;
    $('shift-now').hidden = $('shift-past').hidden = true;
    $('main').scrollTop = 0;
    root.scrollTo(0, 0);
  }

  function shutReport() {
    report = null;
    $('report').hidden = true;
    $('shift-now').hidden = $('shift-past').hidden = false;
  }

  const saveAs = (what, rows) => app.download(`${what}-${new Date(at(report.began)).toISOString().slice(0, 10)}.csv`, table(rows));
  const saveCsv = () => saveAs('shift', [COLUMNS.map(c => c[0]), ...report.workers.map(w => COLUMNS.map(c => c[1](w, timeIn(report))))]);
  async function saveReadings() {
    try {
      saveAs('readings', (await app.call(`shifts?id=${encodeURIComponent(report.id)}&readings`)).rows);
    } catch (e) {
      app.showError(`Could not get the readings: ${e.message}`);
    }
  }

  // ---- entry points for app.js ----

  function open(view) {
    if (view === 'crew') load();
    else if (view === 'setup') load().then(() => { if (setup) fillSite(); });
    else {
      shutReport();
      loadShifts();
    }
  }

  // Called after every live update, about once a second.
  function refresh(view) {
    if (view !== 'shifts') {
      render();
      if (Date.now() - loadedAt > 4000) load();
    } else if (!report) {
      renderShifts();
    }
  }

  function init(tools) {
    app = tools;
    for (const [role, [label, what]] of Object.entries(ROLES)) {
      const pick = el('input', { type: 'radio', name: 'role', value: role, 'data-role': role });
      pick.checked = role === 'supervisor';
      $('invite-roles').append(el('label', {}, pick, el('strong', {}, label), el('small', {}, what)));
    }
    const submit = (id, run) => $(id).addEventListener('submit', e => { e.preventDefault(); run(); });
    const click = (id, run) => $(id).addEventListener('click', run);
    click('worker-add', () => openWorker(null));
    submit('worker-form', saveWorker);
    click('worker-cancel', () => $('worker').close());
    click('worker-paste', () => { say('paste-error', ''); $('paste-text').value = ''; $('paste').showModal(); });
    submit('paste-form', savePasted);
    click('paste-cancel', () => $('paste').close());
    submit('reading-form', saveReading);
    click('reading-cancel', () => $('reading').close());
    submit('site-form', () => change('site-error', 'site', {
      name: $('site-name').value, emergency: $('site-emergency').value, privacy: $('site-privacy').value, zones: $('site-zones').value.split('\n'),
      retain_days: $('site-keep').value === '' ? null : Number($('site-keep').value), workmates: $('site-mates').checked, shift_hours: Number($('site-hours').value), water_min: Number($('site-water').value), still_min: Number($('site-still').value),
    }, 'Site saved'));
    const network = on => change('phones-error', 'site', { phones: on }, on ? 'Phones can connect' : 'Phones cannot connect');
    click('phones-switch', () => (!setup.network.on ? network(true) : app.ask({ title: 'Disconnect all phones?', yes: 'Switch off', no: 'Keep on',
      text: 'Every phone stops sending. People on duty will show No data.' }, () => network(false))));
    click('phones-prepare', preparePhone);
    submit('host-form', () => {
      const host = $('site-host').value.trim();
      const save = () => change('phones-error', 'site', { host }, host ? `Codes now use ${host}` : 'Codes use the address again');
      if (!host || host.toLowerCase() === setup.host || !setup.workers.some(w => w.phone?.consentAt)) return save();
      app.ask({ title: 'Use this name for phones?', yes: 'Use it', no: 'Leave it', text: 'Phones that are linked now keep the old address and stop working when it changes. Prepare them again and give each a new code.' }, save);
    });
    submit('mirror-form', () => change('computer-error', 'site', { mirror: $('site-mirror').value.trim() }, $('site-mirror').value.trim() ? 'The second copy is being made' : 'No second copy any more'));
    click('worker-codes', () => app.show('paper', { paper: 'codes' }));
    click('paper-open', () => app.show('paper', { paper: 'worker' }));
    click('push-make', () => { $('push-address').value = newAddress(); say('push-error', ''); });
    click('push-on', pushOn);
    click('push-code', showPush);
    click('push-test', () => change('push-error', 'push', {}, 'Sent: it should show on every phone with the address'));
    click('push-off', () => app.ask({ title: 'Switch off alerts on locked phones?', yes: 'Switch off', no: 'Keep on', text: 'Alerts then only show in Heat Watch.' },
      () => change('push-error', 'site', { push: '' }, 'Alerts stay in Heat Watch')));
    submit('invite-form', invite);
    submit('language-form', () => { const name = $('language-name').value.trim(); $('language-name').value = ''; if (name) openLanguage(name); });
    $('words-list').addEventListener('change', e => saveWords([e.target]));
    $('words-list').addEventListener('paste', pasteWords);
    click('words-copy', () => navigator.clipboard.writeText(Object.values(WORDS).join('\n'))
      .then(() => say('words-count', 'Copied: paste it into a spreadsheet'), () => say('words-count', 'Copying is blocked in this browser')));
    click('words-close', closeWords);
    $('words').addEventListener('close', load);
    $('code-which').addEventListener('change', e => $('code-image').replaceChildren(picture(code.links[e.target.value].url)));
    click('code-copy', () => navigator.clipboard.writeText(code.links[Number($('code-which').value) || 0].url)
      .then(() => app.toast('Link copied'), () => app.toast('Copying is blocked in this browser')));
    click('code-close', () => $('code').close());
    click('shift-close', closeShift);
    click('shift-report', () => openReport('now'));
  }

  root.HeatManage = { COLUMNS, timeIn, init, open, refresh, openReading, picture };
})(this);
