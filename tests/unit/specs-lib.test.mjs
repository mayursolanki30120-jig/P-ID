// PID.SpecLib (js/specs-lib.js): piping class normalising, P–T interpolation and design checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, near } from '../helpers/load.mjs';

const L = loadPID('js/specs-lib.js').SpecLib;
const plain = v => JSON.parse(JSON.stringify(v));
const A1 = L.starter('a1');

test('starter classes are complete, marked as examples and sorted by temperature', () => {
  assert.ok(L.STARTERS.length >= 5);
  const codes = new Set();
  for (const c of L.STARTERS) {
    assert.ok(c.code && c.name && c.rating && c.mat, c.code);
    assert.ok(!codes.has(c.code), `duplicate ${c.code}`); codes.add(c.code);
    assert.equal(c.starter, true);
    assert.match(c.notes, /replace with your company/i);
    for (let i = 1; i < c.pt.length; i++) assert.ok(c.pt[i][0] > c.pt[i - 1][0], `${c.code} P–T not ascending`);
    assert.equal(c.tMin, c.pt[0][0], `${c.code} tMin`);
    assert.equal(c.tMax, c.pt[c.pt.length - 1][0], `${c.code} tMax`);
    assert.deepEqual(plain(L.normalizeClass(c)), plain(c), `${c.code} is already normal`);
  }
});

test('allowable pressure interpolates linearly and is null outside the table', () => {
  assert.equal(L.allowable(A1, 38), 19.6);
  assert.equal(L.allowable(A1, 200), 13.8);
  near(L.allowable(A1, 175), (15.8 + 13.8) / 2, 1e-9, 'midway 150–200 °C');
  assert.equal(L.allowable(A1, 430), null);
  assert.equal(L.allowable(A1, -40), null);
  assert.equal(L.allowable(A1, null), null);
  assert.equal(L.allowable({ pt: [[-10, 10]] }, -10), 10);
});

test('checkDesign flags pressure above the rating at the design temperature', () => {
  assert.deepEqual(plain(L.checkDesign(A1, { P: 13, T: 200 })), []);
  const r = L.checkDesign(A1, { P: 14, T: 200 });
  assert.equal(r.length, 1);
  assert.equal(r[0].key, 'pressure');
  assert.equal(r[0].sev, 'error');
  assert.equal(r[0].allow, 13.8);
  // without a temperature the ambient (38 °C) rating is used
  assert.deepEqual(plain(L.checkDesign(A1, { P: 19 })), []);
  assert.equal(L.checkDesign(A1, { P: 20 })[0].key, 'pressure');
});

test('checkDesign flags temperatures outside the class range', () => {
  assert.deepEqual(plain(L.checkDesign(A1, { T: 450 }).map(x => x.key)), ['tmax']);
  assert.deepEqual(plain(L.checkDesign(A1, { T: 100, Tmin: -46 }).map(x => x.key)), ['tmin']);
  assert.deepEqual(plain(L.checkDesign(L.starter('S1'), { T: 20, Tmin: -100 }).map(x => x.key)), []);
  assert.deepEqual(plain(L.checkDesign({ code: 'X', pt: [] }, { P: 5 }).map(x => x.key)), ['noTable']);
});

test('normalizeClass cleans imported data', () => {
  const c = L.normalizeClass({ code: ' Z9 ', ca: '1.5', pt: [[200, 10], ['38', '16'], [100, null], { t: 150, p: 12 }], valves: { gate: 'GA-9', ball: '' } });
  assert.equal(c.code, 'Z9');
  assert.equal(c.ca, 1.5);
  assert.deepEqual(plain(c.pt), [[38, 16], [150, 12], [200, 10]]);
  assert.equal(c.tMin, 38);
  assert.equal(c.tMax, 200);
  assert.deepEqual(plain(c.valves), { gate: 'GA-9' });
  assert.equal(L.normalizeClass({ name: 'no code' }), null);
  assert.equal(L.normalizeClass('A1'), null);
});

test('normalizeSettings keeps the first of duplicate codes (case-insensitive)', () => {
  const s = L.normalizeSettings({ classes: [{ code: 'A1', name: 'first' }, { code: 'a1', name: 'second' }, null, { code: 'B1' }] });
  assert.deepEqual(plain(s.classes.map(c => c.name || c.code)), ['first', 'B1']);
  assert.deepEqual(plain(L.normalizeSettings(undefined)), { v: 1, classes: [] });
});

test('valve types and codes come from the library symbol', () => {
  assert.equal(L.valveType('valve.gate'), 'gate');
  assert.equal(L.valveType('valve.stopcheck'), 'check');
  assert.equal(L.valveType('equip.pump'), null);
  assert.equal(L.valveCode(A1, 'valve.ball'), 'BA-A1');
  assert.equal(L.valveCode(A1, 'valve.diaphragm'), '');
});

test('summary names the ambient rating and the temperature range', () => {
  assert.equal(L.summary(A1), 'A1 · Carbon steel 150# · max 19.6 barg @ 38 °C · -29…425 °C');
  assert.equal(L.find([A1], 'a1'), A1);
  assert.equal(L.find([A1], ''), null);
});
