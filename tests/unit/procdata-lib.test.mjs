// Golden-value tests for PID.ProcCalc (js/procdata-lib.js).
// Expected values come from published worked examples or from independent hand calculation (noted per test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, near } from '../helpers/load.mjs';

const C = loadPID('js/procdata-lib.js').ProcCalc;

test('module exports the calculation API', () => {
  for (const k of ['friction', 'hydraulics', 'sizeLine', 'pump', 'controlValve', 'reliefValve', 'lmtd', 'sideDuty', 'parseSize', 'pipeID', 'properties', 'matchFluid'])
    assert.equal(typeof C[k], 'function', k);
});

/* ---------- pipe dimensions (ASME B36.10) ---------- */
test('pipe ID: 4" Sch 40 = 102.26 mm, 2" Sch 80 = 49.22 mm', () => {
  near(C.pipeID(C.sizeByNps(4), '40'), 102.26, 1e-4, '4" S40');
  near(C.pipeID(C.sizeByNps(2), '80'), 49.22, 1e-4, '2" S80');
});

test('parseSize understands inch, fraction, DN, NPS and mm forms', () => {
  assert.equal(C.parseSize('4"').dn, 100);
  assert.equal(C.parseSize('2-1/2"').dn, 65);
  assert.equal(C.parseSize('1 1/2 in').dn, 40);
  assert.equal(C.parseSize('DN80').npsNum, 3);
  assert.equal(C.parseSize('NPS 6').dn, 150);
  assert.equal(C.parseSize('150 mm').npsNum, 6);
  assert.equal(C.parseSize('20', 'US').npsNum, 20);
  assert.equal(C.parseSize('20').dn, 20);
  assert.equal(C.parseSize(''), null);
});

/* ---------- friction factor ---------- */
test('friction: laminar is exactly 64/Re', () => {
  assert.equal(C.friction(1000, 0.001), 0.064);
});

test('friction: Colebrook matches the Moody chart (Re 1e5, e/D 1e-4 → 0.0185; smooth Re 1e6 → 0.0116)', () => {
  near(C.friction(1e5, 1e-4), 0.0185, 0.01, 'rough');
  near(C.friction(1e6, 0), 0.01165, 0.01, 'smooth');
});

test('friction is continuous across the transition zone', () => {
  const a = C.friction(1999.999, 1e-4), b = C.friction(2000.001, 1e-4);
  assert.ok(Math.abs(a - b) < 1e-4);
  assert.equal(C.friction(0, 0), null);
});

/* ---------- line hydraulics (hand calc) ---------- */
test('hydraulics: 50 m³/h water in 102.26 mm ID → v 1.69 m/s, turbulent', () => {
  const h = C.hydraulics(50 * 998.2, 998.2, 1.0, 102.26, 0.045, 100);
  const v = 50 / 3600 / (Math.PI * 0.10226 ** 2 / 4);
  near(h.v, v, 1e-6, 'v');
  near(h.Re, 998.2 * v * 0.10226 / 0.001, 1e-6, 'Re');
  assert.equal(h.regime, 'turbulent');
  // Darcy-Weisbach with the returned f: dp over 100 m equals dp100
  near(h.dp, h.f * 100 / 0.10226 * 998.2 * v * v / 2 / 1e5, 1e-6, 'dp');
  near(h.dp, h.dp100, 1e-9, 'dp100');
});

test('sizeLine recommends the smallest size within the limits', () => {
  const r = C.sizeLine({ m: 50 * 998.2, rho: 998.2, mu: 1, Pa: 2, service: 'pumpDischarge', phase: 'L' }, { sch: '40' });
  const lim = r.limits;
  assert.ok(r.recommended.h.v <= lim.vmax && r.recommended.h.dp100 <= lim.dpMax + 1e-9);
  const i = r.candidates.indexOf(r.recommended);
  const smaller = r.candidates[i - 1];
  assert.ok(smaller.h.v > lim.vmax || smaller.h.dp100 > lim.dpMax, 'next smaller size must fail a limit');
});

