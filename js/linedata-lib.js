/* P&ID Designer — linedata-lib.js: PID.LineDataLib (operating, vacuum, test, insulation, tracing and heat-treatment data
 * of a line; no DOM; ROADMAP A3). Everything is stored on the pipe, in pipe.props, in barg, °C and mm:
 *   opP, opT              operating pressure and temperature
 *   designP, designT, designTmin   design conditions (shown in Properties ▸ Piping class)
 *   designPmin            lowest design pressure; below 0 = vacuum, -1.013 = full vacuum
 *   testP, testMedium     test pressure; 'H' hydrostatic, 'P' pneumatic, 'S' initial service
 *   insulation, insThk    insulation code (free text) and thickness
 *   tracing, traceT       'ST' steam, 'ET' electric, 'HW' hot water, 'SJ' steam jacket; temperature to hold
 *   pwht                  '' not stated, 'Y' required, 'N' not required
 * A line is often drawn in several pieces. A value that a piece does not have comes from the other pieces of its line.
 */
(function (PID) {
  'use strict';

  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = v => (v === null || v === undefined || v === '' || typeof v === 'boolean' ? null : isFinite(+v) ? +v : null);
  const str = v => (v === null || v === undefined ? '' : String(v));
  const r1 = v => Math.round(v * 10) / 10;
  const FULL_VACUUM = -1.013;

  /** q: unit quantity of PID.ProcCalc.Units; pick: which value counts when the pieces of a line differ. */
  const FIELDS = [
    { key: 'opP', label: 'Operating pressure', q: 'pressure', pick: 'max' }, { key: 'opT', label: 'Operating temperature', q: 'temp', pick: 'max' },
    { key: 'designP', label: 'Design pressure', q: 'pressure', pick: 'max' }, { key: 'designT', label: 'Design temperature', q: 'temp', pick: 'max' },
    { key: 'designTmin', label: 'Minimum design temperature', q: 'temp', pick: 'min' }, { key: 'designPmin', label: 'Minimum design pressure', q: 'pressure', pick: 'min' },
    { key: 'testP', label: 'Test pressure', q: 'pressure', pick: 'max' }, { key: 'testMedium', label: 'Test medium', options: [['H', 'Hydrostatic'], ['P', 'Pneumatic'], ['S', 'Initial service']] },
    { key: 'insThk', label: 'Insulation thickness', q: 'diameter', pick: 'max' },
    { key: 'tracing', label: 'Heat tracing', options: [['ST', 'Steam'], ['ET', 'Electric'], ['HW', 'Hot water'], ['SJ', 'Steam jacket']] },
    { key: 'traceT', label: 'Tracing temperature', q: 'temp', pick: 'max' }, { key: 'pwht', label: 'Heat treatment (PWHT)', options: [['Y', 'Required'], ['N', 'Not required']] },
  ];
  const BY_KEY = Object.fromEntries(FIELDS.map(f => [f.key, f]));
  const LABELS = Object.fromEntries(FIELDS.map(f => [f.key, f.label]));

  /* ---------------------------------------------- reading values ------------------------------------------- */

  const WORDS = {
    testMedium: [['H', /^(h|hydro\w*|water)$/], ['P', /^(p|pneu\w*|air|nitrogen|gas)$/], ['S', /^(s|(initial )?service( test)?)$/]],
    tracing: [['SJ', /^(sj|(steam )?jacket(ed)?)$/], ['ST', /^(st|steam( traced?)?)$/], ['ET', /^(et|eht|electric(al)?( traced?)?)$/], ['HW', /^(hw|hot water)$/]],
    pwht: [['Y', /^(y|yes|true|required|needed)$/], ['N', /^(n|no|false|none|not (required|needed))$/]],
  };
  /** A value for a field from a number or a text with a unit ('150 psig', '80 °C', 'full vacuum', 'steam').
   *  -> the stored value, '' for an emptied field, or null when it cannot be read. */
  function parse(key, v) {
    const f = BY_KEY[key];
    if (!f) return null;
    if (v === true || v === false) v = v ? 'yes' : 'no';
    const t = str(v).trim().toLowerCase().replace(/\s+/g, ' ');
    if (!t || t === 'none' && key === 'tracing') return '';
    if (f.options) { const hit = WORDS[key].find(w => w[1].test(t)); return hit ? hit[0] : null; }
    if (key === 'designPmin' && /^(fv|full vacuum|vacuum|yes)$/.test(t)) return FULL_VACUUM;
    const m = /^([-+−]?\d+(?:[.,]\d+)?)\s*(.*)$/.exec(t);
    if (!m) return null;
    const x = parseFloat(m[1].replace('−', '-').replace(',', '.')), u = m[2].replace(/[\s.()]/g, '');
    const from = {
      pressure: { '': 1, bar: 1, barg: 1, kpa: 0.01, kpag: 0.01, mpa: 10, mpag: 10, psi: 1 / 14.5038, psig: 1 / 14.5038 },
      temp: { '': 1, c: 1, '°c': 1, degc: 1, f: 0, '°f': 0, degf: 0 },
      diameter: { '': 1, mm: 1, cm: 10, in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4 },
    }[f.q];
    let out;
    if (f.q === 'pressure' && (u === 'bara' || u === 'psia')) out = (u === 'bara' ? x : x / 14.5038) - 1.01325;
    else if (!Object.prototype.hasOwnProperty.call(from, u)) return null;
    else out = from[u] === 0 ? (x - 32) / 1.8 : x * from[u];
    return Math.round(out * 1000) / 1000;
  }
  /** Turn texts such as '10 barg' in a pipe's props into numbers. What cannot be read stays as it is. */
  function normalize(props) {
    for (const f of FIELDS) {
      if (!(f.key in props)) continue;
      const v = props[f.key];
      if (typeof v === 'number' ? isFinite(v) && f.q : v === null || v === '') continue;
      const p = parse(f.key, v);
      if (p !== null) props[f.key] = p;
    }
    return props;
  }

  /** The fields of one pipe: numbers or null, codes or ''. */
  function read(pipe) {
    const p = (pipe && pipe.props) || {}, o = {};
    for (const f of FIELDS) o[f.key] = f.options ? (f.options.some(x => x[0] === p[f.key]) ? p[f.key] : '') : num(p[f.key]);
    o.insulation = str(p.insulation).trim();
    return o;
  }
  const empty = v => v === null || v === '';
  /** The governing data of the pieces of a line (highest pressure and temperature, lowest minimum, first code). */
  function merge(pieces) {
    const list = pieces.map(read), o = {};
    for (const k of Object.keys(LABELS).concat('insulation')) {
      const vals = list.map(x => x[k]).filter(v => !empty(v)), f = BY_KEY[k];
      o[k] = !vals.length ? (f && f.q ? null : '') : f && f.pick ? Math[f.pick](...vals) : k === 'pwht' && vals.includes('Y') ? 'Y' : vals[0];
    }
    return o;
  }
  /** A piece's own data, completed from the other pieces of its line. */
  function effective(pipe, pieces) {
    const own = read(pipe), all = merge(pieces && pieces.length ? pieces : [pipe]);
    for (const k of Object.keys(own)) if (empty(own[k])) own[k] = all[k];
    return own;
  }

  /* ---------------------------------------------- test pressure -------------------------------------------- */

  /**
   * Least test pressure (barg) for design data x in class cls, ASME B31.3:
   *   hydrostatic §345.4.2: 1.5·P·S_T/S (S_T, S = allowable stress at test and design temperature; 1 without a table);
   *   pneumatic §345.5.4: 1.1·P, at most 1.33·P;
   *   vacuum §345.2.4: 1.5 × the outside pressure difference, at least 1.05 barg.
   * -> {P, max, ratio, vacuum} or null (no design pressure, or an initial service test).
   */
  function requiredTest(x, cls) {
    if (x.testMedium === 'S') return null;
    const L = PID.SpecLib, air = x.testMedium === 'P';
    let ratio = 1;
    if (!air && L && cls && cls.stress && cls.stress.length) {
      const s0 = L.interp(cls.stress, 38), s = L.interp(cls.stress, isNum(x.designT) ? Math.max(38, x.designT) : 38);
      if (s0 && s) ratio = Math.max(1, s0 / s);
    }
    const pos = isNum(x.designP) && x.designP > 0 ? (air ? 1.1 : 1.5) * x.designP * ratio : null;
    const vac = isNum(x.designPmin) && x.designPmin < 0 ? Math.max(1.05, 1.5 * -x.designPmin) : null;
    if (pos === null && vac === null) return null;
    const P = Math.max(pos || 0, vac || 0);
    return { P, max: air && pos !== null ? Math.max(1.33 * x.designP, P) : null, ratio, vacuum: (vac || 0) > (pos || 0) };
  }

  /** Check a line's data. -> [{key, group: 'design' | 'test' | 'heat', sev, text}] */
  function check(x, cls) {
    const out = [], add = (group, key, sev, text) => out.push({ group, key, sev, text });
    const P = x.designP, T = x.designT, L = PID.SpecLib;
    if (isNum(x.opP) && isNum(P) && x.opP > P) add('design', 'opP', 'error', `Operating pressure ${x.opP} barg is above the design pressure ${P} barg`);
    if (isNum(x.opT) && isNum(T) && x.opT > T) add('design', 'opT', 'error', `Operating temperature ${x.opT} °C is above the design temperature ${T} °C`);
    if (isNum(x.opT) && isNum(x.designTmin) && x.opT < x.designTmin) add('design', 'opTmin', 'error', `Operating temperature ${x.opT} °C is below the minimum design temperature ${x.designTmin} °C`);
    if (isNum(x.opP) && x.opP < 0 && x.designPmin === null) add('design', 'vacuum', 'warning', `Operates under vacuum (${x.opP} barg) but has no minimum design pressure`);
    if (isNum(x.opP) && isNum(x.designPmin) && x.opP < x.designPmin) add('design', 'opPmin', 'error', `Operating pressure ${x.opP} barg is below the minimum design pressure ${x.designPmin} barg`);
    if (isNum(x.testP)) {
      const need = requiredTest(x, cls);
      if (need && x.testP < need.P - 0.05) {
        add('test', 'low', 'warning', `Test pressure ${x.testP} barg is below the ${r1(need.P)} barg that B31.3 asks for (${need.vacuum ? 'vacuum line' : x.testMedium === 'P' ? '1.1 × design' : `1.5 × design${need.ratio > 1.005 ? ` × ${need.ratio.toFixed(2)} for the temperature` : ''}`})`);
      }
      if (need && need.max !== null && x.testP > need.max + 0.05) add('test', 'air', 'warning', `Pneumatic test pressure ${x.testP} barg is above 1.33 × design (${r1(need.max)} barg)`);
      const fl = L && cls ? L.flangeAllowable(cls, 38) : null;
      if (fl && x.testP > Math.ceil(1.5 * fl)) add('test', 'flange', 'warning', `Test pressure ${x.testP} barg is above the ${Math.ceil(1.5 * fl)} barg test limit of class ${L.flangeClass(cls.rating)} flanges (B16.5: 1.5 × the rating at 38 °C)`);
    }
    if (x.testMedium === 'S' && ((isNum(P) && P > 10.35) || (isNum(T) && T > 186) || (isNum(x.designTmin) && x.designTmin < -29))) {
      add('test', 'service', 'warning', 'An initial service test is only for Category D fluid service (up to 10.35 barg, -29 to 186 °C)');
    }
    if (x.tracing && isNum(x.traceT) && isNum(T) && x.traceT > T) add('heat', 'traceT', 'error', `Tracing holds ${x.traceT} °C, above the design temperature ${T} °C`);
    const bare = !x.insulation || /^(n|no|none|-|0|nil)$/i.test(x.insulation);
    if (x.tracing && x.tracing !== 'SJ' && bare && !(x.insThk > 0)) add('heat', 'bare', 'warning', 'The line is heat traced but has no insulation');
    if (!x.tracing && isNum(x.traceT)) add('heat', 'noTracing', 'info', `A tracing temperature (${x.traceT} °C) is given but no kind of tracing`);
    return out;
  }

  PID.LineDataLib = { FIELDS, BY_KEY, LABELS, FULL_VACUUM, parse, normalize, read, merge, effective, requiredTest, check };
})(window.PID);
