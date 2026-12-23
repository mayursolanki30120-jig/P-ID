/* P&ID Designer — control & station templates (PID.Templates).
 *
 * Insertable "typicals": control loops (simple feedback, cascade, split-range, ratio, feed-forward, override /
 * selector) and stations (control valve station, pump station, PSV station, steam trap station, sample point).
 *
 * A template is a small kit drawn in a local frame: u runs along the process line (flow direction), v points to the
 * side the instruments sit on. The same kit is realised three ways:
 *   free       – dropped in empty space: everything incl. short lead lines with open ends (connect them afterwards)
 *   line       – dropped onto / asked for a pipe: the in-line items are inserted into that pipe (PID.Pipes.insertInline,
 *                tees and line numbers kept), the rest is placed beside it on the side with more room
 *   equipment  – asked for a vessel / reactor / exchanger / pump: the measuring instrument sits beside the equipment
 *                (connection line to its outline, like AutoDraw) and the final element goes on the matching connected
 *                line (outlet for level, vapour outlet for pressure, utility / jacket inlet for temperature)
 * Pump stations on an existing pump and PSV stations on a vessel are expressed as PID.AIEdit ops (strainer, check
 * valve, duty/standby, relief) so they get the same preview / one-undo-step behaviour as other chat edits.
 *
 * Everything is one undo step: palette / dialog insertions commit 'Template: <name>'; chat phrases ("add a cascade
 * control on R-201 temperature") become edit cards through PID.Chat.proposeEdit with the AIEdit op 'template'.
 *
 * UI: 'Templates' section in the palette (click = insert, drag onto a line / equipment / empty space, right-click =
 * options), Insert ▸ Control template… dialog (command templates.open), chat phrases.
 * API: list(), get(id), insert(id, opts), run(doc, spec), plan(id, opts) -> ops, parse(text, doc), thumbnail(id),
 *      openDialog(id?), paletteSection(helpers), searchSection(q, helpers), init()
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const MIME = 'application/x-pid-template';
  const SEC = 'Templates';
  const GRID = 10;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = s => str(s).toUpperCase().trim();
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const clean = v => Math.round(v * 100) / 100;
  const snapv = v => Math.round(v / GRID) * GRID;
  function safe(fn, fb) { try { return fn(); } catch (e) { console.error('[PID.Templates]', e); return fb; } }
  const appDoc = () => (PID.app && PID.app.doc) || null;

  if (UI && UI.registerIcon && !UI.hasIcon('template')) {
    UI.registerIcon('template', '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/>');
  }

  // a failure the user should read (shown on the edit card); AIEdit's own EditError class when available
  let EditErrorCtor = null;
  class TemplateError extends Error { constructor(m) { super(m); this.name = 'EditError'; } }
  const fail = msg => { throw new (EditErrorCtor || TemplateError)(msg); };

  /* ================================================================================================================
   * Catalogue
   * ============================================================================================================== */

  const VARS = {
    F: { name: 'Flow', word: 'flow', elem: 'elem.orifice', elemPort: 'tap', elemTag: 'FE', role: 'outlet' },
    T: { name: 'Temperature', word: 'temperature', elem: 'elem.thermowell', elemPort: 'conn', elemTag: 'TW', role: 'utilityIn' },
    P: { name: 'Pressure', word: 'pressure', elem: null, role: 'vapour' },
    L: { name: 'Level', word: 'level', elem: null, role: 'outlet' },
    A: { name: 'Analysis (pH, O₂ …)', word: 'analysis', elem: 'elem.analyzer.probe', elemPort: 'sig', elemTag: 'AE', role: 'outlet' },
  };
  const VAR_OPTS = Object.keys(VARS).map(k => [k, VARS[k].name]);
  const LOC_OPTS = [['panel', 'Main control panel'], ['dcs', 'DCS (shared display)'], ['field', 'Field mounted']];
  const FAIL_OPTS = [['FC', 'Fail closed (FC)'], ['FO', 'Fail open (FO)'], ['FL', 'Fail last / locked (FL)']];
  const BUBBLE = { panel: 'inst.panel', dcs: 'inst.dcs', field: 'inst.field' };

  const T = [
    {
      id: 'feedback', name: 'Simple feedback loop', group: 'Control loops', icon: 'FIC',
      description: 'Transmitter → controller → control valve on one line (flow, temperature, pressure, level or analysis).',
      keywords: 'feedback single loop pid controller simple basic', vars: 'FTPLA', defVar: 'F', loop: true,
    },
    {
      id: 'cascade', name: 'Cascade control', group: 'Control loops', icon: 'TIC',
      description: 'Master controller (e.g. reactor temperature) sets the set point of a slave flow loop on the utility line.',
      keywords: 'cascade master slave remote setpoint jacket', vars: 'TLP', defVar: 'T', loop: true,
    },
    {
      id: 'splitRange', name: 'Split-range control', group: 'Control loops', icon: 'PIC',
      description: 'One controller moves two valves in sequence (0–50 % / 50–100 %), e.g. gas in and vent, or heating and cooling.',
      keywords: 'split range two valves heating cooling nitrogen vent blanketing', vars: 'PT', defVar: 'P', loop: true,
    },
    {
      id: 'ratio', name: 'Ratio control', group: 'Control loops', icon: 'FY',
      description: 'The wild flow (FT) times a ratio (FY ×K) is the set point of the controlled flow loop.',
      keywords: 'ratio blending wild flow proportion mixing', vars: '', defVar: 'F', loop: true,
    },
    {
      id: 'feedforward', name: 'Feed-forward + feedback', group: 'Control loops', icon: 'TY',
      description: 'A disturbance (feed flow) is added (TY Σ) to the feedback controller output before it reaches the valve.',
      keywords: 'feed forward feedforward disturbance summer compensation', vars: 'TPL', defVar: 'T', loop: true,
    },
    {
      id: 'override', name: 'Override / selector', group: 'Control loops', icon: 'FY',
      description: 'Normal flow control with a pressure override; a low selector (<) passes the lower output to the valve.',
      keywords: 'override selector low select high select constraint limit', vars: '', defVar: 'F', loop: true,
    },
    {
      id: 'cvStation', name: 'Control valve station', group: 'Stations', icon: 'CV',
      description: 'Control valve with upstream / downstream block valves, a drain valve and a globe-valve bypass.',
      keywords: 'control valve station manifold bypass block valves drain', vars: '', station: true,
    },
    {
      id: 'pumpStation', name: 'Pump station (duty / standby)', group: 'Stations', icon: 'P',
      description: 'Two pumps with suction valves and strainers, check + block valves and pressure gauges on the discharge.',
      keywords: 'pump station duty standby spare parallel strainer check valve', vars: '', station: true,
    },
    {
      id: 'psvStation', name: 'PSV station', group: 'Stations', icon: 'PSV',
      description: 'Relief valve with a car-sealed-open isolation valve on the inlet and a discharge to flare or atmosphere.',
      keywords: 'psv relief safety valve station flare atmosphere overpressure', vars: '', station: true,
    },
    {
      id: 'trapStation', name: 'Steam trap station', group: 'Stations', icon: 'ST',
      description: 'Block valves, Y-strainer, steam trap and check valve with a bypass, for condensate lines.',
      keywords: 'steam trap station condensate strainer bypass', vars: '', station: true,
    },
    {
      id: 'samplePoint', name: 'Sample point', group: 'Stations', icon: 'SC',
      description: 'Root valve and needle valve on a branch with a sample connection.',
      keywords: 'sample point sampling connection needle valve', vars: '', station: true,
    },
  ];
  const byId = new Map(T.map(t => [t.id, t]));
  const get = id => byId.get(id) || null;

  /* ================================================================================================================
   * Frame / geometry helpers
   * ============================================================================================================== */

  const COMPASS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  const dirName = v => (Math.abs(v[0]) >= Math.abs(v[1]) ? (v[0] >= 0 ? 'E' : 'W') : (v[1] >= 0 ? 'S' : 'N'));
  const rotOfDir = d => ({ E: 0, S: 90, W: 180, N: 270 })[d] || 0;
  const rotVec = (v, deg) => { const a = deg * Math.PI / 180, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a)); return [v[0] * c - v[1] * s, v[0] * s + v[1] * c]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

  function makeFrame(O, U, S) {
    return {
      O, U, S,
      at(u, v) { return [clean(O[0] + u * U[0] + v * S[0]), clean(O[1] + u * U[1] + v * S[1])]; },
      vec(name) {
        const n = str(name || '+u');
        const sgn = n.charAt(0) === '-' ? -1 : 1;
        const b = n.slice(-1) === 'v' ? S : U;
        return [b[0] * sgn, b[1] * sgn];
      },
    };
  }

  function defOf(doc, sym) { return (doc && doc.symbolDef ? doc.symbolDef({ symbol: sym }) : null) || PID.Symbols.get(sym) || PID.Symbols.missing(sym); }
  function probePorts(def, sym, rot, flipY) {
    return PID.Symbols.portsWorld({ type: 'component', symbol: sym, x: 0, y: 0, rot, flipX: false, flipY: !!flipY, scale: 1, props: {} }, def);
  }
  const isBubble = def => !!def.instrument && def.w === def.h;

  /** rot / flipY of a kit component in frame F. */
  function orient(spec, def, F) {
    if (isBubble(def)) return { rot: 0, flipY: false };
    if (spec.face) {
      const want = dirName(F.vec(spec.face.dir));
      for (const fy of [false, true]) {
        for (const rot of [0, 90, 180, 270]) {
          const p = probePorts(def, spec.sym, rot, fy).find(q => q.id === spec.face.port);
          if (p && p.dir === want) return { rot, flipY: fy };
        }
      }
      return { rot: 0, flipY: false };
    }
    const along = F.vec(spec.along || '+u');
    const upv = F.vec(spec.up || '+v');
    const rot = rotOfDir(dirName(along));
    const lu = rotVec([0, -1], rot);
    return { rot, flipY: dot(lu, upv) < 0 };
  }

  /** World centre of a component so that its anchor lands on point P. */
  function centreFor(def, sym, o, anchor, P) {
    if (!anchor || anchor === 'center') return P;
    const ps = probePorts(def, sym, o.rot, o.flipY);
    let off = [0, 0];
    if (anchor === 'mid' && ps.length >= 2) off = [(ps[0].x + ps[1].x) / 2, (ps[0].y + ps[1].y) / 2];
    else { const p = ps.find(q => q.id === anchor); if (p) off = [p.x, p.y]; }
    return [clean(P[0] - off[0]), clean(P[1] - off[1])];
  }

  function bboxOfItem(doc, it) {
    return safe(() => (it.type === 'component' ? PID.Symbols.bboxWorld(it, defOf(doc, it.symbol)) : PID.Model.itemBBox(it, doc)), null);
  }
  const overlap = (a, b) => a && b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const grow = (b, m) => ({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m });
  const unionAll = boxes => { let u = null; for (const b of boxes) if (b) u = u ? PID.Geom.unionBox(u, b) : Object.assign({}, b); return u; };

  /** Obstacles of a doc for placement costs. */
  function obstacles(doc, ignore) {
    const ig = ignore || new Set();
    const comps = [], segs = [], misc = [];
    for (const it of doc.items) {
      if (ig.has(it.id)) continue;
      if (it.type === 'component') {
        const b = bboxOfItem(doc, it);
        if (b) comps.push(b);
        const L = safe(() => (PID.Model.componentLabel ? PID.Model.componentLabel(it, defOf(doc, it.symbol)) : null), null);
        if (L && L.box) misc.push(L.box);
      } else if (it.type === 'pipe') {
        const p = it.points || [];
        for (let i = 0; i < p.length - 1; i++) {
          segs.push({ x: Math.min(p[i][0], p[i + 1][0]) - 3, y: Math.min(p[i][1], p[i + 1][1]) - 3, w: Math.abs(p[i][0] - p[i + 1][0]) + 6, h: Math.abs(p[i][1] - p[i + 1][1]) + 6 });
        }
      } else {
        const b = bboxOfItem(doc, it);
        if (b) misc.push(b);
      }
    }
    let zones = [], frame = null;
    const L = safe(() => (PID.Sheet && PID.Sheet.layout ? PID.Sheet.layout(doc) : null), null);
    if (L) { frame = L.frame || null; for (const k of ['titleBlock', 'revisions', 'legend', 'header']) if (L[k]) zones.push(L[k]); }
    return { comps, segs, misc, zones, frame };
  }
  function costOf(ob, boxes, segBoxes) {
    let c = 0;
    for (const b of boxes) {
      const g = grow(b, 6);
      for (const o of ob.comps) if (overlap(g, o)) c += 100;
      for (const o of ob.misc) if (overlap(b, o)) c += 30;
      for (const o of ob.segs) if (overlap(b, o)) c += 25;
      for (const o of ob.zones) if (overlap(b, o)) c += 80;
      if (ob.frame && !(b.x >= ob.frame.x && b.y >= ob.frame.y && b.x + b.w <= ob.frame.x + ob.frame.w && b.y + b.h <= ob.frame.y + ob.frame.h)) c += 60;
    }
    for (const s of segBoxes || []) for (const o of ob.comps) if (overlap(s, o)) c += 20;
    return c;
  }

  /* ================================================================================================================
   * Kits (local frame).  comps: {k, sym | bubble:{fn, loop, loc}, at:[u,v] | {from:[k,port], du, dv}, anchor, along,
   * up, face, tag, desc, props}; chain: in-line keys on the main line in flow order; lines2: extra short lines
   * [{v, chain}] drawn with their own leads; links: {a, b, lt, arrow, via?} with ref = [k, port|'auto'] | {tee:[u,v],
   * dir} | {pt:[u,v]}; texts: {near:k, dx, dy, text, box}; sensor: key of the measuring transmitter (equipment mode).
   * ============================================================================================================== */

  function loopAlloc(doc) {
    const used = new Set();
    for (const it of doc.items) {
      if (it.type !== 'component') continue;
      const m = /-(\d{2,5})[A-Z]?$/.exec(str(it.tag));
      if (m) used.add(+m[1]);
      if (it.props && it.props.loop) used.add(+it.props.loop);
    }
    // other sheets of a multi-sheet project
    const sh = doc.data && doc.data.sheets;
    if (sh && Array.isArray(sh.list)) for (const s of sh.list) for (const it of (s && s.items) || []) {
      const m = /-(\d{2,5})[A-Z]?$/.exec(str(it.tag)); if (m) used.add(+m[1]);
    }
    let n = +(safe(() => doc.nextLoop && doc.nextLoop(), null)) || 101;
    return () => { while (used.has(n)) n++; used.add(n); return String(n++); };
  }
  function tagFree(doc, tag) { return !!tag && !(doc.findByTag && doc.findByTag(tag)); }

  function bubble(k, fn, loop, loc, at, extra) { return Object.assign({ k, bubble: { fn, loop, loc }, at }, extra || {}); }
  function cvComp(k, tag, at, fail) { return { k, sym: 'valve.control', at, anchor: 'mid', tag, props: { fail: fail || 'FC' } }; }

  function kitFeedback(o, L) {
    const v = VARS[o.variable] ? o.variable : 'F';
    const V = VARS[v];
    const n = L();
    const k = { comps: [], chain: [], links: [], texts: [], sensor: 'tx', measure: v };
    if (V.elem) {
      k.comps.push({ k: 'e', sym: V.elem, at: [-60, 0], anchor: 'mid', tag: `${V.elemTag}-${n}` });
      k.chain.push('e');
    }
    k.comps.push(cvComp('cv', `${v}V-${n}`, [60, 0], o.fail));
    k.chain.push('cv');
    k.comps.push(bubble('tx', v + 'T', n, 'field', [-60, 100]), bubble('ic', v + 'IC', n, o.loc, [60, 100]));
    if (V.elem) k.links.push({ a: ['tx', 'auto'], b: ['e', V.elemPort], lt: 'connection', meas: true });
    else if (v === 'P') k.links.push({ a: ['tx', 'auto'], b: { tee: [-60, 0], dir: '+v' }, lt: 'connection', meas: true });
    k.links.push({ a: ['tx', 'auto'], b: ['ic', 'auto'], lt: 'electric' }, { a: ['ic', 'auto'], b: ['cv', 'sig'], lt: 'electric' });
    k.dropElem = v !== 'F' ? 'e' : null;
    return k;
  }

  function kitCascade(o, L) {
    const v = VARS[o.variable] && o.variable !== 'F' ? o.variable : 'T';
    const m = L(), s = L();
    const k = { comps: [], chain: ['fe', 'cv'], links: [], texts: [], sensor: 'mtx', measure: v };
    k.comps.push(
      { k: 'fe', sym: 'elem.orifice', at: [-60, 0], anchor: 'mid', tag: `FE-${s}` },
      cvComp('cv', `FV-${s}`, [60, 0], o.fail),
      bubble('ft', 'FT', s, 'field', [-60, 100]), bubble('fic', 'FIC', s, o.loc, [60, 100]),
      bubble('mtx', v + 'T', m, 'field', [-60, 180]), bubble('mic', v + 'IC', m, o.loc, [60, 180]),
    );
    k.links.push(
      { a: ['ft', 'auto'], b: ['fe', 'tap'], lt: 'connection' },
      { a: ['ft', 'auto'], b: ['fic', 'auto'], lt: 'electric' },
      { a: ['fic', 'auto'], b: ['cv', 'sig'], lt: 'electric' },
      { a: ['mtx', 'auto'], b: ['mic', 'auto'], lt: 'electric' },
      { a: ['mic', 'auto'], b: ['fic', 'auto'], lt: 'electric' },
    );
    k.texts.push({ near: 'fic', dx: 14, dy: -36, text: 'RSP', size: 8, anchor: 'start' });
    return k;
  }

  function kitSplitRange(o, L) {
    const v = o.variable === 'T' ? 'T' : 'P';
    const n = L();
    const k = { comps: [], chain: ['cva'], links: [], texts: [], sensor: 'tx', measure: v, lines2: [{ v: 210, chain: ['cvb'] }] };
    k.comps.push(
      cvComp('cva', `${v}V-${n}A`, [0, 0], o.fail),
      { k: 'cvb', sym: 'valve.control', at: [0, 210], anchor: 'mid', up: '-v', tag: `${v}V-${n}B`, props: { fail: o.fail === 'FC' ? 'FO' : 'FC' } },
      bubble('tx', v + 'T', n, 'field', [-120, 110]), bubble('ic', v + 'IC', n, o.loc, [0, 110]),
    );
    if (v === 'P') k.links.push({ a: ['tx', 'auto'], b: { tee: [-120, 0], dir: '+v' }, lt: 'connection', meas: true });
    k.links.push(
      { a: ['tx', 'auto'], b: ['ic', 'auto'], lt: 'electric' },
      { a: ['ic', 'auto'], b: ['cva', 'sig'], lt: 'electric' },
      { a: ['ic', 'auto'], b: ['cvb', 'sig'], lt: 'electric' },
    );
    k.texts.push({ at: [10, 66], text: '0–50 %', size: 8, anchor: 'start' }, { at: [10, 152], text: '50–100 %', size: 8, anchor: 'start' });
    k.minLead = v === 'P' ? -180 : -80;
    return k;
  }

  function kitRatio(o, L) {
    const w = L(), c = L();
    const k = { comps: [], chain: ['fe', 'cv'], links: [], texts: [], sensor: null, measure: 'F', lines2: [{ v: 250, chain: ['few'], label: 'WILD FLOW' }] };
    k.comps.push(
      { k: 'fe', sym: 'elem.orifice', at: [-60, 0], anchor: 'mid', tag: `FE-${c}` },
      cvComp('cv', `FV-${c}`, [60, 0], o.fail),
      bubble('ft', 'FT', c, 'field', [-60, 100]), bubble('fic', 'FIC', c, o.loc, [60, 100]),
      { k: 'few', sym: 'elem.orifice', at: [-60, 250], anchor: 'mid', up: '-v', tag: `FE-${w}` },
      bubble('ftw', 'FT', w, 'field', [-60, 180]), bubble('fy', 'FY', w, o.loc, [60, 180]),
    );
    k.links.push(
      { a: ['ft', 'auto'], b: ['fe', 'tap'], lt: 'connection' },
      { a: ['ft', 'auto'], b: ['fic', 'auto'], lt: 'electric' },
      { a: ['fic', 'auto'], b: ['cv', 'sig'], lt: 'electric' },
      { a: ['ftw', 'auto'], b: ['few', 'tap'], lt: 'connection' },
      { a: ['ftw', 'auto'], b: ['fy', 'auto'], lt: 'electric' },
      { a: ['fy', 'auto'], b: ['fic', 'auto'], lt: 'electric' },
    );
    k.texts.push({ near: 'fy', dx: 30, dy: -30, text: '×K', size: 9, box: true, anchor: 'middle' }, { near: 'fic', dx: 14, dy: -36, text: 'RSP', size: 8, anchor: 'start' });
    return k;
  }

  function kitFeedforward(o, L) {
    const v = VARS[o.variable] && o.variable !== 'F' && o.variable !== 'A' ? o.variable : 'T';
    const fb = L(), ff = L();
    const k = { comps: [], chain: ['cv'], links: [], texts: [], sensor: 'tx', measure: v };
    k.comps.push(
      cvComp('cv', `${v}V-${fb}`, [60, 0], o.fail),
      bubble('sum', v + 'Y', fb, o.loc === 'field' ? 'panel' : o.loc, [60, 100]),
      bubble('ic', v + 'IC', fb, o.loc, [60, 180]),
      bubble('tx', v + 'T', fb, 'field', [-60, 180]),
      bubble('ft', 'FT', ff, 'field', [190, 100], { desc: 'FEED FLOW', showDesc: true }),
    );
    k.links.push(
      { a: ['tx', 'auto'], b: ['ic', 'auto'], lt: 'electric' },
      { a: ['ic', 'auto'], b: ['sum', 'auto'], lt: 'electric' },
      { a: ['ft', 'auto'], b: ['sum', 'auto'], lt: 'electric' },
      { a: ['sum', 'auto'], b: ['cv', 'sig'], lt: 'electric' },
    );
    k.texts.push({ near: 'sum', dx: -30, dy: -30, text: 'Σ', size: 10, box: true, anchor: 'middle' });
    return k;
  }

  function kitOverride(o, L) {
    const f = L(), p = L();
    const k = { comps: [], chain: ['fe', 'cv'], links: [], texts: [], sensor: null, measure: 'F' };
    k.comps.push(
      { k: 'fe', sym: 'elem.orifice', at: [-80, 0], anchor: 'mid', tag: `FE-${f}` },
      cvComp('cv', `FV-${f}`, [80, 0], o.fail),
      bubble('ft', 'FT', f, 'field', [-80, 100]), bubble('fic', 'FIC', f, o.loc, [-80, 190]),
      bubble('pt', 'PT', p, 'field', [210, 100]), bubble('pic', 'PIC', p, o.loc, [210, 190]),
      bubble('sel', 'FY', f, o.loc === 'field' ? 'panel' : o.loc, [80, 120]),
    );
    k.links.push(
      { a: ['ft', 'auto'], b: ['fe', 'tap'], lt: 'connection' },
      { a: ['ft', 'auto'], b: ['fic', 'auto'], lt: 'electric' },
      { a: ['pt', 'auto'], b: { tee: [210, 0], dir: '+v' }, lt: 'connection' },
      { a: ['pt', 'auto'], b: ['pic', 'auto'], lt: 'electric' },
      { a: ['fic', 'e'], b: ['sel', 'w'], lt: 'electric' },
      { a: ['pic', 'w'], b: ['sel', 'e'], lt: 'electric' },
      { a: ['sel', 'auto'], b: ['cv', 'sig'], lt: 'electric' },
    );
    k.texts.push({ near: 'sel', dx: 30, dy: -30, text: '<', size: 10, box: true, anchor: 'middle' });
    return k;
  }

  function kitCvStation(o, L, s) {
    const n = (x) => snapv(x * s);
    const k = { comps: [], chain: ['bv1', 'cv', 'bv2'], links: [], texts: [], station: true };
    const cvTag = o.tag && tagFree(o.doc, o.tag) ? o.tag : '';
    k.comps.push(
      { k: 'bv1', sym: 'valve.gate', at: [n(-110), 0], anchor: 'mid' },
      { k: 'cv', sym: 'valve.control', at: [0, 0], anchor: 'mid', tag: cvTag, props: { fail: o.fail || 'FC' } },
      { k: 'bv2', sym: 'valve.gate', at: [n(110), 0], anchor: 'mid' },
      { k: 'gv', sym: 'valve.globe', at: [0, 100], anchor: 'mid', desc: 'BYPASS', showDesc: false },
      { k: 'dv', sym: 'valve.gate', at: [n(-60), -50], anchor: 'mid', along: '-v', up: '+u', showTag: false },
      { k: 'cap', sym: 'pipe.cap', at: [n(-60), -90], anchor: 'in', face: { port: 'in', dir: '+v' } },
    );
    k.links.push(
      { a: { tee: [n(-165), 0], dir: '+v' }, b: ['gv', 'in'], lt: 'process', arrow: 'none', branch: true },
      { a: ['gv', 'out'], b: { tee: [n(165), 0], dir: '+v' }, lt: 'process', arrow: 'none', branch: true },
      { a: { tee: [n(-60), 0], dir: '-v' }, b: ['dv', 'in'], lt: 'process', arrow: 'none', branch: true },
      { a: ['dv', 'out'], b: ['cap', 'in'], lt: 'process', arrow: 'none', branch: true },
    );
    return k;
  }

  function kitTrapStation(o, L, s) {
    const n = (x) => snapv(x * s);
    const k = { comps: [], chain: ['bv1', 'str', 'st', 'nrv', 'bv2'], links: [], texts: [], station: true };
    k.comps.push(
      { k: 'bv1', sym: 'valve.gate', at: [n(-160), 0], anchor: 'mid' },
      { k: 'str', sym: 'pipe.strainer.y', at: [n(-80), 0], anchor: 'mid', up: '-v' },
      { k: 'st', sym: 'pipe.steamtrap', at: [0, 0], anchor: 'mid' },
      { k: 'nrv', sym: 'valve.check', at: [n(80), 0], anchor: 'mid' },
      { k: 'bv2', sym: 'valve.gate', at: [n(160), 0], anchor: 'mid' },
      { k: 'gv', sym: 'valve.globe', at: [0, 90], anchor: 'mid', showTag: false },
    );
    k.links.push(
      { a: { tee: [n(-215), 0], dir: '+v' }, b: ['gv', 'in'], lt: 'process', arrow: 'none', branch: true },
      { a: ['gv', 'out'], b: { tee: [n(215), 0], dir: '+v' }, lt: 'process', arrow: 'none', branch: true },
    );
    return k;
  }

  function kitPsv(o) {
    const k = { comps: [], chain: [], links: [], texts: [], station: true, leadSpan: [-80, 80] };
    const to = up(o.to || 'FLARE');
    k.comps.push(
      { k: 'iv', sym: 'valve.gate', at: [0, 60], anchor: 'mid', along: '+v', up: '-u', desc: 'CSO', showDesc: true },
      { k: 'psv', sym: 'relief.psv', at: [0, 110], anchor: 'in', face: { port: 'in', dir: '-v' }, props: o.setp ? { setp: str(o.setp) } : {} },
      { k: 'flag', sym: 'conn.flag.right', at: { from: ['psv', 'out'], du: 80, dv: 0 }, anchor: 'tail', props: { text: /^ATM/.test(to) ? 'TO ATMOSPHERE' : /^TO /.test(to) ? to : 'TO ' + to } },
    );
    k.links.push(
      { a: { tee: [0, 0], dir: '+v' }, b: ['iv', 'in'], lt: 'process', arrow: 'none', branch: true },
      { a: ['iv', 'out'], b: ['psv', 'in'], lt: 'process', arrow: 'none', branch: true },
      { a: ['psv', 'out'], b: ['flag', 'tail'], lt: 'process', arrow: 'end', branch: true },
    );
    return k;
  }

  function kitSample(o) {
    const k = { comps: [], chain: [], links: [], texts: [], station: true, leadSpan: [-80, 80] };
    k.comps.push(
      { k: 'rv', sym: 'valve.gate', at: [0, 50], anchor: 'mid', along: '+v', up: '-u', showTag: false },
      { k: 'nv', sym: 'valve.needle', at: [0, 110], anchor: 'mid', along: '+v', up: '-u', showTag: false },
      { k: 'sp', sym: 'elem.sample', at: [0, 160], anchor: 'proc', face: { port: 'proc', dir: '-v' } },
    );
    k.links.push(
      { a: { tee: [0, 0], dir: '+v' }, b: ['rv', 'in'], lt: 'processMinor', arrow: 'none', branch: true },
      { a: ['rv', 'out'], b: ['nv', 'in'], lt: 'processMinor', arrow: 'none', branch: true },
      { a: ['nv', 'out'], b: ['sp', 'proc'], lt: 'processMinor', arrow: 'none', branch: true },
    );
    return k;
  }

  /** Duty / standby pump station (free placement only; on an existing pump it becomes AIEdit ops). */
  function kitPumpStation(o, L) {
    const base = (() => {
      const d = o.doc;
      let t = safe(() => d.nextTag('P'), 'P-101') || 'P-101';
      let m = /^P-(\d+)$/.exec(t);
      let num = m ? +m[1] : 101;
      while (!tagFree(d, `P-${num}A`) || !tagFree(d, `P-${num}B`) || !tagFree(d, `P-${num}`)) num++;
      return `P-${num}`;
    })();
    const k = { comps: [], chain: [], links: [], texts: [], station: true, pump: true, noLeads: true };
    const row = (s, vv, duty) => {
      k.comps.push(
        { k: 'sv' + s, sym: 'valve.gate', at: [-200, vv], anchor: 'mid' },
        { k: 'str' + s, sym: 'pipe.strainer.y', at: [-130, vv], anchor: 'mid', up: '-v' },
        { k: 'p' + s, sym: 'pump.centrifugal', at: [-60, vv], anchor: 'in', tag: base + s, desc: duty ? 'DUTY' : 'STANDBY', showDesc: true },
        { k: 'nrv' + s, sym: 'valve.check', at: { from: ['p' + s, 'out'], du: 90, dv: 0 }, anchor: 'mid' },
        { k: 'dv' + s, sym: 'valve.gate', at: { from: ['p' + s, 'out'], du: 160, dv: 0 }, anchor: 'mid' },
        { k: 'pi' + s, sym: 'elem.gauge.pressure', at: { from: ['p' + s, 'out'], du: 40, dv: 50 }, anchor: 'proc', face: { port: 'proc', dir: '-v' } },
      );
      k.links.push(
        { a: ['sv' + s, 'out'], b: ['str' + s, 'in'], lt: 'process', arrow: 'none' },
        { a: ['str' + s, 'out'], b: ['p' + s, 'in'], lt: 'process', arrow: 'none' },
        { a: ['p' + s, 'out'], b: ['nrv' + s, 'in'], lt: 'process', arrow: 'none' },
        { a: ['nrv' + s, 'out'], b: ['dv' + s, 'in'], lt: 'process', arrow: 'none' },
        { a: { tee: { from: ['p' + s, 'out'], du: 40, dv: 0 }, dir: '+v' }, b: ['pi' + s, 'proc'], lt: 'processMinor', arrow: 'none', branch: true },
      );
    };
    row('A', 0, true);
    row('B', -170, false);
    // headers: inlet lead into A, B teed off it; B's discharge joins A's outlet lead
    k.links.push(
      { a: { pt: [-300, 0] }, b: ['svA', 'in'], lt: 'process', arrow: 'none', key: 'suction', lineRole: 'in' },
      { a: { tee: [-260, 0], dir: '-v' }, b: ['svB', 'in'], lt: 'process', arrow: 'none', after: 'suction' },
      { a: ['dvA', 'out'], b: { pt: { from: ['dvA', 'out'], du: 110, dv: 0 } }, lt: 'process', arrow: 'end', key: 'discharge', lineRole: 'out' },
      { a: ['dvB', 'out'], b: { tee: { from: ['dvA', 'out'], du: 60, dv: 0 }, dir: '-v' }, lt: 'process', arrow: 'none', after: 'discharge' },
    );
    return k;
  }

  function buildKit(id, o, L, s) {
    switch (id) {
      case 'feedback': return kitFeedback(o, L);
      case 'cascade': return kitCascade(o, L);
      case 'splitRange': return kitSplitRange(o, L);
      case 'ratio': return kitRatio(o, L);
      case 'feedforward': return kitFeedforward(o, L);
      case 'override': return kitOverride(o, L);
      case 'cvStation': return kitCvStation(o, L, s || 1);
      case 'trapStation': return kitTrapStation(o, L, s || 1);
      case 'psvStation': return kitPsv(o);
      case 'samplePoint': return kitSample(o);
      case 'pumpStation': return kitPumpStation(o, L);
      default: return null;
    }
  }

  /* ================================================================================================================
   * Realisation
   * ============================================================================================================== */

  /** u-range the main line must cover (chain items and tees on v = 0). */
  function mainSpan(kit, place) {
    let lo = Infinity, hi = -Infinity;
    for (const k of kit.chain) {
      const c = kit.comps.find(x => x.k === k);
      const p = place.get(k);
      if (!c || !p) continue;
      lo = Math.min(lo, p.uLo); hi = Math.max(hi, p.uHi);
    }
    for (const l of kit.links) for (const r of [l.a, l.b]) if (r && r.tee && Array.isArray(r.tee) && Math.abs(r.tee[1]) < 0.5) { lo = Math.min(lo, r.tee[0] - 10); hi = Math.max(hi, r.tee[0] + 10); }
    if (kit.leadSpan) { lo = Math.min(lo, kit.leadSpan[0]); hi = Math.max(hi, kit.leadSpan[1]); }
    if (kit.minLead !== undefined) lo = Math.min(lo, kit.minLead);
    return { lo, hi };
  }

  /** Place the kit's components in frame F (no doc changes): Map k -> {item, def, uLo, uHi}. */
  function placeComps(doc, kit, F) {
    const out = new Map();
    const kitPoint = at => {
      if (Array.isArray(at)) return F.at(at[0], at[1]);
      if (isObj(at) && at.from) {
        const ref = out.get(at.from[0]);
        const p = ref ? PID.Symbols.portsWorld(ref.item, ref.def).find(q => q.id === at.from[1]) : null;
        const base = p ? [p.x, p.y] : F.O;
        return [clean(base[0] + (at.du || 0) * F.U[0] + (at.dv || 0) * F.S[0]), clean(base[1] + (at.du || 0) * F.U[1] + (at.dv || 0) * F.S[1])];
      }
      return F.O;
    };
    for (const c of kit.comps) {
      const sym = c.bubble ? (BUBBLE[c.bubble.loc] || 'inst.panel') : c.sym;
      const def = defOf(doc, sym);
      const o = orient(Object.assign({}, c, { sym }), def, F);
      const P = kitPoint(c.at);
      const ctr = centreFor(def, sym, o, c.bubble ? 'center' : c.anchor, P);
      const ov = { rot: o.rot, flipY: o.flipY };
      if (c.tag && tagFree(doc, c.tag)) ov.tag = c.tag;
      if (c.desc) { ov.desc = c.desc; ov.showDesc = c.showDesc !== false; }
      if (c.showTag === false) ov.showTag = false;
      const props = Object.assign({}, c.props || {});
      if (c.bubble) Object.assign(props, { fn: c.bubble.fn, loop: c.bubble.loop, loc: c.bubble.loc });
      ov.props = props;
      const item = PID.Model.component(sym, ctr[0], ctr[1], ov);
      // u-extent along the main line (for chain fitting)
      const b = PID.Symbols.bboxWorld(item, def);
      const corners = [[b.x, b.y], [b.x + b.w, b.y + b.h]].map(q => dot([q[0] - F.O[0], q[1] - F.O[1]], F.U));
      out.set(c.k, { item, def, spec: c, uLo: Math.min(...corners), uHi: Math.max(...corners) });
    }
    return out;
  }

  /** Footprint boxes of a placed kit (components + rough link boxes). */
  function footprint(place) {
    const boxes = [];
    for (const p of place.values()) {
      const b = PID.Symbols.bboxWorld(p.item, p.def);
      boxes.push(b);
      const L = safe(() => PID.Model.componentLabel(p.item, p.def), null);
      if (L && L.box) boxes.push(L.box);
    }
    return boxes;
  }

  function portWorld(doc, place, k, portId) {
    const p = place.get(k);
    if (!p) return null;
    const it = doc.get(p.item.id) || p.item;
    const ps = PID.Symbols.portsWorld(it, p.def);
    return ps.find(q => q.id === portId) || null;
  }

  /** Point on a pipe polyline? -> pipe id (process lines only). */
  function hostAt(pipes, pt) {
    let best = null;
    for (const p of pipes) {
      const lt = PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : PID.LineTypes[p.lineType];
      if (lt && lt.group === 'signal') continue;
      const pts = p.points || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const q = PID.Geom.distToSegment(pt, pts[i], pts[i + 1]);
        if (q.d < 0.75 && (!best || q.d < best.d)) best = { d: q.d, id: p.id };
      }
    }
    return best ? best.id : null;
  }

  /** Realise a kit. mode 'free' | 'line'. ctx: {doc, F, kit, place, target:{pipeId}, eq, newPipes:[], warnings} */
  function realize(ctx) {
    const { doc, F, kit, place } = ctx;
    const added = [];
    const pipesNew = [];
    // 1. components
    const items = Array.from(place.values()).map(p => p.item);
    const addedComps = doc.addNew(items) || [];
    (Array.isArray(addedComps) ? addedComps : [addedComps]).forEach((it, i) => { const p = Array.from(place.values())[i]; if (it && p) p.item = it; added.push(it.id); });
    // 2. main line
    if (ctx.mode === 'line' && kit.chain.length) {
      let pieceId = ctx.target.pipeId;
      for (const k of kit.chain) {
        const p = place.get(k);
        const ps = PID.Symbols.portsWorld(doc.get(p.item.id), p.def);
        const mid = [(ps[0].x + ps[1].x) / 2, (ps[0].y + ps[1].y) / 2];
        const r = PID.Pipes.insertInline(p.item.id, { pipeId: pieceId, seg: -1, x: mid[0], y: mid[1] });
        if (!r) fail(`there is no room on the line for ${p.def.name.toLowerCase()}.`);
        pieceId = r.pipe2;
      }
    } else if (ctx.mode === 'free' && !kit.noLeads) {
      const span = mainSpan(kit, place);
      addLine(ctx, kit.chain, 0, span, pipesNew, ctx.lineProps);
    }
    for (const l2 of kit.lines2 || []) {
      const sp = { lo: Infinity, hi: -Infinity };
      for (const k of l2.chain) { const p = place.get(k); if (p) { sp.lo = Math.min(sp.lo, p.uLo); sp.hi = Math.max(sp.hi, p.uHi); } }
      addLine(ctx, l2.chain, l2.v, { lo: sp.lo - 40, hi: sp.hi + 40 }, pipesNew, {});
    }
    // 3. links (process branches, signals)
    const used = new Map();   // bubble id -> Set(port)
    const keyed = new Map();
    const pending = kit.links.slice().sort((a, b) => (a.after ? 1 : 0) - (b.after ? 1 : 0));
    for (const l of pending) {
      if (ctx.skipLinks && ctx.skipLinks.has(l)) continue;
      const A = resolveRef(ctx, l.a, l.b, used, pipesNew);
      const B = resolveRef(ctx, l.b, l.a, used, pipesNew);
      if (!A || !B) { ctx.warnings.push('A connection of the template could not be drawn.'); continue; }
      const pts = PID.Route.ortho([A.x, A.y], A.dir || 'any', [B.x, B.y], B.dir || 'any', { boxA: A.box, boxB: B.box, grid: GRID });
      const lt = l.lt || 'process';
      const ov = { from: A.conn || null, to: B.conn || null };
      if (l.arrow) ov.arrow = l.arrow;
      const signal = (PID.LineTypes.get ? PID.LineTypes.get(lt) : PID.LineTypes[lt] || {}).group === 'signal';
      if (!signal && ctx.lineProps) { ov.props = PID.clone(ctx.lineProps.props || {}); if (l.branch && ctx.lineProps.lineNo) { ov.lineNo = ctx.lineProps.lineNo; ov.showLabel = false; } }
      const pipe = PID.Model.pipe(pts, lt, ov);
      pipesNew.push(pipe);
      if (l.key) keyed.set(l.key, pipe);
    }
    // 4. texts
    const texts = [];
    for (const t of kit.texts || []) {
      let x, y;
      if (t.near) {
        const p = place.get(t.near);
        if (!p) continue;
        const it = doc.get(p.item.id) || p.item;
        x = it.x + (t.dx || 0); y = it.y + (t.dy || 0);
      } else { [x, y] = F.at(t.at[0], t.at[1]); }
      texts.push(PID.Model.text(clean(x), clean(y), t.text, { size: t.size || 9, anchor: t.anchor || 'start', box: !!t.box }));
    }
    if (pipesNew.length) { const r = doc.addNew(pipesNew); (Array.isArray(r) ? r : [r]).forEach(p => p && added.push(p.id)); }
    if (texts.length) { const r = doc.addNew(texts); (Array.isArray(r) ? r : [r]).forEach(p => p && added.push(p.id)); }
    return added;
  }

  /** A straight process line along v through chain components with leads before / after (free mode). */
  function addLine(ctx, chain, v, span, out, lineProps) {
    const { doc, F, place } = ctx;
    const comps = chain.map(k => place.get(k)).filter(Boolean);
    const ov = lineProps ? { props: PID.clone(lineProps.props || {}), lineNo: lineProps.lineNo || '' } : {};
    if (!comps.length) {
      const a = F.at(span.lo, v), b = F.at(span.hi, v);
      out.push(PID.Model.pipe([a, b], 'process', Object.assign({}, ov, { arrow: 'end' })));
      return;
    }
    const first = comps[0], last = comps[comps.length - 1];
    const pIn = PID.Symbols.portsWorld(first.item, first.def)[0];
    const pOut = PID.Symbols.portsWorld(last.item, last.def)[1];
    const start = F.at(Math.min(span.lo, first.uLo - 40), v);
    const end = F.at(Math.max(span.hi, last.uHi + 40), v);
    out.push(PID.Model.pipe([start, [pIn.x, pIn.y]], 'process', Object.assign({}, ov, { to: { item: first.item.id, port: pIn.id }, arrow: 'none' })));
    for (let i = 0; i < comps.length - 1; i++) {
      const a = PID.Symbols.portsWorld(comps[i].item, comps[i].def)[1];
      const b = PID.Symbols.portsWorld(comps[i + 1].item, comps[i + 1].def)[0];
      out.push(PID.Model.pipe([[a.x, a.y], [b.x, b.y]], 'process', Object.assign({}, ov, { from: { item: comps[i].item.id, port: a.id }, to: { item: comps[i + 1].item.id, port: b.id }, arrow: 'none', showLabel: false })));
    }
    out.push(PID.Model.pipe([[pOut.x, pOut.y], end], 'process', Object.assign({}, ov, { from: { item: last.item.id, port: pOut.id }, arrow: 'end' })));
  }

  const BUBBLE_PORTS = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
  /** Resolve a link end: {x, y, dir, conn, box}. */
  function resolveRef(ctx, ref, other, used, pipesNew) {
    const { doc, F, place } = ctx;
    const kitPt = at => {
      if (Array.isArray(at)) return F.at(at[0], at[1]);
      if (isObj(at) && at.from) {
        const p = portWorld(doc, place, at.from[0], at.from[1]);
        const base = p ? [p.x, p.y] : F.O;
        return [clean(base[0] + (at.du || 0) * F.U[0] + (at.dv || 0) * F.S[0]), clean(base[1] + (at.du || 0) * F.U[1] + (at.dv || 0) * F.S[1])];
      }
      return null;
    };
    if (Array.isArray(ref)) {
      const p = place.get(ref[0]);
      if (!p) return null;
      const it = doc.get(p.item.id) || p.item;
      const box = PID.Symbols.bboxWorld(it, p.def);
      let port = ref[1];
      if (isBubble(p.def)) {
        // bubble: pick the side facing the other end (or the kit-relative / compass side given)
        const otherPt = approxPoint(ctx, other);
        const set = used.get(it.id) || new Set();
        if (port === 'auto' || !BUBBLE_PORTS[port]) {
          const d = otherPt ? [otherPt[0] - it.x, otherPt[1] - it.y] : [0, 1];
          const order = Object.keys(BUBBLE_PORTS).sort((a, b) => dot(BUBBLE_PORTS[b], d) - dot(BUBBLE_PORTS[a], d));
          port = order.find(q => !set.has(q)) || order[0];
        } else if (ctx.F) {
          // kit side names on a rotated frame: 'e' means +u etc.
          const kitDir = { e: F.U, w: [-F.U[0], -F.U[1]], n: F.S, s: [-F.S[0], -F.S[1]] }[port];
          port = { E: 'e', W: 'w', N: 'n', S: 's' }[dirName(kitDir)];
        }
        set.add(port); used.set(it.id, set);
      }
      const q = PID.Symbols.portsWorld(it, p.def).find(x => x.id === port);
      if (!q) return null;
      return { x: q.x, y: q.y, dir: q.dir, conn: { item: it.id, port: q.id }, box };
    }
    if (isObj(ref) && ref.tee) {
      const pt = kitPt(ref.tee);
      if (!pt) return null;
      const host = hostAt(pipesNew, pt) ? null : hostAt(doc.pipes(), pt);
      const hostNew = hostAt(pipesNew, pt);
      const id = hostNew || host;
      const dir = ref.dir ? dirName(F.vec(ref.dir)) : 'any';
      return { x: pt[0], y: pt[1], dir, conn: id ? { item: id, port: 'tee' } : null };
    }
    if (isObj(ref) && ref.pt) {
      const pt = kitPt(ref.pt);
      return pt ? { x: pt[0], y: pt[1], dir: 'any', conn: null } : null;
    }
    if (isObj(ref) && ref.world) return { x: ref.world[0], y: ref.world[1], dir: ref.dir || 'any', conn: ref.conn || null };
    return null;
  }
  function approxPoint(ctx, ref) {
    const { doc, F, place } = ctx;
    if (Array.isArray(ref)) {
      const p = place.get(ref[0]);
      if (!p) return null;
      const it = doc.get(p.item.id) || p.item;
      if (ref[1] && ref[1] !== 'auto' && !isBubble(p.def)) {
        const q = PID.Symbols.portsWorld(it, p.def).find(x => x.id === ref[1]);
        if (q) return [q.x, q.y];
      }
      return [it.x, it.y];
    }
    if (isObj(ref) && ref.tee && Array.isArray(ref.tee)) return F.at(ref.tee[0], ref.tee[1]);
    if (isObj(ref) && ref.world) return ref.world;
    return null;
  }

  /* ================================================================================================================
   * Targets: pipes and equipment
   * ============================================================================================================== */

  const lineTypeGroup = p => ((PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : PID.LineTypes[p.lineType]) || {}).group || 'process';
  const isProcPipe = p => p && p.type === 'pipe' && lineTypeGroup(p) !== 'signal';

  function findTarget(doc, ref) {
    if (!ref) return null;
    if (isObj(ref) && ref.id) ref = ref.id;
    const s = str(ref).trim();
    if (!s) return null;
    const byIdItem = doc.get(s);
    if (byIdItem) return byIdItem;
    const K = t => up(t).replace(/[\s-]/g, '');
    const c = doc.components().find(x => x.tag && K(x.tag) === K(s));
    if (c) return c;
    const pipes = doc.pipes().filter(p => p.lineNo && up(p.lineNo) === up(s.replace(/^line\s+/i, '')));
    if (pipes.length) return longestPiece(pipes) || pipes[0];
    return null;
  }
  function longestPiece(pipes) {
    let best = null;
    for (const p of pipes) {
      const pts = p.points || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        if (!best || L > best.L) best = { L, p };
      }
    }
    return best ? best.p : null;
  }
  const isEquip = (doc, c) => { const d = defOf(doc, c.symbol); return !!d.equipment && !d.instrument; };
  const isPassComp = (doc, c) => { const d = defOf(doc, c.symbol); return !!d.inline && !d.equipment && !d.instrument; };

  /** The pipe run (pieces through in-line items) starting at a pipe, following the flow. */
  function runFrom(doc, pipe) {
    const out = [pipe];
    let cur = pipe;
    for (let g = 0; g < 30; g++) {
      const e = cur.to;
      if (!e || e.port === 'tee') break;
      const c = doc.get(e.item);
      if (!c || c.type !== 'component' || !isPassComp(doc, c)) break;
      const nx = doc.connectedPipes(c.id).find(q => q.id !== cur.id && isProcPipe(q) && q.from && q.from.item === c.id);
      if (!nx || out.indexOf(nx) >= 0) break;
      out.push(nx); cur = nx;
    }
    return out;
  }
  function runTo(doc, pipe) {
    const out = [pipe];
    let cur = pipe;
    for (let g = 0; g < 30; g++) {
      const e = cur.from;
      if (!e || e.port === 'tee') break;
      const c = doc.get(e.item);
      if (!c || c.type !== 'component' || !isPassComp(doc, c)) break;
      const nx = doc.connectedPipes(c.id).find(q => q.id !== cur.id && isProcPipe(q) && q.to && q.to.item === c.id);
      if (!nx || out.indexOf(nx) >= 0) break;
      out.unshift(nx); cur = nx;
    }
    return out;
  }

  /** Line of equipment `eq` where the final element goes, by role. -> [pipes] (a run) or null */
  function pickLine(doc, eq, role) {
    const ps = doc.connectedPipes(eq.id).filter(p => isProcPipe(p) && p.lineType !== 'connection');
    const outs = ps.filter(p => p.from && p.from.item === eq.id);
    const ins = ps.filter(p => p.to && p.to.item === eq.id);
    const port = (p, end) => str((end === 'from' ? p.from : p.to).port);
    const pref = (list, end, re) => list.find(p => re.test(port(p, end))) || null;
    let pipe = null, dir = 'out';
    if (role === 'utilityIn') {
      pipe = pref(ins, 'to', /jacket|steam|shell|tube|coil|heat|cool|util/i) || ins.find(p => p.lineType === 'utility') || null;
      if (!pipe) { const o = pref(outs, 'from', /jacket|steam|shell|tube|coil/i); if (o) { pipe = o; } }
      if (!pipe) pipe = ins[0] || null;
      dir = pipe && pipe.to && pipe.to.item === eq.id ? 'in' : 'out';
    } else if (role === 'vapour') {
      pipe = pref(outs, 'from', /top|offgas|vapou?r|gas|overhead|vent/i) || outs[0] || null;
    } else {
      pipe = pref(outs, 'from', /bottom|out|harvest|liq|product|discharge|drain/i) || outs[0] || null;
    }
    if (!pipe) return null;
    return dir === 'in' ? runTo(doc, pipe) : runFrom(doc, pipe);
  }

  /** Best straight segment on a run for a kit span: {pipe, seg, a, b, len} (closest to `near` if given). */
  function bestSegment(pieces, need, near) {
    let best = null;
    for (const p of pieces) {
      if (PID.isLocked(p)) continue;
      const pts = p.points || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const h = Math.abs(a[1] - b[1]) < 0.5, v = Math.abs(a[0] - b[0]) < 0.5;
        if (!h && !v) continue;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < need) continue;
        let score = -len;
        if (near) score = PID.Geom.distToSegment(near, a, b).d;
        if (!best || score < best.score) best = { score, pipe: p, seg: i, a, b, len };
      }
    }
    return best;
  }

  /* ================================================================================================================
   * Running a template (no commit)
   * ============================================================================================================== */

  function normSpec(spec) {
    const s = Object.assign({}, spec || {});
    const t = get(s.id || s.template);
    if (!t) fail(`unknown template "${str(s.id || s.template)}".`);
    s.id = t.id;
    s.variable = up(s.variable || s.var || t.defVar || 'F').charAt(0);
    if (t.vars && t.vars.indexOf(s.variable) < 0) s.variable = t.defVar;
    s.loc = LOC_OPTS.some(o => o[0] === s.loc) ? s.loc : 'panel';
    s.fail = FAIL_OPTS.some(o => o[0] === up(s.fail)) ? up(s.fail) : 'FC';
    return { t, s };
  }

  /**
   * Run a template on `doc` without committing. spec: {id, target?: tag | lineNo | item id, at?: {x, y}, variable?,
   * loc?, fail?, to?, setp?}. -> {ids, text, mode, warnings, focus}
   */
  /** A template that does not fit into the line: why not, and where it went instead. */
  const instead = (e, place) => `${e.message.charAt(0).toUpperCase()}${e.message.slice(1).replace(/; lengthen.*$|\.$/, '')} — placed beside ${place} instead; connect it by hand.`;

  function run(doc, spec) {
    const { t, s } = normSpec(spec);
    const warnings = [];
    s.doc = doc;
    let target = s.target ? findTarget(doc, s.target) : null;
    if (s.target && !target) fail(`${s.target} is not on the drawing.`);
    if (target && target.type === 'component' && !isEquip(doc, target)) {
      // a valve or other in-line item: use the line it sits in
      const p = doc.connectedPipes(target.id).find(isProcPipe);
      if (p && isPassComp(doc, target)) target = p;
      else if (!(t.id === 'psvStation' || t.id === 'samplePoint')) fail(`${target.tag || 'That item'} is not a line or equipment; pick a pipe, a vessel or a pump.`);
    }
    if (target && target.type !== 'component' && target.type !== 'pipe') target = null;
    if (target && target.type === 'pipe' && !isProcPipe(target)) fail('a template goes on a process line, not on a signal line.');

    const L = loopAlloc(doc);
    const noun = t.name.charAt(0).toLowerCase() + t.name.slice(1);
    // ---- equipment target
    if (target && target.type === 'component') {
      const def = defOf(doc, target.symbol);
      if (t.id === 'pumpStation' || t.id === 'psvStation') fail(`use the edit operations for ${noun} on ${target.tag}.`);
      if (t.station && t.id !== 'samplePoint' && t.id !== 'cvStation' && t.id !== 'trapStation') fail(`a ${noun} goes on a line; pick a pipe.`);
      if (t.station) {
        // a station on equipment goes on its outlet line
        const run = pickLine(doc, target, 'outlet');
        if (!run) fail(`${target.tag || def.name} has no outlet line for the ${noun}.`);
        return runOnLine(doc, t, s, L, run, null, warnings, `${t.name} on the outlet of ${target.tag}`);
      }
      const role = (VARS[s.variable] || VARS.F).role;
      const run = pickLine(doc, target, role);
      let res = null;
      if (run) { try { res = runOnLine(doc, t, s, L, run, target, warnings, null); } catch (e) { if (!e || e.name !== 'EditError') throw e; warnings.push(instead(e, target.tag || 'the equipment')); } }
      if (res) return res;
      // no suitable line: free placement beside the equipment with the transmitter attached
      if (!run) warnings.push(`${target.tag || def.name} has no ${role === 'utilityIn' ? 'heating / cooling supply' : role === 'vapour' ? 'vapour outlet' : 'outlet'} line; connect the control valve into the right line.`);
      return runFree(doc, t, s, L, beside(doc, target), target, warnings);
    }
    // ---- line target
    if (target && target.type === 'pipe') {
      if (t.id === 'pumpStation') fail('a pump station replaces a pump; select the pump (or place the station in free space).');
      const pieces = target.lineNo ? doc.pipes().filter(p => p.lineNo === target.lineNo && isProcPipe(p)) : [target];
      if (pieces.indexOf(target) < 0) pieces.unshift(target);
      try { return runOnLine(doc, t, s, L, pieces, null, warnings, null, s.at || null, target); }
      catch (e) {
        if (!e || e.name !== 'EditError' || !/no straight run/.test(e.message)) throw e;
        // no room in the line: place it beside the line and say so
        warnings.push(instead(e, 'the line'));
        const b = longestPiece(pieces);
        const pts = (b || target).points;
        const mid = pts[Math.floor(pts.length / 2)];
        return runFree(doc, t, s, loopAlloc(doc), s.at || { x: mid[0], y: mid[1] - 160 }, null, warnings);
      }
    }
    // ---- free placement
    const at = s.at || (PID.Editor && PID.Editor.viewCentre ? safe(() => PID.Editor.viewCentre(), null) : null) || { x: 500, y: 400 };
    return runFree(doc, t, s, L, at, null, warnings);
  }

  function beside(doc, eq) {
    const b = PID.Symbols.bboxWorld(eq, defOf(doc, eq.symbol));
    return { x: b.x + b.w + 200, y: b.y + b.h / 2 };
  }

  function variants(t) { return t.id === 'cvStation' || t.id === 'trapStation' ? [1, 0.8, 0.65] : [1]; }

  function runOnLine(doc, t, s, L, pieces, eq, warnings, textOverride, near, preferPipe) {
    let lastNeed = 0;
    for (const scale of variants(t)) {
      // a fresh loop allocator per attempt keeps numbers stable
      const kit0 = buildKit(t.id, s, loopAlloc(doc), scale);
      if (!kit0) fail('unknown template.');
      if (eq && kit0.dropElem) {
        kit0.chain = kit0.chain.filter(k => k !== kit0.dropElem);
        kit0.comps = kit0.comps.filter(c => c.k !== kit0.dropElem);
      }
      if (eq) kit0.links = kit0.links.filter(l => !l.meas);
      // span on a probe frame
      const probeF = makeFrame([0, 0], [1, 0], [0, -1]);
      const probe = placeComps(doc, kit0, probeF);
      const span = mainSpan(kit0, probe);
      const need = span.hi - span.lo + 30;
      lastNeed = need;
      const nearPt = near ? [near.x, near.y] : null;
      const seg = bestSegment(preferPipe && nearPt ? [preferPipe].concat(pieces.filter(p => p !== preferPipe)) : pieces, need, nearPt);
      if (!seg) continue;
      const U = [Math.sign(seg.b[0] - seg.a[0]), Math.sign(seg.b[1] - seg.a[1])];
      // origin: near the drop point (clamped), else the segment middle, on the grid
      const tA = dot(seg.a, U), tB = dot(seg.b, U);
      const lo = Math.min(tA, tB) - span.lo + 15, hi = Math.max(tA, tB) - span.hi - 15;
      let tC = nearPt ? dot(nearPt, U) - (span.lo + span.hi) / 2 : (Math.min(tA, tB) + Math.max(tA, tB)) / 2 - (span.lo + span.hi) / 2;
      tC = snapv(PID.clamp(tC, lo, hi));
      if (tC < lo - 0.5) tC = snapv(lo + 5);
      if (tC > hi + 0.5) tC = snapv(hi - 5);
      const O = U[0] ? [tC * U[0], seg.a[1]] : [seg.a[0], tC * U[1]];
      // instrument side: the one with fewer obstacles (screen-up / right preferred)
      const perp = [[U[1], -U[0]], [-U[1], U[0]]].sort((p, q) => (p[1] - q[1]) || (q[0] - p[0]));
      const ign = new Set(pieces.map(p => p.id));
      if (eq) ign.add(eq.id);
      const ob = obstacles(doc, ign);
      let best = null;
      for (const S of perp) {
        const F = makeFrame(O, U, S);
        const pl = placeComps(doc, kit0, F);
        const c = costOf(ob, footprint(pl)) + (S === perp[0] ? 0 : 15);
        if (!best || c < best.c) best = { c, F, pl };
      }
      const ctx = { doc, F: best.F, kit: kit0, place: best.pl, mode: 'line', target: { pipeId: seg.pipe.id }, warnings, lineProps: { props: seg.pipe.props, lineNo: seg.pipe.lineNo } };
      const ids = realize(ctx);
      if (eq) attachSensor(ctx, eq, ids);
      const where = seg.pipe.lineNo ? `line ${seg.pipe.lineNo}` : (eq ? `the line of ${eq.tag}` : 'the line');
      return {
        ids, mode: 'line', warnings,
        text: textOverride || `${t.name}${eq ? ` on ${eq.tag || 'the equipment'} (${(VARS[s.variable] || {}).word || ''})` : ''}${t.loop || !eq ? ' on ' + where : ''}`.replace(/\s+/g, ' ').trim(),
        focus: ids,
      };
    }
    fail(`no straight run of about ${Math.round(lastNeed)} units on ${pieces[0] && pieces[0].lineNo ? 'line ' + pieces[0].lineNo : 'the line'} for the ${t.name.toLowerCase()}${pieces.some(p => PID.isLocked(p, doc)) ? ' (locked pieces are not cut)' : ''}; lengthen the line or place the template in free space.`);
    return null;
  }

  function runFree(doc, t, s, L, at, eq, warnings) {
    const kit = buildKit(t.id, s, L, 1);
    if (!kit) fail('unknown template.');
    if (eq && kit.dropElem) { kit.chain = kit.chain.filter(k => k !== kit.dropElem); kit.comps = kit.comps.filter(c => c.k !== kit.dropElem); }
    if (eq) kit.links = kit.links.filter(l => !l.meas);
    const ob = obstacles(doc, new Set(eq ? [eq.id] : []));
    const base = [snapv(+at.x || 0), snapv(+at.y || 0)];
    let best = null;
    for (let r = 0; r <= 6; r++) {
      for (let a = 0; a < (r ? 8 : 1); a++) {
        const ang = a * Math.PI / 4;
        const O = [snapv(base[0] + Math.cos(ang) * r * 60), snapv(base[1] + Math.sin(ang) * r * 60)];
        const F = makeFrame(O, [1, 0], [0, -1]);
        const pl = placeComps(doc, kit, F);
        const span = mainSpan(kit, pl);
        const lead = isFinite(span.lo) && isFinite(span.hi) && !kit.noLeads ? [{ x: O[0] + span.lo - 40, y: O[1] - 3, w: span.hi - span.lo + 80, h: 6 }] : [];
        const c = costOf(ob, footprint(pl), lead) + r * 6;
        if (!best || c < best.c) best = { c, F, pl };
        if (c === 0) break;
      }
      if (best && best.c === 0) break;
    }
    const ctx = { doc, F: best.F, kit, place: best.pl, mode: 'free', warnings, lineProps: null };
    const ids = realize(ctx);
    if (eq) attachSensor(ctx, eq, ids);
    if (!eq && !kit.pump) warnings.push('Placed with open line ends: connect them, or drop the template onto a line to insert it there.');
    return { ids, mode: 'free', warnings, text: `${t.name}${eq ? ' beside ' + (eq.tag || 'the equipment') : ''}`, focus: ids };
  }

  /** Equipment mode: move the measuring transmitter beside the equipment and connect it to its outline. */
  function attachSensor(ctx, eq, ids) {
    const { doc, kit, place } = ctx;
    if (!kit.sensor || !place.get(kit.sensor)) return;
    const sp = place.get(kit.sensor);
    const tx = doc.get(sp.item.id);
    if (!tx) return;
    const def = defOf(doc, eq.symbol);
    const b = PID.Symbols.bboxWorld(eq, def);
    const v = kit.measure || 'L';
    const yFrac = v === 'P' ? 0.2 : v === 'T' ? 0.62 : v === 'L' ? 0.45 : 0.75;
    const ob = obstacles(doc, new Set([tx.id]));
    const cands = [];
    for (const side of ['w', 'e']) {
      for (const dy of [0, -50, 50, -100, 100]) {
        for (const dist of [60, 100, 140]) {
          const x = side === 'w' ? b.x - dist : b.x + b.w + dist;
          const y = snapv(b.y + b.h * yFrac + dy);
          if (y < b.y + 10 || y > b.y + b.h - 10) continue;
          cands.push({ x: snapv(x), y, side, cost: dist * 0.3 + Math.abs(dy) * 0.4 + (side === 'e' ? 4 : 0) });
        }
      }
    }
    let best = null;
    for (const c of cands) {
      const box = { x: c.x - 22, y: c.y - 22, w: 44, h: 44 };
      const lineBox = c.side === 'w' ? { x: c.x + 20, y: c.y - 2, w: b.x - c.x - 20, h: 4 } : { x: b.x + b.w, y: c.y - 2, w: c.x - 20 - b.x - b.w, h: 4 };
      const k = c.cost + costOf(ob, [box]) + costOf({ comps: ob.comps.filter(o => !(o.x === b.x && o.y === b.y)), segs: [], misc: [], zones: [], frame: null }, [lineBox]) * 0.5;
      if (!best || k < best.k) best = Object.assign({ k }, c);
    }
    if (!best) return;
    // move the transmitter, then reroute its signal lines
    const oldPorts = PID.Symbols.portsWorld(tx, sp.def);
    doc.update(tx.id, { x: best.x, y: best.y });
    const moved = doc.get(tx.id);
    const ports = PID.Symbols.portsWorld(moved, sp.def);
    const facing = best.side === 'w' ? 'e' : 'w';
    const pm = ports.find(p => p.id === facing);
    const edgeX = best.side === 'w' ? b.x : b.x + b.w;
    const conn = PID.Model.pipe([[pm.x, pm.y], [clean(edgeX), pm.y]], 'connection', { from: { item: tx.id, port: facing }, to: null });
    const added = doc.addNew(conn);
    if (added) ids.push(added.id);
    // reroute pipes attached to the transmitter (its controller signal)
    for (const q of doc.connectedPipes(tx.id)) {
      if (q.id === (added && added.id)) continue;
      const atStart = q.from && q.from.item === tx.id;
      const usedPorts = new Set(doc.connectedPipes(tx.id).filter(x => x.id !== q.id).map(x => (x.from && x.from.item === tx.id ? x.from.port : x.to.port)));
      const otherEnd = atStart ? q.points[q.points.length - 1] : q.points[0];
      const d = [otherEnd[0] - moved.x, otherEnd[1] - moved.y];
      const order = Object.keys(BUBBLE_PORTS).sort((a2, b2) => dot(BUBBLE_PORTS[b2], d) - dot(BUBBLE_PORTS[a2], d));
      const portId = order.find(x => !usedPorts.has(x)) || order[0];
      const P = ports.find(x => x.id === portId);
      const otherConn = atStart ? q.to : q.from;
      let otherDir = 'any';
      if (otherConn && otherConn.port !== 'tee') {
        const oc = doc.get(otherConn.item);
        if (oc && oc.type === 'component') { const op = PID.Symbols.portsWorld(oc, defOf(doc, oc.symbol)).find(x => x.id === otherConn.port); if (op) otherDir = op.dir; }
      }
      const pts = PID.Route.ortho([P.x, P.y], P.dir, otherEnd, otherDir, { boxA: PID.Symbols.bboxWorld(moved, sp.def), grid: GRID });
      doc.update(q.id, atStart ? { points: pts, from: { item: tx.id, port: portId } } : { points: pts.slice().reverse(), to: { item: tx.id, port: portId } });
    }
    void oldPorts;
  }

  /* ================================================================================================================
   * Plans (ops) and insertion
   * ============================================================================================================== */

  function aiedit() { return PID.AIEdit && PID.AIEdit._helpers && PID.AIEdit._helpers.ops ? PID.AIEdit : null; }

  /** Ops for a template request: [{op:'template', …}] or native AIEdit ops (pump / PSV on equipment). */
  function plan(id, opts) {
    opts = opts || {};
    const doc = opts.doc || appDoc();
    const t = get(id);
    if (!t || !doc) return [];
    const target = opts.target ? findTarget(doc, opts.target) : null;
    if (target && target.type === 'component') {
      const def = defOf(doc, target.symbol);
      const tag = target.tag;
      if (t.id === 'pumpStation' && /^pump\./.test(target.symbol) && tag) {
        const ops = [];
        const onLine = (side, re) => {
          const ps = doc.connectedPipes(target.id).filter(isProcPipe);
          const p = ps.find(x => (side === 'in' ? x.to && x.to.item === target.id : x.from && x.from.item === target.id));
          if (!p) return [];
          const run = side === 'in' ? runTo(doc, p) : runFrom(doc, p);
          return run.map(q => doc.get(side === 'in' ? q.from && q.from.item : q.to && q.to.item)).filter(c => c && c.type === 'component' && re.test(c.symbol));
        };
        if (!onLine('in', /strainer/).length) ops.push({ op: 'insertInline', on: `${tag} suction`, kind: 'pipe.strainer.y' });
        if (!onLine('in', /^valve\.(gate|ball|butterfly|plug)/).length) ops.push({ op: 'insertInline', on: `${tag} suction`, kind: 'gateValve' });
        if (!onLine('out', /^valve\.check/).length) ops.push({ op: 'insertInline', on: `${tag} discharge`, kind: 'checkValve' });
        if (!onLine('out', /^valve\.(gate|ball|butterfly|plug|globe)/).length) ops.push({ op: 'insertInline', on: `${tag} discharge`, kind: 'gateValve' });
        if (!/\d[A-Z]$/.test(up(tag))) ops.push({ op: 'replaceWithParallel', tag, count: 2, standby: true });
        return ops;
      }
      if (t.id === 'psvStation' && tag && !/^pump\./.test(target.symbol)) {
        return [{ op: 'relief', on: tag, to: opts.to || 'FLARE', set: opts.setp || undefined }];
      }
      void def;
    }
    const spec = { op: 'template', id: t.id };
    for (const k of ['target', 'variable', 'loc', 'fail', 'to', 'setp', 'tag']) if (opts[k] !== undefined && opts[k] !== null && opts[k] !== '') spec[k] = isObj(opts[k]) ? opts[k].id : opts[k];
    if (opts.at) spec.at = { x: clean(opts.at.x), y: clean(opts.at.y) };
    return [spec];
  }

  /** Insert a template on the open drawing as one undo step. opts: {target, at, variable, loc, fail, to, setp, doc, quiet} */
  function insert(id, opts) {
    opts = opts || {};
    const doc = opts.doc || appDoc();
    const t = get(id);
    if (!t || !doc) return { ok: false, errors: ['Unknown template.'] };
    const ops = plan(id, Object.assign({}, opts, { doc }));
    const label = `Template: ${t.name}`;
    let res;
    const A = aiedit();
    if (A) {
      res = A.apply(ops, { label, doc });
      res.ok = !!res.applied;
    } else {
      const snap = doc.toJSON();
      try {
        const r = run(doc, ops[0]);
        doc.commit(label);
        res = { ok: true, applied: true, ids: r.ids, warnings: r.warnings, changes: [{ ok: true, text: r.text }] };
        if (PID.Editor && PID.Editor.select) safe(() => { PID.Editor.select(r.ids.filter(x => (doc.get(x) || {}).type === 'component')); PID.Editor.zoomToItems && PID.Editor.zoomToItems(r.ids); });
      } catch (e) {
        doc.load(snap, 'undo');
        res = { ok: false, errors: [str(e && e.message) || 'The template could not be inserted.'] };
      }
    }
    if (!opts.quiet) {
      if (res.ok) {
        const w = (res.warnings || []).filter(x => !/overlaps/.test(x)), miss = (res.changes || []).filter(c => !c.ok);
        const note = miss.length ? `${miss.length} of ${res.changes.length} parts left out: ${miss[0].error}` : w[0] || '';
        UI.toast(`${t.name} inserted${note ? ' — ' + note.replace(/\.$/, '') : ''}. Undo with ${PID.Commands.format('Ctrl+Z')}.`, { type: miss.length ? 'warn' : 'success', timeout: note ? 6000 : 3500 });
      } else {
        const why = (res.errors && res.errors[0]) || 'it does not fit here';
        UI.toast(`${t.name} could not be inserted: ${why.replace(/^.*?: /, '')}`, { type: 'error', timeout: 6000 });
      }
    }
    return res;
  }

  /* ================================================================================================================
   * Chat phrases
   * ============================================================================================================== */

  const PHRASES = [
    [/\bcascade\b/, 'cascade'],
    [/\bsplit[\s-]*range\b/, 'splitRange'],
    [/\bratio\s+(control|loop|controller|station)\b|\b(flow\s+)?ratio\b.*\bcontrol/, 'ratio'],
    [/\bfeed[\s-]*forward\b/, 'feedforward'],
    [/\b(override|selector|low[\s-]*select(or)?|high[\s-]*select(or)?)\b/, 'override'],
    [/\b(control[\s-]*valve|cv)\s+(station|manifold|set|assembly)\b/, 'cvStation'],
    [/\bpump(ing)?\s+station\b|\bduty\s*\/?\s*standby\s+pump\s+station\b/, 'pumpStation'],
    [/\b(psv|prv|relief(\s+valve)?|safety\s+valve)\s+station\b/, 'psvStation'],
    [/\b(steam\s+)?trap\s+station\b/, 'trapStation'],
    [/\bsampl(e|ing)\s+(point|connection|station)\b/, 'samplePoint'],
    [/\b(simple\s+)?feedback\s+(control\s+)?(loop|control)\b|\bcontrol\s+loop\s+template\b|\bsingle[\s-]loop\s+control\b/, 'feedback'],
  ];
  const VAR_WORDS = [[/\btemp(erature)?s?\b|\bheat(ing)?\b/, 'T'], [/\blevels?\b/, 'L'], [/\bpressures?\b/, 'P'], [/\bflows?\b/, 'F'], [/\b(ph|analy[sz](er|is)|o2|oxygen|composition|conductivity)\b/, 'A']];

  /** 'add a cascade control on R-201 temperature' -> {id, target, variable, at?} | null */
  function parse(text, doc) {
    doc = doc || appDoc();
    const n = str(text).toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
    if (!n || /->|→|=>/.test(n)) return null;
    if (/^(explain|describe|what|why|how)\b/.test(n)) return null;
    let id = null;
    for (const [re, tid] of PHRASES) if (re.test(n)) { id = tid; break; }
    if (!id) return null;
    // "check valve" etc. inside an ordinary edit is not a template request
    const out = { id };
    for (const [re, v] of VAR_WORDS) if (re.test(n.replace(/\bflow\s+ratio\b/, ''))) { out.variable = v; break; }
    if (id === 'cascade' && out.variable === 'F') out.variable = 'T';
    // target: a tag or a line number on the drawing
    if (doc) {
      const raw = str(text);
      const K = t => up(t).replace(/[\s-]/g, '');
      const tags = new Map(doc.components().filter(c => c.tag).map(c => [K(c.tag), c]));
      const lines = new Set(doc.pipes().map(p => p.lineNo).filter(Boolean));
      for (const no of Array.from(lines).sort((a, b) => b.length - a.length)) {
        if (raw.toUpperCase().indexOf(up(no)) >= 0) { out.target = no; break; }
      }
      if (!out.target) {
        const re = /\b([A-Za-z]{1,4})[\s-]?(\d{2,5}[A-Za-z]?)\b/g;
        let m;
        while ((m = re.exec(raw))) {
          const k = K(m[1] + m[2]);
          if (tags.has(k)) { out.target = tags.get(k).tag; break; }
        }
      }
      if (!out.target) {
        const m = /\b(?:on|for|at|around|to)\s+(?:the\s+)?([A-Za-z]{1,4}[\s-]?\d{2,5}[A-Za-z]?)\b/i.exec(raw);
        if (m) out.missing = up(m[1]).replace(/^([A-Z]+)\s*(\d)/, '$1-$2');
      }
    }
    const fo = /\bfail[\s-]*(open|closed?|last|locked)\b|\b(fo|fc|fl)\b/.exec(n);
    if (fo) out.fail = /open|fo/.test(fo[0]) ? 'FO' : /last|locked|fl/.test(fo[0]) ? 'FL' : 'FC';
    if (/\bdcs\b/.test(n)) out.loc = 'dcs';
    else if (/\bfield\b/.test(n)) out.loc = 'field';
    if (/\batmospher/.test(n)) out.to = 'ATMOSPHERE';
    const sp = /\bset\s*(?:at|to|pressure)?\s*(\d+(?:\.\d+)?)\s*(barg|bar|psig|psi|kpa|mpa)?/.exec(n);
    if (sp) out.setp = sp[1] + ' ' + (sp[2] || 'barg').toUpperCase().replace('BARG', 'barg').replace('BAR', 'bar');
    return out;
  }

  /* ================================================================================================================
   * Thumbnails
   * ============================================================================================================== */

  const thumbs = new Map();
  function thumbnail(id) {
    if (thumbs.has(id)) return thumbs.get(id);
    let svg = '';
    try {
      const d = new PID.Doc(PID.Model.defaultDoc(), { silent: true });
      run(d, { id, at: { x: 0, y: 0 } });
      const g = document.createElementNS(PID.svgNS, 'g');
      PID.Render.renderStatic(d, g, { jumps: false });
      const b = d.bounds() || { x: -100, y: -100, w: 200, h: 200 };
      const pad = 12;
      svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x - pad} ${b.y - pad} ${b.w + 2 * pad} ${b.h + 2 * pad}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${g.innerHTML}</svg>`;
    } catch (e) {
      console.warn('[PID.Templates] thumbnail failed for', id, e);
      svg = UI.icon('template', 28);
    }
    thumbs.set(id, svg);
    return svg;
  }

  /* ================================================================================================================
   * Palette section, drag & drop, dialog
   * ============================================================================================================== */

  const esc = s => PID.escapeHTML(str(s));
  function tileHTML(t, ctx) {
    return `<div class="pal-tile pal-tpl" role="button" tabindex="-1" draggable="true" data-tpl="${esc(t.id)}" data-key="${esc(ctx + ':tpl:' + t.id)}" ` +
      `aria-label="${esc(t.name)} template" data-tip="${esc(t.description)}" data-tip-pos="right">` +
      `<span class="tpl-thumb">${thumbnail(t.id)}</span><span class="pal-name">${esc(t.name)}</span></div>`;
  }
  function gridFor(list, ctx) { return `<div class="tpl-grid">${list.map(t => tileHTML(t, ctx)).join('')}</div>`; }

  /** Palette hook (js/palette.js): the 'Templates' section (helpers.sectionHTML from the palette). */
  function paletteSection(h) {
    if (!h || typeof h.sectionHTML !== 'function') return '';
    const actions = `<div class="pal-sec-actions"><button type="button" class="icon-btn sm tpl-open" aria-label="Template options" title="Insert a template with options…">${UI.icon('settings', 13)}</button></div>`;
    const loops = T.filter(t => t.group === 'Control loops'), stations = T.filter(t => t.group === 'Stations');
    const inner = `<div class="tpl-sub">Control loops</div>${gridFor(loops, 'tpl')}<div class="tpl-sub">Stations</div>${gridFor(stations, 'tpl')}` +
      `<div class="pal-hint tpl-hint">Click to insert (onto the selected line or equipment), or drag onto a line, a vessel or empty space. Right-click for options.</div>`;
    return h.sectionHTML(SEC, SEC, T.length, inner, { actions, cls: 'pal-sec-tpl' });
  }
  /** Palette search hook: matching templates as a result group. */
  function searchSection(q) {
    const words = str(q).toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return '';
    const hits = T.filter(t => { const hay = `${t.name} ${t.group} ${t.keywords} template typical`.toLowerCase(); return words.every(w => hay.includes(w)); });
    if (!hits.length) return '';
    return `<div class="pal-res-head">Templates <span class="pal-sec-count">${hits.length}</span></div>${gridFor(hits, 'tplsearch')}`;
  }

  /** Where a click-insert goes: the selected pipe / equipment, else free space at the view centre. */
  function selectionTarget(t) {
    const E = PID.Editor;
    const d = appDoc();
    if (!E || !d) return null;
    const sel = E.selection.map(id => d.get(id)).filter(Boolean);
    if (sel.length !== 1) return null;
    const it = sel[0];
    if (it.type === 'pipe' && isProcPipe(it)) return it.id;
    if (it.type === 'component' && (isEquip(d, it) || (isPassComp(d, it) && t.id !== 'pumpStation'))) {
      if (t.id === 'pumpStation' && !/^pump\./.test(it.symbol)) return null;
      return it.id;
    }
    return null;
  }

  function quickInsert(id, opts) {
    const t = get(id);
    if (!t) return null;
    const target = selectionTarget(t);
    return insert(id, Object.assign({ target }, opts || {}));
  }

  function targetLabel(doc, target) {
    const it = target ? findTarget(doc, target) : null;
    if (!it) return 'Free space at the centre of the view';
    if (it.type === 'pipe') return `Line ${it.lineNo || '(no line number)'} — inserted into the line`;
    return `${it.tag || defOf(doc, it.symbol).name} — ${isEquip(doc, it) ? 'attached to the equipment' : 'on its line'}`;
  }

  /** Template gallery / options dialog. */
  async function openDialog(id) {
    const d = appDoc();
    if (!d) return null;
    let cur = get(id) || T[0];
    const vals = { variable: cur.defVar || 'F', loc: 'panel', fail: 'FC', to: 'FLARE', setp: '' };
    const target0 = selectionTarget(cur);
    const body = UI.el('div', { class: 'tpl-dialog' });
    const list = UI.el('div', { class: 'tpl-dlg-list', role: 'listbox', 'aria-label': 'Templates' });
    const side = UI.el('div', { class: 'tpl-dlg-side' });
    body.appendChild(list); body.appendChild(side);
    const renderList = () => {
      list.textContent = '';
      let grp = '';
      for (const t of T) {
        if (t.group !== grp) { grp = t.group; list.appendChild(UI.el('div', { class: 'tpl-dlg-grp' }, grp)); }
        const b = UI.el('button', { type: 'button', class: 'tpl-dlg-item' + (t === cur ? ' active' : ''), role: 'option', 'aria-selected': String(t === cur) });
        b.innerHTML = `<span class="tpl-dlg-thumb">${thumbnail(t.id)}</span><span class="tpl-dlg-name">${esc(t.name)}</span>`;
        b.addEventListener('click', () => { cur = t; if (t.defVar) vals.variable = t.defVar; renderList(); renderSide(); });
        list.appendChild(b);
      }
    };
    const field = (label, ctrl, hint) => UI.el('div', { class: 'field' }, UI.el('label', {}, label), ctrl, hint ? UI.el('div', { class: 'field-hint' }, hint) : null);
    const select = (key, options) => {
      const s = UI.el('select', { class: 'select' });
      for (const [v, l] of options) s.appendChild(UI.el('option', { value: v }, l));
      s.value = vals[key];
      s.addEventListener('change', () => { vals[key] = s.value; });
      return s;
    };
    const renderSide = () => {
      side.textContent = '';
      side.appendChild(UI.el('div', { class: 'tpl-dlg-title' }, cur.name));
      side.appendChild(UI.el('div', { class: 'tpl-dlg-desc' }, cur.description));
      const pv = UI.el('div', { class: 'tpl-dlg-preview' });
      pv.innerHTML = thumbnail(cur.id);
      side.appendChild(pv);
      if (cur.vars && cur.vars.length > 1) side.appendChild(field(cur.id === 'cascade' ? 'Master variable' : 'Controlled variable', select('variable', VAR_OPTS.filter(o => cur.vars.indexOf(o[0]) >= 0))));
      if (cur.loop) side.appendChild(field('Controllers', select('loc', LOC_OPTS)));
      if (cur.loop || cur.id === 'cvStation') side.appendChild(field('Control valve on air failure', select('fail', FAIL_OPTS)));
      if (cur.id === 'psvStation') {
        side.appendChild(field('Discharge to', select('to', [['FLARE', 'Flare header'], ['ATMOSPHERE', 'Atmosphere (safe location)'], ['VENT HEADER', 'Vent header']])));
        const inp = UI.el('input', { class: 'input', placeholder: 'e.g. 10 barg', value: vals.setp });
        inp.addEventListener('input', () => { vals.setp = inp.value; });
        side.appendChild(field('Set pressure', inp));
      }
      const tg = selectionTarget(cur);
      side.appendChild(UI.el('div', { class: 'tpl-dlg-target' }, UI.el('strong', {}, 'Goes to: '), targetLabel(d, tg)));
    };
    renderList(); renderSide();
    void target0;
    return new Promise(resolve => {
      UI.modal({
        title: 'Insert control template', body, width: 760, className: 'tpl-modal',
        onClose: () => resolve(null),
        buttons: [
          { label: 'Cancel' },
          { label: 'Insert', primary: true, onClick: () => { const r = quickInsert(cur.id, Object.assign({}, vals)); resolve(r); return true; } },
        ],
      });
    });
  }

  function onPaletteClick(e) {
    const opt = e.target.closest && e.target.closest('.tpl-open');
    if (opt) { e.preventDefault(); e.stopPropagation(); openDialog(); return; }
    const t = e.target.closest && e.target.closest('[data-tpl]');
    if (!t) return;
    e.preventDefault();
    if (e.shiftKey || e.altKey) openDialog(t.dataset.tpl); else quickInsert(t.dataset.tpl);
  }
  function onPaletteKey(e) {
    const t = e.target.closest && e.target.closest('[data-tpl]');
    if (!t || e.target !== t) return;
    if ((e.key === 'Enter' || e.key === ' ') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); e.stopPropagation();
      if (e.shiftKey) openDialog(t.dataset.tpl); else quickInsert(t.dataset.tpl);
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault(); e.stopPropagation();
      const r = t.getBoundingClientRect();
      tileMenu(t.dataset.tpl, r.left + 20, r.top + r.height / 2);
    }
  }
  function tileMenu(id, x, y) {
    const t = get(id);
    if (!t) return;
    const tg = selectionTarget(t);
    UI.contextMenu(x, y, [
      { type: 'header', label: t.name },
      { label: tg ? 'Insert on the selection' : 'Insert at view centre', icon: 'plus', shortcut: 'Enter', onClick: () => quickInsert(id) },
      { label: 'Insert with options…', icon: 'settings', shortcut: 'Shift+Enter', onClick: () => openDialog(id) },
      '-',
      { label: 'Ask the Assistant…', icon: 'sparkles', disabled: !PID.Chat, onClick: () => { if (PID.Chat) { PID.Chat.open({ focus: true }); const i = PID.Chat._state && PID.Chat._state.input; if (i) { i.value = `Add a ${t.name.toLowerCase()} on `; i.dispatchEvent(new Event('input')); } } } },
    ], { focusFirst: true });
  }
  function onPaletteContext(e) {
    const t = e.target.closest && e.target.closest('[data-tpl]');
    if (!t) return;
    e.preventDefault(); e.stopPropagation();
    tileMenu(t.dataset.tpl, e.clientX, e.clientY);
  }

  // drag & drop onto the canvas
  const drag = { id: null, hint: '' };
  function onDragStart(e) {
    const t = e.target.closest && e.target.closest('[data-tpl]');
    if (!t || !e.dataTransfer) return;
    e.stopPropagation();
    drag.id = t.dataset.tpl;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(MIME, drag.id);
    e.dataTransfer.setData('text/plain', 'pid-template:' + drag.id);
    t.classList.add('dragging');
  }
  function onDragEnd(e) {
    const t = e.target.closest && e.target.closest('[data-tpl]');
    if (t) t.classList.remove('dragging');
    drag.id = null;
    clearDropHint();
  }
  const isTplDrag = e => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf(MIME) >= 0);
  function dropTarget(e) {
    const E = PID.Editor, d = appDoc();
    if (!E || !d) return { at: null, target: null };
    const at = E.screenToWorld(e.clientX, e.clientY);
    const t = get(drag.id);
    const hit = safe(() => E.hitTest(e.clientX, e.clientY), null);
    let target = null;
    const it = hit && hit.id ? d.get(hit.id) : (hit && hit.item) || null;
    if (it && it.type === 'pipe' && isProcPipe(it) && (!t || t.id !== 'pumpStation')) target = it;
    else if (it && it.type === 'component' && isEquip(d, it) && t && (t.loop || t.id === 'samplePoint' || (t.id === 'pumpStation' && /^pump\./.test(it.symbol)) || (t.id === 'psvStation' && !/^pump\./.test(it.symbol)))) target = it;
    else if (!it) {
      // near a pipe (within 8 px)
      const tol = E.px ? E.px(8) : 8;
      for (const p of d.pipes()) {
        if (!isProcPipe(p) || PID.LayerLib.isHidden(p, d)) continue;
        const pts = p.points;
        for (let i = 0; i < pts.length - 1; i++) if (PID.Geom.distToSegment([at.x, at.y], pts[i], pts[i + 1]).d < tol) { target = p; break; }
        if (target) break;
      }
    }
    return { at, target };
  }
  function onCanvasDragOver(e) {
    if (!isTplDrag(e)) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const { target } = dropTarget(e);
    const d = appDoc();
    const t = get(drag.id);
    const hint = !t ? 'Release to insert the template' : target
      ? (target.type === 'pipe' ? `Release to insert the ${t.name.toLowerCase()} into line ${target.lineNo || ''}` : `Release to attach the ${t.name.toLowerCase()} to ${target.tag || defOf(d, target.symbol).name}`)
      : `Release to place the ${t.name.toLowerCase()} here`;
    if (hint !== drag.hint) { drag.hint = hint; safe(() => PID.Editor.setStatus(hint)); }
    highlightTarget(target);
  }
  function onCanvasDrop(e) {
    if (!isTplDrag(e)) return;
    e.preventDefault(); e.stopPropagation();
    const id = e.dataTransfer.getData(MIME) || drag.id;
    drag.id = id;
    const { at, target } = dropTarget(e);
    clearDropHint();
    insert(id, { target: target ? target.id : null, at });
    safe(() => PID.Editor.focus && PID.Editor.focus());
  }
  function onCanvasDragLeave(e) { if (isTplDrag(e) && !e.currentTarget.contains(e.relatedTarget)) clearDropHint(); }
  let hl = null;
  function highlightTarget(it) {
    const E = PID.Editor;
    if (!E || !E.overlayLayer) return;
    const g = E.overlayLayer('templates');
    const key = it ? it.id : '';
    if (hl === key) return;
    hl = key;
    while (g.firstChild) g.removeChild(g.firstChild);
    if (!it) return;
    const d = appDoc();
    if (it.type === 'pipe') {
      g.appendChild(PID.svg('polyline', { points: it.points.map(p => p.join(',')).join(' '), class: 'tpl-drop-line', fill: 'none' }));
    } else {
      const b = PID.Symbols.bboxWorld(it, defOf(d, it.symbol));
      g.appendChild(PID.svg('rect', { x: b.x - 6, y: b.y - 6, width: b.w + 12, height: b.h + 12, rx: 6, class: 'tpl-drop-box', fill: 'none' }));
    }
  }
  function clearDropHint() {
    drag.hint = '';
    highlightTarget(null);
    safe(() => PID.Editor && PID.Editor.setStatus && PID.Editor.setStatus(''));
  }

  /* ================================================================================================================
   * AIEdit op + chat handler
   * ============================================================================================================== */

  function registerOp() {
    const A = aiedit();
    if (!A || A.OPS.indexOf('template') >= 0) return;
    // the editor's own error class, so failures read like the other edit ops (no console noise)
    try { A._helpers.ops.remove(new PID.Doc(null, { silent: true }), { op: 'remove', lineNo: '__none__' }); } catch (e) { if (e && e.name === 'EditError') EditErrorCtor = e.constructor; }
    A.OPS.push('template');
    A._helpers.ops.template = (doc, o, ctx) => {
      const r = run(doc, o);
      if (ctx && ctx.warnings) ctx.warnings.push(...r.warnings);
      return { text: r.text, kind: 'add', focus: r.focus };
    };
    const desc = A.describeOp;
    A.describeOp = o => { const n = A.normOp ? A.normOp(o) : o; if (n && n.op === 'template') { const t = get(n.id); return `${t ? t.name : 'Template'}${n.target ? ' on ' + n.target : ''}`; } return desc(o); };
  }

  function chatHandler() {
    return {
      id: 'templates',
      match: text => !!parse(text),
      run: async (text, api) => {
        const d = appDoc();
        const p = parse(text, d);
        const t = get(p.id);
        if (p.missing && !p.target) {
          api.post({ kind: 'text', engine: 'offline', text: `${p.missing} is not on the drawing, so I cannot attach the **${t.name.toLowerCase()}** to it. Name a tag or line number from the sheet, select a line and ask again, or insert it from the **Templates** section of the palette.` });
          return;
        }
        if (!p.target) {
          const sel = selectionTarget(t);
          if (sel) { const it = d.get(sel); p.target = it.tag || it.lineNo || sel; }
        }
        const ops = plan(p.id, Object.assign({ doc: d }, p));
        const what = p.target ? ` on **${p.target}**` : ' in free space next to the drawing';
        const vw = p.variable && t.vars && t.vars.length > 1 ? ` (${(VARS[p.variable] || {}).word})` : '';
        const intro = ops.length && ops[0].op !== 'template'
          ? `Here is the **${t.name.toLowerCase()}**${what} as ${ops.length} change${ops.length === 1 ? '' : 's'}. Check the preview, then apply.`
          : `Here is a **${t.name.toLowerCase()}**${vw}${what}. Check the preview (highlighted on the sheet), then apply.`;
        if (PID.Chat && PID.Chat.proposeEdit) {
          api.hideProgress();
          const m = PID.Chat.proposeEdit(ops, { text: intro, origin: 'template', cardTitle: t.name, engine: 'offline' });
          if (m && api.fresh) api.fresh(m.id);
        }
      },
    };
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  let inited = false;
  function init() {
    if (inited) return true;
    inited = true;
    registerOp();
    const C = PID.Commands;
    if (C) {
      C.register('templates.open', { label: 'Control template…', icon: 'template', group: 'insert', shortcut: free(C, 'Alt+Shift+Q'), run: args => openDialog(args && args.id) });
      for (const t of T) C.register('templates.' + t.id, { label: t.name, icon: 'template', group: 'insert', run: args => insert(t.id, Object.assign({ target: selectionTarget(t) }, args || {})) });
    }
    const pal = document.getElementById('palette');
    if (pal) {
      pal.addEventListener('click', onPaletteClick, true);
      pal.addEventListener('keydown', onPaletteKey, true);
      pal.addEventListener('contextmenu', onPaletteContext, true);
      pal.addEventListener('dragstart', onDragStart, true);
      pal.addEventListener('dragend', onDragEnd, true);
    }
    const wrap = document.getElementById('canvas-wrap');
    if (wrap) {
      wrap.addEventListener('dragover', onCanvasDragOver, true);
      wrap.addEventListener('drop', onCanvasDrop, true);
      wrap.addEventListener('dragleave', onCanvasDragLeave, true);
    }
    if (PID.Chat && PID.Chat.hooks) PID.Chat.hooks.handlers.push(chatHandler());
    if (PID.Palette && PID.Palette.refresh) safe(() => PID.Palette.refresh());
    PID.bus.on('library:change', () => thumbs.clear());
    return true;
  }
  /** A shortcut only when no other command owns it. */
  function free(C, sc) { return C.all().some(c => [].concat(c.shortcut || []).indexOf(sc) >= 0) ? undefined : sc; }

  PID.Templates = {
    init, list: () => T.slice(), get, insert, run, plan, parse, thumbnail, openDialog, quickInsert,
    paletteSection, searchSection, menuItems: () => [{ command: 'templates.open' }, '-'].concat(T.map(t => ({ command: 'templates.' + t.id }))),
    VARS, MIME, _kit: buildKit, _findTarget: findTarget, _pickLine: pickLine,
  };

  // app.js MODULES entry 'AIPlus' starts templates.js, explain.js, vision.js and voice.js (each guarded)
  PID.AIPlus = PID.AIPlus || { parts: [], init() { for (const [name, fn] of this.parts) { try { fn(); } catch (e) { console.error('[PID.AIPlus] ' + name + ' failed:', e); } } return true; } };
  PID.AIPlus.parts.push(['Templates', () => PID.Templates.init()]);
})(window.PID);