/* ---------- pump (hand calc) ---------- */
test('pump: head, NPSHa and power for a simple open-tank transfer', () => {
  // water, 36 m³/h; source 0 barg + 2 m liquid, 0.1 bar suction loss; destination 3 barg + 10 m, 0.5 bar discharge loss
  const rho = 1000, rg = rho * 9.80665 / 1e5;
  const r = C.pump({ m: 36000, rho, pv: 0.0234, Psrc: 0, zs: 2, dpS: 0.1, Pdst: 3, zd: 10, dpD: 0.5, eff: 0.7 });
  const Ps = 2 * rg - 0.1, Pd = 3 + 10 * rg + 0.5;
  near(r.Ps, Ps, 1e-9, 'Ps'); near(r.Pd, Pd, 1e-9, 'Pd');
  near(r.H, (Pd - Ps) / rg, 1e-9, 'H');
  near(r.npsha, (Ps + 1.01325 - 0.0234) / rg, 1e-9, 'NPSHa');
  near(r.Phyd, 36 * (Pd - Ps) / 36, 1e-9, 'Phyd kW');   // Q[m³/h]·Δp[bar]/36 = kW
  near(r.Pshaft, r.Phyd / 0.7, 1e-9, 'Pshaft');
  assert.ok(r.motor.kw >= r.Pshaft * r.motor.margin);
});

test('pump: flags NPSH margin below 1 m', () => {
  const r = C.pump({ m: 10000, rho: 1000, pv: 0.0234, Psrc: -0.5, zs: 0, dpS: 0.2, Pd: 3, npshr: 3 });
  assert.ok(r.warnings.some(w => w.key === 'npsh' && w.sev === 'error'));
});

test('motorFor picks the next standard motor with service margin', () => {
  assert.equal(C.motorFor(10).kw, 15);     // 10 × 1.25 = 12.5 → 15 kW
  assert.equal(C.motorFor(40).kw, 55);     // 40 × 1.15 = 46 → 55 kW
  assert.equal(C.motorFor(0), null);
});

/* ---------- control valve (IEC 60534 simplified) ---------- */
test('control valve, liquid: Kv = Q·√(SG/Δp) — 100 m³/h water at 1 bar → Kv 100, Cv 115.6', () => {
  const r = C.controlValve({ phase: 'L', m: 100 * 999.1, rho: 999.1, P1: 10, dp: 1, pv: 0.0234, pc: 220.6 });
  near(r.kv, 100, 1e-6, 'Kv'); near(r.cv, 115.6, 1e-6, 'Cv');
  assert.equal(r.choked, false);
  assert.ok(r.body && r.body.ratedCv >= r.cvMax);
});

test('control valve, liquid: detects choked flow / flashing', () => {
  const r = C.controlValve({ phase: 'L', m: 20000, rho: 958, P1: 1, dp: 1.9, pv: 1.0, pc: 220.6 });
  assert.ok(r.choked);
  assert.ok(r.warnings.some(w => w.key === 'choked'));
});

test('control valve, gas: matches the IEC gas equation by hand', () => {
  const inp = { phase: 'G', m: 5000, rho: 6.0, P1: 4, dp: 1, k: 1.4, style: 'globe' };
  const r = C.controlValve(inp);
  const P1 = 5.01325, x = 1 / P1, Y = 1 - x / (3 * 1 * 0.72);
  near(r.kv, 5000 / (27.3 * Y * Math.sqrt(x * P1 * 6.0)), 1e-9, 'Kv');
  assert.equal(r.choked, false);
});

/* ---------- relief valve (API 520 Part I) ---------- */
// set pressure chosen so that P1 = set·1.1 + atm = 670 kPa a (gauge overpressure basis used by the app)
const setFor = P1kPa => (P1kPa - 101.325) / 110;

