/* P&ID Designer — pipes.js
 * Pipe & signal-line drawing tool, orthogonal routing (PID.Route), pipe editing handles, connected pipes that follow
 * moved / rotated components, inline insertion (pipe split) and healing on delete, tee branches, and the
 * reverse / re-route / straighten commands. See ARCHITECTURE.md §6–§7.
 *
 * Connections: pipe.from / pipe.to is {item: componentId, port: portId} for a component port, or
 * {item: pipeId, port: 'tee'} for a branch that starts / ends on another pipe's segment (a plain tee — nothing extra is
 * drawn). The model keeps only {item, port} ends, so tees use the pipe id as `item` (reports resolve it to the line).
 *
 * Coordinates are world units; screen-constant sizes go through PID.Editor.px().
 */
(function (PID) {
  'use strict';

  const S = PID.svg;
  const G = PID.Geom;
  const bus = PID.bus;
  const f = PID.fmt;

  /* ================================================================================================================
   * Constants & small helpers
   * ============================================================================================================== */

  const STUB = 20;                 // straight run out of / into a port before the first bend
  const TEE = 'tee';               // port id of a branch end that sits on another pipe
  const AX = 1e-4;                 // axis-alignment tolerance (world units)
  const PORT_PX = 14;              // pipe tool / end drags: port magnet radius (screen px)
  const PIPE_PX = 8;               // tee magnet radius (screen px)
  const NEAR_PX = 44;              // components this close to the cursor show their ports (screen px)
  const DRAG_PX = 4;               // press -> drag threshold (screen px)
  const ALL_PORTS_ZOOM = 0.75;     // from this zoom up every port in view is marked while drawing
  const DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
  const OPP = { N: 'S', S: 'N', E: 'W', W: 'E' };

  // routing costs (world units) and penalties
  const C_BEND = 24;               // per bend
  const C_SHORT = 12;              // per inner segment shorter than 8 units (ugly jogs)
  const C_STUB = 30;               // a port end that bends before a full stub
  const P_SPIKE = 5000;            // a segment that doubles back over the previous one
  const P_SIDE = 2000;             // leaving / entering a port sideways
  const P_BOX = 1000;              // crossing a symbol box (+ P_BOX_LEN per unit inside)
  const P_BOX_LEN = 20;
  const CLEAR = 9;                 // runs closer than this to a symbol box (not via its own port) ...
  const P_NEAR = 60;               // ... cost this much (+1 per unit)
  const P_SOFT = 150;              // crossing a tag label (+2 per unit)

  const clean = v => Math.round(v * 1e6) / 1e6;
  const cp = p => [+p[0], +p[1]];
  const toArr = p => (Array.isArray(p) ? [+p[0] || 0, +p[1] || 0] : [+(p && p.x) || 0, +(p && p.y) || 0]);
  const samePt = (a, b, tol = AX) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
  const isDir = d => !!DIRS[d];
  const isH = d => d === 'E' || d === 'W';
  const isV = d => d === 'N' || d === 'S';
  const segLen = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const sign = v => (v > 0 ? 1 : v < 0 ? -1 : 0);
  const connKey = c => (c ? `${c.item}|${c.port}` : '');
  const cloneConn = c => (c ? { item: c.item, port: c.port } : null);
  const isTee = c => !!c && c.port === TEE;
  const teeConn = pipeId => ({ item: pipeId, port: TEE });
  const toSet = v => (v instanceof Set ? v : new Set(Array.isArray(v) ? v : v ? [v] : []));

  /** Compass direction of segment a->b: 'E'|'W'|'N'|'S', 'D' for a diagonal, null for zero length. */
  function dirOf(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if (ax <= AX && ay <= AX) return null;
    if (ay <= AX) return dx > 0 ? 'E' : 'W';
    if (ax <= AX) return dy > 0 ? 'S' : 'N';
    return 'D';
  }
  /** 'h' | 'v' for axis-aligned segments, null for diagonal / zero length. */
  function axisOf(a, b) {
    const d = dirOf(a, b);
    return isH(d) ? 'h' : isV(d) ? 'v' : null;
  }
  function polyLen(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += segLen(pts[i - 1], pts[i]);
    return L;
  }
  /** Remove consecutive duplicate points. */
  function dedupe(pts, tol = AX) {
    const out = [];
    for (const p of pts) {
      const q = cp(p);
      const l = out[out.length - 1];
      if (l && samePt(l, q, tol)) continue;
      out.push(q);
    }
    return out;
  }
  /** Final clean-up of a polyline: no duplicates, no collinear middle points (spikes included), rounded. */
  function tidy(pts) {
    let out = dedupe(pts || []);
    if (out.length > 2) out = G.simplifyPolyline(out);
    return out.map(p => [clean(p[0]), clean(p[1])]);
  }
  /** Lighter clean-up used while dragging: duplicates and same-direction collinear points only. */
  function merge(pts) {
    const out = dedupe(pts);
    for (let i = 1; i < out.length - 1;) {
      const d1 = dirOf(out[i - 1], out[i]), d2 = dirOf(out[i], out[i + 1]);
      if (d1 && d1 !== 'D' && d1 === d2) out.splice(i, 1); else i++;
    }
    return out.map(p => [clean(p[0]), clean(p[1])]);
  }
  const ptsKey = pts => pts.map(p => `${clean(p[0])},${clean(p[1])}`).join(' ');

  // environment (all optional: the module also works headless for routing / model operations)
  const theDoc = () => (PID.Editor && PID.Editor.doc) || PID.app.doc || null;
  /** Items that are drawn, i.e. not on a hidden layer: only those can be picked or snapped to. */
  const shown = (d, list) => list.filter(it => !PID.LayerLib.isHidden(it, d));
  const px = n => (PID.Editor && typeof PID.Editor.px === 'function' ? PID.Editor.px(n) : n);
  const settings = d => (d && d.settings) || PID.Model.defaultSettings();
  const gridOf = d => (+settings(d).gridSize > 0 ? +settings(d).gridSize : 10);
  const snapOn = (d, alt) => settings(d).snap !== false && !alt;
  const lineTypeName = t => PID.LineTypes.get(t).name;
  const defaultArrow = t => (PID.LineTypes.get(t).group === 'signal' ? 'none' : 'end');
  function overlay(key) {
    const e = PID.Editor;
    return e && typeof e.overlayLayer === 'function' && e.svg ? e.overlayLayer(key) : null;
  }
  const clearG = g => { while (g && g.firstChild) g.removeChild(g.firstChild); };
  function setStatus(text) {
    const e = PID.Editor;
    if (e && typeof e.setStatus === 'function') e.setStatus(text);
    else bus.emit('status', text ? String(text) : '');
  }
  function safe(fn, fallback) {
    try { return fn(); } catch (e) { console.error('[PID.Pipes]', e); return fallback; }
  }
  function validBox(b) { return !!b && isFinite(b.x) && isFinite(b.y) && b.w > 0 && b.h > 0; }

  /* ================================================================================================================
   * PID.Route — orthogonal routing
   * ============================================================================================================== */

  /** Overlap length of an axis-aligned segment with the interior of a box (0 when outside / on the edge). */
  function boxOverlap(a, b, box) {
    const e = 0.5;
    const x0 = box.x + e, x1 = box.x + box.w - e, y0 = box.y + e, y1 = box.y + box.h - e;
    if (x1 <= x0 || y1 <= y0) return 0;
    if (Math.abs(a[1] - b[1]) <= AX) {
      const y = a[1];
      if (y <= y0 || y >= y1) return 0;
      const lo = Math.max(Math.min(a[0], b[0]), x0), hi = Math.min(Math.max(a[0], b[0]), x1);
      return hi > lo ? hi - lo : 0;
    }
    if (Math.abs(a[0] - b[0]) <= AX) {
      const x = a[0];
      if (x <= x0 || x >= x1) return 0;
      const lo = Math.max(Math.min(a[1], b[1]), y0), hi = Math.min(Math.max(a[1], b[1]), y1);
      return hi > lo ? hi - lo : 0;
    }
    return 0;
  }

  /** Cheap bounding test: can segment a-b touch box b at all? */
  function segNearBox(a, b, box) {
    return Math.max(a[0], b[0]) > box.x && Math.min(a[0], b[0]) < box.x + box.w &&
      Math.max(a[1], b[1]) > box.y && Math.min(a[1], b[1]) < box.y + box.h;
  }

  /** Candidate channel coordinates on one axis: middle (grid-snapped), both ends, and box edges ± margin. */
  function channels(pv, qv, boxes, horizontalAxis, margin, grid) {
    const out = [];
    const push = v => { if (isFinite(v) && !out.some(o => Math.abs(o - v) <= AX)) out.push(clean(v)); };
    const mid = (pv + qv) / 2;
    push(grid > 0 ? G.snap(mid, grid) : mid);
    push(pv); push(qv);
    for (const b of boxes) {
      const lo = horizontalAxis ? b.x : b.y, hi = lo + (horizontalAxis ? b.w : b.h);
      const l = lo - margin, h = hi + margin;
      push(grid > 0 ? Math.floor(l / grid + 1e-9) * grid : l);
      push(grid > 0 ? Math.ceil(h / grid - 1e-9) * grid : h);
    }
    return out;
  }

  /** Constraint set for scorePath(): {da, db, stub, boxes (hard), soft (labels), boxA, boxB, aIn, bOut, turn, prefer}. */
  function constraints(o) {
    const all = [o.boxA, o.boxB].concat(o.obstacles || []).filter(validBox);
    const boxes = all.filter(b => !b.soft);
    return {
      da: isDir(o.aDir) ? o.aDir : null, db: isDir(o.bDir) ? o.bDir : null,
      stub: o.stub !== undefined ? Math.max(0, +o.stub || 0) : STUB,
      boxes, halos: boxes.map(b => G.expandBox(b, CLEAR)), soft: all.filter(b => b.soft),
      boxA: validBox(o.boxA) ? o.boxA : null, boxB: validBox(o.boxB) ? o.boxB : null,
      aIn: isDir(o.aIn) ? o.aIn : null, bOut: isDir(o.bOut) ? o.bOut : null,
      turn: !!o.turn, prefer: o.prefer === 'h' || o.prefer === 'v' ? o.prefer : null,
    };
  }

  /** Score one candidate path (array of [x,y]). Lower is better; `pen` = constraint penalties only. */
  function scorePath(raw, c, order) {
    const pts = dedupe(raw);
    const n = pts.length;
    if (n < 2) return { points: pts, cost: Infinity, pen: Infinity, order };
    const dirs = [], lens = [];
    let cost = 0, pen = 0, bends = 0;
    for (let i = 0; i < n - 1; i++) {
      const L = segLen(pts[i], pts[i + 1]);
      dirs.push(dirOf(pts[i], pts[i + 1]));
      lens.push(L);
      cost += L;
    }
    for (let i = 1; i < dirs.length; i++) {
      if (dirs[i] === dirs[i - 1]) continue;
      if (dirs[i] === OPP[dirs[i - 1]]) pen += P_SPIKE; else bends++;
    }
    cost += bends * C_BEND;
    const d0 = dirs[0], dl = dirs[dirs.length - 1];
    if (c.da) {
      if (d0 === OPP[c.da]) pen += P_SPIKE; else if (d0 !== c.da) pen += P_SIDE;
      else if (c.stub > 0 && lens[0] < c.stub - AX && n > 2) cost += C_STUB;
    }
    if (c.db) {
      const want = OPP[c.db];
      if (dl === c.db) pen += P_SPIKE; else if (dl !== want) pen += P_SIDE;
      else if (c.stub > 0 && lens[lens.length - 1] < c.stub - AX && n > 2) cost += C_STUB;
    }
    if (c.aIn) {
      if (d0 === OPP[c.aIn]) pen += P_SPIKE;
      else if (c.turn && d0 === c.aIn) cost += 0.5;     // prefer turning at a clicked bend point
    }
    if (c.bOut && dl === OPP[c.bOut]) pen += P_SPIKE;
    if (c.prefer && !c.da) {
      const ax = isH(d0) ? 'h' : isV(d0) ? 'v' : null;
      if (ax && ax !== c.prefer) cost += 0.25;
    }
    for (let i = 1; i < lens.length - 1; i++) if (lens[i] < 8) cost += C_SHORT;
    let extra = 0;
    for (let k = 0; k < c.boxes.length; k++) {
      const box = c.boxes[k], halo = c.halos[k];
      // the run out of a symbol's own port may start inside its clearance zone
      const skipFirst = c.da && box === c.boxA, skipLast = c.db && box === c.boxB;
      for (let i = 0; i < n - 1; i++) {
        if (!segNearBox(pts[i], pts[i + 1], halo)) continue;
        const ov = boxOverlap(pts[i], pts[i + 1], box);
        if (ov > 0) { pen += P_BOX + ov * P_BOX_LEN; continue; }
        if ((i === 0 && skipFirst) || (i === n - 2 && skipLast)) continue;
        const near = boxOverlap(pts[i], pts[i + 1], halo);
        if (near > 0) extra += P_NEAR + near;
      }
    }
    for (const box of c.soft) {
      for (let i = 0; i < n - 1; i++) {
        if (!segNearBox(pts[i], pts[i + 1], box)) continue;
        const ov = boxOverlap(pts[i], pts[i + 1], box);
        if (ov > 0) extra += P_SOFT + ov * 2;
      }
    }
    return { points: pts, cost: cost + pen + extra, pen, extra, order };
  }

  /** All candidate routes, best first. See Route.ortho for the arguments. */
  function routeCandidates(a, aDir, b, bDir, o = {}) {
    const A = toArr(a), B = toArr(b);
    const grid = o.grid !== undefined ? +o.grid || 0 : 10;
    const c = constraints(Object.assign({}, o, { aDir, bDir }));
    const { da, db, stub, boxes } = c;
    const margin = o.margin !== undefined ? +o.margin : (stub || STUB);
    const stubsA = da && stub > 0 ? [stub, 0] : [0];
    const stubsB = db && stub > 0 ? [stub, 0] : [0];
    const out = [];
    let order = 0;
    // phase 1: L, Z and U shapes; phase 2 (only when no clean phase-1 route exists): four inner bends
    const gen = four => {
      for (const sa of stubsA) {
        for (const sb of stubsB) {
          const p = da ? [A[0] + DIRS[da][0] * sa, A[1] + DIRS[da][1] * sa] : A;
          const q = db ? [B[0] + DIRS[db][0] * sb, B[1] + DIRS[db][1] * sb] : B;
          const head = sa > 0 ? [A, p] : [A];
          const tail = sb > 0 ? [q, B] : [B];
          const add = mid => out.push(scorePath(head.concat(mid, tail), c, order++));
          const X = channels(p[0], q[0], boxes, true, margin, grid);
          const Y = channels(p[1], q[1], boxes, false, margin, grid);
          if (!four) {
            add([[q[0], p[1]]]);
            add([[p[0], q[1]]]);
            for (const x of X) add([[x, p[1]], [x, q[1]]]);
            for (const y of Y) add([[p[0], y], [q[0], y]]);
          } else {
            for (const x of X) {
              for (const y of Y) {
                add([[x, p[1]], [x, y], [q[0], y]]);
                add([[p[0], y], [x, y], [x, q[1]]]);
              }
            }
          }
        }
      }
    };
    gen(false);
    let best = null;
    for (const r of out) if (!best || r.cost < best.cost) best = r;
    if (!best || best.pen > 0 || best.extra > 0 || o.thorough) gen(true);
    out.sort((u, v) => (u.cost - v.cost) || (u.order - v.order));
    return out;
  }

  const Route = {
    STUB,
    /** Orthogonal route from a to b (points {x,y} or [x,y]). aDir / bDir = direction the pipe leaves port a / port b
     *  ('N'|'E'|'S'|'W'; 'any' or missing = free point, no stub). The route starts with a `stub`-unit run out of a
     *  and ends with one into b, has as few bends as possible, does not cross opts.boxA / opts.boxB (the symbol
     *  boxes), puts middle runs on the grid and has no duplicate or collinear points.
     *  opts: {stub=20, grid=10 (0 = off), boxA, boxB, obstacles:[box], margin=stub,
     *         aIn: direction the line arrives at a with (no doubling back), bOut: direction it continues after b,
     *         turn: prefer a bend right at a, prefer: 'h'|'v' first-run axis for free starts, variant: 0|1 (alternative)}
     *  Returns [[x,y], ...] (at least 2 points). */
    ortho(a, aDir, b, bDir, opts = {}) {
      return Route.solve(a, aDir, b, bDir, opts).points;
    },
    /** Like ortho() but returns {points, cost, pen} (pen > 0: constraints could not all be met). */
    solve(a, aDir, b, bDir, opts = {}) {
      const A = toArr(a), B = toArr(b);
      if (samePt(A, B)) return { points: [[clean(A[0]), clean(A[1])], [clean(B[0]), clean(B[1])]], cost: 0, pen: 0 };
      const list = routeCandidates(A, aDir, B, bDir, opts);
      let pick = list[0];
      const k = Math.max(0, Math.floor(+opts.variant || 0));
      if (k > 0) {
        const seen = new Set(), ok = [];
        for (const c of list) {
          if (c.pen > 0) continue;
          const key = ptsKey(tidy(c.points));
          if (seen.has(key)) continue;
          seen.add(key);
          ok.push(c);
          if (ok.length > k) break;
        }
        if (ok.length > 1) pick = ok[k % ok.length];
      }
      let pts = tidy(pick.points);
      if (pts.length < 2) pts = [[clean(A[0]), clean(A[1])], [clean(B[0]), clean(B[1])]];
      return { points: pts, cost: pick.cost, pen: pick.pen };
    },
    /** Simple L between two free points; first run along `first` ('h'|'v'). */
    elbow(a, b, first) {
      const A = toArr(a), B = toArr(b);
      const mid = first === 'v' ? [A[0], B[1]] : [B[0], A[1]];
      return tidy([A, mid, B]);
    },
  };

  /* ================================================================================================================
   * Model helpers: ports, boxes, tees, end constraints
   * ============================================================================================================== */

  const defOf = (d, it) => (d && d.symbolDef ? d.symbolDef(it) : (PID.Symbols.get(it.symbol) || PID.Symbols.missing(it.symbol)));
  function compOf(d, id) {
    const c = d && id ? d.get(id) : null;
    return c && c.type === 'component' ? c : null;
  }
  function compBox(d, id) {
    const c = compOf(d, id);
    return c ? PID.Symbols.bboxWorld(c, defOf(d, c)) : null;
  }
  /** World port {id, x, y, dir} of a component connection (null for tees / missing). */
  function portOf(d, conn) {
    if (!conn || isTee(conn)) return null;
    const c = compOf(d, conn.item);
    return c ? PID.Symbols.port(c, conn.port, defOf(d, c)) : null;
  }
  /** Nearest point of a polyline to pt: {seg, x, y, d, t}. */
  function nearestOn(points, pt) {
    let best = null;
    for (let i = 0; i < points.length - 1; i++) {
      const q = G.distToSegment(pt, points[i], points[i + 1]);
      if (!best || q.d < best.d - 1e-9) best = { seg: i, x: q.x, y: q.y, d: q.d, t: q.t };
    }
    return best || { seg: 0, x: points[0][0], y: points[0][1], d: 0, t: 0 };
  }
  /** Direction a branch leaves pipe `pipeId` at pt: perpendicular to the segment under pt, towards `toward`. */
  function teeDir(d, pipeId, pt, toward) {
    const p = d && d.get(pipeId);
    if (!p || p.type !== 'pipe' || p.points.length < 2) return 'any';
    const P = toArr(pt);
    const pts = p.points;
    // directions already taken by the line at P (both ways inside a run, one way at a vertex / end)
    const used = new Set();
    let onLine = false;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (G.distToSegment(P, a, b).d > 0.5) continue;
      onLine = true;
      const toA = dirOf(P, a), toB = dirOf(P, b);
      if (toA && toA !== 'D') used.add(toA);
      if (toB && toB !== 'D') used.add(toB);
    }
    if (!onLine) {
      const near = nearestOn(pts, P);
      const dd = dirOf(pts[near.seg], pts[near.seg + 1]);
      if (isDir(dd)) { used.add(dd); used.add(OPP[dd]); }
    }
    const free = ['N', 'E', 'S', 'W'].filter(k => !used.has(k));
    if (!free.length) return 'any';
    const T = toward ? toArr(toward) : null;
    if (!T || samePt(T, P)) return free.length === 2 && OPP[free[0]] === free[1] ? 'any' : free[0];
    const v = [T[0] - P[0], T[1] - P[1]];
    let best = free[0], bd = -Infinity;
    for (const k of free) { const dot = DIRS[k][0] * v[0] + DIRS[k][1] * v[1]; if (dot > bd + 1e-9) { bd = dot; best = k; } }
    return best;
  }
  /** Routing constraints at one end of a pipe (end 0 = from / points[0], 1 = to / last point):
   *  {x, y, dir, box, conn}. Component ends use the live port position and direction. */
  function endInfo(d, pipe, end, pts) {
    pts = pts || pipe.points;
    const idx = end ? pts.length - 1 : 0;
    const conn = end ? pipe.to : pipe.from;
    const pt = pts[idx];
    if (conn && !isTee(conn)) {
      const port = portOf(d, conn);
      if (port) return { x: port.x, y: port.y, dir: port.dir || 'any', box: compBox(d, conn.item), conn };
    }
    if (isTee(conn)) {
      const nb = pts[end ? idx - 1 : 1] || pt;
      return { x: pt[0], y: pt[1], dir: teeDir(d, conn.item, pt, nb), box: null, conn };
    }
    return { x: pt[0], y: pt[1], dir: 'any', box: null, conn: null };
  }
  /** Boxes of components near a set of points (route obstacles), nearest first. exclude: Set of component ids. */
  /** Obstacles near a set of points, nearest first: symbol boxes of other components (hard, at most `limit`) and the
   *  tag labels of every component around (soft: {x, y, w, h, soft: true}). exclude: Set of component ids. */
  function obstaclesNear(d, pts, exclude, limit = 6) {
    if (!d || !pts || !pts.length) return [];
    const bb = G.expandBox(G.bboxOfPoints(pts.map(toArr)), 60);
    const cx = bb.x + bb.w / 2, cy = bb.y + bb.h / 2;
    const hard = [], soft = [];
    const dist = b => Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy);
    const near = G.expandBox(bb, 40);
    for (const c of d.components()) {
      const def = defOf(d, c);
      const b = PID.Symbols.bboxWorld(c, def);
      if (!validBox(b) || !G.boxesIntersect(near, b)) continue;
      if (!(exclude && exclude.has(c.id)) && G.boxesIntersect(bb, b)) hard.push({ b, dd: dist(b) });
      if (c.showTag === false && !c.showDesc) continue;
      const lab = PID.Model.componentLabel ? safe(() => PID.Model.componentLabel(c, def), null) : null;
      if (lab && validBox(lab.box) && G.boxesIntersect(bb, lab.box)) {
        const lb = G.expandBox(lab.box, 3);
        soft.push({ b: { x: lb.x, y: lb.y, w: lb.w, h: lb.h, soft: true }, dd: dist(lb) });
      }
    }
    hard.sort((u, v) => u.dd - v.dd);
    soft.sort((u, v) => u.dd - v.dd);
    return hard.slice(0, limit).map(o => o.b).concat(soft.slice(0, limit).map(o => o.b));
  }
  const connItem = c => (c && !isTee(c) ? c.item : null);

  /** Set of 'item|port' keys that have a pipe attached. */
  function connectedPorts(d) {
    const s = new Set();
    for (const p of d.pipes()) {
      if (p.from) s.add(connKey(p.from));
      if (p.to) s.add(connKey(p.to));
    }
    return s;
  }
  /** Short human name of a connection target for the status bar. */
  function connLabel(d, conn) {
    if (!conn) return '';
    const it = d.get(conn.item);
    if (!it) return '';
    if (isTee(conn) || it.type === 'pipe') return it.lineNo ? `line ${it.lineNo}` : 'the line';
    const name = it.tag || defOf(d, it).name || 'component';
    return `${name} · ${conn.port}`;
  }

  /** Snap a world point for pipe purposes: ports first, then pipe segments (tees), then the grid.
   *  o: {alt, ports, pipes, exclude, portRadius (px), pipeRadius (px), skipConn}. Returns {x, y, port?, pipe?}. */
  function snapPoint(world, o = {}) {
    const d = theDoc();
    const e = PID.Editor;
    const opts = {
      alt: !!o.alt, ports: o.ports !== false, pipes: o.pipes !== false, exclude: o.exclude || [],
      portRadius: o.portRadius || PORT_PX, pipeRadius: o.pipeRadius || PIPE_PX,
    };
    const run = x => (e && typeof e.snap === 'function' && e.svg ? e.snap(world, x) : localSnap(d, world, x));
    let s = run(opts);
    if (s && s.port && o.skipConn && s.port.item === o.skipConn.item && s.port.port === o.skipConn.port) {
      s = run(Object.assign({}, opts, { ports: false }));
    }
    return slideOffBend(d, s) || { x: world.x, y: world.y };
  }
  /** A tee exactly on a bend of the other line is ambiguous: move it one grid step into the run that was hit. */
  function slideOffBend(d, s) {
    if (!s || !s.pipe || !d) return s;
    const p = d.get(s.pipe.id);
    if (!p || p.type !== 'pipe') return s;
    const pts = p.points;
    const seg = s.pipe.seg;
    const a = pts[seg], b = pts[seg + 1];
    if (!a || !b) return s;
    const P = [s.x, s.y];
    const atA = seg > 0 && samePt(a, P, 0.5), atB = seg + 1 < pts.length - 1 && samePt(b, P, 0.5);
    if (!atA && !atB) return s;
    const from = atA ? a : b, to = atA ? b : a;
    const L = segLen(from, to);
    const step = Math.min(gridOf(d), L / 2);
    if (step < 2) return s;
    const x = clean(from[0] + (to[0] - from[0]) / L * step), y = clean(from[1] + (to[1] - from[1]) / L * step);
    return { x, y, pipe: { id: s.pipe.id, seg, x, y } };
  }
  /** Stand-in for Editor.snap when the editor is not available (tests / headless use). */
  function localSnap(d, world, o) {
    const p = { x: +world.x || 0, y: +world.y || 0 };
    if (!d) return p;
    const ex = new Set(o.exclude || []);
    if (o.ports) {
      const r = px(o.portRadius);
      let best = null;
      for (const it of shown(d, d.components())) {
        if (ex.has(it.id)) continue;
        for (const q of PID.Symbols.portsWorld(it, defOf(d, it))) {
          const dd = Math.hypot(q.x - p.x, q.y - p.y);
          if (dd <= r && (!best || dd < best.d)) best = { d: dd, port: { item: it.id, port: q.id, x: q.x, y: q.y, dir: q.dir } };
        }
      }
      if (best) return { x: best.port.x, y: best.port.y, port: best.port };
    }
    const gridOn = snapOn(d, o.alt);
    if (o.pipes) {
      const r = px(o.pipeRadius);
      let best = null;
      for (const it of shown(d, d.pipes())) {
        if (ex.has(it.id)) continue;
        for (let i = 1; i < it.points.length; i++) {
          const q = G.distToSegment(p, it.points[i - 1], it.points[i]);
          if (q.d <= r && (!best || q.d < best.d)) best = { d: q.d, id: it.id, seg: i - 1, x: q.x, y: q.y };
        }
      }
      if (best) return { x: best.x, y: best.y, pipe: { id: best.id, seg: best.seg, x: best.x, y: best.y } };
    }
    return gridOn ? G.snapPt(p, gridOf(d)) : p;
  }

  /** Normalised connection target of a snap result. kind: 'port' | 'tee' | 'free'. */
  function targetOf(d, s) {
    if (s && s.port) {
      return {
        kind: 'port', x: s.port.x, y: s.port.y, dir: s.port.dir || 'any', box: compBox(d, s.port.item),
        conn: { item: s.port.item, port: s.port.port },
      };
    }
    if (s && s.pipe) return { kind: 'tee', x: s.x, y: s.y, seg: s.pipe.seg, conn: teeConn(s.pipe.id) };
    return { kind: 'free', x: s ? s.x : 0, y: s ? s.y : 0 };
  }

  /* ================================================================================================================
   * Overlay drawing helpers (port markers, targets, preview)
   * ============================================================================================================== */

  function portMarker(g, x, y, r, cls) {
    g.appendChild(S('circle', { class: `pp-port ${cls || ''}`.trim(), cx: f(x), cy: f(y), r: f(r), 'stroke-width': f(px(1.2)) }));
  }
  /** Port markers of the components near `world` (pipe tool / end drags). */
  function drawNearPorts(g, d, world, opts = {}) {
    if (!world) return;
    const pad = px(NEAR_PX);
    const conns = opts.conns || connectedPorts(d);
    for (const c of shown(d, d.components())) {
      if (opts.skip && opts.skip.has(c.id)) continue;
      const b = PID.Symbols.bboxWorld(c, defOf(d, c));
      if (world.x < b.x - pad || world.x > b.x + b.w + pad || world.y < b.y - pad || world.y > b.y + b.h + pad) continue;
      for (const p of PID.Symbols.portsWorld(c, defOf(d, c))) {
        portMarker(g, p.x, p.y, px(3.6), `near${conns.has(`${c.id}|${p.id}`) ? ' connected' : ''}`);
      }
    }
  }
  /** Green ring on a snapped port, orange tee marker on a pipe segment. */
  function drawTarget(g, d, tp) {
    if (!tp) return;
    if (tp.kind === 'port') {
      g.appendChild(S('circle', { class: 'pp-snap-ring', cx: f(tp.x), cy: f(tp.y), r: f(px(8)), 'stroke-width': f(px(2)) }));
      g.appendChild(S('circle', { class: 'pp-snap-dot', cx: f(tp.x), cy: f(tp.y), r: f(px(3.4)), 'stroke-width': f(px(1)) }));
    } else if (tp.kind === 'tee') {
      const p = d.get(tp.conn.item);
      if (p && p.points[tp.seg + 1]) {
        const a = p.points[tp.seg], b = p.points[tp.seg + 1];
        g.appendChild(S('path', { class: 'pp-tee-seg', d: `M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}`, 'stroke-width': f(px(7)) }));
      }
      const s = px(5.5);
      g.appendChild(S('path', {
        class: 'pp-tee-mark', 'stroke-width': f(px(1.2)),
        d: `M${f(tp.x)} ${f(tp.y - s)}L${f(tp.x + s)} ${f(tp.y)}L${f(tp.x)} ${f(tp.y + s)}L${f(tp.x - s)} ${f(tp.y)}Z`,
      }));
    }
  }
  /** A temporary pipe rendered like a real one (line type dashes, decorations, arrow), for previews. */
  function previewPipe(points, lineType, arrow) {
    const tmp = PID.Model.pipe(points, lineType, { arrow: arrow || 'none', showLabel: false });
    tmp.id = '__pipe_preview';
    const g = PID.Render.buildPipe(tmp, { hit: false, jumps: [], crossings: [] });
    g.removeAttribute('data-id');
    g.classList.add('pp-preview');
    return g;
  }
  /** Highlight of an inline insertion target (editor drag-over / ghost). Replaces an earlier highlight in layerG. */
  function highlightTarget(layerG, target) {
    if (!layerG) return null;
    Array.from(layerG.querySelectorAll(':scope > .pp-inline-target')).forEach(n => n.remove());
    const d = theDoc();
    const p = target && d && d.get(target.pipeId);
    if (!p || !p.points[target.seg + 1]) return null;
    const a = p.points[target.seg], b = p.points[target.seg + 1];
    const el = S('path', {
      class: 'pp-inline-target', d: `M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}`, 'stroke-width': f(px(9)),
    });
    layerG.insertBefore(el, layerG.firstChild);
    return el;
  }

  /* ================================================================================================================
   * Pipe tool
   * ============================================================================================================== */

  const T = {
    active: false,
    lineType: null,
    returnTo: null,
    pts: [],          // fixed points of the pipe being drawn
    steps: [],        // pts.length before each click (Backspace / Ctrl+Z undo one click)
    start: null,      // target the pipe starts at {kind, x, y, dir?, box?, conn?}
    flip: 0,          // Space: alternative bend order for the live leg
    pointer: null,    // {world, alt, shift, cx, cy}
    snap: null, target: null, leg: null,
    press: null,      // {cx, cy, dragging}
    keep: false,      // the tool is being re-armed while a line is in progress
    raf: 0, staticRaf: 0,
  };
  const drawing = () => T.pts.length > 0;

  function validType(t) { return t && PID.LineTypes[t] ? t : null; }
  function setLineType(type, opts = {}) {
    const t = validType(type);
    if (!t) return false;
    const changed = t !== T.lineType;
    T.lineType = t;
    if (changed && !opts.silent) bus.emit('linetype:change', t);
    if (changed && T.active) { scheduleUpdate(); setStatus(toolHint()); }
    return changed;
  }
  function currentType() {
    return validType(T.lineType) || validType(settings(theDoc()).defaultLineType) || 'process';
  }

  function toolHint() {
    return `${lineTypeName(currentType())}: click a port, a line or a free point to start · drag from port to port to auto-route · Esc = Select tool`;
  }

  function resetDrawing() {
    T.pts = []; T.steps = []; T.start = null; T.flip = 0; T.leg = null; T.press = null;
  }

  /** Begin a pipe at a target (port / tee / free point). */
  function startAt(tp) {
    resetDrawing();
    T.start = tp;
    T.pts = [[clean(tp.x), clean(tp.y)]];
  }

  /** Changes of somebody else came in while a line is being drawn (js/share.js): it goes on, from where its start is now. */
  function keepStart(d) {
    const c = T.start && T.start.conn, at = T.pts[0], port = c && portOf(d, c);
    if (!c) return;
    if (port) {
      const to = [clean(port.x), clean(port.y)], n = T.pts.length;
      T.start = { kind: 'port', x: port.x, y: port.y, dir: port.dir || 'any', box: compBox(d, c.item), conn: c };
      if (samePt(to, at)) return;
      T.pts = n > 1 ? merge([to, [to[0], at[1]], at].concat(T.pts.slice(1))) : [to];
      T.steps = T.steps.map(k => Math.max(1, k + T.pts.length - n));
      return;
    }
    const on = p => p && p.type === 'pipe' && p.points.length > 1 && nearestOn(p.points, at).d < 0.6;
    const host = isTee(c) && (on(d.get(c.item)) ? d.get(c.item) : d.pipes().find(on)); // the line it branches off may have been cut
    T.start = host ? Object.assign({}, T.start, { conn: teeConn(host.id) }) : { kind: 'free', x: at[0], y: at[1] };
  }

  /** Where the cursor snaps while drawing (never back onto the start port). */
  function toolSnap(world, alt) {
    const skip = drawing() && T.start && T.start.kind === 'port' ? T.start.conn : null;
    return snapPoint(world, { alt, pipes: !alt, skipConn: skip });
  }

  /** The live leg from the last fixed point to a target, as points (first point = last fixed point). */
  function legTo(tp) {
    const d = theDoc();
    const n = T.pts.length;
    const L = T.pts[n - 1];
    const C = [tp.x, tp.y];
    if (samePt(L, C)) return [cp(L)];
    if (T.pointer && T.pointer.shift) return [cp(L), C];
    const first = n === 1;
    let aDir = 'any', boxA = null, aIn = null;
    if (first && T.start) {
      if (T.start.kind === 'port') { aDir = T.start.dir; boxA = T.start.box; }
      else if (T.start.kind === 'tee') aDir = teeDir(d, T.start.conn.item, L, C);
    } else if (!first) {
      const dd = dirOf(T.pts[n - 2], L);
      if (isDir(dd)) aIn = dd;
    }
    let bDir = 'any', boxB = null;
    if (tp.kind === 'port') { bDir = tp.dir; boxB = tp.box; }
    else if (tp.kind === 'tee') bDir = teeDir(d, tp.conn.item, C, L);
    const free = !isDir(aDir) && !aIn;
    const prefer = free ? (Math.abs(C[0] - L[0]) >= Math.abs(C[1] - L[1]) ? 'h' : 'v') : null;
    const grid = snapOn(d, T.pointer && T.pointer.alt) ? gridOf(d) : 0;
    // other symbols between the two ends are avoided when a port is involved (free legs stay simple L shapes)
    let obstacles = null;
    if (boxA || boxB) {
      const ex = new Set([first && T.start ? connItem(T.start.conn) : null, connItem(tp.conn)].filter(Boolean));
      obstacles = obstaclesNear(d, [L, C], ex, 4);
    }
    return Route.ortho(L, aDir, C, bDir, { boxA, boxB, obstacles, aIn, turn: !!aIn, prefer, variant: T.flip, grid });
  }

  function scheduleUpdate() {
    if (T.raf) return;
    T.raf = requestAnimationFrame(() => { T.raf = 0; update(); });
  }
  /** Recompute snap, target and live leg from the last pointer, then redraw the overlay. */
  function update() {
    if (T.raf) { cancelAnimationFrame(T.raf); T.raf = 0; }
    if (!T.active) return;
    const d = theDoc();
    if (!d) return;
    const ptr = T.pointer;
    if (ptr) {
      T.snap = toolSnap(ptr.world, ptr.alt);
      T.target = targetOf(d, T.snap);
      T.leg = drawing() ? legTo(T.target) : null;
    } else {
      T.snap = T.target = T.leg = null;
    }
    redrawTool();
    toolStatus();
  }

  function redrawTool() {
    const g = overlay('pipe-tool');
    if (!g) return;
    clearG(g);
    if (!T.active) return;
    const d = theDoc();
    const ptr = T.pointer;
    // preview of the whole pipe so far (fixed points + live leg)
    if (drawing()) {
      const all = merge(T.pts.concat(T.leg ? T.leg.slice(1) : []));
      if (all.length >= 2) g.appendChild(previewPipe(all, currentType(), defaultArrow(currentType())));
      const s = px(4);
      for (let i = 1; i < T.pts.length; i++) {
        const p = T.pts[i];
        g.appendChild(S('rect', { class: 'pp-vertex-dot', x: f(p[0] - s / 2), y: f(p[1] - s / 2), width: f(s), height: f(s), 'stroke-width': f(px(1)) }));
      }
      const st = T.pts[0];
      g.appendChild(S('circle', {
        class: `pp-start-dot${T.start && T.start.kind !== 'free' ? ' connected' : ''}`,
        cx: f(st[0]), cy: f(st[1]), r: f(px(3.2)), 'stroke-width': f(px(1)),
      }));
    }
    if (ptr) {
      drawNearPorts(g, d, ptr.world, {});
      if (T.target && T.target.kind !== 'free') drawTarget(g, d, T.target);
      else if (T.target) g.appendChild(S('circle', { class: 'pp-cursor-dot', cx: f(T.target.x), cy: f(T.target.y), r: f(px(2.4)) }));
    }
  }

  function toolStatus() {
    const d = theDoc();
    const name = lineTypeName(currentType());
    const tp = T.target;
    if (!drawing()) {
      if (tp && tp.kind === 'port') setStatus(`${name}: click to start at ${connLabel(d, tp.conn)} · drag to another port to auto-route`);
      else if (tp && tp.kind === 'tee') setStatus(`${name}: click to branch off ${connLabel(d, tp.conn)} (tee)`);
      else setStatus(toolHint());
      return;
    }
    const all = merge(T.pts.concat(T.leg ? T.leg.slice(1) : []));
    const len = `${f(polyLen(all) / PID.MM, 0)} mm`;
    if (T.press && T.press.dragging) {
      setStatus(tp && tp.kind === 'port' ? `${name} · release to connect to ${connLabel(d, tp.conn)}`
        : tp && tp.kind === 'tee' ? `${name} · release to tee into ${connLabel(d, tp.conn)}`
          : `${name} · ${len} · release on a port or a line to connect · release elsewhere to continue with clicks · Esc = cancel`);
      return;
    }
    let what;
    if (tp && tp.kind === 'port') what = `click to connect to ${connLabel(d, tp.conn)}`;
    else if (tp && tp.kind === 'tee') what = `click to tee into ${connLabel(d, tp.conn)}`;
    else what = 'click = bend · Enter / double-click = end here';
    setStatus(`${name} · ${len} · ${what} · Backspace = undo · Space = other bend · Shift = any angle · Alt = no snap · Esc = cancel`);
  }

  /** Static port markers of every component in view (zoom >= 0.75) while the pipe tool is active. */
  function scheduleStaticPorts() {
    if (T.staticRaf) return;
    T.staticRaf = requestAnimationFrame(() => { T.staticRaf = 0; drawStaticPorts(); });
  }
  function drawStaticPorts() {
    const g = overlay('pipe-ports');
    if (!g) return;
    clearG(g);
    const e = PID.Editor;
    const d = theDoc();
    if (!T.active || !d || !e || !e.view || e.view.zoom < ALL_PORTS_ZOOM) return;
    const vb = typeof e.visibleBounds === 'function' ? G.expandBox(e.visibleBounds(), 40) : null;
    const conns = connectedPorts(d);
    for (const c of shown(d, d.components())) {
      const def = defOf(d, c);
      if (vb && !G.boxesIntersect(vb, PID.Symbols.bboxWorld(c, def))) continue;
      for (const p of PID.Symbols.portsWorld(c, def)) portMarker(g, p.x, p.y, px(2.6), `static${conns.has(`${c.id}|${p.id}`) ? ' connected' : ''}`);
    }
  }
  function clearToolLayers() {
    clearG(overlay('pipe-tool'));
    clearG(overlay('pipe-ports'));
  }

  function track(ev, ctx) {
    T.pointer = {
      world: ctx && ctx.world ? { x: ctx.world.x, y: ctx.world.y } : (T.pointer ? T.pointer.world : { x: 0, y: 0 }),
      alt: !!(ctx ? ctx.alt : ev && ev.altKey), shift: !!(ctx ? ctx.shift : ev && ev.shiftKey),
      cx: ev && isFinite(ev.clientX) ? ev.clientX : (T.pointer ? T.pointer.cx : 0),
      cy: ev && isFinite(ev.clientY) ? ev.clientY : (T.pointer ? T.pointer.cy : 0),
    };
  }

  /** Append the live leg as fixed points (a click on free space). */
  function fixLeg() {
    const leg = T.leg;
    if (!leg || leg.length < 2) return false;
    T.steps.push(T.pts.length);
    for (const p of leg.slice(1)) T.pts.push([clean(p[0]), clean(p[1])]);
    T.pts = merge(T.pts);
    T.flip = 0;
    return true;
  }

  /** Create the pipe from the fixed points (+ leg) ending at `toConn`; commit; reset. Returns the pipe or null. */
  function finish(leg, toConn) {
    const d = theDoc();
    if (!d || !drawing()) return null;
    const pts = tidy(T.pts.concat(leg ? leg.slice(1) : []));
    if (pts.length < 2 || polyLen(pts) < 1) {
      setStatus('The line is too short — move further away before connecting');
      return null;
    }
    const from = T.start && T.start.conn ? cloneConn(T.start.conn) : null;
    const to = cloneConn(toConn);
    if (from && to && !isTee(from) && from.item === to.item && from.port === to.port) {
      setStatus('A line cannot start and end on the same port');
      return null;
    }
    const lt = currentType();
    const item = d.addNew(PID.Model.pipe(pts, lt, { from, to, arrow: defaultArrow(lt) }));
    if (!item) return null;
    d.commit(`Draw ${lineTypeName(lt)}`);
    const back = T.returnTo;
    resetDrawing();
    const e = PID.Editor;
    if (back && e && typeof e.setTool === 'function') {
      e.setTool(back);
      if (typeof e.select === 'function') e.select([item.id]);
      return item;
    }
    update();
    setStatus(`${lineTypeName(lt)} drawn${to ? ' and connected' : ''} · click to start the next line · Esc = Select tool`);
    return item;
  }

  /** Finish at the cursor (Enter): connect when the cursor is on a port / line, else end at the free point. */
  function finishAtCursor() {
    const tp = T.target;
    if (tp && (tp.kind === 'port' || tp.kind === 'tee')) return finish(T.leg, tp.conn);
    if (T.leg && T.leg.length >= 2) return finish(T.leg, null);
    if (T.pts.length >= 2) return finish(null, null);
    cancelDrawing();
    return null;
  }

  function cancelDrawing(silent) {
    const had = drawing();
    resetDrawing();
    if (T.returnTo && PID.Editor && typeof PID.Editor.setTool === 'function') { PID.Editor.setTool(T.returnTo); return; }
    update();
    if (had && !silent) setStatus(`Line cancelled · ${toolHint()}`);
  }

  /** Backspace / Ctrl+Z while drawing: undo the last click (the start point last). */
  function undoStep() {
    if (!drawing()) return;
    if (!T.steps.length) { cancelDrawing(); return; }
    T.pts.length = T.steps.pop();
    T.flip = 0;
    update();
  }

  function exitTool() {
    const e = PID.Editor;
    if (e && typeof e.setTool === 'function') e.setTool(T.returnTo || 'select');
  }

  const PipeTool = {
    cursor: 'crosshair',
    hint: () => toolHint(),

    activate(opts = {}) {
      const d = theDoc();
      T.active = true;
      if (T.keep && !opts.startPort) {
        // re-armed while drawing (e.g. another line type picked in the palette): keep the line in progress
        T.keep = false;
        setLineType(validType(opts.lineType) || currentType());
        drawStaticPorts();
        update();
        return;
      }
      T.keep = false;
      T.returnTo = opts.returnTo || null;
      resetDrawing();
      const lt = validType(opts.lineType) || validType(T.lineType) || validType(settings(d).defaultLineType) || 'process';
      setLineType(lt);
      T.pointer = null;
      if (opts.ctx && opts.ctx.world) track(opts.pointerEvent || null, opts.ctx);
      else if (PID.Editor && PID.Editor.svg && opts.pointerEvent) {
        const pe = opts.pointerEvent;
        track(pe, { world: PID.Editor.screenToWorld(pe.clientX, pe.clientY) });
      }
      const sp = opts.startPort;
      if (sp && d) {
        const itemId = typeof sp.item === 'object' && sp.item ? sp.item.id : sp.item;
        const conn = { item: itemId, port: sp.port };
        const port = portOf(d, conn);
        if (port) {
          startAt({ kind: 'port', x: port.x, y: port.y, dir: port.dir || 'any', box: compBox(d, itemId), conn });
          if (opts.pointerEvent) T.press = { cx: opts.pointerEvent.clientX, cy: opts.pointerEvent.clientY, dragging: false };
        }
      }
      drawStaticPorts();
      update();
    },
    deactivate(next) {
      T.active = false;
      if (next === 'pipe' && drawing()) {
        T.keep = true;
        if (T.raf) { cancelAnimationFrame(T.raf); T.raf = 0; }
        clearToolLayers();
        return;
      }
      T.keep = false;
      resetDrawing();
      T.pointer = null;
      T.returnTo = null;
      if (T.raf) { cancelAnimationFrame(T.raf); T.raf = 0; }
      clearToolLayers();
    },

    pointerDown(ev, ctx) {
      if (!ctx || ctx.button !== 0) return;
      track(ev, ctx);
      const d = theDoc();
      T.snap = toolSnap(T.pointer.world, T.pointer.alt);
      T.target = targetOf(d, T.snap);
      if (!drawing()) {
        startAt(T.target);
        T.press = { cx: ev.clientX, cy: ev.clientY, dragging: false };
        update();
        return;
      }
      T.leg = legTo(T.target);
      const tp = T.target;
      if (tp.kind === 'port' || tp.kind === 'tee') { finish(T.leg, tp.conn); return; }
      if (!fixLeg()) return; // same point as the last one (second click of a double-click)
      update();
    },
    pointerMove(ev, ctx) {
      if (!ctx) return;
      track(ev, ctx);
      if (T.press && !T.press.dragging && Math.hypot(ev.clientX - T.press.cx, ev.clientY - T.press.cy) >= DRAG_PX) T.press.dragging = true;
      update();
    },
    pointerUp(ev, ctx) {
      const pr = T.press;
      T.press = null;
      if (!pr || !pr.dragging || !drawing()) return;
      if (ctx) track(ev, ctx);
      update();
      const tp = T.target;
      if (tp && (tp.kind === 'port' || tp.kind === 'tee')) { finish(T.leg, tp.conn); return; }
      // released on free space: the dragged leg becomes the first fixed run and drawing continues
      fixLeg();
      update();
    },
    pointerCancel() { T.press = null; },
    pointerLeave() {
      T.pointer = drawing() ? T.pointer : null;
      if (!drawing()) { T.snap = T.target = null; redrawTool(); }
    },
    dblClick() {
      if (!drawing()) return true;
      if (T.pts.length >= 2) finish(null, null); else cancelDrawing();
      return true;
    },
    contextMenu(ev, ctx) {
      if (!drawing()) return false;
      if (ctx) track(ev, ctx);
      if (T.pts.length >= 2) finish(null, null); else cancelDrawing();
      return true;
    },
    keyDown(ev) {
      if (!T.active) return false;
      const key = ev.key;
      if (key === 'Shift' || key === 'Alt') {
        if (T.pointer) { T.pointer.shift = ev.shiftKey || key === 'Shift'; T.pointer.alt = ev.altKey || key === 'Alt'; update(); }
        return false;
      }
      if (ev.ctrlKey || ev.metaKey) {
        if (drawing() && (key === 'z' || key === 'Z') && !ev.shiftKey) { undoStep(); return true; }
        return false;
      }
      if (ev.altKey) return false;
      if (key === 'Escape') {
        if (drawing()) cancelDrawing(); else exitTool();
        return true;
      }
      if (!drawing()) return false;
      if (key === 'Enter') { finishAtCursor(); return true; }
      if (key === 'Backspace') { undoStep(); return true; }
      if (key === ' ' || ev.code === 'Space') {
        if (!ev.repeat) { T.flip = T.flip ? 0 : 1; update(); }
        return true;
      }
      return false;
    },
  };

  /* ================================================================================================================
   * Editing: handles and handle drags (called by the editor's select tool)
   * ============================================================================================================== */

  /** Overlay handles of a selected pipe: vertex squares 'v:i', segment bars 's:i' (perpendicular drag), endpoint
   *  circles 'end:0' / 'end:1' (filled when connected). Constant screen size. */
  // The editor clears its own handle layer on every overlay redraw, including the one on pointerdown. A node removed
  // between mousedown and mouseup gets no click / dblclick, so pipe handles live in a layer of their own ('pipe-handles')
  // that is only rebuilt when the handles really change, and cleared here once they are no longer wanted.
  let handleCache = { key: '', el: null, pipeId: null };
  let handleCheckRaf = 0;
  function drawHandles(layerG, pipe) {
    if (!pipe || pipe.type !== 'pipe' || !Array.isArray(pipe.points)) return;
    const pts = pipe.points;
    const n = pts.length;
    if (n < 2) return;
    const own = overlay('pipe-handles');
    const host = own || layerG;
    if (!host) return;
    const key = `${pipe.id}|${ptsKey(pts)}|${connKey(pipe.from)}|${connKey(pipe.to)}|${f(px(1), 6)}`;
    if (handleCache.el && handleCache.key === key && handleCache.el.parentNode === host) return;
    if (own) clearG(own);
    const g = S('g', { class: 'pp-handles', 'data-pipe': pipe.id });
    handleCache = { key, el: g, pipeId: pipe.id };
    const hit = px(12);
    // segment bars (under the vertex handles)
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ax = axisOf(a, b);
      if (!ax || segLen(a, b) < px(30)) continue;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      const L = px(16), W = px(5);
      const w = ax === 'h' ? L : W, h = ax === 'h' ? W : L;
      const hw = ax === 'h' ? L + px(6) : hit, hh = ax === 'h' ? hit : L + px(6);
      const hg = S('g', {
        class: `pp-handle pp-seg pp-seg-${ax}`, 'data-handle': `s:${i}`, 'data-item': pipe.id,
        style: `cursor:${ax === 'h' ? 'ns-resize' : 'ew-resize'}`,
      });
      hg.appendChild(S('rect', { class: 'pp-hit', x: f(mx - hw / 2), y: f(my - hh / 2), width: f(hw), height: f(hh) }));
      hg.appendChild(S('rect', { class: 'pp-knob', x: f(mx - w / 2), y: f(my - h / 2), width: f(w), height: f(h), rx: f(W / 2), 'stroke-width': f(px(1)) }));
      g.appendChild(hg);
    }
    // interior vertices
    const s = px(8);
    for (let i = 1; i < n - 1; i++) {
      const p = pts[i];
      const hg = S('g', { class: 'pp-handle pp-vertex', 'data-handle': `v:${i}`, 'data-item': pipe.id, style: 'cursor:move' });
      hg.appendChild(S('rect', { class: 'pp-hit', x: f(p[0] - hit / 2), y: f(p[1] - hit / 2), width: f(hit), height: f(hit) }));
      hg.appendChild(S('rect', {
        class: 'pp-knob', x: f(p[0] - s / 2), y: f(p[1] - s / 2), width: f(s), height: f(s), rx: f(px(1.5)), 'stroke-width': f(px(1.25)),
      }));
      g.appendChild(hg);
    }
    // end points
    [[0, pipe.from], [n - 1, pipe.to]].forEach(([idx, conn], k) => {
      const p = pts[idx];
      const hg = S('g', {
        class: `pp-handle pp-end${conn ? ' connected' : ''}${isTee(conn) ? ' tee' : ''}`, 'data-handle': `end:${k}`,
        'data-item': pipe.id, style: 'cursor:crosshair',
      });
      hg.appendChild(S('circle', { class: 'pp-hit', cx: f(p[0]), cy: f(p[1]), r: f(hit / 2 + px(1)) }));
      hg.appendChild(S('circle', { class: 'pp-knob', cx: f(p[0]), cy: f(p[1]), r: f(px(4.5)), 'stroke-width': f(px(1.5)) }));
      g.appendChild(hg);
    });
    host.appendChild(g);
  }
  /** Remove the pipe handles once the editor no longer shows handles for that pipe. */
  function checkHandles() {
    handleCheckRaf = 0;
    const el = handleCache.el;
    if (!el || !el.parentNode) return;
    const e = PID.Editor;
    const d = theDoc();
    const p = d && handleCache.pipeId ? d.get(handleCache.pipeId) : null;
    const sel = e && Array.isArray(e.selection) ? e.selection : [];
    const wanted = !!p && !PID.isLocked(p) && e && (e.tool === 'select' || e.tool === 'pan') && sel.length === 1 && sel[0] === p.id;
    if (!wanted) {
      el.remove();
      handleCache = { key: '', el: null, pipeId: null };
    }
  }
  function scheduleHandleCheck() {
    if (!handleCache.el || handleCheckRaf) return;
    handleCheckRaf = requestAnimationFrame(checkHandles);
  }

  /** Stub length used when a fixed end must keep running straight before a new jog. */
  function stubFor(len, share) { return Math.max(0, Math.min(STUB, len / share)); }

  /** Moving interior vertex i to P while both neighbouring segments keep their orientation. Neighbours that cannot
   *  move (connected ends, vertices whose other segment is collinear) get a jog instead. */
  function moveVertex(pts0, i, P, fixed) {
    const n = pts0.length;
    const V = pts0[i];
    const before = pts0.slice(0, i).map(cp);
    const after = pts0.slice(i + 1).map(cp);
    const bridge = (list, side) => {
      const atEnd = side === 'before';
      const k = atEnd ? list.length - 1 : 0;
      const J = list[k];
      const ax = axisOf(J, V);
      if (!ax) return list;
      const need = ax === 'h' ? Math.abs(J[1] - P[1]) > AX : Math.abs(J[0] - P[0]) > AX;
      if (!need) return list;
      const jIndex = atEnd ? i - 1 : i + 1;
      const isEnd = jIndex === 0 || jIndex === n - 1;
      let movable;
      if (isEnd) movable = !(jIndex === 0 ? fixed.start : fixed.end);
      else {
        const J2 = list[atEnd ? k - 1 : k + 1];
        const ax2 = J2 ? axisOf(J2, J) : null;
        movable = !!ax2 && ax2 !== ax;
      }
      if (movable) {
        list[k] = ax === 'h' ? [J[0], P[1]] : [P[0], J[1]];
        return list;
      }
      // keep J, insert a jog (after a short stub for connected ends)
      const len = ax === 'h' ? Math.abs(V[0] - J[0]) : Math.abs(V[1] - J[1]);
      const st = isEnd ? stubFor(len, 2) : 0;
      const sg = ax === 'h' ? sign(V[0] - J[0]) : sign(V[1] - J[1]);
      const jog = ax === 'h'
        ? [[J[0] + sg * st, J[1]], [J[0] + sg * st, P[1]]]
        : [[J[0], J[1] + sg * st], [P[0], J[1] + sg * st]];
      return atEnd ? list.concat(jog) : jog.reverse().concat(list);
    };
    return merge(bridge(before, 'before').concat([cp(P)], bridge(after, 'after')));
  }

  /** Moving segment k (axis-aligned) perpendicular to itself to coordinate `value`. */
  function moveSegment(pts0, k, value, fixed) {
    const n = pts0.length;
    const a = pts0[k], b = pts0[k + 1];
    const ax = axisOf(a, b);
    if (!ax) return pts0.map(cp);
    const at = p => (ax === 'h' ? [p[0], value] : [value, p[1]]);
    const len = segLen(a, b);
    const bothFixed = (k === 0 && fixed.start) && (k + 1 === n - 1 && fixed.end);
    const share = bothFixed ? 3 : 2;
    const movableAt = (idx, other) => {
      if (idx === 0) return !fixed.start;
      if (idx === n - 1) return !fixed.end;
      const ax2 = axisOf(pts0[other], pts0[idx]);
      return !!ax2 && ax2 !== ax;
    };
    const head = pts0.slice(0, k).map(cp);
    if (movableAt(k, k - 1)) head.push(at(a));
    else {
      const st = k === 0 ? stubFor(len, share) : 0;
      const sg = ax === 'h' ? sign(b[0] - a[0]) : sign(b[1] - a[1]);
      const j = ax === 'h' ? [a[0] + sg * st, a[1]] : [a[0], a[1] + sg * st];
      head.push(cp(a), j, at(j));
    }
    const tail = pts0.slice(k + 2).map(cp);
    if (movableAt(k + 1, k + 2)) tail.unshift(at(b));
    else {
      const st = k + 1 === n - 1 ? stubFor(len, share) : 0;
      const sg = ax === 'h' ? sign(a[0] - b[0]) : sign(a[1] - b[1]);
      const j = ax === 'h' ? [b[0] + sg * st, b[1]] : [b[0], b[1] + sg * st];
      tail.unshift(at(j), j, cp(b));
    }
    return merge(head.concat(tail));
  }

  /** Free end dragged to P (pts oriented with that end last): the last run keeps its orientation; its other vertex
   *  moves along when it can, otherwise a jog is added (after a stub when that vertex is the connected far end). */
  function dragFreeEnd(pts, P, farFixed) {
    const n = pts.length;
    const j = n - 2;
    const J = pts[j], E = pts[n - 1];
    const ax = axisOf(J, E);
    const out = pts.map(cp);
    out[n - 1] = cp(P);
    if (!ax) return out;
    const off = ax === 'h' ? Math.abs(J[1] - P[1]) > AX : Math.abs(J[0] - P[0]) > AX;
    if (!off) return out;
    let movable;
    if (j === 0) movable = !farFixed;
    else { const ax2 = axisOf(pts[j - 1], J); movable = !!ax2 && ax2 !== ax; }
    if (movable) { out[j] = ax === 'h' ? [J[0], P[1]] : [P[0], J[1]]; return out; }
    const len = ax === 'h' ? Math.abs(E[0] - J[0]) : Math.abs(E[1] - J[1]);
    const st = j === 0 ? stubFor(len, 2) : 0;
    const sg = ax === 'h' ? sign(E[0] - J[0]) : sign(E[1] - J[1]);
    const jog = ax === 'h' ? [[J[0] + sg * st, J[1]], [J[0] + sg * st, P[1]]] : [[J[0], J[1] + sg * st], [P[0], J[1] + sg * st]];
    return pts.slice(0, n - 1).map(cp).concat(jog, [cp(P)]);
  }

  /** New points when the end `which` (0 | 1) of a pipe is dragged to target tp ({kind, x, y, dir?, box?, conn?}). */
  function moveEnd(d, orig, which, tp, mods) {
    // work with the dragged end last
    const pts = which === 0 ? orig.points.slice().reverse().map(cp) : orig.points.map(cp);
    const n = pts.length;
    const P = [tp.x, tp.y];
    const farConn = which === 0 ? orig.to : orig.from;
    const far = endInfo(d, { from: farConn, to: null }, 0, pts);
    const farFixed = !!farConn;
    const grid = snapOn(d, mods.alt) ? gridOf(d) : 0;
    let out;
    if (tp.kind !== 'free') {
      // re-route the tail from the best anchor: the previous vertex, a few further back, or (short lines) the far
      // end. Every option is scored as a whole line, so the user's shape is kept unless a cleaner route exists.
      const dir = tp.kind === 'port' ? tp.dir : teeDir(d, tp.conn.item, P, pts[Math.max(0, n - 2)]);
      const ex = new Set([connItem(farConn), connItem(tp.conn)].filter(Boolean));
      const obstacles = obstaclesNear(d, [pts[0], pts[n - 1], P], ex, 4);
      const c = constraints({ aDir: farFixed ? far.dir : null, bDir: dir, boxA: far.box, boxB: tp.box, obstacles });
      let best = null;
      const consider = (cand, dropped) => {
        const sc = scorePath(cand, c, 0).cost + dropped * 4;
        if (!best || sc < best.sc - 1e-9) best = { sc, pts: cand };
      };
      for (let k = n - 2; k >= 1 && n - 2 - k <= 3; k--) {
        const aIn = dirOf(pts[k - 1], pts[k]);
        const r = Route.ortho(pts[k], 'any', P, dir, { aIn: isDir(aIn) ? aIn : null, boxB: tp.box, obstacles, grid });
        consider(pts.slice(0, k).concat(r), n - 2 - k);
      }
      if (n <= 5) {
        const A = farFixed ? [far.x, far.y] : pts[0];
        consider(Route.ortho(A, farFixed ? far.dir : 'any', P, dir, { boxA: far.box, boxB: tp.box, obstacles, grid }), n - 2);
      }
      out = best ? best.pts : [pts[0], P];
    } else if (mods.shift) {
      out = pts.slice(0, n - 1).concat([P]);                 // free angle
    } else if (n >= 3) {
      out = dragFreeEnd(pts, P, farFixed);
    } else if (farFixed && isDir(far.dir)) {
      out = Route.ortho([far.x, far.y], far.dir, P, 'any', { boxA: far.box, grid });
    } else {
      // two free points: keep the original run's axis first
      const ax = axisOf(pts[0], pts[1]) || (Math.abs(P[0] - pts[0][0]) >= Math.abs(P[1] - pts[0][1]) ? 'h' : 'v');
      out = Route.elbow(pts[0], P, ax);
    }
    out = merge(out);
    if (out.length < 2) out = [cp(pts[0]), P];
    return which === 0 ? out.reverse() : out;
  }

  /** Drag of a pipe handle. Returns {cursor, move(ctx), end(ctx), cancel()} or null. */
  function beginHandleDrag(pipeId, handle, ctx0) {
    const d = theDoc();
    const pipe = d && d.get(pipeId);
    if (!pipe || pipe.type !== 'pipe' || PID.isLocked(pipe)) return null;
    const m = /^(v|s|end):(\d+)$/.exec(String(handle || ''));
    if (!m) return null;
    let kind = m[1];
    let idx = +m[2];
    const orig = { points: pipe.points.map(cp), from: cloneConn(pipe.from), to: cloneConn(pipe.to) };
    const branches = withBranches(d, [pipeId]).filter(id => id !== pipeId).map(id => ({ id, patch: { points: d.get(id).points.map(cp) } }));
    const n = orig.points.length;
    if (kind === 'v' && (idx <= 0 || idx >= n - 1)) { kind = 'end'; idx = idx <= 0 ? 0 : 1; }
    if (kind === 's' && (idx < 0 || idx >= n - 1)) return null;
    if (kind === 'end' && idx !== 0 && idx !== 1) return null;
    const fixed = { start: !!orig.from, end: !!orig.to };
    const w0 = ctx0 && ctx0.world ? { x: ctx0.world.x, y: ctx0.world.y } : null;
    const seg = kind === 's' ? axisOf(orig.points[idx], orig.points[idx + 1]) : null;
    if (kind === 's' && !seg) return null;
    let moved = false;
    let endTarget = null;

    const layer = () => overlay('pipe-edit');
    const delta = ctx => (w0 ? { x: ctx.world.x - w0.x, y: ctx.world.y - w0.y } : { x: 0, y: 0 });
    const snapV = (v, alt) => (snapOn(d, alt) ? G.snap(v, gridOf(d)) : v);
    const apply = patch => { d.update(pipeId, patch); moved = true; };

    function drawEndMarkers(ctx, tp) {
      const g = layer();
      if (!g) return;
      clearG(g);
      drawNearPorts(g, d, ctx.world, {});
      if (tp && tp.kind !== 'free') drawTarget(g, d, tp);
    }

    const drag = {
      cursor: kind === 's' ? (seg === 'h' ? 'ns-resize' : 'ew-resize') : kind === 'end' ? 'crosshair' : 'move',
      move(ctx) {
        if (!ctx || !ctx.world) return;
        const dl = delta(ctx);
        if (kind === 'v') {
          const V = orig.points[idx];
          const P = [clean(snapV(V[0] + dl.x, ctx.alt)), clean(snapV(V[1] + dl.y, ctx.alt))];
          let pts;
          if (ctx.shift) { pts = orig.points.map(cp); pts[idx] = P; pts = dedupe(pts); }
          else pts = moveVertex(orig.points, idx, P, fixed);
          apply({ points: pts });
          setStatus(`Move bend · ${f(P[0], 1)}, ${f(P[1], 1)} · Shift = free angle · Alt = no snap · Esc = cancel`);
        } else if (kind === 's') {
          const a = orig.points[idx];
          const value = clean(seg === 'h' ? snapV(a[1] + dl.y, ctx.alt) : snapV(a[0] + dl.x, ctx.alt));
          apply({ points: moveSegment(orig.points, idx, value, fixed) });
          setStatus(`Move segment · offset ${f(value - (seg === 'h' ? a[1] : a[0]), 1)} · Alt = no snap · Esc = cancel`);
        } else {
          const far = idx === 0 ? orig.to : orig.from;
          const s = snapPoint(ctx.world, { alt: ctx.alt, pipes: !ctx.alt, exclude: [pipeId], skipConn: far && !isTee(far) ? far : null });
          const tp = targetOf(d, s);
          endTarget = tp;
          const pts = moveEnd(d, orig, idx, tp, { shift: ctx.shift, alt: ctx.alt });
          const key = idx === 0 ? 'from' : 'to';
          apply({ points: pts, [key]: tp.kind === 'free' ? null : cloneConn(tp.conn) });
          drawEndMarkers(ctx, tp);
          setStatus(tp.kind === 'port' ? `Release to connect to ${connLabel(d, tp.conn)}`
            : tp.kind === 'tee' ? `Release to tee into ${connLabel(d, tp.conn)}`
              : 'Release to leave the end free · drop on a port or a line to connect · Shift = free angle · Esc = cancel');
        }
      },
      end() {
        clearG(layer());
        const cur = d.get(pipeId);
        if (!cur) return;
        if (!moved) return;
        const pts = tidy(cur.points);
        const back = ptsKey(pts) === ptsKey(orig.points) && connKey(cur.from) === connKey(orig.from) && connKey(cur.to) === connKey(orig.to);
        if (back || pts.length < 2 || polyLen(pts) < 0.5) { drag.cancel(); return; }
        d.update(pipeId, { points: pts });
        let label = 'Edit pipe';
        if (kind === 'end') {
          const before = idx === 0 ? orig.from : orig.to;
          const after = endTarget && endTarget.kind !== 'free' ? endTarget.conn : null;
          if (connKey(before) !== connKey(after)) label = after ? 'Connect pipe' : 'Disconnect pipe';
        }
        d.commit(label);
      },
      cancel() {
        clearG(layer());
        if (d.get(pipeId)) d.updateMany([{ id: pipeId, patch: { points: orig.points.map(cp), from: cloneConn(orig.from), to: cloneConn(orig.to) } }].concat(branches));
      },
    };
    return drag;
  }

  /** Double-click on a selected pipe: a vertex handle removes that bend; a segment adds a vertex at the click point.
   *  Returns true when handled (commits). */
  function onDblClick(pipeId, ctx) {
    const d = theDoc();
    const pipe = d && d.get(pipeId);
    if (!pipe || pipe.type !== 'pipe' || PID.isLocked(pipe) || !ctx) return false;
    const t = ctx.target || {};
    if (t.kind === 'handle') {
      const m = /^(v|s|end):(\d+)$/.exec(String(t.handle || ''));
      if (!m) return false;
      if (m[1] === 'v') return removeVertex(pipeId, +m[2]);
      if (m[1] === 's') {
        const a = pipe.points[+m[2]], b = pipe.points[+m[2] + 1];
        if (!a || !b) return false;
        return addVertex(pipeId, +m[2], ctx.world || { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }, ctx.alt);
      }
      return false;
    }
    if (t.kind !== 'item' || !ctx.world) return false;
    const P = toArr(ctx.world);
    const near = nearestOn(pipe.points, P);
    // on (or right next to) an interior vertex: remove it
    for (let i = 1; i < pipe.points.length - 1; i++) {
      if (segLen(pipe.points[i], P) <= px(6)) return removeVertex(pipeId, i);
    }
    return addVertex(pipeId, near.seg, ctx.world, ctx.alt);
  }

  /** Split segment `seg` with a new vertex at the (grid-snapped) projection of `world`. Commits. */
  function addVertex(pipeId, seg, world, alt) {
    const d = theDoc();
    const pipe = d.get(pipeId);
    const a = pipe.points[seg], b = pipe.points[seg + 1];
    if (!a || !b) return false;
    const q = G.distToSegment(world, a, b);
    let P = [q.x, q.y];
    const ax = axisOf(a, b);
    if (snapOn(d, alt) && ax) {
      const gs = gridOf(d);
      if (ax === 'h') P = [PID.clamp(G.snap(P[0], gs), Math.min(a[0], b[0]), Math.max(a[0], b[0])), a[1]];
      else P = [a[0], PID.clamp(G.snap(P[1], gs), Math.min(a[1], b[1]), Math.max(a[1], b[1]))];
    }
    P = [clean(P[0]), clean(P[1])];
    if (samePt(P, a, 0.5) || samePt(P, b, 0.5)) return true; // nothing to split
    const pts = pipe.points.map(cp);
    pts.splice(seg + 1, 0, P);
    d.update(pipeId, { points: pts });
    d.commit('Add bend');
    return true;
  }

  /** Remove interior vertex i, keeping the line orthogonal (the adjacent jog collapses). Commits. */
  function removeVertex(pipeId, i) {
    const d = theDoc();
    const pipe = d.get(pipeId);
    const pts0 = pipe.points;
    const n = pts0.length;
    if (i <= 0 || i >= n - 1) return false;
    let pts = pts0.map(cp);
    pts.splice(i, 1);
    const J = i - 1, K = i; // the two former neighbours, now adjacent
    if (!axisOf(pts[J], pts[K]) && !samePt(pts[J], pts[K])) {
      const last = pts.length - 1;
      // which coordinate a neighbour may change without breaking its other segment ('both' = free end)
      const freeAxis = (idx, other) => {
        if (idx === 0) return pipe.from ? null : 'both';
        if (idx === last) return pipe.to ? null : 'both';
        const ax = axisOf(pts[other], pts[idx]);
        return ax === 'h' ? 'x' : ax === 'v' ? 'y' : null;
      };
      const smaller = () => (Math.abs(pts[J][0] - pts[K][0]) < Math.abs(pts[J][1] - pts[K][1]) ? 'x' : 'y');
      const alignJ = c => { pts[J] = c === 'y' ? [pts[J][0], pts[K][1]] : [pts[K][0], pts[J][1]]; };
      const alignK = c => { pts[K] = c === 'y' ? [pts[K][0], pts[J][1]] : [pts[J][0], pts[K][1]]; };
      const fa = freeAxis(J, J - 1), fb = freeAxis(K, K + 1);
      if (fa === 'x' || fa === 'y') alignJ(fa);
      else if (fb === 'x' || fb === 'y') alignK(fb);
      else if (fa === 'both') alignJ(smaller());
      else if (fb === 'both') alignK(smaller());
    }
    pts = tidy(pts);
    // the result must stay orthogonal and still leave its ports straight; otherwise re-route between the ends
    const a = endInfo(d, pipe, 0, pts), b = endInfo(d, pipe, 1, pts);
    const portEnd = c => c && !isTee(c);
    const bad = pts.length < 2 || (!hasDiagonal(pts0) && hasDiagonal(pts)) ||
      (portEnd(pipe.from) && !endLeaves(pts, 0, a.dir)) || (portEnd(pipe.to) && !endLeaves(pts, 1, b.dir));
    if (bad) {
      pts = Route.ortho([a.x, a.y], a.dir, [b.x, b.y], b.dir, { boxA: a.box, boxB: b.box, grid: snapOn(d) ? gridOf(d) : 0 });
      if (ptsKey(pts) === ptsKey(pts0)) { setStatus('This bend is needed to keep the line orthogonal'); return true; }
    }
    d.update(pipeId, { points: pts });
    d.commit('Remove bend');
    return true;
  }
  function hasDiagonal(pts) {
    for (let i = 0; i < pts.length - 1; i++) if (dirOf(pts[i], pts[i + 1]) === 'D') return true;
    return false;
  }

  /* ================================================================================================================
   * Follow-on-move: connected pipes follow moved / rotated components (no commit; called every frame)
   * ============================================================================================================== */

  // pipeId -> {base: points at the start of the current step, out: key of what we last wrote, ends: which ends have moved}
  const followCache = new Map();
  function followBase(d, p, atA, atB) {
    const cur = ptsKey(p.points);
    let c = followCache.get(p.id);
    // an end that moved before and hangs on nothing now stays where it is: start from the line as it is
    if (!c || c.out !== cur || (c.ends[0] && !portOf(d, p.from)) || (c.ends[1] && !portOf(d, p.to))) {
      c = { base: p.points.map(cp), out: cur, ends: [false, false] };
      followCache.set(p.id, c);
    }
    c.ends = [c.ends[0] || atA, c.ends[1] || atB];
    return c;
  }

  /** Does the end segment at `end` (0|1) leave its end point in direction `dir`? */
  function endLeaves(pts, end, dir) {
    if (!isDir(dir)) return true;
    const n = pts.length;
    const d0 = end ? dirOf(pts[n - 1], pts[n - 2]) : dirOf(pts[0], pts[1]);
    return d0 === dir || d0 === 'D';
  }

  /** Move the end at index 0 of `q` (oriented copy) to port P: simple orthogonal adjust when possible, else null. */
  function adjustEnd(q, P, pdir, farFree, farDir) {
    const n = q.length;
    const E = q[0], N = q[1];
    const ax = axisOf(E, N);
    const r = q.map(cp);
    r[0] = cp(P);
    if (!ax) {
      if (dirOf(E, N) === 'D') return r; // free-angle run: stays free-angle
      return null;
    }
    const perp = ax === 'h' ? Math.abs(P[1] - E[1]) > AX : Math.abs(P[0] - E[0]) > AX;
    if (perp) {
      if (n === 2) {
        if (!farFree) return null;
        r[1] = ax === 'h' ? [N[0], P[1]] : [P[0], N[1]];
      } else {
        const ax2 = axisOf(N, q[2]);
        if (!ax2 || ax2 === ax) return null;
        r[1] = ax === 'h' ? [N[0], P[1]] : [P[0], N[1]];
        // the next run may shrink, but must not flip over (the bend would cross its neighbour)
        const before = dirOf(N, q[2]), after = dirOf(r[1], r[2]);
        if (after && after !== before) return null;
      }
    }
    const d0 = dirOf(r[0], r[1]);
    if (!d0) return null;                                   // zero-length end segment
    if (isDir(pdir) ? d0 !== pdir : false) return null;      // reversed into the symbol / turned
    if (n === 2 && d0 === 'D') return null;
    const m = merge(r);
    if (m.length < 2) return null;
    if (isDir(farDir) && !endLeaves(m, 1, farDir)) return null; // the far end must still leave its port straight
    return r;
  }
  /** Port direction at the far end of a connection (component port dir, tee perpendicular), or null. */
  function farDirOf(d, farConn, oriented) {
    if (!farConn) return null;
    const info = endInfo(d, { from: farConn, to: null }, 0, oriented.slice().reverse());
    return isDir(info.dir) ? info.dir : null;
  }

  /** Re-route the end portion of oriented copy q from port P (dir, box) to the next stable vertex. */
  function rerouteEnd(d, q, P, pdir, box, far, grid, obstacles) {
    const n = q.length;
    // candidates: re-join the existing line at one of the next few vertices, or (short lines) route end to end;
    // each is scored as a whole line, with a small bonus for keeping existing vertices
    const c = constraints({ aDir: pdir, bDir: far ? far.dir : null, boxA: box, boxB: far ? far.box : null, obstacles });
    let best = null;
    const consider = (cand, dropped) => {
      const sc = scorePath(cand, c, 0).cost + dropped * 4;
      if (!best || sc < best.sc - 1e-9) best = { sc, pts: cand };
    };
    for (let k = 2; k <= n - 2 && k <= 3; k++) {
      const bOut = dirOf(q[k], q[k + 1]);
      const r = Route.ortho(P, pdir, q[k], 'any', { boxA: box, bOut: isDir(bOut) ? bOut : null, obstacles, grid });
      consider(r.concat(q.slice(k + 1)), k - 1);
    }
    if (n <= 6 || !best) {
      const B = far ? [far.x, far.y] : q[n - 1];
      consider(Route.ortho(P, pdir, B, far ? far.dir : 'any', { boxA: box, boxB: far ? far.box : null, obstacles, grid }), n - 2);
    }
    return best.pts;
  }

  /** Follow one end (0|1) of pipe p (current from/to) given points `pts`; returns new points. */
  function followEnd(d, p, pts, end) {
    const conn = end ? p.to : p.from;
    const port = portOf(d, conn);
    if (!port) return pts;
    const P = [port.x, port.y];
    let q = end ? pts.slice().reverse().map(cp) : pts.map(cp);
    const farConn = end ? p.from : p.to;
    if (samePt(q[0], P) && endLeaves(q, 0, port.dir)) return pts;
    const adj = adjustEnd(q, P, port.dir, !farConn, farDirOf(d, farConn, q));
    if (adj) q = adj;
    else {
      const farInfo = farConn ? endInfo(d, { from: farConn, to: null }, 0, q.slice().reverse()) : null;
      const ex = new Set([connItem(conn), connItem(farConn)].filter(Boolean));
      const obstacles = obstaclesNear(d, [P, q[Math.min(2, q.length - 1)]], ex, 4);
      q = rerouteEnd(d, q, P, port.dir, compBox(d, conn.item), farInfo, snapOn(d) ? gridOf(d) : 0, obstacles);
    }
    return end ? q.reverse() : q;
  }

  /** The points of line p, which ran along `base`, when the component at its start (atA) and / or at its end (atB) has moved. Also
   *  used for a drawing that is not open (js/merge-lib.js): d = {get, components, pipes, symbolDef, settings}. */
  function follow(d, p, base, atA, atB) {
    if (atA && atB) {
      // both ends on moved components: a pure translation keeps the shape
      const pa = portOf(d, p.from), pb = portOf(d, p.to);
      const n = base.length;
      if (pa && pb) {
        const da = [pa.x - base[0][0], pa.y - base[0][1]], db = [pb.x - base[n - 1][0], pb.y - base[n - 1][1]];
        if (samePt(da, db) && endLeaves(base, 0, pa.dir) && endLeaves(base, 1, pb.dir)) {
          return base.map(q => [clean(q[0] + da[0]), clean(q[1] + da[1])]);
        }
      }
    }
    let pts = base.map(cp);
    if (atA) pts = followEnd(d, p, pts, 0);
    if (atB) pts = followEnd(d, p, pts, 1);
    return tidy(pts);
  }

  /** Update every pipe connected to the components `ids` so its ends stay on their ports.
   *  opts: {skip|exclude: Set|Array of pipe ids the caller moves itself}. No commit. */
  function followComponents(ids, opts = {}) {
    const d = theDoc();
    if (!d) return;
    const moved = toSet(ids);
    if (!moved.size) return;
    const skip = new Set([...toSet(opts.skip), ...toSet(opts.exclude)]);
    const patches = [];
    for (const p of d.pipes()) {
      if (skip.has(p.id) || p.locked) continue;
      let atA = !!(p.from && !isTee(p.from) && moved.has(p.from.item));
      let atB = !!(p.to && !isTee(p.to) && moved.has(p.to.item));
      if (!atA && !atB) continue;
      const c = followBase(d, p, atA, atB);
      [atA, atB] = c.ends; // the other end as well when it moved earlier in this step
      const pts = follow(d, p, c.base, atA, atB);
      if (pts.length < 2) continue;
      c.out = ptsKey(pts);
      if (ptsKey(p.points) !== c.out) patches.push({ id: p.id, patch: { points: pts } });
    }
    if (patches.length) d.updateMany(patches);
  }

  /* ================================================================================================================
   * Tees: branches stay on the line they tee into when that line changes
   * ============================================================================================================== */

  /** These lines and every line that tees into one of them, over any number of steps: all that syncTees may change. */
  function withBranches(d, ids) {
    const out = new Set(ids);
    for (let n = -1; n !== out.size;) {
      n = out.size;
      for (const p of d.pipes()) if ([p.from, p.to].some(c => isTee(c) && out.has(c.item))) out.add(p.id);
    }
    return Array.from(out);
  }

  let teeDepth = 0;
  let teeMute = 0;                 // > 0 while this module splits / merges lines and re-targets tees itself
  function withTeesMuted(fn) {
    teeMute++;
    try { return fn(); } finally { teeMute--; }
  }
  /** The points of branch q when the line at its end (0|1) runs somewhere else now, or null when it is still on it. */
  function followTee(d, q, cur, end) {
    const main = d.get((end ? q.to : q.from).item);
    const idx = end ? cur.length - 1 : 0;
    const near = nearestOn(main.points, cur[idx]);
    if (near.d <= 1e-3) return null;
    const P = [clean(near.x), clean(near.y)];
    let o = end ? cur.slice().reverse() : cur.slice();
    const tdir = teeDir(d, main.id, P, o[1]);
    const farConn = end ? q.from : q.to;
    const adj = adjustEnd(o, P, isDir(tdir) ? tdir : 'any', !farConn, farDirOf(d, farConn, o));
    if (adj) o = adj;
    else {
      const farInfo = farConn ? endInfo(d, { from: farConn, to: null }, 0, o.slice().reverse()) : null;
      o = rerouteEnd(d, o, P, tdir, null, farInfo, gridOf(d));
    }
    return end ? o.reverse() : o;
  }
  function syncTees(d, changedIds) {
    if (teeDepth > 4) return;
    const changed = toSet(changedIds);
    const patches = [];
    for (const q of d.pipes()) {
      if (q.locked) continue;
      let pts = null;
      for (const end of [0, 1]) {
        const c = end ? q.to : q.from;
        if (!isTee(c) || !changed.has(c.item) || c.item === q.id) continue;
        const main = d.get(c.item);
        if (!main || main.type !== 'pipe' || main.points.length < 2) continue;
        pts = followTee(d, q, pts || q.points.map(cp), end) || pts;
      }
      if (pts) {
        pts = tidy(pts);
        if (pts.length >= 2 && ptsKey(pts) !== ptsKey(q.points)) patches.push({ id: q.id, patch: { points: pts } });
      }
    }
    if (!patches.length) return;
    teeDepth++;
    try { d.updateMany(patches); } finally { teeDepth--; }
  }

  /** Point pipes that tee into `fromId` at `toId` when their tee point now lies on toId (after split / merge). */
  function retargetTees(d, fromId, toId, test) {
    const patches = [];
    for (const q of d.pipes()) {
      for (const end of [0, 1]) {
        const c = end ? q.to : q.from;
        if (!isTee(c) || c.item !== fromId) continue;
        const pt = end ? q.points[q.points.length - 1] : q.points[0];
        if (test(pt)) patches.push({ id: q.id, patch: { [end ? 'to' : 'from']: teeConn(toId) } });
      }
    }
    if (patches.length) d.updateMany(patches);
  }

  /* ================================================================================================================
   * Inline insertion (split) and healing (merge)
   * ============================================================================================================== */

  /** Port span of an inline symbol (distance between its first two ports, scaled). */
  function inlineSpan(def, scale) {
    const p0 = def.ports[0], p1 = def.ports[1];
    return Math.hypot((+p1.x || 0) - (+p0.x || 0), (+p1.y || 0) - (+p0.y || 0)) * (+scale || 1);
  }

  /** Nearest pipe segment an inline component {symbol, x, y, rot?, id?} could be dropped onto:
   *  {pipeId, seg, x, y, horizontal} | null. A locked line is never cut; {locked: true} looks for one of those only. */
  function findInlineTarget(c, { locked = false } = {}) {
    const d = theDoc();
    if (!d || !c || !c.symbol) return null;
    const def = d.symbolDef(c);
    if (!def || !def.inline || !def.ports || def.ports.length < 2) return null;
    const L = inlineSpan(def, c.scale);
    const tol = Math.max(12, px(12), 0.5 * L);
    const pt = [+c.x || 0, +c.y || 0];
    let best = null;
    for (const p of shown(d, d.pipes())) {
      if (PID.isLocked(p, d) !== locked) continue;
      if (c.id && ((p.from && p.from.item === c.id) || (p.to && p.to.item === c.id))) continue;
      const pts = p.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const ax = axisOf(a, b);
        if (!ax) continue;
        const len = segLen(a, b);
        if (len < L + 4) continue;
        const q = G.distToSegment(pt, a, b);
        if (q.d > tol || (best && q.d >= best.d)) continue;
        best = { d: q.d, pipeId: p.id, seg: i, a, b, ax, x: q.x, y: q.y };
      }
    }
    if (!best) return null;
    // keep the symbol inside the segment
    const { a, b, ax } = best;
    const half = L / 2 + 2;
    let x = best.x, y = best.y;
    if (ax === 'h') x = PID.clamp(x, Math.min(a[0], b[0]) + half, Math.max(a[0], b[0]) - half);
    else y = PID.clamp(y, Math.min(a[1], b[1]) + half, Math.max(a[1], b[1]) - half);
    return { pipeId: best.pipeId, seg: best.seg, x: clean(x), y: clean(y), horizontal: ax === 'h' };
  }

  const norm360 = a => ((Math.round(+a || 0) % 360) + 360) % 360;

  /** Rotation that makes ports[0] -> ports[1] run in compass direction `dir` (flips kept). */
  function inlineRotation(comp, def, dir) {
    const want = DIRS[dir];
    const cands = [norm360(comp.rot), 0, 90, 180, 270];
    for (const rot of cands) {
      if (rot % 90) continue;
      const ps = PID.Symbols.portsWorld(Object.assign({}, comp, { x: 0, y: 0, rot }), def);
      const v = [ps[1].x - ps[0].x, ps[1].y - ps[0].y];
      const L = Math.hypot(v[0], v[1]);
      if (L < AX) continue;
      if ((v[0] * want[0] + v[1] * want[1]) / L > 0.999) return rot;
    }
    return null;
  }

  /** Split pipe target.pipeId at inline component `componentId`: the component is rotated so its first port faces
   *  upstream (point order = flow), placed with its port line on the pipe, and the pipe becomes two pipes connected
   *  to its in / out ports. No commit. Returns {pipe1, pipe2} or false. */
  function insertInline(componentId, target) {
    const d = theDoc();
    const comp = d && d.get(componentId);
    const pipe = target && d && d.get(target.pipeId);
    if (!comp || comp.type !== 'component' || !pipe || pipe.type !== 'pipe' || PID.isLocked(pipe, d)) return false;
    const def = d.symbolDef(comp);
    if (!def.inline || !def.ports || def.ports.length < 2) return false;
    const pts = pipe.points;
    let s = Number.isInteger(+target.seg) ? +target.seg : -1;
    if (s < 0 || s >= pts.length - 1 || !axisOf(pts[s], pts[s + 1])) {
      if (!isFinite(target.x) || !isFinite(target.y)) return false;
      s = nearestOn(pts, [target.x, target.y]).seg;
    }
    const a = pts[s], b = pts[s + 1];
    const dir = dirOf(a, b);
    if (!isH(dir) && !isV(dir)) return false;
    const rot = inlineRotation(comp, def, dir);
    if (rot === null) return false;
    const horizontal = isH(dir);
    const probe = PID.Symbols.portsWorld(Object.assign({}, comp, { x: 0, y: 0, rot }), def);
    const span = Math.abs(horizontal ? probe[1].x - probe[0].x : probe[1].y - probe[0].y);
    const midOff = { x: (probe[0].x + probe[1].x) / 2, y: (probe[0].y + probe[1].y) / 2 };
    const lo = horizontal ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
    const hi = horizontal ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
    const MIN = 2;
    if (hi - lo < span + 2 * MIN - AX) return false;
    // along-axis centre of the port line: where the component already is (aligned ghost), else the target point
    const curPs = PID.Symbols.portsWorld(comp, def);
    const curMid = [(curPs[0].x + curPs[1].x) / 2, (curPs[0].y + curPs[1].y) / 2];
    const nearCur = G.distToSegment(curMid, a, b).d <= Math.max(24, span);
    let t = horizontal ? (nearCur ? curMid[0] : +target.x) : (nearCur ? curMid[1] : +target.y);
    if (!isFinite(t)) t = (lo + hi) / 2;
    // put the component centre on the grid when snapping (ports then land on the grid too)
    const off = horizontal ? midOff.x : midOff.y;
    if (snapOn(d)) t = G.snap(t - off, gridOf(d)) + off;
    t = PID.clamp(t, lo + span / 2 + MIN, hi - span / 2 - MIN);
    const x = clean(horizontal ? t - midOff.x : a[0] - midOff.x);
    const y = clean(horizontal ? a[1] - midOff.y : t - midOff.y);
    d.update(comp.id, { rot, x, y });
    const placed = d.get(comp.id);
    const ps = PID.Symbols.portsWorld(placed, def);
    const pin = ps[0], pout = ps[1];
    const pIn = horizontal ? [clean(pin.x), a[1]] : [a[0], clean(pin.y)];
    const pOut = horizontal ? [clean(pout.x), a[1]] : [a[0], clean(pout.y)];
    const first = tidy(pts.slice(0, s + 1).concat([pIn]));
    const second = tidy([pOut].concat(pts.slice(s + 1)));
    if (first.length < 2 || second.length < 2) return false;
    // arrows
    const arrow = pipe.arrow || 'none';
    let a1 = 'none', a2 = 'none';
    if (arrow === 'end') a2 = 'end';
    else if (arrow === 'start') a1 = 'start';
    else if (arrow === 'both') { a1 = 'start'; a2 = 'end'; }
    else if (arrow === 'mid') { if (polyLen(first) >= polyLen(second)) a1 = 'mid'; else a2 = 'mid'; }
    const oldTo = cloneConn(pipe.to);
    const copy = PID.clone(pipe);
    delete copy.id;
    Object.assign(copy, { points: second, from: { item: comp.id, port: pout.id }, to: oldTo, arrow: a2, locked: false, labelPos: null });
    return withTeesMuted(() => {
      // a numeric label position was a fraction of the whole line: both pieces go back to automatic placement
      d.update(pipe.id, { points: first, to: { item: comp.id, port: pin.id }, arrow: a1, labelPos: null });
      const piece2 = d.add(PID.Model.pipe(second, copy.lineType, copy), { index: d.indexOf(pipe.id) + 1 });
      if (!piece2) return false;
      // branches teed into the downstream part now belong to piece 2
      retargetTees(d, pipe.id, piece2.id, pt => {
        const n1 = nearestOn(first, pt), n2 = nearestOn(second, pt);
        return n2.d < n1.d - AX;
      });
      return { pipe1: pipe.id, pipe2: piece2.id };
    });
  }

  /** Before inline components are deleted: join the two pipes on their in / out ports into one (settings.healOnDelete).
   *  No commit. Returns the ids of the pipes that were merged away. */
  function beforeDelete(ids, { quiet = false } = {}) {
    const d = theDoc();
    if (!d || !settings(d).healOnDelete) return [];
    const gone = toSet(ids);
    const removed = [], held = [];
    for (const id of gone) {
      const comp = compOf(d, id);
      if (!comp) continue;
      const def = d.symbolDef(comp);
      if (!def.inline || !def.ports || def.ports.length < 2) continue;
      const inId = def.ports[0].id, outId = def.ports[1].id;
      const pipes = d.connectedPipes(id);
      const at = portId => pipes.filter(p => (p.to && p.to.item === id && p.to.port === portId) || (p.from && p.from.item === id && p.from.port === portId));
      const ins = at(inId), outs = at(outId);
      if (ins.length !== 1 || outs.length !== 1) continue;
      const p1 = ins[0], p2 = outs[0];
      if (p1.id === p2.id || gone.has(p1.id) || gone.has(p2.id)) continue;
      if (PID.isLocked(p1, d) || PID.isLocked(p2, d)) { held.push(comp.tag || def.name); continue; }
      // orient: p1 runs into the in port, p2 runs out of the out port
      const n1 = orient(p1, 'to', id, inId), n2 = orient(p2, 'from', id, outId);
      const pts = tidy(n1.points.concat(n2.points));
      if (pts.length < 2) continue;
      const hasStart = n1.arrow === 'start' || n1.arrow === 'both';
      const hasEnd = n2.arrow === 'end' || n2.arrow === 'both';
      const hasMid = n1.arrow === 'mid' || n2.arrow === 'mid';
      const arrow = hasStart && hasEnd ? 'both' : hasStart ? 'start' : hasEnd ? 'end' : hasMid ? 'mid' : 'none';
      withTeesMuted(() => {
        d.update(p1.id, { points: pts, from: cloneConn(n1.from), to: cloneConn(n2.to), arrow });
        retargetTees(d, p2.id, p1.id, () => true);
        d.remove([p2.id]);
      });
      removed.push(p2.id);
    }
    if (held.length && !quiet && PID.UI) PID.UI.toast(`The line of ${held.slice(0, 3).join(', ')}${held.length > 3 ? ' …' : ''} is locked: its two ends stay open.`, { type: 'warn', timeout: 5000 });
    return removed;
  }
  /** A pipe's geometry oriented so that its end `key` ('to' | 'from') is the given component port. */
  function orient(p, key, itemId, portId) {
    const e = p[key];
    const ok = e && e.item === itemId && e.port === portId;
    if (ok) return { points: p.points.map(cp), from: p.from, to: p.to, arrow: p.arrow || 'none' };
    const flip = { start: 'end', end: 'start' };
    return { points: p.points.slice().reverse().map(cp), from: p.to, to: p.from, arrow: flip[p.arrow] || p.arrow || 'none' };
  }

  /* ================================================================================================================
   * Pipe operations: reverse, re-route, straighten (no commit — commands / callers commit)
   * ============================================================================================================== */

  function reverse(id) {
    const d = theDoc();
    const p = d && d.get(id);
    if (!p || p.type !== 'pipe') return false;
    const flip = { start: 'end', end: 'start' };
    const lp = p.labelPos === null || p.labelPos === undefined || p.labelPos === '' ? null : clean(1 - +p.labelPos);
    d.update(id, {
      points: p.points.slice().reverse().map(cp), from: cloneConn(p.to), to: cloneConn(p.from),
      arrow: flip[p.arrow] || p.arrow || 'none', labelPos: lp,
    });
    return true;
  }

  function reroute(id) {
    const d = theDoc();
    const p = d && d.get(id);
    if (!p || p.type !== 'pipe' || p.points.length < 2) return false;
    const a = endInfo(d, p, 0), b = endInfo(d, p, 1);
    const ex = new Set([connItem(p.from), connItem(p.to)].filter(Boolean));
    const obstacles = obstaclesNear(d, [[a.x, a.y], [b.x, b.y]], ex, 6);
    const pts = Route.ortho([a.x, a.y], a.dir, [b.x, b.y], b.dir, { boxA: a.box, boxB: b.box, obstacles, grid: snapOn(d) ? gridOf(d) : 0 });
    if (pts.length < 2) return false;
    d.update(id, { points: pts });
    return true;
  }

  function straighten(id) {
    const d = theDoc();
    const p = d && d.get(id);
    if (!p || p.type !== 'pipe') return false;
    let pts = tidy(p.points);
    const n = pts.length;
    const fixedStart = !!p.from, fixedEnd = !!p.to;
    const TOL_DEG = 12;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        if (Math.abs(dx) <= AX || Math.abs(dy) <= AX) continue;
        const ang = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
        const nearH = ang <= TOL_DEG || ang >= 180 - TOL_DEG;
        const nearV = Math.abs(ang - 90) <= TOL_DEG;
        if (!nearH && !nearV) continue;
        // move the point that is free to move: never a connected end
        const lastIdx = pts.length - 1;
        const moveB = !(i + 1 === lastIdx && fixedEnd);
        const moveA = !(i === 0 && fixedStart);
        if (moveB) pts[i + 1] = nearH ? [b[0], a[1]] : [a[0], b[1]];
        else if (moveA) pts[i] = nearH ? [a[0], b[1]] : [b[0], a[1]];
      }
    }
    // tiny jogs (< 3 units) between two parallel runs collapse onto one line
    pts = tidy(pts);
    for (let i = 1; i < pts.length - 2; i++) {
      const a = pts[i], b = pts[i + 1];
      const ax = axisOf(a, b);
      if (!ax || segLen(a, b) >= 3) continue;
      const prev = axisOf(pts[i - 1], a), next = axisOf(b, pts[i + 2]);
      if (!prev || prev !== next || prev === ax) continue;
      const k = ax === 'v' ? 1 : 0;                       // the coordinate the jog changes
      const last = pts.length - 1;
      if (!(i + 2 === last && fixedEnd)) { b[k] = a[k]; pts[i + 2][k] = a[k]; }
      else if (!(i - 1 === 0 && fixedStart)) { a[k] = b[k]; pts[i - 1][k] = b[k]; }
    }
    pts = tidy(pts);
    if (n < 2 || pts.length < 2 || ptsKey(pts) === ptsKey(p.points)) return false;
    d.update(id, { points: pts });
    return true;
  }

  /* ================================================================================================================
   * Commands
   * ============================================================================================================== */

  function selectedPipes(args) {
    const d = theDoc();
    if (!d) return [];
    let ids = null;
    if (args && typeof args === 'object') ids = Array.isArray(args.ids) ? args.ids : args.id ? [args.id] : null;
    if (!ids) ids = PID.Editor && Array.isArray(PID.Editor.selection) ? PID.Editor.selection : [];
    return ids.map(id => d.get(id)).filter(p => p && p.type === 'pipe' && !PID.isLocked(p, d));
  }
  function runOn(args, fn, label) {
    const d = theDoc();
    const pipes = selectedPipes(args);
    if (!pipes.length) return false;
    let any = false;
    for (const p of pipes) any = !!safe(() => fn(p.id), false) || any;
    if (!any) return false;
    const done = d.commit(`${label}${pipes.length > 1 ? ` (${pipes.length} lines)` : ''}`);
    if (PID.Editor && typeof PID.Editor.redrawOverlay === 'function') PID.Editor.redrawOverlay();
    return done;
  }
  function registerCommands() {
    const C = PID.Commands;
    if (!C || typeof C.register !== 'function') return;
    const has = () => selectedPipes().length > 0;
    C.register('pipe.reverse', { label: 'Reverse flow direction', icon: 'compare', group: 'pipe', enabled: has, run: a => runOn(a, reverse, 'Reverse line') });
    C.register('pipe.reroute', { label: 'Re-route', icon: 'refresh', group: 'pipe', enabled: has, run: a => runOn(a, reroute, 'Re-route line') });
    C.register('pipe.straighten', { label: 'Straighten', icon: 'minus', group: 'pipe', enabled: has, run: a => runOn(a, straighten, 'Straighten line') });
  }

  /* ================================================================================================================
   * Init & public API
   * ============================================================================================================== */

  let inited = false;
  let docBound = null;
  const offs = [];

  function onDocChange(e) {
    if (!e) return;
    scheduleHandleCheck();
    if (e.kind === 'reset') {
      followCache.clear();
      if (T.active && drawing()) { if (e.reason === 'sync') keepStart(docBound); else resetDrawing(); update(); }
      if (T.active) scheduleStaticPorts();
      return;
    }
    if (e.kind === 'remove' && T.active && drawing() && T.start && T.start.conn && (e.ids || []).indexOf(T.start.conn.item) >= 0) {
      resetDrawing();
      update();
    }
    if (!teeMute && e.kind === 'update' && (e.keys || []).indexOf('points') >= 0 && e.ids && e.ids.length) {
      const d = docBound;
      if (d && d.pipes().some(q => isTee(q.from) || isTee(q.to))) safe(() => syncTees(d, e.ids));
    }
    if (T.active) scheduleStaticPorts();
  }

  function bindDoc() {
    const d = theDoc();
    if (!d || d === docBound || typeof d.on !== 'function') return;
    offs.forEach(off => safe(off));
    offs.length = 0;
    docBound = d;
    offs.push(d.on('change', onDocChange));
    offs.push(d.on('commit', () => followCache.clear()));
  }

  function init() {
    if (inited) return Pipes;
    inited = true;
    const d = theDoc();
    T.lineType = validType(T.lineType) || validType(settings(d).defaultLineType) || 'process';
    if (PID.Editor && typeof PID.Editor.registerTool === 'function') PID.Editor.registerTool('pipe', PipeTool);
    registerCommands();
    bindDoc();
    bus.on('doc:loaded', bindDoc);
    bus.on('linetype:change', t => {
      const type = typeof t === 'string' ? t : (t && (t.type || t.lineType));
      if (validType(type) && type !== T.lineType) setLineType(type, { silent: true });
    });
    bus.on('selection:change', scheduleHandleCheck);
    bus.on('tool:change', scheduleHandleCheck);
    bus.on('view:change', () => {
      if (!T.active) return;
      scheduleStaticPorts();
      // the cursor stays put on screen while the drawing moves under it
      const e = PID.Editor;
      if (T.pointer && e && typeof e.screenToWorld === 'function' && isFinite(T.pointer.cx) && (T.pointer.cx || T.pointer.cy)) {
        T.pointer.world = e.screenToWorld(T.pointer.cx, T.pointer.cy);
        scheduleUpdate();
      } else redrawTool();
    });
    window.addEventListener('keyup', ev => {
      if (!T.active || !T.pointer || (ev.key !== 'Shift' && ev.key !== 'Alt')) return;
      T.pointer.shift = ev.shiftKey;
      T.pointer.alt = ev.altKey;
      update();
    });
    window.addEventListener('blur', () => { T.press = null; });
    return Pipes;
  }

  const Pipes = {
    init,
    get lineType() { return currentType(); },
    set lineType(t) { setLineType(t); },
    getLineType: () => currentType(),
    setLineType: t => setLineType(t),
    get drawing() { return drawing(); },
    tool: PipeTool,

    drawHandles, beginHandleDrag, onDblClick,
    followComponents, withBranches,
    follow, followTee,               // for a drawing that is not open (js/merge-lib.js)
    findInlineTarget, insertInline, highlightTarget,
    beforeDelete,
    reverse, reroute, straighten,

    // helpers (also used by tests / other modules)
    simplify: tidy,
    endInfo: (pipe, end) => endInfo(theDoc(), pipe, end),
    isTee,
    TEE,
  };

  PID.Route = Route;
  PID.Pipes = Pipes;
})(window.PID);
