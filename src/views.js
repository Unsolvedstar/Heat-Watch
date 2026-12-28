// Rendering pieces: small DOM helpers, levels, the lists of people and places, gauges and line charts.
(function (root) {
  'use strict';
  const { CFG, WORK, saEnvironment, worstPlace, wbgtOf, workMinutesIn, kitLoad } = root.HeatModel;
  const { lamp } = root.HeatIcons;
  const { t } = root.HeatWords;

  // `label` is read fresh every time, so that choosing another language changes the screen at once.
  const ORDER = { critical: 0, high: 1, nodata: 2, caution: 3, normal: 4, off: 5 };
  const LEVEL = Object.fromEntries(Object.entries(ORDER).map(([level, order]) =>
    [level, { order, get label() { return t(`s.${level}`); } }]));
  // Most urgent first. A strained body comes before a hot place at the same level.
  const urgency = f => LEVEL[f.level].order + (f.envOnly ? 0.5 : 0);
  const byUrgency = (a, b) => urgency(a.frame) - urgency(b.frame) || (b.frame.risk ?? 0) - (a.frame.risk ?? 0);
  const fmt = (x, d = 1) => (x == null ? '–' : x.toFixed(d));
  const span = m => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  const day = ms => new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const clock = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    n.append(...kids.filter(k => k != null));
    return n;
  };
  const svgEl = (tag, attrs, text) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  const badge = level => el('span', { class: `badge lvl-${level}` }, lamp(level), LEVEL[level].label);
  // Drawn again only when it changes: the lists are refreshed every second.
  function setLamp(node, level) {
    if (node.dataset.level === level) return;
    node.dataset.level = level;
    node.replaceChildren(lamp(level));
  }

  // Reuse list items across refreshes so a click is not lost when data updates.
  function keyedList(ul, items, key, create, update) {
    const old = new Map([...ul.children].map(li => [li.dataset.key, li]));
    items.forEach((item, i) => {
      let li = old.get(key(item));
      if (!li) {
        li = create(item);
        li.dataset.key = key(item);
      }
      old.delete(key(item));
      update(li, item);
      if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] || null);
    });
    old.forEach(li => li.remove());
  }

  const percent = (v, lo = 0, hi = 100) => `${Math.max(0, Math.min(100, (100 * (v - lo)) / (hi - lo)))}%`;

  // ---- people: one line each, with their risk and a mark where High begins ----

  function people(ul, entries, { selected, onSelect, nameOf, stateOf }) {
    keyedList(ul, entries, e => e.worker.id,
      ({ worker: w }) => el('li', {}, el('button', { type: 'button', 'data-test': 'crew', onclick: () => onSelect(w.id) },
        el('span', { class: 'lvl' }), el('span', { class: 'who' }, el('strong'), el('span', { class: 'state' })),
        el('span', { class: 'risk' }, el('b'), el('span', { class: 'track', 'aria-hidden': 'true' }, el('span', { class: 'fill' }), el('span', { class: 'limit' }))))),
      (li, { worker: w, frame: f }) => {
        const button = li.firstChild, find = name => button.querySelector(name), unknown = f.risk == null && f.level !== 'off';
        button.className = `lvl-${f.level}`;
        button.setAttribute('aria-current', String(w.id === selected));
        setLamp(find('.lvl'), f.level);
        find('strong').textContent = nameOf(w);
        find('.state').textContent = [LEVEL[f.level].label, w.zone === '-' ? '' : w.zone, stateOf(w, f)].filter(Boolean).join(', ');
        find('.risk').hidden = f.level === 'off';
        find('b').textContent = unknown ? '?' : f.risk == null ? '' : `${f.risk}%`;
        const fill = find('.fill');
        fill.className = `fill${unknown ? ' unknown' : f.risk >= CFG.riskCaution ? ' over' : ''}`;
        fill.style.width = unknown ? '100%' : percent(Math.max(2, f.risk ?? 0)); // a sliver near zero, so that it is not mistaken for missing
        find('.limit').style.left = percent(CFG.riskHigh);
      });
  }

  // ---- places ----

  const BAND = { abnormal: 'Abnormally hot', hot: 'Hot', monitor: 'Warm: keep measuring', below: 'Not hot' };
  // by: what decides when it is not the wet bulb, which is shown next to it.
  const bandName = ({ band, by }) => BAND[band] + (by ? ` (${by})` : '');
  const LAMPS = 12; // in one place
  const WORKS = { light: 'Light work', moderate: 'Moderate work', heavy: 'Heavy work', very: 'Very heavy work' };

  // How long to work and rest in each hour there, by the NIOSH limits.
  const hourly = min => (min >= 60 ? 'normal breaks' : min < 15 ? 'not without special precautions' : `${min} min, then ${60 - min} min rest`);
  // Everyone there gets the same times, so they are worked out for whoever is burdened most by their gear.
  const kitOf = w => w.kit ?? kitLoad(w.profile);
  const hardest = (here, wbgt, kind) => here.map(e => kitOf(e.worker)).filter(k => k?.text).map(k => [workMinutesIn(k, wbgt, WORK[kind], true), k])
    .sort((a, b) => a[0] - b[0] || b[1].add - a[1].add || b[1].more - a[1].more)[0]?.[1] ?? null;
  function paceLines(wbgt, kind, band, canSay, here = []) {
    if (band === 'abnormal') return ['Take people out, or follow the site procedure'];
    if (wbgt == null) return [];
    if (!kind) return canSay ? ['Say how hard the work is, under Enter reading, to see how long to work and rest'] : []; // a guess could be too long
    const kit = hardest(here, wbgt, kind);
    const [used, fresh] = [true, false].map(acclimatized => hourly(workMinutesIn(kit, wbgt, WORK[kind], acclimatized)));
    return [`${WORKS[kind]}${kit ? ` with ${kit.text}` : ''}: ${used}`, used === fresh ? '' : `New to the heat: ${fresh}`].filter(Boolean);
  }

  // Every place with whoever is there and what is known about its heat. readings: place -> last fixed or hand-entered one.
  function placesOf(entries, { names = [], readings = {} }) {
    const zones = new Map(names.map(n => [n, []]));
    for (const e of entries) {
      if (!zones.has(e.worker.zone)) zones.set(e.worker.zone, []);
      zones.get(e.worker.zone).push(e);
    }
    const highest = list => list.filter(v => v != null).sort((a, b) => b - a)[0]; // so that one cool sensor cannot hide a hot one
    return [...zones].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([zone, here]) => {
      const typed = readings[zone], usable = typed && !typed.old ? typed.env : null;
      return { zone, here, typed, wet: highest([...here.map(e => e.frame.wb), usable?.wb]), wbgt: highest([...here.map(e => e.frame.wbgt), usable && wbgtOf(usable)]),
        ...worstPlace([...here.map(e => ({ band: e.frame.saBand, by: e.frame.saBy })), usable && saEnvironment(usable)]) };
    });
  }
  const bandText = p => (p.band ? bandName(p) : p.typed?.old ? 'Reading too old' : 'Not measured');
  const arch = wet => el('span', { class: 'arch' }, el('b', {}, wet == null ? '–' : fmt(wet)), el('small', {}, '°C'));

  // work: place -> kind of work. bad: places where several people are in trouble at once. onReading null hides the button.
  function places(ul, entries, { selected, onSelect, onMore, names, readings, work = {}, bad = [], onReading = null, when }) {
    keyedList(ul, placesOf(entries, { names, readings }), p => p.zone,
      ({ zone }) => el('li', {}, arch(null), el('div', { class: 'about' }, el('strong', {}, zone), el('span', { class: 'band' }), el('span', { class: 'pace' }), el('span', { class: 'age' })),
        el('div', { class: 'lamps' }), el('div', { class: 'foot-row' },
          el('button', { type: 'button', class: 'link enter', 'data-test': 'zone-reading', onclick: () => onReading(zone) }, 'Enter reading'),
          el('button', { type: 'button', class: 'link more', 'data-test': 'zone-more', onclick: () => onMore(zone) }))),
      (li, p) => {
        const { zone, typed } = p, find = name => li.querySelector(name), everyoneOut = bad.includes(zone);
        li.className = everyoneOut ? 'everyone-out' : p.band ? `band-${p.band}` : '';
        find('.arch b').textContent = p.wet == null ? '–' : fmt(p.wet);
        find('.arch').title = 'Wet bulb temperature';
        find('.band').textContent = bandText(p);
        find('.pace').replaceChildren(...(everyoneOut ? ['GET EVERYONE OUT'] : paceLines(p.wbgt, work[zone], p.band, Boolean(onReading), p.here)).map(line => el('span', {}, line)));
        find('.age').textContent = typed?.manual ? `Measured ${when(typed.m)} by ${typed.by}` : '';
        find('.enter').hidden = !onReading;
        // Only those with something to look at get a lamp of their own; everybody else is a number.
        const ranked = p.here.filter(e => !['normal', 'off'].includes(e.frame.level)).sort(byUrgency), lamps = find('.lamps'), more = find('.more');
        const n = p.here.length;
        more.hidden = !n;
        more.textContent = n === 1 ? '1 person here' : `${n} people here`;
        const have = new Map([...lamps.children].map(b => [b.dataset.id, b]));
        ranked.slice(0, LAMPS).forEach((e, i) => {
          const { id } = e.worker, { level } = e.frame;
          let b = have.get(id);
          if (!b) b = el('button', { type: 'button', 'data-test': 'lamp', 'data-id': id, onclick: () => onSelect(id) }, el('span', { class: 'lvl' }), id);
          have.delete(id);
          if (lamps.children[i] !== b) lamps.insertBefore(b, lamps.children[i] || null);
          b.className = `lvl-${level}`;
          b.setAttribute('aria-current', String(id === selected));
          b.setAttribute('aria-label', `${id}: ${LEVEL[level].label}`);
          setLamp(b.firstChild, level);
        });
        have.forEach(b => b.remove());
      });
  }

  // ---- at a glance: who needs somebody, large enough for a wall or a gloved hand ----

  function glance(ul, list, { onOpen, onAnswer }) {
    keyedList(ul, list, p => p.id,
      p => el('li', {}, el('div', { class: 'who' }, el('span', { class: 'lvl' }), el('div', {}, el('strong', {}), el('span', { class: 'state' }))), el('p', { class: 'why' }), el('p', { class: 'note' }),
        el('div', { class: 'group' },
          el('button', { type: 'button', class: 'primary', 'data-test': 'glance-answer', onclick: () => onAnswer(p.id) }, t('s.answer')),
          el('button', { type: 'button', 'data-test': 'glance-open', onclick: () => onOpen(p.id) }, t('s.open')))),
      (li, p) => {
        const find = name => li.querySelector(name);
        li.className = `lvl-${p.level}${p.late ? ' overdue' : ''}`;
        setLamp(find('.lvl'), p.level);
        find('strong').textContent = p.name;
        find('.state').textContent = [LEVEL[p.level].label, p.zone === '-' ? '' : p.zone].filter(Boolean).join(', ');
        find('.why').textContent = p.why;
        find('.note').textContent = p.note;
        find('.primary').hidden = !p.canAnswer;
      });
  }

  const placeCards = (ul, entries, options) => keyedList(ul, placesOf(entries, options), p => p.zone,
    ({ zone }) => el('li', {}, arch(null), el('div', {}, el('strong', {}, zone), el('small', { class: 'band' }))),
    (li, p) => {
      li.className = p.band ? `band-${p.band}` : '';
      li.querySelector('.arch b').textContent = p.wet == null ? '–' : fmt(p.wet);
      li.querySelector('.band').textContent = bandText(p);
    });

  // ---- one number, with a bar that shows how far it is from its limits ----

  // gauge: { value, lo, hi, marks, level }. level is given when the value is past a limit; it then has that shape and colour.
  function tile({ label, value, sub, gauge = null }) {
    let bar = null;
    if (gauge?.value != null) {
      const fill = el('span', { class: `fill${gauge.level ? ' over' : ''}` });
      fill.style.width = percent(gauge.value, gauge.lo, gauge.hi);
      bar = el('span', { class: `track${gauge.level ? ` lvl-${gauge.level}` : ''}`, 'aria-hidden': 'true' }, fill,
        ...(gauge.marks ?? []).map(m => { const n = el('span', { class: 'limit' }); n.style.left = percent(m, gauge.lo, gauge.hi); return n; }));
    }
    return el('div', { class: 'card tile' }, el('span', {}, label), el('b', {}, gauge?.level ? lamp(gauge.level) : null, value), bar, el('small', {}, sub));
  }

  // ---- charts ----

  // Drawn at the size they are shown, so that their words stay readable. Matches the columns of .charts in styles.css.
  function chartWidth(container, least = 340, gap = 14) {
    const w = container.clientWidth || 700, columns = Math.max(1, Math.floor((w + gap) / (Math.min(least, w) + gap)));
    return Math.max(220, Math.floor((w - gap * (columns - 1)) / columns) - 30);
  }

  // How the level changed: one strip, and how long each level lasted.
  function levelStrip({ history, when }) {
    const runs = [], minutes = {};
    for (const { t, level } of history) {
      if (runs.at(-1)?.level === level) runs.at(-1).to = t;
      else runs.push({ level, from: t, to: t });
      minutes[level] = (minutes[level] ?? 0) + 1;
    }
    const strip = el('div', { class: 'level-strip', 'aria-hidden': 'true' }, ...runs.map(r => {
      const n = el('span', { class: `lvl-${r.level}`, title: `${LEVEL[r.level].label}: ${when(r.from)} to ${when(r.to)}` });
      n.style.flex = `${r.to - r.from + 1} 1 0`;
      return n;
    }));
    return el('div', { class: 'card chart whole', 'data-chart': 'level' }, el('h3', {}, 'Level'), strip,
      el('p', { class: 'legend' }, ...Object.keys(LEVEL).filter(l => minutes[l]).map(l => el('span', { class: 'badge' }, lamp(l), `${LEVEL[l].label} ${span(minutes[l])}`))));
  }

  // One line, one scale, with a limit and other measurements of the same thing to compare it with.
  const hover = new Map(); // chart key -> minute under the pointer, kept across refreshes

  function chart({ id, title, series, compare = [], start, now, threshold, digits = 1, domain = null, when, width = 420 }) {
    const W = width, H = 156, L = 38, R = 8, T = 14, B = 22;
    const values = series.filter(p => p.y != null).map(p => p.y);
    compare = compare.filter(c => c.series.some(p => p.y != null));
    compare.forEach(c => c.series.forEach(p => { if (p.y != null) values.push(p.y); }));
    const card = el('div', { class: 'card chart', 'data-chart': id }, el('h3', {}, title));
    if (compare.length) {
      card.append(el('p', { class: 'legend' }, el('span', { class: 'key' }, 'Estimate'), ...compare.map(c => el('span', { class: `key ${c.kind}` }, c.label))));
    }
    if (!values.length) {
      card.append(el('p', { class: 'empty' }, 'No readings in this time.'));
      return card;
    }
    const limit = threshold && threshold.value != null ? threshold : null;
    if (limit) values.push(limit.value);
    let [lo, hi] = domain ?? [Math.min(...values), Math.max(...values)], lines = 4;
    if (!domain) { // round steps, and never so small that a tiny change looks large
      hi += (hi - lo) * 0.04;
      const steps = digits ? [0.5, 1, 2, 5, 10] : [5, 10, 20, 50, 100, 200], need = s => Math.max(3, Math.ceil((hi - Math.floor(lo / s) * s) / s));
      const step = steps.find(s => need(s) <= 5) ?? (hi - lo) / 3;
      lines = need(step);
      lo = Math.floor(lo / step) * step;
      hi = lo + lines * step;
    }
    const x = t => L + ((t - start) / Math.max(1, now - start)) * (W - L - R);
    const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const svg = svgEl('svg', { class: 'plot', viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: '0',
      'aria-label': `${title}. Use left and right arrow keys to read values.` });
    for (let i = 0; i <= lines; i++) {
      const v = lo + ((hi - lo) * i) / lines;
      svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--grid)' }),
        svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, v.toFixed(digits)));
    }
    const middle = Math.round((start + now) / 2);
    svg.append(svgEl('text', { x: L, y: H - 4, class: 'from' }, when(start)), svgEl('text', { x: W - R, y: H - 4, 'text-anchor': 'end' }, when(now)));
    if (now - start > 10) svg.append(svgEl('text', { x: x(middle), y: H - 4, 'text-anchor': 'middle' }, when(middle)));
    if (limit) svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(limit.value), y2: y(limit.value), stroke: 'var(--critical)', 'stroke-width': 1.5 }));
    // Gaps in the data stay gaps in the line. A single reading between two gaps is a dot.
    const line = points => {
      let d = '', pen = false;
      for (const p of points) {
        if (p.y == null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.y).toFixed(1)}${pen ? '' : 'h0'}`;
        pen = true;
      }
      return d;
    };
    for (const c of compare) svg.append(svgEl('path', { d: line(c.series), fill: 'none', class: c.kind, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    svg.append(svgEl('path', { d: line(series), fill: 'none', stroke: 'var(--series)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    if (limit) svg.append(svgEl('text', { x: L + 5, y: y(limit.value) - 5, class: 'label' }, limit.label));
    const cross = svgEl('line', { y1: T, y2: H - B, stroke: 'var(--ink2)', visibility: 'hidden' });
    svg.append(cross);
    const tip = el('div', { class: 'tip' });
    tip.hidden = true;

    const show = t => {
      const on = t != null && t >= start && t <= now;
      tip.hidden = !on;
      cross.setAttribute('visibility', on ? 'visible' : 'hidden');
      if (!on) return;
      const p = series.find(s => s.t === t);
      let text = `${when(t)}: ${p && p.y != null ? p.y.toFixed(digits) : 'no reading'}`;
      for (const c of compare) {
        const q = c.series.find(s => s.t === t);
        if (q && q.y != null) text += `, ${c.label.toLowerCase()} ${q.y.toFixed(digits)}`;
      }
      if (p?.late) text += ' (arrived late)';
      cross.setAttribute('x1', x(t));
      cross.setAttribute('x2', x(t));
      tip.textContent = text;
      // Percentages work before the chart is in the page, so a restored tooltip lands correctly.
      const pct = (100 * x(t)) / W;
      tip.style.left = pct > 55 ? '' : `${pct + 3}%`;
      tip.style.right = pct > 55 ? `${103 - pct}%` : '';
    };
    const set = t => {
      if (t == null) hover.delete(id);
      else hover.set(id, t);
      show(t);
    };
    svg.addEventListener('pointermove', e => {
      const box = svg.getBoundingClientRect();
      set(Math.round(start + ((((e.clientX - box.left) / box.width) * W - L) / (W - L - R)) * (now - start)));
    });
    svg.addEventListener('pointerleave', () => set(null));
    svg.addEventListener('keydown', e => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      set(Math.min(now, Math.max(start, (hover.get(id) ?? now) + step)));
    });
    svg.addEventListener('blur', () => { if (!svg.dataset.replaced) set(null); });
    card.append(svg, tip);
    show(hover.get(id));
    return card;
  }

  // Swap in fresh charts without dropping keyboard focus, or what was being read with the keys.
  function replaceCharts(container, charts) {
    const focused = document.activeElement?.closest?.('[data-chart]')?.dataset.chart;
    if (focused) document.activeElement.dataset.replaced = 'yes'; // its blur does not mean that somebody looked away
    container.replaceChildren(...charts);
    if (focused) container.querySelector(`[data-chart="${focused}"] .plot`)?.focus({ preventScroll: true });
  }

  root.HeatViews = { LEVEL, bandName, WORKS, urgency, byUrgency, fmt, span, day, clock, el, svgEl, badge, setLamp, keyedList, people, kitOf, placesOf, places, glance, placeCards, arch, tile, chartWidth, levelStrip, chart, replaceCharts };
})(this);
