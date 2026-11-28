// Rendering pieces: DOM helpers, status lamps, charts, heat runway and section view.
(function (root) {
  'use strict';
  const { CFG } = root.HeatModel;

  const LEVEL = {
    critical: { label: 'Critical', icon: '✕', order: 0 },
    high: { label: 'High', icon: '▲', order: 1 },
    nodata: { label: 'No data', icon: '?', order: 2 },
    caution: { label: 'Caution', icon: '!', order: 3 },
    normal: { label: 'No alert', icon: '✓', order: 4 },
  };
  const fmt = (x, d = 1) => (x == null ? '–' : x.toFixed(d));

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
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
  const badge = level => el('span', { class: `badge lvl-${level}` },
    el('i', { 'aria-hidden': 'true' }, LEVEL[level].icon), LEVEL[level].label);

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

  // ---- heat runway ----

  function runwayState(f) {
    if (f.level === 'critical') return { minutes: 0, text: 'Act now' };
    if (!f.forecast) return { minutes: null, text: 'Unknown' };
    const eta = f.forecast.minutesToCritical;
    if (eta != null) return { minutes: eta, text: eta === 0 ? 'Act now' : `about ${eta} min` };
    return { minutes: CFG.horizonMin, text: `over ${CFG.horizonMin} min` };
  }

  function runway(ul, entries, selected, onSelect, limit = Infinity) {
    const key = e => {
      const s = runwayState(e.frame);
      return [LEVEL[e.frame.level].order, s.minutes ?? -1];
    };
    const sorted = [...entries].sort((a, b) => {
      const x = key(a), y = key(b);
      return x[0] - y[0] || x[1] - y[1];
    });
    // Sorted most urgent first, so a limit only ever hides the less urgent.
    keyedList(ul, sorted.slice(0, limit), e => e.worker.id,
      e => el('li', {}, el('button', { type: 'button', 'data-test': 'runway', onclick: () => onSelect(e.worker.id) },
        el('strong', {}, e.worker.id), el('span', { class: 'track' }, el('span', { class: 'fill' })),
        el('span', { class: 'eta' }))),
      (li, e) => {
        const s = runwayState(e.frame);
        const button = li.firstChild;
        button.className = `lvl-${e.frame.level}`;
        button.setAttribute('aria-current', String(e.worker.id === selected));
        button.setAttribute('aria-label', `${e.worker.id}: ${LEVEL[e.frame.level].label}, ${s.text}`);
        const fill = button.querySelector('.fill');
        fill.classList.toggle('unknown', s.minutes == null);
        // A sliver stays visible at zero so the urgent colour is not lost.
        fill.style.width = s.minutes == null ? '100%' : `${Math.max(3, (100 * s.minutes) / CFG.horizonMin)}%`;
        button.querySelector('.eta').textContent = `${LEVEL[e.frame.level].icon} ${s.text}`;
      });
  }

  // ---- section view ----

  const BAND = {
    abnormal: 'Abnormally hot', hot: 'Hot', monitor: 'Monitoring level', below: 'Below monitoring level',
  };
  const BAND_ORDER = ['below', 'monitor', 'hot', 'abnormal'];

  const LAMPS = 12; // per zone; the rest are reached through the crew list

  function section(ul, entries, selected, onSelect, onMore) {
    const zones = new Map();
    for (const e of entries) {
      if (!zones.has(e.worker.zone)) zones.set(e.worker.zone, []);
      zones.get(e.worker.zone).push(e);
    }
    keyedList(ul, [...zones.keys()].sort(), z => z,
      zone => el('li', {}, el('strong', {}, zone), el('span', { class: 'temp' }), el('small', {}),
        el('div', { class: 'lamps' }),
        el('button', { type: 'button', class: 'link more', 'data-test': 'zone-more', onclick: () => onMore(zone) })),
      (li, zone) => {
        const here = zones.get(zone);
        // The hottest reading in the zone, so one cool sensor cannot hide a hot one.
        const readings = here.filter(e => e.frame.wb != null);
        const worst = readings.sort((a, b) => b.frame.wb - a.frame.wb)[0]?.frame;
        const band = here.map(e => e.frame.saBand).filter(Boolean)
          .sort((a, b) => BAND_ORDER.indexOf(b) - BAND_ORDER.indexOf(a))[0];
        li.className = band ? `band-${band}` : '';
        li.querySelector('.temp').textContent = worst ? `${fmt(worst.wb)} °C` : '–';
        li.querySelector('small').textContent = band ? `Wet bulb: ${BAND[band]}` : 'No wet bulb reading';
        const lamps = li.querySelector('.lamps');
        const have = new Map([...lamps.children].map(b => [b.dataset.id, b]));
        const ranked = [...here].sort((a, b) => LEVEL[a.frame.level].order - LEVEL[b.frame.level].order);
        const more = li.querySelector('.more');
        more.hidden = ranked.length <= LAMPS;
        more.textContent = `+${ranked.length - LAMPS} more`;
        for (const e of ranked.slice(0, LAMPS)) {
          let b = have.get(e.worker.id);
          if (!b) {
            b = el('button', { type: 'button', 'data-test': 'lamp', 'data-id': e.worker.id,
              onclick: () => onSelect(e.worker.id) }, el('i', { 'aria-hidden': 'true' }), el('span', {}, e.worker.id));
            lamps.append(b);
          }
          have.delete(e.worker.id);
          b.className = `lvl-${e.frame.level}`;
          b.setAttribute('aria-current', String(e.worker.id === selected));
          b.setAttribute('aria-label', `${e.worker.id}: ${LEVEL[e.frame.level].label}`);
          b.querySelector('i').textContent = LEVEL[e.frame.level].icon;
        }
        have.forEach(b => b.remove());
      });
  }

  // ---- line chart: one series, one y-axis, optional threshold and forecast ----

  const hover = new Map(); // chart key -> minute under the pointer, kept across refreshes

  function chart({ id, title, series, start, now, threshold, forecast, digits = 1 }) {
    const W = 420, H = 170, L = 36, R = 10, T = 8, B = 20;
    const end = now + (forecast ? CFG.horizonMin : 0);
    const values = series.filter(p => p.y != null).map(p => p.y);
    const limit = threshold && threshold.value != null ? threshold : null;
    if (limit) values.push(limit.value);
    if (forecast) forecast.forEach(p => values.push(p.ct + p.band, p.ct - p.band));
    const card = el('div', { class: 'card chart', 'data-chart': id }, el('h3', {}, title));
    if (!series.some(p => p.y != null)) {
      card.append(el('p', { class: 'empty' }, 'No readings in this window.'));
      return card;
    }
    let lo = Math.min(...values), hi = Math.max(...values);
    const pad = (hi - lo) * 0.08 || 1;
    lo -= pad;
    hi += pad;
    const x = t => L + ((t - start) / Math.max(1, end - start)) * (W - L - R);
    const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: '0',
      'aria-label': `${title}. Use left and right arrow keys to read values.` });
    for (let i = 0; i <= 3; i++) {
      const v = lo + ((hi - lo) * i) / 3;
      svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--grid)' }),
        svgEl('text', { x: L - 4, y: y(v) + 4, 'text-anchor': 'end' }, v.toFixed(digits)));
    }
    svg.append(svgEl('text', { x: x(start), y: H - 4 }, `${start} min`),
      svgEl('text', { x: x(now), y: H - 4, 'text-anchor': forecast ? 'middle' : 'end' }, `now ${now}`));
    if (forecast) svg.append(svgEl('text', { x: x(end), y: H - 4, 'text-anchor': 'end' }, `+${CFG.horizonMin}`));
    if (limit) {
      svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(limit.value), y2: y(limit.value),
        stroke: 'var(--critical)', 'stroke-width': 1.5 }));
    }
    // Gaps in the data stay gaps in the line.
    let d = '', pen = false;
    for (const p of series) {
      if (p.y == null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.y).toFixed(1)}`;
      pen = true;
    }
    svg.append(svgEl('path', { d, fill: 'none', stroke: 'var(--series)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    if (forecast) {
      const up = forecast.map(p => `${x(now + p.h)},${y(p.ct + p.band)}`);
      const down = forecast.map(p => `${x(now + p.h)},${y(p.ct - p.band)}`).reverse();
      svg.append(
        svgEl('polygon', { points: [...up, ...down].join(' '), fill: 'var(--series)', opacity: 0.12 }),
        svgEl('polyline', { points: forecast.map(p => `${x(now + p.h)},${y(p.ct)}`).join(' '),
          fill: 'none', stroke: 'var(--series)', 'stroke-width': 2, 'stroke-dasharray': '5 4' }));
    }
    if (limit) svg.append(svgEl('text', { x: L + 4, y: y(limit.value) - 3, class: 'label' }, limit.label));
    const cross = svgEl('line', { y1: T, y2: H - B, stroke: 'var(--ink2)', visibility: 'hidden' });
    svg.append(cross);
    const tip = el('div', { class: 'tip' });
    tip.hidden = true;

    const show = t => {
      let text = null;
      if (t != null && t >= start && t <= now) {
        const p = series.find(s => s.t === t);
        text = `min ${t}: ${p && p.y != null ? p.y.toFixed(digits) : 'no reading'}`;
      } else if (t != null && forecast && t > now && t <= end) {
        const p = forecast.reduce((a, b) => (Math.abs(b.h - (t - now)) < Math.abs(a.h - (t - now)) ? b : a));
        text = `forecast +${p.h} min: ${p.ct.toFixed(digits)} ± ${p.band.toFixed(1)}`;
      }
      tip.hidden = text == null;
      cross.setAttribute('visibility', text == null ? 'hidden' : 'visible');
      if (text == null) return;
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
      set(Math.round(start + ((((e.clientX - box.left) / box.width) * W - L) / (W - L - R)) * (end - start)));
    });
    svg.addEventListener('pointerleave', () => set(null));
    svg.addEventListener('keydown', e => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      set(Math.min(end, Math.max(start, (hover.get(id) ?? now) + step)));
    });
    svg.addEventListener('blur', () => { if (svg.isConnected) set(null); });
    card.append(svg, tip);
    show(hover.get(id));
    return card;
  }

  // Swap in fresh charts without dropping keyboard focus.
  function replaceCharts(container, charts) {
    const focused = document.activeElement?.closest?.('[data-chart]')?.dataset.chart;
    container.replaceChildren(...charts);
    if (focused) container.querySelector(`[data-chart="${focused}"] svg`)?.focus({ preventScroll: true });
  }

  root.HeatViews = { LEVEL, fmt, el, badge, keyedList, runway, section, chart, replaceCharts };
})(this);
