/* P&ID Designer — drawing checker (PID.Lint), js/lint.js + css/lint.css.
 *
 * A data-driven P&ID rule checker. Every rule has an id, a title, a default severity ('error' | 'warning' | 'info'),
 * a check(ctx, add) that reports issues and, where it can, a fix(doc, issue) that edits the drawing without committing.
 * Rules can be switched off one by one; the choice is stored with the drawing in doc.settings.lint.rules.
 *
 * API
 *   PID.Lint.run(doc?, {rules?, all?}) -> [issue]       pure (doc defaults to PID.app.doc)
 *       issue = {id, rule, ruleTitle, severity, message, items: [ids], fixable, safe, fixLabel, autoFix() -> bool}
 *       autoFix() applies the fix to the doc as ONE commit ('Check: …'). Fixes that route pipes need the open drawing.
 *   PID.Lint.fix(issues, {doc, label}) -> number of issues fixed (one commit for all)
 *   PID.Lint.fixAllSafe(doc?) -> number fixed
 *   PID.Lint.rules() -> [{id, title, description, severity, enabled, fixable, safe}]
 *   PID.Lint.setRule(id, on, {doc}) · PID.Lint.isEnabled(id, doc) · PID.Lint.setLive(bool) · PID.Lint.isLive()
 *   PID.Lint.summary(issues) -> {error, warning, info, total, safe} · PID.Lint.describe(doc?) -> short text (chat)
 *   PID.Lint.init() · open() · check() · focus(issueOrId) · last() -> issues of the last live run
 * UI: 5th right-panel tab 'Check' (#check-panel), command 'tools.check' (Alt+K), Tools menu, toolbar 'Check' button with
 * an issue-count badge, highlight ring on the canvas (overlay layer 'lint'), rule settings popover, live re-check.
 * Bus: 'lint:change' {issues, summary}.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const G = PID.Geom;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).trim().toUpperCase();
  const SEV_ORDER = { error: 0, warning: 1, info: 2 };
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.error('[PID.Lint]', e); return fb; } };
  const push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  const nearPt = (a, b, tol) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

  /* ================================================================================================================
   * Symbol classes
   * ============================================================================================================== */

  const CHECK_VALVES = new Set(['valve.check', 'valve.stopcheck']);
  const ISO_VALVES = new Set(['valve.gate', 'valve.globe', 'valve.ball', 'valve.butterfly', 'valve.plug', 'valve.needle',
    'valve.diaphragm', 'valve.pinch', 'valve.knifegate', 'valve.manual', 'valve.angle', 'valve.stopcheck', 'valve.motor',
    'valve.ball.pneumatic', 'valve.butterfly.pneumatic', 'valve.solenoid']);
  const RELIEF = /^(relief\.(psv|prv|vacuum|pvrv|rupture)|pipe\.vent|pipe\.flamearrestor)$/;
  const VENT_TEXT = /\b(VENT|FLARE|ATM|ATMOSPHERE|RELIEF|BLOWDOWN)\b/;
  const NO_RELIEF_NEEDED = new Set(['tank.open', 'vessel.reservoir', 'vessel.ibc', 'vessel.cylinder', 'mixer.agitator', 'mixer.static', 'reactor.tubular']);
  const SKIP_PORTS = new Set(['pipe.nozzle', 'pipe.manhole', 'mixer.agitator', 'scale.weigh', 'truck']);
  const CONNECTOR_TEXT = { 'conn.offpage.to': 'stream', 'conn.offpage.from': 'stream', 'conn.flag.right': 'text', 'conn.flag.left': 'text',
    'conn.utility': 'text', 'conn.continuation': 'dwg' };

  const lineType = p => (PID.LineTypes && PID.LineTypes[p.lineType]) || { group: 'process', name: p.lineType };
  const NEUTRAL_LT = new Set(['connection', 'mechanical']);
  const isSignalLine = p => lineType(p).group === 'signal' && !NEUTRAL_LT.has(p.lineType);
  const isProcLine = p => lineType(p).group !== 'signal';
  const catOf = c => str(c.def && c.def.category);
  const isPump = c => catOf(c) === 'Pumps';
  const isInstrument = c => !!(c.def && c.def.instrument);
  const isControlValve = c => catOf(c) === 'Actuated Valves' && c.ports.some(p => p.id === 'sig');
  const isHX = c => catOf(c) === 'Heat Exchangers';
  const isVessel = c => {
    const id = c.def.id;
    if (NO_RELIEF_NEEDED.has(id)) return false;
    if (id === 'bin.hopper' && c.it.props && c.it.props.open) return false;
    return (catOf(c) === 'Vessels & Tanks' || catOf(c) === 'Columns & Reactors' ||
      /^(separator\.gasliquid|separator\.threephase|scrubber|evaporator|crystallizer)$/.test(id)) && !c.def.inline;
  };
  const processPorts = c => c.ports.filter(p => p.kind !== 'signal' && p.id !== 'power' && !/^shaft/.test(p.id));
  const isPassThrough = c => !!c.def.inline && !c.def.equipment && !c.def.instrument && processPorts(c).length === 2;
  const label = c => (c.it.tag ? c.it.tag : c.def.name);
  const fnOf = c => up(c.it.props && c.it.props.fn);
  const loopOf = c => str(c.it.props && c.it.props.loop).trim();
  const isController = fn => /^[A-GI-Z][A-Z]?(I?R?C|IC)$/.test(fn) && !/^(HS|HC|HIC)$/.test(fn);
  const isMeasurer = fn => /^(PD|[A-Z])[A-Z]?[TE]$/.test(fn) || /^(PD|[A-Z])(T|E|IT|RT)$/.test(fn);

  function portName(c, id) {
    const pump = isPump(c) || /^Compressors/.test(catOf(c));
    if (pump && /^in$|^suction/.test(id)) return 'suction';
    if (pump && /^out$/.test(id)) return 'discharge';
    const m = { in: 'inlet', out: 'outlet' };
    if (m[id]) return m[id];
    return id.replace(/In$/, ' inlet').replace(/Out$/, ' outlet').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  }

  /* ================================================================================================================
   * Context: components with ports, attachments, runs
   * ============================================================================================================== */

  function buildCtx(doc) {
    const comps = [];
    const cmap = new Map();
    for (const it of doc.items) {
      if (it.type !== 'component') continue;
      const def = doc.symbolDef(it) || { id: it.symbol, name: it.symbol, ports: [] };
      const ports = safe(() => PID.Symbols.portsWorld(it, def), []) || [];
      const c = { it, def, ports };
      comps.push(c);
      cmap.set(it.id, c);
    }
    const pipes = doc.pipes();
    const att = new Map();     // 'compId|port' -> [{pipe, end}]
    const byComp = new Map();  // compId -> [{pipe, end, port}]
    const teesOn = new Map();  // host pipe id -> [{pipe, end}]
    const freeEnds = [];       // {pipe, end, pt}
    for (const p of pipes) {
      for (const end of ['from', 'to']) {
        const c = p[end];
        const pt = end === 'from' ? p.points[0] : p.points[p.points.length - 1];
        if (!c) { if (pt) freeEnds.push({ pipe: p, end, pt }); continue; }
        if (c.port === 'tee') push(teesOn, c.item, { pipe: p, end });
        else { push(att, c.item + '|' + c.port, { pipe: p, end }); push(byComp, c.item, { pipe: p, end, port: c.port }); }
      }
    }
    const ctx = { doc, comps, cmap, pipes, att, byComp, teesOn, freeEnds };
    ctx.attached = (id, port) => ctx.att.get(id + '|' + port) || [];
    ctx.layout = safe(() => (PID.Sheet && PID.Sheet.layout ? PID.Sheet.layout(doc) : null), null);
    return ctx;
  }

  /** Follow a process line out of a component port through two-port in-line items:
   *  {items: [comp], pipes: [pipe], end: {kind:'none'|'free'|'tee'|'comp'|'dead'|'loop', comp?, pipe?, host?}}. */
  function walk(ctx, compId, portId) {
    const res = { items: [], pipes: [], steps: [], end: null };
    let list = ctx.attached(compId, portId).filter(a => !isSignalLine(a.pipe));
    if (!list.length) { res.end = { kind: 'none' }; return res; }
    let cur = list[0];
    const seen = new Set();
    for (let guard = 0; guard < 60; guard++) {
      const p = cur.pipe;
      if (seen.has(p.id)) { res.end = { kind: 'loop' }; break; }
      seen.add(p.id);
      res.pipes.push(p);
      res.steps.push({ pipe: p, end: cur.end, near: p[cur.end] && p[cur.end].item });
      const far = cur.end === 'from' ? p.to : p.from;
      if (!far) { res.end = { kind: 'free', pipe: p }; break; }
      if (far.port === 'tee') { res.end = { kind: 'tee', pipe: p, host: far.item }; break; }
      const c = ctx.cmap.get(far.item);
      if (!c) { res.end = { kind: 'free', pipe: p }; break; }
      if (isPassThrough(c)) {
        res.items.push(c);
        const other = processPorts(c).find(q => q.id !== far.port);
        const nx = other ? ctx.attached(c.it.id, other.id).filter(a => a.pipe !== p && !isSignalLine(a.pipe)) : [];
        if (!nx.length) { res.end = { kind: 'dead', comp: c }; break; }
        cur = nx[0];
        continue;
      }
      res.end = { kind: 'comp', comp: c, port: far.port };
      break;
    }
    if (!res.end) res.end = { kind: 'loop' };
    return res;
  }

  /** Process line runs: pipe pieces joined end to end through two-port in-line items. -> [[pipe]] */
  function runs(ctx) {
    const parent = new Map();
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const proc = ctx.pipes.filter(p => isProcLine(p) && !NEUTRAL_LT.has(p.lineType));
    for (const p of proc) parent.set(p.id, p.id);
    for (const c of ctx.comps) {
      if (!isPassThrough(c)) continue;
      const ids = [];
      for (const pp of processPorts(c)) for (const a of ctx.attached(c.it.id, pp.id)) if (parent.has(a.pipe.id)) ids.push(a.pipe.id);
      for (let i = 1; i < ids.length; i++) unite(ids[0], ids[i]);
    }
    const groups = new Map();
    for (const p of proc) push(groups, find(p.id), p);
    return Array.from(groups.values());
  }

  /** Signal networks between components (signal line types, tees between signal lines). -> Map compId -> netId */
  function signalNets(ctx) {
    const parent = new Map();
    const node = x => { if (!parent.has(x)) parent.set(x, x); return x; };
    const find = x => { node(x); while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const procConn = new Set(); // instruments with a connection line to the process (integral sensor)
    for (const p of ctx.pipes) {
      const sig = isSignalLine(p);
      const conn = p.lineType === 'connection';
      if (!sig && !conn) continue;
      node('p:' + p.id);
      for (const end of ['from', 'to']) {
        const c = p[end];
        if (!c) continue;
        if (c.port === 'tee') {
          const host = ctx.doc.get(c.item);
          if (host && (isSignalLine(host) || host.lineType === 'connection')) unite('p:' + p.id, 'p:' + host.id);
          else if (conn) { const other = p[end === 'from' ? 'to' : 'from']; if (other && other.port !== 'tee') procConn.add(other.item); }
          continue;
        }
        const comp = ctx.cmap.get(c.item);
        if (!comp) continue;
        const port = comp.ports.find(q => q.id === c.port);
        const processSide = conn && port && port.kind !== 'signal' && !isInstrument(comp);
        if (processSide) {
          const other = p[end === 'from' ? 'to' : 'from'];
          if (other && other.port !== 'tee') procConn.add(other.item);
          if (catOf(comp) === 'Primary Elements') unite('p:' + p.id, 'c:' + comp.it.id);
          continue;
        }
        unite('p:' + p.id, 'c:' + comp.it.id);
      }
    }
    const nets = new Map();
    for (const c of ctx.comps) if (parent.has('c:' + c.it.id)) nets.set(c.it.id, find('c:' + c.it.id));
    return { nets, procConn, members: id => { const n = nets.get(id); return n ? ctx.comps.filter(c => nets.get(c.it.id) === n) : []; } };
  }

  /* ================================================================================================================
   * Fix helpers (mutate the doc, never commit)
   * ============================================================================================================== */

  const grid = doc => (doc.settings && doc.settings.gridSize) || 10;

  /** Make a pipe's point order run away from (out=true) or towards (out=false) a component end. */
  function orient(doc, pipe, compId, out) {
    const atStart = pipe.from && pipe.from.item === compId;
    if (atStart === out || PID.isLocked(pipe, doc)) return pipe; // a locked line is not turned round
    if (PID.Pipes && PID.Pipes.reverse) PID.Pipes.reverse(pipe.id);
    return doc.get(pipe.id);
  }

  /** Straight stretches of a polyline measured from one end: [{seg, a, b, from, to, len}] (from/to = along-length). */
  function segsFrom(points, fromEnd) {
    const pts = fromEnd ? points.slice() : points.slice().reverse();
    const out = [];
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
      const axis = Math.abs(a[1] - b[1]) < 0.5 ? 'h' : Math.abs(a[0] - b[0]) < 0.5 ? 'v' : null;
      out.push({ seg: fromEnd ? i : pts.length - 2 - i, a, b, from: acc, to: acc + len, len, axis });
      acc += len;
    }
    return out;
  }
  const along = (s, d) => { const t = s.len ? d / s.len : 0; return [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]; };

  function spanOf(symbolId) {
    const def = PID.Symbols.get(symbolId);
    if (!def || !def.ports || def.ports.length < 2) return 40;
    return Math.hypot(def.ports[1].x - def.ports[0].x, def.ports[1].y - def.ports[0].y);
  }

  /** Where an in-line symbol fits on a pipe piece near one of its ends, without covering a branch tee:
   *  {place: {seg, x, y} | null, blocked} (no mutation). fromEnd: measure from the first point (true) or the last. */
  function placeOn(doc, pipe, symbolId, fromEnd, gap) {
    const span = spanOf(symbolId);
    const need = span + 8;
    const segs = segsFrom(pipe.points, fromEnd);
    let limit = Infinity;
    const taps = []; // instrument impulse / signal tees: only the tee point itself must stay clear
    for (const q of doc.pipes()) {
      for (const e of ['from', 'to']) {
        const c = q[e];
        if (!c || c.port !== 'tee' || c.item !== pipe.id) continue;
        const tp = e === 'from' ? q.points[0] : q.points[q.points.length - 1];
        for (const sg of segs) {
          const d = G.distToSegment(tp, sg.a, sg.b);
          if (d.d < 1) {
            const at = sg.from + d.t * sg.len;
            if (q.lineType === 'connection' || isSignalLine(q)) taps.push(at);
            else limit = Math.min(limit, at);
            break;
          }
        }
      }
    }
    const clearOfTaps = c => taps.every(t => Math.abs(t - c) >= span / 2 + 8);
    // the far end of the piece may itself tee into a header: keep clear of it too
    const farConn = fromEnd ? pipe.to : pipe.from;
    const total = segs.length ? segs[segs.length - 1].to : 0;
    if (farConn && farConn.port === 'tee') limit = Math.min(limit, total);
    for (const sg of segs) {
      if (sg.from >= limit - 6) break;
      if (!sg.axis) continue;
      const lo = sg.from, hi = Math.min(sg.to, limit - 6);
      if (hi - lo < need) continue;
      let c = Math.max(lo + span / 2 + 4, (gap || 0) + span / 2);
      c = Math.min(c, hi - span / 2 - 4);
      if (c < lo + span / 2 + 2) continue;
      if (!clearOfTaps(c)) {
        // step past the instrument tap(s) on this stretch
        const past = taps.filter(t => t >= lo - span && t <= hi + span).map(t => t + span / 2 + 10).sort((a, b) => a - b);
        c = past.find(x => x >= lo + span / 2 + 2 && x <= hi - span / 2 - 4 && clearOfTaps(x));
        if (c == null) continue;
      }
      const pt = along(sg, c - sg.from);
      return { place: { seg: sg.seg, x: pt[0], y: pt[1] }, blocked: limit < Infinity };
    }
    return { place: null, blocked: limit < Infinity };
  }

  /** First walk step (pipe piece) with room for a symbol; stops after a piece that carries a branch tee. */
  function findSpot(doc, steps, symbolId, gap) {
    for (const st of steps) {
      const r = placeOn(doc, st.pipe, symbolId, st.end === 'from', gap);
      if (r.place) return st;
      if (r.blocked) return null;
    }
    return null;
  }

  /** Insert an in-line valve on a walk step: the piece is first turned so its points run in the flow direction
   *  (out = flowing away from the near component). Returns {comp, pipe1, pipe2} | null. */
  function insertOnStep(doc, step, symbolId, out, gap) {
    if (PID.isLocked(doc.get(step.pipe.id), doc)) return null; // not even turned round
    const pipe = orient(doc, doc.get(step.pipe.id), step.near, out);
    if (!pipe || !PID.Pipes || !PID.Pipes.insertInline) return null;
    const fromEnd = out; // after orient the near component sits at the first point (out) or the last (in)
    const r = placeOn(doc, pipe, symbolId, fromEnd, gap);
    if (!r.place) return null;
    const comp = doc.addNew(PID.Model.component(symbolId, r.place.x, r.place.y));
    const res = PID.Pipes.insertInline(comp.id, { pipeId: pipe.id, seg: r.place.seg, x: r.place.x, y: r.place.y });
    if (res) { oneLabel(doc, res); return { comp: doc.get(comp.id), pipe1: res.pipe1, pipe2: res.pipe2 }; }
    doc.remove([comp.id]);
    return null;
  }
  /** After a split only the longer piece keeps the line-number label. */
  function oneLabel(doc, res) {
    const a = doc.get(res.pipe1), b = doc.get(res.pipe2);
    if (!a || !b || a.showLabel === false || b.showLabel === false || !(a.lineNo || b.lineNo)) return;
    const short = G.polylineLength(a.points) >= G.polylineLength(b.points) ? b : a;
    doc.update(short.id, { showLabel: false });
  }
  /** Insert near one end of a pipe piece (point order is kept). */
  function insertNear(doc, pipeId, symbolId, fromEnd, gap) {
    const pipe = doc.get(pipeId);
    if (!pipe || !PID.Pipes || !PID.Pipes.insertInline) return null;
    const r = placeOn(doc, pipe, symbolId, fromEnd, gap);
    if (!r.place) return null;
    const comp = doc.addNew(PID.Model.component(symbolId, r.place.x, r.place.y));
    const res = PID.Pipes.insertInline(comp.id, { pipeId, seg: r.place.seg, x: r.place.x, y: r.place.y });
    if (res) { oneLabel(doc, res); return { comp: doc.get(comp.id), pipe1: res.pipe1, pipe2: res.pipe2 }; }
    doc.remove([comp.id]);
    return null;
  }

  /** Free component ports near a point: [{comp, port, d}] nearest first. */
  function portsNear(ctx, pt, tol) {
    const out = [];
    for (const c of ctx.comps) {
      for (const p of c.ports) {
        const d = Math.hypot(p.x - pt[0], p.y - pt[1]);
        if (d <= tol) out.push({ comp: c, port: p, d });
      }
    }
    return out.sort((a, b) => a.d - b.d);
  }
  /** Nearest segment of another pipe through a point: {pipe, x, y, d} | null. */
  function pipeNear(ctx, pt, tol, except) {
    let best = null;
    for (const p of ctx.pipes) {
      if (p === except) continue;
      for (let i = 0; i < p.points.length - 1; i++) {
        const q = G.distToSegment(pt, p.points[i], p.points[i + 1]);
        if (q.d <= tol && (!best || q.d < best.d)) best = { pipe: p, x: q.x, y: q.y, d: q.d, seg: i };
      }
    }
    return best;
  }

  function nextLineNo(doc, pipe) {
    let max = 0;
    const used = new Set();
    for (const p of doc.pipes()) {
      if (!p.lineNo) continue;
      used.add(up(p.lineNo));
      const nums = str(p.lineNo).match(/\d{3,5}/g);
      if (nums) for (const n of nums) max = Math.max(max, parseInt(n, 10));
    }
    let seq = max ? max + 1 : 1001;
    const props = pipe.props || {};
    const fl = up(props.fluid).replace(/[^A-Z ]/g, ' ').trim();
    const code = pipe.lineType === 'utility' ? (fl ? fl.split(/\s+/).map(w => w[0]).join('').slice(0, 3) : 'U') :
      (fl ? fl.split(/\s+/).map(w => w[0]).join('').slice(0, 3) : 'P');
    const size = str(props.size).replace(/["\s]/g, '');
    let no;
    do { no = (size ? size + '-' : '') + code + '-' + (seq++); } while (used.has(up(no)));
    return no;
  }

  function bubblePortToward(c, pt) {
    let best = null;
    for (const p of c.ports) {
      const v = G.dirVector(p.dir || 'any');
      const d = Math.hypot(pt[0] - p.x, pt[1] - p.y);
      const facing = (pt[0] - p.x) * (v.x || 0) + (pt[1] - p.y) * (v.y || 0);
      const s = d - facing * 0.6;
      if (!best || s < best.s) best = { p, s };
    }
    return best ? best.p : null;
  }

  function addSignalLine(doc, a, aPort, b, bPort, lt) {
    const ca = doc.get(a), cb = doc.get(b);
    const da = doc.symbolDef(ca), db = doc.symbolDef(cb);
    const pa = PID.Symbols.portsWorld(ca, da).find(p => p.id === aPort);
    const pb = PID.Symbols.portsWorld(cb, db).find(p => p.id === bPort);
    if (!pa || !pb) return null;
    const pts = PID.Route && PID.Route.ortho ? PID.Route.ortho({ x: pa.x, y: pa.y }, pa.dir, { x: pb.x, y: pb.y }, pb.dir, {
      grid: grid(doc), boxA: PID.Symbols.bboxWorld(ca, da), boxB: PID.Symbols.bboxWorld(cb, db), stub: 20,
    }) : [[pa.x, pa.y], [pb.x, pb.y]];
    return doc.addNew(PID.Model.pipe(pts, lt, { from: { item: a, port: aPort }, to: { item: b, port: bPort }, arrow: 'none', showLabel: false }));
  }

  /** Small items that hang only on one component (relief valves, vents, gauges, bubbles on a tap): they move with it. */
  function satellites(doc, id) {
    const out = [];
    for (const p of doc.connectedPipes(id)) {
      const o = p.from && p.from.item === id ? p.to : p.from;
      if (!o || o.port === 'tee') continue;
      const c = doc.get(o.item);
      if (!c || c.type !== 'component' || PID.isLocked(c, doc) || out.indexOf(c.id) >= 0) continue;
      if (doc.symbolDef(c).equipment) continue;
      const onlyHere = doc.connectedPipes(c.id).every(q => { const e = q.from && q.from.item === c.id ? q.to : q.from; return !e || e.item === id; });
      if (onlyHere) out.push(c.id);
    }
    return out;
  }

  function moveBy(doc, id, dx, dy) {
    const it = doc.get(id);
    if (!it || PID.isLocked(it, doc) || (!dx && !dy)) return false;
    if (it.type === 'pipe') {
      if (it.from || it.to) return false;
      doc.update(id, { points: it.points.map(p => [p[0] + dx, p[1] + dy]) });
      return true;
    }
    const ids = it.type === 'component' ? [id].concat(satellites(doc, id)) : [id];
    doc.updateMany(ids.map(k => { const x = doc.get(k); return { id: k, patch: { x: x.x + dx, y: x.y + dy } }; }));
    if (it.type === 'component' && PID.Pipes && PID.Pipes.followComponents && PID.app && PID.app.doc === doc) PID.Pipes.followComponents(ids);
    return true;
  }

  /* ================================================================================================================
   * Rules
   * ============================================================================================================== */

  const RULES = [];
  const rule = r => { RULES.push(r); return r; };

  rule({
    id: 'pipe.dangling', title: 'Dangling line ends', severity: 'error', safe: true,
    description: 'Process and signal lines must end on a port or on another line. Ends that lie on a port or a line but are not attached can be connected automatically.',
    check(ctx, add) {
      for (const f of ctx.freeEnds) {
        const p = f.pipe;
        const sig = !isProcLine(p) || isSignalLine(p);
        // an instrument tap may end on a vessel wall that has no nozzle port
        if (p.lineType === 'connection' && ctx.comps.some(c => c.def.equipment && G.boxContains(G.expandBox(PID.Symbols.bboxWorld(c.it, c.def), 3), { x: f.pt[0], y: f.pt[1] }))) continue;
        const near = portsNear(ctx, f.pt, 4).find(x => !ctx.attached(x.comp.it.id, x.port.id).length && !(p[f.end === 'from' ? 'to' : 'from'] && p[f.end === 'from' ? 'to' : 'from'].item === x.comp.it.id && p[f.end === 'from' ? 'to' : 'from'].port === x.port.id));
        const host = near ? null : pipeNear(ctx, f.pt, 2.5, p);
        const name = p.lineNo ? `Line ${p.lineNo}` : `A ${lineType(p).name.toLowerCase()} line`;
        let message, fixLabel = null, data = { end: f.end };
        if (near) {
          message = `${name} ends on ${label(near.comp)} ${portName(near.comp, near.port.id)} but is not connected`;
          fixLabel = 'Connect';
          data.target = { item: near.comp.it.id, port: near.port.id, x: near.port.x, y: near.port.y };
        } else if (host) {
          message = `${name} ends on ${host.pipe.lineNo ? 'line ' + host.pipe.lineNo : 'another line'} but is not joined to it`;
          fixLabel = 'Join';
          data.target = { item: host.pipe.id, port: 'tee', x: host.x, y: host.y };
        } else {
          message = `${p.lineNo ? 'Line ' + p.lineNo : (sig ? lineType(p).name + ' line' : 'A ' + lineType(p).name.toLowerCase() + ' line')} has a loose ${f.end === 'from' ? 'start' : 'end'}`;
        }
        add({ items: [p.id], message, severity: sig && !near && !host ? 'warning' : 'error', data, key: f.end, fixLabel, fixable: !!fixLabel });
      }
    },
    fix(doc, issue) {
      const p = doc.get(issue.items[0]);
      const t = issue.data && issue.data.target;
      if (!p || !t || p[issue.data.end] || PID.isLocked(p, doc)) return false;
      if (!doc.get(t.item)) return false;
      const pts = p.points.map(q => q.slice());
      const i = issue.data.end === 'from' ? 0 : pts.length - 1;
      pts[i] = [t.x, t.y];
      doc.update(p.id, { [issue.data.end]: { item: t.item, port: t.port }, points: pts });
      return true;
    },
  });

  rule({
    id: 'port.unconnected', title: 'Unconnected process ports', severity: 'error',
    description: 'Pumps, compressors, in-line items and connectors need every process port connected; vessels need at least one connection.',
    check(ctx, add) {
      const hasFreeEndAt = p => ctx.freeEnds.some(f => nearPt(f.pt, [p.x, p.y], 4));
      for (const c of ctx.comps) {
        const def = c.def;
        if (isInstrument(c) || SKIP_PORTS.has(def.id) || /^label\./.test(def.id) || catOf(c) === 'Drivers' || isHX(c) && processPorts(c).length >= 4) continue;
        const pp = processPorts(c);
        if (!pp.length) continue;
        const connected = p => ctx.attached(c.it.id, p.id).length > 0;
        const cat = catOf(c);
        let required;
        if (/^conn\.(flag|utility|continuation)/.test(def.id)) {
          // a flag or continuation arrow sits on one line: one connected port is enough
          if (!pp.some(connected) && !pp.some(hasFreeEndAt)) add({ items: [c.it.id], severity: 'warning', message: `${def.name} is not on a line` });
          continue;
        }
        if (cat === 'Relief & Regulators' && !def.inline) required = pp.filter(p => /^in/.test(p.id));
        else if (def.inline || isPump(c) || cat === 'Compressors & Blowers' || pp.length <= 2 || cat === 'Connectors & Labels' || cat === 'Primary Elements' || cat === 'Piping & Fittings' || /Valves$/.test(cat)) required = pp;
        else {
          if (!pp.some(connected) && !pp.some(hasFreeEndAt)) {
            add({ items: [c.it.id], severity: 'warning', message: `${label(c)} is not connected to any line` });
          }
          continue;
        }
        const missing = required.filter(p => !connected(p) && !hasFreeEndAt(p));
        if (!missing.length) continue;
        const names = missing.map(p => portName(c, p.id));
        const sev = cat === 'Connectors & Labels' ? 'warning' : 'error';
        const what = missing.length === required.length && required.length > 1 ? 'is not connected' :
          `has no line on its ${names.join(' and ')}`;
        add({ items: [c.it.id], severity: sev, message: `${label(c)} ${what}`, key: missing.map(p => p.id).join('+') });
      }
    },
  });

  rule({
    id: 'pipe.lineNo', title: 'Lines without a line number', severity: 'warning', safe: true,
    description: 'Every process and utility line (all pieces between equipment) should carry a line number.',
    check(ctx, add) {
      for (const run of runs(ctx)) {
        if (run.some(p => str(p.lineNo).trim())) continue;
        const len = run.reduce((s, p) => s + G.polylineLength(p.points), 0);
        // short branches to vents, drains, gauges and relief valves are not numbered on most drawings
        const ends = [];
        for (const p of run) for (const e of [p.from, p.to]) if (e && e.port !== 'tee') { const c = ctx.cmap.get(e.item); if (c && !isPassThrough(c)) ends.push(c); }
        if (len < 140 && ends.some(c => /^(pipe\.(vent|drain|cap|plug|hoseconn)|elem\.(gauge|sample)|relief\.)/.test(c.def.id))) continue;
        const names = ends.map(label).filter(Boolean);
        const what = names.length >= 2 ? `${names[0]} → ${names[names.length - 1]}` : names.length ? `at ${names[0]}` : '';
        add({ items: run.map(p => p.id), message: `Line ${what ? what + ' ' : ''}has no line number`.replace(/\s+/g, ' '), fixLabel: 'Number' });
      }
    },
    fix(doc, issue) {
      const pieces = issue.items.map(id => doc.get(id)).filter(Boolean);
      if (!pieces.length || pieces.some(p => str(p.lineNo).trim())) return false;
      const longest = pieces.reduce((a, b) => (G.polylineLength(b.points) > G.polylineLength(a.points) ? b : a));
      const no = nextLineNo(doc, longest);
      doc.updateMany(pieces.map(p => ({ id: p.id, patch: { lineNo: no, showLabel: p === longest } })));
      return true;
    },
  });

  rule({
    id: 'tag.duplicate', title: 'Duplicate tags', severity: 'error', safe: true,
    description: 'Equipment, valve and instrument tags must be unique on the drawing.',
    check(ctx, add) {
      const byTag = new Map();
      for (const c of ctx.comps) { const t = up(c.it.tag); if (t) push(byTag, t, c); }
      for (const [t, list] of byTag) {
        if (list.length < 2) continue;
        add({ items: list.map(c => c.it.id), message: `Tag ${list[0].it.tag} is used ${list.length} times`, key: t, fixLabel: 'Renumber' });
      }
    },
    fix(doc, issue) {
      const list = issue.items.map(id => doc.get(id)).filter(Boolean);
      if (list.length < 2) return false;
      let n = 0;
      for (const it of list.slice(1)) {
        const def = doc.symbolDef(it);
        if (def && def.instrument) { doc.update(it.id, { props: { loop: doc.nextLoop() } }); n++; continue; }
        const m = /^(.*?)-?\d+[A-Z]?$/.exec(str(it.tag));
        const prefix = (m && m[1]) || (def && def.tagPrefix) || 'X';
        doc.update(it.id, { tag: doc.nextTag(prefix) });
        n++;
      }
      return n > 0;
    },
  });

  /** Walk steps on a pump side: discharge = 'out', suction = 'in' / 'suction'. */
  function pumpSide(ctx, c, side) {
    const p = processPorts(c).find(q => (side === 'discharge' ? /^out/ : /^in$|^suction/).test(q.id));
    return p ? Object.assign(walk(ctx, c.it.id, p.id), { port: p.id }) : null;
  }
  /** Does a branch teed onto a pump's line lead (through in-line items) to another pump? (= a parallel-pump header) */
  function headerTee(ctx, t) {
    if (!isProcLine(t.pipe) || t.pipe.lineType === 'connection') return false;
    const other = t.pipe[t.end === 'from' ? 'to' : 'from'];
    if (!other || other.port === 'tee') return false;
    const c = ctx.cmap.get(other.item);
    if (!c) return false;
    if (isPump(c)) return true;
    if (!isPassThrough(c)) return false;
    const q = processPorts(c).find(p => p.id !== other.port);
    const w = q ? walk(ctx, c.it.id, q.id) : null;
    return !!(w && w.end && w.end.kind === 'comp' && isPump(w.end.comp));
  }
  /** In-line items that belong to this pump alone: those before the point where a parallel pump's branch joins. */
  function ownItems(ctx, w) {
    for (let i = 0; i < w.steps.length; i++) {
      if ((ctx.teesOn.get(w.steps[i].pipe.id) || []).some(t => headerTee(ctx, t))) return w.items.slice(0, i);
    }
    return w.items;
  }
  /** Steps where a discharge isolation valve goes: after the check valve first, then before it. */
  function dischargeOrder(w) {
    const k = w.steps.findIndex(st => { const c = st.near; return w.items.some(x => x.it.id === c && CHECK_VALVES.has(x.def.id)); });
    return k > 0 ? w.steps.slice(k).concat(w.steps.slice(0, k)) : w.steps;
  }

  rule({
    id: 'pump.checkValve', title: 'Pump without discharge check valve', severity: 'warning',
    description: 'A check valve on the pump discharge stops reverse flow when the pump stops.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isPump(c)) continue;
        const w = pumpSide(ctx, c, 'discharge');
        if (!w || w.end.kind === 'none') continue;
        if (ownItems(ctx, w).some(x => CHECK_VALVES.has(x.def.id))) continue;
        const spot = findSpot(ctx.doc, w.steps, 'valve.check', 30);
        add({ items: [c.it.id], message: `${label(c)} has no check valve on its discharge`, fixLabel: 'Add check valve', fixable: !!spot });
      }
    },
    fix(doc, issue) {
      const ctx = buildCtx(doc);
      const c = ctx.cmap.get(issue.items[0]);
      const w = c && pumpSide(ctx, c, 'discharge');
      if (!w || ownItems(ctx, w).some(x => CHECK_VALVES.has(x.def.id))) return false;
      // quality (js/quality.js): right at the pump discharge, before a control valve; the next in-line items slide
      // downstream when the first piece is too short
      if (PID.Placement && PID.Placement.makeRoom && w.steps.length) {
        safe(() => PID.Placement.makeRoom(doc, w.steps[0].pipe.id, c.it.id, 'valve.check', { gap: 18 }), false);
        const ctx2 = buildCtx(doc);
        const c2 = ctx2.cmap.get(issue.items[0]);
        const w2 = c2 && pumpSide(ctx2, c2, 'discharge');
        const st0 = w2 && w2.steps.length && findSpot(doc, [w2.steps[0]], 'valve.check', 30);
        if (st0 && insertOnStep(doc, st0, 'valve.check', true, 30)) return true;
      }
      const st = findSpot(doc, w.steps, 'valve.check', 30);
      return !!(st && insertOnStep(doc, st, 'valve.check', true, 30));
    },
  });

  rule({
    id: 'pump.isolation', title: 'Pump without isolation valves', severity: 'warning',
    description: 'Pumps need isolation (block) valves on the suction and on the discharge for maintenance.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isPump(c)) continue;
        const missing = [];
        let room = false;
        for (const side of ['suction', 'discharge']) {
          const w = pumpSide(ctx, c, side);
          if (!w || w.end.kind === 'none') continue;
          if (ownItems(ctx, w).some(x => ISO_VALVES.has(x.def.id))) continue;
          missing.push(side);
          if (findSpot(ctx.doc, side === 'discharge' ? dischargeOrder(w) : w.steps, 'valve.gate', 30)) room = true;
        }
        if (!missing.length) continue;
        add({ items: [c.it.id], message: `${label(c)} has no isolation valve on its ${missing.join(' or ')}`,
          data: { missing }, key: missing.join('+'), fixLabel: missing.length > 1 ? 'Add valves' : 'Add valve', fixable: room });
      }
    },
    fix(doc, issue) {
      let n = 0;
      for (const side of (issue.data && issue.data.missing) || []) {
        const ctx = buildCtx(doc);
        const c = ctx.cmap.get(issue.items[0]);
        const w = c && pumpSide(ctx, c, side);
        if (!w || ownItems(ctx, w).some(x => ISO_VALVES.has(x.def.id))) continue;
        const steps = side === 'discharge' ? dischargeOrder(w) : w.steps;
        const st = findSpot(doc, steps, 'valve.gate', 30);
        if (st && insertOnStep(doc, st, 'valve.gate', side === 'discharge', side === 'discharge' && st !== w.steps[0] ? 20 : 30)) n++;
      }
      return n > 0;
    },
  });

  rule({
    id: 'vessel.relief', title: 'Vessel without pressure relief', severity: 'warning',
    description: 'Vessels, tanks, columns and reactors need overpressure protection: a PSV / PRV, rupture disc, breather or vent.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isVessel(c)) continue;
        if (hasRelief(ctx, c)) continue;
        const plan = smartRelief(ctx, c);
        add({ items: [c.it.id], message: `${label(c)} has no pressure relief or vent`, fixLabel: plan ? 'Add PSV' : null, fixable: !!plan });
      }
    },
    fix(doc, issue) {
      const v = doc.get(issue.items[0]);
      if (!v) return false;
      // quality (js/quality.js): free nozzle / clear spot search that keeps the PSV off every symbol
      if (PID.Placement && PID.Placement.addRelief) { const r = safe(() => PID.Placement.addRelief(doc, v.id), undefined); if (r !== undefined) return !!r; }
      const ctx = buildCtx(doc);
      const c = ctx.cmap.get(v.id);
      const plan = c && reliefPlan(ctx, c);
      if (!plan) return false;
      const tip = plan.points[plan.points.length - 1];
      const psv = doc.addNew(PID.Model.component('relief.psv', tip[0], tip[1]));
      const pin = PID.Symbols.portsWorld(psv, doc.symbolDef(psv)).find(p => p.id === 'in');
      if (!pin) { doc.remove([psv.id]); return false; }
      doc.update(psv.id, { x: psv.x + (tip[0] - pin.x), y: psv.y + (tip[1] - pin.y) });
      doc.addNew(PID.Model.pipe(plan.points, 'process', { from: plan.from, to: { item: psv.id, port: 'in' }, arrow: 'none', showLabel: false }));
      return true;
    },
  });

  /** Relief placement of js/quality.js when loaded (null = no clear spot), else the built-in plan. */
  function smartRelief(ctx, c) {
    if (PID.Placement && PID.Placement.reliefPlan) { const r = safe(() => PID.Placement.reliefPlan(ctx.doc, c.it.id), undefined); if (r !== undefined) return r; }
    return reliefPlan(ctx, c);
  }
  /** Where a PSV can go: on a free top nozzle, else teed off the first vertical run of a line on a top nozzle.
   *  Only places where the valve body is clear of other lines and symbols. -> {from, points} | null */
  function reliefPlan(ctx, c) {
    const gs = grid(ctx.doc);
    const tops = c.ports.filter(p => p.dir === 'N' && p.kind !== 'signal' && p.id !== 'power');
    const cands = [];
    for (const p of tops) {
      if (ctx.attached(c.it.id, p.id).length || ctx.freeEnds.some(f => nearPt(f.pt, [p.x, p.y], 4))) continue;
      cands.push({ from: { item: c.it.id, port: p.id }, points: [[p.x, p.y], [p.x, p.y - 4 * gs]] });
    }
    for (const p of tops) {
      for (const a of ctx.attached(c.it.id, p.id)) {
        if (!isProcLine(a.pipe)) continue;
        const segs = segsFrom(a.pipe.points, a.end === 'from');
        const s = segs[0];
        if (!s || s.axis !== 'v' || s.len < 6 * gs || s.b[1] > s.a[1]) continue;
        const t = [s.a[0], Math.round((s.a[1] - 3 * gs) / gs) * gs];
        // branch away from where the line turns next
        const next = segs[1];
        const turn = next ? Math.sign(next.b[0] - next.a[0]) : 0;
        const sides = turn > 0 ? [-1, 1] : turn < 0 ? [1, -1] : [1, -1];
        for (const side of sides) cands.push({ from: { item: a.pipe.id, port: 'tee' }, points: [t, [t[0] + side * 4 * gs, t[1]], [t[0] + side * 4 * gs, t[1] - 3 * gs]], host: a.pipe.id });
      }
    }
    return cands.find(k => reliefClear(ctx, c, k)) || null;
  }
  /** The PSV body and its inlet line keep clear of other lines and symbols. */
  function reliefClear(ctx, c, plan) {
    const def = PID.Symbols.get('relief.psv');
    if (!def) return false;
    const probe = { type: 'component', symbol: def.id, x: 0, y: 0, rot: 0, flipX: false, flipY: false, scale: 1 };
    const pin = PID.Symbols.portsWorld(probe, def).find(p => p.id === 'in');
    if (!pin) return false;
    const tip = plan.points[plan.points.length - 1];
    const box = G.expandBox(PID.Symbols.bboxWorld(Object.assign({}, probe, { x: tip[0] - pin.x, y: tip[1] - pin.y }), def), 4);
    const segBox = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
    const branch = [];
    for (let i = 1; i < plan.points.length - 1; i++) branch.push(G.expandBox(segBox(plan.points[i], plan.points[i + 1]), 2));
    for (const p of ctx.pipes) {
      for (let i = 0; i < p.points.length - 1; i++) {
        const sb = segBox(p.points[i], p.points[i + 1]);
        if (G.boxesIntersect(box, sb)) return false;
        if (p.id !== plan.host && branch.some(b => G.boxesIntersect(b, sb))) return false;
      }
    }
    for (const o of ctx.comps) {
      if (o === c) continue;
      if (G.boxesIntersect(box, PID.Symbols.bboxWorld(o.it, o.def))) return false;
    }
    const L = ctx.layout;
    if (L && L.frame && !(box.x >= L.frame.x && box.y >= L.frame.y && box.x + box.w <= L.frame.x + L.frame.w)) return false;
    return true;
  }

  /** Relief device or vent reachable from a vessel's process ports (through lines, in-line items and tees). */
  function hasRelief(ctx, c) {
    const seenP = new Set();
    const queue = [];
    for (const p of processPorts(c)) for (const a of ctx.attached(c.it.id, p.id)) if (!isSignalLine(a.pipe)) queue.push({ pipe: a.pipe, valve: false, depth: 0 });
    while (queue.length) {
      const { pipe, valve, depth } = queue.shift();
      if (seenP.has(pipe.id) || depth > 10) continue;
      seenP.add(pipe.id);
      const next = (p, v) => { if (!seenP.has(p.id) && !isSignalLine(p)) queue.push({ pipe: p, valve: v, depth: depth + 1 }); };
      for (const e of [pipe.from, pipe.to]) {
        if (!e) continue;
        if (e.port === 'tee') { const h = ctx.doc.get(e.item); if (h && h.type === 'pipe') next(h, valve); continue; }
        const comp = ctx.cmap.get(e.item);
        if (!comp || comp === c) continue;
        if (RELIEF.test(comp.def.id)) return true;
        if (/^conn\.offpage|^conn\.flag|^conn\.utility/.test(comp.def.id) && !valve && VENT_TEXT.test(up((comp.it.props || {}).stream || (comp.it.props || {}).text))) return true;
        if (isPassThrough(comp)) {
          const closes = /Valves$/.test(catOf(comp)) && !CHECK_VALVES.has(comp.def.id);
          for (const pp of processPorts(comp)) for (const a of ctx.attached(comp.it.id, pp.id)) next(a.pipe, valve || closes);
        }
      }
      for (const b of ctx.teesOn.get(pipe.id) || []) next(b.pipe, valve);
    }
    return false;
  }

  rule({
    id: 'cv.signal', title: 'Control valve without signal line', severity: 'warning',
    description: 'An actuated (control) valve needs a signal line from its controller to the actuator.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isControlValve(c)) continue;
        if (ctx.attached(c.it.id, 'sig').length) continue;
        const ctl = controllerFor(ctx, c);
        add({ items: [c.it.id].concat(ctl ? [ctl.it.id] : []), message: `${label(c)} has no signal line to its actuator${ctl ? ' (controller ' + label(ctl) + ')' : ''}`,
          data: { ctl: ctl ? ctl.it.id : null }, fixLabel: ctl ? 'Connect ' + label(ctl) : null, fixable: !!ctl });
      }
    },
    fix(doc, issue) {
      const cv = doc.get(issue.items[0]);
      const ctl = issue.data && issue.data.ctl && doc.get(issue.data.ctl);
      if (!cv || !ctl) return false;
      const ctx = buildCtx(doc);
      if (ctx.attached(cv.id, 'sig').length) return false;
      const cc = ctx.cmap.get(ctl.id), vc = ctx.cmap.get(cv.id);
      const sig = vc.ports.find(p => p.id === 'sig');
      const free = cc.ports.filter(p => !ctx.attached(ctl.id, p.id).length);
      const port = bubblePortToward({ ports: free.length ? free : cc.ports }, [sig.x, sig.y]);
      const field = /field|local/.test(str(ctl.props && ctl.props.loc) + ' ' + ctl.symbol);
      return !!addSignalLine(doc, ctl.id, port.id, cv.id, 'sig', field ? 'pneumatic' : 'electric');
    },
  });

  /** Controller of a control valve: same loop number and measured variable ('FV-101' -> 'FIC-101'). */
  function controllerFor(ctx, cv) {
    const m = /^([A-Z]+)-?(\d+)/.exec(up(cv.it.tag));
    if (!m) return null;
    const v = m[1].replace(/[VY]$/, '').replace(/C?V$/, '');
    const insts = ctx.comps.filter(c => isInstrument(c) && loopOf(c) === m[2] && isController(fnOf(c)));
    return insts.find(c => v && fnOf(c).indexOf(v) === 0) || insts[0] || null;
  }

  rule({
    id: 'cv.bypass', title: 'Control valve without block and bypass valves', severity: 'info',
    description: 'Control valves are usually installed with a block valve on each side and a bypass with a globe valve, so the plant can run while the valve is serviced.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isControlValve(c) || !c.def.inline) continue;
        const pin = c.ports.find(p => p.id === 'in'), pout = c.ports.find(p => p.id === 'out');
        if (!pin || !pout) continue;
        const upw = walk(ctx, c.it.id, 'in'), dnw = walk(ctx, c.it.id, 'out');
        if (upw.end.kind === 'none' || dnw.end.kind === 'none') continue;
        const blockUp = upw.items.some(x => ISO_VALVES.has(x.def.id));
        const blockDn = dnw.items.some(x => ISO_VALVES.has(x.def.id));
        const bypass = hasBypass(ctx, upw.pipes, dnw.pipes);
        if (blockUp && blockDn && bypass) continue;
        const miss = [];
        if (!blockUp || !blockDn) miss.push(!blockUp && !blockDn ? 'block valves' : (blockUp ? 'downstream' : 'upstream') + ' block valve');
        if (!bypass) miss.push('bypass');
        // quality (js/quality.js): a bypass that routes round a bend, or next to block valves already there
        const feasible = (!blockUp && !blockDn && !bypass && bypassRoom(ctx, c)) ||
          (!bypass && !!(PID.Placement && PID.Placement.bypassFeasible && safe(() => PID.Placement.bypassFeasible(ctx.doc, c.it.id), false)));
        add({ items: [c.it.id], message: `${label(c)} has no ${miss.join(' or ')}`, fixLabel: feasible ? 'Add block & bypass' : null, fixable: feasible });
      }
    },
    fix(doc, issue) {
      const id = issue.items[0], P = PID.Placement;
      // js/quality.js handles bends and block valves already there; undefined = the standard straight-line layout below
      if (P && P.blockAndBypass) {
        const r = safe(() => P.blockAndBypass(doc, id), false);
        if (r === true) return true;
        if (r === false) return !!(P.bypassByEdit && safe(() => P.bypassByEdit(doc, id), false));   // the assistant's bypass edit
      }
      if (addBlockAndBypass(doc, id)) return true;
      if (P && P.blockAndBypass && safe(() => P.blockAndBypass(doc, id, { standardFirst: false }), false)) return true;
      return !!(P && P.bypassByEdit && safe(() => P.bypassByEdit(doc, id), false));   // the assistant's bypass edit (js/quality.js)
    },
  });

  function hasBypass(ctx, upPipes, dnPipes) {
    const dn = new Set(dnPipes.map(p => p.id));
    for (const p of upPipes) {
      for (const b of ctx.teesOn.get(p.id) || []) {
        // follow the branch through in-line items; it must tee into the downstream run
        let cur = b, seen = 0;
        while (cur && seen++ < 12) {
          const far = cur.end === 'from' ? cur.pipe.to : cur.pipe.from;
          if (!far) break;
          if (far.port === 'tee') { if (dn.has(far.item)) return true; break; }
          const comp = ctx.cmap.get(far.item);
          if (!comp || !isPassThrough(comp)) break;
          const other = processPorts(comp).find(q => q.id !== far.port);
          const nx = other && ctx.attached(comp.it.id, other.id).find(a => a.pipe !== cur.pipe);
          cur = nx || null;
        }
      }
      // a branch drawn from the downstream side back to the upstream run
      for (const q of dnPipes) for (const b of ctx.teesOn.get(q.id) || []) {
        const far = b.end === 'from' ? b.pipe.to : b.pipe.from;
        if (far && far.port === 'tee' && upPipes.some(u => u.id === far.item)) return true;
      }
    }
    return false;
  }

  const BYP = { gap1: 20, gap2: 30, off: 60 };
  /** The control valve's pieces each start with a straight run long enough for a block valve and a tee. */
  function bypassRoom(ctx, c) {
    const need = BYP.gap1 + spanOf('valve.gate') + BYP.gap2 + 10;
    for (const port of ['in', 'out']) {
      const a = ctx.attached(c.it.id, port).find(x => !isSignalLine(x.pipe));
      if (!a) return false;
      const fromEnd = a.end === 'from';
      const s = segsFrom(a.pipe.points, fromEnd)[0];
      if (!s || !s.axis || s.len < need) return false;
    }
    const pin = c.ports.find(p => p.id === 'in'), pout = c.ports.find(p => p.id === 'out');
    return Math.abs(pin.x - pout.x) < 0.5 || Math.abs(pin.y - pout.y) < 0.5;
  }

  function addBlockAndBypass(doc, cvId) {
    const ctx0 = buildCtx(doc);
    const c = ctx0.cmap.get(cvId);
    if (!c || !bypassRoom(ctx0, c) || !PID.Pipes) return false;
    const gs = grid(doc);
    const a0 = ctx0.attached(cvId, 'in').find(x => !isSignalLine(x.pipe));
    const b0 = ctx0.attached(cvId, 'out').find(x => !isSignalLine(x.pipe));
    const upPipe = orient(doc, a0.pipe, cvId, false);     // flows into the valve
    const dnPipe = orient(doc, b0.pipe, cvId, true);      // flows out of the valve
    const span = spanOf('valve.gate');
    const g1 = insertNear(doc, upPipe.id, 'valve.gate', false, BYP.gap1);
    const g2 = insertNear(doc, dnPipe.id, 'valve.gate', true, BYP.gap1);
    if (!g1 || !g2) return !!(g1 || g2);
    const upRest = doc.get(g1.pipe1), dnRest = doc.get(g2.pipe2);
    const cv = doc.get(cvId);
    const ports = PID.Symbols.portsWorld(cv, doc.symbolDef(cv));
    const pin = ports.find(p => p.id === 'in'), pout = ports.find(p => p.id === 'out'), sig = ports.find(p => p.id === 'sig');
    const horiz = Math.abs(pin.y - pout.y) < 0.5;
    const dirX = Math.sign(pout.x - pin.x) || 1, dirY = Math.sign(pout.y - pin.y) || 1;
    const dist = BYP.gap1 + span + BYP.gap2;
    const snap = v => Math.round(v / gs) * gs;
    // tee points on the outer pieces, the bypass on the side away from the actuator
    const tA = horiz ? [snap(pin.x - dirX * dist), pin.y] : [pin.x, snap(pin.y - dirY * dist)];
    const tB = horiz ? [snap(pout.x + dirX * dist), pout.y] : [pout.x, snap(pout.y + dirY * dist)];
    const centre = [(pin.x + pout.x) / 2, (pin.y + pout.y) / 2];
    const side = sig ? (horiz ? -Math.sign(sig.y - centre[1]) || 1 : -Math.sign(sig.x - centre[0]) || 1) : 1;
    const off = BYP.off * side;
    const onPipe = (p, pt) => p && p.points.some((q, i) => i < p.points.length - 1 && G.distToSegment(pt, q, p.points[i + 1]).d < 0.6);
    if (!onPipe(upRest, tA) || !onPipe(dnRest, tB)) return true; // block valves only
    const pts = horiz ? [tA, [tA[0], tA[1] + off], [tB[0], tB[1] + off], tB] : [tA, [tA[0] + off, tA[1]], [tB[0] + off, tB[1]], tB];
    const byp = doc.addNew(PID.Model.pipe(pts, upRest.lineType, {
      from: { item: upRest.id, port: 'tee' }, to: { item: dnRest.id, port: 'tee' }, arrow: 'none', showLabel: false,
      lineNo: upRest.lineNo || '', props: PID.clone(upRest.props || {}),
    }));
    const mid = [(pts[1][0] + pts[2][0]) / 2, (pts[1][1] + pts[2][1]) / 2];
    const glob = doc.addNew(PID.Model.component('valve.globe', mid[0], mid[1]));
    if (!PID.Pipes.insertInline(glob.id, { pipeId: byp.id, seg: 1, x: mid[0], y: mid[1] })) doc.remove([glob.id]);
    return true;
  }

  rule({
    id: 'inst.loop', title: 'Instruments without loop number', severity: 'warning', safe: true,
    description: 'Every instrument bubble needs a loop number (the number part of its tag, e.g. LIC-101).',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isInstrument(c) || loopOf(c)) continue;
        add({ items: [c.it.id], message: `${fnOf(c) || 'Instrument'} has no loop number`, fixLabel: 'Number' });
      }
    },
    fix(doc, issue) {
      const it = doc.get(issue.items[0]);
      if (!it || str(it.props && it.props.loop).trim()) return false;
      // join the loop of an instrument it is wired to (same measured variable), else the next free loop
      const ctx = buildCtx(doc);
      const nets = signalNets(ctx);
      const v = up(it.props && it.props.fn).charAt(0);
      const mate = nets.members(it.id).find(c => c.it.id !== it.id && isInstrument(c) && loopOf(c) && fnOf(c).charAt(0) === v);
      doc.update(it.id, { props: { loop: mate ? loopOf(mate) : doc.nextLoop() } });
      return true;
    },
  });

  rule({
    id: 'inst.unconnected', title: 'Instruments not connected', severity: 'warning',
    description: 'An instrument bubble should be connected to what it measures (process connection) or to its loop (signal line).',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isInstrument(c)) continue;
        if ((ctx.byComp.get(c.it.id) || []).length) continue;
        if (ctx.freeEnds.some(f => c.ports.some(p => nearPt(f.pt, [p.x, p.y], 4)))) continue;
        const tgt = isController(fnOf(c)) || /^(inst\.(panel|dcs|computer|plc|interlock))/.test(c.def.id) ? null : nearestProcess(ctx, c);
        add({ items: [c.it.id], message: `${label(c)} is not connected to anything`, data: tgt ? { pipe: tgt.pipe.id } : null,
          fixLabel: tgt ? 'Connect to line' : null, fixable: !!tgt });
      }
    },
    fix(doc, issue) {
      const it = doc.get(issue.items[0]);
      if (!it) return false;
      const ctx = buildCtx(doc);
      const c = ctx.cmap.get(it.id);
      const tgt = nearestProcess(ctx, c);
      if (!tgt) return false;
      const port = bubblePortToward(c, [tgt.x, tgt.y]);
      const v = G.dirVector(port.dir);
      let pts;
      if (tgt.axis === 'h' && v.y) pts = [[port.x, port.y], [port.x, tgt.y]];
      else if (tgt.axis === 'v' && v.x) pts = [[port.x, port.y], [tgt.x, port.y]];
      else pts = PID.Route.ortho({ x: port.x, y: port.y }, port.dir, { x: tgt.x, y: tgt.y }, 'any', { grid: grid(doc), stub: 10 });
      const end = pts[pts.length - 1];
      doc.addNew(PID.Model.pipe(pts, 'connection', { from: { item: it.id, port: port.id }, to: { item: tgt.pipe.id, port: 'tee' }, arrow: 'none', showLabel: false }));
      return !!end;
    },
  });

  /** Nearest process line segment a bubble can be tied to: straight down/up/sideways when possible. */
  function nearestProcess(ctx, c) {
    const b = PID.Symbols.bboxWorld(c.it, c.def);
    const ctr = [b.x + b.w / 2, b.y + b.h / 2];
    let best = null;
    for (const p of ctx.pipes) {
      if (!isProcLine(p) || NEUTRAL_LT.has(p.lineType)) continue;
      for (let i = 0; i < p.points.length - 1; i++) {
        const a = p.points[i], q = p.points[i + 1];
        const axis = Math.abs(a[1] - q[1]) < 0.5 ? 'h' : Math.abs(a[0] - q[0]) < 0.5 ? 'v' : null;
        if (!axis) continue;
        const lo = axis === 'h' ? Math.min(a[0], q[0]) : Math.min(a[1], q[1]);
        const hi = axis === 'h' ? Math.max(a[0], q[0]) : Math.max(a[1], q[1]);
        const t = axis === 'h' ? ctr[0] : ctr[1];
        if (t < lo + 6 || t > hi - 6) continue;
        const x = axis === 'h' ? ctr[0] : a[0], y = axis === 'h' ? a[1] : ctr[1];
        const d = Math.hypot(x - ctr[0], y - ctr[1]);
        if (d > 220 || d < b.h / 2) continue;
        if (!best || d < best.d) best = { pipe: p, x, y, d, axis };
      }
    }
    return best;
  }

  rule({
    id: 'loop.incomplete', title: 'Incomplete control loops', severity: 'warning',
    description: 'A controller needs a measurement (transmitter, element or process connection) and a final control element (control valve, driver) in its loop.',
    check(ctx, add) {
      const nets = signalNets(ctx);
      for (const c of ctx.comps) {
        if (!isInstrument(c)) continue;
        const fn = fnOf(c);
        if (!isController(fn)) continue;
        const loop = loopOf(c);
        const v = fn.replace(/(I?R?C|IC)$/, '');
        const net = nets.members(c.it.id);
        const inLoop = ctx.comps.filter(x => x !== c && loop && ((isInstrument(x) && loopOf(x) === loop) || new RegExp('^' + v + '[A-Z]?-?0*' + loop + '[A-Z]?$').test(up(x.it.tag))));
        const pool = new Set(net.concat(inLoop));
        pool.delete(c);
        const measured = nets.procConn.has(c.it.id) || Array.from(pool).some(x => (isInstrument(x) && (isMeasurer(fnOf(x)) || nets.procConn.has(x.it.id))) || catOf(x) === 'Primary Elements');
        const finalEl = Array.from(pool).some(x => isControlValve(x) || catOf(x) === 'Drivers' || (!isInstrument(x) && x.ports.some(p => p.id === 'power' || p.id === 'sig') && net.indexOf(x) >= 0) || (isInstrument(x) && /[YVK]$/.test(fnOf(x)) && net.indexOf(x) >= 0));
        if (measured && finalEl) continue;
        const miss = [];
        if (!measured) miss.push('transmitter or measurement');
        if (!finalEl) miss.push('final control element');
        add({ items: [c.it.id], message: `Loop ${label(c)} has no ${miss.join(' and no ')}`, key: miss.length + (measured ? 'm' : '') });
      }
    },
  });

  rule({
    id: 'hx.side', title: 'Heat exchanger side unconnected', severity: 'warning',
    description: 'Both sides of a heat exchanger (shell and tube, hot and cold) need an inlet and an outlet.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        if (!isHX(c)) continue;
        const pp = processPorts(c);
        const sides = new Map();
        for (const p of pp) { const m = /^(tube|shell|hot|cold|liq)/.exec(p.id); if (m) push(sides, m[1] === 'liq' ? 'shell' : m[1], p); }
        if (sides.size < 2) continue;
        const bad = [];
        let half = false;
        for (const [side, ports] of sides) {
          const con = ports.filter(p => ctx.attached(c.it.id, p.id).length);
          const ins = ports.filter(p => /In/.test(p.id)), outs = ports.filter(p => /Out/.test(p.id));
          const inOk = ins.some(p => con.indexOf(p) >= 0), outOk = outs.some(p => con.indexOf(p) >= 0);
          if (!con.length) bad.push(side + ' side');
          else if (!inOk || !outOk) { bad.push(side + (inOk ? ' outlet' : ' inlet')); half = true; }
        }
        if (!bad.length) continue;
        add({ items: [c.it.id], severity: half ? 'error' : 'warning', message: `${label(c)}: ${bad.join(' and ')} not connected`, key: bad.join('+') });
      }
    },
  });

  rule({
    id: 'line.mismatch', title: 'Line type does not match the port', severity: 'error', safe: true,
    description: 'Signal lines belong on instrument and actuator ports; process lines on process ports. Instrument-to-process taps use the Instrument / Process Connection line.',
    check(ctx, add) {
      for (const p of ctx.pipes) {
        if (NEUTRAL_LT.has(p.lineType)) continue;
        const sig = isSignalLine(p);
        const ends = [p.from, p.to].map(e => endKind(ctx, e));
        const bad = ends.filter(k => k && (sig ? k === 'process' : k === 'signal'));
        if (!bad.length) continue;
        const to = suggestType(ctx, p, ends);
        const what = sig ? `${lineType(p).name} line ${bad.length > 1 ? 'runs between process ports' : 'is connected to a process port or line'}` :
          `Process line ${p.lineNo ? p.lineNo + ' ' : ''}is connected to an instrument or actuator port`;
        add({ items: [p.id], message: what, data: { to }, fixLabel: to ? 'Make ' + PID.LineTypes[to].name.toLowerCase() : null, fixable: !!to });
      }
    },
    fix(doc, issue) {
      const p = doc.get(issue.items[0]);
      const to = issue.data && issue.data.to;
      if (!p || !to) return false;
      doc.update(p.id, { lineType: to, arrow: PID.LineTypes[to].group === 'signal' ? 'none' : (p.arrow === 'none' ? 'end' : p.arrow) });
      return true;
    },
  });

  /** 'signal' | 'process' | null (free end / unknown) for a pipe end. */
  function endKind(ctx, e) {
    if (!e) return null;
    if (e.port === 'tee') {
      const h = ctx.doc.get(e.item);
      if (!h || h.type !== 'pipe' || NEUTRAL_LT.has(h.lineType)) return null;
      return isSignalLine(h) ? 'signal' : 'process';
    }
    const c = ctx.cmap.get(e.item);
    if (!c) return null;
    if (isInstrument(c)) return 'signal';
    const port = c.ports.find(q => q.id === e.port);
    if (!port) return null;
    return port.kind === 'signal' || port.id === 'power' || /^shaft/.test(port.id) ? 'signal' : 'process';
  }
  function suggestType(ctx, p, ends) {
    const insts = [p.from, p.to].map(e => e && e.port !== 'tee' && ctx.cmap.get(e.item)).map(c => !!(c && isInstrument(c)));
    if (ends[0] && ends[1] && ends[0] !== ends[1]) return 'connection';
    if ((insts[0] || insts[1]) && ends.indexOf('process') >= 0) return 'connection';
    if (ends.every(k => !k || k === 'signal')) {
      const field = [p.from, p.to].some(e => e && e.port !== 'tee' && ctx.cmap.get(e.item) && /inst\.(field|local)/.test(ctx.cmap.get(e.item).def.id));
      return field ? 'pneumatic' : 'electric';
    }
    if (ends.every(k => !k || k === 'process')) return 'process';
    return null;
  }

  rule({
    id: 'sheet.bounds', title: 'Items outside the frame or on the title block', severity: 'warning',
    description: 'Everything must lie inside the sheet frame and keep clear of the title block, revision table, legend and equipment header.',
    check(ctx, add) {
      const L = ctx.layout;
      if (!L || !L.frame) return;
      const fr = L.frame;
      const regions = [['title block', L.titleBlock], ['revision table', L.revisions], ['legend', L.legend], ['equipment header', L.header]].filter(r => r[1]);
      for (const it of ctx.doc.items) {
        const b = safe(() => ctx.doc.itemBounds(it, { label: false }), null);
        if (!b || !(b.w >= 0)) continue;
        const inside = b.x >= fr.x - 1 && b.y >= fr.y - 1 && b.x + b.w <= fr.x + fr.w + 1 && b.y + b.h <= fr.y + fr.h + 1;
        const name = itemName(ctx, it);
        if (!inside) {
          const off = !G.boxesIntersect(b, fr);
          add({ items: [it.id], message: `${name} is ${off ? 'outside the sheet' : 'partly outside the frame'}`, severity: off ? 'error' : 'warning',
            data: { region: null }, fixLabel: it.type === 'pipe' && (it.from || it.to) ? null : 'Move inside', fixable: !(it.type === 'pipe' && (it.from || it.to)) });
          continue;
        }
        const shrunk = G.expandBox(b, -1);
        const hit = regions.find(r => G.boxesIntersect(shrunk, r[1]));
        if (hit) {
          add({ items: [it.id], message: `${name} overlaps the ${hit[0]}`, key: hit[0], data: { region: hit[0] },
            fixLabel: it.type === 'pipe' && (it.from || it.to) ? null : 'Move clear', fixable: !(it.type === 'pipe' && (it.from || it.to)) });
        }
      }
    },
    fix(doc, issue) {
      const it = doc.get(issue.items[0]);
      const ctx = buildCtx(doc);
      const L = ctx.layout;
      if (!it || !L) return false;
      const b = doc.itemBounds(it, { label: false });
      const fr = G.expandBox(L.frame, -10);
      let dx = 0, dy = 0;
      if (b.x < fr.x) dx = fr.x - b.x; else if (b.x + b.w > fr.x + fr.w) dx = fr.x + fr.w - b.x - b.w;
      if (b.y < fr.y) dy = fr.y - b.y; else if (b.y + b.h > fr.y + fr.h) dy = fr.y + fr.h - b.y - b.h;
      const nb = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
      for (const r of [L.titleBlock, L.revisions, L.legend, L.header].filter(Boolean)) {
        if (!G.boxesIntersect(G.expandBox(nb, -1), r)) continue;
        // smallest move out of the region that stays in the frame
        const opts = [
          { dx: r.x - 10 - (nb.x + nb.w), dy: 0 }, { dx: r.x + r.w + 10 - nb.x, dy: 0 },
          { dx: 0, dy: r.y - 10 - (nb.y + nb.h) }, { dx: 0, dy: r.y + r.h + 10 - nb.y },
        ].filter(o => { const q = { x: nb.x + o.dx, y: nb.y + o.dy, w: nb.w, h: nb.h }; return q.x >= fr.x - 10 && q.y >= fr.y - 10 && q.x + q.w <= fr.x + fr.w + 10 && q.y + q.h <= fr.y + fr.h + 10; });
        if (!opts.length) continue;
        opts.sort((a, c) => Math.abs(a.dx) + Math.abs(a.dy) - Math.abs(c.dx) - Math.abs(c.dy));
        nb.x += opts[0].dx; nb.y += opts[0].dy;
      }
      const gs = grid(doc);
      dx = Math.round((nb.x - b.x) / gs) * gs; dy = Math.round((nb.y - b.y) / gs) * gs;
      return moveBy(doc, it.id, dx, dy);
    },
  });

  function itemName(ctx, it) {
    if (it.type === 'component') { const c = ctx.cmap.get(it.id); return c ? label(c) : 'Component'; }
    if (it.type === 'pipe') return it.lineNo ? `Line ${it.lineNo}` : lineType(it).name;
    if (it.type === 'text') return `Text “${str(it.text).split('\n')[0].slice(0, 24)}”`;
    if (it.type === 'block') return it.kind === 'equipmentTable' ? 'Equipment table' : 'Note';
    return 'Shape';
  }

  rule({
    id: 'equip.overlap', title: 'Overlapping symbols', severity: 'warning',
    description: 'Equipment, valves and instrument bubbles must not overlap each other.',
    check(ctx, add) {
      const list = ctx.comps.filter(c => !SKIP_PORTS.has(c.def.id) && !/^label\./.test(c.def.id) && catOf(c) !== 'Drivers' && c.def.id !== 'mixer.agitator')
        .map(c => ({ c, b: G.expandBox(PID.Symbols.bboxWorld(c.it, c.def), -3) })).filter(x => x.b.w > 0 && x.b.h > 0);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const A = list[i], B = list[j];
          if (!G.boxesIntersect(A.b, B.b)) continue;
          // directly connected neighbours (a valve on a nozzle) may touch
          const linked = (ctx.byComp.get(A.c.it.id) || []).some(x => { const o = x.end === 'from' ? x.pipe.to : x.pipe.from; return o && o.item === B.c.it.id && G.polylineLength(x.pipe.points) < 12; });
          if (linked) continue;
          const ix = Math.min(A.b.x + A.b.w, B.b.x + B.b.w) - Math.max(A.b.x, B.b.x);
          const iy = Math.min(A.b.y + A.b.h, B.b.y + B.b.h) - Math.max(A.b.y, B.b.y);
          if (ix < 2 || iy < 2) continue;
          const mover = (A.c.def.equipment && !B.c.def.equipment) ? B : (B.c.def.equipment && !A.c.def.equipment) ? A : B;
          add({ items: [A.c.it.id, B.c.it.id], message: `${label(A.c)} overlaps ${label(B.c)}`, data: { move: mover.c.it.id }, fixLabel: 'Move apart' });
        }
      }
    },
    fix(doc, issue) {
      const [a, b] = issue.items.map(id => doc.get(id));
      if (!a || !b) return false;
      const mv = doc.get(issue.data.move) || b, st = mv === a ? b : a;
      const bm = PID.Symbols.bboxWorld(mv, doc.symbolDef(mv)), bs = PID.Symbols.bboxWorld(st, doc.symbolDef(st));
      const gs = grid(doc);
      const cands = [
        { dx: bs.x + bs.w + gs - bm.x, dy: 0 }, { dx: bs.x - gs - (bm.x + bm.w), dy: 0 },
        { dx: 0, dy: bs.y + bs.h + gs - bm.y }, { dx: 0, dy: bs.y - gs - (bm.y + bm.h) },
      ].map(o => ({ dx: Math.sign(o.dx) * Math.ceil(Math.abs(o.dx) / gs) * gs, dy: Math.sign(o.dy) * Math.ceil(Math.abs(o.dy) / gs) * gs }));
      cands.sort((p, q) => Math.abs(p.dx) + Math.abs(p.dy) - Math.abs(q.dx) - Math.abs(q.dy));
      return moveBy(doc, mv.id, cands[0].dx, cands[0].dy);
    },
  });

  rule({
    id: 'offpage.text', title: 'Connectors without text', severity: 'warning',
    description: 'Off-page connectors, stream flags and continuation arrows must say what they carry and where to.',
    check(ctx, add) {
      for (const c of ctx.comps) {
        const key = CONNECTOR_TEXT[c.def.id];
        if (!key) continue;
        if (str(c.it.props && c.it.props[key]).trim()) continue;
        const guess = connectorGuess(ctx, c);
        add({ items: [c.it.id], message: `${c.def.name} has no ${key === 'dwg' ? 'drawing reference' : 'text'}`, data: { key, text: guess },
          fixLabel: guess ? `Label “${guess.length > 18 ? guess.slice(0, 17) + '…' : guess}”` : null, fixable: !!guess });
      }
    },
    fix(doc, issue) {
      const it = doc.get(issue.items[0]);
      const d = issue.data || {};
      if (!it || !d.text || str(it.props && it.props[d.key]).trim()) return false;
      doc.update(it.id, { props: { [d.key]: d.text } });
      return true;
    },
  });

  /** Text for an empty connector from its line: fluid, else line number, else the equipment at the other end. */
  function connectorGuess(ctx, c) {
    const a = (ctx.byComp.get(c.it.id) || [])[0];
    if (!a) return '';
    const p = a.pipe;
    const fl = up(p.props && p.props.fluid);
    if (fl) return fl;
    if (p.lineNo) return up(p.lineNo);
    const w = walk(ctx, c.it.id, a.port);
    const o = w.end && w.end.comp;
    if (o && o.it.tag) return (/\.to$/.test(c.def.id) ? 'FROM ' : 'TO ') + o.it.tag;
    return '';
  }

  /* ================================================================================================================
   * Settings, run, fix
   * ============================================================================================================== */

  const LIVE_KEY = 'pid.lint.live';
  const lintSettings = doc => (doc && doc.settings && doc.settings.lint && typeof doc.settings.lint === 'object' ? doc.settings.lint : {});
  function isEnabled(id, doc) {
    const r = RULES.find(x => x.id === id);
    if (!r) return false;
    const s = lintSettings(doc || (PID.app && PID.app.doc)).rules || {};
    return s[id] === undefined ? r.enabled !== false : !!s[id];
  }

  function makeIssue(doc, r, raw) {
    const items = (raw.items || []).filter(Boolean);
    const fixable = raw.fixable !== undefined ? !!raw.fixable : !!r.fix;
    const issue = {
      id: r.id + ':' + items.join(',') + (raw.key ? ':' + raw.key : ''),
      rule: r.id, ruleTitle: r.title, severity: raw.severity || r.severity, message: raw.message,
      items, data: raw.data || null, fixable: fixable && !!r.fix, safe: !!(fixable && r.fix && r.safe),
      fixLabel: fixable && r.fix ? raw.fixLabel || 'Fix' : null,
    };
    Object.defineProperty(issue, 'autoFix', { enumerable: false, value: () => (issue.fixable ? fix([issue], { doc }) > 0 : false) });
    return issue;
  }

  /** Check a drawing. opts.rules: ids to run; opts.all: ignore the doc's rule switches. */
  function run(doc, opts) {
    opts = opts || {};
    doc = doc || (PID.app && PID.app.doc);
    if (!doc || !doc.items) return [];
    const ctx = buildCtx(doc);
    const out = [];
    const seen = new Set();
    for (const r of RULES) {
      if (opts.rules && opts.rules.indexOf(r.id) < 0) continue;
      if (!opts.rules && !opts.all && !isEnabled(r.id, doc)) continue;
      safe(() => r.check(ctx, raw => {
        const is = makeIssue(doc, r, raw);
        if (seen.has(is.id)) return;
        seen.add(is.id);
        out.push(is);
      }));
    }
    const order = new Map(RULES.map((r, i) => [r.id, i]));
    out.sort((a, b) => (SEV_ORDER[a.severity] - SEV_ORDER[b.severity]) || (order.get(a.rule) - order.get(b.rule)));
    return out;
  }

  /** Apply fixes without committing. Returns the number of issues fixed. */
  function applyFixes(doc, list) {
    const order = new Map(RULES.map((r, i) => [r.id, i]));
    list = list.slice().sort((a, b) => order.get(a.rule) - order.get(b.rule));
    let n = 0;
    for (const is of list) {
      const r = RULES.find(x => x.id === is.rule);
      if (!r || !r.fix) continue;
      if (!is.items.every(id => doc.get(id))) continue;
      if (safe(() => r.fix(doc, is), false)) n++;
    }
    return n;
  }

  /** Apply the fixes of several issues as one commit. Returns the number of issues fixed. */
  function fix(issues, opts) {
    opts = opts || {};
    const doc = opts.doc || (PID.app && PID.app.doc);
    const list = (issues || []).filter(i => i && i.fixable);
    if (!doc || !list.length) return 0;
    let n = applyFixes(doc, list);
    // a fix can reveal another safe one (a retyped line now needs a number): a few more passes, same commit
    for (let pass = 0; opts.repeatSafe && n && pass < 3; pass++) {
      const more = run(doc).filter(i => i.safe);
      if (!more.length) break;
      const k = applyFixes(doc, more);
      if (!k) break;
      n += k;
    }
    if (n) {
      const label = opts.label || (list.length === 1 ? `Check: ${list[0].fixLabel || 'fix'} (${shortItem(doc, list[0])})` : `Check: fix ${n} issue${n === 1 ? '' : 's'}`);
      doc.commit(label);
    }
    return n;
  }
  function shortItem(doc, is) {
    const it = doc.get(is.items[0]);
    return (it && (it.tag || it.lineNo)) || is.ruleTitle.toLowerCase();
  }

  function fixAllSafe(doc) {
    doc = doc || (PID.app && PID.app.doc);
    const list = run(doc).filter(i => i.safe);
    return fix(list, { doc, label: 'Check: fix all safe issues', repeatSafe: true });
  }

  function summary(issues) {
    const s = { error: 0, warning: 0, info: 0, total: 0, safe: 0, fixable: 0 };
    for (const i of issues || []) { s[i.severity]++; s.total++; if (i.safe) s.safe++; if (i.fixable) s.fixable++; }
    return s;
  }

  /** Short text for the assistant: counts and the first issues. */
  function describe(doc, max) {
    const issues = run(doc);
    const s = summary(issues);
    if (!s.total) return 'Drawing check: no issues.';
    const lines = issues.slice(0, max || 12).map(i => `- [${i.severity}] ${i.message}`);
    return `Drawing check: ${s.error} error(s), ${s.warning} warning(s), ${s.info} info.\n` + lines.join('\n') + (issues.length > lines.length ? `\n- … ${issues.length - lines.length} more` : '');
  }

  function rulesInfo(doc) {
    return RULES.map(r => ({ id: r.id, title: r.title, description: r.description, severity: r.severity, enabled: isEnabled(r.id, doc), fixable: !!r.fix, safe: !!r.safe }));
  }

  function setRule(id, on, opts) {
    const doc = (opts && opts.doc) || (PID.app && PID.app.doc);
    if (!doc || !RULES.some(r => r.id === id)) return false;
    const cur = PID.clone(lintSettings(doc));
    cur.rules = Object.assign({}, cur.rules || {});
    const def = RULES.find(r => r.id === id).enabled !== false;
    if (!!on === def) delete cur.rules[id]; else cur.rules[id] = !!on;
    doc.setSettings({ lint: cur });
    return doc.commit(`Check: ${on ? 'enable' : 'disable'} “${RULES.find(r => r.id === id).title}”`);
  }
  function resetRules(opts) {
    const doc = (opts && opts.doc) || (PID.app && PID.app.doc);
    if (!doc) return false;
    const cur = PID.clone(lintSettings(doc));
    if (!cur.rules || !Object.keys(cur.rules).length) return false;
    cur.rules = {};
    doc.setSettings({ lint: cur });
    return doc.commit('Check: default rules');
  }

  /* ================================================================================================================
   * UI: Check tab, toolbar badge, canvas highlight, rule settings
   * ============================================================================================================== */

  const UI = PID.UI;
  const ICONS = {
    'shield-check': '<path d="M12 3l7.5 3v5.6c0 4.5-3.2 8.2-7.5 9.4-4.3-1.2-7.5-4.9-7.5-9.4V6z"/><path d="M8.8 12.2l2.2 2.2 4.3-4.5"/>',
    wand: '<path d="M4 20L14 10"/><path d="M15.5 3.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/><path d="M19 11.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/>',
  };
  const SEV = {
    error: { icon: 'x-circle', one: 'error', many: 'errors', title: 'Errors' },
    warning: { icon: 'alert', one: 'warning', many: 'warnings', title: 'Warnings' },
    info: { icon: 'info', one: 'note', many: 'notes', title: 'Info' },
  };
  const ui = {
    inited: false, pane: null, tabBtn: null, tabBadge: null, list: null, counts: null, fixAll: null, when: null, foot: null,
    issues: [], ranAt: 0, stale: false, timer: 0, active: null, collapsed: {}, pop: null, ringTimer: 0, ringIds: null,
  };
  const doc = () => (PID.app && PID.app.doc) || null;
  const el = (tag, attrs, ...kids) => UI.el(tag, attrs || {}, ...kids);
  const iconEl = (name, size, cls) => { const t = document.createElement('template'); t.innerHTML = UI.icon(name, size || 14, cls || ''); return t.content.firstChild; };
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;

  function isLive() {
    try { return localStorage.getItem(LIVE_KEY) !== '0'; } catch (e) { return true; }
  }
  function setLive(on) {
    try { localStorage.setItem(LIVE_KEY, on ? '1' : '0'); } catch (e) { /* storage unavailable */ }
    if (on) schedule(0);
    renderFoot();
  }

  /* ---------- tab + pane ---------- */

  function ensureTab() {
    const tabs = document.getElementById('right-tabs');
    const panel = document.getElementById('right-panel');
    if (!tabs || !panel) return null;
    let btn = tabs.querySelector('[data-tab="check"]');
    if (!btn) {
      btn = el('button', { type: 'button', class: 'tab tab-check', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'check-panel',
        dataset: { tab: 'check' }, tabindex: '-1', 'aria-label': 'Check drawing (Alt+K)' });
      btn.appendChild(iconEl('shield-check', 13));
      btn.appendChild(el('span', { class: 'tab-check-label' }, 'Check'));
      ui.tabBadge = el('span', { class: 'badge lint-tab-badge', hidden: true });
      btn.appendChild(ui.tabBadge);
      tabs.appendChild(btn);
      tabs.classList.add('has-check');
    }
    ui.tabBtn = btn;
    ui.tabBadge = btn.querySelector('.lint-tab-badge');
    let pane = document.getElementById('check-panel');
    if (!pane) {
      pane = el('div', { id: 'check-panel', class: 'tab-pane', role: 'tabpanel', hidden: true, 'aria-label': 'Drawing check' });
      panel.appendChild(pane);
    }
    return pane;
  }

  function build() {
    const pane = ensureTab();
    if (!pane) return false;
    pane.classList.add('lint');
    pane.textContent = '';
    ui.pane = pane;
    ui.counts = el('div', { class: 'lint-counts', role: 'group', 'aria-label': 'Issue counts' });
    const recheck = el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Check now', 'data-tip': 'Check now (Alt+K)', 'data-tip-pos': 'bottom-left', html: UI.icon('refresh', 15) });
    recheck.addEventListener('click', () => { check(); });
    const gear = el('button', { type: 'button', class: 'icon-btn sm lint-rules-btn', 'aria-label': 'Rules', 'aria-haspopup': 'dialog', 'data-tip': 'Rules', 'data-tip-pos': 'bottom-left', html: UI.icon('sliders', 15) });
    gear.addEventListener('click', () => togglePopover(gear));
    const head = el('div', { class: 'lint-head' }, ui.counts, el('div', { class: 'spacer' }), recheck, gear);
    ui.fixAll = el('button', { type: 'button', class: 'btn btn-sm btn-primary lint-fixall' });
    ui.fixAll.addEventListener('click', () => doFixAll());
    ui.when = el('span', { class: 'lint-when', 'aria-live': 'polite' });
    const bar = el('div', { class: 'lint-bar' }, ui.fixAll, ui.when);
    ui.list = el('div', { class: 'lint-list', role: 'list', 'aria-label': 'Issues' });
    ui.list.addEventListener('keydown', onListKey);
    ui.foot = el('div', { class: 'lint-foot' });
    pane.append(head, bar, ui.list, ui.foot);
    render();
    return true;
  }

  /* ---------- rendering ---------- */

  function render() {
    if (!ui.pane) return;
    const s = summary(ui.issues);
    // counts
    ui.counts.textContent = '';
    for (const k of ['error', 'warning', 'info']) {
      const b = el('button', { type: 'button', class: `lint-count sev-${k}${s[k] ? '' : ' zero'}`, 'aria-label': plural(s[k], SEV[k].one, SEV[k].many),
        'data-tip': plural(s[k], SEV[k].one, SEV[k].many), 'data-tip-pos': 'bottom' });
      b.appendChild(iconEl(SEV[k].icon, 13));
      b.appendChild(el('span', {}, String(s[k])));
      b.addEventListener('click', () => { const g = ui.list.querySelector(`.lint-group[data-sev="${k}"]`); if (g) { ui.collapsed[k] = false; g.classList.remove('collapsed'); g.scrollIntoView({ block: 'nearest' }); } });
      ui.counts.appendChild(b);
    }
    // fix all
    ui.fixAll.textContent = '';
    ui.fixAll.appendChild(iconEl('wand', 14));
    ui.fixAll.appendChild(el('span', {}, 'Fix all safe'));
    if (s.safe) ui.fixAll.appendChild(el('span', { class: 'badge lint-fixall-n' }, String(s.safe)));
    ui.fixAll.disabled = !s.safe;
    ui.fixAll.setAttribute('data-tip', s.safe ? `Apply ${plural(s.safe, 'safe fix', 'safe fixes')} as one undo step` : 'No safe automatic fixes');
    ui.fixAll.setAttribute('data-tip-pos', 'bottom-right');
    renderWhen();
    // list
    const keepScroll = ui.list.scrollTop, focused = ui.list.contains(document.activeElement) && document.activeElement.closest('.lint-issue');
    ui.list.textContent = '';
    if (!ui.issues.length) {
      const on = RULES.filter(r => isEnabled(r.id, doc())).length;
      ui.list.appendChild(el('div', { class: 'lint-empty' },
        el('div', { class: 'lint-empty-icon', html: UI.icon('shield-check', 30) }),
        el('div', { class: 'lint-empty-title' }, ui.ranAt ? 'No issues found' : 'Not checked yet'),
        el('div', { class: 'lint-empty-text' }, ui.ranAt ? `${plural(on, 'rule', 'rules')} checked. ${isLive() ? 'The drawing is re-checked after every change.' : 'Live check is off — press Check now after editing.'}` : 'Press Check now or Alt+K.')));
    } else {
      for (const k of ['error', 'warning', 'info']) {
        const list = ui.issues.filter(i => i.severity === k);
        if (!list.length) continue;
        const g = el('section', { class: `lint-group sev-${k}${ui.collapsed[k] ? ' collapsed' : ''}`, dataset: { sev: k } });
        const t = el('button', { type: 'button', class: 'lint-group-title', 'aria-expanded': String(!ui.collapsed[k]) });
        t.appendChild(iconEl('chevron-down', 12, 'chev'));
        t.appendChild(el('span', { class: 'lint-group-name' }, SEV[k].title));
        t.appendChild(el('span', { class: `badge lint-group-n sev-${k}` }, String(list.length)));
        t.addEventListener('click', () => { ui.collapsed[k] = !ui.collapsed[k]; g.classList.toggle('collapsed', ui.collapsed[k]); t.setAttribute('aria-expanded', String(!ui.collapsed[k])); });
        const body = el('div', { class: 'lint-group-body' });
        for (const is of list) body.appendChild(issueRow(is));
        g.append(t, body);
        ui.list.appendChild(g);
      }
    }
    ui.list.scrollTop = keepScroll;
    if (focused) { const r = ui.list.querySelector(`.lint-issue[data-id="${CSS.escape(focused.dataset.id)}"]`) || ui.list.querySelector('.lint-issue'); if (r) r.focus({ preventScroll: true }); } // else the arrow keys would move the selected item
    renderFoot();
    renderBadges(s);
  }

  function issueRow(is) {
    const row = el('div', { class: `lint-issue sev-${is.severity}${ui.active === is.id ? ' active' : ''}`, role: 'listitem', tabindex: '0', dataset: { id: is.id } });
    row.appendChild(el('span', { class: 'lint-issue-icon', html: UI.icon(SEV[is.severity].icon, 14) }));
    const text = el('div', { class: 'lint-issue-text' },
      el('div', { class: 'lint-issue-msg' }, is.message),
      el('div', { class: 'lint-issue-rule' }, is.ruleTitle + (is.items.length > 1 ? ` · ${is.items.length} items` : '')));
    row.appendChild(text);
    if (is.fixable) {
      const b = el('button', { type: 'button', class: `btn btn-sm lint-fix${is.safe ? ' safe' : ''}`, 'aria-label': is.fixLabel,
        'data-tip': is.fixLabel + (is.safe ? '' : ' — review the result'), 'data-tip-pos': 'left' });
      b.appendChild(iconEl('wand', 13));
      b.appendChild(el('span', {}, 'Fix'));
      b.addEventListener('click', e => { e.stopPropagation(); doFix(is); });
      row.appendChild(b);
    }
    row.addEventListener('click', () => focusIssue(is));
    row.addEventListener('mouseenter', () => preview(is));
    row.addEventListener('mouseleave', () => preview(null));
    row.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focusIssue(is); }
      else if ((e.key === 'f' || e.key === 'F') && is.fixable && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); doFix(is); }
    });
    return row;
  }

  function onListKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = Array.from(ui.list.querySelectorAll('.lint-group:not(.collapsed) .lint-issue'));
    const i = rows.indexOf(document.activeElement);
    if (!rows.length) return;
    e.preventDefault();
    const j = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    rows[j].focus();
  }

  function renderWhen() {
    if (!ui.when) return;
    if (!ui.ranAt) { ui.when.textContent = ''; return; }
    const d = new Date(ui.ranAt);
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    ui.when.textContent = ui.stale ? 'Changed since the last check' : `Checked ${hhmm}`;
    ui.when.classList.toggle('stale', !!ui.stale);
  }

  function renderFoot() {
    if (!ui.foot) return;
    ui.foot.textContent = '';
    const cb = el('input', { type: 'checkbox', class: 'checkbox' });
    cb.checked = isLive();
    cb.addEventListener('change', () => setLive(cb.checked));
    const on = RULES.filter(r => isEnabled(r.id, doc())).length;
    ui.foot.append(el('label', { class: 'checkbox-label lint-live', 'data-tip': 'Re-check the drawing after every change', 'data-tip-pos': 'top-right' }, cb, 'Live check'),
      el('button', { type: 'button', class: 'lint-rules-link', onClick: e => togglePopover(e.currentTarget) }, `${on} of ${RULES.length} rules on`));
  }

  function renderBadges(s) {
    s = s || summary(ui.issues);
    const n = s.error + s.warning;
    const cls = s.error ? 'danger' : s.warning ? 'warn' : '';
    const tip = n ? `${plural(s.error, 'error', 'errors')}, ${plural(s.warning, 'warning', 'warnings')}` : (s.info ? plural(s.info, 'note', 'notes') : 'No issues');
    if (ui.tabBadge) {
      ui.tabBadge.hidden = !n;
      ui.tabBadge.textContent = n > 99 ? '99+' : String(n);
      ui.tabBadge.className = `badge lint-tab-badge ${cls}`;
      if (ui.tabBtn) ui.tabBtn.setAttribute('aria-label', `Check drawing: ${tip} (Alt+K)`);
    }
    const tb = document.querySelector('#toolbar [data-action="tools.check"]');
    if (tb) {
      let b = tb.querySelector('.lint-tb-badge');
      if (!b) { b = el('span', { class: 'lint-tb-badge', 'aria-hidden': 'true' }); tb.appendChild(b); }
      b.hidden = !n;
      b.textContent = n > 99 ? '99+' : String(n);
      b.className = `lint-tb-badge ${cls}`;
      tb.setAttribute('aria-label', `Check drawing: ${tip}`);
    }
  }

  /* ---------- running ---------- */

  function check(opts) {
    clearTimeout(ui.timer);
    ui.timer = 0;
    const d = doc();
    ui.issues = d ? run(d) : [];
    ui.ranAt = Date.now();
    ui.stale = false;
    if (ui.active && !ui.issues.some(i => i.id === ui.active)) ui.active = null;
    render();
    if (ui.ringIds && !(opts && opts.keepRing)) {
      const still = ui.ringIds.every(id => d && d.get(id));
      if (!still) clearRings();
    }
    PID.bus.emit('lint:change', { issues: ui.issues.slice(), summary: summary(ui.issues) });
    return ui.issues;
  }
  function schedule(ms) {
    if (!isLive()) { ui.stale = !!ui.ranAt; renderWhen(); return; }
    clearTimeout(ui.timer);
    ui.timer = setTimeout(() => safe(() => check({ keepRing: true })), ms === undefined ? 350 : ms);
  }

  function open(opts) {
    if (!ui.inited) init();
    PID.bus.emit('panel:show', 'check');
    if (!opts || opts.check !== false) check();
    if (!opts || opts.focus !== false) {
      requestAnimationFrame(() => {
        const first = ui.list && ui.list.querySelector('.lint-issue');
        const target = first || (ui.pane && ui.pane.querySelector('.lint-head button'));
        if (target) try { target.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
      });
    }
    return true;
  }

  /* ---------- fixing ---------- */

  /** A fix can be partial (e.g. a bypass drawn, but no room for the upstream block valve): the issue that is left, or null. */
  function restOf(is, d) {
    return safe(() => run(d).find(x => x.rule === is.rule && (x.items || [])[0] === (is.items || [])[0] && x.message !== is.message), null) || null;
  }
  function doFix(is) {
    const d = doc();
    const n = fix([is], { doc: d });
    if (n) {
      const left = restOf(is, d);
      if (left) UI.toast(`Partly fixed — ${left.message}. Add the rest by hand.`, { type: 'info', timeout: 5200 });
      else UI.toast(`Fixed: ${is.message}`, { type: 'success', timeout: 3200 });
      check();
    } else {
      UI.toast('This issue could not be fixed automatically — there is no room, a line or item is locked, or the drawing has changed.', { type: 'warn', timeout: 4200 });
      check();
    }
  }
  function doFixAll() {
    const d = doc();
    const list = run(d).filter(i => i.safe);
    if (!list.length) return;
    const n = fix(list, { doc: d, label: 'Check: fix all safe issues', repeatSafe: true });
    check();
    const left = run(d).filter(i => i.safe).length, why = 'there is no room, or a line or item is locked';
    if (n) UI.toast(`Fixed ${plural(n, 'issue', 'issues')} — one undo step (Ctrl+Z)${left ? `. ${left} left: ${why}.` : ''}`, { type: left ? 'info' : 'success', timeout: left ? 5200 : 3600 });
    else UI.toast(`${plural(left, 'issue', 'issues')} could not be fixed: ${why}.`, { type: 'warn', timeout: 5200 });
  }

  /* ---------- canvas highlight ---------- */

  function overlay() {
    const E = PID.Editor;
    return E && E.overlayLayer ? safe(() => E.overlayLayer('lint'), null) : null;
  }
  function clearRings() {
    clearTimeout(ui.ringTimer);
    ui.ringIds = null;
    const g = overlay();
    if (g) while (g.firstChild) g.removeChild(g.firstChild);
  }
  /** Ring every item of an issue (pipes get a halo along the line). pulse: animate an expanding ring. */
  function drawRings(is, pulse, cls) {
    const g = overlay();
    const d = doc();
    if (!g || !d) return;
    while (g.firstChild) g.removeChild(g.firstChild);
    const zoom = (PID.Editor.view && PID.Editor.view.zoom) || 1;
    const pad = 7 / zoom;
    for (const id of is.items) {
      const it = d.get(id);
      if (!it) continue;
      const grp = PID.svg('g', { class: `lint-mark sev-${is.severity} ${cls || ''}` });
      if (it.type === 'pipe') {
        const dpath = it.points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
        grp.appendChild(PID.svg('path', { class: 'lint-halo', d: dpath }));
        if (pulse) grp.appendChild(PID.svg('path', { class: 'lint-halo lint-pulse-halo', d: dpath }));
      } else {
        const b = d.itemBounds(it, { label: false });
        if (!b) continue;
        const r = { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 5 / zoom };
        grp.appendChild(PID.svg('rect', Object.assign({ class: 'lint-ring' }, r)));
        if (pulse) grp.appendChild(PID.svg('rect', Object.assign({ class: 'lint-ring lint-pulse' }, r)));
      }
      g.appendChild(grp);
    }
    ui.ringIds = is.items.slice();
  }
  function preview(is) {
    if (!is) { if (ui.active) { const a = ui.issues.find(i => i.id === ui.active); if (a) drawRings(a, false); else clearRings(); } else clearRings(); return; }
    drawRings(is, false, 'preview');
  }

  /** Select the items of an issue, zoom to them and pulse a ring around them. */
  function focusIssue(isOrId) {
    const is = typeof isOrId === 'string' ? ui.issues.find(i => i.id === isOrId) : isOrId;
    if (!is) return false;
    const E = PID.Editor;
    const d = doc();
    const ids = is.items.filter(id => d && d.get(id));
    if (!ids.length) {
      const r = RULES.find(x => x.id === is.rule);
      if (r && r.open) r.open();
      return false;
    }
    ui.active = is.id;
    if (ui.list) ui.list.querySelectorAll('.lint-issue').forEach(r => r.classList.toggle('active', r.dataset.id === is.id));
    if (PID.View3D && PID.View3D.isActive && PID.View3D.isActive() && PID.View3D.hide) safe(() => PID.View3D.hide());
    if (E) {
      safe(() => E.select(ids));
      // zoom to the items with some of their surroundings, never closer than 150 %
      let box = null;
      for (const id of ids) box = G.unionBox(box, d.itemBounds(id, { label: true }));
      const vb = E.visibleBounds ? E.visibleBounds() : null;
      const z = (E.view && E.view.zoom) || 1;
      if (box && E.fitBox) {
        const ctxBox = G.expandBox(box, Math.max(60, 0.35 * Math.max(box.w, box.h)));
        const inView = vb && box.x >= vb.x && box.y >= vb.y && box.x + box.w <= vb.x + vb.w && box.y + box.h <= vb.y + vb.h;
        if (!inView || z < 0.75) safe(() => E.fitBox(ctxBox, { margin: 48, maxZoom: Math.max(1.5, Math.min(z, 2)) }));
        else if (E.revealBox) safe(() => E.revealBox(box));
      } else safe(() => E.zoomToItems(ids));
    }
    drawRings(is, true);
    clearTimeout(ui.ringTimer);
    ui.ringTimer = setTimeout(() => {
      const g = overlay();
      if (g) g.querySelectorAll('.lint-pulse, .lint-pulse-halo').forEach(n => n.remove());
    }, 3200);
    return true;
  }

  /* ---------- rule settings popover ---------- */

  function togglePopover(anchor) {
    if (ui.pop) { closePopover(); return; }
    const d = doc();
    const pop = el('div', { class: 'lint-pop', role: 'dialog', 'aria-label': 'Check rules' });
    const head = el('div', { class: 'lint-pop-head' }, el('span', { class: 'lint-pop-title' }, 'Rules'),
      el('button', { type: 'button', class: 'btn btn-sm btn-ghost', onClick: () => { resetRules({ doc: d }); refreshPop(); } }, 'Defaults'));
    const body = el('div', { class: 'lint-pop-body' });
    pop.append(head, body, el('div', { class: 'lint-pop-foot' }, 'Saved with this drawing. Undo with Ctrl+Z.'));
    function refreshPop() {
      body.textContent = '';
      for (const r of RULES) {
        const cb = el('input', { type: 'checkbox', class: 'checkbox' });
        cb.checked = isEnabled(r.id, d);
        cb.addEventListener('change', () => { setRule(r.id, cb.checked, { doc: d }); check(); });
        const row = el('label', { class: 'lint-pop-rule', title: r.description }, cb,
          el('span', { class: `lint-dot sev-${r.severity}`, 'aria-hidden': 'true' }),
          el('span', { class: 'lint-pop-rule-text' }, el('span', { class: 'lint-pop-rule-name' }, r.title),
            el('span', { class: 'lint-pop-rule-desc' }, r.description)));
        body.appendChild(row);
      }
    }
    refreshPop();
    ui.pane.appendChild(pop);
    ui.pop = pop;
    ui.popAnchor = anchor;
    const first = pop.querySelector('input');
    if (first) try { first.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    setTimeout(() => {
      document.addEventListener('pointerdown', onDocDown, true);
      document.addEventListener('keydown', onPopKey, true);
    }, 0);
  }
  function closePopover() {
    if (!ui.pop) return;
    ui.pop.remove();
    ui.pop = null;
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onPopKey, true);
    renderFoot();
  }
  function onDocDown(e) {
    if (!ui.pop) return;
    if (ui.pop.contains(e.target) || (ui.popAnchor && ui.popAnchor.contains(e.target))) return;
    closePopover();
  }
  function onPopKey(e) {
    if (e.key === 'Escape' && ui.pop) { e.preventDefault(); e.stopPropagation(); const a = ui.popAnchor; closePopover(); if (a && a.isConnected) a.focus(); }
  }

  /* ---------- init ---------- */

  function registerCommands() {
    const C = PID.Commands;
    if (!C) return;
    C.register('tools.check', { label: 'Check drawing', icon: 'shield-check', group: 'tools', shortcut: 'Alt+K', run: () => open({ focus: true }) });
    C.register('tools.checkFixSafe', {
      label: 'Fix all safe issues', icon: 'wand', group: 'tools',
      enabled: () => summary(ui.issues).safe > 0, run: () => doFixAll(),
    });
  }

  function init() {
    if (ui.inited) return true;
    ui.inited = true;
    if (UI && UI.registerIcon) for (const k in ICONS) if (!UI.hasIcon(k)) UI.registerIcon(k, ICONS[k]);
    registerCommands();
    build();
    const bus = PID.bus;
    bus.on('doc:commit', () => schedule());
    bus.on('doc:loaded', e => { if (!e || e.reason !== 'sync') { ui.active = null; clearRings(); } schedule(120); });
    bus.on('library:change', () => schedule());
    bus.on('app:ready', () => { check({ keepRing: true }); });
    bus.on('selection:change', ids => {
      if (!ui.ringIds) return;
      if (!ids || ids.length !== ui.ringIds.length || ids.some(id => ui.ringIds.indexOf(id) < 0)) { ui.active = null; clearRings(); if (ui.list) ui.list.querySelectorAll('.lint-issue.active').forEach(r => r.classList.remove('active')); }
    });
    bus.on('tab:change', t => { if (t !== 'check') closePopover(); });
    // the toolbar may be rebuilt after init: keep the badge on it
    bus.on('layout:change', () => renderBadges());
    // five tabs share the panel: tighten them when it is narrow
    const rp = document.getElementById('right-panel');
    const tabs = document.getElementById('right-tabs');
    if (rp && tabs) {
      const fit = () => {
        const w = rp.getBoundingClientRect().width;
        if (!w) return;
        tabs.classList.toggle('lint-narrow', w <= 420);
        tabs.classList.toggle('lint-tight', w <= 345);
        document.documentElement.style.setProperty('--lint-rp-w', Math.round(w) + 'px');
        // still too narrow (the panel can be 240 px): let the tab strip scroll instead of cutting tabs off
        tabs.classList.remove('lint-tiny');
        let need = 0;
        for (const t of tabs.children) need += t.offsetWidth;
        const cs = getComputedStyle(tabs);
        const tiny = need + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) > tabs.clientWidth + 1;
        tabs.classList.toggle('lint-tiny', tiny);
        if (tiny) { const a = tabs.querySelector('.tab.active'); if (a) a.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
      };
      bus.on('tab:change', () => requestAnimationFrame(fit));
      if (typeof ResizeObserver === 'function') new ResizeObserver(fit).observe(rp);
      fit();
    }
    if (doc() && PID.App && PID.App.ready) check();
    return true;
  }

  PID.Lint = {
    init, open, check, focus: focusIssue, last: () => ui.issues.slice(), setLive, isLive,
    run, fix, fixAllSafe, restOf, summary, describe, isEnabled, setRule, resetRules,
    rules: rulesInfo,
    RULES,
    _ctx: buildCtx, _walk: walk, _runs: runs, _nets: signalNets, _ui: ui,
  };
})(window.PID);
