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

/* ---------- flange ratings, ASME B16.5 ---------- */
test('flange rating: published points, interpolation and cold service', () => {
  const g = (group, rating, T) => L.flangeAllowable({ group, rating }, T);
  assert.equal(g('1.1', '150#', 38), 19.6);
  assert.equal(g('1.1', 'Class 600', 300), 79.6);
  near(g('1.1', '300#', 225), (43.8 + 41.9) / 2, 1e-9, 'midway 200-250 °C');
  near(g('2.2', '300#', 204.444), 515 / 14.5038, 1e-4, '515 psig at 400 °F');
  assert.equal(g('2.3', '150#', 100), 13.3);
  assert.equal(g('2.3', '150#', -100), 15.9);
  assert.equal(g('1.1', '150#', 500), null);
  assert.equal(g('', '150#', 38), null);
  assert.equal(g('1.1', 'PN16', 38), null);
});

test('flange class is read only from B16.5 rating texts', () => {
  for (const [t, v] of [['150#', '150'], ['Class 300', '300'], ['CL600', '600'], ['150 lb', '150'], ['PN10', null], ['1500#', null], ['Clamp 10 bar', null], ['', null]])
    assert.equal(L.flangeClass(t), v, t);
});

test('starter classes stay within B16.5; 316L flanges with 316 limits do not', () => {
  for (const c of L.STARTERS) assert.deepEqual(plain(L.flangeExcess(c)), [], c.code);
  const bad = L.flangeExcess(L.normalizeClass({ ...plain(L.starter('S1')), group: '2.3' }));
  assert.ok(bad.length > 0);
  assert.equal(bad[0].allow, 15.9);
});

test('checkDesign falls back to the flange rating when the class table is missing or too high', () => {
  const none = L.normalizeClass({ code: 'N', rating: '150#', group: '1.1' });
  assert.deepEqual(plain(L.checkDesign(none, { P: 13, T: 200 })), []);
  assert.deepEqual(plain(L.checkDesign(none, { P: 16, T: 200 }).map(x => [x.key, x.allow])), [['flange', 13.8]]);
  const high = L.normalizeClass({ code: 'H', rating: '150#', group: '1.1', pt: [[0, 40], [300, 40]] });
  assert.deepEqual(plain(L.checkDesign(high, { P: 30, T: 100 }).map(x => x.key)), ['flange']);
});

test('316/316L starters use the conservative published stress row, over their whole temperature range', () => {
  const S1 = L.starter('S1');
  const w = L.wallCheck(S1, C.sizeByNps(4), { P: 10, T: 204 });
  near(w.S, 15.5 * 6.89476, 1e-3, '15.5 ksi at 400 °F');
  near(w.t, 1 * 114.3 / (2 * (106.9 + 0.4)), 1e-9, 't');
  for (const c of L.STARTERS.filter(x => x.stress.length)) for (const T of [c.tMin, c.tMax]) assert.ok(L.interp(c.stress, T) > 0, `${c.code} at ${T} °C`);
});
