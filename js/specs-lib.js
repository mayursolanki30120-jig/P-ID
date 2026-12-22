/* P&ID Designer — specs-lib.js: PID.SpecLib (piping class database, pure logic; ROADMAP A1)
 *
 * A piping class (a "spec") says what a line is built from: pressure rating, material, corrosion allowance, end
 * connections, schedule, the pressure–temperature limits and which valve to use for each valve type.
 * Lines refer to a class by its code in pipe.props.spec (the same field the line-number builder, DEXPI export and
 * line list already use). The project's classes live in doc.settings.specs = {v: 1, classes: [class]}; picking a
 * starter class on a line copies it into the project, so a drawing never changes when the starter list does.
 *
 * class = { code, name, rating, material, mat ('CS' | 'SS' | 'PE' | … = PID.ProcCalc.MATERIALS key, for roughness),
 *   sch, ca (corrosion allowance, mm), ends, service, tMin, tMax (°C), pt: [[T °C, P barg], …] ascending in T,
 *   valves: {gate, globe, ball, check, butterfly, plug, needle, diaphragm, knifegate, …: valve code}, notes, starter }
 *
 * The starter classes are TYPICAL EXAMPLES so a project can start at once. Their limits are rounded typical values,
 * not a standard's table: replace them with your company's piping classes before using the results.
 * Units inside: barg, °C, mm. No DOM; never mutates a document.
 */
