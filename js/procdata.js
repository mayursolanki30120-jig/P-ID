/* P&ID Designer — procdata.js: PID.ProcData
 * Process data & engineering calculations on the drawing (preliminary estimates):
 *   - streams: every process / utility line run (pieces joined through valves and other two-port in-line items)
 *     carries stream data in `pipe.props.proc` (same object on every piece of the run): number, fluid (library),
 *     phase, flow (mass / actual volume / normal volume), pressure, temperature, equivalent length, schedule,
 *     material, service and property overrides;
 *   - flows propagate along runs through tees and across two-port equipment (pump suction -> discharge, exchanger
 *     side in -> out), so data entered once feeds the downstream lines;
 *   - calculations: line hydraulics + recommended size, pumps (head, NPSHa, power), control valves (Kv/Cv),
 *     relief valves (API 520 orifice), heat exchangers / jackets (duty, LMTD, area), mass balance per equipment
 *     and tee; inputs for equipment live in `component.props.proc`;
 *   - sheet blocks 'streamTable' (heat & material balance) and 'streamFlag' (stream number diamond on a line),
 *     drawn through PID.Sheet.renderBlock and refreshed in place when the data they show changes;
 *   - Lint rules 'proc.*', commands 'proc.*', settings in doc.settings.procdata = {units, sch, mat}.
 * The Calc panel UI lives in js/procdata-ui.js (PID.ProcUI, css/procdata.css). Uses PID.ProcCalc (js/procdata-lib.js).
 */
