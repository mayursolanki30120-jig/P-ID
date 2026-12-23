/* P&ID Designer — Tidy up layout (command tools.tidy, Alt+Shift+T).
 *
 * Re-lays out the open drawing with PID.AutoDraw while keeping what the drawing says:
 *   1. extract(doc)  reads the drawing back into a topology (§15.1 of ARCHITECTURE.md): equipment and off-page
 *                    connectors are the nodes, process runs between their nozzles (through in-line items) are the lines,
 *                    branches that tee into a run become headers, relief valves / drains / vents on tees become branch
 *                    items, instrument bubbles become loops (controller + transmitter + control valve by signal lines).
 *   2. plan(doc)     AutoDraw.layout() of that topology; components keep their ids, tags, descriptions and properties,
 *                    lines keep their numbers and properties; whatever cannot be expressed (notes, texts, shapes, tables,
 *                    odd items) stays and moves along with the equipment it hangs on.
 *   3. apply(plan)   one doc.commit('Tidy up layout') — a single undo step.
 * open() shows the preview dialog (before / after thumbnails, what changes, options) and applies on confirmation.
 * Nothing here calls Claude; it works offline.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const str = v => (v === null || v === undefined ? '' : String(v));
  const up = v => str(v).trim().toUpperCase();
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.error('[PID.Tidy]', e); return fb; } };
  const appDoc = () => (PID.app && PID.app.doc) || null;
  const clone = v => (PID.clone ? PID.clone(v) : JSON.parse(JSON.stringify(v)));

  const OFF_RE = /^conn\.offpage\.(from|to)$/;
  const FLAG_RE = /^conn\.flag\.(right|left)$/;
  const CTRL_RE = /^[A-Z]+[CK]$|^[A-Z]*IC$|^[A-Z]*RC$/;

  const defOf = (doc, c) => (doc.symbolDef ? doc.symbolDef(c) : null) || PID.Symbols.get(c.symbol) || { id: c.symbol, ports: [] };
  const lineGroup = p => ((PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : null) || { group: 'process' }).group;
  const isProc = p => lineGroup(p) !== 'signal' && p.lineType !== 'connection';
  const procPorts = (doc, c) => PID.Symbols.portsWorld(c, defOf(doc, c)).filter(p => p.kind !== 'signal' && p.id !== 'power' && !/^shaft/.test(p.id));
  const isOff = c => OFF_RE.test(c.symbol) || FLAG_RE.test(c.symbol);   // stream flags are line ends too
  const isEquip = (doc, c) => !isOff(c) && !!defOf(doc, c).equipment;
  const isInst = (doc, c) => !!defOf(doc, c).instrument;
  const isPass = (doc, c) => { const d = defOf(doc, c); return !!d.inline && !d.equipment && !d.instrument && procPorts(doc, c).length === 2; };
  const fnOf = (doc, c) => up((c.props && c.props.fn) || (/^inst\.p\.([A-Z]+)$/.exec(c.symbol) || [])[1] || (/^([A-Z]+)-/.exec(up(c.tag)) || [])[1] || '');

  function attached(doc, id, port) {
    const out = [];
    for (const p of doc.pipes()) {
      if (p.from && p.from.item === id && (!port || p.from.port === port)) out.push({ pipe: p, end: 'from' });
      if (p.to && p.to.item === id && (!port || p.to.port === port)) out.push({ pipe: p, end: 'to' });
    }
    return out;
  }

  /** Walk from a component along one pipe through two-port in-line items: {steps:[pipe], dirs:[end], items:[comp], end}. */
  function walk(doc, startPipe, startEnd) {
    const res = { pipes: [], items: [], end: { kind: 'none' }, first: startEnd };
    let cur = { pipe: startPipe, end: startEnd };
    const seen = new Set();
    for (let guard = 0; guard < 80; guard++) {
      const p = cur.pipe;
      if (seen.has(p.id)) { res.end = { kind: 'loop' }; return res; }
      seen.add(p.id);
      res.pipes.push(p);
      const far = cur.end === 'from' ? p.to : p.from;
      if (!far) { res.end = { kind: 'free' }; return res; }
      if (far.port === 'tee') { res.end = { kind: 'tee', host: far.item }; return res; }
      const c = doc.get(far.item);
      if (!c || c.type !== 'component') { res.end = { kind: 'free' }; return res; }
      if (isPass(doc, c)) {
        res.items.push(c);
        const other = procPorts(doc, c).find(q => q.id !== far.port);
        const nx = other ? attached(doc, c.id, other.id).filter(a => a.pipe.id !== p.id && isProc(a.pipe)) : [];
        if (!nx.length) { res.end = { kind: 'dead', comp: c }; return res; }
        cur = nx[0];
        continue;
      }
      res.end = { kind: 'comp', comp: c, port: far.port };
      return res;
    }
    res.end = { kind: 'loop' };
    return res;
  }

  /* ================================================================================================================
   * Drawing -> topology
   * ============================================================================================================== */

  function extract(doc) {
    const T = { title: '', equipment: [], lines: [], instruments: [], offPage: [] };
    const out = { topology: T, represented: new Set(), refOf: new Map(), placeholder: new Map(), attachments: [], warnings: [], lineOfPipe: new Map(), offText: new Map(), tempNos: new Set() };
    const comps = doc.components();
    // drivers (motors, turbines) and other equipment without process nozzles are not nodes: they stay beside their machine
    const nodes = comps.filter(c => (isEquip(doc, c) && procPorts(doc, c).length) || isOff(c));
    // equipment and off-page connectors
    let ph = 0, op = 0;
    for (const c of nodes) {
      const def = defOf(doc, c);
      if (isOff(c)) {
        const ref = 'OPC-' + (++op);
        // a flag is an incoming stream when its line leaves it
        const dir = FLAG_RE.test(c.symbol) ? (attached(doc, c.id).some(a => isProc(a.pipe) && a.end === 'from') ? 'in' : 'out') : (c.symbol === 'conn.offpage.from' ? 'in' : 'out');
        const text = up((c.props && (c.props.stream || c.props.text)) || c.desc || (dir === 'in' ? 'FEED' : 'PRODUCT'));
        T.offPage.push({ id: ref, text, ref: up(c.props && c.props.ref), dir });
        out.refOf.set(c.id, ref);
        out.offText.set(c.id, text);
      } else {
        let ref = up(c.tag);
        if (!ref || out.refOf.size && Array.from(out.refOf.values()).indexOf(ref) >= 0) {
          ref = (def.tagPrefix || 'X') + '-' + (990 + (++ph));
          out.placeholder.set(ref, c.id);
        }
        T.equipment.push(Object.assign({ ref, kind: c.symbol, name: str(c.desc), props: clone(c.props || {}) }, c.scale && c.scale !== 1 ? { scale: c.scale } : {}));
        out.refOf.set(c.id, ref);
      }
      out.represented.add(c.id);
    }
    // process runs between nodes
    const runs = [];
    const seenRun = new Set();
    for (const c of nodes) {
      for (const p of procPorts(doc, c)) {
        for (const a of attached(doc, c.id, p.id).filter(x => isProc(x.pipe))) {
          const r = walk(doc, a.pipe, a.end);
          const key = r.pipes.map(q => q.id).sort().join('|');
          if (seenRun.has(key)) continue;
          seenRun.add(key);
          r.node = c; r.port = p.id;
          runs.push(r);
        }
      }
    }
    const lines = [];       // {L, run, src:{id,port}, dst:{id,port}}
    const pending = [];
    const pipeLine = new Map();
    const attachPipe = new Map();   // pipe of a run that ends on a non-node item (a drain on a nozzle) -> its nozzle
    const lineProps = (pipes) => {
      const main = pipes.slice().sort((x, y) => (y.lineNo ? 1 : 0) - (x.lineNo ? 1 : 0))[0] || {};
      const pr = main.props || {};
      const o = {};
      if (main.lineNo) o.lineNo = str(main.lineNo);
      if (main.lineType && lineGroup(main) !== 'signal' && main.lineType !== 'connection') o.lineType = main.lineType;
      for (const k of ['size', 'spec', 'fluid', 'insulation']) if (pr[k]) o[k] = str(pr[k]);
      return o;
    };
    const inlineOf = items => items.map(it => { out.represented.add(it.id); return Object.assign({ kind: it.symbol }, it.tag ? { tag: up(it.tag) } : {}, it.props && Object.keys(it.props).length ? { props: clone(it.props) } : {}); });
    for (const r of runs) {
      const srcFirst = r.first === 'from';
      if (r.end.kind === 'comp' && out.refOf.has(r.end.comp.id)) {
        const A = { id: r.node.id, port: r.port }, B = { id: r.end.comp.id, port: r.end.port };
        const [s, d] = srcFirst ? [A, B] : [B, A];
        const items = srcFirst ? r.items : r.items.slice().reverse();
        const L = Object.assign({ from: { ref: out.refOf.get(s.id), port: s.port }, to: { ref: out.refOf.get(d.id), port: d.port }, inline: inlineOf(items) }, lineProps(r.pipes));
        const rec = { L, run: r, src: s, dst: d };
        lines.push(rec);
        for (const q of r.pipes) pipeLine.set(q.id, rec);
      } else if (r.end.kind === 'tee') {
        pending.push(r);
      } else if (r.end.kind === 'comp' || r.end.kind === 'dead') {
        // something hangs on the node (a relief valve on a nozzle, a flag): kept, re-attached after the layout
        out.attachments.push({ node: r.node.id, port: r.port, comp: (r.end.comp || null), items: r.items });
        for (const q of r.pipes) attachPipe.set(q.id, { id: r.node.id, port: r.port });
      }
    }
    // branches that tee into a run: a header on the same nozzle as that run's far end
    for (let pass = 0; pass < 4 && pending.length; pass++) {
      for (let i = pending.length - 1; i >= 0; i--) {
        const r = pending[i];
        const host = pipeLine.get(r.end.host);
        const noz = !host && pass > 0 ? attachPipe.get(r.end.host) : null;   // tees into a drain line on a nozzle: share it
        if (!host && !noz) continue;
        pending.splice(i, 1);
        const srcFirst = r.first === 'from';
        const me = { id: r.node.id, port: r.port };
        const s = srcFirst ? me : (host ? host.src : noz), d = srcFirst ? (host ? host.dst : noz) : me;
        const items = srcFirst ? r.items : r.items.slice().reverse();
        const L = Object.assign({ from: { ref: out.refOf.get(s.id), port: s.port }, to: { ref: out.refOf.get(d.id), port: d.port }, inline: inlineOf(items) }, lineProps(r.pipes));
        if (L.lineNo && host && L.lineNo === host.L.lineNo) delete L.lineNo; // one number per header
        const rec = { L, run: r, src: s, dst: d, inherit: host ? host : null };
        lines.push(rec);
        for (const q of r.pipes) pipeLine.set(q.id, rec);
      }
    }
    for (const r of pending) out.warnings.push(`A line from ${r.node.tag || 'a connector'} ends on another line that could not be traced; it is redrawn from its own end only.`);
    // duplicate line numbers: AutoDraw numbers every line once
    const usedNo = new Set();
    for (const rec of lines) {
      if (!rec.L.lineNo) continue;
      const k = up(rec.L.lineNo);
      if (usedNo.has(k)) delete rec.L.lineNo; else usedNo.add(k);
    }
    // branch items on tees (relief valves, drains, vents, sample points, gauges on a line)
    for (const c of comps) {
      if (out.represented.has(c.id) || isInst(doc, c) || isEquip(doc, c) || isOff(c) || isPass(doc, c)) continue;
      const pps = procPorts(doc, c);
      for (const p of pps) {
        for (const a of attached(doc, c.id, p.id).filter(x => isProc(x.pipe))) {
          const r = walk(doc, a.pipe, a.end);
          if (r.end.kind !== 'tee' || r.items.length) continue;
          const host = pipeLine.get(r.end.host);
          if (!host) continue;
          // a branch item has nothing else connected (a relief valve piped back to a vessel stays as drawn)
          if (pps.some(q => q.id !== p.id && attached(doc, c.id, q.id).some(x => isProc(x.pipe)))) continue;
          host.L.inline.push(Object.assign({ kind: c.symbol }, c.tag ? { tag: up(c.tag) } : {}, c.props && Object.keys(c.props).length ? { props: clone(c.props) } : {}));
          out.represented.add(c.id);
          for (const q of r.pipes) out.lineOfPipe.set(q.id, host);
        }
        if (out.represented.has(c.id)) break;
      }
    }
    // every line gets a number for the mapping; temporary ones are cleared after the layout
    let tmp = 0;
    // a header branch without its own number carries the number of the line it tees into (as it did on the drawing)
    out.inheritNo = new Map();
    for (const rec of lines) {
      if (rec.L.lineNo) continue;
      rec.L.lineNo = 'TIDY-' + (9000 + (++tmp)); out.tempNos.add(rec.L.lineNo);
      let h = rec.inherit, guard = 0;
      while (h && guard++ < 6 && (!h.L.lineNo || out.tempNos.has(h.L.lineNo))) h = h.inherit;
      if (h && h.L.lineNo && !out.tempNos.has(h.L.lineNo)) out.inheritNo.set(rec.L.lineNo, h.L.lineNo);
    }
    T.lines = lines.map(x => x.L);
    for (const rec of lines) for (const q of rec.run.pipes) out.lineOfPipe.set(q.id, rec);
    // instruments
    extractInstruments(doc, out, lines);
    return out;
  }

  /** Instrument loops: controller + its transmitter + the valve it drives (signal lines), or single bubbles. */
  function extractInstruments(doc, out, lines) {
    const T = out.topology;
    const bubbles = doc.components().filter(c => isInst(doc, c) && fnOf(doc, c));
    const lineRef = rec => (rec.L.lineNo ? rec.L.lineNo : { from: rec.L.from.ref, to: rec.L.to.ref });
    // what a bubble measures: equipment / in-line item by its connection line, or the line it taps
    const measured = b => {
      for (const a of attached(doc, b.id)) {
        if (a.pipe.lineType !== 'connection' && !(lineGroup(a.pipe) !== 'signal')) continue;
        const far = a.end === 'from' ? a.pipe.to : a.pipe.from;
        if (!far) {
          // free end touching an equipment outline (AutoDraw draws level / pressure taps on a vessel wall this way)
          const pts = a.pipe.points || [];
          const p = a.end === 'from' ? pts[pts.length - 1] : pts[0];
          if (!p) continue;
          const px = Array.isArray(p) ? p[0] : p.x, py = Array.isArray(p) ? p[1] : p.y;
          let best = null, bd = 12;
          for (const c of doc.components()) {
            if (isInst(doc, c) || !(isEquip(doc, c) || out.refOf.has(c.id))) continue;
            const bb = bboxOf(doc, c);
            if (!bb) continue;
            const dx = Math.max(bb.x - px, 0, px - (bb.x + bb.w)), dy = Math.max(bb.y - py, 0, py - (bb.y + bb.h));
            const dist = Math.hypot(dx, dy);
            if (dist <= bd) { bd = dist; best = c; }
          }
          if (best && out.refOf.has(best.id)) return out.refOf.get(best.id);
          if (best && best.tag) return up(best.tag);
          continue;
        }
        if (far.port === 'tee') { const rec = out.lineOfPipe.get(far.item); if (rec) return lineRef(rec); continue; }
        const c = doc.get(far.item);
        if (!c || c.type !== 'component' || isInst(doc, c)) continue;
        if (out.refOf.has(c.id)) return out.refOf.get(c.id);
        if (c.tag && out.represented.has(c.id)) return up(c.tag);
        // an untagged in-line element: the line it sits on
        const pp = attached(doc, c.id).find(x => isProc(x.pipe));
        const rec = pp && out.lineOfPipe.get(pp.pipe.id);
        if (rec) return lineRef(rec);
      }
      return null;
    };
    const signalPeers = b => {
      const res = [];
      for (const a of attached(doc, b.id)) {
        if (lineGroup(a.pipe) !== 'signal') continue;
        const far = a.end === 'from' ? a.pipe.to : a.pipe.from;
        const c = far && far.port !== 'tee' ? doc.get(far.item) : null;
        if (c && c.type === 'component') res.push({ comp: c, lineType: a.pipe.lineType });
      }
      return res;
    };
    const done = new Set();
    const locOf = c => str((c.props && c.props.loc) || '') || null;
    // controllers first
    for (const c of bubbles) {
      const fn = fnOf(doc, c);
      if (!CTRL_RE.test(fn) || fn.length < 2) continue;
      const peers = signalPeers(c);
      const sensor = peers.map(x => x.comp).find(x => isInst(doc, x) && /T$/.test(fnOf(doc, x)) && fnOf(doc, x).charAt(0) === fn.charAt(0));
      const valve = peers.map(x => x.comp).find(x => !isInst(doc, x) && x.tag && out.represented.has(x.id));
      const on = (sensor && measured(sensor)) || measured(c) || (valve ? up(valve.tag) : null);
      if (!on) continue;
      const I = { fn, loop: str(c.props && c.props.loop), on, transmitter: !!sensor };
      if (locOf(c)) I.loc = locOf(c);
      if (valve) I.controls = up(valve.tag);
      const sig = peers.find(x => x.comp === valve);
      if (sig && sig.lineType) I.signal = sig.lineType;
      T.instruments.push(I);
      done.add(c.id); out.represented.add(c.id);
      if (sensor) { done.add(sensor.id); out.represented.add(sensor.id); }
    }
    for (const c of bubbles) {
      if (done.has(c.id)) continue;
      const on = measured(c);
      if (!on) continue;
      const I = { fn: fnOf(doc, c), loop: str(c.props && c.props.loop), on, transmitter: false };
      if (locOf(c)) I.loc = locOf(c);
      T.instruments.push(I);
      out.represented.add(c.id);
    }
  }

  /* ================================================================================================================
   * Plan: layout + mapping back onto the drawing
   * ============================================================================================================== */

  function bboxOf(doc, it) { return safe(() => PID.Model.itemBBox(it, doc), null); }

  /** Control-valve bypasses the layout engine cannot express: a kept valve whose two process lines both tee into other
   *  lines, next to a control valve. apply() removes the old loop and draws the bypass again round the re-laid valve
   *  (the Check's own bypass fix), keeping the bypass valve's tag and data. -> [{valve, tag, props, symbol, cv}] */
  function bypassGroups(doc, keptIds) {
    const out = [];
    const cvs = doc.components().filter(c => { const ps = (defOf(doc, c).ports || []).map(p => p.id); return ps.includes('sig') && ps.includes('in') && ps.includes('out'); });
    if (!cvs.length) return out;
    for (const id of keptIds || []) {
      const v = doc.get(id);
      if (!v || v.type !== 'component' || isInst(doc, v) || isEquip(doc, v)) continue;
      const proc = attached(doc, v.id).filter(a => isProc(a.pipe));
      if (proc.length !== 2) continue;
      const tees = proc.every(a => { const far = a.end === 'from' ? a.pipe.to : a.pipe.from; return far && far.port === 'tee'; });
      if (!tees) continue;
      let best = null, bd = Infinity;
      for (const c of cvs) { const d = Math.hypot(c.x - v.x, c.y - v.y); if (d < bd) { bd = d; best = c; } }
      if (!best || bd > 200) continue;
      const [a, b] = proc.map(x => look(x.pipe));
      out.push({ valve: v.id, tag: v.tag || '', props: clone(v.props || {}), symbol: v.symbol, cv: best.id, look: look(v), lines: a.layer === b.layer && a.color === b.color ? a : {} });
    }
    return out;
  }

  /** Inside apply (no commit): draw each recorded bypass again. Returns the tags that could not be redrawn. */
  function redrawBypasses(doc, groups) {
    const failed = [];
    const rule = PID.Lint && (PID.Lint.RULES || []).find(r => r.id === 'cv.bypass');
    if (!rule || !rule.fix || !groups || !groups.length) return failed;
    for (const g of groups) {
      if (!doc.get(g.cv) || !doc.get(g.valve)) continue;
      const pipes = attached(doc, g.valve).map(a => a.pipe.id);
      const back = doc.mark();
      doc.remove([g.valve].concat(pipes));
      const before = new Set(doc.components().map(c => c.id));
      const iss = safe(() => PID.Lint.run(doc, { rules: ['cv.bypass'] }), []).find(i => i.fixable && (i.items || [])[0] === g.cv);
      const ok = iss ? safe(() => rule.fix(doc, iss), false) : false;
      const fresh = doc.components().filter(c => !before.has(c.id) && /globe/.test(c.symbol));
      if (!ok || !fresh.length) {
        // no room for a clean bypass: keep the old one rather than lose the valve
        back();
        failed.push(g.tag || g.valve);
        continue;
      }
      doc.update(fresh[0].id, Object.assign({ tag: g.tag || fresh[0].tag, props: Object.assign({}, fresh[0].props, g.props) }, g.look));
      for (const a of attached(doc, fresh[0].id)) doc.update(a.pipe.id, g.lines || {});
    }
    return failed;
  }

  const look = it => ({ layer: it.layer || null, color: it.color || null });

  /** Redrawn lines and untagged in-line items are new items. They take the layer and colour that everything they replace
   *  has in common: the pieces of the line (same number), the links between the same two items, the impulse lines of the
   *  instrument (they may end elsewhere now), or the items of that kind on the line. Returns the numbers of the lines
   *  whose pieces were on different layers. */
  function keepLooks(doc, X, items) {
    const olds = new Map(), mixed = new Set();
    const put = (key, it) => { if (olds.has(key)) olds.get(key).push(look(it)); else olds.set(key, [look(it)]); };
    const link = p => 'link ' + [p.from, p.to].map(e => (!e ? 'free' : e.port === 'tee' ? 'tee' : e.item)).sort().join(' ');
    const impulse = p => (p.lineType === 'connection' ? [p.from, p.to].filter(e => e && e.port !== 'tee').map(e => 'impulse ' + e.item) : []);
    for (const p of doc.pipes()) {
      const rec = X.lineOfPipe.get(p.id);
      for (const key of [rec ? 'line ' + rec.L.lineNo : link(p)].concat(impulse(p))) put(key, p);
    }
    for (const rec of new Set(X.lineOfPipe.values())) for (const c of rec.run.items) put(`item ${c.symbol} ${rec.L.lineNo}`, c);
    const take = (it, key) => {
      const list = olds.get(key) || [];
      for (const k of list.length ? ['layer', 'color'] : []) {
        if (list.every(o => o[k] === list[0][k])) { if (list[0][k]) it[k] = list[0][k]; } else if (k === 'layer') mixed.add(it.lineNo || '');
      }
    };
    const lineAt = new Map();
    for (const p of items) {
      if (p.type !== 'pipe') continue;
      take(p, ['line ' + p.lineNo, link(p)].concat(impulse(p)).find(key => olds.has(key)));
      for (const e of [p.from, p.to]) if (e && e.port !== 'tee') lineAt.set(e.item, p.lineNo);
    }
    for (const c of items) if (c.type === 'component' && !doc.get(c.id)) take(c, `item ${c.symbol} ${lineAt.get(c.id)}`);
    return Array.from(mixed).map(n => (!n || X.tempNos.has(n) ? 'a line without a number' : n));
  }

  /** Data of a line that the layout engine does not know (stream data …) goes on every piece of the redrawn line. */
  function keepData(X, items) {
    const data = new Map();
    for (const rec of new Set(X.lineOfPipe.values())) data.set(rec.L.lineNo, Object.assign({}, ...rec.run.pipes.map(p => p.props || {}).reverse()));
    for (const p of items) if (p.type === 'pipe' && data.has(p.lineNo)) p.props = Object.assign(clone(data.get(p.lineNo)), p.props);
  }

  function plan(doc, opts = {}) {
    doc = doc || appDoc();
    const res = { ok: false, errors: [], warnings: [], stats: {} };
    if (!doc) { res.errors.push('No drawing is open.'); return res; }
    if (!PID.AutoDraw || !PID.AutoDraw.layout) { res.errors.push('The layout engine (AutoDraw) is not loaded.'); return res; }
    const X = extract(doc);
    res.extract = X;
    const T = X.topology;
    if (!T.equipment.length) { res.errors.push('There is no equipment on the drawing to lay out.'); return res; }
    const sheet = doc.sheet || {};
    const lay = safe(() => PID.AutoDraw.layout(T, { mode: 'replace', legend: sheet.showLegend !== false, header: !!sheet.showEquipmentHeader, noWrap: opts.wrap === false }), null);
    if (!lay || !lay.ok) { res.errors.push(...((lay && lay.errors) || ['The layout failed.'])); return res; }
    res.layout = lay;
    res.warnings.push(...X.warnings, ...(lay.warnings || []).filter(w => !/already exists|reused/.test(w)));
    // map new components onto the old ones (by tag; placeholders for untagged equipment)
    const oldByTag = new Map();
    for (const c of doc.components()) if (c.tag && X.represented.has(c.id)) { const k = up(c.tag); if (!oldByTag.has(k)) oldByTag.set(k, c); }
    const offOld = doc.components().filter(isOff);
    const idMap = new Map();  // new id -> old id
    const portMap = new Map(); // 'oldId|connector port' -> flag port
    const items = lay.items.map(it => clone(it));
    const usedOld = new Set();
    for (const it of items) {
      if (it.type !== 'component') continue;
      let old = null;
      const ph = X.placeholder.get(up(it.tag));
      if (ph) { old = doc.get(ph); it.tag = old ? str(old.tag) : it.tag; }
      else if (it.tag && oldByTag.has(up(it.tag))) old = oldByTag.get(up(it.tag));
      else if (OFF_RE.test(it.symbol)) {
        const txt = up(it.props && it.props.stream);
        old = offOld.find(o => !usedOld.has(o.id) && (o.symbol === it.symbol || FLAG_RE.test(o.symbol)) && X.offText.get(o.id) === txt);
      }
      if (!old || usedOld.has(old.id)) continue;
      usedOld.add(old.id);
      idMap.set(it.id, old.id);
      if (old.color) it.color = old.color;
      if (old.layer) it.layer = old.layer;
      if (FLAG_RE.test(old.symbol) && OFF_RE.test(it.symbol)) {
        // the stream flag comes back in the connector's place: its line port where the connector's port is
        const np = PID.Symbols.portsWorld(it, PID.Symbols.get(it.symbol))[0];
        const syms = [old.symbol, old.symbol === 'conn.flag.right' ? 'conn.flag.left' : 'conn.flag.right'];
        for (const sym of syms) {
          const def = PID.Symbols.get(sym);
          if (!def || !np) continue;
          const pr = { type: 'component', symbol: sym, x: 0, y: 0, rot: 0, flipX: false, flipY: false, scale: 1 };
          const q = PID.Symbols.portsWorld(pr, def).find(k => k.dir === np.dir);
          if (!q) continue;
          portMap.set(old.id + '|' + np.id, q.id);
          Object.assign(it, { symbol: sym, x: Math.round((np.x - q.x) * 1000) / 1000, y: Math.round((np.y - q.y) * 1000) / 1000, rot: 0, flipX: false, flipY: false, props: clone(old.props || {}) });
          break;
        }
        it.id = old.id;
        continue;
      }
      it.id = old.id;
      // what the drawing says stays: tag, description, properties (colour and layer: above)
      it.tag = old.tag || it.tag || '';
      it.desc = old.desc !== undefined ? old.desc : it.desc;
      if (old.showDesc !== undefined && !doc.sheet.showEquipmentHeader) it.showDesc = old.showDesc;
      it.props = Object.assign({}, it.props || {}, clone(old.props || {}));
      if (old.showTag !== undefined) it.showTag = old.showTag;
    }
    const remap = c => {
      if (!c || !idMap.has(c.item)) return c;
      const id = idMap.get(c.item);
      return Object.assign({}, c, { item: id, port: portMap.get(id + '|' + c.port) || c.port });
    };
    for (const it of items) if (it.type === 'pipe') { it.from = remap(it.from); it.to = remap(it.to); }
    keepData(X, items);
    const mixed = keepLooks(doc, X, items);
    if (mixed.length) res.warnings.push(`Parts of ${mixed.slice(0, 6).join(', ')}${mixed.length > 6 ? ' …' : ''} were on different layers; the redrawn line is on its automatic layer.`);
    // which old items go: represented components and every pipe among them
    const removeIds = new Set();
    for (const id of X.represented) removeIds.add(id);
    const keptComps = doc.components().filter(c => !removeIds.has(c.id));
    for (const p of doc.pipes()) {
      const ends = [p.from, p.to].filter(Boolean);
      const touchesKept = ends.some(e => e.port !== 'tee' && keptComps.some(k => k.id === e.item));
      if (!touchesKept) removeIds.add(p.id);
    }
    // pipes kept (on kept items): tee ends on removed lines are dropped by the doc; hangers move with their host
    const moves = [];
    for (const k of keptComps) {
      const host = hostOf(doc, k, removeIds);
      if (!host) continue;
      const oldHost = doc.get(host);
      const nw = items.find(i => i.id === host);
      if (!oldHost || !nw) continue;
      const dx = nw.x - oldHost.x, dy = nw.y - oldHost.y;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) moves.push({ id: k.id, patch: { x: Math.round((k.x + dx) * 1000) / 1000, y: Math.round((k.y + dy) * 1000) / 1000 } });
    }
    // kept pipes that teed into a line which is redrawn: they re-tee onto the new line (same number)
    const reTee = [];
    for (const p of doc.pipes()) {
      if (removeIds.has(p.id)) continue;
      for (const end of ['from', 'to']) {
        const c = p[end];
        if (!c || c.port !== 'tee' || !removeIds.has(c.item)) continue;
        const rec = X.lineOfPipe.get(c.item);
        if (rec && rec.L.lineNo) reTee.push({ pipe: p.id, end, lineNo: rec.L.lineNo });
      }
    }
    res.reTee = reTee;
    res.signalled = doc.components().map(c => { const s = attached(doc, c.id, 'sig').find(x => lineGroup(x.pipe) === 'signal'); return s && { id: c.id, line: Object.assign(look(s.pipe), { lineType: s.pipe.lineType }) }; }).filter(Boolean);
    res.tempNos = Array.from(X.tempNos);
    res.inheritNo = Array.from(X.inheritNo || []);
    res.items = items;
    res.removeIds = Array.from(removeIds).filter(id => doc.get(id) && !(doc.get(id).type === 'block' || doc.get(id).type === 'text' || doc.get(id).type === 'shape'));
    res.moves = moves;
    res.kept = keptComps.map(c => c.id);
    res.bypasses = bypassGroups(doc, res.kept);
    res.attachments = X.attachments;
    // everything is laid out anew: that cannot be done around locked items
    const goes = id => removeIds.has(id) || moves.some(m => m.id === id);
    const held = doc.pipes().filter(p => p.locked && !removeIds.has(p.id) && [p.from, p.to].some(e => e && goes(e.item))).map(p => p.id); // its own lock: it does not follow
    const touched = new Set(res.removeIds.concat(held, moves.map(m => m.id), ...res.bypasses.map(b => [b.valve].concat(attached(doc, b.valve).map(a => a.pipe.id)))));
    const locked = Array.from(touched).map(id => doc.get(id)).filter(it => PID.isLocked(it, doc));
    if (locked.length) {
      const names = Array.from(new Set(locked.map(it => it.tag || it.lineNo || (it.type === 'pipe' ? 'a line' : defOf(doc, it).name))));
      res.errors.push(`Locked items cannot be moved: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}. Unlock them, or their layer in View ▸ Layers, first.`);
      return res;
    }
    const sh = lay.sheet || {};
    res.sheet = {};
    if (sh.size && sh.size !== sheet.size) res.sheet.size = sh.size;
    if (sh.orientation && sh.orientation !== sheet.orientation) res.sheet.orientation = sh.orientation;
    res.stats = {
      equipment: T.equipment.length, lines: T.lines.length, instruments: T.instruments.length,
      inline: T.lines.reduce((s, l) => s + l.inline.length, 0), kept: keptComps.length,
      notes: doc.items.filter(i => i.type === 'text' || i.type === 'shape').length,
      sizeFrom: sheet.size, sizeTo: sh.size || sheet.size,
    };
    // nothing tagged may silently disappear
    const placedTags = new Set(items.filter(i => i.type === 'component' && i.tag).map(i => up(i.tag)));
    const lost = doc.components().filter(c => c.tag && X.represented.has(c.id) && !placedTags.has(up(c.tag)) && !isInst(doc, c));
    if (lost.length) res.warnings.unshift(`Could not be placed by the layout and will be missing: ${lost.slice(0, 8).map(c => c.tag).join(', ')}${lost.length > 8 ? ' …' : ''}. Check the result or undo.`);
    res.stats.lost = lost.length;
    if (keptComps.length) res.warnings.push(`${keptComps.length} item${keptComps.length === 1 ? '' : 's'} could not be expressed as equipment, lines or loops and stay${keptComps.length === 1 ? 's' : ''} with ${keptComps.length === 1 ? 'its' : 'their'} equipment: ${keptComps.slice(0, 6).map(c => c.tag || defOf(doc, c).name).join(', ')}${keptComps.length > 6 ? ' …' : ''}.`);
    res.ok = true;
    return res;
  }

  /** The represented component a kept item hangs on (through its own pipes, or the machine a driver sits beside). */
  function hostOf(doc, k, removeIds) {
    if (!defOf(doc, k).equipment) return hostByPipe(doc, k, removeIds);
    // a motor / driver: the nearest represented machine (pumps, compressors, agitated vessels) within reach
    const kb = bboxOf(doc, k);
    if (!kb) return null;
    const kc = [kb.x + kb.w / 2, kb.y + kb.h / 2];
    let best = null;
    for (const id of removeIds) {
      const c = doc.get(id);
      if (!c || c.type !== 'component' || c.id === k.id || !isEquip(doc, c)) continue;
      const b = bboxOf(doc, c);
      if (!b) continue;
      const dx = Math.max(b.x - kc[0], 0, kc[0] - (b.x + b.w)), dy = Math.max(b.y - kc[1], 0, kc[1] - (b.y + b.h));
      const d = Math.hypot(dx, dy);
      if (d < 140 && (!best || d < best.d)) best = { d, id };
    }
    return best ? best.id : hostByPipe(doc, k, removeIds);
  }

  function hostByPipe(doc, k, removeIds) {
    for (const a of attached(doc, k.id)) {
      const far = a.end === 'from' ? a.pipe.to : a.pipe.from;
      if (!far) continue;
      if (far.port === 'tee') {
        const p = doc.get(far.item);
        const e = p && [p.from, p.to].find(x => x && x.port !== 'tee' && removeIds.has(x.item) && doc.get(x.item) && doc.get(x.item).type === 'component');
        if (e) return e.item;
        continue;
      }
      if (removeIds.has(far.item) && doc.get(far.item) && doc.get(far.item).type === 'component') return far.item;
    }
    return null;
  }

  /** Kept pipes whose tee host was redrawn: the end goes onto the nearest piece of the new line with that number. */
  function reattach(doc, P) {
    const G = PID.Geom;
    for (const t of P.reTee || []) {
      const p = doc.get(t.pipe);
      if (!p || p.type !== 'pipe' || p.points.length < 2) continue;
      const hosts = doc.pipes().filter(q => q.id !== p.id && q.lineNo === t.lineNo);
      if (!hosts.length) continue;
      const pts = p.points.map(q => q.slice());
      const far = t.end === 'from' ? pts[pts.length - 1] : pts[0];
      let best = null;
      for (const h of hosts) {
        for (let i = 0; i < h.points.length - 1; i++) {
          const a = h.points[i], b = h.points[i + 1];
          const d = G.distToSegment({ x: far[0], y: far[1] }, { x: a[0], y: a[1] }, { x: b[0], y: b[1] });
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const tt = Math.min(Math.max(d.t, L > 30 ? 12 / L : 0.5), L > 30 ? 1 - 12 / L : 0.5);
          const pt = [Math.round(a[0] + (b[0] - a[0]) * tt), Math.round(a[1] + (b[1] - a[1]) * tt)];
          const dd = Math.hypot(pt[0] - far[0], pt[1] - far[1]);
          if (!best || dd < best.d) best = { d: dd, pt, host: h };
        }
      }
      if (!best) continue;
      let route = null;
      if (PID.Route && PID.Route.ortho) route = safe(() => PID.Route.ortho(best.pt, 'any', far, 'any', { grid: 0 }), null);
      if (!route || route.length < 2) route = [best.pt, [far[0], best.pt[1]], far];
      const np = t.end === 'from' ? route : route.slice().reverse();
      const patch = { points: np };
      patch[t.end] = { item: best.host.id, port: 'tee' };
      doc.update(p.id, patch);
    }
  }

  /** Kept pipes get their ends back on re-added components. A nozzle that the new layout already uses for a line is
   *  not shared: the kept pipe tees into that line a little way from the nozzle instead. -> ids of components touched */
  function restoreEnds(doc, P, ends) {
    const G = PID.Geom;
    const newIds = new Set(P.items.map(i => i.id));
    const touched = [];
    for (const e of ends) {
      const p = doc.get(e.pipe), c = doc.get(e.conn.item);
      if (!p || p.type !== 'pipe' || !c) continue;
      const ports = PID.Symbols.portsWorld(c, defOf(doc, c));
      const port = ports.find(q => q.id === e.conn.port);
      if (!port) continue;
      const rival = doc.pipes().find(q => q.id !== p.id && newIds.has(q.id) && [q.from, q.to].some(k => k && k.item === c.id && k.port === e.conn.port));
      if (!rival || !G || !G.distToSegment || isProc(p) === false) {
        const patch = {}; patch[e.end] = clone(e.conn);
        doc.update(p.id, patch);
        touched.push(c.id);
        continue;
      }
      // tee into the rival line on its first straight piece off the nozzle
      const pts = rival.to && rival.to.item === c.id && rival.to.port === e.conn.port ? rival.points.slice().reverse() : rival.points;
      const a = pts[0], b = pts[1] || pts[0];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const t = L > 0 ? Math.min(Math.max(30, L * 0.35), Math.max(L - 14, L / 2)) / L : 0;
      const tee = [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t)];
      const own = p.points.map(q => q.slice());
      const far = e.end === 'from' ? own[own.length - 1] : own[0];
      let route = PID.Route && PID.Route.ortho ? safe(() => PID.Route.ortho(tee, 'any', far, 'any', { grid: 0 }), null) : null;
      if (!route || route.length < 2) route = [tee, [far[0], tee[1]], far];
      const patch = { points: e.end === 'from' ? route : route.slice().reverse() };
      patch[e.end] = { item: rival.id, port: 'tee' };
      doc.update(p.id, patch);
    }
    return touched;
  }

  const SCORE_RULES = ['equip.overlap', 'pipe.dangling', 'sheet.bounds', 'port.unconnected', 'line.mismatch'];
  /** Layout problems of a drawing (JSON or doc): overlapping symbols, loose lines, items off the sheet. */
  function score(src) {
    if (!PID.Lint || !PID.Lint.run) return null;
    const d = src && src.toJSON ? src : safe(() => new PID.Doc(src, { silent: true }), null);
    if (!d) return null;
    const iss = safe(() => PID.Lint.run(d, { rules: SCORE_RULES }), null);
    if (!iss) return null;
    const out = { total: iss.length, overlap: 0, loose: 0, off: 0 };
    for (const i of iss) { if (i.rule === 'equip.overlap') out.overlap++; else if (i.rule === 'sheet.bounds') out.off++; else out.loose++; }
    return out;
  }

  /** The drawing after the plan, as JSON (for the preview; no change to the doc). */
  function afterJSON(doc, P) {
    const j = doc.toJSON();
    const rm = new Set(P.removeIds);
    const mv = new Map(P.moves.map(m => [m.id, m.patch]));
    j.items = j.items.filter(i => !rm.has(i.id)).map(i => (mv.has(i.id) ? Object.assign(i, mv.get(i.id)) : i)).concat(clone(P.items));
    if (P.sheet.size) { j.sheet.size = P.sheet.size; if (PID.SheetSizes && PID.SheetSizes.dims) { const d = PID.SheetSizes.dims(P.sheet.size, P.sheet.orientation || j.sheet.orientation || 'landscape'); if (d) { j.sheet.width = d[0]; j.sheet.height = d[1]; } } }
    if (P.sheet.orientation) j.sheet.orientation = P.sheet.orientation;
    return j;
  }

  /** Apply a plan as one undo step. -> {ok, ids} */
  function apply(P, opts = {}) {
    const doc = opts.doc || appDoc();
    if (!doc || !P || !P.ok) return { ok: false };
    const before = new Set(doc.items.map(i => i.id));
    // kept pipes on components that come back with the same id (equipment, connectors): their ends are restored below
    const back = new Set(P.items.filter(i => i.type === 'component').map(i => i.id));
    const rm0 = new Set(P.removeIds);
    const ends = [];
    for (const p of doc.pipes()) {
      if (rm0.has(p.id)) continue;
      for (const end of ['from', 'to']) { const c = p[end]; if (c && c.port !== 'tee' && rm0.has(c.item) && back.has(c.item)) ends.push({ pipe: p.id, end, conn: clone(c) }); }
    }
    const flags = PID.ProcData ? safe(() => PID.ProcData.takeFlags(doc), []) : [];
    if (P.removeIds.length) doc.remove(P.removeIds);
    if (Object.keys(P.sheet).length) doc.setSheet(P.sheet);
    doc.add(clone(P.items));
    if (P.moves.length) doc.updateMany(P.moves.filter(m => doc.get(m.id)));
    const restored = restoreEnds(doc, P, ends);
    reattach(doc, P);
    // temporary line numbers (lines that had none) are cleared again
    const tmp = new Set(P.tempNos || []);
    const inh = new Map(P.inheritNo || []);
    const clear = doc.pipes().filter(p => tmp.has(p.lineNo)).map(p => ({ id: p.id, patch: { lineNo: inh.get(p.lineNo) || '', showLabel: false } }));
    if (clear.length) doc.updateMany(clear);
    const live = doc === appDoc() && PID.Pipes && PID.Pipes.followComponents;
    let bypassKept = [];
    // kept items (relief valves on nozzles, flags, odd items) moved with their equipment: their lines follow,
    // and anything that now sits on a symbol moves to a clear spot (smart placement)
    if (live && (P.kept.length || restored.length)) safe(() => PID.Pipes.followComponents(Array.from(new Set(P.kept.concat(restored)))));
    if (PID.Placement && PID.Placement.settle && live) {
      safe(() => PID.Placement.settle(doc, P.kept, { drivers: true }), 0);
      // bubbles of a crowded hub (a reactor with many nozzles) that landed on a symbol move to a clear spot
      safe(() => PID.Placement.settle(doc, P.items.filter(i => i.type === 'component' && !P.kept.includes(i.id)).map(i => i.id)), 0);
    }
    // control valves that had a signal line and lost it (a controller driving two valves): connect them again
    if (PID.Lint && PID.Lint.run && live) {
      const had = new Map((P.signalled || []).map(s => [s.id, s.line]));
      const iss = safe(() => PID.Lint.run(doc, { rules: ['cv.signal'] }), []).filter(i => i.fixable && had.has(i.items[0]));
      const rule = (PID.Lint.RULES || []).find(r => r.id === 'cv.signal');
      if (rule && rule.fix) for (const is of iss) {   // no commit: part of this step
        if (safe(() => rule.fix(doc, is), false)) for (const a of attached(doc, is.items[0], 'sig')) doc.update(a.pipe.id, had.get(is.items[0]));
      }
      // small items the layout left on a symbol (a valve under a vessel outline): the check's own "move apart"
      const ov = safe(() => PID.Lint.run(doc, { rules: ['equip.overlap'] }), []);
      const orule = (PID.Lint.RULES || []).find(r => r.id === 'equip.overlap');
      if (orule && orule.fix) {
        for (const is of ov) {
          const mv = is.data && doc.get(is.data.move);
          if (mv && !defOf(doc, mv).equipment) safe(() => orule.fix(doc, is), false);
        }
      }
      // control-valve bypasses the layout could not express are drawn again round the re-laid valves
      if (P.bypasses && P.bypasses.length) bypassKept = safe(() => redrawBypasses(doc, P.bypasses), []);
    }
    if (flags.length) safe(() => PID.ProcData.putFlags(doc, flags));
    if (opts.dryRun) return { ok: true, ids: [] };
    doc.commit(opts.label || 'Tidy up layout');
    const ids = doc.items.filter(i => !before.has(i.id)).map(i => i.id);
    safe(() => { if (PID.Editor && PID.Editor.zoomFit) PID.Editor.zoomFit(); });
    return { ok: true, ids, bypassKept };
  }

  /** The exact result of a plan (with the clean-up passes that need the live drawing) without changing anything:
   *  applied without commit, read, and the drawing restored. -> {json, score} | null */
  function dryRun(P) {
    const doc = appDoc();
    if (!doc || !P || !P.ok) return null;
    const snap = doc.toJSON();
    const sel = PID.Editor && PID.Editor.selection ? PID.Editor.selection.slice() : [];
    let out = null;
    try {
      apply(P, { dryRun: true });
      out = { json: doc.toJSON(), score: score(doc) };
    } catch (e) {
      console.error('[PID.Tidy] preview', e);
    } finally {
      doc.load(clone(snap), 'undo');
      if (sel.length && PID.Editor && PID.Editor.select) safe(() => PID.Editor.select(sel.filter(id => doc.get(id))));
    }
    return out;
  }

  /* ================================================================================================================
   * Preview dialog
   * ============================================================================================================== */

  const ICON = '<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><path d="M14.5 17.5h6M17.5 14.5v6"/>';
  const UI = PID.UI;
  if (UI && UI.registerIcon && !UI.hasIcon('tidy')) UI.registerIcon('tidy', ICON);

  function thumb(json) {
    const r = safe(() => PID.Export && PID.Export.buildSVG ? PID.Export.buildSVG(json, { thumbnail: true, maxWidth: 400, maxHeight: 290 }) : null, null);
    if (!r || !r.svg) return UI.el('div', { class: 'tidy-thumb-empty' }, 'Preview unavailable');
    r.svg.removeAttribute('width'); r.svg.removeAttribute('height');
    r.svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    return r.svg;
  }

  /** 'Layout problems 6 → 2' (overlapping symbols, loose lines, items off the sheet), green when better. */
  function qualityChip(a, b) {
    if (!a || !b) return null;
    const cls = b.total < a.total ? 'tidy-chip-good' : b.total > a.total ? 'tidy-chip-bad' : '';
    const tip = n => `${n.overlap} overlapping, ${n.loose} loose / mismatched, ${n.off} off the sheet`;
    return UI.el('span', { class: 'tidy-chip ' + cls, title: `Now: ${tip(a)}
Tidied: ${tip(b)}` }, 'Layout problems ', UI.el('b', null, `${a.total} → ${b.total}`));
  }

  let dlg = null;
  function open(opts = {}) {
    const doc = appDoc();
    if (!doc || !UI) return null;
    if (dlg) { safe(() => dlg.close()); dlg = null; }
    const state = { wrap: opts.wrap !== false, plan: null, now: safe(() => score(doc), null) };
    const body = UI.el('div', { class: 'tidy' });
    const render = () => {
      state.plan = plan(doc, { wrap: state.wrap });
      const P = state.plan;
      body.textContent = '';
      body.appendChild(UI.el('p', { class: 'tidy-lead' }, 'Re-lays out the drawing with the automatic layout engine. Tags, descriptions, properties, line numbers and connections are kept; notes, texts and tables stay where they are. One undo step.'));
      if (!P.ok) {
        body.appendChild(UI.el('div', { class: 'tidy-error', role: 'alert' }, UI.el('span', { html: UI.icon('alert', 16) }), UI.el('span', null, P.errors.join(' '))));
        if (dlg) { const b = dlg.el.querySelector('.tidy-apply'); if (b) b.disabled = true; }
        return;
      }
      const s = P.stats;
      const dry = safe(() => dryRun(P), null);
      const grid = UI.el('div', { class: 'tidy-compare' },
        UI.el('figure', { class: 'tidy-fig' }, UI.el('div', { class: 'tidy-thumb' }, thumb(doc.toJSON())), UI.el('figcaption', null, `Now · ${s.sizeFrom || ''}`)),
        UI.el('div', { class: 'tidy-arrow', html: UI.icon('arrow-right', 20), 'aria-hidden': 'true' }),
        UI.el('figure', { class: 'tidy-fig tidy-fig-after' }, UI.el('div', { class: 'tidy-thumb' }, thumb(dry ? dry.json : afterJSON(doc, P))), UI.el('figcaption', null, `Tidied · ${s.sizeTo || ''}`)));
      body.appendChild(grid);
      const chip = (n, label) => UI.el('span', { class: 'tidy-chip' }, UI.el('b', null, String(n)), ' ' + label);
      body.appendChild(UI.el('div', { class: 'tidy-stats' }, chip(s.equipment, 'equipment'), chip(s.lines, 'lines'), chip(s.inline, 'in-line items'), chip(s.instruments, 'loops / instruments'),
        s.kept ? chip(s.kept, 'kept as is') : null, s.sizeFrom !== s.sizeTo ? UI.el('span', { class: 'tidy-chip tidy-chip-warn' }, `Sheet ${s.sizeFrom} → ${s.sizeTo}`) : null,
        qualityChip(state.now, dry ? dry.score : safe(() => score(afterJSON(doc, P)), null))));
      const optRow = UI.el('label', { class: 'tidy-opt' },
        UI.el('input', { type: 'checkbox', checked: state.wrap, onChange: e => { state.wrap = !!e.target.checked; render(); } }),
        UI.el('span', null, 'Wrap long trains onto several rows (fills the sheet, keeps it small)'));
      body.appendChild(optRow);
      const warns = P.warnings.filter(Boolean).slice(0, 6);
      if (warns.length) body.appendChild(UI.el('ul', { class: 'tidy-warn' }, ...warns.map(w => UI.el('li', null, w))));
      if (dlg) { const b = dlg.el.querySelector('.tidy-apply'); if (b) b.disabled = false; }
    };
    render();
    dlg = UI.modal({
      title: 'Tidy up layout', body, width: 900, className: 'tidy-modal',
      buttons: [
        { label: 'Cancel' },
        { label: 'Tidy up', primary: true, onClick: () => {
          if (!state.plan || !state.plan.ok) return false;
          const r = apply(state.plan);
          if (r.ok) UI.toast('Layout tidied — Ctrl+Z undoes it.', { type: 'success' });
          return undefined;
        } },
      ],
      onClose: () => { dlg = null; },
    });
    const btns = dlg && dlg.el ? dlg.el.querySelectorAll('button') : [];
    for (const b of btns) if (/Tidy up/.test(b.textContent)) { b.classList.add('tidy-apply'); b.disabled = !(state.plan && state.plan.ok); }
    return dlg;
  }

  /* ================================================================================================================
   * Command
   * ============================================================================================================== */

  if (PID.Commands && PID.Commands.register) {
    PID.Commands.register('tools.tidy', {
      label: 'Tidy up layout…', icon: 'tidy', group: 'tools', shortcut: 'Alt+Shift+T',
      enabled: () => { const d = appDoc(); return !!(d && PID.AutoDraw && d.components().some(c => isEquip(d, c))); },
      run: a => open(isObj(a) ? a : {}),
    });
  }

  PID.Tidy = { extract, plan, apply, dryRun, open, afterJSON, score };
})(window.PID);
