// What the phone says, and its translations.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { WORDS, say, problem } = require('../src/words.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('every phrase the phone uses is in the list, and every phrase in the list is used', () => {
  const code = read('src/phone.js'), page = read('phone.html');
  const quoted = [...code.matchAll(/'([a-z]+(?:\.\w+)?)'/g)].map(m => m[1]);
  const used = new Set([...quoted, ...[...page.matchAll(/data-say="([^"]+)"/g)].map(m => m[1])]);
  for (const what of [...code.match(/const DO = \{.*\}/)[0].matchAll(/(\w+):/g)].map(m => m[1])) used.add(`${what}.title`).add(`${what}.text`);
  const asked = [...code.matchAll(/\bt\('([^']+)'/g)].map(m => m[1]).concat([...page.matchAll(/data-say="([^"]+)"/g)].map(m => m[1]));
  assert.deepStrictEqual(asked.filter(k => !Object.hasOwn(WORDS, k)), [], 'asked for, but not in the list');
  assert.deepStrictEqual(Object.keys(WORDS).filter(k => !used.has(k)), [], 'in the list, but never used');
});

test('the gaps in a phrase are filled in, whatever they are filled with', () => {
  assert.strictEqual(say(null, 'mate.title', { who: 'T. $& {who} Mokoena' }), 'T. $& {who} Mokoena needs help');
  assert.strictEqual(say(null, 'cooling', { min: 0 }), 'Cooling break, 0 min. Wait until your supervisor says you may go back.');
  assert.strictEqual(say({ 'mate.title': 'ZZ {who}' }, 'mate.title', { who: 'A' }), 'ZZ A');
  assert.strictEqual(say({ 'mate.title': 'ZZ {who}' }, 'high.title'), 'Stop and cool down', 'not filled in: English');
  // Each gap in the English really is given by the phone.
  const code = read('src/phone.js');
  for (const [key, text] of Object.entries(WORDS)) for (const [, gap] of text.matchAll(/\{(\w+)\}/g)) assert.match(code, new RegExp(`\\b${gap}\\b`), `${key}: ${gap}`);
});

test('a translation that would lose a name or a number is refused', () => {
  assert.strictEqual(problem('mate.title', 'ZZ {who} zz'), null);
  assert.strictEqual(problem('mate.title', ''), null, 'back to English');
  assert.strictEqual(problem('high.title', 'ZZ'), null);
  assert.match(problem('mate.title', 'ZZ'), /it must contain \{who\}/);
  assert.match(problem('mate.title', 'ZZ {wie}'), /it must contain \{who\}/);
  assert.match(problem('mate.title', 'ZZ {who'), /it must contain \{who\}/);
  assert.match(problem('days', '{day} {most}'), /it must contain \{day\} \{done\} \{most\}/);
  assert.match(problem('high.title', 'ZZ {who}'), /nothing in \{ \}/);
  assert.match(problem('high.title', 'Z'.repeat(301)), /at most 300/);
  assert.match(problem('high.title', 5), /at most 300/);
  for (const key of ['nonsense', '__proto__', 'constructor', undefined]) assert.match(problem(key, 'ZZ'), /not in the list/);
});
