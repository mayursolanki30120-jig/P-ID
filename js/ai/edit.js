/* P&ID Designer — edit operations on the open drawing (PID.AIEdit), js/ai/edit.js.
 *
 * The assistant changes an EXISTING drawing through a small list of operations ("ops"). Both AI paths produce them:
 * Claude through the 'edit_drawing' tool (PID.AIClaude), the offline rules through PID.AIRules.parse() (mode 'edit').
 * All ops of one request are applied as ONE commit; before that the chat shows a preview (a dry run) with the list of
 * changes, a thumbnail of the result and a temporary highlight of the affected items on the sheet.
 *
 * Ops (refs are tags as written on the drawing; "TAG side" = 'P-101 discharge' / 'T-101 outlet' / 'E-101 inlet')
 *   {op:'add', topology:{equipment, lines, instruments, offPage, edits}}   new items wired to the drawing (PID.AutoDraw append)
 *   {op:'connect', from, to, inline?, lineType?, fluid?, size?}             a new line between two items (AutoDraw append)
 *   {op:'remove', tag} | {op:'remove', lineNo}                             delete (in-line items heal the line; equipment with
 *                                                                          one inlet and one outlet is bridged; its connectors,
 *                                                                          gauges and PSVs go with it)
 *   {op:'rename', tag, to} | {op:'rename', lineNo, to}
 *   {op:'set', tag|lineNo, props:{...}}                                    desc, fail, setp, size, spec, fluid, insulation, opP, designT, testP, tracing (linedata-lib.js), lineType …
 *   {op:'insertInline', on, kind, tag?, side?, props?}                     on = line number | 'TAG side' | {from, to}
 *   {op:'bypass', around, kind='globeValve', blocks?:'auto'|true|false}    bypass line (+ block valves) around an in-line item
 *   {op:'replaceWithParallel', tag, count=2, standby=true}                 P-101 -> P-101A/B with common suction / discharge
 *   {op:'reconnect', tag, after|before|between:[a,b]}                      move an item into another line (old line is healed)
 *   {op:'reconnect', line, end:'from'|'to', to:'T-101 top'}                re-attach one end of a line
 *   {op:'relief', on, kind='psv', to?:'FLARE'|'ATMOSPHERE'|text, tag?, set?}  PSV on a vessel (+ discharge flag)
 *   {op:'checkFix', rule, items:[tags]}                                   run a drawing-check (PID.Lint) fix
 * Aliases: delete -> remove, move -> reconnect, insert -> insertInline, parallel -> replaceWithParallel, psv -> relief,
 * update -> set, lintFix -> checkFix.
 *
 * API
 *   PID.AIEdit.validate(ops, {doc}) -> {ok, errors, warnings, ops (normalised)}           no changes
 *   PID.AIEdit.preview(ops, {doc}) -> {ok, changes:[{i, op, ok, text, error}], errors, warnings, diff:{added, removed,
 *       modified}, after (doc JSON), box, label}                                          dry run, the drawing is restored
 *   PID.AIEdit.apply(ops, {doc, label}) -> preview result + {applied, ids}                ONE commit
 *   PID.AIEdit.highlight(result | null, {zoom, pulse}) · clearHighlight()                 overlay layer 'ai-edit'
 *   PID.AIEdit.summarize(doc) -> compact text of the drawing for Claude (tags, kinds, connections, loops, line numbers)
 *   PID.AIEdit.toolSchema() -> JSON schema of {ops, summary} for the 'edit_drawing' tool
 *   PID.AIEdit.describeOp(op) -> one-line text · OPS · ALIASES
 * Geometry ops (routing, splitting, moving) use PID.Pipes, which works on the open drawing: doc must be PID.app.doc.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const G = PID.Geom;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).trim().toUpperCase();
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const arr = v => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]);
  const clean = v => Math.round(v * 1000) / 1000;
  const appDoc = () => (PID.app && PID.app.doc) || null;
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.error('[PID.AIEdit]', e); return fb; } };

  const OPS = ['add', 'connect', 'remove', 'rename', 'set', 'insertInline', 'bypass', 'replaceWithParallel', 'reconnect', 'relief', 'checkFix'];
  const ALIASES = {
    delete: 'remove', del: 'remove', erase: 'remove', move: 'reconnect', relocate: 'reconnect', insert: 'insertInline',
    inline: 'insertInline', insertinline: 'insertInline', parallel: 'replaceWithParallel', replacewithparallel: 'replaceWithParallel',
    spare: 'replaceWithParallel', duplicate: 'replaceWithParallel', psv: 'relief', addrelief: 'relief', update: 'set',
    setprops: 'set', lintfix: 'checkFix', checkfix: 'checkFix', fix: 'checkFix', retag: 'rename', addbypass: 'bypass',
  };

  class EditError extends Error { constructor(msg) { super(msg); this.name = 'EditError'; } }
  const fail = msg => { throw new EditError(msg); };

  /* ================================================================================================================
   * Drawing helpers
   * ============================================================================================================== */

  const ltOf = t => (PID.LineTypes ? (typeof PID.LineTypes.get === 'function' ? PID.LineTypes.get(t) : PID.LineTypes[t]) : null) || { group: 'process' };
  const isSignal = p => ltOf(p.lineType).group === 'signal' && p.lineType !== 'connection' && p.lineType !== 'mechanical';
  const isProc = p => ltOf(p.lineType).group !== 'signal';
  const isMainProc = p => isProc(p) && p.lineType !== 'utility';
  const defOf = (doc, it) => safe(() => (doc.symbolDef ? doc.symbolDef(it) : PID.Symbols.get(it.symbol)), null) || { id: it.symbol, name: it.symbol, ports: [] };
  const catOf = (doc, it) => str(defOf(doc, it).category);
  const portsOf = (doc, it) => safe(() => PID.Symbols.portsWorld(it, defOf(doc, it)), []) || [];
  const procPorts = (doc, it) => portsOf(doc, it).filter(p => p.kind !== 'signal' && p.id !== 'power' && !/^shaft/.test(p.id));
  const isPass = (doc, it) => { const d = defOf(doc, it); return !!d.inline && !d.equipment && !d.instrument && procPorts(doc, it).length === 2; };
  const isInstrument = (doc, it) => !!defOf(doc, it).instrument;
  const isControlValve = (doc, it) => catOf(doc, it) === 'Actuated Valves' && portsOf(doc, it).some(p => p.id === 'sig');
  const gridOf = doc => (doc.settings && +doc.settings.gridSize) || 10;
  const snapG = (doc, v) => Math.round(v / gridOf(doc)) * gridOf(doc);
  const nameOf = (doc, it) => (it ? (it.type === 'pipe' ? (it.lineNo ? 'line ' + it.lineNo : 'a line') : it.tag || defOf(doc, it).name) : '?');
  const kindName = (doc, it) => str(defOf(doc, it).name).toLowerCase();
  const LOCAL_ITEMS = /^(valve\.(gate|globe|ball|butterfly|plug|needle|diaphragm|check|stopcheck|knifegate|manual|angle)|pipe\.(strainer|reducer|expander|flex|spool|spectacle|blind))/;
  const ISO_VALVES = /^valve\.(gate|globe|ball|butterfly|plug|needle|diaphragm|knifegate|manual|angle|stopcheck)$/;

  /** Tag lookup: exact, case-insensitive, then without hyphens/spaces ('P101' = 'P-101'). */
  function findComp(doc, tag) {
    const t = str(tag).trim();
    if (!t) return null;
    const c = doc.findByTag ? doc.findByTag(t) : null;
    if (c && c.type === 'component') return c;
    const k = up(t).replace(/[\s-]/g, '');
    return doc.components().find(x => x.tag && up(x.tag).replace(/[\s-]/g, '') === k) || null;
  }
  const lineRe = no => new RegExp('(^|[^A-Z0-9])' + up(no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^A-Z0-9])');
  /** Pipe pieces carrying a line number (exact, or the number as one part of a composed line number). */
  function pipesByLine(doc, no) {
    const n = up(no);
    if (!n) return [];
    const exact = doc.pipes().filter(p => up(p.lineNo) === n);
    if (exact.length) return exact;
    const re = lineRe(n);
    return doc.pipes().filter(p => p.lineNo && re.test(up(p.lineNo)));
  }
  function attached(doc, id, port) {
    const out = [];
    for (const p of doc.pipes()) {
      if (p.from && p.from.item === id && (!port || p.from.port === port)) out.push({ pipe: p, end: 'from' });
      if (p.to && p.to.item === id && (!port || p.to.port === port)) out.push({ pipe: p, end: 'to' });
    }
    return out;
  }
  function teesOn(doc, pipeId) {
    const out = [];
    for (const q of doc.pipes()) {
      for (const end of ['from', 'to']) {
        const c = q[end];
        if (c && c.port === 'tee' && c.item === pipeId) out.push({ pipe: q, end, pt: end === 'from' ? q.points[0] : q.points[q.points.length - 1] });
      }
    }
    return out;
  }
  /** Walk out of a component port through two-port in-line items: {steps:[{pipe, end, near}], items:[comp], end}. */
  function sideRun(doc, compId, portId) {
    const res = { steps: [], items: [], end: { kind: 'none' } };
    let list = attached(doc, compId, portId).filter(a => isProc(a.pipe));
    if (!list.length) return res;
    let cur = list[0], near = compId;
    const seen = new Set();
    for (let guard = 0; guard < 60; guard++) {
      const p = cur.pipe;
      if (seen.has(p.id)) { res.end = { kind: 'loop' }; return res; }
      seen.add(p.id);
      res.steps.push({ pipe: p, end: cur.end, near });
      const far = cur.end === 'from' ? p.to : p.from;
      if (!far) { res.end = { kind: 'free', pipe: p }; return res; }
      if (far.port === 'tee') { res.end = { kind: 'tee', pipe: p, host: far.item }; return res; }
      const c = doc.get(far.item);
      if (!c || c.type !== 'component') { res.end = { kind: 'free', pipe: p }; return res; }
      if (isPass(doc, c)) {
        res.items.push(c);
        const other = procPorts(doc, c).find(q => q.id !== far.port);
        const nx = other ? attached(doc, c.id, other.id).filter(a => a.pipe.id !== p.id && isProc(a.pipe)) : [];
        if (!nx.length) { res.end = { kind: 'dead', comp: c }; return res; }
        cur = nx[0]; near = c.id;
        continue;
      }
      res.end = { kind: 'comp', comp: c, port: far.port };
      return res;
    }
    res.end = { kind: 'loop' };
    return res;
  }
  /** The places of a walk where a branch joins that leads to an item `test` accepts, straight or through in-line items:
   *  [{i, at, comp}] (i = step, at = distance along its pipe). */
  function teeSteps(doc, steps, test) {
    const alongOf = (pts, pt) => { for (const sg of segsOf(pts)) { const d = G.distToSegment(pt, sg.a, sg.b); if (d.d < 1) return sg.base + d.t * sg.len; } return null; };
    const out = [];
    steps.forEach((s, i) => {
      for (const t of teesOn(doc, s.pipe.id)) {
        if (!isProc(t.pipe) || t.pipe.lineType === 'connection') continue;
        const o = t.pipe[t.end === 'from' ? 'to' : 'from'], c = o && o.port !== 'tee' ? doc.get(o.item) : null;
        if (!c || c.type !== 'component') continue;
        const q = isPass(doc, c) ? procPorts(doc, c).find(p => p.id !== o.port) : null, r = q ? sideRun(doc, c.id, q.id) : { items: [], end: {} };
        const hit = [c].concat(r.items, r.end.comp || []).find(test), at = hit ? alongOf(s.pipe.points, t.pt) : null;
        if (at != null) out.push({ i, at, comp: hit });
      }
    });
    return out;
  }
  const isPump = (doc, c) => /^Pumps|^Compressors/.test(catOf(doc, c));
  /** First walk step where a parallel pump's branch joins (a header tee) | null. */
  const headerStep = (doc, steps) => teeSteps(doc, steps, c => isPump(doc, c))[0] || null;
  /** A valve that can be shut (not one described as car-sealed or locked open)? shutAt = the first step behind one (all steps:
   *  there is none). */
  const SEALED = /\b(?:CSO|LO|(?:car[\s-]?)?sealed[\s-]?open|locked[\s-]?open)\b/i;
  const canShut = (doc, c) => !!c && !SEALED.test(str(c.desc)) && (ISO_VALVES.test(c.symbol) || /Actuated/.test(catOf(doc, c)));
  const shutAt = (doc, steps) => { const k = steps.findIndex((s, i) => i > 0 && canShut(doc, doc.get(s.near))); return k < 0 ? steps.length : k; };
  /** Where a line leads to ('to': with the flow, 'from': against it), through in-line items and tees:
   *  Map(item id -> the first valve on the way that can be shut | null). */
  function leadsTo(doc, pipe, dir) {
    const ends = new Map(), seen = new Set(), list = [{ pipe, valve: null }], back = dir === 'to' ? 'from' : 'to';
    while (list.length) {
      const [{ pipe: p, valve }] = list.splice(Math.max(0, list.findIndex(x => !x.valve)), 1); // the open ways first
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const go = (q, v) => { if (q && isProc(q)) list.push({ pipe: q, valve: v }); }, far = p[dir], c = far && doc.get(far.item);
      for (const t of teesOn(doc, p.id)) if (t.end === back) go(t.pipe, valve);
      if (!c) continue;
      if (far.port === 'tee') go(c, valve);
      else if (isPass(doc, c)) attached(doc, c.id).forEach(a => { if (a.end === back) go(a.pipe, valve || (canShut(doc, c) ? c.id : null)); });
      else if (!ends.has(c.id)) ends.set(c.id, valve);
    }
    return ends;
  }
  /** The equipment that each relief valve is there for: Map(relief valve id -> Map(equipment id -> {valve, down})), valve =
   *  the one between them that can be shut | null. That is what lies upstream of its inlet, and when it is open to nothing
   *  there also what the line under it goes to (down). */
  function reliefWays(doc) {
    const out = new Map(), at = (R, port) => attached(doc, R.id, port).find(a => isProc(a.pipe));
    const equipment = (line, dir) => (line ? [...leadsTo(doc, line, dir)] : []).filter(([id]) => defOf(doc, doc.get(id)).equipment).map(([id, valve]) => [id, { valve, down: dir === 'to' }]);
    for (const R of doc.components()) {
      if (!/^relief\./.test(R.symbol)) continue;
      const a = at(R, 'in'), next = isPass(doc, R) && at(R, 'out');
      // a rupture disc in a line that goes on to equipment or to a relief valve
      if (!a || (next && [...leadsTo(doc, next.pipe, 'to').keys()].some(id => defOf(doc, doc.get(id)).equipment || /^relief\./.test(doc.get(id).symbol)))) continue;
      const far = a.pipe[a.end === 'to' ? 'from' : 'to'], host = far && far.port === 'tee' ? doc.get(far.item) : null;
      const ways = new Map(equipment(a.end === 'to' ? a.pipe : host, 'from')); // drawn from the line, or from the valve
      if (![...ways.values()].some(w => !w.valve)) for (const [id, w] of equipment(host, 'to')) if (!ways.has(id)) ways.set(id, w);
      out.set(R.id, ways);
    }
    return out;
  }
  const shutOff = (doc, valve, relief, c) => `${nameOf(doc, valve)} can shut ${nameOf(doc, relief)} off from ${c.tag}. Move it behind ${nameOf(doc, relief)}, or keep it locked open.`;
  /** Is this pump / compressor side part of a parallel group (another pump's branch joins its line)? */
  function inParallelGroup(doc, tag, side) {
    const c = findComp(doc, tag);
    if (!c || !isPump(doc, c)) return false;
    const fp = sideLines(doc, c, [side === 'in' ? 'in' : 'out']);
    return !!(fp.length && headerStep(doc, sideRun(doc, c.id, fp[0].port.id).steps));
  }
  /** Ports of a component where process flow leaves ('out') or enters ('in'), from the attached pipes' direction. */
  function flowPorts(doc, c, side) {
    const out = [];
    for (const p of procPorts(doc, c)) {
      const att = attached(doc, c.id, p.id).filter(a => isProc(a.pipe));
      for (const a of att) {
        const leaving = a.end === 'from';
        if ((side === 'out') === leaving) out.push({ port: p, pipe: a.pipe, end: a.end, main: isMainProc(a.pipe) });
      }
    }
    // main process lines before utility lines; process nozzles before those of a jacket; then by port name ('out', 'discharge' first)
    const def = defOf(doc, c), rank = x => (x.main ? 0 : 2) + (/^(out|in)$/.test(x.port.id) ? 0 : 1) + PID.AutoDraw._nozzleRank(def, x.port.id, side);
    return out.sort((a, b) => rank(a) - rank(b));
  }
  /** Those connections for a command that says "outlet" or "inlet", with their side: the process first, then the lines to
   *  a vent, drain or gauge and those from a relief valve; one to a relief valve only when `relief` is set. */
  function sideLines(doc, c, sides, relief) {
    const use = (x, side) => {
      const r = sideRun(doc, c.id, x.port.id), end = r.end.comp, ids = r.items.concat(end || []).map(i => i.symbol), reliefs = ids.filter(s => /^relief\./.test(s));
      if (!reliefs.length) return ids.some(s => BRANCH.test(s)) ? 1 : 0;
      if (side === 'in' && end && /^relief\./.test(end.symbol) && r.end.port === 'out') return 0.5;
      // a rupture disc in a line that goes on to other equipment does not make it a relief line
      return end && defOf(doc, end).equipment && reliefs.every(s => s === 'relief.rupture') && (side === 'in' || x.port.dir !== 'N' || isPump(doc, c)) ? 0 : 2;
    };
    return sides.flatMap(side => flowPorts(doc, c, side).map(x => Object.assign({ side, use: use(x, side) }, x)))
      .filter(x => relief || x.use < 2).sort((a, b) => a.use - b.use || b.main - a.main);
  }
  /** 'P-101 discharge' / 'T-101 outlet' / {tag, side} -> {comp, side:'in'|'out'|null} | null. */
  function parseSideRef(doc, ref) {
    let tag = '', side = null;
    if (isObj(ref)) { tag = str(ref.tag || ref.ref || ref.on); side = str(ref.side || ref.port); }
    else {
      const m = /^\s*(.+?)\s+(discharge|outlet|out|delivery|downstream|suction|inlet|in|upstream|feed|top|bottom|overhead)\s*(?:side|line|nozzle)?\s*$/i.exec(str(ref));
      if (m) { tag = m[1]; side = m[2]; } else tag = str(ref);
    }
    const c = findComp(doc, tag);
    if (!c) return null;
    const s = /^(discharge|outlet|out|delivery|downstream|top|overhead)$/i.test(side) ? 'out' : /^(suction|inlet|in|upstream|feed|bottom)$/i.test(side) ? 'in' : null;
    return { comp: c, side: s, word: side ? side.toLowerCase() : '' };
  }
  /** Straight stretches of a polyline: [{i, a, b, axis, len, base}] (base = length before the segment). */
  function segsOf(points) {
    const out = [];
    let acc = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      const len = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
      const axis = Math.abs(a[1] - b[1]) < 0.5 ? 'h' : Math.abs(a[0] - b[0]) < 0.5 ? 'v' : null;
      out.push({ i, a, b, axis, len, base: acc });
      acc += len;
    }
    return out;
  }
  const lenOf = pts => segsOf(pts).reduce((s, x) => s + x.len, 0);
  const at = (s, t) => [s.a[0] + (s.b[0] - s.a[0]) * (s.len ? t / s.len : 0), s.a[1] + (s.b[1] - s.a[1]) * (s.len ? t / s.len : 0)];
  function portSpan(def) {
    if (!def || !def.ports || def.ports.length < 2) return 40;
    return Math.hypot(def.ports[1].x - def.ports[0].x, def.ports[1].y - def.ports[0].y);
  }
  function compBoxes(doc, exclude) {
    const ex = new Set(exclude || []);
    const out = [];
    for (const c of doc.components()) {
      if (ex.has(c.id)) continue;
      const b = safe(() => PID.Symbols.bboxWorld(c, defOf(doc, c)), null);
      if (b) out.push({ id: c.id, box: b });
    }
    return out;
  }
  const segBox = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
  const hitBox = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  /** Free spots for an in-line symbol on a pipe: [{seg, s, l, h}] (l..h = allowed centre range along the segment). */
  function spotsOn(doc, pipe, symbolId) {
    const def = PID.Symbols.get(symbolId);
    const half = portSpan(def) / 2;
    const tees = teesOn(doc, pipe.id).map(t => t.pt);
    const ends = [pipe.from, pipe.to].filter(Boolean).map(c => c.item);
    const boxes = compBoxes(doc, ends);
    const out = [];
    for (const s of segsOf(pipe.points)) {
      if (!s.axis || s.len < 2 * half + 16) continue;
      const blocked = [];
      for (const t of tees) {
        const d = G.distToSegment(t, s.a, s.b);
        if (d.d < 1) { const c = d.t * s.len; blocked.push([c - half - 12, c + half + 12]); }
      }
      // keep clear of the segment's own end points when they are bends or ports
      let lo = half + 8, hi = s.len - half - 8;
      for (const bx of boxes) {
        const b = G.expandBox(bx.box, 3);
        const sb = segBox(s.a, s.b);
        if (!hitBox(G.expandBox(sb, 0.5), b)) continue;
        const ax = s.axis === 'h' ? 0 : 1;
        const dirSign = Math.sign(s.b[ax] - s.a[ax]) || 1;
        const p1 = ((ax === 0 ? b.x : b.y) - s.a[ax]) * dirSign, p2 = ((ax === 0 ? b.x + b.w : b.y + b.h) - s.a[ax]) * dirSign;
        blocked.push([Math.min(p1, p2) - half - 4, Math.max(p1, p2) + half + 4]);
      }
      blocked.sort((x, y) => x[0] - y[0]);
      let start = lo;
      for (const [b0, b1] of blocked) {
        if (b0 > start && Math.min(b0, hi) >= start) out.push({ seg: s, l: start, h: Math.min(b0, hi) });
        start = Math.max(start, b1);
        if (start > hi) break;
      }
      if (start <= hi) out.push({ seg: s, l: start, h: hi });
    }
    return out.filter(x => x.h >= x.l);
  }
  /** Insert an in-line symbol on a pipe near a preferred along-length position (number | 'start' | 'end' | 'middle').
   *  Returns {comp, pipe1, pipe2} | null. No commit. */
  function insertOn(doc, pipeId, symbolId, pref, extra) {
    const pipe = doc.get(pipeId);
    if (!pipe || !PID.Pipes || !PID.Pipes.insertInline) return null;
    const spots = spotsOn(doc, pipe, symbolId);
    if (!spots.length) return null;
    const total = lenOf(pipe.points);
    const half = portSpan(PID.Symbols.get(symbolId)) / 2;
    const gap = (extra && extra.gap) || 24;
    const T = typeof pref === 'number' ? pref : pref === 'start' ? half + gap : pref === 'end' ? total - half - gap : total / 2;
    const cands = spots.map(sp => {
      const c = Math.max(sp.l, Math.min(sp.h, T - sp.seg.base));
      return { sp, c, d: Math.abs(sp.seg.base + c - T) };
    }).sort((a, b) => a.d - b.d);
    const lim = extra && extra.before;
    for (const k of cands) {
      if (lim) {
        // stay on the near side of a point on this pipe (e.g. before a parallel pump's header tee)
        const a = k.sp.seg.base + k.c;
        if (lim.fromStart ? a > lim.at - half - 12 : a < lim.at + half + 12) continue;
      }
      const pt = at(k.sp.seg, k.c);
      const over = Object.assign({}, (extra && extra.overrides) || {});
      const comp = doc.addNew(PID.Model.component(symbolId, pt[0], pt[1], over));
      const res = PID.Pipes.insertInline(comp.id, { pipeId, seg: k.sp.seg.i, x: pt[0], y: pt[1] });
      if (res) { oneLabel(doc, res); return { comp: doc.get(comp.id), pipe1: res.pipe1, pipe2: res.pipe2 }; }
      doc.remove([comp.id]);
    }
    return null;
  }
  function oneLabel(doc, res) {
    const a = doc.get(res.pipe1), b = doc.get(res.pipe2);
    if (!a || !b || a.showLabel === false || b.showLabel === false || !(a.lineNo || b.lineNo)) return;
    const short = lenOf(a.points) >= lenOf(b.points) ? b : a;
    doc.update(short.id, { showLabel: false });
  }
  /** Insert several symbols on a pipe in flow order, from its start ('start') or towards its end ('end'). */
  function insertSeries(doc, pipeId, symbols, from, warn) {
    const done = [];
    let cur = pipeId;
    const list = from === 'end' ? symbols.slice().reverse() : symbols.slice();
    for (const s of list) {
      const r = insertOn(doc, cur, s.symbol, from === 'end' ? 'end' : 'start', { gap: 22, overrides: s.overrides });
      if (!r) { if (warn) warn(`No room for a ${str((PID.Symbols.get(s.symbol) || {}).name).toLowerCase()} on the new branch.`); continue; }
      done.push(r.comp);
      cur = from === 'end' ? r.pipe1 : r.pipe2;
    }
    return from === 'end' ? done.reverse() : done;
  }
  /** Non-equipment items that hang only on a component (connectors, gauges, relief valves, tapped bubbles). */
  function satellites(doc, id) {
    const out = [];
    for (const p of doc.connectedPipes(id)) {
      const o = p.from && p.from.item === id ? p.to : p.from;
      if (!o || o.port === 'tee') continue;
      const c = doc.get(o.item);
      if (!c || c.type !== 'component' || out.indexOf(c.id) >= 0) continue;
      if (defOf(doc, c).equipment) continue;
      const only = doc.connectedPipes(c.id).every(q => { const e = q.from && q.from.item === c.id ? q.to : q.from; return !e || e.item === id || (e.port === 'tee' && q.lineType === 'connection' && false); });
      if (only) out.push(c.id);
    }
    return out;
  }
  function frameOf(doc) {
    const L = safe(() => (PID.Sheet && PID.Sheet.layout ? PID.Sheet.layout(doc) : null), null);
    return L && L.frame ? L : null;
  }
  /** Is a box free of components (except `except`), pipes (except `exceptPipes`) and inside the frame? -> score (0 = clear) */
  function boxScore(doc, box, except, exceptPipes) {
    let n = 0;
    const L = frameOf(doc);
    if (L) {
      const f = L.frame;
      if (box.x < f.x || box.y < f.y || box.x + box.w > f.x + f.w || box.y + box.h > f.y + f.h) n += 50;
      for (const k of ['titleBlock', 'revisions', 'legend', 'header']) if (L[k] && hitBox(box, L[k])) n += 20;
    }
    for (const b of compBoxes(doc, except)) if (hitBox(box, G.expandBox(b.box, 12))) n += 10;
    const exP = new Set(exceptPipes || []);
    for (const p of doc.pipes()) {
      if (exP.has(p.id)) continue;
      for (const s of segsOf(p.points)) if (hitBox(box, G.expandBox(segBox(s.a, s.b), 6))) { n += 3; break; }
    }
    return n;
  }
  const dirToward = (from, to, axis) => (axis === 'h' ? (to[1] >= from[1] ? 'S' : 'N') : (to[0] >= from[0] ? 'E' : 'W'));
  const xy = p => (Array.isArray(p) ? { x: p[0], y: p[1] } : p);
  function route(doc, a, aDir, b, bDir, opts) {
    const o = Object.assign({ grid: gridOf(doc), stub: 20 }, opts || {});
    if (PID.Route && PID.Route.ortho) return PID.Route.ortho(xy(a), aDir, xy(b), bDir, o).map(p => [clean(p[0]), clean(p[1])]);
    return [[a.x !== undefined ? a.x : a[0], a.y !== undefined ? a.y : a[1]], [b.x !== undefined ? b.x : b[0], b.y !== undefined ? b.y : b[1]]];
  }
  function simplify(pts) {
    const out = [];
    for (const p of pts) {
      const q = [clean(p[0]), clean(p[1])];
      const l = out[out.length - 1];
      if (l && Math.abs(l[0] - q[0]) < 0.01 && Math.abs(l[1] - q[1]) < 0.01) continue;
      out.push(q);
    }
    for (let i = out.length - 2; i >= 1; i--) {
      const a = out[i - 1], b = out[i], c = out[i + 1];
      if ((Math.abs(a[0] - b[0]) < 0.01 && Math.abs(b[0] - c[0]) < 0.01) || (Math.abs(a[1] - b[1]) < 0.01 && Math.abs(b[1] - c[1]) < 0.01)) out.splice(i, 1);
    }
    return out;
  }
  function normSize(v) {
    const s = str(v).trim().replace(/[”″]/g, '"');
    let m = /^(\d+(?:\.\d+)?|\d+\s*\/\s*\d+|\d+\s+\d+\/\d+)\s*(?:"|''|in\.?|inch|inches)$/i.exec(s);
    if (m) return m[1].replace(/\s*\/\s*/, '/') + '"';
    m = /^dn\s*(\d+)$/i.exec(s);
    if (m) return 'DN' + m[1];
    m = /^(\d+)\s*mm$/i.exec(s);
    if (m) return 'DN' + m[1];
    if (/^\d+(\.\d+)?$/.test(s)) return s + '"';
    return s;
  }
  function resolveSym(kind) {
    const AD = PID.AutoDraw;
    const k = str(kind).trim();
    if (!k) return null;
    if (PID.Symbols.get(k)) return k;
    return AD && AD.resolveSymbol ? AD.resolveSymbol(k) : null;
  }

  /* ================================================================================================================
   * Normalisation + validation (no changes)
   * ============================================================================================================== */

  function normOp(raw) {
    if (!isObj(raw)) return null;
    const o = PID.clone(raw);
    let name = str(o.op || o.type || o.action).trim();
    const key = name.replace(/[\s_-]+/g, '').toLowerCase();
    if (ALIASES[key]) name = ALIASES[key];
    else { const hit = OPS.find(x => x.toLowerCase() === key); if (hit) name = hit; }
    o.op = name;
    if (o.op === 'add' && !o.topology) {
      const t = {};
      for (const k of ['equipment', 'lines', 'instruments', 'offPage', 'edits', 'notes', 'title']) if (o[k] !== undefined) { t[k] = o[k]; delete o[k]; }
      o.topology = t;
    }
    if (o.op === 'add' && isObj(o.topology)) for (const k of ['equipment', 'lines', 'instruments']) if (!Array.isArray(o.topology[k])) o.topology[k] = [];
    if (o.op === 'set' && !isObj(o.props)) {
      const p = {};
      for (const k of Object.keys(o)) if (!/^(op|tag|lineNo|line|ref|props)$/.test(k)) { p[k] = o[k]; delete o[k]; }
      o.props = p;
    }
    if ((o.op === 'remove' || o.op === 'rename' || o.op === 'set') && !o.tag && !o.lineNo && o.ref) { o.tag = o.ref; delete o.ref; }
    if ((o.op === 'rename' || o.op === 'set' || o.op === 'remove') && !o.lineNo && o.line && typeof o.line === 'string') { o.lineNo = o.line; delete o.line; }
    if (o.op === 'bypass' && !o.around) o.around = o.tag || o.on;
    if (o.op === 'replaceWithParallel' && !o.tag) o.tag = o.on || o.ref;
    if (o.op === 'relief' && !o.on) o.on = o.tag || o.ref;
    if (o.op === 'insertInline' && !o.kind && o.item) o.kind = o.item;
    if (o.op === 'rename' && !o.to) o.to = o.newTag || o.new || o.name;
    return o;
  }

  /** Check ops against the drawing (tags exist, kinds resolve) in order: renames / removals / additions carry forward. */
  function validate(ops, opts) {
    opts = opts || {};
    const doc = opts.doc || appDoc();
    const errors = [], warnings = [], out = [];
    if (!doc) return { ok: false, errors: ['No drawing is open.'], warnings, ops: [] };
    const list = arr(ops);
    if (!list.length) return { ok: false, errors: ['There are no changes to make.'], warnings, ops: [] };
    // virtual tag set
    const tags = new Map();
    for (const c of doc.components()) if (c.tag) tags.set(up(c.tag).replace(/[\s-]/g, ''), c);
    const lineNos = new Set(doc.pipes().map(p => up(p.lineNo)).filter(Boolean));
    const K = t => up(t).replace(/[\s-]/g, '');
    const has = t => tags.has(K(t));
    const hasLine = no => lineNos.has(up(no)) || pipesByLine(doc, no).length > 0;
    // what an item is put on: "TAG", "TAG side", a line number or {from, to}
    const checkOn = (on, err) => {
      if (isObj(on) && on.from && on.to) { for (const k of ['from', 'to']) if (!has(refTag(on[k]))) err(`${refTag(on[k])} is not on the drawing.`); }
      else if (!has(refTag(on)) && !hasLine(isObj(on) ? on.lineNo || on.line : on)) err(`${isObj(on) ? JSON.stringify(on) : on} is not a tag or line number on the drawing.`);
    };
    const take = (t, err) => { if (!str(t)) return; if (has(t)) err(`${str(t)} is already used on the drawing.`); else tags.set(K(t), { tag: str(t) }); };
    const takeAll = (list, err) => arr(list).forEach(x => { if (isObj(x)) take(x.tag, err); });
    const refTag = r => (isObj(r) ? str(r.ref || r.tag) : str(r).replace(/\s+(discharge|outlet|out|delivery|downstream|suction|inlet|in|upstream|feed|top|bottom|overhead)(\s+(side|line|nozzle))?\s*$/i, '')).trim();
    list.forEach((raw, i) => {
      const o = normOp(raw);
      const where = `Change ${i + 1}`;
      const err = m => errors.push(`${where} (${o && o.op ? o.op : 'unknown'}): ${m}`);
      if (!o) { errors.push(`${where}: not an operation object.`); return; }
      out.push(o);
      if (OPS.indexOf(o.op) < 0) { err(`unknown operation "${str(raw.op)}". Use one of: ${OPS.join(', ')}.`); return; }
      switch (o.op) {
        case 'add': {
          const AD = PID.AutoDraw;
          if (!AD) { err('the auto-draw engine is not loaded.'); break; }
          const v = safe(() => AD.validate(o.topology, { existingDoc: doc }), null);
          if (v && !v.ok) v.errors.forEach(e => err(e));
          for (const e of arr(o.topology && o.topology.equipment)) if (e && e.ref) { if (has(e.ref)) err(`${e.ref} is already on the drawing.`); else tags.set(K(e.ref), { tag: e.ref }); }
          for (const L of arr(o.topology && o.topology.lines).concat(arr(o.topology && o.topology.edits))) if (isObj(L)) takeAll(L.inline, err);
          break;
        }
        case 'connect':
          for (const k of ['from', 'to']) if (!o[k]) err(`"${k}" is missing.`); else if (!has(refTag(o[k]))) err(`${refTag(o[k])} is not on the drawing.`);
          takeAll(o.inline, err);
          break;
        case 'remove':
          if (o.tag) { if (!has(o.tag)) err(`${o.tag} is not on the drawing.`); else tags.delete(K(o.tag)); }
          else if (o.lineNo) { if (!hasLine(o.lineNo)) err(`line ${o.lineNo} is not on the drawing.`); }
          else err('name the tag or line number to delete.');
          break;
        case 'rename':
          if (!o.to) { err('the new name ("to") is missing.'); break; }
          if (o.tag) {
            if (!has(o.tag)) err(`${o.tag} is not on the drawing.`);
            else if (has(o.to) && K(o.to) !== K(o.tag)) err(`${o.to} is already used on the drawing.`);
            else { const c = tags.get(K(o.tag)); tags.delete(K(o.tag)); tags.set(K(o.to), c); }
          } else if (o.lineNo) { if (!hasLine(o.lineNo)) err(`line ${o.lineNo} is not on the drawing.`); else lineNos.add(up(o.to)); }
          else err('name the tag or line number to rename.');
          break;
        case 'set':
          if (o.tag) { if (!has(o.tag)) { if (hasLine(o.tag)) { o.lineNo = o.tag; delete o.tag; } else err(`${o.tag} is not on the drawing.`); } }
          else if (o.lineNo) { if (!hasLine(o.lineNo)) err(`line ${o.lineNo} is not on the drawing.`); }
          else err('name the tag or line number to change.');
          if (!Object.keys(o.props || {}).length) err('no properties to set.');
          break;
        case 'insertInline': {
          const sym = resolveSym(o.kind);
          const def = sym && PID.Symbols.get(sym);
          if (!def) { err(`unknown item kind "${str(o.kind)}".`); break; }
          if (!def.inline && !BRANCH.test(sym)) err(`a ${def.name.toLowerCase()} cannot be put into a line.`);
          const on = o.on || (o.from && o.to ? { from: o.from, to: o.to } : null);
          if (!on) { err('"on" is missing (a line number, "P-101 discharge" or {from, to}).'); break; }
          checkOn(on, err);
          take(o.tag, err);
          break;
        }
        case 'bypass': {
          if (!o.around) { err('"around" is missing.'); break; }
          if (!has(o.around)) { err(`${o.around} is not on the drawing.`); break; }
          const c = findComp(doc, o.around);
          if (c && !isPass(doc, c)) err(`${o.around} is not an in-line item; a bypass goes around a valve or another in-line item.`);
          const sym = resolveSym(o.kind || 'globeValve');
          if (!sym || !(PID.Symbols.get(sym) || {}).inline) err(`unknown bypass valve kind "${str(o.kind)}".`);
          break;
        }
        case 'replaceWithParallel': {
          if (!o.tag) { err('"tag" is missing.'); break; }
          if (!has(o.tag)) { err(`${o.tag} is not on the drawing.`); break; }
          const n = Math.round(+o.count || 2);
          if (n < 2 || n > 4) err('count must be 2 to 4.');
          const base = up(o.tag).replace(/(\d)[A-Z]$/, '$1');
          for (let k = 0; k < n; k++) { const t = base + String.fromCharCode(65 + k); if (has(t) && K(t) !== K(o.tag)) err(`${t} is already used on the drawing.`); }
          const c = tags.get(K(o.tag));
          tags.delete(K(o.tag));
          for (let k = 0; k < n; k++) tags.set(K(base + String.fromCharCode(65 + k)), c);
          break;
        }
        case 'reconnect':
          if (o.tag) {
            if (!has(o.tag)) err(`${o.tag} is not on the drawing.`);
            const tgt = o.after || o.before || o.between;
            if (!tgt && !o.line && !o.lineNo) err('say where to move it ("after", "before" or "between").');
            for (const t of arr(o.between || o.after || o.before)) if (t && !has(refTag(t))) err(`${refTag(t)} is not on the drawing.`);
          } else if (o.line || o.lineNo) {
            const L = o.line || o.lineNo;
            if (typeof L === 'string' && !hasLine(L)) err(`line ${L} is not on the drawing.`);
            if (isObj(L) && (!has(refTag(L.from)) || !has(refTag(L.to)))) err('the line\'s from / to are not on the drawing.');
            if (!o.to) err('"to" (the new end) is missing.'); else if (!has(refTag(o.to))) err(`${refTag(o.to)} is not on the drawing.`);
          } else err('"tag" (the item to move) is missing.');
          break;
        case 'relief':
          if (!o.on) { err('"on" is missing.'); break; }
          checkOn(o.on, err);
          take(o.tag, err);
          break;
        case 'checkFix':
          if (!PID.Lint || !PID.Lint.RULES) { err('the drawing check is not loaded.'); break; }
          if (!PID.Lint.RULES.some(r => r.id === o.rule)) err(`unknown check rule "${str(o.rule)}".`);
          break;
        default: break;
      }
    });
    return { ok: !errors.length, errors, warnings, ops: out };
  }

  /* ================================================================================================================
   * Op handlers (mutate the doc, never commit). Each returns {text, ids?, focus?}.
   * ============================================================================================================== */

  const H = {};

  function needLive(doc) {
    if (doc !== appDoc()) fail('this change needs the drawing that is open in the editor.');
    if (!PID.Pipes || !PID.Pipes.insertInline) fail('the pipe tools are not loaded.');
  }
  function comp(doc, tag, what) {
    const c = findComp(doc, tag);
    if (!c) fail(`${tag || what || 'The item'} is not on the drawing.`);
    return c;
  }

  /* ---------- add / connect (PID.AutoDraw in append mode) ---------- */

  function layoutAppend(doc, topo, ctx) {
    const AD = PID.AutoDraw;
    if (!AD) fail('the auto-draw engine is not loaded.');
    const res = AD.layout(topo, { mode: 'append', existingDoc: doc });
    if (!res || !res.ok) {
      const why = (res && res.errors) || ['could not lay it out'];
      fail((/^Nothing to draw/.test(why[0]) && res.warnings.length ? res.warnings : why).join(' '));
    }
    if (res.sheet) doc.setSheet(res.sheet);
    const added = doc.add(PID.clone(res.items)) || [];
    if (res.updates && res.updates.length) doc.updateMany(res.updates);
    for (const w of res.warnings || []) ctx.warnings.push(w);
    return { res, added };
  }
  H.add = (doc, o, ctx) => {
    // a relief valve among the edits: H.relief knows which piece of the line nothing can shut off
    const symOf = x => str(resolveSym(isObj(x) ? x.kind || x.type || x.symbol : x)), reliefs = [];
    const edits = arr(o.topology && o.topology.edits).map(E => {
      if (!isObj(E) || E.pipes) return E;
      const own = arr(E.inline).filter(x => /^relief\./.test(symOf(x)));
      for (const x of own) reliefs.push({ on: E.side ? `${E.on} ${E.side === 'in' ? 'inlet' : 'outlet'}` : E.on, kind: symOf(x), tag: x.tag, props: x.props });
      return Object.assign({}, E, { inline: arr(E.inline).filter(x => !own.includes(x)) });
    }).filter(E => !isObj(E) || arr(E.inline).length);
    if (!reliefs.length) return addTopology(doc, o.topology, ctx);
    const parts = reliefs.map(r => H.relief(doc, r, ctx)), t = Object.assign({}, o.topology, { edits });
    if (['equipment', 'lines', 'instruments', 'offPage', 'edits'].some(k => arr(t[k]).length)) parts.push(addTopology(doc, t, ctx));
    return { text: parts.map(p => p.text).join('; '), kind: 'add', focus: parts.flatMap(p => p.focus || []) };
  };
  function addTopology(doc, topology, ctx) {
    const n = ctx.warnings.length, { res, added } = layoutAppend(doc, topology, ctx);
    if (!added.length) fail(ctx.warnings.splice(n).join(' ') || 'there is nothing to add.');
    const tagged = added.filter(i => i.type === 'component' && i.tag).map(i => i.tag);
    const r = res.report || {};
    const what = [];
    if (r.equipment) what.push(`${r.equipment} equipment`);
    if (r.instruments) what.push(`${r.instruments} instrument${r.instruments === 1 ? '' : 's'}`);
    if (r.inline) what.push(`${r.inline} in-line item${r.inline === 1 ? '' : 's'}`);
    if (r.lines) what.push(`${r.lines} line${r.lines === 1 ? '' : 's'}`);
    const onLines = added.filter(i => i.type === 'component' && BRANCH.test(i.symbol) && !defOf(doc, i).inline).map(i => kindName(doc, i));
    for (const k of new Set(onLines)) { const n = onLines.filter(x => x === k).length; what.push(`${n} ${k}${n === 1 ? '' : 's'}`); }
    const list = tagged.slice(0, 6).join(', ') + (tagged.length > 6 ? ` +${tagged.length - 6}` : '');
    return { text: `Add ${what.join(', ') || 'items'}${list ? ': ' + list : ''}`, kind: 'add' };
  }
  /** The side of an item whose line leads to another one through a tee (a pump on a common header): 'TAG outlet' | ''. */
  function joinedAt(doc, from, to) {
    const a = parseSideRef(doc, from), b = parseSideRef(doc, to);
    if (!a || !b || a.side === 'in' || (a.word && !a.side) || pathBetween(doc, a.comp, b.comp) || pathBetween(doc, b.comp, a.comp)) return '';
    const at = connectionAt(doc, a, true);
    return at && leadsTo(doc, at.pipe, 'to').has(b.comp.id) ? `${a.comp.tag} outlet` : '';
  }
  /** Is there a line between two items already, also through tees? */
  function isConnected(doc, from, to) {
    const a = parseSideRef(doc, from), b = parseSideRef(doc, to);
    return !!a && !!b && !!(pathBetween(doc, a.comp, b.comp) || pathBetween(doc, b.comp, a.comp) || joinedAt(doc, from, to));
  }
  H.connect = (doc, o, ctx) => {
    const nm = r => (isObj(r) ? `${r.ref}${r.port ? ' ' + r.port : ''}` : str(r)), kindOf = x => str(isObj(x) ? x.kind || x.type || x.symbol : x);
    const list = arr(o.inline), on = joinedAt(doc, o.from, o.to), n = ctx.warnings.length;
    if (on && !list.length) fail(`${nm(o.from)} and ${nm(o.to)} are already connected.`);
    if (on) {
      const done = list.map(x => H.insertInline(doc, { on, kind: kindOf(x), tag: x.tag, props: x.props }, ctx));
      return { text: done.map(r => r.text).join('; '), kind: 'add', focus: done.flatMap(r => r.focus) };
    }
    const L = { from: o.from, to: o.to };
    for (const k of ['inline', 'lineType', 'fluid', 'size', 'lineNo']) if (o[k] !== undefined) L[k] = k === 'size' ? normSize(o[k]) : o[k];
    const { res, added } = layoutAppend(doc, { equipment: [], lines: [L], instruments: [] }, ctx), drawn = !res.report || res.report.lines;
    if (!drawn && !added.length) fail(ctx.warnings.splice(n).join(' '));
    // the items that found a place
    const got = added.map(i => i.symbol), items = list.map(x => resolveSym(kindOf(x))).filter(k => { const i = got.indexOf(k); return i >= 0 && got.splice(i, 1); }).map(k => PID.Symbols.get(k).name).join(', ');
    // connected already: the items went onto that line
    return { text: `${drawn ? 'New' : 'On the'} line ${nm(o.from)} → ${nm(o.to)}${items ? (drawn ? ' with ' : ': ') + items : ''}`, kind: 'add' };
  };

  /* ---------- remove ---------- */

  /** Join the line into and the line out of a component into one pipe (the component is about to go). */
  function bridge(doc, c, inA, outA) {
    const pin = inA.pipe, pout = outA.pipe;
    const inPts = inA.end === 'to' ? pin.points.slice() : pin.points.slice().reverse();      // far -> c
    const outPts = outA.end === 'from' ? pout.points.slice() : pout.points.slice().reverse(); // c -> far
    const farIn = inA.end === 'to' ? pin.from : pin.to;
    const farOut = outA.end === 'from' ? pout.to : pout.from;
    const A = inPts[inPts.length - 1], B = outPts[0];
    const mid = [];
    if (Math.abs(A[0] - B[0]) > 0.5 && Math.abs(A[1] - B[1]) > 0.5) {
      const prev = inPts[inPts.length - 2] || A;
      const horiz = Math.abs(prev[1] - A[1]) < 0.5;
      mid.push(horiz ? [B[0], A[1]] : [A[0], B[1]]);
    }
    const pts = simplify(inPts.concat(mid, outPts));
    const arrow = (pin.arrow === 'end' || pout.arrow === 'end' || pin.arrow === 'start' || pout.arrow === 'start') ? 'end' : (pin.arrow || 'none');
    // tees on the outlet piece move to the joined pipe
    for (const t of teesOn(doc, pout.id)) doc.update(t.pipe.id, { [t.end]: { item: pin.id, port: 'tee' } });
    doc.update(pin.id, { points: pts, from: farIn ? { item: farIn.item, port: farIn.port } : null, to: farOut ? { item: farOut.item, port: farOut.port } : null, arrow, labelPos: null, showLabel: pin.showLabel !== false || pout.showLabel !== false });
    return pout.id;
  }
  /** The process line into and out of a component (utility and signal lines aside): {ins, outs}. */
  function processThrough(doc, c, ignore) {
    const ign = new Set(ignore || []);
    const ins = [], outs = [];
    for (const a of attached(doc, c.id)) {
      if (!isMainProc(a.pipe)) continue;
      const other = a.end === 'from' ? a.pipe.to : a.pipe.from;
      if (other && ign.has(other.item)) continue;
      (a.end === 'to' ? ins : outs).push(a);
    }
    return { ins, outs };
  }
  H.remove = (doc, o, ctx) => {
    if (o.lineNo && !o.tag) {
      const pieces = pipesByLine(doc, o.lineNo);
      if (!pieces.length) fail(`line ${o.lineNo} is not on the drawing.`);
      const ids = new Set(pieces.map(p => p.id));
      const items = [];
      for (const p of pieces) for (const e of [p.from, p.to]) {
        if (!e || e.port === 'tee') continue;
        const c = doc.get(e.item);
        if (c && c.type === 'component' && isPass(doc, c) && doc.connectedPipes(c.id).filter(isProc).every(q => ids.has(q.id))) items.push(c.id);
      }
      const uniq = Array.from(new Set(items));
      for (const id of uniq) for (const q of doc.connectedPipes(id)) if (isSignal(q)) ids.add(q.id);
      doc.remove(Array.from(ids).concat(uniq));
      return { text: `Delete line ${o.lineNo} (${pieces.length} piece${pieces.length === 1 ? '' : 's'}${uniq.length ? ', ' + uniq.length + ' in-line item' + (uniq.length === 1 ? '' : 's') : ''})`, kind: 'remove' };
    }
    const c = comp(doc, o.tag);
    const nm = `${c.tag} (${kindName(doc, c)})`;
    if (PID.isLocked(c, doc)) fail(`${c.tag} is locked. Unlock it or its layer first.`);
    const sig = doc.connectedPipes(c.id).filter(p => isSignal(p) || p.lineType === 'connection').map(p => p.id);
    if (isInstrument(doc, c)) {
      doc.remove(sig.concat([c.id]));
      return { text: `Delete ${nm}${sig.length ? ' and its ' + sig.length + ' signal / connection line' + (sig.length === 1 ? '' : 's') : ''}`, kind: 'remove' };
    }
    if (isPass(doc, c)) {
      const joined = PID.Pipes && PID.Pipes.beforeDelete && doc === appDoc() ? PID.Pipes.beforeDelete([c.id], { quiet: true }) : [];
      doc.remove(sig.filter(id => doc.get(id)).concat([c.id]));
      return { text: `Delete ${nm}; ${joined.length ? 'the line is joined again' : 'its line ends are open'}`, kind: 'remove' };
    }
    let sats = satellites(doc, c.id);
    // a feed / product connector at the end of the main line stays: the line is joined to it instead
    const through = processThrough(doc, c, []);
    if (through.ins.length === 1 && through.outs.length === 1) {
      const keep = [through.ins[0], through.outs[0]].map(a => { const e = a.end === 'from' ? a.pipe.to : a.pipe.from; return e && e.item; })
        .filter(id => id && sats.indexOf(id) >= 0 && /^conn\.(offpage|flag|continuation)/.test(str((doc.get(id) || {}).symbol)));
      if (keep.length) sats = sats.filter(id => keep.indexOf(id) < 0);
    }
    const satSet = new Set(sats);
    const { ins, outs } = processThrough(doc, c, sats);
    const gone = new Set([c.id].concat(sats));
    let joined = false;
    if (ins.length === 1 && outs.length === 1 && o.bridge !== false && ins[0].pipe.id !== outs[0].pipe.id) {
      const removed = bridge(doc, c, ins[0], outs[0]);
      gone.add(removed);
      joined = true;
    }
    // lines to the component and to its satellites go with it; other lines keep their far end
    const dropped = [];
    for (const p of doc.pipes()) {
      if (gone.has(p.id)) continue;
      const ends = [p.from, p.to].filter(e => e && e.port !== 'tee');
      const touches = ends.some(e => gone.has(e.item));
      if (!touches) continue;
      const others = ends.filter(e => !gone.has(e.item));
      if (!others.length || isSignal(p) || p.lineType === 'connection' || ends.every(e => satSet.has(e.item) || e.item === c.id)) { gone.add(p.id); continue; }
      dropped.push(p);
    }
    const loose = [];
    for (const p of dropped) {
      // keep the line, its end at the removed equipment becomes open
      const far = [p.from, p.to].find(e => e && !gone.has(e.item));
      const it = far && doc.get(far.item);
      if (it) loose.push(nameOf(doc, it));
    }
    const orphanInst = [];
    for (const p of doc.connectedPipes(c.id)) {
      if (p.lineType !== 'connection') continue;
      const o2 = p.from && p.from.item === c.id ? p.to : p.from;
      const inst = o2 && doc.get(o2.item);
      if (inst && isInstrument(doc, inst) && !gone.has(inst.id)) orphanInst.push(inst.tag || 'an instrument');
    }
    doc.remove(Array.from(gone));
    const extra = [];
    if (sats.length) extra.push(`${sats.length} attached item${sats.length === 1 ? '' : 's'} (connectors, gauges, relief)`);
    if (joined) extra.push('its inlet and outlet lines are joined');
    if (loose.length) ctx.warnings.push(`After deleting ${c.tag}, lines from ${Array.from(new Set(loose)).join(', ')} end open.`);
    if (orphanInst.length) ctx.warnings.push(`${orphanInst.join(', ')} measured ${c.tag} and ${orphanInst.length === 1 ? 'is' : 'are'} no longer connected to the process.`);
    return { text: `Delete ${nm}${extra.length ? ' with ' + extra.join('; ') : ''}`, kind: 'remove' };
  };

  /* ---------- rename / set ---------- */

  H.rename = (doc, o) => {
    if (o.lineNo && !o.tag) {
      const pieces = pipesByLine(doc, o.lineNo);
      if (!pieces.length) fail(`line ${o.lineNo} is not on the drawing.`);
      const re = lineRe(o.lineNo);
      doc.updateMany(pieces.map(p => ({ id: p.id, patch: { lineNo: up(p.lineNo) === up(o.lineNo) ? str(o.to).trim() : str(p.lineNo).replace(new RegExp(up(o.lineNo).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), str(o.to).trim()) } })));
      void re;
      return { text: `Line ${o.lineNo} → ${o.to}`, kind: 'modify', focus: pieces.map(p => p.id) };
    }
    const c = comp(doc, o.tag);
    const to = up(o.to);
    const other = findComp(doc, to);
    if (other && other.id !== c.id) fail(`${to} is already used on the drawing.`);
    const from = c.tag;
    doc.update(c.id, { tag: to });
    return { text: `Rename ${from} → ${doc.get(c.id).tag}`, kind: 'modify', focus: [c.id] };
  };

  const COMP_TOP = { desc: 'desc', description: 'desc', service: 'desc', name: 'desc', showtag: 'showTag', showdesc: 'showDesc', labelpos: 'labelPos', color: 'color', locked: 'locked' };
  const PROP_ALIAS = { failposition: 'fail', failsafe: 'fail', fail: 'fail', setpressure: 'setp', set: 'setp', setp: 'setp', setpoint: 'setp', location: 'loc', loc: 'loc', function: 'fn', fn: 'fn', loop: 'loop' };
  const PIPE_PROPS = { size: 'size', diameter: 'size', nominalsize: 'size', dn: 'size', spec: 'spec', specification: 'spec', pipespec: 'spec', class: 'spec', material: 'spec', fluid: 'fluid', service: 'fluid', medium: 'fluid', insulation: 'insulation', insul: 'insulation' };
  /** Line data (linedata-lib.js): 'operating pressure', 'opP', 'test medium' … -> key. */
  const lineDataKey = k => {
    const L = PID.LineDataLib;
    const n = k.replace(/pressure/, 'p').replace(/temperature|temp/, 't').replace(/thickness/, 'thk').replace(/^operating|^oper(?=[pt]$)/, 'op').replace(/^(?:minimum|min)design(.)$/, 'design$1min').replace(/^insulationthk/, 'insthk')
      .replace(/^(heat)?tracingt$/, 'tracet').replace(/^heattracing$/, 'tracing').replace(/^(vacuum|fullvacuum)$/, 'designpmin').replace(/^(heattreatment|postweldheattreatment)$/, 'pwht');
    return L ? Object.keys(L.BY_KEY).find(x => x.toLowerCase() === n) || null : null;
  };
  const PIPE_TOP = { linetype: 'lineType', type: 'lineType', arrow: 'arrow', color: 'color', showlabel: 'showLabel' };
  function failCode(v) {
    const s = up(v).replace(/[\s_-]+/g, '');
    return { FO: 'FO', FAILOPEN: 'FO', OPEN: 'FO', FC: 'FC', FAILCLOSED: 'FC', FAILCLOSE: 'FC', CLOSED: 'FC', CLOSE: 'FC', FL: 'FL', FAILLOCKED: 'FL', FAILLAST: 'FL', LOCKED: 'FL', FI: 'FI', FAILINDETERMINATE: 'FI', NONE: 'none' }[s] || up(v);
  }
  H.set = (doc, o) => {
    const props = o.props || {};
    const parts = [];
    if (o.lineNo || (!findComp(doc, o.tag) && pipesByLine(doc, o.tag).length)) {
      const no = o.lineNo || o.tag;
      const pieces = pipesByLine(doc, no);
      if (!pieces.length) fail(`line ${no} is not on the drawing.`);
      const patch = { props: {} };
      for (const [k0, v] of Object.entries(props)) {
        const k = k0.replace(/[\s_-]+/g, '').toLowerCase();
        if (PIPE_PROPS[k]) { const key = PIPE_PROPS[k]; patch.props[key] = key === 'size' ? normSize(v) : up(v); parts.push(`${key} ${patch.props[key]}`); }
        else if (lineDataKey(k)) {
          const key = lineDataKey(k), val = PID.LineDataLib.parse(key, v);
          if (val === null) fail(`"${v}" is not a value for ${PID.LineDataLib.LABELS[key].toLowerCase()}.`);
          patch.props[key] = val; parts.push(`${PID.LineDataLib.LABELS[key].toLowerCase()} ${v}`);
        }
        else if (PIPE_TOP[k]) {
          const key = PIPE_TOP[k];
          let val = v;
          if (key === 'lineType') {
            const keys = (PID.LineTypes && PID.LineTypes.order) || [];
            const hit = keys.find(x => x.toLowerCase() === str(v).replace(/[\s_-]+/g, '').toLowerCase()) ||
              keys.find(x => str((ltOf(x) || {}).name).toLowerCase().indexOf(str(v).toLowerCase()) === 0);
            if (!hit) fail(`unknown line type "${v}".`);
            val = hit;
          }
          patch[key] = val; parts.push(`${key} ${val}`);
        } else if (k === 'lineno' || k === 'number') { patch.lineNo = str(v).trim(); parts.push(`line number ${patch.lineNo}`); }
        else { patch.props[k0] = str(v); parts.push(`${k0} ${v}`); }
      }
      if (!Object.keys(patch.props).length) delete patch.props;
      doc.updateMany(pieces.map(p => ({ id: p.id, patch: PID.clone(patch) })));
      return { text: `Line ${no}: ${parts.join(', ')}`, kind: 'modify', focus: pieces.map(p => p.id) };
    }
    const c = comp(doc, o.tag);
    const def = defOf(doc, c);
    const patch = { props: {} };
    for (const [k0, v] of Object.entries(props)) {
      const k = k0.replace(/[\s_-]+/g, '').toLowerCase();
      if (k === 'tag') { const t = up(v); const ot = findComp(doc, t); if (ot && ot.id !== c.id) fail(`${t} is already used.`); patch.tag = t; parts.push(`tag ${t}`); continue; }
      if (COMP_TOP[k]) {
        const key = COMP_TOP[k];
        patch[key] = key === 'desc' ? up(v) : v;
        if (key === 'desc' && c.showDesc === false && /equipment/.test(String(!!def.equipment))) patch.showDesc = true;
        parts.push(`${key === 'desc' ? 'description' : key} ${patch[key]}`);
        continue;
      }
      const pk = PROP_ALIAS[k] || (def.fields || []).map(f => f.key).find(x => x.toLowerCase() === k) || k0;
      let val = v;
      if (pk === 'fail') val = failCode(v);
      else if (pk === 'size') val = normSize(v);
      patch.props[pk] = typeof val === 'boolean' || typeof val === 'number' ? val : str(val);
      const field = (def.fields || []).find(f => f.key === pk);
      parts.push(`${field ? field.label.toLowerCase() : pk} ${val}`);
    }
    if (!Object.keys(patch.props).length) delete patch.props;
    doc.update(c.id, patch);
    return { text: `${c.tag || def.name}: ${parts.join(', ')}`, kind: 'modify', focus: [c.id] };
  };

  /* ---------- insertInline ---------- */

  /** Items that hang on a short branch off a line (a rupture disc is the one that sits in it). */
  const BRANCH = /^relief\.|^pipe\.(vent|drain)$|^elem\.gauge|^elem\.sample$/;
  const sideName = (doc, c, side) => (isPump(doc, c) ? { in: 'suction', out: 'discharge' } : { in: 'inlet', out: 'outlet' })[side];
  /** A relief valve or vent goes on the item itself, not on a line: a vessel, or its top. */
  const onItself = (doc, ref) => !!ref && (!ref.side || /^(top|overhead)$/.test(ref.word)) && !!defOf(doc, ref.comp).equipment && !isPump(doc, ref.comp);
  /** The connection that "TAG side" names: {port, pipe, end, main, side}. "top" and "bottom" are the nozzle there, when
   *  the item has one; every other word goes by the flow. */
  function connectionAt(doc, ref, optional) {
    const c = ref.comp, dir = { top: 'N', overhead: 'N', bottom: 'S' }[ref.word], nozzle = procPorts(doc, c).some(p => p.dir === dir);
    const hit = sideLines(doc, c, nozzle ? ['out', 'in'] : [ref.side || 'out'], nozzle).find(x => !nozzle || x.port.dir === dir);
    if (!hit && !optional) fail(`${c.tag} has no ${nozzle ? 'line at its ' + (dir === 'N' ? 'top' : 'bottom') : sideName(doc, c, ref.side || 'out') + ' line'}.`);
    return hit;
  }
  /** The process-line pieces that {from, to} or a line number names, the longest first. */
  function namedPieces(doc, on) {
    const byLength = list => list.slice().sort((x, y) => lenOf(y.points) - lenOf(x.points));
    if (isObj(on) && on.from && on.to) {
      const a = parseSideRef(doc, on.from), b = parseSideRef(doc, on.to);
      if (!a || !b) fail('the line ends are not on the drawing.');
      const path = pathBetween(doc, a.comp, b.comp) || pathBetween(doc, b.comp, a.comp);
      if (!path) fail(`${a.comp.tag} and ${b.comp.tag} are not connected by a line.`);
      return { pieces: byLength(path), where: `between ${a.comp.tag} and ${b.comp.tag}` };
    }
    const no = isObj(on) ? on.lineNo || on.line : on, pieces = byLength(pipesByLine(doc, no).filter(isProc));
    if (!pieces.length) fail(`${no} is not a tag or line number on the drawing.`);
    return { pieces, where: `on line ${no}` };
  }
  /** The pieces of the line that "TAG side" names, the nearest first; valve = the first one that can be shut, k = the
   *  number of pieces before it. */
  function sidePieces(doc, ref) {
    const at = connectionAt(doc, ref), steps = sideRun(doc, ref.comp.id, at.port.id).steps, k = shutAt(doc, steps);
    return { pieces: steps.map(s => s.pipe), k, use: at.use, valve: k < steps.length ? doc.get(steps[k].near) : null, where: `on the ${sideName(doc, ref.comp, at.side)} of ${ref.comp.tag}` };
  }
  /** Put an item on a short branch off a line (AutoDraw): {item, where}. A relief valve goes before the first valve that
   *  can be shut off from the item, or from what feeds the line; or it is said that this valve can shut it off. */
  function onBranch(doc, on, sym, o, ctx) {
    let ref = parseSideRef(doc, on);
    const low = ref && !ref.word && sym === 'pipe.drain' ? Object.assign({}, ref, { word: 'bottom' }) : null;
    if (low && (connectionAt(doc, low, true) || { use: 1 }).use < 1) ref = low; // a drain goes at the bottom
    const n = ctx.warnings.length, { pieces, where, valve, k, use } = ref ? sidePieces(doc, ref) : namedPieces(doc, on);
    if (use === 1 && !/^(top|overhead|bottom)$/.test(ref.word)) fail(`${ref.comp.tag} has no ${sideName(doc, ref.comp, ref.side || 'out')} line, only one to a vent, drain or gauge.`);
    const relief = /^relief\./.test(sym), open = p => [...leadsTo(doc, p, 'from').values()].includes(null);
    const parts = !relief ? [pieces] : ref ? [pieces.slice(0, k), pieces.slice(k)] : [pieces.filter(open), pieces.filter(p => !open(p))];
    for (const part of parts.filter(l => l.length)) {
      const edits = [{ pipes: part.map(p => p.id), inline: [{ kind: sym, tag: o.tag, props: o.props }] }];
      const item = layoutAppend(doc, { equipment: [], lines: [], instruments: [], edits }, ctx).added.find(i => i.type === 'component');
      if (item && ref && part !== parts[0]) ctx.warnings.push(shutOff(doc, valve, item, ref.comp));
      if (item && ref && relief) ctx.named.add(item.id);
      if (item) return { item, where };
      ctx.warnings.length = n;
    }
    return fail(`no horizontal piece of the line is long enough for a ${PID.Symbols.get(sym).name.toLowerCase()} ${where}.`);
  }
  /** Put a relief valve or vent on a free top nozzle of a vessel, else on the line there (js/quality.js): {item, where}. */
  function onVessel(doc, c, sym, ctx) {
    needLive(doc);
    const r = PID.Placement ? PID.Placement.addRelief(doc, c.id, { symbol: sym }) : null;
    if (!r) fail(`there is no free top nozzle or clear spot on ${c.tag} for a ${PID.Symbols.get(sym).name.toLowerCase()}.`);
    ctx.named.add(r.psv.id);
    return { item: r.psv, where: `on ${c.tag}` };
  }
  H.insertInline = (doc, o, ctx) => {
    const sym = resolveSym(o.kind);
    const def = sym && PID.Symbols.get(sym);
    if (!def) fail(`unknown item kind "${str(o.kind)}".`);
    const on = o.on || (o.from && o.to ? { from: o.from, to: o.to } : null), ref = parseSideRef(doc, on);
    if (/^relief\.|^pipe\.vent$/.test(sym) && (onItself(doc, ref) || !def.inline)) return H.relief(doc, Object.assign({}, o, { on, to: o.on ? o.to : '' }), ctx);
    if (BRANCH.test(sym) && !def.inline) {
      const { item, where } = onBranch(doc, on, sym, o, ctx);
      return { text: `${def.name}${item.tag ? ' ' + item.tag : ''} ${where}`, kind: 'add', focus: [item.id] };
    }
    needLive(doc);
    const over = { props: Object.assign({}, isObj(o.props) ? o.props : {}) };
    if (o.tag) { over.tag = up(o.tag); over.showTag = true; }
    if (/Actuated/.test(def.category) && over.props.fail === undefined) over.props.fail = 'FC';
    if (over.props.fail) over.props.fail = failCode(over.props.fail);
    const name = def.name.toLowerCase();
    let pieces = [], where = '', pref = 'middle', hdr = null;
    if (!ref) ({ pieces, where } = namedPieces(doc, on));
    else {
      const c = ref.comp, at = connectionAt(doc, ref), side = at.side;
      const run = sideRun(doc, c.id, at.port.id);
      const steps = run.steps;
      // after a check valve that is already there (pump -> check -> gate), a new check valve nearest the pump
      let k = 0;
      if (!/^valve\.check|^valve\.stopcheck/.test(sym)) {
        for (let i = 0; i < run.items.length; i++) if (LOCAL_ITEMS.test(run.items[i].symbol)) k = i + 1; else break;
      }
      // a pump in a parallel group: its own valves go before the point where the other pump's branch joins
      hdr = isPump(doc, c) && /^valve\./.test(sym) ? headerStep(doc, steps) : null;
      if (hdr) hdr = Object.assign(hdr, { pipe: steps[hdr.i].pipe.id, fromStart: steps[hdr.i].end === 'from' });
      // quality (js/quality.js): a check valve goes right at a pump discharge, before any control valve; the next
      // in-line items slide downstream when the first piece is too short
      const pumpCheck = /^valve\.(check|stopcheck)$/.test(sym) && side === 'out' && isPump(doc, c) && steps.length > 0;
      if (pumpCheck && PID.Placement && PID.Placement.makeRoom) safe(() => PID.Placement.makeRoom(doc, steps[0].pipe.id, c.id, sym, { gap: 18 }), false);
      pieces = steps.slice(Math.min(k, steps.length - 1), hdr ? hdr.i + 1 : undefined).map(s => s.pipe);
      if (!pieces.length && !hdr) pieces = steps.map(s => s.pipe);
      if (pumpCheck && PID.Placement) {
        const cvAt = run.items.findIndex(it => /Actuated/.test(catOf(doc, it)));
        if (cvAt >= 0 && cvAt + 1 < pieces.length) pieces = pieces.slice(0, cvAt + 1);
      }
      const first = steps[Math.min(k, steps.length - 1)];
      // near the component end of the first piece (flow order)
      if (first && first.end === 'from') pref = 'start'; else if (first) pref = 'end';
      where = `on the ${sideName(doc, c, side)} of ${c.tag}`;
    }
    const free = pieces.filter(p => !PID.isLocked(doc.get(p.id), doc));
    if (pieces.length && !free.length) fail(`${/^on line /.test(where) ? where.slice(3) : 'the line ' + where.replace(/^on the/, 'at the')} is locked. Unlock it or its layer first.`);
    for (const p of free) {
      const before = hdr && hdr.pipe === p.id ? { at: hdr.at, fromStart: hdr.fromStart } : null;
      const r = insertOn(doc, p.id, sym, p === pieces[0] ? pref : 'middle', { overrides: over, before });
      if (r) {
        const t = r.comp.tag ? ' ' + r.comp.tag : '';
        return { text: `${def.name}${t} ${where}${p.lineNo && !where.endsWith(p.lineNo) ? ' (line ' + p.lineNo + ')' : ''}`, kind: 'add', focus: [r.comp.id] };
      }
    }
    if (hdr) fail(`no room for a ${name} ${where} before it joins the common header of the parallel pumps.`);
    fail(`no free straight run for a ${name} ${where}${free.length < pieces.length ? ' (locked pieces are not cut)' : ''}.`);
    return null;
  };
  /** Pipe pieces from component a to component b through in-line items (process lines). */
  function pathBetween(doc, a, b) {
    for (const fp of flowPorts(doc, a, 'out').concat(flowPorts(doc, a, 'in'))) {
      const run = sideRun(doc, a.id, fp.port.id);
      if (run.end.kind === 'comp' && run.end.comp.id === b.id) return run.steps.map(s => s.pipe);
    }
    return null;
  }

  /* ---------- bypass ---------- */

  H.bypass = (doc, o, ctx) => {
    needLive(doc);
    const c = comp(doc, o.around);
    if (!isPass(doc, c)) fail(`${c.tag} is not an in-line item.`);
    const sym = resolveSym(o.kind || 'globeValve') || 'valve.globe';
    const vdef = PID.Symbols.get(sym);
    const cvPorts = () => portsOf(doc, doc.get(c.id));
    const pIn = cvPorts().find(p => p.id === 'in') || procPorts(doc, c)[0];
    const pOut = cvPorts().find(p => p.id === 'out') || procPorts(doc, c)[1];
    if (!pIn || !pOut) fail(`${c.tag} has no inlet / outlet ports.`);
    let up0 = sideRun(doc, c.id, pIn.id), dn0 = sideRun(doc, c.id, pOut.id);
    if (!up0.steps.length || !dn0.steps.length) fail(`${c.tag} must be connected on both sides for a bypass.`);
    if (hasBypass(doc, up0, dn0)) fail(`${c.tag} already has a bypass.`);
    const iso = run => { let k = 0; for (const it of run.items) { if (ISO_VALVES.test(it.symbol)) k++; else break; } return k; };
    const wantBlocks = o.blocks === true || (o.blocks !== false && isControlValve(doc, c));
    // quality (js/quality.js): room for the block valves and tees when the valve sits close to its neighbours
    if (wantBlocks && PID.Placement && PID.Placement.stationRoom && safe(() => PID.Placement.stationRoom(doc, c.id), false)) {
      up0 = sideRun(doc, c.id, pIn.id); dn0 = sideRun(doc, c.id, pOut.id);
    }
    const added = [];
    const noValve = (side, pipe) => ctx.warnings.push(PID.isLocked(pipe, doc) ? `No ${side} block valve at ${c.tag}: the line is locked.` : `No room for ${side === 'upstream' ? 'an' : 'a'} ${side} block valve at ${c.tag}.`);
    if (wantBlocks && !iso(up0)) {
      const st0 = up0.steps[0];
      const r = insertOn(doc, st0.pipe.id, 'valve.gate', st0.end === 'to' ? 'end' : 'start', { gap: 20 });
      if (r) added.push(r.comp); else noValve('upstream', st0.pipe);
    }
    if (wantBlocks && !iso(dn0)) {
      const st0 = sideRun(doc, c.id, pOut.id).steps[0];
      const r = insertOn(doc, st0.pipe.id, 'valve.gate', st0.end === 'from' ? 'start' : 'end', { gap: 20 });
      if (r) added.push(r.comp); else noValve('downstream', st0.pipe);
    }
    const upR = sideRun(doc, c.id, pIn.id), dnR = sideRun(doc, c.id, pOut.id);
    const kU = iso(upR), kD = iso(dnR);
    const hostU = upR.steps[Math.min(kU, upR.steps.length - 1)], hostD = dnR.steps[Math.min(kD, dnR.steps.length - 1)];
    const tee = st => {
      const pts = st.end === 'from' ? st.pipe.points.slice() : st.pipe.points.slice().reverse();   // from the valve station outward
      const s = segsOf(pts)[0];
      if (!s || !s.axis) return null;
      const d = Math.min(30, s.len - 12);
      if (d < 12) return null;
      const p = at(s, d);
      return { pt: [s.axis === 'h' ? snapG(doc, p[0]) : p[0], s.axis === 'v' ? snapG(doc, p[1]) : p[1]], axis: s.axis, pipe: st.pipe };
    };
    const tA = tee(hostU), tB = tee(hostD);
    // quality (js/quality.js): where the line turns next to the valve, the bypass is routed round the bend
    const station = [c.id].concat(upR.items.slice(0, kU).map(x => x.id), dnR.items.slice(0, kD).map(x => x.id));
    const routed = () => (PID.Placement && PID.Placement.bypassAround
      ? PID.Placement.bypassAround(doc, { cv: c.id, symbol: sym, up: hostU, dn: hostD, added, keep: station, warn: t => ctx.warnings.push(t) }) : null);
    if (!tA || !tB || tA.axis !== tB.axis) {
      const r = routed();
      if (r) return r;
    }
    if (!tA || !tB) fail(`there is no straight run ${!tA ? 'upstream' : 'downstream'} of ${c.tag} for the bypass tee.`);
    if (tA.axis !== tB.axis) fail(`the line turns right next to ${c.tag}; there is no straight run for a bypass.`);
    const horiz = tA.axis === 'h';
    const cvNow = doc.get(c.id);
    const sig = portsOf(doc, cvNow).find(p => p.id === 'sig');
    const centre = [(pIn.x + pOut.x) / 2, (pIn.y + pOut.y) / 2];
    const away = sig ? (horiz ? (Math.sign(sig.y - centre[1]) > 0 ? -1 : 1) : (Math.sign(sig.x - centre[0]) > 0 ? -1 : 1)) : 1;
    const opts = [];
    for (const side of [away, -away]) for (const off of [60, 80, 100]) opts.push(side * off);
    const ax = horiz ? 1 : 0;
    let best = null;
    const keep = [c.id].concat(added.map(x => x.id), upR.items.map(x => x.id), dnR.items.map(x => x.id));
    for (const off of opts) {
      const base = off > 0 ? Math.max(tA.pt[ax], tB.pt[ax]) : Math.min(tA.pt[ax], tB.pt[ax]);
      const lvl = snapG(doc, base + off);
      const pts = horiz ? [tA.pt, [tA.pt[0], lvl], [tB.pt[0], lvl], tB.pt] : [tA.pt, [lvl, tA.pt[1]], [lvl, tB.pt[1]], tB.pt];
      let score = 0;
      for (let i = 0; i < 3; i++) {
        const sb = G.expandBox(segBox(pts[i], pts[i + 1]), 4);
        for (const b of compBoxes(doc, keep)) if (hitBox(sb, b.box)) score += 10;
        for (const p of doc.pipes()) {
          if (p.id === tA.pipe.id || p.id === tB.pipe.id) continue;
          for (const s of segsOf(p.points)) if (hitBox(G.expandBox(segBox(s.a, s.b), 1), sb) && (s.axis === (i === 1 ? (horiz ? 'h' : 'v') : (horiz ? 'v' : 'h')))) { score += 4; break; }
        }
      }
      // the valve body in the middle of the bypass
      const mid = [(pts[1][0] + pts[2][0]) / 2, (pts[1][1] + pts[2][1]) / 2];
      const vb = G.expandBox({ x: mid[0] - 22, y: mid[1] - 14, w: 44, h: 28 }, 2);
      for (const b of compBoxes(doc, keep)) if (hitBox(vb, b.box)) score += 10;
      if (!best || score < best.score) best = { pts, score, mid };
      if (score === 0) break;
    }
    const span = Math.abs(horiz ? tB.pt[0] - tA.pt[0] : tB.pt[1] - tA.pt[1]);
    if (span < portSpan(vdef) + 16) fail(`the bypass around ${c.tag} would be too short for a ${vdef.name.toLowerCase()}.`);
    if (best.score >= 10 && PID.Placement && PID.Placement.planBypass) {
      // the straight bypass would cross symbols: a routed one, when it is clear
      const plan = safe(() => PID.Placement.planBypass(doc, { up: hostU, dn: hostD, keep: station, symbol: sym }), null);
      if (plan && plan.cost < 600) { const r = routed(); if (r) return r; }
    }
    if (best.score) ctx.warnings.push(`The bypass around ${c.tag} crosses other items; check its route.`);
    const host = doc.get(tA.pipe.id);
    const byp = doc.addNew(PID.Model.pipe(best.pts.map(p => [clean(p[0]), clean(p[1])]), host.lineType, {
      from: { item: tA.pipe.id, port: 'tee' }, to: { item: tB.pipe.id, port: 'tee' }, arrow: 'none', showLabel: false,
      lineNo: host.lineNo || '', props: PID.clone(host.props || {}),
    }));
    const valve = doc.addNew(PID.Model.component(sym, best.mid[0], best.mid[1]));
    if (!PID.Pipes.insertInline(valve.id, { pipeId: byp.id, seg: 1, x: best.mid[0], y: best.mid[1] })) {
      doc.remove([valve.id]);
      ctx.warnings.push(`The ${vdef.name.toLowerCase()} could not be placed on the bypass of ${c.tag}.`);
    }
    const v = doc.get(valve.id);
    return {
      text: `Bypass with ${vdef.name.toLowerCase()}${v && v.tag ? ' ' + v.tag : ''} around ${c.tag}${added.length ? `, block valves ${added.map(x => x.tag).join(' and ')}` : ''}`,
      kind: 'add', focus: [c.id].concat(v ? [v.id] : [], added.map(x => x.id)),
    };
  };
  function hasBypass(doc, upR, dnR) {
    const dn = new Set(dnR.steps.map(s => s.pipe.id));
    for (const s of upR.steps) {
      for (const t of teesOn(doc, s.pipe.id)) {
        let cur = { pipe: t.pipe, end: t.end };
        for (let g = 0; cur && g < 12; g++) {
          const far = cur.end === 'from' ? cur.pipe.to : cur.pipe.from;
          if (!far) break;
          if (far.port === 'tee') { if (dn.has(far.item)) return true; break; }
          const it = doc.get(far.item);
          if (!it || it.type !== 'component' || !isPass(doc, it)) break;
          const other = procPorts(doc, it).find(q => q.id !== far.port);
          const nx = other && attached(doc, it.id, other.id).find(a => a.pipe.id !== cur.pipe.id);
          cur = nx || null;
        }
      }
    }
    return false;
  }

  /* ---------- replaceWithParallel ---------- */

  H.replaceWithParallel = (doc, o, ctx) => {
    needLive(doc);
    const A = comp(doc, o.tag);
    const n = Math.max(2, Math.min(4, Math.round(+o.count || 2)));
    const standby = o.standby !== false;
    const fin = sideLines(doc, A, ['in']).filter(x => x.main), fout = sideLines(doc, A, ['out']).filter(x => x.main);
    if (!fin.length || !fout.length) fail(`${A.tag} needs a connected inlet and outlet line to be put in parallel.`);
    const inRun = sideRun(doc, A.id, fin[0].port.id), outRun = sideRun(doc, A.id, fout[0].port.id);
    const lead = run => { let k = 0; for (const it of run.items) { if (LOCAL_ITEMS.test(it.symbol)) k++; else break; } return Math.min(k, run.steps.length - 1); };
    const kIn = lead(inRun), kOut = lead(outRun);
    const base = up(A.tag).replace(/(\d)[A-Z]$/, '$1');
    const members = [];
    for (let i = 0; i < n; i++) members.push(base + String.fromCharCode(65 + i));
    for (const m of members.slice(1)) { const x = findComp(doc, m); if (x && x.id !== A.id) fail(`${m} is already used on the drawing.`); }
    const aTag = A.tag;
    const bb0 = doc.itemBounds(A.id, { label: true }) || PID.Symbols.bboxWorld(A, defOf(doc, A));
    const bbS = PID.Symbols.bboxWorld(A, defOf(doc, A));
    // tee points (on the header pieces just beyond the pump's own valves)
    const teeOf = (st) => {
      const pts = st.end === 'from' ? st.pipe.points.slice() : st.pipe.points.slice().reverse();   // from the pump side outward
      let dist = 0;
      for (const s of segsOf(pts)) {
        if (!s.axis) { dist += s.len; continue; }
        const want = Math.max(0, Math.min(s.len - 12, 84)); // leave room for the pump's own check / block valve before the tee
        if (s.len >= 24 && dist + want >= 18) { const p = at(s, want); return { pt: [clean(p[0]), clean(p[1])], axis: s.axis, pipe: st.pipe }; }
        dist += s.len;
      }
      return null;
    };
    const hostIn = inRun.steps[kIn], hostOut = outRun.steps[kOut];
    // one placement per extra member, stacked away from A
    const placed = [];
    const exceptIds = [A.id].concat(satellites(doc, A.id));
    for (let m = 1; m < n; m++) {
      const tIn = teeOf(hostIn), tOut = teeOf(hostOut);
      if (!tIn || !tOut) fail(`there is no straight run on the ${!tIn ? 'suction' : 'discharge'} line of ${aTag} for a header tee.`);
      const dy = snapG(doc, bb0.h + 50) * m, dx = snapG(doc, bb0.w + 90) * m;
      const prefV = tIn.axis === 'h' && tOut.axis === 'h';
      const cands = prefV ? [[0, dy], [0, -dy], [dx, 0], [-dx, 0]] : [[dx, 0], [-dx, 0], [0, dy], [0, -dy]];
      let best = null;
      for (const [ox, oy] of cands) {
        const box = { x: bb0.x + ox - 6, y: bb0.y + oy - 6, w: bb0.w + 12, h: bb0.h + 12 };
        const score = boxScore(doc, box, exceptIds.concat(placed.map(p => p.id)), []);
        if (!best || score < best.score) best = { ox, oy, score };
        if (!score) break;
      }
      if (best.score >= 50) fail(`there is no free space next to ${aTag} for ${members[m]}.`);
      if (best.score) ctx.warnings.push(`${members[m]} is close to other items; check the layout.`);
      const B = doc.addNew(PID.Model.component(A.symbol, A.x + best.ox, A.y + best.oy, {
        tag: members[m], rot: A.rot, flipX: A.flipX, flipY: A.flipY, scale: A.scale, desc: A.desc || '', showTag: A.showTag !== false,
        showDesc: !!A.showDesc, labelPos: A.labelPos, color: A.color || null, props: PID.clone(A.props || {}),
      }));
      placed.push(B);
      const bPorts = portsOf(doc, B);
      const bIn = bPorts.find(p => p.id === fin[0].port.id), bOut = bPorts.find(p => p.id === fout[0].port.id);
      const boxB = PID.Symbols.bboxWorld(B, defOf(doc, B));
      // suction branch: header tee -> B inlet
      const hIn = doc.get(tIn.pipe.id);
      const ptsIn = route(doc, tIn.pt, dirToward(tIn.pt, [bIn.x, bIn.y], tIn.axis), bIn, bIn.dir, { boxB });
      const brIn = doc.addNew(PID.Model.pipe(ptsIn, hIn.lineType, { from: { item: hIn.id, port: 'tee' }, to: { item: B.id, port: bIn.id },
        arrow: 'none', lineNo: hIn.lineNo || '', showLabel: false, props: PID.clone(hIn.props || {}) }));
      // discharge branch: B outlet -> header tee
      const hOut = doc.get(tOut.pipe.id);
      const ptsOut = route(doc, bOut, bOut.dir, tOut.pt, dirToward(tOut.pt, [bOut.x, bOut.y], tOut.axis), { boxA: boxB });
      const brOut = doc.addNew(PID.Model.pipe(ptsOut, hOut.lineType, { from: { item: B.id, port: bOut.id }, to: { item: hOut.id, port: 'tee' },
        arrow: 'none', lineNo: hOut.lineNo || '', showLabel: false, props: PID.clone(hOut.props || {}) }));
      // the duty pump's own valves are repeated on the new branches (flow order)
      const cp = it => ({ symbol: it.symbol, overrides: { props: PID.clone(it.props || {}), rot: 0 } });
      const sucItems = inRun.items.slice(0, kIn).reverse().map(cp);
      const disItems = outRun.items.slice(0, kOut).map(cp);
      const warn = w => ctx.warnings.push(w);
      insertSeries(doc, brIn.id, sucItems, 'end', warn);
      insertSeries(doc, brOut.id, disItems, 'start', warn);
      void bbS;
    }
    if (up(A.tag) !== members[0]) doc.update(A.id, { tag: members[0] });
    const copies = inRun.items.slice(0, kIn).concat(outRun.items.slice(0, kOut)).map(it => kindName(doc, it));
    return {
      text: `${aTag} → ${members.join(' / ')} ${standby ? 'duty / standby' : 'in parallel'} with common suction and discharge headers${copies.length ? ` (each with its own ${Array.from(new Set(copies)).join(', ')})` : ''}`,
      kind: 'add', focus: [A.id].concat(placed.map(p => p.id)),
    };
  };

  /* ---------- reconnect (move an item into another line / re-attach a line end) ---------- */

  function targetPieces(doc, R, side) {
    const fps = sideLines(doc, R, [side]).filter(x => x.main);
    const out = [];
    for (const fp of fps.filter(x => x.use === fps[0].use)) {
      const run = sideRun(doc, R.id, fp.port.id);
      for (const s of run.steps) out.push({ pipe: s.pipe, run });
    }
    return out;
  }
  H.reconnect = (doc, o, ctx) => {
    needLive(doc);
    if (!o.tag && (o.line || o.lineNo)) return reattach(doc, o, ctx);
    const X = comp(doc, o.tag);
    if (PID.isLocked(X, doc)) fail(`${X.tag} is locked. Unlock it or its layer first.`);
    const sats = satellites(doc, X.id);
    const thr = processThrough(doc, X, sats);
    // where to: 'after R' = R's outlet line, 'before R' = its inlet line, 'between A and B'
    let rel = o.after ? 'after' : o.before ? 'before' : 'between';
    const refs = arr(o.after || o.before || o.between).map(r => (isObj(r) ? r.ref || r.tag : r));
    const R = comp(doc, refs[0]);
    if (R.id === X.id) fail(`${X.tag} cannot be moved next to itself.`);
    const nb = side => flowPorts(doc, X, side).filter(x => x.main).map(fp => sideRun(doc, X.id, fp.port.id).end.comp).filter(Boolean);
    if (rel === 'after' && nb('in').some(c => c.id === R.id)) fail(`${X.tag} is already right after ${R.tag}.`);
    if (rel === 'before' && nb('out').some(c => c.id === R.id)) fail(`${X.tag} is already right before ${R.tag}.`);
    if (thr.ins.length !== 1 || thr.outs.length !== 1) {
      fail(thr.ins.length === 1 && !thr.outs.length ? `${X.tag} ends its line (the outlet goes off the sheet); only an item between two others can be moved.`
        : !thr.ins.length && thr.outs.length === 1 ? `${X.tag} starts its line (the inlet comes from off the sheet); only an item between two others can be moved.`
          : `${X.tag} must have exactly one process inlet and one outlet to be moved into another line.`);
    }
    const inPort = thr.ins[0].pipe.to.port, outPort = thr.outs[0].pipe.from.port;
    // already there?
    const upNb = sideRun(doc, X.id, inPort).end, dnNb = sideRun(doc, X.id, outPort).end;
    if (rel === 'after' && upNb.comp && upNb.comp.id === R.id) fail(`${X.tag} is already right after ${R.tag}.`);
    if (rel === 'before' && dnNb.comp && dnNb.comp.id === R.id) fail(`${X.tag} is already right before ${R.tag}.`);
    const from = `${upNb.comp ? nameOf(doc, upNb.comp) : 'feed'} → ${dnNb.comp ? nameOf(doc, dnNb.comp) : 'product'}`;
    // 1. heal the old position
    bridge(doc, X, thr.ins[0], thr.outs[0]);
    doc.remove([thr.outs[0].pipe.id]);
    // 2. target pieces
    let pieces;
    if (rel === 'between') {
      const B = comp(doc, refs[1]);
      const path = pathBetween(doc, R, B) || pathBetween(doc, B, R);
      if (!path) fail(`${R.tag} and ${B.tag} are not connected.`);
      pieces = path.map(p => ({ pipe: p }));
    } else pieces = targetPieces(doc, R, rel === 'after' ? 'out' : 'in');
    if (!pieces.length) fail(`${R.tag} has no ${rel === 'after' ? 'outlet' : 'inlet'} line.`);
    const total = pieces.length;
    pieces = pieces.filter(pc => !PID.isLocked(doc.get(pc.pipe.id), doc));
    if (!pieces.length) fail(`the line ${rel} ${refs.map(r => up(r)).join(' and ')} is locked. Unlock it or its layer first.`);
    // 3. a spot on the longest straight run where X fits on the line
    const xDef = defOf(doc, X);
    const XP = () => portsOf(doc, doc.get(X.id));
    const pi = XP().find(p => p.id === inPort), po = XP().find(p => p.id === outPort);
    const cxy = [X.x, X.y];
    const pmid = [(pi.x + po.x) / 2 - cxy[0], (pi.y + po.y) / 2 - cxy[1]];
    const xbox0 = PID.Symbols.bboxWorld(X, xDef);
    const excl = [X.id].concat(sats);
    let best = null;
    for (const pc of pieces) {
      const p = doc.get(pc.pipe.id);
      if (!p) continue;
      for (const s of segsOf(p.points)) {
        if (!s.axis) continue;
        const along = s.axis === 'h' ? xbox0.w : xbox0.h;
        const need = along + 70;
        if (s.len < need) continue;
        for (const f of [0.5, 0.35, 0.65, 0.25, 0.75]) {
          const t = Math.max(need / 2, Math.min(s.len - need / 2, s.len * f));
          const m = at(s, t);
          const nx = snapG(doc, m[0] - pmid[0]), ny = snapG(doc, m[1] - pmid[1]);
          const dxy = [nx - X.x, ny - X.y];
          const box = { x: xbox0.x + dxy[0], y: xbox0.y + dxy[1], w: xbox0.w, h: xbox0.h };
          const score = boxScore(doc, G.expandBox(box, 4), excl, [p.id].concat(doc.connectedPipes(X.id).map(q => q.id)));
          const cand = { pipe: p, s, t, nx, ny, score: score + Math.abs(f - 0.5) };
          if (!best || cand.score < best.score) best = cand;
          if (score === 0) break;
        }
        if (best && best.score < 1) break;
      }
      if (best && best.score < 1) break;
    }
    if (!best) fail(`there is no straight run long enough for ${X.tag} on the line ${rel} ${R.tag}${pieces.length < total ? ' (locked pieces are not cut)' : ''}.`);
    if (best.score >= 10) ctx.warnings.push(`${X.tag} overlaps other items at its new place; check the layout.`);
    // 4. move X (+ its satellites) and cut the line around it
    const dx = best.nx - X.x, dy = best.ny - X.y;
    const ids = [X.id].concat(sats.filter(id => !PID.isLocked(doc.get(id), doc))); // a locked gauge stays, its line follows
    doc.updateMany(ids.map(id => { const it = doc.get(id); return { id, patch: { x: it.x + dx, y: it.y + dy } }; }));
    if (PID.Pipes.followComponents) PID.Pipes.followComponents(ids);
    const P = doc.get(best.pipe.id);
    const s = segsOf(P.points)[best.s.i];
    const npi = XP().find(p => p.id === inPort), npo = XP().find(p => p.id === outPort);
    const ax = s.axis === 'h' ? 0 : 1;
    const dir = Math.sign(s.b[ax] - s.a[ax]) || 1;
    const lo = Math.min(npi[ax === 0 ? 'x' : 'y'], npo[ax === 0 ? 'x' : 'y']), hi = Math.max(npi[ax === 0 ? 'x' : 'y'], npo[ax === 0 ? 'x' : 'y']);
    const cut1 = dir > 0 ? lo - 30 : hi + 30, cut2 = dir > 0 ? hi + 30 : lo - 30;
    const ptAt = v => (ax === 0 ? [snapG(doc, v), s.a[1]] : [s.a[0], snapG(doc, v)]);
    const P1 = ptAt(cut1), P2 = ptAt(cut2);
    const flowDir = ax === 0 ? (dir > 0 ? 'E' : 'W') : (dir > 0 ? 'S' : 'N');
    const back = { E: 'W', W: 'E', N: 'S', S: 'N' }[flowDir];
    const xb = PID.Symbols.bboxWorld(doc.get(X.id), xDef);
    const r1 = route(doc, P1, flowDir, npi, npi.dir, { boxB: xb });
    const r2 = route(doc, npo, npo.dir, P2, back, { boxA: xb });
    const first = simplify(P.points.slice(0, s.i + 1).concat([P1]).concat(r1.slice(1)));
    const second = simplify(r2.concat(P.points.slice(s.i + 1)));
    const oldTo = P.to ? { item: P.to.item, port: P.to.port } : null;
    const tees = teesOn(doc, P.id);
    doc.update(P.id, { points: first, to: { item: X.id, port: inPort }, arrow: 'end', labelPos: null });
    const P2p = doc.add(PID.Model.pipe(second, P.lineType, { from: { item: X.id, port: outPort }, to: oldTo, arrow: P.arrow === 'none' ? 'none' : 'end',
      lineNo: P.lineNo || '', showLabel: false, layer: P.layer, color: P.color || null, width: P.width || null, props: PID.clone(P.props || {}) }));
    // branches that sat on the downstream part
    for (const t of tees) {
      const d1 = Math.min(...segsOf(first).map(q => G.distToSegment(t.pt, q.a, q.b).d));
      const d2 = Math.min(...segsOf(second).map(q => G.distToSegment(t.pt, q.a, q.b).d));
      if (d2 < d1 - 0.5) doc.update(t.pipe.id, { [t.end]: { item: P2p.id, port: 'tee' } });
    }
    return { text: `Move ${X.tag} (${kindName(doc, X)}) from ${from} to the line ${rel} ${refs.map(r => up(r)).join(' and ')}`, kind: 'modify', focus: [X.id] };
  };
  /** Re-attach one end of a line to another item: {line, end, to}. */
  function reattach(doc, o) {
    const L = o.line || o.lineNo;
    let pieces;
    if (isObj(L)) {
      const a = parseSideRef(doc, L.from), b = parseSideRef(doc, L.to);
      pieces = a && b ? pathBetween(doc, a.comp, b.comp) : null;
    } else pieces = pipesByLine(doc, L);
    if (!pieces || !pieces.length) fail(`line ${isObj(L) ? L.from + ' → ' + L.to : L} is not on the drawing.`);
    const end = o.end === 'from' ? 'from' : 'to';
    // the piece at that end of the run
    const ids = new Set(pieces.map(p => p.id));
    const piece = pieces.find(p => { const e = p[end]; if (!e) return true; const it = doc.get(e.item); return !it || it.type !== 'component' || !isPass(doc, it) || !ids.has(it.id); }) || pieces[0];
    const ref = parseSideRef(doc, o.to);
    if (!ref) fail(`${o.to} is not on the drawing.`);
    const T = ref.comp;
    const used = new Set(attached(doc, T.id).map(a => (a.end === 'from' ? a.pipe.from.port : a.pipe.to.port)));
    const ports = procPorts(doc, T).filter(p => !used.has(p.id));
    const want = ref.word;
    const byWord = p => (want === 'top' || want === 'overhead' ? p.dir === 'N' : want === 'bottom' ? p.dir === 'S' : /suction|inlet|in|feed/.test(want) ? /in/i.test(p.id) : /discharge|outlet|out/.test(want) ? /out/i.test(p.id) : true);
    const otherEnd = end === 'to' ? piece.points[0] : piece.points[piece.points.length - 1];
    const cand = ports.filter(byWord).sort((a, b) => Math.hypot(a.x - otherEnd[0], a.y - otherEnd[1]) - Math.hypot(b.x - otherEnd[0], b.y - otherEnd[1]));
    const tp = cand[0] || ports[0];
    if (!tp) fail(`${T.tag} has no free connection${want ? ' on the ' + want : ''}.`);
    const oc = end === 'to' ? piece.from : piece.to;
    let oDir = 'any';
    if (oc && oc.port !== 'tee') { const it = doc.get(oc.item); const pp = it && portsOf(doc, it).find(q => q.id === oc.port); if (pp) oDir = pp.dir; }
    const tb = PID.Symbols.bboxWorld(T, defOf(doc, T));
    const pts = end === 'to' ? route(doc, otherEnd, oDir, tp, tp.dir, { boxB: tb }) : route(doc, tp, tp.dir, otherEnd, oDir, { boxA: tb });
    const was = piece[end] ? nameOf(doc, doc.get(piece[end].item)) : 'an open end';
    doc.update(piece.id, { points: pts, [end]: { item: T.id, port: tp.id }, labelPos: null });
    return { text: `Line ${piece.lineNo || ''} now ${end === 'to' ? 'ends' : 'starts'} at ${T.tag} ${tp.id} (was ${was})`.replace(/\s+/g, ' '), kind: 'modify', focus: [piece.id, T.id] };
  }

  /* ---------- relief ---------- */

  H.relief = (doc, o, ctx) => {
    const ref = parseSideRef(doc, o.on), sym = resolveSym(o.kind || 'psv') || 'relief.psv', def = PID.Symbols.get(sym);
    if (!/^relief\.|^pipe\.vent$/.test(sym)) fail(`a ${def.name.toLowerCase()} does not relieve pressure.`);
    const props = Object.assign({}, isObj(o.props) ? o.props : {}), set = o.set || o.setp || o.setPressure;
    if (set) props.setp = str(set);
    const T = up(o.to).replace(/^TO\s+/, ''), text = /^(ATM|ATMOS|ATMOSPHERE|AIR|SAFE ?LOCATION)$/.test(T) ? 'TO ATMOSPHERE' : 'TO ' + T;
    if (def.inline && !onItself(doc, ref)) { // a rupture disc in a line
      const r = H.insertInline(doc, { on: o.on, kind: sym, tag: o.tag, props }, ctx);
      if (o.to) ctx.warnings.push(`${nameOf(doc, doc.get(r.focus[0]))} is in the line itself: it does not discharge ${text.toLowerCase()}.`);
      return Object.assign(r, { text: r.text + (props.setp ? ' set at ' + props.setp : '') });
    }
    const { item: psv, where } = onItself(doc, ref) ? onVessel(doc, ref.comp, sym, ctx) : onBranch(doc, o.on, sym, { tag: o.tag, props }, ctx);
    const patch = {};
    if (o.tag) patch.tag = up(o.tag);
    if (Object.keys(props).length) patch.props = props;
    if (Object.keys(patch).length) doc.update(psv.id, patch);
    const focus = [psv.id];
    let dest = '';
    if (o.to) {
      const P = doc.get(psv.id);
      const out = portsOf(doc, P).find(p => p.id === 'out');
      if (out && PID.Symbols.get('conn.flag.right') && PID.Symbols.get('conn.flag.left')) {
        // candidate discharge routes from the PSV outlet; the flag sits at the end, pointing away (best = clearest)
        const sx = out.dir === 'W' ? -1 : 1;
        const o = [out.x, out.y];
        const tries = [];
        tries.push({ pts: [o, [o[0] + sx * 40, o[1]]], right: sx > 0 });
        for (const rise of [40, 70, 100]) {
          tries.push({ pts: [o, [o[0] + sx * 20, o[1]], [o[0] + sx * 20, o[1] - rise], [o[0] + sx * 50, o[1] - rise]], right: sx > 0 });
          tries.push({ pts: [o, [o[0] + sx * 20, o[1]], [o[0] + sx * 20, o[1] - rise], [o[0] + sx * 20 - sx * 30, o[1] - rise]], right: sx < 0 });
        }
        let best = null;
        // quality (js/quality.js): the clearest of many discharge routes, scored against symbols, tags and lines
        const smart = PID.Placement && PID.Placement.flagRoute ? safe(() => PID.Placement.flagRoute(doc, psv.id, 'out'), null) : null;
        if (smart) best = { t: { pts: smart.points, right: smart.right }, tip: smart.points[smart.points.length - 1], score: smart.cost >= 400 ? 10 : 0 };
        if (!best) for (const t of tries) {
          const tip = t.pts[t.pts.length - 1];
          const box = t.right ? { x: tip[0], y: tip[1] - 10, w: 100, h: 20 } : { x: tip[0] - 100, y: tip[1] - 10, w: 100, h: 20 };
          let score = boxScore(doc, G.expandBox(box, 4), [], []);
          for (let i = 0; i < t.pts.length - 1; i++) score += Math.min(9, boxScore(doc, G.expandBox(segBox(t.pts[i], t.pts[i + 1]), 2), [psv.id], []));
          score += tries.indexOf(t) * 0.1;
          if (!best || score < best.score) best = { t, score, tip };
        }
        const { t, tip } = best;
        const sym = t.right ? 'conn.flag.right' : 'conn.flag.left';
        const flag = doc.addNew(PID.Model.component(sym, tip[0] + (t.right ? 50 : -50), tip[1], { props: { text } }));
        const tail = portsOf(doc, flag).find(p => p.id === 'tail');
        if (tail && (Math.abs(tail.x - tip[0]) > 0.5 || Math.abs(tail.y - tip[1]) > 0.5)) doc.update(flag.id, { x: flag.x + (tip[0] - tail.x), y: flag.y + (tip[1] - tail.y) });
        doc.addNew(PID.Model.pipe(simplify(t.pts), 'process', { from: { item: psv.id, port: 'out' }, to: { item: flag.id, port: 'tail' }, arrow: 'end', showLabel: false }));
        if (best.score >= 10) ctx.warnings.push(`The "${text}" flag of the relief valve ${where} is close to other items; check the layout.`);
        focus.push(flag.id);
        dest = ` discharging ${text.toLowerCase()}`;
      } else if (!/ATMOS/.test(text)) ctx.warnings.push(`${nameOf(doc, P)} has no outlet that a line ${text.toLowerCase()} can start from.`);
    }
    const p2 = doc.get(psv.id);
    return { text: `${defOf(doc, p2).name}${p2.tag ? ' ' + p2.tag : ''} ${where}${props.setp ? ' set at ' + props.setp : ''}${dest}`, kind: 'add', focus };
  };

  /* ---------- checkFix ---------- */

  H.checkFix = (doc, o, ctx) => {
    const Lint = PID.Lint;
    if (!Lint || !Lint.RULES) fail('the drawing check is not loaded.');
    const rule = Lint.RULES.find(r => r.id === o.rule);
    if (!rule || !rule.fix) fail(`the check "${o.rule}" has no automatic fix.`);
    const want = arr(o.items).map(t => { const c = findComp(doc, t); return c ? c.id : str(t); });
    const issues = Lint.run(doc, { rules: [o.rule] });
    const match = i => !want.length || want.every(id => i.items.indexOf(id) >= 0);
    const is = issues.find(i => match(i) && i.fixable) || (o.issue && issues.find(i => i.id === o.issue && i.fixable));
    if (!is) {
      // the check finds it but has no automatic fix there: do the equivalent edit
      const open = issues.find(match);
      const it = open && open.items.map(id => doc.get(id)).find(x => x && x.tag);
      if (open && it) {
        if (o.rule === 'pump.checkValve') return H.insertInline(doc, { on: `${it.tag} discharge`, kind: 'checkValve' }, ctx);
        if (o.rule === 'cv.bypass') return H.bypass(doc, { around: it.tag, kind: 'globeValve' }, ctx);
        if (o.rule === 'vessel.relief') return H.relief(doc, { on: it.tag }, ctx);
      }
      fail(open ? `the check "${rule.title}" has no automatic fix there; change it by hand.` : `the check "${rule.title}" reports nothing to fix there any more.`);
    }
    if (!rule.fix(doc, is)) fail(`the fix "${is.fixLabel || 'fix'}" could not be applied.`);
    const left = Lint.restOf(is, doc);
    if (left) ctx.warnings.push(`Only partly fixed: ${left.message}. Add the rest by hand.`);
    return { text: `${is.fixLabel || 'Fix'}: ${is.message}`, kind: 'modify', focus: is.items.filter(id => doc.get(id)) };
  };

  /* ================================================================================================================
   * Run / preview / apply
   * ============================================================================================================== */

  /** One line describing an op (before it runs). */
  function describeOp(o) {
    o = normOp(o) || {};
    const on = v => (isObj(v) ? (v.from && v.to ? `${v.from} → ${v.to}` : v.ref || v.tag || v.lineNo || JSON.stringify(v)) : str(v));
    const kind = k => (PID.Symbols.get(resolveSym(k)) || { name: str(k) }).name;
    switch (o.op) {
      case 'add': { const t = o.topology || {}; const n = [t.equipment, t.instruments, t.lines].concat(arr(t.edits).map(E => E && E.inline)).reduce((k, l) => k + arr(l).length, 0); return `Add ${n} item${n === 1 ? '' : 's'}`; }
      case 'connect': return `Connect ${on(o.from)} → ${on(o.to)}`;
      case 'remove': return `Delete ${o.tag || 'line ' + o.lineNo}`;
      case 'rename': return `Rename ${o.tag || o.lineNo} → ${o.to}`;
      case 'set': return `Set ${Object.keys(o.props || {}).join(', ')} of ${o.tag || o.lineNo}`;
      case 'insertInline': return `${kind(o.kind)} on ${on(o.on || { from: o.from, to: o.to })}`;
      case 'bypass': return `Bypass around ${o.around}`;
      case 'replaceWithParallel': return `${o.tag} → ${o.count || 2} in parallel`;
      case 'reconnect': return o.tag ? `Move ${o.tag} ${o.after ? 'after ' + on(o.after) : o.before ? 'before ' + on(o.before) : 'between ' + arr(o.between).join(' and ')}` : `Reconnect line ${on(o.line || o.lineNo)}`;
      case 'relief': return `${o.kind ? kind(o.kind) : 'Relief valve'} on ${on(o.on)}`;
      case 'checkFix': return `Check fix ${o.rule}`;
      default: return str(o.op) || 'Change';
    }
  }

  function snapshot(doc) { return doc.toJSON(); }
  function restore(doc, snap, sel) {
    doc.load(PID.clone(snap), 'undo');
    if (sel && PID.Editor && PID.Editor.select) safe(() => PID.Editor.select(sel.filter(id => doc.get(id))));
  }

  /** What a lock protects (the item's own or its layer's): the item is there, at its place, in its shape. A line may
   *  follow the items it is connected to and tee into another piece of the same line, but keeps its two ends; an end
   *  opens when the item at it is deleted. -> [{id, name, intact(item now)}] */
  function lockedItems(doc) {
    const PLACE = ['symbol', 'x', 'y', 'rot', 'flipX', 'flipY', 'scale', 'w', 'h'];
    const sameEnd = (a, b) => (!a ? !b : !b ? !doc.has(a.item) : a.port === 'tee' ? b.port === 'tee' : a.item === b.item && a.port === b.port);
    return doc.items.filter(it => PID.isLocked(it, doc)).map(it => {
      const was = PID.clone(it);
      return { id: it.id, name: nameOf(doc, it), intact: now => (it.type === 'pipe' ? sameEnd(was.from, now.from) && sameEnd(was.to, now.to) : PLACE.every(k => now[k] === was[k])) };
    });
  }

  /** Run ops on the doc (no commit). An op that fails is skipped; an op that breaks midway is replayed without. */
  function runOps(doc, ops, snap) {
    const skip = new Map();     // index -> error
    for (let round = 0; round <= ops.length; round++) {
      const changes = [];
      const ctx = { doc, warnings: [], named: new Set() }; // named: relief valves put on for a named item, which their own change looks after
      let broke = -1, ways = reliefWays(doc);
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i];
        if (skip.has(i)) { changes.push({ i, op: o.op, ok: false, text: describeOp(o), error: skip.get(i) }); continue; }
        const rev = doc.rev, locked = lockedItems(doc);
        try {
          const h = H[o.op];
          if (!h) fail(`unknown operation "${o.op}".`);
          const r = h(doc, o, ctx) || {};
          const hit = locked.find(x => { const now = doc.get(x.id); return !now || !x.intact(now); });
          if (hit) fail(`${hit.name} is locked. Unlock it or its layer first.`);
          const was = ways;
          ways = reliefWays(doc);
          for (const [id, items] of ways) for (const [item, { valve, down }] of items) {
            const before = was.has(id) && was.get(id).get(item);
            if (valve && (was.has(id) ? before && !before.valve : !down && !ctx.named.has(id))) ctx.warnings.push(shutOff(doc, doc.get(valve), doc.get(id), doc.get(item)));
          }
          changes.push({ i, op: o.op, ok: true, text: r.text || describeOp(o), kind: r.kind || 'modify', focus: r.focus || [] });
        } catch (e) {
          const msg = e instanceof EditError ? e.message : 'unexpected problem: ' + (e && e.message || e);
          if (!(e instanceof EditError)) console.error('[PID.AIEdit]', e);
          skip.set(i, msg.charAt(0).toUpperCase() + msg.slice(1));
          if (doc.rev !== rev) { broke = i; break; }
          changes.push({ i, op: o.op, ok: false, text: describeOp(o), error: skip.get(i) });
        }
      }
      if (broke < 0) return { changes, warnings: ctx.warnings };
      // an op changed the drawing and then failed: start again from the snapshot without it
      restore(doc, snap);
    }
    return { changes: ops.map((o, i) => ({ i, op: o.op, ok: false, text: describeOp(o), error: skip.get(i) || 'Not applied' })), warnings: [] };
  }

  function diff(beforeItems, afterItems) {
    const b = new Map(beforeItems.map(i => [i.id, i]));
    const a = new Map(afterItems.map(i => [i.id, i]));
    const added = [], removed = [], modified = [];
    for (const [id, it] of a) {
      if (!b.has(id)) added.push(id);
      else if (JSON.stringify(b.get(id)) !== JSON.stringify(it)) modified.push(id);
    }
    for (const id of b.keys()) if (!a.has(id)) removed.push(id);
    return { added, removed, modified };
  }
  function labelFor(changes) {
    const ok = changes.filter(c => c.ok);
    if (!ok.length) return 'AI: edit';
    const t = ok[0].text.replace(/\s+/g, ' ');
    return 'AI: ' + (t.length > 58 ? t.slice(0, 57) + '…' : t) + (ok.length > 1 ? ` (+${ok.length - 1})` : '');
  }

  function execute(ops, opts, commit) {
    opts = opts || {};
    const doc = opts.doc || appDoc();
    const v = validate(ops, { doc });
    const res = { ok: false, errors: v.errors.slice(), warnings: v.warnings.slice(), changes: [], diff: { added: [], removed: [], modified: [] }, after: null, label: '' };
    if (!doc) return res;
    const list = v.ops;
    if (!list.length) return res;
    // ops that fail validation are reported and skipped; the others still run
    const bad = new Set();
    v.errors.forEach(e => { const m = /^Change (\d+)/.exec(e); if (m) bad.add(+m[1] - 1); });
    const runList = list.map((o, i) => (bad.has(i) ? Object.assign({}, o, { op: '__invalid', __err: v.errors.filter(e => e.indexOf(`Change ${i + 1} `) === 0).map(e => e.replace(/^Change \d+ \([^)]*\): /, '')).join(' ') }) : o));
    H.__invalid = (d, o) => fail(o.__err || 'invalid change.');
    const snap = snapshot(doc);
    const sel = PID.Editor && PID.Editor.selection ? PID.Editor.selection.slice() : [];
    let out;
    let quiet = false;
    try {
      if (PID.History && typeof PID.History.withoutActivity === 'function' && !commit) quiet = true;
      out = runOps(doc, runList, snap);
      // quality (js/quality.js): new bubbles, relief valves and branch items that landed on other symbols move clear
      if (PID.Placement && PID.Placement.settle && doc === appDoc()) {
        const had = new Set(snap.items.map(i => i.id));
        safe(() => PID.Placement.settle(doc, doc.items.filter(i => !had.has(i.id)).map(i => i.id)), 0);
      }
      res.changes = out.changes.map(c => (c.op === '__invalid' ? Object.assign({}, c, { op: list[c.i].op, text: describeOp(list[c.i]) }) : c));
      res.warnings = res.warnings.concat(out.warnings);
      const afterJSON = snapshot(doc);
      res.after = afterJSON;
      res.diff = diff(snap.items, afterJSON.items);
      res.ok = res.changes.some(c => c.ok);
      res.errors = res.changes.filter(c => !c.ok).map(c => `${c.text}: ${c.error}`);
      res.label = opts.label || labelFor(res.changes);
      res.box = affectedBox(snap, afterJSON, res.diff);
      // new overlaps caused by the changes (the drawing check's overlap rule, on the changed items only)
      if (res.ok && PID.Lint && PID.Lint.run) {
        const touched = new Set(res.diff.added.concat(res.diff.modified));
        const before = new Set(safe(() => PID.Lint.run(new PID.Doc(snap, { silent: true }), { rules: ['equip.overlap'] }), []).map(i => i.id));
        for (const is of safe(() => PID.Lint.run(doc, { rules: ['equip.overlap'] }), [])) {
          if (before.has(is.id) || !is.items.some(id => touched.has(id))) continue;
          res.warnings.push(is.message + ' after this change; check the layout.');
        }
      }
      res.focus = Array.from(new Set([].concat(...res.changes.filter(c => c.ok).map(c => c.focus || []), res.diff.added))).filter(id => afterJSON.items.some(i => i.id === id));
      if (commit && res.ok) {
        const changed = res.diff.added.length + res.diff.removed.length + res.diff.modified.length;
        if (!changed) { res.ok = false; res.errors.push('Nothing changed on the drawing.'); restore(doc, snap, sel); return res; }
        doc.commit(res.label);
        res.applied = true;
        res.ids = res.diff.added.concat(res.diff.modified);
      } else {
        restore(doc, snap, sel);
      }
    } catch (e) {
      console.error('[PID.AIEdit] failed:', e);
      safe(() => restore(doc, snap, sel));
      res.ok = false;
      res.errors.push('The changes could not be made: ' + (e && e.message || e));
    } finally { void quiet; delete H.__invalid; }
    return res;
  }

  /** Dry run: what the ops would change. The drawing is restored afterwards. */
  function preview(ops, opts) { return execute(ops, opts, false); }
  /** Apply the ops as one undo step; selects and reveals the result. */
  function apply(ops, opts) {
    const res = execute(ops, opts, true);
    if (res.applied) {
      const E = PID.Editor;
      const doc = (opts && opts.doc) || appDoc();
      const ids = (res.focus || []).filter(id => doc.get(id));
      if (E && E.svg && ids.length) {
        safe(() => E.select(ids.filter(id => (doc.get(id) || {}).type === 'component')));
        if (res.box && E.fitBox) {
          const vb = E.visibleBounds ? E.visibleBounds() : null;
          const b = res.box;
          const inView = vb && b.x >= vb.x && b.y >= vb.y && b.x + b.w <= vb.x + vb.w && b.y + b.h <= vb.y + vb.h;
          if (!inView) safe(() => E.fitBox(G.expandBox(b, 80), { margin: 40, maxZoom: 1.5 }));
        }
      }
    }
    return res;
  }

  function itemBox(json, it) {
    if (!it) return null;
    if (it.type === 'pipe') return G.bboxOfPoints(it.points.map(p => ({ x: p[0], y: p[1] })));
    const d = json.__doc || (json.__doc = new PID.Doc(json, { silent: true }));
    return safe(() => d.itemBounds(it.id, { label: true }), null);
  }
  function affectedBox(before, after, df) {
    let box = null;
    const add = b => { if (b && isFinite(b.x)) box = box ? G.unionBox(box, b) : b; };
    const bm = new Map(before.items.map(i => [i.id, i])), am = new Map(after.items.map(i => [i.id, i]));
    for (const id of df.added.concat(df.modified)) add(itemBox(after, am.get(id)));
    for (const id of df.removed) add(itemBox(before, bm.get(id)));
    delete after.__doc; delete before.__doc;
    return box;
  }

  /* ================================================================================================================
   * Sheet highlight (overlay layer 'ai-edit')
   * ============================================================================================================== */

  let hlTimer = 0;
  function layer() { const E = PID.Editor; return E && E.overlayLayer ? safe(() => E.overlayLayer('ai-edit'), null) : null; }
  function clearHighlight() {
    clearTimeout(hlTimer); hlTimer = 0;
    const g = layer();
    if (g) while (g.firstChild) g.removeChild(g.firstChild);
  }
  /** Mark what a preview changes: added (green, drawn as a ghost), changed (amber) and removed (red) items. */
  function highlight(res, opts) {
    opts = opts || {};
    clearHighlight();
    const g = layer();
    const doc = appDoc();
    if (!g || !res || !res.after || !doc) return false;
    const zoom = (PID.Editor.view && PID.Editor.view.zoom) || 1;
    const pad = 6 / zoom;
    const after = res.after;
    const silent = new PID.Doc(after, { silent: true });
    const am = new Map(after.items.map(i => [i.id, i]));
    const mark = (cls, it, src) => {
      const grp = PID.svg('g', { class: 'aie-mark ' + cls });
      if (it.type === 'pipe') {
        const d = it.points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
        grp.appendChild(PID.svg('path', { class: 'aie-halo', d }));
        if (cls === 'aie-added') grp.appendChild(PID.svg('path', { class: 'aie-ghost-line', d }));
      } else {
        const b = safe(() => src.itemBounds(it.id, { label: false }), null);
        if (!b) return;
        grp.appendChild(PID.svg('rect', { class: 'aie-ring', x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 4 / zoom }));
        if (opts.pulse !== false) grp.appendChild(PID.svg('rect', { class: 'aie-ring aie-pulse', x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 4 / zoom }));
      }
      g.appendChild(grp);
    };
    // the result's new items as a ghost: render them faintly into the overlay
    if (res.diff.added.length && PID.Render && PID.Render.buildItem) {
      const ghost = PID.svg('g', { class: 'aie-ghost' });
      for (const id of res.diff.added) {
        const it = am.get(id);
        if (!it || it.type !== 'component') continue;
        const el = safe(() => PID.Render.buildItem(it, silent), null);
        if (el) { el.removeAttribute('data-id'); ghost.appendChild(el); }
      }
      g.appendChild(ghost);
    }
    for (const id of res.diff.removed) { const it = doc.get(id); if (it) mark('aie-removed', it, doc); }
    for (const id of res.diff.modified) { const it = am.get(id); if (it && (it.type === 'component' || res.diff.modified.length < 40)) mark('aie-modified', it, silent); }
    for (const id of res.diff.added) { const it = am.get(id); if (it) mark('aie-added', it, silent); }
    if (opts.zoom && res.box && PID.Editor.fitBox) {
      const E = PID.Editor;
      const vb = E.visibleBounds ? E.visibleBounds() : null;
      const b = res.box;
      const inView = vb && b.x >= vb.x && b.y >= vb.y && b.x + b.w <= vb.x + vb.w && b.y + b.h <= vb.y + vb.h;
      if (!inView || opts.zoom === 'force') safe(() => E.fitBox(G.expandBox(b, Math.max(60, 0.3 * Math.max(b.w, b.h))), { margin: 40, maxZoom: 1.6 }));
    }
    if (opts.timeout !== 0) hlTimer = setTimeout(clearHighlight, opts.timeout || 6000);
    return true;
  }

  /** Pulse rings around existing items (review findings, tag chips). */
  function highlightItems(ids, opts) {
    opts = opts || {};
    clearHighlight();
    const g = layer();
    const doc = appDoc();
    if (!g || !doc) return false;
    const zoom = (PID.Editor.view && PID.Editor.view.zoom) || 1;
    const pad = 6 / zoom;
    for (const id of arr(ids)) {
      const it = doc.get(id);
      if (!it) continue;
      const grp = PID.svg('g', { class: 'aie-mark aie-focus' });
      if (it.type === 'pipe') {
        const d = it.points.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
        grp.appendChild(PID.svg('path', { class: 'aie-halo', d }));
        grp.appendChild(PID.svg('path', { class: 'aie-halo aie-pulse-halo', d }));
      } else {
        const b = safe(() => doc.itemBounds(id, { label: false }), null);
        if (!b) continue;
        const r = { x: b.x - pad, y: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, rx: 4 / zoom };
        grp.appendChild(PID.svg('rect', Object.assign({ class: 'aie-ring' }, r)));
        grp.appendChild(PID.svg('rect', Object.assign({ class: 'aie-ring aie-pulse' }, r)));
      }
      g.appendChild(grp);
    }
    if (opts.timeout !== 0) hlTimer = setTimeout(clearHighlight, opts.timeout || 3000);
    return true;
  }

  /* ================================================================================================================
   * Drawing summary for Claude (no geometry)
   * ============================================================================================================== */

  function summarize(doc, opts) {
    opts = opts || {};
    doc = doc || appDoc();
    if (!doc || !doc.items || !doc.items.length) return 'The drawing that is open now is empty.';
    const MAX = opts.max || 180;
    const comps = doc.components();
    const byId = new Map(doc.items.map(i => [i.id, i]));
    const sheet = doc.sheet || {};
    const tb = sheet.titleBlock || {};
    const out = [`The drawing that is open now (sheet ${sheet.size || '?'}${tb.subtitle ? ', "' + tb.subtitle + '"' : ''}):`];
    const eq = [], other = [];
    const label = c => {
      if (!c) return '?';
      if (c.type === 'pipe') return 'line ' + (c.lineNo || '(no number)');
      const d = defOf(doc, c);
      if (c.tag) return c.tag;
      if (/^conn\./.test(d.id)) { const p = c.props || {}; return `[${(p.stream || p.text || d.name).toString().toUpperCase()}${p.ref ? ' ' + String(p.ref).toUpperCase() : ''}]`; }
      return d.name;
    };
    for (const c of comps) {
      const d = defOf(doc, c);
      if (d.equipment && !d.instrument) eq.push(`${c.tag || '(untagged)'} = ${d.name} [${d.id}]${c.desc ? ' "' + c.desc + '"' : ''}`);
    }
    out.push('Equipment: ' + (eq.length ? eq.slice(0, MAX).join('; ') : 'none'));
    // process / utility line runs through in-line items
    const pipes = doc.pipes().filter(isProc).filter(p => p.lineType !== 'connection');
    const seen = new Set();
    const runs = [];
    const endName = (e, near) => {
      if (!e) return 'open end';
      if (e.port === 'tee') { const h = byId.get(e.item); return `tee on ${h ? label(h) : 'a line'}`; }
      const c = byId.get(e.item);
      if (!c) return 'open end';
      const d = defOf(doc, c);
      if (/^conn\./.test(d.id)) return label(c);
      return `${label(c)}.${e.port}`;
      void near;
    };
    const passOf = e => { if (!e || e.port === 'tee') return null; const c = byId.get(e.item); return c && c.type === 'component' && isPass(doc, c) ? c : null; };
    for (const p of pipes) {
      if (seen.has(p.id)) continue;
      // walk back to the start of the run
      let start = p, guard = 0;
      while (guard++ < 60) {
        const c = passOf(start.from);
        if (!c) break;
        const other = attached(doc, c.id).find(a => a.pipe.id !== start.id && isProc(a.pipe) && a.end === 'to');
        if (!other || seen.has(other.pipe.id) || other.pipe.id === p.id) break;
        start = other.pipe;
      }
      const seq = [];
      const nos = [];
      let cur = start;
      guard = 0;
      const first = cur;
      while (cur && guard++ < 60 && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.lineNo && nos.indexOf(cur.lineNo) < 0) nos.push(cur.lineNo);
        const c = passOf(cur.to);
        if (!c) { seq.push(endName(cur.to)); break; }
        const d = defOf(doc, c);
        seq.push(`${c.tag ? c.tag + ' ' : ''}(${d.name.toLowerCase()}${c.props && c.props.fail && c.props.fail !== 'none' ? ' ' + c.props.fail : ''})`);
        const nx = attached(doc, c.id).find(a => a.pipe.id !== cur.id && isProc(a.pipe) && a.end === 'from');
        cur = nx ? nx.pipe : null;
        if (!cur) seq.push('open end');
      }
      const pr = first.props || {};
      const attrs = [first.lineType !== 'process' ? first.lineType : '', pr.fluid, pr.size, pr.spec].filter(Boolean).join(', ');
      runs.push(`- ${nos.length ? nos.join('/') : '(no line no.)'}: ${endName(first.from)} -> ${seq.join(' -> ')}${attrs ? ' [' + attrs + ']' : ''}`);
    }
    out.push('Lines (line no.: from -> in-line items -> to; TAG.port):');
    out.push(runs.length ? runs.slice(0, MAX).join('\n') + (runs.length > MAX ? `\n- … ${runs.length - MAX} more` : '') : '- none');
    // instruments by loop
    const loops = new Map();
    for (const c of comps) {
      if (!isInstrument(doc, c)) continue;
      const pr = c.props || {};
      const key = str(pr.loop) || '(no loop)';
      const conns = [];
      for (const p of doc.connectedPipes(c.id)) {
        const o = p.from && p.from.item === c.id ? p.to : p.from;
        if (!o) continue;
        const t = byId.get(o.item);
        if (!t) continue;
        if (p.lineType === 'connection') conns.push('on ' + (o.port === 'tee' ? label(t) : label(t)));
        else if (isSignal(p) && t.type === 'component' && !isInstrument(doc, t)) conns.push('-> ' + label(t));
      }
      const s = `${c.tag || pr.fn || 'instrument'}${pr.loc && pr.loc !== 'field' ? ' [' + pr.loc + ']' : ''}${conns.length ? ' ' + Array.from(new Set(conns)).join(' ') : ''}`;
      if (!loops.has(key)) loops.set(key, []);
      loops.get(key).push(s);
    }
    // relief / tapped items that are not on a run
    for (const c of comps) {
      const d = defOf(doc, c);
      if (d.equipment || d.instrument || isPass(doc, c) || /^conn\./.test(d.id)) continue;
      const on = doc.connectedPipes(c.id).map(p => { const o = p.from && p.from.item === c.id ? p.to : p.from; return o ? label(byId.get(o.item)) : null; }).filter(Boolean);
      other.push(`${c.tag || d.name} (${d.name.toLowerCase()})${on.length ? ' on ' + Array.from(new Set(on)).join(', ') : ''}`);
    }
    out.push('Instrument loops: ' + (loops.size ? Array.from(loops.entries()).slice(0, MAX).map(([k, v]) => `${k}: ${v.join(', ')}`).join('; ') : 'none'));
    if (other.length) out.push('Other items: ' + other.slice(0, MAX).join('; '));
    return out.join('\n');
  }

  /* ================================================================================================================
   * Tool schema (Claude 'edit_drawing')
   * ============================================================================================================== */

  function toolSchema() {
    const ref = { type: 'string', description: 'Tag on the drawing, optionally with a side: "P-101 discharge", "T-101 outlet", "E-101 inlet".' };
    const topo = (PID.AIClaude && PID.AIClaude._topologySchema) ? PID.AIClaude._topologySchema() : { type: 'object' };
    if (topo.properties) { delete topo.properties.mode; delete topo.properties.summary; delete topo.properties.title; topo.required = []; }
    return {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One or two short sentences for the user: what will change and any assumption.' },
        ops: {
          type: 'array',
          description: 'Changes in the order they are applied. All of them become ONE undo step after the user previews them.',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: OPS, description: 'add | connect | remove | rename | set | insertInline | bypass | replaceWithParallel | reconnect | relief | checkFix' },
              tag: { type: 'string', description: 'remove / rename / set / replaceWithParallel / reconnect (the item to move): existing tag.' },
              lineNo: { type: 'string', description: 'remove / rename / set on a line: existing line number, e.g. "P-1003".' },
              to: { type: 'string', description: 'rename: the new tag or line number. relief: where it discharges ("FLARE", "ATMOSPHERE"). reconnect with line: the new end ("T-101 top").' },
              props: { type: 'object', description: 'set: properties, e.g. {"size":"4\\""} or {"fluid":"CW"} for lines (also opP, opT, designP, designT, designTmin, designPmin, testP in barg / °C or with a unit; testMedium H|P|S; insulation, insThk in mm; tracing ST|ET|HW|SJ, traceT; pwht Y|N); {"desc":"FEED PUMP"}, {"fail":"FO"}, {"setp":"10 BARG"} for items.' },
              on: { anyOf: [ref, { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] }], description: 'insertInline: a line number, "TAG side" or {from, to}; a vent also on a vessel ("T-101"). relief: the vessel tag, or a line as for insertInline.' },
              kind: { type: 'string', description: 'insertInline / bypass / relief: item kind (gateValve, globeValve, ballValve, checkValve, controlValve, strainer, reducer, flowMeter, orifice, psv …) or an exact symbol id.' },
              around: { type: 'string', description: 'bypass: tag of the in-line item (usually a control valve) the bypass goes around.' },
              blocks: { type: 'boolean', description: 'bypass: also add block valves on both sides (default: yes for control valves without them).' },
              count: { type: 'integer', minimum: 2, maximum: 4, description: 'replaceWithParallel: number of units (default 2: A/B).' },
              standby: { type: 'boolean', description: 'replaceWithParallel: duty / standby (default true).' },
              after: { type: 'string', description: 'reconnect: move "tag" into the outlet line of this item.' },
              before: { type: 'string', description: 'reconnect: move "tag" into the inlet line of this item.' },
              between: { type: 'array', items: { type: 'string' }, description: 'reconnect: move "tag" into the line between these two items.' },
              line: { type: 'string', description: 'reconnect: line number whose end is re-attached (with "end" and "to").' },
              end: { type: 'string', enum: ['from', 'to'] },
              from: { type: 'string', description: 'connect: start ("TAG side").' },
              inline: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string' }, tag: { type: 'string' } }, required: ['kind'] }, description: 'connect: in-line items on the new line.' },
              set: { type: 'string', description: 'relief: set pressure, e.g. "10 BARG".' },
              rule: { type: 'string', description: 'checkFix: drawing-check rule id (pump.checkValve, pump.isolation, vessel.relief, cv.bypass, cv.signal, pipe.lineNo …).' },
              items: { type: 'array', items: { type: 'string' }, description: 'checkFix: tags the issue is about.' },
              topology: Object.assign({ description: 'add: new equipment / lines / instruments / offPage / edits in the draw_pid topology format; refs may name existing tags.' }, topo),
            },
            required: ['op'],
          },
        },
      },
      required: ['summary', 'ops'],
    };
  }

  PID.AIEdit = {
    OPS, ALIASES, validate, preview, apply, highlight, highlightItems, clearHighlight, summarize, toolSchema, describeOp, normOp,
    _helpers: { findComp, pipesByLine, sideRun, flowPorts, insertOn, spotsOn, satellites, normSize, bridge, parseSideRef, headerStep, inParallelGroup, isConnected, namedPieces, ops: H },
  };
})(window.PID);
