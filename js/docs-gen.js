/* P&ID Designer — docs-gen.js
 * PID.DocsGen: turns the drawing (all sheets) + process data into engineering document models. Pure: reads the doc, never
 * mutates it. The UI (js/docs.js) applies the user's stored cell edits on top and renders / prints / exports.
 *
 *   TYPES                      document types [{id, code, title, layout:'table'|'forms'|'loops'|'register', orient, …}]
 *   context(doc?)              shared analysis (merged sheets, AIReview.analyze, ProcData.analyze, report rows), cached per rev
 *   generate(typeId, ctx)      -> raw model (auto values only)
 *   store(doc) / blankStore()  doc.settings.docs (normalised copy): {v, meta, edits, extra, hidden, ai}
 *   build(typeId, doc?)        -> model with edits applied: {type, info, columns, rows | items, cover, stats}
 *   info(typeId, doc?, ctx?)   -> {docNo, rev, date, status, title, …} (register values override defaults)
 *   loopSVG(loop)              -> SVG string of an ISA-5.4 style loop diagram
 *   riskClass(r)               -> 'low'|'med'|'high'|''
 */
(function (PID) {
  'use strict';

  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).toUpperCase();
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const safe = (fn, d) => { try { const v = fn(); return v === undefined ? d : v; } catch (e) { return d; } };
  const uniq = xs => Array.from(new Set(xs.filter(x => x !== null && x !== undefined && x !== '')));
  const isNum = v => typeof v === 'number' && isFinite(v);
  const esc = s => PID.escapeHTML(str(s));

  /** Engineering number: 3 significant digits, no trailing zeros. */
  function fmt(v, unit) {
    if (!isNum(v)) return '';
    const a = Math.abs(v);
    let t;
    if (a >= 1000) t = Math.round(v).toLocaleString('en-US');
    else if (a >= 100) t = String(Math.round(v));
    else if (a >= 10) t = String(Math.round(v * 10) / 10);
    else if (a >= 1) t = String(Math.round(v * 100) / 100);
    else if (a === 0) t = '0';
    else t = String(Number(v.toPrecision(2)));
    return unit ? `${t} ${unit}` : t;
  }
  /** First number in a text ('6 barg' -> 6, '3 barg / FV' -> 3). */
  function numIn(s) {
    const m = /-?\d+(?:[.,]\d+)?/.exec(str(s));
    return m ? parseFloat(m[0].replace(',', '.')) : null;
  }

  /* ================================================================================================================
   * Document types
   * ============================================================================================================== */

  const TYPES = [
    { id: 'register', code: 'REG', title: 'Document Register', short: 'Register', layout: 'register', orient: 'portrait', icon: 'docs-register',
      blurb: 'Cover sheet and register of every document in the package (numbers, revisions, status).' },
    { id: 'equipment', code: 'EDS', title: 'Equipment Datasheets', short: 'Equipment datasheets', layout: 'forms', orient: 'portrait', icon: 'vessel', noun: ['datasheet', 'datasheets'],
      blurb: 'One datasheet per equipment item: service, design conditions, materials, performance and nozzle schedule.' },
    { id: 'instruments', code: 'IIX', title: 'Instrument Index', short: 'Instrument index', layout: 'table', orient: 'landscape', icon: 'instrument', noun: ['instrument', 'instruments'],
      blurb: 'ISA-style index of every tagged instrument, element and final control element.' },
    { id: 'instDatasheets', code: 'IDS', title: 'Instrument Datasheets', short: 'Instrument datasheets', layout: 'forms', orient: 'portrait', icon: 'docs-sheet', noun: ['datasheet', 'datasheets'],
      blurb: 'One datasheet per field instrument, control valve and relief valve, with process conditions.' },
    { id: 'loops', code: 'LD', title: 'Loop Diagrams', short: 'Loop diagrams', layout: 'loops', orient: 'landscape', icon: 'docs-loop', noun: ['loop', 'loops'],
      blurb: 'One loop sheet per control / monitoring loop: element → transmitter → controller → final element.' },
    { id: 'valves', code: 'VL', title: 'Valve List', short: 'Valve list', layout: 'table', orient: 'landscape', icon: 'valve', noun: ['valve', 'valves'],
      blurb: 'Every valve with type, size, line, actuator, fail and normal position.' },
    { id: 'lines', code: 'LL', title: 'Line List', short: 'Line list', layout: 'table', orient: 'landscape', icon: 'pipe', noun: ['line', 'lines'],
      blurb: 'Line no., from / to, size, spec, fluid, operating and design conditions, insulation and test pressure.' },
    { id: 'tieins', code: 'TIL', title: 'Tie-in List', short: 'Tie-in list', layout: 'table', orient: 'landscape', icon: 'link', noun: ['tie-in', 'tie-ins'],
      blurb: 'Interfaces with other units and existing plant: tie-in points, battery limits and off-page connections.' },
    { id: 'hazop', code: 'HAZ', title: 'HAZOP Worksheet', short: 'HAZOP worksheet', layout: 'table', orient: 'landscape', icon: 'docs-hazop', noun: ['deviation', 'deviations'],
      blurb: 'Nodes from the main lines and vessels, guide words NO / MORE / LESS / REVERSE / OTHER THAN, pre-filled from the drawing.' },
  ];
  const typeById = id => TYPES.find(t => t.id === id) || null;

  const VAR = {
    A: 'Analysis', B: 'Burner / combustion', C: 'Conductivity', D: 'Density', E: 'Voltage', F: 'Flow', G: 'Gauging', H: 'Hand',
    I: 'Current', J: 'Power', K: 'Time', L: 'Level', M: 'Moisture', N: 'User-defined', O: 'User-defined', P: 'Pressure', Q: 'Quantity',
    R: 'Radiation', S: 'Speed', T: 'Temperature', U: 'Multivariable', V: 'Vibration', W: 'Weight', X: 'Unclassified', Y: 'Event / state', Z: 'Position',
  };
  const LOC_TEXT = {
    field: 'Field', panel: 'Main control panel', panelBehind: 'Behind main panel', local: 'Local panel', localBehind: 'Behind local panel',
    dcs: 'DCS', dcsBehind: 'DCS (not accessible)', computer: 'Computer', plc: 'PLC',
  };
  const ZONE_OF = loc => (/^(panel|dcs|computer|plc)/.test(loc) ? 'room' : /^local/.test(loc) ? 'local' : 'field');
  const SIGNAL_TEXT = {
    electric: '4–20 mA', pneumatic: '3–15 psig', software: 'Fieldbus / data link', hydraulic: 'Hydraulic', capillary: 'Capillary',
    electromagnetic: 'Wireless / EM', mechanical: 'Mechanical link',
  };
  const FAIL_TEXT = { FC: 'Fail closed (FC)', FO: 'Fail open (FO)', FL: 'Fail last (FL)', FI: 'Fail indeterminate (FI)' };

  /* ================================================================================================================
   * Store (doc.settings.docs)
   * ============================================================================================================== */

  function blankStore() { return { v: 1, meta: {}, edits: {}, extra: {}, hidden: {}, ai: {} }; }
  /** Normalised copy of the stored documents data (never null). */
  function normStore(raw) {
    const s = blankStore();
    if (!isObj(raw)) return s;
    if (isObj(raw.meta)) for (const k in raw.meta) if (raw.meta[k] !== null && raw.meta[k] !== undefined) s.meta[k] = str(raw.meta[k]);
    if (isObj(raw.edits)) {
      for (const t in raw.edits) {
        if (!isObj(raw.edits[t])) continue;
        for (const r in raw.edits[t]) {
          if (!isObj(raw.edits[t][r])) continue;
          for (const c in raw.edits[t][r]) {
            const v = raw.edits[t][r][c];
            if (v === null || v === undefined) continue;
            ((s.edits[t] = s.edits[t] || {})[r] = s.edits[t][r] || {})[c] = str(v);
          }
        }
      }
    }
    if (isObj(raw.extra)) {
      for (const t in raw.extra) {
        if (!Array.isArray(raw.extra[t])) continue;
        s.extra[t] = raw.extra[t].filter(x => isObj(x) && x.key).map(x => ({
          key: str(x.key), after: str(x.after), group: str(x.group), src: str(x.src) || 'user', cells: isObj(x.cells) ? Object.assign({}, x.cells) : {},
        }));
      }
    }
    if (isObj(raw.hidden)) for (const t in raw.hidden) if (Array.isArray(raw.hidden[t])) s.hidden[t] = uniq(raw.hidden[t].map(str));
    if (isObj(raw.ai)) for (const k in raw.ai) s.ai[k] = raw.ai[k];
    return s;
  }
  function store(doc) {
    doc = doc || (PID.app && PID.app.doc);
    return normStore(doc && doc.settings ? doc.settings.docs : null);
  }

  /** Migration hook: keep a stored documents object well-formed (absent stays absent). */
  function migrateDoc(out) {
    if (!out || !isObj(out.settings) || out.settings.docs === undefined) return;
    if (!isObj(out.settings.docs)) { delete out.settings.docs; return; }
    out.settings.docs = normStore(out.settings.docs);
  }
  if (PID.Model) {
    if (!Array.isArray(PID.Model.migrateHooks)) PID.Model.migrateHooks = [];
    if (PID.Model.migrateHooks.indexOf(migrateDoc) < 0) PID.Model.migrateHooks.push(migrateDoc);
  }

  /* ================================================================================================================
   * Context: one merged doc for every sheet + shared analysis
   * ============================================================================================================== */

  let CACHE = null;

  function mergedDoc(doc) {
    const sheets = doc.data && doc.data.sheets;
    const tbOf = sh => (sh && sh.titleBlock) || {};
    const single = !isObj(sheets) || !Array.isArray(sheets.list) || sheets.list.length < 2;
    const sheetOf = new Map();
    if (single) {
      const info = { id: 'main', name: 'Sheet 1', dwg: str(tbOf(doc.sheet).drawingNo), sheetNo: str(tbOf(doc.sheet).sheetNo) };
      for (const it of doc.items) sheetOf.set(it.id, info);
      return { M: doc, sheetOf, sheetList: [info], multi: false };
    }
    const base = doc.toJSON();
    const items = [];
    const used = new Set();
    const sheetList = [];
    let x = 0;
    for (const e of base.sheets.list) {
      const live = e.id === base.sheets.active;
      const sh = live ? base.sheet : (e.sheet || {});
      const its = live ? base.items : (e.items || []);
      const info = { id: e.id, name: str(e.name) || `Sheet ${sheetList.length + 1}`, dwg: str(tbOf(sh).drawingNo), sheetNo: str(tbOf(sh).sheetNo), active: live };
      sheetList.push(info);
      const remap = new Map();
      for (const raw of its) if (raw && raw.id) remap.set(raw.id, used.has(raw.id) ? `${e.id}~${raw.id}` : raw.id);
      const dx = x;
      x += (+sh.width || 1587) + 400;
      for (const raw of its) {
        if (!raw || !raw.id) continue;
        const it = PID.clone(raw);
        it.id = remap.get(raw.id);
        used.add(it.id);
        if (it.type === 'pipe') {
          it.points = (it.points || []).map(q => [(+q[0] || 0) + dx, +q[1] || 0]);
          for (const end of ['from', 'to']) if (it[end] && it[end].item) it[end] = Object.assign({}, it[end], { item: remap.get(it[end].item) || it[end].item });
        } else if (it.x !== undefined) it.x = (+it.x || 0) + dx;
        items.push(it);
        sheetOf.set(it.id, info);
      }
    }
    const json = Object.assign({}, base, { items });
    delete json.sheets;
    return { M: new PID.Doc(json, { silent: true }), sheetOf, sheetList, multi: true };
  }

  function context(doc) {
    doc = doc || (PID.app && PID.app.doc);
    if (!doc) return null;
    const sheetsSig = doc.data && doc.data.sheets ? str(doc.data.sheets.active) + ':' + (doc.data.sheets.list || []).length : '';
    if (CACHE && CACHE.doc === doc && CACHE.rev === doc.rev && CACHE.sheetsSig === sheetsSig && CACHE.items === doc.items) return CACHE.ctx;
    const ctx = buildContext(doc);
    CACHE = { doc, rev: doc.rev, sheetsSig, items: doc.items, ctx };
    return ctx;
  }

  function buildContext(doc) {
    const { M, sheetOf, sheetList, multi } = mergedDoc(doc);
    const A = PID.AIReview && PID.AIReview.analyze ? safe(() => PID.AIReview.analyze(M), null) : null;
    const P = PID.ProcData && PID.ProcData.analyze ? safe(() => PID.ProcData.analyze(M, { fresh: true }), null) : null;
    const rep = PID.Export && PID.Export.reportData ? safe(() => PID.Export.reportData(M), {}) : {};
    const byId = new Map(M.items.map(i => [i.id, i]));
    const defCache = new Map();
    const def = it => {
      if (!it) return { id: '', name: '', category: '' };
      if (!defCache.has(it.id)) defCache.set(it.id, safe(() => M.symbolDef(it), null) || PID.Symbols.get(it.symbol) || { id: it.symbol, name: it.symbol, category: '' });
      return defCache.get(it.id);
    };
    const lt = p => (PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : null) || { group: 'process' };
    const isSignal = p => lt(p).group === 'signal';
    const isProc = p => !isSignal(p) && p.lineType !== 'connection';
    const pipesAt = id => safe(() => M.connectedPipes(id), []);
    const tb = (doc.sheet && doc.sheet.titleBlock) || {};
    const ctx = {
      doc, M, A, P, rep, byId, def, isSignal, isProc, pipesAt, sheetOf, sheetList, multi, tb,
      project: PID.app && PID.app.project ? PID.app.project : null,
      dwg: id => (sheetOf.get(id) || sheetList[0] || {}).dwg || '',
      runOf: pid => (P && P.runByPipe ? P.runByPipe.get(pid) : null) || null,
      touch: id => (P && P.touch ? P.touch.get(id) : null) || [],
      calc: id => (P && P.calcs ? P.calcs.get(id) : null) || null,
    };
    ctx.label = id => itemLabel(ctx, id);
    ctx.fnOf = c => fnOf(ctx, c);
    ctx.instInfo = new Map();
    if (A && Array.isArray(A.inst)) for (const I of A.inst) ctx.instInfo.set(I.c.id, I);
    return ctx;
  }

  function itemLabel(ctx, id) {
    const it = id && ctx.byId.get(id);
    if (!it) return '';
    if (it.type === 'pipe') return it.lineNo || '';
    if (it.type !== 'component') return '';
    if (it.tag) return it.tag;
    const p = it.props || {};
    const t = [p.stream, p.ref].map(str).filter(Boolean).join(' ') || str(p.text) || str(p.label) || it.desc;
    if (t) return /^conn\./.test(it.symbol) ? `[${up(t)}]` : t;
    return ctx.def(it).name || '';
  }

  function fnOf(ctx, c) {
    const p = c.props || {};
    if (p.fn) return up(p.fn).replace(/[^A-Z]/g, '');
    const m = /^([A-Z]{1,5})-?\d/.exec(up(c.tag));
    return m ? m[1] : '';
  }
  function loopOfTag(c) {
    const p = c.props || {};
    if (str(p.loop).trim()) return str(p.loop).trim();
    const m = /^[A-Z]{1,5}-?(\d+)/.exec(up(c.tag));
    return m ? m[1] : '';
  }

  /** ISA role of a tagged component. */
  function roleOf(fn, def) {
    const f = up(fn);
    const cat = str(def && def.category);
    if (/^[A-Z]S[VE]$/.test(f) || cat === 'Relief & Regulators' && /^[A-Z]*S[VE]/.test(f)) return 'relief';
    if (/V$/.test(f) || cat === 'Actuated Valves') return 'final';
    const rest = f.length > 2 && 'DFJKQ'.indexOf(f[1]) >= 0 ? f.slice(2) : f.slice(1);
    if (/^(E|W)$/.test(rest) || cat === 'Primary Elements' && !/[TCI]/.test(rest)) return /G$/.test(rest) ? 'gauge' : 'element';
    if (/C/.test(rest)) return 'controller';
    if (/T/.test(rest)) return 'transmitter';
    if (/S/.test(rest)) return 'switch';
    if (/G/.test(rest)) return 'gauge';
    if (/I|R/.test(rest)) return 'indicator';
    if (/A/.test(rest)) return 'alarm';
    if (/Y/.test(rest)) return 'relay';
    if (/^H/.test(f) && /S/.test(rest)) return 'switch';
    return 'other';
  }
  const ROLE_TEXT = {
    element: 'Primary element', transmitter: 'Transmitter', controller: 'Controller', final: 'Final control element', switch: 'Switch',
    indicator: 'Indicator', gauge: 'Local gauge', alarm: 'Alarm', relay: 'Relay / converter', relief: 'Relief device', other: 'Instrument',
  };

  /** Alarm / trip levels written in the function letters: 'LAHH' -> ['HH'], 'PSL' -> ['L (switch)']. */
  function alarmsOf(fn) {
    const out = [];
    const re = /([AS])(HH|LL|H|L)/g;
    let m;
    const f = up(fn).slice(1);
    while ((m = re.exec(f))) out.push(m[1] === 'A' ? `Alarm ${m[2]}` : `Trip / switch ${m[2]}`);
    return out;
  }

  function describeFn(fn) {
    if (PID.Export && PID.Export.describeFunction) { const t = safe(() => PID.Export.describeFunction(fn), ''); if (t) return t; }
    return VAR[up(fn)[0]] || fn;
  }

  /* ---------- shared item facts ---------- */

  const sizeText = s => { const t = str(s).trim(); return /^\d+(\.\d+)?$/.test(t) ? `DN ${t}` : t; };
  const pText = v => (isNum(v) ? fmt(v, 'barg') : '');
  const tText = v => (isNum(v) ? fmt(v, '°C') : '');
  const mText = v => (isNum(v) ? fmt(v, 'kg/h') : '');

  /** Line facts for a pipe (its run in the process data, else the piece itself). */
  function lineFacts(ctx, pipe) {
    if (!pipe) return {};
    const run = ctx.runOf(pipe.id);
    const props = pipe.props || {};
    const fluidName = run && run.fluid ? run.fluid.name : '';
    return {
      run, lineNo: (run && run.lineNo) || str(pipe.lineNo), size: (run && run.sizeText) || str(props.size), spec: (run && run.specText) || str(props.spec),
      fluid: (run && run.fluidText) || str(props.fluid) || up(fluidName), insulation: str(props.insulation),
      P: run ? run.P : null, T: run ? run.T : null, m: run ? run.m : null, phase: run ? run.phase : null, rho: run && run.props ? run.props.rho : null,
      mu: run && run.props ? run.props.mu : null,
    };
  }

  /** The process pipe an in-line component sits in (first attached process pipe). */
  function inlinePipe(ctx, c) { return ctx.pipesAt(c.id).find(ctx.isProc) || null; }

  /** Text of a prop whose key matches (first non-empty). */
  function propBy(c, re) {
    const p = c.props || {};
    for (const k in p) if (re.test(k)) { const v = p[k]; if (v !== '' && v !== null && v !== undefined && typeof v !== 'boolean') return str(v).trim(); }
    return '';
  }
  /** 'KEY: VALUE' lines of a free-text data prop. */
  function dataLines(c) {
    const out = [];
    for (const line of str((c.props || {}).data).split(/\r?\n/)) {
      const m = /^\s*([^:]{2,40}):\s*(.+)$/.exec(line);
      if (m) out.push([cap(m[1].trim().toLowerCase()), m[2].trim()]);
      else if (line.trim()) out.push(['Note', line.trim()]);
    }
    return out;
  }
  const cap = s => str(s).replace(/^./, ch => ch.toUpperCase());

  /** What an instrument measures: {ids, equip, pipe, text}. */
  function measured(ctx, c) {
    const I = ctx.instInfo.get(c.id);
    const ids = I ? Array.from(I.measuresAll || I.measures || []) : [];
    const items = ids.map(id => ctx.byId.get(id)).filter(Boolean);
    const equip = items.find(it => it.type === 'component' && ctx.def(it).equipment && !ctx.def(it).instrument) || null;
    let pipe = items.find(it => it.type === 'pipe' && ctx.isProc(it)) || null;
    if (!pipe) {
      const el = items.find(it => it.type === 'component' && !ctx.def(it).equipment);
      if (el) pipe = inlinePipe(ctx, el);
    }
    if (!pipe && !equip) {
      // in-line instruments / valves: their own line
      const own = inlinePipe(ctx, c);
      if (own) pipe = own;
    }
    const lf = pipe ? lineFacts(ctx, pipe) : {};
    let text = '';
    if (equip) text = [equip.tag, str((equip.props || {}).service) || equip.desc].filter(Boolean).join(' ');
    else if (pipe) text = [lf.lineNo, lf.fluid].filter(Boolean).join(' ') || 'Process line';
    return { ids, equip, pipe, lf, text, ref: equip ? equip.tag : (lf.lineNo || '') };
  }

  /** Signal lines at a component: [{type, other, otherItem}]. */
  function signalsAt(ctx, c) {
    return ctx.pipesAt(c.id).filter(p => ctx.isSignal(p) && p.lineType !== 'connection').map(p => {
      const otherEnd = p.from && p.from.item === c.id ? p.to : p.from;
      return { type: p.lineType, other: otherEnd ? otherEnd.item : null, otherItem: otherEnd ? ctx.byId.get(otherEnd.item) : null };
    });
  }

  function locOf(ctx, c) {
    const d = ctx.def(c);
    if (d.instrument) return str((c.props || {}).loc) || 'field';
    return 'field';
  }

  /* ================================================================================================================
   * Instrument items (index, datasheets, loops)
   * ============================================================================================================== */

  function instrumentItems(ctx) {
    const out = [];
    for (const c of ctx.M.components()) {
      const d = ctx.def(c);
      const tagged = !!str(c.tag).trim();
      const cat = str(d.category);
      const ok = d.instrument || (tagged && (cat === 'Primary Elements' || cat === 'Actuated Valves' || cat === 'Relief & Regulators'));
      if (!ok || !tagged) continue;
      const fn = ctx.fnOf(c);
      const role = roleOf(fn, d);
      const loc = locOf(ctx, c);
      const sig = signalsAt(ctx, c);
      const meas = measured(ctx, c);
      const sigTypes = uniq(sig.map(s => s.type));
      let signal = sigTypes.map(t => SIGNAL_TEXT[t] || (PID.LineTypes.get(t) || {}).name || t).join(' / ');
      if (!signal) signal = role === 'gauge' ? 'Local' : role === 'element' ? '—' : '';
      if (role === 'final' && sigTypes.indexOf('pneumatic') >= 0 && sig.some(s => s.otherItem && ZONE_OF(locOf(ctx, s.otherItem)) !== 'field')) signal = '4–20 mA → I/P → 3–15 psig';
      let io = '—';
      if (ZONE_OF(loc) === 'field') {
        if (role === 'transmitter') io = 'AI';
        else if (role === 'switch') io = 'DI';
        else if (role === 'final') io = /^(X|H|U)/.test(fn) && !/C/.test(fn) ? 'DO' : 'AO';
        else if (role === 'alarm') io = 'DI';
      }
      const fail = str((c.props || {}).fail).toUpperCase();
      out.push({ c, d, fn, role, loc, zone: ZONE_OF(loc), sig, signal, io, meas, loop: loopOfTag(c), fail, alarms: alarmsOf(fn) });
    }
    out.sort((a, b) => str(a.loop).localeCompare(str(b.loop), undefined, { numeric: true }) || roleRank(a.role) - roleRank(b.role) || str(a.c.tag).localeCompare(str(b.c.tag), undefined, { numeric: true }));
    return out;
  }
  const ROLE_ORDER = ['element', 'transmitter', 'switch', 'gauge', 'indicator', 'alarm', 'controller', 'relay', 'final', 'relief', 'other'];
  const roleRank = r => { const i = ROLE_ORDER.indexOf(r); return i < 0 ? 99 : i; };

  /* ================================================================================================================
   * Generators
   * ============================================================================================================== */

  const COL = (key, label, w, extra) => Object.assign({ key, label, w }, extra || {});

  /* ---------- Instrument index ---------- */
  function genInstruments(ctx) {
    const columns = [
      COL('tag', 'Tag no.', 8, { mono: true, bold: true }), COL('loop', 'Loop', 5, { mono: true, center: true }), COL('desc', 'Instrument / function', 15),
      COL('service', 'Service', 15), COL('lineEquip', 'Line / equipment', 11, { mono: true }), COL('pid', 'P&ID no.', 9, { mono: true }),
      COL('location', 'Location', 8), COL('signal', 'Signal', 9), COL('io', 'I/O', 4, { center: true }), COL('range', 'Range / units', 9),
      COL('setpoints', 'Set point / alarms', 10), COL('remarks', 'Remarks', 12),
    ];
    const rows = instrumentItems(ctx).map(x => {
      const c = x.c;
      const desc = x.d.instrument ? describeFn(x.fn) || x.d.name : x.d.name;
      const sp = x.alarms.slice();
      if (x.role === 'controller') sp.unshift(str((c.props || {}).setp) ? `SP ${(c.props || {}).setp}` : 'SP (by DCS)');
      else if (str((c.props || {}).setp)) sp.unshift(`SP ${(c.props || {}).setp}`);
      if (x.role === 'relief') { const set = str((c.props || {}).set) || (ctx.calc(c.id) && isNum(ctx.calc(c.id).set) ? fmt(ctx.calc(c.id).set, 'barg') : ''); if (set) sp.unshift(`Set ${set}`); }
      const rem = [];
      if (x.fail) rem.push(FAIL_TEXT[x.fail] || x.fail);
      if (!x.sig.length && x.d.instrument && x.role !== 'gauge' && x.role !== 'indicator') rem.push('No signal line drawn');
      return {
        key: c.id, ids: [c.id],
        auto: {
          tag: c.tag, loop: x.loop, desc, service: x.meas.text, lineEquip: x.meas.ref, pid: ctx.dwg(c.id),
          location: LOC_TEXT[x.loc] || x.loc, signal: x.signal, io: x.io, range: str((c.props || {}).range), setpoints: sp.join('; '), remarks: rem.join('; '),
        },
      };
    });
    return { columns, rows };
  }

  /* ---------- Valve list ---------- */
  const VALVE_CATS = ['Valves', 'Actuated Valves', 'Relief & Regulators'];
  function actuatorOf(c, d) {
    const p = propBy(c, /^(actuator|operator|actuation|drive|act)$/i);
    if (p) return p;
    if (d.category === 'Actuated Valves') {
      if (/solenoid/i.test(d.name)) return 'Solenoid';
      if (/motor/i.test(d.name)) return 'Electric motor';
      if (/hydraulic/i.test(d.name)) return 'Hydraulic';
      if (/piston/i.test(d.name)) return 'Pneumatic piston';
      return 'Pneumatic diaphragm, spring return';
    }
    if (d.category === 'Relief & Regulators') return /regulator/i.test(d.name) ? 'Self-acting' : 'Spring loaded';
    if (/check/i.test(d.name)) return 'Self-acting';
    if (/butterfly|ball|plug/i.test(d.name)) return 'Manual (lever)';
    return 'Manual (handwheel)';
  }
  function genValves(ctx) {
    const columns = [
      COL('tag', 'Tag no.', 8, { mono: true, bold: true }), COL('type', 'Valve type', 13), COL('size', 'Size', 6, { center: true }),
      COL('lineNo', 'Line no.', 12, { mono: true }), COL('service', 'Fluid / service', 12), COL('pid', 'P&ID no.', 9, { mono: true }),
      COL('spec', 'Piping spec', 6, { center: true }), COL('actuator', 'Actuator / operator', 12), COL('fail', 'Fail pos.', 6, { center: true }),
      COL('normal', 'Normal pos.', 6, { center: true }), COL('opPT', 'Oper. P / T', 9), COL('cv', 'Cv (calc.)', 6, { center: true }), COL('remarks', 'Remarks', 10),
    ];
    const rows = [];
    for (const c of ctx.M.components()) {
      const d = ctx.def(c);
      if (!(VALVE_CATS.indexOf(d.category) >= 0 || /^valve\./i.test(d.id))) continue;
      const pipe = inlinePipe(ctx, c);
      const lf = lineFacts(ctx, pipe);
      const p = c.props || {};
      const fail = up(p.fail);
      let normal = '';
      if (p.nc === true || /^(nc|closed)$/i.test(str(p.state)) || p.normallyClosed === true) normal = 'NC';
      else if (d.category === 'Valves' && !/check/i.test(d.name)) normal = 'NO';
      const calc = ctx.calc(c.id);
      let cv = '';
      if (calc && isNum(calc.cv)) cv = fmt(calc.cv);
      const rem = [];
      const ball = PID.ValveData && PID.ValveData.isBall(d) ? PID.ValveData.summary(c) : '';
      if (ball) rem.push(ball);
      if (calc && calc.body && calc.body.nps) rem.push(`Proposed body ${calc.body.nps}"`);
      if (calc && calc.orifice && calc.orifice.letter) rem.push(`Orifice ${calc.orifice.letter} (API 526)`);
      if (/^relief\./.test(c.symbol) || d.category === 'Relief & Regulators') { const set = str(p.set) || (calc && isNum(calc.set) ? fmt(calc.set, 'barg') : ''); if (set) rem.push(`Set ${set}`); }
      rows.push({
        key: c.id, ids: [c.id],
        auto: {
          tag: c.tag || '', type: d.name, size: sizeText(str(p.size) || lf.size), lineNo: lf.lineNo, service: lf.fluid, pid: ctx.dwg(c.id), spec: lf.spec,
          actuator: actuatorOf(c, d), fail: fail ? fail : (d.category === 'Actuated Valves' ? '' : '—'), normal,
          opPT: [pText(lf.P), tText(lf.T)].filter(Boolean).join(' / '), cv, remarks: rem.join('; '),
        },
      });
    }
    rows.sort((a, b) => (a.auto.tag ? 0 : 1) - (b.auto.tag ? 0 : 1) || str(a.auto.tag).localeCompare(str(b.auto.tag), undefined, { numeric: true }));
    return { columns, rows };
  }

  /* ---------- Line list ---------- */
  /** The pieces of a pipe's line: its run in the process data and every piece with the same line number. */
  function linePieces(ctx, run, pipe) {
    if (!ctx.byLineNo) {
      ctx.byLineNo = new Map();
      for (const p of ctx.byId.values()) {
        const no = p.type === 'pipe' ? str(p.lineNo).trim().toUpperCase() : '';
        if (no) ctx.byLineNo.set(no, (ctx.byLineNo.get(no) || []).concat(p));
      }
    }
    const mine = str(pipe.lineNo).trim().toUpperCase();
    // a run can go on through a valve into a line with another number: that one has its own data
    const ofRun = (run && run.pieces ? run.pieces.map(id => ctx.byId.get(id)) : []).filter(p => p && (!mine || !str(p.lineNo).trim() || str(p.lineNo).trim().toUpperCase() === mine));
    return Array.from(new Set([pipe].concat(ofRun, ctx.byLineNo.get(mine) || [])));
  }
  function designOfEnds(ctx, run, pipe) {
    const ids = [];
    if (run) for (const e of [run.start, run.end]) if (e && e.comp) ids.push(e.comp.it.id);
    if (!ids.length && pipe) for (const e of [pipe.from, pipe.to]) if (e && e.item) ids.push(e.item);
    let P = null, Pt = '', T = null, Tt = '';
    // the line's own design conditions (Properties ▸ Piping class) win over the equipment at its ends
    const own = linePieces(ctx, run, pipe);
    for (const p of own) {
      const pr = p.props || {};
      const pn = numIn(pr.designP), tn = numIn(pr.designT);
      if (pn !== null && (P === null || pn > P)) { P = pn; Pt = `${pn} barg`; }
      if (tn !== null && (T === null || tn > T)) { T = tn; Tt = `${tn} °C`; }
    }
    if (P !== null || T !== null) return { P, Pt, T, Tt };
    for (const id of ids) {
      const it = ctx.byId.get(id);
      if (!it || it.type !== 'component' || !ctx.def(it).equipment) continue;
      const dp = propBy(it, /^(designpressure|design_pressure|pdesign)$/i), dt = propBy(it, /^(designtemp|designtemperature|design_temp|tdesign)$/i);
      const pn = numIn(dp), tn = numIn(dt);
      if (pn !== null && (P === null || pn > P)) { P = pn; Pt = dp; }
      if (tn !== null && (T === null || tn > T)) { T = tn; Tt = dt; }
    }
    return { P, Pt, T, Tt };
  }
  function genLines(ctx) {
    const columns = [
      COL('lineNo', 'Line no.', 13, { mono: true, bold: true }), COL('size', 'Size', 5, { center: true }), COL('spec', 'Spec', 5, { center: true }),
      COL('fluid', 'Fluid', 11), COL('phase', 'Phase', 5.5, { center: true }), COL('from', 'From', 9, { mono: true }), COL('to', 'To', 9, { mono: true }),
      COL('pid', 'P&ID no.', 8, { mono: true }), COL('opP', 'Oper. P (barg)', 6, { center: true }), COL('opT', 'Oper. T (°C)', 6, { center: true }),
      COL('flow', 'Flow (kg/h)', 6, { center: true }), COL('desP', 'Design P', 7, { center: true }), COL('desT', 'Design T', 7, { center: true }),
      COL('desMin', 'Min. design P / T', 7, { center: true }), COL('testP', 'Test P', 6, { center: true }), COL('testMedium', 'Test medium', 6.5, { center: true }),
      COL('insulation', 'Insul.', 6, { center: true }), COL('tracing', 'Tracing', 7.5, { center: true }), COL('pwht', 'PWHT', 5.5, { center: true }), COL('remarks', 'Remarks', 9),
    ];
    const src = Array.isArray(ctx.rep.lines) ? ctx.rep.lines : [];
    const rows = [];
    const nos = new Map();
    for (const r of src) { const n = str(r.lineNo).trim(); if (n) nos.set(n, (nos.get(n) || 0) + 1); }
    for (const r of src) {
      const pipe = ctx.byId.get(r._id);
      if (!pipe || pipe.lineType === 'connection') continue;
      const lf = lineFacts(ctx, pipe);
      const run = lf.run;
      const des = designOfEnds(ctx, run, pipe);
      const no = str(r.lineNo).trim();
      const phase = lf.phase === 'G' ? 'G' : lf.phase === 'L' ? 'L' : lf.phase === '2P' ? 'L/G' : '';
      const LD = PID.LineDataLib, x = LD.merge(linePieces(ctx, run, pipe));
      const spec = str(r.spec).trim(), cls = PID.SpecLib && PID.Specs && spec ? PID.Specs.get(ctx.doc, spec) : null;
      const need = LD.requiredTest(Object.assign({}, x, { designP: des.P, designT: des.T }), cls);
      const testP = isNum(x.testP) ? fmt(x.testP, 'barg') : need ? `min. ${fmt(Math.ceil(need.P * 10 - 1e-6) / 10, 'barg')}` : '';
      const name = (k, short) => (x[k] ? short || LD.BY_KEY[k].options.find(o => o[0] === x[k])[1] : '');
      const rem = [];
      if (pipe.lineType === 'utility') rem.push('Utility');
      if (r.pieces > 1) rem.push(`${r.pieces} pieces`);
      if (run && run.sizing && run.sizing.recommended && run.sizing.current && run.sizing.current.status && run.sizing.current.status !== 'ok') rem.push(`Sizing: ${run.sizing.recommended.size || 'check'}`);
      rows.push({
        key: no && nos.get(no) === 1 ? `L:${no}` : `p:${r._id}`, ids: [r._id],
        auto: {
          lineNo: no, size: sizeText(r.size), spec: str(r.spec), fluid: str(r.fluid) || lf.fluid, phase, from: str(r.from), to: str(r.to), pid: ctx.dwg(r._id),
          opP: isNum(x.opP) ? fmt(x.opP) : isNum(lf.P) ? fmt(lf.P) : '', opT: isNum(x.opT) ? fmt(x.opT) : isNum(lf.T) ? fmt(lf.T) : '', flow: isNum(lf.m) ? fmt(lf.m) : '',
          desP: des.Pt, desT: des.Tt,
          desMin: [x.designPmin !== null ? (x.designPmin <= -1 ? 'FV' : `${fmt(x.designPmin)} barg`) : '', x.designTmin !== null ? `${fmt(x.designTmin)} °C` : ''].filter(Boolean).join(' / '),
          testP, testMedium: name('testMedium', { H: 'Hydro', P: 'Pneu.', S: 'Service' }[x.testMedium]), insulation: [str(r.insulation) || x.insulation, x.insThk > 0 ? `${fmt(x.insThk)} mm` : ''].filter(Boolean).join(' '),
          tracing: [name('tracing'), x.tracing && x.traceT !== null ? `${fmt(x.traceT)} °C` : ''].filter(Boolean).join(' '), pwht: name('pwht', x.pwht === 'Y' ? 'Yes' : 'No'), remarks: rem.join('; '),
        },
      });
    }
    rows.sort((a, b) => (a.auto.lineNo ? 0 : 1) - (b.auto.lineNo ? 0 : 1) || str(a.auto.lineNo).localeCompare(str(b.auto.lineNo), undefined, { numeric: true }));
    return { columns, rows };
  }

  /* ---------- Tie-in list ---------- */
  function nearestPipe(ctx, c) {
    const b = safe(() => PID.Symbols.bboxWorld(c, ctx.def(c)), null);
    if (!b) return null;
    const pt = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    let best = null, bd = 90;
    for (const p of ctx.M.pipes()) {
      if (!ctx.isProc(p)) continue;
      for (let i = 1; i < p.points.length; i++) {
        const a = { x: p.points[i - 1][0], y: p.points[i - 1][1] }, q = { x: p.points[i][0], y: p.points[i][1] };
        const d = PID.Geom.distToSegment(pt, a, q).d;
        if (d < bd) { bd = d; best = p; }
      }
    }
    return best;
  }
  function genTieins(ctx) {
    const columns = [
      COL('no', 'Tie-in no.', 7, { mono: true, bold: true }), COL('type', 'Type', 10), COL('desc', 'Description / stream', 15),
      COL('dir', 'Flow', 4, { center: true }), COL('connects', 'Connects to', 12), COL('lineNo', 'Line no.', 12, { mono: true }),
      COL('size', 'Size', 5, { center: true }), COL('spec', 'Spec', 5, { center: true }), COL('fluid', 'Fluid', 10), COL('opPT', 'Oper. P / T', 8),
      COL('pid', 'P&ID no.', 8, { mono: true }), COL('method', 'Connection', 8), COL('status', 'Status', 6, { center: true }), COL('remarks', 'Remarks', 9),
    ];
    const rows = [];
    let n = 0;
    const next = () => `TI-${String(++n).padStart(3, '0')}`;
    for (const c of ctx.M.components()) {
      const s = c.symbol;
      const p = c.props || {};
      let type = '', desc = '', connects = '', dir = '', pipe = null;
      if (s === 'label.tiein') { type = 'Tie-in point'; pipe = nearestPipe(ctx, c); desc = c.desc || ''; }
      else if (s === 'label.batterylimit') { type = 'Battery limit'; pipe = inlinePipe(ctx, c); desc = str(p.text) === 'BL' ? '' : str(p.text); }
      else if (/^conn\.offpage\.(to|from)$/.test(s)) { type = 'Off-page connection'; desc = str(p.stream); connects = str(p.ref); }
      else if (/^conn\.flag\./.test(s)) { type = 'Stream connection'; desc = str(p.text); }
      else if (s === 'conn.utility') { type = 'Utility connection'; desc = str(p.text); }
      else continue;
      if (!pipe) pipe = ctx.pipesAt(c.id).find(ctx.isProc) || null;
      if (pipe && !dir && /^conn\./.test(s)) dir = pipe.to && pipe.to.item === c.id ? 'Out' : pipe.from && pipe.from.item === c.id ? 'In' : '';
      if (!dir && s === 'conn.offpage.to') dir = 'Out';
      if (!dir && s === 'conn.offpage.from') dir = 'In';
      const lf = lineFacts(ctx, pipe);
      if (!connects && pipe && lf.run) {
        const far = dir === 'In' ? lf.run.end : lf.run.start;
        if (far && far.comp && far.comp.it.id !== c.id) connects = ctx.label(far.comp.it.id);
      }
      const no = s === 'label.tiein' && str(p.text).trim() ? str(p.text).trim() : next();
      rows.push({
        key: c.id, ids: [c.id],
        auto: {
          no, type, desc: up(desc), dir, connects, lineNo: lf.lineNo || '', size: sizeText(lf.size), spec: lf.spec || '', fluid: lf.fluid || '',
          opPT: [pText(lf.P), tText(lf.T)].filter(Boolean).join(' / '), pid: ctx.dwg(c.id),
          method: type === 'Tie-in point' ? 'Flanged (TBC)' : type === 'Battery limit' ? 'Spec break / flange' : '', status: 'New', remarks: '',
        },
      });
    }
    return { columns, rows };
  }

  /* ---------- Equipment datasheets ---------- */
  const PORT_NAMES = {
    in: 'Inlet', out: 'Outlet', inlet: 'Inlet', outlet: 'Outlet', suction: 'Suction', discharge: 'Discharge', feed: 'Feed', top: 'Top',
    bottom: 'Bottom', vent: 'Vent', drain: 'Drain', overhead: 'Overhead vapour', reflux: 'Reflux', offgas: 'Off-gas', air: 'Air / gas inlet',
    harvest: 'Harvest / bottom outlet', jacketin: 'Jacket inlet', jacketout: 'Jacket outlet', shellin: 'Shell inlet', shellout: 'Shell outlet',
    tubein: 'Tube inlet', tubeout: 'Tube outlet', addr: 'Addition (right)', addl: 'Addition (left)', add: 'Addition', sample: 'Sample',
    relief: 'Relief', level: 'Level instrument', bottoms: 'Bottoms', side: 'Side draw', liquid: 'Liquid outlet', gas: 'Gas outlet',
    steam: 'Steam', condensate: 'Condensate', product: 'Product', recycle: 'Recycle', overflow: 'Overflow', instr: 'Instrument',
  };
  function portName(id) {
    const k = str(id).toLowerCase().replace(/[^a-z]/g, '');
    if (PORT_NAMES[k]) return PORT_NAMES[k] + (/\d+$/.test(id) ? ' ' + /\d+$/.exec(id)[0] : '');
    return cap(str(id).replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase());
  }
  function designCode(d) {
    const cat = str(d.category), n = str(d.name).toLowerCase(), id = str(d.id);
    if (cat === 'Pumps') return /centrifugal/.test(n) || /centrifugal/.test(id) ? 'API 610 / ISO 13709 (typical)' : 'API 674 / 675 / 676 (typical)';
    if (cat === 'Compressors & Blowers') return 'API 617 / 618 / 619 (typical)';
    if (cat === 'Heat Exchangers') return 'TEMA + ASME VIII Div. 1 (typical)';
    if (cat === 'Vessels & Tanks') return /tank/.test(n) || /^tank\./.test(id) ? 'API 650 (typical)' : 'ASME VIII Div. 1 (typical)';
    if (cat === 'Columns & Reactors' || cat === 'Separators & Filters') return 'ASME VIII Div. 1 (typical)';
    if (cat === 'Heating & Cooling') return /furnace|heater|fired/.test(n) ? 'API 560 (typical)' : '';
    if (cat === 'Drivers') return 'IEC 60034 (typical)';
    return '';
  }
  function fieldText(f, v) {
    if (v === null || v === undefined || v === '') return '';
    if (f.type === 'checkbox') return v ? 'Yes' : 'No';
    if (f.type === 'select') {
      const o = (PID.UI && PID.UI.normOptions ? PID.UI.normOptions(f.options) : []).find(x => String(x.value) === String(v));
      return o ? String(o.label) : String(v);
    }
    return str(v) + (f.unit ? ` ${f.unit}` : '');
  }
  const USED_PROPS = /^(service|duty|designpressure|design_pressure|designtemp|designtemperature|design_temp|material|moc|data|size|text|fn|loop|loc|locline|proc)$/i;

  function genEquipment(ctx) {
    const items = [];
    for (const c of ctx.M.components()) {
      const d = ctx.def(c);
      if (!d.equipment || d.instrument) continue;
      const p = c.props || {};
      const touch = ctx.touch(c.id);
      const runs = touch.map(t => t.run);
      const fluids = uniq(runs.map(r => r.fluidText || (r.fluid ? up(r.fluid.name) : '')));
      const Ps = runs.map(r => r.P).filter(isNum), Ts = runs.map(r => r.T).filter(isNum);
      const inFlow = touch.filter(t => t.dir === 'in').map(t => t.run.m).filter(isNum);
      const ins = uniq(ctx.pipesAt(c.id).filter(ctx.isProc).map(q => str((q.props || {}).insulation)));
      const service = str(p.service) || str(p.duty) || c.desc;
      const calc = ctx.calc(c.id);
      const qty = /[A-Z]$/.test(str(c.tag)) ? '1 (see sister units)' : '1';
      const general = [
        ['tag', 'Equipment tag', c.tag || ''], ['service', 'Service', up(service)], ['type', 'Equipment type', d.name], ['category', 'Category', d.category],
        ['pid', 'P&ID no.', ctx.dwg(c.id)], ['qty', 'Quantity', qty], ['location', 'Location / area', ''], ['code', 'Design code', designCode(d)],
      ];
      const design = [
        ['desP', 'Design pressure', propBy(c, /^(designpressure|design_pressure|pdesign)$/i)],
        ['desT', 'Design temperature', propBy(c, /^(designtemp|designtemperature|design_temp|tdesign)$/i)],
        ['opP', 'Operating pressure (max.)', Ps.length ? fmt(Math.max(...Ps), 'barg') : ''],
        ['opT', 'Operating temperature (max.)', Ts.length ? fmt(Math.max(...Ts), '°C') : ''],
        ['fluid', 'Fluid(s) handled', fluids.join(', ')],
        ['material', 'Material of construction', propBy(c, /^(material|moc|mat|materialofconstruction)$/i)],
        ['ca', 'Corrosion allowance', ''],
        ['insulation', 'Insulation', ins.join(', ') || ''],
      ];
      const perf = [];
      for (const [k, v] of dataLines(c)) perf.push([`data:${k.toLowerCase()}`, k, v]);
      if (inFlow.length) perf.push(['flowIn', 'Normal inlet flow', fmt(inFlow.reduce((s, v) => s + v, 0), 'kg/h')]);
      if (calc && calc.kind === 'pump') {
        if (isNum(calc.Q)) perf.push(['pQ', 'Rated flow (calc.)', fmt(calc.Q, 'm³/h')]);
        if (isNum(calc.H)) perf.push(['pH', 'Differential head (calc.)', fmt(calc.H, 'm')]);
        if (isNum(calc.npsha)) perf.push(['pNPSH', 'NPSH available (calc.)', fmt(calc.npsha, 'm')]);
        if (isNum(calc.Pshaft)) perf.push(['pPow', 'Shaft power (calc.)', fmt(calc.Pshaft, 'kW')]);
        if (isNum(calc.motor)) perf.push(['pMot', 'Motor rating (calc.)', fmt(calc.motor, 'kW')]);
      }
      if (calc && calc.kind === 'hx') {
        if (isNum(calc.Q)) perf.push(['hQ', 'Duty (calc.)', fmt(calc.Q, 'kW')]);
        if (isNum(calc.area)) perf.push(['hA', 'Required area (calc.)', fmt(calc.area, 'm²')]);
        if (isNum(calc.U)) perf.push(['hU', 'Overall U (assumed)', fmt(calc.U, 'W/m²·K')]);
      }
      for (const f of d.fields || []) {
        if (USED_PROPS.test(f.key)) continue;
        const t = fieldText(f, p[f.key]);
        if (t) perf.push([`f:${f.key}`, cap(f.label || f.key), t]);
      }
      if (!perf.length) perf.push(['capacity', 'Capacity / rating', ''], ['driver', 'Driver / power', '']);
      // nozzle schedule
      const nozRows = [];
      let n = 0;
      const pipesHere = ctx.M.pipes().filter(q => (q.from && q.from.item === c.id) || (q.to && q.to.item === c.id));
      for (const port of d.ports || []) {
        if (port.kind === 'signal' || /^shaft/i.test(port.id)) continue;
        const att = pipesHere.filter(q => (q.from && q.from.item === c.id && q.from.port === port.id) || (q.to && q.to.item === c.id && q.to.port === port.id));
        const q = att.find(ctx.isProc) || att[0] || null;
        const lf = q ? lineFacts(ctx, q) : {};
        let connects = '';
        if (q && q.lineType === 'connection') {
          const o = q.from && q.from.item === c.id ? q.to : q.from;
          connects = o ? ctx.label(o.item) : '';
        } else if (lf.run) {
          const far = [lf.run.start, lf.run.end].find(e => e && ((e.comp && e.comp.it.id !== c.id) || e.tee));
          if (far && far.comp) connects = ctx.label(far.comp.it.id);
          else if (far && far.tee) connects = `Tee on ${ctx.label(far.tee) || 'line'}`;
        } else if (q) {
          const o = q.from && q.from.item === c.id ? q.to : q.from;
          connects = o ? ctx.label(o.item) : '';
        }
        n++;
        nozRows.push({
          key: port.id,
          auto: {
            mark: `N${n}`, service: q && q.lineType === 'connection' ? 'Instrument connection' : portName(port.id),
            size: q ? sizeText(lf.size) : '', rating: q && lf.spec ? `Spec ${lf.spec}` : '', lineNo: q ? lf.lineNo : '',
            connects: q ? connects : 'Spare / blinded', fluid: q ? lf.fluid : '',
          },
        });
      }
      const mk = list => list.map(([k, label, v]) => ({ k, label, auto: str(v) }));
      items.push({
        key: c.id, ids: [c.id], tag: c.tag || d.name, title: up(service) || d.name, subtitle: d.name,
        sections: [
          { title: 'General', fields: mk(general) },
          { title: 'Design & operating conditions', fields: mk(design) },
          { title: 'Performance / capacity', fields: mk(perf) },
        ],
        tables: [{
          k: 'noz', title: 'Nozzle schedule',
          columns: [COL('mark', 'Mark', 5, { mono: true, center: true }), COL('service', 'Service', 13), COL('size', 'Size', 6, { center: true }),
            COL('rating', 'Rating / facing', 8, { center: true }), COL('lineNo', 'Line no.', 12, { mono: true }), COL('connects', 'Connected to', 11, { mono: true }),
            COL('fluid', 'Fluid', 10)],
          rows: nozRows,
        }],
        notes: { k: 'notes', label: 'Notes', auto: [c.desc && c.desc !== service ? c.desc : '', 'Preliminary — values marked (calc.) are estimates from the process data; (typical) codes to be confirmed.'].filter(Boolean).join('\n') },
      });
    }
    items.sort((a, b) => str(a.tag).localeCompare(str(b.tag), undefined, { numeric: true }));
    return { items };
  }

  /* ---------- Instrument datasheets ---------- */
  const TYPE_BY_VAR = {
    P: 'Pressure', F: 'Flow', T: 'Temperature', L: 'Level', A: 'Analyser', D: 'Density', W: 'Weight', S: 'Speed', Z: 'Position', V: 'Vibration', H: 'Hand',
  };
  function genInstDatasheets(ctx) {
    const items = [];
    const all = instrumentItems(ctx);
    for (const x of all) {
      const c = x.c, p = c.props || {};
      if (x.zone !== 'field' && (x.role === 'controller' || x.role === 'indicator' || x.role === 'alarm' || x.role === 'other')) continue; // soft functions: no hardware datasheet
      const lf = x.meas.lf || {};
      const eq = x.meas.equip;
      const v = up(x.fn)[0] || '';
      const calc = ctx.calc(c.id);
      const loopEls = all.filter(y => y !== x && y.loop && y.loop === x.loop && up(y.fn)[0] === v && y.role === 'element');
      const general = [
        ['tag', 'Tag no.', c.tag], ['service', 'Service', x.meas.text], ['fn', 'Function', x.d.instrument ? describeFn(x.fn) : x.d.name],
        ['loop', 'Loop no.', x.loop], ['pid', 'P&ID no.', ctx.dwg(c.id)], ['lineEquip', 'Line / equipment', x.meas.ref],
        ['location', 'Location', LOC_TEXT[x.loc] || x.loc], ['qty', 'Quantity', '1'],
      ];
      const proc = [
        ['fluid', 'Fluid', lf.fluid || ''], ['phase', 'Phase', lf.phase === 'G' ? 'Gas / vapour' : lf.phase === 'L' ? 'Liquid' : lf.phase === '2P' ? 'Two-phase' : ''],
        ['opP', 'Operating pressure', pText(lf.P)], ['opT', 'Operating temperature', tText(lf.T)], ['flow', 'Normal flow', mText(lf.m)],
        ['rho', 'Density', isNum(lf.rho) ? fmt(lf.rho, 'kg/m³') : ''], ['mu', 'Viscosity', isNum(lf.mu) ? fmt(lf.mu, 'cP') : ''],
        ['desPT', 'Design P / T', eq ? [propBy(eq, /^(designpressure|design_pressure)$/i), propBy(eq, /^(designtemp|designtemperature)$/i)].filter(Boolean).join(' / ') : ''],
      ];
      let spec;
      if (x.role === 'final') {
        spec = [
          ['body', 'Valve body type', x.d.name], ['size', 'Line size / body size', [sizeText(lf.size), calc && calc.body ? `${calc.body.nps}" (proposed)` : ''].filter(Boolean).join(' / ')],
          ['cv', 'Cv normal / max (calc.)', calc && isNum(calc.cv) ? `${fmt(calc.cv)} / ${fmt(calc.cvMax)}` : ''],
          ['rated', 'Rated Cv / opening', calc && calc.body ? `${fmt(calc.body.ratedCv)} / ${fmt(calc.body.openNorm)} %` : ''],
          ['dp', 'Pressure drop (calc.)', calc && isNum(calc.dp) ? fmt(calc.dp, 'bar') : ''],
          ['actuator', 'Actuator', actuatorOf(c, x.d)], ['fail', 'Fail position', FAIL_TEXT[x.fail] || x.fail],
          ['positioner', 'Positioner', x.io === 'AO' ? 'Electro-pneumatic, 4–20 mA (HART)' : ''], ['leak', 'Seat leakage class', ''],
          ['ends', 'End connections / rating', lf.spec ? `Per piping spec ${lf.spec}` : ''],
        ];
      } else if (x.role === 'relief') {
        spec = [
          ['type', 'Device type', x.d.name], ['set', 'Set pressure', str(p.set) || (calc && isNum(calc.set) ? fmt(calc.set, 'barg') : '')],
          ['case', 'Relief case', calc && calc.case ? cap(str(calc.case)) : ''], ['W', 'Relieving rate (calc.)', calc && isNum(calc.W) ? fmt(calc.W, 'kg/h') : ''],
          ['A', 'Required area (calc.)', calc && isNum(calc.A) ? fmt(calc.A, 'mm²') : ''],
          ['orifice', 'Orifice / body (API 526)', calc && calc.orifice ? `${calc.orifice.letter} — ${calc.orifice.body}` : ''],
          ['discharge', 'Discharge to', ''], ['bonnet', 'Bonnet / bellows', ''],
        ];
      } else {
        const element = loopEls.length ? ` with ${loopEls.map(y => y.d.name.toLowerCase()).join(', ')}` : '';
        spec = [
          ['variable', 'Measured variable', VAR[v] || ''], ['type', 'Instrument type', `${TYPE_BY_VAR[v] || VAR[v] || ''} ${(ROLE_TEXT[x.role] || '').toLowerCase()}${element}`.trim()],
          ['range', 'Calibrated range', str(p.range)], ['signal', 'Output signal', x.role === 'transmitter' ? (x.signal && x.signal !== 'Local' ? `${x.signal}${/mA/.test(x.signal) ? ' + HART' : ''}` : '4–20 mA + HART') : x.signal],
          ['power', 'Power supply', x.role === 'transmitter' ? '24 V DC, loop powered' : x.role === 'switch' ? '24 V DC' : ''],
          ['conn', 'Process connection', ''], ['wetted', 'Wetted parts material', eq ? propBy(eq, /^(material|moc)$/i) : ''], ['enclosure', 'Enclosure / hazardous area', ''],
          ['accuracy', 'Accuracy', ''],
        ];
      }
      const alarms = [['alarms', 'Alarms / trips', x.alarms.join('; ')], ['setp', 'Set point', str(p.setp)], ['io', 'I/O type', x.io]];
      const mk = list => list.map(([k, label, val]) => ({ k, label, auto: str(val) }));
      items.push({
        key: c.id, ids: [c.id], tag: c.tag, title: x.role === 'final' ? 'CONTROL VALVE' : x.role === 'relief' ? 'RELIEF VALVE' : up(describeFn(x.fn) || x.d.name),
        subtitle: x.meas.text, role: x.role,
        sections: [
          { title: 'General', fields: mk(general) },
          { title: 'Process conditions', fields: mk(proc) },
          { title: x.role === 'final' ? 'Valve & actuator' : x.role === 'relief' ? 'Relief device' : 'Instrument', fields: mk(spec) },
          { title: 'Alarms, set points & I/O', fields: mk(alarms) },
        ],
        tables: [],
        notes: { k: 'notes', label: 'Notes', auto: 'Vendor data (range, model, materials) to be completed. Values marked (calc.) are preliminary estimates.' },
      });
    }
    return { items };
  }

  /* ---------- Loops ---------- */
  function genLoops(ctx) {
    const all = instrumentItems(ctx);
    const groups = new Map();
    for (const x of all) {
      if (!x.loop || !x.fn) continue;
      const k = `${x.loop}|${up(x.fn)[0]}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(x);
    }
    // valves a controller acts on with a different tag
    for (const [k, list] of groups) {
      const have = new Set(list.map(x => x.c.id));
      for (const x of list.slice()) {
        if (x.role !== 'controller') continue;
        const I = ctx.instInfo.get(x.c.id);
        for (const id of I ? Array.from(I.actsAll || []) : []) {
          if (have.has(id)) continue;
          const y = all.find(z => z.c.id === id);
          if (y) { list.push(y); have.add(id); }
        }
      }
      groups.set(k, list);
    }
    const items = [];
    for (const [k, list] of groups) {
      const hasC = list.some(x => x.role === 'controller');
      const hasF = list.some(x => x.role === 'final');
      if (list.length < 2 && !hasC) continue;
      const [loopNo, letter] = k.split('|');
      const kind = hasC && hasF ? 'CONTROL LOOP' : list.some(x => x.role === 'switch' || x.role === 'alarm') ? 'ALARM / TRIP LOOP' : 'MONITORING LOOP';
      const ordered = list.slice().sort((a, b) => roleRank(a.role) - roleRank(b.role) || str(a.c.tag).localeCompare(str(b.c.tag)));
      const sensor = ordered.find(x => x.role === 'transmitter' || x.role === 'switch') || ordered.find(x => x.role === 'controller') || ordered[0];
      const service = sensor.meas.text || '';
      const controller = ordered.find(x => x.role === 'controller');
      const members = ordered.map(x => ({
        id: x.c.id, tag: x.c.tag, role: x.role, fn: x.fn, symbol: x.c.symbol, props: Object.assign({}, x.c.props || {}), zone: x.zone, loc: x.loc,
        desc: x.d.instrument ? describeFn(x.fn) : x.d.name, signal: x.signal, io: x.io, fail: x.fail,
      }));
      const rows = members.map(m => ({
        key: m.id,
        auto: {
          tag: m.tag, desc: m.desc, role: ROLE_TEXT[m.role] || '', location: LOC_TEXT[m.loc] || m.loc, signal: m.signal, io: m.io,
          jb: m.zone === 'field' && (m.role === 'transmitter' || m.role === 'final' || m.role === 'switch') ? `JB-${loopNo}` : '',
          cable: m.zone === 'field' && (m.role === 'transmitter' || m.role === 'final' || m.role === 'switch') ? `C-${m.tag}` : '', remarks: m.fail ? (FAIL_TEXT[m.fail] || m.fail) : '',
        },
      }));
      items.push({
        key: `loop:${loopNo}${letter}`, ids: members.map(m => m.id), tag: `${letter}-${loopNo}`, loopNo, letter,
        title: `${up(VAR[letter] || letter)} ${kind} ${loopNo}`, subtitle: service, kind, members,
        fields: [
          { k: 'service', label: 'Service', auto: service }, { k: 'pid', label: 'P&ID no.', auto: ctx.dwg(sensor.c.id) },
          { k: 'line', label: 'Line / equipment', auto: sensor.meas.ref },
          { k: 'sp', label: 'Set point', auto: controller ? str((controller.c.props || {}).setp) || 'By operator (DCS)' : '' },
          { k: 'action', label: 'Control action', auto: controller ? '' : '—' },
          { k: 'fail', label: 'Fail-safe', auto: uniq(members.filter(m => m.fail).map(m => `${m.tag} ${FAIL_TEXT[m.fail] || m.fail}`)).join('; ') },
        ],
        table: {
          k: 'parts',
          columns: [COL('tag', 'Tag', 8, { mono: true, bold: true }), COL('desc', 'Description', 15), COL('role', 'Role', 10), COL('location', 'Location', 9),
            COL('signal', 'Signal', 10), COL('io', 'I/O', 4, { center: true }), COL('jb', 'Junction box', 7, { mono: true }), COL('cable', 'Cable no.', 8, { mono: true }),
            COL('remarks', 'Remarks', 10)],
          rows,
        },
      });
    }
    items.sort((a, b) => str(a.loopNo).localeCompare(str(b.loopNo), undefined, { numeric: true }) || str(a.letter).localeCompare(str(b.letter)));
    return { items };
  }

  /* ---------- HAZOP ---------- */
  const GUIDES = ['NO', 'MORE', 'LESS', 'REVERSE', 'OTHER THAN'];

  function hazopRuns(ctx) {
    const A = ctx.A;
    if (A && Array.isArray(A.runs) && A.runs.length) return A.runs;
    const P = ctx.P;
    if (!P || !Array.isArray(P.runs)) return [];
    return P.runs.map(r => ({
      from: r.start && r.start.comp ? r.start.comp.it : null, to: r.end && r.end.comp ? r.end.comp.it : null,
      items: (r.inline || []).map(id => ctx.byId.get(id)).filter(Boolean), pipes: r.pipes, ids: r.pieces,
      lineNos: uniq(r.pipes.map(p => str(p.lineNo))), fluid: up(r.fluidText), utility: r.pipes.every(p => p.lineType === 'utility'),
    })).filter(r => r.from || r.to);
  }

  function genHazop(ctx) {
    const columns = [
      COL('ref', 'Ref.', 4, { mono: true, center: true, bold: true }), COL('guide', 'Guide word', 7, { bold: true }), COL('deviation', 'Deviation', 8),
      COL('causes', 'Causes', 18), COL('cons', 'Consequences', 18), COL('safeg', 'Safeguards', 15),
      COL('s', 'S', 2.5, { center: true }), COL('l', 'L', 2.5, { center: true }), COL('r', 'RR', 3, { center: true, risk: true }),
      COL('rec', 'Recommendations', 16), COL('by', 'By', 4, { center: true }), COL('status', 'Status', 5, { center: true }),
    ];
    const A = ctx.A;
    const def = ctx.def;
    const cat = c => str(def(c).category);
    const isEquip = c => c && c.type === 'component' && !!def(c).equipment && !def(c).instrument;
    const isPump = c => c && (cat(c) === 'Pumps' || cat(c) === 'Compressors & Blowers');
    const isVessel = c => c && c.type === 'component' && (A ? A.isVessel(c) : /Vessels|Columns|Reactors/.test(cat(c)));
    const isCV = c => c && cat(c) === 'Actuated Valves';
    const isCheck = c => c && /^valve\.(check|stopcheck)/.test(c.symbol);
    const isManual = c => c && cat(c) === 'Valves' && !isCheck(c);
    const isFilter = c => c && /strainer|filter/i.test(c.symbol + ' ' + def(c).name);
    const tagOf = c => (c ? (c.tag || ctx.label(c.id) || def(c).name) : '');
    const instOn = (ids, re) => (A ? A.instOn(ids, re) : []).map(I => I.c);
    const reliefOn = id => ctx.M.components().filter(c => cat(c) === 'Relief & Regulators' && ctx.pipesAt(c.id).some(p => [p.from, p.to].some(e => e && e.item === id) ||
      ctx.pipesAt(id).some(q => q.id === p.id)));
    const failOf = c => up((c.props || {}).fail);
    const list = xs => xs.filter(Boolean).map(s => `• ${s}`).join('\n');
    const rowsOut = [];
    const usedNode = new Map();
    let nodeNo = 0;
    const runs = hazopRuns(ctx).filter(r => r.pipes && r.pipes.some(ctx.isProc) && (isEquip(r.from) || isEquip(r.to) || r.items.length));

    const addNode = (key, title, intent, ids, rows) => {
      if (!rows.length) return;
      let k = key;
      if (usedNode.has(k)) { usedNode.set(k, usedNode.get(k) + 1); k = `${k}#${usedNode.get(k)}`; } else usedNode.set(k, 1);
      nodeNo++;
      rowsOut.push({ kind: 'group', key: `node:${k}`, ids, auto: { title: `NODE ${nodeNo}: ${title}`, intent: `Design intent: ${intent}` } });
      rows.forEach((r, i) => {
        rowsOut.push({
          key: `${k}|${r.guide}|${r.param}`, group: `node:${k}`, ids: r.ids || ids,
          auto: { ref: `${nodeNo}.${i + 1}`, guide: r.guide, deviation: `${r.guide === 'OTHER THAN' ? 'Other than' : cap(r.guide.toLowerCase())} ${r.param.toLowerCase()}`,
            causes: list(r.causes), cons: list(r.cons), safeg: list(r.safeg.length ? r.safeg : ['None shown on the P&ID']), s: String(r.s), l: String(r.l), r: '',
            rec: list(r.rec), by: '', status: 'Open' },
        });
      });
    };

    for (const r of runs.slice(0, 40)) {
      const from = r.from, to = r.to && r.to.type === 'component' ? r.to : null;
      const lineNo = r.lineNos && r.lineNos[0] ? r.lineNos[0] : '';
      const route = `${tagOf(from) || 'source'} → ${to ? tagOf(to) : 'header'}`;
      const fluid = r.fluid || '';
      const manual = r.items.filter(isManual), checks = r.items.filter(isCheck), cvs = r.items.filter(isCV), filters = r.items.filter(isFilter);
      const pipeIds = r.ids || r.pipes.map(p => p.id);
      const fI = instOn(pipeIds, /^F/), pI = instOn(pipeIds.concat(from ? [from.id] : []), /^P/), tI = instOn(pipeIds.concat(to ? [to.id] : []), /^T/), aI = instOn(pipeIds, /^A/);
      const lvlTo = to && isVessel(to) ? instOn([to.id], /^L/) : [];
      const reliefTo = to ? reliefOn(to.id) : [];
      const heating = /STEAM|HOT|THERM|HEAT/.test(up(fluid)) || (to && A && A.isHeater && A.isHeater(to)) || r.pipes.some(p => /jacket/i.test(str(p.to && p.to.port)));
      const pumpFrom = isPump(from) ? from : null;
      const pumpPair = pumpFrom ? ctx.M.components().filter(c => c !== pumpFrom && isPump(c) && str(c.tag).replace(/[A-Z]$/, '').replace(/\d$/, '') === str(pumpFrom.tag).replace(/[A-Z]$/, '').replace(/\d$/, '')) : [];
      const cvTxt = c => `${c.tag}${failOf(c) ? ` (${failOf(c)})` : ''}`;
      const ids = uniq([from && from.id, to && to.id].concat(r.items.map(i => i.id)).concat(pipeIds));
      const rows = [];
      // NO flow
      rows.push({
        guide: 'NO', param: 'Flow', s: pumpFrom ? 3 : 2, l: 3,
        causes: [pumpFrom ? `${pumpFrom.tag} stops / trips (power failure, motor fault)` : `Loss of supply from ${tagOf(from) || 'upstream'}`,
          manual.length ? `Manual valve ${manual.map(tagOf).filter(Boolean).join(', ') || 'on the line'} closed in error` : 'Line blocked (closed valve, blinded flange)',
          ...cvs.filter(c => failOf(c) !== 'FO').map(c => `Control valve ${cvTxt(c)} fails / is driven closed`),
          ...filters.map(c => `${tagOf(c)} blocked`)],
        cons: [to ? `Loss of feed to ${tagOf(to)} — process upset${isVessel(to) ? ', level falls downstream' : ''}` : 'Downstream users starved',
          pumpFrom ? `${pumpFrom.tag} runs dead-headed against a closed valve: overheating, seal failure, possible release` : 'Upstream pressure / level rises'],
        safeg: [...fI.map(c => `Flow loop ${c.tag}`), ...pI.map(c => `Pressure indication ${c.tag}`), ...pumpPair.map(c => `Standby pump ${c.tag}`)],
        rec: [fI.length ? `Confirm a low-flow alarm (FAL) on ${fI[0].tag}` : `Consider flow indication with low-flow alarm on ${lineNo || route}`,
          pumpFrom ? `Provide minimum-flow protection for ${pumpFrom.tag} (recycle or low-flow trip)` : ''],
      });
      // MORE flow
      rows.push({
        guide: 'MORE', param: 'Flow', s: to && isVessel(to) ? 3 : 2, l: 2,
        causes: [...cvs.map(c => `Control valve ${c.tag} fails open / controller fault`), pumpPair.length ? `Duty and standby pumps (${[pumpFrom.tag].concat(pumpPair.map(c => c.tag)).join(' / ')}) run together` : '',
          'Bypass or drain valve left open', from && isVessel(from) ? `High pressure in ${tagOf(from)}` : ''],
        cons: [to && isVessel(to) ? `High level / overfill of ${tagOf(to)}; liquid carry-over to the vent / off-gas system` : `Downstream equipment ${to ? tagOf(to) : ''} overloaded`,
          'High velocity: erosion, vibration'],
        safeg: [...fI.map(c => `Flow loop ${c.tag}`), ...lvlTo.map(c => `Level instrument ${c.tag}`), ...reliefTo.map(c => `Relief ${c.tag}`)],
        rec: [to && isVessel(to) && !lvlTo.some(c => /H/.test(ctx.fnOf(c).slice(1))) ? `Add an independent high-level alarm on ${tagOf(to)}` : '',
          cvs.length ? `Check the fail position of ${cvs.map(c => c.tag).join(', ')} against the overfill case` : ''],
      });
      // LESS flow
      rows.push({
        guide: 'LESS', param: 'Flow', s: 2, l: 3,
        causes: [...filters.map(c => `${tagOf(c)} partially blocked / fouled`), ...cvs.map(c => `${c.tag} throttled by a controller fault`),
          pumpFrom ? `${pumpFrom.tag} worn or cavitating (low suction level / NPSH)` : 'Partial blockage or leak upstream', 'Leak at a flange or valve gland'],
        cons: [to ? `Reduced feed to ${tagOf(to)}: off-spec operation` : 'Reduced throughput', leakConsequence(fluid)],
        safeg: [...fI.map(c => `Flow loop ${c.tag}`), ...pI.map(c => `Pressure indication ${c.tag}`)],
        rec: [filters.length ? `Provide differential-pressure indication across ${filters.map(tagOf).join(', ')}` : '', fI.length ? '' : 'Consider flow indication on this line'],
      });
      // REVERSE flow
      rows.push({
        guide: 'REVERSE', param: 'Flow', s: 3, l: checks.length ? 1 : 3,
        causes: [pumpFrom ? `${pumpFrom.tag} stops while the downstream pressure is higher` : `Pressure in ${to ? tagOf(to) : 'the downstream system'} exceeds the source pressure`,
          'Wrong valve line-up during start-up or maintenance'],
        cons: [`Back-flow of ${fluid ? fluid.toLowerCase() : 'process fluid'} into ${tagOf(from) || 'the upstream system'}: contamination${from && isVessel(from) ? ', overfill' : ''}`,
          pumpFrom ? `${pumpFrom.tag} spins backwards: mechanical damage` : ''],
        safeg: checks.map(c => `Check valve ${c.tag || '(untagged)'}`),
        rec: [checks.length ? 'Include the check valve(s) in the inspection programme' : `Install a check valve on ${lineNo || route}${pumpFrom ? ` (${pumpFrom.tag} discharge)` : ''}`],
      });
      // MORE pressure
      const reliefLine = ctx.M.components().filter(c => cat(c) === 'Relief & Regulators' && r.items.indexOf(c) >= 0).concat(reliefTo);
      rows.push({
        guide: 'MORE', param: 'Pressure', s: 4, l: reliefLine.length ? 1 : 2,
        causes: [pumpFrom ? `Blocked outlet while ${pumpFrom.tag} runs (shut-off head)` : 'Blocked outlet / closed downstream valve',
          ...cvs.filter(c => failOf(c) !== 'FO').map(c => `${c.tag} fails closed downstream`), 'Thermal expansion of trapped liquid (blocked-in line in sunlight / steam-out)'],
        cons: ['Line / flange overpressure: leak or rupture', leakConsequence(fluid)],
        safeg: [...reliefLine.map(c => `Relief valve ${c.tag}`), ...pI.map(c => `Pressure indication ${c.tag}`)],
        rec: [`Confirm the piping design pressure covers ${pumpFrom ? `the shut-off head of ${pumpFrom.tag}` : 'the maximum source pressure'}`,
          reliefLine.length ? '' : 'Consider thermal relief where the line can be blocked in'],
      });
      if (heating) {
        rows.push({
          guide: 'MORE', param: 'Temperature', s: 3, l: 2,
          causes: [...r.items.filter(c => isCV(c) && /^T/.test(ctx.fnOf(c))).map(c => `${c.tag} fails open / ${c.tag.replace(/^TV/, 'TIC')} fault`), 'Steam supply pressure too high (letdown failure)'],
          cons: [to ? `Overheating of ${tagOf(to)} contents: product degradation, overpressure` : 'Overheating downstream', 'Hot surfaces: burn hazard to personnel'],
          safeg: tI.map(c => `Temperature loop ${c.tag}`),
          rec: [tI.length ? 'Add an independent high-temperature alarm / trip on the heating medium' : `Add temperature control with a high-temperature alarm on ${to ? tagOf(to) : 'the heated equipment'}`],
        });
      }
      rows.push({
        guide: 'OTHER THAN', param: 'Composition', s: 2, l: 2,
        causes: [`Wrong material or concentration from ${tagOf(from) || 'the source'}`, 'Contamination (flushing water, previous batch, exchanger tube leak)'],
        cons: ['Off-spec product; possible reaction, corrosion or fouling'],
        safeg: [...aI.map(c => `Analyser ${c.tag}`), 'Sampling / QA procedure (to confirm)'],
        rec: [aI.length ? '' : `Confirm the sampling / analysis requirement for ${fluid ? fluid.toLowerCase() : 'this stream'}`],
      });
      rows.forEach(x => { x.causes = x.causes.filter(Boolean); x.cons = x.cons.filter(Boolean); x.safeg = uniq(x.safeg); x.rec = x.rec.filter(Boolean); });
      const nodeKey = lineNo || `${tagOf(from)}>${to ? tagOf(to) : 'hdr'}`;
      const title = `${lineNo ? lineNo + ' — ' : ''}${route}${fluid ? ` (${fluid})` : ''}`;
      const flow = (() => { const lf = r.pipes[0] ? lineFacts(ctx, r.pipes[0]) : {}; return isNum(lf.m) ? ` at ${fmt(lf.m, 'kg/h')}` : ''; })();
      addNode(nodeKey, title, `Transfer ${fluid ? fluid.toLowerCase() : 'process fluid'} from ${tagOf(from) || 'the source'} to ${to ? tagOf(to) : 'the header'}${flow}.`, ids, rows);
    }
    // vessel nodes
    for (const v of ctx.M.components().filter(isVessel).slice(0, 20)) {
      const ins = runs.filter(r => r.to === v), outs = runs.filter(r => r.from === v);
      const lI = instOn([v.id], /^L/), pI = instOn([v.id], /^P/), tI = instOn([v.id], /^T/);
      const relief = reliefOn(v.id);
      const dp = propBy(v, /^(designpressure|design_pressure)$/i);
      const fv = /FV|VAC/i.test(dp);
      const inCV = ins.flatMap(r => r.items.filter(isCV)), outCV = outs.flatMap(r => r.items.filter(isCV));
      const pumpOut = outs.map(r => r.to).filter(isPump);
      const drains = outs.flatMap(r => r.items.filter(isManual));
      const hasH = lI.some(c => /A?H|SH/.test(ctx.fnOf(c).slice(1))), hasL = lI.some(c => /AL|SL/.test(ctx.fnOf(c).slice(1)));
      const name = `${v.tag} ${up((v.props || {}).service || v.desc || ctx.def(v).name)}`.trim();
      const rows = [
        { guide: 'MORE', param: 'Level', s: 3, l: hasH ? 1 : 2,
          causes: [...inCV.map(c => `Inlet valve ${c.tag} fails open`), ...outCV.map(c => `Outlet valve ${c.tag} fails / is driven closed`), lI.length ? `Level control ${lI.map(c => c.tag).join(', ')} fault` : 'No level control: operator error during filling', 'Outlet blocked'],
          cons: [`Overfill of ${v.tag}: liquid into the vent / off-gas line, loss of containment`, relief.length ? '' : 'Overpressure if blocked in'],
          safeg: [...lI.map(c => `Level loop ${c.tag}`), ...relief.map(c => `Relief ${c.tag}`)],
          rec: [hasH ? 'Confirm the high-level alarm is independent of the control loop' : `Add an independent high-level alarm (LAH) / trip on ${v.tag}`] },
        { guide: 'LESS', param: 'Level', s: pumpOut.length ? 3 : 2, l: hasL ? 1 : 2,
          causes: [...outCV.map(c => `Outlet valve ${c.tag} fails open`), ...drains.map(c => `Drain / outlet ${c.tag} left open`), 'Feed stops (see inlet nodes)'],
          cons: [pumpOut.length ? `Loss of suction to ${pumpOut.map(c => c.tag).join(', ')}: cavitation, seal damage` : 'Gas blow-by to downstream equipment',
            (v.props || {}).jacket || /jacket/i.test(JSON.stringify(ctx.def(v).ports || [])) ? 'Heating surface uncovered: local overheating' : ''],
          safeg: lI.map(c => `Level loop ${c.tag}`),
          rec: [hasL ? '' : `Add a low-level alarm (LAL)${pumpOut.length ? ` with pump trip for ${pumpOut.map(c => c.tag).join(', ')}` : ''} on ${v.tag}`] },
        { guide: 'MORE', param: 'Pressure', s: 5, l: relief.length ? 1 : 2,
          causes: [...outs.flatMap(r => r.items.filter(isCV)).filter(c => /^P/.test(ctx.fnOf(c))).map(c => `Vent / pressure valve ${c.tag} closed by a controller fault`),
            ...ins.flatMap(r => r.items.filter(isCV)).filter(c => /^F/.test(ctx.fnOf(c))).map(c => `Gas / feed valve ${c.tag} fails open`), 'Blocked vent or off-gas line', 'External fire'],
          cons: [`Overpressure of ${v.tag}: rupture, major release`],
          safeg: [...pI.map(c => `Pressure loop ${c.tag}`), ...relief.map(c => `Relief ${c.tag}`), dp ? `Design pressure ${dp}` : ''],
          rec: [relief.length ? 'Confirm the relief valve covers the blocked-outlet and fire cases' : `Provide overpressure protection (PSV / rupture disc) on ${v.tag} sized for the governing case`] },
        { guide: 'LESS', param: 'Pressure', s: fv ? 2 : 4, l: 2,
          causes: ['Pumping out with the vent closed', 'Condensing vapour / cooling after steaming'],
          cons: [fv ? `Vacuum — ${v.tag} is rated for full vacuum (FV)` : `Vacuum collapse of ${v.tag}`, 'Air ingress: contamination / flammable atmosphere'],
          safeg: [fv ? 'Vessel rated for full vacuum' : '', ...pI.map(c => `Pressure loop ${c.tag}`)],
          rec: [fv ? '' : `Confirm the vacuum rating of ${v.tag} or add a vacuum breaker`] },
      ];
      if (tI.length || /jacket/i.test(JSON.stringify(ctx.def(v).ports || []))) {
        rows.push({ guide: 'MORE', param: 'Temperature', s: 3, l: 2,
          causes: ['Heating medium control valve fails open', ...tI.map(c => `Temperature loop ${c.tag} fault`)],
          cons: [`Overheating of ${v.tag} contents: degradation, pressure rise`],
          safeg: tI.map(c => `Temperature loop ${c.tag}`),
          rec: ['Add an independent high-temperature alarm / trip on the heating medium'] });
      }
      rows.push({ guide: 'OTHER THAN', param: 'Composition', s: 2, l: 2,
        causes: ['Wrong feed charged / previous batch residue', 'Cleaning or steaming media left in the vessel'],
        cons: ['Off-spec batch; unwanted reaction'], safeg: ['Operating procedure / sampling (to confirm)'], rec: ['Confirm cleaning verification and line-up checks before charging'] });
      rows.forEach(x => { x.causes = x.causes.filter(Boolean); x.cons = x.cons.filter(Boolean); x.safeg = uniq(x.safeg); x.rec = x.rec.filter(Boolean); });
      addNode(`vessel:${v.tag || v.id}`, `VESSEL ${name}`, `Hold / process the contents of ${v.tag} within its design limits${dp ? ` (${dp})` : ''}.`, [v.id], rows);
    }
    return { columns, rows: rowsOut, guides: GUIDES };
  }
  function leakConsequence(fluid) {
    const f = up(fluid);
    if (/STEAM|CONDENSATE|HOT/.test(f)) return 'Leak of hot fluid: burn hazard';
    if (/ACID|ALKAL|CAUSTIC/.test(f)) return 'Leak of corrosive fluid: injury, corrosion';
    if (/GAS|AIR|OFF/.test(f)) return 'Gas release to atmosphere';
    return 'Possible leak to the environment';
  }

  /* ---------- Register ---------- */
  function genRegister(ctx) {
    const columns = [
      COL('no', 'No.', 3, { center: true }), COL('docNo', 'Document no.', 14, { mono: true, bold: true }), COL('title', 'Title', 20),
      COL('rev', 'Rev', 4, { center: true }), COL('date', 'Date', 8, { center: true }), COL('status', 'Status', 6, { center: true }),
      COL('pages', 'Pages', 5, { center: true, noEdit: true }), COL('count', 'Items', 5, { center: true, noEdit: true }), COL('remarks', 'Remarks', 12),
    ];
    const rows = TYPES.filter(t => t.id !== 'register').map((t, i) => ({ key: t.id, auto: { no: String(i + 1), docNo: '', title: up(t.title), rev: '', date: '', status: '', pages: '', count: '', remarks: '' } }));
    return { columns, rows };
  }

  const GEN = { register: genRegister, equipment: genEquipment, instruments: genInstruments, instDatasheets: genInstDatasheets, loops: genLoops, valves: genValves, lines: genLines, tieins: genTieins, hazop: genHazop };
  function generate(typeId, ctx) {
    const g = GEN[typeId];
    if (!g || !ctx) return null;
    return g(ctx);
  }

  /* ================================================================================================================
   * Meta / document info
   * ============================================================================================================== */

  function derivePrefix(tb) {
    let s = str(tb.drawingNo).trim().replace(/^P\s*&?\s*I\s*D[\s_-]*/i, '');
    s = s.replace(/[\s_-]*\d{1,3}$/, '');
    if (!s) s = str(tb.project).trim().split(/\s+/).map(w => w[0]).join('').toUpperCase().slice(0, 6);
    return s || 'DOC';
  }
  function today() { return safe(() => PID.fmtDate(Date.now()).slice(0, 10), new Date().toISOString().slice(0, 10)); }

  /** Effective package metadata: stored meta over title-block defaults. */
  function meta(doc, st) {
    doc = doc || (PID.app && PID.app.doc);
    st = st || store(doc);
    const tb = (doc && doc.sheet && doc.sheet.titleBlock) || {};
    const m = st.meta || {};
    const pick = (k, d) => (m[k] !== undefined && m[k] !== '' ? m[k] : d);
    return {
      company: pick('company', str(tb.company)), project: pick('project', str(tb.project)), client: pick('client', str(tb.client)),
      projectNo: pick('projectNo', ''), unit: pick('unit', str(tb.subtitle)), prefix: pick('prefix', derivePrefix(tb)),
      rev: pick('rev', str(tb.rev) || 'A'), date: pick('date', today()), status: pick('status', 'IFR'),
      preparedBy: pick('preparedBy', str(tb.drawnBy)), checkedBy: pick('checkedBy', str(tb.checkedBy)), approvedBy: pick('approvedBy', str(tb.approvedBy)),
      paper: pick('paper', 'A4'), drawingNo: str(tb.drawingNo),
    };
  }

  function info(typeId, doc, st) {
    doc = doc || (PID.app && PID.app.doc);
    st = st || store(doc);
    const m = meta(doc, st);
    const t = typeById(typeId) || { code: 'DOC', title: 'Document' };
    const reg = (st.edits.register || {})[typeId] || {};
    const idx = TYPES.filter(x => x.id !== 'register').findIndex(x => x.id === typeId);
    return {
      type: t, title: up(t.title), code: t.code,
      docNo: reg.docNo || `${m.prefix}-${t.code}-001`, rev: reg.rev || m.rev, date: reg.date || m.date, status: reg.status || m.status,
      remarks: reg.remarks || '', no: idx + 1, meta: m,
    };
  }

  /* ================================================================================================================
   * Build: generated model + stored edits
   * ============================================================================================================== */

  function cellOf(edits, rowKey, col, auto) {
    const e = edits[rowKey];
    if (e && Object.prototype.hasOwnProperty.call(e, col)) return { v: e[col], edited: true };
    return { v: str(auto), edited: false };
  }

  function applyTable(typeId, model, st) {
    const edits = st.edits[typeId] || {};
    const hidden = new Set(st.hidden[typeId] || []);
    const extra = st.extra[typeId] || [];
    const cols = model.columns.map(c => c.key);
    const out = [];
    const mk = (r, user) => {
      const cells = {}, edited = {};
      if (r.kind === 'group') {
        for (const k of ['title', 'intent']) { const c = cellOf(edits, r.key, k, (r.auto || {})[k]); cells[k] = c.v; if (c.edited) edited[k] = true; }
      } else {
        for (const k of cols) {
          const base = user ? (r.cells || {})[k] : (r.auto || {})[k];
          const c = cellOf(edits, r.key, k, base);
          cells[k] = c.v;
          if (c.edited && !user) edited[k] = true;
        }
      }
      return { key: r.key, kind: r.kind || 'row', group: r.group || '', ids: r.ids || [], cells, edited, auto: r.auto || {}, user: !!user, src: r.src || (user ? 'user' : 'auto'), hidden: hidden.has(r.key) };
    };
    const rows = model.rows.map(r => mk(r, false));
    // user / Claude rows: after their anchor row (or at the end of their group, or at the end)
    const placed = new Set();
    const byKey = new Map(rows.map((r, i) => [r.key, i]));
    const result = rows.slice();
    for (const x of extra) {
      const row = mk(x, true);
      row.group = x.group || '';
      let at = -1;
      if (x.after && byKey.has(x.after)) {
        at = result.findIndex(r => r.key === x.after);
        while (at + 1 < result.length && result[at + 1].user && result[at + 1].group === row.group && placed.has(result[at + 1].key)) at++;
      } else if (row.group) {
        for (let i = 0; i < result.length; i++) if (result[i].group === row.group || result[i].key === row.group) at = i;
      }
      if (at < 0) result.push(row); else result.splice(at + 1, 0, row);
      placed.add(row.key);
    }
    // HAZOP: refs and risk
    if (typeId === 'hazop') {
      let node = 0, sub = 0;
      for (const r of result) {
        if (r.kind === 'group') { node++; sub = 0; continue; }
        if (r.hidden) continue;
        sub++;
        if (!(edits[r.key] && edits[r.key].ref !== undefined) && (r.user || !r.cells.ref || /^\d+\.\d+$/.test(r.cells.ref))) r.cells.ref = `${node}.${sub}`;
        const s = parseFloat(r.cells.s), l = parseFloat(r.cells.l);
        if (!(edits[r.key] && edits[r.key].r !== undefined)) r.cells.r = isFinite(s) && isFinite(l) ? String(s * l) : '';
      }
    }
    out.push(...result);
    return out;
  }

  function applyForms(typeId, model, st) {
    const edits = st.edits[typeId] || {};
    return model.items.map(it => {
      const e = edits[it.key] || {};
      const val = (k, auto) => (Object.prototype.hasOwnProperty.call(e, k) ? { v: e[k], edited: true } : { v: str(auto), edited: false });
      const sections = (it.sections || []).map(s => ({ title: s.title, fields: s.fields.map(f => Object.assign({}, f, val(f.k, f.auto))) }));
      const fields = (it.fields || []).map(f => Object.assign({}, f, val(f.k, f.auto)));
      const tables = (it.tables || []).concat(it.table ? [it.table] : []).map(t => ({
        k: t.k, title: t.title, columns: t.columns,
        rows: t.rows.map(r => {
          const cells = {}, edited = {};
          for (const c of t.columns) { const x = val(`${t.k}:${r.key}:${c.key}`, (r.auto || {})[c.key]); cells[c.key] = x.v; if (x.edited) edited[c.key] = true; }
          return { key: r.key, cells, edited, auto: r.auto };
        }),
      }));
      const notes = it.notes ? Object.assign({}, it.notes, val(it.notes.k, it.notes.auto)) : null;
      return Object.assign({}, it, { sections, fields, tables, notes, hidden: (st.hidden[typeId] || []).indexOf(it.key) >= 0 });
    });
  }

  /** Model of one document with the stored edits applied. */
  function build(typeId, doc, opts) {
    doc = doc || (PID.app && PID.app.doc);
    const t = typeById(typeId);
    if (!t || !doc) return null;
    const ctx = (opts && opts.ctx) || context(doc);
    const st = (opts && opts.store) || store(doc);
    const raw = generate(typeId, ctx) || {};
    const inf = info(typeId, doc, st);
    const out = { type: t, info: inf, meta: inf.meta, ctx };
    if (t.layout === 'forms' || t.layout === 'loops') {
      out.items = applyForms(typeId, raw, st);
      out.stats = { count: out.items.filter(i => !i.hidden).length };
    } else {
      out.columns = raw.columns;
      out.rows = applyTable(typeId, raw, st);
      out.stats = { count: out.rows.filter(r => r.kind !== 'group' && !r.hidden).length };
    }
    if (typeId === 'register') {
      const ce = st.edits.cover || {};
      const m = inf.meta;
      out.rows.forEach(r => {
        const i = info(r.key, doc, st);
        const fill = (k, v) => { if (!r.edited[k] && !str(r.cells[k])) r.cells[k] = v; };
        fill('docNo', i.docNo); fill('rev', i.rev); fill('date', i.date); fill('status', i.status);
      });
      out.cover = {
        fields: [
          ['company', 'Company', m.company], ['client', 'Client', m.client], ['project', 'Project', m.project], ['projectNo', 'Project no.', m.projectNo],
          ['unit', 'Unit / area', m.unit], ['drawingNo', 'Reference P&ID(s)', (ctx.sheetList || []).map(s => s.dwg).filter(Boolean).join(', ') || m.drawingNo],
        ].map(([k, label, auto]) => ({ k, label, auto: str(auto), v: ce.cover && ce.cover[k] !== undefined ? ce.cover[k] : str(auto), edited: !!(ce.cover && ce.cover[k] !== undefined) })),
        revisions: ((doc.sheet && doc.sheet.revisions) || []).slice(-6),
      };
    }
    return out;
  }

  const riskClass = r => { const n = parseFloat(r); if (!isFinite(n)) return ''; return n >= 10 ? 'high' : n >= 5 ? 'med' : 'low'; };

  /* ================================================================================================================
   * Loop diagram (ISA-5.4 style): FIELD | JUNCTION BOX | CONTROL ROOM
   * ============================================================================================================== */

  function symbolSVG(m, x, y, size) {
    const d = PID.Symbols.get(m.symbol);
    if (!d) return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2 - 2}" fill="#fff" stroke="#000"/>`;
    let s = safe(() => PID.Symbols.thumbnail(d, size, { padding: 2, props: m.props }), '');
    if (!s) return '';
    s = s.replace(/^<svg\b/, `<svg x="${x}" y="${y}"`);
    // the thumbnails use currentColor; keep paper-white masks white
    return s;
  }

  function loopSVG(loop) {
    const W = 1000, colX = { field: 40, jb: 470, room: 700 }, rowH = 112;
    const members = loop.members || [];
    const inputs = members.filter(m => m.role !== 'final' && m.role !== 'controller' && m.role !== 'relay');
    const outputs = members.filter(m => m.role === 'final' || m.role === 'relay');
    const ctrls = members.filter(m => m.role === 'controller');
    const nIn = Math.max(1, inputs.length), nOut = outputs.length;
    const H = 70 + (nIn + nOut) * rowH + 30;
    const parts = [];
    const t = (x, y, s, o) => `<text x="${x}" y="${y}" font-size="${(o && o.size) || 12}" ${o && o.bold ? 'font-weight="700"' : ''} text-anchor="${(o && o.anchor) || 'start'}" fill="${(o && o.fill) || '#000'}">${esc(s)}</text>`;
    // zones
    parts.push(`<rect x="1" y="1" width="${W - 2}" height="${H - 2}" fill="#fff" stroke="#000" stroke-width="1.5"/>`);
    parts.push(`<rect x="1" y="1" width="${W - 2}" height="34" fill="#eef1f5" stroke="#000" stroke-width="1"/>`);
    for (const [x, label] of [[colX.field, 'FIELD'], [colX.jb, 'JUNCTION BOX'], [colX.room, 'CONTROL ROOM / DCS']]) parts.push(t(x, 23, label, { bold: true, size: 13 }));
    for (const x of [colX.jb - 20, colX.room - 20]) parts.push(`<line x1="${x}" y1="1" x2="${x}" y2="${H - 1}" stroke="#000" stroke-width="1" stroke-dasharray="8 4"/>`);
    // process line on the far left
    const procY0 = 60, procY1 = H - 20;
    parts.push(`<line x1="${colX.field + 8}" y1="${procY0}" x2="${colX.field + 8}" y2="${procY1}" stroke="#000" stroke-width="3"/>`);
    parts.push(`<text transform="translate(${colX.field - 4},${(procY0 + procY1) / 2}) rotate(-90)" font-size="11" text-anchor="middle" fill="#000">${esc(loop.subtitle || 'PROCESS')}</text>`);
    const jb = { x: colX.jb, y: 52, w: 120, h: H - 74 };
    parts.push(`<rect x="${jb.x}" y="${jb.y}" width="${jb.w}" height="${jb.h}" fill="#fff" stroke="#000" stroke-width="1.2"/>`);
    parts.push(t(jb.x + jb.w / 2, jb.y + 16, `JB-${loop.loopNo}`, { anchor: 'middle', bold: true, size: 11 }));
    let term = 1;
    const termBlock = (y) => {
      const a = term, b = term + 1;
      term += 2;
      parts.push(`<rect x="${jb.x + 30}" y="${y - 12}" width="60" height="24" fill="#fff" stroke="#000" stroke-width="0.8"/>`);
      parts.push(`<line x1="${jb.x + 60}" y1="${y - 12}" x2="${jb.x + 60}" y2="${y + 12}" stroke="#000" stroke-width="0.8"/>`);
      parts.push(t(jb.x + 45, y + 4, `${a}+`, { anchor: 'middle', size: 10 }));
      parts.push(t(jb.x + 75, y + 4, `${b}−`, { anchor: 'middle', size: 10 }));
      return { l: jb.x + 30, r: jb.x + 90 };
    };
    const arrow = (x1, y1, x2, y2, dash) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#000" stroke-width="1.2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>` +
      (x2 > x1 ? `<path d="M${x2} ${y2} l-8 -4 v8 z" fill="#000"/>` : `<path d="M${x2} ${y2} l8 -4 v8 z" fill="#000"/>`);
    const sigDash = s => (/psig|pneum/i.test(s) ? '' : '7 4');
    const devBox = (m, x, y) => {
      parts.push(symbolSVG(m, x, y - 28, 56));
      parts.push(t(x + 28, y + 42, m.tag, { anchor: 'middle', bold: true, size: 12 }));
      parts.push(t(x + 28, y + 56, (m.desc || '').slice(0, 34), { anchor: 'middle', size: 9.5, fill: '#333' }));
    };
    const ctrlY = ctrls.length ? 70 + ((nIn + nOut) * rowH) / 2 : 0;
    ctrls.forEach((m, i) => {
      const y = ctrlY + i * 90 - (ctrls.length - 1) * 45;
      devBox(m, colX.room + 70, y);
      m._y = y;
    });
    const cx = colX.room + 70, cy = ctrls.length ? ctrls[0]._y : 0;
    let row = 0;
    inputs.forEach(m => {
      const y = 70 + row++ * rowH + 30;
      const fx = colX.field + 120;
      parts.push(`<line x1="${colX.field + 8}" y1="${y}" x2="${fx}" y2="${y}" stroke="#000" stroke-width="1"/>`);
      devBox(m, fx, y);
      if (m.role === 'element' || m.role === 'gauge' || (m.zone !== 'field')) return;
      const tb = termBlock(y);
      parts.push(arrow(fx + 58, y, tb.l, y, sigDash(m.signal)));
      parts.push(t(fx + 66, y - 8, `${m.signal || '4–20 mA'}${m.io && m.io !== '—' ? '  ' + m.io : ''}`, { size: 10 }));
      if (ctrls.length) {
        parts.push(`<path d="M${tb.r} ${y} H${cx - 40} V${cy} H${cx - 2}" fill="none" stroke="#000" stroke-width="1.2"${sigDash(m.signal) ? ` stroke-dasharray="${sigDash(m.signal)}"` : ''}/>`);
        parts.push(`<path d="M${cx} ${cy} l-8 -4 v8 z" fill="#000"/>`);
      }
    });
    outputs.forEach(m => {
      const y = 70 + row++ * rowH + 30;
      const fx = colX.field + 120;
      parts.push(`<line x1="${colX.field + 8}" y1="${y}" x2="${fx}" y2="${y}" stroke="#000" stroke-width="1"/>`);
      devBox(m, fx, y);
      if (m.fail) parts.push(t(fx + 28, y + 70, FAIL_TEXT[m.fail] || m.fail, { anchor: 'middle', size: 10, bold: true }));
      const tb = termBlock(y);
      if (ctrls.length) {
        parts.push(`<path d="M${cx + 56} ${cy} H${cx + 90} V${y + 28} H${tb.r + 2}" fill="none" stroke="#000" stroke-width="1.2" stroke-dasharray="7 4"/>`);
        parts.push(`<path d="M${tb.r} ${y + 28} l8 -4 v8 z" fill="#000"/>`);
        parts.push(`<path d="M${tb.r} ${y} V${y + 28}" fill="none" stroke="#000" stroke-width="0.6"/>`);
      }
      parts.push(arrow(tb.l, y, fx + 58, y, sigDash(m.signal)));
      parts.push(t(fx + 66, y - 8, `${m.io && m.io !== '—' ? m.io + '  ' : ''}${m.signal || ''}`, { size: 10 }));
    });
    if (!ctrls.length && !outputs.length && !inputs.some(m => m.role === 'transmitter' || m.role === 'switch')) {
      parts.push(t(W / 2, H / 2, 'Local loop — no remote signals', { anchor: 'middle', size: 12, fill: '#555' }));
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="xMidYMin meet" font-family="Arial, Helvetica, sans-serif" style="color:#000">${parts.join('')}</svg>`;
  }

  PID.DocsGen = {
    TYPES, typeById, GUIDES, VAR, LOC_TEXT, SIGNAL_TEXT, FAIL_TEXT, ROLE_TEXT,
    context, generate, build, info, meta, store, blankStore, normStore, migrateDoc, loopSVG, riskClass, fmt, roleOf, derivePrefix,
    _instrumentItems: instrumentItems, _mergedDoc: mergedDoc, _clearCache: () => { CACHE = null; },
  };
})(window.PID);
