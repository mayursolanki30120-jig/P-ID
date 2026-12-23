/* P&ID Designer — layout quality: smart placement, automatic line labels, AutoDraw tuning.
 *
 *   PID.Placement     free-space search for items that are added to an existing drawing (relief valves, branch items,
 *                     instrument bubbles), room for a valve right at a pump discharge (downstream items slide along the
 *                     line), bypasses that route round bends, a final "settle" pass that moves new small items off
 *                     other symbols.
 *   PID.LabelLayout   automatic line-number labels: every label is placed on the stretch and side of its line where it
 *                     covers no symbol, valve, tag, text or other label (render.js asks for the positions).
 *   PID.AutoDrawPlus  hooks called by PID.AutoDraw: in-line order at pump discharges (check valve first), the control
 *                     valve of parallel pumps on the common header, long trains wrapped onto several rows.
 *
 * Everything here is optional: callers guard `PID.Placement && ...`, and every hook returns `undefined` when it cannot
 * help so the caller keeps its own behaviour. Nothing here commits; callers commit.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const G = PID.Geom;
  const str = v => (v === null || v === undefined ? '' : String(v));
  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.error('[PID.Placement]', e); return fb; } };
  const clean = v => Math.round(v * 1000) / 1000;
  const gridOf = doc => (doc && doc.settings && +doc.settings.gridSize) || 10;
  const snapTo = (v, g) => Math.round(v / g) * g;
  const near = (a, b, tol) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
  /** Strict overlap of two boxes (touching edges do not count); m = extra margin. */
  const overlaps = (a, b, m = 0) => !!a && !!b && a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
  const grow = (b, p) => ({ x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p });
  const segBox = (a, b, pad = 0) => ({ x: Math.min(a[0], b[0]) - pad, y: Math.min(a[1], b[1]) - pad, w: Math.abs(a[0] - b[0]) + 2 * pad, h: Math.abs(a[1] - b[1]) + 2 * pad });
  const inside = (b, r, m = 0) => !!r && b.x >= r.x + m && b.y >= r.y + m && b.x + b.w <= r.x + r.w - m && b.y + b.h <= r.y + r.h - m;
  const axisOf = (a, b) => (Math.abs(a[1] - b[1]) < 0.5 && Math.abs(a[0] - b[0]) > 0.5 ? 'h' : Math.abs(a[0] - b[0]) < 0.5 && Math.abs(a[1] - b[1]) > 0.5 ? 'v' : null);
  const lenOf = (a, b) => Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
  const lineGroup = p => ((PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : null) || { group: 'process' }).group;
  const isProcPipe = p => lineGroup(p) !== 'signal' && p.lineType !== 'connection';
  const defOf = (doc, it) => (doc && doc.symbolDef ? doc.symbolDef(it) : PID.Symbols.get(it.symbol)) || { id: it.symbol, ports: [], w: 20, h: 20 };
  const catOf = def => str(def && def.category);
  const isPumpDef = def => /^(Pumps|Compressors & Blowers)$/.test(catOf(def));
  const procPorts = (doc, c) => PID.Symbols.portsWorld(c, defOf(doc, c)).filter(p => p.kind !== 'signal' && p.id !== 'power' && !/^shaft/.test(p.id));
  const isPass = (doc, c) => { const d = defOf(doc, c); return !!d.inline && !d.equipment && !d.instrument && procPorts(doc, c).length === 2; };
  const portSpan = def => (!def || !def.ports || def.ports.length < 2 ? 40 : Math.hypot(def.ports[1].x - def.ports[0].x, def.ports[1].y - def.ports[0].y));

  /* ================================================================================================================
   * Scene: what is on the sheet, as boxes and segments
   * ============================================================================================================== */

  /** Obstacles of a drawing: component bodies, component tags, texts / blocks, pipe segments, sheet zones. */
  function scene(doc, opts = {}) {
    const ex = new Set(opts.exclude || []);
    const S = { doc, comps: [], labels: [], misc: [], segs: [], zones: [], frame: null };
    for (const it of doc.items) {
      if (ex.has(it.id)) continue;
      if (it.type === 'component') {
        const def = defOf(doc, it);
        const b = safe(() => PID.Symbols.bboxWorld(it, def), null);
        if (b) S.comps.push({ id: it.id, box: b, it, def });
        const L = safe(() => (PID.Model.componentLabel ? PID.Model.componentLabel(it, def) : null), null);
        if (L && L.box) S.labels.push({ id: it.id, box: L.box });
      } else if (it.type === 'pipe') {
        const pts = it.points || [];
        for (let i = 0; i < pts.length - 1; i++) S.segs.push({ id: it.id, i, a: pts[i], b: pts[i + 1], box: segBox(pts[i], pts[i + 1], 0.75), axis: axisOf(pts[i], pts[i + 1]) });
      } else if (it.type === 'text' || it.type === 'block') {
        const b = safe(() => PID.Model.itemBBox(it, doc), null);
        if (b) S.misc.push({ id: it.id, box: b });
      }
    }
    const L = safe(() => (PID.Sheet && PID.Sheet.layout ? PID.Sheet.layout(doc) : null), null);
    if (L) {
      S.frame = L.frame || null;
      for (const k of ['titleBlock', 'revisions', 'legend', 'header']) if (L[k]) S.zones.push({ id: k, box: L[k] });
    }
    return S;
  }

  /** Cost of putting `box` on the sheet. w = weights {comp, label, misc, pipe, zone, frame}; o.ignore / o.ignorePipes = ids. */
  function boxCost(S, box, w, o = {}) {
    const ig = o.ignore || null, igP = o.ignorePipes || null;
    let c = 0;
    if (w.comp) for (const k of S.comps) if ((!ig || !ig.has(k.id)) && overlaps(box, k.box)) c += w.comp;
    if (w.label) for (const k of S.labels) if ((!ig || !ig.has(k.id)) && overlaps(box, k.box)) c += w.label;
    if (w.misc) for (const k of S.misc) if (overlaps(box, k.box)) c += w.misc;
    if (w.pipe) {
      const seen = new Set();
      for (const k of S.segs) {
        if ((igP && igP.has(k.id)) || seen.has(k.id)) continue;
        if (overlaps(box, k.box)) { c += w.pipe; seen.add(k.id); }
      }
    }
    if (w.zone) for (const k of S.zones) if (overlaps(box, k.box)) c += w.zone;
    if (w.frame && S.frame && !inside(box, S.frame, 2)) c += w.frame;
    return c;
  }

  /** Tee points on a pipe: [[x, y]] */
  function teePoints(doc, pipeId) {
    const out = [];
    for (const q of doc.pipes()) {
      if (q.from && q.from.port === 'tee' && q.from.item === pipeId) out.push(q.points[0]);
      if (q.to && q.to.port === 'tee' && q.to.item === pipeId) out.push(q.points[q.points.length - 1]);
    }
    return out;
  }

  /* ================================================================================================================
   * Relief valves on vessels
   * ============================================================================================================== */

  const W_BODY = { comp: 1000, label: 250, misc: 400, pipe: 400, zone: 800, frame: 3000 };
  const W_LABEL = { comp: 260, label: 160, misc: 160, pipe: 35, zone: 300, frame: 600 };
  const W_BRANCH = { comp: 900, label: 60, misc: 200, pipe: 150, zone: 400, frame: 2000 };
  const W_ROOM = { comp: 40, label: 10, misc: 20, pipe: 12, zone: 30, frame: 60 };

  function probeItem(sym, flipX, extra) {
    return Object.assign({ type: 'component', symbol: sym, x: 0, y: 0, rot: 0, flipX: !!flipX, flipY: false, scale: 1, showTag: true, labelPos: flipX ? 'right' : 'left', labelDx: 0, labelDy: 0, props: {} }, extra || {});
  }

  /** Where a relief valve goes on a vessel: {from, points, host?, flipX, labelPos, cost} | null.
   *  Free top nozzles (straight up or with a short dog-leg), free side nozzles high on the shell, or a tee on the first
   *  piece of a line on a top nozzle. The valve body must be clear of every symbol (the vessel's own drawing included,
   *  e.g. an agitator motor), of lines, tags and the title block; its tag and its discharge need room as well. */
  function reliefPlan(doc, vesselId, opts = {}) {
    const v = doc && doc.get(vesselId);
    if (!v || v.type !== 'component') return null;
    const sym = opts.symbol && PID.Symbols.get(opts.symbol) ? opts.symbol : 'relief.psv';
    const def = PID.Symbols.get(sym);
    if (!def) return undefined;
    const vdef = defOf(doc, v);
    const gs = gridOf(doc);
    const ports = PID.Symbols.portsWorld(v, vdef).filter(p => p.kind !== 'signal' && p.id !== 'power' && !/^shaft/.test(p.id));
    const vbox = PID.Symbols.bboxWorld(v, vdef);
    const pipes = doc.pipes();
    const att = pid => pipes.filter(p => (p.from && p.from.item === v.id && p.from.port === pid) || (p.to && p.to.item === v.id && p.to.port === pid));
    const looseAt = pt => pipes.some(p => (!p.from && near(p.points[0], pt, 4)) || (!p.to && near(p.points[p.points.length - 1], pt, 4)));
    const cands = [];
    const add = (from, points, base, host) => cands.push({ from, points: points.map(q => [clean(q[0]), clean(q[1])]), base, host: host || null });
    // a) free top nozzles
    for (const p of ports.filter(q => q.dir === 'N')) {
      if (att(p.id).length || looseAt([p.x, p.y])) continue;
      const from = { item: v.id, port: p.id };
      for (const rise of [40, 60, 80, 100, 130]) add(from, [[p.x, p.y], [p.x, p.y - rise]], rise * 0.4);
      for (const dx of [40, 60, 80, 110, 140]) {
        for (const s of [-1, 1]) {
          for (const rise of [60, 80, 100]) add(from, [[p.x, p.y], [p.x, p.y - 30], [p.x + s * dx, p.y - 30], [p.x + s * dx, p.y - rise]], 40 + dx * 0.5 + rise * 0.4);
        }
      }
    }
    // b) free side nozzles in the upper part of the shell
    for (const p of ports.filter(q => q.dir === 'E' || q.dir === 'W')) {
      if (att(p.id).length || looseAt([p.x, p.y])) continue;
      if (p.y > vbox.y + vbox.h * 0.45) continue;
      const s = p.dir === 'E' ? 1 : -1;
      const from = { item: v.id, port: p.id };
      for (const out of [30, 50, 80]) for (const rise of [50, 70, 90, 120]) add(from, [[p.x, p.y], [p.x + s * out, p.y], [p.x + s * out, p.y - rise]], 90 + out * 0.3 + rise * 0.4);
    }
    // c) a tee on the first piece of a line on a top nozzle (nothing that could isolate the relief valve in between)
    for (const p of ports.filter(q => q.dir === 'N')) {
      for (const pipe of att(p.id)) {
        if (!isProcPipe(pipe)) continue;
        const fromStart = pipe.from && pipe.from.item === v.id && pipe.from.port === p.id;
        const pts = fromStart ? pipe.points : pipe.points.slice().reverse();
        const tees = teePoints(doc, pipe.id);
        let acc = 0;
        for (let i = 0; i < pts.length - 1 && acc < 420; i++) {
          const a = pts[i], b = pts[i + 1];
          const L = lenOf(a, b), ax = axisOf(a, b);
          if (!ax || L < 40) { acc += L; continue; }
          for (let t = 20; t <= L - 20; t += 2 * gs) {
            const T = [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L];
            if (ax === 'h') T[0] = snapTo(T[0], gs); else T[1] = snapTo(T[1], gs);
            if (tees.some(q => Math.hypot(q[0] - T[0], q[1] - T[1]) < 26)) continue;
            const from = { item: pipe.id, port: 'tee' };
            const base = 150 + (acc + t) * 0.3;
            if (ax === 'v') {
              for (const s of [-1, 1]) for (const dx of [40, 60, 90]) for (const rise of [30, 50, 70]) add(from, [T, [T[0] + s * dx, T[1]], [T[0] + s * dx, T[1] - rise]], base + dx * 0.4 + rise * 0.3, pipe.id);
            } else {
              for (const rise of [40, 60, 80, 110]) add(from, [T, [T[0], T[1] - rise]], base + rise * 0.3, pipe.id);
            }
          }
          acc += L;
        }
      }
    }
    if (!cands.length) return null;
    const S = scene(doc);
    const selfIg = new Set([v.id]);
    let best = null;
    for (const c of cands) {
      const tip = c.points[c.points.length - 1];
      // the branch: clear of symbols (the vessel only after the first run off its nozzle) and crossing few lines
      let branch = 0;
      const igP = new Set(c.host ? [c.host] : []);
      for (let i = 0; i < c.points.length - 1; i++) {
        const a = c.points[i], b = c.points[i + 1];
        const sb = segBox(a, b, 2);
        const trimmed = i === 0 ? shrinkFrom(sb, a, b, 4) : sb;
        branch += boxCost(S, trimmed, W_BRANCH, { ignore: i === 0 ? selfIg : null, ignorePipes: igP });
      }
      if (best && c.base + branch >= best.cost) continue;
      for (const flip of [false, true]) {
        const pr = probeItem(sym, flip, { tag: 'PSV-000' });
        const pin = PID.Symbols.portsWorld(pr, def).find(q => q.id === 'in') || PID.Symbols.portsWorld(pr, def)[0];
        if (!pin) continue;
        pr.x = clean(tip[0] - pin.x); pr.y = clean(tip[1] - pin.y);
        const body = PID.Symbols.bboxWorld(pr, def);
        const bodyCost = boxCost(S, grow(body, 4), W_BODY, {});
        const L = safe(() => PID.Model.componentLabel(pr, def), null);
        const labCost = L && L.box ? boxCost(S, grow(L.box, 2), W_LABEL, {}) : 0;
        const out = PID.Symbols.portsWorld(pr, def).find(q => q.id === 'out');
        let dis = 0;
        if (out) {
          const sx = out.dir === 'W' ? -1 : 1;
          const db = sx > 0 ? { x: out.x + 4, y: out.y - 14, w: 110, h: 28 } : { x: out.x - 114, y: out.y - 14, w: 110, h: 28 };
          dis = boxCost(S, db, W_ROOM, {});
        }
        const cost = c.base + branch + bodyCost + labCost + dis + (flip ? 8 : 0);
        if (!best || cost < best.cost) best = { cand: c, flip, cost, bodyCost, branch, x: pr.x, y: pr.y };
      }
    }
    if (!best || best.bodyCost >= W_BODY.pipe || best.branch >= W_BRANCH.comp) return null;
    const c = best.cand;
    return { from: c.from, points: c.points, host: c.host, flipX: best.flip, labelPos: best.flip ? 'right' : 'left', cost: Math.round(best.cost), symbol: sym };
  }
  /** A segment box with the first `d` units at point a cut off (a branch leaving a nozzle starts on the vessel outline). */
  function shrinkFrom(b, a, z, d) {
    const ax = axisOf(a, z);
    if (ax === 'h') return z[0] > a[0] ? { x: b.x + d, y: b.y, w: Math.max(0, b.w - d), h: b.h } : { x: b.x, y: b.y, w: Math.max(0, b.w - d), h: b.h };
    if (ax === 'v') return z[1] > a[1] ? { x: b.x, y: b.y + d, w: b.w, h: Math.max(0, b.h - d) } : { x: b.x, y: b.y, w: b.w, h: Math.max(0, b.h - d) };
    return b;
  }

  /** Add a relief valve on a vessel with the best plan (no commit). -> {psv, pipe} | null */
  function addRelief(doc, vesselId, opts = {}) {
    const plan = reliefPlan(doc, vesselId, opts);
    if (!plan) return null;
    const tip = plan.points[plan.points.length - 1];
    const psv = doc.addNew(PID.Model.component(plan.symbol, tip[0], tip[1], { flipX: !!plan.flipX, labelPos: plan.labelPos }));
    const pin = PID.Symbols.portsWorld(psv, defOf(doc, psv)).find(p => p.id === 'in');
    if (!pin) { doc.remove([psv.id]); return null; }
    doc.update(psv.id, { x: clean(psv.x + (tip[0] - pin.x)), y: clean(psv.y + (tip[1] - pin.y)) });
    const pipe = doc.addNew(PID.Model.pipe(plan.points, 'process', { from: plan.from, to: { item: psv.id, port: 'in' }, arrow: 'none', showLabel: false }));
    return { psv: doc.get(psv.id), pipe };
  }

  /** Discharge line + flag for an outlet (a relief valve to flare / atmosphere): the clearest of many short routes, the
   *  flag pointing away from the line. -> {points, right, cost} | null (cost >= 400: crosses something). */
  function flagRoute(doc, compId, portId) {
    const c = doc && doc.get(compId);
    const fR = PID.Symbols.get('conn.flag.right'), fL = PID.Symbols.get('conn.flag.left');
    if (!c || !fR || !fL) return null;
    const out = PID.Symbols.portsWorld(c, defOf(doc, c)).find(p => p.id === (portId || 'out'));
    if (!out) return null;
    const S = scene(doc, { exclude: [compId] });
    const own = safe(() => PID.Model.componentLabel(c, defOf(doc, c)), null);
    if (own && own.box) S.labels.push({ id: compId, box: own.box });
    S.comps.push({ id: compId, box: PID.Symbols.bboxWorld(c, defOf(doc, c)) });
    const ownPipes = new Set(doc.connectedPipes(compId).map(p => p.id));
    const flagBox = (right, tip) => {
      const def = right ? fR : fL;
      const pr = probeItem(def.id, false, {});
      const tail = PID.Symbols.portsWorld(pr, def).find(p => p.id === 'tail') || { x: 0, y: 0 };
      const b = PID.Symbols.bboxWorld(pr, def);
      return { x: b.x + tip[0] - tail.x, y: b.y + tip[1] - tail.y, w: b.w, h: b.h };
    };
    const o = [out.x, out.y];
    const dv = { E: [1, 0], W: [-1, 0], N: [0, -1], S: [0, 1] }[out.dir] || [1, 0];
    const cands = [];
    const push = (pts, right) => cands.push({ points: pts.map(q => [clean(q[0]), clean(q[1])]), right });
    if (dv[0]) {
      for (const L of [40, 60, 90, 130]) push([o, [o[0] + dv[0] * L, o[1]]], dv[0] > 0);
      for (const lead of [20, 40]) {
        for (const rise of [40, 70, 100, 140]) {
          for (const v of [-1, 1]) {
            const k = [o[0] + dv[0] * lead, o[1] + v * rise];
            for (const run of [30, 60]) for (const e of [1, -1]) push([o, [k[0], o[1]], k, [k[0] + e * run, k[1]]], e > 0);
          }
        }
      }
    } else {
      for (const lead of [30, 60, 90]) for (const e of [1, -1]) for (const run of [30, 60]) push([o, [o[0], o[1] + dv[1] * lead], [o[0] + e * run, o[1] + dv[1] * lead]], e > 0);
    }
    let best = null;
    cands.forEach((k, idx) => {
      const tip = k.points[k.points.length - 1];
      let cost = boxCost(S, grow(flagBox(k.right, tip), 3), { comp: 1000, label: 250, misc: 300, pipe: 300, zone: 800, frame: 3000 }, {});
      for (let i = 0; i < k.points.length - 1; i++) {
        const sb = segBox(k.points[i], k.points[i + 1], 2);
        cost += boxCost(S, i === 0 ? shrinkFrom(sb, k.points[0], k.points[1], 3) : sb, { comp: 600, label: 60, misc: 150, pipe: 80, zone: 400, frame: 2000 }, {});
        // crossing the valve's own inlet line looks wrong
        if (i > 0) for (const sg of S.segs) if (ownPipes.has(sg.id) && overlaps(sb, sg.box)) { cost += 220; break; }
        cost += lenOf(k.points[i], k.points[i + 1]) * 0.15;
      }
      cost += (k.points.length - 2) * 8 + idx * 0.01;
      if (!best || cost < best.cost) best = Object.assign({ cost }, k);
    });
    return best;
  }

  /* ================================================================================================================
   * Room for a valve next to a component: slide the next in-line items along the line
   * ============================================================================================================== */

  /** Make the pipe piece between component `nearId` and the next in-line item long enough for `symbolId` (e.g. a check
   *  valve right at a pump discharge, before a control valve that sits close to the pump). First the next in-line items
   *  on the same straight run slide downstream where the line beyond them has room; else the near component itself
   *  (a pump, with what hangs on it) moves back where its other lines can follow. Instrument taps on the piece are
   *  stepped over. No commit. -> true (room now / already), false (no way to make room). */
  function makeRoom(doc, pipeId, nearId, symbolId, opts = {}) {
    const pipe = doc.get(pipeId);
    if (!pipe || pipe.type !== 'pipe' || PID.isLocked(pipe, doc)) return false;
    const atStart = !!(pipe.from && pipe.from.item === nearId);
    const pts = atStart ? pipe.points : pipe.points.slice().reverse();
    if (pts.length < 2) return false;
    const def = PID.Symbols.get(symbolId);
    const span = portSpan(def);
    const lead = opts.lead || 30;                       // the valve's distance from the near component
    const a = pts[pts.length - 2], b = pts[pts.length - 1];
    const ax = axisOf(a, b);
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) total += lenOf(pts[i], pts[i + 1]);
    const s0 = total - lenOf(a, b);                     // arc position where the last segment starts
    // where the valve centre lands (as the inserters place it): after the lead, past instrument taps
    const along = q => { let acc = 0; for (let i = 0; i < pts.length - 1; i++) { const p0 = pts[i], p1 = pts[i + 1]; const d = G.distToSegment({ x: q[0], y: q[1] }, { x: p0[0], y: p0[1] }, { x: p1[0], y: p1[1] }); if (d.d < 1) return acc + d.t * lenOf(p0, p1); acc += lenOf(p0, p1); } return null; };
    const taps = teePoints(doc, pipe.id).map(along).filter(v => v !== null).sort((u, v) => u - v);
    const centreFrom = (lo, dt = 0) => { let c = Math.max(lo + span / 2 + 4, lead + span / 2); for (const t of taps) if (Math.abs(t + dt - c) < span / 2 + 8) c = t + dt + span / 2 + 10; return c; };
    // room already on some straight segment?
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const L = lenOf(pts[i], pts[i + 1]);
      if (axisOf(pts[i], pts[i + 1])) {
        const c = centreFrom(acc);
        if (c + span / 2 + 8 <= acc + L + 0.5) return true;
      }
      acc += L;
    }
    if (!ax) return false;
    const g = gridOf(doc);
    const end = opts.gap || 16;
    // the smallest grid shift that fits: sliding downstream lengthens the last segment (taps stay), moving the near
    // component back lengthens the piece at its start (taps move away from it)
    const need = back => {
      for (let sh = g; sh <= 240; sh += g) {
        if (centreFrom(s0, back ? sh : 0) + span / 2 + end <= total + sh) return sh;
      }
      return 0;
    };
    const u = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
    const shA = need(false), shB = pts.length === 2 && !opts.noMoveBack ? need(true) : 0;
    return (shA > 0 && slideDownstream(doc, pipe, atStart, ax, u, shA)) || (shB > 0 && moveBack(doc, pipe, nearId, atStart, ax, u, shB));
  }

  /** The in-line items after a piece slide `shift` along u where the line beyond them has room. */
  function slideDownstream(doc, pipe, atStart, ax, u, shift) {
    const chain = [];
    let conn = atStart ? pipe.to : pipe.from;
    let prevPipe = pipe;
    let slack = null;
    for (let guard = 0; guard < 8; guard++) {
      if (!conn || conn.port === 'tee') return false;
      const X = doc.get(conn.item);
      if (!X || X.type !== 'component' || PID.isLocked(X, doc) || !isPass(doc, X)) return false;
      const ps = procPorts(doc, X);
      const pin = ps.find(q => q.id === conn.port), pout = ps.find(q => q.id !== conn.port);
      if (!pin || !pout) return false;
      if (axisOf([pin.x, pin.y], [pout.x, pout.y]) !== ax) return false;
      chain.push(X.id);
      const nexts = doc.pipes().filter(q => q.id !== prevPipe.id && isProcPipe(q) &&
        ((q.from && q.from.item === X.id && q.from.port === pout.id) || (q.to && q.to.item === X.id && q.to.port === pout.id)));
      if (nexts.length !== 1) return false;
      const q = nexts[0];
      if (q.locked) return false;
      const fwd = q.from && q.from.item === X.id;
      const qp = fwd ? q.points : q.points.slice().reverse();
      const q0 = qp[0], q1 = qp[1];
      if (axisOf(q0, q1) !== ax || Math.sign(q1[0] - q0[0]) !== u[0] || Math.sign(q1[1] - q0[1]) !== u[1]) return false;
      const qL = lenOf(q0, q1);
      const qFar = fwd ? q.to : q.from;
      const lastSeg = qp.length === 2;
      const reserve = lastSeg ? (qFar && qFar.port !== 'tee' ? 20 + 8 : 8) : 12;
      const teesOnQ = teePoints(doc, q.id).filter(t => G.distToSegment({ x: t[0], y: t[1] }, { x: q0[0], y: q0[1] }, { x: q1[0], y: q1[1] }).d < 1)
        .map(t => lenOf(q0, t));
      const blockedAt = teesOnQ.length ? Math.min(...teesOnQ) : Infinity;
      if (qL - shift >= reserve && blockedAt > shift + 14) { slack = q; break; }
      if (!lastSeg || !qFar || qFar.port === 'tee') return false;
      conn = qFar;
      prevPipe = q;
    }
    if (!slack || !chain.length) return false;
    // the slid items (and what hangs on them) must not land on other symbols
    const group = Array.from(new Set(chain.concat(...chain.map(id => hangers(doc, id)))));
    const S = scene(doc, { exclude: group });
    for (const id of group) {
      const it = doc.get(id);
      const bb = PID.Symbols.bboxWorld(Object.assign({}, it, { x: it.x + u[0] * shift, y: it.y + u[1] * shift }), defOf(doc, it));
      if (boxCost(S, grow(bb, -1), { comp: 1, zone: 1 }, {}) > 0) return false;
    }
    doc.updateMany(group.map(id => { const it = doc.get(id); return { id, patch: { x: clean(it.x + u[0] * shift), y: clean(it.y + u[1] * shift) } }; }));
    if (PID.Pipes && PID.Pipes.followComponents && PID.app && PID.app.doc === doc) PID.Pipes.followComponents(group);
    return true;
  }

  /** Room for a valve station (block valve + bypass tee) on both sides of a control valve: where a piece next to it
   *  is too short, the neighbouring items slide along the line (or the valve moves back). No commit. -> true if
   *  something moved. */
  function stationRoom(doc, cvId) {
    const H = PID.AIEdit && PID.AIEdit._helpers;
    const c = doc.get(cvId);
    if (!H || !c || !isPass(doc, c)) return false;
    const ps = procPorts(doc, c);
    const pin = ps.find(p => p.id === 'in') || ps[0], pout = ps.find(p => p.id === 'out') || ps[1];
    if (!pin || !pout) return false;
    let moved = false;
    const up = H.sideRun(doc, c.id, pin.id);
    if (up && up.steps.length && !(up.items.length && ISO.test(up.items[0].symbol))) {
      const st = up.steps[0];
      const far = st.end === 'to' ? st.pipe.from : st.pipe.to;
      const nb = far && far.port !== 'tee' ? doc.get(far.item) : null;
      // the neighbour upstream stays (equipment other than a pump never moves back); the valve and what follows slide
      // downstream, else a pump steps back where its suction line has the straight run
      if (nb && nb.type === 'component') moved = makeRoom(doc, st.pipe.id, nb.id, 'valve.gate', { lead: 46, gap: 26, noMoveBack: !!defOf(doc, nb).equipment && !isPumpDef(defOf(doc, nb)) }) || moved;
    }
    const dn = H.sideRun(doc, c.id, pout.id);
    if (dn && dn.steps.length && !(dn.items.length && ISO.test(dn.items[0].symbol))) {
      moved = makeRoom(doc, dn.steps[0].pipe.id, c.id, 'valve.gate', { lead: 22, gap: 50 }) || moved;
    }
    return moved;
  }

  /** The near component (a pump) moves `shift` against the flow, with what hangs only on it; its other lines follow. */
  function moveBack(doc, pipe, nearId, atStart, ax, u, shift) {
    const c = doc.get(nearId);
    if (!c || c.type !== 'component' || PID.isLocked(c, doc) || !(PID.Pipes && PID.Pipes.followComponents && PID.app && PID.app.doc === doc)) return false;
    // the other lines at the component must have the straight run it moves into
    for (const p of doc.connectedPipes(c.id)) {
      if (p.id === pipe.id || !isProcPipe(p)) continue;
      const atS = p.from && p.from.item === c.id;
      const q = atS ? p.points : p.points.slice().reverse();
      if (q.length < 2) continue;
      const v = [Math.sign(q[1][0] - q[0][0]), Math.sign(q[1][1] - q[0][1])];
      if (v[0] === -u[0] && v[1] === -u[1] && axisOf(q[0], q[1]) === ax && lenOf(q[0], q[1]) < shift + 20) return false;
    }
    // the piece must leave the component along the same axis (a straight run to stretch)
    const pts = atStart ? pipe.points : pipe.points.slice().reverse();
    if (axisOf(pts[0], pts[1]) !== ax || Math.sign(pts[1][0] - pts[0][0]) !== u[0] || Math.sign(pts[1][1] - pts[0][1]) !== u[1]) return false;
    const group = [c.id].concat(hangers(doc, c.id));
    const S = scene(doc, { exclude: group });
    for (const id of group) {
      const it = doc.get(id);
      const bb = PID.Symbols.bboxWorld(Object.assign({}, it, { x: it.x - u[0] * shift, y: it.y - u[1] * shift }), defOf(doc, it));
      if (boxCost(S, grow(bb, 2), { comp: 1, zone: 1, frame: 1 }, {}) > 0) return false;
    }
    // its other process lines must be able to follow (not locked)
    if (doc.connectedPipes(c.id).some(p => p.locked)) return false;
    doc.updateMany(group.map(id => { const it = doc.get(id); return { id, patch: { x: clean(it.x - u[0] * shift), y: clean(it.y - u[1] * shift) } }; }));
    PID.Pipes.followComponents(group);
    return true;
  }

  /* ================================================================================================================
   * Bypass round a bend
   * ============================================================================================================== */

  const ISO = /^valve\.(gate|globe|ball|butterfly|plug|needle|diaphragm|pinch|knifegate|manual|angle|stopcheck)$/;

  /** Tee candidates on a host pipe piece, from the valve-station end outward: [{pt, axis, pipe, along, outDirs}] */
  function teeSpots(doc, step, maxAlong) {
    const r = teeSpots0(doc, step, maxAlong, false);
    // a short piece (a valve close to a pump): tighter margins rather than no bypass at all
    return r.length ? r : teeSpots0(doc, step, maxAlong, true);
  }
  function teeSpots0(doc, step, maxAlong, tight) {
    const p = doc.get(step.pipe.id);
    if (!p) return [];
    const pts = step.end === 'from' ? p.points.slice() : p.points.slice().reverse();
    const g = gridOf(doc);
    const tees = teePoints(doc, p.id);
    const out = [];
    let acc = 0;
    for (let i = 0; i < pts.length - 1 && acc < maxAlong; i++) {
      const a = pts[i], b = pts[i + 1];
      const L = lenOf(a, b), ax = axisOf(a, b);
      if (!ax || L < (tight ? 18 : 30)) { acc += L; continue; }
      const lo = tight ? 8 : 14, hi = L - (i === pts.length - 2 ? (tight ? 12 : 30) : (tight ? 8 : 14));
      for (let t = lo; t <= hi; t += g) {
        let T = [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L];
        T = ax === 'h' ? [snapTo(T[0], g), a[1]] : [a[0], snapTo(T[1], g)];
        if (tees.some(q => Math.hypot(q[0] - T[0], q[1] - T[1]) < (tight ? 14 : 22))) continue;
        if (out.some(o => near(o.pt, T, 0.5))) continue;
        out.push({ pt: [clean(T[0]), clean(T[1])], axis: ax, pipe: p, along: acc + t, dirs: ax === 'h' ? ['N', 'S'] : ['E', 'W'] });
      }
      acc += L;
    }
    return out;
  }

  /** Best bypass route between the up- and downstream pieces of an in-line item. -> {tA, tB, points, seg, mid, cost} | null */
  function planBypass(doc, o) {
    const S = scene(doc);
    const keep = new Set(o.keep || []);
    const vdef = PID.Symbols.get(o.symbol || 'valve.globe');
    const span = portSpan(vdef);
    const As = teeSpots(doc, o.up, 260).slice(0, 14), Bs = teeSpots(doc, o.dn, 260).slice(0, 14);
    if (!As.length || !Bs.length) return null;
    // the valve station: CV + its block valves (route must go round it)
    const stationIds = Array.from(keep);
    const stationBoxes = stationIds.map(id => doc.get(id)).filter(Boolean).map(it => grow(PID.Symbols.bboxWorld(it, defOf(doc, it)), 6));
    const pick = (list) => {
      // nearest few, spread along the pipe
      const out = [];
      for (const s of list) { if (!out.some(x => Math.abs(x.along - s.along) < 20)) out.push(s); if (out.length >= 6) break; }
      return out;
    };
    const A = pick(As), B = pick(Bs);
    let best = null;
    const tried = new Set();
    for (const a of A) {
      for (const b of B) {
        for (const da of a.dirs) {
          for (const db of b.dirs) {
            for (let v = 0; v < 3; v++) {
              let r;
              try {
                r = PID.Route.solve(a.pt, da, b.pt, db, { grid: gridOf(doc), stub: 20, obstacles: stationBoxes, variant: v });
              } catch (e) { r = null; }
              if (!r || !r.points || r.points.length < 2 || r.pen > 0) continue;
              const pts = r.points.map(q => [clean(q[0]), clean(q[1])]);
              const key = pts.map(q => q.join(',')).join(' ');
              if (tried.has(key)) continue;
              tried.add(key);
              // a straight run for the valve in the middle of the bypass (not the stubs)
              let seg = -1, segL = 0;
              for (let i = 0; i < pts.length - 1; i++) {
                const L = lenOf(pts[i], pts[i + 1]);
                if (!axisOf(pts[i], pts[i + 1])) continue;
                const m = (i === 0 || i === pts.length - 2) ? 20 : 8;
                if (L - 2 * m > segL) { segL = L - 2 * m; seg = i; }
              }
              if (seg < 0 || segL < span + 12) continue;
              let cost = 0;
              let len = 0;
              for (let i = 0; i < pts.length - 1; i++) {
                len += lenOf(pts[i], pts[i + 1]);
                const sb = segBox(pts[i], pts[i + 1], 3);
                const t = i === 0 ? shrinkFrom(sb, pts[0], pts[1], 4) : i === pts.length - 2 ? shrinkFrom(sb, pts[pts.length - 1], pts[pts.length - 2], 4) : sb;
                cost += boxCost(S, t, { comp: 600, label: 150, misc: 120, pipe: 70, zone: 300, frame: 1500 }, { ignore: null, ignorePipes: new Set([a.pipe.id, b.pipe.id]) });
                for (const sbx of stationBoxes) if (overlaps(t, sbx)) cost += 600;
              }
              // the bypass must not run along its own host pipes
              for (const host of [a.pipe, b.pipe]) {
                const hp = host.points;
                for (let i = 0; i < pts.length - 1; i++) {
                  for (let j = 0; j < hp.length - 1; j++) {
                    const ax1 = axisOf(pts[i], pts[i + 1]), ax2 = axisOf(hp[j], hp[j + 1]);
                    if (!ax1 || ax1 !== ax2) continue;
                    const same = ax1 === 'h' ? Math.abs(pts[i][1] - hp[j][1]) < 6 : Math.abs(pts[i][0] - hp[j][0]) < 6;
                    if (!same) continue;
                    const k = ax1 === 'h' ? 0 : 1;
                    const ov = Math.min(Math.max(pts[i][k], pts[i + 1][k]), Math.max(hp[j][k], hp[j + 1][k])) - Math.max(Math.min(pts[i][k], pts[i + 1][k]), Math.min(hp[j][k], hp[j + 1][k]));
                    if (ov > 2) cost += 900;
                  }
                }
              }
              const mid = [(pts[seg][0] + pts[seg + 1][0]) / 2, (pts[seg][1] + pts[seg + 1][1]) / 2];
              const g = gridOf(doc);
              const ax = axisOf(pts[seg], pts[seg + 1]);
              const mm = ax === 'h' ? [snapTo(mid[0], g), mid[1]] : [mid[0], snapTo(mid[1], g)];
              const vb = ax === 'h' ? { x: mm[0] - span / 2 - 2, y: mm[1] - 14, w: span + 4, h: 28 } : { x: mm[0] - 14, y: mm[1] - span / 2 - 2, w: 28, h: span + 4 };
              cost += boxCost(S, vb, { comp: 800, label: 120, misc: 200, pipe: 300, zone: 400, frame: 1500 }, { ignorePipes: new Set([a.pipe.id, b.pipe.id]) });
              cost += len * 0.25 + (pts.length - 2) * 18 + (a.along + b.along) * 0.3;
              if (!best || cost < best.cost) best = { tA: a, tB: b, points: pts, seg, mid: mm, cost };
            }
          }
        }
      }
    }
    return best;
  }

  /** Bypass with a valve round an in-line item where the line turns next to it (AIEdit 'bypass' op fallback).
   *  o = {cv, symbol, up: walk step, dn: walk step, added: [comp], warn(text)} -> op result {text, kind, focus} | null */
  function bypassAround(doc, o) {
    const c = doc.get(o.cv);
    if (!c || !o.up || !o.dn) return null;
    const sym = o.symbol || 'valve.globe';
    const keep = Array.from(new Set([c.id].concat(o.keep || [], (o.added || []).map(x => x.id))));
    const plan = planBypass(doc, { up: o.up, dn: o.dn, keep, symbol: sym });
    if (!plan) return null;
    if (plan.cost >= 600 && o.warn) o.warn(`The bypass around ${c.tag || 'the valve'} crosses other items; check its route.`);
    const host = doc.get(plan.tA.pipe.id);
    const byp = doc.addNew(PID.Model.pipe(plan.points, host.lineType, {
      from: { item: plan.tA.pipe.id, port: 'tee' }, to: { item: plan.tB.pipe.id, port: 'tee' }, arrow: 'none', showLabel: false,
      lineNo: host.lineNo || '', props: PID.clone(host.props || {}),
    }));
    const valve = doc.addNew(PID.Model.component(sym, plan.mid[0], plan.mid[1]));
    if (!PID.Pipes.insertInline(valve.id, { pipeId: byp.id, seg: plan.seg, x: plan.mid[0], y: plan.mid[1] })) {
      doc.remove([valve.id]);
      if (o.warn) o.warn(`The ${str((PID.Symbols.get(sym) || {}).name).toLowerCase() || 'valve'} could not be placed on the bypass of ${c.tag}.`);
    }
    const v = doc.get(valve.id);
    const vdef = PID.Symbols.get(sym) || { name: 'valve' };
    const added = o.added || [];
    return {
      text: `Bypass with ${vdef.name.toLowerCase()}${v && v.tag ? ' ' + v.tag : ''} around ${c.tag} (routed round the bend)${added.length ? `, block valves ${added.map(x => x.tag).join(' and ')}` : ''}`,
      kind: 'add', focus: [c.id].concat(v ? [v.id] : [], added.map(x => x.id)),
    };
  }

  /** Walk helper (AIEdit's when loaded). */
  function sideRun(doc, compId, portId) {
    const H = PID.AIEdit && PID.AIEdit._helpers;
    return H && H.sideRun ? H.sideRun(doc, compId, portId) : null;
  }

  /** Quick feasibility for the drawing check (cheap; the fix does the real search). */
  function bypassFeasible(doc, cvId) {
    const c = doc.get(cvId);
    if (!c || !isPass(doc, c)) return false;
    // the assistant's bypass edit makes room itself (slides valves, steps a pump back, routes round bends)
    const HE = PID.AIEdit && PID.AIEdit._helpers;
    if (HE && HE.ops && HE.ops.bypass && c.tag && PID.app && PID.app.doc === doc) {
      const ps0 = procPorts(doc, c);
      const a = sideRun(doc, c.id, (ps0.find(p => p.id === 'in') || ps0[0]).id), b = sideRun(doc, c.id, (ps0.find(p => p.id === 'out') || ps0[1]).id);
      if (a && b && a.steps.length && b.steps.length) return true;
    }
    const ps = procPorts(doc, c);
    const pin = ps.find(p => p.id === 'in') || ps[0], pout = ps.find(p => p.id === 'out') || ps[1];
    const up = sideRun(doc, c.id, pin.id), dn = sideRun(doc, c.id, pout.id);
    if (!up || !dn || !up.steps.length || !dn.steps.length) return false;
    const host = (run) => { let k = 0; for (const it of run.items) { if (ISO.test(it.symbol)) k++; else break; } return run.steps[Math.min(k, run.steps.length - 1)]; };
    const ok = st => st && (st.pipe.points.some((p, i, a) => i < a.length - 1 && axisOf(p, a[i + 1]) && lenOf(p, a[i + 1]) >= 50) || teeSpots(doc, st, 260).length > 0);
    // a pump right before the valve can step back to make room for the station (stationRoom)
    const st0 = up.steps[0], far0 = st0.end === 'to' ? st0.pipe.from : st0.pipe.to;
    const nb = far0 && far0.port !== 'tee' ? doc.get(far0.item) : null;
    const pumpUp = !!(nb && isPumpDef(defOf(doc, nb)));
    return ok(host(up)) && ok(host(dn)) && (blocksFit(doc, up, dn) || pumpUp);
  }
  /** Block valves that are missing next to a control valve have a free spot on their pipe piece. */
  function blocksFit(doc, up, dn) {
    const H = PID.AIEdit && PID.AIEdit._helpers;
    if (!H || !H.spotsOn) return true;
    const iso = run => run.items.length && ISO.test(run.items[0].symbol);
    for (const run of [up, dn]) if (!iso(run) && !H.spotsOn(doc, doc.get(run.steps[0].pipe.id), 'valve.gate').length) return false;
    return true;
  }

  /** Block valves (when missing) and a routed bypass round a control valve; the drawing check's fallback when the line
   *  bends next to the valve or block valves are already there. -> true | false | undefined (= let the caller do it). */
  function blockAndBypass(doc, cvId, opts = {}) {
    const H = PID.AIEdit && PID.AIEdit._helpers;
    const c = doc.get(cvId);
    if (!H || !c || !PID.Pipes) return undefined;
    const ps = procPorts(doc, c);
    const pin = ps.find(p => p.id === 'in') || ps[0], pout = ps.find(p => p.id === 'out') || ps[1];
    if (!pin || !pout) return false;
    if (opts.room !== false) safe(() => stationRoom(doc, c.id), false);
    let up = H.sideRun(doc, c.id, pin.id), dn = H.sideRun(doc, c.id, pout.id);
    if (!up.steps.length || !dn.steps.length) return false;
    const iso = run => { let k = 0; for (const it of run.items) { if (ISO.test(it.symbol)) k++; else break; } return k; };
    const straight = st => { const p = st.pipe; const pts = st.end === 'from' ? p.points : p.points.slice().reverse(); return axisOf(pts[0], pts[1]) && lenOf(pts[0], pts[1]) >= 100; };
    // the standard straight-line layout of the checker handles the simple case
    if (opts.standardFirst !== false && !iso(up) && !iso(dn) && straight(up.steps[0]) && straight(dn.steps[0]) && axisOf([pin.x, pin.y], [pout.x, pout.y])) return undefined;
    // a bypass without block valves is of no use: both must fit before anything changes
    if (!blocksFit(doc, up, dn)) return false;
    const added = [];
    if (!iso(up)) {
      const st = up.steps[0];
      const r = H.insertOn(doc, st.pipe.id, 'valve.gate', st.end === 'to' ? 'end' : 'start', { gap: 20 });
      if (r) added.push(r.comp);
    }
    if (!iso(dn)) {
      const st = H.sideRun(doc, c.id, pout.id).steps[0];
      const r = H.insertOn(doc, st.pipe.id, 'valve.gate', st.end === 'from' ? 'start' : 'end', { gap: 20 });
      if (r) added.push(r.comp);
    }
    up = H.sideRun(doc, c.id, pin.id); dn = H.sideRun(doc, c.id, pout.id);
    const kU = iso(up), kD = iso(dn);
    const hostU = up.steps[Math.min(kU, up.steps.length - 1)], hostD = dn.steps[Math.min(kD, dn.steps.length - 1)];
    const keep = [c.id].concat(up.items.slice(0, kU).map(x => x.id), dn.items.slice(0, kD).map(x => x.id));
    const res = bypassAround(doc, { cv: c.id, symbol: 'valve.globe', up: hostU, dn: hostD, added: keep.slice(1).map(id => doc.get(id)).filter(Boolean) });
    return !!res || added.length > 0;
  }

  /** Last resort for the drawing check: the assistant's own bypass edit (room-making, block valves, routed bypass).
   *  Restores the drawing when it fails midway. No commit. -> true | false */
  function bypassByEdit(doc, cvId) {
    const H = PID.AIEdit && PID.AIEdit._helpers;
    const c = doc.get(cvId);
    if (!H || !H.ops || !H.ops.bypass || !c || !c.tag || !(PID.app && PID.app.doc === doc)) return false;
    const rev = doc.rev, back = doc.mark();
    try {
      H.ops.bypass(doc, { op: 'bypass', around: c.tag, kind: 'globeValve' }, { doc, warnings: [] });
      return true;
    } catch (e) {
      if (!(e && e.name === 'EditError')) console.error('[PID.Placement] bypass', e);
      if (doc.rev !== rev) back();
      return false;
    }
  }

  /* ================================================================================================================
   * Settle: move new small items that landed on other symbols
   * ============================================================================================================== */

  /** Items that hang on one component only (bubbles on a tap, gauges, relief valves, flags): they move together. */
  function hangers(doc, id) {
    const out = [];
    for (const p of doc.connectedPipes(id)) {
      const o = p.from && p.from.item === id ? p.to : p.from;
      if (!o || o.port === 'tee') continue;
      const c = doc.get(o.item);
      if (!c || c.type !== 'component' || out.indexOf(c.id) >= 0 || defOf(doc, c).equipment || PID.isLocked(c, doc)) continue;
      const only = doc.connectedPipes(c.id).every(q => { const e = q.from && q.from.item === c.id ? q.to : q.from; return !e || e.item === id; });
      if (only) out.push(c.id);
    }
    return out;
  }

  /** New non-equipment, non-inline components (bubbles, relief valves, branch items) that overlap another symbol are
   *  moved (with what hangs only on them) to the nearest clear spot. No commit. -> number of items moved */
  function settle(doc, newIds, opts = {}) {
    if (!doc || !newIds || !newIds.length) return 0;
    const g = gridOf(doc);
    let moved = 0;
    const isNew = new Set(newIds);
    for (const id of newIds) {
      const it = doc.get(id);
      if (!it || it.type !== 'component' || PID.isLocked(it, doc)) continue;
      const def = defOf(doc, it);
      // drivers (a motor beside its pump: equipment without process nozzles) only when asked (Tidy up layout)
      const driver = !!(opts.drivers && def.equipment && !procPorts(doc, it).length);
      if ((def.equipment && !driver) || (def.inline && procPorts(doc, it).length === 2)) continue;
      // only free-standing items: a bubble, a relief valve or gauge on a short branch, a flag
      const group = [id].concat(hangers(doc, id).filter(x => isNew.has(x)));
      const S = scene(doc, { exclude: group });
      const box0 = PID.Symbols.bboxWorld(it, def);
      const cost0 = boxCost(S, grow(box0, 2), { comp: 1000, label: 150, misc: 300, zone: 600, frame: 2000, pipe: driver ? 400 : 0 }, { ignorePipes: new Set(doc.connectedPipes(id).map(p => p.id)) });
      if (cost0 < 150) continue;
      // the pipes of the group: only lines with a free (tee / far) end can stretch
      let best = null;
      for (let r = g; r <= 16 * g && (!best || best.cost > 0); r += g) {
        for (const [dx, dy] of ring(r, g)) {
          const b = { x: box0.x + dx, y: box0.y + dy, w: box0.w, h: box0.h };
          let cost = boxCost(S, grow(b, 4), { comp: 1000, label: 150, misc: 300, pipe: 120, zone: 600, frame: 2000 }, { ignorePipes: new Set(doc.connectedPipes(id).map(p => p.id)) });
          cost += Math.hypot(dx, dy) * 0.6;
          if (!best || cost < best.cost) best = { dx, dy, cost };
        }
        if (best && best.cost < r * 0.6 + 1) break;
      }
      if (!best || best.cost >= cost0) continue;
      doc.updateMany(group.map(k => { const x = doc.get(k); return { id: k, patch: { x: clean(x.x + best.dx), y: clean(x.y + best.dy) } }; }));
      if (PID.Pipes && PID.Pipes.followComponents && PID.app && PID.app.doc === doc && !opts.noFollow) PID.Pipes.followComponents(group);
      moved++;
    }
    return moved;
  }
  function ring(r, g) {
    const out = [];
    for (let x = -r; x <= r; x += g) { out.push([x, -r]); out.push([x, r]); }
    for (let y = -r + g; y <= r - g; y += g) { out.push([-r, y]); out.push([r, y]); }
    return out;
  }

  /* ================================================================================================================
   * PID.LabelLayout — automatic line-number labels
   * ============================================================================================================== */

  const LABEL_SIZE = 9;       // = render.js PIPE_LABEL_SIZE
  const CAP = 6.6;            // cap height of the label font (baseline offset when the label sits below the line)
  const CROSS = 9;            // clearance from line crossings / hops

  const isAutoLabel = p => p.showLabel !== false && !!p.lineNo && (p.labelPos === null || p.labelPos === undefined || p.labelPos === '');

  /** Offset of the label baseline from the line (as render.js computes it). */
  function labelOff(p) {
    const lt = (PID.LineTypes && PID.LineTypes.get) ? PID.LineTypes.get(p.lineType) : { width: 2 };
    const w = +p.width > 0 ? +p.width : (lt.width || 2);
    return { off: w / 2 + 3 + (lt.deco ? 3.5 : 0), w, aLen: 7.5 + 1.8 * Math.min(w, 4) };
  }

  /** Label box for an anchor on a horizontal / vertical segment; side -1 = above / left, +1 = below / right. */
  function labelBox(x, y, ax, tw, off, side) {
    const lo = side < 0 ? -off - CAP - 1.5 : off - 1, hi = side < 0 ? -off + 2.5 : off + CAP + 2.5;
    if (ax === 'h') return { x: x - tw / 2 - 1.5, y: y + lo, w: tw + 3, h: hi - lo };
    return { x: x + lo, y: y - tw / 2 - 1.5, w: hi - lo, h: tw + 3 };
  }

  /** Positions of all automatic line labels: Map pipeId -> {x, y, angle, seg, below}. jumps = Render.computeJumps map
   *  (its .crossings are kept clear). Labels go where they cover no symbol, tag, text, line or other label; the longest
   *  free stretch near the middle of the line is preferred, above (left of) the line before below (right of) it. */
  function computeLabels(doc, jumps, opts = {}) {
    const out = new Map();
    if (!doc || !doc.items) return out;
    const skip = opts.skip || (() => false); // items that are not drawn (hidden layers) get no label and are not in the way
    const pipes = doc.items.filter(p => p.type === 'pipe' && isAutoLabel(p) && p.points && p.points.length >= 2 && !skip(p.id));
    if (!pipes.length) return out;
    const S = scene(doc, { exclude: opts.skip ? doc.items.map(i => i.id).filter(skip) : [] });
    const crossings = (jumps && jumps.crossings) || new Map();
    const jumpMap = jumps || new Map();
    // spatial pruning: obstacles near each pipe
    const plans = [];
    for (const p of pipes) {
      const pts = p.points;
      const tw = PID.textWidth ? PID.textWidth(String(p.lineNo), LABEL_SIZE) : String(p.lineNo).length * 5.4;
      const M = labelOff(p);
      const bb = grow(G.bboxOfPoints(pts), tw / 2 + 24);
      const comps = S.comps.filter(k => overlaps(bb, k.box));
      const labs = S.labels.filter(k => overlaps(bb, k.box));
      const misc = S.misc.filter(k => overlaps(bb, k.box));
      const segs = S.segs.filter(k => overlaps(bb, k.box));
      const zones = S.zones.filter(k => overlaps(bb, k.box));
      const cr = crossings.get(p.id) || [];
      const hops = jumpMap.get ? (jumpMap.get(p.id) || []) : [];
      const arrow = p.arrow || 'none';
      // the mid flow arrow of the longest segment
      let mid = null;
      if (arrow === 'mid') {
        const s = G.longestSegment(pts);
        if (s) mid = { seg: s.i, x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2, r: M.aLen / 2 + 7 };
      }
      const cands = [];
      const n = pts.length;
      let total = 0;
      for (let i = 0; i < n - 1; i++) total += lenOf(pts[i], pts[i + 1]);
      let acc = 0;
      for (let i = 0; i < n - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const L = lenOf(a, b), ax = axisOf(a, b);
        const base = acc; acc += L;
        if (!ax || L < 1) continue;
        const ux = Math.sign(b[0] - a[0]), uy = Math.sign(b[1] - a[1]);
        const lo = (i === 0 && (arrow === 'start' || arrow === 'both') ? M.aLen + 2 : 2) + tw / 2 + 2;
        const hi = L - (i === n - 2 && (arrow === 'end' || arrow === 'both') ? M.aLen + 2 : 2) - tw / 2 - 2;
        const ts = [];
        if (hi < lo) ts.push(L / 2);
        else {
          const step = Math.max(4, (hi - lo) / 30);
          for (let t = lo; t <= hi + 0.01; t += step) ts.push(t);
          ts.push((lo + hi) / 2);
        }
        const myCross = cr.filter(c => c.seg === i).map(c => (c.x - a[0]) * ux + (c.y - a[1]) * uy);
        const myHops = hops.filter(c => c.seg === i).map(c => (c.x - a[0]) * ux + (c.y - a[1]) * uy);
        for (const t of ts) {
          const x = a[0] + ux * t, y = a[1] + uy * t;
          let fixed = 0;
          if (hi < lo) fixed += 400; // does not fit on this segment
          for (const c of myCross) if (Math.abs(c - t) < tw / 2 + CROSS) fixed += 120;
          for (const c of myHops) if (Math.abs(c - t) < tw / 2 + CROSS) fixed += 60;
          if (mid && mid.seg === i && Math.hypot(mid.x - x, mid.y - y) < tw / 2 + mid.r) fixed += 90;
          // preferences: long segments, the middle of the line, horizontal text
          fixed += -Math.min(L, 400) * 0.05 + Math.abs(base + t - total / 2) * 0.012 + Math.abs(t - L / 2) * 0.02 + (ax === 'v' ? 7 : 0);
          for (const side of [-1, 1]) {
            const box = labelBox(x, y, ax, tw, M.off, side);
            let c = fixed + (side > 0 ? 4 : 0);
            for (const k of comps) if (overlaps(box, k.box, -0.5)) c += 220;
            for (const k of labs) if (overlaps(box, k.box, -0.5)) c += 160;
            for (const k of misc) if (overlaps(box, k.box, -0.5)) c += 150;
            for (const k of zones) if (overlaps(box, k.box)) c += 200;
            for (const k of segs) {
              if (k.id === p.id && k.i === i) continue;
              if (overlaps(box, k.box, -0.5)) c += k.id === p.id ? 50 : 70;
            }
            cands.push({ x, y, ax, seg: i, below: side > 0, box, c, angle: ax === 'h' ? (ux < 0 ? 180 : 0) : (uy < 0 ? -90 : 90) });
          }
        }
      }
      if (!cands.length) continue;
      cands.sort((u, v) => u.c - v.c);
      const good = cands.filter(k => k.c < cands[0].c + 30).length;
      plans.push({ p, cands: cands.slice(0, 160), good });
    }
    // most constrained first; placed labels are obstacles for the next ones
    plans.sort((a, b) => (a.good - b.good) || (a.cands[0].c - b.cands[0].c));
    const placed = [];
    for (const pl of plans) {
      let best = null;
      for (const k of pl.cands) {
        if (best && k.c >= best.score) break;
        let c = k.c;
        for (const q of placed) if (overlaps(k.box, q, 1)) c += 180;
        if (!best || c < best.score) best = { k, score: c };
      }
      const k = best.k;
      placed.push(k.box);
      out.set(pl.p.id, { x: clean(k.x), y: clean(k.y), angle: k.angle, seg: k.seg, below: k.below });
    }
    return out;
  }

  /* ================================================================================================================
   * AutoDraw hooks
   * ============================================================================================================== */

  const CHECK_RE = /^valve\.(check|stopcheck)$/;
  const REDUCER_RE = /^pipe\.(reducer|expander|concentric|eccentric)/;
  const isCV = def => !!def && /^valve\.(control|pneumatic|piston|motor|solenoid|hydraulic|electrohydraulic|butterfly\.pneumatic|ball\.pneumatic|control\.threeway)$/.test(def.id);

  /** Pump discharge lines: reducers at the nozzle, then the check valve, then the rest in the given order (block
   *  valve, flow element, control valve ...). Called by AutoDraw after the topology is normalised. */
  function orderInline(N) {
    let n = 0;
    for (const l of N.lines || []) {
      const src = l.src && l.src.node;
      if (!src || !src.def || !isPumpDef(src.def) || l.utility) continue;
      const items = l.inline.filter(i => !i.branch);
      if (items.length < 2) continue;
      const rank = it => (REDUCER_RE.test(it.sym) ? 0 : CHECK_RE.test(it.sym) ? 1 : 2);
      const sorted = items.map((it, i) => ({ it, i })).sort((a, b) => (rank(a.it) - rank(b.it)) || (a.i - b.i)).map(x => x.it);
      if (sorted.every((it, i) => it === items[i])) continue;
      // keep branch items where they were (they are placed off the line anyway)
      let k = 0;
      l.inline = l.inline.map(it => (it.branch ? it : sorted[k++]));
      n++;
    }
    return n;
  }

  /** Parallel pumps feeding one nozzle: the control valve (and what follows it) of their discharge lines belongs on the
   *  common header, once. Marks those items `header` and keeps them in a group list; AutoDraw puts them on the trunk
   *  line after the last branch tee. Called once per layout, after ports are assigned. */
  function parallelHeaders(plan) {
    const groups = new Map();
    for (const l of plan.lines || []) {
      const s = l.src && l.src.node, d = l.dst && l.dst.node;
      if (!s || !d || !s.def || !isPumpDef(s.def) || l.utility || !l.dst.port) continue;
      const k = d.key + '|' + l.dst.port;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(l);
    }
    const out = [];
    for (const lines of groups.values()) {
      if (lines.length < 2) continue;
      const sym = lines[0].src.node.sym;
      if (!lines.every(l => l.src.node.sym === sym)) continue;
      // header items = from the first control valve on; one set kept (the line that has the most)
      const tail = l => { const it = l.inline.filter(i => !i.branch); const k = it.findIndex(i => isCV(i.def)); return k < 0 ? [] : it.slice(k); };
      const withCV = lines.filter(l => tail(l).length);
      if (!withCV.length) continue;
      const keepLine = withCV.slice().sort((a, b) => tail(b).length - tail(a).length)[0];
      const items = tail(keepLine);
      const dropped = [];
      for (const l of lines) {
        if (l === keepLine) continue;
        const t = new Set(tail(l));
        if (!t.size) continue;
        l.inline = l.inline.filter(i => !t.has(i));
        for (const i of t) dropped.push(i);
      }
      for (const it of items) it.header = true;
      // loops that named a dropped valve use the kept one
      const kept = items.find(i => isCV(i.def));
      for (const I of plan.instruments || []) if (I.valveItem && dropped.indexOf(I.valveItem) >= 0) I.valveItem = kept;
      out.push({ lines, items });
    }
    plan.headerGroups = out;
    return out;
  }

  /** Before each realisation: the header items go onto the group's trunk line (the one the others tee into). */
  function assignHeaders(plan) {
    for (const g of plan.headerGroups || []) {
      for (const l of g.lines) l.inline = l.inline.filter(i => !i.header);
      const trunk = g.lines.find(l => !l.teeOn) || g.lines[0];
      trunk.inline = trunk.inline.concat(g.items);
    }
  }

  /** Flow measurement of a parallel-pump group whose control valve went onto the common header: the sensor taps the
   *  header just downstream of the header items (it measures the total flow the valve controls). -> measure point | null */
  function measureOn(plan, I) {
    if (!plan.headerGroups || !plan.headerGroups.length || !I || !I.fn) return null;
    const v = I.fn.charAt(0);
    const t = I.on || {};
    for (const g of plan.headerGroups) {
      const mine = (t.line && g.lines.indexOf(t.line) >= 0) || (t.node && g.lines.some(l => l.src.node === t.node));
      const ctrl = I.valveItem && g.items.indexOf(I.valveItem) >= 0;
      if (!mine && !ctrl) continue;
      if (v !== 'F' && !ctrl) continue;
      const trunk = g.lines.find(l => l.pipeItems && g.items.some(i => i.comp && l.pipeItems.some(p => p.from && p.from.item === i.comp.id)));
      if (!trunk) return null;
      const comps = g.items.filter(i => i.comp).map(i => i.comp.id);
      let k = -1;
      trunk.pipeItems.forEach((p, i) => { if (p.from && comps.indexOf(p.from.item) >= 0) k = i; });
      if (k < 0) return null;
      const run = trunk.pipeItems.slice(k);
      return { pipe: run[0], run, nearStart: true };
    }
    return null;
  }

  /** Long trains on several rows ("bands"). Called by AutoDraw after the abstract positions are computed: when one
   *  row would need a larger sheet than two or three rows, the columns are cut where few lines cross and the later
   *  rows move below the first, starting again at the left. Edge connectors follow their nozzle's row. */
  function wrapBands(plan, opts = {}) {
    const nodes = plan.layoutNodes || [];
    if (nodes.length < 4 || plan.mode === 'append') return null;
    const cols = new Map();
    for (const n of nodes) {
      if (n.col === undefined) continue;
      if (!cols.has(n.col)) cols.set(n.col, []);
      cols.get(n.col).push(n);
    }
    const idx = Array.from(cols.keys()).sort((a, b) => a - b);
    if (idx.length < 5) return null;
    // extents of each column (symbols, labels and room for instruments)
    const ext = n => ({ x0: n.x + n.bx - 40, x1: n.x + n.bx + n.w + 40, y0: n.y - (n.extTop || -n.by) - 50, y1: n.y + (n.extBot || n.by + n.h) + 50 });
    const colInfo = idx.map(k => {
      const list = cols.get(k);
      const e = list.map(ext);
      return { k, list, x0: Math.min(...e.map(q => q.x0)), x1: Math.max(...e.map(q => q.x1)), y0: Math.min(...e.map(q => q.y0)), y1: Math.max(...e.map(q => q.y1)), edge: list.every(n => n.kind === 'off') };
    });
    const totalW = colInfo[colInfo.length - 1].x1 - colInfo[0].x0;
    const H0 = Math.max(...colInfo.map(c => c.y1)) - Math.min(...colInfo.map(c => c.y0));
    // available drawing area per sheet size (frame minus title block column, header strip)
    const regionOf = size => {
      const AD = PID.AutoDraw;
      const sh = PID.Model.defaultSheet ? PID.Model.defaultSheet() : { size: 'A3' };
      const dims = PID.SheetSizes && PID.SheetSizes.dims ? PID.SheetSizes.dims(size, 'landscape') : null;
      const s2 = Object.assign({}, sh, { size, orientation: 'landscape', showLegend: false, showEquipmentHeader: !!plan.header });
      if (dims) { s2.width = dims[0]; s2.height = dims[1]; }
      const regs = AD && AD.regionsOf ? AD.regionsOf(s2) : [{ x: 0, y: 0, w: s2.width - 60, h: s2.height - 60 }];
      return regs;   // every free area (beside the title block, above it): a block fits when it fits one of them
    };
    const SIZES = ['A3', 'A2', 'A1', 'A0'];
    const fitSize = (w, h) => { for (let i = 0; i < SIZES.length; i++) { if (regionOf(SIZES[i]).some(r => r.w >= w + 20 && r.h >= h + 20)) return i; } return SIZES.length; };
    const one = fitSize(totalW, H0);
    if (one === 0) return null; // fits A3 as it is
    // lines crossing a cut between column i and i+1 (fewer = better; pumps stay with their suction vessel)
    const lines = (plan.lines || []).filter(l => nodes.indexOf(l.src.node) >= 0 && nodes.indexOf(l.dst.node) >= 0);
    const cutCost = i => {
      const kA = colInfo[i].k, kB = colInfo[i + 1].k;
      let c = 0;
      for (const l of lines) {
        const a = l.src.node.col, b = l.dst.node.col;
        if (a === undefined || b === undefined) continue;
        if (Math.min(a, b) <= kA && Math.max(a, b) >= kB) c += l.utility ? 0.5 : 1;
      }
      // keep a pump next to the vessel it draws from
      if (colInfo[i + 1].list.some(n => n.def && isPumpDef(n.def))) c += 1.5;
      if (colInfo[i].edge || colInfo[i + 1].edge) c += 3;
      return c;
    };
    let best = null;
    const GAP = 50;   // between rows, on top of the 50 margin each row already has (room for the return line)
    for (const rows of [2, 3, 4]) {
      if (idx.length < rows * 2) break;
      // cut points close to equal widths, preferring cheap cuts
      const cuts = [];
      let ok = true;
      for (let r = 1; r < rows; r++) {
        const target = colInfo[0].x0 + totalW * r / rows;
        let pick = null;
        for (let i = 0; i < colInfo.length - 1; i++) {
          if (cuts.length && i <= cuts[cuts.length - 1]) continue;
          const pos = (colInfo[i].x1 + colInfo[i + 1].x0) / 2;
          const sc = Math.abs(pos - target) / (totalW / rows) * 4 + cutCost(i);
          if (!pick || sc < pick.sc) pick = { i, sc };
        }
        if (!pick) { ok = false; break; }
        cuts.push(pick.i);
      }
      if (!ok) continue;
      // rows: column ranges
      const ranges = [];
      let s = 0;
      for (const c of cuts) { ranges.push([s, c]); s = c + 1; }
      ranges.push([s, colInfo.length - 1]);
      const widths = ranges.map(([a, b]) => colInfo[b].x1 - colInfo[a].x0);
      const heights = ranges.map(([a, b]) => { const cs = colInfo.slice(a, b + 1); return Math.max(...cs.map(c => c.y1)) - Math.min(...cs.map(c => c.y0)); });
      const W = Math.max(...widths), H = heights.reduce((u, v) => u + v, 0) + GAP * (rows - 1);   // margins are in the extents
      const size = fitSize(W, H);
      const cost = size * 1000 + rows * 120 + cuts.reduce((u, i) => u + cutCost(i), 0) * 40;
      if (size < one && (!best || cost < best.cost)) best = { rows, cuts, ranges, heights, cost, size };
    }
    if (!best) return null;
    // move the rows: each row starts at the left edge, below the previous one
    let yTop = Math.min(...colInfo.slice(best.ranges[0][0], best.ranges[0][1] + 1).map(c => c.y0));
    const g = 10;
    best.ranges.forEach(([a, b], r) => {
      const cs = colInfo.slice(a, b + 1);
      const y0 = Math.min(...cs.map(c => c.y0));
      const dx = r === 0 ? 0 : colInfo[0].x0 - cs[0].x0;
      const dy = r === 0 ? 0 : yTop - y0;
      for (const c of cs) for (const n of c.list) { n.x = snapTo(n.x + dx, g); n.y = snapTo(n.y + dy, g); n.band = r; n.col = n.col - (r === 0 ? 0 : cs[0].k - colInfo[0].k); }
      yTop += best.heights[r] + GAP;
    });
    // edge connectors: feeds stay at the left of their row, products at the right of their row
    for (const n of nodes) { n.x0 = n.x; n.y0 = n.y; }
    plan.bands = best.rows;
    return { rows: best.rows, size: SIZES[best.size] };
  }

  /* ================================================================================================================
   * Public API
   * ============================================================================================================== */

  PID.Placement = {
    scene, boxCost, reliefPlan, addRelief, flagRoute, makeRoom, stationRoom, planBypass, bypassAround, bypassFeasible, blockAndBypass, bypassByEdit, settle, hangers,
    _overlaps: overlaps,
  };
  PID.LabelLayout = { compute: computeLabels, isAuto: isAutoLabel, labelBox };
  PID.AutoDrawPlus = { orderInline, parallelHeaders, assignHeaders, wrapBands, measureOn };
})(window.PID);
