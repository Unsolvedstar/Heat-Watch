// QR codes for pairing links: byte mode, error correction level M, versions 1 to 10 (up to 213 bytes).
(function (root) {
  'use strict';
  const EC_BYTES = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26]; // per block, by version
  const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

  const rawBytes = v => {
    let bits = (16 * v + 128) * v + 64;
    if (v >= 2) {
      const n = Math.floor(v / 7) + 2;
      bits -= (25 * n - 10) * n - 55 + (v >= 7 ? 36 : 0);
    }
    return Math.floor(bits / 8);
  };
  const dataBytes = v => rawBytes(v) - EC_BYTES[v - 1] * BLOCKS[v - 1];

  // Reed-Solomon over GF(256) with polynomial 0x11D.
  const multiply = (a, b) => {
    let out = 0;
    for (let i = 7; i >= 0; i--) {
      out = (out << 1) ^ ((out >>> 7) * 0x11d);
      if ((b >>> i) & 1) out ^= a;
    }
    return out;
  };
  function correction(data, length) {
    const divisor = [...Array(length - 1).fill(0), 1];
    for (let i = 0, power = 1; i < length; i++, power = multiply(power, 2)) {
      for (let j = 0; j < length; j++) divisor[j] = multiply(divisor[j], power) ^ (divisor[j + 1] ?? 0);
    }
    const rest = Array(length).fill(0);
    for (const byte of data) {
      const factor = byte ^ rest.shift();
      rest.push(0);
      divisor.forEach((d, i) => { rest[i] ^= multiply(d, factor); });
    }
    return rest;
  }

  function codewords(bytes, v) {
    const bits = [];
    const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
    put(4, 4);
    put(bytes.length, v < 10 ? 8 : 16);
    bytes.forEach(b => put(b, 8));
    const room = dataBytes(v) * 8;
    put(0, Math.min(4, room - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
    const data = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((n, b) => n * 2 + b, 0));

    // Split into blocks, the shorter ones first, and interleave them.
    const count = BLOCKS[v - 1], ec = EC_BYTES[v - 1], total = rawBytes(v);
    const short = count - (total % count), length = Math.floor(total / count) - ec;
    const blocks = [];
    for (let i = 0, at = 0; i < count; i++) {
      const part = data.slice(at, at += length + (i < short ? 0 : 1));
      blocks.push({ part, check: correction(part, ec) });
    }
    const out = [];
    for (let i = 0; i <= length; i++) for (const b of blocks) if (i < b.part.length) out.push(b.part[i]);
    for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.check[i]);
    return out;
  }

  const MASKS = [
    (x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3),
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2,
  ];

  // Returns rows of 0 and 1, dark = 1, without the quiet border.
  function encode(text) {
    const bytes = [...new TextEncoder().encode(text)];
    let v = 1;
    while (v <= 10 && bytes.length > dataBytes(v) - (v < 10 ? 2 : 3)) v++;
    if (v > 10) throw new Error('Too long for a QR code.');
    const size = v * 4 + 17;
    const grid = Array.from({ length: size }, () => Array(size).fill(0));
    const fixed = Array.from({ length: size }, () => Array(size).fill(false));
    const set = (x, y, dark) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      grid[y][x] = dark ? 1 : 0;
      fixed[y][x] = true;
    };
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
    }
    const centres = [];
    if (v > 1) {
      const n = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
      for (let p = size - 7; centres.length < n - 1; p -= step) centres.unshift(p);
      centres.unshift(6);
    }
    centres.forEach((cy, i) => centres.forEach((cx, j) => {
      const last = centres.length - 1;
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    const format = mask => {
      let rest = mask; // level M is 00
      for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
      const bits = ((mask << 10) | rest) ^ 0x5412, bit = i => (bits >>> i) & 1;
      for (let i = 0; i <= 5; i++) set(8, i, bit(i));
      set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
      set(8, size - 8, 1);
    };
    format(0);
    if (v >= 7) {
      let rest = v;
      for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
      const bits = (v << 12) | rest;
      for (let i = 0; i < 18; i++) {
        const a = size - 11 + (i % 3), b = Math.floor(i / 3);
        set(a, b, (bits >>> i) & 1);
        set(b, a, (bits >>> i) & 1);
      }
    }
    const words = codewords(bytes, v);
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        if (fixed[y][x]) continue;
        grid[y][x] = i < words.length * 8 ? (words[i >>> 3] >>> (7 - (i & 7))) & 1 : 0;
        i++;
      }
    }
    const flip = mask => grid.forEach((row, y) => row.forEach((_, x) => { if (!fixed[y][x] && MASKS[mask](x, y) === 0) row[x] ^= 1; }));
    let best = null;
    for (let mask = 0; mask < 8; mask++) {
      flip(mask);
      format(mask);
      const score = penalty(grid);
      if (!best || score < best.score) best = { mask, score };
      flip(mask); // undo
    }
    flip(best.mask);
    format(best.mask);
    return grid;
  }

  // The standard's measure of patterns that confuse scanners: long runs, blocks, false finders, imbalance.
  function penalty(grid) {
    const size = grid.length;
    let score = 0, dark = 0;
    const lines = [...grid, ...grid.map((_, x) => grid.map(row => row[x]))];
    for (const line of lines) {
      const text = line.join('');
      for (const run of text.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
      for (let i = 0; i + 11 <= size; i++) if (/^(10111010000|00001011101)$/.test(text.slice(i, i + 11))) score += 40;
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      dark += grid[y][x];
      if (x && y && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x - 1]) score += 3;
    }
    return score + 10 * Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size));
  }

  const api = { encode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HeatQr = api;
})(this);