(function (PID) {
  'use strict';

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isNum = v => typeof v === 'number' && isFinite(v);
  const str = v => (v === null || v === undefined ? '' : String(v));
  const num = v => (v === null || v === undefined || v === '' ? null : isFinite(+v) ? +v : null);
  const norm = code => str(code).trim().toUpperCase();

  const EXAMPLE_NOTE = 'Starter example with typical, rounded limits — replace with your company piping class.';

  /** Valve types a class can name a valve for, and the library symbols of each type. */
  const VALVE_TYPES = {
    gate: { name: 'Gate', symbols: ['valve.gate'] },
    globe: { name: 'Globe', symbols: ['valve.globe', 'valve.angle'] },
    ball: { name: 'Ball', symbols: ['valve.ball'] },
    check: { name: 'Check', symbols: ['valve.check', 'valve.stopcheck', 'valve.foot'] },
    butterfly: { name: 'Butterfly', symbols: ['valve.butterfly'] },
    plug: { name: 'Plug', symbols: ['valve.plug'] },
    needle: { name: 'Needle', symbols: ['valve.needle', 'valve.gauge'] },
    diaphragm: { name: 'Diaphragm', symbols: ['valve.diaphragm'] },
    knifegate: { name: 'Knife gate', symbols: ['valve.knifegate'] },
  };
  const TYPE_OF_SYMBOL = {};
  for (const k in VALVE_TYPES) for (const s of VALVE_TYPES[k].symbols) TYPE_OF_SYMBOL[s] = k;

  /* Allowable stress S (MPa) against temperature (°C) for the wall-thickness check: TYPICAL values after ASME B31.3
   * Table A-1 (seamless A106 Gr. B; A312 TP316). Check them against the edition your project uses. */
  const STRESS_CS = [[-29, 137.9], [38, 137.9], [204, 137.9], [260, 130.3], [316, 119.3], [343, 117.2], [371, 113.8], [399, 89.6], [427, 74.5]];
  const STRESS_316 = [[-196, 137.9], [38, 137.9], [149, 137.9], [204, 133.1], [260, 124.1], [316, 117.2], [343, 114.5], [371, 112.4], [399, 111.0], [427, 109.6]];

  const codes = (cls, types) => types.reduce((o, t) => (o[t] = `${t.slice(0, 2).toUpperCase()}-${cls}`, o), {});

  const STARTERS = [
    {
      code: 'A1', name: 'Carbon steel 150#', rating: '150#', material: 'Carbon steel (pipe A106 Gr. B)', mat: 'CS', sch: '40', ca: 1.5, stress: STRESS_CS,
      ends: 'RF flanged ≥ 2", socket weld < 2"', service: 'General process, water, air, steam to 10 barg', tMin: -29, tMax: 425,
      pt: [[-29, 19.6], [38, 19.6], [100, 17.7], [150, 15.8], [200, 13.8], [250, 12.1], [300, 10.2], [350, 8.4], [400, 6.5], [425, 5.5]],
      valves: codes('A1', ['gate', 'globe', 'ball', 'check', 'butterfly', 'plug', 'needle']),
    },
    {
      code: 'B1', name: 'Carbon steel 300#', rating: '300#', material: 'Carbon steel (pipe A106 Gr. B)', mat: 'CS', sch: '80', ca: 3, stress: STRESS_CS,
      ends: 'RF flanged ≥ 2", socket weld < 2"', service: 'Higher-pressure process, pump discharges, steam', tMin: -29, tMax: 425,
      pt: [[-29, 51.0], [38, 51.0], [100, 46.6], [150, 45.1], [200, 43.8], [250, 41.9], [300, 39.8], [350, 37.6], [400, 34.7], [425, 28.8]],
      valves: codes('B1', ['gate', 'globe', 'ball', 'check', 'plug', 'needle']),
    },
    {
      code: 'S1', name: 'Stainless 316 150#', rating: '150#', material: 'Stainless steel 316/316L dual certified (pipe A312)', mat: 'SS', sch: '10S', ca: 0, stress: STRESS_316,
      ends: 'RF flanged ≥ 2", butt weld', service: 'Corrosive or clean process, solvents, low temperature', tMin: -196, tMax: 400,
      pt: [[-196, 19.0], [38, 19.0], [100, 16.2], [150, 14.8], [200, 13.7], [250, 12.1], [300, 10.2], [350, 8.4], [400, 6.5]],
      valves: codes('S1', ['gate', 'globe', 'ball', 'check', 'butterfly', 'needle', 'diaphragm']),
    },
    {
      code: 'S3', name: 'Stainless 316 300#', rating: '300#', material: 'Stainless steel 316/316L dual certified (pipe A312)', mat: 'SS', sch: '40', ca: 0, stress: STRESS_316,
      ends: 'RF flanged, butt weld', service: 'Corrosive service at higher pressure', tMin: -196, tMax: 400,
      pt: [[-196, 49.6], [38, 49.6], [100, 42.2], [150, 38.5], [200, 35.7], [250, 33.4], [300, 31.6], [350, 30.3], [400, 29.4]],
      valves: codes('S3', ['gate', 'globe', 'ball', 'check', 'needle']),
    },
    {
      code: 'P1', name: 'PVC-U PN10', rating: 'PN10', material: 'PVC-U, solvent cemented', mat: 'PE', sch: '', ca: 0,
      ends: 'Solvent cement, flanged at equipment', service: 'Water treatment, dilute acids and alkalis', tMin: 0, tMax: 45,
      pt: [[0, 10], [20, 10], [30, 8], [40, 6.3], [45, 5]],
      valves: codes('P1', ['ball', 'check', 'butterfly', 'diaphragm']),
    },
    {
      code: 'H1', name: 'Hygienic 316L tube', rating: 'Clamp 10 bar', material: 'Stainless steel 316L tube, Ra ≤ 0.8 µm', mat: 'SS', sch: '', ca: 0,
      ends: 'Tri-clamp / orbital weld', service: 'Pharma, food, WFI, clean steam', tMin: -10, tMax: 150,
      pt: [[-10, 10], [150, 10]],
      valves: codes('H1', ['diaphragm', 'ball', 'butterfly', 'check']),
    },
  ].map(c => Object.assign(c, { stress: c.stress || [], E: 1, millTol: 12.5, notes: EXAMPLE_NOTE, starter: true }));

  /* ---------------------------------------------- normalising ----------------------------------------------- */

  /** [[T, v]] rows from arrays or {t, <key>} objects: numeric, v ≥ 0, ascending in T. */
  const table = (rows, key) => (Array.isArray(rows) ? rows : [])
    .map(r => (Array.isArray(r) ? [num(r[0]), num(r[1])] : isObj(r) ? [num(r.t), num(r[key])] : [null, null]))
    .filter(r => isNum(r[0]) && isNum(r[1]) && r[1] >= 0)
    .sort((a, b) => a[0] - b[0]);
  const inRange = (v, lo, hi, dflt) => (isNum(v) && v >= lo && v <= hi ? v : dflt);

  /** A complete, clean class object from any input (imported files, older drawings). null when it has no code. */
  function normalizeClass(c) {
    if (!isObj(c)) return null;
    const code = str(c.code).trim();
    if (!code) return null;
    const pt = table(c.pt, 'p');
    const stress = table(c.stress, 's').filter(r => r[1] > 0);
    const valves = {};
    if (isObj(c.valves)) for (const k in c.valves) { const v = str(c.valves[k]).trim(); if (v) valves[k] = v; }
    const tMin = num(c.tMin), tMax = num(c.tMax);
    return {
      code, name: str(c.name).trim(), rating: str(c.rating).trim(), material: str(c.material).trim(), mat: str(c.mat).trim(),
      sch: str(c.sch).trim(), ca: num(c.ca), ends: str(c.ends).trim(), service: str(c.service).trim(),
      tMin: tMin !== null ? tMin : (pt.length ? pt[0][0] : null), tMax: tMax !== null ? tMax : (pt.length ? pt[pt.length - 1][0] : null),
      pt, valves, notes: str(c.notes).trim(), starter: !!c.starter,
      stress, E: inRange(num(c.E), 0.5, 1, 1), millTol: inRange(num(c.millTol), 0, 25, 12.5),
    };
  }

  /** Clean doc.settings.specs value: {v: 1, classes} with unique codes (first wins). */
  function normalizeSettings(s) {
    const out = { v: 1, classes: [] };
    const seen = new Set();
    for (const raw of (isObj(s) && Array.isArray(s.classes) ? s.classes : [])) {
      const c = normalizeClass(raw);
      if (!c || seen.has(norm(c.code))) continue;
      seen.add(norm(c.code));
      out.classes.push(c);
    }
    return out;
  }

  /* ---------------------------------------------- lookup ---------------------------------------------------- */

  const starter = code => STARTERS.find(c => norm(c.code) === norm(code)) || null;
  /** Class `code` from a list of project classes (case-insensitive), or null. */
  const find = (classes, code) => (norm(code) ? (classes || []).find(c => norm(c.code) === norm(code)) || null : null);

  /** Allowable pressure (barg) at temperature T (°C) by linear interpolation; null outside the table / no table. */
  function allowable(cls, T) { return interp(cls && cls.pt, T); }
  /** Linear interpolation in [[T, v]]; null outside the table. */
  function interp(pt, T) {
    if (!Array.isArray(pt) || !pt.length || !isNum(T)) return null;
    if (T < pt[0][0] - 1e-9 || T > pt[pt.length - 1][0] + 1e-9) return null;
    if (pt.length === 1) return pt[0][1];
    for (let i = 1; i < pt.length; i++) {
      const [t0, p0] = pt[i - 1], [t1, p1] = pt[i];
      if (T <= t1 + 1e-9) return t1 === t0 ? Math.min(p0, p1) : p0 + (p1 - p0) * (T - t0) / (t1 - t0);
    }
    return pt[pt.length - 1][1];
  }

  /** Maximum allowable pressure over the whole table (barg) and its temperature. */
  function maxRating(cls) {
    if (!cls || !cls.pt || !cls.pt.length) return null;
    // highest pressure; on a tie the temperature nearest 38 °C (the usual ambient rating)
    const better = (r, b) => r[1] > b.p + 1e-9 || (Math.abs(r[1] - b.p) <= 1e-9 && Math.abs(r[0] - 38) < Math.abs(b.t - 38));
    return cls.pt.reduce((b, r) => (!b || better(r, b) ? { p: r[1], t: r[0] } : b), null);
  }

  /**
   * Check design conditions against a class. design = {P (barg), T (°C), Tmin (°C)}.
   * -> [{key: 'pressure' | 'tmax' | 'tmin' | 'noTable', sev: 'error' | 'warning', allow?, text}]
   */
  function checkDesign(cls, design) {
    const out = [];
    if (!cls || !isObj(design)) return out;
    const P = num(design.P), T = num(design.T), Tmin = num(design.Tmin);
    if (isNum(T) && isNum(cls.tMax) && T > cls.tMax + 1e-9) {
      out.push({ key: 'tmax', sev: 'error', text: `Design temperature ${T} °C is above the ${cls.tMax} °C limit of class ${cls.code}` });
    }
    const low = isNum(Tmin) ? Tmin : T;
    if (isNum(low) && isNum(cls.tMin) && low < cls.tMin - 1e-9) {
      out.push({ key: 'tmin', sev: 'error', text: `${isNum(Tmin) ? 'Minimum design' : 'Design'} temperature ${low} °C is below the ${cls.tMin} °C limit of class ${cls.code}` });
    }
    if (isNum(P)) {
      if (!cls.pt || !cls.pt.length) out.push({ key: 'noTable', sev: 'warning', text: `Class ${cls.code} has no pressure–temperature limits to check against` });
      else {
        const at = isNum(T) ? T : 38;
        const allow = allowable(cls, at);
        if (allow !== null && P > allow + 1e-9) {
          out.push({ key: 'pressure', sev: 'error', allow, text: `Design pressure ${P} barg exceeds the ${round(allow)} barg allowed by class ${cls.code} at ${at} °C` });
        }
      }
    }
    return out;
  }
  const round = v => Math.round(v * 10) / 10;

  /**
   * Pipe wall thickness for internal pressure, ASME B31.3 §304.1.2 eq. (3a): t = P·D / (2·(S·E·W + P·Y)),
   * plus corrosion allowance c, divided by (1 − mill tolerance) to give the least nominal wall. W = 1 and Y = 0.4
   * (metallic pipe below 482 °C, t < D/6).
   * size = PID.ProcCalc size row {od, walls, nps}; design = {P barg, T °C}.
   * -> {ok, reason?, t, tc, tNom, have, sch, S, E, P, D, thick} (mm, MPa), or {ok: null, reason} when it cannot check.
   */
  function wallCheck(cls, size, design) {
    const C = PID.ProcCalc;
    const P = num(design && design.P), T = num(design && design.T);
    if (!cls || !size || !isNum(size.od)) return { ok: null, reason: 'no size' };
    if (!isNum(P) || P <= 0) return { ok: null, reason: 'no design pressure' };
    if (!cls.stress || !cls.stress.length) return { ok: null, reason: `class ${cls.code} has no allowable stresses` };
    const Tc = isNum(T) ? T : 38;
    if (Tc > 482) return { ok: null, reason: 'above 482 °C the simplified Y coefficient does not apply' };
    const S = interp(cls.stress, Tc);
    if (S === null) return { ok: null, reason: `${Tc} °C is outside the stress table of class ${cls.code}` };
    const sch = str(cls.sch).trim().toUpperCase();
    const i = C && C.SCHEDULES ? C.SCHEDULES.indexOf(sch) : -1;
    if (i < 0 || !isNum(size.walls && size.walls[i])) return { ok: null, reason: sch ? `schedule ${cls.sch} is not in the pipe table` : `class ${cls.code} has no schedule` };
    const Pm = P / 10, D = size.od, E = isNum(cls.E) ? cls.E : 1, W = 1, Y = 0.4;
    const t = Pm * D / (2 * (S * E * W + Pm * Y));
    const c = isNum(cls.ca) ? cls.ca : 0;
    const tc = t + c;
    const mt = (isNum(cls.millTol) ? cls.millTol : 12.5) / 100;
    const tNom = tc / (1 - mt);
    const have = size.walls[i];
    return { ok: have + 1e-9 >= tNom, t, tc, tNom, have, sch: cls.sch, S, E, P: Pm, D, c, millTol: mt * 100, thick: t >= D / 6, nps: size.nps };
  }

  /** Valve type of a library symbol ('gate', 'ball' …) or null. */
  const valveType = symbolId => TYPE_OF_SYMBOL[symbolId] || null;
  /** The class's valve code for a symbol, or ''. */
  function valveCode(cls, symbolId) {
    const t = valveType(symbolId);
    return (cls && t && cls.valves && cls.valves[t]) || '';
  }

  /** One-line summary, e.g. 'A1 · Carbon steel 150# · max 19.6 barg @ 38 °C · −29…425 °C'. */
  function summary(cls) {
    if (!cls) return '';
    const m = maxRating(cls);
    const range = isNum(cls.tMin) && isNum(cls.tMax) ? `${cls.tMin}…${cls.tMax} °C` : '';
    return [cls.code, cls.name, m ? `max ${round(m.p)} barg @ ${m.t} °C` : '', range].filter(Boolean).join(' · ');
  }

  PID.SpecLib = {
    STARTERS, VALVE_TYPES, EXAMPLE_NOTE,
    normalizeClass, normalizeSettings, starter, find, norm, allowable, interp, maxRating, checkDesign, wallCheck, valveType, valveCode, summary,
    STRESS_CS, STRESS_316,
  };
})(window.PID);
