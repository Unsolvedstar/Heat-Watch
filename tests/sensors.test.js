const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const M = require('../src/model.js');
const { AlertLog } = require('../src/alerts.js');
const { parseCoreTemp, Collector } = require('../src/ble.js');
const { parseCsv } = require('../src/data.js');
const { evaluate } = require('../scripts/validate.js');
const { unzip, numericRows, wetBulb } = require('../scripts/datasets.js');
const { Shift } = require('../server.js');

const view = bytes => new DataView(new Uint8Array(bytes).buffer);
const close = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);

test('CORE sensor: the vendor\'s sample packet, whose reading it rates poor', () => {
  const packet = [0x37, 0x19, 0x0f, 0xa4, 0x0d, 0x2f, 0x00, 0x11, 0x00, 0x27];
  assert.deepStrictEqual(parseCoreTemp(view(packet)), { core: null, skin: 34.92, hr: null, trusted: false });
  packet[7] = 0x23; // good quality, strap paired
  packet[8] = 88;
  assert.deepStrictEqual(parseCoreTemp(view(packet)), { core: 38.65, skin: 34.92, hr: 88, trusted: true });
});

test('CORE sensor: missing value, Fahrenheit and short packets', () => {
  assert.strictEqual(parseCoreTemp(view([0x00, 0xff, 0x7f])).core, null);
  close(parseCoreTemp(view([0x08, 0x04, 0x27])).core, 37.71, 0.01); // 99.88 F
  assert.deepStrictEqual(parseCoreTemp(view([0x11, 0x19, 0x0f])), { core: 38.65, skin: null, hr: null, trusted: true });
});

test('one sample carries both sensors, and a direct strap beats a relayed one', () => {
  const c = new Collector();
  c.addCore({ core: 37.9, skin: 35, hr: 70 });
  assert.deepStrictEqual(c.take('A'), { worker_id: 'A', hr_bpm: 70, core_sensor_c: 37.9, skin_temp_c: 35 });
  c.add({ hr: 120, rr: [500], contact: true });
  c.addCore({ core: 38.1, skin: null, hr: 70 });
  assert.deepStrictEqual(c.take('A'), { worker_id: 'A', hr_bpm: 120, core_sensor_c: 38.1, rr_ms: [500] });
  assert.strictEqual(c.take('A'), null);
});

test('a core sensor can raise the level but never lower it', () => {
  const level = extra => new M.Profiler().push({ t: 0, hr: 75, skin: 33, wbgt: 22, ...extra }).level;
  assert.strictEqual(level({}), 'normal');
  assert.strictEqual(level({ coreSensor: 38.1 }), 'caution');
  assert.strictEqual(level({ coreSensor: 38.6 }), 'critical');
  assert.strictEqual(new M.Profiler().push({ t: 0, coreSensor: 38.6 }).level, 'critical', 'even without heart rate');
  assert.strictEqual(new M.Profiler().push({ t: 0, coreSensor: 37 }).level, 'nodata');
  const hot = s => { const p = new M.Profiler(); let f; for (let t = 0; t < 180; t++) f = p.push({ t, hr: 158, skin: 36.5, ...s }); return f; };
  assert.strictEqual(hot({ coreSensor: 37 }).level, hot({}).level);
});

test('in a permanently hot place, each deterioration of the worker still alerts', () => {
  const p = new M.Profiler({ age: 30 }), log = new AlertLog();
  let t = 0;
  const work = (minutes, hr, skin) => {
    for (let i = 0; i < minutes; i++, t++) log.update('A', p.push({ t, hr, skin, wb: 24, db: 39, wbgt: 27 }));
    return p.assess(t - 1);
  };
  assert.strictEqual(work(20, 80, 33).envOnly, true);
  assert.deepStrictEqual(log.items.map(a => a.level), ['high']);
  assert.strictEqual(work(150, 160, 36.5).envOnly, false);
  const recovered = work(150, 75, 33);
  assert.deepStrictEqual([recovered.level, recovered.envOnly], ['high', true], 'the place still keeps them High');
  const before = log.items.filter(a => a.level === 'critical').length;
  assert.strictEqual(before, 1);
  work(150, 162, 36.5);
  assert.strictEqual(log.items.filter(a => a.level === 'critical').length, 2, 'second episode alerts again');
});

test('live samples accept a core sensor', () => {
  let now = 1e6;
  const shift = new Shift({ now: () => now });
  shift.addSample({ worker_id: 'A', hr_bpm: 80, core_sensor_c: 38.7 });
  now += 60000;
  shift.advance();
  const f = shift.workers.get('A').frames.at(-1);
  assert.deepStrictEqual([f.level, f.coreSensor], ['critical', 38.7]);
});

test('study core temperature never reaches the model', () => {
  const [w] = parseCsv('worker_id,minute,hr_bpm,core_temp_c,person\nA,0,75,39.4,P1');
  assert.strictEqual(w.person, 'P1');
  assert.notStrictEqual(new M.Profiler(w.profile).push(w.samples[0]).level, 'critical');
});

test('validation separates hot people from hot places', () => {
  const rows = ['worker_id,minute,hr_bpm,db_c,core_temp_c'];
  for (let t = 0; t < 30; t++) rows.push(`A,${t},70,40,37`);
  const r = evaluate(parseCsv(rows.join('\n')));
  assert.strictEqual(r.falseAlarmsAny, 1);
  assert.strictEqual(r.falseAlarms, 0);
  const lost = rows.map((row, i) => (i > 10 ? row.replace(',70,', ',,') : row));
  assert.strictEqual(evaluate(parseCsv(lost.join('\n'))).falseAlarms, 0, 'lost signal is not a body alert');
});

test('dataset reader: zip, cells and wet bulb', () => {
  const xml = '<row r="1"><c r="A1" s="2"><v>5</v></c><c r="B1" t="s"><v>3</v></c><c r="C1"/><c r="D1"><f>1+1</f><v>2</v></c><c r="AA1"><v>9999</v></c></row>';
  const data = zlib.deflateRawSync(Buffer.from(xml)), name = Buffer.from('s.xml');
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  const [row] = numericRows(unzip(Buffer.concat([local, name, data, central, name, end]), 's.xml'));
  assert.deepStrictEqual([row[0], row[1], row[3], row[26]], [5, undefined, 2, undefined]);
  close(wetBulb(20, 50), 13.7, 0.1); // Stull's worked example
});
