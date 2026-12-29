// Health records: one person's shifts, for the nurse or doctor. The server gives them to nobody else, and writes down
// whose record was opened.
(function (root) {
  'use strict';
  const { el, badge, keyedList, span, day, clock, tile, chart, levelStrip, chartWidth, replaceCharts, LEVEL } = root.HeatViews;
  const { ACTIONS, RIGHT, table } = root.HeatAlerts;
  const { COLUMNS, timeIn } = root.HeatManage;
  const $ = id => document.getElementById(id);
  const HEADS = COLUMNS.slice(1); // everything a report says about a person, except who they are
  const NEWEST = 8; // shifts shown before somebody asks for all
  let app = null, people = [], keptDays = null, person = null, row = null, frames = null, query = '', every = false;

  const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
  const at = r => m => r.startMs + (m * 60000) / r.speed;
  const USED = { yes: 'used to the heat', no: 'new to the heat', back: 'back from leave', unknown: 'not known if used to the heat' };

  async function open() {
    try {
      ({ people, days: keptDays } = await app.call('records'));
      drawList();
      if (person) drawPerson();
      else hint();
    } catch (e) {
      app.showError(`Could not load the records: ${e.message}`);
    }
  }

  const hint = () => $('record').replaceChildren(el('div', { class: 'card' }, el('p', { class: 'empty' }, 'Choose a person to see their shifts.'),
    el('p', { class: 'muted' }, `Every record you open is written down. ${keptDays ? `Shifts are deleted after ${plural(keptDays, 'day')}.` : 'Shifts are kept until the site chooses to delete them.'}`)));

  function drawList() {
    const q = query.trim().toLowerCase();
    const list = people.filter(p => !q || `${p.id} ${p.name}`.toLowerCase().includes(q)).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    keyedList($('record-list'), list, p => p.id,
      p => el('li', {}, el('button', { type: 'button', 'data-test': 'record', onclick: () => choose(p.id) },
        root.HeatIcons.icon('person'), el('span', { class: 'who' }, el('strong'), el('span', { class: 'state' })), el('small', { class: 'muted' }))),
      (li, p) => {
        li.firstChild.setAttribute('aria-current', String(p.id === person?.id));
        li.querySelector('strong').textContent = p.name === p.id ? p.id : `${p.id} ${p.name}`;
        li.querySelector('.state').textContent = [p.crew ? '' : 'no longer in the crew', p.critical ? `${p.critical} Critical` : '', p.high ? `${p.high} High` : '', p.symptoms ? `unwell ${plural(p.symptoms, 'time')}` : '']
          .filter(Boolean).join(', ') || (p.shifts ? 'below High in every shift' : 'no closed shift');
        li.querySelector('small').textContent = plural(p.shifts, 'shift');
      });
    $('record-none').hidden = list.length > 0;
  }

  async function choose(id) {
    try {
      person = await app.call(`records?worker=${encodeURIComponent(id)}`);
      row = frames = null;
      every = false;
      $('view-records').dataset.pane = 'one';
      drawList();
      drawPerson();
      $('main').scrollTop = 0;
      root.scrollTo(0, 0);
      if (person.rows.length) await openShift(person.rows[0]);
    } catch (e) {
      app.showError(`Could not open the record: ${e.message}`);
    }
  }

  async function openShift(r, asked = false) {
    row = r;
    frames = null;
    drawShift();
    if (asked) $('record-shift').scrollIntoView({ block: 'start' });
    try {
      const found = (await app.call(`records?worker=${encodeURIComponent(person.id)}&shift=${r.shift}`)).frames;
      if (row !== r) return; // another one was chosen meanwhile
      frames = found;
      drawShift();
    } catch (e) {
      app.showError(`Could not open that shift: ${e.message}`);
    }
  }

  function drawPerson() {
    const p = person, { rows } = p, sum = f => rows.reduce((n, r) => n + f(r), 0), reached = level => rows.filter(r => r.worst?.level === level).length;
    const facts = [p.zone, p.age ? `${p.age} years` : 'age not known', p.sex ?? '', p.bodyKg ? `${p.bodyKg} kg` : '', p.heightM ? `${p.heightM} m` : '', p.kitKg ? `wears ${p.kitKg} kg of gear` : '', root.HeatModel.CLOTHES[p.clothing]?.add ? `wears ${root.HeatModel.CLOTHES[p.clothing].name}` : '', p.restHr ? `resting heart rate ${p.restHr}${p.restAt ? ` (measured ${day(Date.parse(p.restAt))})` : ''}` : 'resting heart rate not known',
      p.used ? USED[p.used] ?? '' : '', p.crew ? '' : 'no longer in the crew'].filter(Boolean).join(', ');
    $('record').replaceChildren(
      el('div', { class: 'card' },
        el('div', { class: 'toolbar' }, el('h2', {}, p.name === p.id ? p.id : `${p.id} · ${p.name}`), el('div', { class: 'group noprint' },
          el('button', { type: 'button', id: 'record-back', class: 'phone-only', onclick: back }, 'All people'),
          el('button', { type: 'button', id: 'record-print', onclick: () => root.print() }, 'Print'),
          el('button', { type: 'button', id: 'record-csv', onclick: save }, 'Download'))),
        el('p', {}, `${facts[0].toUpperCase()}${facts.slice(1)}.`),
        p.restricted ? el('p', { class: 'field-error' }, 'Marked: a doctor has limited their work in heat.') : null,
      p.unsure ? el('p', { class: 'field-error' }, 'Marked: the heart rate may mislead for this person. What is worked out from it may be too low.') : null,
        el('p', { class: 'muted' }, 'Core temperature and risk are estimates from heart rate, not measurements, and no diagnosis. They clear no one for work.')),
      el('div', { class: 'tiles' },
        tile({ label: 'Shifts', value: String(rows.length), sub: rows.length ? `since ${day(at(rows.at(-1))(rows.at(-1).from))}` : 'none closed yet' }),
        tile({ label: 'Reached Critical', value: plural(reached('critical'), 'shift'), sub: `High at most: ${plural(reached('high'), 'shift')}` }),
        tile({ label: 'High or Critical', value: span(sum(r => r.high + r.critical)), sub: 'in all these shifts' }),
        tile({ label: 'Felt unwell', value: plural(sum(r => r.symptoms.length), 'time'), sub: `did not answer: ${plural(sum(r => r.silent?.length ?? 0), 'time')}` }),
        tile({ label: 'In the heat', value: span(sum(r => r.heat?.total ?? r.heat?.hot ?? 0)), sub: 'where the temperature was measured' })),
      el('div', { class: 'card' }, el('h2', {}, 'Shifts'), rows.length ? null : el('p', { class: 'empty' }, 'No shift of this person is kept.'),
        el('div', { class: 'scroll' }, el('table', { class: 'stack', id: 'record-shifts' }))),
      el('div', { id: 'record-shift', class: 'record' }));
    const main = HEADS.filter(c => c[2]);
    $('record-shifts').replaceChildren(el('thead', {}, el('tr', {}, ...['Shift', ...main.map(c => c[0]), ''].map(h => el('th', {}, h)))),
      el('tbody', {}, ...rows.slice(0, every ? rows.length : NEWEST).map(r => el('tr', { 'data-key': r.shift }, el('td', {}, r.shift === 'now' ? 'The shift now' : `${day(at(r)(r.from))}, ${clock(at(r)(r.from))}`),
        ...main.map(c => el('td', { 'data-label': c[0] }, c[0] === 'Highest level' && r.worst ? el('span', {}, badge(r.worst.level), ` ${timeIn(r)(r.worst.m)}`) : c[1](r, timeIn(r)))),
        el('td', { class: 'noprint' }, el('button', { type: 'button', 'data-test': 'record-shift', onclick: () => openShift(r, true) }, 'Show'))))));
    if (rows.length > NEWEST && !every) $('record-shifts').parentNode.after(el('button', { type: 'button', id: 'record-every', class: 'link', onclick: () => { every = true; drawPerson(); } }, `Show all ${rows.length} shifts`));
    if (row) drawShift();
  }

  function drawShift() {
    if (!row || !$('record-shift')) return;
    for (const tr of $('record-shifts').querySelectorAll('tbody tr')) tr.setAttribute('aria-current', String(tr.dataset.key === row.shift));
    const box = $('record-shift'), when = timeIn(row), r = row;
    const about = el('div', { class: 'card' }, el('h2', {}, `${r.shift === 'now' ? 'The shift now' : day(at(r)(r.from))}, ${when(r.from)} to ${when(r.to)}`),
      el('dl', { class: 'facts' }, ...HEADS.filter(c => !c[2]).map(c => el('div', {}, el('dt', {}, c[0]), el('dd', {}, c[1](r, when))))));
    const charts = el('div', { class: 'charts' });
    box.replaceChildren(about, charts, el('div', { class: 'card' }, el('h2', {}, 'Alerts'), r.alerts.length ? el('ul', { class: 'lines' }, ...r.alerts.map(a => el('li', {}, el('span', {}, badge(a.level),
      ` ${when(a.minute)}: ${a.reasons}. `, el('span', { class: 'muted' }, a.ackBy == null ? 'Never answered.' : `${ACTIONS[a.action] ?? 'Acknowledged'} by ${a.ackBy}, ${when(a.ackMinute)}${a.note ? `: ${a.note}` : ''}. ${RIGHT[a.right] ?? ''}`))))) : el('p', { class: 'muted' }, 'None.')));
    if (!frames) return charts.replaceChildren(el('p', { class: 'empty' }, 'Reading the shift…'));
    if (!frames.length) return charts.replaceChildren(el('p', { class: 'empty' }, 'The readings of this shift are no longer there.'));
    const start = frames[0].t, now = frames.at(-1).t, byMinute = new Map(frames.map(f => [f.t, f])), pick = key => frames.map(f => ({ t: f.t, y: f[key] ?? null, late: f.late }));
    const history = Array.from({ length: now - start + 1 }, (_, i) => ({ t: start + i, level: byMinute.get(start + i)?.level ?? 'off' }));
    const make = o => chart({ start, now, when, width: chartWidth(charts), ...o }), { values } = r.limits;
    replaceCharts(charts, [levelStrip({ history, when }),
      make({ id: 'r-hr', title: 'Heart rate (beats per minute)', series: pick('hr'), digits: 0 }),
      make({ id: 'r-core', title: 'Estimated core temperature (°C)', series: pick('ct'), compare: [{ series: pick('coreSensor'), label: 'Core sensor', kind: 'sensor' }], threshold: { value: values.coreCritical, label: `act at ${values.coreCritical}` } }),
      make({ id: 'r-risk', title: `Heat risk (%), next ${r.limits.riskHorizonMin} min`, series: pick('risk'), digits: 0, domain: [0, 100], threshold: { value: values.riskHigh, label: `High ${values.riskHigh}%` } }),
      make({ id: 'r-skin', title: 'Skin temperature (°C)', series: pick('skin') }),
      make({ id: 'r-wbgt', title: 'Heat of the place, WBGT (°C)', series: pick('wbgt') }),
      make({ id: 'r-rmssd', title: 'Heart rhythm, 5-min RMSSD (ms)', series: pick('rmssd'), digits: 0 })]);
  }

  function back() {
    $('view-records').dataset.pane = 'list';
    root.scrollTo(0, 0);
  }

  function save() {
    app.download(`record-${person.id}.csv`, table([['Shift', ...HEADS.map(c => c[0]), 'Alerts'], ...person.rows.map(r => [r.shift === 'now' ? 'now' : `${day(at(r)(r.from))} ${clock(at(r)(r.from))}`,
      ...HEADS.map(c => c[1](r, timeIn(r))), r.alerts.map(a => `${timeIn(r)(a.minute)} ${LEVEL[a.level].label}: ${a.reasons}`).join(' | ')])]));
  }

  function init(tools) {
    app = tools;
    $('record-search').addEventListener('input', e => { query = e.target.value; drawList(); });
  }

  root.HeatRecords = { init, open, draw: drawShift };
})(this);
