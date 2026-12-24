// Trends: what closed shifts add up to, by shift and by place. For a manager; there are no names in it.
(function (root) {
  'use strict';
  const { el, svgEl, badge, span, day, clock, tile, arch, chartWidth, fmt, bandName, LEVEL } = root.HeatViews;
  const { PATIENCE, table } = root.HeatAlerts;
  const $ = id => document.getElementById(id);
  const EVERY_MS = 20000; // how often the numbers are asked for while somebody looks
  let app = null, data = null, days = 30, loadedAt = 0, loading = null;

  const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
  const short = ms => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const share = (part, whole) => (whole ? (100 * part) / whole : 0);
  const perShift = t => (t.shifts ? t.urgent / t.shifts : null);

  async function load() {
    const asked = days;
    data = await app.call(`trends?days=${asked}`);
    if (asked !== days) return load();
    loadedAt = Date.now();
    draw();
  }

  // Compared with as many days before. Said only when there is something to compare with.
  function change(value, before, unit = '') {
    if (value == null || before == null) return '';
    const by = value - before;
    return Math.abs(by) < 0.05 ? `the same as the ${data.days} days before` : `${fmt(Math.abs(by), Number.isInteger(by) ? 0 : 1)}${unit} ${by > 0 ? 'more' : 'less'} than in the ${data.days} days before`;
  }

  function drawNow() {
    const { on, crew, levels, open, overdue, places } = data.now;
    const people = levels.critical || levels.high ? ['critical', 'high'].filter(l => levels[l]).map(l => `${levels[l]} at ${LEVEL[l].label}`).join(' and ') : 'nobody is High or Critical';
    $('trend-now').replaceChildren(
      el('h2', {}, on ? `Now: ${on} of ${crew} on duty, ${people}` : 'Now: nobody is on duty'),
      el('p', { class: overdue ? '' : 'muted' }, open ? `${plural(open, 'alert')} not answered${overdue ? `, ${overdue} of them waiting too long. Call the control room.` : '.'}` : 'Every alert is answered.'),
      el('ul', { class: 'now-places' }, ...places.map(p => el('li', { class: p.band ? `band-${p.band}` : '' }, arch(p.wb),
        el('div', {}, el('strong', {}, p.zone), el('p', { class: 'muted' }, `${p.band ? bandName(p) : 'Not measured'}, ${plural(p.people, 'person', 'people')}`),
          ...['critical', 'high', 'nodata'].filter(l => p.levels[l]).map(l => el('p', {}, badge(l), ` ${p.levels[l]}`)))))));
  }

  function drawTiles() {
    const t = data.total, b = data.before, lost = share(t.noHeartRate, t.minutes);
    $('trend-tiles').replaceChildren(
      tile({ label: 'Closed shifts', value: String(t.shifts), sub: `${plural(t.people, 'person', 'people')} watched in all, ${Math.round(t.minutes / 60)} hours` }),
      tile({ label: 'Urgent alerts in a shift', value: t.shifts ? fmt(perShift(t)) : '–', sub: change(perShift(t), b && perShift(b)) || `${t.urgent} in all` }),
      tile({ label: 'Someone reached Critical', value: plural(t.reached.critical ?? 0, 'time'), sub: `and High ${plural(t.reached.high ?? 0, 'time')}` }),
      tile({ label: 'Typical time to an answer', value: t.typical == null ? '–' : `${t.typical} min`, sub: t.answered ? `slowest ${t.slowest} min. ${t.late} waited too long, ${t.never} never answered` : 'nothing had to be answered',
        gauge: { value: t.typical, lo: 0, hi: 10, marks: [PATIENCE.high], level: t.typical > PATIENCE.high ? 'high' : null } }),
      tile({ label: 'Felt unwell', value: plural(t.symptoms, 'report'), sub: `${t.silent} did not answer "Are you all right?"` }),
      tile({ label: 'Time without a heart rate', value: t.minutes ? `${Math.round(lost)}%` : '–', sub: 'straps that slipped, phones without signal',
        gauge: { value: lost, lo: 0, hi: 50, marks: [10], level: lost > 10 ? 'nodata' : null } }));
  }

  // Columns over time: one scale from zero, thin, with the numbers of each under the pointer.
  const spot = new Map(); // chart -> the column looked at, kept across refreshes
  function columns({ id, title, parts, text, limit = null, unit = '' }) { // limit: a dashed line, named above the chart
    const { bars, weekly } = data, W = chartWidth($('trend-charts')), H = 176, L = 40, R = 8, T = 16, B = 24;
    const card = el('div', { class: 'card chart', 'data-chart': id }, el('h3', {}, title));
    if (parts.length > 1 || limit) {
      card.append(el('p', { class: 'legend' }, ...parts.filter(p => p.label).map(p => { const n = el('span', { class: 'key block' }, p.label); n.style.setProperty('--key', p.colour); return n; }),
        limit ? el('span', { class: 'key planned' }, limit.label) : null));
    }
    if (!bars.length) {
      card.append(el('p', { class: 'empty' }, 'No closed shifts in this time.'));
      return card;
    }
    const most = Math.max(limit?.value ?? 0, ...bars.map(b => parts.reduce((s, p) => s + (p.of(b) ?? 0), 0)), 1);
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(s => most / s <= 4) ?? 1000, top = Math.ceil(most / step) * step;
    const y = v => T + (1 - v / top) * (H - T - B), band = (W - L - R) / bars.length, x = i => L + band * i;
    const wide = Math.max(3, Math.min(24, band - 3)), each = Math.ceil(54 / band);
    const svg = svgEl('svg', { class: 'plot', viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: '0', 'aria-label': `${title}. Use left and right arrow keys to read each ${weekly ? 'week' : 'shift'}. The same numbers are in the table below.` });
    for (let v = 0; v <= top; v += step) {
      svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--grid)' }), svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, `${v}${unit}`));
    }
    const light = svgEl('rect', { y: T, height: H - T - B, width: band, fill: 'var(--track)', visibility: 'hidden' });
    svg.append(light);
    bars.forEach((b, i) => {
      const middle = x(i) + band / 2;
      let sum = 0;
      const filled = parts.filter(p => p.of(b) > 0);
      filled.forEach((p, k) => {
        const from = y(sum), to = y(sum += p.of(b)), high = Math.max(1, from - to - (k ? 2 : 0)), last = k === filled.length - 1, r = last ? Math.min(4, wide / 2, high) : 0;
        const left = middle - wide / 2, right = middle + wide / 2, foot = to + high; // 2 px between parts, rounded at the end only
        svg.append(svgEl('path', { fill: p.colour, d: `M${left},${foot}V${to + r}Q${left},${to} ${left + r},${to}H${right - r}Q${right},${to} ${right},${to + r}V${foot}Z` }));
      });
      if (i % each === 0) svg.append(svgEl('text', { x: middle, y: H - 6, 'text-anchor': 'middle' }, short(b.from)));
    });
    if (limit) svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(limit.value), y2: y(limit.value), stroke: 'var(--ink2)', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }));
    const tip = el('div', { class: 'tip' });
    const show = i => {
      const on = i != null && i >= 0 && i < bars.length;
      tip.hidden = !on;
      light.setAttribute('visibility', on ? 'visible' : 'hidden');
      if (!on) return spot.delete(id);
      spot.set(id, i);
      light.setAttribute('x', x(i));
      tip.textContent = `${weekly ? `Week of ${short(bars[i].from)}` : `${short(bars[i].from)}, ${clock(bars[i].from)}`}\n${text(bars[i])}`;
      const pct = (100 * (x(i) + band / 2)) / W;
      tip.style.left = pct > 55 ? '' : `${pct + 3}%`;
      tip.style.right = pct > 55 ? `${103 - pct}%` : '';
    };
    svg.addEventListener('pointermove', e => { const box = svg.getBoundingClientRect(); show(Math.floor((((e.clientX - box.left) / box.width) * W - L) / band)); });
    svg.addEventListener('pointerleave', () => show(null));
    svg.addEventListener('blur', () => { if (!svg.dataset.replaced) show(null); });
    svg.addEventListener('keydown', e => {
      const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!move) return;
      e.preventDefault();
      show(Math.max(0, Math.min(bars.length - 1, (spot.get(id) ?? bars.length) + move)));
    });
    card.append(svg, tip);
    show(spot.get(id) ?? null);
    return card;
  }

  function drawCharts() {
    const each = data.weekly ? 'week' : 'shift';
    root.HeatViews.replaceCharts($('trend-charts'), [
      columns({ id: 'alerts', title: `Urgent alerts in each ${each}`, parts: [
        { label: 'Critical', colour: 'var(--critical)', of: b => b.alerts.critical }, { label: 'High', colour: 'var(--high)', of: b => b.alerts.high },
        { label: 'Only the place was too hot', colour: 'var(--normal)', of: b => b.alerts.place }],
      text: b => `${b.alerts.critical} Critical, ${b.alerts.high} High, ${b.alerts.place} for a hot place\n${plural(b.people, 'person', 'people')} watched` }),
      columns({ id: 'answers', title: 'Typical time until an urgent alert was answered (minutes)', parts: [{ label: '', colour: 'var(--series)', of: b => b.typical }],
        limit: { value: PATIENCE.high, label: `Planned: at most ${PATIENCE.high} min for High (${PATIENCE.critical} for Critical)` },
        text: b => (b.typical == null ? 'nothing to answer' : `typically ${b.typical} min, slowest ${b.slowest} min`) + (b.never ? `\n${b.never} never answered` : '') }),
      columns({ id: 'lost', title: 'Time without a heart rate (% of the time watched)', unit: '%', parts: [{ label: '', colour: 'var(--nodata)', of: b => share(b.noHeartRate, b.minutes) }],
        limit: { value: 10, label: 'Above this, check straps and signal' },
        text: b => `${Math.round(share(b.noHeartRate, b.minutes))}%: ${span(b.noHeartRate)} of ${span(b.minutes)}` }),
    ]);
  }

  const PLACE = [
    ['Place', p => p.zone],
    ['Hours watched', p => String(Math.round(p.minutes / 60))],
    ['Urgent alerts', p => String(p.urgent)],
    ['In 100 hours', p => (p.minutes ? fmt((6000 * p.urgent) / p.minutes, 1) : '–')],
    ['Reached Critical', p => String(p.reached.critical ?? 0)],
    ['Highest wet bulb', p => (p.wb == null ? 'not measured' : `${fmt(p.wb)} °C`) + (p.band ? `, ${bandName(p).replace(/^./, c => c.toLowerCase())}` : '')],
    ['No heart rate', p => `${Math.round(share(p.noHeartRate, p.minutes))}%`],
    ['Felt unwell', p => String(p.symptoms)],
  ];
  const SHIFT = [
    [() => (data.weekly ? 'Week of' : 'Began'), b => (data.weekly ? day(b.from) : `${day(b.from)}, ${clock(b.from)}`)],
    [() => 'People', b => b.people], [() => 'Hours watched', b => Math.round(b.minutes / 60)], [() => 'Critical', b => b.alerts.critical], [() => 'High', b => b.alerts.high],
    [() => 'Hot place', b => b.alerts.place], [() => 'Lost signal', b => b.alerts.nodata], [() => 'Typical answer (min)', b => b.typical ?? '–'], [() => 'Slowest answer (min)', b => b.slowest ?? '–'],
    [() => 'Never answered', b => b.never], [() => 'Felt unwell', b => b.symptoms], [() => 'No heart rate (%)', b => Math.round(share(b.noHeartRate, b.minutes))],
  ];
  const grid = (node, heads, rows) => node.replaceChildren(el('thead', {}, el('tr', {}, ...heads.map(h => el('th', {}, h)))),
    el('tbody', {}, ...rows.map(cells => el('tr', {}, ...cells.map((c, i) => el('td', { 'data-label': heads[i] }, String(c)))))));

  function draw() {
    if (!data) return;
    for (const b of $('trend-days').children) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days));
    if (!app.state.site) $('site-label').textContent = data.site;
    drawNow();
    drawTiles();
    $('trend-findings').replaceChildren(...data.findings.map(f => el('li', {}, el('strong', {}, f.text), el('span', {}, f.todo))));
    $('trend-nothing').hidden = data.findings.length > 0;
    $('trend-nothing').textContent = data.total.shifts ? 'Nothing stands out in this time.' : 'There are no closed shifts in this time yet.';
    drawCharts();
    grid($('trend-places'), PLACE.map(c => c[0]), data.places.map(p => PLACE.map(c => c[1](p))));
    grid($('trend-shifts'), SHIFT.map(c => c[0]()), [...data.bars].reverse().map(b => SHIFT.map(c => c[1](b))));
    $('trend-csv').disabled = !data.bars.length;
    $('trend-note').textContent = [data.since ? `Closed shifts are kept from ${day(data.since)}.` : '', data.unread ? `${plural(data.unread, 'report')} could not be read and ${data.unread === 1 ? 'is' : 'are'} not counted.` : '',
      'Practice does not count. Nobody is named here, but in a small crew people may still guess who it was: use these numbers to improve the places and the work, not to judge people.'].filter(Boolean).join(' ');
  }

  function save() {
    app.download(`trends-${days}-days.csv`, table([['By shift'], SHIFT.map(c => c[0]()), ...data.bars.map(b => SHIFT.map(c => c[1](b))), [], ['By place'], PLACE.map(c => c[0]), ...data.places.map(p => PLACE.map(c => c[1](p)))]));
  }

  // Called every second for a manager, whose page has nothing else to ask for. Throws when the server cannot be reached.
  async function refresh() {
    if (Date.now() - loadedAt < EVERY_MS) return;
    await (loading ??= load().finally(() => { loading = null; }));
  }
  const open = () => { draw(); loadedAt = 0; refresh().catch(e => app.showError(`Could not load the trends: ${e.message}`)); };

  function init(tools) {
    app = tools;
    for (const b of $('trend-days').children) b.addEventListener('click', () => { days = Number(b.dataset.days); open(); });
    $('trend-print').addEventListener('click', () => root.print());
    $('trend-csv').addEventListener('click', save);
    setInterval(() => { if (app.state.view === 'trends' && app.state.role !== 'manager' && !document.hidden) refresh().catch(() => {}); }, 5000);
  }

  root.HeatTrends = { init, open, refresh, draw };
})(this);
