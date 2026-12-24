// Paper to hand out: a card with a code for each worker's phone, and one page for each kind of person.
(function (root) {
  'use strict';
  const { el, LEVEL } = root.HeatViews;
  const { icon, lamp } = root.HeatIcons;
  const { WORDS, say } = root.HeatWords;
  const $ = id => document.getElementById(id);
  let app = null; // tools handed over by app.js
  let setup = null, kind = 'worker', words = null, cards = null;

  const KINDS = { codes: 'Codes for phones', worker: 'For workers', supervisor: 'For supervisors', room: 'For the control room', medical: 'For the nurse or doctor', manager: 'For the manager' };
  const PER_PAGE = 8;

  const row = (picture, ...text) => el('li', {}, picture, el('div', {}, ...text));
  const list = (...rows) => el('ul', { class: 'pictured' }, ...rows);
  const steps = items => list(...items.map(([picture, title, text]) => row(icon(picture), el('strong', {}, title), ` ${text}`)));
  const leaf = (title, ...parts) => el('article', { class: 'leaf' }, el('header', {}, el('h1', {}, title), el('span', {}, setup.name)), ...parts);
  const part = (title, ...content) => el('section', {}, el('h2', {}, title), ...content);
  const emergency = () => (setup.emergency ? `Call ${setup.emergency}.` : 'Call for help.');

  // The phone's own phrases, so that the paper says the same as the phone, in the language it speaks. English stays beside it.
  function worker() {
    const t = key => say(words, key), both = key => (words?.[key] && words[key] !== WORDS[key] ? el('small', {}, ` ${WORDS[key]}`) : '');
    const level = (shape, what) => row(lamp(shape), el('strong', {}, t(`${what}.title`)), both(`${what}.title`), el('br'), t(`${what}.text`));
    return leaf('Your phone and Heat Watch',
      part(t('strap.title'), list(row(icon('wet'), t('strap.wet')), row(icon('strap'), t('strap.tight')), row(icon('sit'), el('strong', {}, t('rest.title')), ' ', t('rest.text')))),
      el('section', {}, list(level('normal', 'normal'), level('caution', 'caution'), level('high', 'high'), level('critical', 'critical'), level('nodata', 'nodata'))),
      el('section', {}, list(
        row(icon('ask'), el('strong', {}, t('check.title')), both('check.title'), el('br'), t('check.still')),
        row(icon('unwell'), el('strong', {}, t('unwell')), both('unwell'), el('br'), t('can.stop')),
        row(icon('phone'), t('open')))),
      el('p', { class: 'foot-note' }, el('strong', {}, t('can.miss')), ' ', t('can.warn'), setup.emergency ? ` ${say(words, 'call', { who: setup.emergency })}` : ''));
  }

  const LEVELS = [['critical', 'Stop work, call for help, cool them, stay with them.'], ['high', 'Out of the heat for a cooling break, now.'],
    ['nodata', 'Contact them now. Then check strap, phone and signal.'], ['caution', 'Water, and an earlier break.'], ['normal', 'Normal breaks. It does not prove that they are safe.']];
  const levels = () => list(...LEVELS.map(([level, text]) => row(lamp(level), el('strong', {}, LEVEL[level].label), ` ${text}`)));
  const silent = () => part('When someone does not answer', el('ol', {},
    el('li', {}, 'Send someone. ', el('strong', {}, 'Check the air before anyone goes in:'), ' what stopped them may still be there.'),
    el('li', {}, 'Whoever reaches them presses "I am with them" on their phone, twice.'),
    el('li', {}, `Cool them, and stay until someone takes over. ${emergency()}`)));

  const PAGES = {
    worker,
    supervisor: () => leaf('For the supervisor',
      part('Every shift', steps([
        ['thermometer', 'Measure each place', 'with the wet and the dry bulb, and again every two hours: Control room, Enter reading. Say how hard the work is too.'],
        ['phone', 'See that everyone is connected.', 'Crew shows whose phone is sending. Whoever hardly slept should talk to you before they start.'],
        ['bell', 'Answer every alert', 'with what you did, and say whether the person really was too hot. The alarm sounds until you do.'],
        ['cool', 'Record cooling breaks.', 'Look at the person before you send them back, even when Heat Watch no longer says "Not recovered yet".'],
        ['signoff', 'Sign people off', 'once they have left the heat. Then close the shift under Shifts.']])),
      part('What the signs mean', levels()), silent(),
      el('p', { class: 'foot-note' }, el('strong', {}, 'Heat Watch can miss danger.'), ' Someone who feels or looks unwell stops, whatever it says. Never use it to keep anyone at work.')),
    room: () => leaf('For the control room',
      part('Keep it going', steps([
        ['screen', 'Leave Heat Watch open', 'on this computer, with the sound on and the volume up.'],
        ['power', 'Keep the computer plugged in', 'and a laptop\'s lid open.'],
        ['bell', 'When it sounds,', 'read the line at the top: it says who, where and what to do. Reach them or their supervisor, then answer the alert.'],
        ['people', 'Several people in one place at once?', 'The ventilation may have stopped or the air may be bad. Get everyone out, and check both before anyone goes back.']])),
      part('What the signs mean', levels()), silent(),
      part('When it says CONNECTION LOST', el('p', {}, 'This screen shows old readings. Check on the workers by radio. Then open Heat Watch again, or restart the computer: the shift is kept.')),
      el('p', { class: 'foot-note' }, el('strong', {}, 'Someone must always watch this screen.'), ` ${emergency()}`)),
    medical: () => leaf('For the nurse or doctor',
      part('What you can see', steps([
        ['record', 'One person over many shifts:', 'how high they went, how long, and each reading. Choose their name under Health records.'],
        ['screen', 'Who needs help now,', 'as the control room sees it.'],
        ['key', 'Every look is written down', 'with your name. The records are health information: open them only for the people in your care.']])),
      part('How far to trust it', el('ul', { class: 'plain' },
        el('li', {}, 'Core temperature is worked out from the heart rate. In laboratory studies it was typically 0.3 °C off, and about 0.3 °C too low in the hottest people. Measure before you decide on treatment.'),
        el('li', {}, 'Beta blockers, fever, pregnancy and some heart conditions make the heart rate mislead. Tick "Heart rate may mislead" for that person under Crew, or have the supervisor do it.'),
        el('li', {}, 'The thresholds are not medically approved until you or a colleague have set them for this site.'))),
      part('What the signs mean', levels()),
      el('p', { class: 'foot-note' }, el('strong', {}, 'Never use Heat Watch to declare anyone fit for work.'), ' It has not been tested on miners.')),
    manager: () => leaf('For the manager',
      part('What you see', steps([
        ['trend', 'Numbers over weeks:', 'how many shifts, how often someone was in danger, how fast alerts were answered, and which place is getting hotter.'],
        ['people', 'Never who.', 'Names stay with the supervisor and the nurse or doctor.'],
        ['info', 'Start at "What stands out".', 'It names what changed and what to look at first.']])),
      part('What to do with it', el('ul', { class: 'plain' },
        el('li', {}, 'A place with many alerts needs ventilation, cooling or shorter work, not other people.'),
        el('li', {}, 'Slow answers need more people watching or alerts on the supervisors\' phones.'),
        el('li', {}, 'Few alerts prove nothing when much of the time was without a heart rate.'),
        el('li', {}, 'Do not reward low numbers: people then stop reporting that they feel unwell.'))),
      el('p', { class: 'foot-note' }, el('strong', {}, 'A prototype, not a safety device.'), ' It comes on top of your code of practice on heat, and replaces none of it.')),
  };

  const date = ms => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  function card({ worker_id: id, url }) {
    const w = setup.workers.find(x => x.worker_id === id), name = w?.name && w.name !== id ? w.name : '';
    return el('li', {}, root.HeatManage.picture(url), el('div', {}, el('strong', {}, id), name, el('ol', {},
      el('li', {}, 'Put this phone on the Wi-Fi of the site.'), el('li', {}, 'Point its camera at the code. Open it in Chrome.'), el('li', {}, 'Do what the page says.')),
    el('small', {}, `Works for one phone, until ${date(Date.now() + 30 * 86400000)}. Give it only to ${name || id}.`)));
  }
  function codePages() {
    const pages = [];
    for (let i = 0; i < cards.length; i += PER_PAGE) pages.push(el('ul', { class: 'leaf cards' }, ...cards.slice(i, i + PER_PAGE).map(card)));
    return pages;
  }

  const unlinked = () => setup.workers.filter(w => !w.phone?.consentAt);
  async function makeCodes() {
    $('paper-error').textContent = '';
    $('codes-make').disabled = true;
    const who = $('codes-who').value === 'all' ? setup.workers : unlinked();
    try {
      const res = await app.api('pair', { method: 'POST', body: JSON.stringify(who.map(w => ({ worker_id: w.worker_id }))) }), out = await res.json();
      if (!out.results) throw new Error(out.error || out.errors?.[0]?.error || 'no answer');
      cards = out.results.filter(Boolean).map(r => ({ worker_id: r.worker_id, url: r.links[0].url }));
      if (out.errors.length) $('paper-error').textContent = `${out.errors.length} codes could not be made: ${out.errors[0].error}`;
    } catch (e) {
      $('paper-error').textContent = `No codes were made: ${e.message}`;
    }
    draw();
  }

  function draw() {
    for (const b of $('paper-kinds').children) b.setAttribute('aria-pressed', String(b.dataset.paper === kind));
    const codes = kind === 'codes', ready = Boolean(setup.network?.on), open = unlinked().length;
    $('codes').hidden = !codes;
    $('paper-language-field').hidden = kind !== 'worker' || !setup.languages.length;
    $('codes-who').replaceChildren(el('option', { value: 'open' }, `Whose phone is not linked yet (${open})`), el('option', { value: 'all' }, `Everyone (${setup.workers.length}): phones linked now stop working`));
    $('codes-make').disabled = !ready || !setup.workers.length;
    $('paper-print').disabled = codes && !cards?.length;
    $('paper-text').textContent = !codes ? 'One page. It says what this person sees and what to do.'
      : !setup.network ? 'The demo cannot connect phones.' : !ready ? 'First let phones connect, under Set up.'
        : cards?.length ? 'These codes are shown only now. Print them, cut them apart and give each person their own.' : 'A card for each worker, to cut out. Making new codes cancels unused ones made before.';
    $('paper').replaceChildren(...(codes ? (cards?.length ? codePages() : []) : [PAGES[kind]()]));
  }

  async function choose(next) {
    kind = next;
    if (kind !== 'codes') cards = null; // they are not kept on the screen
    draw();
  }

  async function open(first) {
    try {
      setup = await app.call('setup');
    } catch (e) {
      return app.showError(`Could not load the crew list: ${e.message}`);
    }
    $('paper-language').replaceChildren(...['', ...setup.languages.map(l => l.name)].map(n => el('option', { value: n }, n || 'English')));
    words = null;
    cards = null;
    choose(first ?? kind);
  }

  function init(tools) {
    app = tools;
    for (const [key, label] of Object.entries(KINDS)) $('paper-kinds').append(el('button', { type: 'button', 'data-paper': key, onclick: () => choose(key) }, label));
    $('paper-print').addEventListener('click', () => root.print());
    $('codes-make').addEventListener('click', makeCodes);
    $('paper-language').addEventListener('change', async e => {
      try {
        words = e.target.value ? (await app.call(`words?language=${encodeURIComponent(e.target.value)}`)).words : null;
      } catch (err) {
        $('paper-error').textContent = `Could not load that language: ${err.message}`;
      }
      draw();
    });
  }

  root.HeatPapers = { init, open };
})(this);