test('relief valve, gas critical flow — API 520 Part I worked example: A ≈ 3 698 mm² (next orifice up: P)', () => {
  const r = C.reliefValve({ case: 'gas', W: 24270, set: setFor(670), over: 10, Pb: 0, T: 348 - 273.15, mw: 51, k: 1.11, z: 0.9, Kd: 0.975 });
  assert.equal(r.formula, 'critical');
  near(r.A, 3698, 0.01, 'A');
  assert.equal(r.orifice.letter, 'P');     // N = 2 800 mm² is too small, P = 4 116 mm²
});

test('relief valve, saturated steam — API 520 Part I worked example: A ≈ 1 100 mm² (KN applies above 10 339 kPa)', () => {
  const r = C.reliefValve({ case: 'steam', W: 69615, set: setFor(12236), over: 10, Kd: 0.975 });
  near(r.KN, 1.0115, 0.001, 'KN');
  near(r.A, 1100, 0.01, 'A');
});

test('relief valve, liquid (no viscosity correction at high Re) matches the API 520 liquid equation by hand', () => {
  const Q = 6814, G = 0.9, P1g = 1896;           // L/min, SG, kPa g (set 1724 + 10 %)
  const r = C.reliefValve({ case: 'liquid', W: Q * 60 / 1000 * G * 999.1, set: 17.24, over: 10, rho: G * 999.1, mu: 1e-6, Kd: 0.65 });
  near(r.A, 11.78 * Q / 0.65 * Math.sqrt(G / P1g), 0.002, 'A');
});

test('relief valve: oversize relief needs several T orifices', () => {
  const r = C.reliefValve({ case: 'gas', W: 500000, set: 2, mw: 29, k: 1.4, T: 20 });
  assert.ok(r.multiple >= 2);
  assert.equal(r.orifice.letter, 'T');
});

/* ---------- heat exchanger ---------- */
test('LMTD counter-current: 150→90 / 30→60 °C = 73.99 K', () => {
  const r = C.lmtd(150, 90, 30, 60);
  near(r.lmtd, 30 / Math.log(1.5), 1e-9, 'LMTD');
  assert.equal(r.cross, false);
  assert.equal(C.lmtd(100, 40, 30, 110).cross, true);
});

test('sideDuty: 3 600 kg/h water heated 10 K = 41.8 kW', () => {
  near(C.sideDuty(3600, 4.18, 20, 30), 41.8, 1e-9, 'Q');
  assert.equal(C.sideDuty(0, 4.18, 20, 30), null);
});

/* ---------- water properties ---------- */
test('water: Tsat(1.01325 bar a) ≈ 100 °C, Pv(100 °C) ≈ 1.013 bar, density at 20 °C ≈ 998', () => {
  near(C.waterTsat(1.01325), 100, 0.005, 'Tsat');
  near(C.waterPv(100), 1.01325, 0.01, 'Pv');
  near(C.waterRho(20), 998.2, 0.003, 'rho');
});

test('matchFluid: the most specific name wins over generic water / glycol', () => {
  assert.equal(C.matchFluid('Cooling water supply').id, 'cw');
  assert.equal(C.matchFluid('cooling tower water').id, 'cw');
  assert.equal(C.matchFluid('chilled water return').id, 'chw');
  assert.equal(C.matchFluid('sea water').id, 'seawater');
  assert.equal(C.matchFluid('glycol water').id, 'glycolwater');
  assert.equal(C.matchFluid('steam condensate').id, 'condensate');
  assert.equal(C.matchFluid('process water').id, 'water');
  assert.equal(C.matchFluid('98% sulphuric acid').id, 'h2so4');
  assert.equal(C.matchFluid('nitrogen').id, 'n2');
});

test('fmt keeps three significant figures and handles empties', () => {
  assert.equal(C.fmt(3.14159), '3.14');
  assert.equal(C.fmt(12345.6), '12\u2009346');   // thin-space thousands separator
  assert.equal(C.fmt(null), '—');
});