(function (PID) {
  'use strict';

  const C = PID.ProcCalc;
  if (!C) { console.error('[PID.ProcData] js/procdata-lib.js must load first'); return; }
  const U = C.Units;
  const fmt = C.fmt;
  const isNum = C.isNum;
  const num = C.num;
  const OWN_BLOCKS = { streamTable: true, streamFlag: true };
  const DEFAULT_CFG = { units: 'SI', sch: '40', mat: 'CS', lenSuction: 10, lenDischarge: 50, lenLine: 50 };
  const DEFAULT_ROWS = ['name', 'from', 'to', 'fluid', 'phase', 'm', 'q', 'p', 't', 'rho', 'mu', 'size', 'v'];
  const PRELIM = 'PRELIMINARY ESTIMATE — NOT FOR CONSTRUCTION';

  const safe = (fn, dflt) => { try { return fn(); } catch (e) { console.error('[PID.ProcData]', e); return dflt; } };
  const appDoc = () => (PID.app && PID.app.doc) || null;
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const str = v => (v === null || v === undefined ? '' : String(v));

  /* ==============================================================================================================
   * Settings & data access
   * ============================================================================================================ */

  function cfg(doc) {
    doc = doc || appDoc();
    const s = doc && doc.settings && isObj(doc.settings.procdata) ? doc.settings.procdata : {};
    const out = Object.assign({}, DEFAULT_CFG, s);
    if (out.units !== 'US') out.units = 'SI';
    if (C.SCHEDULES.indexOf(String(out.sch)) < 0) out.sch = '40';
    if (!C.MATERIALS[out.mat]) out.mat = 'CS';
    return out;
  }
  /** Change document-level settings (one commit). */
  function setCfg(patch, label) {
    const doc = appDoc();
    if (!doc) return false;
    const cur = doc.settings && isObj(doc.settings.procdata) ? doc.settings.procdata : {};
    doc.setSettings({ procdata: Object.assign({}, cur, patch) });
    return doc.commit(label || 'Process data settings');
  }
  const procOf = it => (it && isObj(it.props) && isObj(it.props.proc) ? it.props.proc : null);
  const hasData = p => !!p && Object.keys(p).some(k => p[k] !== null && p[k] !== undefined && p[k] !== '');

  /** Normalise stored proc objects (migration hook): drop empty values, coerce numbers. */
  const NUM_KEYS = ['q', 'p', 't', 'len', 'rho', 'mu', 'cp', 'mw', 'k', 'pv', 'elev', 'eff', 'npshr', 'psrc', 'zs', 'pdst', 'zd', 'pd', 'dpx',
    'dp', 'p1', 'fl', 'xt', 'mf', 'set', 'over', 'w', 'pb', 'kd', 'u', 'qd', 'lvl'];
  function cleanProc(p) {
    if (!isObj(p)) return null;
    const out = {};
    for (const k in p) {
      let v = p[k];
      if (v === '' || v === null || v === undefined) continue;
      if (NUM_KEYS.indexOf(k) >= 0) { v = num(v); if (v === null) continue; }
      out[k] = v;
    }
    return Object.keys(out).length ? out : null;
  }
  function migrateDoc(json) {
    if (!json || !Array.isArray(json.items)) return json;
    for (const it of json.items) {
      if (!it || !isObj(it.props) || !('proc' in it.props)) continue;
      const c = cleanProc(it.props.proc);
      if (c) it.props.proc = c; else delete it.props.proc;
    }
    if (json.settings && 'procdata' in json.settings && !isObj(json.settings.procdata)) delete json.settings.procdata;
    return json;
  }

  /* ==============================================================================================================
   * Classification
   * ============================================================================================================ */

  function defOf(doc, it) {
    if (!it) return null;
    if (doc && typeof doc.symbolDef === 'function') return safe(() => doc.symbolDef(it), null);
    return PID.Symbols.get(it.symbol) || null;
  }
  function kindOf(def) {
    if (!def) return 'other';
    const id = def.id || '', cat = def.category || '';
    if (def.instrument) return 'instrument';
    if (/^conn\./.test(id)) return 'connector';
    if (cat === 'Pumps' || /^pump\./.test(id)) return 'pump';
    if (cat === 'Compressors & Blowers' || /^comp\./.test(id)) return 'compressor';
    if (/^relief\./.test(id)) return 'psv';
    if (cat === 'Actuated Valves' || /^reg\./.test(id)) return 'cv';
    if (cat === 'Heat Exchangers' || cat === 'Heating & Cooling' || /^hx\./.test(id)) return 'hx';
    if (cat === 'Vessels & Tanks' || cat === 'Columns & Reactors' || cat === 'Separators & Filters' || /^(tank|vessel|column|reactor|separator|filter)\b/.test(id)) return 'vessel';
    if (def.equipment) return 'equip';
    return 'other';
  }
  const KIND_LABEL = { pump: 'Pump', compressor: 'Compressor', psv: 'Relief device', cv: 'Control valve', hx: 'Heat exchanger', vessel: 'Vessel / equipment', equip: 'Equipment', jacket: 'Jacketed equipment' };
  const isProcType = t => { const lt = PID.LineTypes[t]; return !!lt && lt.group === 'process' && t !== 'future'; };
  const procPorts = def => (def && Array.isArray(def.ports) ? def.ports.filter(p => p.kind !== 'signal') : []);
  /** A two-port in-line item a line passes through (valves, fittings, meters) — not equipment. */
  function passThrough(def) {
    if (!def || !def.inline || def.equipment || def.instrument) return null;
    const pp = procPorts(def);
    if (pp.length < 2) return null;
    return [pp[0].id, pp[1].id];
  }
  /** Side + direction of an equipment port: 'tubeIn' -> {side:'tube', dir:'in'}; 'in' -> {side:'', dir:'in'}. */
  function portSide(portId) {
    const p = String(portId || '');
    if (/^in$|^inlet$|^suction$/i.test(p)) return { side: '', dir: 'in' };
    if (/^out$|^outlet$|^discharge$/i.test(p)) return { side: '', dir: 'out' };
    const m = /^(.+?)(In|Out|Inlet|Outlet)$/.exec(p);
    if (m) return { side: m[1].toLowerCase(), dir: /^in/i.test(m[2]) ? 'in' : 'out' };
    return { side: '*', dir: null };
  }
  const isPumpInlet = (def, port) => /^(in|suction|inlet)$/i.test(port) || (procPorts(def)[0] && procPorts(def)[0].id === port && !/out/i.test(port));
  const isPumpOutlet = (def, port) => /^(out|discharge|outlet)$/i.test(port) || (procPorts(def)[1] && procPorts(def)[1].id === port && !/^in/i.test(port));

  /* ==============================================================================================================
   * Network analysis
   * ============================================================================================================ */

  const cache = new WeakMap();
  let lastApp = null;          // last analysis of the app doc (used to re-target flags after deletions)

  function analyze(doc, opts) {
    doc = doc || appDoc();
    if (!doc || !Array.isArray(doc.items)) return null;
    const c = cache.get(doc);
    if (c && c.rev === doc.rev && c.itemsRef === doc.items && !(opts && opts.fresh)) return c;
    const A = safe(() => build(doc), null);
    if (!A) return null;
    A.rev = doc.rev; A.itemsRef = doc.items;
    cache.set(doc, A);
    if (doc === appDoc()) lastApp = A;
    return A;
  }

  function build(doc) {
    const conf = cfg(doc);
    const A = { doc, cfg: conf, sys: conf.units, comps: new Map(), runs: [], runByPipe: new Map(), calcs: new Map(), balance: [], issues: [] };
    // components
    for (const it of doc.items) {
      if (it.type !== 'component') continue;
      const def = defOf(doc, it);
      A.comps.set(it.id, { it, def, kind: kindOf(def), pass: passThrough(def) });
    }
    const pipes = doc.items.filter(p => p.type === 'pipe' && isProcType(p.lineType) && Array.isArray(p.points) && p.points.length >= 2);
    const pipeSet = new Map(pipes.map(p => [p.id, p]));
    // attachments: comp|port -> [{pipe, end}]; tees: hostPipe -> [{pipe, end}]
    const att = new Map(), tees = new Map();
    for (const p of pipes) {
      for (const end of ['from', 'to']) {
        const r = p[end];
        if (!r || !r.item) continue;
        if (r.port === 'tee') { if (pipeSet.has(r.item)) { if (!tees.has(r.item)) tees.set(r.item, []); tees.get(r.item).push({ pipe: p, end }); } continue; }
        const k = r.item + '|' + r.port;
        if (!att.has(k)) att.set(k, []);
        att.get(k).push({ pipe: p, end });
      }
    }
    A.att = att; A.tees = tees;
    // links through pass-through components
    const links = new Map(); // pipeId -> [{end, other, otherEnd, comp}]
    const addLink = (a, b, comp) => {
      if (!links.has(a.pipe.id)) links.set(a.pipe.id, []);
      links.get(a.pipe.id).push({ end: a.end, other: b.pipe, otherEnd: b.end, comp });
    };
    for (const [id, c] of A.comps) {
      if (!c.pass) continue;
      const a = att.get(id + '|' + c.pass[0]) || [], b = att.get(id + '|' + c.pass[1]) || [];
      if (a.length === 1 && b.length === 1 && a[0].pipe !== b[0].pipe) { addLink(a[0], b[0], id); addLink(b[0], a[0], id); }
    }
    // chains
    const seen = new Set();
    for (const p of pipes) {
      if (seen.has(p.id)) continue;
      // walk to one end of the chain
      let cur = p, curEnd = 'from', guard = 0;
      const visited = new Set([p.id]);
      for (;;) {
        const l = (links.get(cur.id) || []).find(x => x.end === curEnd && !visited.has(x.other.id));
        if (!l || guard++ > 500) break;
        visited.add(l.other.id);
        cur = l.other; curEnd = l.otherEnd === 'from' ? 'to' : 'from';
      }
      // cur is a chain end, entering at curEnd; walk forward collecting pieces
      const pieces = [], revs = [], inline = [];
      let piece = cur, entry = curEnd;
      const vis2 = new Set();
      while (piece && !vis2.has(piece.id)) {
        vis2.add(piece.id); seen.add(piece.id);
        pieces.push(piece); revs.push(entry === 'to');
        const exit = entry === 'from' ? 'to' : 'from';
        const l = (links.get(piece.id) || []).find(x => x.end === exit && !vis2.has(x.other.id));
        if (!l) break;
        inline.push(l.comp);
        piece = l.other; entry = l.otherEnd;
      }
      // orient by drawing direction (majority of pieces drawn in walk direction; arrow 'start' = reversed flow)
      let fwd = 0;
      pieces.forEach((pc, i) => { const r = revs[i] !== (pc.arrow === 'start'); fwd += r ? -1 : 1; });
      if (fwd < 0) { pieces.reverse(); revs.reverse(); inline.reverse(); for (let i = 0; i < revs.length; i++) revs[i] = !revs[i]; }
      const run = makeRun(A, pieces, revs, inline);
      A.runs.push(run);
      for (const pc of pieces) A.runByPipe.set(pc.id, run);
    }
    // ends classification
    for (const run of A.runs) {
      for (const which of ['start', 'end']) {
        const e = run[which];
        if (!e.ref) continue;
        if (e.ref.port === 'tee') { e.tee = e.ref.item; e.host = A.runByPipe.get(e.ref.item) || null; }
        else { e.comp = A.comps.get(e.ref.item) || null; e.port = e.ref.port; }
      }
    }
    // component -> runs touching it (inlets / outlets)
    A.touch = new Map();
    for (const run of A.runs) {
      for (const which of ['start', 'end']) {
        const e = run[which];
        if (!e.comp) continue;
        const id = e.comp.it.id;
        if (!A.touch.has(id)) A.touch.set(id, []);
        A.touch.get(id).push({ run, which, port: e.port, dir: which === 'end' ? 'in' : 'out' });
      }
    }
    // inline comps -> run + position
    A.inlineRun = new Map();
    for (const run of A.runs) run.inline.forEach((cid, i) => A.inlineRun.set(cid, { run, index: i }));

    resolveAll(A);
    for (const run of A.runs) sizeRun(A, run);
    for (const [id, c] of A.comps) {
      const r = safe(() => compCalc(A, c), null);
      if (r) A.calcs.set(id, r);
    }
    massBalance(A);
    collectIssues(A);
    A.streams = A.runs.filter(r => r.no || r.hasOwn).sort(byStreamNo);
    return A;
  }

  function byStreamNo(a, b) {
    const na = a.no, nb = b.no;
    if (na && nb) {
      const x = parseFloat(na), y = parseFloat(nb);
      if (isFinite(x) && isFinite(y) && x !== y) return x - y;
      return String(na).localeCompare(String(nb), undefined, { numeric: true });
    }
    if (na) return -1;
    if (nb) return 1;
    return (a.startPt[0] - b.startPt[0]) || (a.startPt[1] - b.startPt[1]);
  }

  function makeRun(A, pieces, revs, inline) {
    const first = pieces[0], last = pieces[pieces.length - 1];
    const startRef = revs[0] ? first.to : first.from;
    const endRef = revs[revs.length - 1] ? last.from : last.to;
    const pts = p => p.points;
    const startPt = revs[0] ? pts(first)[pts(first).length - 1] : pts(first)[0];
    const endPt = revs[revs.length - 1] ? pts(last)[0] : pts(last)[pts(last).length - 1];
    let proc = null, procPipe = null, mixed = false;
    for (const pc of pieces) {
      const p = procOf(pc);
      if (!hasData(p)) continue;
      if (!proc) { proc = p; procPipe = pc.id; } else if (JSON.stringify(p) !== JSON.stringify(proc)) mixed = true;
    }
    const firstVal = key => { for (const pc of pieces) { const v = key === 'lineNo' ? pc.lineNo : pc.props && pc.props[key]; if (str(v).trim()) return str(v).trim(); } return ''; };
    let length = 0;
    for (const pc of pieces) length += PID.Geom.polylineLength(pc.points);
    return {
      id: pieces[0].id, pieces: pieces.map(p => p.id), pipes: pieces, revs, inline,
      start: { ref: startRef || null }, end: { ref: endRef || null }, startPt, endPt,
      lineNo: firstVal('lineNo'), lineType: first.lineType, sizeText: firstVal('size'), fluidText: firstVal('fluid'), specText: firstVal('spec'),
      own: proc ? Object.assign({}, proc) : {}, procPipe, mixed, hasOwn: hasData(proc), no: proc && proc.no ? String(proc.no) : '', drawnLength: length,
      inh: null, warnings: [], problems: [],
    };
  }

  /* ---------- stream state ---------- */

  function fluidFor(run) {
    const d = run.own;
    if (d.fluid && C.FLUID[d.fluid]) return { fluid: C.FLUID[d.fluid], src: 'set' };
    if (run.inh && run.inh.fluid && C.FLUID[run.inh.fluid]) return { fluid: C.FLUID[run.inh.fluid], src: 'inherited' };
    const f = C.matchFluid(run.fluidText) || C.matchFluid(C.lineNoService(run.lineNo));
    if (f) return { fluid: f, src: 'auto' };
    return { fluid: null, src: '' };
  }

  function resolveStream(A, run) {
    const d = Object.assign({}, run.inh || {}, run.own);
    const fl = fluidFor(run);
    run.fluid = fl.fluid; run.fluidSrc = fl.src;
    run.T = isNum(num(d.t)) ? num(d.t) : null;
    run.P = isNum(num(d.p)) ? num(d.p) : null;
    run.assumed = [];
    const T = run.T !== null ? run.T : 20;
    const P = run.P !== null ? run.P : 0;
    const ov = { rho: d.rho, mu: d.mu, cp: d.cp, mw: d.mw, k: d.k, pv: d.pv };
    run.props = C.properties(run.fluid, T, P, ov);
    run.phase = d.phase || (run.fluid ? run.fluid.phase : (num(d.rho) && num(d.rho) < 50 ? 'G' : null));
    if (d.phase === 'L' && run.fluid && run.fluid.phase === 'G') run.props = C.properties(null, T, P, ov);
    // flow (kg/h)
    const q = num(d.q);
    const qb = d.qb || 'mass';
    run.qb = qb;
    run.m = null;
    if (q !== null && q > 0) {
      if (qb === 'vol') run.m = run.props.rho ? q * run.props.rho : null;
      else if (qb === 'std') run.m = run.props.rhoN ? q * run.props.rhoN : (run.props.mw ? q * run.props.mw / 22.414 : null);
      else run.m = q;
    }
    run.d = d;
  }

  function resolveAll(A) {
    for (const run of A.runs) resolveStream(A, run);
    computeFlows(A);
    // inherit flow / fluid across two-port equipment and exchanger sides (a few passes for chains)
    for (let pass = 0; pass < 5; pass++) {
      let changed = false;
      for (const [id, c] of A.comps) {
        if (c.pass || c.kind === 'connector' || c.kind === 'instrument' || c.kind === 'other' || c.kind === 'cv' || c.kind === 'psv') continue;
        const t = A.touch.get(id) || [];
        const groups = new Map();
        for (const x of t) {
          const s = portSide(x.port);
          const key = (c.kind === 'hx' || /jacket/.test(s.side)) ? s.side : (/jacket/.test(s.side) ? s.side : '');
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(x);
        }
        for (const [side, list] of groups) {
          const ins = list.filter(x => x.dir === 'in'), outs = list.filter(x => x.dir === 'out');
          if (ins.length !== 1 || outs.length !== 1 || ins[0].run === outs[0].run) continue;
          const a = ins[0].run, b = outs[0].run;
          const keepT = !(c.kind === 'hx' || /jacket/.test(side));
          if (a.mEnd > 0 && !(b.mOwn > 0) && (!b.inh || b.inh.from !== b.id)) changed = inherit(b, a, a.mEnd, id, keepT) || changed;
          else if (b.mStart > 0 && !(a.mOwn > 0) && !(a.mStart > 0)) changed = inherit(a, b, b.mStart, id, keepT) || changed;
        }
      }
      if (!changed) break;
      for (const run of A.runs) resolveStream(A, run);
      computeFlows(A);
    }
  }
  function inherit(target, src, m, via, keepT) {
    const inh = { q: m, qb: 'mass', from: src.id, via };
    if (src.fluid) inh.fluid = src.fluid.id;
    if (src.d && src.d.phase) inh.phase = src.d.phase;
    if (keepT && src.T !== null) inh.t = src.T;
    for (const k of ['rho', 'mu', 'cp', 'mw', 'k', 'pv']) if (src.own[k] !== undefined && keepT) inh[k] = src.own[k];
    const sig = JSON.stringify(inh);
    if (target.inhSig === sig) return false;
    target.inh = inh; target.inhSig = sig;
    return true;
  }

  /** Mass flow at the start / end of every piece, through tees (branches in add, branches out subtract). */
  function computeFlows(A) {
    const memo = new Map(), busy = new Set();
    const flows = run => {
      if (memo.has(run)) return memo.get(run);
      if (busy.has(run)) return null;
      busy.add(run);
      let cur = run.m;
      const list = [];
      let incomplete = false;
      run.pipes.forEach(pc => {
        const s = cur;
        for (const b of A.tees.get(pc.id) || []) {
          const br = A.runByPipe.get(b.pipe.id);
          if (!br || br === run) continue;
          const atStart = br.start.ref && br.start.ref.item === pc.id && br.pieces[0] === b.pipe.id;
          const f = flows(br);
          const bm = f ? (atStart ? f.start : f.end) : null;
          if (!(bm > 0)) { incomplete = true; continue; }
          if (cur === null) continue;
          cur = atStart ? cur - bm : cur + bm;
        }
        list.push({ start: s, end: cur });
      });
      const r = { start: run.m, end: cur, list, incomplete };
      busy.delete(run);
      memo.set(run, r);
      return r;
    };
    for (const run of A.runs) {
      const f = flows(run) || { start: run.m, end: run.m, list: run.pipes.map(() => ({ start: run.m, end: run.m })), incomplete: true };
      run.flows = f.list;
      run.mStart = f.start;
      run.mEnd = f.end;
      run.mOwn = num(run.own.q) > 0 ? run.m : null;
      run.teeIncomplete = f.incomplete;
      let mx = null;
      for (const x of f.list) for (const v of [x.start, x.end]) if (v > 0 && (mx === null || v > mx)) mx = v;
      run.mMax = mx;
    }
  }

  /* ---------- line sizing ---------- */

  function serviceFor(A, run) {
    if (run.d.svc && C.SERVICES[run.d.svc]) return { key: run.d.svc, src: 'set' };
    const ph = run.phase;
    if (ph === '2P' || run.props.flashing) return { key: 'twoPhase', src: 'auto' };
    if (ph === 'G') {
      if (run.fluid && run.fluid.steam) return { key: run.props.superheat > 10 ? 'steamSH' : 'steam', src: 'auto' };
      return { key: run.props.Pa < 0.9 ? 'gasVac' : 'gas', src: 'auto' };
    }
    const ec = run.end.comp, sc = run.start.comp;
    if (ec && ec.kind === 'pump' && isPumpInlet(ec.def, run.end.port)) return { key: 'pumpSuction', src: 'auto' };
    if (sc && sc.kind === 'pump' && isPumpOutlet(sc.def, run.start.port)) return { key: 'pumpDischarge', src: 'auto' };
    if (run.fluid && run.fluid.service) return { key: run.fluid.service, src: 'auto' };
    if (run.props.mu > 50) return { key: 'viscous', src: 'auto' };
    if (/drain|overflow|gravity/i.test(run.fluidText + ' ' + run.lineNo + ' ' + (run.d.name || ''))) return { key: 'gravity', src: 'auto' };
    return { key: 'liquid', src: 'auto' };
  }
  function materialFor(A, run) {
    if (run.d.mat && C.MATERIALS[run.d.mat]) return run.d.mat;
    const s = (run.specText + ' ' + run.lineNo).toUpperCase();
    if (/\bSS|316|304|INOX|STAINLESS|\bS\d\b/.test(s)) return 'SS';
    if (/\bPE\b|PVC|\bPP\b|HDPE|CPVC|PVDF/.test(s)) return 'PE';
    if (/GRP|FRP|GRE/.test(s)) return 'GRP';
    return A.cfg.mat;
  }

  function sizeRun(A, run) {
    run.service = serviceFor(A, run);
    run.mat = materialFor(A, run);
    run.eps = C.MATERIALS[run.mat].eps;
    run.sch = run.d.sch && C.SCHEDULES.indexOf(String(run.d.sch)) >= 0 ? String(run.d.sch) : A.cfg.sch;
    run.size = C.parseSize(run.sizeText, A.sys);
    run.L = num(run.d.len);
    run.Lsrc = run.L !== null ? 'set' : 'default';
    if (run.L === null) run.L = run.service.key === 'pumpSuction' ? A.cfg.lenSuction : run.service.key === 'pumpDischarge' ? A.cfg.lenDischarge : A.cfg.lenLine;
    run.sizing = null;
    // phase warnings only once the user gave the conditions (defaults 20 °C / 0 barg are not data)
    run.warnings = (run.props.warnings || []).filter(w => (w.key === 'wet' ? run.T !== null : run.T !== null || run.P !== null))
      .map(w => ({ sev: 'warning', key: w.key, text: w.text }));
    if (!(run.mMax > 0) || !(run.props.rho > 0)) return;
    run.qAct = run.mMax / run.props.rho;
    if (run.phase === 'G' && run.props.rhoN) run.qStd = run.mMax / run.props.rhoN;
    const st = { m: run.mMax, rho: run.props.rho, mu: run.props.mu || 1, Pa: run.props.Pa, service: run.service.key, phase: run.phase };
    run.sizing = C.sizeLine(st, { sch: run.sch, eps: run.eps, size: run.size, L: run.L });
    if (run.phase === 'G' && run.sizing.current && run.sizing.current.h && run.sizing.current.h.dp && run.sizing.current.h.dp > 0.1 * run.props.Pa) {
      run.warnings.push({ sev: 'warning', key: 'compress', text: `Pressure drop over ${fmt(run.L)} m is more than 10 % of the absolute pressure — the incompressible estimate is not reliable` });
    }
    if (run.phase === '2P') run.warnings.push({ sev: 'info', key: '2p', text: 'Two-phase flow: velocity uses the entered mixture density; Δp is indicative only' });
    if (run.mixed) run.warnings.push({ sev: 'info', key: 'mixed', text: 'Pieces of this line carry different stream data; the first piece is used' });
    if (run.teeIncomplete) run.warnings.push({ sev: 'info', key: 'tee', text: 'A branch on this line has no flow — the flow after the tee may be wrong' });
  }

  /* ==============================================================================================================
   * Equipment calculations
   * ============================================================================================================ */

  const touchOf = (A, id) => A.touch.get(id) || [];
  const tagOf = c => {
    if (!c || !c.it) return '';
    const pr = c.it.props || {};
    // off-page / stream connectors are named by their text (GLUCOSE + NUTRIENTS), not by the symbol name
    if (c.kind === 'connector') return String(pr.text || pr.label || c.it.tag || c.it.desc || (c.def && c.def.name) || 'connector').replace(/\s+/g, ' ').trim();
    return c.it.tag || (c.def && c.def.name) || 'item';
  };
  const compProc = c => (c && procOf(c.it)) || {};
  const assume = (list, text) => { list.push(text); };

  function compCalc(A, c) {
    switch (c.kind) {
      case 'pump': return pumpCalc(A, c);
      case 'cv': return cvCalc(A, c);
      case 'psv': return psvCalc(A, c);
      case 'hx': return hxCalc(A, c);
      case 'vessel': case 'equip': case 'compressor': {
        const sides = ports => ports.some(p => /^jacket/i.test(p.id));
        if (sides(c.def.ports || []) && touchOf(A, c.it.id).some(x => /^jacket/i.test(x.port))) return hxCalc(A, c, true);
        return equipCalc(A, c);
      }
      default: return null;
    }
  }

  function equipCalc(A, c) {
    const d = compProc(c);
    const t = touchOf(A, c.it.id);
    return { kind: c.kind === 'compressor' ? 'equip' : c.kind, label: KIND_LABEL[c.kind] || 'Equipment', inputs: d, ins: t.filter(x => x.dir === 'in').map(x => x.run), outs: t.filter(x => x.dir === 'out').map(x => x.run), warnings: [] };
  }

  /** Walk downstream from a run through two-port equipment (filters, exchanger sides) to the final destination. */
  function walkDown(A, run, maxHops) {
    const path = [{ run }];
    let cur = run, dest = null;
    for (let i = 0; i < (maxHops || 6); i++) {
      const e = cur.end;
      if (!e.comp) { dest = null; break; }
      dest = e.comp;
      const k = e.comp.kind;
      if (!(k === 'hx' || k === 'equip' || (k === 'vessel' && /^filter\./.test(e.comp.def.id)))) break;
      const s = portSide(e.port);
      const outs = touchOf(A, e.comp.it.id).filter(x => x.dir === 'out' && x.run !== cur && (k !== 'hx' || portSide(x.port).side === s.side));
      if (outs.length !== 1) break;
      path.push({ equip: e.comp, side: s.side });
      cur = outs[0].run;
      path.push({ run: cur });
      dest = null;
    }
    return { path, dest, last: cur };
  }
  const defaultEquipDp = c => (c.kind === 'hx' ? 0.7 : /^filter\./.test(c.def.id) ? 0.3 : 0.2);

  function pumpCalc(A, c) {
    const d = compProc(c);
    const t = touchOf(A, c.it.id);
    const suc = (t.find(x => isPumpInlet(c.def, x.port)) || {}).run || null;
    const dis = (t.find(x => isPumpOutlet(c.def, x.port) && (!suc || x.run !== suc)) || {}).run || null;
    const out = { kind: 'pump', label: 'Pump', inputs: d, suction: suc, discharge: dis, assumed: [], warnings: [] };
    const base = suc && suc.mEnd > 0 ? suc : dis && dis.mStart > 0 ? dis : suc || dis;
    if (!base) { out.warnings.push({ sev: 'info', text: 'Connect the suction and discharge lines to calculate the pump' }); return out; }
    const m = suc && suc.mEnd > 0 ? suc.mEnd : dis && dis.mStart > 0 ? dis.mStart : null;
    const pr = (suc && suc.props && suc.props.rho ? suc : base).props;
    out.m = m; out.rho = pr.rho; out.pv = pr.pv; out.fluid = (suc || base).fluid;
    if ((suc || base).phase === 'G') out.warnings.push({ sev: 'warning', key: 'gas', text: 'The pumped stream is a gas/vapour — use a compressor or check the phase' });
    const pd = /diaphragm|gear|screw|reciprocating|peristaltic|progressive|metering|lobe|hplc/.test(c.def.id);
    out.positive = pd;
    const elev = isNum(num(d.elev)) ? num(d.elev) : 0.5;
    // source
    const src = suc && suc.start.comp && suc.start.comp.kind !== 'connector' ? suc.start.comp : null;
    out.source = src;
    const srcP = compProc(src);
    let Psrc = num(d.psrc);
    if (Psrc === null && src && isNum(num(srcP.p))) Psrc = num(srcP.p);
    if (Psrc === null && suc && suc.P !== null) Psrc = suc.P;
    if (Psrc === null) { Psrc = 0; assume(out.assumed, 'Source pressure 0 barg (atmospheric)'); }
    let zs = num(d.zs);
    if (zs === null && src && isNum(num(srcP.lvl))) zs = num(srcP.lvl) - elev;
    if (zs === null) { zs = 0; assume(out.assumed, 'Static suction head 0 m (enter the source liquid level or zs)'); }
    let dpS = 0;
    if (suc && suc.sizing && suc.sizing.current && suc.sizing.current.h) {
      dpS = suc.sizing.current.h.dp || 0;
      if (suc.Lsrc !== 'set') assume(out.assumed, `Suction line ${fmt(suc.L)} m equivalent length`);
    } else if (suc) assume(out.assumed, 'Suction line friction ignored (no line size / flow)');
    // discharge
    const walk = dis ? walkDown(A, dis) : { path: [], dest: null };
    const dest = walk.dest && walk.dest.kind !== 'connector' ? walk.dest : null;
    out.dest = dest;
    let Pd = num(d.pd), Pdst = num(d.pdst);
    if (Pd === null && Pdst === null && dest && isNum(num(compProc(dest).p))) Pdst = num(compProc(dest).p);
    if (Pd === null && Pdst === null && dis && dis.P !== null) Pd = dis.P;
    if (Pd === null && Pdst === null) { Pdst = 0; assume(out.assumed, 'Destination pressure 0 barg (atmospheric)'); }
    let zd = num(d.zd);
    if (zd === null && dest && isNum(num(compProc(dest).lvl))) zd = num(compProc(dest).lvl) - elev;
    if (zd === null) { zd = 0; if (Pd === null) assume(out.assumed, 'Static discharge head 0 m (enter the destination level or zd)'); }
    let dpD = 0, dpCv = 0, dpX = num(d.dpx) || 0;
    const cvs = [], equips = [];
    for (const step of walk.path) {
      if (step.run) {
        const r = step.run;
        if (r.sizing && r.sizing.current && r.sizing.current.h) { dpD += r.sizing.current.h.dp || 0; if (r.Lsrc !== 'set') assume(out.assumed, `Line ${r.lineNo || r.no || ''} ${fmt(r.L)} m equivalent length`.replace('  ', ' ')); }
        for (const cid of r.inline) {
          const cc = A.comps.get(cid);
          if (!cc || cc.kind !== 'cv') continue;
          const v = num(compProc(cc).dp);
          dpCv += v !== null ? v : 0.7;
          cvs.push({ tag: tagOf(cc), dp: v !== null ? v : 0.7, assumed: v === null });
          if (v === null) assume(out.assumed, `${tagOf(cc)} Δp 0.7 bar`);
        }
      } else if (step.equip) {
        const v = num(compProc(step.equip).dp);
        const dp = v !== null ? v : defaultEquipDp(step.equip);
        dpX += dp;
        equips.push({ tag: tagOf(step.equip), dp, assumed: v === null });
        if (v === null) assume(out.assumed, `${tagOf(step.equip)} Δp ${fmt(dp)} bar`);
      }
    }
    out.cvs = cvs; out.equips = equips;
    const eff = num(d.eff);
    const Q = m && pr.rho ? m / pr.rho : null;
    const effDefault = pd ? 0.8 : !Q ? 0.6 : Q < 10 ? 0.45 : Q < 50 ? 0.6 : Q < 200 ? 0.7 : 0.78;
    if (eff === null) assume(out.assumed, `Efficiency ${fmt(effDefault * 100)} %`);
    const r = C.pump({ m, rho: pr.rho, pv: pr.pv, Psrc, zs, dpS, Pd: Pd !== null ? Pd : undefined, Pdst, zd, dpD, dpCv, dpX,
      eff: eff !== null ? eff / 100 : effDefault, npshr: num(d.npshr) });
    const w0 = out.warnings;
    Object.assign(out, { Psrc, zs, dpS, Pdst, zd, dpD, dpCv, dpX, elev }, r);
    out.warnings = w0.concat(r.warnings || []);
    if (pd && out.H > 0) out.warnings.push({ sev: 'info', text: 'Positive-displacement pump: head is set by the system — a relief valve on the discharge is normally required' });
    return out;
  }

  function cvCalc(A, c) {
    const d = compProc(c);
    const out = { kind: 'cv', label: KIND_LABEL.cv, inputs: d, assumed: [], warnings: [] };
    const pos = A.inlineRun.get(c.it.id);
    let run = pos ? pos.run : null;
    if (!run) {
      const t = touchOf(A, c.it.id);
      run = (t.find(x => x.dir === 'in') || t[0] || {}).run || null;
    }
    out.run = run;
    if (!run) { out.warnings.push({ sev: 'info', text: 'The valve is not on a process line' }); return out; }
    const m = pos ? (run.flows[pos.index] ? run.flows[pos.index].end : run.mStart) : run.mMax;
    const style = d.style || (/butterfly/.test(c.def.id) ? 'butterfly' : /ball/.test(c.def.id) ? 'ball' : 'globe');
    let P1 = num(d.p1);
    if (P1 === null) { P1 = run.P !== null ? run.P : 0; if (run.P === null) assume(out.assumed, 'Inlet pressure 0 barg'); }
    const props = C.properties(run.fluid || null, run.T !== null ? run.T : 20, P1, { rho: run.d.rho, mu: run.d.mu, cp: run.d.cp, mw: run.d.mw, k: run.d.k, pv: run.d.pv });
    if (!run.fluid) Object.assign(props, { rho: run.props.rho, mu: run.props.mu, k: run.props.k, pv: run.props.pv });
    let dp = num(d.dp);
    if (dp === null) {
      dp = run.phase === 'G' ? Math.max(0.05, 0.1 * (P1 + C.PATM)) : 0.7;
      assume(out.assumed, `Valve Δp ${fmt(dp)} bar`);
    }
    const r = C.controlValve({ phase: run.phase === 'G' ? 'G' : 'L', m, rho: props.rho, P1, dp, pv: props.pv, pc: props.pc || (run.fluid && run.fluid.pc), k: props.k,
      style, FL: num(d.fl), xT: num(d.xt), maxFactor: num(d.mf) });
    const w0 = out.warnings;
    Object.assign(out, r, { m, P1, dp, props, phase: run.phase });
    out.warnings = w0.concat(r.warnings || []);
    if (r.body && run.size && r.body.nps > run.size.npsNum) out.warnings.push({ sev: 'warning', key: 'body', text: `Valve body ${r.body.nps}" is larger than the ${run.size.nps}" line` });
    else if (r.body && run.size && r.body.nps < run.size.npsNum / 2) out.warnings.push({ sev: 'info', key: 'body', text: `Valve body ${r.body.nps}" is less than half the ${run.size.nps}" line size — reducers needed` });
    return out;
  }

  function psvCalc(A, c) {
    const d = compProc(c);
    const out = { kind: 'psv', label: KIND_LABEL.psv, inputs: d, assumed: [], warnings: [] };
    const id = c.def.id;
    out.disc = /rupture/.test(id);
    if (/vacuum|pvrv/.test(id)) { out.unsupported = true; out.warnings.push({ sev: 'info', text: 'Vacuum / breather valves are sized to API 2000 tank breathing — not covered here' }); return out; }
    const t = touchOf(A, c.it.id);
    const inl = (t.find(x => /^in/i.test(x.port)) || t.find(x => x.dir === 'in') || t[0] || {});
    const run = inl.run || null;
    out.run = run;
    // protected equipment = the other end of the inlet line
    let prot = null;
    if (run) {
      const other = inl.which === 'end' ? run.start : run.end;
      prot = other.comp && other.comp.it.id !== c.it.id ? other.comp : null;
    }
    out.protected = prot;
    // relieving rate
    let W = num(d.w), stream = run && run.mMax > 0 ? run : null;
    if (W === null && run && run.mMax > 0) { W = run.mMax; assume(out.assumed, `Relieving rate = flow of the inlet line ${run.lineNo || ''}`.trim()); }
    if (W === null && prot) {
      const ins = touchOf(A, prot.it.id).filter(x => x.dir === 'in' && x.run.mEnd > 0);
      if (ins.length) {
        W = ins.reduce((s, x) => s + x.run.mEnd, 0);
        stream = ins.slice().sort((a, b) => b.run.mEnd - a.run.mEnd)[0].run;
        assume(out.assumed, `Relieving rate = sum of the inlet flows of ${tagOf(prot)} (blocked outlet)`);
      }
    }
    const src = stream || run;
    const fluid = d.fluid && C.FLUID[d.fluid] ? C.FLUID[d.fluid] : src && src.fluid;
    let set = num(d.set);
    if (set === null) set = num(c.it.props && c.it.props.setp);
    if (set === null && prot && num(compProc(prot).p) !== null) { set = Math.max(num(compProc(prot).p) * 1.1, num(compProc(prot).p) + 1); assume(out.assumed, `Set pressure = operating pressure of ${tagOf(prot)} + 10 % (min. 1 bar)`); }
    const T = num(d.t) !== null ? num(d.t) : src && src.T !== null ? src.T : 20;
    let kase = d.case;
    if (!kase) kase = fluid && fluid.steam ? 'steam' : src && src.phase === 'G' ? 'gas' : fluid && fluid.phase === 'G' ? 'gas' : 'liquid';
    const props = C.properties(fluid || null, T, set || 0, src ? { rho: src.d.rho, mu: src.d.mu, mw: src.d.mw, k: src.d.k } : {});
    if (!fluid && src) Object.assign(props, { rho: src.props.rho, mu: src.props.mu, mw: src.props.mw, k: src.props.k });
    out.fluid = fluid; out.case = kase; out.W = W; out.set = set; out.T = T; out.props = props;
    const r = C.reliefValve({ case: kase, W, set, over: num(d.over), Pb: num(d.pb), T, mw: props.mw, k: props.k, z: props.z, rho: props.rho, mu: props.mu,
      Kd: num(d.kd) || (out.disc ? 0.62 : null), disc: out.disc || d.disc === 'yes' });
    const w0 = out.warnings;
    Object.assign(out, r, { kind: 'psv', reliefKind: r.kind });   // r.kind is the relief case
    out.warnings = w0.concat(r.warnings || []);
    if (kase === 'liquid' && fluid && fluid.phase === 'G') out.warnings.push({ sev: 'warning', text: 'Liquid relief case selected for a gas stream' });
    return out;
  }

  function hxCalc(A, c, jacketOnly) {
    const d = compProc(c);
    const out = { kind: 'hx', label: jacketOnly ? 'Jacket duty' : KIND_LABEL.hx, jacket: !!jacketOnly, inputs: d, sides: [], assumed: [], warnings: [] };
    const groups = new Map();
    for (const x of touchOf(A, c.it.id)) {
      const s = portSide(x.port);
      if (s.side === '*' || !s.dir) continue;
      if (jacketOnly && !/jacket/.test(s.side)) continue;
      if (!groups.has(s.side)) groups.set(s.side, { side: s.side, ins: [], outs: [] });
      groups.get(s.side)[s.dir === 'in' ? 'ins' : 'outs'].push(x.run);
    }
    for (const g of groups.values()) {
      const a = g.ins[0] || null, b = g.outs[0] || null;
      const side = { key: g.side, name: sideName(g.side), inRun: a, outRun: b };
      const ref = a || b;
      side.m = a && a.mEnd > 0 ? a.mEnd : b && b.mStart > 0 ? b.mStart : null;
      side.Tin = a ? a.T : null; side.Tout = b ? b.T : null;
      side.fluid = ref ? ref.fluid : null;
      const cps = [a, b].filter(r => r && r.props && r.props.cp && r.phase !== 'G').map(r => r.props.cp);
      const cpsAll = [a, b].filter(r => r && r.props && r.props.cp).map(r => r.props.cp);
      side.cp = (cps.length ? cps : cpsAll).reduce((s, v, i, arr) => s + v / arr.length, 0) || null;
      side.latent = 0;
      if (a && b && a.phase === 'G' && b.phase !== 'G') { side.change = 'condensing'; side.latent = -((a.props.hv) || (a.fluid && a.fluid.hv) || 2000); }
      else if (a && b && a.phase !== 'G' && b.phase === 'G') { side.change = 'evaporating'; side.latent = (b.props.hv) || (b.fluid && b.fluid.hv) || (a.props.hv) || 2000; }
      side.Q = C.sideDuty(side.m, side.cp, side.Tin, side.Tout, side.latent);
      if (side.Q === null && side.m > 0 && (side.Tin === null || side.Tout === null)) side.missing = 'Enter the inlet and outlet temperatures';
      out.sides.push(side);
    }
    const withQ = out.sides.filter(s => isNum(s.Q));
    const hot = withQ.filter(s => s.Q < 0).sort((x, y) => x.Q - y.Q)[0] || null;
    const cold = withQ.filter(s => s.Q > 0).sort((x, y) => y.Q - x.Q)[0] || null;
    out.hot = hot; out.cold = cold;
    const qd = num(d.qd);
    out.Q = qd !== null ? qd : hot && cold ? (Math.abs(hot.Q) + cold.Q) / 2 : hot ? Math.abs(hot.Q) : cold ? cold.Q : null;
    out.Qsrc = qd !== null ? 'set' : hot && cold ? 'both' : hot || cold ? 'one' : '';
    if (hot && cold) {
      out.imbalance = Math.abs(Math.abs(hot.Q) - cold.Q) / Math.max(Math.abs(hot.Q), cold.Q) * 100;
      if (out.imbalance > 5) out.warnings.push({ sev: 'warning', key: 'balance', text: `Heat balance off by ${fmt(out.imbalance)} %: hot side releases ${fmt(Math.abs(hot.Q))} kW, cold side absorbs ${fmt(cold.Q)} kW` });
      const L = C.lmtd(hot.Tin, hot.Tout, cold.Tin, cold.Tout, d.flow === 'parallel');
      out.lmtd = L;
      if (L.cross) out.warnings.push({ sev: 'error', key: 'cross', text: `Temperature cross: the hot and cold temperatures overlap (ΔT1 ${fmt(L.dt1)} K, ΔT2 ${fmt(L.dt2)} K)` });
      else if (Math.min(L.dt1, L.dt2) < 3) out.warnings.push({ sev: 'warning', key: 'approach', text: `Temperature approach only ${fmt(Math.min(L.dt1, L.dt2))} K — very large exchanger` });
      // typical U
      let uKey = 'LL';
      const ph = s => (s.inRun && s.inRun.phase) || (s.outRun && s.outRun.phase) || 'L';
      if (hot.change === 'condensing') uKey = hot.fluid && hot.fluid.steam ? 'steamL' : 'condensing';
      else if (ph(hot) === 'G' && ph(cold) === 'G') uKey = 'GG';
      else if (ph(hot) === 'G' || ph(cold) === 'G') uKey = 'GL';
      else if ([hot, cold].some(s => s.inRun && s.inRun.props.mu > 10)) uKey = 'viscous';
      if (out.jacket) uKey = 'jacket';
      out.uKey = uKey;
      out.U = num(d.u) || C.U_TYPICAL[uKey].U;
      if (!num(d.u)) assume(out.assumed, `U = ${fmt(out.U)} W/m²·K (typical ${C.U_TYPICAL[uKey].name.toLowerCase()})`);
      if (L.lmtd && out.Q) out.area = out.Q * 1000 / (out.U * L.lmtd);
    } else if (out.Q) {
      // one side known: utility estimate
      const q = out.Q;
      const one = hot || cold;
      out.utility = one === cold
        ? { kind: 'heat', steam: q * 3600 / C.waterHv(C.waterTsat(4.5)), steamNote: 'LP steam 3.5 barg', power: q / 0.95 }
        : { kind: 'cool', cw: q * 3600 / (4.18 * 10) / 1000, cwNote: 'cooling water, ΔT 10 K' };
      if (!out.jacket && out.sides.length < 2) out.warnings.push({ sev: 'info', text: 'Only one side of the exchanger has stream data: the duty comes from that side' });
    }
    for (const s of out.sides) if (s.missing && s.m > 0) out.warnings.push({ sev: 'info', text: `${s.name}: ${s.missing.toLowerCase()}` });
    if (!out.sides.length) out.warnings.push({ sev: 'info', text: 'Connect lines to the exchanger nozzles to calculate the duty' });
    return out;
  }
  function sideName(k) {
    if (!k) return 'Process';
    return k.charAt(0).toUpperCase() + k.slice(1) + ' side';
  }

  /* ==============================================================================================================
   * Mass balance
   * ============================================================================================================ */

  function massBalance(A) {
    const out = [];
    for (const [id, c] of A.comps) {
      if (c.pass || ['connector', 'instrument', 'other', 'cv'].indexOf(c.kind) >= 0) continue;
      const t = touchOf(A, id);
      if (!t.length) continue;
      // exchangers / jackets balance per side; everything else as one node (jacket sides separately)
      const groups = new Map();
      for (const x of t) {
        const s = portSide(x.port);
        const key = c.kind === 'hx' ? (s.side === '*' ? '' : s.side) : (/jacket/.test(s.side) ? s.side : '');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(x);
      }
      for (const [side, list] of groups) {
        const ins = list.filter(x => x.dir === 'in'), outs = list.filter(x => x.dir === 'out');
        if (!ins.length || !outs.length) continue;
        if (c.kind === 'psv') continue;
        const known = x => (x.dir === 'in' ? x.run.mEnd : x.run.mStart) > 0;
        const bal = { id, side, tag: tagOf(c), kind: c.kind, ins: ins.map(x => x.run), outs: outs.map(x => x.run), items: [id] };
        if (!list.every(known)) { bal.status = 'incomplete'; bal.missing = list.filter(x => !known(x)).map(x => x.run); out.push(bal); continue; }
        bal.in = ins.reduce((s, x) => s + x.run.mEnd, 0);
        bal.out = outs.reduce((s, x) => s + x.run.mStart, 0);
        bal.diff = bal.in - bal.out;
        bal.pct = Math.abs(bal.diff) / Math.max(bal.in, bal.out) * 100;
        // a balance that is satisfied only because one side inherited its flow is trivially fine
        bal.status = bal.pct <= 1 ? 'ok' : 'mismatch';
        bal.sev = /^tank\./.test(c.def.id) ? 'info' : 'warning';
        out.push(bal);
      }
    }
    // tees: flow after a branch-off must stay positive
    for (const run of A.runs) {
      run.flows.forEach((f, i) => {
        if (f.start > 0 && f.end !== null && f.end < -1e-6) {
          out.push({ id: run.pieces[i], tee: true, status: 'mismatch', sev: 'error', tag: run.lineNo || (run.no ? 'stream ' + run.no : 'line'), in: f.start, out: f.start - f.end, diff: f.end, pct: 100, items: [run.pieces[i]], run });
        }
      });
    }
    A.balance = out;
  }

  /* ==============================================================================================================
   * Issues (for Lint, the panel and the report)
   * ============================================================================================================ */

  function collectIssues(A) {
    const add = (rule, sev, items, message, key, data) => A.issues.push({ rule, sev, items, message, key: key || '', data: data || null });
    const label = run => (run.lineNo ? `Line ${run.lineNo}` : run.no ? `Stream ${run.no}` : 'A line');
    for (const run of A.runs) {
      const sz = run.sizing;
      if (sz && sz.current) {
        for (const p of sz.current.problems) {
          const rec = sz.recommended && sz.recommended.size !== sz.current.size ? sz.recommended : null;
          const tail = rec && p.key !== 'slow' ? ` — suggest ${C.sizeLabel(rec.size, A.sys === 'US' ? 'in' : 'dn')} (${fmt(rec.h.v)} m/s)` : '';
          if (p.key === 'fast' || p.key === 'erosion' || p.key === 'rhov2') add('proc.velocity', p.sev === 'error' ? 'error' : 'warning', run.pieces, `${label(run)} (${run.sizeText}): ${p.text}${tail}`, p.key, { run: run.id, size: rec && rec.size });
          else if (p.key === 'dp') add('proc.dp', 'warning', run.pieces, `${label(run)} (${run.sizeText}): ${p.text}${tail}`, p.key, { run: run.id, size: rec && rec.size });
          else if (p.key === 'slow') add('proc.velocity', 'info', run.pieces, `${label(run)} (${run.sizeText}): ${p.text}`, p.key, { run: run.id, size: rec && rec.size });
        }
      } else if (sz && !run.size && run.mMax > 0) {
        add('proc.size', 'info', run.pieces, `${label(run)} has a flow but no line size — suggested ${C.sizeLabel(sz.recommended.size, A.sys === 'US' ? 'in' : 'dn')} (${fmt(sz.recommended.h.v)} m/s)`, 'nosize', { run: run.id, size: sz.recommended.size });
      }
      for (const w of run.warnings) if (w.key === 'flash' || w.key === 'wet') add('proc.phase', 'warning', run.pieces, `${label(run)}: ${w.text}`, w.key);
      if (run.hasOwn && (run.mMax > 0) && !run.fluid && !num(run.d.rho)) add('proc.fluid', 'info', run.pieces, `${label(run)}: pick a fluid or enter a density`, 'fluid');
    }
    for (const [id, r] of A.calcs) {
      const c = A.comps.get(id);
      const tag = tagOf(c);
      for (const w of r.warnings || []) {
        if (w.sev === 'info' && !/choked|cav|open|body/.test(w.key || '')) continue;
        const rule = r.kind === 'pump' ? 'proc.pump' : r.kind === 'cv' ? 'proc.cv' : r.kind === 'psv' ? 'proc.psv' : r.kind === 'hx' ? 'proc.hx' : null;
        if (!rule) continue;
        add(rule, w.sev === 'error' ? 'error' : w.sev === 'info' ? 'info' : 'warning', [id], `${tag}: ${w.text}`, w.key || w.text.slice(0, 16));
      }
    }
    for (const b of A.balance) {
      if (b.status !== 'mismatch') continue;
      if (b.tee) add('proc.balance', 'error', b.items, `Tee on ${b.tag}: the branches draw ${fmt(b.out)} kg/h but only ${fmt(b.in)} kg/h arrives`, 'tee');
      else add('proc.balance', b.sev, b.items, `Mass balance of ${b.tag}${b.side ? ' (' + sideName(b.side).toLowerCase() + ')' : ''}: in ${fmt(b.in)} kg/h, out ${fmt(b.out)} kg/h (${b.diff > 0 ? '+' : ''}${fmt(b.diff)} kg/h, ${fmt(b.pct)} %)${b.sev === 'info' ? ' — tank accumulates' : ''}`, b.side || 'main');
    }
  }

  /* ==============================================================================================================
   * Mutations (all through the Doc API, one commit each)
   * ============================================================================================================ */

  /** Merge `patch` into the stream data of the run containing `pipeId` (every piece). null/'' values clear keys. */
  function patchRun(doc, run, patch) {
    const base = Object.assign({}, run.own);
    for (const k in patch) base[k] = patch[k];
    const clean = cleanProc(base);
    doc.updateMany(run.pieces.map(id => {
      const p = Object.assign({}, (doc.get(id) || {}).props || {});
      if (clean) p.proc = clean; else delete p.proc;
      return { id, patch: { props: { proc: clean || undefined } } };
    }));
    // props merge keeps keys: remove the key entirely when cleared
    if (!clean) for (const id of run.pieces) { const it = doc.get(id); if (it && it.props && 'proc' in it.props) delete it.props.proc; }
  }
  function setStream(pipeId, patch, label) {
    const doc = appDoc();
    const A = analyze(doc);
    const run = A && A.runByPipe.get(pipeId);
    if (!run) return false;
    patchRun(doc, run, patch);
    if ('no' in patch && flagsOn(doc)) syncFlags(doc, { add: true });
    return doc.commit(label || 'Edit stream data');
  }
  function setComp(compId, patch, label) {
    const doc = appDoc();
    const it = doc && doc.get(compId);
    if (!it) return false;
    const base = Object.assign({}, procOf(it) || {}, patch);
    const clean = cleanProc(base);
    doc.update(compId, { props: { proc: clean || undefined } });
    if (!clean) { const x = doc.get(compId); if (x.props && 'proc' in x.props) delete x.props.proc; }
    return doc.commit(label || 'Edit process data');
  }

  /** Line sizing proposals for every run with a flow. */
  function sizeProposals(doc) {
    const A = analyze(doc);
    if (!A) return [];
    return A.runs.filter(r => r.sizing).map(r => {
      const cur = r.sizing.current, rec = r.sizing.recommended;
      return {
        run: r, pipe: r.pieces[0], lineNo: r.lineNo, no: r.no, fluid: r.fluid ? r.fluid.name : r.fluidText || '—', m: r.mMax, q: r.qAct,
        service: r.sizing.limits, current: cur, recommended: rec, sch: r.sch,
        change: !cur || (cur.status !== 'ok' && cur.size !== rec.size), status: cur ? cur.status : 'nosize',
      };
    });
  }
  /** Apply sizes: list of {pipe, size(row), sch}. opts.lineNo: rewrite a leading size token in line numbers. */
  function applySizes(list, opts) {
    opts = opts || {};
    const doc = appDoc();
    const A = analyze(doc);
    if (!A || !list.length) return 0;
    const style = opts.style || C.sizeStyleOf(doc.pipes().map(p => p.props && p.props.size), A.sys);
    let n = 0;
    for (const x of list) {
      const run = A.runByPipe.get(x.pipe);
      if (!run || !x.size) continue;
      const label = C.sizeLabel(x.size, style);
      const ups = [];
      for (const id of run.pieces) {
        const it = doc.get(id);
        const patch = { props: { size: label } };
        if (opts.lineNo !== false && it.lineNo) {
          const oldTok = String(it.props && it.props.size || '').trim();
          const m = /^([^-\s]+)([-\s].*)$/.exec(it.lineNo);
          if (m && oldTok && m[1].replace(/["”]/g, '') === oldTok.replace(/["”]/g, '')) patch.lineNo = label.replace(/^DN/, '') + m[2];
        }
        ups.push({ id, patch });
      }
      doc.updateMany(ups);
      if (x.sch && x.sch !== run.sch) patchRun(doc, run, { sch: x.sch });
      n++;
    }
    if (n) doc.commit(n === 1 ? 'Size line' : `Size ${n} lines`);
    return n;
  }

  /** Number the streams in flow order (sources first, then left to right). */
  function renumber(opts) {
    opts = Object.assign({ start: 1, utility: false, onlyData: false }, opts || {});
    const doc = appDoc();
    const A = analyze(doc);
    if (!A) return 0;
    const runs = A.runs.filter(r => (opts.onlyData ? r.hasOwn || r.mMax > 0 : true) && (opts.utility || r.lineType !== 'utility' || r.hasOwn));
    // depth = longest chain of upstream runs (through equipment and tees)
    const depth = new Map();
    const ups = run => {
      const list = [];
      if (run.start.comp) for (const x of touchOf(A, run.start.comp.it.id)) if (x.dir === 'in' && x.run !== run) list.push(x.run);
      if (run.start.host) list.push(run.start.host);
      return list;
    };
    const dep = (run, stack) => {
      if (depth.has(run)) return depth.get(run);
      if (stack.has(run)) return 0;
      stack.add(run);
      let d = 0;
      for (const u of ups(run)) d = Math.max(d, dep(u, stack) + 1);
      stack.delete(run);
      depth.set(run, d);
      return d;
    };
    runs.forEach(r => dep(r, new Set()));
    runs.sort((a, b) => (depth.get(a) - depth.get(b)) || (a.startPt[0] - b.startPt[0]) || (a.startPt[1] - b.startPt[1]));
    let n = +opts.start || 1;
    for (const r of runs) patchRun(doc, r, { no: String(n++) });
    if (flagsOn(doc)) syncFlags(doc, { add: true });
    doc.commit(`Renumber ${runs.length} streams`);
    return runs.length;
  }

  /* ---------- stream flags ---------- */

  const flagItems = doc => doc.items.filter(i => i.type === 'block' && i.kind === 'streamFlag');
  const flagsOn = doc => flagItems(doc).length > 0;
  /** Default anchor of a flag on a run: 30 % along the longest segment of its longest piece. */
  function flagSpot(run) {
    let best = null;
    for (const p of run.pipes) {
      const ls = PID.Geom.longestSegment(p.points);
      if (ls && (!best || ls.len > best.ls.len)) best = { p, ls };
    }
    if (!best) return { pipe: run.pieces[0], t: 0.5 };
    const total = PID.Geom.polylineLength(best.p.points);
    let before = 0;
    for (let i = 0; i < best.ls.i; i++) before += PID.Geom.dist({ x: best.p.points[i][0], y: best.p.points[i][1] }, { x: best.p.points[i + 1][0], y: best.p.points[i + 1][1] });
    // near the upstream end of the segment: clear of the line-number label, which sits around the middle
    const along = Math.max(Math.min(18, best.ls.len / 2), Math.min(best.ls.len * 0.14, best.ls.len - 18));
    return { pipe: best.p.id, t: total ? (before + along) / total : 0.5 };
  }
  /** The flags of a drawing whose lines are about to be drawn anew (js/tidy.js), each with its stream number. */
  function takeFlags(doc) {
    const A = flagsOn(doc) && analyze(doc, { fresh: true });
    return A ? flagItems(doc).map(f => ({ flag: PID.clone(f), no: (A.runByPipe.get(f.props && f.props.pipe) || {}).no })).filter(x => x.no) : [];
  }
  /** Put them back: a flag whose line is gone goes to the line that now has its stream number. No commit. */
  function putFlags(doc, list) {
    const A = analyze(doc, { fresh: true }), has = new Set(flagItems(doc).map(f => A.runByPipe.get(f.props && f.props.pipe)));
    for (const { flag, no } of list) {
      if (A.runByPipe.has(flag.props.pipe)) continue;
      const run = A.runs.find(r => r.no === no && !has.has(r));
      if (!run) continue;
      has.add(run);
      const s = flagSpot(run), patch = { x: 0, y: 0, props: Object.assign({}, flag.props, { pipe: s.pipe, t: +s.t.toFixed(4) }) };
      if (doc.has(flag.id)) doc.update(flag.id, patch); else doc.add(Object.assign(flag, patch));
    }
  }
  /** Add flags for numbered runs without one (opts.add) and remove flags of runs without a number. No commit. */
  function syncFlags(doc, opts) {
    const A = analyze(doc, { fresh: true });
    if (!A) return 0;
    const flags = flagItems(doc);
    const byRun = new Map();
    const drop = [];
    for (const f of flags) {
      const run = A.runByPipe.get(f.props && f.props.pipe);
      if (!run || !run.no || byRun.has(run)) { drop.push(f.id); continue; }
      byRun.set(run, f);
    }
    if (drop.length) doc.remove(drop);
    let n = 0;
    if (opts && opts.add) {
      for (const run of A.runs) {
        if (!run.no || byRun.has(run)) continue;
        const s = flagSpot(run);
        doc.addNew(PID.Model.block('streamFlag', 0, 0, { title: '', w: null, props: { pipe: s.pipe, t: +s.t.toFixed(4) } }));
        n++;
      }
    }
    return n;
  }
  function showFlags(on) {
    const doc = appDoc();
    if (!doc) return false;
    if (on === undefined) on = !flagsOn(doc);
    if (on) {
      const A = analyze(doc);
      if (!A.runs.some(r => r.no)) {
        if (PID.UI) PID.UI.toast('No stream numbers yet — use Process ▸ Renumber streams first', { type: 'warn', timeout: 4000 });
        return false;
      }
      syncFlags(doc, { add: true });
      doc.commit('Show stream numbers');
    } else {
      const flags = flagItems(doc);
      if (!flags.length) return false;
      if (flags.some(f => PID.isLocked(f, doc))) {
        if (PID.UI) PID.UI.toast('The stream numbers are locked. Unlock them or their layer first.', { type: 'warn', timeout: 4000 });
        return false;
      }
      doc.remove(flags.map(f => f.id));
      doc.commit('Hide stream numbers');
    }
    return true;
  }

  /* ---------- stream table ---------- */

  function insertStreamTable(opts) {
    const doc = appDoc();
    if (!doc) return null;
    const blk = PID.Model.block('streamTable', 0, 0, { title: 'HEAT & MATERIAL BALANCE', w: null, props: { rows: null, streams: null, cols: 8 } });
    let spot = opts && opts.at ? { x: opts.at.x, y: opts.at.y } : null;
    let size = tableSize(blk, doc);
    if (!spot) {
      // try the default band width, then wider (one band) and narrower layouts until one fits a free area of the sheet
      const n = Math.max(1, tableData(blk, doc).streams.length);
      const tries = [8, n, 12, 6, 5, 4].filter((v, i, a) => v >= 2 && v <= 20 && a.indexOf(v) === i);
      for (const cols of tries) {
        blk.props.cols = cols;
        size = tableSize(blk, doc);
        spot = freeSpot(doc, size.w, size.h, true);
        if (spot) break;
      }
      if (!spot) {
        blk.props.cols = 8;
        size = tableSize(blk, doc);
        spot = belowSheet(doc, size.h);
        if (PID.UI) PID.UI.toast('No free space on the sheet for the stream table: it was placed below the drawing — drag it into place or use a larger sheet', { type: 'warn', timeout: 6000 });
      }
    }
    blk.x = spot.x; blk.y = spot.y;
    const it = doc.addNew(blk);
    doc.commit('Insert stream table');
    if (PID.Editor && PID.Editor.select) safe(() => { PID.Editor.select([it.id]); PID.Editor.revealBox && PID.Editor.revealBox({ x: blk.x, y: blk.y, w: size.w, h: size.h }); });
    return it;
  }
  function belowSheet(doc, h) {
    const lay = safe(() => PID.Sheet.layout(doc), null);
    const fr = (lay && lay.frame) || { x: 40, y: 40, w: doc.sheet.width - 80, h: doc.sheet.height - 80 };
    return { x: Math.round((fr.x + 12) / 10) * 10, y: Math.round((doc.sheet.height + 30) / 10) * 10 };
  }
  /** Free area of w × h inside the drawing frame (symbols, labels, sheet panels and every pipe segment avoided), or null. */
  function freeSpot(doc, w, h, strict) {
    const lay = safe(() => PID.Sheet.layout(doc), null);
    const fr = (lay && lay.frame) || { x: 40, y: 40, w: doc.sheet.width - 80, h: doc.sheet.height - 80 };
    const obst = [], segs = [];
    for (const it of doc.items) {
      if (it.type === 'pipe' && Array.isArray(it.points)) {
        for (let i = 0; i + 1 < it.points.length; i++) segs.push([it.points[i], it.points[i + 1]]);
        continue;
      }
      if (it.type === 'block' && it.kind === 'streamFlag') continue;
      const b = safe(() => doc.itemBounds(it), null);
      if (b) obst.push(PID.Geom.expandBox(b, 8));
    }
    if (lay) for (const k of ['titleBlock', 'revisions', 'legend', 'header']) if (lay[k] && lay[k].w) obst.push(PID.Geom.expandBox(lay[k], 8));
    const m = 8;
    const segHits = box => segs.some(([a, b]) => {
      const x1 = Math.min(a[0], b[0]) - m, x2 = Math.max(a[0], b[0]) + m, y1 = Math.min(a[1], b[1]) - m, y2 = Math.max(a[1], b[1]) + m;
      return x2 > box.x && x1 < box.x + box.w && y2 > box.y && y1 < box.y + box.h;
    });
    const g = 10;
    for (let y = fr.y + fr.h - h - 12; y >= fr.y + 12; y -= g * 2) {
      for (let x = fr.x + 12; x + w <= fr.x + fr.w - 12; x += g * 2) {
        const box = { x, y, w, h };
        if (!obst.some(o => PID.Geom.boxesIntersect(o, box)) && !segHits(box)) return { x: Math.round(x / g) * g, y: Math.round(y / g) * g };
      }
    }
    if (strict) return null;
    return { x: Math.round((fr.x + 12) / g) * g, y: Math.round((fr.y + fr.h - h - 12) / g) * g };
  }

  /* ==============================================================================================================
   * Sheet blocks (SVG)
   * ============================================================================================================ */

  const FONT = 'Arial, Helvetica, sans-serif';
  const S = (tag, attrs, kids) => PID.svg(tag, attrs || {}, kids || []);
  const textW = (s, size, bold) => String(s).length * size * (bold ? 0.6 : 0.55);

  const ROWS = {
    name: { label: 'Description' }, from: { label: 'From' }, to: { label: 'To' }, line: { label: 'Line no.' },
    fluid: { label: 'Fluid' }, phase: { label: 'Phase' },
    m: { label: 'Mass flow', q: 'massFlow' }, q: { label: 'Volume flow (actual)', q: 'volFlow' }, std: { label: 'Gas flow (normal)', q: 'stdFlow' },
    p: { label: 'Pressure', q: 'pressure' }, t: { label: 'Temperature', q: 'temp' }, rho: { label: 'Density', q: 'density' },
    mu: { label: 'Viscosity', q: 'visc' }, cp: { label: 'Heat capacity', q: 'cp' }, mw: { label: 'Mol. weight', q: 'mw' },
    size: { label: 'Line size' }, v: { label: 'Velocity', q: 'velocity' }, dp: { label: 'Δp per 100 m', q: 'dpLen' },
  };
  const ROW_ORDER = ['name', 'line', 'from', 'to', 'fluid', 'phase', 'm', 'q', 'std', 'p', 't', 'rho', 'mu', 'cp', 'mw', 'size', 'v', 'dp'];
  const PHASE_TXT = { L: 'Liquid', G: 'Vapour', '2P': 'Two-phase' };

  const endName = (e, A) => {
    if (e.comp) return tagOf(e.comp) || '';
    if (e.host) return e.host.no ? 'S' + e.host.no : e.host.lineNo || 'line';
    return '';
  };
  /** Cell texts of one stream for the table (display units). */
  function streamCells(run, A) {
    const sys = A.sys;
    const v = (q, x) => (isNum(x) ? fmt(U.to(q, x, sys)) : '');
    const hCur = run.sizing && run.sizing.current && run.sizing.current.h;
    return {
      no: run.no || '', name: str(run.d.name || run.own.name || ''), line: run.lineNo,
      from: endName(run.start, A), to: endName(run.end, A),
      fluid: run.fluid ? run.fluid.name : run.fluidText, phase: PHASE_TXT[run.phase] || '',
      m: v('massFlow', run.mMax), q: run.qAct ? v('volFlow', run.qAct) : '', std: run.qStd ? v('stdFlow', run.qStd) : '',
      p: run.P !== null ? v('pressure', run.P) : '', t: run.T !== null ? v('temp', run.T) : '',
      rho: run.fluid || run.d.rho ? v('density', run.props.rho) : '', mu: run.fluid || run.d.mu ? v('visc', run.props.mu) : '',
      cp: run.props.cp ? v('cp', run.props.cp) : '', mw: run.props.mw ? fmt(run.props.mw) : '',
      size: run.sizeText, v: hCur ? v('velocity', hCur.v) : '', dp: hCur ? v('dpLen', hCur.dp100) : '',
    };
  }
  function tableData(item, doc) {
    const A = analyze(doc);
    const p = item.props || {};
    const rows = (Array.isArray(p.rows) && p.rows.length ? p.rows : DEFAULT_ROWS).filter(k => ROWS[k]).sort((a, b) => ROW_ORDER.indexOf(a) - ROW_ORDER.indexOf(b));
    let streams = A ? A.runs.filter(r => r.no).sort(byStreamNo) : [];
    if (Array.isArray(p.streams)) streams = streams.filter(r => p.streams.indexOf(r.no) >= 0);
    return { A, rows, streams, cells: streams.map(r => streamCells(r, A)), sys: A ? A.sys : 'SI', cols: Math.max(2, Math.min(20, +p.cols || 8)) };
  }
  const LAB_W = 96, UNIT_W = 46, COL_W = 58, ROW_H = 11, HEAD_H = 16, TITLE_H = 18, FOOT_H = 12, F_CELL = 6.6, F_LAB = 6.8;
  function tableGeom(td) {
    const nb = Math.max(1, Math.ceil(td.streams.length / td.cols));
    const per = Math.min(td.cols, Math.max(1, td.streams.length));
    // column width: widest cell of all streams (shrink-fit above)
    let cw = COL_W;
    for (const c of td.cells) for (const k of td.rows.concat(['no'])) cw = Math.max(cw, Math.min(110, textW(c[k] || '', F_CELL) + 8));
    const bandH = HEAD_H + td.rows.length * ROW_H;
    const w = LAB_W + UNIT_W + per * cw;
    return { nb, per, cw, bandH, w, h: TITLE_H + nb * bandH + (nb - 1) * 6 + FOOT_H };
  }
  function tableSize(item, doc) { return tableGeom(tableData(item, doc)); }

  function renderTable(item, doc) {
    const td = tableData(item, doc);
    const gm = tableGeom(td);
    const x0 = +item.x || 0, y0 = +item.y || 0;
    const g = S('g', { class: 'block-streamtable', 'font-family': FONT });
    const ink = S('g', { stroke: 'currentColor', fill: 'none' });
    const txt = S('g', { fill: 'currentColor', stroke: 'none' });
    g.append(S('rect', { class: 'block-bg', x: x0, y: y0, width: gm.w, height: gm.h, fill: '#fff', stroke: 'none' }), ink, txt);
    const T = (x, y, s, o) => {
      o = o || {};
      let t = String(s === null || s === undefined ? '' : s);
      const size = o.size || F_CELL;
      if (o.max && textW(t, size, o.bold) > o.max) { while (t.length > 1 && textW(t + '…', size, o.bold) > o.max) t = t.slice(0, -1); t += '…'; }
      txt.appendChild(S('text', { x, y, 'font-size': size, 'font-weight': o.bold ? 'bold' : null, 'font-style': o.italic ? 'italic' : null, 'text-anchor': o.anchor || 'start', text: t }));
    };
    const line = (x1, y1, x2, y2, w) => ink.appendChild(S('line', { x1, y1, x2, y2, 'stroke-width': w || 0.5 }));
    // title
    T(x0 + gm.w / 2, y0 + 12, str(item.title).trim().toUpperCase() || 'HEAT & MATERIAL BALANCE', { size: 8.5, bold: true, anchor: 'middle', max: gm.w - 8 });
    line(x0, y0 + TITLE_H, x0 + gm.w, y0 + TITLE_H, 0.75);
    let y = y0 + TITLE_H;
    if (!td.streams.length) {
      T(x0 + gm.w / 2, y + HEAD_H / 2 + 2.5, 'NO NUMBERED STREAMS — PROCESS ▸ RENUMBER STREAMS', { size: 6.5, italic: true, anchor: 'middle' });
    }
    for (let b = 0; b < gm.nb; b++) {
      const part = td.streams.slice(b * td.cols, (b + 1) * td.cols);
      const cells = td.cells.slice(b * td.cols, (b + 1) * td.cols);
      const by = y;
      // header: stream numbers in diamonds
      T(x0 + 4, by + HEAD_H / 2 + 2.4, 'STREAM NO.', { size: F_LAB, bold: true });
      T(x0 + LAB_W + 4, by + HEAD_H / 2 + 2.4, td.sys === 'US' ? 'UNITS (US)' : 'UNITS (SI)', { size: 5.8, italic: true });
      part.forEach((r, i) => {
        const cx = x0 + LAB_W + UNIT_W + gm.cw * (i + 0.5), cy = by + HEAD_H / 2;
        const lab = r.no;
        const hw = Math.max(10, textW(lab, 7, true) / 2 + 6), hh = 6;
        ink.appendChild(S('path', { d: `M${cx - hw} ${cy}L${cx} ${cy - hh}L${cx + hw} ${cy}L${cx} ${cy + hh}Z`, 'stroke-width': 0.75 }));
        T(cx, cy + 2.5, lab, { size: 7, bold: true, anchor: 'middle' });
      });
      let ry = by + HEAD_H;
      line(x0, ry, x0 + gm.w, ry, 0.75);
      td.rows.forEach((k, ri) => {
        const R = ROWS[k];
        T(x0 + 4, ry + ROW_H - 3.3, R.label.toUpperCase(), { size: F_LAB, max: LAB_W - 6 });
        if (R.q) T(x0 + LAB_W + 4, ry + ROW_H - 3.3, U.unit(R.q, td.sys), { size: F_CELL, max: UNIT_W - 6 });
        cells.forEach((c, i) => T(x0 + LAB_W + UNIT_W + gm.cw * (i + 0.5), ry + ROW_H - 3.3, c[k] || '—', { size: F_CELL, anchor: 'middle', max: gm.cw - 6 }));
        ry += ROW_H;
        if (ri < td.rows.length - 1) line(x0, ry, x0 + gm.w, ry, 0.35);
      });
      // vertical rulings
      line(x0 + LAB_W, by, x0 + LAB_W, by + gm.bandH, 0.5);
      line(x0 + LAB_W + UNIT_W, by, x0 + LAB_W + UNIT_W, by + gm.bandH, 0.75);
      for (let i = 1; i < part.length; i++) line(x0 + LAB_W + UNIT_W + gm.cw * i, by, x0 + LAB_W + UNIT_W + gm.cw * i, by + gm.bandH, 0.35);
      ink.appendChild(S('rect', { x: x0, y: by, width: gm.w, height: gm.bandH, 'stroke-width': 0.75 }));
      y = by + gm.bandH + 6;
    }
    if (!td.streams.length) y = y0 + TITLE_H + HEAD_H + 6;
    const fy = y0 + gm.h - 3.5;
    T(x0 + 4, fy, PRELIM, { size: 5.6, italic: true, bold: true, max: gm.w * 0.62 });
    if (str(item.text).trim()) T(x0 + gm.w - 4, fy, str(item.text).trim().split('\n')[0], { size: 5.6, italic: true, anchor: 'end', max: gm.w * 0.36 });
    ink.appendChild(S('rect', { x: x0, y: y0, width: gm.w, height: gm.h, 'stroke-width': 1 }));
    g.appendChild(S('rect', { class: 'hit', x: x0, y: y0, width: gm.w, height: gm.h, fill: 'transparent', stroke: 'none' }));
    return g;
  }

  /** Anchor of a flag on its pipe: {x, y, angle} or null. */
  function flagAnchor(item, doc) {
    const p = item.props || {};
    const pipe = p.pipe && doc.get(p.pipe);
    if (!pipe || !Array.isArray(pipe.points) || pipe.points.length < 2) return null;
    const pts = pipe.points;
    const L = PID.Geom.polylineLength(pts);
    const t = isNum(+p.t) ? Math.max(0, Math.min(1, +p.t)) : 0.5;
    const at = PID.Geom.pointAtLength(pts, L * t);
    return at ? { x: at.x, y: at.y, angle: at.angle || 0 } : null;
  }
  function renderFlag(item, doc) {
    const g = S('g', { class: 'block-streamflag', 'font-family': FONT });
    const a = flagAnchor(item, doc);
    const A = analyze(doc);
    const run = a && A ? A.runByPipe.get(item.props.pipe) : null;
    const label = run && run.no ? run.no : '?';
    const dx = +item.x || 0, dy = +item.y || 0;
    const ax = a ? a.x : dx, ay = a ? a.y : dy;
    const cx = a ? ax + dx : dx, cy = a ? ay + dy : dy;
    const hw = Math.max(11, textW(label, 8, true) / 2 + 7), hh = 8;
    const off = Math.hypot(dx, dy);
    if (a && off > hh + 2) {
      // leader from the diamond to the line + a dot on the line
      const k = Math.min(1, (Math.abs(dx) / hw + Math.abs(dy) / hh) ? 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh) : 0);
      g.appendChild(S('line', { x1: ax, y1: ay, x2: cx - dx * k, y2: cy - dy * k, stroke: 'currentColor', 'stroke-width': 0.6 }));
      g.appendChild(S('circle', { cx: ax, cy: ay, r: 1.4, fill: 'currentColor', stroke: 'none' }));
    }
    g.appendChild(S('path', { d: `M${cx - hw} ${cy}L${cx} ${cy - hh}L${cx + hw} ${cy}L${cx} ${cy + hh}Z`, fill: '#fff', stroke: 'currentColor', 'stroke-width': 1, 'stroke-dasharray': run && run.no ? null : '2 1.5' }));
    g.appendChild(S('text', { x: cx, y: cy + 3, 'font-size': 8, 'font-weight': 'bold', 'text-anchor': 'middle', fill: 'currentColor', stroke: 'none', text: label }));
    g.appendChild(S('rect', { class: 'hit', x: cx - hw, y: cy - hh, width: hw * 2, height: hh * 2, fill: 'transparent', stroke: 'none' }));
    return g;
  }
  function renderOwn(item, doc) {
    return item.kind === 'streamTable' ? renderTable(item, doc) : renderFlag(item, doc);
  }
  /** What a block shows (re-render in place when it changes). */
  function blockSig(item, doc) {
    if (item.kind === 'streamFlag') {
      const a = flagAnchor(item, doc);
      const A = analyze(doc);
      const run = A && A.runByPipe.get(item.props && item.props.pipe);
      return [a && Math.round(a.x * 10), a && Math.round(a.y * 10), item.x, item.y, run && run.no].join('|');
    }
    const td = tableData(item, doc);
    return JSON.stringify([item.x, item.y, item.title, item.text, item.props, td.sys, td.rows, td.cells.map(c => [c.no].concat(td.rows.map(k => c[k])))]);
  }

  // Sheet.renderBlock is called dynamically by render.js: wrap it so our block kinds render (also in export).
  if (PID.Sheet && typeof PID.Sheet.renderBlock === 'function' && !PID.Sheet.renderBlock._proc) {
    const orig = PID.Sheet.renderBlock;
    const wrapped = function (item, doc) {
      if (item && OWN_BLOCKS[item.kind]) {
        const d = doc || appDoc();
        return safe(() => renderOwn(item, d), null);
      }
      return orig.apply(this, arguments);
    };
    wrapped._proc = true;
    PID.Sheet.renderBlock = wrapped;
  }

  const sigs = new Map();
  let refreshQueued = false;
  function queueRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    const run = () => { refreshQueued = false; refreshBlocks(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 16);
  }
  /** Re-draw our blocks whose content changed (pipes moved, stream data edited, units switched). */
  function refreshBlocks() {
    const doc = appDoc();
    if (!doc || !PID.Render || !PID.Render.elementFor) return;
    let any = false;
    for (const it of doc.items) {
      if (it.type !== 'block' || !OWN_BLOCKS[it.kind]) continue;
      const sig = safe(() => blockSig(it, doc), null);
      const el = PID.Render.elementFor(it.id);
      if (!el || !el.isConnected) { sigs.set(it.id, sig); continue; }
      if (sigs.get(it.id) === sig && el.dataset.procSig === sig) continue;
      sigs.set(it.id, sig);
      const inner = safe(() => renderOwn(it, doc), null);
      if (!inner) continue;
      inner.querySelectorAll('[data-id]').forEach(n => n.removeAttribute('data-id'));
      el.replaceChildren(inner);
      el.dataset.procSig = sig;
      any = true;
    }
    if (any && PID.Editor && typeof PID.Editor.redrawOverlay === 'function') safe(() => PID.Editor.redrawOverlay());
  }

  /** A pipe that carried a flag was deleted: move the flag to a surviving piece of the same line, else drop it. */
  function onRemove(e) {
    const doc = appDoc();
    if (!doc || !e || e.kind !== 'remove' || !lastApp) return;
    const gone = new Set(e.ids || []);
    const fix = [], drop = [];
    for (const f of flagItems(doc)) {
      const pid = f.props && f.props.pipe;
      if (!pid || doc.get(pid)) continue;
      const run = lastApp.runByPipe.get(pid);
      const alive = run && run.pieces.find(id => !gone.has(id) && doc.get(id));
      if (alive) fix.push({ id: f.id, patch: { props: { pipe: alive, t: 0.5 } } }); else drop.push(f.id);
    }
    if (fix.length) doc.updateMany(fix);
    if (drop.length) doc.remove(drop);
  }

  /* ==============================================================================================================
   * Lint rules, review texts, reports
   * ============================================================================================================ */

  const RULES = [
    { id: 'proc.velocity', title: 'Line velocity', severity: 'warning', description: 'Lines with stream data whose velocity is above (or well below) the typical limit for their service, or above the API RP 14E erosional velocity. Preliminary estimate.' },
    { id: 'proc.dp', title: 'Line pressure drop', severity: 'warning', description: 'Lines whose friction loss per 100 m (Darcy-Weisbach / Colebrook) exceeds the typical guide for their service.' },
    { id: 'proc.size', title: 'Line size missing', severity: 'info', description: 'Lines that carry a flow but have no size: a size is suggested from the velocity limits.' },
    { id: 'proc.balance', title: 'Mass balance', severity: 'warning', description: 'Equipment (and exchanger sides) whose inlet and outlet mass flows differ by more than 1 %, and tees whose branches draw more than arrives.' },
    { id: 'proc.phase', title: 'Stream phase', severity: 'warning', description: 'Liquids above their vapour pressure (flashing) and steam below its saturation temperature.' },
    { id: 'proc.pump', title: 'Pump NPSH / head', severity: 'error', description: 'Pumps whose available NPSH is below the required NPSH plus margin, or negative head.' },
    { id: 'proc.cv', title: 'Control valve sizing', severity: 'warning', description: 'Control valves with choked flow (cavitation / flashing / sonic), body larger than the line or too small an opening.' },
    { id: 'proc.psv', title: 'Relief valve sizing', severity: 'warning', description: 'Relief valves needing more than one T orifice or with an inconsistent relief case.' },
    { id: 'proc.hx', title: 'Heat exchanger balance', severity: 'warning', description: 'Exchangers whose hot and cold duties differ by more than 5 %, temperature crosses and tight approaches.' },
    { id: 'proc.fluid', title: 'Stream fluid', severity: 'info', description: 'Lines with a flow but no fluid or density.' },
  ];
  function registerLint() {
    const L = PID.Lint;
    if (!L || !Array.isArray(L.RULES) || L.RULES.some(r => r.id === 'proc.velocity')) return;
    for (const r of RULES) {
      const rule = Object.assign({}, r, {
        check(ctx, add) {
          const doc = (ctx && ctx.doc) || appDoc();
          const A = analyze(doc);
          if (!A) return;
          for (const is of A.issues) {
            if (is.rule !== r.id) continue;
            const fixable = (r.id === 'proc.velocity' || r.id === 'proc.dp' || r.id === 'proc.size') && is.data && is.data.size && is.key !== 'slow' ? true : false;
            add({ items: is.items, message: is.message, severity: is.sev, key: is.key, data: is.data, fixable, fixLabel: fixable ? 'Resize to ' + C.sizeLabel(is.data.size, A.sys === 'US' ? 'in' : 'dn') : null });
          }
        },
      });
      if (r.id === 'proc.velocity' || r.id === 'proc.dp' || r.id === 'proc.size') {
        rule.fix = (doc, issue) => {
          const A = analyze(doc);
          const run = A && A.runByPipe.get(issue.items[0]);
          const size = issue.data && issue.data.size;
          if (!run || !size) return false;
          const style = C.sizeStyleOf(doc.pipes().map(p => p.props && p.props.size), A.sys);
          doc.updateMany(run.pieces.map(id => ({ id, patch: { props: { size: C.sizeLabel(size, style) } } })));
          return true;
        };
      }
      L.RULES.push(rule);
    }
    const R = PID.AIReview && PID.AIReview.LINT_INFO;
    if (R) {
      Object.assign(R, {
        'proc.velocity': { cat: 'operability', sev: 'medium', why: 'Excessive velocity causes erosion, noise, vibration and high pressure loss; very low velocity lets solids settle.', fix: 'Resize the line (Process ▸ Size all lines) or confirm the flow.' },
        'proc.dp': { cat: 'operability', sev: 'low', why: 'High friction loss wastes pump / compressor energy and can starve the downstream equipment.', fix: 'Use the next larger line size.' },
        'proc.size': { cat: 'standards', sev: 'low', why: 'Every line needs a size for the line list and isometrics.', fix: 'Apply the suggested size.' },
        'proc.balance': { cat: 'operability', sev: 'medium', why: 'Streams that do not balance point to a missing line or wrong stream data in the heat & material balance.', fix: 'Check the flows in and out of the equipment.' },
        'proc.phase': { cat: 'safety', sev: 'medium', why: 'A liquid above its vapour pressure flashes; wet steam causes water hammer and erosion.', fix: 'Check pressure / temperature, add traps or subcooling.' },
        'proc.pump': { cat: 'operability', sev: 'high', why: 'Insufficient NPSH makes a pump cavitate, losing head and damaging the impeller.', fix: 'Raise the suction vessel, enlarge the suction line or choose a low-NPSHr pump.' },
        'proc.cv': { cat: 'operability', sev: 'medium', why: 'Choked, cavitating or flashing control valves erode quickly and are noisy.', fix: 'Select anti-cavitation / low-noise trim or split the pressure drop.' },
        'proc.psv': { cat: 'safety', sev: 'high', why: 'A relief valve that is too small cannot protect the equipment.', fix: 'Use several valves, a larger device or reduce the relief load.' },
        'proc.hx': { cat: 'operability', sev: 'medium', why: 'An unbalanced exchanger or a temperature cross means the duty or a temperature is wrong.', fix: 'Correct the stream temperatures / flows or use several shells in series.' },
        'proc.fluid': { cat: 'standards', sev: 'low', why: 'Calculations need the fluid properties.', fix: 'Pick a fluid from the library.' },
      });
    }
  }

  /** Stream table report for File ▸ Reports (CSV export). */
  function registerReport() {
    const E = PID.Export;
    if (!E || !Array.isArray(E.REPORTS) || E.REPORTS.some(r => r.id === 'streams')) return;
    const unit = q => U.unit(q, cfg().units);
    E.REPORTS.push({
      id: 'streams', label: 'Stream Table (H&MB)', short: 'Streams', noun: ['stream', 'streams'],
      empty: 'No stream data yet. Select a line and fill in its stream data in the Calc tab (Process ▸ Calc panel).',
      get columns() {
        return [
          { key: 'no', label: 'Stream', mono: true }, { key: 'line', label: 'Line no.', mono: true }, { key: 'name', label: 'Description', wide: true },
          { key: 'from', label: 'From', mono: true }, { key: 'to', label: 'To', mono: true }, { key: 'fluid', label: 'Fluid' }, { key: 'phase', label: 'Phase' },
          { key: 'm', label: `Mass flow (${unit('massFlow')})`, num: true }, { key: 'q', label: `Vol. flow (${unit('volFlow')})`, num: true },
          { key: 'p', label: `P (${unit('pressure')})`, num: true }, { key: 't', label: `T (${unit('temp')})`, num: true },
          { key: 'rho', label: `Density (${unit('density')})`, num: true }, { key: 'mu', label: 'Visc. (cP)', num: true },
          { key: 'size', label: 'Size' }, { key: 'v', label: `Velocity (${unit('velocity')})`, num: true }, { key: 'dp', label: `Δp (${unit('dpLen')})`, num: true },
        ];
      },
      rows: d => {
        const A = analyze(d);
        return A ? A.runs.filter(r => r.no || r.hasOwn).sort(byStreamNo).map(r => streamCells(r, A)) : [];
      },
    });
  }

  /* ==============================================================================================================
   * Commands & init
   * ============================================================================================================ */

  function selectedIds() { return PID.Editor && PID.Editor.selection ? PID.Editor.selection.slice() : []; }
  function registerCommands() {
    const Cm = PID.Commands;
    if (!Cm) return;
    const ui = () => PID.ProcUI || null;
    const reg = (name, spec) => { if (!Cm.has || !Cm.has(name)) Cm.register(name, Object.assign({ group: 'process' }, spec)); };
    reg('proc.panel', { label: 'Process calcs', icon: 'calc', shortcut: 'Alt+Shift+C', run: () => { if (ui()) ui().open({ focus: true }); } });
    reg('proc.sizeAll', { label: 'Size all lines…', icon: 'ruler', shortcut: 'Alt+Shift+Z', enabled: () => !!appDoc(), run: () => { if (ui()) ui().sizeAllDialog(); } });
    reg('proc.streamTable', { label: 'Insert stream table', icon: 'table', enabled: () => !!appDoc(), run: () => insertStreamTable() });
    reg('proc.streamFlags', { label: 'Stream numbers on lines', icon: 'tag', checked: () => !!appDoc() && flagsOn(appDoc()), run: () => showFlags() });
    reg('proc.renumber', { label: 'Renumber streams…', icon: 'list', enabled: () => !!appDoc(), run: () => { if (ui()) ui().renumberDialog(); else renumber(); } });
    reg('proc.units', { label: 'US units', checked: () => cfg().units === 'US', run: () => setCfg({ units: cfg().units === 'US' ? 'SI' : 'US' }, cfg().units === 'US' ? 'Units: SI' : 'Units: US') });
    reg('proc.fluids', { label: 'Fluid library…', icon: 'droplet', run: () => { if (ui()) ui().fluidLibrary(); } });
    reg('proc.report', { label: 'Calculation report…', icon: 'printer', enabled: () => !!appDoc(), run: () => { if (ui()) ui().report(); } });
    reg('proc.datasheet', { label: 'Datasheet of selection…', icon: 'clipboard', enabled: () => selectedIds().length === 1 && !!calcFor(selectedIds()[0]), run: () => { if (ui()) ui().datasheet(selectedIds()[0]); } });
    reg('proc.balance', { label: 'Mass balance…', icon: 'scale', enabled: () => !!appDoc(), run: () => { if (ui()) ui().balanceDialog(); } });
    reg('proc.writeData', { label: 'Write results to equipment data', icon: 'check', enabled: () => !!appDoc(), run: () => writeResults() });
  }

  /** Calculation result for a selected item: {kind:'line'|'pump'|'cv'|'psv'|'hx'|'vessel'|'equip', ...} or null. */
  function calcFor(id) {
    const doc = appDoc();
    const A = analyze(doc);
    if (!A || !id) return null;
    const run = A.runByPipe.get(id);
    if (run) return { kind: 'line', run, A };
    const r = A.calcs.get(id);
    if (r) return Object.assign({ A, comp: A.comps.get(id) }, r);
    return null;
  }

  /** Write the main results into equipment data fields (pump FLOW/HEAD/POWER, exchanger DUTY/AREA, CV size). One commit. */
  function writeResults(ids) {
    const doc = appDoc();
    const A = analyze(doc);
    if (!A) return 0;
    const sys = A.sys;
    const u = (q, v) => `${fmt(U.to(q, v, sys))} ${U.unit(q, sys)}`;
    let n = 0;
    const merge = (text, lines) => {
      const keys = lines.map(l => l.split(':')[0]);
      const keep = String(text || '').split('\n').filter(l => l.trim() && keys.indexOf(l.split(':')[0].trim().toUpperCase()) < 0);
      return keep.concat(lines).join('\n');
    };
    for (const [id, r] of A.calcs) {
      if (ids && ids.indexOf(id) < 0) continue;
      const it = doc.get(id);
      if (!it) continue;
      if (r.kind === 'pump' && r.Q > 0 && isNum(r.H)) {
        const lines = [`FLOW: ${u('volFlow', r.Q)}`, `HEAD: ${u('head', r.H)}`, `POWER: ${u('power', r.Pshaft)}${r.motor ? ' (MOTOR ' + u('power', r.motor.kw) + ')' : ''}`];
        if (isNum(r.npsha)) lines.push(`NPSHA: ${u('head', r.npsha)}`);
        doc.update(id, { props: { data: merge(it.props.data, lines) } }); n++;
      } else if (r.kind === 'hx' && r.Q > 0) {
        const lines = [`DUTY: ${u('duty', r.Q)}`];
        if (r.area) lines.push(`AREA: ${u('hxArea', r.area * 1.2)} (+20 %)`);
        doc.update(id, { props: { data: merge(it.props.data, lines) } }); n++;
      } else if (r.kind === 'cv' && r.body) {
        doc.update(id, { props: { size: r.body.nps + '"' } }); n++;
      } else if (r.kind === 'psv' && r.orifice && isNum(r.set) && !num(it.props.setp)) {
        doc.update(id, { props: { setp: `${fmt(U.to('pressure', r.set, sys))} ${U.unit('pressure', sys)}` } }); n++;
      }
    }
    if (n) doc.commit(`Write process results (${n})`);
    if (PID.UI) PID.UI.toast(n ? `Updated ${n} item${n === 1 ? '' : 's'} with the calculated data` : 'No calculated results to write yet', { type: n ? 'success' : 'info' });
    return n;
  }

  let inited = false;
  function init() {
    if (inited) return true;
    inited = true;
    // migration hook (model.js runs Model.migrateHooks at the end of migrate, for every doc.load / new Doc)
    if (PID.Model) {
      if (!Array.isArray(PID.Model.migrateHooks)) PID.Model.migrateHooks = [];
      if (PID.Model.migrateHooks.indexOf(migrateDoc) < 0) PID.Model.migrateHooks.push(migrateDoc);
    }
    registerCommands();
    registerLint();
    registerReport();
    const bus = PID.bus;
    bus.on('doc:change', e => {
      if (e && e.kind === 'remove') safe(() => onRemove(e));
      queueRefresh();
    });
    bus.on('doc:loaded', () => { sigs.clear(); queueRefresh(); });
    bus.on('render:all', () => { sigs.clear(); queueRefresh(); });
    if (PID.ProcUI && typeof PID.ProcUI.init === 'function') safe(() => PID.ProcUI.init());
    return true;
  }

  PID.ProcData = {
    init, analyze, cfg, setCfg, calcFor, setStream, setComp, sizeProposals, applySizes, renumber, showFlags, flagsOn: d => flagsOn(d || appDoc()),
    syncFlags, takeFlags, putFlags, insertStreamTable, writeResults, streamCells, tableData, byStreamNo, kindOf, portSide, sideName, cleanProc, migrateDoc,
    refreshBlocks, RULES, ROWS, ROW_ORDER, DEFAULT_ROWS, PHASE_TXT, KIND_LABEL, PRELIM, OWN_BLOCKS,
    _renderTable: renderTable, _renderFlag: renderFlag,
  };
})(window.PID);
