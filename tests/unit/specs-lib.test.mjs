// PID.SpecLib (js/specs-lib.js): piping class normalising, P–T interpolation and design checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, near } from '../helpers/load.mjs';

const PIDX = loadPID('js/procdata-lib.js', 'js/specs-lib.js');
const L = PIDX.SpecLib, C = PIDX.ProcCalc;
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

/* ---------- wall thickness, ASME B31.3 §304.1.2 eq. (3a) ---------- */
test('wall thickness: 6" A106 B at 500 psig / 500 °F gives t = 0.0867 in (hand calculation in US units)', () => {
  // t = P·D / 2(SE + PY) = 500 × 6.625 / (2 × (18 900 + 0.4 × 500)) = 0.08671 in; S(500 °F) = 18.9 ksi
  const cls = L.normalizeClass({ code: 'T', sch: '40', ca: 0, stress: L.STRESS_CS });
  const w = L.wallCheck(cls, C.sizeByNps(6), { P: 500 / 14.5038, T: 260 });
  near(w.t / 25.4, 0.08671, 0.003, 't in inches');
  near(w.S, 130.3, 1e-9, 'S at 260 °C');
  assert.equal(w.ok, true);
});

test('wall thickness: 4" Sch 40 in A1 at 20 barg needs 2.66 mm nominal', () => {
  // t = 2 × 114.3 / (2 × (137.9 + 0.8)) = 0.8241; + 1.5 CA = 2.3241; / 0.875 = 2.6561 mm < 6.02 mm
  const w = L.wallCheck(A1, C.sizeByNps(4), { P: 20, T: 38 });
  near(w.t, 0.8241, 1e-3, 't');
  near(w.tc, 2.3241, 1e-3, 't + c');
  near(w.tNom, 2.6561, 1e-3, 'nominal');
  assert.equal(w.have, 6.02);
  assert.equal(w.ok, true);
  assert.equal(w.thick, false);
});

test('wall thickness: a thin schedule with corrosion allowance fails, and unknowns are not guessed', () => {
  const thin = L.normalizeClass({ code: 'X', sch: '10S', ca: 3, stress: L.STRESS_CS });
  const w = L.wallCheck(thin, C.sizeByNps(24), { P: 19, T: 38 });
  // t = 1.9 × 610 / (2 × (137.9 + 0.76)) = 4.18; + 3 = 7.18; / 0.875 = 8.20 mm > 6.35 mm
  near(w.tNom, 8.20, 0.01, 'nominal');
  assert.equal(w.ok, false);
  assert.equal(L.wallCheck(L.starter('P1'), C.sizeByNps(2), { P: 5 }).ok, null, 'no stresses for PVC');
  assert.equal(L.wallCheck(L.normalizeClass({ code: 'Y', sch: '30', stress: L.STRESS_CS }), C.sizeByNps(4), { P: 5 }).ok, null, 'unknown schedule');
  assert.equal(L.wallCheck(A1, C.sizeByNps(4), { T: 100 }).ok, null, 'no pressure');
  assert.equal(L.wallCheck(A1, C.sizeByNps(4), { P: 5, T: 500 }).ok, null, 'above 482 °C');
});
