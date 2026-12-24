// Drawings for buttons, levels and the worker's phone. Drawn here so that they look the same on every phone and need no
// font and no web site. All on a grid of 24 by 24.
(function (root) {
  'use strict';
  const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  const LINES = {
    lamp: 'M12 2.5v2M4.6 5.6L6 7M19.4 5.6L18 7M2.5 13h2M19.5 13h2M12 8a5 5 0 0 1 3 9v1.5H9V17a5 5 0 0 1 3-9zM10 21.5h4',
    screen: 'M3 5h18v11.5H3zM8.5 20.5h7M12 16.5v4M6 11h2.7l1.5-3.2 2.8 5.6 1.4-2.4H18',
    people: `${circle(9, 7.5, 3.5)}M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M15.8 4.3a3.5 3.5 0 0 1 0 6.4M17.8 14.4c2.2.8 3.7 2.8 3.7 5.6`,
    place: 'M3.5 20.5V12a8.5 8.5 0 0 1 17 0v8.5M1.5 20.5h21M8.5 20.5V14a3.5 3.5 0 0 1 7 0v6.5',
    bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.7 2.3H4.3zM10 21.5h4',
    helmet: 'M4.5 16v-1a7.5 7.5 0 0 1 15 0v1M2.5 16h19v2.8h-19zM9.7 7.9V5h4.6v2.9M9.7 5v6.2M14.3 5v6.2',
    shifts: 'M8 4.5H5.5V21h13V4.5H16M8 3h8v3.5H8zM8.7 11.5h6.6M8.7 15.5h4.6',
    trend: 'M4 4v16h16.5M7.5 15.5l3.7-4.7 3 2.6 5-7',
    record: 'M6 3h8l4.5 4.5V21H6zM14 3v4.5h4.5M8.6 14.6h1.7l1.3-3 2 4.8 1.2-1.8h1.3',
    setup: `M4 7h8.8M17.2 7H20M4 12h2.8M11.2 12H20M4 17h10.8M19.2 17h.8${circle(15, 7, 2.2)}${circle(9, 12, 2.2)}${circle(17, 17, 2.2)}`,
    info: `${circle(12, 12, 9)}M12 11.2v5.3M12 7.6v.1`,
    more: `${circle(5, 12, 1)}${circle(12, 12, 1)}${circle(19, 12, 1)}`,
    sound: 'M4 9.5v5h3.5L12 19V5L7.5 9.5zM15.5 9a4.6 4.6 0 0 1 0 6M18.3 6.4a8.6 8.6 0 0 1 0 11.2',
    mute: 'M4 9.5v5h3.5L12 19V5L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5',
    back: 'M19.5 12h-15M11 5.5L4.5 12l6.5 6.5',
    history: 'M4 12a8 8 0 1 0 2.6-5.9M4 3.5v5h5M12 7.8v4.7l3.2 1.9',
    person: `${circle(12, 8, 4)}M4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5`,
    check: 'M5 12.7l4.6 4.6L19 7.5',
    plus: 'M12 5v14M5 12h14',
    close: 'M6 6l12 12M18 6L6 18',
    phone: 'M8 2.5h8A1.5 1.5 0 0 1 17.5 4v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5zM10.8 18.6h2.4',
    print: 'M7 9V3.5h10V9M7 17H4V9h16v8h-3M7 14h10v6.5H7z',
    download: 'M12 3.5V15M7 10.7l5 4.8 5-4.8M5 20h14',
    thermometer: 'M9.8 13.6V5.2a2.2 2.2 0 0 1 4.4 0v8.4a4.4 4.4 0 1 1-4.4 0zM12 9v8.3',
    drop: 'M12 3.2c3.6 4.3 6.2 7.5 6.2 10.8a6.2 6.2 0 0 1-12.4 0c0-3.3 2.6-6.5 6.2-10.8z',
    clock: `${circle(12, 12, 9)}M12 6.8v5.6l3.6 2.1`,
    battery: 'M2.5 7.5h16v9h-16zM21.5 10.5v3',
    signal: 'M4.5 19.5v-3M9.5 19.5v-7M14.5 19.5v-11M19.5 19.5v-15',
    nosignal: 'M4.5 19.5v-3M9.5 19.5v-6M14.5 19.5v-4M19.5 12.5v-8M3 3.5l17.5 17.5',
    cool: 'M12 2.8v18.4M4 7.4l16 9.2M20 7.4L4 16.6M9.4 4.4L12 7l2.6-2.6M9.4 19.6L12 17l2.6 2.6M4.2 11l3.5-1-1-3.5M19.8 13l-3.5 1 1 3.5M4.2 13l3.5 1-1 3.5M19.8 11l-3.5-1 1-3.5',
    ask: 'M4 4.5h16v12h-7.5L8 20.5v-4H4zM10 8.9a2.1 2.1 0 1 1 3.1 1.8c-.7.4-1.1.8-1.1 1.5M12 14.1v.1',
    signoff: 'M13.5 4H19v16h-5.5M4 12h11M11 8l4 4-4 4',
    unwell: `${circle(12, 12, 9)}M8.3 16.6c.9-1.6 2.2-2.3 3.7-2.3s2.8.7 3.7 2.3M9 9.4v.2M15 9.4v.2`,
    heart: 'M12 20.5C8 17.7 3.4 13.7 3.4 9.3A4.7 4.7 0 0 1 12 6.7a4.7 4.7 0 0 1 8.6 2.6c0 4.4-4.6 8.4-8.6 11.2z',
    globe: `${circle(12, 12, 9)}M3 12h18M12 3c2.7 2.7 3.6 5.8 3.6 9s-.9 6.3-3.6 9c-2.7-2.7-3.6-5.8-3.6-9s.9-6.3 3.6-9z`,
    key: `${circle(8, 12, 4)}M12 12h9.5v3.5M17.5 12v3`,
    disk: 'M4 4h13l3 3v13H4zM8 4v5h7.5V4M7 20v-7h10v7',
    power: 'M12 3v8.5M7.2 6.3a8 8 0 1 0 9.6 0',
    wifi: 'M2.8 9.2a14 14 0 0 1 18.4 0M6.2 12.8a9 9 0 0 1 11.6 0M9.4 16.2a4.2 4.2 0 0 1 5.2 0M12 19.6v.1',
    search: `${circle(10.5, 10.5, 6.5)}M15.4 15.4l5.1 5.1`,
    edit: 'M4 20l1-4.6L15.4 5 19 8.6 8.6 19z',
    cards: 'M3.5 6.5h12v14h-12zM8.5 6.5v-3h12v14h-5M6.5 11h6M6.5 14.5h6',
    shield: 'M12 3l7.5 2.8v5.7c0 4.4-3 7.8-7.5 9.5-4.5-1.7-7.5-5.1-7.5-9.5V5.8zM8.4 12l2.6 2.6 4.6-5',
    // For the worker: what to do, as a picture. Always shown with the words.
    hand: 'M7.8 13V6.6a1.4 1.4 0 0 1 2.8 0V11M10.6 11V4.4a1.4 1.4 0 0 1 2.8 0V11M13.4 11V5.4a1.4 1.4 0 0 1 2.8 0v6M16.2 11.5V8a1.4 1.4 0 0 1 2.8 0v6.5c0 4-2.5 7-6.3 7-2.8 0-4.5-1.1-5.9-3.6l-2.9-5a1.5 1.5 0 0 1 2.5-1.6L7.8 13',
    leave: `${circle(8.3, 4.6, 1.9)}M8 8.6l3.2 1 2.6 3 2.7.6M8 8.6l-2.6 2.6-.6 3M8 8.6l-.4 5.2 3.2 3L11.4 21M7.6 13.8L6.2 17.6 3 20M15.5 3.5h6v17h-4`,
    strap: `${circle(12, 3.9, 2.2)}M4.6 20.5v-8.3a4 4 0 0 1 4-4h6.8a4 4 0 0 1 4 4v8.3M8 11.5v10M16 11.5v10M8 11.3h8v3.3H8zM11 12.95h2`,
    wet: 'M2.5 15h19v5h-19zM6 17.5h3.5M14.5 17.5H18M8 3.8c1.6 2 2.5 3.3 2.5 4.6a2.5 2.5 0 0 1-5 0C5.5 7.1 6.4 5.8 8 3.8zM16 3.8c1.6 2 2.5 3.3 2.5 4.6a2.5 2.5 0 0 1-5 0c0-1.3.9-2.6 2.5-4.6z',
    drink: 'M6 3.5h12l-1.6 17.5H7.6zM6.7 10.2c1.8-1.4 3.5-1.4 5.3 0s3.5 1.4 5.3 0',
    tell: 'M4 4.5h16v12h-7.5L8 20.5v-4H4zM8 8.7h8M8 12.3h5',
    sit: `${circle(9, 4.6, 2)}M9 8v6.2h5.4L16 20M9 10.5l4.3 1.6M5.5 8.5v9h7M5.5 17.5V21M12.5 17.5V21`,
    bluetooth: 'M6.8 7.6l10.4 8.6L12 20.6V3.4l5.2 4.4L6.8 16.4',
    sleep: 'M19.8 14.4A8.3 8.3 0 1 1 10.2 4a6.6 6.6 0 0 0 9.6 10.4zM14.5 4.5h4.6l-4.6 5h4.6',
  };

  // A level is told by its shape and its mark as well as by its colour, for people who cannot tell the colours apart.
  const LEVELS = {
    critical: ['M7.7 1.8h8.6l5.9 5.9v8.6l-5.9 5.9H7.7l-5.9-5.9V7.7z', 'M8.3 8.3l7.4 7.4M15.7 8.3l-7.4 7.4'],
    high: ['M12 2.6l10.2 18.2H1.8z', 'M12 9v5.4M12 17.6v.1'],
    nodata: [circle(12, 12, 10.6), 'M9.1 9.4a2.9 2.9 0 1 1 4.3 2.5c-.9.6-1.4 1.1-1.4 2.1M12 17.2v.1'],
    caution: ['M12 1.6L22.4 12 12 22.4 1.6 12z', 'M12 7.2v5.6M12 16.3v.1'],
    normal: [circle(12, 12, 9.6), 'M7.6 12.4l3 3 5.8-6.2'],
    off: [circle(12, 12, 9.6), 'M8.3 12h7.4'],
  };

  const svg = (name, paths) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    n.setAttribute('viewBox', '0 0 24 24');
    n.setAttribute('class', name);
    n.setAttribute('aria-hidden', 'true');
    for (const [d, part] of paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      if (part) p.setAttribute('class', part);
      n.append(p);
    }
    return n;
  };
  const icon = name => svg('icon', [[LINES[name]]]);
  const lamp = level => svg(`lamp-icon lvl-${level}`, [[LEVELS[level][0], 'shape'], [LEVELS[level][1], 'mark']]);

  // Puts the drawing in front of the words of every element that asks for one: <button data-icon="print">.
  function fill(where = document) {
    for (const n of where.querySelectorAll('[data-icon]')) {
      n.prepend(icon(n.dataset.icon));
      n.removeAttribute('data-icon');
    }
  }

  root.HeatIcons = { icon, lamp, fill, LINES };
})(this);
